// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 4・2 章）: 200 画面の fixture（`fixtures/perf200-site.ts`）を
// 本物の factory・Guard・Page Auditor・Run Coordinator で点検し、所要などを測る手動の入口。普通のテストの組には入れない（`.perf.ts`。専用の設定でだけ流れる）。
//
// 流し方（1 回に 1 本。ブラウザは同時に 1 本）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> BEAKSIGHT_PERF_PARALLELISM=1 npx vitest run --config tests/perf/vitest.perf.config.ts
//   BEAKSIGHT_PERF_PARALLELISM=2 で同じく。並列度 4 は、2 のときの端末のメモリの使用が 70% 未満のときだけ。
//   DEF-326: BEAKSIGHT_PERF_PARALLELISM=governor で、本番の governor（天井 4、始め 1）で流す。
//   BEAKSIGHT_PERF_PARALLELISM=compare で、出力のフォルダの `p1.json` と `p<N>.json` を意味で比べる（`compare-p<N>.json`）。
//   PERF-05 の S3（設計書 `doc/design/2026-11-26-beaksight-perf-05-page-internal-parallel-design.md` 4 章）: BEAKSIGHT_PERF_SITE=perf-parallel で 200 画面の代わりに
//   `fixtures/site/perf-parallel/` を、BEAKSIGHT_PERF_PERFORMANCE=on で性能の指標を入れて点検する。compare は、性能の Evidence の帰属・理由の違いと、指標ごとの
//   差の中央値と最大も書く（`compare-performance-p<N>.json`。値の差は合否にしない）。
// - 測る値: 所要（全体と段ごとの合計）、BeakSight 自身の文書の要求の実送信の間隔の最小（サーバの記録）、移動の数、DUP の作り直しの数（`PAGE_WORK` の `pass`）、
//   同時の Context の最大、Node の RSS の最大、端末のメモリの使用率の最大、意味（`tests/helpers/run-meaning.ts`）。Chromium のプロセス群の RSS は、外の
//   見張り（OS の一覧）で測る。
// - 端末のメモリの使用が 70% を超えたら、ブラウザを閉じて測りを止め、止めたことを記録する（完了と偽らない）。
// - 本物のサイトには接続しない（127.0.0.1 の fixture のサーバだけ）。
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { cpus, freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  expectedPerf200Pages,
  generatePerf200Site,
  PERF200_SELF_MOVE_TARGET_PATH,
  PERF200_START_PATH,
} from '../../fixtures/perf200-site.js';
import { startFixtureServer } from '../../fixtures/server.js';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { PRODUCTION_RUN_LANES } from '../../src/core/run-lane-governor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf, type RunMeaning } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** ページの読み込みの最小の間隔（ms。設計書 2 章のテストの短い値）。 */
const INTERVAL_MS = 400;
/** 端末のメモリの使用の上限（設計書 2 章）。 */
const MEMORY_LIMIT_RATIO = 0.7;
const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const MODE = process.env.BEAKSIGHT_PERF_PARALLELISM;
/** PERF-05 の S3: `perf-parallel` で、200 画面の代わりに `fixtures/site/perf-parallel/`（17 画面）を点検する。 */
const SITE = process.env.BEAKSIGHT_PERF_SITE === 'perf-parallel' ? 'perf-parallel' : 'perf200';
/** PERF-05 の S3: `on` で、性能の指標（`audit.performance`）を入れて点検する。 */
const PERFORMANCE = process.env.BEAKSIGHT_PERF_PERFORMANCE === 'on';
const PERF_PARALLEL_START_PATH = '/perf-parallel/index.html';
/** perf-parallel の、画面が自分で移る画面と移った先（移る時機で結果が揺れるので比べない）。 */
const PERF_PARALLEL_SELF_MOVE_PATHS = ['/perf-parallel/self-move.html', '/perf-parallel/self-move-target.html'] as const;
/** PERF-05 の S3: 値を比べる性能の指標。 */
const PERFORMANCE_METRICS = ['LCP', 'FCP', 'CLS', 'TTFB', 'INP', 'navigationDuration', 'domContentLoadedEventEnd', 'loadEventEnd', 'observedForMs'] as const;

/** PERF-05 の S3: 1 ページ・1 viewport の性能の Evidence の帰属（状態 ID はページ ID を `PAGE` に置き換えた形と、自分のページと viewport の読み込みか）と理由と値。 */
interface PerformanceRow {
  readonly key: string;
  readonly stateId: string | null;
  readonly ownState: boolean;
  readonly status: string;
  readonly reason: string;
  readonly values: Readonly<Record<string, number | null>>;
}

