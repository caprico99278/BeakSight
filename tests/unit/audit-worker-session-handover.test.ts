// SWAP-2 B2（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: ワーカーの画面の区切りでの引き継ぎを、偽の IPC の口と偽の中核で確かめる。
// - `HANDOVER` は、今の点検の段のジョブの ID のときだけ受ける（違えば黙って無視。`START` の前は違反）。点検の段の始めに印を戻す。
// - 引き継ぎの口（`handover`）を中核に渡すのは、ログインなし・公開・自動ログインの点検（連鎖の有無を問わない）。渡さない場合を 1 つずつ確かめる。
// - 引き継いだ（`taken`）Run だけ、`FINISHED.handedOver` を送り、次の段を待たずに終わる。`STOP` と同時なら付けない。
// - `START.resumeRunId` を中核の指定にそのまま渡す。
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditRunDependencies, AuditRunOptions, AuditRunOutcome } from '../../src/orchestration/audit-run.js';
import { EXIT_CODES, FAILURE_EXIT_CODE } from '../../src/core/exit-codes.js';
import type { AuditConfig } from '../../src/config/types.js';
import type { AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import {
  WORKER_PROTOCOL_VERSION,
  targetConfigDigestOf,
  validateWorkerToParentMessage,
  workerAuthenticationDigestOf,
  type WorkerStartAutomatedLogin,
  type WorkerToParentMessage,
} from '../../src/control/worker-protocol.js';
import type { IncompleteReasonCode, RunId, RunStatus } from '../../src/core/contracts.js';
import type { RunHandoverPort } from '../../src/orchestration/run-coordinator.js';
import type { RunSummaryView } from '../../src/report/view-model.js';
import { startAuditWorker, type AuditWorker } from '../../src/worker/audit-worker-session.js';
import type { DiscoveryRunOutcome } from '../../src/worker/discovery-run.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import { createTestConfig } from '../helpers/test-config.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const ORIGIN = 'http://127.0.0.1:4173';
const TARGET_CONFIG_PATH = 'local/targets/example-handover.json';
const TARGET_CONFIG_BYTES = new TextEncoder().encode('{"target":{"id":"example-handover"}}');
const OUTPUT_DIRECTORY = resolve('worker-session-handover-output');
const RUN_ID = 'RUN-20261130010000' as RunId;
const DISCOVERY_RUN = 'RUN-20261130010100' as RunId;
const JOB_ID = 'job-audit';
const CHAIN = { stages: ['AUDIT', 'DISCOVERY', 'READ_CHECK'] };

const STATE = { cookies: [], origins: [] };
const AUTOMATED_LOGIN: WorkerStartAutomatedLogin = Object.freeze({ credentialRevision: 2, credentialRoot: resolve('example-credential-root') });
const SETUP: AuthSetup = Object.freeze({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: 'example-handover',
  profileRevision: 1,
  loginStartUrl: `${ORIGIN}/login`,
  loginPostEndpoints: [{ origin: ORIGIN, path: '/login' }],
  successCondition: { pathPrefix: '/admin', selector: '#admin-ok' },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin'],
  maxLoginAttempts: 1,
  allowedIdpOrigins: [],
  automatedLogin: {
    usernameSelector: '#user',
    passwordSelector: '#pass',
    submitSelector: '#go',
    failureConditions: { invalidCredentials: { pathPrefix: '/login', selector: '#login-failed' }, accountLocked: null, mfaRequired: null, credentialExpired: null },
  },
});

type Login = 'public' | 'none' | 'manual' | 'automated';

/** ログインの方式ごとの認証の指定（公開の監査は持たない）。 */
const authenticationOf = (login: Login): Record<string, unknown> | undefined => {
  if (login === 'public') {
    return undefined;
  }
  const setup = login === 'none' ? null : login === 'manual' ? { ...SETUP, automatedLogin: null } : SETUP;
  const automatedLogin = login === 'automated' ? AUTOMATED_LOGIN : null;
  return {
    setup,
    approvedTestOrigins: [ORIGIN],
    authenticationSha256: workerAuthenticationDigestOf(setup, [ORIGIN], { jobKind: 'AUDIT', automatedLogin }),
    ...(automatedLogin === null ? {} : { automatedLogin }),
  };
};

const startOf = (login: Login, extra: Record<string, unknown> = {}): Record<string, unknown> => {
  const authentication = authenticationOf(login);
  return {
    protocol: WORKER_PROTOCOL_VERSION, type: 'START', jobId: JOB_ID, jobKind: 'AUDIT', targetConfigPath: TARGET_CONFIG_PATH, startNew: false,
    targetConfigSha256: targetConfigDigestOf(TARGET_CONFIG_BYTES),
    ...(authentication === undefined ? {} : { authentication }),
    ...extra,
  };
};

const ran = (codes: readonly IncompleteReasonCode[] = ['RUN_INTERRUPTED'], runStatus: RunStatus = 'PARTIAL'): AuditRunOutcome => ({
  kind: 'RAN',
  runId: RUN_ID,
  runDirectory: resolve(OUTPUT_DIRECTORY, RUN_ID),
  runStatus,
  exitCode: EXIT_CODES[runStatus],
  resumeDecision: { kind: 'NEW_RUN' },
  notices: [],
  summary: { incompleteReasons: codes.map((code) => ({ code })) } as unknown as RunSummaryView,
  checkpointWarnings: [],
});

const discovered: DiscoveryRunOutcome = {
  kind: 'RAN', runId: DISCOVERY_RUN, runDirectory: resolve(OUTPUT_DIRECTORY, DISCOVERY_RUN), runStatus: 'COMPLETE', exitCode: EXIT_CODES.COMPLETE,
  summary: { pagesRead: 1, pagesNotRead: 0, candidates: 0 }, endReason: 'COMPLETED',
};

const handover = (jobId = JOB_ID): Record<string, unknown> => ({ protocol: WORKER_PROTOCOL_VERSION, type: 'HANDOVER', jobId });
const STOP = { protocol: WORKER_PROTOCOL_VERSION, type: 'STOP', force: false };
const CHAIN_END = { protocol: WORKER_PROTOCOL_VERSION, type: 'CHAIN_END' };

type Emit = (value: unknown) => void;
interface AuditCall {
  /** 点検の段の回数（1 から）。 */
  readonly count: number;
  readonly port: RunHandoverPort | undefined;
  readonly emit: Emit;
  /** セッションの切れを知らせる。 */
  readonly loseSession: () => void;
}
interface Run {
  readonly sent: readonly WorkerToParentMessage[];
  readonly exitCode: number;
  readonly ports: readonly (RunHandoverPort | undefined)[];
  readonly options: readonly AuditRunOptions[];
  readonly discoveryRuns: number;
}

const workers: AuditWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) {
    worker.dispose();
  }
});

