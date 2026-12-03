// SWAP-2 束 C2a（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: ログインなしの点検の、画面の区切りでの引き継ぎの親の側（`HANDOVER` を
// 送る条件、`FINISHED.handedOver` を受けた後に同じジョブの行のまま新しい版で続けること、続けない場合の終わり方）。ワーカーは偽の子の process（fork しない）。
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_PROFILE_REVISION, SITE_PROFILE_SCHEMA_VERSION, type SiteProfile } from '../../src/control/contracts.js';
import type { AuditJobManager, AuditJobStartResult, AuditJobTiming, AuditWorkerVersions } from '../../src/control/job/audit-job-manager.js';
import type { ProfileValidationContext } from '../../src/control/profile-policy.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile, readProfileDisplaySettings, retireProfile, saveProfileDisplaySettings } from '../../src/control/store/profile-store.js';
import { validateParentToWorkerMessage } from '../../src/control/worker-protocol.js';
import { automatedFormLoginSetupOf } from '../helpers/auth-setup-samples.js';
import { FakeWorkerChild } from '../helpers/fake-worker-child.js';
import { createFakeWorkerJobManager, isJobEnded, waitForJob } from '../helpers/job-test-support.js';
import { createTestConfig } from '../helpers/test-config.js';
import { createTestCredentialStore, type TestCredentialStore } from '../helpers/test-credential-store.js';
import {
  DRIFTED_CONTEXT,
  PUBLIC_TARGET_PATH,
  SECOND_PUBLIC_TARGET_PATH,
  TEST_ORIGIN,
  TEST_TARGET_PATH,
  publicProfile,
  resolveTestContext,
  testAuthProfile,
} from '../integration/control-profile-fixtures.js';

/** 終わっていないファイルの読み出し（確かめのターゲット JSON の読み出しの終わりを、回数や時間でなく事象で待つ）。 */
const pendingReads = vi.hoisted(() => new Set<Promise<unknown>>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const read = actual.readFile(...args);
      const ended = read.then(() => undefined, () => undefined).then(() => { pendingReads.delete(ended); });
      pendingReads.add(ended);
      return read;
    },
  };
});

const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const NEXT = 'c'.repeat(64);
const DIGEST = 'd'.repeat(64);
const PUBLIC = 'example-public';
const SECOND = 'example-second';
const NO_LOGIN = 'example-no-login';
const LOGIN = 'example-login';
const RUN_ID = 'RUN-20261130000000';
const OTHER_RUN_ID = 'RUN-20261130000999';
const LOOPBACK_ORIGIN = 'http://127.0.0.1:4173';
const NO_LOGIN_TARGET_PATH = 'local/targets/example-no-login.json';
/** 偽の process の ID の始め（何番目の起動かを足す）。 */
const FIRST_PID = 900_000;

type Candidate = NonNullable<ReturnType<AuditWorkerVersions['readCandidate']>>;
const SWAPPABLE: Candidate = { buildId: NEW, swappableFrom: [OLD], digest: DIGEST };
type Kind = 'plain' | 'chain';
const KINDS: readonly Kind[] = ['plain', 'chain'];

let workDirectory = '';
let database: ControlDatabase;
let credentials: TestCredentialStore;
let manager: AuditJobManager;
let forks: { readonly buildId: string; readonly child: FakeWorkerChild; readonly aliveBefore: number; readonly rowsActive: number }[];
let candidate: Candidate | null;
/** 候補の読み出しの、先に返す値（使い切れば `candidate`）。 */
let candidateReads: (Candidate | null)[];
let errors: string[];
let now: Date;
let publicContext: ProfileValidationContext | undefined;
/** 起動できない版。 */
let unforkable: string | null;

