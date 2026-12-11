// PERF-03 の S13（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 9・10 章。ロードマップ 6.1・AT-05・AT-07・AT-27・AT-31）:
// 本物の factory・Guard・Page Auditor・Run Coordinator で、点検の段のページの作業の並列度（`pageWorkParallelism`。テストの依存の注入だけ）を 4 にして、
// 専用の fixture のサイト（`fixtures/site/perf-parallel/`。10 画面）を点検し、同じ設定の並列度 1 の Run と比べる。
// - DEF-338（前は Run 全体の間隔）: サーバの記録で、同じレーンの、前の画面の最初の文書の要求から次の画面の最初の文書の要求までが、設定の最小の間隔以上（許容なし。
//   P13: 間隔は画面の最初の読み込みから数え、画面の中の読み込みは数え始めにならない）。
// - ID と時刻を除いて意味が同じ（ページの集合・深さと参照先・ビューポートの状態・未完了の理由・指摘の規則と対象の鍵・Evidence の種類ごとの数・FRET と
//   通知の指摘の集合）。並列で受け持つページが変わりうる物（FRET・通知の枠。設計書 3 章）は、ページを外した集合で比べる。
// - 読み取りでない要求がサーバに届かず、違反 0。
// - 所要（P=1 と P=4）と、1 分あたりの要求の最大は数字を記録するだけ（合否の条件にしない）。
// PERF-03 fix round 1: 302 で移る画面（リダイレクトの 2 歩目も許可を受けた要求。C-1a）と、画面が自分で移る画面（許可のない要求。C-1b はユーザーの判断で
// 待たせない限界なので、間隔の確かめから外し、移る時機で結果が揺れるので意味の比べからも外す）を足した。
// PERF-05 の S2（設計書 `doc/design/2026-11-26-beaksight-perf-05-page-internal-parallel-design.md` 4 章）: 幅の走査の 2 画面を足し、viewport・幅・画像・状態 ID の
// 帰属まで P=1 と比べる（比べの部品の S1）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureRequestObservation, type FixtureServer } from '../../fixtures/server.js';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { RunCoordinator, type StoredAuditRunResult } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { runMeaningDifferences, runMeaningOf, type RunMeaning } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const START_PATH = '/perf-parallel/index.html';
/**
 * ページの読み込みの最小の間隔（ms。本番の既定 5 秒は待たない）。画面の最後の読み込みから次の画面の最初の読み込みまで、間隔 400 ms で測ると最小 1.4 秒かかった
 * （2026-11-30）ので、待ちが効くように、それより長くする。
 */
const INTERVAL_MS = 2_500;
/** 並べる Run の並列度（製品の天井）。 */
const PARALLELISM = 4;
/** 画面が自分で移る画面と、その移った先（サイト自身の移動。C-1b）。 */
const SELF_MOVING_PATH = '/perf-parallel/self-move.html';
const SELF_MOVE_TARGET_PATH = '/perf-parallel/self-move-target.html';
/** PERF-05 の S2: 幅の走査の帰属を確かめる 2 画面（大きさを変えた結果が一致する画面と、幅ごとに読み直す画面）。 */
const STRESS_RESIZE_PATHS = ['/stress-resize-css.html', '/stress-resize-js-load.html'] as const;

let server: FixtureServer;
let workDirectory: string;
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startFixtureServer({ siteMetadata: false, recordArrival: true });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-parallel-page-audit-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

interface ObservedRun {
  readonly result: StoredAuditRunResult;
  readonly pages: readonly PageAuditResult[];
  readonly observations: readonly Readonly<FixtureRequestObservation>[];
  readonly nonReadCount: number;
  readonly elapsedMs: number;
  /** レーンごとの画面の監査（終わった順）。 */
  readonly audits: readonly LaneAudit[];
}

interface LaneAudit {
  readonly lane: number | undefined;
  readonly pathname: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

async function runWith(parallelism: number): Promise<ObservedRun> {
  server.resetRequestObservations();
  server.resetCounters();
  const config = createTestConfig(server.origin, START_PATH, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [320, 768] },
    audit: { performance: false },
    output: { directory: join(workDirectory, `p${String(parallelism)}`) },
  });
  const startedAt = Date.now();
  const audits: LaneAudit[] = [];
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config,
    launchBrowser: launcher.launcher,
    createSafetyLedger: () => new SafetyLedger(),
    clock: SYSTEM_CLOCK,
    outputDirectory: config.output.directory,
    pageWorkParallelism: parallelism,
    createPageAuditor: (dependencies) => {
      const auditor = new PageAuditor(dependencies);
      return {
        audit: async (url, pageId, attempt) => {
          const startedAtMs = Date.now();
          const outcome = await auditor.audit(url, pageId, attempt);
          audits.push({ lane: dependencies.workContextFactory?.().lane, pathname: new URL(url).pathname, startedAtMs, endedAtMs: Date.now() });
          return outcome;
        },
      };
    },
  }).run();
  const elapsedMs = Date.now() - startedAt;
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  const counters = server.getCounters();
  const nonReadCount = counters.post + counters.put + counters.patch + counters.delete + counters.options + counters.other + counters.webSocketUpgrade;
  return { result, pages, observations: server.getRequestObservations(), nonReadCount, elapsedMs, audits };
}

