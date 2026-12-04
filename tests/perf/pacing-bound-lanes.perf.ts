// DEF-326・327・328（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 3 章）: 間隔の長い小さいサイトで、枠の動き・移動の数・Interaction の
// 読み込みの数・再開の後の使い回し・意味の違いを測る手動の入口。普通のテストの組には入れない（`.perf.ts`）。値は合否にしない。
//
// 流し方（ファイルを指定する。ブラウザは同時に 1 本）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> BEAKSIGHT_PERF_PACING_SITE=<shared-menu か wave> BEAKSIGHT_PERF_INTERVAL_MS=3000 BEAKSIGHT_PERF_CASES=p1,p4,governor,resume
//   npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/pacing-bound-lanes.perf.ts
// - `shared-menu`: `fixtures/site/shared-menu/`（3 画面）。`wave`: 入口（メニューなし）と、入口から見つかる 5 画面（主の画面に同じ 12 個のボタン。1 画面目は画面ごとの
//   ボタンが多く、どの画面にも、押すと同じ構造に置き換わる、画面ごとに名前の違うボタンがある。1 画面目では最後、ほかでは最初にある）。
// - どの場面も同じサーバ（同じ Origin）なので、指摘の fingerprint と候補の ID まで比べる。
// - `resume` は P=1 で途中で止めて再開する。`resume-no-adopt` は、保存の記録を使わない（DEF-328 の前の）対照。
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAuditCommand, type RunCommandDependencies } from '../../src/cli/run-command.js';
import type { PageAuditResult, RunSummary } from '../../src/core/contracts.js';
import { PRODUCTION_RUN_LANES, type RunLanes } from '../../src/core/run-lane-governor.js';
import { RunAuditMemory } from '../../src/orchestration/run-audit-memory.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { startLoopbackHttpServer } from '../helpers/loopback-server.js';
import { captureCliOutput, createRunLauncher, readJson, readRunAudit } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const SITE = process.env.BEAKSIGHT_PERF_PACING_SITE;
const INTERVAL_MS = Number(process.env.BEAKSIGHT_PERF_INTERVAL_MS ?? '3000');
const CASES = (process.env.BEAKSIGHT_PERF_CASES ?? 'p1,p4,governor,resume,resume-no-adopt').split(',');
/** 端末のメモリの使用の上限。 */
const MEMORY_LIMIT_RATIO = 0.7;

const fixedLanes = (capacity: number): RunLanes => ({ parallelism: capacity, governor: () => ({ capacity: () => capacity }) });

const WAVE_PAGES = [
  { name: 'alpha', buttons: 8, panelFirst: false, body: '<table><tr><th>名前</th><th>色</th></tr><tr><td>アルファ</td><td>赤</td></tr></table>' },
  { name: 'beta', buttons: 3, panelFirst: true, body: '<section><h2>説明</h2><h3>細かい点</h3><p>説明の文です。</p></section>' },
  { name: 'gamma', buttons: 3, panelFirst: true, body: '<ol><li>一</li><li>二</li><li>三</li></ol>' },
  { name: 'delta', buttons: 3, panelFirst: true, body: '<dl><dt>語</dt><dd>意味</dd></dl><blockquote>引用の文です。</blockquote>' },
  { name: 'epsilon', buttons: 3, panelFirst: true, body: '<figure><pre>印</pre><figcaption>図の説明です。</figcaption></figure>' },
] as const;

/** どの画面にもある、共通のメニューの主の画面のボタンの数（「メニュー」と、番号のもの。番号 1〜3 は押すと説明を開き、ほかは押しても何も変わらない）。 */
const SHARED_BUTTONS = 12;
const SHARED_HEADER = Array.from({ length: SHARED_BUTTONS - 1 }, (_, index) => {
  const number = String(index + 1);
  return index < 3
    ? `<button type="button" class="opens" id="shared-${number}" aria-expanded="false" aria-controls="shared-text-${number}">共通 ${number}</button><p id="shared-text-${number}" hidden>共通の説明 ${number}</p>`
    : `<button type="button" id="shared-${number}">共通 ${number}</button>`;
}).join(' ');

