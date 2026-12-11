// 同じ型の画面は 1 件だけ詳しく点検する（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3、受け入れ条件 8・9・11・13）の結合のテスト（既定の
// Chromium。サーバは 127.0.0.1 だけ）。`crawl.sampling` が `TEMPLATE` の Run を Run Coordinator で実際に監査する。
// - 型の同じ記事は 1 件目だけ詳しく点検し、残りは型の確かめだけ（Mobile なし、指摘なし）。型の違う画面の指摘は、全部読む Run と同じ。
// - 骨組みが同じで script の出どころが違う記事（改修の前と後）は、別の型として見本を持つ。
// - D437（受け入れ条件 13a）: `<main>` の中の段の数・並び・class・入れ物の深さが違う記事は同じ型。page.json に型の印の元の骨組みの文が残る（`ALL` の
//   Run には残らない）。
// - 報告の要点に代表した数の 1 文、`run.json` と報告に型ごとの見本の一覧が出る。代表したページも進み具合の分母に入る。
// - 並列（P=2）でも、代表したページには必ず記録済みの見本がある。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';
import type { AuditRunResult, PageAuditResult } from '../../src/core/contracts.js';
import type { CrawlSamplingSetting } from '../../src/core/crawl-sampling.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { TEMPLATE_SAMPLES_TEXT, templateSummaryText } from '../../src/presentation/messages.js';
import { buildReportViewModel } from '../../src/report/view-model.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { auditRunArrayOf } from '../helpers/audit-run-fixture.js';
import { renderHtmlReport } from '../helpers/html-report-text.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';

