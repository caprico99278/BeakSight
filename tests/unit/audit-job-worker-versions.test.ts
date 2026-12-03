// SWAP-2 束 C1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 新しく始める作業の版（候補で始める条件、候補の READY で今の版を
// 進める）と、READY の前に倒れた候補から、動いていた版への 1 回だけの戻り。ワーカーは偽の子の process（fork しない）。
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIN_PROFILE_REVISION } from '../../src/control/contracts.js';
import type { AuditJobManager, AuditJobStartResult, AuditJobTiming, AuditWorkerVersions } from '../../src/control/job/audit-job-manager.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile } from '../../src/control/store/profile-store.js';
import { automatedFormLoginSetupOf } from '../helpers/auth-setup-samples.js';
import { FakeWorkerChild as FakeChild } from '../helpers/fake-worker-child.js';
import { createFakeWorkerJobManager, isJobEnded, waitForJob } from '../helpers/job-test-support.js';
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

const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const NEXT = 'c'.repeat(64);
const DIGEST = 'd'.repeat(64);
const OTHER_DIGEST = 'e'.repeat(64);
const FIRST = 'example-first';
const SECOND = 'example-second';
const AUTOMATED = 'example-automated';
/** READY の期限（ms。来ないことを確かめる場面だけ、短く待つ）。 */
const SHORT_READY_TIMING: Partial<AuditJobTiming> = Object.freeze({ readyTimeoutMs: 20 });

type Candidate = NonNullable<ReturnType<AuditWorkerVersions['readCandidate']>>;
const SWAPPABLE: Candidate = { buildId: NEW, swappableFrom: [OLD], digest: DIGEST };

let workDirectory = '';
let database: ControlDatabase;
let credentials: TestCredentialStore;
let manager: AuditJobManager;
let forks: { readonly buildId: string; readonly child: FakeChild; readonly aliveBefore: number }[];
let candidate: Candidate | null;
let claims: string[];
let errors: string[];
/** fork の差し替え（投げる・process の ID がない）。 */
let onFork: (buildId: string) => 'throw' | 'no-pid' | 'ok';
/** 起動した直後に READY を送る版（READY の期限を短くした場面の、戻り先）。 */
let readyOnFork: string | null;

const entryOf = (buildId: string): string => join(workDirectory, 'builds', buildId, 'worker.js');
const siteResolver = (path: string): ReturnType<typeof resolveTestContext> => (path === SECOND_PUBLIC_TARGET_PATH ? DRIFTED_CONTEXT : resolveTestContext(path));
const writeFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{}', 'utf8');
};

const create = (
  versions: Partial<AuditWorkerVersions> | null = {},
  timing: Partial<AuditJobTiming> = {},
): AuditJobManager => {
  manager = createFakeWorkerJobManager({
    database,
    workDirectory,
    worker: { path: entryOf(OLD) },
    resolveContext: siteResolver,
    credentials: { root: credentials.root, store: credentials.store },
    onBackgroundError: (error) => errors.push(String(error)),
    // 子の終わりの後の待ち（IPC）がないので、時間は READY の期限だけが効く。
    timing,
    forkWorker: (modulePath) => {
      const buildId = [OLD, NEW, NEXT].find((id) => modulePath === entryOf(id)) ?? modulePath;
      const mode = onFork(buildId);
      if (mode === 'throw') {
        throw new Error('fork failed');
      }
      const child = new FakeChild(mode === 'no-pid' ? undefined : process.pid);
      forks.push({ buildId, child, aliveBefore: forks.filter((other) => other.child.exitCode === null).length });
      if (buildId === readyOnFork) {
        queueMicrotask(() => child.ready());
      }
      return child as unknown as ChildProcess;
    },
    ...(versions === null ? {} : {
      workerVersions: {
        initial: { buildId: OLD, digest: DIGEST },
        localUiDigest: DIGEST,
        readCandidate: () => candidate,
        claimWorkerPath: (buildId: string) => {
          claims.push(buildId);
          return entryOf(buildId);
        },
        ...versions,
      },
    }),
  });
  return manager;
};

