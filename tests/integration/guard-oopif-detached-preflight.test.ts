// DEF-028（設計書 `doc/design/2026-11-26-beaksight-def-028-detached-frame-preflight-design.md` 4 章の結合）: 別のサイトの iframe（OOPIF）が許可 Origin へ
// 事前確認の要る PUT を出した直後に、親が iframe を消す。Guard が事前確認を扱っている間に OOPIF の target が外れる。
// - PASS_EXCEPT_DELETE: 事前確認を満たす命令の失敗で止まらない（違反 0、Context は開いたまま）。サーバに届いた読み取りでない要求は、Ledger の通した要求に残る。
// - READ_ONLY: 今と同じ扱い（通さない PUT の事前確認の失敗は違反のまま）。PUT はサーバに届かない。
// 127.0.0.1 の自前のサーバだけ（親 127.0.0.1、子 localhost）。2 つの Chromium（`--site-per-process`）。単体は `tests/unit/guard-oopif-detached-preflight.test.ts`。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { Viewport } from '../../src/config/types.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import { wait } from '../../src/core/deadline.js';
import { isPassiveRequestGuardClosed } from '../../src/safety/passive-request-guard.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { BOTH_CHROMIUM_LAUNCHERS, SITE_PER_PROCESS_ARGS } from '../helpers/chromium.js';
import { QUIET_PERIOD_MS, withGuardedPassivePage } from '../helpers/gate-harness.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const viewport: Viewport = Object.freeze({ width: 800, height: 600 });
/** PASS_EXCEPT_DELETE の回数（設計書 4 章: 10 回以上）。 */
const PASS_ROUNDS = 10;
/** READ_ONLY の回数（今と同じ扱いの確かめ。消す時機を 0〜9 ms で散らす 1 巡）。 */
const READ_ONLY_ROUNDS = 4;
/** サーバが事前確認に答えるまでの遅れ（遠いサーバの代わり。この間に親が iframe を消す）。 */
const PREFLIGHT_RESPONSE_DELAY_MS = 300;
/** PASS_EXCEPT_DELETE で、親が子の知らせを受けてから iframe を消すまでの時間（事前確認の遅れの中に散らす）。 */
const passRemoveAfterMs = (round: number): number => 20 + (round % 4) * 60;
/** 子が要求を出す path（keepalive でないものと、keepalive のもの）。 */
const PUT_PATHS = Object.freeze(['/x', '/xk']);

interface Hit {
  readonly method: string;
  readonly path: string;
  readonly tag: string;
}

let server: LoopbackHttpServer;
let origin = '';
const hits: Hit[] = [];

/** 子: 読み込んだら、許可 Origin（127.0.0.1）へ事前確認の要る PUT を 2 つ（ふつうと keepalive）出し、親に知らせる。 */
const childPage = (port: number): string => `<!doctype html><title>c</title><script>
const q=location.search.slice(1);
addEventListener('load',()=>{
  fetch('http://127.0.0.1:${port}${PUT_PATHS[0]}?'+q,{method:'PUT',headers:{'x-a':'1'},body:'x'}).catch(()=>{});
  fetch('http://127.0.0.1:${port}${PUT_PATHS[1]}?'+q,{method:'PUT',headers:{'x-a':'1'},body:'x',keepalive:true}).catch(()=>{});
  parent.postMessage('fired','*');
});
</script>`;
/** 親: 別のサイト（localhost）の子を置き、子の知らせから `removeAfter` ms 後に iframe を消す。消したら題を `removed` にする。 */
const parentPage = (tag: string, removeAfter: number): string => `<!doctype html><title>p</title><body><script>
addEventListener('message',()=>{ setTimeout(()=>{ document.getElementById('f').remove(); document.title='removed'; }, ${removeAfter}); });
const f=document.createElement('iframe'); f.id='f'; f.src='http://localhost:'+location.port+'/child.html?${tag}'; document.body.appendChild(f);
</script>`;

beforeAll(async () => {
  server = await startLoopbackHttpServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture.invalid');
    req.resume();
    if (url.pathname === '/parent.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(parentPage(url.search.slice(1), Number(url.searchParams.get('ra') ?? '0')));
      return;
    }
    if (url.pathname === '/child.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(childPage(server.port));
      return;
    }
    hits.push({ method: req.method ?? '', path: url.pathname, tag: url.search.slice(1) });
    if (req.method === 'OPTIONS') {
      setTimeout(() => {
        res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT', 'access-control-allow-headers': 'x-a' });
        res.end();
      }, PREFLIGHT_RESPONSE_DELAY_MS);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end('ok');
  });
  origin = server.origin;
});