/** 横にはみ出す部品（Desktop の layout の指摘になる）。 */
const WIDE = '<div style="width:3000px;height:10px">wide</div>';
const page = (title: string, script: string, main: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${title}</title><script src="${script}"></script></head><body><header class="site-header"><nav><a href="/">入口</a></nav></header>`
  + `<main class="site-main">${main}</main><footer class="site-footer">footer</footer></body></html>`;
const article = (name: string, paragraphs: number, script = '/app-1.js'): string => page(`記事 ${name}`, script,
  `<article class="post post-${name}"><h1>記事 ${name}</h1>${Array.from({ length: paragraphs }, (_, index) => `<p>${name} の本文 ${String(index)}</p>`).join('')}${WIDE}</article>`);

/**
 * D437: 段ごとの入れ物に分かれた記事。`segments` は段の種類の並び（図の段だけが図の部品を持つ）。`utility` は段に付く見た目の class で、空でなければ記事を
 * 入れ物でもう 1 段包む。
 */
const segmented = (name: string, segments: readonly ('text' | 'figure')[], utility: string): string => page(`記事 ${name}`, '/app-1.js',
  `${utility === '' ? '' : `<div class="${utility}">`}<article class="post"><h1>記事 ${name}</h1>${segments.map((kind) => `<div class="segment-${kind} ${utility}">`
    + `<p>${name} の ${kind}</p>${kind === 'figure' ? '<div class="figure"><span>図</span></div>' : ''}</div>`).join('')}${WIDE}</article>`
    + `${utility === '' ? '' : '</div>'}`);

const ARTICLES = ['/articles/a1', '/articles/a2', '/articles/a3', '/articles/a4'] as const;
const REWORKED = ['/articles/r1', '/articles/r2'] as const;
const SEGMENTED = new Map<string, { readonly segments: readonly ('text' | 'figure')[]; readonly utility: string }>([
  ['/articles/s1', { segments: ['text', 'figure', 'text'], utility: '' }],
  ['/articles/s2', { segments: ['figure', 'text', 'text', 'text', 'figure', 'text'], utility: 'mt-4 px-2 text-lg' }],
]);
const OTHER = '/about';

const bodyOf = (path: string, articles: readonly string[]): string | null => {
  if (path === '/') {
    return page('入口', '/app-1.js', `<h1>入口</h1><ul>${articles.map((target) => `<li><a href="${target}">${target}</a></li>`).join('')}</ul>`);
  }
  const index = ARTICLES.indexOf(path as (typeof ARTICLES)[number]);
  if (index >= 0) {
    return article(`a${String(index + 1)}`, index + 2);
  }
  const reworked = REWORKED.indexOf(path as (typeof REWORKED)[number]);
  if (reworked >= 0) {
    return article(`r${String(reworked + 1)}`, reworked + 3, '/app-2.js');
  }
  const shape = SEGMENTED.get(path);
  if (shape !== undefined) {
    return segmented(path.slice(path.lastIndexOf('/') + 1), shape.segments, shape.utility);
  }
  return path === OTHER
    ? page('案内', '/app-1.js', `<h1>案内</h1><form><label>名前 <input type="text" name="q"></label></form><section class="note">${WIDE}</section>`)
    : null;
};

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

const startSite = async (articles: readonly string[]): Promise<string> => {
  server = await startLoopbackHttpServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (path.endsWith('.js')) {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end('');
      return;
    }
    const body = bodyOf(path, articles);
    response.writeHead(body === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? '');
  });
  return server.origin;
};

const runOf = async (origin: string, sampling: CrawlSamplingSetting | undefined, parallelism: number): Promise<AuditRunResult> => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'beaksight-template-pages-'));
  directories.push(outputDirectory);
  // `ALL` の Run（`sampling` が `undefined`）は、比べる画面を開始の URL にして、その 1 ページだけ読む。
  const config = createTestConfig(origin, sampling === undefined ? OTHER : '/', {
    crawl: sampling === undefined ? { maxPages: 1 } : { sampling },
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
  for (const audited of result.pages) {
    await expect(validateArtifact('page', audited)).resolves.toEqual({ ok: true });
  }
  return result;
};

const pathOf = (origin: string, audited: PageAuditResult): string => audited.pageUrl.slice(origin.length);

describe('template sampling: the audit run audits one page of each template in full', () => {
  it('represents the later pages of a template by its first page, keeps a reworked template apart, and audits another page as in an ALL run', async () => {
    const origin = await startSite([...ARTICLES, ...REWORKED, ...SEGMENTED.keys(), OTHER]);
    const result = await runOf(origin, { mode: 'TEMPLATE' }, 1);
    const byPath = new Map(result.pages.map((audited) => [pathOf(origin, audited), audited]));
    const pageOf = (path: string): PageAuditResult => byPath.get(path) as PageAuditResult;
    const pathById = new Map(result.pages.map((audited) => [audited.pageId as string, pathOf(origin, audited)]));
    const represented = (path: string): string | null => {
      const { sameness } = pageOf(path);
      return sameness?.depth === 'TEMPLATE_REPRESENTED' ? pathById.get(sameness.sameAs) ?? null : null;
    };

    expect([...ARTICLES, ...REWORKED, ...SEGMENTED.keys(), OTHER, '/'].map((path) => [path, represented(path)])).toEqual([
      ['/articles/a1', null], ['/articles/a2', '/articles/a1'], ['/articles/a3', '/articles/a1'], ['/articles/a4', '/articles/a1'],
      ['/articles/r1', null], ['/articles/r2', '/articles/r1'],
      ['/articles/s1', '/articles/a1'], ['/articles/s2', '/articles/a1'],
      [OTHER, null], ['/', null],
    ]);
    for (const audited of result.pages) {
      expect(audited.templateFrame, audited.pageUrl).toEqual(expect.any(String));
    }
    expect(pageOf('/articles/s2').templateFrame).toBe(pageOf('/articles/s1').templateFrame);
    for (const path of ['/articles/a2', '/articles/a3', '/articles/a4', '/articles/r2', '/articles/s1', '/articles/s2']) {
      expect(pageOf(path).viewports.mobile.status, path).toBe('SKIPPED');
      expect(pageOf(path).findings, path).toEqual([]);
      expect(pageOf(path).status, path).toBe('AUDITED');
    }
    expect(pageOf('/articles/a1').findings.length).toBeGreaterThan(0);
    // 代表したページも開くので、進み具合の分母に入る。
    expect(result.run.discoveredPageCount).toBe(10);
    expect(result.run.templateSamples?.map(({ samplePageId, representedPages }) => [pathById.get(samplePageId), representedPages]))
      .toEqual([['/', 0], ['/articles/a1', 5], ['/articles/r1', 1], [OTHER, 0]]);
    const model = buildReportViewModel(result);
    expect(model.summary.templateNote).toBe(templateSummaryText(6, String));
    expect(model.summary.templateSamples.map(({ representedPages }) => representedPages)).toEqual([0, 5, 1, 0]);
    expect(renderHtmlReport(model)).toContain(TEMPLATE_SAMPLES_TEXT.item(5, String));

    const all = await runOf(origin, undefined, 1);
    const otherOf = (run: AuditRunResult): readonly string[] =>
      (run.pages.find((audited) => pathOf(origin, audited) === OTHER) as PageAuditResult).findings.map(({ ruleId }) => ruleId).sort();
    expect(otherOf(all).length).toBeGreaterThan(0);
    expect(all.pages.filter(({ templateFrame }) => templateFrame !== undefined)).toEqual([]);
    expect(otherOf(result)).toEqual(otherOf(all));
  });

  it('gives every represented page a recorded sample with two lanes', async () => {
    const origin = await startSite(ARTICLES);
    const result = await runOf(origin, { mode: 'TEMPLATE' }, 2);
    const representedPages = result.pages.filter(({ sameness }) => sameness?.depth === 'TEMPLATE_REPRESENTED');
    expect(representedPages.length).toBeGreaterThan(0);
    for (const audited of representedPages) {
      const sample = result.pages.find(({ pageId }) => pageId === audited.sameness?.sameAs);
      expect(sample?.sameness?.depth, audited.pageUrl).not.toBe('TEMPLATE_REPRESENTED');
      expect(sample?.templateMark, audited.pageUrl).toBe(audited.templateMark);
      expect(sample?.status, audited.pageUrl).toBe('AUDITED');
    }
  });
});
