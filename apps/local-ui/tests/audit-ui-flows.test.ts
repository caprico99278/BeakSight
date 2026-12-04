/**
 * 画面から監査を動かす操作の確かめ（Task 24 の設計書 4.4、4.8、7 章「画面」と「負荷」。T24f）。ビルドした画面を一時の root の起動の部品で
 * 起動し、Playwright の headless の Chromium（`tests/helpers/chromium.ts` の既定）で、token の URL から開く。
 * - 一覧 → 開始の画面 → 進み具合が進む（キーボードだけで操作する）。
 * - 止める（確かめのダイアログ）→ 一部未完了（PARTIAL）。画面を閉じて開き直すと同じ状態。実行履歴と、一覧の「最後の Run」。
 * - 画面のサーバを強制終了 → ワーカーと Chromium が残らない → 起動し直すと、そのジョブが「中断」→ 「前回の続きから再開する」で、同じ Run の
 *   続きから再開する（`RESUME`。Run の ID が同じで、実行の記録が 2 回）。
 * - PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1、4 章の 4）: 開始の画面は、要点のパネルの主のボタン「点検を始める」1 つと、詳しい内容 1 つ。
 *   始め方（続きから・新しく）の選択は、前回の点検が最後まで終わらなかったときだけ、詳しい内容に出す（既定は続きから）。まだ点検していないときは出さない。
 *   主のボタンの数と axe の違反 0 を確かめる。
 * - 監査の間、1 つの処理が次の画面へ移る読み込みの間隔が、設定の間隔以上（DEF-338 の決まり。同じ画面の中の読み込みと、ほかの処理の読み込みは
 *   待たない。画面のポーリングで変わらない）。届いた要求は GET と HEAD だけ。
 * - 開始の画面の「点検を始める」の要求（と、その前の読まないパスの保存）が例外で終わったとき（通信の誤り、本物の画面のサーバの 400・403）は、失敗の
 *   1 行を出し、ボタンをもう一度押せる。開始の画面に残り、ジョブは始めない（読まないパスの保存が失敗したら、開始の要求は送らない）。
 * - すべての画面で、CSP の違反と console の誤りが 0 件、外部への要求が 0 件。node と Chromium の process が残らない。
 * 管理データ、ターゲット設定、出力先は、一時の root の中だけ。スクリーンショットは、環境変数 `T24F_SCREENSHOT_DIR` があれば、そこに保存する。
 */
import { AUDIT_JOB_POLL_INTERVAL_MS } from '../src/display/job-polling';
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContext, Locator, Page, Route } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_JOB_STATE_CATALOG, RUN_EXECUTION_END_REASON_CATALOG, RUN_STATUS_CATALOG } from '../../../src/presentation/catalog.js';
import { RUN_LANE_CEILING } from '../../../src/core/run-lane-governor.js';
import { formatCount } from '../../../src/presentation/format.js';
import {
  AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS,
  AUDIT_JOB_STOP_DIALOG_BODIES,
  AUDIT_JOB_STOP_TARGET_NAMES,
  INCOMPLETE_REASON_DESCRIPTIONS,
  LOCAL_UI_AUDIT_TEXT,
  LOCAL_UI_JOB_NEXT_STEPS,
  LOCAL_UI_JOB_CONSOLE_TEXT,
  LOCAL_UI_NEXT_STEP_TEXT,
  LOCAL_UI_TEXT,
  LOCAL_UI_JOB_SUMMARY_TEXT,
} from '../../../src/presentation/messages.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../../../tests/helpers/auth-setup-samples.js';
import { BROWSER_DEFAULT_FAVICON_PATH, launchHeadlessChromium } from '../../../tests/helpers/chromium.js';
import { READ_METHODS } from '../../../tests/helpers/leak-places.js';
import { descendantsOf, listProcesses, waitUntilExited, type ProcessIdentity } from '../../../tests/helpers/process-tree.js';
import {
  START_PATH,
  outputDirectoryOf,
  publicProfileDocument,
  startTimedSite,
  targetConfigPathOf,
  writeAuditTargetConfig,
  type SiteRequest,
  type TimedSite,
} from './helpers/audit-site.ts';
import {
  BUILT_SERVER_ENTRY,
  createTemporaryUiRoot,
  findFreePort,
  parseSetCookie,
  rawRequest,
  startLauncher,
  stopServer,
  type StartedServer,
  type TemporaryUiRoot,
} from './helpers/local-server.ts';
import { writeAuthTargetConfig } from './helpers/auth-worker.ts';
import { saveAuthSetupRequestInStore } from './helpers/profile-store-setup.ts';
import {
  LOAD_FAILURE_PATTERN,
  REQUEST_FAILURE_STATUS,
  abortRequest,
  continueAsCrossSite,
  continueWithInvalidInput,
  expectRequestFailedLine,
  responseStatusOf,
} from './helpers/request-failure.ts';
import { callServerFunction, isServerFunctionUrlOf, readServerFunctionIds } from './helpers/server-functions.ts';
import { createUiPageKit } from './helpers/ui-page.ts';
import { openAdvancedSettings } from './helpers/advanced-settings.ts';
import { axeViolationsOf, expectAtMostOnePrimaryButton, primaryButtonLabelsInMain } from './helpers/screen-shape.ts';

