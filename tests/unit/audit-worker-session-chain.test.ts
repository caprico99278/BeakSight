// FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: ワーカーのまとめて実行（ログイン 1 回の後に段を続ける）を、偽の IPC の口と偽のログインの段と
// 偽の流れで確かめる（段 1 つの入口は `chain-stage.test.ts`、本物の子 process と Chromium は画面の `full-flow.test.ts`）。
// - ログインは 1 回。段ごとに `RUN_STARTED`・`FINISHED`（未完了の理由のコードつき）を送り、途中の段の後に親の `NEXT_STAGE`・`CHAIN_END` を待つ。
// - 次の段の認証の指定の初めの状態は、前の段の持ち越し（factory の最新の状態）。1 分の窓も次の段へ渡す。pacer は同じもの。
// - 状態の値は IPC に出ない。`CHAIN_END`・止める要求・待つ上限では、次の段を始めない。持ち越しがなければ `FAILED`。
// - 待っていないときの `NEXT_STAGE`、違う種類の `NEXT_STAGE` は契約の違反。
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditRunDependencies, AuditRunOptions, AuditRunOutcome } from '../../src/orchestration/audit-run.js';
import { EXIT_CODES, FAILURE_EXIT_CODE } from '../../src/core/exit-codes.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import {type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import {
  WORKER_PROTOCOL_VERSION,
  targetConfigDigestOf,
  validateWorkerToParentMessage,
  workerAuthenticationDigestOf,
  type WorkerToParentMessage,
} from '../../src/control/worker-protocol.js';
import type { RunId } from '../../src/core/contracts.js';
import type { RunSummaryView } from '../../src/report/view-model.js';
import { startAuditWorker, type AuditWorker, type WorkerChannel } from '../../src/worker/audit-worker-session.js';
import type { LoginStageResult } from '../../src/worker/authenticated-login.js';
import type { DiscoveryRunObserver, DiscoveryRunOutcome, DiscoveryRunRequest } from '../../src/worker/discovery-run.js';
import type { ReadCheckRunObserver, ReadCheckRunOutcome, ReadCheckRunRequest } from '../../src/worker/read-check-run.js';
import type { WriteCreateRunObserver, WriteCreateRunOutcome, WriteCreateRunRequest } from '../../src/worker/write-create-run.js';
import { sampleStartApiWrite, sampleStartUpdateWrite, sampleStartWrite } from './worker-write-samples.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const ORIGIN = 'http://127.0.0.1:4173';
const TARGET_CONFIG_PATH = 'local/targets/example-chain.json';
const TARGET_CONFIG_BYTES = new TextEncoder().encode('{"target":{"id":"example-chain"}}');
const OUTPUT_DIRECTORY = resolve('worker-session-chain-output');
const AUDIT_RUN = 'RUN-20261022010000' as RunId;
const DISCOVERY_RUN = 'RUN-20261022010100' as RunId;
const READ_RUN = 'RUN-20261022010200' as RunId;
/** ログインの段の状態の目印（IPC に出ないことを確かめる）。 */
const LOGIN_VALUE = 'chain-login-marker-1';
/** 監査の段の後の状態の目印（次の段に渡ることを確かめる）。 */
const AUDIT_VALUE = 'chain-audit-marker-2';
const DISCOVERY_VALUE = 'chain-discovery-marker-3';
const READ_VALUE = 'chain-read-marker-4';
const WRITE_VALUE = 'chain-write-marker-5-';
const WRITE_RUN = 'RUN-20261022010300' as RunId;
const WRITE_RUN_2 = 'RUN-20261022010400' as RunId;

/** OP-2: 書き込みの段の結果（照合まで済んだ）。 */
const writeOutcomeOf = (runId: RunId): WriteCreateRunOutcome => ({
  kind: 'RAN', runId, runDirectory: resolve(OUTPUT_DIRECTORY, runId), runStatus: 'COMPLETE', exitCode: EXIT_CODES.COMPLETE, result: 'VERIFIED',
} as unknown as WriteCreateRunOutcome);

const SETUP: AuthSetup = Object.freeze({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: 'example-chain',
  profileRevision: 1,
  loginStartUrl: `${ORIGIN}/login`,
  loginPostEndpoints: [{ origin: ORIGIN, path: '/login' }],
  successCondition: { pathPrefix: '/admin', selector: '#admin-ok' },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin'],
  maxLoginAttempts: 2,
  allowedIdpOrigins: [],
  automatedLogin: null,
});

const stateWith = (value: string): Extract<LoginStageResult, { readonly kind: 'AUTHENTICATED' }>['state'] => ({
  cookies: [{ name: 'sid', value, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const }],
  origins: [],
});

