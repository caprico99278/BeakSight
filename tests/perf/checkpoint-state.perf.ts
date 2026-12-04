// Q15（総合監査 C-02 の小さな直し）: 再開の保存の状態（`checkpoint/state.json`）の 1 回の保存の CPU の時間を、変更の前と後で同じ合成データで測る手動の入口。
// 普通のテストの組には入れない（`.perf.ts`）。本物の `CrawlFrontier`・`createRunCheckpoint`・`ArtifactWriter.writeCheckpointState`（伏せ字・
// `serializeArtifactJson`・`validateArtifact`・fsync・rename）を通す。
//
// 流し方（ブラウザは使わない。1 本ずつ流す）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> BEAKSIGHT_PERF_LABEL=<before か after> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/checkpoint-state.perf.ts
// - 見つけた URL が約 2,100 と約 21,000 の巡回を作り、それぞれ保存を 1 回流して温めて（スキーマのコンパイル）から、`SAMPLES` 回測る。1 回の測りは
//   `savesPerSample` 回の保存の CPU の時間（`startCpuStopwatch`。今の thread だけ。fsync の裏の thread は数えない）を回数で割ったもの
//   （Windows の CPU の時間の刻み 約 15.6 ms より十分に長くするため）。
// - 書いた `state.json` の SHA-256 を `checkpoint-state-<label>.json` に書く。前と後で同じなら、保存の中身は 1 バイトも変わらない。
// - 保存の間で巡回は変えない（実際の Run では、ページごとに見つけた約 70 の URL が増える。覚えの効かない新しい文字列は、その分だけ）。
// - 入力の URL は、検証用の Origin（`127.0.0.1`）と一般の語だけで作る。
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRunCheckpoint } from '../../src/orchestration/run-checkpoint.js';
import { ArtifactWriter } from '../../src/report/artifact-writer.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { startCpuStopwatch } from '../architecture/source-scan.js';
import { FIXTURE_RUN_ID, fixtureUrl, runSummary } from '../helpers/audit-run-fixture.js';
import { sampleCrawl, sampleIdleLoad, sampleQuietProgress } from '../helpers/run-checkpoint-samples.js';

const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const LABEL = process.env.BEAKSIGHT_PERF_LABEL;
/** 1 ページで見つける URL の数（監査の見込みの、ページ 1 つあたり約 70）。 */
const LINKS_PER_PAGE = 70;
const SAMPLES = 7;
const CASES = Object.freeze([
  { name: 'urls-2100', pages: 30, savesPerSample: 10 },
  { name: 'urls-21000', pages: 300, savesPerSample: 2 },
]);

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : sorted[middle] ?? 0;
};

/** `pages` ページを監査し終えた巡回（各ページで、query のある URL を `LINKS_PER_PAGE` 個見つける）。 */
const crawlOf = (pages: number): ReturnType<typeof sampleCrawl> => sampleCrawl(Array.from({ length: pages }, (_unused, pageIndex) => ({
  status: 'AUDITED' as const,
  links: Array.from({ length: LINKS_PER_PAGE }, (_link, linkIndex) =>
    fixtureUrl(`/catalog/item-${String(pageIndex)}-${String(linkIndex)}?page=${String(linkIndex)}&sort=name&token=t${String(pageIndex)}`)),
})));

const saveOnce = async (writer: ArtifactWriter, runDirectory: string, crawl: ReturnType<typeof sampleCrawl>, pages: number): Promise<void> => {
  const startedAt = '2026-12-04T00:00:00.000Z';
  await writer.writeCheckpointState(runDirectory, createRunCheckpoint({
    state: 'IN_PROGRESS',
    runId: FIXTURE_RUN_ID,
    toolVersion: '0.1.0',
    startedAt,
    savedAt: '2026-12-04T00:05:00.000Z',
    effectiveConfig: crawl.config,
    executions: [{ startedAt, finishedAt: null, endReason: null, environment: runSummary().environment }],
    frontier: crawl.frontier.snapshot(),
    allocator: crawl.allocator.snapshot(),
    progress: sampleQuietProgress(pages),
    safetyLedgerSnapshots: [new SafetyLedger().snapshot()],
    siteMetadata: null,
    load: sampleIdleLoad(),
    completedPageIds: [],
  }));
};

describe('Q15: the manual measurement of one checkpoint state save', () => {
  it('measures each size and writes the medians, the ranges and the state.json hashes', async () => {
    if (OUTPUT === undefined || LABEL === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT and BEAKSIGHT_PERF_LABEL are required');
    const root = await mkdtemp(join(tmpdir(), 'beaksight-q15-'));
    const results = [];
    try {
      for (const { name, pages, savesPerSample } of CASES) {
        const crawl = crawlOf(pages);
        const runDirectory = join(root, name, FIXTURE_RUN_ID);
        const writer = new ArtifactWriter({ urlSecretRedaction: true });
        await saveOnce(writer, runDirectory, crawl, pages);
        const cpuMs: number[] = [];
        for (let sample = 0; sample < SAMPLES; sample += 1) {
          const stopwatch = startCpuStopwatch();
          for (let save = 0; save < savesPerSample; save += 1) {
            await saveOnce(writer, runDirectory, crawl, pages);
          }
          cpuMs.push(stopwatch.elapsedMs() / savesPerSample);
        }
        const written = await readFile(join(runDirectory, 'checkpoint', 'state.json'));
        results.push({
          name,
          urls: crawl.frontier.entries().length,
          bytes: written.length,
          samples: SAMPLES,
          savesPerSample,
          cpuMsPerSave: cpuMs,
          medianMs: median(cpuMs),
          minMs: Math.min(...cpuMs),
          maxMs: Math.max(...cpuMs),
          stateSha256: createHash('sha256').update(written).digest('hex'),
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(results).toHaveLength(CASES.length);
    await mkdir(OUTPUT, { recursive: true });
    await writeFile(join(OUTPUT, `checkpoint-state-${LABEL}.json`), `${JSON.stringify({ label: LABEL, results }, null, 2)}\n`, 'utf8');
  });
});