/** 画面の操作を待つ上限（ミリ秒）。 */
const UI_TIMEOUT_MS = 15_000;
/** 監査の終わりを待つ上限（ミリ秒）。 */
const AUDIT_TIMEOUT_MS = 150_000;
/** 1 つの場面の上限（ミリ秒。監査を 1〜2 回動かす）。 */
const SCENARIO_TIMEOUT_MS = 300_000;
/** process が消えるのを待つ上限（ミリ秒）。 */
const PROCESS_EXIT_LIMIT_MS = 60_000;
/** フォーカスを Tab で動かす回数の上限。 */
const MAX_TAB_PRESSES = 60;
/** 止める場面と、強制終了から再開する場面の間隔（ms。最初のページの後、次のページを終える前に止めるため）。 */
const SLOW_INTERVAL_MS = 3_000;
/**
 * サーバの側の間隔の許容（ms）。DEF-100 fix から、pacer は、読み込みの開始と、前の読み込みの文書の要求を送った時刻・その応答を受けた時刻の
 * 最も遅い方から間隔を数えるので、応答を返した文書の要求がサーバに届く間隔は、設定の間隔以上になる（`tests/integration/navigation-pacing.test.ts`
 * の DEF-100 の test は、許容なしで確かめる）。この画面の test も、DEF-100 の後片付けで許容を 0 にした（両方の Chromium の設定で 5 回ずつ流し、
 * 届く間隔は設定の間隔より 18〜51ms 長かった。2026-10-13）。
 */
const ARRIVAL_JITTER_TOLERANCE_MS = 0;
/** テストの値（匿名）。 */
const STOP_PROFILE = 't24f-ui-stop';
const RESUME_PROFILE = 't24f-ui-resume';

const text = LOCAL_UI_AUDIT_TEXT;
/** T44e: ジョブの画面の次にできること。 */
const nextSteps = LOCAL_UI_JOB_NEXT_STEPS;
const SCREENSHOT_DIRECTORY = process.env['T24F_SCREENSHOT_DIR'];

let root: TemporaryUiRoot | undefined;
let site: TimedSite | undefined;
let server: StartedServer | undefined;
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let cookie = '';
/** 監査の間に見つけた、画面のサーバの子孫（ワーカーと Chromium）。 */
const descendants: ProcessIdentity[] = [];

const started = (): StartedServer => {
  if (server === undefined) {
    throw new Error('サーバが起動していない');
  }
  return server;
};

/** 記録つきのページ（CSP の違反、console の誤り、外部への要求）、Tab だけのフォーカスの移動、スクリーンショット（CCX-16 の共通の補助）。 */
const { records, openPage, tabTo, screenshot, expectCleanPages, expectCleanAndClosePages, takeConsoleErrors } = createUiPageKit({
  contextOf: () => context,
  originOf: () => started().origin,
  maxTabPresses: MAX_TAB_PRESSES,
  screenshotDirectory: SCREENSHOT_DIRECTORY,
});

/** 画面のサーバの子孫（ワーカーと Chromium）を記録する。 */
const recordDescendants = async (): Promise<readonly ProcessIdentity[]> => {
  const found = descendantsOf(started().child.pid ?? 0, await listProcesses());
  descendants.push(...found);
  return found;
};

const startServerOnRoot = async (): Promise<void> => {
  if (root === undefined || browser === undefined) {
    throw new Error('準備ができていない');
  }
  server = await startLauncher(root, await findFreePort());
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.tokenUrl.href, { waitUntil: 'networkidle' });
  expect(page.url()).toBe(`${server.origin}/`);
  await page.close();
  const exchange = await rawRequest(server.port, `${server.tokenUrl.pathname}${server.tokenUrl.search}`);
  cookie = parseSetCookie(exchange.headers['set-cookie'])?.pair ?? '';
};

/** Server Function で、公開の監査のプロファイルを作る（画面の登録は、最初の場面で確かめる）。 */
const createProfile = async (profileId: string): Promise<void> => {
  const ids = readServerFunctionIds(BUILT_SERVER_ENTRY);
  const created = await callServerFunction({ port: started().port, origin: started().origin, cookie, ids }, 'createProfileFn', 'POST', {
    profile: publicProfileDocument(profileId, targetConfigPathOf(profileId)),
  });
  expect(created.value).toMatchObject({ ok: true });
};

/**
 * 一覧の行の「続ける」からサイトの画面へ進み、要点のパネルの主のボタン「点検を始める」から、開始の画面を開く（キーボードだけ）。PL-1（設計書
 * `2026-10-26-beaksight-plain-ui-design.md` 3 章、4 章の 1）: 一覧の行のボタンは「続ける」1 つ（前は行に「監査を始める」があった）。
 */
const openStartFromList = async (profileId: string): Promise<Page> => {
  const page = await openPage('/');
  const row = page.locator(`tr[data-profile-id="${profileId}"]`);
  await tabTo(page, row.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.continue }));
  await page.keyboard.press('Enter');
  await page.waitForURL(new RegExp(`/profiles/${profileId}$`, 'u'), { timeout: UI_TIMEOUT_MS });
  await tabTo(page, page.getByTestId('profile-summary').getByRole('link', { name: text.profileList.startAudit }));
  await page.keyboard.press('Enter');
  await page.waitForURL(new RegExp(`/start/${profileId}$`, 'u'), { timeout: UI_TIMEOUT_MS });
  await page.getByTestId('start-summary').waitFor({ timeout: UI_TIMEOUT_MS });
  return page;
};