const READ_CHECKS = Object.freeze([{
  readCheckId: 'read-1',
  readCheckRevision: 3,
  targetPage: { origin: ORIGIN, path: '/admin/search' },
  definition: { targetIdentityDigest: `sha256:${'c'.repeat(64)}`, parameters: { q: 'x' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] },
}]);

/** OP-H: `START` の、チェックした画面の数。 */
const CHECKED_SCREEN_COUNT = 2;

/** NL-2: `START` の認証の指定（`noLogin` なら、ログインなしの形。`setup` が null）。 */
const startAuthenticationOf = (noLogin: boolean, setup: AuthSetup | null = SETUP): Record<string, unknown> => {
  const used = noLogin ? null : setup;
  return {
    setup: used,
    approvedTestOrigins: [ORIGIN],
    authenticationSha256: workerAuthenticationDigestOf(used, [ORIGIN], { jobKind: 'AUDIT', automatedLogin: null }),
  };
};

const chainStart = (writeStages = false, noLogin = false, chained = true): Record<string, unknown> => ({
  protocol: WORKER_PROTOCOL_VERSION,
  type: 'START',
  jobId: 'job-audit',
  jobKind: 'AUDIT',
  targetConfigPath: TARGET_CONFIG_PATH,
  startNew: false,
  targetConfigSha256: targetConfigDigestOf(TARGET_CONFIG_BYTES),
  authentication: startAuthenticationOf(noLogin),
  // OP-H: 書き込みの段の印は、チェックした画面の数と一緒。
  ...(chained
    ? { chain: { stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'], ...(writeStages ? { writeStages: true, writeScreenCount: CHECKED_SCREEN_COUNT } : {}) } }
    : {}),
});

const auditOutcome: AuditRunOutcome = {
  kind: 'RAN',
  runId: AUDIT_RUN,
  runDirectory: resolve(OUTPUT_DIRECTORY, AUDIT_RUN),
  runStatus: 'PARTIAL',
  exitCode: EXIT_CODES.PARTIAL,
  resumeDecision: { kind: 'NEW_RUN' },
  notices: [],
  summary: { incompleteReasons: [{ code: 'MAX_PAGES_REACHED' }, { code: 'NAVIGATION_FAILED' }, { code: 'MAX_PAGES_REACHED' }] } as unknown as RunSummaryView,
  checkpointWarnings: [],
};

const discoveryOutcome: DiscoveryRunOutcome = {
  kind: 'RAN',
  runId: DISCOVERY_RUN,
  runDirectory: resolve(OUTPUT_DIRECTORY, DISCOVERY_RUN),
  runStatus: 'COMPLETE',
  exitCode: EXIT_CODES.COMPLETE,
  summary: { pagesRead: 3, pagesNotRead: 0, candidates: 2 },
  endReason: 'COMPLETED',
};

const readOutcome: ReadCheckRunOutcome = {
  kind: 'RAN',
  runId: READ_RUN,
  runDirectory: resolve(OUTPUT_DIRECTORY, READ_RUN),
  runStatus: 'COMPLETE',
  exitCode: EXIT_CODES.COMPLETE,
  summary: { checks: 1, executed: 1, searchChecks: 0, searchCheckErrors: 0 },
  endReason: 'COMPLETED',
};

/** 親の振る舞い（途中の段の `FINISHED` を受けたときに返すメッセージ。`null` は返さない）。 */
type ParentReply = (finishedCount: number) => Record<string, unknown> | null;

interface Run {
  readonly sent: readonly WorkerToParentMessage[];
  readonly exitCode: number;
  readonly calls: { login: number; audit: number; discovery: number; read: number; write: number };
  readonly auditDependencies: readonly AuditRunDependencies[];
  readonly auditOptions: readonly AuditRunOptions[];
  readonly discoveryRequests: readonly DiscoveryRunRequest[];
  readonly readRequests: readonly ReadCheckRunRequest[];
  /** OP-2: 書き込みの段の要求。 */
  readonly writeRequests: readonly WriteCreateRunRequest[];
  /** FM2R の C-1: 発見と READ の段の最初の読み込みの前に待った時間（ms）。 */
  readonly waits: { readonly discovery: number | null; readonly read: number | null };
}

/** FM2R の C-1: 監査の段と発見の段で上げた最小の間隔（ms。設定の間隔より大きい）。 */
const AUDIT_RAISED_INTERVAL_MS = 400;
const DISCOVERY_RAISED_INTERVAL_MS = 500;
/** タイマーの粒の許容（ms）。待ちの始まりは、段の終わりの記録より少し後なので、待つ時間は上げた間隔より少し短くなりうる。 */
const TIMER_TOLERANCE_MS = 60;

const workers: AuditWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) {
    worker.dispose();
  }
});

