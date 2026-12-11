/**
 * 後方互換を捨てた後の片づけの Gate（PRE42-CC 組 UI-K3。台帳の CC-114。LG-3b の報告）。
 * - (a) 認証の設定の型（`AuthSetup`）は版 3 だけ（`AuthSetupV3`）。いつも真になる版の確かめ（`setup.schemaVersion === AUTH_SETUP_SCHEMA_VERSION_3`・
 *   `!==`。左右どちらでも）を、`src/` と画面（`apps/local-ui/src/`）に書かない。読み取った文書の版の確かめは、スキーマ（管理データの検証）が行う。
 * - (b) `npm run build` は、消した src のファイルの出力と消した Schema を、出力に残さない（PRE42-CC 組 Z）。SWAP-1: 動いている版を消さないよう、出力を消す代わりに、
 *   毎回新しく作った空のフォルダへ `tsc` → `schemas` の写しの順で作る（版ごとの置き場所 `builds/<buildId>/`）。
 * - 判定は、Node.js 標準の `fs`、正規表現、文字列の検索だけで行う（近似の検査。コメントは数えない）。1 秒以内に終える。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCAL_UI_SOURCE_DIRECTORY, MAX_GATE_MS, readTypeScriptFilesUnder, scanSource, startCpuStopwatch, type UnscannedFile } from './source-scan.js';

const FILES: readonly UnscannedFile[] = [...readTypeScriptFilesUnder('src'), ...readTypeScriptFilesUnder(LOCAL_UI_SOURCE_DIRECTORY)];

/** (a) 版 3 との比べ（`….schemaVersion` と `AUTH_SETUP_SCHEMA_VERSION_3`。左右どちらでも）。 */
const VERSION_NAME = 'AUTH_SETUP_SCHEMA_VERSION_3';
const VERSION_COMPARISONS: readonly RegExp[] = [
  new RegExp(String.raw`(?:[\w$]+\s*\??\.\s*)*schemaVersion\s*[=!]==?\s*${VERSION_NAME}(?![\w$])`, 'gu'),
  new RegExp(String.raw`(?<![\w$])${VERSION_NAME}\s*[=!]==?\s*(?:[\w$]+\s*\??\.\s*)*schemaVersion(?![\w$])`, 'gu'),
];
const findVersionComparisons = (content: string): readonly string[] => {
  const { code } = scanSource(content);
  return VERSION_COMPARISONS.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[0]));
};

/** (b) `package.json` の `build` と、その道具（SWAP-1）。 */
const buildScriptOf = (): string => (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts['build'] ?? '';
const BUILD_SCRIPT = 'node tools/build/build.mjs product';
const BUILD_TARGETS_PATH = 'tools/build/build-targets.ts';
const VERSION_STORE_PATH = 'tools/build/version-store.ts';
const COMPILE = /'tsconfig\.build\.json',\s*'--outDir',\s*distDirectory\b/u;
const COPY_SCHEMAS = /\bcpSync\([^;]*'schemas'[^;]*join\(distDirectory, 'schemas'\)/u;
/** 組 Z・SWAP-1: 渡された出力先へ `tsc` を流し、その後に `schemas` を写す。作る側は何も消さない（動いている版を消さない）。 */
const compilesBeforeCopy = (tool: string): boolean => {
  const compile = tool.search(COMPILE);
  return compile >= 0 && tool.search(COPY_SCHEMAS) > compile && !/\brm(?:Sync|dirSync)?\(/u.test(tool);
};
/** SWAP-1: 出力先は、毎回新しく作った空のフォルダの中の `dist`（前の出力の残りが混ざらない）。 */
const producesIntoNewDirectory = (store: string): boolean =>
  /\bmkdtempSync\(/u.test(store) && /\bproduce\(join\(staging, BUILD_OUTPUT_DIRECTORY_NAME\)\)/u.test(store);

describe('Gate: the clean-up after dropping the old auth setup versions (PRE42-CC group UI-K3, CC-114)', () => {
  it('(a) writes no always-true comparison with AUTH_SETUP_SCHEMA_VERSION_3 in src and the local UI', () => {
    const stopwatch = startCpuStopwatch();
    const found = FILES.filter(({ content }) => content.includes(VERSION_NAME))
      .flatMap(({ path, content }) => findVersionComparisons(content).map((comparison) => `${path}: ${comparison}`));
    expect(found).toEqual([]);
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });

  it('(b) compiles into a new folder, and copies the schemas after compiling in npm run build (PRE42-CC group Z, SWAP-1)', () => {
    expect(buildScriptOf()).toBe(BUILD_SCRIPT);
    expect(compilesBeforeCopy(scanSource(readFileSync(BUILD_TARGETS_PATH, 'utf8')).code)).toBe(true);
    expect(producesIntoNewDirectory(scanSource(readFileSync(VERSION_STORE_PATH, 'utf8')).code)).toBe(true);
  });

  it('detects the comparisons and the build script forms (detector self-check)', () => {
    expect(findVersionComparisons('if (setup.schemaVersion !== AUTH_SETUP_SCHEMA_VERSION_3 || other) {}')).toEqual(['setup.schemaVersion !== AUTH_SETUP_SCHEMA_VERSION_3']);
    expect(findVersionComparisons('return stored.setup.schemaVersion === AUTH_SETUP_SCHEMA_VERSION_3 && ok;')).toHaveLength(1);
    expect(findVersionComparisons('if (AUTH_SETUP_SCHEMA_VERSION_3 === setup.schemaVersion) {}')).toHaveLength(1);
    expect(findVersionComparisons('const setup = { schemaVersion: AUTH_SETUP_SCHEMA_VERSION_3, profileId };')).toHaveLength(0);
    expect(findVersionComparisons('// setup.schemaVersion === AUTH_SETUP_SCHEMA_VERSION_3\nconst x = 1;')).toHaveLength(0);
    const compile = "run([tsc, '-p', 'tsconfig.build.json', '--outDir', distDirectory]);";
    const copy = "cpSync(join(root, 'schemas'), join(distDirectory, 'schemas'), { recursive: true });";
    expect(compilesBeforeCopy(`${compile} ${copy}`)).toBe(true);
    expect(compilesBeforeCopy(`${copy} ${compile}`)).toBe(false);
    expect(compilesBeforeCopy(compile)).toBe(false);
    // 出力先を決め打ちする、動いている出力を消す（前の形）。
    expect(compilesBeforeCopy(`run([tsc, '-p', 'tsconfig.build.json', '--outDir', 'dist']); ${copy}`)).toBe(false);
    expect(compilesBeforeCopy(`rmSync('dist', { recursive: true, force: true }); ${compile} ${copy}`)).toBe(false);
    expect(producesIntoNewDirectory('const staging = mkdtempSync(prefix); await options.produce(join(staging, BUILD_OUTPUT_DIRECTORY_NAME));')).toBe(true);
    expect(producesIntoNewDirectory("await options.produce(join(root, 'dist'));")).toBe(false);
  });
});
