// FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1、5 章の 2026-10-22 の FM2d の Blocker の行）: まとめて実行の、ジョブの管理の側の決まり
// （`startStageChain` と段の進め方）を、偽のワーカー（`tests/helpers/fake-audit-worker.ts` の `chain`）を本物の `fork` で起動して確かめる（ワーカーの段の進め方は
// 単体の `audit-worker-session-chain.test.ts`・`chain-stage.test.ts`、画面からの端から端は `full-flow.test.ts`）。
// - 段の並びはモードで決まる（`TEST_AUTH_PASSIVE` と、MI-5 から `TEST_APPROVED_WRITE`: 監査 → 発見 → READ、公開の監査: 拒む）。段ごとにジョブの行を作る。
// - READ の段の対象の画面は、発見の段の索引を記録した後に決めて、`NEXT_STAGE` で渡す。定義が 0 件なら READ を行わない（失敗にしない）。
// - 手動のログインの自動の登録（改訂を進める）は、連鎖の最後に 1 回だけ（記録は最初の段のジョブ）。途中の段のジョブの行は、始めた時の改訂のまま。
//   OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D4、4.1.3 の 1）で置き換えた: 登録は、ログインの直後（点検と操作さがしの前）に 1 回だけ。
//   連鎖は、親が自分で進めた改訂を基準に進み、後の段のジョブの行は登録の後の改訂。
// - 止める理由: 止める要求（連鎖の全体を止める）、段の未完了の理由（サービスの要求の上限など）、改訂の変化。止めたら次の段を始めない（`CHAIN_END`）。
// - 段の間に、同じプロファイルのほかのジョブを始められない。ほかのサイトのジョブが動いていても、連鎖は次の段へ進む（PAR-b）。
// 管理データと出力先は一時のフォルダだけを使う。起動したワーカーは、すべて止まったことを確かめる。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wait as sleep } from '../../src/core/deadline.js';
import { type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import { MIN_PROFILE_REVISION } from '../../src/control/contracts.js';
import type { AuditJobManager, AuditWorkerForker } from '../../src/control/job/audit-job-manager.js';
import type { AuditJobView } from '../../src/control/job/job-store.js';
import { UNCONFIRMED_SIDE_EFFECTS } from '../../src/control/approval/api-scenario-draft.js';
import { createScenario } from '../../src/control/approval/scenario-store.js';
import { discoveryIndexEntryOf, recordDiscoveryCandidates } from '../../src/control/job/discovery-index-store.js';
import { createReadCheck, readRecentReadCheckResults } from '../../src/control/job/read-check-store.js';
import type { StageChainView } from '../../src/control/job/stage-chain-policy.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile, getProfile, readProfileDisplaySettings, updateProfile } from '../../src/control/store/profile-store.js';
import { chainAuditEffectiveConfigOf } from '../../src/core/effective-config-comparison.js';
import type { EffectiveAuditConfig } from '../../src/core/evidence-types.js';
import { sampleRunCheckpoint } from '../helpers/run-checkpoint-samples.js';
import type { DiscoveredCandidate, DiscoveryCandidate } from '../../src/discovery/candidate-contracts.js';
import { classifyCandidate } from '../../src/discovery/classify.js';
import {
  DISCOVERY_ARTIFACT_SCHEMA_VERSION,
  discoveryReadPagePaths,
  discoverySummaryOf,
  mergeDiscoveryCandidates,
  type DiscoveryDocument,
} from '../../src/discovery/discovery-result.js';
import { computeCandidateDigests } from '../../src/discovery/fingerprint.js';
import { writeFakeWorker, type FakeWorker, type FakeWorkerValues } from '../helpers/fake-audit-worker.js';
import { createCountingFork } from '../helpers/worker-fork.js';
import { createTestCredentialStore, type TestCredentialStore } from '../helpers/test-credential-store.js';
import {
  awaitWorkersExit,
  createFakeWorkerJobManager,
  expectWorkersExited,
  fakeWorkerValuesOf,
  withOutputDirectory,
} from '../helpers/job-test-support.js';
import { sampleAction, sampleField, sampleForm } from '../unit/discovery-candidate-samples.js';
import {
  DRIFTED_CONTEXT,
  PUBLIC_TARGET_PATH,
  SECOND_PUBLIC_TARGET_PATH,
  TEST_ORIGIN,
  TEST_TARGET_PATH,
  publicProfile,
  resolveTestContext,
  testAuthProfile,
  testWriteProfile,
} from './control-profile-fixtures.js';

const RUN_IDS = Object.freeze(['RUN-20261022000000', 'RUN-20261022000100', 'RUN-20261022000200']);
const TARGET_CONFIG_TEXT = JSON.stringify({ target: { id: 'example-test' } });
const PROFILE_ID = 'example-stage-chain';
/** 別のサイトの公開の点検のプロファイル（PAR-b）。 */
const OTHER_SITE_PROFILE_ID = 'example-stage-chain-other-site';
const OUTPUT_DIRECTORY = 'stage-chain-output';
const SERVICE_ORIGIN = 'https://service.example.invalid';
const TEST_TIMEOUT_MS = 60_000;
const WAIT_LIMIT_MS = 20_000;
const WAIT_POLL_MS = 20;

/** 手動のログインの段で通した送信の一覧（自動の登録の材料。値を持たない）。 */
const PASSED_REQUESTS = Object.freeze({
  requests: [
    { origin: SERVICE_ORIGIN, path: '/auth/v1/token', resourceType: 'fetch', reason: 'NON_READ_METHOD', count: 1, query: { names: ['grant_type'], omitted: 0, values: [{ name: 'grant_type', value: 'password' }] } },
  ],
  unlisted: 0,
});
const LOGIN_OBSERVATION = Object.freeze({ storageKeys: { origin: TEST_ORIGIN, shapes: [{ prefix: '', suffix: '-token' }], omitted: 0 } });

const setupFor = (profileRevision: number): AuthSetup => ({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: PROFILE_ID,
  profileRevision,
  loginStartUrl: `${TEST_ORIGIN}/admin/login`,
  loginPostEndpoints: [{ origin: TEST_ORIGIN, path: '/admin/login' }],
  successCondition: { pathPrefix: '/admin/dashboard', selector: null },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin/'],
  maxLoginAttempts: 2,
  allowedIdpOrigins: [],
  automatedLogin: null,
});

const ALLOWED: ReadonlySet<string> = new Set([TEST_ORIGIN]);
const SEARCH: DiscoveryCandidate = ((discovered: DiscoveredCandidate) => ({
  ...discovered,
  ...classifyCandidate(discovered, { allowedOrigins: ALLOWED }),
  ...computeCandidateDigests(discovered),
}))(sampleForm({
  page: { origin: TEST_ORIGIN, path: '/admin/items' }, formMethod: 'GET', action: sampleAction('/admin/items', [], TEST_ORIGIN), submitterText: '検索',
  fields: [sampleField('q', 'search')],
}));

/** 発見の段の成果物（ジョブの ID と Run の ID は、偽のワーカーが置き換える）。 */
const DISCOVERY_DOCUMENT: DiscoveryDocument = {
  schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION,
  jobId: '__JOB_ID__',
  runId: '__RUN_ID__' as DiscoveryDocument['runId'],
  startedAt: '20261022000000',
  finishedAt: '20261022000100',
  runStatus: 'COMPLETE',
  endReason: 'COMPLETED',
  maxPages: 10,
  pages: [
    { url: `${TEST_ORIGIN}/admin/items`, state: 'READ', record: { location: { origin: TEST_ORIGIN, path: '/admin/items' }, incompleteReasons: [], candidates: [SEARCH] }, blockedRequests: 0 },
  ],
  omittedUnreadPages: 0,
};

/**
 * RCA-6: 発見の段の既定の成果物（GET の検索フォームなし。検索の確かめの組ができないので、READ の段を行うかは人の定義だけで決まる）。組のある場面は
 * `DISCOVERY_DOCUMENT` を渡す。
 */
const NO_SEARCH_DOCUMENT: DiscoveryDocument = { ...DISCOVERY_DOCUMENT, pages: [] };

let workDirectory = '';
let database: ControlDatabase;
let manager: AuditJobManager | undefined;
/** 資格情報のファイルの部品（偽の暗号化。本物は開始ごとに暗号化の確かめで PowerShell を 2 回起こし、1 回の開始に 2.5 秒前後かかる）。 */
let credentials: TestCredentialStore;
const forks = createCountingFork();
const children = forks.children;

const fakeWorker = (
  chain: NonNullable<FakeWorkerValues['chain']>,
  extra: Partial<FakeWorkerValues> = {},
  document: DiscoveryDocument = NO_SEARCH_DOCUMENT,
): FakeWorker => writeFakeWorker(
  workDirectory,
  'chain',
  fakeWorkerValuesOf({ runId: RUN_IDS[0] ?? '', otherRunId: 'RUN-20261022009999' }, {
    chain,
    discovery: {
      outputDirectory: resolve(workDirectory, OUTPUT_DIRECTORY),
      documentText: JSON.stringify(document),
      summary: { ...discoverySummaryOf(document) },
      runStatus: 'COMPLETE',
    },
    readCheck: { outputDirectory: resolve(workDirectory, OUTPUT_DIRECTORY), results: [] },
    ...extra,
  }),
);

const managerWith = (worker: FakeWorker, forkWorker: AuditWorkerForker = forks.fork): AuditJobManager => {
  manager = createFakeWorkerJobManager({
    database,
    workDirectory,
    worker,
    resolveContext: withOutputDirectory(resolveTestContext, OUTPUT_DIRECTORY),
    forkWorker,
    credentials: { root: credentials.root, store: credentials.store },
  });
  return manager;
};

const writeTarget = (path: string): void => {
  mkdirSync(dirname(join(workDirectory, path)), { recursive: true });
  writeFileSync(join(workDirectory, path), TARGET_CONFIG_TEXT, 'utf8');
};

/** 連鎖が終わり、ワーカーが終わるまで待つ。 */
async function waitForChainEnd(jobManager: AuditJobManager, chainId: string): Promise<StageChainView> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    const chain = jobManager.getStageChainOfJob(chainId);
    const jobs = (chain?.stages ?? []).flatMap(({ jobId }) => (jobId === null ? [] : [jobManager.getAuditJob(jobId)]));
    if (chain !== null && chain.state !== 'RUNNING' && jobs.every((job) => job?.finishedAt !== null) && jobManager.runningWorkerCount() === 0) {
      return chain;
    }
    if (Date.now() > deadline) {
      throw new Error(`the chain did not end: ${JSON.stringify(chain)}`);
    }
    await sleep(WAIT_POLL_MS);
  }
}