/**
 * 開始の画面の始め方。PL-3（4 章の 4）: `FIRST` は、まだ点検していないサイト（始め方の選択を出さない）。`RESUME`・`NEW` は、前回の点検が最後まで終わらな
 * かったサイト（詳しい内容に選択を出し、既定は続きから）。
 */
type StartChoice = 'FIRST' | 'RESUME' | 'NEW';

/** 開始の画面で、始め方を選んで開始し、ジョブの画面に移る（キーボードだけ）。ジョブの ID を返す。 */
const startFromStartPage = async (page: Page, choice: StartChoice): Promise<string> => {
  if (choice === 'FIRST') {
    expect(await page.locator('input[name="start-mode"]').count()).toBe(0);
    expect(await page.getByTestId('start-resume-note').count()).toBe(0);
  } else {
    expect(await page.getByTestId('start-resume-note').textContent()).toBe(text.start.resumeNote(LOCAL_UI_TEXT.advancedSettings.summary));
    // 選択は、たたんだ詳しい内容の中（キーボードで見出しを開く）。既定は続きから。
    await tabTo(page, page.getByTestId('start-advanced-settings').locator('summary'));
    await page.keyboard.press('Enter');
    expect(await page.getByRole('radio', { name: text.start.resume }).isChecked()).toBe(true);
    if (choice === 'NEW') {
      await tabTo(page, page.getByRole('radio', { name: text.start.resume }));
      await page.keyboard.press('ArrowDown');
      expect(await page.getByRole('radio', { name: text.start.startNew }).isChecked()).toBe(true);
    }
  }
  // 3 章の 1: 主のボタンは 1 つ（公開の画面だけのサイトは、点検だけを始める）。
  expect(await primaryButtonLabelsInMain(page)).toEqual([text.start.submit]);
  expect(await page.getByTestId('start-submit').getAttribute('data-kind')).toBe('AUDIT_ONLY');
  await tabTo(page, page.getByRole('button', { name: text.start.submit }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/jobs\/[a-z0-9-]+$/u, { timeout: UI_TIMEOUT_MS });
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
};

/** PL-U: 止めた点検が作業の画面に残ることを見る間（自動で移すなら、読み直しの間隔の数回で移る）。 */
const STAY_AFTER_STOP_MS = AUDIT_JOB_POLL_INTERVAL_MS * 2;

const jobState = (page: Page, state: keyof typeof AUDIT_JOB_STATE_CATALOG): Locator =>
  page.locator(`[data-testid="job-state"][data-state="${state}"]`);

/** 進み具合で、監査を終えたページが 1 つ以上になるまで待つ（画面のポーリングで、読み込み直さずに変わる）。 */
const waitForFirstPage = async (page: Page): Promise<void> => {
  // PL-2（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・2）: 進み具合の数は、たたんだ詳しい内容の中（開いたまま、読み直しで変わる）。
  await openAdvancedSettings(page, 'job-details', UI_TIMEOUT_MS);
  await page.getByTestId('job-pages-finished').waitFor({ timeout: AUDIT_TIMEOUT_MS });
  await expect.poll(async () => page.getByTestId('job-pages-finished').textContent(), { timeout: AUDIT_TIMEOUT_MS }).not.toBe(formatCount(0));
};

/**
 * PL-2（設計書 3 章の 5）: 見ていた点検が成功で終わると、サイトの詳細へ自動で移る。終わった（または移った）ら、終わった作業の画面を開き直してから確かめる
 * （開き直した画面は移らない）。
 */
const waitForFinishedOnJobPage = async (page: Page, jobId: string): Promise<void> => {
  const onJobPage = (): boolean => new URL(page.url()).pathname === `/jobs/${jobId}`;
  await expect.poll(async () => !onJobPage() || await jobState(page, 'FINISHED').count() > 0, { timeout: AUDIT_TIMEOUT_MS }).toBe(true);
  await page.goto(new URL(`/jobs/${jobId}`, page.url()).href);
  await jobState(page, 'FINISHED').waitFor({ timeout: AUDIT_TIMEOUT_MS });
};

/** 監査の間に fixture のサイトに届いた要求（届いた順。ブラウザ自身のアイコンの要求は除く）。 */
const navigationArrivals = (requests: readonly SiteRequest[], fromMs: number, untilMs: number): readonly SiteRequest[] =>
  requests.filter((request) => request.atMs >= fromMs && request.atMs <= untilMs && request.pathname !== BROWSER_DEFAULT_FAVICON_PATH);

/** 始めの処理の読み込みの順（仕様 `doc/spec/site-load.md`「ページの読み込みの間隔」: robots.txt と sitemap.xml は始めの処理の読み込みで、その後に最初の画面へ移る）。 */
const OPENING_PATHS: readonly string[] = ['/robots.txt', '/sitemap.xml', START_PATH];

/** 失敗の文に付ける、到着の一覧（順番、メソッド、パス、最初の到着からの ms）。 */
const describeArrivals = (arrivals: readonly SiteRequest[]): string => {
  const firstAtMs = arrivals[0]?.atMs ?? 0;
  return arrivals.map((arrival, index) => `[${index}] ${arrival.method} ${arrival.pathname} +${arrival.atMs - firstAtMs}ms`).join('; ');
};

/** 各パスの最初の到着（画面へ移る読み込み、または robots.txt・sitemap.xml）。同じパスの 2 回目からは同じ画面の中の読み込み（モバイルなど）。 */
const screenMovesOf = (arrivals: readonly SiteRequest[]): readonly SiteRequest[] => {
  const seen = new Set<string>();
  return arrivals.filter((arrival) => {
    if (seen.has(arrival.pathname)) {
      return false;
    }
    seen.add(arrival.pathname);
    return true;
  });
};

/**
 * DEF-338 の決まり（仕様 `doc/spec/site-load.md`「ページの読み込みの間隔」）で、読み込みの間隔を確かめる。間隔を空けるのは、1 つの処理が次の画面へ
 * 移るときだけ。同じ画面の中の読み込みと、ほかの処理の読み込みは待たない。サーバの記録からは処理（レーン）が分からないので、次の 2 つで確かめる。
 * - 始めの処理（robots.txt → sitemap.xml → 最初の画面）: 最初の画面を終えるまで処理は 1 つなので、隣どうしの間隔を確かめる。
 * - 画面へ移る読み込みを時刻の順に `RUN_LANE_CEILING + 1` 個ずつとると、同じ処理の 2 つが必ず含まれる（処理の数は天井以下）。その幅を確かめる。
 */
const expectPacedArrivals = (arrivals: readonly SiteRequest[], intervalMs: number): void => {
  const listed = describeArrivals(arrivals);
  const minimumMs = intervalMs - ARRIVAL_JITTER_TOLERANCE_MS;
  const screenMoves = screenMovesOf(arrivals);
  expect(screenMoves.slice(0, OPENING_PATHS.length).map((arrival) => arrival.pathname), `opening order; arrivals: ${listed}`).toEqual(OPENING_PATHS);
  for (let index = 1; index < OPENING_PATHS.length; index += 1) {
    const gap = (screenMoves[index]?.atMs ?? 0) - (screenMoves[index - 1]?.atMs ?? 0);
    expect(gap, `interval before ${screenMoves[index]?.pathname ?? ''} in the opening; arrivals: ${listed}`).toBeGreaterThanOrEqual(minimumMs);
  }
  const windowSize = RUN_LANE_CEILING + 1;
  expect(screenMoves.length, `screen moves for one window of ${windowSize}; arrivals: ${listed}`).toBeGreaterThanOrEqual(windowSize);
  for (let start = 0; start + windowSize <= screenMoves.length; start += 1) {
    const span = (screenMoves[start + windowSize - 1]?.atMs ?? 0) - (screenMoves[start]?.atMs ?? 0);
    expect(span, `span of screen moves ${start}..${start + windowSize - 1}; arrivals: ${listed}`).toBeGreaterThanOrEqual(minimumMs);
  }
};

beforeAll(async () => {
  root = createTemporaryUiRoot('built');
  site = await startTimedSite();
  writeAuditTargetConfig(root.root, STOP_PROFILE, site.origin, { minNavigationIntervalMs: SLOW_INTERVAL_MS, screenshots: false });
  writeAuditTargetConfig(root.root, RESUME_PROFILE, site.origin, { minNavigationIntervalMs: SLOW_INTERVAL_MS, screenshots: false });
  browser = await launchHeadlessChromium();
  await startServerOnRoot();
});

afterEach(async () => {
  await expectCleanAndClosePages();
});

afterAll(async () => {
  await context?.close();
  await browser?.close();
  await stopServer(server);
  expect(await waitUntilExited(descendants, PROCESS_EXIT_LIMIT_MS)).toEqual([]);
  // fixture のサイトに届いた要求は、GET と HEAD だけ（upgrade と CONNECT もない）。
  const methods = [...new Set(site?.requests().map((request) => request.method))];
  expect(methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  await site?.close();
  root?.remove();
});

describe('local UI: audit from the screen', () => {
  // SLIM-GROUP UI-7: 前の 1 つ目の場面（画面で登録 → 監査 → レポート → JSON と ZIP）は、同じ道を `full-flow.test.ts` の 1・2 が流す。ページの上限
  // （MAX_PAGES_REACHED）と CONFIG_ERROR の場面は、表示の判定なのでワーカーは要らない（文は `job-next-steps-text.test.ts`、秘密に見える名前で始めない判定は
  // `tests/unit/authenticated-run-secret-queries.test.ts`、失敗の理由の表示は `job-screens-ui.test.ts`）。
  it('stops the audit through the confirmation dialog (PARTIAL), and shows the same state after reopening the page', async () => {
    await createProfile(STOP_PROFILE);
    const start = await openStartFromList(STOP_PROFILE);
    const auditStartedAt = Date.now();
    const jobId = await startFromStartPage(start, 'FIRST');
    await waitForFirstPage(start);
    await recordDescendants();

    // T44d（Task 44 の設計書 P2-3）: 大きい止めるボタンも、ジョブの種類（監査）の呼び名。
    const stop = start.getByRole('button', { name: text.job.stop(AUDIT_JOB_STOP_TARGET_NAMES.AUDIT), exact: true });
    await tabTo(start, stop);
    await start.keyboard.press('Enter');
    // DEF-146: 題と確定のボタンは、ジョブの種類（監査）の呼び名。
    const dialog = start.getByRole('dialog', { name: text.stopDialog.title(AUDIT_JOB_STOP_TARGET_NAMES.AUDIT) });
    await dialog.waitFor();
    // T44d: 本文は監査のもの（今のページを終えてから止まり、前回の続きから再開できる）。
    expect(await dialog.textContent()).toContain(AUDIT_JOB_STOP_DIALOG_BODIES.AUDIT.stop);
    await screenshot(start, '05-stop-dialog');
    await tabTo(start, dialog.getByRole('button', { name: text.stopDialog.confirm(AUDIT_JOB_STOP_TARGET_NAMES.AUDIT), exact: true }));
    await start.keyboard.press('Enter');
    await jobState(start, 'FINISHED').waitFor({ timeout: AUDIT_TIMEOUT_MS });
    const auditFinishedAt = Date.now();
    // PL-U の修正の 1 回目（設計書 14.1 の判断）: 利用者が止めた点検は、一部のページを見ずに終わっても（PARTIAL）、作業の画面に残る（自動で移らない）。
    await start.waitForTimeout(STAY_AFTER_STOP_MS);
    expect(new URL(start.url()).pathname).toBe(`/jobs/${jobId}`);
    expect(await start.getByTestId('job-run-status').getAttribute('data-run-status')).toBe('PARTIAL');
    expect(await start.getByRole('button', { name: text.job.stop(AUDIT_JOB_STOP_TARGET_NAMES.AUDIT), exact: true }).count()).toBe(0);
    expectPacedArrivals(navigationArrivals(site?.requests() ?? [], auditStartedAt, auditFinishedAt), SLOW_INTERVAL_MS);
    await start.close();

    // 画面を閉じて開き直すと、同じ状態。
    const reopened = await openPage(`/jobs/${jobId}`);
    await jobState(reopened, 'FINISHED').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await reopened.getByTestId('job-run-status').getAttribute('data-run-status')).toBe('PARTIAL');
    // PL-2（3 章の 1・2）: 要点の結果の 1 行（点検の回の状態の札は、たたんだ詳しい内容の表）。
    expect(await reopened.getByTestId('job-run-status').textContent()).toBe(LOCAL_UI_JOB_SUMMARY_TEXT.finished.AUDIT_PARTIAL);
    // T44e（Task 44 の設計書 P2-7）: 終わり方と Run の理由を、表示のカタログの文で出し、次にできることも出す。
    const runEnd = reopened.getByTestId('job-run-end');
    await runEnd.waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await runEnd.getByTestId('job-run-execution-end').getAttribute('data-end-reason')).toBe('STOPPED_BY_SIGNAL');
    expect(await runEnd.textContent()).toContain(RUN_EXECUTION_END_REASON_CATALOG.STOPPED_BY_SIGNAL.label);
    expect(await runEnd.textContent()).toContain(RUN_EXECUTION_END_REASON_CATALOG.STOPPED_BY_SIGNAL.description);
    expect(await runEnd.textContent()).toContain(nextSteps.runExecutionEndReasons.STOPPED_BY_SIGNAL ?? '');
    expect(await runEnd.textContent()).toContain(nextSteps.runStatuses.PARTIAL ?? '');
    const interrupted = runEnd.locator('[data-testid="job-run-reason"][data-reason="RUN_INTERRUPTED"]');
    expect(await interrupted.textContent()).toContain(INCOMPLETE_REASON_DESCRIPTIONS.RUN_INTERRUPTED);
    expect(await interrupted.textContent()).toContain(nextSteps.runReasons.RUN_INTERRUPTED ?? '');
    await screenshot(reopened, '06-stopped');

    // 実行履歴と、一覧の「最後の Run」。
    const jobs = await openPage('/jobs');
    await jobs.locator(`tr[data-job-id="${jobId}"]`).waitFor();
    expect(await jobs.locator('tbody tr').count()).toBe(1);
    await screenshot(jobs, '07-jobs');
    const list = await openPage('/');
    const row = list.locator(`tr[data-profile-id="${STOP_PROFILE}"]`);
    expect(await row.getByTestId('last-run-state').textContent()).toBe(AUDIT_JOB_STATE_CATALOG.FINISHED.label);
    expect(await row.getByTestId('last-run-status').textContent()).toBe(RUN_STATUS_CATALOG.PARTIAL.label);
    await screenshot(list, '08-profiles');

    // PL-3（4 章の 4）: 前回の点検が途中で終わったので、開始の画面は始め方の選択を詳しい内容に出す（既定は続きから）。要点に一文。
    const again = await openPage(`/start/${STOP_PROFILE}`);
    expect(await again.getByTestId('start-resume-note').textContent()).toBe(text.start.resumeNote(LOCAL_UI_TEXT.advancedSettings.summary));
    expect(await again.locator('input[name="start-mode"]').count()).toBe(2);
    expect(await again.locator('input[name="start-mode"][value="resume"]').isChecked()).toBe(true);
    expect(await again.getByRole('radio', { name: text.start.resume }).count()).toBe(0);
    await expectAtMostOnePrimaryButton(again);
    expect(await axeViolationsOf(again)).toEqual([]);
    await screenshot(again, '08b-start-resume-choice');
  }, SCENARIO_TIMEOUT_MS);

  it('marks the job interrupted after the server is killed, leaves no process, and resumes the same Run from the screen', async () => {
    await createProfile(RESUME_PROFILE);
    const start = await openStartFromList(RESUME_PROFILE);
    const firstJobId = await startFromStartPage(start, 'FIRST');
    await waitForFirstPage(start);
    const firstRunId = await start.getByTestId('job-run-id').textContent();
    expect(firstRunId).toMatch(/^RUN-\d+$/u);
    const tree = await recordDescendants();
    expect(tree.length).toBeGreaterThan(0);
    await expectCleanPages();
    await start.close();
    records.splice(0);

    // 画面のサーバだけを強制終了する（子孫は止めない）。ワーカーは IPC が切れて自分で止まり、Chromium も残らない。
    await context?.close();
    process.kill(started().child.pid ?? 0);
    await new Promise<void>((resolveExit) => {
      if (started().child.exitCode !== null || started().child.signalCode !== null) {
        resolveExit();
        return;
      }
      started().child.once('exit', () => resolveExit());
    });
    expect(await waitUntilExited(tree, PROCESS_EXIT_LIMIT_MS)).toEqual([]);

    // 起動し直すと、そのジョブは「中断」（画面のサーバの再起動）。コンソールにも知らせる。
    await startServerOnRoot();
    expect(started().output()).toContain(LOCAL_UI_JOB_CONSOLE_TEXT.recoveredJobs(formatCount(1)));
    const interrupted = await openPage(`/jobs/${firstJobId}`);
    await jobState(interrupted, 'INTERRUPTED').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await interrupted.getByTestId('job-failure').getAttribute('data-reason')).toBe('SERVER_RESTARTED');
    expect(await interrupted.getByTestId('job-failure').textContent()).toBe(AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS.SERVER_RESTARTED.description);
    await screenshot(interrupted, '09-interrupted');

    // 「前回の続きから再開する」で、同じ Run の続きから再開する。
    const resume = await openStartFromList(RESUME_PROFILE);
    const secondJobId = await startFromStartPage(resume, 'RESUME');
    expect(secondJobId).not.toBe(firstJobId);
    await openAdvancedSettings(resume, 'job-details', UI_TIMEOUT_MS);
    await resume.getByTestId('job-run-id').filter({ hasText: /^RUN-/u }).waitFor({ timeout: AUDIT_TIMEOUT_MS });
    expect(await resume.getByTestId('job-run-id').textContent()).toBe(firstRunId);
    await recordDescendants();
    await waitForFinishedOnJobPage(resume, secondJobId);
    await screenshot(resume, '10-resumed');
    const runJson = JSON.parse(readFileSync(`${root?.root ?? ''}/${outputDirectoryOf(RESUME_PROFILE)}/${firstRunId ?? ''}/run.json`, 'utf8')) as {
      runId: string;
      executions: readonly unknown[];
    };
    expect(runJson.runId).toBe(firstRunId);
    expect(runJson.executions.length).toBeGreaterThanOrEqual(2);
  }, SCENARIO_TIMEOUT_MS);

});

