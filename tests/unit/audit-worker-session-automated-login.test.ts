// T26d-2（Task 26 の設計書 3 章、4.4、4.5）: ワーカーの流れ（`src/worker/audit-worker-session.ts`）の自動ログインを、偽の IPC の口と、偽の自動ログインの
// 段と、偽の中核で確かめる（本物の子 process・Chromium・fixture のサーバでの端から端は `audit-worker-automated-login-fork.test.ts`）。
// - `AUDIT` で自動ログイン: 自動ログインの段だけを行い（手動のログインの段を呼ばない）、成功なら `AUTHENTICATED`（成功の結果）を送って、状態を
//   監査に渡す。
// - `LOGIN_CHECK`: 自動ログインの段だけを行い、結果を送って終える（中核を呼ばない。`FINISHED` を送らない。成功の終了コード 0）。
// - 成功以外: `AUTOMATED_LOGIN_FAILED`（閉じた一覧の結果、送信、`Retry-After` の期限、理由のコード）と `FAILED`（結果）を送り、監査を始めない。
//   **手動のログインの段へ切り替えない。** 止める要求は `AUTH_RESULT_UNKNOWN` と観測した送信で、終了コード 5。
// - SHA-256 は、ジョブの種類と自動ログインの指定も含めて求め直す（違えば `AUTH_SETUP_CHANGED`。ログインしない）。
// - 自動ログインの段に渡すのは、設定・認証の設定・許可 Origin・資格情報の改訂の番号と根・止める印・読み込みの間隔の部品だけ（値を受け渡さない）。
// - DEF-102 fix: 読み込みの間隔の部品は `START` ごとに 1 つで、自動ログインの段と、その後のジョブ（発見）に同じものを渡す。CCX-22: 監査の Run にも
//   同じものを渡す（ワーカーの側では待たない。待つのは Run Coordinator の読み込みの前）。
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditRunDependencies, AuditRunObserver, AuditRunOptions, AuditRunOutcome } from '../../src/orchestration/audit-run.js';
import { CONFIG_ERROR_EXIT_CODE, EXIT_CODES, FAILURE_EXIT_CODE, INTERRUPTED_EXIT_CODE } from '../../src/core/exit-codes.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import {AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS, type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import type { AuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import {
  WORKER_PROTOCOL_VERSION,
  targetConfigDigestOf,
  validateWorkerToParentMessage,
  workerAuthenticationDigestOf,
  type WorkerJobKind,
  type WorkerStartAutomatedLogin,
  type WorkerToParentMessage,
} from '../../src/control/worker-protocol.js';
import type { RunId } from '../../src/core/contracts.js';
import type { RunSummaryView } from '../../src/report/view-model.js';
import { ChromiumLaunchRefusedError } from '../../src/browser/chromium-launch.js';
import { loginOriginOf } from '../../src/control/auth/automated-login-results.js';
import {
  LOGIN_BROWSER_LAUNCH_REFUSED_FAILURE_REASON,
  startAuditWorker,
  type AuditWorker,
  type WorkerAutomatedLoginStageRequest,
  type WorkerChannel,
  type WorkerDiscoveryRunObserver,
} from '../../src/worker/audit-worker-session.js';
import { runLoginStage } from '../../src/worker/authenticated-login.js';
import { runAutomatedLoginStage, type AutomatedLoginStageResult } from '../../src/worker/automated-login.js';
import { LOGIN_BROWSER_LAUNCH_REFUSED } from '../../src/worker/login-stage-checks.js';
import type { DiscoveryRunOutcome, DiscoveryRunRequest } from '../../src/worker/discovery-run.js';
import type { ReadCheckRunOutcome, ReadCheckRunRequest } from '../../src/worker/read-check-run.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const ORIGIN = 'http://127.0.0.1:4173';
const TARGET_CONFIG_PATH = 'local/targets/example-auto.json';
const TARGET_CONFIG_BYTES = new TextEncoder().encode('{"target":{"id":"example-auto"}}');
const OUTPUT_DIRECTORY = resolve('worker-session-auto-output');
const RUN_ID = 'RUN-20261010000001' as RunId;
const START_TIMEOUT_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 1_000;
const RETRY_AFTER_UNTIL = new Date(Date.UTC(2026, 9, 10, 12, 30, 5));

const SETUP: AuthSetup = Object.freeze({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: 'example-auto',
  profileRevision: 1,
  loginStartUrl: `${ORIGIN}/login`,
  loginPostEndpoints: [{ origin: ORIGIN, path: '/login' }],
  successCondition: { pathPrefix: '/admin', selector: '#admin-ok' },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin'],
  maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
  allowedIdpOrigins: [],
  automatedLogin: {
    usernameSelector: '#user',
    passwordSelector: '#pass',
    submitSelector: '#go',
    failureConditions: {
      invalidCredentials: { pathPrefix: '/login', selector: '#login-failed' },
      accountLocked: null,
      mfaRequired: null,
      credentialExpired: null,
    },
  },
});

