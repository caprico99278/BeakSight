// P25（案 C）: 並列（P=4）の点検で、入口の画面の Desktop の Link を記録した時点で、ほかのレーンが入口の確定の前に始まる。入口の画面が違反か不調で止まったら、
// 先に始めた画面は確定しない（違反: 今と同じ SAFETY_VIOLATION_ABORT。不調: 確かめ直しの後に、今と同じ ID で読み直す）。入口の確定の前に止まった Run の再開は、
// 止まらなかった Run と同じ画面の集合・ID で終わる。本物の factory・Guard・Page Auditor・Run Coordinator と、127.0.0.1 のサーバで確かめる。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';
import { runArtifactDirectory } from '../../src/core/artifact-layout.js';
import type { AuditRunResult } from '../../src/core/contracts.js';
import { wait } from '../../src/core/deadline.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import {
  checkRunCheckpointConsistency,
  checkRunCheckpointPageConsistency,
  type RunCheckpointStore,
} from '../../src/orchestration/run-checkpoint.js';
import { RunCheckpointSession } from '../../src/orchestration/run-checkpoint-session.js';
import { RunCoordinator, type RunCoordinatorResumeInput } from '../../src/orchestration/run-coordinator.js';
import { SITE_UNAVAILABLE_RECHECK_DELAYS_MS } from '../../src/orchestration/site-availability.js';
import { ArtifactWriter } from '../../src/report/artifact-writer.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { auditRunArrayOf } from '../helpers/audit-run-fixture.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';

const PARALLELISM = 4;
const INTERVAL_MS = 500;
const CHILDREN = ['/p1', '/p2', '/p3'] as const;
/** 入口の画面の監査の終わり（と不調の応答）で、子の画面の監査が 1 つ終わるのを待つ上限（ms）。 */
const CHILD_WAIT_MS = 20_000;

const html = (title: string, body: string): string =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

type Scene = 'NORMAL' | 'OUTAGE';

interface Arrival {
  readonly pathname: string;
  readonly method: string;
}

interface Observed {
  readonly result: AuditRunResult;
  readonly arrivals: readonly Arrival[];
  /** 入口の画面の監査が返る前に、子の画面の監査が 1 つ終わっていたか（監査ごと）。 */
  readonly childBeforeEntryEnd: readonly boolean[];
  /** 画面ごとの、始めた監査の回数。 */
  readonly audits: ReadonlyMap<string, number>;
  /** 不調の応答を返す前に、監査を終えていた子の画面。 */
  readonly finishedBeforeOutage: readonly string[];
}