/**
 * 開始の画面の「点検を始める」の Server Function の呼び出しが例外で終わったとき（共通の読み方 `settleServerFunction` の `REQUEST_FAILED`）。
 * - 失敗の 1 行（`start-request-failed`）を出し、ボタンをもう一度押せる。開始の画面に残り（ジョブの画面へ移らない）、開始の拒否の表示は出さない。ジョブは始めない。
 * - 失敗は、画面が送る要求をテストだけの操作（`page.route`）で止める・差し替えて起こす（400・403 は本物の画面のサーバの拒否）。
 * - 読まないパスを変えて押したときは、開始の前に認証の設定を保存する。その保存が例外で終わったときも同じ 1 行を出し、開始の要求は送らない。
 * 束: どの場面もジョブを始めず、管理データ（ジョブ、認証の設定）を変えない。この describe 用のプロファイルだけを作る。
 */
describe('local UI: a start request that ends with an error on the start screen', () => {
  /** 公開の点検だけを始めるプロファイル（主のボタンは `startAuditJobFn`）。 */
  const PUBLIC_FAILURE_PROFILE = 'start-request-failure';
  /** 手動のログインの、認証の設定のあるプロファイル（読まないパスの欄がある。主のボタンはまとめて実行）。 */
  const EXCLUDED_FAILURE_PROFILE = 'start-excluded-failure';
  const FIRST_REVISION = 1;
  /** 失敗の 1 行の印。 */
  const START_REQUEST_FAILED_TEST_ID = 'start-request-failed';

  const ids = (): ReadonlyMap<string, string> => readServerFunctionIds(BUILT_SERVER_ENTRY);
  const valueOf = async <T>(name: string, method: 'GET' | 'POST', data?: unknown): Promise<T> => {
    const result = await callServerFunction({ port: started().port, origin: started().origin, cookie, ids: ids() }, name, method, data);
    expect(result.response.status, `${name} ${result.response.body.slice(0, 200)}`).toBe(200);
    return result.value as T;
  };
  const jobCount = async (): Promise<number> => (await valueOf<readonly unknown[]>('listAuditJobsFn', 'GET')).length;

  /** 画面が送る、点検だけを始める要求か。 */
  const isAuditStartRequest = (url: URL): boolean => isServerFunctionUrlOf(ids(), 'startAuditJobFn', url);
  /** 画面が送る、始める要求か（点検だけ・まとめて実行のどちらも）。 */
  const isAnyStartRequest = (url: URL): boolean =>
    isAuditStartRequest(url) || isServerFunctionUrlOf(ids(), 'startStageChainFn', url);
  /** 画面が送る、読まないパスの保存の要求か。 */
  const isExcludedSaveRequest = (url: URL): boolean => isServerFunctionUrlOf(ids(), 'saveExcludedPathsFn', url);

  /** 開始の画面を開き、主のボタン（始めるものの種類を確かめる）を返す。 */
  const openStartPage = async (profileId: string, kind: 'AUDIT_ONLY' | 'STAGE_CHAIN'): Promise<{ page: Page; submit: Locator }> => {
    const page = await openPage(`/start/${profileId}`);
    const submit = page.getByTestId('start-submit');
    await submit.waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await submit.getAttribute('data-kind')).toBe(kind);
    return { page, submit };
  };

  /** 失敗の 1 行が出て、もう一度押せる。開始の画面に残り、開始の拒否の表示は出さない。 */
  const expectStartRequestFailed = async (page: Page, submit: Locator, profileId: string, name: string): Promise<void> => {
    await expectRequestFailedLine(page, START_REQUEST_FAILED_TEST_ID, UI_TIMEOUT_MS, name);
    await expect.poll(async () => submit.isDisabled(), { timeout: UI_TIMEOUT_MS }).toBe(false);
    expect(await submit.textContent(), name).toBe(text.start.submit);
    expect(new URL(page.url()).pathname, name).toBe(`/start/${profileId}`);
    // 開始の拒否（ジョブの管理が拒んだ理由）の表示ではない。
    expect(await page.getByText(text.start.rejectedHeading).count(), name).toBe(0);
    expect(await page.getByTestId('start-reason').count(), name).toBe(0);
  };

  beforeAll(async () => {
    if (root === undefined || site === undefined) {
      throw new Error('準備ができていない');
    }
    writeAuditTargetConfig(root.root, PUBLIC_FAILURE_PROFILE, site.origin, { minNavigationIntervalMs: SLOW_INTERVAL_MS, screenshots: false });
    await createProfile(PUBLIC_FAILURE_PROFILE);
    // 手動のログインのプロファイルと、その認証の設定（読まないパスは空）。テストの準備は、ほかの画面のテストと同じ形。
    expect(await valueOf('createProfileFn', 'POST', {
      profile: {
        schemaVersion: 'beaksight-profile/1',
        profileId: EXCLUDED_FAILURE_PROFILE,
        revision: FIRST_REVISION,
        targetConfigPath: writeAuthTargetConfig(root.root, EXCLUDED_FAILURE_PROFILE, site.origin, START_PATH, 1, SLOW_INTERVAL_MS),
        environment: 'TEST',
        mode: 'TEST_AUTH_PASSIVE',
        auth: 'MANUAL_SESSION',
        approvedTestOrigins: [site.origin],
        environmentEvidenceRef: 'start-excluded-failure-evidence',
      },
    })).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(root, {
      setup: {
        ...FORM_NAVIGATION_SETUP_ITEMS,
        profileId: EXCLUDED_FAILURE_PROFILE,
        profileRevision: FIRST_REVISION,
        loginStartUrl: `${site.origin}/excluded-login`,
        loginPostEndpoints: [{ origin: site.origin, path: '/excluded-session' }],
        successCondition: { pathPrefix: '/excluded-home', selector: null },
        sessionLostCondition: { pathPrefix: null },
        excludedPaths: [],
        auditPathPrefixes: ['/excluded-home'],
        maxLoginAttempts: 1,
        allowedIdpOrigins: [],
        automatedLogin: null,
      },
    })).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);

  it('shows the request error and starts nothing when the start call throws (communication, input check 400, cross-site 403)', async () => {
    const failures: readonly { readonly name: string; readonly fail: (route: Route) => Promise<void>; readonly status: number | null }[] = [
      // テストだけの操作: 要求を通信の誤りで終える。
      { name: 'communication', fail: abortRequest, status: null },
      // テストだけの操作: 本文を、入力の検証で拒まれる形（改訂が文字列）に差し替える（本物の画面のサーバが 400 を返す）。
      {
        name: 'input check',
        fail: continueWithInvalidInput({ profileId: PUBLIC_FAILURE_PROFILE, expectedRevision: String(FIRST_REVISION), startNew: true }),
        status: REQUEST_FAILURE_STATUS.BAD_REQUEST,
      },
      // テストだけの操作: 別のサイトからの要求に見せる（本物の画面のサーバが CSRF の確かめで 403 を返す）。
      { name: 'cross-site', fail: continueAsCrossSite, status: REQUEST_FAILURE_STATUS.FORBIDDEN },
    ];
    for (const { name, fail, status } of failures) {
      const jobsBefore = await jobCount();
      // 場面ごとに新しいページで開く。
      const { page, submit } = await openStartPage(PUBLIC_FAILURE_PROFILE, 'AUDIT_ONLY');
      await page.route(isAuditStartRequest, fail);
      const responded = status === null ? null : responseStatusOf(page, isAuditStartRequest, UI_TIMEOUT_MS);
      await submit.click();
      if (responded !== null) {
        expect(await responded, name).toBe(status);
      }
      await expectStartRequestFailed(page, submit, PUBLIC_FAILURE_PROFILE, name);
      await page.close();
      // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す。
      expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length, name).toBeGreaterThan(0);
      expect(await jobCount(), name).toBe(jobsBefore);
    }
  }, SCENARIO_TIMEOUT_MS);

  it('shows the request error and does not send the start when saving the changed excluded paths throws', async () => {
    type StoredView = { stored: { setup: { excludedPaths: readonly string[] } } | null };
    const jobsBefore = await jobCount();
    const { page, submit } = await openStartPage(EXCLUDED_FAILURE_PROFILE, 'STAGE_CHAIN');
    // 読まないパスの欄は、たたんだ詳しい内容の中。変えると、始める前に認証の設定を保存する。
    await openAdvancedSettings(page, 'start-advanced-settings', UI_TIMEOUT_MS);
    const field = page.getByTestId('start-excluded-paths');
    expect(await field.inputValue()).toBe('');
    await field.fill('/excluded-home/logout');
    let startRequests = 0;
    await page.route(isAnyStartRequest, async (route) => {
      startRequests += 1;
      await route.continue();
    });
    let saveRequests = 0;
    // テストだけの操作: 読まないパスの保存の要求を、通信の誤りで終える。
    await page.route(isExcludedSaveRequest, async (route) => {
      saveRequests += 1;
      await abortRequest(route);
    });
    await submit.click();
    await expectStartRequestFailed(page, submit, EXCLUDED_FAILURE_PROFILE, 'excluded paths save');
    expect(saveRequests).toBe(1);
    expect(startRequests).toBe(0);
    // 保存の拒否（保存の部品が拒んだ理由）の表示ではない。入れた値は欄に残る。
    expect(await page.getByTestId('start-excluded-paths-not-saved').count()).toBe(0);
    expect(await field.inputValue()).toBe('/excluded-home/logout');
    await page.close();
    expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
    expect(await jobCount()).toBe(jobsBefore);
    expect((await valueOf<StoredView>('getAuthSetupFn', 'GET', { profileId: EXCLUDED_FAILURE_PROFILE })).stored?.setup.excludedPaths).toEqual([]);
  }, SCENARIO_TIMEOUT_MS);

  // N06: 読まないパスの保存が通った後に開始の要求が届かなかったとき、読み込み直さずにもう一度押すと、自分が保存した読まないパスを「ほかの保存で変わった」と
  // 拒まずに、開始の要求を送る（保存してある読まないパスは、自分が保存した値のまま）。
  it('sends the start again without rejecting its own saved excluded paths when the start request failed after the save', async () => {
    type StoredView = { stored: { setup: Record<string, unknown> & { excludedPaths: readonly string[] } } | null };
    const retried = '/excluded-home/n06-retry';
    const jobsBefore = await jobCount();
    const { page, submit } = await openStartPage(EXCLUDED_FAILURE_PROFILE, 'STAGE_CHAIN');
    try {
      await openAdvancedSettings(page, 'start-advanced-settings', UI_TIMEOUT_MS);
      const field = page.getByTestId('start-excluded-paths');
      expect(await field.inputValue()).toBe('');
      await field.fill(retried);
      let startRequests = 0;
      // テストだけの操作: 開始の要求を、通信の誤りで終える（ジョブを作らない）。
      await page.route(isAnyStartRequest, async (route) => {
        startRequests += 1;
        await abortRequest(route);
      });
      await submit.click();
      await expectStartRequestFailed(page, submit, EXCLUDED_FAILURE_PROFILE, 'first start');
      expect(startRequests).toBe(1);
      expect((await valueOf<StoredView>('getAuthSetupFn', 'GET', { profileId: EXCLUDED_FAILURE_PROFILE })).stored?.setup.excludedPaths).toEqual([retried]);
      // 読み込み直さずに、もう一度押す。
      const notSaved = page.getByTestId('start-excluded-paths-not-saved');
      await submit.click();
      await expect.poll(async () => startRequests + await notSaved.count(), { timeout: UI_TIMEOUT_MS }).toBeGreaterThan(1);
      expect(await notSaved.count()).toBe(0);
      expect(startRequests).toBe(2);
      await expectStartRequestFailed(page, submit, EXCLUDED_FAILURE_PROFILE, 'second start');
      await page.close();
      expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
      expect(await jobCount()).toBe(jobsBefore);
      expect((await valueOf<StoredView>('getAuthSetupFn', 'GET', { profileId: EXCLUDED_FAILURE_PROFILE })).stored?.setup.excludedPaths).toEqual([retried]);
    } finally {
      // 後の場面のために、読まないパスを空に戻す（テストの準備と同じ保存の部品で）。
      const stored = (await valueOf<StoredView>('getAuthSetupFn', 'GET', { profileId: EXCLUDED_FAILURE_PROFILE })).stored;
      if (stored !== null && stored.setup.excludedPaths.length > 0) {
        expect(await saveAuthSetupRequestInStore(root, { setup: { ...stored.setup, excludedPaths: [] } })).toMatchObject({ ok: true });
      }
    }
  }, SCENARIO_TIMEOUT_MS);
});
