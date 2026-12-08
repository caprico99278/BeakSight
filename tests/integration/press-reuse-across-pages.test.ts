// DEF-390 の 5 章（設計書 `doc/design/2026-12-02-beaksight-def-390-press-once-per-page-design.md`）: 本物の factory・Guard・Page Auditor・Run Coordinator で、2 ページに
// 同じヘッダーとフッターのボタン・同じ小窓・中身の違う小窓・違う文の行を置き、開いた先の候補のうち、区画・行・枠が同じ物だけをほかのページの結果で使い回すことを見る。
// - 使い回さない Run（ほかのページと共通の鍵を作らない）と、読み込み・開いた状態・指摘を比べる。読み取りでない要求は届かず、違反 0。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 真なら、ほかのページの結果を使い回さない。 */
const earlier = vi.hoisted(() => ({ only: false }));
vi.mock('../../src/orchestration/page-decided-presses.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/orchestration/page-decided-presses.js')>();
  return { ...actual, sharedPressKeyOf: (...args: Parameters<typeof actual.sharedPressKeyOf>) => (earlier.only ? null : actual.sharedPressKeyOf(...args)) };
});

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 50;
const BROKEN_IMAGE = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
const button = (name: string, attributes = ''): string => `<button type="button" ${attributes}>${name}</button>`;
const dialogOf = (heading: string, extra = ''): string =>
  `<div role="dialog" aria-modal="true" aria-label="窓" style="position:fixed;inset:0;background:#fff"><h2>${heading}</h2>${button('中の操作', 'class="in"')}<div class="deep"></div>${extra}</div>`;
