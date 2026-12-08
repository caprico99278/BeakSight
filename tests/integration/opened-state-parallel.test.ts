// DEF-331（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.1・3 章）: 本物の factory・Guard・Page Auditor・Run Coordinator で、
// 開いた状態から指摘が出る 4 画面（共通のメニュー、入れ子の区画、どの画面でも同じ構造になる開いた状態）を、並列度 1 と 2 で点検して比べる。
// - 主の画面で確かめたボタンを、開いた先で繰り返さない（省いた数が 0 でなく、並列度で同じ）。
// - 意味の違い 0（並列で同じ構造を余分に監査した分は、比べの部品が外す。I-2）と、Run 全体の指摘の集合が同じ。余分がなければ、文書の要求も同じ。
// - 読み取りでない要求は届かず、違反 0。
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runArtifactDirectory } from '../../src/core/artifact-layout.js';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { DEBUG_TIMING_FILE_NAME, type DebugTimingEntry } from '../../src/core/debug-timing.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 100;

/** 共通の枠のメニュー（開くと、名前のないボタンが出る）。 */
const MENU = '<button id="menu" type="button" aria-expanded="false" aria-controls="menu-panel">メニュー</button>'
  + '<div id="menu-panel" hidden><p>メニューの中身</p><button type="button"></button></div>';
/** 開くと、名前のないボタンと、入れ子の区画（ラベルのない入力欄）のボタンが出る区画。`opened` は、開いたときの続き。 */
const panel = (name: string): string => `<button id="opener" type="button" aria-expanded="false" aria-controls="panel">${name}</button>`
  + '<section id="panel" hidden><h2>中身</h2><button type="button" class="x"></button>'
  + '<button id="more" type="button" aria-expanded="false" aria-controls="more-panel">もっと</button><div id="more-panel" hidden><input type="text" name="q"></div></section>';
const script = (opened: string): string => '<script>for (const [button, target] of [["menu", "menu-panel"], ["opener", "panel"], ["more", "more-panel"]]) {'
  + 'const element = document.getElementById(button); if (element === null) continue;'
  + 'element.addEventListener("click", () => { element.setAttribute("aria-expanded", "true"); document.getElementById(target).hidden = false;'
  + `if (button === "opener") { ${opened} } }); }</script>`;
