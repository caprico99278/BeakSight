// Q32b（F-05）: 報告の HTML（`report.html` の中身）を 1 つの文字列にする、テストの補助。本番の書き出しと同じ断片（`renderHtmlReportChunks`）をつなぐ
// （本番は、断片を受け取るたびに書く。MEM-4）。
import { renderHtmlReportChunks } from '../../src/report/html-report.js';
import type { ReportViewModel } from '../../src/report/view-model.js';

export const renderHtmlReport = (viewModel: ReportViewModel): string => [...renderHtmlReportChunks(viewModel)].join('');
