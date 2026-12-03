/**
 * 自動ログインの画面の操作の確かめ（Task 26 の設計書 4.1 の「起動のとき」、4.2、4.3、4.6、4.7。T26e）。ビルドした画面を一時の root の起動の部品で
 * 起動し、Playwright の headless の Chromium（`tests/helpers/chromium.ts` の既定）で、token の URL から開く。
 * - 資格情報の画面（プロファイルの詳細から）: 登録（キーボードだけ。パスワードの不一致の拒否）、変更（ユーザー名だけ、パスワードと停止の解除）、
 *   入れ直し（保存した Origin が認証の設定と違う）、削除（確かめのダイアログ）、ジョブが動いている間の拒否（`CREDENTIAL_IN_USE`）。
 * - 認証の設定の画面の自動ログインの欄（回数は 1 に固定の表示、条件の重なりの誤りを項目に出す）。
 * - ログインの確かめ（`LOGIN_CHECK`）: 始められない理由（`CREDENTIAL_MISSING`、`AUTO_LOGIN_HELD`、`AUTO_LOGIN_RATE_LIMITED` と次に始められる日時、
 *   `AUTH_STRATEGY_NOT_EXECUTABLE`）、止めた状態と解除（確かめのダイアログ）、成功と失敗の結果の表示（ジョブの種類、結果、送信、人がすること）。
 *   PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 2 章の判断 1、3 章の 1、6 章の最後）: ログインの確かめの画面は、止めた自動ログインを再開する入口として
 *   要点のパネル（なぜ止まったか、確かめること、主のボタン「確かめたので再開する」）＋詳しい内容 1 つの形にした。ログインだけを試すボタンはなくした（点検の
 *   最初の自動ログインで兼ねる）。ログインの確かめのジョブは、開始の Server Function（`startLoginCheckFn`）で始めて確かめる。始められない理由は、開始の
 *   画面の要点に出る。
 * - 監査の開始の画面の自動ログインの案内と上限の状態、環境の状態の画面の暗号化の状態。
 * - 手動のログインのプロファイルでは、資格情報の画面を出さず、直接の要求を拒む。CSRF（403）とスキーマに合わない入力（400）、その応答と画面のサーバの
 *   出力に目印の値がないことは、`server-guards.test.ts` の Server Function の表で確かめる。
 * - 値を出さない: 目印の値（ユーザー名とパスワード）が、ページの HTML（すべての画面）、Server Function の応答（成功と誤り）、画面のサーバの標準出力と
 *   標準エラー、管理データのファイルと WAL、資格情報のファイル（暗号文）のどこにもない。
 * - Windows でないときの拒否と、起動のときの一時のファイルの片付けは、速い組（ファイルの終わりの注）で確かめる。
 * - すべての画面で、CSP の違反と console の誤りが 0 件、外部への要求が 0 件。ワーカーと Chromium の process が残らない。
 * 資格情報は、本物の DPAPI（Windows だけ。一時の root の中の資格情報のフォルダ。資格情報マネージャーは使わない）で暗号化する。Windows でなければ、
 * その場面を理由を出して飛ばす。監査のワーカーは、一時の root の入口をテストだけの入口に替えて動かす（自動ログインの段は本番のまま。headless）。
 * fixture のサイトは 127.0.0.1 だけ。目印の値は実行ごとのランダムな値で、出力しない（比べるときは真偽だけを見る）。スクリーンショットは、環境変数
 * `T26E_SCREENSHOT_DIR` があれば、そこに保存する（値は写らない: 入力の欄は送った後に空にする）。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { Browser, BrowserContext, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {  AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
} from '../../../src/control/auth/auth-setup-contracts.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../../../tests/helpers/auth-setup-samples.js';
import {
  MAX_CREDENTIAL_VALUE_LENGTH,
  MIN_CREDENTIAL_VALUE_LENGTH,
  credentialFilePathFor,
  resolveCredentialDirectory,
} from '../../../src/control/credentials/credential-store.js';
import { CONTROL_DATA_DIRECTORY_NAME } from '../../../src/control/store/database-path.js';
import { AUTOMATED_LOGIN_RESULT_CATALOG, CREDENTIAL_ENVIRONMENT_CATALOG } from '../../../src/presentation/catalog.js';
import { formatCount, formatElapsedTime, formatInteger, formatTimes } from '../../../src/presentation/format.js';
import { AUTO_LOGIN_DAILY_MAX_ATTEMPTS, AUTO_LOGIN_DAILY_WINDOW_MS, AUTO_LOGIN_MIN_INTERVAL_MS } from '../../../src/control/job/auto-login-limits.js';
import {
  AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS,
  AUTH_SETUP_VALIDATION_ERROR_DESCRIPTIONS,
  CREDENTIAL_REQUEST_REJECTION_DESCRIPTIONS,
  LOCAL_UI_AUDIT_TEXT,
  LOCAL_UI_AUTH_TEXT,
  LOCAL_UI_CREDENTIAL_TEXT,
  LOCAL_UI_LOGIN_CHECK_TEXT,
  LOCAL_UI_NEXT_STEP_TEXT,
  LOCAL_UI_TEXT,
} from '../../../src/presentation/messages.js';
import {
  AUTOMATED_LOGIN_FIXTURE_CONDITIONS,
  AUTOMATED_LOGIN_FIXTURE_PATHS,
  AUTOMATED_LOGIN_FIXTURE_SELECTORS,
  startAutomatedLoginFixture,
  type AutomatedLoginFixture,
  type AutomatedLoginOutcome,
} from '../../../tests/helpers/automated-login-fixture.js';
import { launchHeadlessChromium } from '../../../tests/helpers/chromium.js';
import { nonReadRequestsOf } from '../../../tests/helpers/leak-places.js';
import { descendantsOf, listProcesses, waitUntilExited, type ProcessIdentity } from '../../../tests/helpers/process-tree.js';
import { openAdvancedSettings } from './helpers/advanced-settings.ts';
import { openAuthSetupAdvancedSettings } from './helpers/auth-setup-page.ts';
import { MANUAL_LOGIN_STAGE_RECORD, WORKER_RECORD_FILES, installTestAutomatedLoginWorkerEntry } from './helpers/auth-worker.ts';
import { profileStageOf } from './helpers/next-steps.ts';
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
import { callServerFunction, isServerFunctionUrlOf, readServerFunctionIds } from './helpers/server-functions.ts';
import {
  LOAD_FAILURE_PATTERN,
  REQUEST_FAILURE_STATUS,
  abortRequest,
  continueAsCrossSite,
  continueWithInvalidInput,
  expectRequestFailedLine,
  responseStatusOf,
} from './helpers/request-failure.ts';
import { waitForJobViaServerFunctions } from './helpers/server-function-job-wait.ts';
import { filesUnder, leakedPlaces } from './helpers/secret-markers.ts';
import { createProfileInStore, saveProfileAndAuthSetupInStore, saveAuthSetupRequestInStore } from './helpers/profile-store-setup.ts';
import { createUiPageKit } from './helpers/ui-page.ts';
import { axeViolationsOf, primaryButtonLabelsInMain } from './helpers/screen-shape.ts';

const IS_WINDOWS = process.platform === 'win32';
const SKIP_REASON = 'the credential screen saves with the real DPAPI, which exists only on Windows';

/** 画面の操作を待つ上限（ミリ秒）。 */
const UI_TIMEOUT_MS = 20_000;
/** ログインの確かめのジョブの終わりを待つ上限（ミリ秒。ワーカーの起動、Chromium、結果を待つ時間を含む）。 */
const JOB_TIMEOUT_MS = 150_000;
/** 1 つの場面の上限（ミリ秒）。 */
const SCENARIO_TIMEOUT_MS = 300_000;
/** process が消えるのを待つ上限（ミリ秒）。 */
const PROCESS_EXIT_LIMIT_MS = 60_000;
/** 状態を読み直す間隔（ミリ秒）。 */
const POLL_MS = 250;
/** フォーカスを Tab で動かす回数の上限。 */
const MAX_TAB_PRESSES = 80;
/** HTTP の状態。 */
const STATUS = Object.freeze({ OK: 200 });
const FIRST_REVISION = 1;

/** テストの値（匿名）。 */
const MAIN_PROFILE = 't26e-main';
const INVALID_PROFILE = 't26e-invalid';
const SLOW_PROFILE = 't26e-slow';
const MANUAL_PROFILE = 't26e-manual';
/** T26g-2: 取り消しで資格情報を消す（ジョブなし・ジョブあり）、自動ログインでなくなったプロファイルに残った資格情報を消す。 */
const RETIRE_PROFILE = 't26g2-retire';
const RETIRE_RUNNING_PROFILE = 't26g2-retire-running';
const LEFTOVER_PROFILE = 't26g2-leftover';
/** T26g-3: プロファイルの詳細の画面から、残った資格情報の画面へ移る。 */
const LEFTOVER_LINK_PROFILE = 't26g3-leftover-link';
/** 要求が届かない（通信の誤り、入力の検証の 400、CSRF の 403、画面のサーバが落ちた）ときの登録の画面（資格情報はずっとない）。 */
const REQUEST_FAILED_PROFILE = 't26e-request-failed';
/** 削除の要求が届かないときの画面（資格情報を保存してから使う）。 */
const REMOVE_REQUEST_FAILED_PROFILE = 't26e-remove-request-failed';

/** 実行ごとの目印（値を出力しない）。fixture の正しい資格情報と、誤りの値。 */
const RUN = randomUUID();
const USER_OK = `t26e-user-${RUN}`;
const PASS_OK = `t26e-pass-${RUN}`;
const PASS_WRONG = `t26e-wrong-${RUN}`;
const PASS_TYPO = `t26e-typo-${RUN}`;
const USER_OTHER = `t26e-other-${RUN}`;
const MARKERS = Object.freeze([USER_OK, PASS_OK, PASS_WRONG, PASS_TYPO, USER_OTHER]);
const leaks = (text: string): boolean => MARKERS.some((marker) => text.includes(marker));
/**
 * 要求が届かない場面で、登録の欄に入れる値（目印ではない匿名の値。届かなかった後も欄に残ることを確かめるので、目印の検査の外に置く）。
 * 長さは下限より長い。
 */
const UNSAVED_VALUES = Object.freeze({
  username: 't26e-unsaved-user',
  password: 't26e-unsaved-pass',
  passwordConfirmation: 't26e-unsaved-pass',
});