const page = (title: string, body: string, opened = ''): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${title}</title></head><body><header>${MENU}</header><main><h1>${title}</h1>${body}</main>${script(opened)}</body></html>`;

/** 同じ path で、開く前の作りだけが違う 2 画面（開くと、違う所が消えて同じ構造になる。操作の後の URL が変わるので、結果は使い回されず、どちらも開く）。 */
const list = (kind: string): string => page('一覧', `${kind === '1' ? '<div id="extra"><h3>補足</h3></div>' : '<div id="extra"><h4>注記</h4><h4>注記の 2</h4></div>'}${panel('絞り込み')}`,
  'document.getElementById("extra").remove(); history.pushState(null, "", "/filters");');
const PAGES: Readonly<Record<string, string>> = {
  '/': page('入口', `<ul><li><a href="/list?kind=1">一覧 1</a></li><li><a href="/list?kind=2">一覧 2</a></li></ul>${panel('案内')}<div style="height:2000px"></div><p id="far"></p>`,
    // DEF-375: 押下で、離れた所（状態の画像の外）も変わる。
    'document.getElementById("far").textContent = "離れた結果";'),
  '/list?kind=1': list('1'),
  '/list?kind=2': list('2'),
  '/filters': page('絞り込みの画面', '<p>絞り込みの本文</p>'),
};

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    const body = PAGES[url];
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? '');
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-parallel-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runWith(parallelism: number) {
  requests = [];
  const config = createTestConfig(server.origin, '/', {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    // DEF-375: 開いた状態の画像と、押下で変わった部分の画像も、P=1・P=2 で比べる。
    audit: { performance: false, screenshots: true, accessibility: true, interactions: true },
    output: { directory: join(workDirectory, `p${String(parallelism)}`) },
  });
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config,
    launchBrowser: launcher.launcher,
    createSafetyLedger: () => new SafetyLedger(),
    clock: SYSTEM_CLOCK,
    outputDirectory: config.output.directory,
    pageWorkParallelism: parallelism,
    debugTimingSwitch: async () => true,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  const rows = (await readFile(join(runArtifactDirectory(config.output.directory, result.run.runId), DEBUG_TIMING_FILE_NAME), 'utf8'))
    .split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as DebugTimingEntry);
  const pathOf = (url: string): string => url.slice(server.origin.length);
  /** 画面（URL）ごとの、開いた先で省いた数。 */
  const leftOut = Object.fromEntries([...pages].map((audited) => [pathOf(audited.pageUrl), rows
    .filter(({ point, pageId }) => point === 'AUDIT_NESTED_LEFT_OUT' && pageId === audited.pageId)
    .reduce((sum, { counts }) => sum + (counts?.['candidates'] ?? 0), 0)]).sort());
  const documents = requests.map(({ url }) => url).filter((url) => PAGES[url] !== undefined).sort();
  return { result, pages, leftOut, documents, requests, meaning: runMeaningOf({ result, pages }) };
}

type ObservedRun = Awaited<ReturnType<typeof runWith>>;

/** Run 全体の指摘の集合（画面の帰属を外す）。 */
const findingsOf = ({ pages }: ObservedRun): readonly string[] =>
  [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId, viewport, groupingKeys }) => `${ruleId} ${viewport ?? '-'} ${JSON.stringify(groupingKeys ?? [])}`)))].sort();
/** 開いた状態の結果の数（状態ごと）。 */
const openedOf = ({ pages }: ObservedRun): readonly string[] => pages.flatMap(({ evidence }) => evidence.flatMap((record) => (
  record.type === 'interaction' && record.payload.openedState !== undefined ? [`${record.viewport ?? '-'} ${record.payload.openedState.status}`] : []))).sort();

describe('DEF-331: the opened states of a page in parallel (P=2) with the real factory, Guard, Page Auditor and Run Coordinator', () => {
  it('leaves out the same repeated checks, loads the same documents and reports the same findings in the Run as the serial Run', async () => {
    const serial = await runWith(1);
    const parallel = await runWith(2);
    const meaning = compareRunMeanings(serial.meaning, parallel.meaning);
    console.info(`[DEF-331] left out P=1 ${JSON.stringify(serial.leftOut)} P=2 ${JSON.stringify(parallel.leftOut)}; documents P=1 ${String(serial.documents.length)}`
      + ` P=2 ${String(parallel.documents.length)}; findings ${String(findingsOf(serial).length)}; opened ${JSON.stringify(openedOf(serial))};`
      + ` excluded ${String(meaning.excluded)}; differences ${JSON.stringify(meaning.differences)}`);
    for (const run of [serial, parallel]) {
      expect(run.requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
      expect(run.result.run.safety.invariantViolationCount).toBe(0);
      // DEF-375: 押下で変わった、離れた所の画像（時間で揺れる枚数は、比べの部品が外す）。
      expect(run.pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'screenshot' ? record.payload.reveal?.targets ?? [] : [])))
        .some(({ purpose, selectors, inclusion }) => purpose === 'OPENED_STATE' && selectors[0] === '#far' && inclusion === 'INSIDE')).toBe(true);
    }
    const totalOf = (run: ObservedRun): number => Object.values<number>(run.leftOut).reduce((sum, count) => sum + count, 0);
    expect(totalOf(serial)).toBeGreaterThan(0);
    // 場面の確かめ: 同じ構造の開いた状態が 2 つの画面で開き、開いた状態の中だけの指摘がある。
    expect(openedOf(serial)).toContain('desktop SAME_STRUCTURE_SEEN');
    expect(findingsOf(serial).some((finding) => finding.includes('.x'))).toBe(true);
    expect(findingsOf(parallel)).toEqual(findingsOf(serial));
    // 並列では、同じ構造を 2 つの画面が監査することがある（I-2。増える側だけ。意味の比べが外す）。起きなければ、数も同じ。
    expect(meaning.differences).toEqual([]);
    if (meaning.excluded === 0) {
      expect(totalOf(parallel)).toBe(totalOf(serial));
      expect(parallel.documents).toEqual(serial.documents);
      expect(openedOf(parallel)).toEqual(openedOf(serial));
    } else {
      expect(parallel.documents.length).toBeGreaterThanOrEqual(serial.documents.length);
    }
  });
});
