// RS4（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D8）: 書き込みの段で止まった点検（まとめて実行）の後の開始は、同じ連なりの書き込みの段から
// 続ける。結果の出た画面は飛ばし、送ったか分からない（`UNKNOWN`）画面には新しい許可を出さずに残し（連なりの見え方に載せる）、まだの画面だけを送る。
// ジョブの管理（`createAuditJobManager`）と偽のワーカー（`fake-audit-worker.ts` の `chain`。本物の `fork`）で、画面のサーバの再起動（ジョブの管理を作り直す）の後に
// 確かめる。管理データと出力先は一時のフォルダだけを使う。値は匿名の合成のテストデータだけ。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWriteResult } from '../../src/control/actions/write-result-facts.js';
import { approvalExternalFactsOf } from '../../src/control/approval-external-facts.js';
import { approveForCheck } from '../../src/control/approval/update-autodraft.js';
import { readWriteReservations } from '../../src/control/approval/scenario-store.js';
import { type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import { MIN_PROFILE_REVISION } from '../../src/control/contracts.js';
import type { AuditJobManager } from '../../src/control/job/audit-job-manager.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { getProfile, readProfileDisplaySettings } from '../../src/control/store/profile-store.js';
import { chainAuditEffectiveConfigOf } from '../../src/core/effective-config-comparison.js';
import type { EffectiveAuditConfig } from '../../src/core/evidence-types.js';
import { dateOfCompactUtcTimestamp } from '../../src/core/utc-timestamp.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import {
  CHAIN_READ_STAGE_RUN_IDS, chainWriteWorkerValues, recordFinishedDiscoveryJob, runWriteChain, writeStagesOf,
} from '../helpers/chain-write-support.js';
import { writeFakeWorker, type FakeWorkerValues } from '../helpers/fake-audit-worker.js';
import { awaitWorkersExit, createFakeWorkerJobManager, withOutputDirectory } from '../helpers/job-test-support.js';
import { sampleRunCheckpoint } from '../helpers/run-checkpoint-samples.js';
import { createCountingFork } from '../helpers/worker-fork.js';
import { CREATE_CANDIDATE, UPDATE_CANDIDATE, candidateOf } from '../unit/approval-samples.js';
import { SAMPLE_ORIGIN, sampleAction, sampleField, sampleForm } from '../unit/discovery-candidate-samples.js';
import { TEST_ORIGIN, TEST_TARGET_PATH, resolveTestContext } from './control-profile-fixtures.js';
import { APPROVED_AT, DISCOVERED_AT, DISCOVERY_JOB_ID, GRANT_PROFILE_ID, discoveryDocumentOf, prepareGrantProfile, prepareScenario } from './execution-grant-fixtures.js';

const OUTPUT_DIRECTORY = 'write-resume-output';
const TARGET_CONFIG_TEXT = JSON.stringify({ target: { id: 'example-write' } });
const MANAGER_NOW = '20261012030100';
const SCENARIO_IDS = Object.freeze(['scenario-1', 'scenario-2']);
/** 2 つ目のチェックした登録の画面（別の画面の登録の form）。 */
const SECOND_CREATE_CANDIDATE = candidateOf(sampleForm({
  page: { origin: SAMPLE_ORIGIN, path: '/staff/new' },
  action: sampleAction('/staff'),
  submitterText: '登録',
  fields: [sampleField('name', 'text', { required: true }), sampleField('plan', 'select-one', { options: ['a', 'b'] })],
}));
const CANDIDATES = Object.freeze([CREATE_CANDIDATE, UPDATE_CANDIDATE, SECOND_CREATE_CANDIDATE]);