afterAll(async () => {
  await server?.close();
});

/** 1 回: 親の頁を開き、iframe が消えるのを待ち、事前確認の遅れと静かな時間を待ってから、Ledger の記録と Context の状態を返す。 */
async function runRound(factory: BrowserContextFactory, tag: string, removeAfter: number): Promise<{
  readonly violations: readonly string[];
  readonly guardClosed: boolean;
  readonly detachedRecords: number;
  readonly passedPuts: readonly string[];
}> {
  return withGuardedPassivePage(factory, viewport, async (page, context, ledger) => {
    await page.goto(`${origin}/parent.html?${tag}&ra=${removeAfter}`).catch(() => undefined);
    await page.waitForFunction(() => document.title === 'removed', undefined, { timeout: 0 }).catch(() => undefined);
    await wait(PREFLIGHT_RESPONSE_DELAY_MS + QUIET_PERIOD_MS);
    const snapshot = ledger.snapshot();
    return {
      violations: snapshot.invariantViolations.map(({ code }) => code),
      guardClosed: isPassiveRequestGuardClosed(context),
      detachedRecords: snapshot.detachedTargetContinues?.count ?? 0,
      passedPuts: (snapshot.passedAuditSendRequests?.requests ?? []).filter(({ method }) => method === 'PUT').map(({ path }) => path),
    };
  });
}

/** `tag` の回にサーバへ届いた PUT の path。 */
const arrivedPutsOf = (tag: string): readonly string[] => hits.filter((hit) => hit.tag.startsWith(tag) && hit.method === 'PUT').map(({ path }) => path);

describe.each(BOTH_CHROMIUM_LAUNCHERS)('DEF-028 (%s, --site-per-process): an OOPIF removed while the Guard handles its CORS preflight', (label, launch) => {
  it(`PASS_EXCEPT_DELETE: ${PASS_ROUNDS} rounds never stop the Context, and every PUT that reaches the server is in the passed requests`, async () => {
    const browser = await launch({ args: SITE_PER_PROCESS_ARGS });
    try {
      const factory = new BrowserContextFactory(browser, createTestConfig(origin), () => new SafetyLedger(), {
        ...TEST_FACTORY_OPTIONS,
        auditSend: { policy: 'PASS_EXCEPT_DELETE', approvedServiceOrigins: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
      });
      const rounds: { readonly tag: string; readonly result: Awaited<ReturnType<typeof runRound>> }[] = [];
      for (let round = 0; round < PASS_ROUNDS; round += 1) {
        const tag = `m=pass&l=${encodeURIComponent(label)}&r=${round}`;
        rounds.push({ tag, result: await runRound(factory, tag, passRemoveAfterMs(round)) });
      }
      await wait(QUIET_PERIOD_MS);
      // 回ごとに: 違反 0、Context は開いたまま、届いた PUT は通した要求の記録にある。
      expect(rounds.map(({ result }) => [result.violations, result.guardClosed])).toEqual(rounds.map(() => [[], false]));
      for (const { tag, result } of rounds) {
        expect(arrivedPutsOf(tag).filter((path) => !result.passedPuts.includes(path))).toEqual([]);
      }
      // 外れた失敗を記録した証拠が、少なくとも 1 回ある。
      expect(rounds.some(({ result }) => result.detachedRecords > 0)).toBe(true);
    } finally {
      await browser.close();
    }
  });

  it(`READ_ONLY: ${READ_ONLY_ROUNDS} rounds keep the current handling (only the closed-target failures of the preflight or the block), and no PUT reaches the server`, async () => {
    const browser = await launch({ args: SITE_PER_PROCESS_ARGS });
    try {
      const factory = new BrowserContextFactory(browser, createTestConfig(origin), () => new SafetyLedger(), TEST_FACTORY_OPTIONS);
      const violations: string[] = [];
      for (let round = 0; round < READ_ONLY_ROUNDS; round += 1) {
        const { violations: codes } = await runRound(factory, `m=read&l=${encodeURIComponent(label)}&r=${round}`, round * 3);
        violations.push(...codes);
      }
      await wait(QUIET_PERIOD_MS);
      expect(violations.filter((code) => code !== 'CDP_PREFLIGHT_FULFILL_FAILED' && code !== 'CDP_FAIL_REQUEST_FAILED')).toEqual([]);
      expect(arrivedPutsOf(`m=read&l=${encodeURIComponent(label)}`)).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