async function waitFor<T>(read: () => T | null | undefined): Promise<T> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('the value did not come');
    }
    await sleep(WAIT_POLL_MS);
  }
}

const jobsOf = (jobManager: AuditJobManager, chain: StageChainView): readonly AuditJobView[] =>
  chain.stages.flatMap(({ jobId }) => {
    const job = jobId === null ? null : jobManager.getAuditJob(jobId);
    return job === null ? [] : [job];
  });

const startChain = async (jobManager: AuditJobManager, expectedRevision = MIN_PROFILE_REVISION): Promise<string> => {
  const started = await jobManager.startStageChain({ profileId: PROFILE_ID, expectedRevision, startNew: false });
  if (!started.ok) {
    throw new Error(`the chain did not start: ${JSON.stringify(started)}`);
  }
  return started.job.jobId;
};

beforeEach(async () => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-control-stage-chain-'));
  credentials = await createTestCredentialStore();
  writeTarget(PUBLIC_TARGET_PATH);
  writeTarget(TEST_TARGET_PATH);
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  forks.reset();
});

afterEach(async () => {
  await manager?.close();
  manager = undefined;
  await awaitWorkersExit(children);
  closeControlDatabase(database);
  rmSync(workDirectory, { recursive: true, force: true });
  await credentials.remove();
});

