// T26f（Task 26 の設計書 4.7）: 資格情報の目印の検査（`apps/local-ui/tests/login-secret-markers.test.ts`）が使う、管理データと SQLite への
// テストだけの書き込み。SQL の書き込みの文は、製品の画面のコード（`apps/local-ui/`）に置かない決まり（Gate `control-store-boundary` の (g)）なので、
// ほかの結合テストと同じく `tests/` の下に置く。
// - `shiftAutoLoginAttemptsBack`: 自動ログインどうしの最小の間隔を待たずに次の試しを始めるため、ジョブが動いていない間に、管理データの
//   `auto_login_attempts` の試し始めた時刻を前へずらす（上限の判定の部品は変えない）。画面のサーバが開いている管理データに、別の接続で書く
//   （WAL。画面のサーバの書き込みを、上限の時間まで待つ）。
// - `openWalControlDatabase`: 目印の検索の対照のための、WAL の SQLite（自動の checkpoint をしないので、書いた行は WAL のファイルに残る）。
import { DatabaseSync } from 'node:sqlite';
import { dateOfCompactUtcTimestamp } from '../../src/control/job/auto-login-limits.js';
import type { ControlDatabase } from '../../src/control/store/control-database.js';
import type { SqliteConnection } from '../../src/control/store/sqlite-module.js';
import { withWriteTransaction } from '../../src/control/store/transaction.js';
import { formatCompactUtcTimestamp } from '../../src/core/utc-timestamp.js';

/** 管理データを書くときに、画面のサーバの書き込みを待つ上限（ms）。 */
const DATABASE_BUSY_TIMEOUT_MS = 10_000;

/**
 * 管理データの `auto_login_attempts` の、`profileId` の試し始めた時刻を、`shiftMs` だけ前へずらす（テストだけの操作。ジョブが動いていない間に
 * 呼ぶ）。ずらした行の数を返す。
 */
export const shiftAutoLoginAttemptsBack = (databasePath: string, profileId: string, shiftMs: number): number => {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(`PRAGMA busy_timeout = ${DATABASE_BUSY_TIMEOUT_MS}`);
    const rows = database.prepare('SELECT attempt_id, started_at FROM auto_login_attempts WHERE profile_id = ?').all(profileId) as {
      readonly attempt_id: number;
      readonly started_at: string;
    }[];
    const update = database.prepare('UPDATE auto_login_attempts SET started_at = ? WHERE attempt_id = ?');
    for (const row of rows) {
      const shifted = new Date(dateOfCompactUtcTimestamp(row.started_at).getTime() - shiftMs);
      update.run(formatCompactUtcTimestamp(shifted, 'shifted auto login attempt'), row.attempt_id);
    }
    return rows.length;
  } finally {
    database.close();
  }
};

/**
 * DEF-351: 前の版で、照合のないまま承認した更新の形にする（今の承認の口は拒むので、今の版の照合の READ を外し、最後の承認の digest をその版に合わせる）。
 * `digestNow` は、外した後の今の版の承認の digest。
 */
export const dropApprovedUpdateVerification = (database: ControlDatabase, scenarioId: string, digestNow: () => string): void => {
  const changedDocument = (connection: SqliteConnection, table: string, where: string, change: (document: Record<string, unknown>) => void): void => {
    const row = connection.prepare(`SELECT document FROM ${table} WHERE ${where}`).get(scenarioId) as { readonly document: string };
    const document = JSON.parse(row.document) as Record<string, unknown>;
    change(document);
    connection.prepare(`UPDATE ${table} SET document = ? WHERE ${where}`).run(JSON.stringify(document), scenarioId);
  };
  withWriteTransaction(database, (connection) => {
    const current = `rowid = (SELECT r.rowid FROM scenario_revisions r JOIN scenarios s ON s.scenario_id = r.scenario_id AND s.revision = r.revision
      WHERE s.scenario_id = ?)`;
    changedDocument(connection, 'scenario_revisions', current, (document) => {
      document['verification'] = { ...(document['verification'] as object), readVerification: null };
    });
  });
  const digest = digestNow();
  withWriteTransaction(database, (connection) => {
    const where = 'receipt_id = (SELECT last_approval_receipt_id FROM scenarios WHERE scenario_id = ?)';
    changedDocument(connection, 'approval_receipts', where, (document) => {
      document['approvalDigest'] = digest;
    });
    connection.prepare(`UPDATE approval_receipts SET approval_digest = ? WHERE ${where}`).run(digest, scenarioId);
  });
};

/** WAL の SQLite を作り、`value` を 1 行書く（自動の checkpoint をしない。閉じるまで、行は WAL のファイルにある）。閉じる関数を返す。 */
export const openWalControlDatabase = (path: string, value: string): { readonly close: () => void } => {
  const database = new DatabaseSync(path);
  try {
    database.exec('PRAGMA journal_mode = WAL');
    database.exec('PRAGMA wal_autocheckpoint = 0');
    database.exec('CREATE TABLE control_rows (value TEXT NOT NULL) STRICT');
    database.prepare('INSERT INTO control_rows (value) VALUES (?)').run(value);
  } catch (error) {
    database.close();
    throw error;
  }
  return { close: () => database.close() };
};
