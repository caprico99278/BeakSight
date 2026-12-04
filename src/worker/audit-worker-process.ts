/**
 * 監査のワーカーの process の組み立て（Task 24 の設計書 3 章、4.2。T24d。T25d で入口 `audit-worker.ts` から切り出した）。本番の依存を渡して
 * ワーカーの流れ（`audit-worker-session.ts`）を始める。
 * - IPC がない（`process.send` がない。親から fork されていない）なら、何もせずに終了コード 1 で終える。
 * - 本番の依存を渡す: 設定の読み込み（`loadConfig`）、監査の中核（`executeAuditRun`）、CLI と同じ Chromium の起動（`PRODUCTION_RUN_DEPENDENCIES`）、
 *   認証つきの監査のログインの段（`runLoginStage`。ログイン用の Browser は、CLI の起動の設定の headed。`LOGIN_BROWSER_HEADLESS`）。
 * - T26d-2（Task 26 の設計書 3 章、4.4）: 自動ログインの段（`runAutomatedLoginStage`）。ログイン用の Browser は、CLI の起動の設定の **headless**
 *   （`AUTOMATED_LOGIN_BROWSER_HEADLESS`）。資格情報は、`START` の `credentialRoot` から本番の入口 `createCredentialStore` で作ったファイルの部品の
 *   `readMetadata` と `decrypt` で読む（復号は、自動ログインの段が値を入れる直前に 1 回だけ呼ぶ）。
 * - T27d（Task 27 の設計書 4.6）: 発見のジョブの流れ（`executeDiscoveryRun`。`discovery-run.ts`）。Browser は監査と同じ `PRODUCTION_RUN_DEPENDENCIES`。
 * - T27e（Task 27 の設計書 4.5）: READ の確かめのジョブの流れ（`executeReadCheckRun`。`read-check-run.ts`）。Browser は監査と同じ。
 * - T30f（Task 30 の設計書 3 章）: 書き込みのジョブの流れ（`executeWriteCreateRun`。`write-create-run.ts`）。Browser は監査と同じ。
 * - T43c（Task 43 の設計書 4.3）: 入口の確かめのジョブの流れ（`executeEntryCheckRun`。`entry-check-run.ts`）。Browser は監査と同じ。
 * - シグナル（`INTERRUPT_SIGNALS`。コンソールの Ctrl+C は、同じコンソールの子も受ける）を、CLI と同じ受け手の数え方で受ける。
 * - 扱われない例外と reject は、`FAILED`（`UNEXPECTED_FAILURE`）を送って、終了コード 1 で終える。
 * - 標準出力には何も書かない。標準出力と標準エラーの `'error'`（閉じたパイプ）は無視する（CLI の `index.ts` と同じ）。cwd は変えない。
 *
 * テストだけの口（T25d）: `loginStage` の指定（関数の引数の依存の注入）で、ログイン用の Browser の起動（テストは headless に替える）と、待つ時間と、
 * ログインの画面の page の受け手（`onLoginPageReady`。テストが人の操作の代わりに入力する）を替えられる。本番の入口（`audit-worker.ts`）は
 * 指定を渡さない。IPC・設定のファイル・環境変数・起動の引数からは渡せない（この関数は、それらを読まない）。
 * T26d-2: 同じ形で、`automatedLoginStage`（自動ログイン用の Browser の起動 `launchAutomatedLoginBrowser` と時間）と `openCredentialStore`（資格情報の
 * ファイルの部品の作り方。テストは偽の暗号化の部品の部品を渡す）を替えられる。
 * RB-2（TEST-TIME-B）: 同じ形で、観察の窓の一式の差分（`observationWindows`。前の `testWaits` と SLIM-2 の閉じる前の待ちを寄せた）を替えられる
 * （Gate `worker-login-hooks` の (n)・(p)、`production-wait-values`）。
 */