const entryOf = (buildId: string): string => join(workDirectory, 'builds', buildId, 'worker.js');
const resolveContext = (path: string): ProfileValidationContext | undefined => {
  if (path === SECOND_PUBLIC_TARGET_PATH) {
    return DRIFTED_CONTEXT;
  }
  if (path === NO_LOGIN_TARGET_PATH) {
    return { targetConfig: createTestConfig(LOOPBACK_ORIGIN) };
  }
  return path === PUBLIC_TARGET_PATH && publicContext !== undefined ? publicContext : resolveTestContext(path);
};
const writeFile = (path: string, text = '{}'): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, 'utf8');
};
const noLoginProfile = (revision: number): SiteProfile => ({
  schemaVersion: SITE_PROFILE_SCHEMA_VERSION,
  profileId: NO_LOGIN,
  revision,
  targetConfigPath: NO_LOGIN_TARGET_PATH,
  environment: 'TEST',
  mode: 'TEST_APPROVED_WRITE',
  auth: 'NONE',
  approvedTestOrigins: [LOOPBACK_ORIGIN],
  environmentEvidenceRef: 'evidence/example-no-login/isolation-check-1',
});

const create = (timing: Partial<AuditJobTiming> = {}): void => {
  manager = createFakeWorkerJobManager({
    database,
    workDirectory,
    worker: { path: entryOf(OLD) },
    resolveContext,
    now: () => now,
    credentials: { root: credentials.root, store: credentials.store },
    onBackgroundError: (error) => errors.push(String(error)),
    timing,
    forkWorker: (modulePath) => {
      const buildId = [OLD, NEW, NEXT].find((id) => modulePath === entryOf(id)) ?? modulePath;
      if (buildId === unforkable) {
        throw new Error('fork failed');
      }
      const child = new FakeWorkerChild(FIRST_PID + forks.length);
      forks.push({
        buildId,
        child,
        aliveBefore: forks.filter((other) => other.child.exitCode === null).length,
        rowsActive: manager.listAuditJobs().filter((job) => job.finishedAt === null).length,
      });
      return child as unknown as ChildProcess;
    },
    workerVersions: {
      initial: { buildId: OLD, digest: DIGEST },
      localUiDigest: DIGEST,
      readCandidate: () => (candidateReads.length > 0 ? candidateReads.shift() ?? null : candidate),
      claimWorkerPath: entryOf,
    },
  });
};

beforeEach(async () => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-job-handover-'));
  [PUBLIC_TARGET_PATH, SECOND_PUBLIC_TARGET_PATH, TEST_TARGET_PATH, NO_LOGIN_TARGET_PATH].forEach((path) => writeFile(join(workDirectory, path)));
  [OLD, NEW, NEXT].forEach((id) => writeFile(entryOf(id)));
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  credentials = await createTestCredentialStore();
  for (const profile of [
    publicProfile(PUBLIC, MIN_PROFILE_REVISION),
    publicProfile(SECOND, MIN_PROFILE_REVISION, SECOND_PUBLIC_TARGET_PATH),
    noLoginProfile(MIN_PROFILE_REVISION),
  ]) {
    expect(createProfile(database, profile, { resolveContext }).ok).toBe(true);
  }
  forks = [];
  // 始めは、動いている版が今の版。候補は、作業の途中で現れる。
  candidate = { buildId: OLD, swappableFrom: [], digest: DIGEST };
  candidateReads = [];
  errors = [];
  now = new Date('2026-11-30T00:00:00.000Z');
  publicContext = undefined;
  unforkable = null;
});

afterEach(async () => {
  forks.forEach(({ child }) => { child.diesOnKill = true; });
  await manager.close();
  closeControlDatabase(database);
  await credentials.remove();
  rmSync(workDirectory, { recursive: true, force: true });
});

