// RS2（設計書 `doc/design/2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D4・D5）: まとめて実行の操作さがしの段を途中で止め、もう一度始めると、
// 止まった Run の続きから進む。本物のジョブの管理（`AuditJobManager`）と、本物のワーカーの流れ（`startAuditWorker`。点検 → 操作さがし → READ の確かめ）を、同じ
// process の中でつなぎ（fork の口に、IPC を写す偽の子の process を渡す）、ログインのないテスト用のサイト（127.0.0.1。環境 `TEST` × `NONE`）を読む。
// - 1 回目: 点検を終え、操作さがしが 4 つ目の画面を読み込んでいる間に止める（サーバがその画面の応答を止めて待つ）。
// - 2 回目: 点検を飛ばし（RS1）、操作さがしは同じ Run の続き。1 回目に読み終えた画面は読み直さない（サーバの記録で数える）。成果物と索引は Run の全体を含み、
//   索引の最後のジョブは続きのジョブ（D5）。
// ブラウザは同時に 1 本。管理データ・出力先は一時のフォルダだけ。
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load-config.js';
import { MIN_PROFILE_REVISION, SITE_PROFILE_SCHEMA_VERSION, type SiteProfile } from '../../src/control/contracts.js';
import { createAuditJobManager, type AuditJobManager, type AuditWorkerForker } from '../../src/control/job/audit-job-manager.js';
import { readDiscoveryIndex } from '../../src/control/job/discovery-index-store.js';
import type { StageChainView } from '../../src/control/job/stage-chain-policy.js';
import type { ProfileValidationContext } from '../../src/control/profile-policy.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile } from '../../src/control/store/profile-store.js';
import { DISCOVERY_ARTIFACT_FILE_NAME, artifactFilePath } from '../../src/core/artifact-layout.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';
import { wait } from '../../src/core/deadline.js';
import { discoveryReadPagePaths, type DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import { executeAuditRun } from '../../src/orchestration/audit-run.js';
import { startAuditWorker, type WorkerChannel } from '../../src/worker/audit-worker-session.js';
import { executeDiscoveryRun } from '../../src/worker/discovery-run.js';
import { executeReadCheckRun } from '../../src/worker/read-check-run.js';
import { isBrowserFaviconRequest, launchHeadlessChromium } from '../helpers/chromium.js';
import { ENOUGH_MACHINE_MEMORY } from '../helpers/job-test-support.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { cliTargetConfig } from '../helpers/run-harness.js';
import { TEST_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';

const PROFILE_ID = 'example-chain-resume';
const TARGET_PATH = 'local/targets/example-chain-resume.json';
const OUTPUT_DIRECTORY = 'chain-resume-output';
/** サイトの画面（入口から、この順にリンクする。型が同じにならない名前）。 */
const PAGES = ['/', '/alpha', '/beta', '/gamma', '/delta', '/epsilon'] as const;
/** 操作さがしの段で、応答を止めて待つ画面（この画面を読んでいる間に止める）。 */
const HELD_PATH = '/gamma';
const INTERVAL_MS = 100;
const WAIT_LIMIT_MS = 240_000;
const POLL_MS = 100;

const pageHtml = (path: string): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${path}</title></head><body>
<h1>${path}</h1><p>${path} の本文</p>
${path === '/' ? PAGES.slice(1).map((page) => `<a href="${page}">${page}</a>`).join(' ') : '<a href="/">top</a>'}
<button type="button" id="open-${path.slice(1) || 'top'}">開く</button>
</body></html>`;

/** サイト（GET の文書の path を記録し、`hold` の間は止める画面の応答を待たせる）。 */
interface ResumeSite {
  readonly server: LoopbackHttpServer;
  readonly documents: string[];
  hold: { readonly reached: Promise<void>; readonly release: () => void } | null;
}

async function startSite(): Promise<ResumeSite> {
  const site: { server?: LoopbackHttpServer; documents: string[]; hold: ResumeSite['hold'] } = { documents: [], hold: null };
  let reached: (() => void) | null = null;
  let released: Promise<void> | null = null;
  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const origin = site.server?.origin ?? '';
    if (request.method !== 'GET' || isBrowserFaviconRequest(request.method, `${origin}${path}`, origin) || !(PAGES as readonly string[]).includes(path)) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    site.documents.push(path);
    const send = (): void => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pageHtml(path)); };
    if (path === HELD_PATH && site.hold !== null && released !== null) {
      reached?.();
      void released.then(send);
      return;
    }
    send();
  };
  site.server = await startLoopbackHttpServer(handler);
  const result = site as ResumeSite & { server: LoopbackHttpServer };
  return Object.assign(result, {
    /** 止める画面の応答を待たせる（`reached` は、その画面の要求が届いた時）。 */
    armHold(): void {
      let release: () => void = () => undefined;
      released = new Promise<void>((resolveRelease) => { release = resolveRelease; });
      const reachedPromise = new Promise<void>((resolveReached) => { reached = resolveReached; });
      result.hold = { reached: reachedPromise, release: () => { result.hold = null; release(); } };
    },
  });
}

/** 同じ process の中のワーカーを、ジョブの管理の fork の口に渡す（IPC は JSON で写し、次の回の事象で届ける）。 */
const inProcessFork = (workDirectory: string): AuditWorkerForker => () => {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const child = new EventEmitter() as EventEmitter & { pid: number; connected: boolean; exitCode: number | null; signalCode: NodeJS.Signals | null };
  Object.assign(child, { pid: process.pid, connected: true, exitCode: null, signalCode: null });
  const listeners: ((value: unknown) => void)[] = [];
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
      setImmediate(() => { for (const listener of listeners) listener(clone(message)); });
      callback?.(null);
      return true;
    },
    kill: (): boolean => { finish(null, 'SIGTERM'); return true; },
    disconnect: (): void => undefined,
  });
  const channel: WorkerChannel = {
    send: async (message) => {
      if (finished) return false;
      setImmediate(() => child.emit('message', clone(message)));
      return true;
    },
    onMessage: (listener) => { listeners.push(listener); },
    onDisconnect: () => undefined,
  };
  const worker = startAuditWorker({
    channel,
    stderr: { write: async () => undefined },
    exit: (code) => finish(code, null),
    loadConfig: (path, overrides) => loadConfig(join(workDirectory, path), overrides),
    readTargetConfig: async (path) => new Uint8Array(await readFile(join(workDirectory, path))),
    executeAuditRun,
    runDependencies: { launchBrowser: () => launchHeadlessChromium(), clock: SYSTEM_CLOCK, observationWindows: TEST_OBSERVATION_WINDOWS },
    executeDiscovery: (request, observer) => executeDiscoveryRun({ ...request, observationWindows: TEST_OBSERVATION_WINDOWS }, observer),
    executeReadCheck: (request, observer) => executeReadCheckRun(request, observer),
  });
  dispose = () => worker.dispose();
  return child as unknown as ChildProcess;
};

async function waitUntil<T>(read: () => T | null | undefined, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(POLL_MS);
  }
}

describe('RS2: the next start of the chained run continues the stopped discovery stage from its Run', () => {
  let site: ResumeSite & { armHold(): void };
  let workDirectory = '';
  let database: ControlDatabase;
  let manager: AuditJobManager | undefined;

  beforeAll(async () => {
    site = await startSite() as ResumeSite & { armHold(): void };
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-chain-resume-'));
    const targetFile = join(workDirectory, TARGET_PATH);
    mkdirSync(dirname(targetFile), { recursive: true });
    writeFileSync(targetFile, JSON.stringify(cliTargetConfig('example-chain-resume', site.server.origin, '/', {
      crawl: { minNavigationIntervalMs: INTERVAL_MS },
      audit: { screenshots: false, performance: false },
      output: { directory: join(workDirectory, OUTPUT_DIRECTORY) },
    })), 'utf8');
    database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  });

  afterAll(async () => {
    await manager?.close();
    closeControlDatabase(database);
    await site.server.close();
    await rm(workDirectory, { recursive: true, force: true });
  });

  const newManager = async (): Promise<AuditJobManager> => {
    const context: ProfileValidationContext = { targetConfig: await loadConfig(join(workDirectory, TARGET_PATH)) };
    const workerPath = join(workDirectory, 'in-process-worker.js');
    writeFileSync(workerPath, '// the worker runs in the test process\n', 'utf8');
    manager = createAuditJobManager({
      database, repositoryRoot: workDirectory, workerPath, resolveContext: (path) => (path === TARGET_PATH ? context : undefined),
      forkWorker: inProcessFork(workDirectory), machineMemory: () => ENOUGH_MACHINE_MEMORY,
    });
    return manager;
  };

  const chainEnd = (jobManager: AuditJobManager, jobId: string): Promise<StageChainView> => waitUntil(() => {
    const chain = jobManager.getStageChainOfJob(jobId);
    return chain !== null && chain.state !== 'RUNNING' && jobManager.runningWorkerCount() === 0 ? chain : null;
  }, 'the end of the chain');

  it('does not read the pages read before the stop again, and records the whole Run as the continued job', async () => {
    const profile: SiteProfile = {
      schemaVersion: SITE_PROFILE_SCHEMA_VERSION, profileId: PROFILE_ID, revision: MIN_PROFILE_REVISION, targetConfigPath: TARGET_PATH,
      environment: 'TEST', mode: 'TEST_AUTH_PASSIVE', auth: 'NONE', approvedTestOrigins: [site.server.origin],
      environmentEvidenceRef: 'evidence/example-chain-resume/isolation-check-1',
    };
    const first = await newManager();
    const context: ProfileValidationContext = { targetConfig: await loadConfig(join(workDirectory, TARGET_PATH)) };
    expect(createProfile(database, profile, { resolveContext: () => context }).ok).toBe(true);
    const request = { profileId: PROFILE_ID, expectedRevision: MIN_PROFILE_REVISION, startNew: false };

    const started = await first.startStageChain(request);
    if (!started.ok) throw new Error(`the chain did not start: ${JSON.stringify(started)}`);
    const chainId = started.job.jobId;
    // 点検の段を終えたら、操作さがしの止める画面の応答を待たせる。その画面を読んでいる間に止める。
    const discoveryJobId = await waitUntil(() => {
      const stages = first.getStageChainOfJob(chainId)?.stages;
      return stages?.[0]?.state === 'DONE' ? stages[1]?.jobId : null;
    }, 'the discovery stage');
    site.armHold();
    const firstDiscoveryStart = site.documents.length;
    await site.hold?.reached;
    expect(first.stopAuditJob(discoveryJobId).ok).toBe(true);
    site.hold?.release();
    expect(await chainEnd(first, chainId)).toMatchObject({ state: 'STOPPED', stopReason: 'USER_STOPPED' });
    const stoppedRun = first.getAuditJob(discoveryJobId)?.runDirectory ?? null;
    if (stoppedRun === null) throw new Error('the discovery stage did not start a Run');
    const outputDirectory = join(workDirectory, OUTPUT_DIRECTORY);
    const stoppedDocument = JSON.parse(readFileSync(artifactFilePath(join(outputDirectory, stoppedRun), DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument;
    const readBefore = discoveryReadPagePaths(stoppedDocument);
    expect(stoppedDocument.endReason).toBe('STOPPED');
    // 読んでいた画面（止める画面）は、読み終えずに止めることがある（読み終えた分だけが続きの外）。
    expect(readBefore).toEqual(expect.arrayContaining(['/', '/alpha']));
    expect(readBefore).not.toContain('/epsilon');
    expect(site.documents.slice(firstDiscoveryStart)).toContain(HELD_PATH);
    await first.close();
    manager = undefined;

    const second = await newManager();
    const secondStart = site.documents.length;
    const continued = await second.startStageChain(request);
    if (!continued.ok) throw new Error(`the chain did not continue: ${JSON.stringify(continued)}`);
    expect(continued.job).toMatchObject({ jobKind: 'DISCOVERY', chainId });
    await chainEnd(second, continued.job.jobId);

    // 1 回目に読み終えた画面は、読み直さない（点検の段も飛ばした）。
    const readAgain = site.documents.slice(secondStart);
    expect(readAgain.filter((path) => readBefore.includes(path))).toEqual([]);
    expect(readAgain).toEqual(expect.arrayContaining([HELD_PATH, '/epsilon'].filter((path) => !readBefore.includes(path))));
    // 成果物は同じ Run の全体（続きのジョブ）。索引の最後のジョブは続きのジョブで、Run の全体の画面を持つ（D5）。
    expect(second.getAuditJob(continued.job.jobId)?.runDirectory).toBe(stoppedRun);
    const document = JSON.parse(readFileSync(artifactFilePath(join(outputDirectory, stoppedRun), DISCOVERY_ARTIFACT_FILE_NAME), 'utf8')) as DiscoveryDocument;
    expect(document).toMatchObject({ jobId: continued.job.jobId, endReason: 'COMPLETED' });
    expect(discoveryReadPagePaths(document)).toEqual(expect.arrayContaining([...readBefore, '/epsilon']));
    const index = readDiscoveryIndex(database, PROFILE_ID);
    expect(index.latestJobId).toBe(continued.job.jobId);
    expect(index.latestReadPagePaths).toEqual(discoveryReadPagePaths(document));
  });
});
