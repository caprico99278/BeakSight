/**
 * DEF-406（設計書 `doc/design/2026-11-24-beaksight-job-artifacts-download-all-design.md` の設計変更履歴 2026-12-04）: 作業の画面の「まとめてダウンロードする」で、
 * 11 個以上のファイルが全部保存されることを、ビルドした画面のサーバ（一時の root）と headless の Chromium で 1 回確かめる（Chromium の描画側の、続けての
 * ダウンロードの上限（1 つのフレームで 10 件）に当たらない）。ワーカーは起動しない。作業の行と成果物は、テストだけの操作で書く。サイトへは接続しない。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Download } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStartingJob, recordFinished, recordRunStarted } from '../../../src/control/job/job-store.js';
import { closeControlDatabase, openControlDatabase } from '../../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../../src/control/store/database-path.js';
import { RUN_ARTIFACT_FILE_NAMES, bundleFileName } from '../../../src/core/artifact-layout.js';
import { createRunId } from '../../../src/core/ids.js';
import { formatCompactUtcTimestamp } from '../../../src/core/utc-timestamp.js';
import { formatInteger } from '../../../src/presentation/format.js';
import { LOCAL_UI_AUDIT_TEXT } from '../../../src/presentation/messages.js';
import { runSummary } from '../../../tests/helpers/audit-run-fixture.js';
import { openAdvancedSettings } from './helpers/advanced-settings.ts';
import { outputDirectoryOf, publicProfileDocument, writeAuditTargetConfig } from './helpers/audit-site.ts';
import { createProfileInStore } from './helpers/profile-store-setup.ts';
import { createUiPageKit } from './helpers/ui-page.ts';
import { createUiServerKit } from './helpers/ui-server.ts';

/** サーバの準備と後始末の上限（ms）。 */
const SETUP_TIMEOUT_MS = 120_000;
/** 画面の部品と、全部のダウンロードを待つ上限（ms）。 */
const UI_TIMEOUT_MS = 15_000;
const PROFILE_ID = 'def406-download-all';
const JOB_ID = 'job-def406-download-all';
/** D436: 同じ Run を続ける（再開した）点検の作業。 */
const RESUMED_JOB_ID = 'job-d436-resumed';
/** まとめファイルの部の数（`run.json` と合わせて、Chromium の上限の 10 件を超える 12 個）。 */
const BUNDLE_PART_COUNT = 11;
const FINISHED_AT = '2026-12-04T01:02:03.000Z';
const RUN_ID = createRunId(20261204010203);

const serverKit = createUiServerKit();
const { started, rootOf, contextOf } = serverKit;
const { openPage, expectCleanAndClosePages } = createUiPageKit({ contextOf, originOf: () => started().origin, requireCspRecord: true });

/** 終わった点検の作業と、その成果物（`run.json` と、部に分けたまとめファイル）を書き、保存されるファイルの名前（`run.json` は Run の ID を頭に付けた名前）を返す。 */
const writeFinishedJobWithFiles = (): readonly string[] => {
  const runId = RUN_ID;
  const runDirectory = join(rootOf().root, outputDirectoryOf(PROFILE_ID), runId);
  mkdirSync(runDirectory, { recursive: true });
  writeFileSync(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run), JSON.stringify(runSummary({ runId })), 'utf8');
  const bundleNames = Array.from({ length: BUNDLE_PART_COUNT }, (_, index) => bundleFileName(FINISHED_AT, undefined, { partNumber: index + 1, partCount: BUNDLE_PART_COUNT }));
  for (const name of bundleNames) {
    writeFileSync(join(runDirectory, name), `part ${name}`, 'utf8');
  }
  const database = openControlDatabase(resolveControlDatabasePath(rootOf().root));
  try {
    const at = formatCompactUtcTimestamp(new Date(), 'test job time');
    expect(createStartingJob(database, { jobId: JOB_ID, jobKind: 'AUDIT', profileId: PROFILE_ID, profileRevision: 1, startNew: true, createdAt: at }, () => null))
      .toEqual({ ok: true });
    expect(recordRunStarted(database, JOB_ID, { runId, runDirectory: runId, startedAt: at })).toBe(true);
    expect(recordFinished(database, JOB_ID, { kind: 'RAN', exitCode: 0, runId, runDirectory: runId, runStatus: 'COMPLETE' }, at)).toBe(true);
  } finally {
    closeControlDatabase(database);
  }
  return [`${runId}-${RUN_ARTIFACT_FILE_NAMES.run}`, ...bundleNames];
};

