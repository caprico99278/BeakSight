// 監査のジョブの読み取り（`readJob`、`readAllJobs`）が、読むだけの入口（`withReadTransaction`）を通ることの結合テスト（T24e round 2）と、
// 前の版の行の一覧の読み取り（Q07）。
// - 別の接続が書き込みのロック（`BEGIN IMMEDIATE`）を持っている間も、待たずに読める（書き込みの入口なら busy の待ちになる）。
// - 読んだ後に、接続は `query_only` のままにならず、書き込みの入口で書ける。
// 一時のフォルダだけを使う。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIN_PROFILE_REVISION } from '../../src/control/contracts.js';
import { createStartingJob, hasActiveJobForProfile, readAllJobs, readJob, readLastChainJobs, readProfileJobs, recordHeartbeat } from '../../src/control/job/job-store.js';
import { CONTROL_DB_BUSY_TIMEOUT_MS, closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile } from '../../src/control/store/profile-store.js';
import { insertRow, loginStageSummaryBeforeCredentialReason, type SqlValue } from '../helpers/control-store-schema.js';
import { SECOND_PUBLIC_TARGET_PATH, publicProfile, resolveTestContext } from './control-profile-fixtures.js';

const PROFILE_ID = 'example-read-job';
const JOB_ID = 'job-read-1';
const CREATED_AT = '20261009000000';
const HEARTBEAT_AT = '20261009000001';
/** 書き込みのロックがある間の読み取りが、待たずに終わったとみなす上限（ms。busy の待ちの上限より十分に短い）。 */
const UNBLOCKED_READ_LIMIT_MS = CONTROL_DB_BUSY_TIMEOUT_MS / 5;

let workDirectory = '';
let database: ControlDatabase;

beforeEach(() => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-control-audit-jobs-read-'));
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  expect(createProfile(database, publicProfile(PROFILE_ID, MIN_PROFILE_REVISION), { resolveContext: resolveTestContext }).ok).toBe(true);
  expect(createStartingJob(database, {
    // T26c: ジョブの種類は必ず明示する（既定の値はない）。
    jobId: JOB_ID, jobKind: 'AUDIT', profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, startNew: false, createdAt: CREATED_AT,
  }, () => null)).toEqual({ ok: true });
});

afterEach(() => {
  closeControlDatabase(database);
  rmSync(workDirectory, { recursive: true, force: true });
});

describe('audit job reads through withReadTransaction (T24e round 2)', () => {
  it('reads without waiting while another connection holds the write lock', () => {
    const writer = new DatabaseSync(resolveControlDatabasePath(workDirectory), { timeout: 0 });
    try {
      writer.exec('BEGIN IMMEDIATE');
      const startedAt = performance.now();
      expect(readJob(database, JOB_ID)?.state).toBe('STARTING');
      expect(readAllJobs(database).map(({ jobId }) => jobId)).toEqual([JOB_ID]);
      expect(performance.now() - startedAt).toBeLessThan(UNBLOCKED_READ_LIMIT_MS);
      writer.exec('ROLLBACK');
    } finally {
      writer.close();
    }
  });

  it('leaves the connection writable after reading', () => {
    expect(readJob(database, 'missing-job')).toBeNull();
    expect(readAllJobs(database)).toHaveLength(1);
    // 読んだ後の書き込み（UPDATE）が通り、読み直すと書いた値がある。
    expect(recordHeartbeat(database, JOB_ID, HEARTBEAT_AT)).toBe(true);
    expect(readJob(database, JOB_ID)?.lastHeartbeatAt).toBe(HEARTBEAT_AT);
  });
});

// Q07: 前の版が書いた行（今の版の IPC の確かめで決まる値が、今の形に合わない行）が 1 つあっても、一覧の読み取りは全体を止めない。その行も捨てずに返し、
// 読めない値だけを `null` にして、その項目の名前を `unreadableFields` に入れる（「不明」）。1 件の読み取り（`readJob`）が止めることは
// `control-store-job-summaries.test.ts`（LG-3）が確かめる。
const FORMER_JOB_ID = 'job-read-former';
/** 前の版の行の作成の日時（`JOB_ID` の行より古い）。 */
const FORMER_CREATED_AT = '20261008000000';
const FORMER_FINISHED_AT = '20261008000100';

/** 終わった前の版の行を、生の接続で入れる（`columns` は、今の形に合わない値の列）。 */
const insertFormerJob = (columns: Readonly<Record<string, SqlValue>>): void => {
  const writer = new DatabaseSync(resolveControlDatabasePath(workDirectory), { timeout: 0 });
  try {
    insertRow(writer, 'jobs', {
      job_id: FORMER_JOB_ID, profile_id: PROFILE_ID, profile_revision: MIN_PROFILE_REVISION, state: 'FINISHED', start_new: 1,
      created_at: FORMER_CREATED_AT, finished_at: FORMER_FINISHED_AT, job_kind: 'AUDIT', ...columns,
    });
  } finally {
    writer.close();
  }
};

