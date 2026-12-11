// PERF-07 の R1（設計書 `doc/design/2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: 2 つの見るだけの確かめ（READ・検索）の成果物
// `read-evidence.json` を、Run の ID と時刻を除いて意味で比べる部品（`tests/helpers/run-meaning.ts`・`discovery-meaning.ts` の見るだけの確かめ版）。
// - 比べる物: 定義の ID ごとの state・result・detail・理由・httpStatus・期待ごとの結果・blockedRequests、組の key ごとの state・result・detail・理由・httpStatus、
//   endReason、`sessionLostSearchCheckKey`、要約の数（`readEvidenceSummaryOf` の定義・確かめた定義・組・誤りの組の数）、違反の種類（段と違反のコードの集合）。
// - 除く物: runId・jobId・時刻（startedAt・finishedAt）。
import { readEvidenceSummaryOf, type ReadEvidenceDocument } from '../../src/discovery/read-check-evaluation.js';

/** 見るだけの確かめの意味（比べられる値。`JSON` にできる）。 */
export interface ReadEvidenceMeaning {
  /** 定義の ID → その意味。 */
  readonly checks: Readonly<Record<string, string>>;
  /** 組の key → その意味。 */
  readonly searchChecks: Readonly<Record<string, string>>;
  readonly endReason: string;
  readonly sessionLostSearchCheckKey: string | null;
  readonly summary: string;
  readonly violation: string | null;
}

/** Run の ID と時刻を除いた見るだけの確かめの意味。 */
export function readEvidenceMeaningOf(document: ReadEvidenceDocument): ReadEvidenceMeaning {
  const summary = readEvidenceSummaryOf(document);
  const violation = document.safetyViolation;
  return {
    checks: Object.fromEntries(document.checks.map((check) => [check.readCheckId, JSON.stringify(check.state === 'EXECUTED'
      ? [check.state, check.result, check.detail, check.httpStatus, check.expectations, check.blockedRequests]
      : [check.state, check.reason])])),
    searchChecks: Object.fromEntries(document.searchChecks.map((check) => [check.key, JSON.stringify(check.state === 'EXECUTED'
      ? [check.state, check.result, check.detail, check.httpStatus]
      : [check.state, check.reason])])),
    endReason: document.endReason,
    sessionLostSearchCheckKey: document.sessionLostSearchCheckKey ?? null,
    summary: JSON.stringify([summary.checks, summary.executed, summary.searchChecks, summary.searchCheckErrors]),
    violation: violation === undefined ? null : JSON.stringify([violation.stage, [...new Set(violation.invariantViolations.map(({ code }) => code))].sort()]),
  };
}

/**
 * 2 つの意味の違いの一覧（同じなら空）。定義は ID で、組は key で突き合わせ、片方にしかないもの・違うものを 1 行ずつ返す（行の形: `<場所>: <左> != <右>`。
 * `discoveryMeaningDifferences` と同じ形）。
 */
export function readEvidenceMeaningDifferences(left: ReadEvidenceMeaning, right: ReadEvidenceMeaning): readonly string[] {
  const differences: string[] = [];
  const show = (value: unknown): string => JSON.stringify(value ?? null);
  const compare = (where: string, a: unknown, b: unknown): void => {
    if (show(a) !== show(b)) {
      differences.push(`${where}: ${show(a)} != ${show(b)}`);
    }
  };
  const compareEntries = (label: string, a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): void => {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      compare(`${label} ${key}`, a[key], b[key]);
    }
  };
  compareEntries('check', left.checks, right.checks);
  compareEntries('search', left.searchChecks, right.searchChecks);
  for (const key of ['endReason', 'sessionLostSearchCheckKey', 'summary', 'violation'] as const) {
    compare(key, left[key], right[key]);
  }
  return differences;
}
