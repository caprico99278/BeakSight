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

/** 頁の中の読み取りの部品と頁の進みの見張りが `browser` にあり、`discovery`・`crawl` の頁の操作が使う（循環の残り）。 */
const IN_PAGE_PRIMITIVES_IN_BROWSER =
  '頁の中で走る読み取り（in-page-readers など）と頁の進みの見張りが browser にあり、下の層の頁の操作が使う。browser の下の部品を別の層へ分ける（大きな構造の変更。承認待ち）';

/**
 * `src/` の層（Q26）。基にしたのは、今の import の多数の向き（直す前の数: browser → safety 19、safety → browser 2 など）と、監査の改善方針
 * （core が最も下、orchestration が組み立て、worker・cli が入口）。cli は入口なので、ほかのフォルダから参照しない（A-14・D-13）。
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
  exceptions: {
    'src/browser/playwright/audit-load-ports.ts':
      '本物の監査の読み込みの口（Playwright の adapter。Q36）が、監査の部品（evidence・interaction・orchestration）を組み立て、Page Auditor が既定の口として読む（循環）。組み立ての置き場所は Q37（Page Auditor の分割）で解く',
    'src/crawl/discover-links.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/discover-page.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/discover-page.ts -> src/safety/passive-request-guard':
      '頁の操作さがしが Guard の頁の読み込みの事実を読む。discovery の頁の操作の部品を browser の上へ分けるときに解く（上と同じ承認待ち）',
    'src/discovery/isolated-read.ts -> src/browser/element-path-engine': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/isolated-read.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/probe.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/read-executor.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/read-executor.ts -> src/browser/page-progress-signals': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/screen-watch.ts -> src/browser/page-progress-signals': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/selector-count.ts -> src/browser/in-page-readers': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/discovery/settle.ts -> src/browser/page-settling': IN_PAGE_PRIMITIVES_IN_BROWSER,
    'src/safety/passive-request-guard.ts -> src/browser/playwright-errors':
      'Playwright を読む部品の置き場所は browser に限る（Gate playwright-import-allowlist）。Guard が期限切れと CDP の失敗の判定を使う。上と同じ分割で解く（承認待ち）',
  },
};

/** 画面のサーバ・表示・部品が共に使う値の置き場所が、表示の側にある（D-12 の指摘の外）。 */
const SHARED_VALUES_IN_DISPLAY = 'D-12 の指摘（labels・start-url-draft）の外。画面のサーバと表示が共に使う値が display にある。置き場所を決めて移す（後続。承認待ち）';

/** 画面のソースの層（Q26。D-12）。画面のサーバ（server）は表示の部品（display）を参照しない。 */
const LOCAL_UI_RULES: LayerRules = {
  root: 'apps/local-ui/src/',
  layers: [
    ['styles', 'security'],
    ['server'],
    ['display'],
    ['components'],
    ['routes'],
    [ROOT_FILES],
  ],
  exceptions: {
    'apps/local-ui/src/display/catalog-coverage.ts -> apps/local-ui/src/components/Notice': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/audit-job-functions.ts -> apps/local-ui/src/display/job-polling': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/audit-job-functions.ts -> apps/local-ui/src/display/job-summary-values': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/audit-job-functions.ts -> apps/local-ui/src/display/write-screen-values': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/data-rule-facts.ts -> apps/local-ui/src/display/data-rules': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/profile-onboarding-functions.ts -> apps/local-ui/src/display/next-steps': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/scenario-functions.ts -> apps/local-ui/src/display/data-rules': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/scenario-functions.ts -> apps/local-ui/src/display/scenarios': SHARED_VALUES_IN_DISPLAY,
    'apps/local-ui/src/server/write-screen-functions.ts -> apps/local-ui/src/display/write-screen-values': SHARED_VALUES_IN_DISPLAY,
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
