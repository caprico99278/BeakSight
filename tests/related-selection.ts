/**
 * SLIM-1: 流すテストを選ぶ判断のうち、ファイルを読まない部分（`tests/related-tests.mjs` が使う。単体 `tests/unit/related-selection.test.ts`）。
 * N15b: 選んだテストを、Vitest を起こす命令の長さの上限に収まる束に分ける部分も置く（`tests/run-suite.mjs` が使う）。
 * このファイルは何も import しない（`node tests/run-suite.mjs` が型の取り除きでそのまま読む）。
 */

/** 部品と、それを確かめるテスト（`tests/component-test-ledger.ts` の行と同じ形）。 */
export interface LedgerEntry {
  readonly component: string;
  readonly tests: readonly string[];
}

const uniqueSorted = (items: readonly string[]): string[] => [...new Set(items)].sort();

/** `path` が部品 `component`（`/` で終われば、その下の全部）に入るか。 */
export const isUnderComponent = (path: string, component: string): boolean =>
  component.endsWith('/') ? path.startsWith(component) : path === component;

/** 変えたファイルのうち台帳の部品に入るもの（`matched`）と、その部品の組のテスト（`tests`）。 */
export const ledgerSelectionOf = (changed: readonly string[], ledger: readonly LedgerEntry[]): { readonly matched: string[]; readonly tests: string[] } => {
  const hit = ledger.filter(({ component }) => changed.some((path) => isUnderComponent(path, component)));
  return {
    matched: changed.filter((path) => hit.some(({ component }) => isUnderComponent(path, component))),
    tests: uniqueSorted(hit.flatMap(({ tests }) => tests)),
  };
};

/** テストのファイルの中の、通る部品の印（1 行。例: `// covers: src/discovery/, src/control/job/`）。 */
const COVERS_MARK = /^\/\/\s*covers:\s*(.*)$/mu;

/** 印に書いた部品。印がなければ `undefined`。 */
export const coversOf = (content: string): readonly string[] | undefined => {
  const text = COVERS_MARK.exec(content)?.[1];
  return text === undefined ? undefined : text.split(',').map((item) => item.trim()).filter((item) => item !== '');
};

/** ビルドした本番（CLI・ワーカー・画面のサーバ）を子の process で動かすテストの候補。 */
export interface BuiltProductTest {
  readonly path: string;
  /** 通る部品の印。なければ `undefined`。 */
  readonly covers: readonly string[] | undefined;
  /** 変えたファイルが、このテストの動かす本番の入口から import でたどれるか（印のないときの選び方）。 */
  readonly touchesEntry: boolean;
}

/** 候補のうち選ぶもの。印があれば、印の部品に入る変えたファイルがあるとき。印がなければ、変えたファイルが入口からたどれるとき。 */
export const builtProductTestsFor = (changed: readonly string[], candidates: readonly BuiltProductTest[]): string[] =>
  uniqueSorted(candidates
    .filter(({ covers, touchesEntry }) => (covers === undefined ? touchesEntry : changed.some((path) => covers.some((component) => isUnderComponent(path, component)))))
    .map(({ path }) => path));

/** テストを速い組と遅い組に分ける（`slow` は遅い組の一覧 `SLOW_TEST_FILES`）。 */
export const splitByGroup = (tests: readonly string[], slow: readonly string[]): { readonly fast: string[]; readonly slow: string[] } => {
  const slowSet = new Set(slow);
  const all = uniqueSorted(tests);
  return { fast: all.filter((test) => !slowSet.has(test)), slow: all.filter((test) => slowSet.has(test)) };
};

/** N15b: Windows のコマンドの長さの上限（`CreateProcess` の命令の行。終わりの NUL を含む文字数）。 */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_767;

/** 引数が命令の行で取る長さの見積り（区切りの空白と、空白を含むときの引用符 2 つの分を、どの引数にも多めに足す）。 */
const commandLineLengthOf = (args: readonly string[]): number => args.reduce((sum, arg) => sum + arg.length + 3, 0);

/**
 * N15b: `fixed`（実行ファイル・Vitest の入口・ほかの引数）に足して上限に収まるよう、`files` を順を保って束に分ける（`tests/run-suite.mjs` が束ごとに
 * Vitest を起こす）。上限に 1 件も収まらないファイルは、その 1 件だけの束にする（起動の失敗として出る）。
 */
export const batchesWithinCommandLine = (fixed: readonly string[], files: readonly string[], limit = WINDOWS_COMMAND_LINE_LIMIT): string[][] => {
  const budget = limit - commandLineLengthOf(fixed);
  const batches: string[][] = [];
  let current: string[] = [];
  let used = 0;
  for (const file of files) {
    const length = commandLineLengthOf([file]);
    if (current.length > 0 && used + length > budget) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(file);
    used += length;
  }
  return current.length > 0 ? [...batches, current] : batches;
};
