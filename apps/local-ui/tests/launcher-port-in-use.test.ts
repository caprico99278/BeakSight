/**
 * Q24（D-07）: port が使用中で起動の部品（`launcher/serve.ts` の `runLocalUiLauncher`）が止まるとき、管理データを書き換えない。前の画面のサーバの
 * 管理のロック（持ち主の process は動いているが、ハートビートが古い）と、終わっていないジョブの行（ワーカーの合図の記録も古い）があっても、ロックを
 * 取り直さず、ジョブの行を中断に直さない（1 つ目の画面のサーバが、ロックを失ったと判断して点検を止めることがない）。
 * 起動の部品はテストの起動の入口（`ui-test-launcher.ts`）で子の process として動かす（一時の root がデータの根。先に `npm run build` と `npm run build:ui`）。
 */
import { createServer, type Server } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIN_PROFILE_REVISION } from '../../../src/control/contracts.js';
import { CONTROL_INSTANCE_STALE_AFTER_MS } from '../../../src/control/job/instance-lock.js';
import { AUDIT_JOB_UNOWNED_WORKER_STALE_AFTER_MS } from '../../../src/control/job/job-records.js';
import { closeControlDatabase, openControlDatabase } from '../../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../../src/control/store/database-path.js';
import { createProfile } from '../../../src/control/store/profile-store.js';
import { currentProcessRunLockHost } from '../../../src/core/process-lock.js';
import { formatCompactUtcTimestamp } from '../../../src/core/utc-timestamp.js';
import { LOCAL_UI_START_FAILURE_TEXT } from '../../../src/presentation/messages.js';
import { insertRow } from '../../../tests/helpers/control-store-schema.js';
import { publicProfile, resolveTestContext } from '../../../tests/integration/control-profile-fixtures.js';
import {
  createTemporaryUiRoot,
  findFreePort,
  LOOPBACK_HOST,
  runLauncherWithArgumentsUntilExit,
  type TemporaryUiRoot,
} from './helpers/local-server.ts';

const PROFILE_ID = 'q24-port-in-use';
/** 起動できなかったときの終了コード。 */
const START_FAILED_EXIT_CODE = 1;
/** 1 つ目の画面のサーバの port（ロックに記録した値）。 */
const FIRST_SERVER_PORT = 4401;

let root: TemporaryUiRoot | undefined;
let occupied: Server | undefined;

beforeEach(() => {
  root = createTemporaryUiRoot('built');
});

afterEach(async () => {
  await new Promise<void>((resolveClose) => {
    if (occupied === undefined) {
      resolveClose();
    } else {
      occupied.close(() => resolveClose());
    }
  });
  occupied = undefined;
  root?.remove();
  root = undefined;
});

/** 前の画面のサーバが残したもの（古いハートビートの管理のロックと、合図の記録が古い RUNNING のジョブの行）を、一時の root の管理データに書く。 */
const writeStalledServerRows = (databasePath: string): void => {
  const database = openControlDatabase(databasePath);
  try {
    expect(createProfile(database, publicProfile(PROFILE_ID, MIN_PROFILE_REVISION), { resolveContext: resolveTestContext }).ok).toBe(true);
  } finally {
    closeControlDatabase(database);
  }
  const nowMs = Date.now();
  const staleHeartbeatAt = formatCompactUtcTimestamp(new Date(nowMs - AUDIT_JOB_UNOWNED_WORKER_STALE_AFTER_MS * 2), 'stalled worker heartbeat');
  const raw = new DatabaseSync(databasePath);
  try {
    // 持ち主（とワーカー）は、動いている process（このテストの process）。
    const staleLockAtMs = nowMs - CONTROL_INSTANCE_STALE_AFTER_MS * 2;
    insertRow(raw, 'control_instance', {
      slot: 1, process_id: process.pid, booted_at_ms: currentProcessRunLockHost(nowMs).bootedAtMs, acquired_at_ms: staleLockAtMs, heartbeat_at_ms: staleLockAtMs,
      port: FIRST_SERVER_PORT,
    });
    insertRow(raw, 'jobs', {
      job_id: 'stalled-job', profile_id: PROFILE_ID, profile_revision: MIN_PROFILE_REVISION, state: 'RUNNING', start_new: 0, created_at: staleHeartbeatAt,
      worker_pid: process.pid, last_heartbeat_at: staleHeartbeatAt, job_kind: 'AUDIT',
    });
  } finally {
    raw.close();
  }
};

/** 管理のロックとジョブの行の全部の列。 */
const rowsOf = (databasePath: string): unknown => {
  const raw = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return {
      instance: raw.prepare('SELECT * FROM control_instance').all(),
      jobs: raw.prepare('SELECT * FROM jobs').all(),
    };
  } finally {
    raw.close();
  }
};

/** 127.0.0.1 の port を、ほかのプログラムとして使っておく。 */
const occupyPort = async (): Promise<number> => {
  const port = await findFreePort();
  const server = createServer();
  await new Promise<void>((resolveListen) => server.listen({ host: LOOPBACK_HOST, port }, () => resolveListen()));
  occupied = server;
  return port;
};

describe('Q24 (D-07): the launcher stopped by the port in use', () => {
  it('neither takes the stale control lock over nor marks the unfinished job INTERRUPTED', async () => {
    if (root === undefined) {
      throw new Error('no temporary root');
    }
    const databasePath = resolveControlDatabasePath(root.root);
    writeStalledServerRows(databasePath);
    const before = rowsOf(databasePath);
    const port = await occupyPort();

    const result = runLauncherWithArgumentsUntilExit(root, ['--port', String(port)]);

    expect(result.status, result.output).toBe(START_FAILED_EXIT_CODE);
    expect(result.output).toContain(LOCAL_UI_START_FAILURE_TEXT.portInUse(port));
    expect(rowsOf(databasePath)).toEqual(before);
  });
});