/**
 * 同じレーンで続けて点検した 2 画面の、前の画面の最初の文書の要求から次の画面の最初の文書の要求までの時間（ms。P13）。監査の間に届いた、その画面の path の要求だけを見る
 * （302 の移った先は、別のレーンがその画面を点検していることがあるので見ない）。
 */
function screenMovesOf({ observations, audits }: ObservedRun): readonly { readonly move: string; readonly gapMs: number }[] {
  const arrivalsOf = ({ pathname, startedAtMs, endedAtMs }: LaneAudit): readonly number[] => observations
    .filter((observation) => observation.documentRequest === true && observation.pathname === pathname)
    .map(({ receivedAtMs }) => receivedAtMs ?? Number.NaN)
    .filter((atMs) => atMs >= startedAtMs && atMs <= endedAtMs);
  const byLane = Map.groupBy([...audits].sort((left, right) => left.startedAtMs - right.startedAtMs), ({ lane }) => lane);
  return [...byLane.values()].flatMap((lane) => lane.slice(1).map((audit, index) => {
    const previous = lane[index] as LaneAudit;
    return { move: `${String(audit.lane)}: ${previous.pathname} -> ${audit.pathname}`, gapMs: Math.min(...arrivalsOf(audit)) - Math.min(...arrivalsOf(previous)) };
  }));
}

/** 任意の 60 秒に届いた要求の最大（報告の数字）。 */
function peakPerMinuteOf(observations: readonly Readonly<FixtureRequestObservation>[]): number {
  const times = observations.map(({ receivedAtMs }) => receivedAtMs ?? Number.NaN).sort((left, right) => left - right);
  return Math.max(0, ...times.map((fromMs, index) => times.slice(index).filter((atMs) => atMs < fromMs + 60_000).length));
}

/** ID と時刻を除いた、Run の意味（PERF-04 の比べの部品）。画面が自分で移る画面とその移った先は、移る時機で結果が揺れるので比べない。 */
const meaningOf = (run: ObservedRun): RunMeaning => runMeaningOf(run, {
  excludesPage: (pageUrl) => pageUrl.endsWith(SELF_MOVING_PATH) || pageUrl.endsWith(SELF_MOVE_TARGET_PATH),
});

