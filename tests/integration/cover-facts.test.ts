// DEF-398: 覆われて押さなかった候補の、覆った要素の種類（fixed・sticky・その他）と、画面いっぱいか（測りの記録だけの読み。結果は変えない）。
// DEF-408: 覆った固定の物の印と、開いた page で、同じ位置・同じ固定の物に今も覆われているかの読み。
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { discoverInteractionCandidates, ISOLATED_INTERACTION_CANDIDATE_READS, withInteractionCandidateReads } from '../../src/interaction/discover-candidates.js';
import { auditInteraction, readCoveredCandidates, readCoveredCandidatesEach, readSameCoverCandidates } from '../../src/interaction/isolated-auditor.js';
import type { CoverFacts, CoverMark } from '../../src/interaction/submission-probe.js';
import { createAuditRunSafetyLedger, SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const viewport = Object.freeze({ width: 1280, height: 720 });
const OPEN_ENDED_MS = 2_147_483_647;
const PAGES: Readonly<Record<string, (height: number) => string>> = {
  full: () => '<div style="position:fixed;inset:0;background:#0008"></div>',
  sticky: () => '<div style="position:sticky;top:0;height:400px;background:#ccc;margin-bottom:-400px;z-index:1"></div>',
  other: () => '<div style="position:absolute;left:0;top:0;width:400px;height:400px;background:#ccc;z-index:1"></div>',
  // DEF-408: 画面の上の固定のヘッダー（高さ `h`）。
  header: (height) => `<header style="position:fixed;left:0;top:0;width:100%;height:${String(height)}px;background:#ccc;z-index:1"></header>`,
  // DEF-421: 全面のパネル（押下で現れた部分として `#c` を渡す）と、動き続けるパネル。
  panel: () => '<div id="c" style="position:fixed;inset:0;background:#fff;z-index:1"><p>中</p></div>',
  moving: () => '<style>@keyframes w{from{opacity:.9}to{opacity:1}}</style>'
    + '<div id="c" style="position:fixed;inset:0;background:#fff;z-index:1;animation:w 1s infinite alternate"><p>中</p></div>',
};

let browser: Browser;
useHeadlessChromium((launched) => { browser = launched; });
let server: LoopbackHttpServer;
beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams;
    const height = Number(query.get('h') ?? '150');
    const margin = Number(query.get('m') ?? '100');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(`<!doctype html><link rel="icon" href="data:,"><style>body{margin:0}</style>${PAGES[query.get('s') ?? '']?.(height) ?? ''}`
        + `<button type="button" style="margin:${String(margin)}px">target</button>`);
  });
});
afterAll(async () => { await server.close(); });

const urlOf = (query: string): string => `${server.origin}/?${query}`;

const coverOf = async (query: string, read: boolean): Promise<{ readonly reason: string; readonly covers: readonly CoverFacts[] }> => {
  const targetUrl = urlOf(query);
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(targetUrl);
  const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
  await context.close();
  if (candidate === undefined) throw new Error('no candidate');
  const factory = new BrowserContextFactory(browser, createTestConfig(server.origin, '/', {}), () => new SafetyLedger(), TEST_FACTORY_OPTIONS);
  const covers: CoverFacts[] = [];
  const result = await auditInteraction({
    sessionFactory: (size) => factory.createInteractionSession(size), targetUrl, candidate, viewport,
    navigationTimeoutMs: 30_000, timeoutMs: 30_000, cleanupTimeoutMs: 6_000, deadlineAtMs: Date.now() + OPEN_ENDED_MS,
    ...(read ? { noteCover: (facts: CoverFacts) => { covers.push(facts); } } : {}),
  });
  return { reason: result.reason, covers };
};

/** 開いた page（ここでは読み込んだだけの page）で、記録の印と同じ位置・同じ固定の物に今も覆われていると読めるか。 */
const sameCoverIn = async (query: string, mark: CoverMark): Promise<boolean> => {
  const context = await browser.newContext({ viewport });
  try {
    const page = await context.newPage();
    await page.goto(urlOf(query));
    const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
    if (candidate === undefined) throw new Error('no candidate');
    return (await readSameCoverCandidates(page, [{ candidate, mark }], candidate, Date.now() + OPEN_ENDED_MS, new SafetyLedger())).length === 1;
  } finally {
    await context.close();
  }
};

/** DEF-421: 開いた page（ここでは読み込んだだけの page）で、覆われていると読めた物ごとに、覆いが押下で現れた部分の中にあり動いていないと読めたか。 */
const appearedCoverIn = async (query: string, appeared: readonly string[] | null): Promise<readonly boolean[]> => {
  const context = await browser.newContext({ viewport });
  try {
    const page = await context.newPage();
    await page.goto(urlOf(query));
    const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
    if (candidate === undefined) throw new Error('no candidate');
    const read = await readCoveredCandidates(page, [{ candidate, reason: 'TARGET_COVERED_BY_OTHER' }], candidate, Date.now() + OPEN_ENDED_MS, { appeared, ledger: new SafetyLedger() });
    return read.map(({ coverAppeared }) => coverAppeared === true);
  } finally {
    await context.close();
  }
};