const NEXT_DISCOVERY = { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-discovery', jobKind: 'DISCOVERY' };
const NEXT_READ = { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-read', jobKind: 'READ_CHECK', readChecks: READ_CHECKS };
const CHAIN_END = { protocol: WORKER_PROTOCOL_VERSION, type: 'CHAIN_END' };

/** 段を順に進める親（1 回目の `FINISHED` に発見、2 回目に READ）。 */
const advancingParent: ParentReply = (count) => (count === 1 ? NEXT_DISCOVERY : NEXT_READ);

async function runWorker(options: {
  readonly reply: ParentReply;
  readonly carryAudit?: boolean;
  /** 監査の段の中で、親から受ける（止める要求など）。 */
  readonly duringAudit?: (emit: (value: unknown) => void) => void;
  readonly nextStageTimeoutMs?: number;
  /** OP-2: `START` に書き込みの段の印を入れる。 */
  readonly writeStages?: boolean;
  /** OP-2: 確かめ直しの依頼を受けたときの親。 */
  readonly onRecheck?: (emit: (value: unknown) => void) => void;
  /** NL-2: ログインなしの `START`（`setup` が null）。 */
  readonly noLogin?: boolean;
  /** NL-2: まとめて実行でない `START`（監査のジョブだけ）。 */
  readonly chained?: boolean;
  /** NL-2: `START` の認証の SHA-256 を、この値に置き換える（食い違いの回）。 */
  readonly digestOverride?: string;
  /** PERF-09 G5: Run の依存の並列度と governor（省略は渡さない）。 */
  readonly runLanes?: AuditRunDependencies['runLanes'];
  /** RS1: 最後まで終えた点検の段を飛ばして、操作さがしの段から始める `START`。 */
  readonly afterFinishedAudit?: boolean;
  /** RS2: その `START` に、止まった操作さがしの Run の続きを入れる。 */
  readonly discoveryResume?: { readonly runDirectory: string; readonly previousJobIds: readonly string[] };
}): Promise<Run> {
  const sent: WorkerToParentMessage[] = [];
  const waits: { discovery: number | null; read: number | null } = { discovery: null, read: null };
  const listeners: ((value: unknown) => void)[] = [];
  const emit = (value: unknown): void => listeners.forEach((listener) => listener(value));
  const calls = { login: 0, audit: 0, discovery: 0, read: 0, write: 0 };
  const writeRequests: WriteCreateRunRequest[] = [];
  const auditDependencies: AuditRunDependencies[] = [];
  const auditOptions: AuditRunOptions[] = [];
  const discoveryRequests: DiscoveryRunRequest[] = [];
  const readRequests: ReadCheckRunRequest[] = [];
  let finished = 0;
  const channel: WorkerChannel = {
    send: (message) => {
      sent.push(message);
      if (message.type === 'WRITE_RECHECK_REQUEST') {
        options.onRecheck?.(emit);
      }
      if (message.type === 'FINISHED') {
        finished += 1;
        const reply = options.reply(finished);
        if (reply !== null) {
          setImmediate(() => emit(reply));
        }
      }
      return Promise.resolve(true);
    },
    onMessage: (listener) => {
      listeners.push(listener);
    },
    onDisconnect: () => undefined,
  };
  const config = { ...createTestConfig(ORIGIN, '/admin'), output: { directory: OUTPUT_DIRECTORY } };
  const worker = startAuditWorker({
    channel,
    stderr: { write: () => Promise.resolve() },
    exit: () => undefined,
    loadConfig: () => Promise.resolve(config),
    readTargetConfig: () => Promise.resolve(TARGET_CONFIG_BYTES),
    executeAuditRun: async (_config, dependencies, options_, observer) => {
      calls.audit += 1;
      auditDependencies.push(dependencies);
      auditOptions.push(options_);
      observer.onRunStarted?.({ runId: AUDIT_RUN, runDirectory: resolve(OUTPUT_DIRECTORY, AUDIT_RUN), resumeDecision: { kind: 'NEW_RUN' } });
      options.duringAudit?.(emit);
      if (options.carryAudit !== false) {
        dependencies.stageCarry?.record({
          latestState: stateWith(AUDIT_VALUE),
          serviceRequestWindowMs: [1_000, 2_000],
          // FM2R の C-1: 監査の段の最後の読み込みと段の終わりは今、サイトの不調で上げた間隔は `AUDIT_RAISED_INTERVAL_MS`。
          navigation: { lastNavigationStartedAtMs: Date.now(), stageEndedAtMs: Date.now(), minIntervalMs: AUDIT_RAISED_INTERVAL_MS },
        });
      }
      return auditOutcome;
    },
    runDependencies: {
      launchBrowser: () => Promise.reject(new Error('not used')), clock: SYSTEM_CLOCK, 
      ...(options.runLanes === undefined ? {} : { runLanes: options.runLanes }),
    },
    runLoginStage: () => {
      calls.login += 1;
      return Promise.resolve({ kind: 'AUTHENTICATED', state: stateWith(LOGIN_VALUE) });
    },
    executeDiscovery: async (request: DiscoveryRunRequest, observer: DiscoveryRunObserver) => {
      calls.discovery += 1;
      discoveryRequests.push(request);
      observer.onRunStarted({ runId: DISCOVERY_RUN, runDirectory: resolve(OUTPUT_DIRECTORY, DISCOVERY_RUN) });
      // FM2R の C-1: 発見の段の最初の読み込みの前に待った時間（前の段の持ち越しから待つ）。
      waits.discovery = await request.navigationPacer?.beforeNavigation() ?? null;
      request.stageCarry?.record({
        latestState: stateWith(DISCOVERY_VALUE),
        serviceRequestWindowMs: [3_000],
        navigation: { lastNavigationStartedAtMs: Date.now(), stageEndedAtMs: Date.now(), minIntervalMs: DISCOVERY_RAISED_INTERVAL_MS },
      });
      return discoveryOutcome;
    },
    executeReadCheck: async (request: ReadCheckRunRequest, observer: ReadCheckRunObserver) => {
      calls.read += 1;
      readRequests.push(request);
      waits.read = await request.navigationPacer?.beforeNavigation() ?? null;
      observer.onRunStarted({ runId: READ_RUN, runDirectory: resolve(OUTPUT_DIRECTORY, READ_RUN) });
      request.stageCarry?.record({
        latestState: stateWith(READ_VALUE),
        serviceRequestWindowMs: [4_000],
        navigation: { lastNavigationStartedAtMs: Date.now(), stageEndedAtMs: Date.now(), minIntervalMs: 0 },
      });
      return readOutcome;
    },
    executeWriteCreate: async (request: WriteCreateRunRequest, observer: WriteCreateRunObserver) => {
      calls.write += 1;
      writeRequests.push(request);
      const runId = (calls.write === 1 ? WRITE_RUN : WRITE_RUN_2);
      observer.onRunStarted({ runId, runDirectory: resolve(OUTPUT_DIRECTORY, runId) });
      // 送る直前の確かめ直しと送信の報告は、段ごとに 1 回（段ごとに部品を作り直す）。
      await request.recheck();
      request.reportSubmission({ submission: 'SENT', blockReason: null });
      request.stageCarry?.record({
        latestState: stateWith(WRITE_VALUE + String(calls.write)),
        serviceRequestWindowMs: [5_000],
        navigation: { lastNavigationStartedAtMs: Date.now(), stageEndedAtMs: Date.now(), minIntervalMs: 0 },
      });
      return writeOutcomeOf(runId);
    },
    startTimeoutMs: 2_000,
    heartbeatIntervalMs: 1_000,
    ...(options.nextStageTimeoutMs === undefined ? {} : { nextStageTimeoutMs: options.nextStageTimeoutMs }),
  });
  workers.push(worker);
  const chained = chainStart(options.writeStages === true, options.noLogin === true, options.chained !== false);
  const start = options.afterFinishedAudit === true
    ? {
      ...chained,
      jobId: 'job-discovery',
      jobKind: 'DISCOVERY',
      authentication: { ...startAuthenticationOf(false), authenticationSha256: workerAuthenticationDigestOf(SETUP, [ORIGIN], { jobKind: 'DISCOVERY', automatedLogin: null }) },
      chain: {
        ...(chained['chain'] as Record<string, unknown>), finishedAuditRunDirectory: AUDIT_RUN,
        ...(options.discoveryResume === undefined ? {} : { discoveryResume: options.discoveryResume }),
      },
    }
    : chained;
  emit(options.digestOverride === undefined
    ? start
    : { ...start, authentication: { ...(start['authentication'] as Record<string, unknown>), authenticationSha256: options.digestOverride } });
  const exitCode = await worker.exited;
  return { sent, exitCode, calls, auditDependencies, auditOptions, discoveryRequests, readRequests, writeRequests, waits };
}

const meaningful = (run: Run): readonly WorkerToParentMessage[] => run.sent.filter(({ type }) => type !== 'HEARTBEAT' && type !== 'READY');

describe('audit worker session (FM2d): the chained run', () => {
  it('logs in once, runs the audit, the discovery and the READ check, and carries the latest state, the window and the pacer', async () => {
    const run = await runWorker({ reply: advancingParent });

    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 1, read: 1 , write: 0 });
    // 監査の段: ログインの状態から始め、外の pacer と持ち越しの口を渡す（手動のログインでも pacer を渡す）。
    const [auditDependencies] = run.auditDependencies;
    expect(auditDependencies?.authentication?.initialState).toEqual(stateWith(LOGIN_VALUE));
    expect(auditDependencies?.navigationPacer).toBeDefined();
    expect(auditDependencies?.stageCarry?.serviceRequestWindowMs).toEqual([]);
    // 発見の段: 監査の段の最新の状態と窓から始め、同じ pacer を使う。
    const [discovery] = run.discoveryRequests;
    expect(discovery?.jobId).toBe('job-discovery');
    expect(discovery?.authentication.initialState).toEqual(stateWith(AUDIT_VALUE));
    expect(discovery?.stageCarry?.serviceRequestWindowMs).toEqual([1_000, 2_000]);
    // FM2R の C-1: 発見の段の pacer は、監査の段の持ち越し（段の終わり・上げた間隔）から作った新しいもので、最初の読み込みの前に上げた間隔だけ待つ。
    expect(discovery?.navigationPacer).not.toBe(auditDependencies?.navigationPacer);
    expect(run.waits.discovery ?? 0).toBeGreaterThanOrEqual(AUDIT_RAISED_INTERVAL_MS - TIMER_TOLERANCE_MS);
    // READ の段: 発見の段の最新の状態と窓、親が渡した定義。
    const [read] = run.readRequests;
    expect(read?.jobId).toBe('job-read');
    expect(read?.readChecks).toEqual(READ_CHECKS);
    expect(read?.authentication.initialState).toEqual(stateWith(DISCOVERY_VALUE));
    expect(read?.stageCarry?.serviceRequestWindowMs).toEqual([3_000]);
    expect(read?.navigationPacer).not.toBe(discovery?.navigationPacer);
    expect(run.waits.read ?? 0).toBeGreaterThanOrEqual(DISCOVERY_RAISED_INTERVAL_MS - TIMER_TOLERANCE_MS);
    // RB-5: どの段も、ワーカーの同じ Browser の lease から借りる。
    expect(auditDependencies?.browserLease).toBeDefined();
    expect(discovery?.browserLease).toBe(auditDependencies?.browserLease);
    expect(read?.browserLease).toBe(auditDependencies?.browserLease);

    expect(meaningful(run).map((message) => (message.type === 'RUN_STARTED' ? `RUN_STARTED:${message.runId}` : message.type))).toEqual([
      'AUTH_STATE', `RUN_STARTED:${AUDIT_RUN}`, 'FINISHED', `RUN_STARTED:${DISCOVERY_RUN}`, 'FINISHED', `RUN_STARTED:${READ_RUN}`, 'FINISHED',
    ]);
    const finished = meaningful(run).filter((message) => message.type === 'FINISHED');
    expect(finished.map((message) => (message.type === 'FINISHED' ? message.incompleteReasonCodes : null)))
      .toEqual([['MAX_PAGES_REACHED', 'NAVIGATION_FAILED'], [], []]);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
    // 状態の値は IPC に出ない。
    const ipc = JSON.stringify(run.sent);
    for (const marker of [LOGIN_VALUE, AUDIT_VALUE, DISCOVERY_VALUE]) {
      expect(ipc).not.toContain(marker);
    }
  });

  // PERF-09 G5（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章・7 章）: 前の段で上げた間隔を次の段へ渡し（減速として見る）、Run の依存の並列度と
  // governor を操作のさがしと READ の段にも渡す（点検の段は Run の依存のまま）。
  it('hands the interval raised by the previous stage and the lanes of the Run dependencies to the next stages (PERF-09 G5)', async () => {
    const runLanes = { parallelism: 4, governor: () => ({ capacity: () => 1 }) };
    const run = await runWorker({ reply: advancingParent, runLanes });
    const [auditDependencies] = run.auditDependencies;
    const [discovery] = run.discoveryRequests;
    const [read] = run.readRequests;
    expect(auditDependencies?.runLanes).toBe(runLanes);
    expect(auditDependencies?.stageCarry?.carriedMinIntervalMs).toBeUndefined();
    expect(discovery).toMatchObject({ discoveryParallelism: 4, runLaneGovernor: runLanes.governor, stageCarry: { carriedMinIntervalMs: AUDIT_RAISED_INTERVAL_MS } });
    expect(read).toMatchObject({ readCheckParallelism: 4, runLaneGovernor: runLanes.governor, stageCarry: { carriedMinIntervalMs: DISCOVERY_RAISED_INTERVAL_MS } });
  });

  // OP-J（J1。設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.6）: 操作さがしの段には、直前の点検の段の Run のディレクトリを渡す（その成果物のリンクを読む先に
  // する。メモリの外の IPC には載せない）。READ の段には渡さない。
  it('passes the Run directory of the audit stage just before to the discovery stage (OP-J J1)', async () => {
    const run = await runWorker({ reply: advancingParent });
    const [discovery] = run.discoveryRequests;
    expect(discovery?.chainedAuditRunDirectory).toBe(resolve(OUTPUT_DIRECTORY, AUDIT_RUN));
    expect(JSON.stringify(run.sent)).not.toContain('chainedAuditRunDirectory');
  });

  // RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D2）: 点検を飛ばして続ける `START` は、ジョブの種類の段から始め、最後まで終えた点検の段の
  // Run を、直前の点検の段として操作さがしに渡す。
  it('starts at the stage of the job kind and gives the finished audit stage to the discovery stage (RS1)', async () => {
    const run = await runWorker({ reply: (count) => (count === 1 ? NEXT_READ : null), afterFinishedAudit: true });
    expect(run.calls).toEqual({ login: 1, audit: 0, discovery: 1, read: 1, write: 0 });
    const [discovery] = run.discoveryRequests;
    expect(discovery?.jobId).toBe('job-discovery');
    expect(discovery?.chainedAuditRunDirectory).toBe(resolve(OUTPUT_DIRECTORY, AUDIT_RUN));
    expect(meaningful(run).map((message) => (message.type === 'RUN_STARTED' ? `RUN_STARTED:${message.runId}` : message.type)))
      .toEqual(['AUTH_STATE', `RUN_STARTED:${DISCOVERY_RUN}`, 'FINISHED', `RUN_STARTED:${READ_RUN}`, 'FINISHED']);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
  });

  // RS2（同じ設計書の D4）: 操作さがしの段は、ログインの形を問わず続きのための保存を書く（確かめの値は操作さがしの段の認証の SHA-256。連なりの最初の段の種類に
  // よらない）。止まった操作さがしの Run の続きの `START` は、その Run と前のジョブを、使えなければ新しい Run を始める続きとして渡す。
  it('always gives the discovery stage the checkpoint, and the Run of the stopped discovery stage as its continuation (RS2)', async () => {
    const checkpointIdentity = {
      authenticationSha256: workerAuthenticationDigestOf(SETUP, [ORIGIN], { jobKind: 'DISCOVERY', automatedLogin: null }),
      targetConfigSha256: targetConfigDigestOf(TARGET_CONFIG_BYTES),
    };
    const fromAudit = await runWorker({ reply: advancingParent });
    expect(fromAudit.discoveryRequests[0]?.checkpoint).toEqual({ identity: checkpointIdentity });
    const continued = await runWorker({
      reply: (count) => (count === 1 ? NEXT_READ : null), afterFinishedAudit: true, discoveryResume: { runDirectory: DISCOVERY_RUN, previousJobIds: ['job-0'] },
    });
    expect(continued.discoveryRequests[0]?.checkpoint).toEqual({
      identity: checkpointIdentity,
      resume: { runDirectory: resolve(OUTPUT_DIRECTORY, DISCOVERY_RUN), previousJobIds: ['job-0'], newRunWhenUnusable: true },
    });
  });

  it('does not start the next stage on CHAIN_END, and exits with the exit code of the finished stage', async () => {
    const run = await runWorker({ reply: () => CHAIN_END });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 0, read: 0 , write: 0 });
    expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
  });

  it('does not start the next stage after a stop during a stage, nor wait for the parent', async () => {
    const run = await runWorker({
      reply: advancingParent,
      duringAudit: (emit) => emit({ protocol: WORKER_PROTOCOL_VERSION, type: 'STOP', force: false }),
    });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 0, read: 0 , write: 0 });
    expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
  });

  it('does not start the next stage on a stop while it waits for the next stage', async () => {
    const run = await runWorker({ reply: () => ({ protocol: WORKER_PROTOCOL_VERSION, type: 'STOP', force: false }) });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 0, read: 0 , write: 0 });
    expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
  });

  it('ends without the next stage when the parent does not answer in time', async () => {
    const run = await runWorker({ reply: () => null, nextStageTimeoutMs: 50 });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 0, read: 0 , write: 0 });
    expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
  });

  it('fails the next stage when the latest state of the previous stage was not carried over (fail-closed)', async () => {
    const run = await runWorker({ reply: advancingParent, carryAudit: false });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 0, read: 0 , write: 0 });
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []))).toEqual(['UNEXPECTED_FAILURE']);
    expect(run.exitCode).toBe(FAILURE_EXIT_CODE);
  });

  it('treats NEXT_STAGE of another kind as a protocol violation', async () => {
    const run = await runWorker({ reply: () => NEXT_READ });
    expect(run.calls.read).toBe(0);
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []))).toEqual(['PROTOCOL_VIOLATION']);
  });

  it('treats NEXT_STAGE while the worker does not wait as a protocol violation', async () => {
    const run = await runWorker({ reply: advancingParent, duringAudit: (emit) => emit(NEXT_DISCOVERY) });
    expect(run.calls.discovery).toBe(0);
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []))).toEqual(['PROTOCOL_VIOLATION']);
  });
});

