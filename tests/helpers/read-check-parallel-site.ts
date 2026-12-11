// PERF-07 の R4（設計書 `doc/design/2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: 見るだけの確かめの並列の結合と手動の測定が共有する支度
// （テストの補助）。既存の READ の確かめの fixture（`discovery-site-fixture.ts` の `readCheckPages`）を立て、本物の発見で候補を取り、T27e と同じ定義（3 つの
// まとまり: 注文の一覧・詳しい照会・誤りの検索）を作る。`readChecksWith` は本物の `executeReadCheckRun` を並列度（依存の注入）を変えて 1 回動かし、意味と
// サーバの記録を返す。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { AuditConfig } from '../../src/config/types.js';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import type { WorkerStartReadCheck } from '../../src/control/worker-protocol.js';
import { DISCOVERY_ARTIFACT_FILE_NAME, READ_EVIDENCE_ARTIFACT_FILE_NAME, artifactFilePath } from '../../src/core/artifact-layout.js';
import type { AuthenticatedStorageState } from '../../src/core/authenticated-storage-state.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import type { DiscoveryCandidate } from '../../src/discovery/candidate-contracts.js';
import { discoveryCandidatesOf, type DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import type { ReadEvidenceDocument } from '../../src/discovery/read-check-evaluation.js';
import { discoverySettlePolicyOf } from '../../src/browser/discovery/settle.js';
import type { LaneSeriesStates } from '../../src/orchestration/audit-stage-run.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import { executeDiscoveryRun } from '../../src/worker/discovery-run.js';
import { executeReadCheckRun } from '../../src/worker/read-check-run.js';
import {
  DISCOVERY_SITE_LOCAL_STORAGE_ITEM,
  DISCOVERY_SITE_PATHS,
  DISCOVERY_SITE_READ_CHECK_PATHS,
  DISCOVERY_SITE_SESSION_COOKIE,
  startDiscoverySite,
  type DiscoverySite,
} from './discovery-site-fixture.js';
import { READ_METHODS } from './leak-places.js';
import { recordingLoadsWithInterval, type RecordedLoad } from './navigation-pacer.js';
import { readEvidenceMeaningOf, type ReadEvidenceMeaning } from './read-evidence-meaning.js';
import { createTestConfig } from './test-config.js';
import { TEST_SHORT_SETTLE_OBSERVATION_WINDOWS } from './test-waits.js';

/**
 * 読み込みの最小の間隔（ms。ループバックの fixture なので短くする）。P13 から間隔は画面の最初の読み込みから数えるので、1 画面の処理（P=1 で約 1.1 秒。
 * 2026-12-07）より長くして、次の画面の前の待ちが効くようにする。
 */
export const READ_CHECK_PARALLEL_INTERVAL_MS = 1_500;
const ENOUGH_PAGES = 50;
const R = DISCOVERY_SITE_READ_CHECK_PATHS;

/** 1 回の見るだけの確かめの結果。 */
export interface ReadCheckParallelRun {
  readonly meaning: ReadEvidenceMeaning;
  readonly document: ReadEvidenceDocument;
  readonly text: string;
  /** 管理画面の文書の要求（query を除いた path と届いた時刻）。 */
  readonly documents: readonly { readonly path: string; readonly at: number }[];
  readonly nonReads: readonly string[];
  readonly elapsedMs: number;
  /** DEF-340: 許可を受けた読み込み（レーン・種類・時刻）。 */
  readonly loads: readonly RecordedLoad[];
}

export interface ReadCheckParallelSite {
  readonly site: DiscoverySite;
  readonly checks: readonly WorkerStartReadCheck[];
  /** セッションの状態（Cookie と localStorage）。 */
  stateOf(session: string): AuthenticatedStorageState;
  /** `signedIn` は認証付きの Run（セッションの切れの path がある）。偽はログインのない Run（同じセッションの Cookie を渡すが、並べてよい Run として扱う）。 */
  authenticationFor(session: string, signedIn: boolean): RunAuthentication;
  readChecksWith(parallelism: number, authentication: RunAuthentication, laneSeriesSeed?: LaneSeriesStates): Promise<ReadCheckParallelRun>;
  /** 第 1・第 2 のまとまりの画面（重ねて読んだかを見る）。 */
  readonly groupPaths: { readonly first: string; readonly second: string };
  close(): Promise<void>;
}

/** fixture を立て、発見を 1 回動かして定義を作る（出力は `outputDirectory` の下）。 */
export async function startReadCheckParallelSite(launch: () => Promise<Browser>, outputDirectory: string): Promise<ReadCheckParallelSite> {
  const site = await startDiscoverySite({ readCheckPages: true });
  let jobCount = 0;
  const configFor = (): AuditConfig => {
    jobCount += 1;
    return createTestConfig(site.origin, DISCOVERY_SITE_PATHS.admin, {
      crawl: { maxPages: ENOUGH_PAGES, minNavigationIntervalMs: READ_CHECK_PARALLEL_INTERVAL_MS },
      audit: { screenshots: false },
      output: { directory: join(outputDirectory, `job-${String(jobCount)}`) },
    });
  };
  const stateOf = (session: string): AuthenticatedStorageState => ({
    cookies: [{ name: DISCOVERY_SITE_SESSION_COOKIE, value: session, domain: new URL(site.origin).hostname, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [{ origin: site.origin, localStorage: [{ name: DISCOVERY_SITE_LOCAL_STORAGE_ITEM, value: 'seed' }] }],
  });
  const authenticationFor = (session: string, signedIn: boolean): RunAuthentication => ({
    initialState: stateOf(session),
    approvedTestOrigins: [site.origin],
    auditExclusions: { excludedPathPrefixes: [DISCOVERY_SITE_PATHS.logout, R.privateArea], auditPathPrefixes: [DISCOVERY_SITE_PATHS.admin], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
    sessionLostPathPrefix: signedIn ? DISCOVERY_SITE_PATHS.login : null,
    filterState: filterAuthenticatedState,
  });
  try {
    const outcome = await executeDiscoveryRun({
      config: configFor(), jobId: 'job-discovery-for-read', authentication: authenticationFor(site.issueSession(), true), launchBrowser: launch,
      clock: () => new Date(), now: () => Date.now(), stopSignal: new AbortController().signal,
    }, { onRunStarted: () => undefined, onSessionLost: () => undefined });
    if (outcome.kind !== 'RAN') throw new Error('the discovery did not run');
    const candidates = discoveryCandidatesOf(JSON.parse(readFileSync(artifactFilePath(outcome.runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument);
    const formOn = (path: string): DiscoveryCandidate => {
      const form = candidates.find((candidate) => candidate.page.path === path && candidate.kind === 'FORM');
      if (form === undefined) throw new Error(`no form on ${path}`);
      return form;
    };
    const of = (path: string, index: number, parameters: Record<string, string>, expectations: WorkerStartReadCheck['definition']['expectations']): WorkerStartReadCheck => {
      const candidate = formOn(path);
      return {
        readCheckId: `read-${String(index)}`, readCheckRevision: 1, targetPage: candidate.page,
        definition: { targetIdentityDigest: candidate.identityDigest, parameters, expectations },
      };
    };
    const checks = [
      of(R.orders, 1, { q: 'りんご' }, [{ kind: 'ROW_COUNT_EQUALS', count: 2 }, { kind: 'TEXT_CONTAINS', text: 'りんごジュース' }]),
      of(R.orders, 2, { q: 'りんご', status: 'open' }, [{ kind: 'ROW_COUNT_EQUALS', count: 2 }]),
      of(R.orders, 3, { status: 'closed' }, [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }]),
      of(R.lookup, 4, { id: 'A-2' }, [{ kind: 'DETAIL_FIELD_EQUALS', field: '名前', value: 'みかん' }]),
      of(R.lookup, 5, { id: 'A-1' }, [{ kind: 'ROW_COUNT_EQUALS', count: 1 }]),
      of(R.brokenSearch, 6, { kind: 'error' }, [{ kind: 'ROW_COUNT_EQUALS', count: 1 }]),
    ];
    const readChecksWith = async (parallelism: number, authentication: RunAuthentication, laneSeriesSeed?: LaneSeriesStates): Promise<ReadCheckParallelRun> => {
      const since = site.requests.length;
      const recorded = recordingLoadsWithInterval(READ_CHECK_PARALLEL_INTERVAL_MS);
      const startedAt = Date.now();
      const ran = await executeReadCheckRun({
        config: configFor(), jobId: 'job-read-check-parallel', authentication, readChecks: checks, launchBrowser: launch,
        clock: () => new Date(), now: () => Date.now(), stopSignal: new AbortController().signal,
        settlePolicy: discoverySettlePolicyOf(TEST_SHORT_SETTLE_OBSERVATION_WINDOWS),
        readCheckParallelism: parallelism, navigationPacer: recorded.pacer,
        ...(laneSeriesSeed === undefined ? {} : { laneSeriesSeed }),
      }, { onRunStarted: () => undefined, onSessionLost: () => undefined });
      const elapsedMs = Date.now() - startedAt;
      if (ran.kind !== 'RAN') throw new Error(`the READ check did not run: ${ran.kind}`);
      const text = readFileSync(artifactFilePath(ran.runDirectory, READ_EVIDENCE_ARTIFACT_FILE_NAME), 'utf8');
      const document = JSON.parse(text) as ReadEvidenceDocument;
      const requests = site.requests.slice(since);
      return {
        meaning: readEvidenceMeaningOf(document), document, text, elapsedMs, loads: recorded.loads,
        documents: requests.filter(({ adminDocument }) => adminDocument).map(({ path, at }) => ({ path: path.split('?')[0] ?? path, at })),
        nonReads: requests.filter(({ method }) => !READ_METHODS.has(method)).map(({ method, path }) => `${method} ${path}`),
      };
    };
    return { site, checks, stateOf, authenticationFor, readChecksWith, groupPaths: { first: R.orders, second: R.lookup }, close: () => site.close() };
  } catch (error) {
    await site.close();
    throw error;
  }
}

/** 隣どうしの文書の要求の、サーバが受けた時刻の間隔（ms）。 */
export const documentGapsOf = (run: Pick<ReadCheckParallelRun, 'documents'>): readonly number[] =>
  run.documents.slice(1).map(({ at }, index) => at - (run.documents[index]?.at ?? Number.NaN));
