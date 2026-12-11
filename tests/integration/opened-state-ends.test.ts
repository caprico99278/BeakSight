// DEF-335 の REV-338 の I-1 と DEF-341（設計書 `doc/design/2026-11-30-beaksight-def-335-stable-button-identity-design.md` の変更履歴）: 本物の factory・Guard・Page Auditor・
// Run Coordinator で、開く中身や押したボタン自身の文字が、読み込み・時刻・押下ごとに変わる画面の点検が、構造の事実で終わる（数の上限では終わらない）。
// - 文が変わる状態も監査する（1 回ずつ）。並列度 1 と 2 のどちらでも終わる。読み取りでない要求は届かず、違反 0。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 終わらないときにテストを止める数（終わるなら届かない。届けば理由 `interaction:limit` が残る）。 */
const GUARD_PRESSES = 40;

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
let loads = 0;
const launcher = createRunLauncher();

const toggle = (name: string, id: string, content: string): string =>
  `<button type="button" data-toggle aria-expanded="false" aria-controls="${id}">${name}</button><section id="${id}" hidden>${content}</section>`;
const SCRIPT = `document.addEventListener('click', (event) => { const button = event.target.closest('button'); if (button === null) return;
  if (button.dataset.toggle !== undefined) { const open = button.getAttribute('aria-expanded') !== 'true'; button.setAttribute('aria-expanded', String(open));
    document.getElementById(button.getAttribute('aria-controls')).hidden = !open; }
  if (button.className === 'chip') { button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    document.getElementById('s').textContent = [...document.querySelectorAll('.chip[aria-pressed=true]')].map((chip) => chip.textContent).join('と') || 'すべて'; }
  if (button.id === 'count') button.textContent = '押した数 ' + (Number(button.textContent.slice(5)) + 1);
  if (button.id === 'turn') button.textContent = ['赤', '青', '黄', '緑'][(['赤', '青', '黄', '緑'].indexOf(button.textContent) + 1) % 4]; });
  const more = document.getElementById('more'); let shown = 0;
  if (more !== null) more.addEventListener('click', () => { shown += 1; more.className = 'p' + (shown % 2); document.getElementById('h').textContent = '結果 ' + shown + ' 件';
    document.getElementById('sum').textContent = '合計 ' + shown; const row = document.createElement('button'); row.type = 'button'; row.textContent = '項目 ' + shown; document.getElementById('rows').append(row); });
  document.addEventListener('click', (event) => { const button = event.target.closest('[data-next]'); if (button === null || button.getAttribute('aria-expanded') === 'true') return;
    button.setAttribute('aria-expanded', 'true'); const [name, ...rest] = button.dataset.next.split(','); const next = document.createElement('button'); next.type = 'button';
    next.textContent = name; if (rest.length > 0) { next.dataset.next = rest.join(','); next.setAttribute('aria-expanded', 'false'); } button.after(next); });
  const clock = document.getElementById('c'); if (clock !== null) setInterval(() => { clock.textContent = String(Date.now()); }, 100);`;
const BODIES: Readonly<Record<string, () => string>> = {
  '/clock': () => toggle('案内', 'panel', '<p id="c">0</p>') + toggle('ほか', 'other', '<p>固定</p>'),
  '/perload': () => toggle('案内', 'panel', `<p>本日 ${String(loads)} 件目</p><script>window.x=${String(loads)}</script>`) + toggle('ほか', 'other', '<p>固定</p>'),
  '/chips': () => `${[1, 2, 3, 4, 5].map((name) => `<button type="button" class="chip" aria-pressed="false" aria-controls="results">条件 ${String(name)}</button>`).join('')
  }<section id="results"><p id="s">すべて</p></section>`,
  // 押すと、ほかのボタンの文字・見出しの件数が変わり、違う名前のボタンが増え続ける。
  '/grow': () => '<h2 id="h">結果 0 件</h2><button type="button" id="more">もっと見る</button><button type="button" id="sum">合計 0</button><div id="rows"></div>',
  // 終わる形: 開いた先で現れた別のボタンを押して深くなるメニュー（同じ形でも、終わりまで広げる）。
  '/menu': () => '<button type="button" data-next="二,三,四,終わり" aria-expanded="false">一</button>',
  '/texts': () => `<button type="button" id="count">押した数 0</button><button type="button" id="turn">赤</button>${toggle('ほか', 'other', '<p>固定</p>')}`,
};

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    loads += 1;
    const body = BODIES[url]?.();
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' })
      .end(body === undefined ? '' : `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>作り</title></head><body><main><h1>作り</h1>${body}</main><script>${SCRIPT}</script></body></html>`);
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-opened-ends-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

describe('DEF-335 REV-338 and DEF-341: the nested presses end by the facts of the structure', () => {
  // 並列度 2 は、画面を並べて読んでも終わることを、文字が変わるボタンの画面で確かめる。
  it.each([
    ['/clock', 1, 4], ['/perload', 1, 4], ['/chips', 1, 10], ['/texts', 1, 5], ['/texts', 2, 5], ['/grow', 1, 2], ['/grow', 2, 2], ['/menu', 1, 4],
  ] as const)('ends %s (P=%d), and audits the %d opened states', async (path, parallelism, audited) => {
    requests = [];
    const config = createTestConfig(server.origin, path, {
      crawl: { minNavigationIntervalMs: 50, maxInteractionsPerPage: GUARD_PRESSES },
      viewports: { stressWidths: [] },
      audit: { performance: false, screenshots: false, accessibility: false, interactions: true },
      output: { directory: join(workDirectory, `${path.slice(1)}-${String(parallelism)}`) },
    });
    const result = await new RunCoordinator({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      config,
      launchBrowser: launcher.launcher,
      createSafetyLedger: () => new SafetyLedger(),
      clock: SYSTEM_CLOCK,
      outputDirectory: config.output.directory,
      pageWorkParallelism: parallelism,
    }).run();
    const pages: PageAuditResult[] = [];
    for (let index = 0; index < result.pages.length; index += 1) {
      pages.push(await result.pages.decode(index));
    }
    const interactions = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : [])));
    const depths = interactions.map(({ pressTrail }) => pressTrail?.length ?? 0);
    console.info(`[DEF-341] ${path} P=${String(parallelism)} loads ${String(requests.filter(({ url }) => url === path).length)} interactions ${String(interactions.length)} depth ${String(Math.max(...depths))}`
      + ` audited ${String(interactions.filter(({ openedState }) => openedState?.status === 'AUDITED').length)}`);
    expect(pages.flatMap(({ incompleteReasons }) => incompleteReasons.map(({ detail }) => detail))).toEqual([]);
    expect(interactions.length).toBeLessThan(GUARD_PRESSES);
    expect(interactions.filter(({ openedState }) => openedState?.status === 'AUDITED').length).toBe(audited);
    expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
    expect(result.run.safety.invariantViolationCount).toBe(0);
  });
});