const credentialText = LOCAL_UI_CREDENTIAL_TEXT;
const checkText = LOCAL_UI_LOGIN_CHECK_TEXT;
const SCREENSHOT_DIRECTORY = process.env['T26E_SCREENSHOT_DIR'];

let root: TemporaryUiRoot | undefined;
let fixture: AutomatedLoginFixture | undefined;
let server: StartedServer | undefined;
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let cookie = '';
let ids: ReadonlyMap<string, string> = new Map();
let recordDirectory = '';
let slowPosts = 0;
/** 画面の HTML と、Server Function の応答の本文（最後に目印がないことを確かめる）。 */
const htmlSnapshots: string[] = [];
const responseBodies: string[] = [];
/** 監査の間に見つけた、画面のサーバの子孫（ワーカーと Chromium）。 */
const descendants: ProcessIdentity[] = [];

const started = (): StartedServer => {
  if (server === undefined) {
    throw new Error('サーバが起動していない');
  }
  return server;
};
const site = (): AutomatedLoginFixture => {
  if (fixture === undefined) {
    throw new Error('fixture のサイトが起動していない');
  }
  return fixture;
};
const rootOf = (): string => root?.root ?? '';

/** 記録つきのページ（CSP の違反、console の誤り、外部への要求）、Tab だけのフォーカスの移動、スクリーンショット（CCX-16 の共通の補助）。 */
const { openPage, tabTo, screenshot, expectCleanAndClosePages, takeConsoleErrors } = createUiPageKit({
  contextOf: () => context,
  originOf: () => started().origin,
  maxTabPresses: MAX_TAB_PRESSES,
  screenshotDirectory: SCREENSHOT_DIRECTORY,
  // Server Function の応答の本文を集め、開いたページの HTML を集める（最後に目印がないことを確かめる）。
  onPageCreated: (page) => {
    page.on('response', (response) => {
      if (response.url().includes('/_serverFn/')) {
        void response.text().then((body) => responseBodies.push(body), () => undefined);
      }
    });
  },
  afterOpen: (page) => snapshot(page),
});

/** 今のページの HTML を集める（最後に目印がないことを確かめる）。 */
const snapshot = async (page: Page): Promise<void> => {
  htmlSnapshots.push(await page.content());
};

/** キーボードだけで、欄に値を入れる（Tab で移り、打つ）。 */
const typeInto = async (page: Page, target: Locator, value: string): Promise<void> => {
  await tabTo(page, target);
  await page.keyboard.type(value);
};

/** 画面のサーバの子孫（ワーカーと Chromium）を記録する。 */
const recordDescendants = async (): Promise<void> => {
  descendants.push(...descendantsOf(started().child.pid ?? 0, await listProcesses()));
};

/** Server Function を呼ぶ（応答の本文を集める）。 */
const callFunction = async (name: string, method: 'GET' | 'POST', data?: unknown) => {
  const result = await callServerFunction({ port: started().port, origin: started().origin, cookie, ids }, name, method, data);
  responseBodies.push(result.response.body);
  return result;
};

const valueOf = async <T>(name: string, method: 'GET' | 'POST', data?: unknown): Promise<T> => {
  const result = await callFunction(name, method, data);
  expect(result.response.status, `${name} status`).toBe(STATUS.OK);
  return result.value as T;
};

/** 監査の対象の Origin を 2 つ（fixture の 2 つの名前）許すターゲット設定を書く。 */
const writeTargetConfig = (name: string): string => {
  const path = `config/targets/${name}.json`;
  mkdirSync(`${rootOf()}/config/targets`, { recursive: true });
  writeFileSync(`${rootOf()}/${path}`, `${JSON.stringify({
    target: { id: name },
    site: { startUrl: `${site().originA}${AUTOMATED_LOGIN_FIXTURE_PATHS.home}`, allowedOrigins: [site().originA, site().originB] },
    crawl: { minNavigationIntervalMs: 0, maxPages: 1 },
    viewports: { stressWidths: [] },
    audit: { performance: false, accessibility: false, interactions: false, screenshots: false },
    output: { directory: `t26e-output-${name}` },
  }, null, 2)}\n`, 'utf8');
  return path;
};

/** 認証つきの読み取りの監査のプロファイルの文書。 */
const profileDocument = (profileId: string, auth: 'AUTOMATED_LOGIN' | 'MANUAL_SESSION'): Record<string, unknown> => ({
  schemaVersion: 'beaksight-profile/1',
  profileId,
  revision: FIRST_REVISION,
  targetConfigPath: writeTargetConfig(profileId),
  environment: 'TEST',
  mode: 'TEST_AUTH_PASSIVE',
  auth,
  approvedTestOrigins: [site().originA, site().originB],
  environmentEvidenceRef: 't26e-evidence',
});

/** fixture のログインの画面の、自動ログインの認証の設定（`origin` は、ログインの画面と送信先の Origin）。 */
const automatedSetupOf = (profileId: string, outcome: AutomatedLoginOutcome, origin: string = site().originA): Record<string, unknown> => ({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId,
  profileRevision: FIRST_REVISION,
  loginStartUrl: `${origin}${new URL(site().formUrl('standard', outcome)).pathname}${new URL(site().formUrl('standard', outcome)).search}`,
  loginPostEndpoints: [{ origin, path: site().authPath(outcome) }],
  successCondition: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.success,
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/logout'],
  auditPathPrefixes: [AUTOMATED_LOGIN_FIXTURE_PATHS.home],
  maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
  allowedIdpOrigins: [],
  automatedLogin: {
    usernameSelector: AUTOMATED_LOGIN_FIXTURE_SELECTORS.username,
    passwordSelector: AUTOMATED_LOGIN_FIXTURE_SELECTORS.password,
    submitSelector: AUTOMATED_LOGIN_FIXTURE_SELECTORS.submit,
    failureConditions: {
      invalidCredentials: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.invalidCredentials,
      accountLocked: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.accountLocked,
      mfaRequired: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.mfaRequired,
      credentialExpired: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.credentialExpired,
    },
  },
});

interface JobDetail {
  readonly jobId: string;
  readonly jobKind: string;
  readonly active: boolean;
  readonly state: string;
  readonly autoLogin: { readonly result: string | null; readonly submitted: string | null } | null;
}

/** ジョブが終わるまで待つ。 */
const waitForJobEnd = async (jobId: string): Promise<JobDetail> => {
  await recordDescendants();
  // PRE42-CC 組 UI-K2（CC-112）: 読み直して待つのは補助 `waitForJobViaServerFunctions`（上限と間隔は前と同じ）。
  return waitForJobViaServerFunctions(
    (id) => valueOf<JobDetail | null>('getAuditJobFn', 'GET', { jobId: id }),
    jobId,
    (job) => !job.active,
    { limitMs: JOB_TIMEOUT_MS, stepMs: POLL_MS },
  );
};

/**
 * ログインの確かめのジョブ（`LOGIN_CHECK`）を始め、ジョブの画面を開く。ジョブの ID と画面を返す。PL-3（設計書 2 章の判断 1）: ログインの確かめの画面の
 * ログインだけを試すボタンはなくした（点検の最初の自動ログインで兼ねる）ので、ジョブは開始の Server Function で始める。
 */
const startLoginCheckJob = async (profileId: string): Promise<{ readonly jobId: string; readonly page: Page }> => {
  const startResult = await valueOf<{ ok: boolean; jobId: string }>('startLoginCheckFn', 'POST', { profileId, expectedRevision: FIRST_REVISION });
  expect(startResult.ok).toBe(true);
  return { jobId: startResult.jobId, page: await openPage(`/jobs/${startResult.jobId}`) };
};

/** ジョブの画面で、結果が出るまで待つ（画面は終わるまで読み直す）。 */
const waitForResultOnPage = async (page: Page, result: string): Promise<void> => {
  // PL-2（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・2）: 成功した自動ログインの結果は、たたんだ詳しい内容の中（失敗はふだんの画面）。
  await page.locator(`[data-testid="job-auto-login-result"][data-result="${result}"]`).waitFor({ state: 'attached', timeout: JOB_TIMEOUT_MS });
  await page.locator('[data-testid="job-state"]:not([data-state="STARTING"]):not([data-state="RUNNING"]):not([data-state="STOPPING"])')
    .waitFor({ timeout: JOB_TIMEOUT_MS });
  await snapshot(page);
};


/** 資格情報の画面の、欄（ラベルは完全一致）。 */
const field = (page: Page, label: string): Locator => page.getByLabel(label, { exact: true });

/** 資格情報の画面の、保存の拒否の理由。 */
const rejectionReason = (page: Page): Promise<string | null> => page.getByTestId('credential-rejection').getAttribute('data-reason');
/** PL-4（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）: ID とパスワードの画面の、閉じた詳しい内容（変える・削除）を開く。 */
const openCredentialDetails = (page: Page): Promise<void> => openAdvancedSettings(page, 'credential-advanced-settings', UI_TIMEOUT_MS);
/** PL-4（同 3 章の 2）: 最後の変更の種類と、ログインの Origin が合うか（画面には出さないので、画面の値の Server Function で読む）。 */
const credentialFactsOf = async (profileId: string): Promise<{ readonly kind: string | null; readonly originMatches: boolean | null }> => {
  const value = await valueOf<{ credential: { lastChangeKind: string } | null; originMatches: boolean | null }>('getCredentialPageFn', 'GET', { profileId });
  return { kind: value.credential?.lastChangeKind ?? null, originMatches: value.originMatches };
};

/** 画面が送る、`name` の Server Function の要求か（`page.route` の判定）。 */
const isFunctionRequestOf = (name: string) => (url: URL): boolean => isServerFunctionUrlOf(ids, name, url);

/** 登録の画面の 3 つの欄（ユーザー名、パスワード、パスワードの確かめ）。 */
const registerFieldsOf = (page: Page): readonly [Locator, Locator, Locator] =>
  [field(page, credentialText.username), field(page, credentialText.password), field(page, credentialText.passwordConfirmation)];

/** 要求が届かない場面: 資格情報のない登録の画面を開き、3 つの欄に目印でない値を入れる。 */
const openRegisterFormWithUnsavedValues = async (): Promise<Page> => {
  const page = await openPage(`/credentials/${REQUEST_FAILED_PROFILE}`);
  await page.getByTestId('credential-register-form').waitFor({ timeout: UI_TIMEOUT_MS });
  const [username, password, confirmation] = registerFieldsOf(page);
  await username.fill(UNSAVED_VALUES.username);
  await password.fill(UNSAVED_VALUES.password);
  await confirmation.fill(UNSAVED_VALUES.passwordConfirmation);
  return page;
};

