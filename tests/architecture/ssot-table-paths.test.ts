/**
 * SSOT の表の path の実在の Architecture Gate（Q44。再監査で、ファイルを動かした後に Owner Matrix の 5 行が無いファイルを指していた）。
 * - 見る表: `doc/design/2026-08-27-beaksight-implementation-tasks.md` の「SSOT Owner Matrix」の章の表と、`doc/design/beaksight-shared-components.md`
 *   の表のすべて（`|` で始まる行）。
 * - 表の中の backtick で囲んだ `src/`・`apps/`・`schemas/`・`tests/`・`tools/` で始まる path が、実在することを確かめる。glob（`*`・`**`・`{a,b}`）を
 *   含む path は合うファイルかフォルダが 1 つ以上、末尾が `/` の path はフォルダであること。
 * - 例外は閉じた一覧 `HISTORY_ROWS`（`<文書> | <path>` → 理由）だけ。消した物・移した物を履歴として書いた行で、path が現れる行のすべてに、
 *   履歴の語（`HISTORY_WORDS`）があること。使われなくなった例外も誤りにする。
 * - 判定は、`fs`、正規表現、文字列の走査だけ。文書とフォルダの一覧は 1 回だけ読む。
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_GATE_MS, REPOSITORY_ROOT, escapeRegExp, isPathUnder, listPathsUnder, readLfTextFile, startCpuStopwatch, unusedExclusionsOf } from './source-scan.js';

const OWNER_MATRIX_DOCUMENT = 'doc/design/2026-08-27-beaksight-implementation-tasks.md';
const SHARED_COMPONENTS_DOCUMENT = 'doc/design/beaksight-shared-components.md';
/** Owner Matrix の章の見出し（次の `# ` の見出しまでが章）。 */
const OWNER_MATRIX_HEADING = '# 5. SSOT Owner Matrix';

