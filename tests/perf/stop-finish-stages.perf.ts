// Q45（DEF-427）: 点検の Run を途中で止めてから、止まりきる（`executeAuditRun` が返る）までの終わりの処理の段ごとの時間（測りの記録の `RUN_FINISH`）を、
// 200 画面の fixture（`fixtures/perf200-site.ts`）で、止めるまでのページの数を変えて測る手動の入口。普通のテストの組には入れない（`.perf.ts`）。
//
// 流し方（1 回に 1 本。ブラウザは同時に 1 本。並列度は 1）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> BEAKSIGHT_PERF_STOP_AFTER=20 npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/stop-finish-stages.perf.ts
// - 出力: `<出力>/stop<N>-<回>.json`（段ごとの ms と、止めた時刻からの終わりの時刻、ページ・report.html・バンドルの大きさ）。
// - 端末のメモリの使用が 75% を超えたら、止める印を付けて早めに止め、そのことを記録する。
// - 本物のサイトには接続しない（127.0.0.1 の fixture のサーバだけ）。
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatePerf200Site, PERF200_START_PATH } from '../../fixtures/perf200-site.js';
import { startFixtureServer } from '../../fixtures/server.js';
import { executeAuditRun } from '../../src/orchestration/audit-run.js';
import { DEBUG_TIMING_FILE_NAME } from '../../src/core/debug-timing.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const STOP_AFTER = Number(process.env.BEAKSIGHT_PERF_STOP_AFTER);
/** ページの読み込みの最小の間隔（ms。PERF-04 の測りと同じ短い値）。 */
const INTERVAL_MS = 400;
const MEMORY_LIMIT_RATIO = 0.75;

const memoryUsedRatio = (): number => 1 - freemem() / totalmem();

/** フォルダの下のファイルの数と大きさの合計（byte）。 */
async function sizeUnder(directory: string): Promise<{ readonly files: number; readonly bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      files += 1;
      bytes += (await stat(join(entry.parentPath, entry.name))).size;
    }
  }
  return { files, bytes };
}

describe.skipIf(OUTPUT === undefined || !Number.isSafeInteger(STOP_AFTER))('Q45: the finish stages after a stop (manual)', () => {
  it('stops the 200-page fixture Run after the given number of pages, and records the time of each finish stage', async () => {
    const output = OUTPUT as string;
    await mkdir(output, { recursive: true });
    expect(memoryUsedRatio(), 'the machine already uses more than 75% of its memory').toBeLessThan(MEMORY_LIMIT_RATIO);
    generatePerf200Site();
    const server = await startFixtureServer({ siteMetadata: false });
    const launcher = createRunLauncher();
    const controller = new AbortController();
    const runOutput = join(output, `stop${String(STOP_AFTER)}-${String(Date.now())}`);
    let maxMemoryRatio = memoryUsedRatio();
    let memoryStop = false;
    let stoppedAtMs: number | null = null;
    const stop = (): void => {
      if (!controller.signal.aborted) {
        stoppedAtMs = Date.now();
        controller.abort();
      }
    };
    const watch = setInterval(() => {
      const ratio = memoryUsedRatio();
      maxMemoryRatio = Math.max(maxMemoryRatio, ratio);
      if (ratio > MEMORY_LIMIT_RATIO) {
        memoryStop = true;
        stop();
      }
    }, 1_000);
    try {
      const config = createTestConfig(server.origin, PERF200_START_PATH, {
        crawl: { minNavigationIntervalMs: INTERVAL_MS },
        output: { directory: runOutput },
      });
      const outcome = await executeAuditRun(config, {
        launchBrowser: launcher.launcher,
        clock: SYSTEM_CLOCK,
        stopSignal: controller.signal,
        debugTimingSwitch: async () => true,
        createRunCoordinator: (dependencies) => new RunCoordinator({
          ...dependencies,
          pageWorkParallelism: 1,
          onProgress: (report) => {
            dependencies.onProgress?.(report);
            if (report.pagesFinished >= STOP_AFTER) {
              stop();
            }
          },
        }),
      }, { startNew: true });
      const returnedAtMs = Date.now();
      expect(outcome.kind).toBe('RAN');
      if (outcome.kind !== 'RAN') return;
      const lines = (await readFile(join(outcome.runDirectory, DEBUG_TIMING_FILE_NAME), 'utf8'))
        .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Record<string, unknown>);
      const finish = lines.filter(({ point }) => point === 'RUN_FINISH');
      const stopAt = Number(finish.find(({ part }) => part === 'STOP_REQUESTED')?.atMs);
      const lastNonFinish = lines.filter(({ point }) => point !== 'RUN_FINISH' && point !== 'CHECKPOINT_SAVE')
        .reduce((max, { atMs }) => Math.max(max, Number(atMs)), 0);
      const runFiles = await readdir(outcome.runDirectory, { withFileTypes: true });
      const fileSize = async (name: string): Promise<number> => (await stat(join(outcome.runDirectory, name))).size;
      const bundles = runFiles.filter((entry) => entry.isFile() && entry.name.endsWith('.zip'));
      const report = {
        stopAfter: STOP_AFTER,
        memoryStop,
        maxMemoryPercent: Math.round(maxMemoryRatio * 100),
        runStatus: outcome.runStatus,
        audited: outcome.summary.coverage.audited,
        stopToReturnMs: stoppedAtMs === null ? null : returnedAtMs - stoppedAtMs,
        lastPageLineAfterStopMs: lastNonFinish - stopAt,
        stages: finish.map(({ part, ms, atMs, counts }) => ({
          part, ms: ms ?? null, endAfterStopMs: Number(atMs) - stopAt, ...(counts === undefined ? {} : { counts }),
        })),
        sizes: {
          pages: await sizeUnder(join(outcome.runDirectory, 'pages')),
          reportHtmlBytes: await fileSize('report.html'),
          bundles: { count: bundles.length, bytes: (await Promise.all(bundles.map(({ name }) => fileSize(name)))).reduce((a, b) => a + b, 0) },
        },
      };
      await writeFile(`${runOutput}.json`, `${JSON.stringify(report, null, 1)}\n`);
      console.info(`[Q45] ${JSON.stringify(report)}`);
    } finally {
      clearInterval(watch);
      await launcher.closeAll();
      await server.close();
    }
  });
});
