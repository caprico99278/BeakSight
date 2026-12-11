// PERF-06 の L7（設計書 `doc/design/2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 5 章）: 本物のジョブの管理（`AuditJobManager`。親の `discoveryLaneLogin` を
// 入にした依存の注入）と、本物のワーカーの流れ（`startAuditWorker`。点検 → 操作のさがし → READ の段の連鎖、自動ログイン、2 本目のログイン）を、同じ process の中で
// つないで 1 回のまとめて実行を動かす（テストの補助。テストのファイルではない）。
// - ワーカーは fork せず、ジョブの管理の fork の口に、同じ process の中のワーカーへ IPC を写す偽の子の process を渡す（メッセージは JSON で写し、次の回の事象で
//   届ける）。製品のワーカーの組み立てには並列度の口がないので、操作のさがしと READ の流れの並列度は、ここで依存として渡す（製品に利用者の口を作らない）。
// - 自動ログインの間隔（5 分）: 点検の段の `FINISHED` を親に届ける前に、親の時計（`now`）を間隔より進める（2 本目のログインの確かめを通すため。待たない）。
// - 記録: 親とワーカーのメッセージ、操作のさがしの Run のディレクトリ、READ の段が 2 系列を受けたか。
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Browser } from 'playwright';
import { executeAuditRun } from '../../src/orchestration/audit-run.js';
import { loadConfig } from '../../src/config/load-config.js';
import { AUTH_SETUP_SCHEMA_VERSION_3, AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS, type AuthSetupV3 } from '../../src/control/auth/auth-setup-contracts.js';
import { MIN_PROFILE_REVISION, SITE_PROFILE_SCHEMA_VERSION, type SiteProfile } from '../../src/control/contracts.js';
import { createAuditJobManager, type AuditJobManager, type AuditWorkerForker } from '../../src/control/job/audit-job-manager.js';
import { AUTO_LOGIN_MIN_INTERVAL_MS } from '../../src/control/job/auto-login-limits.js';
import { FINAL_AUDIT_JOB_STATES } from '../../src/control/job/job-records.js';
import { createReadCheck } from '../../src/control/job/read-check-store.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { openTabContextOwner } from '../../src/orchestration/tab-owner-stage.js';
import type { StageChainView } from '../../src/control/job/stage-chain-policy.js';
import type { ProfileValidationContext } from '../../src/control/profile-policy.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile } from '../../src/control/store/profile-store.js';
import type { WorkerToParentMessage } from '../../src/control/worker-protocol.js';
import { AUDIT_SEND_PASS_EXCEPT_DELETE } from '../../src/core/audit-send-policy.js';
import type { DebugTimingSwitch } from '../../src/core/debug-timing.js';
import { wait } from '../../src/core/deadline.js';
import { startAuditWorker, type WorkerChannel } from '../../src/worker/audit-worker-session.js';
import { runAutomatedLoginStage } from '../../src/worker/automated-login.js';
import { executeDiscoveryRun } from '../../src/worker/discovery-run.js';
import { executeReadCheckRun } from '../../src/worker/read-check-run.js';
import { ENOUGH_MACHINE_MEMORY } from './job-test-support.js';
import {
  LANE_LOGIN_FIELDS,
  LANE_LOGIN_GRANTS,
  LANE_LOGIN_PATHS,
  LANE_LOGIN_SERVICE_PATHS,
  LANE_LOGIN_STORAGE_KEY,
  LANE_LOGIN_SUCCESS_SELECTOR,
  type LaneLoginSite,
} from './lane-login-site.js';
import { cliTargetConfig } from './run-harness.js';
import { createTestConfig } from './test-config.js';
import { createTestCredentialStore } from './test-credential-store.js';
import { TEST_OBSERVATION_WINDOWS } from './test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const PROFILE_ID = 'example-lane-login';
const TARGET_PATH = 'local/targets/example-lane-login.json';
const OUTPUT_DIRECTORY = 'lane-login-output';
/** 読み込みの最小の間隔（ms。ループバックの fixture なので短い値）。 */
export const LANE_LOGIN_INTERVAL_MS = 200;
/** まとめて実行の終わりを待つ上限と、読み直す間隔（ms）。 */
const CHAIN_WAIT_LIMIT_MS = 300_000;
const CHAIN_WAIT_POLL_MS = 100;
/** 親の時計を進める長さ（自動ログインの間隔より 1 分長い）。 */
const CLOCK_SKIP_MS = AUTO_LOGIN_MIN_INTERVAL_MS + 60_000;
/** READ の確かめの定義の対象の画面。 */
const READ_CHECK_PATHS = ['/p/a', '/p/b'] as const;