const WAVE_SCRIPT = `
document.getElementById('menu-button').addEventListener('click', (event) => {
  document.getElementById('site-menu').hidden = false;
  event.currentTarget.setAttribute('aria-expanded', 'true');
});
document.getElementById('menu-more').addEventListener('click', () => { document.getElementById('menu-detail').hidden = false; });
for (const button of document.querySelectorAll('button.opens')) {
  button.addEventListener('click', () => {
    document.getElementById(button.getAttribute('aria-controls')).hidden = false;
    button.setAttribute('aria-expanded', 'true');
  });
}
document.getElementById('panel').addEventListener('click', () => {
  document.querySelector('main').innerHTML = '<h1>共通の案内</h1><p>どの画面からも同じ案内です。</p>';
});`;

function htmlOf(title: string, body: string, script = ''): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<link rel="icon" href="data:,"><title>${title}</title><style>body { margin: 0; font: 16px/1.5 sans-serif; } main { padding: 16px; }</style></head>`
    + `<body>${body}<script>${script}</script></body></html>`;
}

async function siteFiles(): Promise<{ readonly startPath: string; readonly files: ReadonlyMap<string, string>; readonly stopAfterPages: number }> {
  if (SITE === 'shared-menu') {
    const directory = join(process.cwd(), 'fixtures', 'site', 'shared-menu');
    const files = new Map<string, string>();
    for (const name of await readdir(directory)) {
      files.set(`/shared-menu/${name}`, await readFile(join(directory, name), 'utf8'));
    }
    return { startPath: '/shared-menu/index.html', files, stopAfterPages: 1 };
  }
  // `wave-id`: path の型が同じ（番号だけ違う）5 画面。画面ごとのボタンを押すと、どの画面でも同じ構造の状態になる（開いた状態の `AUDITED` と `SAME_STRUCTURE_SEEN` の当たりを見る）。
  const sameOpenedState = SITE === 'wave-id';
  const pathOf = (index: number, name: string): string => (sameOpenedState ? `/wave/item/${String(1001 + index)}` : `/wave/${name}.html`);
  const links = WAVE_PAGES.map(({ name }, index) => `<a href="${pathOf(index, name)}">${name}</a>`).join(' ');
  const files = new Map<string, string>([['/wave/index.html', htmlOf('入口', `<main><h1>入口</h1><p>${links}</p></main>`)]]);
  for (const [pageIndex, { name, buttons, panelFirst, body }] of WAVE_PAGES.entries()) {
    const own = Array.from({ length: buttons }, (_, index) => `<button type="button">${name} の印 ${String(index + 1)}</button>`).join(' ');
    const panel = `<button type="button" id="panel">${name} の案内を開く</button>`;
    if (sameOpenedState) {
      const heading = ['', '', '<h2>小見出し</h2>', '<h3>小見出し</h3>', '<h4>小見出し</h4>'][pageIndex] ?? '';
      const script = `${WAVE_SCRIPT}
