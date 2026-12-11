// RB-8（再構築の設計書 2 章 1・3、INV-REBUILD の plan 2 章の 5・6）: 発見の巡回の輪（`executeDiscoveryRun` の `crawl`）を、偽の巡回の口（`crawlPorts`）で、
// ブラウザなしに確かめる。1 画面の読み込みの中身（読み取り・押下・Guard）は口の向こうにあり、ここでは口の答えを前提として信じる（決まり 3）。
// - 終わり方: 全部読む・ページの上限・セッションの切れ・止める印・時間の上限・押す輪の途中の停止・Run の前の確認の失敗・違反。
// - 辺: 除外の記録、先に読む登録の画面（点検の段の成果物から）とその一覧、その後に最初から入れる点検の段の画面（DSEED）、移った先の編集の画面（上限に数えない）、最後の画面の後は間隔を待たない（DEF-236）。
// - 凍結の中でだけ読む状態: たどり方（根）を渡す、根を凍結の外で読み込むのは最初の 1 回だけ（M-1）と戻し、目印の値を記録と checkpoint に残さない、続きでは
//   祖先の押し直しで作り直す。
// - 続き: 読んだ画面を読み直さず同じ Run で続ける。使えない保存は、口を開かずに止める。
// - 凍結の中のたどり方の順（`walkFrozenPath`）と、残りの候補の読み込み直し（`reprobeRemaining`）の単体。
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import { chainDiscoveryCheckpointSafetyViolationOf } from '../../src/control/job/manager/chain-resume.js';
import { DISCOVERY_ARTIFACT_FILE_NAME, DISCOVERY_CHECKPOINT_RELATIVE_PATH, artifactFilePath } from '../../src/core/artifact-layout.js';
import type { RunProgressReport } from '../../src/core/contracts.js';
import { DEBUG_TIMING_FILE_NAME } from '../../src/core/debug-timing.js';
import { wait } from '../../src/core/deadline.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import { createSha256Fingerprint } from '../../src/core/ids.js';
import { createNavigationPacer, NavigationPacerHaltedError, type NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { recordingLoadsWithoutWaiting } from '../helpers/navigation-pacer.js';
import { discoveryCheckpointTextOf, readDiscoveryCheckpointDocument } from '../helpers/discovery-checkpoint-files.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import type { DiscoveryCandidate } from '../../src/discovery/candidate-contracts.js';
import type { DiscoveryDocument, DiscoveryReadPageRecord } from '../../src/discovery/discovery-result.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import {
  executeDiscoveryRun,
  reprobeRemaining,
  walkFrozenPath,
  type DiscoveryCheckpointOptions,
  type DiscoveryCrawlPorts,
  type DiscoveryPageVisit,
  type DiscoveryRunOutcome,
  type DiscoveryVisitOptions,
} from '../../src/worker/discovery-run.js';
import type { JobRunNotice } from '../../src/worker/job-site-availability.js';
import type { LaneLoginSeed } from '../../src/worker/chain-stage.js';
import type { AuthenticatedStorageState } from '../../src/core/authenticated-storage-state.js';
import type { RunStageCarried } from '../../src/orchestration/audit-stage-run.js';
import type { RunLaneGovernorFactory } from '../../src/core/run-lane-governor.js';
import { concurrencyMeter, fakeRunLaneGovernor } from '../helpers/fake-run-lane-governor.js';
import { createTestConfig } from '../helpers/test-config.js';

const ORIGIN = 'http://127.0.0.1:4173';
const MARKER = 'bsprobe0123456789ab';
const IDENTITY = Object.freeze({ authenticationSha256: 'a'.repeat(64), targetConfigSha256: 'b'.repeat(64) });
const TRAIL = Object.freeze([{ index: 0, matchKey: 'save', ordinal: 0 }]);

type ReadVisit = Extract<DiscoveryPageVisit, { readonly kind: 'READ' }>;