describe('audit worker session (OP-2): the write stages at the end of the chained run', () => {
  const nextWrite = (jobId: string, jobKind: 'WRITE_CREATE' | 'WRITE_UPDATE', write: Record<string, unknown>): Record<string, unknown> =>
    ({ protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId, jobKind, write });
  const recheckAllowed = { protocol: WORKER_PROTOCOL_VERSION, type: 'WRITE_RECHECK_RESULT', allowed: true, reason: null };

  /** 親: 発見 → READ → 登録 → 更新 → 終わり。 */
  const writingParent: ParentReply = (count) => {
    switch (count) {
      case 1: return NEXT_DISCOVERY;
      case 2: return NEXT_READ;
      case 3: return nextWrite('job-write-create', 'WRITE_CREATE', sampleStartWrite(ORIGIN));
      case 4: return nextWrite('job-write-update', 'WRITE_UPDATE', sampleStartUpdateWrite(ORIGIN));
      default: return CHAIN_END;
    }
  };

  /** 確かめ直しの依頼に許しを返す親の口を足した `runWorker`。 */
  const runWorkerWithRecheck = (options: Parameters<typeof runWorker>[0]): Promise<Run> =>
    runWorker({ ...options, onRecheck: (emit) => setImmediate(() => emit(recheckAllowed)) });

  it('runs a create and an update stage after the read stages with the one login, carrying the state, and recreates the recheck per stage', async () => {
    const run = await runWorkerWithRecheck({ reply: writingParent, writeStages: true });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 1, read: 1, write: 2 });
    // OP-H: 監査の段の報告に、この後に登録・更新するチェックした画面の数を渡す。
    expect(run.auditOptions).toEqual([{ startNew: false, plannedWriteScreenCount: CHECKED_SCREEN_COUNT }]);
    const [create, update] = run.writeRequests;
    expect(create?.jobId).toBe('job-write-create');
    expect(create?.authentication.initialState).toEqual(stateWith(READ_VALUE));
    expect(create?.stageCarry?.serviceRequestWindowMs).toEqual([4_000]);
    expect(update?.jobId).toBe('job-write-update');
    expect(update?.authentication.initialState).toEqual(stateWith(`${WRITE_VALUE}1`));
    // 段ごとに、確かめ直しの依頼 1 回と送信の報告 1 回。
    const types = meaningful(run).map(({ type }) => type);
    expect(types.filter((type) => type === 'WRITE_RECHECK_REQUEST')).toHaveLength(2);
    expect(types.filter((type) => type === 'WRITE_SUBMISSION')).toHaveLength(2);
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
    const ipc = JSON.stringify(run.sent);
    for (const marker of [LOGIN_VALUE, READ_VALUE, WRITE_VALUE]) {
      expect(ipc).not.toContain(marker);
    }
  });

  it('does not wait for a write stage without the write stages mark of START (ends after the last read stage)', async () => {
    const run = await runWorkerWithRecheck({ reply: writingParent, writeStages: false });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 1, read: 1, write: 0 });
    expect(run.auditOptions).toEqual([{ startNew: false }]);
    expect(meaningful(run).filter(({ type }) => type === 'FAILED')).toEqual([]);
  });

  it('rejects a write stage whose write specification does not pass the checks of START (an API origin START did not approve)', async () => {
    // `START` は承認したサービスの Origin を持たない。API の送り先の Origin の確かめは、`START` の確かめでだけ行える。
    const outside = sampleStartApiWrite(ORIGIN);
    const run = await runWorkerWithRecheck({
      reply: (count) => (count === 1 ? NEXT_DISCOVERY : count === 2 ? NEXT_READ : count === 3 ? nextWrite('job-write-x', 'WRITE_CREATE', outside) : CHAIN_END),
      writeStages: true,
    });
    expect(run.calls.write).toBe(0);
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []))).toEqual(['PROTOCOL_VIOLATION']);
  });

  it('can go to the write stages right after the discovery when there is no READ check (the parent skips it)', async () => {
    const run = await runWorkerWithRecheck({
      reply: (count) => (count === 1 ? NEXT_DISCOVERY : count === 2 ? nextWrite('job-write-create', 'WRITE_CREATE', sampleStartWrite(ORIGIN)) : CHAIN_END),
      writeStages: true,
    });
    expect(run.calls).toEqual({ login: 1, audit: 1, discovery: 1, read: 0, write: 1 });
  });

  // NL-2（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.2 の 3・4）: ログインなしの `START`（`setup` が null）は、ログインの段を呼ばず、空の状態から
  // 始める。`AUTH_STATE`（`AWAITING_LOGIN` を含む）は送らない。セッションの切れの path は持たない（null）。監査の段の除外は既定の危険な語だけ。段の間の状態の
  // 受け継ぎは、空の状態でも今のとおり（前の段の最新の状態から始める）。
  it('runs the chained run without a login: no login stage, no AUTH_STATE, an empty first state and no session lost path (NL-2)', async () => {
    const run = await runWorkerWithRecheck({ reply: writingParent, writeStages: true, noLogin: true });
    expect(run.calls).toEqual({ login: 0, audit: 1, discovery: 1, read: 1, write: 2 });
    const [auditDependencies] = run.auditDependencies;
    expect(auditDependencies?.authentication?.initialState).toEqual({ cookies: [], origins: [] });
    expect(auditDependencies?.authentication?.sessionLostPathPrefix).toBeNull();
    expect(auditDependencies?.authentication?.approvedTestOrigins).toEqual([ORIGIN]);
    expect(auditDependencies?.authentication?.auditExclusions).toMatchObject({ excludedPathPrefixes: [], auditPathPrefixes: [] });
    expect(auditDependencies?.authentication?.auditExclusions.dangerousTerms.length).toBeGreaterThan(0);
    expect(auditDependencies?.authentication?.auditStage).toBeUndefined();
    expect(auditDependencies?.navigationPacer).toBeDefined();
    // 段の間の状態の受け継ぎ（前の段の最新の状態）。
    expect(run.discoveryRequests[0]?.authentication.initialState).toEqual(stateWith(AUDIT_VALUE));
    expect(run.discoveryRequests[0]?.authentication.sessionLostPathPrefix).toBeNull();
    expect(run.readRequests[0]?.authentication.initialState).toEqual(stateWith(DISCOVERY_VALUE));
    expect(run.writeRequests[0]?.authentication.initialState).toEqual(stateWith(READ_VALUE));
    expect(run.writeRequests[1]?.authentication.initialState).toEqual(stateWith(`${WRITE_VALUE}1`));
    expect(run.writeRequests.map(({ authentication }) => authentication.sessionLostPathPrefix)).toEqual([null, null]);
    const types = meaningful(run).map(({ type }) => type);
    expect(types).not.toContain('AUTH_STATE');
    expect(types.filter((type) => type === 'WRITE_SUBMISSION')).toHaveLength(2);
    expect(types).not.toContain('FAILED');
    expect(run.exitCode).toBe(EXIT_CODES.COMPLETE);
    expect(run.sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  });

  it('runs a single audit job without a login from the empty state (NL-2)', async () => {
    const run = await runWorker({ reply: () => null, noLogin: true, chained: false });
    expect(run.calls).toEqual({ login: 0, audit: 1, discovery: 0, read: 0, write: 0 });
    expect(run.auditDependencies[0]?.authentication).toMatchObject({ initialState: { cookies: [], origins: [] }, sessionLostPathPrefix: null });
    expect(meaningful(run).map(({ type }) => type)).toEqual(['RUN_STARTED', 'FINISHED']);
  });

  it('fails without the login stage when the digest of the START without a login does not match (NL-2)', async () => {
    const run = await runWorkerWithRecheck({ reply: writingParent, writeStages: true, noLogin: true, digestOverride: 'f'.repeat(64) });
    expect(run.calls).toEqual({ login: 0, audit: 0, discovery: 0, read: 0, write: 0 });
    expect(meaningful(run).flatMap((message) => (message.type === 'FAILED' ? [message.reason] : []))).toEqual(['AUTH_SETUP_CHANGED']);
  });
});