const kindsOf = ({ reason, covers }: { readonly reason: string; readonly covers: readonly CoverFacts[] }) =>
  ({ reason, covers: covers.map(({ position, fullScreen }) => ({ position, fullScreen })) });

describe('DEF-398: the cover of a covered target', () => {
  it('reads a full-screen fixed cover, a sticky band and another element, and ends the same without the read', async () => {
    expect(kindsOf(await coverOf('s=full', true))).toEqual({ reason: 'TARGET_COVERED_BY_OTHER', covers: [{ position: 'FIXED', fullScreen: true }] });
    expect(kindsOf(await coverOf('s=sticky', true))).toEqual({ reason: 'TARGET_COVERED_BY_OTHER', covers: [{ position: 'STICKY', fullScreen: false }] });
    expect(kindsOf(await coverOf('s=other', true))).toEqual({ reason: 'TARGET_COVERED_BY_OTHER', covers: [{ position: 'OTHER', fullScreen: false }] });
    expect((await coverOf('s=full', false)).reason).toBe('TARGET_COVERED_BY_OTHER');
  });
});

describe('DEF-408: the same fixed cover at the same place', () => {
  it('reads the mark of a fixed header, and the same cover only at the same place under the same element', async () => {
    const { reason, covers: [cover] } = await coverOf('s=header', true);
    expect(reason).toBe('TARGET_COVERED_BY_OTHER');
    expect(cover).toMatchObject({ position: 'FIXED', fullScreen: false, mark: { tag: 'header', cover: [0, 0, 1280, 150], scroll: [0, 0] } });
    const mark = cover?.mark;
    if (mark === undefined) throw new Error('no mark');
    expect(mark.target.slice(0, 2)).toEqual([100, 100]);
    expect(await sameCoverIn('s=header', mark)).toBe(true);
    // ヘッダーが消えた・覆う物の大きさが違う・ボタンの位置が違う（まだ覆われていても）なら、同じとは言わない（押す）。
    expect(await sameCoverIn('s=none', mark)).toBe(false);
    expect(await sameCoverIn('s=header&h=160', mark)).toBe(false);
    expect(await sameCoverIn('s=header&m=110', mark)).toBe(false);
  });
});

describe('DEF-421: a cover the press brought up', () => {
  it('reads a still cover inside the parts that appeared, and not one elsewhere, a moving one, or one without the parts', async () => {
    expect(await appearedCoverIn('s=panel', ['#c'])).toEqual([true]);
    expect(await appearedCoverIn('s=panel', ['#other'])).toEqual([false]);
    expect(await appearedCoverIn('s=panel', null)).toEqual([false]);
    expect(await appearedCoverIn('s=moving', ['#c'])).toEqual([false]);
  });
});

describe('B-05: a handle the open-state reads cannot release', () => {
  it('records the failure in the Ledger of the page as an internal trouble, and still reads', async () => {
    const context = await browser.newContext({ viewport });
    try {
      const page = await context.newPage();
      await page.goto(urlOf('s=header'));
      const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
      if (candidate === undefined) throw new Error('no candidate');
      // 読みが解決した handle は、放すと失敗する（放すこと自体はする）。
      withInteractionCandidateReads(page, {
        ...ISOLATED_INTERACTION_CANDIDATE_READS,
        handleOf: async (...args) => {
          const handle = await ISOLATED_INTERACTION_CANDIDATE_READS.handleOf(...args);
          if (handle === null) return null;
          const release = handle.dispose.bind(handle);
          return Object.assign(handle, { dispose: async () => { await release(); throw new Error('handle release failed'); } });
        },
      });
      const ledger = createAuditRunSafetyLedger();
      const mark: CoverMark = { tag: 'header', cover: [0, 0, 1280, 150], point: [640, 75], scroll: [0, 0], target: [100, 100, 160, 120] };
      const deadlineAtMs = Date.now() + OPEN_ENDED_MS;

      expect(await readSameCoverCandidates(page, [{ candidate, mark }], candidate, deadlineAtMs, ledger)).toHaveLength(0);
      const covered = await readCoveredCandidatesEach(page, [{ candidate, reason: 'TARGET_COVERED_BY_OTHER' }], candidate, deadlineAtMs, { ledger });
      expect(covered.map(({ reason }) => reason)).toEqual(['TARGET_COVERED_BY_OTHER']);

      const failure = { code: 'INTERACTION_HANDLE_DISPOSE_FAILED', message: 'handle release failed' };
      expect(ledger.snapshot().ownerCleanupAnomalies?.events).toEqual([failure, failure]);
      expect(ledger.invariantViolationCount).toBe(0);
    } finally {
      await context.close();
    }
  });
});