const AUTOMATED_LOGIN: WorkerStartAutomatedLogin = Object.freeze({ credentialRevision: 2, credentialRoot: resolve('example-credential-root') });

const STATE: AuthenticatedState = Object.freeze({
  cookies: [{ name: 'sid', value: 'x', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
  origins: [],
}) as unknown as AuthenticatedState;

const startOf = (jobKind: WorkerJobKind, digestJobKind: WorkerJobKind = jobKind): Record<string, unknown> => ({
  protocol: WORKER_PROTOCOL_VERSION,
  type: 'START',
  jobId: 'job-auto',
  jobKind,
  targetConfigPath: TARGET_CONFIG_PATH,
  startNew: false,
  targetConfigSha256: targetConfigDigestOf(TARGET_CONFIG_BYTES),
  authentication: {
    setup: SETUP,
    approvedTestOrigins: [ORIGIN],
    authenticationSha256: workerAuthenticationDigestOf(SETUP, [ORIGIN], { jobKind: digestJobKind, automatedLogin: AUTOMATED_LOGIN }),
    automatedLogin: AUTOMATED_LOGIN,
  },
});

const ranOutcome: AuditRunOutcome = {
  kind: 'RAN',
  runId: RUN_ID,
  runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID),
  runStatus: 'COMPLETE',
  exitCode: EXIT_CODES.COMPLETE,
  resumeDecision: { kind: 'NEW_RUN' },
  notices: [],
  summary: {} as RunSummaryView,
  checkpointWarnings: [],
};

interface Run {
  readonly sent: WorkerToParentMessage[];
  readonly exitCode: number;
  readonly stageRequests: readonly WorkerAutomatedLoginStageRequest[];
  readonly manualCalls: number;
  readonly auditRuns: readonly AuditRunDependencies[];
  readonly auditOptions: readonly AuditRunOptions[];
  /** 監査の中核が呼ばれた時刻（`Date.now()`）。 */
  readonly auditCalledAt: readonly number[];
  readonly discoveryRequests: readonly DiscoveryRunRequest[];
  /** PERF-07 の R5: READ の確かめの流れに渡された指定（`executeReadCheck` を渡したときだけ）。 */
  readonly readCheckRequests: readonly ReadCheckRunRequest[];
}

/** `runWorker` の省略できる指定（DEF-102 fix）。 */
interface RunWorkerOptions {
  /** 設定のページの読み込みの最小の間隔（ms。既定は `createTestConfig` の 0）。 */
  readonly minNavigationIntervalMs?: number;
  /** 発見の流れの偽物（`DISCOVERY` の `START` に使う）。 */
  readonly executeDiscovery?: (request: DiscoveryRunRequest, observer: WorkerDiscoveryRunObserver) => Promise<DiscoveryRunOutcome>;
  /** RB-6: 監査の中核の偽物（省略すると、すぐに `ranOutcome`）。`call` は 1 から。 */
  readonly audit?: (call: number, observer: AuditRunObserver) => Promise<AuditRunOutcome>;
  /** PERF-06 L3: 監査の中核に渡された依存を受ける（段の持ち越しを記録する口）。 */
  readonly onAuditRun?: (dependencies: AuditRunDependencies) => void;
  /** RB-6: ワーカーが送ったメッセージの受け手（親の返事を送る口を受ける）。 */
  readonly onSent?: (message: WorkerToParentMessage, emit: (value: unknown) => void) => void;
  /** RB-6: まとめて実行の段の流れ（READ の確かめ）を渡す（呼ばれない偽物）。 */
  readonly chainFlows?: true;
  /** PERF-07 の R5: READ の確かめの流れの偽物（`chainFlows` より先に使う）。 */
  readonly executeReadCheck?: (request: ReadCheckRunRequest) => Promise<ReadCheckRunOutcome>;
}

const workers: AuditWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) {
    worker.dispose();
  }
});