const authentication: RunAuthentication = Object.freeze({
  initialState: { cookies: [], origins: [] },
  approvedTestOrigins: [ORIGIN],
  auditExclusions: { excludedPathPrefixes: ['/logout'], auditPathPrefixes: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
  sessionLostPathPrefix: '/login',
  filterState: filterAuthenticatedState,
});
/** PERF-06 の D7: ログインのないサイトの Run（NL-2。セッションの切れの path なし）。並べてよいのはこの Run と、2 本目のログインの状態を入れた認証付きの Run（L5）だけ。 */
const publicAuthentication: RunAuthentication = Object.freeze({ ...authentication, sessionLostPathPrefix: null });

const url = (path: string): string => `${ORIGIN}${path}`;
const pathOf = (value: string): string => { const parsed = new URL(value); return `${parsed.pathname}${parsed.search}`; };

/** 読めた画面の答え（候補なし。辺と事実は `facts` で足す）。 */
const readVisit = (visitedUrl: string, facts: Partial<ReadVisit> = {}): ReadVisit => ({
  kind: 'READ',
  record: { location: { origin: ORIGIN, path: new URL(visitedUrl).pathname }, incompleteReasons: [], candidates: [] },
  links: [], preferredLinks: new Set(), frames: [], structureKey: createSha256Fingerprint(pathOf(visitedUrl)),
  openedEditPages: [], spaRoutePages: [], movedPages: [], replayedMove: null,
  blockedRequests: 0, frozenReads: { passed: 0, carryingMarker: 0, tokenRefreshes: 0 },
  probe: { culprit: null, continuation: null, pressed: 0, leftBehind: new Map(), candidateKeys: undefined, optionStages: [] },
  violation: false, safetyViolation: null,
  ...facts,
});

/** 偽の口に頼んだ 1 回の読み込み。 */
interface VisitCall {
  readonly path: string;
  readonly options: DiscoveryVisitOptions;
}

/** PERF-07 の R5: 偽の口の系列ごとの最新の状態（値で系列を見分ける）。 */
const seriesStateOf = (series: number): AuthenticatedStorageState =>
  ({ cookies: [{ name: 'sid', value: `series-${String(series)}`, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] });

/** 偽の口（`answer` が 1 回の読み込みの答えを決める。省略は、リンクの表 `links` のとおりに読めた画面）。 */
const fakePorts = (
  answer: (call: VisitCall, calls: readonly VisitCall[]) => DiscoveryPageVisit | Promise<DiscoveryPageVisit>,
  opened = true,
): { readonly ports: DiscoveryCrawlPorts; readonly calls: VisitCall[]; readonly opens: number[]; readonly seeds: number[]; readonly lostSeries: number[] } => {
  const calls: VisitCall[] = [];
  const opens: number[] = [];
  const seeds: number[] = [];
  const lostSeries: number[] = [];
  const ports: DiscoveryCrawlPorts = {
    open: async () => {
      opens.push(opens.length);
      return opened ? {
        visit: async (visited, options) => {
          const call = { path: pathOf(visited), options };
          calls.push(call);
          return answer(call, calls);
        },
        seedAuthSeries: (series) => { seeds.push(series); },
        markAuthSeriesLost: (series) => { lostSeries.push(series); },
        useStageLaneLimit: () => undefined,
        // PERF-07 の R5: 系列ごとの最新の状態（切れた系列は `null`）。
        carry: { latestAuthenticatedState: () => null, latestAuthenticatedStateOf: (series) => (lostSeries.includes(series) ? null : seriesStateOf(series)) },
        close: async () => undefined,
      } : null;
    },
  };
  return { ports, calls, opens, seeds, lostSeries };
};

/** リンクの表のとおりに読めた画面を返す答え。 */
const byLinks = (links: Readonly<Record<string, readonly string[]>>) => ({ path }: VisitCall): DiscoveryPageVisit =>
  readVisit(url(path), { links: (links[path] ?? []).map(url) });

describe('RB-8: the discovery crawl loop on a fake crawl port', () => {
  let directory = '';
  let runs = 0;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'beaksight-discovery-crawl-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  interface CrawlRun {
    readonly outcome: DiscoveryRunOutcome;
    readonly document: DiscoveryDocument | null;
    readonly checkpointText: string | null;
    readonly sessionLost: readonly string[];
  }

  const run = async (
    ports: DiscoveryCrawlPorts,
    options: {
      readonly maxPages?: number;
      readonly maxRuntimeMs?: number;
      readonly stop?: AbortController;
      readonly now?: () => number;
      readonly checkpoint?: DiscoveryCheckpointOptions;
      readonly chainedAuditRunDirectory?: string;
      readonly jobId?: string;
      readonly startPath?: string;
      readonly onProgress?: (report: RunProgressReport) => void;
      /** SLIM: Run のディレクトリを受ける（省略は受けない）。 */
      readonly onRunStarted?: (runDirectory: string) => void;
      /** DBG-1: 測りの記録の入切（省略は切）。 */
      readonly debugTiming?: boolean;
      /** 出力先（Run の ID は秒の単位なので、同じ場面の Run ごとに分ける。続きは前の Run と同じ出力先）。 */
      readonly output?: string;
      /** PERF-06 の D4: 並列度（省略は 1）。D7: 並べるのはログインのないサイトの Run だけ（省略は認証付き）。 */
      readonly parallelism?: number;
      readonly publicSite?: boolean;
      /** PERF-09 G4: 並列度の governor を作る口（省略は固定）。 */
      readonly runLaneGovernor?: RunLaneGovernorFactory;
      /** PERF-06 の D5: Run の pacer（省略は巡回が作る）。 */
      readonly navigationPacer?: NavigationPacer;
      /** PERF-06 の D6: 知らせの受け手（省略は受けない）。 */
      readonly onNotice?: (notice: JobRunNotice) => void;
      /** PERF-06 L5: 段の始めの 2 本目のログインの結果と、1 本目の系列の確かめの受け手（省略は渡さない）。 */
      readonly laneLoginSeed?: LaneLoginSeed;
      readonly onFirstLaneChecked?: (alive: boolean) => void;
      /** PERF-07 の R5: 段の終わりの持ち越しの受け手（省略は持ち越さない）。 */
      readonly onCarried?: (carried: RunStageCarried) => void;
      /** PERF-09 G5: 前の段の最後の最小の間隔（省略は持ち越さない）。 */
      readonly carriedMinIntervalMs?: number;
    } = {},
  ): Promise<CrawlRun> => {
    runs += 1;
    const config = createTestConfig(ORIGIN, options.startPath ?? '/admin', {
      crawl: {
        minNavigationIntervalMs: 1_000,
        ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
        ...(options.maxRuntimeMs === undefined ? {} : { maxRuntimeMs: options.maxRuntimeMs }),
      },
      audit: { screenshots: false },
      output: { directory: options.output ?? join(directory, `run-${String(runs)}`) },
    });
    const sessionLost: string[] = [];
    const outcome = await executeDiscoveryRun({
      config, jobId: options.jobId ?? 'job-crawl', authentication: options.publicSite === true ? publicAuthentication : authentication,
      launchBrowser: () => Promise.reject(new Error('the fake crawl port starts no browser')),
      clock: () => new Date(), now: options.now ?? (() => Date.now()), sleep: async () => undefined,
      stopSignal: (options.stop ?? new AbortController()).signal,
      crawlPorts: ports,
      ...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
      ...(options.chainedAuditRunDirectory === undefined ? {} : { chainedAuditRunDirectory: options.chainedAuditRunDirectory }),
      ...(options.debugTiming === undefined ? {} : { debugTimingSwitch: async () => options.debugTiming === true }),
      ...(options.parallelism === undefined ? {} : { discoveryParallelism: options.parallelism }),
      ...(options.runLaneGovernor === undefined ? {} : { runLaneGovernor: options.runLaneGovernor }),
      ...(options.navigationPacer === undefined ? {} : { navigationPacer: options.navigationPacer }),
      ...(options.laneLoginSeed === undefined ? {} : { laneLoginSeed: options.laneLoginSeed }),
      ...(options.onCarried === undefined && options.carriedMinIntervalMs === undefined ? {} : {
        stageCarry: {
          serviceRequestWindowMs: [], record: options.onCarried ?? (() => undefined),
          ...(options.carriedMinIntervalMs === undefined ? {} : { carriedMinIntervalMs: options.carriedMinIntervalMs }),
        },
      }),
      siteUnavailableRecheckDelayMs: 1,
    }, {
      onRunStarted: ({ runDirectory }) => options.onRunStarted?.(runDirectory), onSessionLost: (lost) => sessionLost.push(lost),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
      ...(options.onFirstLaneChecked === undefined ? {} : { onFirstLaneChecked: options.onFirstLaneChecked }),
    });
    if (outcome.kind !== 'RAN') {
      return { outcome, document: null, checkpointText: null, sessionLost };
    }
    const document = JSON.parse(readFileSync(artifactFilePath(outcome.runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument;
    const validation = await validateArtifact('discovery', document);
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    return { outcome, document, checkpointText: discoveryCheckpointTextOf(outcome.runDirectory), sessionLost };
  };

  const readPaths = (document: DiscoveryDocument | null): readonly string[] =>
    (document?.pages ?? []).flatMap((page) => (page.state === 'READ' ? [pathOf(page.url)] : []));
  const notRead = (document: DiscoveryDocument | null): readonly string[] =>
    (document?.pages ?? []).flatMap((page) => (page.state === 'NOT_READ' ? [`${pathOf(page.url)} ${page.reason}`] : []));

  const SITE = Object.freeze({
    '/admin': ['/admin/list', '/admin/new', '/logout', '/admin/delete-all'],
    '/admin/list': ['/admin/list/1', '/admin'],
    '/admin/new': [],
    '/admin/list/1': [],
  });

  it('reads every linked page once, records the excluded links, and does not wait for the interval after the last page (DEF-236)', async () => {
    const fake = fakePorts(byLinks(SITE));
    const result = await run(fake.ports);
    expect(result.outcome).toMatchObject({ kind: 'RAN', runStatus: 'COMPLETE', endReason: 'COMPLETED' });
    expect(readPaths(result.document)).toEqual(['/admin', '/admin/list', '/admin/new', '/admin/list/1']);
    expect([...notRead(result.document)].sort()).toEqual(['/admin/delete-all EXCLUDED', '/logout EXCLUDED']);
    // 待ち行列に次の画面が残る間は、見せたまま間隔を待つ。最後の画面の後は待たない。
    expect(fake.calls.map(({ options }) => options.pacingWaitBeforeClose).slice(1)).toEqual([true, true, false]);
  });

  it('PERF-06 D4: with two works, reads the first page alone, then two pages at once, and commits them in the logical order', async () => {
    const events: string[] = [];
    let releaseList: (() => void) | null = null;
    const fake = fakePorts(async (call) => {
      events.push(`start ${call.path}`);
      // 一覧の画面は、次の画面が始まるまで（始まらなければ少し待って）終えない。
      if (call.path === '/admin/list') await new Promise<void>((resolve) => { releaseList = resolve; setTimeout(resolve, 20); });
      if (call.path === '/admin/new') releaseList?.();
      events.push(`end ${call.path}`);
      return byLinks(SITE)(call);
    });
    const result = await run(fake.ports, { parallelism: 2, publicSite: true });
    expect(events.slice(0, 6)).toEqual(['start /admin', 'end /admin', 'start /admin/list', 'start /admin/new', 'end /admin/new', 'end /admin/list']);
    expect(readPaths(result.document)).toEqual(['/admin', '/admin/list', '/admin/new', '/admin/list/1']);
    // PERF-06 L5: 公開の Run の作業も、レーンの帰属（系列 0）で読む。
    expect(fake.calls.map(({ options }) => options.laneAttribution?.authSeries)).toEqual([0, 0, 0, 0]);
  });

  it('PERF-09 G4: reads one page at a time with a capacity of one, and reads the same pages when the capacity moves 2, 1, 2', async () => {
    const metered = (meter: ReturnType<typeof concurrencyMeter>) => fakePorts(async (call) => {
      meter.enter();
      await meter.leave();
      return byLinks(SITE)(call);
    });
    const fixed = concurrencyMeter();
    await run(metered(fixed).ports, { parallelism: 2, publicSite: true });
    expect(fixed.max()).toBe(2);
    const one = concurrencyMeter();
    await run(metered(one).ports, { parallelism: 2, publicSite: true, runLaneGovernor: fakeRunLaneGovernor([1]).factory });
    expect(one.max()).toBe(1);

    const serial = await run(metered(concurrencyMeter()).ports, { publicSite: true });
    const moving = concurrencyMeter();
    const result = await run(metered(moving).ports, { parallelism: 2, publicSite: true, runLaneGovernor: fakeRunLaneGovernor([2, 2, 1, 1, 2]).factory });
    expect(moving.max()).toBe(2);
    expect(readPaths(result.document)).toEqual(readPaths(serial.document));
    expect(notRead(result.document)).toEqual(notRead(serial.document));
  });

  it('PERF-09 G5: sees an interval raised by the previous stage as a slowdown from the start, and carries it on', async () => {
    const slowedWith = async (carriedMinIntervalMs: number) => {
      const governor = fakeRunLaneGovernor([1]);
      const carried: RunStageCarried[] = [];
      // 段の pacer は、前の段の持ち越しから作ったもの（ワーカーと同じ）。
      const navigationPacer = createNavigationPacer({ minIntervalMs: carriedMinIntervalMs, now: () => Date.now(), sleep: async () => undefined });
      await run(fakePorts(byLinks(SITE)).ports, {
        parallelism: 2, publicSite: true, runLaneGovernor: governor.factory, carriedMinIntervalMs, navigationPacer, onCarried: (value) => carried.push(value),
      });
      return { slowed: governor.slowedAtStart, carriedMs: carried.map(({ navigation }) => navigation.minIntervalMs) };
    };
    expect(await slowedWith(2_000)).toEqual({ slowed: [true], carriedMs: [2_000] });
    expect(await slowedWith(1_000)).toEqual({ slowed: [false], carriedMs: [1_000] });
  });

  it('PERF-06 D7: keeps one work at a time for an authenticated Run and for a Run with a page or time limit', async () => {
    // P=1 の印: 次の画面が待ち行列に残る間は、閉じる前に見せたまま間隔を待つ（P≥2 はどの画面も待たない）。
    const waitsShown = async (options: Parameters<typeof run>[1]): Promise<readonly (boolean | undefined)[]> => {
      const fake = fakePorts(byLinks(SITE));
      await run(fake.ports, { parallelism: 2, ...options });
      return fake.calls.map(({ options: visited }) => visited.pacingWaitBeforeClose).slice(1);
    };
    expect(await waitsShown({})).toEqual([true, true, false]);
    expect(await waitsShown({ publicSite: true, maxPages: 10 })).toEqual([true, true, false]);
    expect(await waitsShown({ publicSite: true, maxRuntimeMs: 3_600_000 })).toEqual([true, true, false]);
  });

  /** PERF-06 の D6: 2 つの画面へ分かれる入口と、作業が押す組。 */
  const FORK = Object.freeze({ '/admin': ['/a', '/b'] });
  const PRESS = Object.freeze({ structureKey: createSha256Fingerprint('/b'), candidateIdentityDigest: createSha256Fingerprint('save'), ordinal: 0 });
  /** 呼ぶと解ける約束。 */
  const latch = (): { readonly done: Promise<void>; readonly open: () => void } => {
    let open: () => void = () => undefined;
    const done = new Promise<void>((resolve) => { open = resolve; });
    return { done, open };
  };

  it('DEF-340: waits for no other lane at P=2, only before the next screen of the lane, and does not wait with the page shown', async () => {
    const { pacer, loads } = recordingLoadsWithoutWaiting();
    const fake = fakePorts(async (call) => {
      if (call.options.lanePacer === undefined) throw new Error('the work has no lane-bound pacer');
      // 凍結の中のたどりなど、1 つの作業の 2 回の読み込み。
      await call.options.lanePacer.beforeNavigation();
      await call.options.lanePacer.beforeNavigation();
      await wait(1);
      return byLinks(SITE)(call);
    });
    const result = await run(fake.ports, { parallelism: 2, publicSite: true, navigationPacer: pacer });
    expect(readPaths(result.document)).toHaveLength(4);
    const kindsOf = (lane: number) => loads.filter((load) => load.lane === lane).map(({ load }) => load);
    expect([...kindsOf(0), ...kindsOf(1)]).toEqual([1, 2, 3, 4].flatMap(() => ['NEXT_SCREEN', 'WITHIN_SCREEN']));
    expect(kindsOf(1).length).toBeGreaterThan(0);
    expect(fake.calls.map(({ options }) => options.pacingWaitBeforeClose)).toEqual([false, false, false, false]);
  });

  it('DEF-340: reloads the same screen for the remaining candidates without the interval (P=1)', async () => {
    const { pacer, loads } = recordingLoadsWithoutWaiting();
    const remaining = { submissionProbe: { result: 'NOT_OBSERVED', reason: 'PAGE_CHANGED' } } as unknown as DiscoveryCandidate;
    const fake = fakePorts(async (call) => {
      await call.options.lanePacer?.beforeNavigation();
      const visit = byLinks({ '/admin': ['/admin/list'] })(call);
      if (call.path !== '/admin' || call.options.reprobe !== undefined || visit.kind !== 'READ') return visit;
      return {
        ...visit, record: { ...visit.record, candidates: [remaining] },
        probe: { ...visit.probe, leftBehind: new Map([[0, TRAIL]]) },
      };
    });
    const result = await run(fake.ports, { navigationPacer: pacer });
    expect(readPaths(result.document)).toEqual(['/admin', '/admin/list']);
    expect(fake.calls.map(({ path, options }) => `${path} ${options.reprobe === undefined ? 'first' : 'again'}`))
      .toEqual(['/admin first', '/admin again', '/admin/list first']);
    expect(loads.map(({ load }) => load)).toEqual(['NEXT_SCREEN', 'WITHIN_SCREEN', 'NEXT_SCREEN']);
    // 読み込み直しの後に残りがなければ、その画面を見せたまま次の画面の間隔を待つ（読み込み直す前は待たない）。
    const again = fake.calls[1]?.options;
    expect(again?.reprobeEndsScreen?.({ record: readVisit(url('/admin')).record, leftBehind: new Map(), optionStages: [] })).toBe(true);
    expect(again?.reprobeEndsScreen?.({ record: readVisit(url('/admin')).record, leftBehind: new Map(), optionStages: [TRAIL] })).toBe(false);
  });

  it('PERF-06 D6: two lanes finding the site unavailable at once recheck only the first one alone, then read the other page again', async () => {
    const notices: JobRunNotice[] = [];
    const both = latch();
    const started = new Set<string>();
    const fake = fakePorts(async (call, calls) => {
      if (call.path === '/admin' || calls.filter(({ path }) => path === call.path).length > 1) return byLinks(FORK)(call);
      started.add(call.path);
      if (started.size === 2) both.open();
      await Promise.race([both.done, wait(50)]);
      return { kind: 'SITE_UNAVAILABLE', violation: false, safetyViolation: null };
    });
    const result = await run(fake.ports, { parallelism: 2, publicSite: true, onNotice: (notice) => notices.push(notice) });
    expect(result.document?.endReason).toBe('COMPLETED');
    expect(readPaths(result.document)).toEqual(['/admin', '/a', '/b']);
    expect(notices.filter(({ kind }) => kind === 'SITE_UNAVAILABLE_RECHECK')).toHaveLength(1);
    expect(fake.calls.map(({ path }) => path)).toEqual(['/admin', '/a', '/b', '/a', '/b']);
  });

  it('PERF-06 D6: after a lane loses the session, sends nothing more and leaves the other page being read without its press', async () => {
    const lost = latch();
    const sends: string[] = [];
    const fake = fakePorts(async (call) => {
      if (call.path === '/a') {
        setTimeout(lost.open, 5);
        return { kind: 'SESSION_LOST', url: url('/login'), detail: null, sessionLoss: null, violation: false, safetyViolation: null };
      }
      if (call.path !== '/b') return byLinks(FORK)(call);
      call.options.pressRegistry?.acceptPress(PRESS);
      await lost.done;
      try {
        await call.options.lanePacer?.beforeNavigation();
        sends.push('sent');
      } catch (error) {
        sends.push(error instanceof NavigationPacerHaltedError ? 'halted' : 'error');
      }
      // 断られた読み込みは、本物の口では読み込みの失敗になる。
      return { kind: 'NAVIGATION_FAILED', violation: false, safetyViolation: null };
    });
    const result = await run(fake.ports, { parallelism: 2, publicSite: true, checkpoint: { identity: IDENTITY } });
    expect(sends).toEqual(['halted']);
    expect(result.document?.endReason).toBe('AUTH_SESSION_LOST');
    expect(notRead(result.document)).toEqual(['/a AUTH_SESSION_LOST', '/b AUTH_SESSION_LOST']);
    if (result.outcome.kind !== 'RAN') throw new Error('the crawl did not run');
    const saved = await readDiscoveryCheckpointDocument(result.outcome.runDirectory);
    expect(saved.coverage.states.filter(({ status }) => status === 'READING').map((state) => pathOf(state.url))).toEqual(['/a', '/b']);
    expect(saved.coverage.pressed).toEqual([]);
  });

  it('PERF-06 D6: at the stop signal, commits the page still being read in the other lane', async () => {
    const stop = new AbortController();
    const aReturned = latch();
    const fake = fakePorts(async (call) => {
      if (call.path === '/a') {
        // 2 つの作業が始まった後に止める印が来る。
        await wait(1);
        stop.abort();
        setTimeout(aReturned.open, 1);
      }
      if (call.path === '/b') {
        await aReturned.done;
        await wait(20);
      }
      return byLinks({ '/admin': ['/a', '/b', '/c'] })(call);
    });
    const result = await run(fake.ports, { parallelism: 2, publicSite: true, stop });
    expect(result.document?.endReason).toBe('STOPPED');
    expect(readPaths(result.document)).toEqual(['/admin', '/a', '/b']);
    expect(notRead(result.document)).toEqual(['/c STOPPED']);
  });

  it('PERF-06 D6: a page waiting for its commit when the Run falls is read again on the continuation, pressing again', async () => {
    const bReturned = latch();
    const accepted: boolean[] = [];
    const answer = (call: VisitCall): DiscoveryPageVisit => {
      if (call.path === '/b') accepted.push(call.options.pressRegistry?.acceptPress(PRESS) ?? false);
      return byLinks(FORK)(call);
    };
    const first = fakePorts(async (call) => {
      if (call.path === '/a') await bReturned.done;
      if (call.path === '/b') setTimeout(bReturned.open, 1);
      return answer(call);
    });
    const output = join(directory, 'fallen');
    const captured: { runDirectory: string; text: string | null; reports: number } = { runDirectory: '', text: null, reports: 0 };
    await run(first.ports, {
      parallelism: 2, publicSite: true, checkpoint: { identity: IDENTITY }, output, jobId: 'job-fall',
      onRunStarted: (runDirectory) => { captured.runDirectory = runDirectory; },
      // 2 つ目の進み（/a の確定。/b は確定待ち）の時点の保存を、落ちた時点の保存とする。
      onProgress: () => {
        captured.reports += 1;
        if (captured.reports === 2) captured.text = readFileSync(artifactFilePath(captured.runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH), 'utf8');
      },
    });
    if (captured.text === null) throw new Error('no checkpoint at the commit of /a');
    await writeFile(artifactFilePath(captured.runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH), captured.text, 'utf8');
    const second = fakePorts(answer);
    const resumed = await run(second.ports, {
      parallelism: 2, publicSite: true, checkpoint: { identity: IDENTITY, resume: { runDirectory: captured.runDirectory, previousJobIds: ['job-fall'] } }, output, jobId: 'job-continue',
    });
    expect(second.calls.map(({ path }) => path)).toEqual(['/b']);
    expect(accepted).toEqual([true, true]);
    expect(readPaths(resumed.document)).toEqual(['/admin', '/a', '/b']);
  });

  it('DEF-316: a page whose press loop the stop signal cut is left unread and pressed again on the continuation (P=1)', async () => {
    const stop = new AbortController();
    const accepted: boolean[] = [];
    const cutAt = (call: VisitCall): DiscoveryPageVisit => {
      if (call.path === '/b') {
        accepted.push(call.options.pressRegistry?.acceptPress(PRESS) ?? false);
        // 1 つ押した後に止める印が来て、押す輪が途中で止まる。
        stop.abort();
        call.options.shouldStop?.();
      }
      return byLinks(FORK)(call);
    };
    const output = join(directory, 'cut');
    let runDirectory = '';
    const first = await run(fakePorts(cutAt).ports, {
      stop, checkpoint: { identity: IDENTITY }, output, jobId: 'job-cut', onRunStarted: (started) => { runDirectory = started; },
    });
    expect(first.document?.endReason).toBe('STOPPED');
    expect(readPaths(first.document)).toEqual(['/admin', '/a']);
    expect(notRead(first.document)).toEqual(['/b STOPPED']);
    const second = fakePorts(cutAt);
    const resumed = await run(second.ports, {
      checkpoint: { identity: IDENTITY, resume: { runDirectory, previousJobIds: ['job-cut'] } }, output, jobId: 'job-cut-continue',
    });
    expect(second.calls.map(({ path }) => path)).toEqual(['/b']);
    expect(accepted).toEqual([true, true]);
    expect(readPaths(resumed.document)).toEqual(['/admin', '/a', '/b']);
  });

  // PERF-06 L5（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 2 章）: 2 本目のログインの後、最初の画面を 1 本目の系列（1）で読んで確かめる。
  // 生きていれば P=2（レーン 0 は系列 1、レーン 1 は系列 2）。切れていれば、その画面を捨てて 2 本目の系列（2）で P=1。途中の切れは生き残りの系列で P=1。
  const SEEDED: LaneLoginSeed = Object.freeze({ kind: 'SEEDED', state: { cookies: [], origins: [] } });
  const LOST: DiscoveryPageVisit = { kind: 'SESSION_LOST', url: url('/login'), detail: null, sessionLoss: null, violation: false, safetyViolation: null };
  const seriesOf = (call: VisitCall): number | undefined => call.options.laneAttribution?.authSeries;
  /** 偽の口の答えを包み、同時に読んでいた数の最大を数える。 */
  const overlapCounted = (answer: (call: VisitCall) => DiscoveryPageVisit | Promise<DiscoveryPageVisit>) => {
    const state = { running: 0, max: 0 };
    const counted = async (call: VisitCall): Promise<DiscoveryPageVisit> => {
      state.running += 1;
      state.max = Math.max(state.max, state.running);
      try {
        await wait(1);
        return await answer(call);
      } finally {
        state.running -= 1;
      }
    };
    return { counted, state };
  };

  it('PERF-06 L5: checks the first page on the first series, then reads two pages at once on series 1 and 2 when it is alive', async () => {
    const both = latch();
    const started = new Set<string>();
    const checked: boolean[] = [];
    const fake = fakePorts(async (call) => {
      if (call.path !== '/admin') {
        started.add(call.path);
        if (started.size === 2) both.open();
        await Promise.race([both.done, wait(50)]);
      }
      return byLinks(FORK)(call);
    });
    const result = await run(fake.ports, { parallelism: 2, laneLoginSeed: SEEDED, onFirstLaneChecked: (alive) => checked.push(alive) });
    expect(fake.seeds).toEqual([2]);
    expect(checked).toEqual([true]);
    expect(started.size).toBe(2);
    expect(seriesOf(fake.calls[0] as VisitCall)).toBe(1);
    // 系列ごとの帰属: レーン 0 は系列 1、レーン 1 は系列 2（作業の数が混ざらない）。
    expect(fake.calls.map(({ options }) => `${String(options.laneAttribution?.lane)}:${String(seriesOf({ path: '', options }))}`).sort())
      .toEqual(['0:1', '0:1', '1:2']);
    expect(result.outcome).toMatchObject({ kind: 'RAN', endReason: 'COMPLETED', discoveryLanesDecision: 'P2' });
    expect(result.document?.discoveryLanes).toEqual({ decision: 'P2' });
  });

  // PERF-06 L6: レーンの判断は discovery.json の任意の項目 `discoveryLanes.decision`（判断のない Run は項目なし。schema は閉じた一覧の外を拒む）。
  it('PERF-06 L6: writes the lane decision of a seeded P=1 Run, writes nothing without a decision, and the schema refuses a value outside the list', async () => {
    const seeded = await run(fakePorts(byLinks(FORK)).ports, { laneLoginSeed: SEEDED });
    expect(seeded.document?.discoveryLanes).toEqual({ decision: 'P1_NOT_ELIGIBLE' });
    const plain = await run(fakePorts(byLinks(FORK)).ports);
    expect(plain.document !== null && 'discoveryLanes' in plain.document).toBe(false);
    const outside = await validateArtifact('discovery', { ...seeded.document, discoveryLanes: { decision: 'P3' } });
    expect(outside.ok).toBe(false);
  });

  it('PERF-06 L5: when the first page lost the session on the first series, reads it again on series 2 and keeps one work at a time', async () => {
    const checked: boolean[] = [];
    const { counted, state } = overlapCounted((call) => (seriesOf(call) === 1 ? LOST : byLinks(FORK)(call)));
    const fake = fakePorts(counted);
    const result = await run(fake.ports, { parallelism: 2, laneLoginSeed: SEEDED, onFirstLaneChecked: (alive) => checked.push(alive) });
    expect(checked).toEqual([false]);
    expect(fake.calls.map((call) => `${call.path}@${String(seriesOf(call))}`)).toEqual(['/admin@1', '/admin@2', '/a@2', '/b@2']);
    // PERF-06 L6: path による切れの系列を factory の切れた系列に入れる（次の段へ渡す状態の選びから外す）。
    expect(fake.lostSeries).toEqual([1]);
    expect(state.max).toBe(1);
    expect(result.sessionLost).toEqual([]);
    expect(readPaths(result.document)).toEqual(['/admin', '/a', '/b']);
    expect(result.outcome).toMatchObject({ kind: 'RAN', endReason: 'COMPLETED', discoveryLanesDecision: 'P1_SINGLE_SESSION' });
    expect(result.document?.discoveryLanes).toEqual({ decision: 'P1_SINGLE_SESSION' });
  });

  it('PERF-06 L5: a series lost during P=2 drops its page and reads it again on the surviving series; the Run falls only when that is lost too', async () => {
    const answerWith = (survivorLost: boolean) => (call: VisitCall, calls: readonly VisitCall[]): DiscoveryPageVisit => {
      if (call.path === '/a' && calls.filter(({ path }) => path === '/a').length === 1) return LOST;
      if (call.path === '/a' && survivorLost) return LOST;
      return byLinks({ '/admin': ['/a', '/b', '/c'] })(call);
    };
    const survived = fakePorts(answerWith(false));
    const result = await run(survived.ports, { parallelism: 2, laneLoginSeed: SEEDED });
    const firstA = survived.calls.find(({ path }) => path === '/a');
    const lostSeries = firstA === undefined ? undefined : seriesOf(firstA);
    expect(result.sessionLost).toEqual([]);
    expect([...readPaths(result.document)].sort()).toEqual(['/a', '/admin', '/b', '/c']);
    // 切れた系列はもう使わない（その画面の読み直しと残りは生き残りの系列）。
    expect(survived.calls.slice(survived.calls.indexOf(firstA as VisitCall) + 1).filter((call) => seriesOf(call) === lostSeries)).toEqual([]);
    expect(survived.lostSeries).toEqual([lostSeries]);
    expect(result.outcome).toMatchObject({ kind: 'RAN', endReason: 'COMPLETED', discoveryLanesDecision: 'P2' });
    const fallen = await run(fakePorts(answerWith(true)).ports, { parallelism: 2, laneLoginSeed: SEEDED });
    expect(fallen.sessionLost).toHaveLength(1);
    expect(fallen.document?.endReason).toBe('AUTH_SESSION_LOST');
    expect(notRead(fallen.document)).toContain('/a AUTH_SESSION_LOST');
  });

  // PERF-07 の R5（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 6 章）: 判断が P2 で 2 系列とも切れていないときだけ、2 系列の状態を次の段へ
  // 持ち越す（メモリの中だけ）。P1_SINGLE_SESSION・P1_LANE_LOGIN_FAILED・途中で片方が切れた P2 は、今どおり 1 系列。
  it('PERF-07 R5: carries the states of both series to the next stage only for P2 with both series alive', async () => {
    const carriedOf = async (answer: Parameters<typeof fakePorts>[0], seed: LaneLoginSeed): Promise<RunStageCarried['laneSeries'] | 'NONE'> => {
      let carried: RunStageCarried | null = null;
      await run(fakePorts(answer).ports, { parallelism: 2, laneLoginSeed: seed, onCarried: (value) => { carried = value; } });
      return carried === null ? 'NONE' : (carried as RunStageCarried).laneSeries;
    };
    expect(await carriedOf(byLinks(FORK), SEEDED)).toEqual({ first: seriesStateOf(1), second: seriesStateOf(2) });
    expect(await carriedOf((call) => (seriesOf(call) === 1 ? LOST : byLinks(FORK)(call)), SEEDED)).toBeUndefined();
    expect(await carriedOf(byLinks(FORK), { kind: 'P1_LANE_LOGIN_FAILED' })).toBeUndefined();
    expect(await carriedOf((call, calls) => (call.path === '/a' && calls.filter(({ path }) => path === '/a').length === 1 ? LOST : byLinks(FORK)(call)), SEEDED))
      .toBeUndefined();
  });

  it('PERF-06 L5: after a failed second login, reads one work at a time without a series and reports whether the first page was alive', async () => {
    const checked: boolean[] = [];
    const failed: LaneLoginSeed = { kind: 'P1_LANE_LOGIN_FAILED' };
    const fake = fakePorts(byLinks(FORK));
    const result = await run(fake.ports, { parallelism: 2, laneLoginSeed: failed, onFirstLaneChecked: (alive) => checked.push(alive) });
    expect(fake.seeds).toEqual([]);
    expect(checked).toEqual([true]);
    expect(fake.calls.map(seriesOf)).toEqual([0, 0, 0]);
    expect(result.outcome).toMatchObject({ kind: 'RAN', endReason: 'COMPLETED', discoveryLanesDecision: 'P1_LANE_LOGIN_FAILED' });
    expect(result.document?.discoveryLanes).toEqual({ decision: 'P1_LANE_LOGIN_FAILED' });
    const lostChecks: boolean[] = [];
    const lost = await run(fakePorts(() => LOST).ports, { parallelism: 2, laneLoginSeed: failed, onFirstLaneChecked: (alive) => lostChecks.push(alive) });
    expect(lostChecks).toEqual([false]);
    expect(lost.document?.endReason).toBe('AUTH_SESSION_LOST');
  });

  it('stops at the page limit, a lost session, the stop signal, the run time limit and a stop inside the press loop, leaving the rest unread', async () => {
    const limited = await run(fakePorts(byLinks(SITE)).ports, { maxPages: 2 });
    expect(limited.outcome).toMatchObject({ runStatus: 'PARTIAL', endReason: 'MAX_PAGES_REACHED' });
    expect(readPaths(limited.document)).toEqual(['/admin', '/admin/list']);
    expect(notRead(limited.document)).toContain('/admin/new MAX_PAGES_REACHED');

    const lost = await run(fakePorts((call) => (call.path === '/admin/list'
      ? { kind: 'SESSION_LOST', url: url('/login?token=secret'), detail: null, sessionLoss: null, violation: false, safetyViolation: null }
      : byLinks(SITE)(call))).ports);
    expect(lost.document?.endReason).toBe('AUTH_SESSION_LOST');
    expect(readPaths(lost.document)).toEqual(['/admin']);
    expect(lost.sessionLost).toHaveLength(1);
    expect(lost.sessionLost[0]).not.toContain('secret');

    const stop = new AbortController();
    const stopped = await run(fakePorts((call) => {
      stop.abort();
      return byLinks(SITE)(call);
    }).ports, { stop });
    expect(stopped.document?.endReason).toBe('STOPPED');
    expect(readPaths(stopped.document)).toEqual(['/admin']);

    let nowMs = 0;
    const timed = await run(fakePorts((call) => {
      nowMs += 1_000;
      return byLinks(SITE)(call);
    }).ports, { maxRuntimeMs: 1_500, now: () => nowMs });
    expect(timed.document?.endReason).toBe('MAX_RUNTIME_REACHED');
    expect(readPaths(timed.document)).toEqual(['/admin', '/admin/list']);

    // COV-2c（I-1 の 3）: 押す輪が停止を見て途中で止めたら、その画面の後に止める。
    const cutStop = new AbortController();
    const cut = await run(fakePorts((call) => {
      cutStop.abort();
      expect(call.options.shouldStop?.()).toBe(true);
      return byLinks(SITE)(call);
    }).ports, { stop: cutStop });
    expect(cut.document?.endReason).toBe('STOPPED');
  });

  it('ends with PREFLIGHT_FAILED without a visit, and stops at a safety violation', async () => {
    const failed = fakePorts(byLinks(SITE), false);
    const preflight = await run(failed.ports);
    expect(preflight.document?.endReason).toBe('PREFLIGHT_FAILED');
    expect(failed.calls).toEqual([]);

    const violated = await run(fakePorts((call) => readVisit(url(call.path), { links: (SITE[call.path as keyof typeof SITE] ?? []).map(url), violation: call.path === '/admin/list' })).ports);
    expect(violated.outcome).toMatchObject({ kind: 'RAN', endReason: 'SAFETY_VIOLATION' });
    expect(readPaths(violated.document)).toEqual(['/admin', '/admin/list']);
  });

  it('reads the create pages and their list page found by the audit stage first, without counting them in the page limit (OP-J, OP-R)', async () => {
    const audit = join(directory, 'audit-run');
    await mkdir(join(audit, 'pages', 'PAGE-000001'), { recursive: true });
    const linkOf = (path: string, anchorText: string): Record<string, unknown> => ({
      anchorText, ariaLabel: null, title: null, normalized: { ok: true, url: url(path) }, admission: { kind: 'INTERNAL_NAVIGABLE' },
    });
    await writeFile(join(audit, 'pages', 'PAGE-000001', 'page.json'), JSON.stringify({ evidence: [{ type: 'link', viewport: 'desktop', payload: { links: [
      linkOf('/admin/entries/form', '新規登録'), linkOf('/admin/items/new', '品目'), linkOf('/admin/items', '品目の一覧'), linkOf('/logout/new', '新規'),
    ] } }] }), 'utf8');
    const result = await run(fakePorts(byLinks(SITE)).ports, { maxPages: 1, chainedAuditRunDirectory: audit });
    expect(readPaths(result.document)).toEqual(['/admin/entries/form', '/admin/items/new', '/admin/items', '/admin']);
    expect(result.document).toMatchObject({ endReason: 'MAX_PAGES_REACHED', maxPages: 4 });
  });

  it('DSEED: queues every page the audit stage read from the start, after the create pages, and reads each once without the pages outside the audit scope', async () => {
    const audit = join(directory, 'audit-run');
    const pages: readonly (readonly [string, Record<string, unknown>])[] = [
      ['/admin', { evidence: [{ type: 'link', viewport: 'desktop', payload: { links: [
        { anchorText: '新規登録', ariaLabel: null, title: null, normalized: { ok: true, url: url('/admin/entries/form') }, admission: { kind: 'INTERNAL_NAVIGABLE' } },
      ] } }] }],
      ['/admin/list', {}], ['/admin/list/1', {}], ['/admin/hidden', {}],
      ['/admin/broken', { status: 'FAILED', incompleteReasons: [{ code: 'NAVIGATION_FAILED', detail: null }] }],
      ['/admin/away', { status: 'FAILED', incompleteReasons: [{ code: 'NAVIGATION_FAILED', detail: 'BLOCKED_EXTERNAL_REDIRECT' }] }],
    ];
    for (const [index, [path, record]] of pages.entries()) {
      const pageId = `PAGE-${String(index + 1).padStart(6, '0')}`;
      await mkdir(join(audit, 'pages', pageId), { recursive: true });
      await writeFile(join(audit, 'pages', pageId, 'page.json'), JSON.stringify({ pageUrl: url(path), status: 'AUDITED', incompleteReasons: [], ...record }), 'utf8');
    }
    const reports: RunProgressReport[] = [];
    const fake = fakePorts(byLinks({ '/admin': ['/admin/list', '/admin/fresh'], '/admin/list': ['/admin/list/1', '/admin'] }));
    const result = await run(fake.ports, { chainedAuditRunDirectory: audit, onProgress: (report) => reports.push(report) });
    expect(fake.calls.map(({ path }) => path)).toEqual(['/admin/entries/form', '/admin', '/admin/list', '/admin/list/1', '/admin/hidden', '/admin/broken', '/admin/fresh']);
    expect(result.document?.endReason).toBe('COMPLETED');
    expect(reports[0]?.pagesDiscovered).toBeGreaterThanOrEqual(6);
    // DSEED2: 見つけた画面を、点検から引き継いだ画面（点検で読んだ 5）と新しく見つけた画面（登録の画面と、押して出た画面）に分けて送り、成果物にも残す。
    expect(reports.at(-1)).toMatchObject({ pagesDiscovered: 7, pagesDiscoveredSplit: { fromAuditStage: 5, newlyFound: 2 } });
    expect(result.document?.pagesDiscoveredSplit).toEqual({ fromAuditStage: 5, newlyFound: 2 });
  });

  it('SKIP-1: does not load an audit-stage page whose both viewports have no pressable element, and keeps it as a page not read', async () => {
    const audit = join(directory, 'audit-run');
    const dom = (viewport: string, count?: number): Record<string, unknown> =>
      ({ type: 'dom', viewport, payload: count === undefined ? {} : { discoveryCandidateCount: count } });
    const pages: readonly (readonly [string, readonly unknown[]])[] = [
      ['/admin', [dom('desktop', 3), dom('mobile', 3)]],
      ['/admin/plain', [dom('desktop', 0), dom('mobile', 0)]],
      ['/admin/narrow', [dom('desktop', 0), dom('mobile', 1)]],
      ['/admin/older', [dom('desktop'), dom('mobile')]],
    ];
    for (const [index, [path, evidence]] of pages.entries()) {
      const pageId = `PAGE-${String(index + 1).padStart(6, '0')}`;
      await mkdir(join(audit, 'pages', pageId), { recursive: true });
      await writeFile(join(audit, 'pages', pageId, 'page.json'), JSON.stringify({ pageUrl: url(path), status: 'AUDITED', incompleteReasons: [], evidence }), 'utf8');
    }
    const fake = fakePorts(byLinks({}));
    const result = await run(fake.ports, { chainedAuditRunDirectory: audit });
    expect(fake.calls.map(({ path }) => path)).toEqual(['/admin', '/admin/narrow', '/admin/older']);
    expect(notRead(result.document)).toEqual(['/admin/plain NO_PRESSABLE_ELEMENTS']);
    expect(result.outcome).toMatchObject({ runStatus: 'COMPLETE', endReason: 'COMPLETED' });
  });

  it('DSEED2: carries the number of pages from the audit stage over to the continuation', async () => {
    const audit = join(directory, 'audit-run');
    for (const [index, path] of ['/admin', '/admin/list'].entries()) {
      const pageId = `PAGE-${String(index + 1).padStart(6, '0')}`;
      await mkdir(join(audit, 'pages', pageId), { recursive: true });
      await writeFile(join(audit, 'pages', pageId, 'page.json'), JSON.stringify({ pageUrl: url(path), status: 'AUDITED', incompleteReasons: [] }), 'utf8');
    }
    const stop = new AbortController();
    const output = join(directory, 'resume-chained');
    const site = byLinks({ '/admin': ['/admin/list', '/admin/fresh'] });
    const first = await run(fakePorts((call) => { stop.abort(); return site(call); }).ports, {
      chainedAuditRunDirectory: audit, checkpoint: { identity: IDENTITY }, stop, jobId: 'job-first', output,
    });
    if (first.outcome.kind !== 'RAN') throw new Error('the first crawl did not run');
    const reports: RunProgressReport[] = [];
    const resume = { runDirectory: first.outcome.runDirectory, previousJobIds: ['job-first'] };
    const second = await run(fakePorts(site).ports, {
      chainedAuditRunDirectory: audit, checkpoint: { identity: IDENTITY, resume }, jobId: 'job-second', output, onProgress: (report) => reports.push(report),
    });
    expect(second.document?.endReason).toBe('COMPLETED');
    expect(reports.at(-1)).toMatchObject({ pagesDiscovered: 3, pagesDiscoveredSplit: { fromAuditStage: 2, newlyFound: 1 } });
  });

  it('reads every edit page that an opener moved to first, without counting it in the page limit (DEF-190)', async () => {
    const opened = (path: string) => ({ url: url(path) as never, templatePath: '/admin/list/{id}', markerQueryNames: [], trail: [], markedDocument: false, markerValues: [] });
    const result = await run(fakePorts((call) => (call.path === '/admin/list'
      ? readVisit(url(call.path), { links: [url('/admin/new')], openedEditPages: [opened('/admin/list/a1b2c3d4e5'), opened('/admin/list/a1b2c3d4e59')] })
      : byLinks(SITE)(call))).ports, { maxPages: 2 });
    expect(readPaths(result.document)).toEqual(['/admin', '/admin/list', '/admin/list/a1b2c3d4e5', '/admin/list/a1b2c3d4e59']);
    expect(result.document?.maxPages).toBe(4);
  });

  /** 押下の移り先（目印の値を query に持つ）を出す入口の画面と、その移り先の画面。 */
  const pressedSite = (marker: string, frozenAnswer?: (call: VisitCall) => DiscoveryPageVisit) => (call: VisitCall): DiscoveryPageVisit => {
    if (call.path === '/find') {
      if (call.options.replayMove !== undefined) {
        return readVisit(url('/find'), { replayedMove: { url: url(`/results?q=${marker}2`), markerQueryNames: ['q'], markerValues: [`${marker}2`] } });
      }
      if (call.options.linksOnly === true) {
        // 作り直しの読み直しは押さない（リンクだけ）。
        return readVisit(url('/find'), { links: [url('/plain')] });
      }
      return readVisit(url('/find'), {
        links: [url('/plain')],
        movedPages: [{ url: url(`/results?q=${marker}`), markerQueryNames: ['q'], trail: TRAIL, markerValues: [marker] }],
      });
    }
    if (call.path.startsWith('/results') && frozenAnswer !== undefined) {
      return frozenAnswer(call);
    }
    return readVisit(url(call.path), call.path === '/plain' ? { links: [url('/find')] } : {});
  };

  it('reads a press-born page through its frozen path, loads the root outside the freeze only once, and keeps no marker value (COV-2c)', async () => {
    const fake = fakePorts(pressedSite(MARKER));
    const result = await run(fake.ports, { startPath: '/find', checkpoint: { identity: IDENTITY } });
    expect(result.document?.endReason).toBe('COMPLETED');
    const moved = fake.calls.find(({ path }) => path.startsWith('/results'));
    // 移り先は、押下を経ていない祖先（入口の画面）からたどって凍結の中で読む。祖先はもう凍結の外で読み込んだので、最初から凍結して読む（M-1）。
    expect(moved?.path).toBe(`/results?q=${MARKER}`);
    expect(moved?.options.frozenPath?.rootUrl).toBe(url('/find'));
    expect(moved?.options.frozenFromStart).toBe(true);
    expect(new URL(result.document?.pages.find((page) => page.url.includes('/results'))?.url ?? url('/')).searchParams.get('q')).toContain('REDACTED');
    expect(JSON.stringify(result.document)).not.toContain(MARKER);
    expect(result.checkpointText).not.toBeNull();
    expect(result.checkpointText ?? '').not.toContain(MARKER);

    // 最初から凍結して読めなかったときは、今の形に戻して読み、戻した回数を残す。
    const fallback = fakePorts(pressedSite(MARKER, (call) => (call.options.frozenFromStart === true
      ? { kind: 'NAVIGATION_FAILED', violation: false, safetyViolation: null }
      : readVisit(url('/results')))));
    const fellBack = await run(fallback.ports, { startPath: '/find', jobId: 'job-fallback' });
    expect(fallback.calls.filter(({ path }) => path.startsWith('/results')).map(({ options }) => options.frozenFromStart === true)).toEqual([true, false]);
    expect(fellBack.document?.frozenStartFallbacks).toBe(1);
  });

  it('continues the same Run from the checkpoint without reading the read pages again, and rebuilds a redacted page by replaying its press', async () => {
    const stop = new AbortController();
    const first = fakePorts((call) => {
      stop.abort();
      return pressedSite(MARKER)(call);
    });
    const output = join(directory, 'resume');
    const firstRun = await run(first.ports, { startPath: '/find', checkpoint: { identity: IDENTITY }, stop, jobId: 'job-first', output });
    expect(firstRun.document?.endReason).toBe('STOPPED');
    if (firstRun.outcome.kind !== 'RAN') throw new Error('the first crawl did not run');
    expect(firstRun.checkpointText ?? '').not.toContain(MARKER);

    const second = fakePorts(pressedSite(MARKER));
    const resume = { runDirectory: firstRun.outcome.runDirectory, previousJobIds: ['job-first'] };
    const secondRun = await run(second.ports, { startPath: '/find', checkpoint: { identity: IDENTITY, resume }, jobId: 'job-second', output });
    expect(secondRun.outcome).toMatchObject({ kind: 'RAN', runId: firstRun.outcome.runId });
    expect(secondRun.document?.endReason).toBe('COMPLETED');
    // 入口の画面は、伏せた移り先を作り直すために読み直して押し直すだけ（記録は前の実行のまま）。
    expect(second.calls.map(({ path, options }) => `${path}${options.replayMove === undefined ? '' : ' replay'}`))
      .toEqual(['/find', '/find replay', '/plain', `/results?q=${MARKER}2`]);
    expect(readPaths(secondRun.document).map((path) => path.split('?')[0])).toEqual(['/find', '/plain', '/results']);
    expect(JSON.stringify(secondRun.document)).not.toContain(MARKER);
    expect(secondRun.checkpointText ?? '').not.toContain(MARKER);

    // 別のジョブ・別の設定の保存、壊れた保存は、口を開かずに止める（新しい Run を始めない）。
    for (const checkpoint of [
      { identity: IDENTITY, resume: { ...resume, previousJobIds: ['job-other'] } },
      { identity: { ...IDENTITY, targetConfigSha256: 'c'.repeat(64) }, resume },
      { identity: { ...IDENTITY, authenticationSha256: 'd'.repeat(64) }, resume },
    ]) {
      const refused = fakePorts(pressedSite(MARKER));
      expect((await run(refused.ports, { startPath: '/find', checkpoint, jobId: 'job-third', output })).outcome.kind).toBe('RESUME_UNAVAILABLE');
      expect(refused.opens).toEqual([]);
    }
    // 待ち行列の状態の URL が場所の鍵と合わない保存（スキーマには通る）も、口を開かずに止める（SFIX-1104-2）。
    // Q54a: 全体を書いた前の版（2.0）の形にして書く（journal の行を直すと要約が合わなくなるので）。
    const checkpointFile = artifactFilePath(firstRun.outcome.runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH);
    const { journal: _journal, ...whole } = structuredClone(await readDiscoveryCheckpointDocument(firstRun.outcome.runDirectory));
    const saved = { ...whole, schemaVersion: 'discovery-checkpoint-schema/2.0' } as unknown as { coverage: { states: { url: string }[] } };
    const [state] = saved.coverage.states;
    if (state === undefined) throw new Error('the checkpoint has no state');
    state.url = `${state.url}?changed=1`;
    expect((await validateArtifact('discovery-checkpoint', saved)).ok).toBe(true);
    await writeFile(checkpointFile, JSON.stringify(saved), 'utf8');
    const mismatched = fakePorts(pressedSite(MARKER));
    expect((await run(mismatched.ports, { startPath: '/find', checkpoint: { identity: IDENTITY, resume }, jobId: 'job-fifth', output })).outcome.kind)
      .toBe('RESUME_UNAVAILABLE');
    expect(mismatched.opens).toEqual([]);
    await writeFile(checkpointFile, '{ broken', 'utf8');
    const broken = fakePorts(pressedSite(MARKER));
    expect((await run(broken.ports, { startPath: '/find', checkpoint: { identity: IDENTITY, resume }, jobId: 'job-fourth', output })).outcome.kind).toBe('RESUME_UNAVAILABLE');
    expect(broken.opens).toEqual([]);
  });

  // RS2（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D4）: もう一度の開始の続きは、同じ連なりの前の操作さがしのジョブのどれかの保存を使い、
  // 使えない保存（別の設定など）なら止めずに新しい Run を始める（ログインし直した続きは、今のとおり止める。上の場面）。
  it('continues the Run of any earlier discovery job of the same chain, and starts a new Run when the next start cannot use the checkpoint (RS2)', async () => {
    const stop = new AbortController();
    const output = join(directory, 'resume-chain');
    const first = await run(fakePorts((call) => { stop.abort(); return byLinks(SITE)(call); }).ports, { checkpoint: { identity: IDENTITY }, stop, jobId: 'job-a', output });
    if (first.outcome.kind !== 'RAN') throw new Error('the first crawl did not run');
    const firstPaths = readPaths(first.document);

    const continued = fakePorts(byLinks(SITE));
    const resume = { runDirectory: first.outcome.runDirectory, previousJobIds: ['job-0', 'job-a'] };
    const second = await run(continued.ports, { checkpoint: { identity: IDENTITY, resume }, jobId: 'job-b', output });
    expect(second.outcome).toMatchObject({ kind: 'RAN', runId: first.outcome.runId });
    expect(continued.calls.map(({ path }) => path).filter((path) => firstPaths.includes(path))).toEqual([]);
    expect(second.document?.jobId).toBe('job-b');
    expect(readPaths(second.document)).toEqual(expect.arrayContaining([...firstPaths]));

    const fresh = fakePorts(byLinks(SITE));
    const other = await run(fresh.ports, {
      checkpoint: { identity: { ...IDENTITY, targetConfigSha256: 'c'.repeat(64) }, resume: { ...resume, newRunWhenUnusable: true } },
      jobId: 'job-c', output: join(directory, 'resume-chain-new'),
    });
    expect(other.outcome.kind === 'RAN' && other.outcome.runDirectory !== first.outcome.runDirectory).toBe(true);
    expect(fresh.calls.map(({ path }) => path)).toEqual(expect.arrayContaining([...firstPaths]));
  });

  // RS2b: 違反を見つけたら、続きのための保存に印を書く（点検の `safetyViolationDetected` と同じ名前）。成果物を書く前に落ちても、親の判定とワーカーの照合の
  // どちらも、印のある保存を続きにしない。
  it('marks the checkpoint at a safety violation, and neither the parent nor the worker continues a Run from a marked checkpoint (RS2b)', async () => {
    const output = join(directory, 'violation-mark');
    const violated = await run(fakePorts((call) => readVisit(url(call.path), { links: (SITE[call.path as keyof typeof SITE] ?? []).map(url), violation: call.path === '/admin/list' })).ports,
      { checkpoint: { identity: IDENTITY }, jobId: 'job-v', output });
    if (violated.outcome.kind !== 'RAN') throw new Error('the crawl did not run');
    const { runDirectory } = violated.outcome;
    expect((await readDiscoveryCheckpointDocument(runDirectory)).safetyViolationDetected).toBe(true);
    expect(await chainDiscoveryCheckpointSafetyViolationOf(output, { jobKind: 'DISCOVERY', runDirectory: relative(output, runDirectory) })).toBe(true);

    const resume = { runDirectory, previousJobIds: ['job-v'] };
    expect((await run(fakePorts(byLinks(SITE)).ports, { checkpoint: { identity: IDENTITY, resume }, jobId: 'job-w', output })).outcome.kind).toBe('RESUME_UNAVAILABLE');
    const fresh = await run(fakePorts(byLinks(SITE)).ports, { checkpoint: { identity: IDENTITY, resume: { ...resume, newRunWhenUnusable: true } }, jobId: 'job-x', output: join(directory, 'violation-mark-new') });
    expect(fresh.outcome.kind === 'RAN' && fresh.outcome.runDirectory !== runDirectory).toBe(true);
  });

  it('reloads the page for the candidates left behind and records that it reloaded (COV-2)', async () => {
    const left = { submissionProbe: { reason: 'PAGE_CHANGED' } } as unknown as DiscoveryCandidate;
    const record: DiscoveryReadPageRecord = { location: { origin: ORIGIN, path: '/admin/new' }, incompleteReasons: [], candidates: [left] };
    const fake = fakePorts((call) => (call.path === '/admin/new' && call.options.reprobe === undefined
      ? readVisit(url(call.path), { record, probe: { culprit: null, continuation: null, pressed: 1, leftBehind: new Map([[0, TRAIL]]), candidateKeys: undefined, optionStages: [] } })
      : byLinks(SITE)(call)));
    const config = createTestConfig(ORIGIN, '/admin/new', { audit: { screenshots: false }, output: { directory } });
    const outcome = await executeDiscoveryRun({
      config, jobId: 'job-reprobe', authentication, launchBrowser: () => Promise.reject(new Error('no browser')),
      clock: () => new Date(), now: () => Date.now(), sleep: async () => undefined, stopSignal: new AbortController().signal, crawlPorts: fake.ports,
    }, { onRunStarted: () => undefined, onSessionLost: () => undefined });
    if (outcome.kind !== 'RAN') throw new Error('the crawl did not run');
    expect(fake.calls.map(({ path, options }) => [path, [...(options.reprobe?.candidates ?? [])], options.reprobe?.replay])).toEqual([
      ['/admin/new', [], undefined],
      ['/admin/new', [0], TRAIL],
    ]);
    const document = JSON.parse(readFileSync(artifactFilePath(outcome.runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument;
    expect(document.pages.find((page) => page.state === 'READ')).toMatchObject({ reloadedForProbe: true });
  });

  it('DTIME (DBG-1): records the time breakdown of a read page only when the debug timing is on, also in the debug timing file', async () => {
    let clock = 0;
    const left = { submissionProbe: { reason: 'PAGE_CHANGED' } } as unknown as DiscoveryCandidate;
    const record: DiscoveryReadPageRecord = { location: { origin: ORIGIN, path: '/admin/new' }, incompleteReasons: [], candidates: [left] };
    const ports = () => fakePorts(async (call) => {
      // 口の向こうの 1 回の読み込み（100 ms）と、測らない処理（10 ms）。
      await call.options.timing?.measure('LOAD', async () => { clock += 100; });
      clock += 10;
      return call.options.reprobe === undefined
        ? readVisit(url(call.path), { record, probe: { culprit: null, continuation: null, pressed: 1, leftBehind: new Map([[0, TRAIL]]), candidateKeys: undefined, optionStages: [] } })
        : readVisit(url(call.path));
    }).ports;
    const debugFileOf = (outcome: DiscoveryRunOutcome): string | null => {
      if (outcome.kind !== 'RAN') return null;
      try {
        return readFileSync(artifactFilePath(outcome.runDirectory, DEBUG_TIMING_FILE_NAME), 'utf8');
      } catch {
        return null;
      }
    };
    // SLIM（設計書 2.3 (a)）: 画面を終えるたびに書き出す（進み具合を送る時点で、その画面の行がファイルにある）。
    let runDirectory = '';
    const writtenAtProgress: string[] = [];
    const on = await run(ports(), {
      startPath: '/admin/new?token=secret-value', now: () => clock, debugTiming: true,
      onRunStarted: (directory) => { runDirectory = directory; },
      onProgress: () => {
        try {
          writtenAtProgress.push(readFileSync(artifactFilePath(runDirectory, DEBUG_TIMING_FILE_NAME), 'utf8'));
        } catch {
          writtenAtProgress.push('');
        }
      },
    });
    const page = on.document?.pages.find((entry) => entry.state === 'READ');
    expect(page?.state === 'READ' ? page.timeBreakdown : null).toMatchObject({ totalMs: 220, loadMs: 200, loads: 2, reloads: 1, otherMs: 20, stageEndMs: 0 });
    const text = debugFileOf(on.outcome) ?? '';
    expect(text).toContain('"point":"DISCOVERY_PAGE"');
    // PERF-06 の D5: 行に作業のレーン（P=1 は 0）。
    expect(text.split('\n').filter((line) => line.includes('"point":"DISCOVERY_')).every((line) => line.includes('"lane":0'))).toBe(true);
    expect(writtenAtProgress.some((written) => written.includes('"point":"DISCOVERY_PAGE"'))).toBe(true);
    expect(text).not.toContain('secret-value');

    const off = await run(ports(), { startPath: '/admin/new', now: () => clock });
    const offPage = off.document?.pages.find((entry) => entry.state === 'READ');
    expect(offPage?.state === 'READ' ? offPage.timeBreakdown : null).toBeUndefined();
    expect(debugFileOf(off.outcome)).toBeNull();
  });

  it('DPROG (a): counts a page left unread outside the freeze as checked, so the progress reaches the found pages', async () => {
    // 入口の画面のリンクの 1 つが、押下で入れた目印の値を持つ（凍結の外では読まない画面になる）。
    const site = (call: VisitCall): DiscoveryPageVisit => (call.path === '/find' && call.options.replayMove === undefined && call.options.linksOnly !== true
      ? readVisit(url('/find'), {
        links: [url(`/echo?v=${MARKER}`)],
        movedPages: [{ url: url(`/results?q=${MARKER}`), markerQueryNames: ['q'], trail: TRAIL, markerValues: [MARKER] }],
      })
      : readVisit(url(call.path)));
    const fake = fakePorts(site);
    const reports: RunProgressReport[] = [];
    const config = createTestConfig(ORIGIN, '/find', { audit: { screenshots: false }, output: { directory } });
    const outcome = await executeDiscoveryRun({
      config, jobId: 'job-dprog-a', authentication, launchBrowser: () => Promise.reject(new Error('no browser')),
      clock: () => new Date(), now: () => Date.now(), sleep: async () => undefined, stopSignal: new AbortController().signal, crawlPorts: fake.ports,
    }, { onRunStarted: () => undefined, onSessionLost: () => undefined, onProgress: (report) => { reports.push(report); } });
    if (outcome.kind !== 'RAN') throw new Error('the crawl did not run');
    const document = JSON.parse(readFileSync(artifactFilePath(outcome.runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument;
    expect(notRead(document)).toHaveLength(1);
    expect(reports.at(-1)).toMatchObject({ pagesFinished: 3, pagesDiscovered: 3 });
    // DSEED2: 連鎖でない操作さがし（点検の段がない）は、見つけた画面を分けない（今のまま）。
    expect(reports.some((report) => report.pagesDiscoveredSplit !== undefined)).toBe(false);
    expect(document.pagesDiscoveredSplit).toBeUndefined();
  });
});

describe('RB-8 (S4): the order of a frozen path (walkFrozenPath)', () => {
  const steps = (frozen: boolean, verdicts: Readonly<Record<string, 'READABLE' | 'NAVIGATION_FAILED' | 'HTTP_ERROR_STATUS'>> = {}) => {
    const events: string[] = [];
    return {
      events,
      steps: {
        freezeRoot: async () => { events.push('freeze'); return frozen; },
        loadHop: async (hop: string) => { events.push(`load ${hop}`); return verdicts[hop] ?? 'READABLE'; },
        afterStep: () => { events.push('check'); },
      },
    };
  };

  it('freezes the root before loading the hops in order, and loads no hop when the root cannot be frozen', async () => {
    const readable = steps(true);
    expect(await walkFrozenPath(['/r1', '/r2'], readable.steps)).toEqual({ kind: 'READABLE' });
    expect(readable.events).toEqual(['freeze', 'check', 'load /r1', 'check', 'load /r2', 'check']);

    const unfrozen = steps(false);
    // REV-RB8911 M-1: 凍結できない根は、読み込みの失敗ではなく、凍結できない意味の結果（呼ぶ側は `INCOMPLETE_FREEZE_UNAVAILABLE` の画面にする）。
    expect(await walkFrozenPath(['/r1', '/r2'], unfrozen.steps)).toEqual({ kind: 'FREEZE_UNAVAILABLE', afterRoot: false });
    expect(unfrozen.events).toEqual(['freeze', 'check']);
  });

  it('stops at the first hop that cannot be read, as a failure after the root', async () => {
    const failing = steps(true, { '/r1': 'HTTP_ERROR_STATUS' });
    expect(await walkFrozenPath(['/r1', '/r2'], failing.steps)).toEqual({ kind: 'HTTP_ERROR_STATUS', afterRoot: true });
    expect(failing.events).toEqual(['freeze', 'check', 'load /r1']);
  });
});

describe('RB-8: reloading for the remaining candidates (reprobeRemaining)', () => {
  const candidateWith = (reason: string | null): DiscoveryCandidate =>
    ({ submissionProbe: reason === null ? { result: 'NO_REQUEST', reason: null } : { result: 'NOT_OBSERVED', reason } }) as unknown as DiscoveryCandidate;
  const pageWith = (reasons: readonly (string | null)[], leftBehind: ReadonlyMap<number, typeof TRAIL>): ReadVisit => readVisit(url('/page'), {
    record: { location: { origin: ORIGIN, path: '/page' }, incompleteReasons: [], candidates: reasons.map(candidateWith) },
    probe: { culprit: null, continuation: null, pressed: 1, leftBehind, candidateKeys: undefined, optionStages: [] },
  });

  it('reloads once per replay group, gives up a candidate that made no progress, and needs no reload for a page without remains', async () => {
    expect(await reprobeRemaining(pageWith([null], new Map()), () => Promise.reject(new Error('no reload')), () => false)).toBeNull();
    const reloads: number[][] = [];
    const continued = await reprobeRemaining(pageWith(['PAGE_CHANGED', 'PAGE_CHANGED'], new Map([[0, TRAIL], [1, TRAIL]])), async (reprobe) => {
      reloads.push([...reprobe.candidates]);
      // 押せずに、同じ候補が残ったまま（進みがない）。
      return pageWith(['PAGE_CHANGED', 'PAGE_CHANGED'], new Map([[0, TRAIL], [1, TRAIL]]));
    }, () => false);
    expect(reloads).toEqual([[0, 1]]);
    expect(continued).toMatchObject({ reloaded: true, stop: null });
  });

  it('stops reloading at a lost session or at the stop signal', async () => {
    const lost: DiscoveryPageVisit = { kind: 'SESSION_LOST', url: url('/login'), detail: null, sessionLoss: null, violation: false, safetyViolation: null };
    const page = pageWith(['PAGE_CHANGED'], new Map([[0, TRAIL]]));
    expect((await reprobeRemaining(page, async () => lost, () => false))?.stop).toEqual(lost);
    let reloaded = false;
    expect(await reprobeRemaining(page, async () => { reloaded = true; return lost; }, () => true)).toMatchObject({ reloaded: false, stop: null });
    expect(reloaded).toBe(false);
  });
});