function performanceRowsOf(pages: readonly PageAuditResult[], origin: string): readonly PerformanceRow[] {
  return pages.flatMap((page) => page.evidence.flatMap((record): PerformanceRow[] => {
    if (record.type !== 'performance') {
      return [];
    }
    const { payload } = record;
    const vital = (name: 'LCP' | 'FCP' | 'CLS' | 'TTFB' | 'INP'): number | null => payload.webVitals?.[name].value ?? null;
    return [{
      key: `${page.pageUrl.slice(origin.length)} ${record.viewport ?? '-'}`,
      stateId: record.capture === undefined ? null : record.capture.stateId.split(page.pageId).join('PAGE'),
      ownState: record.capture?.stateId.startsWith(`${page.pageId}:${record.viewport ?? '-'}:`) === true,
      status: payload.status,
      reason: payload.reason,
      values: {
        LCP: vital('LCP'), FCP: vital('FCP'), CLS: vital('CLS'), TTFB: vital('TTFB'), INP: vital('INP'),
        navigationDuration: payload.navigationTiming?.duration ?? null,
        domContentLoadedEventEnd: payload.navigationTiming?.domContentLoadedEventEnd ?? null,
        loadEventEnd: payload.navigationTiming?.loadEventEnd ?? null,
        observedForMs: payload.observedForMs ?? null,
      },
    }];
  })).sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** PERF-05 の S3: 2 つの Run の性能の Evidence の帰属と理由の違いと、指標ごとの差（右 − 左）の中央値と絶対値の最大。 */
function comparePerformance(left: readonly PerformanceRow[], right: readonly PerformanceRow[]): Record<string, unknown> {
  const rightOf = new Map(right.map((row) => [row.key, row]));
  const attributionDifferences: string[] = [];
  const deltas: Record<string, number[]> = Object.fromEntries(PERFORMANCE_METRICS.map((metric) => [metric, []]));
  for (const row of left) {
    const other = rightOf.get(row.key);
    if (other === undefined) {
      attributionDifferences.push(`${row.key}: only in the left Run`);
      continue;
    }
    for (const field of ['stateId', 'ownState', 'status', 'reason'] as const) {
      if (row[field] !== other[field]) {
        attributionDifferences.push(`${row.key} ${field}: ${String(row[field])} != ${String(other[field])}`);
      }
    }
    for (const metric of PERFORMANCE_METRICS) {
      const a = row.values[metric];
      const b = other.values[metric];
      if (typeof a === 'number' && typeof b === 'number') {
        deltas[metric]?.push(b - a);
      } else if (a !== b) {
        attributionDifferences.push(`${row.key} ${metric}: observed ${String(a !== null)} != ${String(b !== null)}`);
      }
    }
  }
  const leftKeys = new Set(left.map(({ key }) => key));
  attributionDifferences.push(...right.filter(({ key }) => !leftKeys.has(key)).map(({ key }) => `${key}: only in the right Run`));
  const median = (values: readonly number[]): number | null => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length === 0 ? null : ((sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) + (sorted[Math.ceil((sorted.length - 1) / 2)] ?? 0)) / 2;
  };
  const metricOf = (rows: readonly PerformanceRow[], metric: string): number | null =>
    median(rows.flatMap(({ values }) => (typeof values[metric] === 'number' ? [values[metric]] : [])));
  return {
    rows: { left: left.length, right: right.length },
    partial: { left: left.filter(({ status }) => status === 'PARTIAL').length, right: right.filter(({ status }) => status === 'PARTIAL').length },
    attributionDifferences,
    metrics: Object.fromEntries(PERFORMANCE_METRICS.map((metric) => [metric, {
      pairs: deltas[metric]?.length ?? 0,
      medianLeft: metricOf(left, metric),
      medianRight: metricOf(right, metric),
      medianDelta: median(deltas[metric] ?? []),
      maxAbsDelta: (deltas[metric] ?? []).reduce((max, delta) => Math.max(max, Math.abs(delta)), 0),
    }])),
  };
}

const memoryUsedRatio = (): number => 1 - freemem() / totalmem();

/** PERF-09 の G0（設計書 `doc/design/2026-11-26-beaksight-perf-09-lane-governor-design.md` 5 章）: 端末の資源を記録する間隔（ms）。 */
const SAMPLE_INTERVAL_MS = 5_000;