/** ワーカーを始め、`START` を送り、終わるまで待つ。`onStage` は自動ログインの段の偽物（止める要求を送るための口を受ける）。 */
async function runWorker(
  start: Record<string, unknown>,
  onStage: (request: WorkerAutomatedLoginStageRequest, emit: (value: unknown) => void) => Promise<AutomatedLoginStageResult>,
  options: RunWorkerOptions = {},
): Promise<Run> {
  const sent: WorkerToParentMessage[] = [];
  const listeners: ((value: unknown) => void)[] = [];
  const emit = (value: unknown): void => listeners.forEach((listener) => listener(value));
  const channel: WorkerChannel = {
    send: (message) => {
      sent.push(message);
      options.onSent?.(message, emit);
      return Promise.resolve(true);
    },
    onMessage: (listener) => {
      listeners.push(listener);
    },
    onDisconnect: () => undefined,
  };
  const stageRequests: WorkerAutomatedLoginStageRequest[] = [];
  const auditRuns: AuditRunDependencies[] = [];
  const auditCalledAt: number[] = [];
  const auditOptions: AuditRunOptions[] = [];
  const discoveryRequests: DiscoveryRunRequest[] = [];
  const readCheckRequests: ReadCheckRunRequest[] = [];
  let manualCalls = 0;
  const config = {
    ...createTestConfig(ORIGIN, '/admin', options.minNavigationIntervalMs === undefined ? {} : { crawl: { minNavigationIntervalMs: options.minNavigationIntervalMs } }),
    output: { directory: OUTPUT_DIRECTORY },
  };
  const { executeDiscovery } = options;
  const worker = startAuditWorker({
    channel,
    stderr: { write: () => Promise.resolve() },
    exit: () => undefined,
    loadConfig: () => Promise.resolve(config),
    readTargetConfig: () => Promise.resolve(TARGET_CONFIG_BYTES),
    executeAuditRun: (_config, dependencies, runOptions, observer) => {
      auditCalledAt.push(Date.now());
      auditRuns.push(dependencies);
      options.onAuditRun?.(dependencies);
      auditOptions.push(runOptions);
      return options.audit?.(auditRuns.length, observer) ?? Promise.resolve(ranOutcome);
    },
    ...(executeDiscovery === undefined
      ? {}
      : {
        executeDiscovery: (request: DiscoveryRunRequest, observer: WorkerDiscoveryRunObserver) => {
          discoveryRequests.push(request);
          return executeDiscovery(request, observer);
        },
      }),
    ...(options.chainFlows === true ? { executeReadCheck: () => Promise.reject(new Error('not used')) } : {}),
    ...(options.executeReadCheck === undefined ? {} : {
      executeReadCheck: (request: ReadCheckRunRequest) => {
        readCheckRequests.push(request);
        return options.executeReadCheck?.(request) ?? Promise.reject(new Error('not used'));
      },
    }),
    runDependencies: { launchBrowser: () => Promise.reject(new Error('not used')), clock: SYSTEM_CLOCK },
    runLoginStage: () => {
      manualCalls += 1;
      return Promise.resolve({ kind: 'AUTH_SETUP_REQUIRED' });
    },
    runAutomatedLoginStage: (request) => {
      stageRequests.push(request);
      return onStage(request, emit);
    },
    startTimeoutMs: START_TIMEOUT_MS,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
  });
  workers.push(worker);
  emit(start);
  const exitCode = await worker.exited;
  return { sent, exitCode, stageRequests, manualCalls, auditRuns, auditOptions, auditCalledAt, discoveryRequests, readCheckRequests };
}

const meaningful = (run: Run): WorkerToParentMessage[] => run.sent.filter(({ type }) => type !== 'HEARTBEAT' && type !== 'READY');

const authStatesOf = (run: Run): unknown[] => meaningful(run).flatMap((message) =>
  (message.type === 'AUTH_STATE' ? [{ state: message.state, automatedLogin: message.automatedLogin }] : []));

const failedReasonsOf = (run: Run): string[] => meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []));