const createAuthProfile = (mode: 'AUTH' | 'WRITE' = 'AUTH'): void => {
  const profile = mode === 'AUTH' ? testAuthProfile(PROFILE_ID, MIN_PROFILE_REVISION) : testWriteProfile(PROFILE_ID, MIN_PROFILE_REVISION);
  expect(createProfile(database, profile, { resolveContext: resolveTestContext }).ok).toBe(true);
  expect(saveAuthSetup(database, setupFor(MIN_PROFILE_REVISION), { resolveContext: resolveTestContext }).ok).toBe(true);
};

const createDefinition = (): void => {
  expect(createReadCheck(database, {
    readCheckId: 'read-items', profileId: PROFILE_ID, definition: { targetIdentityDigest: SEARCH.identityDigest, parameters: { q: 'x' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] }, at: '20261022000000',
  }).ok).toBe(true);
};

/** PL-6b: 登録の form（照合の専用の印を持つシナリオを作るため）。 */
const CREATE: DiscoveryCandidate = ((discovered: DiscoveredCandidate) => ({
  ...discovered,
  ...classifyCandidate(discovered, { allowedOrigins: ALLOWED }),
  ...computeCandidateDigests(discovered),
}))(sampleForm({
  page: { origin: TEST_ORIGIN, path: '/admin/items/new' }, action: sampleAction('/admin/items', [], TEST_ORIGIN), submitterText: '登録',
  fields: [sampleField('name', 'text', { required: true })],
}));

