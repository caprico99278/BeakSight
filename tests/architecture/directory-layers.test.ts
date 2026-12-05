/**
 * ディレクトリの間の依存の向きの Architecture Gate（Q26。監査 A-04・A-14・D-12・D-13）。
 * - `src/` の直下のフォルダと、画面のソース（`apps/local-ui/src/`）の直下のフォルダ（直下のファイルは `(root)`）を、下の層から上の層へ並べる
 *   （`SOURCE_LAYERS`・`LOCAL_UI_LAYERS`）。ファイルは、自分より下の層のフォルダと、自分のフォルダだけを参照してよい（同じ層・上の層は不可）。
 *   これで、フォルダの間の循環も起きない。
 * - 参照は、指定子のすべて（型だけの import を含む。`findModuleSpecifiers`）のうち、相対のもの。
 * - 層の順に置いていないフォルダ（新しく作ったフォルダ）は、置き場所を決めるまで誤りにする。
 * - 例外は、`<参照するファイル> -> <参照されるファイル（拡張子なし）>` か、ファイルのすべての参照を除く `<参照するファイル>` の閉じた一覧（理由と
 *   行き先つき）。使われなくなった例外も誤りにする。
 * - 判定は、`fs`、正規表現、文字列の走査だけで行う（`source-scan.ts` の走査を共用する）。近似の検査である。
 */
import { describe, expect, it } from 'vitest';
import {
  findModuleSpecifiers,
  loadLocalUiSourceFiles,
  loadSourceFiles,
  MAX_GATE_MS,
  resolveRelativeSpecifier,
  scanSource,
  startCpuStopwatch,
  unusedExclusionsOf,
  withoutModuleExtension,
  type SourceFile,
} from './source-scan.js';

/** 直下のファイルの、フォルダの名前の代わり。 */
const ROOT_FILES = '(root)';

/** 層の並び（下から上）と、例外の一覧。 */
interface LayerRules {
  /** 根のフォルダ（末尾の `/` つき）。 */
  readonly root: string;
  /** 下から上への層。1 つの層に、互いに参照しないフォルダを並べてよい。 */
  readonly layers: readonly (readonly string[])[];
  /** `<参照するファイル> -> <参照されるファイル（拡張子なし）>`、またはファイルのすべての参照を除く `<参照するファイル>` → 理由と行き先。 */
  readonly exceptions: Readonly<Record<string, string>>;
}

/**
 * `src/` の層（Q26）。基にしたのは、今の import の多数の向き（直す前の数: browser → safety 19、safety → browser 2 など）と、監査の改善方針
 * （core が最も下、orchestration が組み立て、worker・cli が入口）。cli は入口なので、ほかのフォルダから参照しない（A-14・D-13）。
 * Q26b: 発見のブラウザの部品は `browser/discovery/`、Link の抽出は `browser/`、Playwright の誤りの判定は `safety/`、監査の読み込みの口は
 * `orchestration/` に置き、例外をなくした。
 */
const SOURCE_RULES: LayerRules = {
  root: 'src/',
  layers: [
    ['core'],
    ['presentation'],
    ['config'],
    ['discovery'],
    ['safety'],
    ['crawl'],
    ['browser'],
    ['evidence'],
    ['interaction'],
    ['audit'],
    ['report'],
    ['orchestration'],
    ['control'],
    ['worker'],
    ['cli'],
  ],
  exceptions: {},
};

/**
 * 画面のソースの層（Q26。D-12）。画面のサーバ（server）は表示の部品（display）を参照しない。Q26b: 画面のサーバと表示が共に使う値（ソースの外は
 * `src/` だけを参照するもの）は shared に置く（server より下。styles・security と互いに参照しない）。
 */
const LOCAL_UI_RULES: LayerRules = {
  root: 'apps/local-ui/src/',
  layers: [
    ['styles', 'security', 'shared'],
    ['server'],
    ['display'],
    ['components'],
    ['routes'],
    [ROOT_FILES],
  ],
  exceptions: {
    'apps/local-ui/src/server/profile-onboarding-functions.ts -> apps/local-ui/src/display/next-steps':
      'サイトの画面の段の決め方（profileStageOf・siteAuditRunningOf）が、表示の部品（labels の usesAutomatedLogin など）と画面のサーバの型（AuditStartBlocker）の両方を使い、段の型と isCredentialFixReason はブラウザ側も使う。置き場所だけでは解けず、next-steps と labels を分ける（後続。承認待ち）',
  },
};