import { readFile } from 'node:fs/promises';
import { launchChromium } from '../browser/chromium-launch.js';
import { executeAuditRun, PRODUCTION_RUN_DEPENDENCIES, type AuditRunDependencies } from '../orchestration/audit-run.js';
import { FAILURE_EXIT_CODE } from '../core/exit-codes.js';
import { registerInterruptHandlers } from '../orchestration/interrupt.js';
import { ignoreOutputErrors, streamOutput } from '../core/output-stream.js';
import { HEADLESS_CONFIG_OVERRIDES } from '../config/config-overrides.js';
import { loadConfig } from '../config/load-config.js';
import { loginOriginOf } from '../control/auth/automated-login-results.js';
import { createCredentialStore, type CredentialStore } from '../control/credentials/credential-store.js';
import { observationWindowsOf, type ObservationWindowsOverrides } from '../core/observation-windows.js';
import { holdWorkerPresence } from '../core/worker-presence.js';
import { debugSettingsPathOf, debugTimingSwitchOf, type DebugTimingSwitch } from '../core/debug-timing.js';
import type { WorkerToParentMessage } from '../control/worker-protocol.js';
import { LOGIN_BROWSER_HEADLESS, runLoginStage, type LoginStageDependencies } from './authenticated-login.js';
import { runAutomatedLoginStage, type AutomatedLoginStageDependencies, type AutomatedLoginStageResult } from './automated-login.js';
import { startAuditWorker, type WorkerAutomatedLoginStageRequest, type WorkerChannel } from './audit-worker-session.js';
import { executeDiscoveryRun } from './discovery-run.js';
import { withCapturedLoginCredential } from './login-credential-capture.js';
import { executeEntryCheckRun } from './entry-check-run.js';
import { executeReadCheckRun } from './read-check-run.js';
import { executeWriteCreateRun } from './write-create-run.js';

/** IPC がないときの終了コード（親から起動されたときだけ動く）。 */
const NO_PARENT_EXIT_CODE = FAILURE_EXIT_CODE;

/**
 * 本番のログインの段の依存: ログイン用の Browser を、CLI の起動の設定の headed で起動する（人が操作する）。EL-12: 起動は、外部のアプリの起動を
 * 止める起動の部品（`launchChromium`）で行う（EL-3: 自己検査に通らなければ、ワーカーは `FAILED` の `UNEXPECTED_FAILURE` で終える。`audit-worker-session.ts`）。
 */
export const PRODUCTION_LOGIN_STAGE_DEPENDENCIES: LoginStageDependencies = Object.freeze({
  launchLoginBrowser: () => launchChromium({ headless: LOGIN_BROWSER_HEADLESS }),
});

/**
 * 本番の自動ログイン用の Browser を headless で起動するか（真: headless。Task 26 の設計書 4.4。人が操作しないので、ウィンドウを開かない）。手動の
 * ログインの段の headed（`LOGIN_BROWSER_HEADLESS`）は、自動ログインには掛からない。
 */
export const AUTOMATED_LOGIN_BROWSER_HEADLESS = true;

/** 本番の自動ログインの段の依存: ログイン用の Browser を、CLI の起動の設定の headless で、起動の部品（`launchChromium`。EL-12）で起動する。 */
export const PRODUCTION_AUTOMATED_LOGIN_STAGE_DEPENDENCIES: AutomatedLoginStageDependencies = Object.freeze({
  launchAutomatedLoginBrowser: () => launchChromium({ headless: AUTOMATED_LOGIN_BROWSER_HEADLESS }),
});

/** ワーカーの process の指定（テストだけ。本番の入口は渡さない）。 */
export interface AuditWorkerProcessOptions {
  /** ログインの段の依存の差し替え（省略した項目は本番の値）。 */
  readonly loginStage?: Partial<LoginStageDependencies>;
  /** 自動ログインの段の依存の差し替え（T26d-2。省略した項目は本番の値）。 */
  readonly automatedLoginStage?: Partial<AutomatedLoginStageDependencies>;
  /** 資格情報のファイルの部品の作り方の差し替え（T26d-2。省略すると本番の `createCredentialStore`）。 */
  readonly openCredentialStore?: (credentialRoot: string) => CredentialStore;
  /**
   * FM-2（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 2.2）: テストだけの口。真なら、`START` の `showJobBrowser` によらず、ジョブのブラウザを今どおり
   * headless で起動する（設定を、CLI の `--headless` と同じ上書き `HEADLESS_CONFIG_OVERRIDES` で読む）。本番の入口は渡さない（IPC・設定・環境変数からは渡せない）。
   */
  readonly hideJobBrowser?: true;
  /**
   * FM2d: テストだけの口。Run の Browser（監査・発見・READ の確かめ）の起動を替える（テストの既定の Chromium と CLI の起動の設定の両方で確かめるため）。省略すると
   * 本番の `PRODUCTION_RUN_DEPENDENCIES.launchBrowser`。本番の入口は渡さない（IPC・設定・環境変数からは渡せない）。Guard・Context・上限は変えない。
   */
  readonly launchRunBrowser?: AuditRunDependencies['launchBrowser'];
  /**
   * RB-2（TEST-TIME-B）: テストだけの口。観察の窓の一式の差分（本物の時計で待つ観察の長さを短くする）。省略した値は本番の値。本番の入口は渡さない（IPC・設定・
   * 環境変数からは渡せない）。守りの値（自分の移動の間隔、自動ログインの間隔と回数、押した後の凍結など）は一式にないので替わらない。
   */
  readonly observationWindows?: ObservationWindowsOverrides;
}