async function runWorker(
  start: Record<string, unknown>,
  audit: (call: AuditCall) => AuditRunOutcome,
  settings: {
    readonly crawl?: Partial<AuditConfig['crawl']>;
    /** 途中の段の `FINISHED` を受けた親の返事。 */
    readonly reply?: (finished: number) => Record<string, unknown>;
    readonly beforeStart?: (emit: Emit) => void;
    readonly duringDiscovery?: (emit: Emit) => void;
  } = {},
): Promise<Run> {
  const sent: WorkerToParentMessage[] = [];
  const listeners: Emit[] = [];
  const emit: Emit = (value) => listeners.forEach((listener) => listener(value));
  const ports: (RunHandoverPort | undefined)[] = [];
  const options: AuditRunOptions[] = [];
  let finished = 0;
  let discoveryRuns = 0;
  const worker = startAuditWorker({
    channel: {
      send: (message) => {
        sent.push(message);
        if (message.type === 'FINISHED') {
          finished += 1;
          const reply = settings.reply?.(finished);
          if (reply !== undefined) {
            setImmediate(() => emit(reply));
          }
        }
        return Promise.resolve(true);
      },
      onMessage: (listener) => {
        listeners.push(listener);
      },
      onDisconnect: () => undefined,
    },
    stderr: { write: () => Promise.resolve() },
    exit: () => undefined,
    loadConfig: () => Promise.resolve(createTestConfig(ORIGIN, '/admin', { output: { directory: OUTPUT_DIRECTORY }, crawl: settings.crawl ?? {} })),
    readTargetConfig: () => Promise.resolve(TARGET_CONFIG_BYTES),
    executeAuditRun: async (_config, dependencies: AuditRunDependencies, runOptions, observer) => {
      ports.push(dependencies.handover);
      options.push(runOptions);
      dependencies.stageCarry?.record({
        latestState: STATE, serviceRequestWindowMs: [], navigation: { lastNavigationStartedAtMs: null, stageEndedAtMs: Date.now(), minIntervalMs: 0 },
      });
      return audit({
        count: ports.length,
        port: dependencies.handover,
        emit,
        loseSession: () => observer.onNotice?.({ kind: 'AUTH_SESSION_LOST', url: `${ORIGIN}/admin/list` }),
      });
    },
    executeDiscovery: async (_request, observer) => {
      discoveryRuns += 1;
      observer.onRunStarted({ runId: DISCOVERY_RUN, runDirectory: resolve(OUTPUT_DIRECTORY, DISCOVERY_RUN) });
      settings.duringDiscovery?.(emit);
      return discovered;
    },
    executeReadCheck: () => Promise.reject(new Error('not used')),
    runDependencies: { launchBrowser: () => Promise.reject(new Error('not used')), clock: SYSTEM_CLOCK },
    runLoginStage: () => Promise.resolve({ kind: 'AUTHENTICATED', state: STATE }),
    runAutomatedLoginStage: () => Promise.resolve({ kind: 'AUTHENTICATED', state: STATE }),
    startTimeoutMs: 2_000,
    heartbeatIntervalMs: 1_000,
  });
  workers.push(worker);
  settings.beforeStart?.(emit);
  emit(start);
  const exitCode = await worker.exited;
  expect(sent.every((message) => validateWorkerToParentMessage(message).ok)).toBe(true);
  return { sent, exitCode, ports, options, discoveryRuns };
}

