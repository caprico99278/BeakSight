// PERF-07 の R4（設計書 `doc/design/2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: 見るだけの確かめ（READ の定義の 3 つのまとまり。
// `tests/helpers/read-check-parallel-site.ts`）を、ログインのない Run で P=1 と P=2 に 1 回ずつ動かし、所要などを測る手動の入口。普通のテストの組には入れない（`.perf.ts`）。
//
// 流し方（ブラウザは同時に 1 本。P=1 の後に P=2）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/read-check-parallel-benchmark.perf.ts
// - 測る値: 所要、管理画面の文書の要求の数と隣どうしの間隔の最小（サーバの記録）、意味の違い（`read-evidence-meaning.ts`）、端末のメモリの使用率の最大。結果は
//   出力のフォルダの `read-check-parallel.json`。
// - 端末のメモリの使用が 70% を超えたら、P=2 を流さずに止めたことを記録する。本物のサイトには接続しない（127.0.0.1 の fixture のサーバだけ）。
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { documentGapsOf, startReadCheckParallelSite } from '../helpers/read-check-parallel-site.js';
import { readEvidenceMeaningDifferences, type ReadEvidenceMeaning } from '../helpers/read-evidence-meaning.js';

const MEMORY_LIMIT_RATIO = 0.7;
const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;

const memoryRatio = (): number => 1 - freemem() / totalmem();

describe('PERF-07 R4: the manual measurement of the parallel READ checks', () => {
  it('measures P=1 and P=2 once each', async () => {
    if (OUTPUT === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT is required');
    await mkdir(OUTPUT, { recursive: true });
    const work = await mkdtemp(join(tmpdir(), 'beaksight-read-check-parallel-perf-'));
    let maxMemory = memoryRatio();
    const watch = setInterval(() => { maxMemory = Math.max(maxMemory, memoryRatio()); }, 1_000);
    const rows: Record<string, unknown>[] = [];
    const meanings: ReadEvidenceMeaning[] = [];
    const fixture = await startReadCheckParallelSite(() => launchHeadlessChromium(), work);
    try {
      const session = fixture.site.issueSession();
      for (const parallelism of [1, 2]) {
        if (memoryRatio() > MEMORY_LIMIT_RATIO) {
          rows.push({ parallelism, stopped: 'MEMORY', memoryRatio: memoryRatio() });
          break;
        }
        const run = await fixture.readChecksWith(parallelism, fixture.authenticationFor(session, false));
        meanings.push(run.meaning);
        rows.push({
          parallelism, endReason: run.document.endReason, elapsedMs: run.elapsedMs, checks: fixture.checks.length,
          documentRequests: run.documents.length, minimumGapMs: Math.min(...documentGapsOf(run)), nonReads: run.nonReads.length,
        });
      }
    } finally {
      clearInterval(watch);
      await fixture.close();
      await rm(work, { recursive: true, force: true });
    }
    const [serial, parallel] = meanings;
    const differences = serial === undefined || parallel === undefined ? null : readEvidenceMeaningDifferences(serial, parallel);
    await writeFile(join(OUTPUT, 'read-check-parallel.json'), `${JSON.stringify({ rows, meaningDifferences: differences, maxMemoryRatio: maxMemory }, null, 2)}\n`, 'utf8');
    expect(rows.length).toBeGreaterThan(0);
  });
});