const startedId = (result: AuditJobStartResult): string => {
  if (!result.ok) {
    throw new Error(`the job did not start: ${JSON.stringify(result)}`);
  }
  return result.job.jobId;
};
const profileOf = (kind: Kind): string => (kind === 'chain' ? NO_LOGIN : PUBLIC);
const start = async (kind: Kind, profileId: string = profileOf(kind)): Promise<string> => {
  const request = { profileId, expectedRevision: MIN_PROFILE_REVISION, startNew: true };
  return startedId(await (kind === 'chain' ? manager.startStageChain(request) : manager.startAuditJob(request)));
};
const childAt = (index: number): FakeWorkerChild => {
  const entry = forks[index];
  if (entry === undefined) {
    throw new Error(`no fork ${String(index)}`);
  }
  return entry.child;
};
const lastChild = (): FakeWorkerChild => childAt(forks.length - 1);
const builds = (): readonly string[] => forks.map(({ buildId }) => buildId);
const startOf = (child: FakeWorkerChild): Record<string, unknown> | undefined => child.sent.find(({ type }) => type === 'START');
const runStarted = (child: FakeWorkerChild, resumeDecision: object = { kind: 'NEW_RUN', completedPages: null }, runId = RUN_ID): void =>
  child.says({ type: 'RUN_STARTED', runId, runDirectory: runId, resumeDecision });
const progress = (child: FakeWorkerChild, pagesFinished: number): void => child.says({
  type: 'PROGRESS',
  report: {
    pagesFinished, pagesDiscovered: 10, elapsedMs: 100 * pagesFinished, navigationCount: 1, pacingWaitMs: 0,
    requests: { allowedOrigins: { count: 1, peakPerMinute: 1 }, otherOrigins: { count: 0, peakPerMinute: 0 }, servedFromCache: 0, withheldOtherOrigins: 0 },
    recentPerMinute: { allowedOrigins: 1, otherOrigins: 0 },
  },
});
const finished = (child: FakeWorkerChild, extra: Record<string, unknown>, runStatus = 'PARTIAL'): void => child.says({
  type: 'FINISHED',
  outcome: { kind: 'RAN', exitCode: 2, runId: RUN_ID, runDirectory: RUN_ID, runStatus },
  ...extra,
});
const HANDED_OVER = Object.freeze({ handedOver: true, incompleteReasonCodes: ['RUN_INTERRUPTED'] });
/** 背後の処理が落ち着くまで待つ（始めたファイルの読み出しの終わりと、その続き。続きが始めた読み出しも待つ）。 */
const settled = async (): Promise<void> => {
  do {
    await Promise.all(pendingReads);
    await new Promise((resolvePromise) => { setImmediate(resolvePromise); });
  } while (pendingReads.size > 0);
};
const handoversOf = (child: FakeWorkerChild): number => child.types.filter((type) => type === 'HANDOVER').length;
const awaitHandover = async (child: FakeWorkerChild): Promise<void> => {
  await settled();
  expect(handoversOf(child)).toBe(1);
};
/** 読んでいる途中（Run が始まった）まで進める。 */
const running = async (kind: Kind): Promise<string> => {
  const jobId = await start(kind);
  lastChild().ready();
  runStarted(lastChild());
  return jobId;
};
/** 候補が現れ、`HANDOVER` を送るまで進める。 */
const asked = async (kind: Kind): Promise<string> => {
  const jobId = await running(kind);
  candidate = SWAPPABLE;
  progress(childAt(0), 3);
  await awaitHandover(childAt(0));
  return jobId;
};
const forked = async (count: number): Promise<void> => {
  await settled();
  expect(forks).toHaveLength(count);
};
const rawQuery = (sql: string, ...values: readonly string[]): Record<string, unknown> | undefined => {
  const raw = new DatabaseSync(resolveControlDatabasePath(workDirectory));
  try {
    return raw.prepare(sql).get(...values) as Record<string, unknown> | undefined;
  } finally {
    raw.close();
  }
};
/** プロファイルの改訂を進める（使わなくする）。 */
const reviseProfile = (profileId: string): void => {
  expect(retireProfile(database, { profileId, expectedRevision: MIN_PROFILE_REVISION }).ok).toBe(true);
};
/** 終わりの行のうち、Run の止まり方で決まる値。 */
const endOf = async (jobId: string): Promise<Record<string, unknown>> => {
  const { state, failureReason, exitCode, resultRunStatus, endKind, runId } = await waitForJob(manager, jobId, isJobEnded);
  return { state, failureReason, exitCode, resultRunStatus, endKind, runId, chain: manager.getStageChainOfJob(jobId)?.stopReason ?? null };
};
/** 今の `RUN_INTERRUPTED` の停止（引き継ぎの印なし）の終わりの行。 */
const INTERRUPTED_END = (kind: Kind): Record<string, unknown> => ({
  state: 'FINISHED', failureReason: null, exitCode: 2, resultRunStatus: 'PARTIAL', endKind: 'RAN', runId: RUN_ID, chain: kind === 'chain' ? 'USER_STOPPED' : null,
});

