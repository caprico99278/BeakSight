/**
 * テストの期待をゆるめる変更を止める Gate（CORRECT-B。2026-12-11 に、記録の形に欄を足した実装者が、既存の完全な一致を
 * `expect.objectContaining` のゆるい一致へ書き換えた誤りが 2 回あった）。判定は `fs`、正規表現、`source-scan.ts` の文字列の走査だけ。
 * - 見る所: `tests/` と `apps/local-ui/tests/` の `.ts`・`.tsx`。コメントと文字列の中は数えない。
 * - ファイルごとの `expect.objectContaining(` の数が、上限の表（`tests/assertion-looseness.json`）の数と同じであること。増えたら（表に無い
 *   ファイルに現れたら）誤り。減ったら表の数を下げるよう促して誤りにする（`test-time-limits.test.ts` の件数の扱いと同じ）。
 * - 分割代入で最初の 1 件だけ見る形（件数の確かめが落ちる）は、静的に見分けにくいので扱わない。
 * - 1 ファイル 1 秒以内に終える（CPU の時間）。
 */
import { describe, expect, it } from 'vitest';
import { MAX_GATE_MS, readLfTypeScriptFilesUnder, scanFile, sourceFileOf, startCpuStopwatch } from './source-scan.js';
import LOOSENESS_DATA from '../assertion-looseness.json' with { type: 'json' };

const LOOSENESS_FILE = 'tests/assertion-looseness.json';
const CHECKED_DIRECTORIES: readonly string[] = Object.freeze(['tests', 'apps/local-ui/tests']);
const LOOSE_MATCHER = 'objectContaining';
const LOOSE_CALL = /(?<![\w$])expect\s*\.\s*objectContaining\s*\(/gu;
/** 人の承認を得て足した行の理由に書く日付。 */
const DATE = /\d{4}-\d{2}-\d{2}/u;

/** 表の 1 行（記録した日の数は数だけ。承認を得て増やした行は理由と日付つき）。 */
type LoosenessRow = number | { readonly count: number; readonly reason: string };

const ROWS: Readonly<Record<string, LoosenessRow>> = LOOSENESS_DATA.files;

const countOf = (row: LoosenessRow): number => (typeof row === 'number' ? row : row.count);

/** `bare`（コメントと文字列の中身を除いた本文）の中の `expect.objectContaining(` の数。 */
const looseCallsIn = (bare: string): number => [...bare.matchAll(LOOSE_CALL)].length;

/** ファイルごとの数と表を比べた、直し方つきの誤り。 */
const looseningProblemsOf = (counts: ReadonlyMap<string, number>, rows: Readonly<Record<string, LoosenessRow>>): readonly string[] => {
  const paths = [...new Set([...counts.keys(), ...Object.keys(rows)])].sort();
  return paths.flatMap((path) => {
    const found = counts.get(path) ?? 0;
    const row = rows[path];
    const limit = row === undefined ? 0 : countOf(row);
    if (found > limit) {
      return [
        `${path}: expect.objectContaining が ${String(found - limit)} 増えた（上限 ${String(limit)}、今 ${String(found)}）。`
        + '新しい欄の値を書き足した完全な一致（toEqual）にする。'
        + `部分の一致が本当に要るときは、上限の表（${LOOSENESS_FILE}）の行に理由と日付を書いて人の承認を得る`,
      ];
    }
    if (found < limit) {
      return [`${path}: expect.objectContaining が ${String(limit - found)} 減った（上限 ${String(limit)}、今 ${String(found)}）。`
        + `上限の表（${LOOSENESS_FILE}）の${found === 0 ? '行を消す' : `行を ${String(found)} に下げる`}`];
    }
    return [];
  });
};

describe('CORRECT-B: tests do not loosen exact matches into expect.objectContaining', () => {
  it('the table rows are counts, and a row added with approval carries a reason with a date', () => {
    const malformed = Object.entries(ROWS)
      .filter(([, row]) => !Number.isInteger(countOf(row)) || countOf(row) < 1 || (typeof row !== 'number' && !DATE.test(row.reason)))
      .map(([path]) => path);
    expect(malformed).toEqual([]);
  });

  it('each test file has exactly the recorded number of expect.objectContaining calls', () => {
    const files = readLfTypeScriptFilesUnder(CHECKED_DIRECTORIES);
    const stopwatch = startCpuStopwatch();
    const counts = new Map(files
      .filter(({ content }) => content.includes(LOOSE_MATCHER))
      .map((file) => [file.path, looseCallsIn(scanFile(file).bare)] as const)
      .filter(([, count]) => count > 0));
    expect(looseningProblemsOf(counts, ROWS)).toEqual([]);
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });

  it('counts the calls in code only, and words the fix for a rise and a fall (control)', () => {
    const bare = sourceFileOf('tests/unit/a.test.ts', [
      'expect(rows).toEqual([expect.objectContaining({ id: 1 })]);',
      'expect(row).toEqual(expect . objectContaining({ id: 2 }));',
      '// expect.objectContaining({ id: 3 })',
      "const text = 'expect.objectContaining(';",
    ].join('\n')).bare;
    expect(looseCallsIn(bare)).toBe(2);
    expect(looseningProblemsOf(new Map([['tests/unit/a.test.ts', 2], ['tests/unit/b.test.ts', 1]]), { 'tests/unit/a.test.ts': 1, 'tests/unit/c.test.ts': 1 })).toEqual([
      'tests/unit/a.test.ts: expect.objectContaining が 1 増えた（上限 1、今 2）。新しい欄の値を書き足した完全な一致（toEqual）にする。'
      + `部分の一致が本当に要るときは、上限の表（${LOOSENESS_FILE}）の行に理由と日付を書いて人の承認を得る`,
      'tests/unit/b.test.ts: expect.objectContaining が 1 増えた（上限 0、今 1）。新しい欄の値を書き足した完全な一致（toEqual）にする。'
      + `部分の一致が本当に要るときは、上限の表（${LOOSENESS_FILE}）の行に理由と日付を書いて人の承認を得る`,
      `tests/unit/c.test.ts: expect.objectContaining が 1 減った（上限 1、今 0）。上限の表（${LOOSENESS_FILE}）の行を消す`,
    ]);
  });
});