describe('PERF-03 S13: page works in parallel (P=4) with the real factory, Guard, Page Auditor and Run Coordinator', () => {
  it('keeps the server-side interval of the moves between the screens of each lane, the meaning of the serial Run, and sends nothing but reads', async () => {
    const serial = await runWith(1);
    const parallel = await runWith(PARALLELISM);

    for (const run of [serial, parallel]) {
      // 読み取りでない要求はサーバに届かず、違反 0。
      expect(run.nonReadCount).toBe(0);
      expect(run.observations.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
      expect(run.result.run.safety.invariantViolationCount).toBe(0);
      // サーバの側の、レーンごとの画面の移りの間隔は、設定の最小の間隔以上（許容なし）。
      const moves = screenMovesOf(run);
      expect(moves.length).toBeGreaterThanOrEqual(run.pages.length - PARALLELISM);
      expect(moves.filter(({ gapMs }) => !(gapMs >= INTERVAL_MS))).toEqual([]);
    }
    expect(new Set(parallel.audits.map(({ lane }) => lane)).size).toBeGreaterThan(1);
    // 14 画面と、3 つの 302 の先（読み込みの最終の URL の辺から見つかる。DEF-324: 同じ作りの LIGHT・SAME の 302 の画面の先も）をどれも点検した（同じ作りの
    // 1 回目・LIGHT・SAME、302 で移る画面、自分で移る画面を含む）。画面が自分で移った先は、移る時機で見つかることがあるので数えない。
    expect(serial.pages.map(({ pageUrl }) => pageUrl.slice(server.origin.length)).filter((pathname) => pathname !== SELF_MOVE_TARGET_PATH).sort()).toEqual([
      '/perf-parallel/dialogs.html', '/perf-parallel/index.html', '/perf-parallel/item-101.html', '/perf-parallel/item-102.html',
      '/perf-parallel/item-103.html', '/perf-parallel/landing-450.html', '/perf-parallel/landing-550.html', '/perf-parallel/landing-700.html',
      '/perf-parallel/layout.html', '/perf-parallel/notice-a.html', '/perf-parallel/notice-b.html',
      '/perf-parallel/redirect-450', '/perf-parallel/redirect-550', '/perf-parallel/redirect-700', SELF_MOVING_PATH,
      '/perf-parallel/stress-css.html', '/perf-parallel/stress-js.html', ...STRESS_RESIZE_PATHS,
    ]);
    // 302 の 2 歩目と、画面が自分で移った先の要求が、どちらの Run でも現れている（間隔の確かめの場面がある）。
    for (const run of [serial, parallel]) {
      const fetched = new Set(run.observations.filter(({ documentRequest }) => documentRequest === true).map(({ pathname }) => pathname));
      expect(['/perf-parallel/landing-450.html', '/perf-parallel/landing-550.html', '/perf-parallel/landing-700.html', SELF_MOVE_TARGET_PATH]
        .filter((pathname) => !fetched.has(pathname))).toEqual([]);
    }
    const serialMeaning = meaningOf(serial);
    // 比べる物が場面に現れている（同じ作りの深さ、幅の走査の読み直し、FRET の窓、通知の枠）。
    const depthOf = (pathname: string): string => {
      const page = serial.pages.find(({ pageUrl }) => pageUrl === `${server.origin}${pathname}`);
      const sameAs = serial.pages.find(({ pageId }) => pageId === page?.sameness?.sameAs)?.pageUrl;
      return `${page?.sameness?.depth ?? 'FULL'} ${sameAs === undefined ? '-' : sameAs.slice(server.origin.length)}`;
    };
    expect(['/perf-parallel/item-101.html', '/perf-parallel/item-102.html', '/perf-parallel/item-103.html'].map(depthOf))
      .toEqual(['FULL -', 'LIGHT /perf-parallel/item-101.html', 'SAME /perf-parallel/item-101.html']);
    const documentsOf = (pathname: string): number => serial.observations.filter((observation) => observation.documentRequest === true && observation.pathname === pathname).length;
    expect(documentsOf('/perf-parallel/stress-js.html')).toBeGreaterThan(documentsOf('/perf-parallel/stress-css.html'));
    // PERF-05 の S2（AT-14・AT-25）: 幅の走査の 2 画面は、どちらの Run でも文書の読み込みの回数が同じで、幅の列が場面に現れている。
    const stressDocumentsOf = (run: ObservedRun): readonly number[] => STRESS_RESIZE_PATHS.map((pathname) =>
      run.observations.filter((observation) => observation.documentRequest === true && observation.pathname === pathname).length);
    expect(stressDocumentsOf(parallel)).toEqual(stressDocumentsOf(serial));
    expect(stressDocumentsOf(serial)[1]).toBeGreaterThan(stressDocumentsOf(serial)[0] ?? 0);
    expect(STRESS_RESIZE_PATHS.map((pathname) => serialMeaning.pages.find(({ url }) => url.endsWith(pathname))?.stressWidths.length ?? 0)
      .filter((count) => count === 0)).toEqual([]);
    expect(serialMeaning.shiftingFindings.some((finding) => finding.startsWith('NOTIFICATION_HANDLED_BEFORE_AUDIT '))).toBe(true);
    expect(serialMeaning.shiftingFindings.some((finding) => finding.startsWith('DIALOG_FOCUS_NOT_RETURNED '))).toBe(true);
    expect(serialMeaning.dialogFocusItems.some((item) => item.includes(' #help '))).toBe(true);
    expect(runMeaningDifferences(serialMeaning, meaningOf(parallel))).toEqual([]);

    // 報告の数字（合否の条件にしない）。
    const reportOf = (label: string, run: ObservedRun): string => {
      const documents = run.observations.filter(({ documentRequest }) => documentRequest === true);
      return `${label}: smallest move ${String(Math.min(...screenMovesOf(run).map(({ gapMs }) => gapMs)))} ms, documents ${String(documents.length)}`
        + ` (peak ${String(peakPerMinuteOf(documents))}/min), requests ${String(run.observations.length)} (peak ${String(peakPerMinuteOf(run.observations))}/min),`
        + ` pacing wait ${String(run.result.run.load.pacingWaitMs)} ms, elapsed ${String(run.elapsedMs)} ms`;
    };
    console.info(`[PERF-03 S13] interval ${String(INTERVAL_MS)} ms; ${reportOf('P=1', serial)}; ${reportOf(`P=${String(PARALLELISM)}`, parallel)}`);
  });
});