document.getElementById('panel').addEventListener('click', (event) => { event.currentTarget.textContent = '案内を開いた'; });`;
      files.set(pathOf(pageIndex, name), htmlOf(name, `<header><button type="button" id="menu-button" aria-expanded="false" aria-controls="site-menu">メニュー</button>`
        + `<nav id="site-menu" hidden>${links} <button type="button" id="menu-more">メニューの続き</button><p id="menu-detail" hidden>続きの文</p></nav> ${SHARED_HEADER}</header>`
        + `${panelFirst ? `<div>${panel}</div>` : ''}<main><h1>${name} の画面</h1>${heading}${body}${own}</main>${panelFirst ? '' : `<div>${panel}</div>`}`, script));
      continue;
    }
    files.set(pathOf(pageIndex, name), htmlOf(name, `<header><button type="button" id="menu-button" aria-expanded="false" aria-controls="site-menu">メニュー</button>`
      + `<nav id="site-menu" hidden>${links} <button type="button" id="menu-more">メニューの続き</button><p id="menu-detail" hidden>続きの文</p></nav> ${SHARED_HEADER}</header>`
      + `<main><h1>${name} の画面</h1>${body}${panelFirst ? `${panel} ${own}` : `${own} ${panel}`}</main>`, WAVE_SCRIPT));
  }
  return { startPath: '/wave/index.html', files, stopAfterPages: 2 };
}

interface DocumentRequest { readonly path: string; readonly atMs: number }

interface CaseRun {
  readonly report: Record<string, unknown>;
  readonly pages: readonly PageAuditResult[];
  readonly run: RunSummary;
  readonly findings: Awaited<ReturnType<typeof readRunAudit>>['findings'];
}

const loadsOf = (page: PageAuditResult): number => page.evidence.filter((record) => record.type === 'safety' && record.payload.load.kind === 'INTERACTION').length;

describe.skipIf(OUTPUT === undefined || SITE === undefined)('DEF-326/327/328: lanes of a pacing-bound Run (manual)', () => {
  it('measures the lanes, the loads and the meaning of the cases', async () => {
    const output = join(OUTPUT as string, `${String(SITE)}-${String(INTERVAL_MS)}`);
    await mkdir(output, { recursive: true });
    const { startPath, files, stopAfterPages } = await siteFiles();
    let documents: DocumentRequest[] = [];
    let nonReads = 0;
    const server = await startLoopbackHttpServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        nonReads += 1;
      }
      if (request.headers['sec-fetch-dest'] === 'document') {
        documents.push({ path, atMs: Date.now() });
      }
      const content = files.get(path);
      response.writeHead(content === undefined ? 404 : 200, { 'Content-Type': path.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' });
      response.end(content ?? '');
    });
    const launcher = createRunLauncher();
    let maxContexts = 0;
    let maxMemoryRatio = 0;
    const watch = setInterval(() => {
      maxContexts = Math.max(maxContexts, launcher.browsers.reduce((sum, browser) => sum + (browser.isConnected() ? browser.contexts().length : 0), 0));
      maxMemoryRatio = Math.max(maxMemoryRatio, 1 - freemem() / totalmem());
      if (maxMemoryRatio > MEMORY_LIMIT_RATIO) {
        void launcher.closeAll();
      }
    }, 100);

    /** 1 回の実行（`stop` ありは、そのページ数を終えたら止める）。 */
    const execute = async (directory: string, lanes: RunLanes | undefined, stop?: number): Promise<void> => {
      const controller = new AbortController();
      const dependencies: RunCommandDependencies = {
        launchBrowser: launcher.launcher,
        clock: SYSTEM_CLOCK,
        ...(lanes === undefined ? {} : { runLanes: lanes }),
        debugTimingSwitch: async () => true,
        ...(stop === undefined ? {} : {
          stopSignal: controller.signal,
          createRunCoordinator: (coordinatorDependencies) => new RunCoordinator({
            ...coordinatorDependencies,
            onProgress: (report) => {
              coordinatorDependencies.onProgress?.(report);
              if (report.pagesFinished === stop) {
                controller.abort();
              }
            },
          }),
        }),
      };
      const config = createTestConfig(server.origin, startPath, {
        crawl: { minNavigationIntervalMs: INTERVAL_MS },
        viewports: { stressWidths: [] },
        audit: { performance: false },
        output: { directory },
      });
      const stdout = captureCliOutput();
      const stderr = captureCliOutput();
      const code = await runAuditCommand(config, { stdout: stdout.output, stderr: stderr.output }, dependencies);
      console.info(`[DEF-326] ${directory} exit ${String(code)} ${stderr.text()}`);
    };

    const measure = async (name: string, lanes: RunLanes | undefined, resume = false): Promise<CaseRun> => {
      const directory = join(output, name);
      documents = [];
      maxContexts = 0;
      const startedAt = Date.now();
      let firstExecution: Record<string, unknown> | null = null;
      if (resume) {
        await execute(directory, lanes, stopAfterPages);
        firstExecution = { elapsedMs: Date.now() - startedAt, documents: documents.length };
        documents = [];
      }
      await execute(directory, lanes);
      const elapsedMs = Date.now() - startedAt;
      const runName = (await readdir(directory, { withFileTypes: true })).find((entry) => entry.isDirectory())?.name ?? '';
      const runDirectory = join(directory, runName);
      const { pages, findings } = await readRunAudit(runDirectory);
      const run = await readJson(join(runDirectory, 'run.json')) as RunSummary;
      const lines = (await readFile(join(runDirectory, 'debug-timing.jsonl'), 'utf8')).split('\n').filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as { point: string; part?: string; ms?: number; atMs?: number; counts?: Record<string, number> });
      const gaps = documents.slice(1).map(({ atMs }, index) => atMs - (documents[index]?.atMs ?? Number.NaN));
      const report = {
        site: SITE, name, intervalMs: INTERVAL_MS, elapsedMs, firstExecution, runStatus: run.runStatus,
        documents: documents.length, minimumGapMs: Math.min(...gaps), meanGapMs: Math.round(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length), nonReads, maxContexts, maxMemoryPercent: Math.round(maxMemoryRatio * 100),
        laneCaps: lines.filter(({ point }) => point === 'LANE_CAP').map(({ atMs, part, counts }) => ({ atMs, part, capacity: counts?.capacity })),
        pacingWaitMs: Math.round(lines.filter(({ point }) => point === 'PACING_WAIT').reduce((sum, { ms }) => sum + (ms ?? 0), 0)),
        pageWorks: lines.filter(({ point }) => point === 'PAGE_WORK').length,
        redoPageWorks: lines.filter(({ point, counts }) => point === 'PAGE_WORK' && (counts?.pass ?? 1) > 1).length,
        violations: run.safety.invariantViolationCount,
        interactionLoads: pages.reduce((sum, page) => sum + loadsOf(page), 0),
        perPage: pages.map((page) => ({
          path: page.pageUrl.slice(server.origin.length),
          depth: page.sameness?.depth ?? 'FULL',
          documents: documents.filter(({ path }) => page.pageUrl.endsWith(path)).length,
          loads: loadsOf(page),
          // 読み込んで確かめた主の画面の候補（ビューポート・候補の ID の末尾）。P=1 の一覧と比べて、重なりを数える。
          checked: page.evidence.flatMap((record) => (record.type === 'interaction' && record.payload.reusedFrom === undefined
            && record.payload.frozenReadRequests !== undefined && record.payload.pressTrail === undefined ? [`${record.viewport ?? '-'} ${record.payload.candidateId.slice(-8)}`] : [])),
          reused: page.evidence.filter((record) => record.type === 'interaction' && record.payload.reusedFrom !== undefined).length,
          opened: page.evidence.flatMap((record) => (record.type === 'interaction' && record.payload.openedState !== undefined && record.payload.reusedFrom === undefined
            ? [`${record.viewport ?? '-'} ${String(record.payload.pressTrail?.length ?? 0)} ${record.payload.candidateId.slice(-8)} ${record.payload.status} ${record.payload.openedState.status} ${record.payload.openedState.structureKey.slice(-8)}`] : [])),
        })),
      };
      await writeFile(join(output, `${name}.json`), `${JSON.stringify({ report, documents }, null, 1)}\n`);
      console.info(`[DEF-326] ${JSON.stringify(report)}`);
      return { report, pages, run, findings };
    };

    try {
      let serial: CaseRun | null = null;
      for (const name of CASES) {
        const spy = name === 'resume-no-adopt' ? vi.spyOn(RunAuditMemory.prototype, 'adoptSavedInteractions').mockImplementation(() => undefined) : null;
        const lanes = name.startsWith('p4') ? fixedLanes(4) : name === 'governor' ? PRODUCTION_RUN_LANES : undefined;
        const current = await measure(name, lanes, name.startsWith('resume'));
        spy?.mockRestore();
        serial ??= current;
        const meaningOf = (one: CaseRun) => runMeaningOf({ result: { run: one.run, findings: one.findings }, pages: one.pages });
        const comparison = compareRunMeanings(meaningOf(serial), meaningOf(current));
        await writeFile(join(output, `compare-${name}.json`), `${JSON.stringify(comparison, null, 1)}\n`);
        console.info(`[DEF-326] ${CASES[0] ?? ''} vs ${name}: ${String(comparison.differences.length)} differences, ${String(comparison.excluded)} Evidence left out`);
        expect(maxMemoryRatio).toBeLessThanOrEqual(MEMORY_LIMIT_RATIO);
      }
    } finally {
      clearInterval(watch);
      await launcher.closeAll();
      await server.close();
    }
  });
});
