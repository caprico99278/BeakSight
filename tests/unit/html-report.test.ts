/**
 * HTML レポート（`renderHtmlReport`。Task 14〜17 の設計書 6.1.4、6.1.6、6.1.9。実装計画 Task 16 の Step 3・4）のテスト。
 * 見本の Run は、`tests/helpers/audit-run-fixture.ts`（C16b）で作る。
 */
import { describe, expect, it } from 'vitest';
import {
  SEVERITIES,
  VIEWPORT_PROFILES,
  type AuditRunResult,
  type RunExecution,
  type RunExecutionEndReason,
} from '../../src/core/contracts.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import {
  INTERACTION_NOT_VERIFIABLE_KIND_CATALOG,
  INTERACTION_STATUS_CATALOG,
  REPORT_CATEGORY_SECTION_CATALOG,
  REPORT_CATEGORY_SECTIONS,
  REPORT_SECTION_CATALOG,
  REPORT_SECTIONS,
  RUN_EXECUTION_END_REASON_CATALOG,
  RUN_STATUS_CATALOG,
  SAFETY_EVENT_KIND_CATALOG,
  SEVERITY_CATALOG,
  SEVERITY_GROUP_CATALOG,
  VIEWPORT_PROFILE_CATALOG,
  sortByDisplayOrder,
} from '../../src/presentation/catalog.js';
import {
  formatCount,
  formatDateTime,
  formatDuration,
  formatElapsedTime,
  formatInteger,
  formatNotObserved,
  formatRequestsWithPeak,
  formatTimes,
} from '../../src/presentation/format.js';
import {
  BLOCKED_REQUEST_REASON_DESCRIPTIONS,
  HTML_REPORT_TEXT,
  INCOMPLETE_REASON_NEXT_STEPS,
  REPORT_COMPONENT_TEXT,
  RUN_SUMMARY_TEXT,
  describeIncompleteReason,
  describeInteractionReason,
  earlierAttemptRecordText,
  ordinalText,
  ruleVersionText,
} from '../../src/presentation/messages.js';
import {
  escapeHtml,
  renderBadge,
  renderCode,
  renderEvidenceRef,
  renderSeverityBadge,
  toAnchorId,
} from '../../src/report/html-components.js';
import { renderHtmlReport } from '../../src/report/html-report.js';
import { REPORT_CLASS_NAMES } from '../../src/report/html-tokens.js';
import { buildReportViewModel, type ReportViewModel } from '../../src/report/view-model.js';
import {
  HOSTILE_STRINGS,
  HOSTILE_TEXT,
  PAGE_1,
  PAGE_2,
  SPECIAL_SCHEME_URLS,
  auditRun,
  edgeCaseAuditRun,
  executionsDisplaySample,
  fixtureUrl,
  httpSafetyEventSamples,
  interaction,
  loadDisplaySample,
  page,
  retry,
  runSummary,
  safety,
  safetyEventSamples,
} from '../helpers/audit-run-fixture.js';

const render = (result: AuditRunResult): string => renderHtmlReport(buildReportViewModel(result));

/** 項目と値の一覧（`renderKeyValueList`）の1項目。 */
const keyValue = (label: string, valueHtml: string): string => `<dt>${escapeHtml(label)}</dt><dd>${valueHtml}</dd>`;

/** `id="…"` の値の一覧（出現の順）。 */
const idsOf = (html: string): string[] => [...html.matchAll(/\sid="([^"]*)"/gu)].map((match) => match[1] ?? '');

/** 文書の中へのリンク（`href="#…"`）の先の一覧。 */
const fragmentTargetsOf = (html: string): string[] => [...html.matchAll(/\shref="#([^"]*)"/gu)].map((match) => match[1] ?? '');

/** `id` の属性を持つ要素の開始の位置（なければ -1）。 */
const positionOfId = (html: string, id: string): number => html.indexOf(` id="${id}"`);

/** `startId` の要素から、`endId` の要素（なければ文書の終わり）までの部分。 */
const sliceBetween = (html: string, startId: string, endId: string | null): string => {
  const start = positionOfId(html, startId);
  expect(start, startId).toBeGreaterThanOrEqual(0);
  const end = endId === null ? html.length : positionOfId(html, endId);
  expect(end, endId ?? 'end').toBeGreaterThan(start);
  return html.slice(start, end);
};

const sectionAnchors = sortByDisplayOrder(REPORT_SECTIONS, REPORT_SECTION_CATALOG).map((section) => REPORT_SECTION_CATALOG[section].anchor);

/**
 * OP-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 14 章、`2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D12）: 技術の記録（規則と証拠、理由のコード、
 * 送り方、事象の一覧、ページの番号とファイル、返事の番号、開いた結果、やり直す前の記録）は、末尾の記録の段に移した。前の本文の確かめは、記録の段で同じ値を
 * 確かめ、本文には、やさしい語の部分（説明、印、リンク）を確かめる。
 */
const recordPartOf = (html: string): string => sliceBetween(html, REPORT_SECTION_CATALOG.RECORD.anchor, null);
/** 本文の終わり（記録の段の前）までの、ページの節。 */
const pagesPartOf = (html: string): string => sliceBetween(html, 'pages', REPORT_SECTION_CATALOG.RECORD.anchor);

describe('renderHtmlReport: document', () => {
  it('is a Japanese static document with the single stylesheet and no style attribute or script', () => {
    const html = render(auditRun());
    expect(html.startsWith('<!DOCTYPE html>\n<html lang="ja">')).toBe(true);
    expect(html.match(/<style/gu)?.length).toBe(1);
    expect(html).not.toMatch(/\sstyle=/iu);
    expect(html).not.toContain('<script');
    expect(html).toContain(`<title>${escapeHtml(HTML_REPORT_TEXT.title)}</title>`);
  });

  it('is deterministic: the same input gives the same string', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    expect(renderHtmlReport(viewModel)).toBe(renderHtmlReport(viewModel));
    expect(render(edgeCaseAuditRun())).toBe(render(edgeCaseAuditRun()));
  });
});

describe('renderHtmlReport: sections (design 6.1.4)', () => {
  it('has the seven sections in the order of the design, each as a level-2 heading', () => {
    const html = render(edgeCaseAuditRun());
    // PL-R（設計書 14 章）: 冒頭はまとめの段、技術の記録（前の「要約」）は末尾の記録の段。
    expect(sectionAnchors).toEqual(['overview', 'critical-findings', 'findings-by-category', 'interactions', 'safety', 'pages', 'record']);
    const positions = sectionAnchors.map((anchor) => html.indexOf(`<h2 id="${anchor}">`));
    for (const [index, position] of positions.entries()) {
      expect(position, sectionAnchors[index]).toBeGreaterThanOrEqual(0);
    }
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    expect(html.match(/<h2 /gu)?.length).toBe(sectionAnchors.length);
    for (const section of REPORT_SECTIONS) {
      expect(html).toContain(`>${escapeHtml(REPORT_SECTION_CATALOG[section].label)}</h2>`);
    }
  });

  it('puts every category section, in the catalog order, inside the category section', () => {
    const html = render(edgeCaseAuditRun());
    const categoryPart = sliceBetween(html, 'findings-by-category', 'interactions');
    const anchors = sortByDisplayOrder(REPORT_CATEGORY_SECTIONS, REPORT_CATEGORY_SECTION_CATALOG).map(
      (section) => REPORT_CATEGORY_SECTION_CATALOG[section].anchor,
    );
    const positions = anchors.map((anchor) => categoryPart.indexOf(`<h3 id="${anchor}">`));
    for (const [index, position] of positions.entries()) {
      expect(position, anchors[index]).toBeGreaterThanOrEqual(0);
    }
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    for (const section of REPORT_CATEGORY_SECTIONS) {
      expect(categoryPart).toContain(`>${escapeHtml(REPORT_CATEGORY_SECTION_CATALOG[section].label)}</h3>`);
    }
  });

  it('lists only the critical findings (criticalSection) in the critical section', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const criticalPart = sliceBetween(html, 'critical-findings', 'findings-by-category');
    expect(viewModel.criticalFindings.length).toBeGreaterThan(0);
    for (const view of viewModel.findings) {
      const expected = viewModel.criticalFindings.includes(view);
      expect(criticalPart.includes(escapeHtml(view.finding.message)), view.finding.findingId).toBe(expected);
    }
  });

  // T44f（Task 44 の設計書 P3-1 の D）: 「重大な指摘」の節は、Finding の行を出し直さず、分類ごとの節の行へのリンクの一覧にする（ページの節の一覧と同じ形）。
  it('lists the critical findings as links to their rows in the category sections, not as rows again (T44f)', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const criticalPart = sliceBetween(html, 'critical-findings', 'findings-by-category');
    expect(criticalPart).not.toContain('<table');
    expect(criticalPart).not.toContain(`class="${REPORT_CLASS_NAMES.findingRow}"`);
    for (const view of viewModel.criticalFindings) {
      const anchor = toAnchorId('finding', view.finding.findingId);
      expect(criticalPart, view.finding.findingId).toContain(`href="#${anchor}"`);
      // リンク先の行は、分類ごとの節にある。
      expect(sliceBetween(html, 'findings-by-category', 'interactions'), view.finding.findingId).toContain(`id="${anchor}"`);
    }
  });

  it('says that there is no finding in a section without findings', () => {
    const html = render(auditRun());
    const criticalPart = sliceBetween(html, 'critical-findings', 'findings-by-category');
    expect(criticalPart).toContain(escapeHtml(HTML_REPORT_TEXT.noFindings));
    expect(criticalPart).not.toContain('<table');
  });
});

