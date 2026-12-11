// 同じ型の画面は 1 件だけ詳しく点検する（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3、受け入れ条件 9〜12）: 型の印、型ごとの見本の決め方、
// 代表したページの段の表と、作業ごとの口（並列で見本を記録する前の同じ型のページ・開始の URL・再開の読み直し）。
import { describe, expect, it } from 'vitest';
import type { PageAuditResult, PageId } from '../../src/core/contracts.js';
import type { StyleSources } from '../../src/evidence/style-sources.js';
import { auditPageTemplateMarkOf } from '../../src/orchestration/audit-page-structure.js';
import {
  pageAuditStagesOf,
  pageReferenceRecordOf,
  samenessDecisionHolds,
  templateSampleAmong,
} from '../../src/orchestration/page-audit-plan.js';
import { PageWorkSamenessBoard } from '../../src/orchestration/run-crawl/page-work-sameness.js';

const PAGE_A = 'PAGE-000001' as PageId;
const PAGE_B = 'PAGE-000002' as PageId;
const PAGE_C = 'PAGE-000003' as PageId;
const MARK = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_MARK = 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('the template mark (P2v)', () => {
  const styles: StyleSources = { stylesheetUrls: ['http://127.0.0.1/site.css'], scriptUrls: ['http://127.0.0.1/app-1.js'], inlineStyleTexts: [] };

  const URL_A = 'http://127.0.0.1/articles/a';

  it('is the same for the same frame and sources, and differs when the script source changed (before and after a rework)', () => {
    expect(auditPageTemplateMarkOf('BODY(MAIN)', URL_A, styles)).toBe(auditPageTemplateMarkOf('BODY(MAIN)', URL_A, { ...styles }));
    expect(auditPageTemplateMarkOf('BODY(MAIN)', URL_A, styles))
      .not.toBe(auditPageTemplateMarkOf('BODY(MAIN)', URL_A, { ...styles, scriptUrls: ['http://127.0.0.1/app-2.js'] }));
    expect(auditPageTemplateMarkOf('BODY(MAIN)', URL_A, styles)).not.toBe(auditPageTemplateMarkOf('BODY(MAIN,ASIDE)', URL_A, styles));
  });

  it('is the same under one parent path, and differs for another parent and for another top-level path', () => {
    const markOf = (url: string): string => auditPageTemplateMarkOf('BODY(MAIN)', url, styles);
    expect(markOf('http://127.0.0.1/articles/b')).toBe(markOf(URL_A));
    expect(markOf('http://127.0.0.1/notes/a')).not.toBe(markOf(URL_A));
    expect(markOf('http://127.0.0.1/about')).not.toBe(markOf('http://127.0.0.1/contact'));
  });
});

describe('the sample of a template', () => {
  const page = (pageId: PageId, status: PageAuditResult['status'], more: Partial<PageAuditResult> = {}): PageAuditResult => ({
    pageId,
    status,
    incompleteReasons: [],
    viewports: { desktop: { status, incompleteReasons: [] }, mobile: { status, incompleteReasons: [] } },
    templateMark: MARK,
    ...more,
  }) as unknown as PageAuditResult;

  it('is the first recorded page of the mark that was audited in full; a failed sample makes the next page of the mark the sample', () => {
    expect(templateSampleAmong([page(PAGE_A, 'AUDITED'), page(PAGE_B, 'AUDITED')], MARK)).toBe(PAGE_A);
    expect(templateSampleAmong([page(PAGE_A, 'FAILED'), page(PAGE_B, 'PARTIAL')], MARK)).toBe(PAGE_B);
    expect(templateSampleAmong([page(PAGE_A, 'AUDITED')], OTHER_MARK)).toBeNull();
    expect(templateSampleAmong([page(PAGE_A, 'AUDITED', { sameness: { depth: 'TEMPLATE_REPRESENTED', sameAs: PAGE_C } })], MARK)).toBeNull();
  });
});

describe('a page represented by the sample of its template', () => {
  it('stops after the Desktop DOM and links (no layout, no rules) and does not start Mobile', () => {
    const desktop = pageAuditStagesOf('TEMPLATE_REPRESENTED', 'desktop');
    expect(desktop).toMatchObject({ layout: false, afterLayout: false, accessibility: false, interactions: false, stressSweep: false, focusCheck: false });
    expect(desktop.ruleEvidenceTypes).toEqual([]);
    expect(pageAuditStagesOf('TEMPLATE_REPRESENTED', 'mobile').viewport).toBe(false);
  });

  it('is not a reference of the same structure, and its decision holds at the commit', () => {
    const decision = { depth: 'TEMPLATE_REPRESENTED', sameAs: PAGE_A, pageId: PAGE_B, templateKey: MARK, contentDigest: null, templateMark: MARK } as const;
    expect(pageReferenceRecordOf(decision)).toBeNull();
    expect(samenessDecisionHolds(decision, { referenceOf: () => null, sameContentAs: () => null })).toBe(true);
  });
});

describe('the template port of each page work', () => {
  const boardWith = (recorded: ReadonlyMap<string, PageId>): PageWorkSamenessBoard =>
    new PageWorkSamenessBoard(() => [], (mark) => recorded.get(mark) ?? null);

  it('answers only the recorded sample: a page of the same template read in another lane before the sample was recorded is audited in full', () => {
    const recorded = new Map<string, PageId>();
    const board = boardWith(recorded);
    const first = board.claim(null);
    const second = board.claim(null);
    board.startLane(0, first);
    board.startLane(1, second);
    board.port(0).decided({ depth: 'FULL', sameAs: null, pageId: PAGE_A, templateKey: null, contentDigest: null, templateMark: MARK });
    expect(board.port(1).templateSampleOf?.(MARK)).toBeNull();
    recorded.set(MARK, PAGE_A);
    expect(board.port(1).templateSampleOf?.(MARK)).toBe(PAGE_A);
  });

  it('does not represent the start URL, and keeps a page represented before the resume represented (a full page stays full)', () => {
    const board = boardWith(new Map([[MARK, PAGE_A]]));
    const start = board.claim(null, false);
    board.startLane(0, start);
    expect(board.port(0).templateSampleOf?.(MARK)).toBeNull();
    const represented = board.claim({ depth: 'TEMPLATE_REPRESENTED', sameAs: PAGE_C });
    board.startLane(0, represented);
    expect(board.port(0).templateSampleOf?.(OTHER_MARK)).toBe(PAGE_C);
    const full = board.claim({ depth: 'FULL', sameAs: null });
    board.startLane(0, full);
    expect(board.port(0).templateSampleOf?.(MARK)).toBeNull();
  });

  it('has no template port when the run does not sample by template', () => {
    const board = new PageWorkSamenessBoard(() => []);
    board.startLane(0, board.claim(null));
    expect(board.port(0).templateSampleOf).toBeUndefined();
  });
});