const SETUP: AuthSetup = Object.freeze({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: GRANT_PROFILE_ID,
  profileRevision: MIN_PROFILE_REVISION,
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

let workDirectory = '';
let database: ControlDatabase;
let manager: AuditJobManager | undefined;
const forks = createCountingFork();

/** 書き込みの段の動き（送ったと報告し、`action-run.json` を書かない: 結果は `UNKNOWN` に締まる）。 */
const SENT_WITHOUT_RESULT: NonNullable<FakeWorkerValues['write']>['submission'] = { submission: 'SENT', blockReason: null };

async function managerWith(name: string): Promise<{ readonly jobs: AuditJobManager; readonly received: () => readonly Record<string, unknown>[] }> {
  await manager?.close();
  const directory = join(workDirectory, 'workers', name);
  mkdirSync(directory, { recursive: true });
  const worker = writeFakeWorker(directory, 'chain', chainWriteWorkerValues({
    outputDirectory: resolve(workDirectory, OUTPUT_DIRECTORY),
    discovery: discoveryDocumentOf(DISCOVERY_JOB_ID, CANDIDATES),
    writeRunId: `RUN-2026101200000${name === 'first' ? 0 : 1}`,
    write: {
      outputDirectory: resolve(workDirectory, OUTPUT_DIRECTORY), recheck: 1, onReject: 'report', submission: SENT_WITHOUT_RESULT, actionRunText: null, end: 'finish',
    },
  }));
  manager = createFakeWorkerJobManager({
    database, workDirectory, worker, resolveContext: withOutputDirectory(resolveTestContext, OUTPUT_DIRECTORY), forkWorker: forks.fork,
    now: () => dateOfCompactUtcTimestamp(MANAGER_NOW),
  });
  return { jobs: manager, received: () => worker.received() };
}

/** 点検の段の Run は最後まで終えた（保存は今の設定と同じ実効の設定。点検を飛ばして続けられる）。 */
const writeFinishedAuditCheckpoint = (): void => {
  const context = withOutputDirectory(resolveTestContext, OUTPUT_DIRECTORY)(TEST_TARGET_PATH);
  const current = chainAuditEffectiveConfigOf(context?.targetConfig as EffectiveAuditConfig, readProfileDisplaySettings(database, GRANT_PROFILE_ID).auditSendPolicy);
  const checkpointPath = join(workDirectory, OUTPUT_DIRECTORY, CHAIN_READ_STAGE_RUN_IDS[0] ?? '', 'checkpoint', 'state.json');
  mkdirSync(dirname(checkpointPath), { recursive: true });
  writeFileSync(checkpointPath, JSON.stringify({ ...sampleRunCheckpoint({ state: 'FINISHED' }), effectiveConfig: current }), 'utf8');
};

beforeEach(async () => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-control-write-resume-'));
  mkdirSync(dirname(join(workDirectory, TEST_TARGET_PATH)), { recursive: true });
  writeFileSync(join(workDirectory, TEST_TARGET_PATH), TARGET_CONFIG_TEXT, 'utf8');
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  forks.reset();
  // チェックした登録の画面を 2 つ（画面ごとに登録のシナリオ 1 つ）。本物の事実で承認する。
  const latest = prepareGrantProfile(database, CANDIDATES);
  recordFinishedDiscoveryJob(database, {
    profileId: GRANT_PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, outputDirectory: resolve(workDirectory, OUTPUT_DIRECTORY), document: latest, at: DISCOVERED_AT,
  });
  expect(saveAuthSetup(database, SETUP, { resolveContext: resolveTestContext }).ok).toBe(true);
  prepareScenario(database, latest, 'scenario-1', { approve: false });
  prepareScenario(database, latest, 'scenario-2', { approve: false, candidate: SECOND_CREATE_CANDIDATE });
  const stored = getProfile(database, GRANT_PROFILE_ID);
  const facts = stored === null ? null : await approvalExternalFactsOf(stored, {
    database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) },
  });
  if (facts === null) {
    throw new Error('the external facts are not available');
  }
  expect(approveForCheck(database, [...SCENARIO_IDS], facts, () => APPROVED_AT)).toEqual({ ok: true });
});

afterEach(async () => {
  await manager?.close();
  manager = undefined;
  await awaitWorkersExit(forks.children);
  closeControlDatabase(database);
  rmSync(workDirectory, { recursive: true, force: true });
});

describe('RS4: the next start after the chain stopped in the write stage', () => {
  it('does not send again the screen whose result is unknown (no new grant), sends only the screen not sent yet, and lists the unknown screen', async () => {
    const first = await managerWith('first');
    const stopped = await runWriteChain(first.jobs, GRANT_PROFILE_ID, MIN_PROFILE_REVISION);
    // 1 つ目の画面の結果が分からない: 残りの書き込みを止める（今のまま）。
    expect(stopped.chain).toMatchObject({ state: 'STOPPED', stopReason: 'WRITE_RESULT_UNKNOWN' });
    expect(stopped.writeJobs).toHaveLength(1);
    const [unknownJob] = stopped.writeJobs;
    const unknownScenarioId = readWriteResult(database, unknownJob?.jobId ?? '')?.scenarioId ?? '';
    expect(readWriteResult(database, unknownJob?.jobId ?? '')).toMatchObject({ result: 'UNKNOWN' });
    const pendingScenarioId = SCENARIO_IDS.find((scenarioId) => scenarioId !== unknownScenarioId);
    writeFinishedAuditCheckpoint();

    // 画面のサーバの再起動の後（ジョブの管理を作り直す）に、「続きから」で始める。
    const second = await managerWith('second');
    let launchJobId = '';
    const resumed = await runWriteChain(second.jobs, GRANT_PROFILE_ID, MIN_PROFILE_REVISION, (jobId) => { launchJobId = jobId; }, undefined, false);

    // 同じ連なりの書き込みの段から（読み取りの段は済み。点検・操作さがし・READ の確かめをやり直さない）。
    // RS6: 起動した読み取りの段はログインのためだけ（作業の画面は書き込みの段へ移す）。新しく始めた連なりにはない。
    expect(stopped.chain.loginOnlyJobId).toBeNull();
    expect(resumed.chain).toMatchObject({ chainId: stopped.chain.chainId, writeUnknownScenarioIds: [unknownScenarioId], loginOnlyJobId: launchJobId });
    expect(resumed.chain.stages.map(({ state }) => state)).toEqual(['DONE', 'DONE', 'DONE']);
    const start = second.received().find((message) => message['type'] === 'START');
    expect(start).toMatchObject({ jobKind: 'READ_CHECK', readChecks: [], searchChecks: [] });
    // ワーカーに渡る書き込みの対象は、まだの画面だけ。
    expect(writeStagesOf(second.received()).map((stage) => (stage['write'] as Record<string, unknown>)['scenarioId'])).toEqual([pendingScenarioId]);
    // 結果の分からない画面には、新しい許可（予約）を出さない。
    expect(readWriteReservations(database, unknownScenarioId)).toHaveLength(1);
    expect(readWriteReservations(database, pendingScenarioId ?? '')).toHaveLength(1);
  });
});