export interface LaneLoginChainOptions {
  readonly site: LaneLoginSite;
  readonly workDirectory: string;
  readonly launch: () => Promise<Browser>;
  /** 親の `discoveryLaneLogin`（2 本目のログインを許すか）。 */
  readonly laneLogin: boolean;
  /** 操作のさがしと READ の段に求める並列度（依存の注入）。 */
  readonly parallelism: number;
  /** DEF-340: READ の確かめの定義を、画面ごとにこの数だけ作る（同じ画面の続けての読み込み。省略は 1）。 */
  readonly readCheckRepeats?: number;
  /** PERF-AUTH T9: 点検の段だけのジョブ（`startAuditJob`）にする。 */
  readonly auditOnly?: boolean;
  /** PERF-AUTH T9: 点検の段の並列度（`RunCoordinatorDependencies.pageWorkParallelism`。依存の注入。省略は 1）。 */
  readonly auditParallelism?: number;
  /** PERF-AUTH T9: 幅の走査の幅（省略は走査しない）。 */
  readonly stressWidths?: readonly number[];
  /** PERF-08 の 8-M: 測りの記録の入切を読む口（点検の段と操作のさがしの段へ別に渡す。依存の注入。省略は切）。 */
  readonly debugTimingSwitches?: { readonly audit: DebugTimingSwitch; readonly discovery: DebugTimingSwitch };
  /** PERF-08 の 8-M: 親とワーカーのメッセージを送った時刻を知らせる口（省略は知らせない）。 */
  readonly onMessage?: (from: 'parent' | 'worker', type: string, atMs: number) => void;
  /** DEF-428: 場面の後始末で止める口（止めると終わりを待たずに誤りにし、ジョブの管理を閉じる。次の場面が管理を作れるように）。 */
  readonly signal?: AbortSignal;
}

/** PERF-AUTH T9: 点検の段の 1 回の実行（Run Coordinator 1 つ）で、段の持ち主のタブを開いた数。 */
export interface AuditExecutionTabs {
  readonly tabOwners: number;
  readonly tabs: number;
}