/** RB-2: Run の依存と、発見と書き込みの流れ（テストだけの一式があれば、それぞれに渡す。なければ本番の流れと依存のまま）。 */
interface ObservedFlows {
  readonly runDependencies: AuditRunDependencies;
  readonly executeDiscovery: typeof executeDiscoveryRun;
  readonly executeWriteCreate: typeof executeWriteCreateRun;
}

/** RB-2: テストだけの一式（`observationWindows`）を、監査の Run の依存と、発見・書き込みの流れの依頼に渡す（1 つの組み立て）。 */
function withObservationWindows(runDependencies: AuditRunDependencies, overrides: ObservationWindowsOverrides | undefined): ObservedFlows {
  if (overrides === undefined) {
    return { runDependencies, executeDiscovery: executeDiscoveryRun, executeWriteCreate: executeWriteCreateRun };
  }
  const observationWindows = observationWindowsOf(overrides);
  return {
    runDependencies: { ...runDependencies, observationWindows },
    executeDiscovery: (request, observer) => executeDiscoveryRun({ ...request, observationWindows }, observer),
    executeWriteCreate: (request, observer) => executeWriteCreateRun({ ...request, observationWindows }, observer),
  };
}

/** DBG-1: 監査の Run の依存と操作さがしの流れの依頼に、測りの記録の入切を読む口を渡す（読むのは Run の始め）。 */
function withDebugTimingSwitch(flows: ObservedFlows, debugTimingSwitch: DebugTimingSwitch): ObservedFlows {
  return {
    ...flows,
    runDependencies: { ...flows.runDependencies, debugTimingSwitch },
    executeDiscovery: (request, observer) => flows.executeDiscovery({ ...request, debugTimingSwitch }, observer),
  };
}

/**
 * 自動ログインの段を、資格情報のファイルの読み方を付けて行う（T26d-2）。ファイルの部品は、最初に読むときに 1 回だけ作る（作れなければ、読む関数の
 * 誤りになり、自動ログインの段が `CREDENTIAL_UNAVAILABLE` にする）。ログインの Origin は `loginOriginOf`（自動ログインの段の確かめと同じ）。
 */
function runAutomatedLoginWithCredentials(
  request: WorkerAutomatedLoginStageRequest,
  dependencies: AutomatedLoginStageDependencies,
  openCredentialStore: (credentialRoot: string) => CredentialStore,
): Promise<AutomatedLoginStageResult> {
  const { setup, automatedLogin } = request;
  let store: CredentialStore | null = null;
  const credentialStore = (): CredentialStore => {
    store ??= openCredentialStore(automatedLogin.credentialRoot);
    return store;
  };
  return runAutomatedLoginStage({
    config: request.config,
    setup,
    approvedTestOrigins: request.approvedTestOrigins,
    // T36c: スクリプトで送るログインの口に渡す、プロファイルの承認したサービスの Origin。
    approvedServiceOrigins: request.approvedServiceOrigins,
    expectedCredentialRevision: automatedLogin.credentialRevision,
    readCredentialMetadata: async () => credentialStore().readMetadata(setup.profileId),
    readCredential: async () => {
      const loginOrigin = loginOriginOf(setup.loginStartUrl);
      if (loginOrigin === undefined) {
        throw new RangeError('the login page of the auth setup has no http(s) origin');
      }
      return credentialStore().decrypt(setup.profileId, loginOrigin);
    },
    signal: request.signal,
    navigationPacer: request.navigationPacer,
  }, dependencies);
}

/** `process` の IPC を、ワーカーの口にする。IPC がなければ `null`。 */
function processWorkerChannel(target: NodeJS.Process): WorkerChannel | null {
  if (typeof target.send !== 'function') {
    return null;
  }
  return {
    send: (message: WorkerToParentMessage) =>
      new Promise<boolean>((resolvePromise) => {
        if (!target.connected || typeof target.send !== 'function') {
          resolvePromise(false);
          return;
        }
        try {
          target.send(message, (error: Error | null) => resolvePromise(error === null || error === undefined));
        } catch {
          resolvePromise(false);
        }
      }),
    onMessage: (listener) => {
      target.on('message', listener);
    },
    onDisconnect: (listener) => {
      target.on('disconnect', listener);
    },
  };
}

