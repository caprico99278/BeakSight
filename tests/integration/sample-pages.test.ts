// 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 3 章の 2・4・5）の結合のテスト（既定の Chromium。サーバは 127.0.0.1 だけ）。
// `crawl.sampling` が `PATHS` の Run を Run Coordinator で実際に監査し、指定した場所の下は 1 件だけ読むことを確かめる。
// - 場所そのもの（一覧）と、query だけが違う一覧は読む。外した画面はページの記録を作らず、見本で代表した行き先として記録する。
// - 外した画面（ここでは 404 を返す）へのリンクから、リンク切れの指摘も、確かめていないリンクの数も作らない。
// - 並列（P=2）でも、同じ場所の見本は 1 件だけ読む。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';
import type { AuditRunResult } from '../../src/core/contracts.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { auditRunArrayOf } from '../helpers/audit-run-fixture.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';

const html = (title: string, body: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const anchors = (...paths: readonly string[]): string => paths.map((path) => `<a href="${path}">${path}</a>`).join(' ');

/** 場面ごとのサイト（path と query から本文。`null` は 404）。 */
const SITES = {
  // `/articles/a` だけが読める記事。`/articles/b`・`/articles/c` は読むとリンク切れになる。
  LIST: (path: string, search: string): string | null => {
    if (path === '/') {
      return html('入口', anchors('/articles/'));
    }
    if (path === '/articles/' || (path === '/articles' && search === '?page=2')) {
      return html('記事の一覧', anchors('/articles/a', '/articles/b', '/articles/c', '/articles?page=2'));
    }
    return path === '/articles/a' ? html('記事', '<p>記事の本文です。</p>') : null;
  },
  // 2 つの画面が、それぞれ同じ場所の記事を見つける。
  PARALLEL: (path: string): string | null => {
    if (path === '/') {
      return html('入口', anchors('/one', '/two'));
    }
    if (path === '/one' || path === '/two') {
      return html('案内', anchors(`/articles${path}-a`, `/articles${path}-b`));
    }
    return path.startsWith('/articles/') ? html('記事', '<p>記事の本文です。</p>') : null;
  },
} as const;

let server: LoopbackHttpServer | undefined;
const directories: string[] = [];
const runLauncher = createRunLauncher();

afterEach(async () => {
  const leftovers = await runLauncher.closeAll();
  await server?.close();
  server = undefined;
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Run').toBe(0);
});

const runSampled = async (site: keyof typeof SITES, parallelism: number): Promise<{ readonly origin: string; readonly result: AuditRunResult }> => {
  server = await startLoopbackHttpServer((request, response) => {
    const parsed = new URL(request.url ?? '/', 'http://127.0.0.1');
    const body = SITES[site](parsed.pathname, parsed.search);
    if (body === null) {
      response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }).end(html('見つかりません', ''));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  });
  const outputDirectory = await mkdtemp(join(tmpdir(), 'beaksight-sample-pages-'));
  directories.push(outputDirectory);
  const config = createTestConfig(server.origin, '/', {
    crawl: { sampling: { mode: 'PATHS', paths: ['/articles/'] } },
    viewports: { stressWidths: [] },
    audit: { interactions: false, performance: false, screenshots: false, accessibility: false },
  });
  const result = await auditRunArrayOf(await new RunCoordinator({
    config,
    launchBrowser: runLauncher.launcher,
    createSafetyLedger: () => new SafetyLedger(),
    clock: SYSTEM_CLOCK,
    outputDirectory,
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    pageWorkParallelism: parallelism,
  }).run());
  await expect(validateArtifact('run', result.run)).resolves.toEqual({ ok: true });
  return { origin: server.origin, result };
};

describe('sample pages: the audit run reads one page under the given place', () => {
  it('reads the place, its query list and the first page under it, and leaves the rest out of the pages, the progress and the broken links', async () => {
    const { origin, result } = await runSampled('LIST', 1);

    expect(result.pages.map((page) => `${page.status} ${page.pageUrl.slice(origin.length)}`).sort()).toEqual([
      'AUDITED /',
      'AUDITED /articles/',
      'AUDITED /articles/a',
      'AUDITED /articles?page=2',
    ]);
    expect(result.run.discoveredPageCount).toBe(4);
    expect(result.run.pagesRepresentedBySample).toEqual([{ path: '/articles/', urls: [`${origin}/articles/b`, `${origin}/articles/c`] }]);
    expect(result.findings.filter((finding) => finding.ruleId === 'BROKEN_INTERNAL_LINK')).toEqual([]);
    expect(result.run.unverifiedInternalLinkCount).toBe(0);
  });

  it('reads one sample of the place with two lanes', async () => {
    const { origin, result } = await runSampled('PARALLEL', 2);

    const articles = result.pages.map((page) => page.pageUrl.slice(origin.length)).filter((path) => path.startsWith('/articles/'));
    expect(articles).toHaveLength(1);
    expect(result.run.pagesRepresentedBySample?.flatMap(({ urls }) => urls)).toHaveLength(3);
    expect(result.run.discoveredPageCount).toBe(4);
  });
});