describe('renderHtmlReport: contents (plan Task 16 Step 4)', () => {
  it('shows the Run Status with its Japanese label', () => {
    const html = render(edgeCaseAuditRun());
    const summary = sliceBetween(html, 'record', null);
    expect(summary).toContain('data-value="PARTIAL"');
    expect(summary).toContain(escapeHtml(RUN_STATUS_CATALOG.PARTIAL.label));
  });

  // CCX-29（CC-039）: BeakSight の版と Playwright の版のラベル（CLI の版の違いの知らせと共用）を、文字のまま固定する。
  it('shows the BeakSight version and the Playwright version with their labels as before', () => {
    const html = render(auditRun({ run: { toolVersion: '9.8.7', environment: { ...runSummary().environment, playwrightVersion: '6.5.4' } } }));
    const code = (value: string): string => `<code class="${REPORT_CLASS_NAMES.identifier}">${value}</code>`;
    expect(sliceBetween(html, 'record', null)).toContain(keyValue('BeakSight の版', code('9.8.7')));
    expect(html).toContain(keyValue('Playwright', code('6.5.4')));
  });

  it('shows the page coverage from the view model', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const summary = sliceBetween(renderHtmlReport(viewModel), 'record', null);
    const { coverage } = viewModel.summary;
    const labels = RUN_SUMMARY_TEXT.coverage;
    expect(summary).toContain(keyValue(labels.discovered, formatCount(coverage.discovered)));
    expect(summary).toContain(keyValue(labels.audited, formatCount(coverage.audited)));
    expect(summary).toContain(keyValue(labels.partial, formatCount(coverage.partial)));
    expect(summary).toContain(keyValue(labels.failed, formatCount(coverage.failed)));
    expect(summary).toContain(keyValue(labels.skipped, formatCount(coverage.skipped)));
  });

  it('shows the ERROR, WARN, INFO and SAFETY counts with their group, and the group totals', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const summary = sliceBetween(renderHtmlReport(viewModel), 'record', null);
    const counts = viewModel.summary.findingCounts;
    expect(counts.bySeverity).toEqual({ ERROR: 1, WARN: 2, INFO: 2, SAFETY: 1 });
    for (const severity of SEVERITIES) {
      const group = SEVERITY_GROUP_CATALOG[SEVERITY_CATALOG[severity].group].label;
      expect(summary, severity).toContain(
        `<tr><td>${escapeHtml(group)}</td><td>${renderSeverityBadge(severity).html}</td><td>${formatCount(counts.bySeverity[severity])}</td></tr>`,
      );
    }
    expect(summary).toContain(formatCount(counts.byGroup.SITE_QUALITY));
    expect(summary).toContain(keyValue(HTML_REPORT_TEXT.summary.totalFindings, formatCount(counts.total)));
  });

  it('uses the counts of the view model as they are (does not count again)', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const altered: ReportViewModel = {
      ...viewModel,
      summary: {
        ...viewModel.summary,
        findingCounts: { total: 9876, bySeverity: { ERROR: 4321, WARN: 0, INFO: 0, SAFETY: 0 }, byGroup: { SITE_QUALITY: 4321, SAFETY: 0 } },
        coverage: { ...viewModel.summary.coverage, discovered: 777 },
      },
    };
    const summary = sliceBetween(renderHtmlReport(altered), 'record', null);
    expect(summary).toContain(formatCount(4321));
    expect(summary).toContain(keyValue(HTML_REPORT_TEXT.summary.totalFindings, formatCount(9876)));
    expect(summary).toContain(keyValue(RUN_SUMMARY_TEXT.coverage.discovered, formatCount(777)));
  });

  it('shows the limits and the incomplete reasons with their code, description and detail', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const summary = sliceBetween(renderHtmlReport(viewModel), 'record', null);
    for (const label of Object.values(HTML_REPORT_TEXT.summary.limits)) {
      expect(summary).toContain(escapeHtml(label));
    }
    const [reason] = viewModel.summary.incompleteReasons;
    expect(reason).toBeDefined();
    expect(summary).toContain(reason!.code);
    expect(summary).toContain(escapeHtml(reason!.description));
    expect(summary).toContain(escapeHtml(reason!.detail!));
  });

  // T44c（Task 44 の設計書 P1-4）: 内側のスクロールの領域を走査しきれなかった理由には、説明の後に次にできることを出す。T44h の判断 (1): ほかの理由にも出す。
  it('shows the next step after the description of INNER_SCROLL_CONTAINER_NOT_TRAVERSED and the other reasons (T44c, T44h (1))', () => {
    const base = edgeCaseAuditRun();
    const [first, ...rest] = base.pages;
    if (first === undefined) throw new Error('the sample has no page');
    const result: AuditRunResult = {
      ...base,
      pages: [{
        ...first,
        incompleteReasons: [
          ...first.incompleteReasons,
          { code: 'INNER_SCROLL_CONTAINER_NOT_TRAVERSED', detail: null },
          { code: 'UNHANDLED_FAILURE', detail: null },
        ],
      }, ...rest],
    };
    const viewModel = buildReportViewModel(result);
    const reasons = viewModel.pages[0]?.incompleteReasons ?? [];
    const inner = reasons.find(({ code }) => code === 'INNER_SCROLL_CONTAINER_NOT_TRAVERSED');
    expect(inner?.nextStep).toBe(INCOMPLETE_REASON_NEXT_STEPS.INNER_SCROLL_CONTAINER_NOT_TRAVERSED);
    expect(reasons.length).toBeGreaterThan(1);
    expect(reasons.every(({ code, nextStep }) => nextStep === INCOMPLETE_REASON_NEXT_STEPS[code])).toBe(true);
    const html = renderHtmlReport(viewModel);
    // OP-3: 本文は説明と次にできること、記録の段はコード・説明・次にできること。
    expect(pagesPartOf(html)).toContain([
      escapeHtml(inner?.description ?? ''),
      escapeHtml(HTML_REPORT_TEXT.reasonNextStep(INCOMPLETE_REASON_NEXT_STEPS.INNER_SCROLL_CONTAINER_NOT_TRAVERSED)),
    ].join(' '));
    expect(pagesPartOf(html)).not.toContain('INNER_SCROLL_CONTAINER_NOT_TRAVERSED');
    expect(recordPartOf(html)).toContain([
      renderCode('INNER_SCROLL_CONTAINER_NOT_TRAVERSED').html,
      escapeHtml(inner?.description ?? ''),
      escapeHtml(HTML_REPORT_TEXT.reasonNextStep(INCOMPLETE_REASON_NEXT_STEPS.INNER_SCROLL_CONTAINER_NOT_TRAVERSED)),
    ].join(' '));
  });

  it('shows each finding with its message as written by the rule, rule ID and version, viewport, Evidence and screenshots', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const categoryPart = sliceBetween(html, 'findings-by-category', 'interactions');
    // OP-3: Rule の ID と版、Evidence の参照は、記録の段の問題の技術の記録（本文の行へのリンクつき）。
    const record = sliceBetween(recordPartOf(html), toAnchorId('record', 'findings'), toAnchorId('record', 'interactions'));
    for (const view of viewModel.findings) {
      const { finding } = view;
      expect(categoryPart).toContain(escapeHtml(finding.message));
      expect(categoryPart).not.toContain(escapeHtml(finding.ruleId));
      expect(record).toContain(escapeHtml(finding.ruleId));
      expect(record).toContain(`href="#${toAnchorId('finding', finding.findingId)}"`);
      for (const reference of view.evidence) {
        expect(categoryPart).not.toContain(reference.evidenceId);
        expect(record).toContain(reference.evidenceId);
        expect(reference.location).not.toBeNull();
        expect(record).toContain(`href="${reference.location!.path}"`);
        expect(record).toContain(escapeHtml(reference.location!.pointer));
      }
      for (const screenshot of view.screenshots) {
        expect(categoryPart).toContain(`href="${screenshot.relativePath}"`);
        expect(record).toContain(screenshot.evidenceId);
      }
    }
    expect(categoryPart).not.toContain(escapeHtml(ruleVersionText(1)));
    expect(record).toContain(escapeHtml(ruleVersionText(1)));
    expect(categoryPart).toContain(escapeHtml(VIEWPORT_PROFILE_CATALOG.desktop.label));
    // Finding が参照するスクリーンショット（直接と、同じページ・同じビューポート）へのリンクがある。
    expect(categoryPart).toContain('href="pages/PAGE-000001/desktop/viewport.png"');
    expect(categoryPart).toContain('href="pages/PAGE-000002/desktop/viewport.png"');
  });

  it('links each finding to its page in the page list', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const findingRow = sliceBetween(html, 'finding-FIND-000005', null).split('</tr>')[0] ?? '';
    expect(findingRow).toContain('href="#page-PAGE-000002"');
  });

  it('shows the interactions with the Japanese status and not-verifiable kind, and the reason with its description and escaped detail', () => {
    const html = render(edgeCaseAuditRun());
    const interactions = sliceBetween(html, 'interactions', 'safety');
    const record = sliceBetween(recordPartOf(html), toAnchorId('record', 'interactions'), toAnchorId('record', 'safety'));
    expect(interactions).toContain(escapeHtml(INTERACTION_STATUS_CATALOG.NOT_VERIFIABLE.label));
    expect(interactions).toContain(escapeHtml(INTERACTION_NOT_VERIFIABLE_KIND_CATALOG.CHECK_NOT_COMPLETED.label));
    // C18o: 理由は、コード、日本語の説明、詳細で示す。見本の危険な文字列は、理由の詳細（`reasonDetail`）にある（C18n）。OP-3: 本文は説明だけで、コードと
    // 詳細は記録の段。
    expect(interactions).not.toContain('CANDIDATE_IDENTITY_NOT_REDISCOVERED');
    expect(record).toContain(renderCode('CANDIDATE_IDENTITY_NOT_REDISCOVERED').html);
    expect(interactions).toContain(escapeHtml(describeInteractionReason('CANDIDATE_IDENTITY_NOT_REDISCOVERED')));
    expect(interactions).not.toContain(escapeHtml(HOSTILE_TEXT));
    expect(record).toContain(escapeHtml(HOSTILE_TEXT));
    expect(interactions).not.toContain(HOSTILE_STRINGS.scriptTag);
    expect(record).not.toContain(HOSTILE_STRINGS.scriptTag);
    expect(interactions).toContain(escapeHtml(`メニュー ${HOSTILE_STRINGS.attributeBreak}`));
    expect(interactions).toContain('href="#page-PAGE-000001"');
    expect(record).toContain('href="#page-PAGE-000001"');
  });

  /** Interaction の表の行（`<tr>` の中身）の一覧。 */
  const interactionRows = (html: string): string[] =>
    (sliceBetween(html, 'interactions', 'safety').split('<tbody>')[1]?.split('</table>')[0] ?? '')
      .split('</tr>')
      .filter((row) => row.startsWith('<tr'));

  /** 行の欄（`<td>` の中身）の一覧。 */
  const interactionCellsOf = (row: string): string[] =>
    row
      .split('<td>')
      .slice(1)
      .map((cell) => cell.split('</td>')[0] ?? '');

  // C18o（Task 19 の前の整理の設計書 5.1.2 の「表示」）: Interaction の理由は、ページの未完了の理由の一覧と同じ部品で、
  // コード、日本語の説明、詳細の順に示す。詳細のない理由は、コードと説明だけを示す。
  it('shows the reason of each interaction in the reason column the same way as the incomplete reasons of a page (C18o)', () => {
    const columns = HTML_REPORT_TEXT.interactions.columns;
    // PL-R（plain UI の設計書 14 章、5 章）: 報告だけの列の見出しを、画面と同じやさしい言葉にした。
    expect(columns).toEqual(['ページ', '画面の幅', '押したもの', '結果', '確かめられなかったわけ', '理由', '証拠']);
    // OP-3: 本文の表は、理由を説明だけで出す（`plainColumns`）。コード・説明・詳細の理由と証拠は、記録の段の表（`record.interactionColumns`）。
    const plainColumns = HTML_REPORT_TEXT.interactions.plainColumns;
    expect(plainColumns).toEqual(['ページ', '画面の幅', '押したもの', '結果', '確かめられなかったわけ', 'くわしいわけ']);
    const plainReasonColumn = plainColumns.indexOf('くわしいわけ');
    const recordColumns = HTML_REPORT_TEXT.record.interactionColumns;
    const reasonColumn = recordColumns.indexOf('理由');
    const base = edgeCaseAuditRun();
    const withoutDetail = interaction(90, PAGE_1, 'EXECUTION_FAILED', null, { reason: 'CLICK_FAILED', reasonDetail: null });
    // 見本の PAGE-000001 に、詳細のない Interaction の理由と、ページの未完了の理由（比べるため）を加える。
    const result: AuditRunResult = {
      ...base,
      pages: base.pages.map((view) =>
        view.pageId === PAGE_1
          ? {
              ...view,
              evidence: [...view.evidence, withoutDetail],
              incompleteReasons: [{ code: 'REQUIRED_WORK_NOT_VERIFIED', detail: 'page reason detail' }],
            }
          : view),
    };
    const viewModel = buildReportViewModel(result);
    const html = renderHtmlReport(viewModel);
    const rows = interactionRows(html);
    const recordPart = sliceBetween(recordPartOf(html), toAnchorId('record', 'interactions'), toAnchorId('record', 'safety'));
    const recordRows = (recordPart.split('<tbody>')[1]?.split('</table>')[0] ?? '').split('</tr>').filter((row) => row.startsWith('<tr'));
    expect(rows).toHaveLength(viewModel.interactions.items.length);
    expect(recordRows).toHaveLength(viewModel.interactions.items.length);
    expect(viewModel.interactions.items.some((item) => item.reason.detail === null)).toBe(true);
    expect(viewModel.interactions.items.some((item) => item.reason.detail === HOSTILE_TEXT)).toBe(true);
    for (const [index, item] of viewModel.interactions.items.entries()) {
      const cells = interactionCellsOf(rows[index] ?? '');
      const recordCells = interactionCellsOf(recordRows[index] ?? '');
      expect(cells, `${index}`).toHaveLength(plainColumns.length);
      expect(recordCells, `${index}`).toHaveLength(recordColumns.length);
      const { code, description, detail } = item.reason;
      expect(description, `${index}`).toBe(describeInteractionReason(code));
      expect(cells[plainReasonColumn], `${index}`).toBe(escapeHtml(description));
      expect(recordCells[reasonColumn], `${index}`).toBe(
        [renderCode(code).html, escapeHtml(description), ...(detail === null ? [] : [renderCode(detail).html])].join(' '),
      );
    }
    // ページの未完了の理由の一覧も、同じ形（コード、説明、詳細を空白でつないだもの）で示す。T44h の判断 (1): ページの理由は、説明の後に次にできることが続く。
    // OP-3: 本文は説明と次にできること、記録の段がコード・説明・次にできること・詳細。
    const [pageReason] = viewModel.pages[0]?.incompleteReasons ?? [];
    expect(pageReason).toBeDefined();
    expect(pagesPartOf(html)).toContain(
      [escapeHtml(pageReason!.description), escapeHtml(HTML_REPORT_TEXT.reasonNextStep(pageReason!.nextStep ?? ''))].join(' '),
    );
    expect(recordPartOf(html)).toContain(
      [
        renderCode(pageReason!.code).html,
        escapeHtml(pageReason!.description),
        escapeHtml(HTML_REPORT_TEXT.reasonNextStep(pageReason!.nextStep ?? '')),
        renderCode(pageReason!.detail!).html,
      ].join(' '),
    );
    expect(html).not.toContain('<script');
  });

  it('shows the Safety summary: guard, blocked actions, excluded candidates, violations and truncation', () => {
    const base = runSummary();
    const html = render(
      auditRun({
        run: {
          safety: {
            ...base.safety,
            blockedRequestsByMethod: { POST: 2 },
            blockedActions: { ...base.safety.blockedActions, requests: 3, popups: 1 },
            excludedInteractionCandidateCount: 4,
            invariantViolationCount: 5,
            invariantViolations: [{ code: 'TEST_VIOLATION', message: HOSTILE_TEXT }],
            recordTruncated: true,
            // SAFE-2 の 4: 違反にしない止めた記録と、外部スキームへの移動の試みの数。
            frameClassificationFailureCount: 6,
            readNavigationFailureCount: 7,
            externalSchemeNavigationCount: 8,
            // Q12（B-08）: 後片付けの不調の記号ごとの数（記録の段）。
            ownerCleanupAnomaliesByCode: { INTERACTION_OWNER_CLOSE_TIMED_OUT: 9 },
          },
        },
      }),
    );
    const safety = sliceBetween(html, 'safety', 'pages');
    const text = HTML_REPORT_TEXT.safety;
    expect(safety).toContain(keyValue(text.guard, escapeHtml(text.guardEnabled)));
    expect(safety).toContain(keyValue(text.blockedActions.requests, formatCount(3)));
    expect(safety).toContain(keyValue(text.blockedActions.popups, formatCount(1)));
    expect(safety).toContain(keyValue(text.blockedActions.frameChecks, formatCount(6)));
    expect(safety).toContain(keyValue(text.blockedActions.readNavigations, formatCount(7)));
    expect(safety).toContain(keyValue(text.blockedActions.externalApps, formatCount(8)));
    expect(safety).toContain(keyValue(text.excludedInteractionCandidates, formatCount(4)));
    expect(safety).toContain(keyValue(text.invariantViolationCount, formatCount(5)));
    expect(safety).toContain(escapeHtml(text.lowerBoundNote));
    // OP-3: 送り方ごとの数と、安全の決まりに反したことの記号は、記録の段の安全の技術の記録。
    const record = sliceBetween(recordPartOf(html), toAnchorId('record', 'safety'), toAnchorId('record', 'pages'));
    for (const value of ['POST', 'TEST_VIOLATION', escapeHtml(HOSTILE_TEXT), 'INTERACTION_OWNER_CLOSE_TIMED_OUT', escapeHtml(text.cleanupAnomaliesCaption)]) {
      expect(safety, value).not.toContain(value);
      expect(record, value).toContain(value);
    }
  });

  it('keeps the caption and the column headers of the Safety tables without rows, so that each "なし" says what it is about (R16f)', () => {
    const viewModel = buildReportViewModel(auditRun());
    // 見本の前提: メソッドごとの遮断の件数も、違反もない。
    expect(Object.keys(viewModel.safety.blockedRequestsByMethod)).toEqual([]);
    expect(viewModel.safety.invariantViolations).toEqual([]);
    // OP-3: 送り方ごとの表と違反の表は、記録の段の安全の技術の記録。
    const safety = sliceBetween(recordPartOf(renderHtmlReport(viewModel)), toAnchorId('record', 'safety'), toAnchorId('record', 'pages'));
    const text = HTML_REPORT_TEXT.safety;
    const none = escapeHtml(REPORT_COMPONENT_TEXT.none);
    for (const [caption, columns] of [
      [text.methodsCaption, text.methodColumns],
      [text.violationsCaption, text.violationColumns],
    ] as const) {
      const table = safety.split(`<caption>${escapeHtml(caption)}</caption>`)[1]?.split('</table>')[0];
      expect(table, caption).toBeDefined();
      for (const column of columns) {
        expect(table, caption).toContain(`<th scope="col">${escapeHtml(column)}</th>`);
      }
      expect(table, caption).toContain(`<td colspan="${columns.length}">`);
      expect(table, caption).toContain(none);
    }
  });

  it('shows the page list: anchor, page and viewport states, reasons, page.json and screenshots', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const pages = sliceBetween(html, 'pages', null);
    for (const [index, pageView] of viewModel.pages.entries()) {
      // OP-3: 本文の見出しは何番目のページか（ページの番号とファイルは、記録の段のページの技術の記録）。
      expect(pages).toContain(`<h3 id="page-${pageView.pageId}">${escapeHtml(HTML_REPORT_TEXT.pages.heading(formatInteger(index + 1)))}</h3>`);
      expect(pagesPartOf(html)).not.toContain(`href="${pageView.pageJsonPath}"`);
      expect(recordPartOf(html)).toContain(`href="${pageView.pageJsonPath}"`);
      for (const screenshot of pageView.screenshots) {
        expect(pages).toContain(`href="${screenshot.relativePath}"`);
      }
    }
    for (const viewport of VIEWPORT_PROFILES) {
      expect(pages).toContain(escapeHtml(VIEWPORT_PROFILE_CATALOG[viewport].label));
    }
    expect(pages).toContain('data-value="AUDITED"');
    expect(pages).toContain('href="pages/PAGE-000001/visible-text.txt"');
  });

  it('shows the reasons of a page and of its viewports', () => {
    const html = render(
      auditRun({
        run: { skippedPageCount: 1, discoveredPageCount: 2 },
        pages: [...auditRun().pages, page(PAGE_2, '/skipped.html', 'SKIPPED')],
      }),
    );
    const skippedPage = sliceBetween(html, `page-${PAGE_2}`, REPORT_SECTION_CATALOG.RECORD.anchor);
    expect(skippedPage).toContain('data-value="SKIPPED"');
    // OP-3: 本文は理由の説明（ページと、画面の幅ごと）。理由のコードは、記録の段のページの技術の記録。
    expect(skippedPage).not.toContain('MAX_PAGES_REACHED');
    expect(skippedPage.split(escapeHtml(describeIncompleteReason('MAX_PAGES_REACHED'))).length - 1).toBeGreaterThanOrEqual(3);
    expect(sliceBetween(recordPartOf(html), toAnchorId('record', 'pages'), null).match(/MAX_PAGES_REACHED/gu)?.length).toBeGreaterThanOrEqual(3);
  });
});