/** 表の中の、リポジトリの path（backtick の中）。 */
const TABLE_PATH = /`((?:src|apps|schemas|tests|tools)\/[^`\s]*)`/gu;
/** 履歴の行の語（消した物・移した物を書いた行）。 */
const HISTORY_WORDS = /消した|削除|移した|外した/u;

/** 表の行の、path の 1 つ。 */
interface TablePath {
  readonly document: string;
  readonly line: number;
  readonly row: string;
  readonly path: string;
}

/** 文書の、見る範囲の表の行（`inScope` が真の行だけ）の path。 */
const tablePathsOf = (document: string, text: string, inScope: (heading: string | null) => boolean): readonly TablePath[] => {
  let heading: string | null = null;
  return text.split('\n').flatMap((row, index) => {
    if (row.startsWith('# ')) {
      heading = row;
    }
    return row.startsWith('|') && inScope(heading)
      ? [...row.matchAll(TABLE_PATH)].map((match) => ({ document, line: index + 1, row, path: match[1] ?? '' }))
      : [];
  });
};

/** glob の path（`*`・`**`・`{a,b}`）を、path の全体に当てる正規表現にする。 */
const globPatternOf = (glob: string): RegExp => {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index] ?? '';
    if (glob.startsWith('**', index)) {
      source += '.*';
      index += 1;
    } else if (character === '*') {
      source += '[^/]*';
    } else if (character === '{') {
      const close = glob.indexOf('}', index);
      source += `(?:${glob.slice(index + 1, close).split(',').map(escapeRegExp).join('|')})`;
      index = close;
    } else {
      source += escapeRegExp(character);
    }
  }
  return new RegExp(`^${source}$`, 'u');
};

const GLOB_CHARACTERS = /[*{]/u;

/**
 * path が実在するか（glob は合う物が 1 つ以上、末尾が `/` はフォルダ、ほかはファイル）。`listUnder` は、glob の前の固定の部分のフォルダの一覧
 * （同じフォルダは 1 回だけ読む）。
 */
const pathExists = (path: string, listUnder: (directory: string) => readonly string[]): boolean => {
  const glob = GLOB_CHARACTERS.exec(path);
  if (glob !== null) {
    const pattern = globPatternOf(path.replace(/\/$/u, ''));
    return listUnder(path.slice(0, path.lastIndexOf('/', glob.index))).some((candidate) => pattern.test(candidate));
  }
  const absolute = join(REPOSITORY_ROOT, path);
  return existsSync(absolute) && (path.endsWith('/') ? statSync(absolute).isDirectory() : statSync(absolute).isFile());
};

/** 例外の鍵。 */
const keyOf = ({ document, path }: Pick<TablePath, 'document' | 'path'>): string => `${document} | ${path}`;

/** 消した物・移した物を履歴として書いた行（path が現れる行のすべてに、履歴の語があること）。 */
const HISTORY_ROWS: Readonly<Record<string, string>> = Object.freeze({
  [`${SHARED_COMPONENTS_DOCUMENT} | schemas/site-unavailable-diagnostic.schema.json`]:
    '2026-11-14 の SPEC-3 の行。診断のファイルの schema を消した履歴（行き先なし。履歴のまま残す）',
  [`${SHARED_COMPONENTS_DOCUMENT} | src/core/write-chain-states.ts`]:
    '2026-11-15 の SPEC-4 の行。続けて更新する状態を外した履歴（行き先なし。履歴のまま残す）',
});

/** 見る表の path（文書は 1 回だけ読む）。 */
const TABLE_PATHS: readonly TablePath[] = [
  ...tablePathsOf(OWNER_MATRIX_DOCUMENT, readLfTextFile(OWNER_MATRIX_DOCUMENT), (heading) => heading === OWNER_MATRIX_HEADING),
  ...tablePathsOf(SHARED_COMPONENTS_DOCUMENT, readLfTextFile(SHARED_COMPONENTS_DOCUMENT), () => true),
];

/** 実在しない path と、例外の確かめの結果。 */
const judge = (paths: readonly TablePath[], listUnder: (top: string) => readonly string[]): {
  readonly missing: readonly string[];
  readonly historyWithoutWord: readonly string[];
  readonly unusedExceptions: readonly string[];
} => {
  const missing = paths.filter((entry) => !pathExists(entry.path, listUnder));
  const missingKeys = missing.map(keyOf);
  return {
    missing: missing.filter((entry) => HISTORY_ROWS[keyOf(entry)] === undefined)
      .map((entry) => `${entry.document}:${String(entry.line)}: ${entry.path}`),
    historyWithoutWord: paths.filter((entry) => HISTORY_ROWS[keyOf(entry)] !== undefined && !HISTORY_WORDS.test(entry.row))
      .map((entry) => `${entry.document}:${String(entry.line)}: ${entry.path}`),
    unusedExceptions: unusedExclusionsOf(Object.keys(HISTORY_ROWS), missingKeys),
  };
};

/** フォルダの一覧（根の直下のフォルダ（`src` など）ごとに 1 回だけ読み、その中から選ぶ）。 */
const cachedListing = (): ((directory: string) => readonly string[]) => {
  const listings = new Map<string, readonly string[]>();
  return (directory) => {
    const top = directory.split('/')[0] ?? directory;
    const listing = listings.get(top) ?? listPathsUnder(top);
    listings.set(top, listing);
    return directory === top ? listing : listing.filter((path) => isPathUnder(path, `${directory}/`));
  };
};

describe('SSOT table path detector', () => {
  it('reads the paths of the tables in the scope, and matches globs, folders and files (control)', () => {
    const text = ['| a | `src/a.ts` |', '# 6. Other', '| b | `src/b.ts` |'].join('\n');
    expect(tablePathsOf('d.md', text, (heading) => heading === null).map(({ path }) => path)).toEqual(['src/a.ts']);
    const listings: Readonly<Record<string, readonly string[]>> = { src: ['src/x', 'src/x/a.ts', 'src/x/b.json'], 'src/x': ['src/x/a.ts', 'src/x/b.json'] };
    const listing = (directory: string): readonly string[] => listings[directory] ?? [];
    expect(['src/x/*.ts', 'src/**', 'src/x/{a,c}.ts', 'src/*/b.json', 'src/x/*.css', 'src/x/{c,d}.ts']
      .map((path) => pathExists(path, listing))).toEqual([true, true, true, true, false, false]);
    expect(['src/core/', 'src/core/clock.ts', 'src/core/clock.ts/', 'src/core', 'src/no-such-folder/', 'src/core/no-such-file.ts']
      .map((path) => pathExists(path, listing))).toEqual([true, true, false, false, false, false]);
  });
});

describe('SSOT table paths (Q44)', () => {
  it('every path in the SSOT tables exists, except the closed lists', () => {
    const stopwatch = startCpuStopwatch();
    expect(TABLE_PATHS.length).toBeGreaterThan(0);
    expect(judge(TABLE_PATHS, cachedListing())).toEqual({ missing: [], historyWithoutWord: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