describe('FM2d: the chained run in the job management', () => {
  it('runs the audit, the discovery and the READ check as three job rows, gives the READ target from the discovery stage, and registers the login once right after it', async () => {
    createAuthProfile();
    createDefinition();
    const worker = fakeWorker({ runIds: RUN_IDS }, { loginStage: { passedRequests: PASSED_REQUESTS, loginObservation: LOGIN_OBSERVATION } }, DISCOVERY_DOCUMENT);
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    const chain = await waitForChainEnd(jobManager, chainId);

    // OP-1: 登録はログインの直後。連鎖の基準の改訂は、登録で親が進めた改訂（後の段のジョブの行も）。
    expect(chain).toMatchObject({ chainId, profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION + 1, state: 'FINISHED', stopReason: null });
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'DONE']]);
    const jobs = jobsOf(jobManager, chain);
    expect(jobs.map(({ jobKind, state, profileRevision, runId }) => [jobKind, state, profileRevision, runId]))
      .toEqual([['AUDIT', 'FINISHED', 1, RUN_IDS[0]], ['DISCOVERY', 'FINISHED', 2, RUN_IDS[1]], ['READ_CHECK', 'FINISHED', 2, RUN_IDS[2]]]);
    // どの段のジョブからも、同じ連鎖が見える。
    for (const job of jobs) {
      expect(jobManager.getStageChainOfJob(job.jobId)?.chainId).toBe(chainId);
    }
    // 親 → 子: START は 1 回（連鎖の並びつき）。次の段は NEXT_STAGE。READ の対象の画面は、発見の段の索引から決めた。
    const received = worker.received();
    expect(received.filter((message) => message['type'] === 'START')).toHaveLength(1);
    expect(received.find((message) => message['type'] === 'START')?.['chain']).toEqual({ stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'] });
    const nextStages = received.filter((message) => message['type'] === 'NEXT_STAGE');
    expect(nextStages.map((message) => [message['jobKind'], message['jobId']])).toEqual([['DISCOVERY', jobs[1]?.jobId], ['READ_CHECK', jobs[2]?.jobId]]);
    expect((nextStages[1]?.['readChecks'] as readonly { readonly targetPage: unknown }[] | undefined)?.map(({ targetPage }) => targetPage))
      .toEqual([{ origin: TEST_ORIGIN, path: '/admin/items' }]);
    expect(readRecentReadCheckResults(database, PROFILE_ID).map(({ jobId }) => jobId)).toEqual([jobs[2]?.jobId]);
    // 自動の登録は、ログインの直後に 1 回だけ（最初の段のジョブの記録。ほかの段にはログインの段がない）。新しい設定は LOGIN_REGISTERED で渡した。
    expect(received.filter((message) => message['type'] === 'LOGIN_REGISTERED')).toHaveLength(1);
    const registered = await waitFor(() => jobManager.getAuditJob(chainId)?.loginStage?.autoRegistration);
    expect(registered).toMatchObject({ result: 'SAVED', profileRevision: MIN_PROFILE_REVISION + 1 });
    expect(jobs.slice(1).map(({ jobId }) => jobManager.getAuditJob(jobId)?.loginStage ?? null)).toEqual([null, null]);
    expect(getProfile(database, PROFILE_ID)?.profile.revision).toBe(MIN_PROFILE_REVISION + 1);
    await expectWorkersExited(children);
  }, TEST_TIMEOUT_MS);

  // RCA-6（検索の確かめの設計書 2.2）: 人の定義がなくても、操作さがしの段の記録に検索の確かめの組があれば、READ の段を行い、組を渡す。
  it('runs the READ check stage with the search checks of the discovery stage when there is no definition', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS }, {}, DISCOVERY_DOCUMENT);
    const jobManager = managerWith(worker);
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'DONE']]);
    const stage = worker.received().find((message) => message['type'] === 'NEXT_STAGE' && message['jobKind'] === 'READ_CHECK');
    expect(stage?.['readChecks']).toEqual([]);
    expect((stage?.['searchChecks'] as readonly unknown[]).length).toBeGreaterThan(0);
  });

  it('does not run the READ check without a definition and without a search check, and ends the chain without a failure', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS });
    const jobManager = managerWith(worker);
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain).toMatchObject({ state: 'FINISHED', stopReason: null });
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'NOT_NEEDED']]);
    expect(jobsOf(jobManager, chain).map(({ jobKind, state }) => [jobKind, state])).toEqual([['AUDIT', 'FINISHED'], ['DISCOVERY', 'FINISHED']]);
    expect(worker.received().filter((message) => message['type'] === 'CHAIN_END')).toHaveLength(1);
  }, TEST_TIMEOUT_MS);

  // PL-6b（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1。PL-6a の持ち越し）: 連鎖の READ の段も、シナリオが照合の専用の印で参照する定義を読まない。
  // 照合の専用の定義だけなら、READ の段を行わない（失敗にしない）。
  it('leaves out the definitions referred to as verification only from the READ stage of the chain', async () => {
    createAuthProfile('WRITE');
    const document: DiscoveryDocument = { ...DISCOVERY_DOCUMENT, jobId: 'job-pl6b-before', pages: [
      ...DISCOVERY_DOCUMENT.pages,
      { url: `${TEST_ORIGIN}/admin/items/new`, state: 'READ', record: { location: { origin: TEST_ORIGIN, path: '/admin/items/new' }, incompleteReasons: [], candidates: [CREATE] }, blockedRequests: 0 },
    ] };
    recordDiscoveryCandidates(database, {
      profileId: PROFILE_ID, jobId: document.jobId, at: '20261021000000',
      entries: mergeDiscoveryCandidates([SEARCH, CREATE]).map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(document),
    });
    expect(createReadCheck(database, {
      readCheckId: 'read-answer', profileId: PROFILE_ID, definition: { targetIdentityDigest: SEARCH.identityDigest, parameters: { q: '' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] }, at: '20261021000000',
    }).ok).toBe(true);
    expect(createScenario(database, {
      scenarioId: 'scenario-answer',
      draft: {
        profileId: PROFILE_ID, candidateIdentityDigest: CREATE.identityDigest, fieldNames: ['name'], readChecks: [], sideEffectConfirmations: UNCONFIRMED_SIDE_EFFECTS,
        limits: { maxCreatesPerRun: 1, maxCumulativeCreates: 20 }, approvalTtlDays: 30,
        verification: {
          recordId: null,
          readVerification: {
            readCheckId: 'read-answer', revision: 1, bindings: [{ parameterName: 'q', fieldName: 'name' }], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'name' }],
            verificationOnly: true,
          },
        },
      },
      discovery: document,
      at: '20261021000100',
    })).toMatchObject({ ok: true });
    const only = managerWith(fakeWorker({ runIds: RUN_IDS }));
    const skipped = await waitForChainEnd(only, await startChain(only));
    expect(skipped.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'NOT_NEEDED']]);
    await manager?.close();
    // 照合の専用でない定義を足すと、READ の段はその定義だけを読む。
    createDefinition();
    const worker = fakeWorker({ runIds: RUN_IDS.map((runId) => runId.replace('RUN-20261022', 'RUN-20261023')) });
    const jobManager = managerWith(worker);
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'DONE']]);
    const nextStages = worker.received().filter((message) => message['type'] === 'NEXT_STAGE');
    expect((nextStages[1]?.['readChecks'] as readonly { readonly readCheckId: string }[] | undefined)?.map(({ readCheckId }) => readCheckId)).toEqual(['read-items']);
  }, TEST_TIMEOUT_MS);

  // MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 書き込みのモードでも監査を始められるので、認証つきの読み取りの監査と同じ
  // 監査 → 発見 → READ の確かめを並べる（前は発見 → READ の確かめ）。
  it('chains the audit, the discovery and the READ check in TEST_APPROVED_WRITE (MI-5), and rejects the public profile', async () => {
    createAuthProfile('WRITE');
    const jobManager = managerWith(fakeWorker({ runIds: RUN_IDS }));
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'NOT_NEEDED']]);
    expect(jobsOf(jobManager, chain).map(({ jobKind, state }) => [jobKind, state])).toEqual([['AUDIT', 'FINISHED'], ['DISCOVERY', 'FINISHED']]);
    expect(createProfile(database, publicProfile('example-public-chain', MIN_PROFILE_REVISION), { resolveContext: resolveTestContext }).ok).toBe(true);
    expect(await jobManager.startStageChain({ profileId: 'example-public-chain', expectedRevision: MIN_PROFILE_REVISION, startNew: false }))
      .toMatchObject({ ok: false, reason: 'MODE_NOT_EXECUTABLE' });
  }, TEST_TIMEOUT_MS);

  it('stops the chain by the closed list of the stage reasons (the service request limit), and does not start the next stage', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS, runStatuses: ['PARTIAL'], reasonCodes: [['MAX_PAGES_REACHED', 'SERVICE_REQUEST_LIMIT_REACHED']] });
    const jobManager = managerWith(worker);
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'SERVICE_REQUEST_LIMIT_REACHED' });
    // FM2R の I-5: 連鎖が止まった段に印（`STOPPED`）を付ける。
    expect(chain.stages.map(({ state }) => state)).toEqual(['STOPPED', 'NOT_STARTED', 'NOT_STARTED']);
    expect(jobManager.listAuditJobs().map(({ jobKind, state }) => [jobKind, state])).toEqual([['AUDIT', 'FINISHED']]);
    expect(worker.received().filter((message) => message['type'] === 'NEXT_STAGE')).toEqual([]);
  }, TEST_TIMEOUT_MS);

  it('continues after PARTIAL by the page limit and page level reasons', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS, runStatuses: ['PARTIAL'], reasonCodes: [['MAX_PAGES_REACHED', 'NAVIGATION_FAILED']] });
    const jobManager = managerWith(worker);
    const chain = await waitForChainEnd(jobManager, await startChain(jobManager));
    expect(chain).toMatchObject({ state: 'FINISHED' });
    expect(chain.stages.map(({ state }) => state)).toEqual(['DONE', 'DONE', 'NOT_NEEDED']);
  }, TEST_TIMEOUT_MS);

  it('stops the whole chain on the stop of a stage, and does not start the next stage', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS, holdStage: 0 });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    await waitFor(() => jobManager.getAuditJob(chainId)?.runId);
    expect(jobManager.stopAuditJob(chainId).ok).toBe(true);
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    expect(chain.stages.map(({ state }) => state)).toEqual(['STOPPED', 'NOT_STARTED', 'NOT_STARTED']);
    expect(jobManager.listAuditJobs()).toHaveLength(1);
    expect(worker.received().filter((message) => message['type'] === 'NEXT_STAGE')).toEqual([]);
  }, TEST_TIMEOUT_MS);

  // FM2R の I-2（レビューの X2・X2b）: 段の `FINISHED` の直後（次の段へ進めている間・進めた直後）の「やめる」を、古い段の ID で押しても受け、次の段を
  // 始めない（始めていれば、その段を止める）。
  it.each([
    ['setImmediate', (stop: () => void) => setImmediate(stop)],
    ['5 ms', (stop: () => void) => setTimeout(stop, 5)],
    ['50 ms', (stop: () => void) => setTimeout(stop, 50)],
  ] as const)('accepts the stop with the old stage id right after the FINISHED of a stage (%s), and stops the whole chain', async (_timing, schedule) => {
    createAuthProfile();
    createDefinition();
    // 発見の段は、止める要求まで待つ（始まっていれば、止める要求で PARTIAL で終える）。
    const worker = fakeWorker({ runIds: RUN_IDS, holdStage: 1 });
    let stopResult: { readonly ok: boolean } | null = null;
    const chainIdHolder = { value: '' };
    let resolveStopped: () => void = () => undefined;
    const stopped = new Promise<void>((resolvePromise) => {
      resolveStopped = resolvePromise;
    });
    // 子の process のメッセージの受け手で、監査の段の FINISHED の直後に、古い段（監査の段）の ID で止める（止めるのは、ジョブの管理の受け手が同期の処理を
    // 終えた後の、決まった時機）。
    const jobManager = managerWith(worker, (modulePath, args, options) => {
      const child = forks.fork(modulePath, args, options);
      let seen = false;
      child.on('message', (message: unknown) => {
        if (!seen && typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'FINISHED') {
          seen = true;
          schedule(() => {
            stopResult = jobManager.stopAuditJob(chainIdHolder.value);
            resolveStopped();
          });
        }
      });
      return child;
    });
    const chainId = await startChain(jobManager);
    chainIdHolder.value = chainId;
    await stopped;
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(stopResult).toMatchObject({ ok: true });
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    // 発見の段を始めていれば止めた（READ の段は始めない）。
    expect(chain.stages[2]?.state).toBe('NOT_STARTED');
    expect(jobManager.listAuditJobs().every(({ jobKind }) => jobKind !== 'READ_CHECK')).toBe(true);
  }, TEST_TIMEOUT_MS);

  // FM2R の I-5: 最後の段で止めた・失敗したときも「最後まで行った」と出さない（止める要求なら USER_STOPPED、FINISHED がなければ STAGE_FAILED）。止まった段に
  // 印（`STOPPED`）を付ける。
  it('ends with USER_STOPPED when the last stage is stopped, and marks the stopped stage', async () => {
    createAuthProfile();
    createDefinition();
    const worker = fakeWorker({ runIds: RUN_IDS, holdStage: 2 });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    const readJobId = await waitFor(() => jobManager.getStageChainOfJob(chainId)?.stages[2]?.jobId);
    await waitFor(() => jobManager.getAuditJob(readJobId)?.runId);
    expect(jobManager.stopAuditJob(readJobId).ok).toBe(true);
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    expect(chain.stages.map(({ state }) => state)).toEqual(['DONE', 'DONE', 'STOPPED']);
  }, TEST_TIMEOUT_MS);

  it('ends with STAGE_FAILED when the worker ends in the last stage without FINISHED', async () => {
    createAuthProfile();
    createDefinition();
    const worker = fakeWorker({ runIds: RUN_IDS, holdStage: 2 });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    const readJobId = await waitFor(() => jobManager.getStageChainOfJob(chainId)?.stages[2]?.jobId);
    await waitFor(() => jobManager.getAuditJob(readJobId)?.runId);
    children.at(-1)?.kill();
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'STAGE_FAILED' });
    expect(chain.stages.map(({ state }) => state)).toEqual(['DONE', 'DONE', 'STOPPED']);
  }, TEST_TIMEOUT_MS);

  // FM2R 確かめ直しの R-1: 最後の段が `FINISHED` を送ったうえで失敗した（Safety の違反・`FAILED`）ときも、「最後まで行った」と出さない。最後の段の終わりも、
  // 途中の段と同じ進むかの判定で決め、止める理由で `STOPPED`（止まった段の印つき）にする。
  it.each([
    ['the safety violation', 'ABORTED_BY_SAFETY', ['SAFETY_VIOLATION_ABORT'], 'SAFETY_VIOLATION'],
    ['FAILED', 'FAILED', [], 'STAGE_FAILED'],
  ] as const)('ends with the stop reason when the last stage sends FINISHED with %s', async (_name, runStatus, codes, stopReason) => {
    createAuthProfile();
    createDefinition();
    const worker = fakeWorker({ runIds: RUN_IDS, runStatuses: ['COMPLETE', 'COMPLETE', runStatus], reasonCodes: [[], [], codes] });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason });
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'STOPPED']]);
  }, TEST_TIMEOUT_MS);

  it('stops the chain when the profile revision changed during a stage (the chain is bound to the revision at the start)', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS, finishDelayMs: 1_000 });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    await waitFor(() => jobManager.getAuditJob(chainId)?.runId);
    const stored = getProfile(database, PROFILE_ID);
    expect(updateProfile(database, { profile: { ...stored?.profile, revision: MIN_PROFILE_REVISION + 1 }, expectedRevision: MIN_PROFILE_REVISION }, { resolveContext: resolveTestContext }).ok)
      .toBe(true);
    const chain = await waitForChainEnd(jobManager, chainId);
    expect(chain).toMatchObject({ state: 'STOPPED', stopReason: 'PROFILE_REVISION_CHANGED' });
    expect(jobManager.listAuditJobs()).toHaveLength(1);
  }, TEST_TIMEOUT_MS);

  it('does not let another job start between the stages', async () => {
    createAuthProfile();
    const worker = fakeWorker({ runIds: RUN_IDS, finishDelayMs: 200 });
    const jobManager = managerWith(worker);
    const chainId = await startChain(jobManager);
    const attempts: string[] = [];
    while (jobManager.getStageChainOfJob(chainId)?.state === 'RUNNING') {
      const result = await jobManager.startEntryCheck({ profileId: PROFILE_ID, expectedRevision: MIN_PROFILE_REVISION });
      if (result.ok) {
        expect(jobManager.getStageChainOfJob(chainId)?.state, 'a job started while the chain was running').not.toBe('RUNNING');
        break;
      }
      attempts.push(result.reason);
      await sleep(5);
    }
    expect(attempts.length).toBeGreaterThan(10);
    expect(new Set(attempts)).toEqual(new Set(['JOB_ALREADY_ACTIVE']));
    await waitForChainEnd(jobManager, chainId);
  }, TEST_TIMEOUT_MS);

  // PAR-b（設計書 `2026-11-17-beaksight-parallel-site-audits-design.md` 4 章）: ほかのサイトのジョブが動いていても、連鎖は次の段へ進む（段の移りは、同じ
  // プロファイルの確かめで通る）。
  it('advances the chain through its stages while a job of another site is running (PAR-b)', async () => {
    createAuthProfile();
    createDefinition();
    writeTarget(SECOND_PUBLIC_TARGET_PATH);
    const siteResolver = (path: string): ReturnType<typeof resolveTestContext> => (path === SECOND_PUBLIC_TARGET_PATH ? DRIFTED_CONTEXT : resolveTestContext(path));
    expect(createProfile(database, publicProfile(OTHER_SITE_PROFILE_ID, MIN_PROFILE_REVISION, SECOND_PUBLIC_TARGET_PATH), { resolveContext: siteResolver }).ok).toBe(true);
    const holding = writeFakeWorker(workDirectory, 'hold', fakeWorkerValuesOf({ runId: 'RUN-20261117000000', otherRunId: 'RUN-20261117009999' }));
    // 1 つ目の起動（ほかのサイトのジョブ）だけ、止めるまで動き続ける偽のワーカーにする。
    const holdingFirst: AuditWorkerForker = (modulePath, args, options) => forks.fork(forks.count() === 0 ? holding.path : modulePath, args, options);
    manager = createFakeWorkerJobManager({
      database, workDirectory, worker: fakeWorker({ runIds: RUN_IDS }), resolveContext: withOutputDirectory(siteResolver, OUTPUT_DIRECTORY), forkWorker: holdingFirst,
      credentials: { root: credentials.root, store: credentials.store },
    });
    const jobManager = manager;
    const other = await jobManager.startAuditJob({ profileId: OTHER_SITE_PROFILE_ID, expectedRevision: MIN_PROFILE_REVISION, startNew: true });
    const otherJobId = other.ok ? other.job.jobId : '';
    await waitFor(() => (jobManager.getAuditJob(otherJobId)?.state === 'RUNNING' ? true : null));

    const chainId = await startChain(jobManager);
    const chain = await waitFor(() => {
      const current = jobManager.getStageChainOfJob(chainId);
      return current !== null && current.state !== 'RUNNING' ? current : null;
    });

    expect(chain).toMatchObject({ state: 'FINISHED', stopReason: null });
    expect(chain.stages.map(({ kind, state }) => [kind, state])).toEqual([['AUDIT', 'DONE'], ['DISCOVERY', 'DONE'], ['READ_CHECK', 'DONE']]);
    expect(jobManager.getAuditJob(otherJobId)).toMatchObject({ state: 'RUNNING', finishedAt: null });
  });
});