// L6（サイトへの負荷の制御の設計書 3.1 の7、4.5）: 要約の小節「サイトへの負荷」。「上限」の小節の後、「未完了の理由」と「実行の環境」の
// 前に置き、表示用モデルの `summary.load` の値を、書式（`format.ts`）にかけて示す。HTML の側では数え直さない。
describe('renderHtmlReport: the site load in the summary (L6)', () => {
  /** 負荷の記録だけを、項目ごとに異なる値の見本にした Run（Run の理由がある見本。未完了の理由の小節に表がある）。 */
  const loadRun = (): AuditRunResult => {
    const result = edgeCaseAuditRun();
    return { ...result, run: { ...result.run, load: loadDisplaySample() } };
  };
  const summaryAnchor = (key: string): string => toAnchorId('record', key);
  // 小節の終わりは、次の小節（R6 で加えた「実行の記録」）の見出しの前。
  const loadPart = (html: string): string => sliceBetween(html, summaryAnchor('load'), summaryAnchor('executions'));
  const items = HTML_REPORT_TEXT.summary.load;

  it('puts the site load subsection right after the limits, before the incomplete reasons and the environment', () => {
    const html = render(loadRun());
    const positions = ['limits', 'load', 'reasons', 'environment'].map((key) => positionOfId(html, summaryAnchor(key)));
    for (const position of positions) {
      expect(position).toBeGreaterThanOrEqual(0);
    }
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    const summary = sliceBetween(html, 'record', null);
    expect(summary).toContain(`<h3 id="${summaryAnchor('load')}">${escapeHtml(RUN_SUMMARY_TEXT.loadHeading)}</h3>`);
    // 要約の小見出しは、R6 で「実行の記録」を加えて8つ（Run、ページの網羅、指摘の件数、上限、サイトへの負荷、実行の記録、未完了の理由、
    // 実行の環境）。OP-3: 本文から移した技術の記録の 4 つ（問題、押して確かめた操作、安全、ページ）を足して 12。
    expect(summary.match(/<h3 /gu)?.length).toBe(12);
  });

  it('explains in one paragraph that the values are the requests sent to the site, with the navigation interval', () => {
    const part = loadPart(render(loadRun()));
    expect(part).toContain(`<p>${escapeHtml(HTML_REPORT_TEXT.summary.loadNote)}</p>`);
    expect(part.match(/<p>/gu)?.length).toBe(1);
  });

  it('shows every item of the site load from the view model, in the shared formats, as a key-value list', () => {
    const viewModel = buildReportViewModel(loadRun());
    const part = loadPart(renderHtmlReport(viewModel));
    const { load } = viewModel.summary;
    const { requests } = load;
    const withPeak = (origin: { readonly count: number; readonly peakPerMinute: number }): string =>
      escapeHtml(formatRequestsWithPeak(origin));
    const expected = [
      keyValue(items.minNavigationInterval, escapeHtml(formatDuration(load.minNavigationIntervalMs))),
      keyValue(items.maxInteractionsPerPage, escapeHtml(formatCount(load.maxInteractionsPerPage ?? Number.NaN))),
      keyValue(items.navigationCount, escapeHtml(formatTimes(load.navigationCount))),
      keyValue(items.pacingWait, escapeHtml(formatElapsedTime(load.pacingWaitMs))),
      keyValue(RUN_SUMMARY_TEXT.allowedOriginRequests, withPeak(requests.allowedOrigins)),
      keyValue(items.otherOriginRequests, withPeak(requests.otherOrigins)),
      keyValue(items.servedFromCache, escapeHtml(formatCount(requests.servedFromCache))),
      keyValue(items.withheldOtherOrigins, escapeHtml(formatCount(requests.withheldOtherOrigins))),
    ];
    // 項目の順のまま、1つの一覧（`renderKeyValueList`）にある。
    expect(part).toContain(`<dl class="${REPORT_CLASS_NAMES.keyValueList}">${expected.join('')}</dl>`);
    // 見本の値の書式の確かめ（1分あたりの最大を添えた件数、時間、読み込みの回数。回数の単位は L7 で「回」にした）。
    expect(part).toContain(keyValue(RUN_SUMMARY_TEXT.allowedOriginRequests, escapeHtml('3,400件（1分あたり最大 210件）')));
    expect(part).toContain(keyValue(items.otherOriginRequests, escapeHtml('56件（1分あたり最大 7件）')));
    expect(part).toContain(keyValue(items.navigationCount, escapeHtml('1,234回')));
    expect(part).toContain(keyValue(items.minNavigationInterval, escapeHtml('2.5秒')));
    // 待った時間の合計は、経過時間の書式（時間・分・秒。L7）で示す（見本は 98,765ms）。
    expect(part).toContain(keyValue(items.pacingWait, escapeHtml('1分38秒')));
    expect(part).not.toContain('<table');
    // L14: 1 ページの操作の上限を指定していない Run は「指定なし」。
    const unlimited = loadRun();
    const { maxInteractionsPerPage: _omitted, ...withoutLimit } = unlimited.run.load;
    const unlimitedPart = loadPart(renderHtmlReport(buildReportViewModel({ ...unlimited, run: { ...unlimited.run, load: withoutLimit } })));
    expect(unlimitedPart).toContain(keyValue(items.maxInteractionsPerPage, escapeHtml(RUN_SUMMARY_TEXT.limitNotSpecified)));
  });

  it('uses the site load of the view model as it is (does not count or compute again)', () => {
    const viewModel = buildReportViewModel(loadRun());
    const { load } = viewModel.summary;
    const altered: ReportViewModel = {
      ...viewModel,
      summary: {
        ...viewModel.summary,
        load: {
          ...load,
          navigationCount: 4321,
          pacingWaitMs: (65 * 60 + 30) * 1000,
          requests: { ...load.requests, servedFromCache: 8765, otherOrigins: { count: 11, peakPerMinute: 13 } },
        },
      },
    };
    const part = loadPart(renderHtmlReport(altered));
    expect(part).toContain(keyValue(items.navigationCount, escapeHtml(formatTimes(4321))));
    expect(part).toContain(keyValue(items.servedFromCache, escapeHtml(formatCount(8765))));
    expect(part).toContain(keyValue(items.otherOriginRequests, escapeHtml(formatRequestsWithPeak({ count: 11, peakPerMinute: 13 }))));
    expect(part).toContain(keyValue(items.navigationCount, escapeHtml('4,321回')));
    expect(part).toContain(keyValue(items.pacingWait, escapeHtml(formatElapsedTime((65 * 60 + 30) * 1000))));
    expect(part).toContain(keyValue(items.pacingWait, escapeHtml('1時間5分')));
    expect(part).toContain(keyValue(items.otherOriginRequests, escapeHtml('11件（1分あたり最大 13件）')));
  });
});