export interface LaneLoginChainRun {
  /** まとめて実行の記録（点検の段だけのジョブは null）。 */
  readonly chain: StageChainView | null;
  readonly jobStates: readonly string[];
  readonly parentMessages: readonly Record<string, unknown>[];
  readonly workerMessages: readonly WorkerToParentMessage[];
  /** 操作のさがしの段の Run のディレクトリ（動かなければ null）。 */
  readonly discoveryRunDirectory: string | null;
  /** READ の段が 2 系列の持ち越しを受けたか（段がなければ null）。 */
  readonly readCheckSeriesCarried: boolean | null;
  /** PERF-AUTH T9: 点検の段の Run のディレクトリ（動かなければ null）。 */
  readonly auditRunDirectory: string | null;
  /** PERF-AUTH T9: 点検の段の実行ごとの、段の持ち主のタブの数（ログインし直しの後の実行を含む）。 */
  readonly auditExecutions: readonly AuditExecutionTabs[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** まとめて実行を 1 回動かす（管理データ・資格情報・出力先は `workDirectory` の下）。 */
export async function runLaneLoginChain(options: LaneLoginChainOptions): Promise<LaneLoginChainRun> {
  const { site, workDirectory, launch, parallelism } = options;
  const outputDirectory = join(workDirectory, OUTPUT_DIRECTORY);
  const fileConfig = cliTargetConfig('example-lane-login', site.appOrigin, LANE_LOGIN_PATHS.home, {
    crawl: { minNavigationIntervalMs: LANE_LOGIN_INTERVAL_MS },
    audit: { screenshots: false, performance: false, sendPolicy: AUDIT_SEND_PASS_EXCEPT_DELETE },
    output: { directory: outputDirectory },
    ...(options.stressWidths === undefined ? {} : { viewports: { stressWidths: options.stressWidths } }),
  });
  mkdirSync(dirname(join(workDirectory, TARGET_PATH)), { recursive: true });
  writeFileSync(join(workDirectory, TARGET_PATH), JSON.stringify(fileConfig), 'utf8');
  const context: ProfileValidationContext = { targetConfig: createTestConfig(site.appOrigin, LANE_LOGIN_PATHS.home, { output: { directory: outputDirectory } }) };
  const resolveContext = (path: string): ProfileValidationContext | undefined => (path === TARGET_PATH ? context : undefined);
  const profile: SiteProfile = {
    schemaVersion: SITE_PROFILE_SCHEMA_VERSION, profileId: PROFILE_ID, revision: MIN_PROFILE_REVISION, targetConfigPath: TARGET_PATH,
    environment: 'TEST', mode: 'TEST_AUTH_PASSIVE', auth: 'AUTOMATED_LOGIN', approvedTestOrigins: [site.appOrigin],
    approvedServiceOrigins: [site.serviceOrigin], environmentEvidenceRef: 'evidence/example-lane-login/isolation-check-1',
  };
  const setup: AuthSetupV3 = {
    schemaVersion: AUTH_SETUP_SCHEMA_VERSION_3, profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION,
    loginStartUrl: `${site.appOrigin}${LANE_LOGIN_PATHS.login}`, loginPostEndpoints: [],
    successCondition: { pathPrefix: LANE_LOGIN_PATHS.home, selector: LANE_LOGIN_SUCCESS_SELECTOR },
    sessionLostCondition: { pathPrefix: LANE_LOGIN_PATHS.login }, excludedPaths: [], auditPathPrefixes: [],
    maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS, allowedIdpOrigins: [],
    automatedLogin: {
      usernameSelector: LANE_LOGIN_FIELDS.username, passwordSelector: LANE_LOGIN_FIELDS.password, submitSelector: LANE_LOGIN_FIELDS.submit,
      failureConditions: { invalidCredentials: null, accountLocked: null, mfaRequired: null, credentialExpired: null },
    },
    loginTransport: 'SCRIPT_REQUEST',
    scriptLogin: { origin: site.serviceOrigin, path: LANE_LOGIN_SERVICE_PATHS.token, requiredQuery: [{ name: 'grant_type', value: LANE_LOGIN_GRANTS.password }] },
    loginSideRequests: [],
    successStorageKey: { origin: site.appOrigin, ...LANE_LOGIN_STORAGE_KEY },
  };
  const database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  const credentials = await createTestCredentialStore();
  let manager: AuditJobManager | undefined;
  try {
    const created = createProfile(database, profile, { resolveContext });
    if (!created.ok) throw new Error(`the profile was refused: ${JSON.stringify(created)}`);
    const saved = saveAuthSetup(database, setup, { resolveContext });
    if (!saved.ok) throw new Error(`the auth setup was refused: ${JSON.stringify(saved)}`);
    await credentials.store.register({ profileId: PROFILE_ID, loginOrigin: site.appOrigin, ...site.credentials });
    const readCheckPaths = READ_CHECK_PATHS.flatMap((path) => Array.from({ length: options.readCheckRepeats ?? 1 }, () => path));
    for (const [index, path] of readCheckPaths.entries()) {
      const read = createReadCheck(database, {
        readCheckId: `read-${String(index)}`, profileId: PROFILE_ID,
        definition: { targetPagePath: path, parameters: {}, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] }, at: '20261126000000',
      });
      if (!read.ok) throw new Error(`the read check was refused: ${JSON.stringify(read)}`);
    }
    const parentMessages: Record<string, unknown>[] = [];
    const workerMessages: WorkerToParentMessage[] = [];
    const captured: { discoveryRunDirectory: string | null; readCheckSeriesCarried: boolean | null } = { discoveryRunDirectory: null, readCheckSeriesCarried: null };
    const auditExecutions: { tabOwners: number; tabs: number }[] = [];
    let clockSkipMs = 0;
    const forkWorker: AuditWorkerForker = () => {
      const child = new EventEmitter() as EventEmitter & { pid: number; connected: boolean; exitCode: number | null; signalCode: NodeJS.Signals | null };
      Object.assign(child, { pid: process.pid, connected: true, exitCode: null, signalCode: null });
      const workerListeners: ((value: unknown) => void)[] = [];
      let finished = false;
      let dispose: () => void = () => undefined;
      const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (finished) return;
        finished = true;
        Object.assign(child, { connected: false, exitCode: code, signalCode: signal });
        setImmediate(() => {
          child.emit('exit', code, signal);
          child.emit('disconnect');
          child.emit('close', code, signal);
          dispose();
        });
      };
      Object.assign(child, {
        send: (message: unknown, callback?: (error: Error | null) => void): boolean => {
          parentMessages.push(clone(message) as Record<string, unknown>);
          options.onMessage?.('parent', String((message as { type?: unknown }).type), Date.now());
          setImmediate(() => { for (const listener of workerListeners) listener(clone(message)); });
          callback?.(null);
          return true;
        },
        kill: (): boolean => {
          finish(null, 'SIGTERM');
          return true;
        },
        disconnect: (): void => undefined,
      });
      const channel: WorkerChannel = {
        send: async (message) => {
          if (finished) return false;
          workerMessages.push(message);
          options.onMessage?.('worker', message.type, Date.now());
          // 点検の段の終わりを届ける前に、親の時計を自動ログインの間隔より進める。
          if (message.type === 'FINISHED' && clockSkipMs === 0) clockSkipMs = CLOCK_SKIP_MS;
          setImmediate(() => child.emit('message', clone(message)));
          return true;
        },
        onMessage: (listener) => { workerListeners.push(listener); },
        onDisconnect: () => undefined,
      };
      const worker = startAuditWorker({
        channel,
        stderr: { write: async () => undefined },
        exit: (code) => finish(code, null),
        loadConfig: (path, overrides) => loadConfig(join(workDirectory, path), overrides),
        readTargetConfig: async (path) => new Uint8Array(await readFile(join(workDirectory, path))),
        executeAuditRun,
        runDependencies: {
          launchBrowser: launch, clock: SYSTEM_CLOCK, observationWindows: TEST_OBSERVATION_WINDOWS,
          ...(options.debugTimingSwitches === undefined ? {} : { debugTimingSwitch: options.debugTimingSwitches.audit }),
          // PERF-AUTH T9: 点検の段の並列度（依存の注入）と、実行ごとの段の持ち主のタブの数（本物の持ち主を包んで数えるだけ）。
          createRunCoordinator: (dependencies) => {
            const execution = { tabOwners: 0, tabs: 0 };
            auditExecutions.push(execution);
            return new RunCoordinator({
              ...dependencies,
              pageWorkParallelism: options.auditParallelism ?? 1,
              openTabContextOwner: async (ownerOptions) => {
                execution.tabOwners += 1;
                const owner = await openTabContextOwner(ownerOptions);
                return {
                  openTab: (viewport, role, work) => {
                    execution.tabs += 1;
                    return owner.openTab(viewport, role, work);
                  },
                  readSessionKey: () => owner.readSessionKey(),
                  close: () => owner.close(),
                };
              },
            });
          },
        },
        runAutomatedLoginStage: (request) => runAutomatedLoginStage({
          config: request.config, setup: request.setup, approvedTestOrigins: request.approvedTestOrigins,
          approvedServiceOrigins: request.approvedServiceOrigins, expectedCredentialRevision: request.automatedLogin.credentialRevision,
          readCredentialMetadata: async () => credentials.store.readMetadata(PROFILE_ID),
          readCredential: async () => credentials.store.decrypt(PROFILE_ID, site.appOrigin),
          signal: request.signal, navigationPacer: request.navigationPacer,
        }, { launchAutomatedLoginBrowser: launch }),
        executeDiscovery: async (request, observer) => {
          const outcome = await executeDiscoveryRun({
            ...request, discoveryParallelism: parallelism, observationWindows: TEST_OBSERVATION_WINDOWS,
            ...(options.debugTimingSwitches === undefined ? {} : { debugTimingSwitch: options.debugTimingSwitches.discovery }),
          }, observer);
          captured.discoveryRunDirectory = outcome.kind === 'RAN' ? outcome.runDirectory : null;
          return outcome;
        },
        executeReadCheck: async (request, observer) => {
          captured.readCheckSeriesCarried = request.laneSeriesSeed !== undefined;
          return executeReadCheckRun({ ...request, readCheckParallelism: parallelism }, observer);
        },
      });
      dispose = () => worker.dispose();
      return child as unknown as ChildProcess;
    };
    // ジョブの管理は入口のファイルがあるかを確かめてから fork の口を呼ぶ（中身は読まない）。
    const workerPath = join(workDirectory, 'in-process-worker.js');
    writeFileSync(workerPath, '// the worker runs in the test process\n', 'utf8');
    manager = createAuditJobManager({
      database, repositoryRoot: workDirectory, workerPath, resolveContext,
      now: () => new Date(Date.now() + clockSkipMs), forkWorker, credentials: { root: credentials.root, store: credentials.store },
      discoveryLaneLogin: options.laneLogin, machineMemory: () => ENOUGH_MACHINE_MEMORY,
    });
    const startRequest = { profileId: PROFILE_ID, expectedRevision: MIN_PROFILE_REVISION, startNew: false };
    const started = options.auditOnly === true ? await manager.startAuditJob({ ...startRequest, startNew: true }) : await manager.startStageChain(startRequest);
    if (!started.ok) throw new Error(`the chain did not start: ${JSON.stringify(started)}`);
    const deadline = Date.now() + CHAIN_WAIT_LIMIT_MS;
    const ended = (): boolean => {
      if (manager === undefined || manager.runningWorkerCount() > 0) return false;
      if (options.auditOnly === true) return FINAL_AUDIT_JOB_STATES.some((state) => state === manager?.getAuditJob(started.job.jobId)?.state);
      const current = manager.getStageChainOfJob(started.job.jobId);
      return current !== null && current.state !== 'RUNNING';
    };
    while (!ended()) {
      if (Date.now() > deadline) throw new Error(`the chain did not end: ${JSON.stringify(manager.listAuditJobs())}`);
      if (options.signal?.aborted === true) throw new Error('the chain was stopped before its end');
      await wait(CHAIN_WAIT_POLL_MS);
    }
    const chain = manager.getStageChainOfJob(started.job.jobId);
    const jobs = [...manager.listAuditJobs()].reverse();
    const jobStates = jobs.map((job) => `${job.jobKind} ${job.state} ${String(job.resultRunStatus)}`);
    const auditRun = jobs.find(({ jobKind }) => jobKind === 'AUDIT')?.runDirectory ?? null;
    return {
      chain, jobStates, parentMessages, workerMessages, ...captured,
      auditRunDirectory: auditRun === null ? null : join(outputDirectory, auditRun), auditExecutions,
    };
  } finally {
    await manager?.close();
    closeControlDatabase(database);
    await credentials.remove();
  }
}