beforeAll(async () => {
  const targetConfigPath = await serverKit.setUp((root) => writeAuditTargetConfig(root.root, PROFILE_ID, 'http://127.0.0.1:9', {
    minNavigationIntervalMs: 1_000,
    screenshots: false,
  }));
  expect(await createProfileInStore(rootOf().root, publicProfileDocument(PROFILE_ID, targetConfigPath))).toMatchObject({ ok: true });
}, SETUP_TIMEOUT_MS);
afterAll(() => serverKit.tearDown(), SETUP_TIMEOUT_MS);

describe('DEF-406: the button to download all the files of a job', () => {
  it('saves every file of the list, more than the 10 downloads one frame of Chromium may start in a row', async () => {
    const fileNames = writeFinishedJobWithFiles();
    const page = await openPage(`/jobs/${JOB_ID}`);
    await openAdvancedSettings(page, 'job-details', UI_TIMEOUT_MS);
    expect(await page.getByTestId('job-artifacts').locator('a[download]').count()).toBe(fileNames.length);

    const downloads: Download[] = [];
    page.on('download', (download) => downloads.push(download));
    await page.getByTestId('job-artifacts-download-all').click();
    expect(await page.getByRole('status').textContent()).toBe(LOCAL_UI_AUDIT_TEXT.job.downloadAllStarted(formatInteger(fileNames.length)));

    await expect.poll(() => downloads.length, { timeout: UI_TIMEOUT_MS }).toBe(fileNames.length);
    // 全部の保存が終わるのを待つ（失敗した保存は path が null）。
    const saved = await Promise.all(downloads.map(async (download) => ({ name: download.suggestedFilename(), path: await download.path() })));
    expect(saved.filter(({ path }) => path === null)).toEqual([]);
    expect(saved.map(({ name }) => name).sort()).toEqual([...fileNames].sort());
    await expectCleanAndClosePages();
  });

  // D436（設計書 `2026-10-26-beaksight-plain-ui-design.md` 13 章の 11 の「作り直しの間のできたファイル」）: 同じ Run を続ける点検の作業が動いている間は、
  // できたファイルの一覧とまとめてダウンロードを出さずに案内の 1 行を出し、古いリンクからのダウンロードも渡さない。
  it('D436: hides the files of the Run and refuses their downloads while an audit writes the Run', async () => {
    const bundleUrl = `${started().origin}/artifacts/${JOB_ID}/${bundleFileName(FINISHED_AT, undefined, { partNumber: 1, partCount: BUNDLE_PART_COUNT })}`;
    const before = await openPage(`/jobs/${JOB_ID}`);
    expect((await before.request.get(bundleUrl)).status()).toBe(200);
    await expectCleanAndClosePages();
    const database = openControlDatabase(resolveControlDatabasePath(rootOf().root));
    try {
      const at = formatCompactUtcTimestamp(new Date(), 'test job time');
      expect(createStartingJob(database, { jobId: RESUMED_JOB_ID, jobKind: 'AUDIT', profileId: PROFILE_ID, profileRevision: 1, startNew: false, createdAt: at }, () => null))
        .toEqual({ ok: true });
      expect(recordRunStarted(database, RESUMED_JOB_ID, { runId: RUN_ID, runDirectory: RUN_ID, startedAt: at })).toBe(true);
    } finally {
      closeControlDatabase(database);
    }

    const page = await openPage(`/jobs/${JOB_ID}`);
    await openAdvancedSettings(page, 'job-details', UI_TIMEOUT_MS);
    expect(await page.getByTestId('job-artifacts-pending').textContent()).toBe(LOCAL_UI_AUDIT_TEXT.job.artifactsPending);
    expect(await page.getByTestId('job-artifacts').count()).toBe(0);
    expect(await page.getByTestId('job-artifacts-download-all').count()).toBe(0);
    expect((await page.request.get(bundleUrl)).status()).toBe(404);
    const site = await openPage(`/profiles/${PROFILE_ID}`);
    expect(await site.getByTestId('profile-artifacts-pending').textContent()).toBe(LOCAL_UI_AUDIT_TEXT.job.artifactsPending);
    expect(await site.getByTestId('profile-bundle-download').count()).toBe(0);
    await expectCleanAndClosePages();
  });
});