// R6（中断した Run の再開の設計書 4.8 の「表示」）: 要約の小節「実行の記録」。「サイトへの負荷」の小節の後、「未完了の理由」の前に置き
// （CLI の結果の行の順と同じ）、表示用モデルの `summary.executions` の回数と一覧を、書式（`format.ts`）と表示カタログ
// （`RUN_EXECUTION_END_REASON_CATALOG`）で示す。HTML の側では数え直さない。
describe('renderHtmlReport: the executions in the summary (R6)', () => {
  /** 実行の記録だけを、3回の実行の見本にした Run（Run の理由がある見本。未完了の理由の小節に表がある）。 */
  const executionsRun = (executions: AuditRunResult['run']['executions'] = executionsDisplaySample()): AuditRunResult => {
    const result = edgeCaseAuditRun();
    return { ...result, run: { ...result.run, executions } };
  };
  const summaryAnchor = (key: string): string => toAnchorId('record', key);
  const executionsPart = (html: string): string => sliceBetween(html, summaryAnchor('executions'), summaryAnchor('reasons'));
  const text = HTML_REPORT_TEXT.summary;

  /** 小節の中の表の行（`<tbody>` の中の `<tr>` の中身）の一覧。 */
  const rowsOf = (part: string): string[] =>
    (part.split('<tbody>')[1]?.split('</tbody>')[0] ?? '').split('</tr>').filter((row) => row.startsWith('<tr'));

  /** 行の欄（`<td>` の中身）の一覧。 */
  const cellsOf = (row: string): string[] =>
    row
      .split('<td>')
      .slice(1)
      .map((cell) => cell.split('</td>')[0] ?? '');

  /** 終わり方の欄の期待値: カタログのラベルのバッジ、コード、カタログの説明を、空白でつないだもの。 */
  const endReasonCell = (reason: RunExecutionEndReason): string => {
    const spec = RUN_EXECUTION_END_REASON_CATALOG[reason];
    return [renderBadge(spec, reason).html, renderCode(reason).html, escapeHtml(spec.description)].join(' ');
  };

  /** 1つの実行の行の欄の期待値（何回目、開始の日時、終了の日時、終わり方）。 */
  const expectedCells = (execution: RunExecution, index: number): string[] => [
    escapeHtml(ordinalText(index + 1)),
    escapeHtml(formatDateTime(execution.startedAt)),
    escapeHtml(formatDateTime(execution.finishedAt)),
    endReasonCell(execution.endReason),
  ];

  it('puts the executions subsection right after the site load, before the incomplete reasons and the environment', () => {
    const html = render(executionsRun());
    const positions = ['limits', 'load', 'executions', 'reasons', 'environment'].map((key) => positionOfId(html, summaryAnchor(key)));
    for (const position of positions) {
      expect(position).toBeGreaterThanOrEqual(0);
    }
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    const summary = sliceBetween(html, 'record', null);
    expect(summary).toContain(`<h3 id="${summaryAnchor('executions')}">${escapeHtml(text.executionsHeading)}</h3>`);
  });

  it('explains the executions in one paragraph and shows the number of executions and of resumes from the view model', () => {
    const viewModel = buildReportViewModel(executionsRun());
    const part = executionsPart(renderHtmlReport(viewModel));
    const { executions } = viewModel.summary;
    expect(part).toContain(`<p>${escapeHtml(text.executionsNote)}</p>`);
    expect(part.match(/<p>/gu)?.length).toBe(1);
    expect(part).toContain(
      `<dl class="${REPORT_CLASS_NAMES.keyValueList}">${[
        keyValue(text.executions.count, escapeHtml(formatTimes(executions.count))),
        keyValue(text.executions.resumeCount, escapeHtml(formatTimes(executions.resumeCount))),
      ].join('')}</dl>`,
    );
    // 見本の値の書式の確かめ（3回の実行、再開は2回）。
    expect(part).toContain(keyValue(text.executions.count, escapeHtml('3回')));
    expect(part).toContain(keyValue(text.executions.resumeCount, escapeHtml('2回')));
  });

  it('lists every execution in its order: the ordinal, the start and end date-times, and the end reason with its label, code and description', () => {
    const viewModel = buildReportViewModel(executionsRun());
    const part = executionsPart(renderHtmlReport(viewModel));
    for (const column of text.executionColumns) {
      expect(part).toContain(`<th scope="col">${escapeHtml(column)}</th>`);
    }
    const rows = rowsOf(part);
    const { items } = viewModel.summary.executions;
    expect(rows).toHaveLength(items.length);
    expect(rows).toHaveLength(3);
    items.forEach((execution, index) => {
      expect(cellsOf(rows[index] ?? ''), `${index}`).toEqual(expectedCells(execution, index));
    });
    // 見本の値の書式の確かめ（日時は `Asia/Tokyo`。終わり方は、ラベル、コード、説明）。
    const [first, second, third] = rows.map(cellsOf);
    expect(first).toEqual([
      escapeHtml('1回目'),
      escapeHtml('2026-10-01 09:00:00 JST'),
      escapeHtml('2026-10-01 10:00:00 JST'),
      endReasonCell('STOPPED_BY_RUNTIME_LIMIT'),
    ]);
    expect(second?.[2]).toBe(escapeHtml('2026-10-02 09:30:15 JST'));
    expect(second?.[3]).toContain(`data-value="INTERRUPTED_ABNORMALLY">${escapeHtml(RUN_EXECUTION_END_REASON_CATALOG.INTERRUPTED_ABNORMALLY.label)}<`);
    expect(third?.[0]).toBe(escapeHtml('3回目'));
    expect(third?.[3]).toContain(escapeHtml(RUN_EXECUTION_END_REASON_CATALOG.COMPLETED.description));
  });

  it('shows one execution and no resume for a Run that was not interrupted', () => {
    const viewModel = buildReportViewModel(auditRun());
    const part = executionsPart(renderHtmlReport(viewModel));
    expect(part).toContain(keyValue(text.executions.count, escapeHtml('1回')));
    expect(part).toContain(keyValue(text.executions.resumeCount, escapeHtml('0回')));
    const rows = rowsOf(part);
    expect(rows).toHaveLength(1);
    const [execution] = viewModel.summary.executions.items;
    expect(cellsOf(rows[0] ?? '')).toEqual(expectedCells(execution, 0));
    expect(execution.endReason).toBe('COMPLETED');
  });

  it('escapes the recorded values of the executions', () => {
    const [first, ...rest] = executionsDisplaySample();
    const html = render(executionsRun([{ ...first, startedAt: HOSTILE_TEXT, finishedAt: HOSTILE_STRINGS.scriptTag }, ...rest]));
    const part = executionsPart(html);
    // 解析できない日時は、記録されたままの文字列を示す（`formatDateTime`）。HTML には、エスケープして入れる。
    expect(part).toContain(`<td>${escapeHtml(HOSTILE_TEXT)}</td>`);
    expect(part).toContain(`<td>${escapeHtml(HOSTILE_STRINGS.scriptTag)}</td>`);
    expect(part).not.toContain(HOSTILE_STRINGS.scriptTag);
    expect(part).not.toContain(HOSTILE_STRINGS.attributeBreak);
    expect(html).not.toContain('<script');
  });

  it('uses the executions of the view model as they are (does not count again)', () => {
    const viewModel = buildReportViewModel(executionsRun());
    const { executions } = viewModel.summary;
    const altered: ReportViewModel = {
      ...viewModel,
      summary: {
        ...viewModel.summary,
        executions: {
          count: 9, resumeCount: 4, lastEndReason: executions.lastEndReason, lastFinishedAt: executions.lastFinishedAt, items: [executions.items[0]],
        },
      },
    };
    const part = executionsPart(renderHtmlReport(altered));
    expect(part).toContain(keyValue(text.executions.count, escapeHtml(formatTimes(9))));
    expect(part).toContain(keyValue(text.executions.resumeCount, escapeHtml(formatTimes(4))));
    expect(rowsOf(part)).toHaveLength(1);
  });
});

