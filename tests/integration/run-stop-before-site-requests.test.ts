// Q11 の候補 11: 止める印が付いた後に、Run Coordinator はサイトへ要求（robots.txt・sitemap.xml を含む）を出さない。本物の Run Coordinator と headless
// Chromium で、127.0.0.1 のサーバが受けた要求の記録で確かめる（ブラウザ自身の favicon の要求は、ブラウザの振る舞いなので数えない）。
// - Run を始める前に印が付いていれば、サイトへの要求は 0 件。
// - robots.txt を受けた時点で印が付けば、それより後の要求（sitemap.xml・ページ）は来ない。
// 止めた Run の終わり方（開始のページの `RUN_INTERRUPTED`、PARTIAL）と、再開で取り直すことは、単体（`tests/unit/run-coordinator.test.ts` の止める印の場面）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../fixtures/server.js';
import type { AuditConfig } from '../../src/config/types.js';
import type { AuditRunResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { auditRunArrayOf } from '../helpers/audit-run-fixture.js';
import { BROWSER_DEFAULT_FAVICON_PATH } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher, fastRunConfig, TEST_RUN_PROGRESS_QUIET_LIMIT_MS } from '../helpers/run-harness.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const START_PATH = '/crawl/index.html';

let workDirectory: string;
const runLauncher = createRunLauncher();

beforeAll(async () => {
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-run-stop-before-site-requests-'));
});

afterAll(async () => {
  const leftovers = await runLauncher.closeAll();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

/** 本物の Run Coordinator と headless Chromium で、止める印 `stopSignal` を渡して Run を行う。 */
async function runWithStopSignal(config: AuditConfig, stopSignal: AbortSignal): Promise<AuditRunResult> {
  return await auditRunArrayOf(await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config,
    launchBrowser: runLauncher.launcher,
    createSafetyLedger: () => new SafetyLedger(),
    clock: SYSTEM_CLOCK,
    outputDirectory: config.output.directory,
    stopSignal,
    progressWatchQuietLimitMs: TEST_RUN_PROGRESS_QUIET_LIMIT_MS,
  }).run());
}

const pageStatesOf = (result: AuditRunResult) =>
  result.pages.map((page) => [page.status, page.incompleteReasons.map(({ code }) => code)] as const);

describe('RunCoordinator with the stop signal set before run(): the fixture server receives no request', () => {
  let server: FixtureServer;

  beforeAll(async () => {
    server = await startFixtureServer();
  });

  afterAll(async () => {
    await server?.close();
  });

  it('sends no request to the site (robots.txt, sitemap.xml and the pages) and skips the start page with RUN_INTERRUPTED', async () => {
    const controller = new AbortController();
    controller.abort();
    server.resetRequestObservations();

    const result = await runWithStopSignal(
      fastRunConfig(server.origin, START_PATH, { output: { directory: join(workDirectory, 'before-run') } }),
      controller.signal,
    );

    const requests = server.getRequestObservations()
      .filter(({ pathname }) => pathname !== BROWSER_DEFAULT_FAVICON_PATH)
      .map(({ method, pathname }) => [method, pathname]);
    expect(requests).toEqual([]);
    expect(pageStatesOf(result)).toEqual([['SKIPPED', ['RUN_INTERRUPTED']]]);
    expect(result.run.runStatus).toBe('PARTIAL');
  });
});

describe('RunCoordinator with the stop signal set while robots.txt is requested: no later request reaches the site', () => {
  let server: LoopbackHttpServer;
  const controller = new AbortController();
  const requests: string[][] = [];

  beforeAll(async () => {
    server = await startLoopbackHttpServer((request, response) => {
      const pathname = (request.url ?? '/').split(/[?#]/u, 1)[0] ?? '/';
      if (pathname !== BROWSER_DEFAULT_FAVICON_PATH) {
        requests.push([request.method ?? '', pathname]);
      }
      if (pathname === '/robots.txt') {
        // robots.txt の要求を受けた時点で、止める印を付ける（1 回目の Ctrl+C・画面の「点検を止める」の代わり）。
        controller.abort();
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.end('User-agent: *\nAllow: /\n');
        return;
      }
      if (pathname === START_PATH) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end('<!doctype html><html lang="ja"><head><title>Start</title></head><body><h1>Start</h1></body></html>');
        return;
      }
      response.statusCode = 404;
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.end('not found');
    });
  });

  afterAll(async () => {
    await server?.close();
  });

  it('receives only robots.txt and skips the start page with RUN_INTERRUPTED', async () => {
    const result = await runWithStopSignal(
      fastRunConfig(server.origin, START_PATH, { output: { directory: join(workDirectory, 'during-robots') } }),
      controller.signal,
    );

    expect(controller.signal.aborted).toBe(true);
    expect(requests).toEqual([['GET', '/robots.txt']]);
    expect(pageStatesOf(result)).toEqual([['SKIPPED', ['RUN_INTERRUPTED']]]);
    expect(result.run.runStatus).toBe('PARTIAL');
  });
});