describe('P25: the other lanes start once the entry page has recorded its Desktop links', () => {
  const launcher = createRunLauncher();
  const sessions: RunCheckpointSession[] = [];
  let workDirectory = '';
  let server: LoopbackHttpServer;
  let scene: Scene = 'NORMAL';
  let arrivals: Arrival[] = [];
  let outageSent = false;
  /** 監査を終えた子の画面（終えた順）。 */
  let finishedChildren: string[] = [];
  let finishedBeforeOutage: string[] = [];

  beforeAll(async () => {
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-parallel-early-entry-'));
    server = await startLoopbackHttpServer(async (request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const entryLoads = arrivals.filter((arrival) => arrival.pathname === '/').length;
      arrivals.push({ pathname, method: request.method ?? '' });
      // 不調: 入口の画面の 2 回目の読み込み（Desktop の後）に 503（子の画面の監査が 1 つ終わってから返す）。
      const failing = scene === 'OUTAGE' && pathname === '/' && entryLoads === 1 && !outageSent;
      if (failing) {
        outageSent = true;
        await childFinished();
        finishedBeforeOutage = [...finishedChildren];
      }
      const known = pathname === '/' || (CHILDREN as readonly string[]).includes(pathname);
      response.statusCode = failing ? 503 : known ? 200 : 404;
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(failing || !known ? '' : pathname === '/'
        ? html('入口', CHILDREN.map((path) => `<p><a href="${path}">画面 ${path}</a></p>`).join(''))
        : html(`画面 ${pathname}`, '<section><p>本文</p></section>'.repeat(Number(pathname.slice(2)))));
    });
  });

  afterAll(async () => {
    for (const session of sessions) {
      await session.abandon();
    }
    const leftovers = await launcher.closeAll();
    await server?.close();
    await rm(workDirectory, { recursive: true, force: true });
    expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
  });

  /** 子の画面の監査が 1 つ終わるまで待つ（上限まで）。終わっていれば真。 */
  const childFinished = async (): Promise<boolean> => {
    for (let waited = 0; waited < CHILD_WAIT_MS && finishedChildren.length === 0; waited += 50) {
      await wait(50);
    }
    return finishedChildren.length > 0;
  };

  async function runWith(name: string, options: {
    readonly scene?: Scene;
    readonly violateEntry?: boolean;
    readonly store?: RunCheckpointStore;
    readonly resumeFrom?: RunCoordinatorResumeInput;
  } = {}): Promise<Observed> {
    scene = options.scene ?? 'NORMAL';
    arrivals = [];
    outageSent = false;
    finishedChildren = [];
    finishedBeforeOutage = [];
    const childBeforeEntryEnd: boolean[] = [];
    const audits = new Map<string, number>();
    const config = createTestConfig(server.origin, '/', {
      crawl: { minNavigationIntervalMs: INTERVAL_MS },
      viewports: { stressWidths: [320] },
      audit: { performance: false, accessibility: false, screenshots: false, interactions: false },
      output: { directory: join(workDirectory, name) },
    });
    const session = options.store === undefined ? undefined : new RunCheckpointSession({ store: options.store });
    if (session !== undefined) {
      sessions.push(session);
    }
    const result = await auditRunArrayOf(await new RunCoordinator({
      config,
      launchBrowser: launcher.launcher,
      createSafetyLedger: () => new SafetyLedger(),
      clock: SYSTEM_CLOCK,
      outputDirectory: config.output.directory,
      pageWorkParallelism: PARALLELISM,
      ...(session === undefined ? {} : { checkpointSession: session }),
      ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }),
      sleep: async (ms) => {
        await wait(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.includes(ms) ? 500 : ms);
      },
      createPageAuditor: (dependencies) => {
        const auditor = new PageAuditor(dependencies);
        return {
          audit: async (url, pageId, attempt) => {
            const pathname = new URL(url).pathname;
            audits.set(pathname, (audits.get(pathname) ?? 0) + 1);
            const outcome = await auditor.audit(url, pageId, attempt);
            if ((CHILDREN as readonly string[]).includes(pathname)) {
              finishedChildren.push(pathname);
            }
            if (pathname === '/') {
              childBeforeEntryEnd.push(await childFinished());
              if (options.violateEntry === true) {
                dependencies.workContextFactory?.().safetyLedgers()[0]
                  ?.recordInvariantViolation({ code: 'TEST_INJECTED_VIOLATION', message: 'injected by the P25 test' });
              }
            }
            return outcome;
          },
        };
      },
    }).run());
    expect(arrivals.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
    return { result, arrivals, childBeforeEntryEnd, audits, finishedBeforeOutage };
  }

  const pagesOf = ({ result }: Observed): readonly string[] => result.pages.map(({ pageId, pageUrl, status, incompleteReasons }) =>
    `${pageId} ${new URL(pageUrl).pathname} ${status} ${incompleteReasons.map(({ code }) => code).join()}`);

  it('starts the other lanes before the entry commit, keeps the IDs, and commits nothing early when the entry stops the Run', async () => {
    const normal = await runWith('normal');
    expect(normal.childBeforeEntryEnd).toEqual([true]);
    expect(normal.result.run.runStatus).toBe('COMPLETE');
    const audited = pagesOf(normal);
    expect(audited.map((page) => page.split(' ').slice(1, 3).join(' '))).toEqual(['/ AUDITED', '/p1 AUDITED', '/p2 AUDITED', '/p3 AUDITED']);

    // 違反: 入口の画面は違反の証拠を残し、先に始めた画面は確定せずに、今と同じ SAFETY_VIOLATION_ABORT になる。
    const violated = await runWith('violation', { violateEntry: true });
    expect(violated.childBeforeEntryEnd).toEqual([true]);
    expect(violated.result.run.safety.invariantViolationCount).toBe(1);
    expect(pagesOf(violated).slice(1)).toEqual(audited.slice(1).map((page) => `${page.split(' ').slice(0, 2).join(' ')} SKIPPED SAFETY_VIOLATION_ABORT`));

    // 不調: 先に始めた画面は確定せず、確かめ直しで入口の画面が通った後に、今と同じ ID で読み直す。
    const outage = await runWith('outage', { scene: 'OUTAGE' });
    expect(outage.childBeforeEntryEnd[0]).toBe(true);
    expect(outageSent).toBe(true);
    expect(outage.result.run.runStatus, JSON.stringify({ pages: pagesOf(outage), reasons: outage.result.run.incompleteReasons })).toBe('COMPLETE');
    expect(pagesOf(outage)).toEqual(audited);
    expect(outage.finishedBeforeOutage.length).toBeGreaterThan(0);
    expect(outage.finishedBeforeOutage.filter((path) => (outage.audits.get(path) ?? 0) < 2)).toEqual([]);
  });

  it('resumes a Run stopped before the entry commit to the same pages', async () => {
    const normal = await runWith('resume-reference');
    let pageWrites = 0;
    const writer = new ArtifactWriter();
    const stopped = await runWith('stopped', {
      store: {
        writeCheckpointPage: async (directory, page) => {
          pageWrites += 1;
          if (pageWrites === 1) {
            throw new Error('simulated interruption of the process before the entry commit');
          }
          return writer.writeCheckpointPage(directory, page);
        },
        appendCheckpointJournal: async (directory, from, lines) => writer.appendCheckpointJournal(directory, from, lines),
        writeCheckpointState: async (directory, state) => writer.writeCheckpointState(directory, state),
        cleanUpForResume: async (directory, completedPageIds) => writer.cleanUpForResume(directory, completedPageIds),
      },
    });
    expect(stopped.childBeforeEntryEnd).toEqual([true]);
    const runDirectory = runArtifactDirectory(join(workDirectory, 'stopped'), stopped.result.run.runId);
    const saved = await writer.readCheckpoint(runDirectory, { checkState: checkRunCheckpointConsistency, checkPage: checkRunCheckpointPageConsistency });
    if (!saved.ok) {
      throw new Error(`the checkpoint could not be read: ${JSON.stringify(saved.failures)}`);
    }
    expect(saved.state.completedPageIds).toEqual([]);
    const resumed = await runWith('resumed', {
      store: writer,
      resumeFrom: { runDirectory, checkpoint: saved.state, pages: saved.pages },
    });
    expect(resumed.result.run.runStatus).toBe('COMPLETE');
    expect(pagesOf(resumed)).toEqual(pagesOf(normal));
  });
});