/** RS1: 点検の段の Run は最後まで終えた（保存は今の設定と同じ実効の設定）。 */
const writeFinishedAuditCheckpoint = (): void => {
  const context = withOutputDirectory(resolveTestContext, OUTPUT_DIRECTORY)(TEST_TARGET_PATH);
  const current = chainAuditEffectiveConfigOf(context?.targetConfig as EffectiveAuditConfig, readProfileDisplaySettings(database, PROFILE_ID).auditSendPolicy);
  const checkpointPath = join(workDirectory, OUTPUT_DIRECTORY, RUN_IDS[0] ?? '', 'checkpoint', 'state.json');
  mkdirSync(dirname(checkpointPath), { recursive: true });
  writeFileSync(checkpointPath, JSON.stringify({ ...sampleRunCheckpoint({ state: 'FINISHED' }), effectiveConfig: current }), 'utf8');
};

// RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2）: 止まった連なりの後の開始は、最後まで終えた点検（設定が同じ）を飛ばして、止まった段から
// 同じ連なりを続ける（点検のジョブを作らない）。画面のサーバの再起動の後（ジョブの管理を作り直した後）も、管理データの連なりの ID から決める。
describe('RS1: the next start after the stopped chain', () => {
  it('skips the finished audit with the same settings, and starts the discovery stage of the same chain without an audit job', async () => {
    createAuthProfile();
    // 止めた操作さがしの成果物の終わり方は `STOPPED`（RS2: その Run の続きから）。
    const first = managerWith(fakeWorker({ runIds: RUN_IDS, holdStage: 1 }, {}, { ...NO_SEARCH_DOCUMENT, runStatus: 'PARTIAL', endReason: 'STOPPED' }));
    const chainId = await startChain(first);
    const discoveryJobId = await waitFor(() => first.getStageChainOfJob(chainId)?.stages[1]?.jobId);
    await waitFor(() => first.getAuditJob(discoveryJobId)?.runId);
    expect(first.stopAuditJob(discoveryJobId).ok).toBe(true);
    expect(await waitForChainEnd(first, chainId)).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    const stoppedDiscoveryRun = first.getAuditJob(discoveryJobId)?.runDirectory;
    await first.close();
    writeFinishedAuditCheckpoint();

    const worker = fakeWorker({ runIds: RUN_IDS });
    const second = managerWith(worker);
    const startedJobId = await startChain(second);
    const chain = await waitForChainEnd(second, startedJobId);

    expect(chain).toMatchObject({ chainId, state: 'FINISHED', stopReason: null });
    expect(chain.stages.map(({ kind, state, jobId }) => [kind, state, jobId === discoveryJobId])).toEqual([['AUDIT', 'DONE', false], ['DISCOVERY', 'DONE', false], ['READ_CHECK', 'NOT_NEEDED', false]]);
    expect(chain.stages[0]?.jobId).toBe(chainId);
    expect(second.getAuditJob(startedJobId)).toMatchObject({ jobKind: 'DISCOVERY', chainId, state: 'FINISHED' });
    expect(second.listAuditJobs().filter(({ jobKind }) => jobKind === 'AUDIT').map(({ jobId }) => jobId)).toEqual([chainId]);
    expect(worker.received().find((message) => message['type'] === 'START')).toMatchObject({
      jobKind: 'DISCOVERY',
      chain: {
        stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'],
        finishedAuditRunDirectory: RUN_IDS[0],
        // RS2（D4）: 止まった操作さがしの段は、その Run の続きから（同じ連なりの前の操作さがしのジョブの保存だけを使う）。
        discoveryResume: { runDirectory: stoppedDiscoveryRun, previousJobIds: [discoveryJobId] },
      },
    });
  });
});

