/**
 * 画面向けの公開し直しの、使われない名前の Architecture Gate（Q44。再監査の F-04 の後戻り: Q19b の後に、使われない公開し直しが 13 名できた）。
 * - 見るファイル: `src/control/` の直下の画面向けの公開し直し（`*-view.ts`。`approval-view.ts`・`discovery-view.ts`・`data-rules-view.ts`）。
 * - 公開し直した名前（`export { … } from`・`export type { … } from` の公開の名前。値と型の両方）が、本番のコード（`src/` と `apps/`。画面のテスト
 *   `apps/local-ui/tests/` は除く）のどこかで、その公開し直しのファイルから取り込まれていること。テストだけが使う名前は、使われないものとして数える。
 * - 例外は閉じた一覧（`<ファイル>: <名前>` → 理由と行き先）。使われなくなった例外も誤りにする。
 * - 判定は、`fs`、正規表現、文字列の走査だけ（`source-scan.ts` の参照の取り出しを共用する）。読み込みは 1 回だけ。
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_GATE_MS,
  findModuleReferences,
  isPathUnder,
  loadLocalUiAppFiles,
  loadSourceFiles,
  resolveImportTarget,
  scanSource,
  startCpuStopwatch,
  unusedExclusionsOf,
  type SourceFile,
} from './source-scan.js';

/** 画面向けの公開し直しのファイル（`src/control/` の直下の `*-view.ts`）。 */
const VIEW_FILE = /^src\/control\/[^/]+-view\.ts$/u;
/** 本番のコードから除く、画面のテスト。 */
const LOCAL_UI_TESTS = 'apps/local-ui/tests/';

/** 名前の項目（`a as b`）の、`side` の側の名前。 */
const nameOf = (item: string, side: 'local' | 'exported'): string => {
  const parts = item.split(/\s+as\s+/u);
  return (side === 'local' ? parts[0] : parts.at(-1))?.trim() ?? '';
};

/** 公開し直しのファイルが、ほかのファイルから公開し直す名前（公開の名前）。 */
const reExportedNamesOf = (view: Pick<SourceFile, 'code'>): readonly string[] =>
  findModuleReferences(view.code)
    .filter((reference) => reference.form === 'static' && reference.statement?.keyword === 'export')
    .flatMap((reference) => reference.namedBindings.map((item) => nameOf(item, 'exported')));

/** `files` が `viewPath` から取り込む名前（取り込みと、取り込んだ名前の公開し直しの、元の名前）。 */
const namesTakenFrom = (files: readonly Pick<SourceFile, 'path' | 'code'>[], viewPath: string): ReadonlySet<string> => {
  const target = new Map([[viewPath, true]]);
  return new Set(files.flatMap((file) => findModuleReferences(file.code)
    .filter((reference) => reference.form === 'static' && resolveImportTarget(target, file.path, reference.specifier) === viewPath)
    .flatMap((reference) => reference.namedBindings.map((item) => nameOf(item, 'local')))));
};

/** 使われない公開し直しの名前（`<ファイル>: <名前>`）。 */
const unusedReExportsOf = (views: readonly Pick<SourceFile, 'path' | 'code'>[], users: readonly Pick<SourceFile, 'path' | 'code'>[]): readonly string[] =>
  views.flatMap((view) => {
    const taken = namesTakenFrom(users.filter((user) => user.path !== view.path), view.path);
    return reExportedNamesOf(view).filter((name) => !taken.has(name)).map((name) => `${view.path}: ${name}`);
  });

/** 使われない公開し直しの例外（`<ファイル>: <名前>` → 理由と行き先）。 */
const UNUSED_RE_EXPORT_EXCEPTIONS: Readonly<Record<string, string>> = Object.freeze({});

describe('view re-export usage detector', () => {
  it('finds the re-exported names that no production file takes from the view (control)', () => {
    const file = (path: string, code: string): SourceFile => ({ ...scanSource(code), path, content: code });
    const view = file('src/control/x-view.ts', [
      "export { a, b as c } from './x/a.js';",
      "export type { T, U } from './x/t.js';",
      "export const own = 1;",
    ].join('\n'));
    expect(unusedReExportsOf([view], [
      view,
      file('apps/local-ui/src/server/s.ts', "import { a } from '../../../../src/control/x-view.js';"),
      file('src/control/y.ts', "import type { T } from './x-view.js';\nimport { c } from './other-view.js';"),
    ])).toEqual(['src/control/x-view.ts: c', 'src/control/x-view.ts: U']);
  });
});

describe('view re-exports are used by production code (Q44)', () => {
  const sourceFiles = loadSourceFiles();
  const productionFiles = [...sourceFiles, ...loadLocalUiAppFiles().filter((file) => !isPathUnder(file.path, LOCAL_UI_TESTS))];
  const views = sourceFiles.filter((file) => VIEW_FILE.test(file.path));

  it('every name re-exported by a view file is taken by src/ or apps/ outside the tests, except the closed list', () => {
    const stopwatch = startCpuStopwatch();
    expect(views.map(({ path }) => path)).toEqual(expect.arrayContaining(['src/control/approval-view.ts', 'src/control/discovery-view.ts', 'src/control/data-rules-view.ts']));
    const unused = unusedReExportsOf(views, productionFiles);
    expect({
      unused: unused.filter((entry) => UNUSED_RE_EXPORT_EXCEPTIONS[entry] === undefined),
      unusedExceptions: unusedExclusionsOf(Object.keys(UNUSED_RE_EXPORT_EXCEPTIONS), unused),
    }).toEqual({ unused: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
