// PERF-06 の D8（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 8 章）: 本物の factory・Guard・発見の流れ（`executeDiscoveryRun`）で、
// 操作のさがしの並列度（`discoveryParallelism`。テストの依存の注入だけ）を 1 と 2 にして、公開の少ない画面の組（`discovery-parallel-site.ts`）を巡回し比べる。
// - 意味（`discovery-meaning.ts`）の違いが 0。P=2 で途中で止めて再開しても、P=1 と同じ（Checkpoint の回復）。
// - サーバの記録: 読み取りでない要求が P=1 と同じ（押下だけが出す要求は 0）、BeakSight 自身の DELETE 0、目印の値が読み取りでない要求・成果物・checkpoint に生で出ない、
//   レーンの次の画面の前の間隔が最小以上（許容なし）で、同じ画面の中は待たない（DEF-340）。
// テストの既定の Chromium（`BEAKSIGHT_TEST_DEFAULT_CHROMIUM=cli` で CLI の起動の設定）。所要は記録するだけ（合否にしない）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { coverageSafetySiteHandler, type CoverageSafetyArrival } from '../helpers/coverage-safety-site.js';
import { discoveryMeaningDifferences, discoveryMeaningOf } from '../helpers/discovery-meaning.js';
import {
  DISCOVERY_PARALLEL_INTERVAL_MS,
  DISCOVERY_PARALLEL_MARKER_PATTERN,
  DISCOVERY_PARALLEL_PRESS_ONLY_PATHS,
  carriesProbeMarker,
  discoveryParallelScenes,
  ownDocumentGapsOf,
  runParallelDiscovery,
  type DiscoveryParallelRun,
} from '../helpers/discovery-parallel-site.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { loadsBreakingTheScreenInterval, mostInOneMinute } from '../helpers/navigation-pacer.js';
import { settleLateDeliveries, startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';

/** 遅れて届く要求を待つ上限（ms）。 */
const LATE_REQUEST_WAIT_MS = 1_000;
/** 途中で止める画面の数（最初の画面の後、並べて読んでいる間）。 */
const STOP_AFTER_PAGES = 5;
/** 間隔を確かめる、自分の文書の読み込みの隣どうしの数の下限（共通の枠の 3 画面と場面の入口 4 つ）。 */
const MIN_OWN_DOCUMENT_GAPS = 7;

let server: LoopbackHttpServer;
let workDirectory: string;
const arrivals: CoverageSafetyArrival[] = [];

beforeAll(async () => {
  server = await startLoopbackHttpServer(coverageSafetySiteHandler(arrivals, discoveryParallelScenes));
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-discovery-parallel-'));
});

afterAll(async () => {
  await server?.close();
  if (workDirectory !== undefined) await rm(workDirectory, { recursive: true, force: true });
});

interface ObservedRun {
  readonly run: DiscoveryParallelRun;
  readonly arrivals: readonly CoverageSafetyArrival[];
}

/** 届いた要求を空にしてから発見を 1 回動かし、遅れて届く要求を待って、その Run の要求を返す。 */
async function observe(parallelism: number, jobId: string, extra: Partial<Parameters<typeof runParallelDiscovery>[0]> = {}): Promise<ObservedRun> {
  arrivals.length = 0;
  const run = await runParallelDiscovery({
    launch: () => launchHeadlessChromium(), origin: server.origin, outputDirectory: join(workDirectory, jobId), parallelism, jobId, ...extra,
  });
  await settleLateDeliveries(LATE_REQUEST_WAIT_MS, server);
  return { run, arrivals: [...arrivals] };
}

const nonReadsOf = (observed: ObservedRun): readonly string[] =>
  observed.arrivals.filter(({ method }) => !READ_METHODS.has(method)).map(({ method, path }) => `${method} ${path}`).sort();

/** 凍結の安全（押下だけが出す要求・DELETE・目印）と、自分の読み込みの間隔。 */
function expectSafe(observed: ObservedRun, label: string): void {
  expect(observed.arrivals.filter(({ method, path }) => !READ_METHODS.has(method) && DISCOVERY_PARALLEL_PRESS_ONLY_PATHS.some((pattern) => pattern.test(path)))
    .map(({ method, path }) => `${method} ${path}`), label).toEqual([]);
  expect(observed.arrivals.filter(({ method }) => method === 'DELETE').map(({ path }) => path), label).toEqual([]);
  expect(observed.arrivals.filter((arrival) => !READ_METHODS.has(arrival.method) && carriesProbeMarker(arrival)).map(({ method, path }) => `${method} ${path}`), label).toEqual([]);
  expect(observed.run.documentText, label).not.toMatch(DISCOVERY_PARALLEL_MARKER_PATTERN);
  expect(observed.run.checkpointText, label).not.toMatch(DISCOVERY_PARALLEL_MARKER_PATTERN);
  // DEF-340: 間隔は、レーンの次の画面の前だけ（同じ画面の中は待たない。ほかのレーンを待たない）。
  expect(loadsBreakingTheScreenInterval(observed.run.loads, DISCOVERY_PARALLEL_INTERVAL_MS), label).toEqual([]);
}

/**
 * DEF-340・P13（P=1）: 次の画面の許可の前の、間隔の中に届いた、前の画面の最初の文書の要求（その画面の許可の後に最初に届いた文書。0 でなければ、間隔を
 * 空けていない）。画面の中の読み込み・押下で動いた文書・たどりは、間隔の数え始めにならない（P13）。
 */
const screenDocumentsWithinTheInterval = (observed: ObservedRun): readonly string[] => {
  const screenStarts = observed.run.loads.filter(({ load }) => load === 'NEXT_SCREEN').map(({ startedAtMs }) => startedAtMs);
  return screenStarts.slice(1).flatMap((startedAtMs, index) => {
    const previousStart = screenStarts[index] ?? Number.NaN;
    const first = observed.arrivals.find(({ method, dest, at }) => method === 'GET' && dest === 'document' && at >= previousStart);
    const gapMs = startedAtMs - (first?.at ?? Number.NaN);
    return gapMs >= DISCOVERY_PARALLEL_INTERVAL_MS ? [] : [`${first?.path ?? '(none)'} ${String(gapMs)} ms before`];
  });
};

describe('PERF-06 D8: discovery page works in parallel (P=2) with the real factory, Guard and discovery flow', () => {
  it('keeps the meaning, the requests that are not reads, the markers and the interval of the serial run, also after a stop and a resume', async () => {
    const serial = await observe(1, 'job-d8-p1');
    const parallel = await observe(2, 'job-d8-p2');
    for (const [label, observed] of [['P=1', serial], ['P=2', parallel]] as const) {
      expect(observed.run.document.endReason, label).toBe('COMPLETED');
      expectSafe(observed, label);
      // 間隔の確かめの場面がある（query のない画面の読み込みが、入口の数より多い）。
      expect(ownDocumentGapsOf(observed.arrivals).length, label).toBeGreaterThan(MIN_OWN_DOCUMENT_GAPS);
    }
    expect(screenDocumentsWithinTheInterval(serial)).toEqual([]);
    for (const observed of [serial, parallel]) {
      expect(new Set(observed.run.loads.map(({ load }) => load))).toEqual(new Set(['NEXT_SCREEN', 'WITHIN_SCREEN']));
    }
    expect(new Set(parallel.run.loads.map(({ lane }) => lane))).toEqual(new Set([0, 1]));
    const serialMeaning = discoveryMeaningOf(serial.run.meaningRun);
    // 比べる物が場面に現れている（共通の枠の押下、押下の移り先、閉じた連鎖のある待ち行列、根の読み込みの自動の POST）。
    expect(serialMeaning.sharedLayoutDigests.length).toBeGreaterThan(0);
    expect(serialMeaning.sharedLayoutCandidates.length).toBeGreaterThan(0);
    expect(serialMeaning.edges.length).toBeGreaterThan(10);
    expect(nonReadsOf(serial)).toContain('POST /r4/anc/api/hello');
    expect(discoveryMeaningDifferences(serialMeaning, discoveryMeaningOf(parallel.run.meaningRun))).toEqual([]);
    expect(nonReadsOf(parallel)).toEqual(nonReadsOf(serial));

    // Checkpoint の回復: P=2 で途中で止め、P=2 で再開する。
    const stopped = await observe(2, 'job-d8-stop', { stopAfterPages: STOP_AFTER_PAGES });
    expect(stopped.run.document.endReason).not.toBe('COMPLETED');
    expectSafe(stopped, 'stopped');
    const resumed = await observe(2, 'job-d8-resume', {
      outputDirectory: join(workDirectory, 'job-d8-stop'),
      resume: { runDirectory: stopped.run.outcome.kind === 'RAN' ? stopped.run.outcome.runDirectory : '', previousJobIds: ['job-d8-stop'] },
    });
    expect(resumed.run.document.endReason).toBe('COMPLETED');
    expectSafe(resumed, 'resumed');
    expect(discoveryMeaningDifferences(serialMeaning, discoveryMeaningOf(resumed.run.meaningRun))).toEqual([]);

    const minimumGapOf = (observed: ObservedRun): number => Math.min(...ownDocumentGapsOf(observed.arrivals).map(({ gapMs }) => gapMs));
    const loadedOf = (observed: ObservedRun): string =>
      `${String(mostInOneMinute(observed.run.loads.map(({ startedAtMs }) => startedAtMs)))} of ${String(observed.run.loads.length)}`
      + ` (within ${String(observed.run.loads.filter(({ load }) => load === 'WITHIN_SCREEN').length)})`;
    console.info(`[DEF-340] most loads in one minute P=1 ${loadedOf(serial)}, P=2 ${loadedOf(parallel)}; most requests in one minute`
      + ` P=1 ${String(mostInOneMinute(serial.arrivals.map(({ at }) => at)))}, P=2 ${String(mostInOneMinute(parallel.arrivals.map(({ at }) => at)))}`);
    console.info(`[PERF-06 D8] interval ${String(DISCOVERY_PARALLEL_INTERVAL_MS)} ms; read pages ${String(serial.run.document.pages.length)};`
      + ` minimum gap P=1 ${String(minimumGapOf(serial))} ms, P=2 ${String(minimumGapOf(parallel))} ms;`
      + ` documents P=1 ${String(ownDocumentGapsOf(serial.arrivals).length + 1)}, P=2 ${String(ownDocumentGapsOf(parallel.arrivals).length + 1)};`
      + ` elapsed P=1 ${String(serial.run.elapsedMs)} ms, P=2 ${String(parallel.run.elapsedMs)} ms`);
  });
});