// RS3（設計書 2 章の D7）: 止まった READ の確かめの段の後の開始は、同じ連なりの READ のジョブが確かめ終えた定義を飛ばし、残りの定義だけをワーカーに渡す。
// 段の結果は、前の回と今回の記録を合わせた全体。残りがなければ、段を済みにする（READ の段は最後の読み取りの段なので、最後まで終えた連なりと同じく新しく始める）。
describe('RS3: the next start after the stopped READ check stage', () => {
  /** 連なりを READ の確かめの段で止め（定義 `read-items` を確かめた記録が残る）、点検の Run の保存を置いて、READ のジョブの ID を返す。 */
  const stopAtReadCheck = async (): Promise<{ readonly chainId: string; readonly readJobId: string }> => {
    const first = managerWith(fakeWorker({ runIds: RUN_IDS, holdStage: 2 }));
    const chainId = await startChain(first);
    const readJobId = await waitFor(() => first.getStageChainOfJob(chainId)?.stages[2]?.jobId);
    await waitFor(() => first.getAuditJob(readJobId)?.runId);
    expect(first.stopAuditJob(readJobId).ok).toBe(true);
    expect(await waitForChainEnd(first, chainId)).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    await first.close();
    writeFinishedAuditCheckpoint();
    return { chainId, readJobId };
  };

  it('gives the worker only the definitions the chain has not checked, and the results of both starts make the whole stage', async () => {
    createAuthProfile();
    createDefinition();
    const { chainId, readJobId } = await stopAtReadCheck();
    expect(createReadCheck(database, {
      readCheckId: 'read-items-added', profileId: PROFILE_ID, definition: { targetIdentityDigest: SEARCH.identityDigest, parameters: { q: 'y' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] }, at: '20261022000100',
    }).ok).toBe(true);

    const worker = fakeWorker({ runIds: [RUN_IDS[0] ?? '', RUN_IDS[1] ?? '', 'RUN-20261022000300'] });
    const second = managerWith(worker);
    const startedJobId = await startChain(second);
    const chain = await waitForChainEnd(second, startedJobId);

    expect(chain).toMatchObject({ chainId, state: 'FINISHED', stopReason: null });
    expect(second.getAuditJob(startedJobId)).toMatchObject({ jobKind: 'READ_CHECK', chainId });
    const start = worker.received().find((message) => message['type'] === 'START');
    expect((start?.['readChecks'] as readonly { readonly readCheckId: string }[]).map(({ readCheckId }) => readCheckId)).toEqual(['read-items-added']);
    expect(readRecentReadCheckResults(database, PROFILE_ID).map(({ jobId, readCheckId }) => [readCheckId, jobId]).sort())
      .toEqual([['read-items', readJobId], ['read-items-added', startedJobId]]);
  });

  it('starts a new chain from the audit when the stopped stage had checked every definition', async () => {
    createAuthProfile();
    createDefinition();
    const { chainId } = await stopAtReadCheck();

    const worker = fakeWorker({ runIds: RUN_IDS });
    const second = managerWith(worker);
    const startedJobId = await startChain(second);
    expect(startedJobId).not.toBe(chainId);
    expect(second.getAuditJob(startedJobId)).toMatchObject({ jobKind: 'AUDIT', chainId: startedJobId });
    await waitForChainEnd(second, startedJobId);
  });
});