describe('asking for the handover', () => {
  it.each(KINDS)('asks the running audit (%s) once, with a valid message of the job', async (kind) => {
    create();
    const jobId = await running(kind);
    progress(childAt(0), 1);
    await settled();
    expect(handoversOf(childAt(0))).toBe(0);
    candidate = SWAPPABLE;
    progress(childAt(0), 2);
    await awaitHandover(childAt(0));
    progress(childAt(0), 3);
    await settled();
    const messages = childAt(0).sent.filter(({ type }) => type === 'HANDOVER');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ jobId });
    expect(validateParentToWorkerMessage(messages[0]).ok).toBe(true);
  });

  it.each<readonly [string, () => void, (() => void) | null]>([
    ['the candidate is not marked', () => { candidate = { ...SWAPPABLE, swappableFrom: [] }; }, () => { candidate = SWAPPABLE; }],
    ['the candidate disappears during the check', () => { queueMicrotask(() => { candidate = null; }); }, () => { candidate = SWAPPABLE; }],
    ['the target config differs', () => writeFile(join(workDirectory, PUBLIC_TARGET_PATH), '{ }'), () => writeFile(join(workDirectory, PUBLIC_TARGET_PATH))],
    ['the send policy differs', () => saveProfileDisplaySettings(database, PUBLIC, { showJobBrowser: true, auditSendPolicy: 'READ_ONLY' }),
      () => saveProfileDisplaySettings(database, PUBLIC, { showJobBrowser: true, auditSendPolicy: 'PASS_EXCEPT_DELETE' })],
    ['the profile changed', () => reviseProfile(PUBLIC), null],
    ['a stop was requested', () => { manager.stopAuditJob(manager.listAuditJobs()[0]?.jobId ?? ''); }, null],
  ])('does not ask when %s, and looks again at the next progress', async (_name, breakIt, repair) => {
    create();
    await running('plain');
    candidate = SWAPPABLE;
    breakIt();
    progress(childAt(0), 2);
    await settled();
    expect(handoversOf(childAt(0))).toBe(0);
    repair?.();
    progress(childAt(0), 3);
    if (repair === null) {
      await settled();
      expect(handoversOf(childAt(0))).toBe(0);
    } else {
      await awaitHandover(childAt(0));
    }
  });

  it('looks again when a progress comes during a check that fails', async () => {
    create();
    await running('plain');
    candidate = SWAPPABLE;
    // 1 回目の確かめは、送る直前の見直しで外れる（候補を読めない）。その途中に来た進みで、確かめ直す。
    candidateReads = [SWAPPABLE, null];
    progress(childAt(0), 2);
    progress(childAt(0), 3);
    await settled();
    expect(candidateReads).toEqual([]);
    expect(handoversOf(childAt(0))).toBe(1);
  });

  it.each<readonly [string, () => Promise<unknown>]>([
    ['a discovery job', async () => {
      startedId(await manager.startDiscovery({ profileId: NO_LOGIN, expectedRevision: MIN_PROFILE_REVISION }));
    }],
    ['an audit with a runtime limit', async () => {
      publicContext = { targetConfig: createTestConfig(TEST_ORIGIN, '/', { crawl: { maxRuntimeMs: 60_000 } }) };
      await start('plain');
    }],
    ['a chained run with the automated login', async () => {
      expect(createProfile(database, { ...testAuthProfile(LOGIN, MIN_PROFILE_REVISION), auth: 'AUTOMATED_LOGIN' }, { resolveContext }).ok).toBe(true);
      expect(saveAuthSetup(database, automatedFormLoginSetupOf(LOGIN, TEST_ORIGIN), { resolveContext }).ok).toBe(true);
      await credentials.store.register({ profileId: LOGIN, loginOrigin: TEST_ORIGIN, username: 'user', password: 'pass' });
      await start('chain', LOGIN);
    }],
    ['an audit with the manual login', async () => {
      expect(createProfile(database, testAuthProfile(LOGIN, MIN_PROFILE_REVISION), { resolveContext }).ok).toBe(true);
      expect(saveAuthSetup(database, { ...automatedFormLoginSetupOf(LOGIN, TEST_ORIGIN), automatedLogin: null }, { resolveContext }).ok).toBe(true);
      await start('plain', LOGIN);
    }],
  ])('never asks %s', async (_name, startIt) => {
    create();
    await startIt();
    lastChild().ready();
    runStarted(lastChild());
    candidate = SWAPPABLE;
    progress(lastChild(), 2);
    await settled();
    expect(lastChild().types).toEqual(['START']);
  });

  it('takes the mark only from the audit that was asked, and reason codes of a plain audit only with the mark', async () => {
    create();
    for (const extra of [HANDED_OVER, { incompleteReasonCodes: ['RUN_INTERRUPTED'] }]) {
      const jobId = await running('plain');
      finished(lastChild(), extra);
      expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'FAILED', failureReason: 'PROTOCOL_VIOLATION' });
    }
    expect(builds()).toEqual([OLD, OLD]);
  });
});

