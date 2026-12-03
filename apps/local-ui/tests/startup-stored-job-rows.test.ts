/**
 * Q07: 管理データに前の版が書いたジョブの行（`login_stage_summary` に今の版の必須の鍵がない、終わった行）が 1 つあっても、本番の起動の部品
 * （`launcher/serve.ts`）が待ち受けの前に呼ぶ 2 つ目の入口（`launcher-bridge.ts`）の準備は止まらない。
 * - ジョブの管理の準備（`prepareLocalUiAuditJobs`）が `ok: true` を返す（前は `DATABASE_INTEGRITY_FAILED` を投げ、起動が `START_FAILED` で止まった）。
 * - 同じ起動の、使えないプロファイルの自動の取り消し（`retireUnusableLocalUiProfiles`）も止まらない。
 * データの根は一時のフォルダ（`installLocalUiRuntime` で入れる）。ワーカーは起動しない（終わっていないジョブがない）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_PROFILE_REVISION } from '../../../src/control/contracts.js';
import { createStartingJob } from '../../../src/control/job/job-store.js';
import { closeControlDatabase, openControlDatabase } from '../../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../../src/control/store/database-path.js';
import { createProfile } from '../../../src/control/store/profile-store.js';
import { loginStageSummaryBeforeCredentialReason, updateJobRow } from '../../../tests/helpers/control-store-schema.js';
import { publicProfile, resolveTestContext } from '../../../tests/integration/control-profile-fixtures.js';

type LauncherBridge = typeof import('../src/server/launcher-bridge');

const PROFILE_ID = 'q07-startup';
const JOB_ID = 'job-q07-former';
const CREATED_AT = '20261201000000';
const FINISHED_AT = '20261201000100';
/** 終わりの後始末で、ワーカーの終わりを待たない（動いているワーカーはない）。 */
const NO_SHUTDOWN_WAIT_MS = 0;

let root = '';
let bridge: LauncherBridge | null = null;

/** 前の版が書いた、終わったジョブの行がある管理データを、一時の根に作る。 */
const storeFormerFinishedJob = (): void => {
  const databasePath = resolveControlDatabasePath(root);
  const database = openControlDatabase(databasePath);
  try {
    expect(createProfile(database, publicProfile(PROFILE_ID, MIN_PROFILE_REVISION), { resolveContext: resolveTestContext }).ok).toBe(true);
    expect(createStartingJob(database, {
      jobId: JOB_ID, jobKind: 'AUDIT', profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: CREATED_AT,
    }, () => null)).toEqual({ ok: true });
  } finally {
    closeControlDatabase(database);
  }
  updateJobRow(databasePath, JOB_ID, { state: 'FINISHED', finished_at: FINISHED_AT, login_stage_summary: loginStageSummaryBeforeCredentialReason() });
};

/** 一時の根を入れた、新しい 2 つ目の入口（管理データを準備した後）。 */
const preparedBridge = async (): Promise<LauncherBridge> => {
  vi.resetModules();
  const loaded = await import('../src/server/launcher-bridge');
  bridge = loaded;
  loaded.installLocalUiRuntime({ dataRoot: root, workerPath: join(root, 'not-started-worker.mjs') });
  expect(loaded.prepareLocalUiStore()).toEqual({ ok: true });
  return loaded;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'beaksight-q07-startup-'));
  storeFormerFinishedJob();
});

afterEach(async () => {
  if (bridge !== null) {
    await bridge.shutdownLocalUiAuditJobs(NO_SHUTDOWN_WAIT_MS);
    bridge.closeLocalUiStore();
    bridge = null;
  }
  await rm(root, { recursive: true, force: true });
});

describe('Q07: the startup preparation with a job row stored by a former version', () => {
  it('prepares the audit job manager without stopping', async () => {
    const loaded = await preparedBridge();
    expect(loaded.prepareLocalUiAuditJobs(null)).toEqual({ ok: true, recovered: 0 });
  });

  it('retires no profile at the startup without stopping', async () => {
    const loaded = await preparedBridge();
    expect(loaded.prepareLocalUiAuditJobs(null)).toEqual({ ok: true, recovered: 0 });
    await expect(loaded.retireUnusableLocalUiProfiles()).resolves.toEqual([]);
  });
});