/** `path` の根の直下のフォルダ（直下のファイルは `ROOT_FILES`）。根の外なら `null`。 */
const topDirectoryOf = (root: string, path: string): string | null => {
  if (!path.startsWith(root)) {
    return null;
  }
  const rest = path.slice(root.length);
  const slash = rest.indexOf('/');
  return slash === -1 ? ROOT_FILES : rest.slice(0, slash);
};

/** フォルダ → 層の番号。 */
const layerIndexOf = (rules: LayerRules): ReadonlyMap<string, number> =>
  new Map(rules.layers.flatMap((layer, index) => layer.map((directory) => [directory, index] as const)));

/** 1 ファイルの、同じ層か上の層への参照（`<ファイル> -> <先（拡張子なし）>`）。層の順に置いていないフォルダは `<ファイル>: unplaced <フォルダ>`。 */
const upwardReferencesOf = (rules: LayerRules, path: string, code: string): readonly string[] => {
  const layerIndex = layerIndexOf(rules);
  const fromDirectory = topDirectoryOf(rules.root, path);
  const fromLayer = fromDirectory === null ? undefined : layerIndex.get(fromDirectory);
  if (fromDirectory === null || fromLayer === undefined) {
    return [`${path}: unplaced ${String(fromDirectory)}`];
  }
  return findModuleSpecifiers(code).flatMap((specifier) => {
    const target = resolveRelativeSpecifier(path, specifier);
    const toDirectory = target === null ? null : topDirectoryOf(rules.root, target);
    if (target === null || toDirectory === null || toDirectory === fromDirectory) {
      return [];
    }
    const toLayer = layerIndex.get(toDirectory);
    return toLayer === undefined || toLayer >= fromLayer ? [`${path} -> ${withoutModuleExtension(target)}`] : [];
  });
};

/** 例外の外の違反と、使われなくなった例外。 */
const judge = (rules: LayerRules, files: readonly SourceFile[]): { readonly violations: readonly string[]; readonly unusedExceptions: readonly string[] } => {
  const found = [...new Set(files.flatMap((file) => upwardReferencesOf(rules, file.path, file.code)))];
  const exceptionOf = (reference: string): string | undefined => rules.exceptions[reference] ?? rules.exceptions[reference.split(' -> ')[0] ?? ''];
  return {
    violations: found.filter((reference) => exceptionOf(reference) === undefined),
    unusedExceptions: unusedExclusionsOf(Object.keys(rules.exceptions), found.flatMap((reference) => [reference, reference.split(' -> ')[0] ?? ''])),
  };
};

describe('directory layer detector', () => {
  it('detects references to the same or an upper layer and unplaced folders, and allows lower layers and its own folder', () => {
    const upward = (path: string, line: string): readonly string[] => upwardReferencesOf(SOURCE_RULES, path, scanSource(line).code);
    expect(upward('src/browser/x.ts', "import { a } from '../orchestration/stage-deadline.js';")).toEqual(['src/browser/x.ts -> src/orchestration/stage-deadline']);
    expect(upward('src/worker/x.ts', "import type { A } from '../cli/audit-run.js';")).toEqual(['src/worker/x.ts -> src/cli/audit-run']);
    expect(upward('src/newdir/x.ts', "import { a } from '../core/clock.js';")).toEqual(['src/newdir/x.ts: unplaced newdir']);
    expect(upward('src/orchestration/x.ts', "import { a } from '../browser/context-factory.js';\nimport { b } from './page-navigation.js';")).toEqual([]);
    expect(upwardReferencesOf(LOCAL_UI_RULES, 'apps/local-ui/src/server/x.ts', scanSource("import { a } from '../display/labels';").code))
      .toEqual(['apps/local-ui/src/server/x.ts -> apps/local-ui/src/display/labels']);
  });
});

describe('directory layers (Q26)', () => {
  it('src/ folders reference only lower layers, except the closed list', () => {
    const files = loadSourceFiles();
    const stopwatch = startCpuStopwatch();
    expect(judge(SOURCE_RULES, files)).toEqual({ violations: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });

  it('apps/local-ui/src/ folders reference only lower layers, except the closed list', () => {
    const files = loadLocalUiSourceFiles();
    const stopwatch = startCpuStopwatch();
    expect(judge(LOCAL_UI_RULES, files)).toEqual({ violations: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
