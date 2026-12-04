/**
 * Q18（指摘 A-03）: src の時計を 1 つにする Gate。判定は `fs`、正規表現、文字列の走査だけ（`source-scan.ts` の `loadSourceFiles`・`judgeWithFileExceptions`
 * を共用する）。近似の検査である（実行時に組み立てた式は検出できない）。
 * - 期限・経過の判定に使う今の時刻は、時計（`src/core/clock.ts` の `Clock`。本番は `SYSTEM_CLOCK`）で読む。`Date.now()`・`performance.now()` を直に読むのは、
 *   本物の時計（`clock.ts`）と、下の閉じた除外の一覧（ファイル → 件数と理由）だけ。件数が変わったら誤りにする。使われなくなった除外も誤りにする。
 * - 記録の時刻（`new Date()`・`clock.date()` の ISO の文字列を書くだけ）は、期限でないので見ない（今の時刻の読みの形が違う）。
 * - `src/**` の読み込みと走査は、このファイルの読み込み時に 1 回だけ。ファイル全体を 1 秒以内に終える。
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_GATE_MS,
  exportedNamesOf,
  judgeWithFileExceptions,
  loadSourceFiles,
  sourceFileOf,
  startCpuStopwatch,
  type FileExceptions,
  type SourceFile,
} from './source-scan.js';

const SOURCE_FILES = loadSourceFiles();

/** 本物の時計（`Date.now()` を読む唯一の所）。 */
const CLOCK_OWNER = 'src/core/clock.ts';

/** 今の時刻を直に読む形（`bare`。コメントと文字列の中を除く。呼び出しと、関数として渡す形の両方）。 */
const DIRECT_NOW = /(?<![\w$.])(?:Date|performance)\s*\.\s*now(?![\w$])/gu;

const directNowReadsIn = (file: Pick<SourceFile, 'bare'>): readonly string[] =>
  [...file.bare.matchAll(DIRECT_NOW)].map((match) => match[0].replace(/\s+/gu, ''));

/** ページの中で走る関数（`page.evaluate` に渡す。Node の部品を参照できず、ブラウザの時計で読むしかない）。 */
const IN_PAGE = 'ページの中で走る関数（page.evaluate に渡す）の中の読み。Node の時計を参照できない';
/** 単調な時計（壁時計の跳びに左右されない経過）。`Clock` は UNIX エポックの基準なので、置き換えると振る舞いが変わる。 */
const MONOTONIC = '単調な時計（performance.now）で経過を測る。Clock はエポックの基準の時計なので、置き換えると壁時計の跳びの扱いが変わる';

/** 除外（閉じた一覧。ファイル → 件数と理由）。 */
const DIRECT_NOW_EXCEPTIONS: FileExceptions = Object.freeze({
  [CLOCK_OWNER]: { count: 1, reason: '本物の時計（SYSTEM_CLOCK.now）' },
  'src/browser/controlled-scroll.ts': { count: 4, reason: `スクロールの読み取りの期限。${IN_PAGE}` },
  'src/evidence/layout-collector.ts': { count: 1, reason: `layout の走査の期限。${IN_PAGE}` },
  'src/evidence/performance-collector.ts': { count: 1, reason: `観測の時間（文書の読み込みの始まりから）。${IN_PAGE}` },
  'src/interaction/submission-probe.ts': { count: 2, reason: `押した後の最初の DOM の変化までの時間。${IN_PAGE}` },
  'src/control/job/audit-job-manager.ts': { count: 9, reason: `ワーカーの生存の印と見張りの回の遅れ。${MONOTONIC}` },
  'src/worker/authenticated-login.ts': { count: 3, reason: `ログインの結果を待つ期限。${MONOTONIC}` },
  'src/worker/automated-login.ts': { count: 4, reason: `ログインの結果を待つ期限。${MONOTONIC}` },
});

describe('Q18 detector', () => {
  it('finds direct reads of the current time, and ignores the clock, comments and strings (the control)', () => {
    const file = sourceFileOf('src/orchestration/sample.ts', [
      'const a = Date.now() + timeoutMs;',
      'if (performance.now() >= deadline) {}',
      'const b = Date . now ();',
      'const read: () => number = Date.now;',
      // 当たらない: 時計、記録の時刻、コメント、文字列の中、別の名前。
      'const c = SYSTEM_CLOCK.now() + timeoutMs;',
      'const d = clock.now();',
      'const e = new Date().toISOString();',
      '// Date.now() in a comment',
      "const f = 'Date.now()';",
      'const g = myDate.now();',
    ].join('\n'));

    expect(directNowReadsIn(file)).toEqual(['Date.now', 'performance.now', 'Date.now', 'Date.now']);
  });
});

describe('Q18 Gate: src reads the current time only through the clock (A-03)', () => {
  it('reads the source files once, and the clock is the owner', () => {
    const owner = SOURCE_FILES.find((file) => file.path === CLOCK_OWNER);
    expect(exportedNamesOf(owner?.bare ?? '')).toContain('SYSTEM_CLOCK');
  });

  it('reads Date.now() and performance.now() only in the clock and the closed list of exceptions', () => {
    const stopwatch = startCpuStopwatch();
    const { found, countMismatches, unusedExceptions } = judgeWithFileExceptions(SOURCE_FILES, directNowReadsIn, DIRECT_NOW_EXCEPTIONS);
    expect(found).toEqual([]);
    expect(countMismatches).toEqual([]);
    expect(unusedExceptions, 'exceptions that are no longer used').toEqual([]);
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