/** PERF-09 の G0: 端末の全部の CPU の、待ち（idle）と合計の時間（ms）。 */
function cpuTimes(): { readonly idle: number; readonly total: number } {
  return cpus().reduce((sum, { times }) => ({
    idle: sum.idle + times.idle,
    total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
  }), { idle: 0, total: 0 });
}

/** PERF-09 の G0: headless の Chromium のプロセス群の WorkingSet の合計（MB。OS の一覧 `tasklist` から。取れなければ null）。 */
function chromiumWorkingSetMb(): Promise<{ readonly mb: number; readonly processes: number } | null> {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq chrome-headless-shell.exe', '/FO', 'CSV', '/NH'], { windowsHide: true }, (error, stdout) => {
      if (error !== null) {
        resolve(null);
        return;
      }
      const rows = stdout.split(/\r?\n/u).filter((line) => line.startsWith('"'));
      const kb = rows.reduce((sum, line) => sum + Number((line.split('","').at(-1) ?? '').replaceAll(/\D/gu, '')), 0);
      resolve({ mb: Math.round(kb / 1_024), processes: rows.length });
    });
  });
}

/** PERF-09 の G0: 5 秒ごとの 1 行。 */
interface ResourceSample {
  readonly atS: number;
  readonly cpuPercent: number;
  readonly loopDelayMeanMs: number;
  readonly loopDelayP99Ms: number;
  readonly loopDelayMaxMs: number;
  readonly memoryPercent: number;
  readonly chromiumWorkingSetMb: number | null;
  readonly chromiumProcesses: number | null;
  readonly nodeRssMb: number;
  readonly contexts: number;
}

/** PERF-09 の G0: 値の一覧の分位（0〜1）。 */
function quantile(values: readonly number[], q: number): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? null;
}

/** PERF-09 の G0: 記録の値ごとの中央値・95%・最大。 */
function sampleSummaryOf(samples: readonly ResourceSample[]): Record<string, unknown> {
  const fields = ['cpuPercent', 'loopDelayMeanMs', 'loopDelayP99Ms', 'loopDelayMaxMs', 'memoryPercent', 'chromiumWorkingSetMb', 'nodeRssMb', 'contexts'] as const;
  return Object.fromEntries(fields.map((field) => {
    const values = samples.flatMap((sample) => (typeof sample[field] === 'number' ? [sample[field]] : []));
    return [field, { median: quantile(values, 0.5), p95: quantile(values, 0.95), max: values.length === 0 ? null : Math.max(...values) }];
  }));
}