describe('the continuation on the new version', () => {
  it.each(KINDS)('continues the same job row (%s) with the same START values', async (kind) => {
    create();
    const jobId = await asked(kind);
    const before = manager.getAuditJob(jobId);
    // 送った後の設定の変化は、続きの START に混ざらない。
    saveProfileDisplaySettings(database, profileOf(kind), { showJobBrowser: !readProfileDisplaySettings(database, profileOf(kind)).showJobBrowser, auditSendPolicy: 'READ_ONLY' });
    finished(childAt(0), HANDED_OVER);
    now = new Date('2026-11-30T00:05:00.000Z');
    await settled();
    // `exit` の前には起こさない。ほかの回復の確かめでも、行は動いているまま。
    expect(builds()).toEqual([OLD]);
    expect(manager.recoverInterruptedJobs()).toBe(0);
    childAt(0).exit(2);
    await forked(2);
    expect(forks.map(({ buildId, aliveBefore, rowsActive }) => [buildId, aliveBefore, rowsActive])).toEqual([[OLD, 0, 1], [NEW, 0, 1]]);
    expect(manager.listAuditJobs().map((job) => [job.jobId, job.state, job.finishedAt])).toEqual([[jobId, 'RUNNING', null]]);
    childAt(1).ready();
    const first = startOf(childAt(0));
    const second = startOf(childAt(1));
    expect(validateParentToWorkerMessage(second).ok).toBe(true);
    expect(second).toEqual({ ...first, startNew: false, resumeRunId: RUN_ID, previousNavigationAtMs: now.getTime() });
    expect(manager.progressBaselineOf(jobId)).toBeNull();
    runStarted(childAt(1), { kind: 'RESUME', completedPages: 3 });
    progress(childAt(1), 4);
    expect(manager.progressBaselineOf(jobId)).toEqual({ pagesFinished: 4, elapsedMs: 400 });
    expect(manager.getAuditJob(jobId)).toMatchObject({ state: 'RUNNING', runId: RUN_ID, startedAt: before?.startedAt, createdAt: before?.createdAt, startNew: true });
    expect(rawQuery('SELECT worker_pid FROM jobs WHERE job_id = ?', jobId)).toEqual({ worker_pid: FIRST_PID + 1 });
    expect(manager.getStageChainOfJob(jobId)?.state ?? 'RUNNING').toBe('RUNNING');
    expect(errors).toEqual([]);
    // 新しい版を今の版として、次の候補でまた引き継げる（送信の扱いが最初の値と違う間は頼まない）。
    saveProfileDisplaySettings(database, profileOf(kind), { showJobBrowser: true, auditSendPolicy: 'PASS_EXCEPT_DELETE' });
    candidate = { buildId: NEXT, swappableFrom: [NEW], digest: DIGEST };
    progress(childAt(1), 5);
    await awaitHandover(childAt(1));
    finished(childAt(1), HANDED_OVER);
    childAt(1).exit(2);
    await forked(3);
    childAt(2).ready();
    expect(builds()).toEqual([OLD, NEW, NEXT]);
    expect(startOf(childAt(2))).toEqual(second);
    runStarted(childAt(2), { kind: 'RESUME', completedPages: 5 });
    if (kind === 'chain') {
      // 連鎖の点検の段の続きは、次の段へ今のとおり進む。
      finished(childAt(2), { incompleteReasonCodes: [] }, 'COMPLETE');
      await settled();
      expect(childAt(2).types).toEqual(['START', 'NEXT_STAGE']);
      expect((await waitForJob(manager, jobId, isJobEnded)).resultRunStatus).toBe('COMPLETE');
      return;
    }
    childAt(2).says({ type: 'FINISHED', outcome: { kind: 'RAN', exitCode: 0, runId: RUN_ID, runDirectory: RUN_ID, runStatus: 'COMPLETE' } });
    childAt(2).exit(0);
    expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'FINISHED', resultRunStatus: 'COMPLETE', exitCode: 0 });
  });

  // REV-SWAP2 の I-1: 画面 1 つの失敗などの理由（引き継ぎがなければ Run が読み続けた理由）では、止めない。
  it.each(KINDS)('continues a %s audit that had a page that failed', async (kind) => {
    create();
    await asked(kind);
    finished(childAt(0), { handedOver: true, incompleteReasonCodes: ['RUN_INTERRUPTED', 'UNHANDLED_FAILURE', 'REQUIRED_ARTIFACT_INVALID'] });
    childAt(0).exit(2);
    await forked(2);
    expect(builds()).toEqual([OLD, NEW]);
  });

  it('continues on the running version when the candidate was withdrawn', async () => {
    create();
    const jobId = await asked('plain');
    finished(childAt(0), HANDED_OVER);
    candidate = null;
    childAt(0).exit(2);
    await forked(2);
    childAt(1).ready();
    expect(builds()).toEqual([OLD, OLD]);
    expect(startOf(childAt(1))).toMatchObject({ jobId, startNew: false, resumeRunId: RUN_ID });
  });

  it('continues after a late exit, a kill and late IPC, always after the exit', async () => {
    create({ exitWaitMs: 20 });
    await asked('plain');
    childAt(0).diesOnKill = false;
    const killed = new Promise((resolvePromise) => { childAt(0).once('killed', resolvePromise); });
    finished(childAt(0), HANDED_OVER);
    await killed;
    await settled();
    expect(builds()).toEqual([OLD]);
    childAt(0).exit(1);
    await forked(2);
    childAt(1).ready();
    runStarted(childAt(1), { kind: 'RESUME', completedPages: 3 });
    candidate = { buildId: NEXT, swappableFrom: [NEW], digest: DIGEST };
    progress(childAt(1), 4);
    await awaitHandover(childAt(1));
    // `exit` の後に `FINISHED` が届く: IPC の終わりを待ってから起こす。
    childAt(1).exitCode = 2;
    childAt(1).emit('exit', 2, null);
    finished(childAt(1), HANDED_OVER);
    await settled();
    expect(builds()).toEqual([OLD, NEW]);
    childAt(1).connected = false;
    childAt(1).emit('disconnect');
    await forked(3);
    expect(forks.map(({ aliveBefore }) => aliveBefore)).toEqual([0, 0, 0]);
  });

  it('returns to the running version when the candidate falls before READY, and never asks for it again', async () => {
    create();
    const jobId = await asked('plain');
    finished(childAt(0), HANDED_OVER);
    childAt(0).exit(2);
    await forked(2);
    childAt(1).exit(1);
    await forked(3);
    childAt(2).ready();
    expect(builds()).toEqual([OLD, NEW, OLD]);
    expect(startOf(childAt(2))).toMatchObject({ jobId, startNew: false, resumeRunId: RUN_ID });
    runStarted(childAt(2), { kind: 'RESUME', completedPages: 3 });
    progress(childAt(2), 5);
    await settled();
    expect(handoversOf(childAt(2))).toBe(0);
    expect(manager.getAuditJob(jobId)?.state).toBe('RUNNING');
  });

  it('ends the job and the chain when no version can be started', async () => {
    create();
    const jobId = await asked('chain');
    finished(childAt(0), HANDED_OVER);
    rmSync(entryOf(OLD));
    unforkable = NEW;
    childAt(0).exit(2);
    expect(await endOf(jobId)).toMatchObject({ state: 'FAILED', failureReason: 'WORKER_START_FAILED', runId: RUN_ID, chain: 'STAGE_FAILED' });
  });

  // DEF-337（REV-SWAP2 の M-1）: 新しく始める連鎖でも、ワーカーを起こせなければ連鎖を閉じる。
  it.each(['the entry file is missing', 'the fork throws'])('closes a new chained run that cannot start because %s', async (name) => {
    create();
    if (name === 'the fork throws') {
      unforkable = OLD;
    } else {
      rmSync(entryOf(OLD));
    }
    expect(await endOf(await start('chain'))).toMatchObject({ state: 'FAILED', failureReason: 'WORKER_START_FAILED', chain: 'STAGE_FAILED' });
  });

  it.each<readonly [string, object, string]>([
    ['another Run', { kind: 'RESUME', completedPages: 3 }, OTHER_RUN_ID],
    ['a new Run', { kind: 'NEW_RUN', completedPages: null }, RUN_ID],
    ['only the last step of the Run', { kind: 'FINALIZE_ONLY', completedPages: null }, RUN_ID],
  ])('does not trust a worker that starts %s instead of the continuation', async (_name, resumeDecision, runId) => {
    create();
    const jobId = await asked('plain');
    finished(childAt(0), HANDED_OVER);
    childAt(0).exit(2);
    await forked(2);
    childAt(1).ready();
    runStarted(childAt(1), resumeDecision, runId);
    expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'FAILED', failureReason: 'PROTOCOL_VIOLATION', runId: RUN_ID });
  });

  it.each(['RESUME_UNAVAILABLE', 'VERSION_MISMATCH'])('ends as before when the Run cannot be continued (%s)', async (kind) => {
    create();
    const jobId = await asked('plain');
    finished(childAt(0), HANDED_OVER);
    childAt(0).exit(2);
    await forked(2);
    childAt(1).ready();
    childAt(1).says({ type: 'FINISHED', outcome: { kind, exitCode: 4, runId: RUN_ID, runDirectory: RUN_ID, runStatus: null } });
    childAt(1).exit(4);
    expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'FINISHED', endKind: kind, runId: RUN_ID });
    expect(builds()).toEqual([OLD, NEW]);
  });

  it('does not touch a job of another site', async () => {
    create();
    const jobId = await asked('plain');
    const other = await start('plain', SECOND);
    expect(builds()).toEqual([OLD, NEW]);
    childAt(1).ready();
    finished(childAt(0), HANDED_OVER);
    childAt(0).exit(2);
    await forked(3);
    childAt(2).ready();
    expect(startOf(childAt(2))).toMatchObject({ jobId, resumeRunId: RUN_ID });
    expect(childAt(1).types).toEqual(['START']);
    expect(manager.getAuditJob(other)?.finishedAt).toBeNull();
  });
});

