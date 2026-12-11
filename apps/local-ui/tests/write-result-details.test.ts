/**
 * Q22（総合監査 E-06）: 書き込みの結果の表示（`WriteResultWarning`・`WriteResultDetails`）の分かれ道を、`renderToStaticMarkup` で確かめる
 * （ビルドとブラウザは使わない）。値は合成のテストデータ。
 * - 結果が分からない（`UNKNOWN`）は critical の知らせ、照合できない（`PARTIAL`）は caution の知らせ。照合まで済んだ結果は知らせを出さない。
 * - 締める前（結果なし）は「結果を待つ」を出す。更新は対象のレコードと前後の差分を出す。配らない報告は、確かめの理由を出す。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LOCAL_UI_WRITE_REPORT_TEXT, LOCAL_UI_WRITE_TEXT } from '../../../src/presentation/messages.js';
import { WriteResultDetails, WriteResultWarning } from '../src/components/WriteResultDetails';
import { writeReportCheckDisplay } from '../src/display/labels';
import type { WriteResultSummaryView } from '../src/server/write-results';

/** 締めた登録の照合まで済んだ結果（何も足さない形）。 */
const BASE: WriteResultSummaryView = Object.freeze({
  jobId: 'job-q22-write',
  writeKind: 'CREATE',
  update: null,
  scenarioId: 'scenario-q22',
  scenarioRevision: 1,
  result: 'VERIFIED',
  reason: null,
  submission: 'SENT',
  blockReason: null,
  httpStatus: 200,
  responseJudgement: null,
  recordId: 'record-q22',
  readVerification: null,
  reservationState: null,
  recordedAt: '2026-12-04T00:00:00Z',
  submittedAt: '2026-12-04T00:00:00Z',
  settledAt: '2026-12-04T00:00:01Z',
  submittedValues: [{ name: 'title', value: 'q22-value' }],
  report: { check: null, reportHref: '/artifacts/job-q22-write/action-report.html', bundleHref: null },
  transport: 'FORM',
  api: null,
} satisfies WriteResultSummaryView);

const UPDATE: NonNullable<WriteResultSummaryView['update']> = {
  targetRecordId: 'target-q22',
  evidence: true,
  changed: [{ fieldName: 'title', previousValue: 'before-q22', newValue: 'after-q22', matched: true }],
  kept: [{ fieldName: 'note', matched: null }],
};

const warningOf = (overrides: Partial<WriteResultSummaryView>): string =>
  renderToStaticMarkup(createElement(WriteResultWarning, { result: { ...BASE, ...overrides } }));
const detailsOf = (overrides: Partial<WriteResultSummaryView>): string =>
  renderToStaticMarkup(createElement(WriteResultDetails, { result: { ...BASE, ...overrides } }));

describe('Q22: the warning above a write result', () => {
  it('alerts that the result is unknown', () => {
    const html = warningOf({ result: 'UNKNOWN' });
    expect(html).toContain('role="alert"');
    expect(html).toContain(LOCAL_UI_WRITE_TEXT.unknownHeading);
    expect(html).toContain('data-testid="write-result-unknown"');
  });

  it.each([
    [null, LOCAL_UI_WRITE_TEXT.partialBody],
    [UPDATE, LOCAL_UI_WRITE_TEXT.partialUpdateBody],
  ] as const)('cautions that a partial result was not fully matched (update: %o)', (update, body) => {
    const html = warningOf({ result: 'PARTIAL', update });
    expect(html).toContain('notice--caution');
    expect(html).toContain(LOCAL_UI_WRITE_TEXT.partialHeading);
    expect(html).toContain(body);
  });

  it('shows nothing for a verified result', () => {
    expect(warningOf({})).toBe('');
  });
});

describe('Q22: the details of a write result', () => {
  it('says the result is pending before it is settled', () => {
    const html = detailsOf({ result: null, submission: null, recordId: null });
    expect(html).toContain(`data-testid="write-result-pending">${LOCAL_UI_WRITE_TEXT.resultPending}<`);
    expect(html).toContain(`data-testid="write-result-record-id">${LOCAL_UI_WRITE_TEXT.notApplicable}<`);
  });

  it('shows the record id and the submitted values of a create, without an update diff', () => {
    const html = detailsOf({});
    expect(html).toContain(`<dt>${LOCAL_UI_WRITE_TEXT.columns.recordId}</dt><dd data-testid="write-result-record-id"><code>record-q22</code>`);
    expect(html).toContain('<code>q22-value</code>');
    expect(html).not.toContain('write-result-diff');
    expect(html).not.toContain('write-result-pending');
  });

  it('shows the target record and the before and after values of an update', () => {
    const html = detailsOf({ writeKind: 'UPDATE', update: UPDATE });
    expect(html).toContain('data-testid="write-result-target"><code>target-q22</code>');
    expect(html).toContain(`<dt>${LOCAL_UI_WRITE_TEXT.columns.obtainedId}</dt>`);
    expect(html).toContain('data-testid="write-result-diff-previous">before-q22<');
    expect(html).toContain('data-testid="write-result-diff-new">after-q22<');
    expect(html).toContain('data-testid="write-result-diff-kept" data-field-name="note" data-matched=""');
  });

  it('says the update has no evidence when none was recorded', () => {
    const html = detailsOf({ writeKind: 'UPDATE', update: { ...UPDATE, evidence: false, changed: [], kept: [] } });
    expect(html).toContain(`data-testid="write-result-diff-none">${LOCAL_UI_WRITE_TEXT.noUpdateEvidence}<`);
  });

  it('explains why the report is not distributed, and says nothing of it when it is', () => {
    const notDistributed = detailsOf({ report: { check: 'RESULT_INVALID', reportHref: null, bundleHref: null } });
    expect(notDistributed).toContain(LOCAL_UI_WRITE_REPORT_TEXT.notDistributed);
    expect(notDistributed).toContain(writeReportCheckDisplay('RESULT_INVALID').label);
    const notChecked = detailsOf({ report: { check: null, reportHref: null, bundleHref: null } });
    expect(notChecked).toContain(`data-testid="write-report-not-checked">${LOCAL_UI_WRITE_REPORT_TEXT.notChecked}<`);
    expect(detailsOf({})).not.toContain('data-testid="write-report"');
  });
});