describe('audit worker session (T26d-2): the automated login', () => {
  it('runs the automated login stage only, sends AUTHENTICATED with the result, and passes the state to the audit (AUDIT)', async () => {
    const run = await runWorker(startOf('AUDIT'), async () => ({ kind: 'AUTHENTICATED', state: STATE }));

    expect(run.manualCalls).toBe(0);
    expect(run.stageRequests).toHaveLength(1);
    const [request] = run.stageRequests;
    // T36c（意図して直した期待）: スクリプトで送るログインの口に渡す、プロファイルの承認したサービスの Origin を足した。
    expect(Object.keys(request ?? {}).sort()).toEqual(['approvedServiceOrigins', 'approvedTestOrigins', 'automatedLogin', 'config', 'navigationPacer', 'setup', 'signal']);
    expect(request).toMatchObject({ setup: SETUP, approvedTestOrigins: [ORIGIN], automatedLogin: AUTOMATED_LOGIN });
    expect(authStatesOf(run)).toEqual([
      { state: 'AUTHENTICATED', automatedLogin: { result: 'SUCCEEDED', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null } },
    ]);
    expect(run.auditRuns).toHaveLength(1);
    expect(run.auditRuns[0]?.authentication?.initialState).toBe(STATE);
    expect(meaningful(run).map(({ type }) => type)).toEqual(['AUTH_STATE', 'FINISHED']);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });

  it('ends a successful LOGIN_CHECK without the audit core, without FINISHED, with the exit code 0 (the state is discarded)', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK'), async () => ({ kind: 'AUTHENTICATED', state: STATE }));

    expect(run.manualCalls).toBe(0);
    expect(run.auditRuns).toEqual([]);
    expect(meaningful(run).map(({ type }) => type)).toEqual(['AUTH_STATE']);
    expect(authStatesOf(run)).toEqual([
      { state: 'AUTHENTICATED', automatedLogin: { result: 'SUCCEEDED', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null } },
    ]);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(JSON.stringify(run.sent)).not.toContain('sid');
  });

  it.each([
    ['INVALID_CREDENTIALS (sent)', { kind: 'INVALID_CREDENTIALS', submitted: 'YES', retryAfterUntil: null },
      { result: 'INVALID_CREDENTIALS', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null }],
    ['RATE_LIMITED with the deadline', { kind: 'RATE_LIMITED', submitted: 'YES', retryAfterUntil: RETRY_AFTER_UNTIL },
      { result: 'RATE_LIMITED', submitted: 'YES', retryAfterUntil: '20261010123005', formInvalidReason: null }],
    ['LOGIN_FORM_INVALID with the reason code', { kind: 'LOGIN_FORM_INVALID', submitted: 'NO', retryAfterUntil: null, formInvalidReason: 'ACTION_NOT_ALLOWED' },
      { result: 'LOGIN_FORM_INVALID', submitted: 'NO', retryAfterUntil: null, formInvalidReason: 'ACTION_NOT_ALLOWED' }],
    ['AUTH_RESULT_UNKNOWN (may have been sent)', { kind: 'AUTH_RESULT_UNKNOWN', submitted: 'UNKNOWN', retryAfterUntil: null },
      { result: 'AUTH_RESULT_UNKNOWN', submitted: 'UNKNOWN', retryAfterUntil: null, formInvalidReason: null }],
    ['CREDENTIAL_UNAVAILABLE (not sent)', { kind: 'CREDENTIAL_UNAVAILABLE', submitted: 'NO', retryAfterUntil: null },
      { result: 'CREDENTIAL_UNAVAILABLE', submitted: 'NO', retryAfterUntil: null, formInvalidReason: null }],
  ] as const)('sends AUTOMATED_LOGIN_FAILED with %s and FAILED, and never falls back to the manual login (AUDIT and LOGIN_CHECK)', async (_name, result, report) => {
    for (const jobKind of ['AUDIT', 'LOGIN_CHECK'] as const) {
      const run = await runWorker(startOf(jobKind), async () => result as AutomatedLoginStageResult);
      expect(run.manualCalls, jobKind).toBe(0);
      expect(run.auditRuns, jobKind).toEqual([]);
      expect(authStatesOf(run), jobKind).toEqual([{ state: 'AUTOMATED_LOGIN_FAILED', automatedLogin: report }]);
      expect(failedReasonsOf(run), jobKind).toEqual([report.result]);
      expect(meaningful(run).map(({ type }) => type), jobKind).toEqual(['AUTH_STATE', 'FAILED']);
      expect(run.exitCode, jobKind).toBe(FAILURE_EXIT_CODE);
      expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok), jobKind).toBe(true);
    }
  });

  it('sends UNSUPPORTED_AUTH_STATE with the successful result when the login succeeded without a state', async () => {
    const run = await runWorker(startOf('AUDIT'), async () => ({ kind: 'UNSUPPORTED_AUTH_STATE', submitted: 'YES', retryAfterUntil: null }));
    expect(authStatesOf(run)).toEqual([
      { state: 'UNSUPPORTED_AUTH_STATE', automatedLogin: { result: 'SUCCEEDED', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null } },
    ]);
    expect(failedReasonsOf(run)).toEqual(['UNSUPPORTED_AUTH_STATE']);
    expect(run.auditRuns).toEqual([]);
    expect(run.exitCode).toBe(FAILURE_EXIT_CODE);
  });

  it('ends a stopped automated login with AUTH_RESULT_UNKNOWN and the observed submission, the exit code 5 and no FAILED', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK'), async (request, emit) => {
      emit({ protocol: WORKER_PROTOCOL_VERSION, type: 'STOP', force: false });
      expect(request.signal.aborted).toBe(true);
      return { kind: 'STOPPED', submitted: 'NO' };
    });
    expect(authStatesOf(run)).toEqual([
      { state: 'AUTOMATED_LOGIN_FAILED', automatedLogin: { result: 'AUTH_RESULT_UNKNOWN', submitted: 'NO', retryAfterUntil: null, formInvalidReason: null } },
    ]);
    expect(failedReasonsOf(run)).toEqual([]);
    expect(run.exitCode).toBe(INTERRUPTED_EXIT_CODE);
  });

  it('refuses to log in when the digest does not include the same job kind (AUTH_SETUP_CHANGED)', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK', 'AUDIT'), async () => ({ kind: 'AUTHENTICATED', state: STATE }));
    expect(run.stageRequests).toEqual([]);
    expect(run.manualCalls).toBe(0);
    expect(failedReasonsOf(run)).toEqual(['AUTH_SETUP_CHANGED']);
    expect(run.exitCode).toBe(CONFIG_ERROR_EXIT_CODE);
  });
});