/**
 * 登録の要求が届かなかった後: 失敗の 1 行が出て、登録のボタンをもう一度押せ、拒否の表示は出ず、保存はないまま、3 つの欄に入れた値が残る
 * （入れ直さなくてよい）。
 */
const expectRegisterRequestFailed = async (page: Page, name: string): Promise<void> => {
  await expectRequestFailedLine(page, 'credential-request-failed', UI_TIMEOUT_MS, name);
  await expect.poll(() => page.getByTestId('credential-register-submit').isEnabled(), { timeout: UI_TIMEOUT_MS, interval: POLL_MS }).toBe(true);
  expect(await page.getByTestId('credential-rejection').count(), name).toBe(0);
  expect(await page.getByTestId('credential-saved').getAttribute('data-saved'), name).toBe('no');
  const [username, password, confirmation] = registerFieldsOf(page);
  expect([await username.inputValue(), await password.inputValue(), await confirmation.inputValue()], name)
    .toEqual([UNSAVED_VALUES.username, UNSAVED_VALUES.password, UNSAVED_VALUES.passwordConfirmation]);
};

/** わざと起こした読み込みの誤りだけを、ページの console の誤りの記録から外す（ページを閉じた後。ほかの誤りは、各テストの後の確かめで誤りになる）。 */
const takeLoadFailures = async (page: Page, name: string): Promise<void> => {
  await page.close();
  expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length, name).toBeGreaterThan(0);
};

/** fixture に届いた、GET と HEAD 以外の要求（`<method> <path>`）。 */
const nonReadRequests = (): readonly string[] => nonReadRequestsOf(site().requests);