/** 出力のフォルダの下の `debug-timing.jsonl`（Run のフォルダの中）を探す。 */
async function debugTimingLinesUnder(directory: string): Promise<readonly Record<string, unknown>[]> {
  const entries = await readdir(directory, { recursive: true, encoding: 'utf8' });
  const file = entries.find((entry) => entry.endsWith('debug-timing.jsonl'));
  if (file === undefined) {
    return [];
  }
  const text = await readFile(join(directory, file), 'utf8');
  return text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 測りの記録の、点と区分ごとの ms の合計と回数（並列では壁の時計の所要より大きくなる）。 */
function stageTotalsOf(lines: readonly Record<string, unknown>[]): Record<string, { readonly totalMs: number; readonly count: number }> {
  const totals: Record<string, { totalMs: number; count: number }> = {};
  for (const line of lines) {
    if (typeof line.ms !== 'number') continue;
    const key = `${String(line.point)}${typeof line.part === 'string' ? `:${line.part}` : ''}`;
    const total = totals[key] ?? { totalMs: 0, count: 0 };
    total.totalMs += line.ms;
    total.count += 1;
    totals[key] = total;
  }
  return Object.fromEntries(Object.entries(totals).sort(([a], [b]) => (a < b ? -1 : 1)));
}

describe.skipIf(OUTPUT === undefined || MODE === undefined)('PERF-04: the 200-page benchmark (manual)', () => {
  it.skipIf(MODE === 'compare')('audits the 200-page fixture site with the given page work parallelism', async () => {
    // DEF-326: `governor` は、本番の求め（天井 4 と本物の読み取りの governor）で流す（出力は `pgovernor*`）。
    const lanes = MODE === 'governor' ? PRODUCTION_RUN_LANES : null;
    const parallelism = lanes?.parallelism ?? Number(MODE);
    const runName = `p${lanes === null ? String(parallelism) : 'governor'}`;
    expect(Number.isSafeInteger(parallelism) && parallelism >= 1).toBe(true);
    const output = OUTPUT as string;
    await mkdir(output, { recursive: true });
    const memoryAtStart = memoryUsedRatio();
    expect(memoryAtStart, 'the machine already uses more than 70% of its memory').toBeLessThan(MEMORY_LIMIT_RATIO);
    const site = generatePerf200Site();
    const server = await startFixtureServer({ siteMetadata: false, recordArrival: true });
    const launcher = createRunLauncher();
    const runDirectory = join(output, `${runName}-run`);
    // 見張り: 同時の Context の数・端末のメモリ・Node の RSS。
    let maxContexts = 0;
    let maxMemoryRatio = memoryAtStart;
    let maxNodeRssBytes = 0;
    let memoryStop: { readonly atMs: number; readonly ratio: number } | null = null;
    const startedAt = Date.now();
    const watch = setInterval(() => {
      maxContexts = Math.max(maxContexts, launcher.browsers.reduce((sum, browser) => sum + (browser.isConnected() ? browser.contexts().length : 0), 0));
      maxNodeRssBytes = Math.max(maxNodeRssBytes, process.memoryUsage().rss);
      const ratio = memoryUsedRatio();
      maxMemoryRatio = Math.max(maxMemoryRatio, ratio);
      if (ratio > MEMORY_LIMIT_RATIO && memoryStop === null) {
        memoryStop = { atMs: Date.now() - startedAt, ratio };
        void launcher.closeAll();
      }
    }, 250);
    // PERF-09 の G0: 5 秒ごとに CPU・event loop の遅れ・メモリ・Chromium の WorkingSet・Node の RSS を記録する。
    const samples: ResourceSample[] = [];
    const loopDelay = monitorEventLoopDelay({ resolution: 20 });
    loopDelay.enable();
    let previousCpu = cpuTimes();
    const sampler = setInterval(() => {
      const cpu = cpuTimes();
      const totalDelta = cpu.total - previousCpu.total;
      const cpuPercent = totalDelta <= 0 ? 0 : Math.round((1 - (cpu.idle - previousCpu.idle) / totalDelta) * 1_000) / 10;
      previousCpu = cpu;
      const toMs = (ns: number): number => Math.round(ns / 1e5) / 10;
      const base = {
        atS: Math.round((Date.now() - startedAt) / 1_000),
        cpuPercent,
        loopDelayMeanMs: toMs(loopDelay.mean),
        loopDelayP99Ms: toMs(loopDelay.percentile(99)),
        loopDelayMaxMs: toMs(loopDelay.max),
        memoryPercent: Math.round(memoryUsedRatio() * 1_000) / 10,
        nodeRssMb: Math.round(process.memoryUsage().rss / 1_048_576),
        contexts: launcher.browsers.reduce((sum, browser) => sum + (browser.isConnected() ? browser.contexts().length : 0), 0),
      };
      loopDelay.reset();
      void chromiumWorkingSetMb().then((chromium) => {
        samples.push({ ...base, chromiumWorkingSetMb: chromium?.mb ?? null, chromiumProcesses: chromium?.processes ?? null });
      });
    }, SAMPLE_INTERVAL_MS);
    try {
      const config = createTestConfig(server.origin, SITE === 'perf200' ? PERF200_START_PATH : PERF_PARALLEL_START_PATH, {
        crawl: { minNavigationIntervalMs: INTERVAL_MS },
        viewports: { stressWidths: [320, 768] },
        audit: { performance: PERFORMANCE },
        output: { directory: runDirectory },
      });
      const result = await new RunCoordinator({
        config,
        launchBrowser: launcher.launcher,
        createSafetyLedger: () => new SafetyLedger(),
        clock: SYSTEM_CLOCK,
        outputDirectory: config.output.directory,
        pageWorkParallelism: parallelism,
        ...(lanes === null ? {} : { runLaneGovernor: lanes.governor }),
        debugTimingSwitch: async () => true,
      }).run();
      const elapsedMs = Date.now() - startedAt;
      clearInterval(watch);
      clearInterval(sampler);
      loopDelay.disable();
      const pages: PageAuditResult[] = [];
      for (let index = 0; index < result.pages.length; index += 1) {
        pages.push(await result.pages.decode(index));
      }
      const observations = server.getRequestObservations();
      const counters = server.getCounters();
      // BeakSight 自身の文書の要求（サイト自身の移動の先を除く）の、受けた順の隣どうしの間隔。
      const selfMoveTargets: readonly string[] = SITE === 'perf200' ? [PERF200_SELF_MOVE_TARGET_PATH] : [PERF_PARALLEL_SELF_MOVE_PATHS[1]];
      const documents = observations.filter(({ documentRequest, pathname }) => documentRequest === true && !selfMoveTargets.includes(pathname));
      const gaps = documents.slice(1).map((observation, index) => ({
        between: `${documents[index]?.pathname ?? ''} -> ${observation.pathname}`,
        gapMs: (observation.receivedAtMs ?? Number.NaN) - (documents[index]?.receivedAtMs ?? Number.NaN),
      }));
      const lines = await debugTimingLinesUnder(runDirectory);
      const pageWorks = lines.filter(({ point }) => point === 'PAGE_WORK');
      const passOf = (line: Record<string, unknown>): number => Number((line.counts as Record<string, number> | undefined)?.pass ?? 1);
      // 期待の集合（生成器の一覧から）と比べる。
      const pathOf = (url: string): string => url.slice(server.origin.length);
      const audited = new Set(pages.map(({ pageUrl }) => pathOf(pageUrl)));
      const { required, optional } = expectedPerf200Pages(site);
      const known = new Set([...required, ...optional].map(({ path }) => path));
      const depthOf = new Map(pages.map((page) => [pathOf(page.pageUrl), {
        depth: page.sameness?.depth ?? 'FULL',
        sameAs: page.sameness === undefined ? null : pathOf(pages.find(({ pageId }) => pageId === page.sameness?.sameAs)?.pageUrl ?? ''),
      }]));
      const excludesPage = (pageUrl: string): boolean => (SITE === 'perf200'
        ? pageUrl.endsWith(PERF200_SELF_MOVE_TARGET_PATH) : PERF_PARALLEL_SELF_MOVE_PATHS.some((path) => pageUrl.endsWith(path)));
      const meaning = runMeaningOf({ result, pages }, { excludesPage });
      const performance = performanceRowsOf(pages.filter(({ pageUrl }) => !excludesPage(pageUrl)), server.origin);
      const report = {
        site: SITE,
        performanceAudit: PERFORMANCE,
        parallelism,
        governor: lanes !== null,
        laneCaps: lines.filter(({ point }) => point === 'LANE_CAP').map(({ atMs, part, counts }) => ({ atMs, part, counts })),
        interactionLoads: pages.reduce((sum, page) => sum + page.evidence.filter((record) => record.type === 'safety' && record.payload.load.kind === 'INTERACTION').length, 0),
        interactionsReused: pages.reduce((sum, page) => sum + page.evidence.filter((record) => record.type === 'interaction' && record.payload.reusedFrom !== undefined).length, 0),
        seed: site.seed,
        completed: memoryStop === null,
        memoryStop,
        runStatus: result.run.runStatus,
        elapsedMs,
        pages: pages.length,
        load: result.run.load,
        documentRequests: documents.length,
        minimumDocumentGapMs: Math.min(...gaps.map(({ gapMs }) => gapMs)),
        documentGapsBelowInterval: gaps.filter(({ gapMs }) => !(gapMs >= INTERVAL_MS)),
        nonReadRequests: observations.filter(({ method }) => !READ_METHODS.has(method)).length
          + counters.post + counters.put + counters.patch + counters.delete + counters.options + counters.other + counters.webSocketUpgrade,
        invariantViolationCount: result.run.safety.invariantViolationCount,
        pageWorks: pageWorks.length,
        dupRedoPageWorks: pageWorks.filter((line) => passOf(line) > 1).length,
        maxContexts,
        maxNodeRssMb: Math.round(maxNodeRssBytes / 1_048_576),
        memoryAtStartPercent: Math.round(memoryAtStart * 100),
        maxMemoryPercent: Math.round(maxMemoryRatio * 100),
        stageTotals: stageTotalsOf(lines),
        cpuCount: cpus().length,
        resourceSamples: samples.length,
        resourceSummary: sampleSummaryOf(samples),
        expected: SITE !== 'perf200' ? null : {
          missingRequired: required.map(({ path }) => path).filter((path) => !audited.has(path)),
          foundOptional: optional.map(({ path }) => path).filter((path) => audited.has(path)),
          unexpected: [...audited].filter((path) => !known.has(path)).sort(),
          depthMismatches: site.pages.filter(({ group, role }) => group === 'B' && role === 'PAGE').flatMap(({ path, depth, sameAsPath }) => {
            const actual = depthOf.get(path);
            return actual === undefined || (actual.depth === depth && actual.sameAs === sameAsPath)
              ? [] : [`${path}: expected ${depth} ${sameAsPath ?? '-'}, got ${actual.depth} ${actual.sameAs ?? '-'}`];
          }),
          intendedFindingsWithoutAnyFinding: site.pages.filter(({ intendedFindings, path }) => intendedFindings.length > 0
            && (pages.find((page) => pathOf(page.pageUrl) === path)?.findings.length ?? 0) === 0).map(({ path }) => path),
        },
      };
      await writeFile(join(output, `${runName}.json`), `${JSON.stringify({ report, meaning, performance }, null, 1)}\n`);
      await writeFile(join(output, `${runName}-observations.json`), `${JSON.stringify(observations)}\n`);
      console.info(`[PERF-04] P=${runName.slice(1)}${JSON.stringify({ ...report, stageTotals: undefined })}`);
      expect(report.completed).toBe(true);
    } finally {
      clearInterval(watch);
      clearInterval(sampler);
      loopDelay.disable();
      // 途中で止まった回も、記録を残す（メモリの止めを含む）。
      await writeFile(join(output, `${runName}-samples.json`), `${JSON.stringify({ memoryStop, samples }, null, 1)}\n`);
      await launcher.closeAll();
      await server.close();
    }
  });

  it.skipIf(MODE !== 'compare')('compares the meaning of the serial Run with the parallel Runs', async () => {
    const output = OUTPUT as string;
    const read = async (name: string): Promise<{ readonly meaning: RunMeaning; readonly performance?: readonly PerformanceRow[] } | null> => {
      try {
        // 2 つの Run は fixture のサーバのポートが違うので、Origin を除いて比べる。指摘の fingerprint は URL（Origin）を含むので、ページの中の指摘は規則と
        // ビューポート（の数）で比べる（同じサーバの 2 つの Run を比べる結合のテストは fingerprint まで比べる）。
        const text = (await readFile(join(output, name), 'utf8')).replaceAll(/http:\/\/127\.0\.0\.1:\d+/gu, 'ORIGIN').replaceAll(/ sha256:[0-9a-f]{64}/gu, '');
        const parsed = JSON.parse(text) as { readonly meaning: RunMeaning; readonly performance?: readonly PerformanceRow[] };
        // DEF-325: Interaction の候補の ID も URL（Origin）を含む属性（formAction・href）から作るので、結果の行は候補の ID を除いて比べる（状態と理由は比べる）。
        const withoutCandidateId = (line: string): string => line.replaceAll(/interaction-candidate:sha256:[0-9a-f]{64}/gu, 'CANDIDATE');
        return {
          ...parsed,
          meaning: {
            ...parsed.meaning,
            pages: parsed.meaning.pages.map((page) => ({ ...page, interactions: page.interactions.map(withoutCandidateId).sort() })),
          },
        };
      } catch {
        return null;
      }
    };
    const serial = await read('p1.json');
    expect(serial).not.toBeNull();
    for (const parallelism of [2, 3, 4, 'governor']) {
      const parallel = await read(`p${String(parallelism)}.json`);
      if (parallel === null || serial === null) continue;
      // DEF-325: 狭い例外（片方が使い回し、もう片方が自分で確かめた候補の記録）で外した Evidence の数も残す。
      const { differences, excluded } = compareRunMeanings(serial.meaning, parallel.meaning);
      await writeFile(join(output, `compare-p${String(parallelism)}.json`), `${JSON.stringify({ differences, excluded }, null, 1)}\n`);
      console.info(`[PERF-04] P=1 vs P=${String(parallelism)}: ${String(differences.length)} differences (${String(excluded)} Evidence left out by DEF-325)`);
      if ((serial.performance?.length ?? 0) > 0 || (parallel.performance?.length ?? 0) > 0) {
        const performance = comparePerformance(serial.performance ?? [], parallel.performance ?? []);
        await writeFile(join(output, `compare-performance-p${String(parallelism)}.json`), `${JSON.stringify(performance, null, 1)}\n`);
        console.info(`[PERF-05] performance P=1 vs P=${String(parallelism)}: ${JSON.stringify(performance)}`);
      }
    }
  });
});