/** ワーカーの process を始める（`target` は本番では `process`）。 */
export function runAuditWorkerProcess(target: NodeJS.Process, options: AuditWorkerProcessOptions = {}): void {
  const channel = processWorkerChannel(target);
  if (channel === null) {
    target.exit(NO_PARENT_EXIT_CODE);
    return;
  }
  ignoreOutputErrors(target.stdout);
  ignoreOutputErrors(target.stderr);
  // Q24（D-08）: 生存の印を、この process が終わるまで持つ（画面のサーバが落ちた後も、次の画面のサーバが、動いているワーカーを終わったと見なさない）。
  holdWorkerPresence();
  const loginStage: LoginStageDependencies = { ...PRODUCTION_LOGIN_STAGE_DEPENDENCIES, ...options.loginStage };
  const automatedLoginStage: AutomatedLoginStageDependencies = { ...PRODUCTION_AUTOMATED_LOGIN_STAGE_DEPENDENCIES, ...options.automatedLoginStage };
  const openCredentialStore = options.openCredentialStore ?? createCredentialStore;
  // FM2d: テストだけの口（`launchRunBrowser`）があれば、Run の Browser の起動だけを替える。RB-2: テストだけの一式があれば、Run と流れに渡す。
  // DBG-1（設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.2）: 測りの記録の入切を読む口を、起動の入口で作り、監査と操作さがしの流れへ
  // 渡す（Run（段）の始めに 1 回読む）。ワーカーは自分で読む: 親はワーカーの作業のフォルダをリポジトリの根にして起動する（ターゲット JSON と同じ決め方）ので、
  // CLI と同じ `local/` の設定ファイルを見る。
  const flows = withDebugTimingSwitch(withObservationWindows(options.launchRunBrowser === undefined
    ? PRODUCTION_RUN_DEPENDENCIES
    : { ...PRODUCTION_RUN_DEPENDENCIES, launchBrowser: options.launchRunBrowser }, options.observationWindows),
  () => debugTimingSwitchOf(debugSettingsPathOf(target.cwd())));
  const worker = startAuditWorker({
    channel,
    stderr: streamOutput(target.stderr),
    exit: (code) => target.exit(code),
    // FM-2: テストだけの口（`hideJobBrowser`）があれば、表示の設定によらず headless の上書きで読む。
    loadConfig: options.hideJobBrowser === true ? (path) => loadConfig(path, HEADLESS_CONFIG_OVERRIDES) : loadConfig,
    // ターゲット JSON は、`loadConfig` と同じく cwd（リポジトリの root）から読む。
    readTargetConfig: (path) => readFile(path),
    executeAuditRun,
    runDependencies: flows.runDependencies,
    runLoginStage: (request) => runLoginStage(request, loginStage),
    runAutomatedLoginStage: (request) => runAutomatedLoginWithCredentials(request, automatedLoginStage, openCredentialStore),
    // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 1）: 親が許したときだけ、受け取った資格情報を資格情報のファイルの部品の `register`
    // で書く（ファイルがすでにあれば部品が拒む）。値は、部品に渡すまでの関数の中だけ。
    saveCapturedCredential: async ({ credentialRoot, profileId, loginOrigin, credential }) => {
      const metadata = await withCapturedLoginCredential(credential, (values) =>
        openCredentialStore(credentialRoot).register({ profileId, loginOrigin, username: values.username, password: values.password }));
      return metadata.credentialRevision;
    },
    // T27d: 発見のジョブの流れ（監査の Browser と同じ、CLI の起動の設定の Chromium。`runDependencies.launchBrowser`）。
    // RB-2: テストだけの一式がなければ、本番の流れをそのまま渡す。
    executeDiscovery: flows.executeDiscovery,
    // T27e: READ の確かめのジョブの流れ（監査の Browser と同じ、CLI の起動の設定の Chromium）。
    executeReadCheck: executeReadCheckRun,
    executeWriteCreate: flows.executeWriteCreate,
    // T43c: 入口の確かめのジョブの流れ（監査の Browser と同じ、CLI の起動の設定の Chromium。ログインの段を通さない）。
    executeEntryCheck: executeEntryCheckRun,
  });
  registerInterruptHandlers(target, worker.interrupt);
  target.on('uncaughtException', worker.failUnexpectedly);
  target.on('unhandledRejection', worker.failUnexpectedly);
}