// DEF-099 fix round 1: 自動ログインの段が「送った後に応答がなかった」（`responseAfterSubmission: false`）を返したら、`AUTH_STATE` の結果に同じ印を
// 載せる（親が試しを 2 回と数える）。応答があった回は、印を載せない（今どおり）。
describe('audit worker session (DEF-099 fix round 1): the response after the login submission', () => {
  it('reports an unanswered submission with the mark', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK'), async () =>
      ({ kind: 'AUTH_RESULT_UNKNOWN', submitted: 'YES', retryAfterUntil: null, responseAfterSubmission: false }));
    expect(authStatesOf(run)).toEqual([{
      state: 'AUTOMATED_LOGIN_FAILED',
      automatedLogin: { result: 'AUTH_RESULT_UNKNOWN', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null, responseAfterSubmission: false },
    }]);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });

  it('reports a stopped stage after an unanswered submission with the mark', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK'), async () => ({ kind: 'STOPPED', submitted: 'YES', responseAfterSubmission: false }));
    expect(authStatesOf(run)).toEqual([{
      state: 'AUTOMATED_LOGIN_FAILED',
      automatedLogin: { result: 'AUTH_RESULT_UNKNOWN', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null, responseAfterSubmission: false },
    }]);
  });

  it('does not add the mark for an answered submission', async () => {
    const run = await runWorker(startOf('LOGIN_CHECK'), async () => ({ kind: 'AUTH_RESULT_UNKNOWN', submitted: 'YES', retryAfterUntil: null }));
    expect(authStatesOf(run)).toEqual([{
      state: 'AUTOMATED_LOGIN_FAILED',
      automatedLogin: { result: 'AUTH_RESULT_UNKNOWN', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null },
    }]);
  });
});