const finishedOf = (run: Run): readonly Extract<WorkerToParentMessage, { readonly type: 'FINISHED' }>[] =>
  run.sent.flatMap((message) => (message.type === 'FINISHED' ? [message] : []));

/** 求めを受けたら引き継ぐ点検（Run Coordinator の取得の口の代わり）。 */
const takeIfRequested = ({ port }: AuditCall): AuditRunOutcome => {
  if (port?.requested() !== true) {
    return ran(['MAX_PAGES_REACHED']);
  }
  port.taken();
  return ran();
};

describe('SWAP-2 B2: taking the handover', () => {
  it.each<[string, Login, Record<string, unknown>]>([
    ['a public audit', 'public', {}],
    ['an audit without a login', 'none', {}],
    ['an audit with the automated login', 'automated', {}],
    ['the audit stage of a chained run without a login', 'none', { chain: CHAIN }],
    ['the audit stage of a chained run with the automated login', 'automated', { chain: CHAIN }],
  ])('%s: ends with the mark and does not wait for the next stage', async (_name, login, extra) => {
    const run = await runWorker(startOf(login, extra), (call) => {
      expect(call.port?.requested()).toBe(false);
      call.emit(handover());
      return takeIfRequested(call);
    });
    expect(finishedOf(run)).toEqual([expect.objectContaining({ handedOver: true, incompleteReasonCodes: ['RUN_INTERRUPTED'] })]);
    expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
    expect(run.discoveryRuns).toBe(0);
  });

  it('sends no mark (and no reason codes outside a chained run) when the Run did not take the handover', async () => {
    const run = await runWorker(startOf('public'), (call) => {
      call.emit(handover());
      return ran();
    });
    const [finished] = finishedOf(run);
    expect(finished).not.toHaveProperty('handedOver');
    expect(finished).not.toHaveProperty('incompleteReasonCodes');
  });

  it('sends no mark for a stop that arrived at the same time', async () => {
    for (const extra of [{}, { chain: CHAIN }]) {
      const run = await runWorker(startOf('none', extra), (call) => {
        call.emit(handover());
        const outcome = takeIfRequested(call);
        call.emit(STOP);
        return outcome;
      });
      expect(finishedOf(run)).toHaveLength(1);
      expect(finishedOf(run)[0]).not.toHaveProperty('handedOver');
      expect(run.exitCode).toBe(EXIT_CODES.PARTIAL);
    }
  });

  it.each<[string, AuditRunOutcome]>([
    ['the Run was not executed', { kind: 'RUN_ACTIVE', exitCode: EXIT_CODES.RUN_UNAVAILABLE }],
    ['the Run was aborted by a safety violation', ran(['RUN_INTERRUPTED', 'SAFETY_INVARIANT_VIOLATION'], 'ABORTED_BY_SAFETY')],
    ['the Run has no reason of the interruption', ran(['MAX_PAGES_REACHED'])],
  ])('sends no mark when %s', async (_name, outcome) => {
    const run = await runWorker(startOf('public'), (call) => {
      call.port?.taken();
      return outcome;
    });
    expect(finishedOf(run)).toHaveLength(1);
    expect(finishedOf(run)[0]).not.toHaveProperty('handedOver');
  });
});