describe.skipIf(!IS_WINDOWS)(`T26e: the automated login screens${IS_WINDOWS ? '' : ` [skipped: ${SKIP_REASON}]`}`, () => {
  beforeAll(async () => {
    root = createTemporaryUiRoot('built');
    recordDirectory = `${root.root}/t26e-worker-records`;
    installTestAutomatedLoginWorkerEntry(root.root, recordDirectory);
    fixture = await startAutomatedLoginFixture({ username: USER_OK, password: PASS_OK, onSlowPost: () => { slowPosts += 1; } });
    ids = readServerFunctionIds(BUILT_SERVER_ENTRY);
    browser = await launchHeadlessChromium();
    server = await startLauncher(root, await findFreePort());
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(server.tokenUrl.href, { waitUntil: 'networkidle' });
    await page.close();
    const exchange = await rawRequest(server.port, `${server.tokenUrl.pathname}${server.tokenUrl.search}`);
    cookie = parseSetCookie(exchange.headers['set-cookie'])?.pair ?? '';
    for (const profileId of [MAIN_PROFILE, INVALID_PROFILE, SLOW_PROFILE, REQUEST_FAILED_PROFILE, REMOVE_REQUEST_FAILED_PROFILE]) {
      // MI-F1（設計書 4.7.1 の 2）: 自動ログインのプロファイルは、画面の作成の口では作れない（切り替えだけで入る）。テストの準備は、保存の部品で直接作る。
      expect(await createProfileInStore(rootOf(), profileDocument(profileId, 'AUTOMATED_LOGIN'))).toMatchObject({ ok: true });
    }
    expect(await valueOf('createProfileFn', 'POST', { profile: profileDocument(MANUAL_PROFILE, 'MANUAL_SESSION') })).toMatchObject({ ok: true });
    for (const [profileId, outcome] of [
      [INVALID_PROFILE, 'success'], [SLOW_PROFILE, 'slow'], [REQUEST_FAILED_PROFILE, 'success'], [REMOVE_REQUEST_FAILED_PROFILE, 'success'],
    ] as const) {
      expect(await saveAuthSetupRequestInStore(root, { setup: automatedSetupOf(profileId, outcome) })).toMatchObject({ ok: true });
    }
  }, SCENARIO_TIMEOUT_MS);

  afterEach(async () => {
    await expectCleanAndClosePages();
  });

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stopServer(server);
    expect(await waitUntilExited(descendants, PROCESS_EXIT_LIMIT_MS)).toEqual([]);
    await fixture?.close();
    root?.remove();
  }, SCENARIO_TIMEOUT_MS);

  it('shows the encryption state on the environment page, and no login check in the list (decision 1)', async () => {
    const environment = await openPage('/environment');
    const protection = environment.getByTestId('environment-credential-protection');
    expect(await protection.getAttribute('data-state')).toBe('AVAILABLE');
    expect(await protection.textContent()).toBe(CREDENTIAL_ENVIRONMENT_CATALOG.AVAILABLE.label);
    await screenshot(environment, '01-environment');
    // PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 2 章の判断 1、4 章の 7）: ログインの確かめは流れから外したので、一覧の行に入口を出さない（前は自動
    // ログインの行に「ログインを確かめる」があった）。行のボタンは「続ける」だけ。
    const list = await openPage('/');
    for (const profileId of [MAIN_PROFILE, INVALID_PROFILE, SLOW_PROFILE, MANUAL_PROFILE]) {
      const row = list.locator(`tr[data-profile-id="${profileId}"]`);
      await row.waitFor({ timeout: UI_TIMEOUT_MS });
      // PL-T: 前の「ログインを確かめる」の語は消した。今の入口の語（自動ログインの再開の画面）でも、一覧の行に出ないこと。
      expect(await row.getByRole('link', { name: LOCAL_UI_AUTH_TEXT.start.openLoginCheck }).count(), profileId).toBe(0);
      expect(await row.locator('a[href*="/login-check/"]').count(), profileId).toBe(0);
    }
  }, SCENARIO_TIMEOUT_MS);

  it('saves the automated login fields of the auth setup, shows the fixed number of attempts, and puts an ambiguity error on its field', async () => {
    const page = await openPage(`/auth-setup/${MAIN_PROFILE}`);
    // MI-3（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）: 認証の設定の画面の欄は、たたんだ「詳しい設定」の中。開いてから使う。
    await openAuthSetupAdvancedSettings(page, UI_TIMEOUT_MS);
    const setupText = LOCAL_UI_AUTH_TEXT.setup;
    expect(await page.getByTestId('auth-setup-automated').count()).toBe(1);
    expect(await page.locator('select[name="maxLoginAttempts"]').count()).toBe(0);
    expect(await page.getByTestId('auth-setup-max-login-attempts-fixed').textContent())
      .toBe(setupText.maxLoginAttemptsFixedText(formatTimes(AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS)));
    expect(await page.getByTestId('auth-setup-no-secret').textContent()).toBe(setupText.noSecretBodyAutomated);
    const setup = automatedSetupOf(MAIN_PROFILE, 'success');
    const names = setupText.failureConditionNames;
    // PL-S（設計書 `2026-10-26-beaksight-plain-ui-design.md` 10 章の PL-S の 8 (b)）: 入口の確かめの案がないときの既定の送り方は、送信先のない形（スクリプトの送信）に
    // なった。この場面はフォームの送信の自動ログインの欄を確かめるので、先にフォームの送信を選ぶ。
    expect(await page.locator('input[name="loginTransport"][value="SCRIPT_REQUEST"]').isChecked()).toBe(true);
    await page.locator('input[name="loginTransport"][value="FORM_NAVIGATION"]').check();
    await field(page, setupText.loginStartUrl).fill(String(setup['loginStartUrl']));
    await field(page, setupText.loginPostEndpoints).fill(`${site().originA}${site().authPath('success')}`);
    await field(page, setupText.successPathPrefix).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.success.pathPrefix);
    await field(page, setupText.successSelector).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.success.selector);
    await field(page, setupText.excludedPaths).fill('/logout');
    await field(page, setupText.usernameSelector).fill(AUTOMATED_LOGIN_FIXTURE_SELECTORS.username);
    await field(page, setupText.passwordSelector).fill(AUTOMATED_LOGIN_FIXTURE_SELECTORS.password);
    await field(page, setupText.submitSelector).fill(AUTOMATED_LOGIN_FIXTURE_SELECTORS.submit);
    await field(page, setupText.failurePathPrefixLabel(names.invalidCredentials)).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.invalidCredentials.pathPrefix);
    await field(page, setupText.failureSelectorLabel(names.invalidCredentials)).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.invalidCredentials.selector);
    // 成功の条件と同じパスで、セレクタがない（同時に当たりうる）。
    await field(page, setupText.failurePathPrefixLabel(names.accountLocked)).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.success.pathPrefix);
    await page.getByRole('button', { name: setupText.save }).click();
    await page.getByTestId('auth-setup-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
    const lockedPath = page.locator('input[name="accountLockedPathPrefix"]');
    expect(await lockedPath.getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('.field-error').filter({ hasText: AUTH_SETUP_VALIDATION_ERROR_DESCRIPTIONS.AUTH_SETUP_RESULT_CONDITION_AMBIGUOUS }).count())
      .toBeGreaterThan(0);
    await screenshot(page, '02-auth-setup-automated-error');
    await field(page, setupText.failurePathPrefixLabel(names.accountLocked)).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.accountLocked.pathPrefix);
    await field(page, setupText.failureSelectorLabel(names.accountLocked)).fill(AUTOMATED_LOGIN_FIXTURE_CONDITIONS.accountLocked.selector);
    // MI-F5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.7.1 の 6）: 送信先（フォームの送信先、自動ログインのセレクタ）を手で入れた最初の保存は
    // 拒む（入口の確かめの案がない、設定のない自動ログインのプロファイル。MI より前の形）。
    await page.getByRole('button', { name: setupText.save }).click();
    await page.locator('[data-testid="auth-setup-rejection"][data-reason="CREDENTIAL_DESTINATION_OBSERVED_ONLY"]').waitFor({ timeout: UI_TIMEOUT_MS });
    // テストの準備: 切り替えの後の形の設定を、保存の部品で直接保存する（失敗の条件は、上で直した値と同じ）。
    const observed = automatedSetupOf(MAIN_PROFILE, 'success');
    expect(await saveAuthSetupRequestInStore(root, {
      setup: {
        ...observed,
        automatedLogin: {
          ...(observed['automatedLogin'] as Record<string, unknown>),
          failureConditions: {
            invalidCredentials: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.invalidCredentials,
            accountLocked: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.accountLocked,
            mfaRequired: null,
            credentialExpired: null,
          },
        },
      },
    })).toMatchObject({ ok: true });
    // 送信先でない欄（ここでは何も変えない）の保存は受ける。認証の設定があるときは、送信先とセレクタは読むだけ。
    await page.reload();
    await openAuthSetupAdvancedSettings(page, UI_TIMEOUT_MS);
    // PL-4（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 3。前は読むだけの値で出していた）: 変えられない送信先とセレクタは出さない（値は下の保存の後の
    // 設定で確かめる）。
    expect(await page.getByTestId('auth-setup-destination-username-selector').count()).toBe(0);
    expect(await page.locator('input[name="usernameSelector"]').count()).toBe(0);
    await page.getByRole('button', { name: setupText.save }).click();
    await page.getByTestId('auth-setup-saved').waitFor({ timeout: UI_TIMEOUT_MS });
    await snapshot(page);
    // T43a（Task 43 の設計書 4.1）: 保存の後に、次の手順（自動ログインなら資格情報）と、プロファイルの「次にすること」へのリンクを出す。
    const nextLinks = page.getByTestId('next-step-links');
    expect(await nextLinks.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.after.actions.CREDENTIAL }).getAttribute('href'))
      .toBe(`/credentials/${MAIN_PROFILE}`);
    expect(await nextLinks.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.after.openOverview }).getAttribute('href'))
      .toBe(`/profiles/${MAIN_PROFILE}#next-steps`);
    const stored = await valueOf<{ stored: { setup: Record<string, unknown> } }>('getAuthSetupFn', 'GET', { profileId: MAIN_PROFILE });
    expect(stored.stored.setup).toMatchObject({
      maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
      automatedLogin: {
        usernameSelector: AUTOMATED_LOGIN_FIXTURE_SELECTORS.username,
        failureConditions: {
          invalidCredentials: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.invalidCredentials,
          accountLocked: AUTOMATED_LOGIN_FIXTURE_CONDITIONS.accountLocked,
          mfaRequired: null,
          credentialExpired: null,
        },
      },
    });
  }, SCENARIO_TIMEOUT_MS);

  it('shows the not-held summary on the login check screen, and CREDENTIAL_MISSING with the automated guidance on the start screen, without a start button', async () => {
    // PL-3（3 章の 1、6 章の最後）: 止めていないときの要点と、主のボタン「点検を始める」（開始の画面へ）。ログインだけを試すボタンはない。
    const check = await openPage(`/login-check/${MAIN_PROFILE}`);
    expect(await check.getByTestId('login-check-summary').getAttribute('data-state')).toBe('notHeld');
    expect(await check.getByTestId('login-check-not-held').textContent()).toBe(checkText.summary.notHeld);
    expect(await check.getByTestId('login-check-start').count()).toBe(0);
    expect(await primaryButtonLabelsInMain(check)).toEqual([LOCAL_UI_AUDIT_TEXT.start.submit]);
    expect(await check.getByTestId('login-check-open-start').getAttribute('href')).toBe(`/start/${MAIN_PROFILE}`);
    expect(await axeViolationsOf(check)).toEqual([]);
    await screenshot(check, '03-login-check-not-held');
    // 始められない理由（ID とパスワードがない）と直す道は、開始の画面の要点に出る。
    const start = await openPage(`/start/${MAIN_PROFILE}`);
    // OP-G（設計書 4.1.4 の E3）: 表示の設定の既定は、作業中のブラウザを画面に出す。案内の文は、それに合わせる。
    expect(await start.getByTestId('start-login-guidance').textContent()).toBe(LOCAL_UI_AUTH_TEXT.start.automatedGuidanceBrowserShown);
    expect(await start.getByTestId('start-auto-login-limit').getAttribute('data-state')).toBe('ready');
    expect(await start.getByTestId('start-reason').getAttribute('data-reason')).toBe('CREDENTIAL_MISSING');
    expect(await start.getByTestId('start-open-credentials').count()).toBe(1);
    expect(await start.getByRole('button', { name: LOCAL_UI_AUDIT_TEXT.start.submit }).count()).toBe(0);
    await screenshot(start, '04-start-automated');
  }, SCENARIO_TIMEOUT_MS);

  it('registers the credential with the keyboard only, after rejecting a mismatched password, and never shows the values', async () => {
    const profile = await openPage(`/profiles/${MAIN_PROFILE}`);
    // PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）: ID とパスワードがまだないので、サイトの画面の要点の主のボタンは「ID とパスワードの画面を
    // 開く」（前は資格情報の欄のリンク）。
    expect(await profileStageOf(profile, UI_TIMEOUT_MS)).toBe('CREDENTIAL_FIX');
    await tabTo(profile, profile.getByTestId('profile-summary').getByRole('link', { name: credentialText.profileDetail.open }));
    await profile.keyboard.press('Enter');
    await profile.waitForURL(new RegExp(`/credentials/${MAIN_PROFILE}$`, 'u'), { timeout: UI_TIMEOUT_MS });
    const page = profile;
    await page.getByTestId('credential-register-form').waitFor({ timeout: UI_TIMEOUT_MS });
    await snapshot(page);
    expect(await page.getByTestId('credential-test-account-only').textContent()).toBe(credentialText.testAccountOnlyBody);
    expect(await page.getByTestId('credential-saved').getAttribute('data-saved')).toBe('no');
    // PL-4（設計書 3 章の 2）: 暗号化の行は出さない（使えないときだけ、知らせを出す）。
    expect(await page.getByTestId('credential-protection').count()).toBe(0);
    expect(await page.getByTestId('credential-unavailable').count()).toBe(0);
    const username = field(page, credentialText.username);
    const password = field(page, credentialText.password);
    const confirmation = field(page, credentialText.passwordConfirmation);
    expect(await username.getAttribute('autocomplete')).toBe('off');
    expect(await username.getAttribute('spellcheck')).toBe('false');
    expect(await password.getAttribute('type')).toBe('password');
    expect(await password.getAttribute('autocomplete')).toBe('new-password');
    expect(await password.getAttribute('spellcheck')).toBe('false');
    expect(await confirmation.getAttribute('autocomplete')).toBe('new-password');
    await screenshot(page, '05-credentials-empty');

    await typeInto(page, username, USER_OK);
    await typeInto(page, password, PASS_OK);
    await typeInto(page, confirmation, PASS_TYPO);
    await page.keyboard.press('Enter');
    await page.getByTestId('credential-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await rejectionReason(page)).toBe('CREDENTIAL_CONFIRMATION_MISMATCH');
    expect(await page.getByTestId('credential-rejection').getAttribute('data-field')).toBe('password');
    // 送った後は、入力の値を空にする（HTML に値を残さない）。
    expect([await username.inputValue(), await password.inputValue(), await confirmation.inputValue()]).toEqual(['', '', '']);
    await snapshot(page);
    await screenshot(page, '06-credentials-mismatch');

    // T36c（Task 36 の設計者の判断 2）: 欄の説明に長さの下限があり、下限より短いパスワードは拒む（値は画面に残さない）。
    // T36R-fix（DEF-123。意図して直した期待）: 長さは単位のない整数の書式（`formatInteger`）で、「4 文字以上、256 文字まで。」の形（件数の単位を付けない）。
    const lengthHint = credentialText.valueLengthHint(formatInteger(MIN_CREDENTIAL_VALUE_LENGTH), formatInteger(MAX_CREDENTIAL_VALUE_LENGTH));
    expect(lengthHint).toBe(`${String(MIN_CREDENTIAL_VALUE_LENGTH)} 文字以上、${String(MAX_CREDENTIAL_VALUE_LENGTH)} 文字まで。`);
    expect(await page.textContent('body')).toContain(lengthHint);
    expect(await page.textContent('body')).not.toContain(
      credentialText.valueLengthHint(formatCount(MIN_CREDENTIAL_VALUE_LENGTH), formatCount(MAX_CREDENTIAL_VALUE_LENGTH)),
    );
    const shortPassword = 'p'.repeat(MIN_CREDENTIAL_VALUE_LENGTH - 1);
    await typeInto(page, username, USER_OK);
    await typeInto(page, password, shortPassword);
    await typeInto(page, confirmation, shortPassword);
    await page.keyboard.press('Enter');
    await page.getByTestId('credential-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await rejectionReason(page)).toBe('CREDENTIAL_VALUE_TOO_SHORT');
    expect(await page.getByTestId('credential-rejection').getAttribute('data-field')).toBe('password');
    expect([await username.inputValue(), await password.inputValue(), await confirmation.inputValue()]).toEqual(['', '', '']);

    await typeInto(page, username, USER_OK);
    await typeInto(page, password, PASS_OK);
    await typeInto(page, confirmation, PASS_OK);
    await page.keyboard.press('Enter');
    await page.getByTestId('credential-done').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await page.getByTestId('credential-done').getAttribute('data-notice')).toBe('registered');
    expect(await page.getByTestId('credential-saved').getAttribute('data-saved')).toBe('yes');
    // PL-4（設計書 3 章の 2）: 最後の変更の種類・ログインの Origin の一致は画面に出さない（記録は画面の値にある）。止めていないときは、停止の行を出さない。
    expect(await credentialFactsOf(MAIN_PROFILE)).toEqual({ kind: 'CREATED', originMatches: true });
    expect(await page.getByTestId('credential-hold').count()).toBe(0);
    // 止めていないときは、変更の画面に停止の解除の選択を出さない。
    expect(await page.locator('input[name="clearHold"]').count()).toBe(0);
    // T43a: 登録の後に、次の手順と「次にすること」へのリンク。PL-1（判断 1。前はログインの確かめ）: 次の手順は「点検を始める」（点検の最初の自動ログインが、
    // ログインの確かめを兼ねる）。ログインの確かめの画面への入口は出さない。
    // PL-4（設計書 3 章の 1・3。前は次の手順のリンクの区画と「次にすること」へのリンク）: 登録の後は、要点の主のボタン「点検を始める」だけ（行き先の重なりを出さない）。
    expect(await page.getByTestId('next-step-links').count()).toBe(0);
    expect(await primaryButtonLabelsInMain(page)).toEqual([LOCAL_UI_NEXT_STEP_TEXT.actions.AUDIT_START]);
    expect(await page.getByTestId('credential-summary').getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.actions.AUDIT_START }).getAttribute('href'))
      .toBe(`/start/${MAIN_PROFILE}`);
    expect(await page.locator(`main a[href="/login-check/${MAIN_PROFILE}"]`).count()).toBe(0);
    await snapshot(page);
    await screenshot(page, '07-credentials-registered');
  }, SCENARIO_TIMEOUT_MS);

  // 登録の要求が届かない（Server Function の呼び出しが例外で終わる）ときは、何も出さずにボタンだけ戻さず、失敗の 1 行を出し、入れた値を残す
  // （拒否の後に欄を空にする今の決まりは、上の登録の場面で確かめる）。わざと起こす誤りは、テストだけの操作（`page.route`）で起こす。
  it('shows the request failure on the register form and keeps the typed values when the request is aborted', async () => {
    const page = await openRegisterFormWithUnsavedValues();
    // テストだけの操作: 登録の要求を通信の誤りで終える。
    await page.route(isFunctionRequestOf('registerCredentialFn'), abortRequest);
    await page.getByTestId('credential-register-submit').click();
    await expectRegisterRequestFailed(page, 'communication');
    await screenshot(page, '07a-credentials-request-failed');
    await takeLoadFailures(page, 'communication');
    expect((await credentialFactsOf(REQUEST_FAILED_PROFILE)).kind).toBeNull();
  }, SCENARIO_TIMEOUT_MS);

  it('shows the request failure on the register form and keeps the typed values when the server rejects the input (400)', async () => {
    const page = await openRegisterFormWithUnsavedValues();
    const isRegisterRequest = isFunctionRequestOf('registerCredentialFn');
    // テストだけの操作: 送る本文を、スキーマに合わない値（ユーザー名が文字列でない）に差し替える。本物の画面のサーバが 400 を返す。
    await page.route(isRegisterRequest, continueWithInvalidInput({ profileId: REQUEST_FAILED_PROFILE, username: 1 }));
    const status = responseStatusOf(page, isRegisterRequest, UI_TIMEOUT_MS);
    await page.getByTestId('credential-register-submit').click();
    expect(await status).toBe(REQUEST_FAILURE_STATUS.BAD_REQUEST);
    await expectRegisterRequestFailed(page, 'input check');
    await takeLoadFailures(page, 'input check');
    expect((await credentialFactsOf(REQUEST_FAILED_PROFILE)).kind).toBeNull();
  }, SCENARIO_TIMEOUT_MS);

  it('shows the request failure on the register form and keeps the typed values when the server refuses a cross-site request (403)', async () => {
    const page = await openRegisterFormWithUnsavedValues();
    const isRegisterRequest = isFunctionRequestOf('registerCredentialFn');
    // テストだけの操作: 要求の header を、CSRF の確かめで拒まれる組（別のサイトから）に差し替える。本物の画面のサーバが 403 を返す。
    await page.route(isRegisterRequest, continueAsCrossSite);
    const status = responseStatusOf(page, isRegisterRequest, UI_TIMEOUT_MS);
    await page.getByTestId('credential-register-submit').click();
    expect(await status).toBe(REQUEST_FAILURE_STATUS.FORBIDDEN);
    await expectRegisterRequestFailed(page, 'cross-site');
    await takeLoadFailures(page, 'cross-site');
    expect((await credentialFactsOf(REQUEST_FAILED_PROFILE)).kind).toBeNull();
  }, SCENARIO_TIMEOUT_MS);

  it('checks the login (LOGIN_CHECK): the success result, the job kind, then AUTO_LOGIN_RATE_LIMITED with the next allowed time', async () => {
    // PL-1（判断 1。前は一覧の行の「ログインを確かめる」から開いた）: 一覧の行は「続ける」だけで、ログインの確かめの画面へは行かない。画面は、止めた自動ログインを
    // 解く入口として残るので、直接開く。
    const rows = await openPage('/');
    const row = rows.locator(`tr[data-profile-id="${MAIN_PROFILE}"]`);
    await row.waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await row.locator('a[href*="/login-check/"]').count()).toBe(0);
    const check = await openPage(`/login-check/${MAIN_PROFILE}`);
    await check.getByTestId('login-check-not-held').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await check.getByTestId('login-check-start').count()).toBe(0);
    await screenshot(check, '08-login-check-not-held');
    const postsBefore = nonReadRequests().length;
    const { jobId, page: list } = await startLoginCheckJob(MAIN_PROFILE);
    await waitForResultOnPage(list, 'SUCCEEDED');
    expect(await list.getByTestId('job-kind').getAttribute('data-kind')).toBe('LOGIN_CHECK');
    expect(await list.getByTestId('job-auto-login-submitted').getAttribute('data-submitted')).toBe('YES');
    expect(await list.getByTestId('job-auto-login-description').textContent()).toBe(AUTOMATED_LOGIN_RESULT_CATALOG.SUCCEEDED.description);
    expect(await list.getByTestId('job-artifacts-empty').count()).toBe(0);
    // T43a: ログインの確かめの成功の後に、次の手順（監査を始める）と「次にすること」へのリンク。
    const nextLinks = list.getByTestId('next-step-links');
    expect(await nextLinks.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.after.actions.AUDIT_START }).getAttribute('href'))
      .toBe(`/start/${MAIN_PROFILE}`);
    expect(await nextLinks.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.after.openOverview }).getAttribute('href'))
      .toBe(`/profiles/${MAIN_PROFILE}#next-steps`);
    await screenshot(list, '09-job-login-check-succeeded');
    expect(await waitForJobEnd(jobId)).toMatchObject({ jobKind: 'LOGIN_CHECK', autoLogin: { result: 'SUCCEEDED', submitted: 'YES' } });
    // 送ったのは、ログインの POST の 1 回だけ。
    expect(nonReadRequests().slice(postsBefore)).toEqual([`POST ${site().authPath('success')}`]);
    // PL-1（4 章の 7）: 自動ログインをしたばかりなので、サイトの画面は自動ログインの間隔の中。主のボタンを出さず、要点に始められる時刻を出す。
    const detail = await openPage(`/profiles/${MAIN_PROFILE}`);
    expect(await profileStageOf(detail, UI_TIMEOUT_MS)).toBe('AUTO_LOGIN_WAIT');
    expect(await detail.getByTestId('profile-summary').locator('[data-action]').count()).toBe(0);
    expect(await detail.getByTestId('profile-next-allowed-at').getAttribute('data-next-allowed-at')).not.toBe('');

    // PL-3: ログインの確かめの画面は止めていないので、要点は「止まっていません」。間隔の理由と次に始められる日時は、開始の画面の要点に出る（主のボタンは出さない）。
    const again = await openPage(`/login-check/${MAIN_PROFILE}`);
    expect(await again.getByTestId('login-check-summary').getAttribute('data-state')).toBe('notHeld');
    expect(await again.getByTestId('login-check-start').count()).toBe(0);
    await screenshot(again, '10-login-check-not-held-after-check');
    const start = await openPage(`/start/${MAIN_PROFILE}`);
    expect(await start.getByTestId('start-auto-login-limit').getAttribute('data-state')).toBe('waiting');
    expect(await start.getByTestId('start-reason').getAttribute('data-reason')).toBe('AUTO_LOGIN_RATE_LIMITED');
    expect(await start.getByTestId('start-next-allowed-at').count()).toBe(1);
    expect(await start.getByTestId('start-submit').count()).toBe(0);
    // 直接の開始の要求も、ジョブの管理が上限で拒み、次に始められる日時を返す。
    const rejected = await valueOf<{ ok: boolean; reason: string; nextAllowedAt: string }>(
      'startLoginCheckFn', 'POST', { profileId: MAIN_PROFILE, expectedRevision: FIRST_REVISION },
    );
    expect(rejected).toMatchObject({ ok: false, reason: 'AUTO_LOGIN_RATE_LIMITED' });
    expect(rejected.nextAllowedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
  }, SCENARIO_TIMEOUT_MS);

  it('shows a failed login check with what the person should do, holds the automated login, and clears the hold together with a change', async () => {
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: INVALID_PROFILE, username: USER_OK, password: PASS_WRONG, passwordConfirmation: PASS_WRONG,
    })).toMatchObject({ ok: true, credential: { lastChangeKind: 'CREATED' } });
    const { jobId, page: check } = await startLoginCheckJob(INVALID_PROFILE);
    await waitForResultOnPage(check, 'INVALID_CREDENTIALS');
    expect(await check.getByTestId('job-failure').getAttribute('data-reason')).toBe('INVALID_CREDENTIALS');
    expect(await check.getByText(AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS.INVALID_CREDENTIALS.action).count()).toBe(1);
    await screenshot(check, '11-job-login-check-invalid');
    expect(await waitForJobEnd(jobId)).toMatchObject({ autoLogin: { result: 'INVALID_CREDENTIALS', submitted: 'YES' } });

    const held = await openPage(`/login-check/${INVALID_PROFILE}`);
    expect(await held.getByTestId('login-check-hold').getAttribute('data-reason')).toBe('INVALID_CREDENTIALS');
    // PL-3（3 章の 1）: 要点に、なぜ止まったか（止めた理由）と確かめること（人がすること）、主のボタン「確かめたので再開する」1 つ。
    expect(await held.getByTestId('login-check-summary').getAttribute('data-state')).toBe('held');
    expect(await held.getByTestId('login-check-hold').textContent()).toContain(AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS.INVALID_CREDENTIALS.action);
    expect(await primaryButtonLabelsInMain(held)).toEqual([checkText.hold.clear]);
    expect(await held.getByTestId('login-check-start').count()).toBe(0);
    // 回数の決まり（PL-4 の「5分に 1回、1日 10回まで」の形の文。名前つきの定数から作る）は、詳しい内容の中。
    expect(await held.getByTestId('login-check-limit-note').textContent()).toBe(checkText.limitNote(
      formatElapsedTime(AUTO_LOGIN_MIN_INTERVAL_MS),
      formatElapsedTime(AUTO_LOGIN_DAILY_WINDOW_MS),
      formatTimes(AUTO_LOGIN_DAILY_MAX_ATTEMPTS),
    ));
    expect(await held.getByTestId('login-check-limit-note').isVisible()).toBe(false);
    expect(await axeViolationsOf(held)).toEqual([]);
    await screenshot(held, '12-login-check-held');
    // 開始の画面は、止めている理由と、再開の画面への入口（二次の見た目）を要点に出す。
    const heldStart = await openPage(`/start/${INVALID_PROFILE}`);
    expect(await heldStart.getByTestId('start-reason').getAttribute('data-reason')).toBe('AUTO_LOGIN_HELD');
    expect(await heldStart.getByTestId('start-open-login-check').getAttribute('href')).toBe(`/login-check/${INVALID_PROFILE}`);
    expect(await primaryButtonLabelsInMain(heldStart)).toEqual([]);

    const page = await openPage(`/credentials/${INVALID_PROFILE}`);
    expect(await page.getByTestId('credential-hold').getAttribute('data-held')).toBe('yes');
    // PL-4: 変える欄は、閉じた詳しい内容の中。
    await openCredentialDetails(page);
    await page.getByLabel(credentialText.change.changePassword).check();
    await field(page, credentialText.change.newPassword).fill(PASS_OK);
    await field(page, credentialText.change.newPasswordConfirmation).fill(PASS_OK);
    await page.getByLabel(credentialText.clearHold.label).check();
    await page.getByTestId('credential-change-submit').click();
    await page.getByTestId('credential-done').first().waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await page.getByTestId('credential-done').first().getAttribute('data-notice')).toBe('changedAndHoldCleared');
    expect(await page.getByText(credentialText.clearHold.done).count()).toBe(1);
    expect((await credentialFactsOf(INVALID_PROFILE)).kind).toBe('PASSWORD_CHANGED');
    expect(await page.getByTestId('credential-hold').count()).toBe(0);
    await snapshot(page);
    await screenshot(page, '13-credentials-changed-and-hold-cleared');
    const after = await openPage(`/login-check/${INVALID_PROFILE}`);
    expect(await after.getByTestId('login-check-hold').count()).toBe(0);
    // 解いても、自動ログインどうしの最小の間隔は守る（PL-3: 理由は開始の画面の要点に出る）。
    const afterStart = await openPage(`/start/${INVALID_PROFILE}`);
    expect(await afterStart.getByTestId('start-reason').getAttribute('data-reason')).toBe('AUTO_LOGIN_RATE_LIMITED');
  }, SCENARIO_TIMEOUT_MS);

  it('refuses to change or delete the credential while a job of the profile runs (CREDENTIAL_IN_USE), then clears the hold with the dialog', async () => {
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: SLOW_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toMatchObject({ ok: true });
    const startResult = await valueOf<{ ok: boolean; jobId: string }>('startLoginCheckFn', 'POST', {
      profileId: SLOW_PROFILE, expectedRevision: FIRST_REVISION,
    });
    expect(startResult.ok).toBe(true);
    await expect.poll(() => slowPosts, { timeout: JOB_TIMEOUT_MS, interval: POLL_MS }).toBeGreaterThan(0);
    await recordDescendants();

    const page = await openPage(`/credentials/${SLOW_PROFILE}`);
    expect(await page.getByTestId('credential-in-use').count()).toBe(1);
    // PL-4: 作業が動いている間は、要点の主のボタンを出さない。変える欄は、閉じた詳しい内容の中（送るとサーバが拒む）。
    expect(await primaryButtonLabelsInMain(page)).toEqual([]);
    await openCredentialDetails(page);
    await page.getByLabel(credentialText.change.changeUsername).check();
    await field(page, credentialText.change.newUsername).fill(USER_OTHER);
    await page.getByTestId('credential-change-submit').click();
    await page.getByTestId('credential-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await rejectionReason(page)).toBe('CREDENTIAL_IN_USE');
    expect(await page.getByText(CREDENTIAL_REQUEST_REJECTION_DESCRIPTIONS.CREDENTIAL_IN_USE.description).count()).toBe(1);
    await snapshot(page);
    await screenshot(page, '14-credentials-in-use');
    expect(await valueOf('removeCredentialFn', 'POST', { profileId: SLOW_PROFILE }))
      .toEqual({ ok: false, reason: 'CREDENTIAL_IN_USE', field: null });
    expect(await valueOf('getCredentialPageFn', 'GET', { profileId: SLOW_PROFILE })).toMatchObject({
      inUse: true,
      credential: { credentialRevision: 1, lastChangeKind: 'CREATED' },
    });

    expect(await valueOf('stopAuditJobFn', 'POST', { jobId: startResult.jobId, force: false })).toMatchObject({ ok: true });
    const ended = await waitForJobEnd(startResult.jobId);
    expect(ended.autoLogin?.submitted).toBe('YES');

    const check = await openPage(`/login-check/${SLOW_PROFILE}`);
    await check.getByTestId('login-check-hold').waitFor({ timeout: UI_TIMEOUT_MS });
    // 解く要求が届かないとき（テストだけの操作: 1 回だけ通信の誤りで終える）は、ダイアログを閉じて失敗の 1 行を出し、止めたまま、もう一度押せる。
    const isClearRequest = isFunctionRequestOf('clearAutoLoginHoldFn');
    await check.route(isClearRequest, abortRequest, { times: 1 });
    await check.getByTestId('login-check-clear-hold').click();
    const failedDialog = check.getByRole('dialog', { name: checkText.hold.dialogTitle });
    await failedDialog.waitFor({ timeout: UI_TIMEOUT_MS });
    await failedDialog.getByRole('button', { name: checkText.hold.confirm, exact: true }).click();
    await expectRequestFailedLine(check, 'login-check-clear-hold-request-failed', UI_TIMEOUT_MS, 'clear hold');
    await expect.poll(() => failedDialog.isVisible(), { timeout: UI_TIMEOUT_MS, interval: POLL_MS }).toBe(false);
    expect(await check.getByTestId('login-check-clear-hold').isDisabled()).toBe(false);
    expect(await check.getByTestId('login-check-hold-rejection').count()).toBe(0);
    expect(await check.getByTestId('login-check-hold').count()).toBe(1);
    await check.unroute(isClearRequest);
    // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す（ページは開いたまま、下の解く操作に使う）。
    let loadFailures = 0;
    await expect.poll(() => {
      loadFailures += takeConsoleErrors(check, LOAD_FAILURE_PATTERN).length;
      return loadFailures;
    }, { timeout: UI_TIMEOUT_MS, interval: POLL_MS }).toBeGreaterThan(0);
    await tabTo(check, check.getByTestId('login-check-clear-hold'));
    await check.keyboard.press('Enter');
    const dialog = check.getByRole('dialog', { name: checkText.hold.dialogTitle });
    await dialog.waitFor({ timeout: UI_TIMEOUT_MS });
    await screenshot(check, '15-login-check-clear-hold-dialog');
    // 開いたときは「やめる」にフォーカスがある。Tab で「再開する」へ移って押す。
    await check.keyboard.press('Tab');
    await check.keyboard.press('Enter');
    await check.getByTestId('login-check-hold-notice').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await check.getByTestId('login-check-hold-notice').getAttribute('data-notice')).toBe('cleared');
    await expect.poll(() => check.getByTestId('login-check-hold').count(), { timeout: UI_TIMEOUT_MS, interval: POLL_MS }).toBe(0);
    // PL-3: 解いた後の主のボタンは「点検を始める」（点検の最初の自動ログインが、ログインの確かめを兼ねる）。
    expect(await primaryButtonLabelsInMain(check)).toEqual([LOCAL_UI_AUDIT_TEXT.start.submit]);
    await snapshot(check);
    await screenshot(check, '16-login-check-hold-cleared');
  }, SCENARIO_TIMEOUT_MS);

  it('asks to replace both values when the login origin changed, replaces them, and deletes the credential after the dialog', async () => {
    // MI-F1（設計書 4.7.1 の 3）: 自動ログインのプロファイルのままでは、ログインの画面の URL（ログインの Origin）を変えられない（画面の保存は拒む）。手動の
    // ログインへ戻し（画面の編集の口）、切り替えと同じ形の、手動から自動へのまとめて保存（テストの準備。保存の部品）で、ログインの Origin を変える。
    expect(await saveAuthSetupRequestInStore(root, { setup: automatedSetupOf(MAIN_PROFILE, 'success', site().originB) }))
      .toMatchObject({ ok: false, reason: 'CREDENTIAL_DESTINATION_LOCKED' });
    const current = await valueOf<{ profile: Record<string, unknown> & { revision: number } }>('getProfileFn', 'GET', { profileId: MAIN_PROFILE });
    expect(await valueOf('updateProfileFn', 'POST', {
      profile: { ...current.profile, revision: current.profile.revision + 1, auth: 'MANUAL_SESSION' }, expectedRevision: current.profile.revision,
    })).toMatchObject({ ok: true });
    const back = current.profile.revision + 2;
    expect(await saveProfileAndAuthSetupInStore(rootOf(), { ...current.profile, revision: back }, back - 1, {
      ...automatedSetupOf(MAIN_PROFILE, 'success', site().originB), profileRevision: back,
    })).toMatchObject({ ok: true });
    // T43a: 資格情報のログインの Origin が今の認証の設定と違う（開始の確かめの `CREDENTIAL_STALE`）ので、サイトの画面の段は ID とパスワードを入れ直す（PL-1）。
    const detail = await openPage(`/profiles/${MAIN_PROFILE}`);
    expect(await profileStageOf(detail, UI_TIMEOUT_MS)).toBe('CREDENTIAL_FIX');
    expect(await detail.getByTestId('profile-stage-reason').getAttribute('data-reason')).toBe('CREDENTIAL_STALE');
    const page = await openPage(`/credentials/${MAIN_PROFILE}`);
    // PL-4（設計書 3 章の 2）: 一致の行は出さない（入れ直しの文と欄だけ）。
    expect((await credentialFactsOf(MAIN_PROFILE)).originMatches).toBe(false);
    expect(await page.getByTestId('credential-replace-needed').count()).toBe(1);
    expect(await page.getByTestId('credential-change-form').count()).toBe(0);
    await screenshot(page, '17-credentials-replace-needed');
    await field(page, credentialText.username).fill(USER_OK);
    await field(page, credentialText.password).fill(PASS_OK);
    await field(page, credentialText.passwordConfirmation).fill(PASS_OK);
    await page.getByTestId('credential-replace-submit').click();
    await page.getByTestId('credential-done').first().waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await page.getByTestId('credential-done').first().getAttribute('data-notice')).toBe('replaced');
    expect(await credentialFactsOf(MAIN_PROFILE)).toEqual({ kind: 'BOTH_CHANGED', originMatches: true });
    await snapshot(page);

    // PL-4: 削除は、閉じた詳しい内容の中。
    await openCredentialDetails(page);
    await tabTo(page, page.getByTestId('credential-remove'));
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: credentialText.remove.title }).waitFor({ timeout: UI_TIMEOUT_MS });
    await screenshot(page, '18-credentials-remove-dialog');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.locator('[data-testid="credential-done"][data-notice="removed"]').waitFor({ timeout: UI_TIMEOUT_MS });
    // DEF-071: 知らせが先に出て、画面の値の読み直しが後になることがある。保存の有無が「なし」になるまで待ってから確かめる（期待は同じ）。
    await page.locator('[data-testid="credential-saved"][data-saved="no"]').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await page.getByTestId('credential-saved').getAttribute('data-saved')).toBe('no');
    await snapshot(page);
    await screenshot(page, '19-credentials-removed');
    // PL-3: 始められない理由は、開始の画面の要点に出る（ログインの確かめの画面には出さない）。
    const start = await openPage(`/start/${MAIN_PROFILE}`);
    expect(await start.getByTestId('start-reason').getAttribute('data-reason')).toBe('CREDENTIAL_MISSING');
  }, SCENARIO_TIMEOUT_MS);

  // 削除の確かめのダイアログで「削除する」を押した後に要求が届かないときは、ダイアログを閉じて失敗の 1 行を出し、もう一度押せる（資格情報は残る）。
  it('closes the remove dialog and shows the request failure when the remove request is aborted, keeping the credential', async () => {
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: REMOVE_REQUEST_FAILED_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toMatchObject({ ok: true });
    const page = await openPage(`/credentials/${REMOVE_REQUEST_FAILED_PROFILE}`);
    expect(await page.getByTestId('credential-saved').getAttribute('data-saved')).toBe('yes');
    await openCredentialDetails(page);
    // テストだけの操作: 削除の要求を通信の誤りで終える。
    await page.route(isFunctionRequestOf('removeCredentialFn'), abortRequest);
    const removeButton = page.getByTestId('credential-remove');
    await removeButton.click();
    const dialog = page.getByRole('dialog', { name: credentialText.remove.title });
    await dialog.waitFor({ timeout: UI_TIMEOUT_MS });
    await dialog.getByRole('button', { name: credentialText.remove.confirm, exact: true }).click();
    await expectRequestFailedLine(page, 'credential-remove-request-failed', UI_TIMEOUT_MS, 'remove');
    await expect.poll(() => dialog.isVisible(), { timeout: UI_TIMEOUT_MS, interval: POLL_MS }).toBe(false);
    expect(await removeButton.isDisabled()).toBe(false);
    expect(await page.getByTestId('credential-rejection').count()).toBe(0);
    expect(await page.locator('[data-testid="credential-done"][data-notice="removed"]').count()).toBe(0);
    expect(await page.getByTestId('credential-saved').getAttribute('data-saved')).toBe('yes');
    await screenshot(page, '19a-credentials-remove-request-failed');
    await takeLoadFailures(page, 'remove');
    expect((await credentialFactsOf(REMOVE_REQUEST_FAILED_PROFILE)).kind).toBe('CREATED');
  }, SCENARIO_TIMEOUT_MS);

  // MI-C2 項目 19（MI-1 の発見事項 1 と同じ形）: ルータは根の生の search も子へ渡すので、閉じた一覧にない値では知らせの枠を出さない（認証の設定の画面の
  // `saved`、資格情報の画面の `done`、ログインの確かめの画面の `hold`）。一覧の値なら出す。
  it('shows no notice for a search value outside the closed list on the auth setup, credential and login check screens', async () => {
    for (const [path, testId, known] of [
      [`/auth-setup/${MAIN_PROFILE}`, 'auth-setup-saved', 'saved=saved'],
      [`/credentials/${MAIN_PROFILE}`, 'credential-done', 'done=registered'],
      [`/login-check/${MAIN_PROFILE}`, 'login-check-hold-notice', 'hold=notHeld'],
    ] as const) {
      const [name] = known.split('=');
      const unknown = await openPage(`${path}?${name}=foo`);
      await unknown.locator('h1.page-title').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await unknown.getByTestId(testId).count(), path).toBe(0);
      const shown = await openPage(`${path}?${known}`);
      await shown.getByTestId(testId).first().waitFor({ timeout: UI_TIMEOUT_MS });
    }
  }, SCENARIO_TIMEOUT_MS);

  it('does not show the credential screen for a manual login profile, and rejects its direct requests', async () => {
    const page = await openPage(`/credentials/${MANUAL_PROFILE}`);
    expect(await page.getByTestId('credential-not-eligible').count()).toBe(1);
    // PL-4（作業記録 UX-1 の画面 C の S4）: ログインの設定のない手でログインするサイトは、先に手でログインする点検へ（主のボタン「点検を始める」）。
    expect(await page.getByTestId('credential-not-eligible').getAttribute('data-kind')).toBe('MANUAL');
    expect(await primaryButtonLabelsInMain(page)).toEqual([LOCAL_UI_NEXT_STEP_TEXT.actions.AUDIT_START]);
    expect(await page.locator('input[type="password"]').count()).toBe(0);
    expect(await page.locator('form').count()).toBe(0);
    const detail = await openPage(`/profiles/${MANUAL_PROFILE}`);
    await detail.getByTestId('profile-summary').waitFor({ timeout: UI_TIMEOUT_MS });
    // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D5。前は、手でログインするサイトには入口を出さなかった）: ID とパスワードの画面は、
    // 詳しい内容の中の直す道としてだけ出す（要点には出さない）。
    expect(await detail.getByTestId('profile-summary').locator('[data-action="CREDENTIAL"]').count()).toBe(0);
    expect(await detail.getByTestId('profile-edit-advanced-settings').locator('[data-action="CREDENTIAL"]').count()).toBe(1);
    const rejected = { ok: false, reason: 'CREDENTIAL_NOT_ELIGIBLE', field: null };
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: MANUAL_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toEqual(rejected);
    // T26g-2 round 1: 削除は資格で拒まない。ファイルがなければ `CREDENTIAL_MISSING`（残ったファイルを消す場面は下の T26g-2 の検査）。
    expect(await valueOf('removeCredentialFn', 'POST', { profileId: MANUAL_PROFILE }))
      .toEqual({ ok: false, reason: 'CREDENTIAL_MISSING', field: null });
    expect(await valueOf('clearAutoLoginHoldFn', 'POST', { profileId: MANUAL_PROFILE })).toEqual(rejected);
    // PL-3: 自動ログインを使わないサイトでは、ログインの確かめの画面ですることはない（主のボタンも出さない）。
    const check = await openPage(`/login-check/${MANUAL_PROFILE}`);
    expect(await check.getByTestId('login-check-summary').getAttribute('data-state')).toBe('notAutomated');
    expect(await check.getByTestId('login-check-not-automated').textContent()).toBe(checkText.summary.notAutomated);
    expect(await check.getByTestId('login-check-start').count()).toBe(0);
    expect(await primaryButtonLabelsInMain(check)).toEqual([]);
    expect(await valueOf('startLoginCheckFn', 'POST', { profileId: MANUAL_PROFILE, expectedRevision: FIRST_REVISION }))
      .toMatchObject({ ok: false, reason: 'AUTH_STRATEGY_NOT_EXECUTABLE' });
  }, SCENARIO_TIMEOUT_MS);

  // T26g-2（T26R の I1）: プロファイルの取り消しで、保存した資格情報を消す。ジョブが動いていて消せないときは、取り消しは成功のまま、
  // 資格情報の画面から消すよう案内する。
  it('T26g-2: retiring removes the saved credential, and keeps the retirement with a guidance when a running job prevents the removal', async () => {
    const credentialPath = (profileId: string): string => credentialFilePathFor(resolveCredentialDirectory(rootOf()), profileId);
    const retireWithKeyboard = async (page: Page): Promise<void> => {
      // PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1、4 章の 1）: 取り消しは、サイトの画面の詳しい内容の中（キーボードで見出しを開く）。
      await tabTo(page, page.getByTestId('profile-edit-advanced-settings').locator('summary'));
      await page.keyboard.press('Enter');
      await tabTo(page, page.getByRole('button', { name: LOCAL_UI_TEXT.retireDialog.open }));
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: LOCAL_UI_TEXT.retireDialog.title });
      await dialog.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await dialog.textContent()).toContain(LOCAL_UI_TEXT.retireDialog.body);
      await tabTo(page, dialog.getByRole('button', { name: LOCAL_UI_TEXT.retireDialog.confirm }));
      await page.keyboard.press('Enter');
      await page.getByText(LOCAL_UI_TEXT.retireDialog.done).waitFor({ timeout: UI_TIMEOUT_MS });
      await snapshot(page);
    };
    for (const [profileId, outcome] of [[RETIRE_PROFILE, 'success'], [RETIRE_RUNNING_PROFILE, 'slow']] as const) {
      // MI-F1（設計書 4.7.1 の 2）: 自動ログインのプロファイルは、画面の作成の口では作れない（切り替えだけで入る）。テストの準備は、保存の部品で直接作る。
      expect(await createProfileInStore(rootOf(), profileDocument(profileId, 'AUTOMATED_LOGIN'))).toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(root, { setup: automatedSetupOf(profileId, outcome) })).toMatchObject({ ok: true });
      expect(await valueOf('registerCredentialFn', 'POST', {
        profileId, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
      })).toMatchObject({ ok: true });
      expect(existsSync(credentialPath(profileId))).toBe(true);
    }

    // ジョブがなければ、取り消しと一緒に消える（案内は出ない）。
    const page = await openPage(`/profiles/${RETIRE_PROFILE}`);
    await retireWithKeyboard(page);
    expect(await page.getByTestId('profile-credential-not-removed').count()).toBe(0);
    expect(existsSync(credentialPath(RETIRE_PROFILE))).toBe(false);
    expect(await valueOf('getCredentialPageFn', 'GET', { profileId: RETIRE_PROFILE })).toMatchObject({ credential: null });

    // ジョブが動いている間は消せない。取り消しは成功のまま、資格情報の画面から消すよう案内する。
    const postsBefore = slowPosts;
    const startResult = await valueOf<{ ok: boolean; jobId: string }>('startLoginCheckFn', 'POST', {
      profileId: RETIRE_RUNNING_PROFILE, expectedRevision: FIRST_REVISION,
    });
    expect(startResult.ok).toBe(true);
    await expect.poll(() => slowPosts, { timeout: JOB_TIMEOUT_MS, interval: POLL_MS }).toBeGreaterThan(postsBefore);
    await recordDescendants();
    const running = await openPage(`/profiles/${RETIRE_RUNNING_PROFILE}`);
    await retireWithKeyboard(running);
    await running.getByTestId('profile-credential-not-removed').waitFor({ timeout: UI_TIMEOUT_MS });
    expect(await running.getByTestId('profile-credential-not-removed').textContent()).toBe(LOCAL_UI_TEXT.retireDialog.credentialNotRemoved);
    expect(await valueOf('getProfileFn', 'GET', { profileId: RETIRE_RUNNING_PROFILE })).toMatchObject({ status: 'RETIRED' });
    expect(existsSync(credentialPath(RETIRE_RUNNING_PROFILE))).toBe(true);
    await screenshot(running, '22-retired-credential-not-removed');
    expect(await valueOf('stopAuditJobFn', 'POST', { jobId: startResult.jobId, force: false })).toMatchObject({ ok: true });
    await waitForJobEnd(startResult.jobId);

    // 案内の先の資格情報の画面から消せる。
    await running.getByRole('link', { name: credentialText.profileDetail.open }).first().click();
    await running.waitForURL(new RegExp(`/credentials/${RETIRE_RUNNING_PROFILE}`, 'u'), { timeout: UI_TIMEOUT_MS });
    await tabTo(running, running.getByTestId('credential-remove'));
    await running.keyboard.press('Enter');
    await running.getByRole('dialog', { name: credentialText.remove.title }).waitFor({ timeout: UI_TIMEOUT_MS });
    await running.keyboard.press('Tab');
    await running.keyboard.press('Enter');
    await running.locator('[data-testid="credential-done"][data-notice="removed"]').waitFor({ timeout: UI_TIMEOUT_MS });
    await snapshot(running);
    expect(existsSync(credentialPath(RETIRE_RUNNING_PROFILE))).toBe(false);
  }, SCENARIO_TIMEOUT_MS);

  // T26g-2 round 1（設計者の判断 (3)）: 自動ログインでなくなったプロファイルに残った資格情報は、資格情報の画面で削除の操作だけを出し、消せる。
  it('T26g-2: shows only the removal for a credential left on a profile that is no longer an automated login profile, and removes it', async () => {
    const credentialPath = credentialFilePathFor(resolveCredentialDirectory(rootOf()), LEFTOVER_PROFILE);
    // MI-F1（設計書 4.7.1 の 2）: 自動ログインのプロファイルは、画面の作成の口では作れない（切り替えだけで入る）。テストの準備は、保存の部品で直接作る。
    expect(await createProfileInStore(rootOf(), profileDocument(LEFTOVER_PROFILE, 'AUTOMATED_LOGIN'))).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(root, { setup: automatedSetupOf(LEFTOVER_PROFILE, 'success') })).toMatchObject({ ok: true });
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: LEFTOVER_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toMatchObject({ ok: true });
    expect(await valueOf('updateProfileFn', 'POST', {
      profile: { ...profileDocument(LEFTOVER_PROFILE, 'MANUAL_SESSION'), revision: FIRST_REVISION + 1 },
      expectedRevision: FIRST_REVISION,
    })).toMatchObject({ ok: true });
    expect(existsSync(credentialPath)).toBe(true);

    const page = await openPage(`/credentials/${LEFTOVER_PROFILE}`);
    // PL-4: 残ったファイルがあるときは、削除だけ（前は「使いません」の文も出していた）。
    expect(await page.getByTestId('credential-not-eligible').count()).toBe(0);
    expect(await page.getByTestId('credential-leftover').textContent()).toBe(credentialText.leftoverNotEligible);
    expect(await page.getByTestId('credential-remove').count()).toBe(1);
    expect(await page.locator('input[type="password"]').count()).toBe(0);
    expect(await page.locator('form').count()).toBe(0);
    await screenshot(page, '23-credentials-leftover');
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: LEFTOVER_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toEqual({ ok: false, reason: 'CREDENTIAL_NOT_ELIGIBLE', field: null });

    await tabTo(page, page.getByTestId('credential-remove'));
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: credentialText.remove.title }).waitFor({ timeout: UI_TIMEOUT_MS });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.locator('[data-testid="credential-done"][data-notice="removed"]').waitFor({ timeout: UI_TIMEOUT_MS });
    // DEF-071 と同じ揺らぎを避ける: 残った資格情報の知らせが消えるまで待ってから確かめる（期待は同じ）。
    await page.getByTestId('credential-leftover').waitFor({ state: 'detached', timeout: UI_TIMEOUT_MS });
    expect(await page.getByTestId('credential-leftover').count()).toBe(0);
    expect(await page.getByTestId('credential-remove').count()).toBe(0);
    await snapshot(page);
    expect(existsSync(credentialPath)).toBe(false);
  }, SCENARIO_TIMEOUT_MS);

  // T26g-3（T26g-2 の発見 2）: 認証の方式が自動ログインでなくても、資格情報のファイルが残っていれば、プロファイルの詳細の画面に資格情報の画面への
  // リンクを出す（判定はサーバ）。残っていなければ出さない。
  it('T26g-3: links the profile detail to the credential screen when a credential is left on a profile that is not an automated login profile', async () => {
    const plain = await openPage(`/profiles/${MANUAL_PROFILE}`);
    expect(await plain.getByTestId('profile-credential-leftover').count()).toBe(0);

    // MI-F1（設計書 4.7.1 の 2）: 自動ログインのプロファイルは、画面の作成の口では作れない（切り替えだけで入る）。テストの準備は、保存の部品で直接作る。
    expect(await createProfileInStore(rootOf(), profileDocument(LEFTOVER_LINK_PROFILE, 'AUTOMATED_LOGIN'))).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(root, { setup: automatedSetupOf(LEFTOVER_LINK_PROFILE, 'success') })).toMatchObject({ ok: true });
    expect(await valueOf('registerCredentialFn', 'POST', {
      profileId: LEFTOVER_LINK_PROFILE, username: USER_OK, password: PASS_OK, passwordConfirmation: PASS_OK,
    })).toMatchObject({ ok: true });
    expect(await valueOf('updateProfileFn', 'POST', {
      profile: { ...profileDocument(LEFTOVER_LINK_PROFILE, 'MANUAL_SESSION'), revision: FIRST_REVISION + 1 },
      expectedRevision: FIRST_REVISION,
    })).toMatchObject({ ok: true });

    const page = await openPage(`/profiles/${LEFTOVER_LINK_PROFILE}`);
    await page.getByTestId('profile-summary').waitFor({ timeout: UI_TIMEOUT_MS });
    // OP-1（D5）: 手でログインするサイトの ID とパスワードの画面の入口は、詳しい内容の中だけ（要点には出さない）。
    expect(await page.getByTestId('profile-summary').locator('[data-action="CREDENTIAL"]').count()).toBe(0);
    expect(await page.getByTestId('profile-edit-advanced-settings').locator('[data-action="CREDENTIAL"]').count()).toBe(1);
    expect(await page.getByTestId('profile-credential-leftover').textContent()).toContain(credentialText.profileDetail.leftover);
    await screenshot(page, '24-profile-credential-leftover');
    await tabTo(page, page.getByTestId('profile-credential-leftover').getByRole('link', { name: credentialText.profileDetail.open }));
    await page.keyboard.press('Enter');
    await page.waitForURL(new RegExp(`/credentials/${LEFTOVER_LINK_PROFILE}$`, 'u'), { timeout: UI_TIMEOUT_MS });
    await page.getByTestId('credential-leftover').waitFor({ timeout: UI_TIMEOUT_MS });
    await snapshot(page);
  }, SCENARIO_TIMEOUT_MS);

  it('never shows the values: the pages, the responses, the server output, the control data and the credential files', () => {
    expect(htmlSnapshots.length).toBeGreaterThan(10);
    expect(responseBodies.length).toBeGreaterThan(10);
    expect(htmlSnapshots.filter(leaks).length).toBe(0);
    expect(responseBodies.filter(leaks).length).toBe(0);
    expect(leaks(started().output())).toBe(false);
    // フォルダの下のすべてのファイル（ZIP の中を含む）を、UTF-8 と UTF-16LE で探す（CCX-16。CC-066。`helpers/secret-markers.ts`）。
    const dataFiles = filesUnder(`${rootOf()}/${CONTROL_DATA_DIRECTORY_NAME}`, 'local-data');
    expect(dataFiles.some(({ place }) => place.endsWith('-wal'))).toBe(true);
    expect(leakedPlaces(dataFiles, MARKERS)).toEqual([]);
    const credentialFiles = filesUnder(`${rootOf()}/local`, 'local');
    console.info(`[CCX-16] t26e searched files: ${dataFiles.length} + ${credentialFiles.length}`);
    expect(credentialFiles.length).toBeGreaterThan(0);
    expect(leakedPlaces(credentialFiles, MARKERS)).toEqual([]);
    // 自動ログインは、手動のログインの段へ切り替えない。
    expect(existsSync(`${recordDirectory}/${MANUAL_LOGIN_STAGE_RECORD}`)).toBe(false);
    expect(existsSync(`${recordDirectory}/${WORKER_RECORD_FILES.ipc}`)).toBe(true);
  });

  // 画面のサーバが落ちた後に登録を押したときも、失敗の 1 行を出し、入れた値を残す。この describe の最後の場面（値を出さない確かめの後。この後に
  // サーバを使う場面はない。後片付けの `stopServer` は、止まったサーバでは何もしない）。
  it('shows the request failure on the register form and keeps the typed values when the screen server has gone', async () => {
    const page = await openRegisterFormWithUnsavedValues();
    // テストだけの操作: 画面のサーバを落とす（ページは開いたまま）。
    await stopServer(started());
    await page.getByTestId('credential-register-submit').click();
    await expectRegisterRequestFailed(page, 'server gone');
    await screenshot(page, '25-credentials-server-gone');
    await takeLoadFailures(page, 'server gone');
  }, SCENARIO_TIMEOUT_MS);
});

// SLIM-GROUP UI-7: 前の「Windows でないとき（2 つ目の画面のサーバで `process.platform` を差し替える）と、起動のときの一時のファイルの片付け」の場面は、
// サーバの判定と保存の拒否を `credential-service.test.ts`（NOT_WINDOWS・CREDENTIAL_PLATFORM_UNSUPPORTED）、一時のファイルの片付けを
// `tests/unit/credential-store.test.ts`（速い組）で確かめる。