/** PAGE-000001: 再試行の前の試行の Safety（popup 1件）と、最終の試行の Safety（すべての種類）。 */
const safetyEventsRun = (): AuditRunResult => {
  const retried = safety(20, PAGE_1, 'desktop', {
    scope: 'INTERACTION',
    blockedPopups: [{ url: fixtureUrl('/retry-popup.html'), reason: 'INTERACTION_FROZEN' }],
  });
  const all = safety(21, PAGE_1, 'mobile', safetyEventSamples());
  return auditRun({
    run: { retries: [retry(fixtureUrl('/'), 1, [retried])] },
    pages: [page(PAGE_1, '/', 'AUDITED', [retried, all])],
  });
};

describe('renderHtmlReport: the Safety events (design 6.1.10)', () => {
  /** Safety の節の、事象の一覧の小見出しから節の終わりまで。 */
  // OP-3: 事象の一覧は、記録の段の安全の技術の記録の中。
  const eventsPart = (html: string): string => sliceBetween(html, 'safety-events', toAnchorId('record', 'pages'));

  /** 事象の表の行（`<tr>` の中身）の一覧。 */
  const eventRows = (html: string): string[] =>
    (eventsPart(html).split('</table>')[0] ?? '').split('<tbody>')[1]?.split('</tr>').filter((row) => row.startsWith('<tr')) ?? [];

  it('shows a table of the events with the columns of the design, one row per event', () => {
    const viewModel = buildReportViewModel(safetyEventsRun());
    const html = renderHtmlReport(viewModel);
    const part = eventsPart(html);
    expect(recordPartOf(html)).toContain(
      `<h4 id="safety-events">${escapeHtml(HTML_REPORT_TEXT.safety.eventsHeading)}</h4>`,
    );
    // C18a: 外部スキームへの移動の試みは、遮断したものではなく記録したものなので、見出しは遮断と記録の両方を含む意味にする。
    // PL-R（plain UI の設計書 14 章、5 章）: 報告だけの見出しと列の見出しを、画面と同じやさしい言葉にした（列の並びは変えない）。
    expect(HTML_REPORT_TEXT.safety.eventsHeading).toBe('安全のために止めたことの一覧');
    expect(HTML_REPORT_TEXT.safety.eventColumns).toEqual(['種類', 'ページ', '画面の幅', '送り方（メソッド）', 'アドレス（URL）', '押す候補', '理由', '証拠']);
    for (const column of HTML_REPORT_TEXT.safety.eventColumns) {
      expect(part).toContain(`<th scope="col">${escapeHtml(column)}</th>`);
    }
    // 見本の記録（`safetyEventSamples` の13件。C18a で外部スキームへの移動の試みを1件加えた）と、再試行の前の試行の popup の1件。
    const sampleCount = Object.values(safetyEventSamples()).reduce((sum, events) => sum + events.length, 0);
    expect(sampleCount).toBe(13);
    expect(viewModel.safety.events.length).toBe(sampleCount + 1);
    const rows = eventRows(html);
    expect(rows).toHaveLength(viewModel.safety.events.length);
    for (const [index, event] of viewModel.safety.events.entries()) {
      const row = rows[index] ?? '';
      expect(row, `${index}`).toContain(escapeHtml(SAFETY_EVENT_KIND_CATALOG[event.kind].label));
      expect(row, `${index}`).toContain('href="#page-PAGE-000001"');
      expect(row, `${index}`).toContain(escapeHtml(VIEWPORT_PROFILE_CATALOG[event.viewport!].label));
      expect(row, `${index}`).toContain(renderCode(event.reason).html);
      expect(event.location?.path).toBe('pages/PAGE-000001/page.json');
      expect(row, `${index}`).toContain(renderEvidenceRef(event.evidenceId, event.location!.path, event.location!.pointer).html);
      if (event.method !== null) {
        expect(row, `${index}`).toContain(renderCode(event.method).html);
      }
      if (event.url === null) {
        expect(row, `${index}`).toContain(escapeHtml(REPORT_COMPONENT_TEXT.none));
      } else {
        expect(row, `${index}`).toContain(escapeHtml(event.url));
      }
    }
  });

  /** 行の欄（`<td>` の中身）の一覧。 */
  const cellsOf = (row: string): string[] =>
    row
      .split('<td>')
      .slice(1)
      .map((cell) => cell.split('</td>')[0] ?? '');

  it('shows the candidate ID in its own column, after the method and the URL (C16e)', () => {
    const viewModel = buildReportViewModel(safetyEventsRun());
    const rows = eventRows(renderHtmlReport(viewModel));
    const columns = HTML_REPORT_TEXT.safety.eventColumns;
    const candidateColumn = columns.indexOf('押す候補');
    expect(candidateColumn).toBe(columns.indexOf('アドレス（URL）') + 1);
    expect(viewModel.safety.events.some((event) => event.candidateId !== null)).toBe(true);
    expect(viewModel.safety.events.some((event) => event.candidateId === null)).toBe(true);
    for (const [index, event] of viewModel.safety.events.entries()) {
      const cells = cellsOf(rows[index] ?? '');
      expect(cells, `${index}`).toHaveLength(columns.length);
      const methodCell = cells[columns.indexOf('送り方（メソッド）')] ?? '';
      const urlCell = cells[columns.indexOf('アドレス（URL）')] ?? '';
      const candidateCell = cells[candidateColumn] ?? '';
      // 値のない欄は、メソッドや URL の欄と同じく「なし」と示す。
      const noneCell = escapeHtml(REPORT_COMPONENT_TEXT.none);
      expect(methodCell, `${index}`).toContain(event.method === null ? noneCell : renderCode(event.method).html);
      expect(urlCell, `${index}`).toContain(event.url === null ? noneCell : escapeHtml(event.url));
      if (event.candidateId === null) {
        expect(candidateCell, `${index}`).toContain(noneCell);
      } else {
        expect(candidateCell, `${index}`).toContain(renderCode(event.candidateId).html);
      }
      expect(cells[columns.indexOf('理由')], `${index}`).toContain(renderCode(event.reason).html);
    }
    // 候補の ID の欄の「なし」は、メソッドの欄の「なし」と同じ書き方である。
    const withoutAnything = viewModel.safety.events.findIndex((event) => event.method === null && event.candidateId === null);
    expect(withoutAnything).toBeGreaterThanOrEqual(0);
    const cells = cellsOf(rows[withoutAnything] ?? '');
    expect(cells[candidateColumn]).toBe(cells[columns.indexOf('送り方（メソッド）')]);
  });

  // T44R2 の M-7: 止めた要求の理由は、今の止め方（読み取りでない送信のほか、上限や、離れた後の上限は GET も止める）ごとに違うので、事象の一覧の理由の欄に、
  // 理由の説明（`BLOCKED_REQUEST_REASON_DESCRIPTIONS`。表示はこの 1 か所）を添える。種類の説明も、読み取り以外だけを止めるとは書かない。
  it('describes the reason of each blocked request in the reason column, and the kind does not say only the non-read requests are blocked (T44R2 M-7)', () => {
    const run = safetyEventsRun();
    const [first, ...rest] = run.pages;
    if (first === undefined) throw new Error('the sample has no page');
    const leave = safety(41, first.pageId, 'desktop', {
      blockedRequests: [{ method: 'GET', url: fixtureUrl('/beacon.gif'), reason: 'PAGE_LEAVE_REQUEST_LIMIT_REACHED', resourceType: 'image', phase: 'LOAD' }],
    });
    const viewModel = buildReportViewModel({ ...run, pages: [{ ...first, evidence: [...first.evidence, leave] }, ...rest] });
    const rows = eventRows(renderHtmlReport(viewModel));
    const reasonColumn = HTML_REPORT_TEXT.safety.eventColumns.indexOf('理由');
    const blocked = viewModel.safety.events.flatMap((event, index) => (event.kind === 'blockedRequests' ? [{ event, index }] : []));
    expect(blocked.map(({ event }) => event.reason)).toEqual(expect.arrayContaining(['NON_READ_METHOD', 'PAGE_LEAVE_REQUEST_LIMIT_REACHED']));
    for (const { event, index } of blocked) {
      const description = BLOCKED_REQUEST_REASON_DESCRIPTIONS[event.reason as keyof typeof BLOCKED_REQUEST_REASON_DESCRIPTIONS];
      expect(cellsOf(rows[index] ?? '')[reasonColumn], event.reason).toBe(`${renderCode(event.reason).html} ${escapeHtml(description)}`);
    }
    const other = viewModel.safety.events.findIndex((event) => event.kind !== 'blockedRequests');
    expect(cellsOf(rows[other] ?? '')[reasonColumn]).toBe(renderCode(viewModel.safety.events[other]?.reason ?? '').html);
    expect(SAFETY_EVENT_KIND_CATALOG.blockedRequests.description).not.toContain('読み取り以外のメソッドのリクエストを、遮断しました');
    expect(SAFETY_EVENT_KIND_CATALOG.blockedRequests.description).toContain('GET');
  });

  it('escapes the candidate ID of an event (C16e)', () => {
    const hostile = safety(22, PAGE_1, 'desktop', {
      scope: 'INTERACTION',
      excludedInteractionCandidates: [{ candidateId: HOSTILE_STRINGS.scriptTag, reason: 'SUBMISSION_CONTROL' }],
    });
    const html = render(auditRun({ pages: [page(PAGE_1, '/', 'AUDITED', [hostile])] }));
    const rows = eventRows(html);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(escapeHtml(HOSTILE_STRINGS.scriptTag));
    expect(html).not.toContain('<script');
  });

  it('marks the events of an attempt before a retry', () => {
    const viewModel = buildReportViewModel(safetyEventsRun());
    const rows = eventRows(renderHtmlReport(viewModel));
    const marker = escapeHtml(earlierAttemptRecordText(1));
    expect(viewModel.safety.events[0]?.retryAttempt).toBe(1);
    expect(rows[0]).toContain(escapeHtml('/retry-popup.html'));
    expect(rows[0]).toContain(marker);
    expect(rows.slice(1).some((row) => row.includes(marker))).toBe(false);
  });

  it('escapes the URLs of the events and never links mailto:, tel: or javascript:', () => {
    const html = render(safetyEventsRun());
    const part = eventsPart(html);
    const samples = safetyEventSamples();
    expect(part).toContain(escapeHtml(samples.blockedNavigations[0]!.url));
    expect(part).toContain(escapeHtml(SPECIAL_SCHEME_URLS.mailto));
    expect(part).toContain(escapeHtml(SPECIAL_SCHEME_URLS.tel));
    expect(part).toContain(escapeHtml(HOSTILE_STRINGS.javascriptUrl));
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/href="\s*(?:mailto|tel|javascript):/iu);
    // R16f（設計書 6.1.11）: 許可 Origin の中の URL も、外部の URL も、リンクにしない（U16c の「リンクにする」を改めた）。
    expect(part).toContain(escapeHtml(fixtureUrl('/api/submit')));
    expect(part).not.toContain(`href="${fixtureUrl('/api/submit')}"`);
    expect(part).not.toMatch(/href="https?:/u);
  });

  /** http(s) の URL を持つ事象（遮断した POST、外部への作用、ダウンロード、ポップアップ）だけの Run（R16f）。 */
  const httpEventsRun = (): AuditRunResult =>
    auditRun({ pages: [page(PAGE_1, '/', 'AUDITED', [safety(30, PAGE_1, 'desktop', httpSafetyEventSamples())])] });

  it('uses a sample of http(s) events that matches the page schema (R16f)', async () => {
    const [value] = httpEventsRun().pages;
    await expect(validateArtifact('page', value)).resolves.toEqual({ ok: true });
  });

  it('never links the URL of an event, whatever its kind and whatever classifyUrl says (R16f, design 6.1.11)', () => {
    const viewModel = buildReportViewModel(httpEventsRun());
    const rows = eventRows(renderHtmlReport(viewModel));
    const columns = HTML_REPORT_TEXT.safety.eventColumns;
    const samples = httpSafetyEventSamples();
    // 見本の前提: 4種類に、許可 Origin の中の URL と外部の URL が1件ずつある。
    expect(new Set(viewModel.safety.events.map((event) => event.kind))).toEqual(new Set(Object.keys(samples)));
    expect(viewModel.safety.events).toHaveLength(8);
    expect(rows).toHaveLength(viewModel.safety.events.length);
    for (const [index, event] of viewModel.safety.events.entries()) {
      const cells = cellsOf(rows[index] ?? '');
      const urlCell = cells[columns.indexOf('アドレス（URL）')] ?? '';
      expect(event.url, `${index}`).toMatch(/^https?:\/\//u);
      expect(urlCell, `${index}`).toContain(escapeHtml(event.url!));
      expect(urlCell, `${index}`).not.toContain('<a');
      expect(urlCell, `${index}`).not.toContain('href=');
      // ページのアンカーと、Evidence の参照のリンクは残る。
      expect(cells[columns.indexOf('ページ')], `${index}`).toContain('href="#page-PAGE-000001"');
      expect(cells[columns.indexOf('証拠')], `${index}`).toContain('href="pages/PAGE-000001/page.json"');
      // 行の中のリンクは、ページのアンカーと Evidence の参照の2つだけである。
      expect(rows[index]?.match(/<a\s/gu)?.length, `${index}`).toBe(2);
    }
    const part = eventsPart(renderHtmlReport(viewModel));
    expect(part).not.toMatch(/href="https?:/u);
  });

  it('says "なし" when there is no event', () => {
    const html = render(auditRun());
    const part = eventsPart(html);
    expect(part).toContain(escapeHtml(REPORT_COMPONENT_TEXT.none));
    expect(part).not.toContain('<table');
  });

});

describe('renderHtmlReport: the view model is used as it is (design 6.1.10)', () => {
  it('draws the Evidence reference of an Interaction from its location, without looking it up by ID', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const [item] = viewModel.interactions.items;
    expect(item?.location).not.toBeNull();
    const moved: ReportViewModel = {
      ...viewModel,
      interactions: {
        ...viewModel.interactions,
        items: [{ ...item!, location: { ...item!.location!, path: 'pages/PAGE-000002/page.json', pointer: '/evidence/99' } }],
      },
    };
    // OP-3: 証拠の参照は、記録の段の押して確かめた操作の技術の記録。
    const interactionRecordOf = (html: string): string => sliceBetween(html, toAnchorId('record', 'interactions'), toAnchorId('record', 'safety'));
    const interactions = interactionRecordOf(renderHtmlReport(moved));
    expect(interactions).toContain(renderEvidenceRef(item!.evidenceId, 'pages/PAGE-000002/page.json', '/evidence/99').html);
    expect(interactions).not.toContain(renderEvidenceRef(item!.evidenceId, item!.location!.path, item!.location!.pointer).html);

    const unknown: ReportViewModel = { ...moved, interactions: { ...moved.interactions, items: [{ ...item!, location: null }] } };
    const withoutPlace = interactionRecordOf(renderHtmlReport(unknown));
    expect(withoutPlace).toContain(renderEvidenceRef(item!.evidenceId, null).html);
    expect(withoutPlace).not.toContain(`${renderEvidenceRef(item!.evidenceId, null).html}</a>`);
    expect(withoutPlace).not.toContain('/evidence/99');
  });

  it('shows the integers (the link depth limit and the HTTP status) with formatInteger', () => {
    const viewModel = buildReportViewModel(auditRun());
    const html = renderHtmlReport(viewModel);
    const depthLabel = escapeHtml(HTML_REPORT_TEXT.summary.limits.maxDepth);
    // L14: 深さの上限を指定していない Run は「指定なし」。指定した Run は formatInteger。
    expect(viewModel.summary.limits.maxDepth).toBeUndefined();
    expect(html).toContain(`<tr><td>${depthLabel}</td><td>${escapeHtml(RUN_SUMMARY_TEXT.limitNotSpecified)}</td>`);
    const chosen = auditRun();
    const { effectiveConfig } = chosen.run;
    const withDepth = { ...chosen, run: { ...chosen.run, effectiveConfig: { ...effectiveConfig, crawl: { ...effectiveConfig.crawl, maxDepth: 7 } } } };
    expect(renderHtmlReport(buildReportViewModel(withDepth))).toContain(`<tr><td>${depthLabel}</td><td>${formatInteger(7)}</td>`);
    // L14 の後の段: ページの数と点検の時間の上限も、指定していない Run は「指定なし」。
    const { maxPages: _pages, maxRuntimeMs: _runtime, ...withoutLimits } = effectiveConfig.crawl;
    const unlimitedHtml = renderHtmlReport(buildReportViewModel({ ...chosen, run: { ...chosen.run, effectiveConfig: { ...effectiveConfig, crawl: withoutLimits } } }));
    for (const label of [HTML_REPORT_TEXT.summary.limits.maxPages, HTML_REPORT_TEXT.summary.limits.maxRuntime]) {
      expect(unlimitedHtml).toContain(`<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(RUN_SUMMARY_TEXT.limitNotSpecified)}</td>`);
    }
    expect(sliceBetween(html, `page-viewports-${PAGE_1}`, null)).toContain(`<td>${formatInteger(200)}</td>`);

    // 観測できなかった値は、ほかの書式と同じく「未観測」にする（`formatDecimal(値, 0)` のように `NaN` や `-1` と書かない）。
    const [firstPage] = viewModel.pages;
    const altered: ReportViewModel = {
      ...viewModel,
      summary: { ...viewModel.summary, limits: { ...viewModel.summary.limits, maxDepth: Number.NaN } },
      pages: [{ ...firstPage!, viewports: firstPage!.viewports.map((view) => ({ ...view, httpStatus: -1 })) }],
    };
    const alteredHtml = renderHtmlReport(altered);
    const notObserved = escapeHtml(formatNotObserved());
    expect(alteredHtml).toContain(`<tr><td>${depthLabel}</td><td>${notObserved}</td>`);
    expect(alteredHtml).not.toContain('<td>NaN</td>');
    expect(alteredHtml).not.toContain('<td>-1</td>');
  });
});

describe('renderHtmlReport: values that were not observed', () => {
  it('shows them as "未観測", never as 0, an empty string or null', () => {
    const base = runSummary();
    const html = render(
      auditRun({
        run: {
          finishedAt: null,
          environment: { ...base.environment, chromiumVersion: null, userAgents: { desktop: null, mobile: 'agent-mobile' } },
          skippedPageCount: 1,
          discoveredPageCount: 2,
        },
        pages: [...auditRun().pages, page(PAGE_2, '/skipped.html', 'SKIPPED')],
      }),
    );
    const notObserved = escapeHtml(formatNotObserved());
    expect(notObserved).toBe('未観測');
    expect(html).toContain(keyValue(HTML_REPORT_TEXT.summary.finishedAt, notObserved));
    expect(html).toContain(keyValue(HTML_REPORT_TEXT.summary.environment.chromiumVersion, notObserved));
    // SKIPPED のビューポートは、最終 URL、HTTP ステータス、ナビゲーションの結果を観測していない。OP-3: 本文は最終 URL、記録の段は HTTP ステータスと
    // ナビゲーションの結果。
    const skippedViewports = sliceBetween(html, `page-viewports-${PAGE_2}`, null).split('</table>')[0] ?? '';
    expect(skippedViewports.match(/<td>未観測<\/td>/gu)?.length).toBe(VIEWPORT_PROFILES.length);
    const recordViewports = sliceBetween(html, toAnchorId('record', 'pages'), null).split('</table>')[1] ?? '';
    const skippedRecordRows = recordViewports.split('</tr>').filter((row) => row.includes(renderCode(PAGE_2).html));
    expect(skippedRecordRows).toHaveLength(VIEWPORT_PROFILES.length);
    for (const row of skippedRecordRows) {
      expect(row.match(/<td>未観測<\/td>/gu)?.length).toBe(2);
    }
    expect(html).not.toMatch(/>null</u);
    expect(html).not.toMatch(/<dd><\/dd>|<td><\/td>/u);
  });
});

describe('renderHtmlReport: retries (design 6.1.9)', () => {
  it('shows the records of the attempts before the retry under a separate sub-heading', () => {
    const viewModel = buildReportViewModel(edgeCaseAuditRun());
    const html = renderHtmlReport(viewModel);
    const firstPage = sliceBetween(html, `page-${PAGE_1}`, `page-${PAGE_2}`);
    // OP-3: やり直す前の記録は、記録の段のページの技術の記録の中（ページの番号の見出し）。本文のページの節には出さない。
    const retryHeading = `<h4 id="page-retries-${PAGE_1}">${escapeHtml(HTML_REPORT_TEXT.record.retriesCaption(PAGE_1))}</h4>`;
    expect(firstPage).not.toContain('page-retries-');
    const record = sliceBetween(html, toAnchorId('record', 'pages'), null);
    expect(record).toContain(retryHeading);
    const [beforeRetries, retries] = [firstPage, record.split(retryHeading)[1] ?? ''];
    const [attempt] = viewModel.pages[0]!.retryAttempts;
    expect(attempt).toBeDefined();
    expect(attempt!.screenshots.length).toBeGreaterThan(0);
    for (const screenshot of attempt!.screenshots) {
      expect(retries).toContain(`href="${screenshot.relativePath}"`);
      expect(beforeRetries).not.toContain(screenshot.relativePath);
    }
    for (const evidence of attempt!.evidence) {
      expect(retries).toContain(evidence.evidenceId);
      expect(retries).toContain(escapeHtml(evidence.pointer));
    }
    expect(retries).toContain(attempt!.navigationOutcome);
    // 再試行のないページには、再試行の前の記録の小見出しがない。
    expect(html).not.toContain(`page-retries-${PAGE_2}`);
  });
});

describe('renderHtmlReport: safety of the output (plan Task 16 Step 3, design 6.1.6)', () => {
  it('escapes <script>, "onerror= and javascript: taken from the Evidence and the Run, and shows mailto: and tel: URLs as text, never as links', () => {
    const html = render(edgeCaseAuditRun());
    expect(html).toContain(escapeHtml(SPECIAL_SCHEME_URLS.mailto));
    expect(html).toContain(escapeHtml(SPECIAL_SCHEME_URLS.tel));
    expect(html).not.toContain('<script');
    expect(html).not.toContain(HOSTILE_STRINGS.attributeBreak);
    expect(html).not.toMatch(/href="\s*(?:mailto|tel|javascript):/iu);
    expect(html).toContain(escapeHtml(HOSTILE_STRINGS.scriptTag));
    expect(html).toContain(escapeHtml(HOSTILE_STRINGS.attributeBreak));
    expect(html).toContain(escapeHtml(HOSTILE_STRINGS.javascriptUrl));
    // エスケープした文字列を除いた残りに、イベントハンドラの属性がない（属性を抜け出していない）。
    let rest = html;
    for (const hostile of [HOSTILE_TEXT, ...Object.values(HOSTILE_STRINGS)]) {
      rest = rest.replaceAll(escapeHtml(hostile), '');
    }
    expect(rest).not.toMatch(/\son[a-z]+=/iu);
  });

  // 6.1.10: 安全の事象の表を持つ Run（`safetyEventsRun`）も含める。
  it('uses only safe anchors, each once, and every in-document link points to an anchor of the document', () => {
    for (const result of [auditRun(), edgeCaseAuditRun(), safetyEventsRun()]) {
      const html = render(result);
      const ids = idsOf(html);
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/u);
      }
      expect(new Set(ids).size).toBe(ids.length);
      const targets = fragmentTargetsOf(html);
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(ids, target).toContain(target);
      }
    }
  });

  it('never links a relative path that leaves the Run directory', () => {
    const html = render(edgeCaseAuditRun());
    const hrefs = [...html.matchAll(/\shref="([^"]*)"/gu)].map((match) => match[1] ?? '');
    for (const href of hrefs) {
      expect(href).not.toMatch(/^\/|^\/\/|(?:^|\/)\.\.(?:\/|$)|^[a-z][a-z0-9+.-]*:(?!\/\/)/iu);
    }
    expect(hrefs.some((href) => href.startsWith(`pages/${PAGE_1}/`))).toBe(true);
  });
});
