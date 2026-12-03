/**
 * 組み立てるもの（SWAP-1。`npm run build` と `npm run build:ui`）。版の置き場の扱いは `version-store.ts`。
 * - 監査の本体: `tsc` を新しい版のフォルダへ流し、その後に `schemas/` を写す（何も消さない）。`builds/<buildId>/`。
 * - 管理画面: Vite を新しい版のフォルダへ流す。`apps/local-ui/builds/<buildId>/`（`apps/local-ui/src/server/repository-root.ts` の決まりのまま）。
 * - `dist/` の入口の互換: `dist/cli/index.js`（bin・タスク スケジューラに登録した手順）と `dist/control/setup-local.js` を、今の版の同じ入口を読むだけの薄い
 *   入口にする。`dist/` のほかのファイルには触れない（前の形の出力で動いているワーカーが、後から読むことがある）。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { BUILDS_DIRECTORY_NAME, BUILD_OUTPUT_DIRECTORY_NAME } from '../../src/core/build-versions.js';
import { UI_FOLDER, buildInputsDigestOf, type BuildTarget } from './build-inputs.js';
import { swapDigestOf } from './swap-digest.js';
import { hasFileContent, publishBuild, replaceFile } from './version-store.js';

/** 組み立ての場所。`outputRoot` は、ふつう `sourceRoot` と同じ（テストだけが一時のフォルダにする）。 */
export interface BuildRoots {
  /** ソースのあるリポジトリの root（絶対パス）。 */
  readonly sourceRoot: string;
  /** 出力の root（絶対パス）。 */
  readonly outputRoot: string;
}

const PACKAGE_JSON = 'package.json';
/** 版を読む部品の、出力の中の場所（薄い入口が読む）。 */
const BUILD_VERSIONS_MODULE = Object.freeze(['core', 'build-versions.js'] as const);
/** `dist/` に残す入口（`dist/` からのパス）。 */
const DIST_ENTRIES = Object.freeze(['cli/index.js', 'control/setup-local.js'] as const);

/** 道具を、この Node の子の process で動かす。失敗したら投げる。 */
const runNode = (cwd: string, args: readonly string[]): void => {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`the build failed (exit code ${String(result.status)})`);
  }
};

/** 依存の package の中の、コマンドのファイル。 */
const toolPathOf = (sourceRoot: string, packageName: string, ...segments: readonly string[]): string =>
  join(dirname(createRequire(join(sourceRoot, PACKAGE_JSON)).resolve(`${packageName}/${PACKAGE_JSON}`)), ...segments);

/** 薄い入口の本文。今の版を取り（使用中の印を置く）、その版の同じ入口を、起動の入口として読む（版の入口の「自分が起動されたか」の判定が変わらない）。 */
const distEntrySource = (entry: string): string => `#!/usr/bin/env node
// npm run build が作る入口。今の版（builds/current.json）の同じ入口を読む。
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { claimCurrentBuild } from '../${BUILD_VERSIONS_MODULE.join('/')}';

const build = claimCurrentBuild(fileURLToPath(new URL('../../${BUILDS_DIRECTORY_NAME}', import.meta.url)));
if (build === null) {
  console.error('BeakSight is not built (run npm run build)');
  process.exitCode = 1;
} else {
  const entry = join(build.directory, '${BUILD_OUTPUT_DIRECTORY_NAME}', ...'${entry}'.split('/'));
  process.argv[1] = entry;
  await import(pathToFileURL(entry).href);
}
`;

/** `dist/` の入口の、あるべきファイル（パスと中身）。 */
const distEntryFilesOf = (dist: string, versionDirectory: string): readonly (readonly [string, Buffer])[] => [
  [join(dist, ...BUILD_VERSIONS_MODULE), readFileSync(join(versionDirectory, BUILD_OUTPUT_DIRECTORY_NAME, ...BUILD_VERSIONS_MODULE))],
  ...DIST_ENTRIES.map((entry) => [join(dist, ...entry.split('/')), Buffer.from(distEntrySource(entry))] as const),
];