/** 1 ページ（`own` はこのページだけの名前、`rows` は開くと出る行の文、`window` はこのページだけの小窓の見出し）。 */
const pageOf = (own: string, rows: readonly string[], window: string, next: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8">'
  + `<link rel="icon" href="data:,"><title>${own}</title></head><body>`
  + `<header><p>店の名前</p>${button('メニュー', 'id="menu" aria-expanded="false"')}<div id="nav"></div></header>`
  + `<main><h1>${own}</h1>${button(`${own}を開く`, 'id="open" aria-expanded="false"')}<div id="list"></div>${button(`${own}の共通の窓`, 'id="common"')}${button(`${own}の窓`, 'id="own"')}`
  + `<div id="out"></div><a href="${next}">次</a></main>`
  + `<footer><p>店の住所</p>${button('問い合わせ', 'id="ask" aria-expanded="false"')}<div id="form"></div></footer>`
  + '<script>document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;const out=document.getElementById("out");'
  + 'if(b.id==="menu"||b.id==="ask"){const on=b.getAttribute("aria-expanded")!=="true";b.setAttribute("aria-expanded",String(on));b.nextElementSibling.textContent=on?"開いた":"";}'
  + `if(b.id==="open"){b.setAttribute("aria-expanded","true");document.getElementById("list").innerHTML=${JSON.stringify(`<ul>${rows.map((row) => `<li><span>${row}</span>${button('詳細', 'class="row"')}</li>`).join('')}</ul>`)};}`
  + 'if(b.matches(".row")){b.setAttribute("aria-expanded","true");b.insertAdjacentHTML("afterend","<em>中身</em>");}'
  + `if(b.id==="common"){out.innerHTML=${JSON.stringify(dialogOf('共通の窓'))};}if(b.id==="own"){out.innerHTML=${JSON.stringify(dialogOf(window, button(`${window}だけの操作`)))};}`
  + `if(b.matches(".in")){b.setAttribute("aria-expanded","true");b.nextElementSibling.innerHTML=${JSON.stringify(BROKEN_IMAGE)};}`
  + '});</script></body></html>';
/**
 * REV-390 の I-2: 主のボタンの名前が違い、同じ形の小窓（見出し「仕様」）の中の「もっと見る」の先がページで違う（乙のページにだけ、画像のない alt）。
 */
const productOf = (name: string, next: string, broken: boolean): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${name}</title></head><body><header>${button('メニュー', 'id="menu" aria-expanded="false"')}<nav id="nav"></nav></header>`
  + `<main><h1>${name}</h1><a href="${next}">次の品</a>${button(`${name}の仕様`, 'id="spec"')}<div id="out"></div></main>`
  + '<script>document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;'
  + `if(b.id==="spec"){b.setAttribute("aria-expanded","true");document.getElementById("out").innerHTML=${JSON.stringify(
    `<div role="dialog" aria-modal="true" aria-label="窓" style="position:fixed;inset:0;background:#fff"><h2>仕様</h2>${button('もっと見る', 'id="more"')}<div id="detail"></div></div>`)};}`
  + `if(b.id==="more"){b.setAttribute("aria-expanded","true");document.getElementById("detail").innerHTML=${JSON.stringify(`<h3>${name}の詳しい仕様</h3>${broken ? BROKEN_IMAGE : ''}`)};}`
  + 'if(b.id==="menu"){b.setAttribute("aria-expanded","true");document.getElementById("nav").textContent="開いた";}'
  + '});</script></body></html>';
const PAGES: Readonly<Record<string, string>> = {
  '/p1': pageOf('甲', ['品 1', '品 2'], '甲の窓', '/p2'),
  '/p2': pageOf('乙', ['品 1', '品 3'], '乙の窓', '/p1'),
  '/b1': productOf('甲', '/b2', false),
  '/b2': productOf('乙', '/b1', true),
};

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    response.writeHead(PAGES[url] === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGES[url] ?? '');
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-press-reuse-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runOf(name: 'now' | 'earlier', [first, next]: readonly [string, string] = ['/p1', '/p2']) {
  requests = [];
  earlier.only = name === 'earlier';
  const config = createTestConfig(server.origin, first, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, accessibility: true, interactions: true },
    output: { directory: join(workDirectory, `${name}${first.replace('/', '-')}`) },
  });
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config, launchBrowser: launcher.launcher, createSafetyLedger: () => new SafetyLedger(), clock: SYSTEM_CLOCK, 
    outputDirectory: config.output.directory, pageWorkParallelism: 1,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  expect(result.run.safety.invariantViolationCount).toBe(0);
  /** 2 ページ目の、開いた先の候補（並びの長さ・名前・行の文・結果・使い回したか）。 */
  const second = pages.find(({ pageUrl }) => pageUrl.endsWith(next));
  const lines = (second?.evidence ?? []).flatMap((record) => (record.type !== 'interaction' || record.viewport !== 'desktop' ? []
    : [`${String(record.payload.pressTrail?.length ?? 0)} ${record.payload.evidence.before?.accessibleName ?? record.payload.candidateId} ${record.payload.reason}`
      + `${record.payload.reusedFrom === undefined ? '' : ' REUSED'}${record.payload.openedState === undefined ? '' : ` ${record.payload.openedState.status}`}`]));
  const documents = requests.filter(({ url }) => url === first || url === next).length;
  const opened = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' && record.payload.openedState?.status === 'AUDITED' ? [record.payload.openedState.structureKey] : [])));
  console.info(`[DEF-390 B] ${name}: documents ${String(documents)}, opened ${String(opened.length)}\n  ${lines.join('\n  ')}`);
  return {
    documents,
    lines,
    opened,
    // REV-390 の M-3: 指摘は、どこの物か（groupingKeys）まで比べる。
    findings: [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId, groupingKeys }) => `${ruleId} ${JSON.stringify(groupingKeys ?? [])}`)))].sort(),
  };
}

describe('DEF-390 5: the result of another page for the same button in the same place', () => {
  it('reuses the header, the footer and the row of the same text, and checks the windows and the row of another text', async () => {
    const before = await runOf('earlier');
    const now = await runOf('now');
    expect(now.documents).toBeLessThan(before.documents);
    expect(now.findings).toEqual(before.findings);
    // 2 ページ目: ヘッダー・フッターのボタンは主の画面で使い回す。DEF-405: 開いた先の同じ鍵の物は、このページで決まった物として押さず、記録も作らない。
    for (const name of ['メニュー', '問い合わせ']) {
      expect(now.lines.filter((line) => line.startsWith(`0 ${name} `)).map((line) => line.endsWith(' REUSED')), name).toEqual([true]);
      expect(now.lines.filter((line) => line.startsWith(`1 ${name} `)), name).toEqual([]);
    }
    const reusedOf = (lines: readonly string[], name: string): readonly boolean[] => lines.filter((line) => line.startsWith(`1 ${name} `)).map((line) => line.endsWith(' REUSED')).sort();
    // 行: 同じ文（品 1）は使い回し、違う文（品 3）は確かめる。
    expect(reusedOf(now.lines, '詳細')).toEqual([false, true]);
    expect(reusedOf(before.lines, '詳細')).toEqual([false, false]);
    // REV-390 の I-2（案 甲）: 小窓の中は、同じ小窓でも使い回さない（ほかのページの結果を使わず、そのページで確かめる）。
    expect(reusedOf(now.lines, '中の操作')).toEqual([false, false]);
  });

  // REV-390 の I-2: 形が同じで中身の違う小窓の中のボタンは使い回さない（そのページだけの指摘を失わない）。
  it('checks the button in a window of the same shape and another content, and keeps the finding of that page only', async () => {
    const before = await runOf('earlier', ['/b1', '/b2']);
    const now = await runOf('now', ['/b1', '/b2']);
    expect(now.lines.filter((line) => line.startsWith('1 もっと見る ')).map((line) => line.includes(' REUSED'))).toEqual([false]);
    expect(now.findings).toEqual(before.findings);
    expect(now.findings.some((finding) => finding.startsWith('A11Y_IMAGE_ALT'))).toBe(true);
  });
});