describe('the ends that do not continue', () => {
  it.each(KINDS)('matches the end of a Run interrupted as before (%s): the reference row', async (kind) => {
    create();
    const jobId = await running(kind);
    manager.stopAuditJob(jobId);
    finished(childAt(0), kind === 'chain' ? { incompleteReasonCodes: ['RUN_INTERRUPTED'] } : {});
    await settled();
    childAt(0).exit(2);
    expect(await endOf(jobId)).toEqual(INTERRUPTED_END(kind));
  });

  const cases: readonly (readonly [string, (jobId: string, kind: Kind) => unknown, 'before' | 'after'])[] = [
    ['a stop was requested before FINISHED', (jobId) => { manager.stopAuditJob(jobId); }, 'before'],
    ['a stop is requested between FINISHED and the exit', (jobId) => { expect(manager.stopAuditJob(jobId).ok).toBe(true); }, 'after'],
    ['the local UI closes between FINISHED and the exit', () => { void manager.shutdownAuditJobs(); }, 'after'],
    ['the instance lock is lost', () => {
      const raw = new DatabaseSync(resolveControlDatabasePath(workDirectory));
      raw.prepare('DELETE FROM control_instance').run();
      raw.close();
    }, 'after'],
    ['the profile changed', (_jobId, kind) => reviseProfile(profileOf(kind)), 'after'],
    ['the target config changed', (_jobId, kind) =>
      writeFile(join(workDirectory, kind === 'chain' ? NO_LOGIN_TARGET_PATH : PUBLIC_TARGET_PATH), '{ }'), 'after'],
  ];
  it.each(KINDS.flatMap((kind) => cases.map(([name, act, when]) => [name, kind, act, when] as const)))('does not continue when %s (%s)', async (_name, kind, act, when) => {
    create();
    const jobId = await asked(kind);
    // 偽の子は、操作画面の終了の kill では終わらせない（終わりはテストが決める）。
    childAt(0).diesOnKill = false;
    if (when === 'before') {
      act(jobId, kind);
    }
    finished(childAt(0), HANDED_OVER);
    if (when === 'after') {
      act(jobId, kind);
    }
    childAt(0).exit(2);
    expect(await endOf(jobId)).toEqual(INTERRUPTED_END(kind));
    expect(builds()).toEqual([OLD]);
    expect(childAt(0).types.filter((type) => type === 'CHAIN_END' || type === 'NEXT_STAGE')).toEqual([]);
  });

  it.each(KINDS)('does not continue a %s audit when the Run must not go on', async (kind) => {
    create();
    const jobId = await asked(kind);
    finished(childAt(0), { handedOver: true, incompleteReasonCodes: ['RUN_INTERRUPTED', 'SITE_UNAVAILABLE'] });
    childAt(0).exit(2);
    // 連鎖は、今の判定の順（利用者の停止が先）のまま。
    expect(await endOf(jobId)).toEqual(INTERRUPTED_END(kind));
    expect(builds()).toEqual([OLD]);
  });

  it.each(KINDS)('keeps the saved Run when the user stops after the fork and before START (%s)', async (kind) => {
    create();
    const jobId = await asked(kind);
    finished(childAt(0), HANDED_OVER);
    childAt(0).exit(2);
    await forked(2);
    expect(manager.stopAuditJob(jobId).ok).toBe(true);
    childAt(1).ready();
    expect(childAt(1).types).toEqual(['STOP']);
    childAt(1).exit(0);
    expect(await endOf(jobId)).toEqual(INTERRUPTED_END(kind));
    expect(builds()).toEqual([OLD, NEW]);
  });
});