// DEF-200（前の auth-jobs-fork の場面。RB-6）: まとめて実行の監査の段がセッションの切れで終わったら、親の `RELOGIN_STAGE` を受けて自動ログインをやり直し、同じ Run の
// 続き（`startNew: false`）を、ログインし直した印と回数、新しい状態、ログインの段の pacer で始める。親の数え方と順は `control-stage-chain-relogin.test.ts`、印が
// Run の実行の記録に入る形は契約の単体（`core-contracts`）。
describe('audit worker session (DEF-200): signing in again in the chained audit', () => {
  it('signs in again on RELOGIN_STAGE and continues the same Run with the mark, the count, the new state and the pacer of the login', async () => {
    const relogged: AuthenticatedState = { ...STATE, origins: [] } as AuthenticatedState;
    let finished = 0;
    const run = await runWorker({ ...startOf('AUDIT'), chain: { stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'] } },
      async () => ({ kind: 'AUTHENTICATED', state: finished === 0 ? STATE : relogged }), {
        chainFlows: true,
        executeDiscovery: () => Promise.reject(new Error('not used')),
        audit: async (call, observer) => {
          if (call === 1) {
            observer.onNotice?.({ kind: 'AUTH_SESSION_LOST', url: `${ORIGIN}/admin/list` });
          }
          return { ...ranOutcome, summary: { incompleteReasons: [] } as unknown as RunSummaryView };
        },
        onSent: (message, emit) => {
          if (message.type !== 'FINISHED') {
            return;
          }
          finished += 1;
          setImmediate(() => emit(finished === 1
            ? { protocol: WORKER_PROTOCOL_VERSION, type: 'RELOGIN_STAGE', jobId: 'job-relogin', jobKind: 'AUDIT', count: 1 }
            : { protocol: WORKER_PROTOCOL_VERSION, type: 'CHAIN_END' }));
        },
      });

    expect(run.stageRequests).toHaveLength(2);
    expect(run.manualCalls).toBe(0);
    expect(run.auditOptions).toEqual([{ startNew: false }, { startNew: false, automaticRelogin: { count: 1 } }]);
    expect(run.auditRuns[1]?.authentication?.initialState).toBe(relogged);
    expect(run.auditRuns[1]?.navigationPacer).toBe(run.stageRequests[1]?.navigationPacer);
    expect(meaningful(run).filter(({ type }) => type === 'AUTH_STATE').map((message) => (message.type === 'AUTH_STATE' ? message.state : null)))
      .toEqual(['AUTHENTICATED', 'SESSION_LOST', 'AUTHENTICATED']);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });
});

// PERF-06 L3（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 2 章・8 章）: 操作のさがしの段の `NEXT_STAGE` の `laneLogin` で、段を始める前に今の
// 自動ログインの部品で 2 本目のログインを 1 回する（段の pacer で）。成功なら状態を操作のさがしに渡し（系列 2 の始めの状態。値は IPC に出さない）、失敗しても段を
// 終えず P=1（`P1_LANE_LOGIN_FAILED`）で続ける。
describe('audit worker session (PERF-06 L3): the lane login at the start of the discovery stage', () => {
  const LANE_STATE: AuthenticatedState = Object.freeze({
    cookies: [{ name: 'sid', value: 'lane-secret-value', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [],
  }) as unknown as AuthenticatedState;
  const NAVIGATION = { lastNavigationStartedAtMs: null, stageEndedAtMs: 0, minIntervalMs: 0 };
  const discovered: DiscoveryRunOutcome = {
    kind: 'RAN', runId: RUN_ID, runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID), runStatus: 'COMPLETE', exitCode: EXIT_CODES.COMPLETE,
    summary: { pagesRead: 1, pagesNotRead: 0, candidates: 0 }, endReason: 'COMPLETED',
  };
  const laneRun = (second: AutomatedLoginStageResult): Promise<Run> => runWorker(
    { ...startOf('AUDIT'), chain: { stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'] } },
    async () => (stageCalls++ === 0 ? { kind: 'AUTHENTICATED', state: STATE } : second),
    {
      chainFlows: true,
      executeDiscovery: async (_request, observer) => {
        // L5 の確かめのふり（2 回呼んでも親へは 1 回だけ）。
        observer.onFirstLaneChecked?.(true);
        observer.onFirstLaneChecked?.(true);
        return discovered;
      },
      audit: async () => ({ ...ranOutcome, summary: { incompleteReasons: [] } as unknown as RunSummaryView }),
      onAuditRun: (dependencies) => dependencies.stageCarry?.record({ latestState: STATE, serviceRequestWindowMs: [], navigation: NAVIGATION }),
      onSent: (message, emit) => {
        if (message.type === 'FINISHED') {
          finished += 1;
          setImmediate(() => emit(finished === 1
            ? { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-discovery', jobKind: 'DISCOVERY', laneLogin: true }
            : { protocol: WORKER_PROTOCOL_VERSION, type: 'CHAIN_END' }));
        }
      },
    },
  );
  let stageCalls = 0;
  let finished = 0;
  afterEach(() => {
    stageCalls = 0;
    finished = 0;
  });

  it('signs in once more with the stage pacer and hands the state to the discovery, without the value in the messages', async () => {
    const run = await laneRun({ kind: 'AUTHENTICATED', state: LANE_STATE });

    expect(run.stageRequests).toHaveLength(2);
    expect(run.discoveryRequests).toHaveLength(1);
    const request = run.discoveryRequests[0] as DiscoveryRunRequest & { readonly laneLoginSeed?: unknown };
    expect(request.laneLoginSeed).toStrictEqual({ kind: 'SEEDED', state: LANE_STATE });
    expect(request.authentication.initialState).not.toBe(LANE_STATE);
    expect(run.stageRequests[1]?.navigationPacer).toBe(request.navigationPacer);
    expect(authStatesOf(run).map((value) => (value as { state: string }).state)).toEqual(['AUTHENTICATED', 'AUTHENTICATED']);
    expect(JSON.stringify(run.sent)).not.toContain('lane-secret-value');
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });

  it('keeps the discovery stage running with P=1 when the lane login fails (no FAILED, P1_LANE_LOGIN_FAILED)', async () => {
    const run = await laneRun({ kind: 'INVALID_CREDENTIALS', submitted: 'YES', retryAfterUntil: null });

    expect(run.discoveryRequests).toHaveLength(1);
    expect((run.discoveryRequests[0] as DiscoveryRunRequest & { readonly laneLoginSeed?: unknown }).laneLoginSeed)
      .toStrictEqual({ kind: 'P1_LANE_LOGIN_FAILED' });
    expect(authStatesOf(run)).toEqual([
      { state: 'AUTHENTICATED', automatedLogin: expect.anything() },
      { state: 'AUTOMATED_LOGIN_FAILED', automatedLogin: expect.objectContaining({ result: 'INVALID_CREDENTIALS', submitted: 'YES' }) },
    ]);
    expect(failedReasonsOf(run)).toEqual([]);
    expect(meaningful(run).filter(({ type }) => type === 'LANE_CHECKED')).toEqual([expect.objectContaining({ firstLaneAlive: true })]);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });
});

// PERF-07 の R5（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 6 章）: 操作のさがしの段が 2 系列の状態を持ち越し、親が READ の段の `NEXT_STAGE` に
// 印（`laneSeries`）を付けたときだけ、READ の確かめに 2 系列の状態を渡す（新しいログインはしない。値は IPC に出さない）。印か持ち越しのどちらかがなければ 1 系列。
describe('audit worker session (PERF-07 R5): the two series carried over to the READ check stage', () => {
  const seriesState = (value: string): AuthenticatedState => Object.freeze({
    cookies: [{ name: 'sid', value, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [],
  }) as unknown as AuthenticatedState;
  const FIRST = seriesState('series-one-secret');
  const SECOND = seriesState('series-two-secret');
  const NAVIGATION = { lastNavigationStartedAtMs: null, stageEndedAtMs: 0, minIntervalMs: 0 };
  const READ_CHECKS = [{
    readCheckId: 'read-1', readCheckRevision: 1, targetPage: { origin: ORIGIN, path: '/admin/search' },
    definition: { targetIdentityDigest: `sha256:${'c'.repeat(64)}`, parameters: { q: 'x' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] },
  }];
  const readOutcome: ReadCheckRunOutcome = {
    kind: 'RAN', runId: RUN_ID, runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID), runStatus: 'COMPLETE', exitCode: EXIT_CODES.COMPLETE,
    summary: { checks: 1, executed: 1, searchChecks: 0, searchCheckErrors: 0 }, endReason: 'COMPLETED',
  };
  const chainRun = (options: { readonly carryBoth: boolean; readonly marked: boolean }): Promise<Run> => {
    let finished = 0;
    return runWorker(
      { ...startOf('AUDIT'), chain: { stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'] } },
      async () => ({ kind: 'AUTHENTICATED', state: STATE }),
      {
        executeDiscovery: async (request) => {
          request.stageCarry?.record({
            latestState: SECOND, serviceRequestWindowMs: [], navigation: NAVIGATION, ...(options.carryBoth ? { laneSeries: { first: FIRST, second: SECOND } } : {}),
          });
          return {
            kind: 'RAN', runId: RUN_ID, runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID), runStatus: 'COMPLETE', exitCode: EXIT_CODES.COMPLETE,
            summary: { pagesRead: 1, pagesNotRead: 0, candidates: 0 }, endReason: 'COMPLETED',
          };
        },
        executeReadCheck: async () => readOutcome,
        audit: async () => ({ ...ranOutcome, summary: { incompleteReasons: [] } as unknown as RunSummaryView }),
        onAuditRun: (dependencies) => dependencies.stageCarry?.record({ latestState: STATE, serviceRequestWindowMs: [], navigation: NAVIGATION }),
        onSent: (message, emit) => {
          if (message.type !== 'FINISHED') return;
          finished += 1;
          setImmediate(() => emit(finished === 1
            ? { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-discovery', jobKind: 'DISCOVERY' }
            : finished === 2
              ? { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-read', jobKind: 'READ_CHECK', readChecks: READ_CHECKS, ...(options.marked ? { laneSeries: true } : {}) }
              : { protocol: WORKER_PROTOCOL_VERSION, type: 'CHAIN_END' }));
        },
      },
    );
  };
  const seedOf = (run: Run): unknown => (run.readCheckRequests[0] as (ReadCheckRunRequest & { readonly laneSeriesSeed?: unknown }) | undefined)?.laneSeriesSeed;

  it('hands both series to the READ check only with the mark and the carried series, without the values in the messages', async () => {
    const both = await chainRun({ carryBoth: true, marked: true });
    expect(both.readCheckRequests).toHaveLength(1);
    expect(seedOf(both)).toStrictEqual({ first: FIRST, second: SECOND });
    // 2 つ目からのログインはない（1 回の Run のログインは今どおり）。
    expect(both.stageRequests).toHaveLength(1);
    expect(JSON.stringify(both.sent)).not.toContain('series-one-secret');
    expect(JSON.stringify(both.sent)).not.toContain('series-two-secret');
    expect(both.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
    expect(seedOf(await chainRun({ carryBoth: true, marked: false }))).toBeUndefined();
    expect(seedOf(await chainRun({ carryBoth: false, marked: true }))).toBeUndefined();
  });
});

// DEF-102 fix（サイトへの負荷の手順書の「ページの読み込みの間隔」）: 自動ログインの段とジョブに、同じ読み込みの間隔の部品を渡す。
describe('audit worker session (DEF-102 fix): the navigation pacing across the automated login', () => {
  /** 間隔の確かめに使う、設定のページの読み込みの最小の間隔（ms）。 */
  const INTERVAL_MS = 300;

  it('passes the pacer of the automated login stage to the discovery job', async () => {
    const run = await runWorker(startOf('DISCOVERY'), async () => ({ kind: 'AUTHENTICATED', state: STATE }), {
      minNavigationIntervalMs: INTERVAL_MS,
      executeDiscovery: async () => ({
        kind: 'RAN',
        runId: RUN_ID,
        runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID),
        runStatus: 'COMPLETE',
        exitCode: EXIT_CODES.COMPLETE,
        summary: { pagesRead: 1, pagesNotRead: 0, candidates: 0 },
        endReason: 'COMPLETED',
      }),
    });

    expect(run.stageRequests).toHaveLength(1);
    expect(run.discoveryRequests).toHaveLength(1);
    expect(run.discoveryRequests[0]?.navigationPacer).toBe(run.stageRequests[0]?.navigationPacer);
  });

  it('passes the pacer of the automated login stage to the audit core without waiting itself (CCX-22)', async () => {
    let sentAt = Number.NaN;
    const run = await runWorker(startOf('AUDIT'), async (request) => {
      // ログインの段の Guard が、最後の要求の応答を受けた時刻を記録した場面。
      await request.navigationPacer.beforeNavigation();
      sentAt = Date.now();
      request.navigationPacer.recordDocumentRequestSent();
      return { kind: 'AUTHENTICATED', state: STATE };
    }, { minNavigationIntervalMs: INTERVAL_MS });

    expect(run.auditRuns).toHaveLength(1);
    expect(run.auditRuns[0]?.navigationPacer).toBe(run.stageRequests[0]?.navigationPacer);
    // ワーカーの側では待たない（この部品の読み込みの開始は、ログインの段の 1 回だけ。間隔の待ちは、Run Coordinator が最初の読み込みの前に行う）。
    expect(run.stageRequests[0]?.navigationPacer.snapshot().navigationCount).toBe(1);
    expect(run.auditCalledAt[0]).toBeGreaterThanOrEqual(sentAt);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
  });
});

// EL-3（設計書 `2026-10-24-beaksight-external-launch-block-design.md` 3.2。設計者の判断 2026-10-24）: ログイン用の Browser の起動を、起動の部品が閉じた理由
// （`EXTERNAL_LAUNCH_BLOCK_UNAVAILABLE`。外部のアプリを開かせない設定が効かない）で断ったら、設定の見直し（`AUTH_SETUP_REQUIRED`）でも自動ログインの結果でもなく、
// ワーカーの今の理由 `UNEXPECTED_FAILURE` で終える（理由のコードは詳細の文に書く。管理データの版と IPC の閉じた一覧は変えない）。偽の起動で断らせる。
describe('audit worker session (EL-3): the login browser is refused by the launch component', () => {
  const refusingLauncher = async (): Promise<never> => {
    throw new ChromiumLaunchRefusedError('EXTERNAL_LAUNCH_BLOCK_UNAVAILABLE', 'the self-check navigation was not blocked (fake)');
  };

  it('ends the automated login with FAILED (UNEXPECTED_FAILURE) and the reason in the detail, without AUTH_STATE and without the audit', async () => {
    let credentialReads = 0;
    const run = await runWorker(startOf('AUDIT'), (request) => runAutomatedLoginStage({
      config: request.config,
      setup: request.setup,
      approvedTestOrigins: request.approvedTestOrigins,
      approvedServiceOrigins: request.approvedServiceOrigins,
      expectedCredentialRevision: request.automatedLogin.credentialRevision,
      readCredentialMetadata: async () => ({ credentialRevision: request.automatedLogin.credentialRevision, loginOrigin: loginOriginOf(SETUP.loginStartUrl) ?? '' }),
      readCredential: async () => {
        credentialReads += 1;
        throw new Error('the credential is not read in this test');
      },
      signal: request.signal,
      navigationPacer: request.navigationPacer,
    }, { launchAutomatedLoginBrowser: refusingLauncher }));

    expect(failedReasonsOf(run)).toEqual([LOGIN_BROWSER_LAUNCH_REFUSED_FAILURE_REASON]);
    expect(LOGIN_BROWSER_LAUNCH_REFUSED_FAILURE_REASON).toBe('UNEXPECTED_FAILURE');
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.detail] : [])))
      .toEqual(['the login browser was not launched (EXTERNAL_LAUNCH_BLOCK_UNAVAILABLE)']);
    expect(authStatesOf(run)).toEqual([]);
    expect(run.manualCalls).toBe(0);
    expect(run.auditRuns).toEqual([]);
    expect(credentialReads).toBe(0);
    expect(run.exitCode).toBe(FAILURE_EXIT_CODE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });

  it('ends the manual login stage with the refusal (not AUTH_SETUP_REQUIRED), and keeps AUTH_SETUP_REQUIRED for other launch failures', async () => {
    const request = {
      config: createTestConfig(ORIGIN, '/admin'),
      setup: { ...SETUP, automatedLogin: null },
      approvedTestOrigins: [ORIGIN],
      signal: new AbortController().signal,
      onAwaitingLogin: () => undefined,
    };
    await expect(runLoginStage(request, { launchLoginBrowser: refusingLauncher }))
      .resolves.toEqual({ kind: LOGIN_BROWSER_LAUNCH_REFUSED, refusal: 'EXTERNAL_LAUNCH_BLOCK_UNAVAILABLE' });
    await expect(runLoginStage(request, { launchLoginBrowser: () => Promise.reject(new Error('spawn failed')) }))
      .resolves.toEqual({ kind: 'AUTH_SETUP_REQUIRED' });
  });
});
