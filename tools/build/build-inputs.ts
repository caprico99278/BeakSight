/**
 * 組み立ての入力（設計書 `doc/design/2026-11-08-beaksight-root-launcher-design.md` 9 章「起動のときのビルドの省略」）の、対象のファイルと digest の唯一の owner。
 * 記録と、省くかの確かめは `version-store.ts`（組み立ての前後の 2 回求める）。
 * - 本体: `src`・`schemas`・`tsconfig*.json`・`package.json`・`package-lock.json`・`tools/build`（組み立ての道具）と、入っている依存の記録
 *   （`node_modules/.package-lock.json`。npm が書く。lock だけでは、入れ直しの前後を見分けられない）。
 * - 画面: 本体の入力に加えて `apps/local-ui` の全部。除くのは下の一覧だけ（足し忘れが、省く側に倒れないように）。
 * - Node の版と、リポジトリの場所（画面の出力には、ソースの絶対パスが入る）も足す。
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { contentHashOf, sourcePathsOf } from './content-hash.js';

/** 組み立てるもの。 */
export type BuildTarget = 'product' | 'ui';

/** 管理画面のフォルダ（リポジトリの root から）。 */
export const UI_FOLDER = 'apps/local-ui';

const PRODUCT_INPUTS: readonly string[] = Object.freeze(['src', 'schemas', 'package.json', 'package-lock.json', 'node_modules/.package-lock.json', 'tools/build']);
const ROOT_TSCONFIG = /^tsconfig.*\.json$/u;
/** `apps/local-ui` の直下のうち、入力でないもの（出力・依存・テスト）。 */
const UI_FOLDER_EXCLUSIONS: ReadonlySet<string> = new Set(['builds', 'dist', 'node_modules', 'tests', 'vitest.config.ts']);
/** 画面の組み立てが `src/routes` から作る出力。 */
const UI_GENERATED_FILE = `${UI_FOLDER}/src/routeTree.gen.ts`;

/** 入力の全部のファイル（リポジトリの root からの `/` 区切りのパス）。1 つでも読めなければ投げる。 */
export const buildInputPathsOf = (target: BuildTarget, sourceRoot: string): readonly string[] => {
  const product = [...PRODUCT_INPUTS, ...readdirSync(sourceRoot).filter((name) => ROOT_TSCONFIG.test(name)).sort()];
  const ui = target === 'product'
    ? []
    : readdirSync(join(sourceRoot, UI_FOLDER)).filter((name) => !UI_FOLDER_EXCLUSIONS.has(name)).sort().map((name) => `${UI_FOLDER}/${name}`);
  return sourcePathsOf(sourceRoot, [...product, ...ui]).filter((path) => path !== UI_GENERATED_FILE);
};

/** 今の入力の digest。1 つでも読めなければ `null`（省かない・記録しない）。 */
export const buildInputsDigestOf = (target: BuildTarget, sourceRoot: string, nodeVersion: string = process.version): string | null => {
  try {
    return contentHashOf(sourceRoot, buildInputPathsOf(target, sourceRoot), [nodeVersion, sourceRoot]);
  } catch {
    return null;
  }
};
