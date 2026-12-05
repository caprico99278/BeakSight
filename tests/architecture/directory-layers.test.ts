/**
 * ディレクトリの間の依存の向きの Architecture Gate（Q26。監査 A-04・A-14・D-12・D-13）。
 * - `src/` の直下のフォルダと、画面のソース（`apps/local-ui/src/`）の直下のフォルダ（直下のファイルは `(root)`）を、下の層から上の層へ並べる
 *   （`SOURCE_LAYERS`・`LOCAL_UI_LAYERS`）。ファイルは、自分より下の層のフォルダと、自分のフォルダだけを参照してよい（同じ層・上の層は不可）。
 *   これで、フォルダの間の循環も起きない。
 * - 参照は、指定子のすべて（型だけの import を含む。`findModuleSpecifiers`）のうち、相対のもの。
 * - 層の順に置いていないフォルダ（新しく作ったフォルダ）は、置き場所を決めるまで誤りにする。
 * - 例外は、`<参照するファイル> -> <参照されるファイル（拡張子なし）>` か、ファイルのすべての参照を除く `<参照するファイル>` の閉じた一覧（理由と
 *   行き先つき）。使われなくなった例外も誤りにする。
 * - Q44: 同じフォルダの中のファイルの循環（import の輪）も止める（層は、フォルダの間の循環しか止めない）。数えるのは実行時に読み込む参照だけ
 *   （型だけの import と export（`import type`・`export type`）は数えない。実行時には消え、読み込みの順の誤りを起こさないため）。今ある輪は、
 *   輪のファイルの閉じた一覧（理由と行き先つき）にする。輪が変われば（ファイルが増える・減る）誤りにし、使われなくなった例外も誤りにする。
 * - 判定は、`fs`、正規表現、文字列の走査だけで行う（`source-scan.ts` の走査を共用する）。近似の検査である。
 */
import { describe, expect, it } from 'vitest';
import {
  findModuleReferences,
  findModuleSpecifiers,
  loadLocalUiSourceFiles,
  loadSourceFiles,
  MAX_GATE_MS,
  resolveImportTarget,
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

/** 輪のファイルの鍵（名前の順に `, ` でつなぐ）。 */
const cycleKeyOf = (paths: readonly string[]): string => [...paths].sort().join(', ');

/**
 * 今あるファイルの輪（Q44。輪のファイルの鍵 → 理由と行き先）。どちらも、関数を別のファイルに移さないと解けない（ファイルの置き場所だけでは解けない）。
 */
const FILE_CYCLE_EXCEPTIONS: Readonly<Record<string, string>> = Object.freeze({
  [cycleKeyOf([
    'src/browser/page-progress-signals.ts',
    'src/browser/discovery/isolated-read.ts',
    'src/browser/discovery/cdp-session.ts',
    'src/browser/discovery/screen-watch.ts',
  ])]:
    '画面の進み具合の印（page-progress-signals）が隔離した世界の読み取り（isolated-read）を使い、読み取りの CDP のセッション（cdp-session）が画面の見張り' +
    '（screen-watch）を使い、見張りが進み具合の印を付ける。行き先: 隔離した世界の読み取りの最小の口か、見張りの付け方を別のファイルに分ける（後続）',
  [cycleKeyOf(['src/browser/discovery/read-executor.ts', 'src/browser/discovery/discover-page.ts'])]:
    'READ の実行（read-executor）が 1 画面の候補の発見（discoverPageCandidates）を使い、発見が一覧の行の判定（isInsideListRow・listRowOfFormPath・' +
    'readListRowPaths）を read-executor から読む。行き先: 一覧の行の判定を別のファイルに分ける（後続）',
});

/** 実行時に読み込む参照（型だけの import と export を除く）の、ファイルの輪（2 つ以上のファイルの強連結成分と、自分を読むファイル）の鍵。 */
const fileCyclesOf = (files: readonly SourceFile[]): readonly string[] => {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const edges = new Map(files.map((file) => [file.path, [...new Set(findModuleReferences(file.code)
    .filter((reference) => !reference.typeOnly)
    .flatMap((reference) => resolveImportTarget(byPath, file.path, reference.specifier) ?? []))]]));
  // Tarjan の強連結成分。
  const order = new Map<string, number>();
  const lowest = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[] = [];
  const visit = (path: string): void => {
    const index = order.size;
    order.set(path, index);
    lowest.set(path, index);
    stack.push(path);
    onStack.add(path);
    const targets = edges.get(path) ?? [];
    for (const target of targets) {
      if (!order.has(target)) {
        visit(target);
        lowest.set(path, Math.min(lowest.get(path) ?? 0, lowest.get(target) ?? 0));
      } else if (onStack.has(target)) {
        lowest.set(path, Math.min(lowest.get(path) ?? 0, order.get(target) ?? 0));
      }
    }
    if (lowest.get(path) !== order.get(path)) {
      return;
    }
    const component: string[] = [];
    for (let member = stack.pop(); member !== undefined; member = member === path ? undefined : stack.pop()) {
      onStack.delete(member);
      component.push(member);
    }
    if (component.length > 1 || targets.includes(path)) {
      cycles.push(cycleKeyOf(component));
    }
  };
  for (const file of files) {
    if (!order.has(file.path)) {
      visit(file.path);
    }
  }
  return cycles.sort();
};

/** 例外の外の輪と、使われなくなった例外。 */
const judgeCycles = (files: readonly SourceFile[]): { readonly cycles: readonly string[]; readonly unusedExceptions: readonly string[] } => {
  const found = fileCyclesOf(files);
  return {
    cycles: found.filter((cycle) => FILE_CYCLE_EXCEPTIONS[cycle] === undefined),
    unusedExceptions: unusedExclusionsOf(Object.keys(FILE_CYCLE_EXCEPTIONS), found),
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

describe('file cycle detector', () => {
  it('detects runtime import cycles in the same folder, and does not count type-only imports (control)', () => {
    const file = (path: string, code: string): SourceFile => ({ ...scanSource(code), path, content: code });
    expect(fileCyclesOf([
      file('src/a/x.ts', "import { y } from './y.js';"),
      file('src/a/y.ts', "import { z } from './z.js';"),
      file('src/a/z.ts', "export { x } from './x.js';"),
      file('src/a/p.ts', "import type { Q } from './q.js';"),
      file('src/a/q.ts', "import { p } from './p.js';"),
      file('src/a/s.ts', "import { s } from './s.js';"),
    ])).toEqual(['src/a/s.ts', 'src/a/x.ts, src/a/y.ts, src/a/z.ts']);
  });
});

describe('directory layers (Q26)', () => {
  const sourceFiles = loadSourceFiles();
  const localUiFiles = loadLocalUiSourceFiles();

  it('src/ folders reference only lower layers, except the closed list', () => {
    const stopwatch = startCpuStopwatch();
    expect(judge(SOURCE_RULES, sourceFiles)).toEqual({ violations: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });

  it('apps/local-ui/src/ folders reference only lower layers, except the closed list', () => {
    const stopwatch = startCpuStopwatch();
    expect(judge(LOCAL_UI_RULES, localUiFiles)).toEqual({ violations: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });

  it('src/ and apps/local-ui/src/ files have no runtime import cycle, except the closed list (Q44)', () => {
    const stopwatch = startCpuStopwatch();
    expect(judgeCycles([...sourceFiles, ...localUiFiles])).toEqual({ cycles: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