describe('readAllJobs with a row stored by a former version (Q07)', () => {
  it('returns the other rows and the former row, newest first', () => {
    insertFormerJob({ login_stage_summary: loginStageSummaryBeforeCredentialReason() });
    expect(readAllJobs(database).map(({ jobId }) => jobId)).toEqual([JOB_ID, FORMER_JOB_ID]);
  });

  it('marks only the login stage summary of the former row as unreadable, and keeps its other values', () => {
    insertFormerJob({ login_stage_summary: loginStageSummaryBeforeCredentialReason() });
    const [current, former] = readAllJobs(database);
    expect(former).toMatchObject({
      jobId: FORMER_JOB_ID, profileId: PROFILE_ID, jobKind: 'AUDIT', state: 'FINISHED', finishedAt: FORMER_FINISHED_AT,
      loginStage: null, unreadableFields: ['loginStage'],
    });
    expect(current).toMatchObject({ jobId: JOB_ID, state: 'STARTING', unreadableFields: [] });
  });

  // 根本原因が同じ（保存した値を今の版の IPC の確かめで読む）ほかの 4 つの値も、同じく「不明」にする。値は SQL の CHECK を通り、IPC の確かめに合わない。
  it.each([
    { column: 'last_progress', value: '{}', field: 'lastProgress' },
    { column: 'last_notice', value: '{}', field: 'lastNotice' },
    { column: 'session_loss', value: '{}', field: 'sessionLoss' },
    { column: 'session_lost_url', value: 'about:blank\u0001', field: 'sessionLostUrl' },
  ])('marks $column of the former row as unreadable as $field', ({ column, value, field }) => {
    insertFormerJob({ [column]: value });
    const former = readAllJobs(database).find(({ jobId }) => jobId === FORMER_JOB_ID);
    expect(former).toMatchObject({ jobId: FORMER_JOB_ID, state: 'FINISHED', [field]: null, unreadableFields: [field] });
  });
});

// Q23（D-05）: 1 つのプロファイルのジョブの読み取りは、一覧の読み取りをそのプロファイルで絞ったものと同じ（順・値・前の版の行の「不明」）。種類・状態・件数でも絞れる。
describe('readProfileJobs (Q23)', () => {
  it('returns the rows of readAllJobs for the profile, narrowed by the kind, the state and the count', () => {
    const otherProfileId = 'example-read-job-other';
    expect(createProfile(database, publicProfile(otherProfileId, MIN_PROFILE_REVISION, SECOND_PUBLIC_TARGET_PATH), { resolveContext: resolveTestContext }).ok).toBe(true);
    insertFormerJob({ login_stage_summary: loginStageSummaryBeforeCredentialReason() });
    insertFormerJob({ job_id: 'job-read-other', profile_id: otherProfileId, created_at: '20261010000000' });
    const ofProfile = readAllJobs(database).filter(({ profileId }) => profileId === PROFILE_ID);

    expect(ofProfile.map(({ jobId }) => jobId)).toEqual([JOB_ID, FORMER_JOB_ID]);
    expect(readProfileJobs(database, { profileId: PROFILE_ID })).toEqual(ofProfile);
    expect(readProfileJobs(database, { profileId: PROFILE_ID, jobKind: 'AUDIT', state: 'FINISHED' })).toEqual(ofProfile.slice(1));
    expect(readProfileJobs(database, { profileId: PROFILE_ID, limit: 1 })).toEqual(ofProfile.slice(0, 1));
    expect(readProfileJobs(database, { profileId: PROFILE_ID, jobKind: 'ENTRY_CHECK' })).toEqual([]);
  });
});

// RS2: 最後の連なりの段のジョブは、作った時刻（秒の単位）が同じでも、行を足した順に並ぶ（ジョブの ID の順にしない。段の順を誤ると、続ける段を誤る）。
describe('readLastChainJobs (RS1, RS2)', () => {
  it('lists the jobs of the last chain in the order of their rows when they were created in the same second', () => {
    insertFormerJob({ job_id: 'job-z-audit', chain_id: 'job-z-audit', created_at: '20261010000000' });
    insertFormerJob({ job_id: 'job-a-discovery', chain_id: 'job-z-audit', created_at: '20261010000000', job_kind: 'DISCOVERY' });
    expect(readLastChainJobs(database, PROFILE_ID).map(({ jobId }) => jobId)).toEqual(['job-z-audit', 'job-a-discovery']);
  });
});

// PAR-b: ログインの段の資格情報の確かめは、自分のジョブを除いて、そのプロファイルに終わっていないジョブがあるかを見る（読むだけ）。
describe('hasActiveJobForProfile except its own job (PAR-b)', () => {
  it('sees the active job of the profile, but not when it is the job given as its own', () => {
    expect(hasActiveJobForProfile(database, PROFILE_ID)).toBe(true);
    expect(hasActiveJobForProfile(database, PROFILE_ID, JOB_ID)).toBe(false);
  });
});