beforeEach(async () => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-worker-versions-'));
  for (const path of [PUBLIC_TARGET_PATH, SECOND_PUBLIC_TARGET_PATH, TEST_TARGET_PATH]) {
    writeFile(join(workDirectory, path));
  }
  [OLD, NEW, NEXT].forEach((id) => writeFile(entryOf(id)));
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  credentials = await createTestCredentialStore();
  createProfile(database, publicProfile(FIRST, MIN_PROFILE_REVISION), { resolveContext: siteResolver });
  createProfile(database, publicProfile(SECOND, MIN_PROFILE_REVISION, SECOND_PUBLIC_TARGET_PATH), { resolveContext: siteResolver });
  forks = [];
  candidate = SWAPPABLE;
  claims = [];
  errors = [];
  onFork = () => 'ok';
  readyOnFork = null;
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
    throw new Error(`the job did not start: ${result.reason}`);
  }
  return result.job.jobId;
};
const start = async (profileId: string = FIRST): Promise<string> =>
  startedId(await manager.startAuditJob({ profileId, expectedRevision: MIN_PROFILE_REVISION, startNew: true }));
const builds = (): readonly string[] => forks.map(({ buildId }) => buildId);
const childAt = (index: number): FakeChild => {
  const entry = forks[index];
  if (entry === undefined) {
    throw new Error(`no fork ${String(index)}`);
  }
  return entry.child;
};
/** 子の終わりの後の処理（microtask）を待つ。 */
const settled = (): Promise<void> => new Promise((resolvePromise) => {
  setImmediate(resolvePromise);
});
const endJob = async (jobId: string, child: FakeChild): Promise<void> => {
  child.exit(1);
  await waitForJob(manager, jobId, isJobEnded);
};

describe('the worker version of a new job', () => {
  it.each<readonly [string, Candidate | null, Partial<AuditWorkerVersions> | null, string | null]>([
    ['the version options are not given', SWAPPABLE, null, null],
    ['the candidate is the current version', { ...SWAPPABLE, buildId: OLD }, {}, null],
    ['the candidate is not marked', { ...SWAPPABLE, swappableFrom: [] }, {}, 'NOT_MARKED'],
    ['the digest of the candidate differs', { ...SWAPPABLE, digest: OTHER_DIGEST }, {}, 'DIGEST_DIFFERS'],
    ['the digest of the local UI differs', SWAPPABLE, { localUiDigest: OTHER_DIGEST }, 'DIGEST_DIFFERS'],
    ['the digest of the running version is unknown', SWAPPABLE, { initial: { buildId: OLD, digest: null } }, 'UNKNOWN'],
    ['there is no candidate', null, {}, 'UNKNOWN'],
    ['the mark of the candidate cannot be placed', SWAPPABLE, { claimWorkerPath: () => null }, 'UNKNOWN'],
    ['the candidate cannot be read', SWAPPABLE, { readCandidate: () => { throw new Error('unreadable'); } }, 'UNKNOWN'],
  ])('stays on the current version when %s, and records the reason once', async (_name, read, versions, reason) => {
    candidate = read;
    create(versions);
    for (let round = 0; round < 2; round += 1) {
      const jobId = await start();
      childAt(round).ready();
      expect(childAt(round).types).toEqual(['START']);
      await endJob(jobId, childAt(round));
    }
    expect(builds()).toEqual([OLD, OLD]);
    const reasons = errors.filter((text) => reason !== null && text.includes(reason));
    expect(reasons).toHaveLength(reason === null ? 0 : 1);
    expect(errors).toHaveLength(reasons.length);
  });

  it('starts with the candidate, and only its READY makes it the current version', async () => {
    create();
    const first = await start(FIRST);
    expect(builds()).toEqual([NEW]);
    // 候補の READY の前は、今の版のまま（印が外れれば、動いていた版で始める）。
    candidate = { ...SWAPPABLE, swappableFrom: [] };
    const second = await start(SECOND);
    expect(builds()).toEqual([NEW, OLD]);
    childAt(0).ready();
    childAt(1).ready();
    // 違う版の 2 つの作業が同時に動く。
    expect([childAt(0), childAt(1)].map((child) => [child.types, child.exitCode])).toEqual([[['START'], null], [['START'], null]]);
    await endJob(second, childAt(1));
    await start(SECOND);
    expect(builds()).toEqual([NEW, OLD, NEW]);
    // READY の後の失敗では戻らない。
    childAt(0).exit(1);
    expect(await waitForJob(manager, first, isJobEnded)).toMatchObject({ state: 'INTERRUPTED', failureReason: 'WORKER_EXITED' });
    expect(builds()).toEqual([NEW, OLD, NEW]);
    expect(claims).toEqual([NEW]);
  });

  it('keeps the newer current version when the READY of an older candidate comes later', async () => {
    create();
    await start(FIRST);
    candidate = { buildId: NEXT, swappableFrom: [NEW, OLD], digest: DIGEST };
    const second = await start(SECOND);
    childAt(1).ready();
    childAt(0).ready();
    await endJob(second, childAt(1));
    candidate = null;
    await start(SECOND);
    expect(builds()).toEqual([NEW, NEXT, NEXT]);
  });
});

