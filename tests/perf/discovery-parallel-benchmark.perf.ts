// PERF-06 の D8（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 8 章）: 公開の画面の組（`tests/helpers/discovery-parallel-site.ts`）の
// 操作のさがしを、本物の factory・Guard・発見の流れで P=1 と P=2 に 1 回ずつ動かし、所要などを測る手動の入口。普通のテストの組には入れない（`.perf.ts`）。
//
// 流し方（ブラウザは同時に 1 本。P=1 の後に P=2）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/discovery-parallel-benchmark.perf.ts
// - 測る値: 所要、BeakSight 自身の文書の読み込み（query なし）の隣どうしの間隔の最小（サーバの記録）、文書の要求の数（移動の数）、読んだ画面の数、意味の違い
//   （`tests/helpers/discovery-meaning.ts`）、端末のメモリの使用率の最大。結果は出力のフォルダの `discovery-parallel.json`。
// - 端末のメモリの使用が 70% を超えたら、P=2 を流さずに止めたことを記録する。本物のサイトには接続しない（127.0.0.1 の fixture のサーバだけ）。
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { coverageSafetySiteHandler, type CoverageSafetyArrival } from '../helpers/coverage-safety-site.js';
import { discoveryMeaningDifferences, discoveryMeaningOf } from '../helpers/discovery-meaning.js';
import { discoveryParallelScenes, ownDocumentGapsOf, runParallelDiscovery } from '../helpers/discovery-parallel-site.js';
import { settleLateDeliveries, startLoopbackHttpServer } from '../helpers/loopback-server.js';

/** 端末のメモリの使用の上限。 */
const MEMORY_LIMIT_RATIO = 0.7;
const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const LATE_REQUEST_WAIT_MS = 1_000;

const memoryRatio = (): number => 1 - freemem() / totalmem();

describe('PERF-06 D8: the manual measurement of the parallel discovery', () => {
  it('measures P=1 and P=2 once each', async () => {
    if (OUTPUT === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT is required');
    await mkdir(OUTPUT, { recursive: true });
    const arrivals: CoverageSafetyArrival[] = [];
    const server = await startLoopbackHttpServer(coverageSafetySiteHandler(arrivals, discoveryParallelScenes));
    const work = await mkdtemp(join(tmpdir(), 'beaksight-discovery-parallel-perf-'));
    let maxMemory = memoryRatio();
    const watch = setInterval(() => { maxMemory = Math.max(maxMemory, memoryRatio()); }, 1_000);
    const rows: Record<string, unknown>[] = [];
    const meanings = [];
    try {
      for (const parallelism of [1, 2]) {
        if (memoryRatio() > MEMORY_LIMIT_RATIO) {
          rows.push({ parallelism, stopped: 'MEMORY', memoryRatio: memoryRatio() });
          break;
        }
        arrivals.length = 0;
        const run = await runParallelDiscovery({
          launch: () => launchHeadlessChromium(), origin: server.origin, outputDirectory: join(work, `p${String(parallelism)}`), parallelism,
          jobId: `job-perf-p${String(parallelism)}`,
        });
        await settleLateDeliveries(LATE_REQUEST_WAIT_MS, server);
        const gaps = ownDocumentGapsOf(arrivals).map(({ gapMs }) => gapMs);
        meanings.push(discoveryMeaningOf(run.meaningRun));
        rows.push({
          parallelism, endReason: run.document.endReason, elapsedMs: run.elapsedMs,
          readPages: run.document.pages.filter((page) => page.state === 'READ').length,
          documentRequests: arrivals.filter(({ dest }) => dest === 'document').length,
          ownDocumentLoads: gaps.length + 1, minimumOwnGapMs: Math.min(...gaps),
        });
      }
    } finally {
      clearInterval(watch);
      await server.close();
      await rm(work, { recursive: true, force: true });
    }
    const [serial, parallel] = meanings;
    const differences = serial === undefined || parallel === undefined ? null : discoveryMeaningDifferences(serial, parallel);
    await writeFile(join(OUTPUT, 'discovery-parallel.json'), `${JSON.stringify({ rows, meaningDifferences: differences, maxMemoryRatio: maxMemory }, null, 2)}\n`, 'utf8');
    expect(rows.length).toBeGreaterThan(0);
  });
});