describe('SWAP-2 B2: ignoring HANDOVER', () => {
  it('is a violation before START', async () => {
    const run = await runWorker(startOf('public'), () => ran(), { beforeStart: (emit) => emit(handover()) });
    expect(run.sent.find(({ type }) => type === 'FAILED')).toMatchObject({ reason: 'PROTOCOL_VIOLATION' });
    expect(run.exitCode).toBe(FAILURE_EXIT_CODE);
    expect(run.ports).toEqual([]);
  });

  it('ignores the id of another job', async () => {
    const run = await runWorker(startOf('public'), (call) => {
      call.emit(handover('job-other'));
      return takeIfRequested(call);
    });
    expect(finishedOf(run)[0]).not.toHaveProperty('handedOver');
    expect(run.sent.some(({ type }) => type === 'FAILED')).toBe(false);
  });

  it('ignores HANDOVER after the audit stage and in another stage', async () => {
    const run = await runWorker(startOf('none', { chain: CHAIN }), () => ran([]), {
      reply: (finished) => (finished === 1
        ? { protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-discovery', jobKind: 'DISCOVERY' }
        : CHAIN_END),
      duringDiscovery: (emit) => {
        emit(handover());
        emit(handover('job-discovery'));
      },
    });
    expect(run.discoveryRuns).toBe(1);
    expect(finishedOf(run)).toHaveLength(2);
    expect(finishedOf(run).some((message) => 'handedOver' in message)).toBe(false);
    expect(run.sent.some(({ type }) => type === 'FAILED')).toBe(false);
  });
});

describe('SWAP-2 B2: the runs without the handover port', () => {
  it.each<[string, Login, Partial<AuditConfig['crawl']>]>([
    ['a Run with a time limit', 'public', { maxRuntimeMs: 60_000 }],
    ['the manual login', 'manual', {}],
  ])('%s', async (_name, login, crawl) => {
    for (const extra of login === 'public' ? [{}] : [{}, { chain: CHAIN }]) {
      const run = await runWorker(startOf(login, extra), (call) => {
        call.emit(handover());
        return takeIfRequested(call);
      }, { crawl, reply: () => CHAIN_END });
      expect(run.ports).toEqual([undefined]);
      expect(finishedOf(run)[0]).not.toHaveProperty('handedOver');
      expect(run.sent.some(({ type }) => type === 'FAILED')).toBe(false);
    }
  });

  it('the audit that signed in again, and it forgets the request of the stage before', async () => {
    const run = await runWorker(startOf('automated', { chain: CHAIN }), (call) => {
      if (call.count === 1) {
        call.emit(handover());
        call.loseSession();
        return ran(['AUTH_SESSION_LOST']);
      }
      call.emit(handover('job-relogin'));
      return takeIfRequested(call);
    }, {
      reply: (finished) => (finished === 1
        ? { protocol: WORKER_PROTOCOL_VERSION, type: 'RELOGIN_STAGE', jobId: 'job-relogin', jobKind: 'AUDIT', count: 1 }
        : CHAIN_END),
    });
    expect(run.ports).toEqual([expect.anything(), undefined]);
    expect(finishedOf(run).some((message) => 'handedOver' in message)).toBe(false);
  });
});

describe('SWAP-2 B2: START.resumeRunId', () => {
  it.each<[string, Record<string, unknown>]>([['an audit', {}], ['the audit stage of a chained run', { chain: CHAIN }]])('%s: passes it to the audit core', async (_name, extra) => {
    const run = await runWorker(startOf('none', { ...extra, resumeRunId: RUN_ID }), () => ran(), { reply: () => CHAIN_END });
    expect(run.options).toEqual([{ startNew: false, resumeRunId: RUN_ID }]);
  });
});