describe('the return to the running version', () => {
  /** 候補を READY の前に倒す。`exits` は、process の終わりを待ってから戻る形（前の process の終わりを持つ）。 */
  const FALLS: readonly (readonly [string, { readonly before?: () => void; readonly timing?: Partial<AuditJobTiming>; readonly fall?: (child: FakeChild) => void }])[] = [
    ['it exits before READY', { fall: (child) => child.exit(1) }],
    ['READY does not come in time', { timing: SHORT_READY_TIMING }],
    ['it sends a wrong message before READY', { fall: (child) => child.emit('message', { type: 'wrong' }) }],
    ['the child reports an error before READY', { fall: (child) => child.emit('error', new Error('broken')) }],
    ['READY comes only after the process has exited', {
      fall: (child) => {
        child.exitCode = 1;
        child.emit('exit', 1, null);
        child.ready();
        child.connected = false;
        child.emit('disconnect');
      },
    }],
    ['the entry file is missing', { before: () => rmSync(entryOf(NEW)) }],
    ['the fork throws', { before: () => { onFork = (buildId) => (buildId === NEW ? 'throw' : 'ok'); } }],
    ['the process cannot be spawned', { before: () => { onFork = (buildId) => (buildId === NEW ? 'no-pid' : 'ok'); } }],
  ];

  it.each(FALLS)('continues the same job on the running version once when %s', async (_name, { before, timing, fall }) => {
    before?.();
    readyOnFork = OLD;
    create({}, timing);
    const jobId = await start();
    if (fall !== undefined) {
      fall(childAt(0));
    }
    await expect.poll(() => builds().at(-1)).toBe(OLD);
    const old = childAt(forks.length - 1);
    await settled();
    expect(old.types).toEqual(['START']);
    expect(old.sent[0]).toMatchObject({ jobId });
    expect(forks.filter(({ buildId }) => buildId === NEW).map(({ child }) => child.types)).toEqual(forks.slice(1).map(() => []));
    expect(manager.listAuditJobs().map((job) => [job.jobId, job.finishedAt])).toEqual([[jobId, null]]);
    // 倒れた版は二度と使わない（動いている版は変わらない）。理由の記録は 1 回。
    await endJob(jobId, old);
    await start();
    expect(builds().at(-1)).toBe(OLD);
    expect(claims).toEqual([NEW]);
    expect(errors.filter((text) => text.includes('FELL_BEFORE_READY'))).toHaveLength(1);
  });

  it('forks the running version only after the exit of the candidate', async () => {
    create({}, SHORT_READY_TIMING);
    const jobId = await start();
    const child = childAt(0);
    child.diesOnKill = false;
    await expect.poll(() => child.kills).toBe(1);
    // kill の後に遅れて届いた READY には START を送らない。
    child.ready();
    await settled();
    expect([builds(), child.types, manager.getAuditJob(jobId)?.finishedAt]).toEqual([[NEW], [], null]);
    child.exit(1);
    await settled();
    expect(forks.map(({ buildId, aliveBefore }) => [buildId, aliveBefore])).toEqual([[NEW, 0], [OLD, 0]]);
  });

  it('fails as before when both versions fall', async () => {
    create();
    const jobId = await start();
    childAt(0).exit(1);
    await settled();
    childAt(1).exit(1);
    expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'INTERRUPTED', failureReason: 'WORKER_EXITED' });
    onFork = () => 'throw';
    candidate = { buildId: NEXT, swappableFrom: [OLD], digest: DIGEST };
    const second = await start();
    expect(await waitForJob(manager, second, isJobEnded)).toMatchObject({ state: 'FAILED', failureReason: 'WORKER_START_FAILED' });
    expect(builds()).toEqual([NEW, OLD]);
  });

  it('does not return after a stop request, also while the fallen process has not exited', async () => {
    create({}, SHORT_READY_TIMING);
    const jobId = await start();
    const child = childAt(0);
    child.diesOnKill = false;
    await expect.poll(() => child.kills).toBe(1);
    expect(manager.stopAuditJob(jobId).ok).toBe(true);
    child.exit(1);
    expect(await waitForJob(manager, jobId, isJobEnded)).toMatchObject({ state: 'FAILED', failureReason: 'WORKER_NOT_READY' });
    expect(builds()).toEqual([NEW]);
  });

  it.each(['the local UI closes', 'the instance lock is lost'])('does not return when %s', async (name) => {
    create();
    const jobId = await start();
    childAt(0).diesOnKill = false;
    let closing: Promise<unknown> = Promise.resolve();
    if (name === 'the local UI closes') {
      closing = manager.shutdownAuditJobs();
    } else {
      const raw = new DatabaseSync(resolveControlDatabasePath(workDirectory));
      raw.prepare('DELETE FROM control_instance').run();
      raw.close();
    }
    childAt(0).exit(1);
    await waitForJob(manager, jobId, isJobEnded);
    await closing;
    expect(builds()).toEqual([NEW]);
  });

  it('drops a candidate that became the current version when another job of it falls before READY', async () => {
    create();
    await start(FIRST);
    const second = await start(SECOND);
    childAt(0).ready();
    childAt(1).exit(1);
    await settled();
    childAt(2).ready();
    await endJob(second, childAt(2));
    await start(SECOND);
    expect(builds()).toEqual([NEW, NEW, OLD, OLD]);
  });

  it('keeps the one attempt of the automated login, without a hold', async () => {
    const setup = automatedFormLoginSetupOf(AUTOMATED, TEST_ORIGIN);
    createProfile(database, { ...testAuthProfile(AUTOMATED, MIN_PROFILE_REVISION), auth: 'AUTOMATED_LOGIN' }, { resolveContext: siteResolver });
    expect(saveAuthSetup(database, setup, { resolveContext: siteResolver }).ok).toBe(true);
    await credentials.store.register({ profileId: AUTOMATED, loginOrigin: TEST_ORIGIN, username: 'user', password: 'pass' });
    create();
    const jobId = startedId(await manager.startLoginCheck({ profileId: AUTOMATED, expectedRevision: MIN_PROFILE_REVISION }));
    childAt(0).exit(1);
    await settled();
    childAt(1).ready();
    expect(builds()).toEqual([NEW, OLD]);
    expect(childAt(1).types).toEqual(['START']);
    const raw = new DatabaseSync(resolveControlDatabasePath(workDirectory), { readOnly: true });
    expect(raw.prepare('SELECT job_id, result FROM auto_login_attempts').all()).toEqual([{ job_id: jobId, result: null }]);
    expect(raw.prepare('SELECT * FROM auto_login_holds').all()).toEqual([]);
    raw.close();
  });
});