/** `dist/` の入口を、今の版を読む形にそろえる（同じ中身なら書かない）。 */
const writeDistEntries = async (dist: string, versionDirectory: string): Promise<void> => {
  for (const [path, bytes] of distEntryFilesOf(dist, versionDirectory)) {
    await replaceFile(path, bytes);
  }
};

/** `dist/` の入口が、その版の正しい中身か。 */
const hasDistEntries = (dist: string, versionDirectory: string): boolean =>
  distEntryFilesOf(dist, versionDirectory).every(([path, bytes]) => hasFileContent(path, bytes));

/** 組み立ての道具の引数。 */
export interface BuildArguments {
  readonly target: BuildTarget;
  /** 「入れ替えてよい」の印（監査の本体だけ。操作画面の入れ替えは再起動）。 */
  readonly swappable: boolean;
  /** 今の入力から組み立てた、壊れていない版があれば、組み立てない（`npm run ui` だけが付ける）。 */
  readonly onlyIfChanged: boolean;
}

/** 組み立ての選び方（どれも、渡さなければ `false`）。 */
export type BuildOptions = Partial<Omit<BuildArguments, 'target'>>;

/** 「入れ替えてよい」の印を付ける引数（SWAP-2。印を付ける口は、これだけ）。 */
const SWAPPABLE_ARGUMENT = '--swappable';
/** 変わったときだけ組み立てる引数（起動のときの組み立ての省略。印とは一緒に使えない）。 */
const ONLY_IF_CHANGED_ARGUMENT = '--if-changed';

/** 組み立ての道具の引数を読む。決まった形でなければ `null`。 */
export const parseBuildArguments = (args: readonly string[]): BuildArguments | null => {
  const [target, option, ...rest] = args;
  const swappable = target === 'product' && option === SWAPPABLE_ARGUMENT;
  const onlyIfChanged = option === ONLY_IF_CHANGED_ARGUMENT;
  if (rest.length > 0 || (option !== undefined && !swappable && !onlyIfChanged)) {
    return null;
  }
  return target === 'product' || target === 'ui' ? { target, swappable, onlyIfChanged } : null;
};

/** 監査の本体（CLI とワーカー）の版を作る。 */
export const buildProductVersion = (roots: BuildRoots, options: BuildOptions = {}): Promise<string> => publishBuild({
  swapDigest: () => swapDigestOf(roots.sourceRoot),
  swappable: options.swappable ?? false,
  inputsDigest: () => buildInputsDigestOf('product', roots.sourceRoot),
  onlyIfChanged: options.onlyIfChanged ?? false,
  buildsDirectory: join(roots.outputRoot, BUILDS_DIRECTORY_NAME),
  packageJsonPath: join(roots.outputRoot, PACKAGE_JSON),
  produce: (distDirectory) => {
    runNode(roots.sourceRoot, [toolPathOf(roots.sourceRoot, 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json', '--outDir', distDirectory]);
    cpSync(join(roots.sourceRoot, 'schemas'), join(distDirectory, 'schemas'), { recursive: true });
  },
  finish: (versionDirectory) => writeDistEntries(join(roots.outputRoot, BUILD_OUTPUT_DIRECTORY_NAME), versionDirectory),
  isFinished: (versionDirectory) => hasDistEntries(join(roots.outputRoot, BUILD_OUTPUT_DIRECTORY_NAME), versionDirectory),
});

/** 管理画面の版を作る（「入れ替えてよい」の印は付けない）。 */
export const buildUiVersion = (roots: BuildRoots, options: BuildOptions = {}): Promise<string> => publishBuild({
  swapDigest: () => swapDigestOf(roots.sourceRoot),
  swappable: false,
  inputsDigest: () => buildInputsDigestOf('ui', roots.sourceRoot),
  onlyIfChanged: options.onlyIfChanged ?? false,
  buildsDirectory: join(roots.outputRoot, UI_FOLDER, BUILDS_DIRECTORY_NAME),
  packageJsonPath: join(roots.outputRoot, PACKAGE_JSON),
  produce: (distDirectory) => {
    runNode(roots.sourceRoot, [toolPathOf(roots.sourceRoot, 'vite', 'bin', 'vite.js'), 'build', UI_FOLDER,'--outDir', distDirectory]);
  },
});
