// 起動のときの組み立ての省略（設計書 `doc/design/2026-11-08-beaksight-root-launcher-design.md` 9 章）: 省く・省かないの表と、組み立ての入力に漏れがないこと。
// 組み立ての道具（tsc・Vite）は、一時の根の偽物。場所は OS の一時のフォルダだけ（リポジトリの入力は読むだけ）。
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readCurrentBuild, readCurrentBuildId } from '../../src/core/build-versions.js';
import { buildInputPathsOf, buildInputsDigestOf, sourceArchivePathsOf, type BuildTarget } from '../../tools/build/build-inputs.js';
import { buildProductVersion, buildUiVersion, parseBuildArguments } from '../../tools/build/build-targets.js';
import { publishBuild } from '../../tools/build/version-store.js';
import { findImportSpecifiers } from '../architecture/source-scan.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** 本体の入力（偽のリポジトリ）。 */
const PRODUCT_INPUTS = [
  'src/core/a.ts', 'src/core/data.json', 'schemas/a.schema.json', 'schemas/control/b.schema.json', 'tsconfig.json', 'tsconfig.build.json',
  'package.json', 'package-lock.json', 'node_modules/.package-lock.json', 'tools/build/build.mjs',
] as const;
/** 画面だけの入力。 */
const UI_INPUTS = [
  'apps/local-ui/src/routes/a.tsx', 'apps/local-ui/src/styles/a.css', 'apps/local-ui/launcher/b.ts', 'apps/local-ui/build-tools/c.ts',
  'apps/local-ui/vite.config.ts', 'apps/local-ui/tsconfig.json', 'apps/local-ui/public/d.txt', 'apps/local-ui/.env.production',
] as const;
/** 入力でないもの（出力・依存の中の作業のファイル・テスト・文書）。 */
const NOT_INPUTS = [
  'apps/local-ui/src/routeTree.gen.ts', 'apps/local-ui/tests/e.test.ts', 'apps/local-ui/vitest.config.ts','apps/local-ui/node_modules/.vite-temp/f.mjs', 'apps/local-ui/dist/g.js',
  'tests/h.test.ts', 'doc/i.md', 'config/j.json',
] as const;

let root: string;
let buildsOf: Readonly<Record<BuildTarget, string>>;

const writeUnder = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
/** 偽の道具（流した回数を記録し、`--outDir` に出力を作る。`before` は、その前にすること）。出力は、ソースが変わっても同じ。 */
const writeTools = (before = ''): void => {
  for (const [target, name, bin] of [['product', 'typescript', 'bin/tsc'], ['ui', 'vite', 'bin/vite.js']] as const) {
    writeUnder(`node_modules/${name}/package.json`, '{"version":"1.0.0"}');
    writeUnder(`node_modules/${name}/${bin}`, `const fs = require('node:fs');
const out = process.argv[process.argv.indexOf('--outDir') + 1] + '/core';
fs.appendFileSync(${JSON.stringify(join(root, `${target}.log`))}, 'x');
${before}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(out + '/build-versions.js', 'output');
`);
  }
};
const toolRuns = (target: BuildTarget): number => (existsSync(join(root, `${target}.log`)) ? readFileSync(join(root, `${target}.log`), 'utf8').length : 0);
const build = (target: BuildTarget, onlyIfChanged: boolean): Promise<string> =>
  (target === 'product' ? buildProductVersion : buildUiVersion)({ sourceRoot: root, outputRoot: root }, { onlyIfChanged });
/** 起動のときの組み立てが、組み立ての道具を流したか。 */
const buildsAtLaunch = async (target: BuildTarget): Promise<boolean> => {
  const before = toolRuns(target);
  await build(target, true);
  return toolRuns(target) > before;
};
const recordPathOf = (target: BuildTarget): string => join(buildsOf[target], 'build-inputs.json');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'beaksight-reuse-'));
  buildsOf = { product: join(root, 'builds'), ui: join(root, 'apps', 'local-ui', 'builds') };
  for (const path of [...PRODUCT_INPUTS, ...UI_INPUTS, ...NOT_INPUTS]) {
    writeUnder(path, path === 'package.json' ? '{"type":"commonjs"}' : `1 ${path}`);
  }
  writeTools();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('launching with the versions built before', () => {
  it('builds the first time, reuses while nothing changes, and always builds when asked directly', async () => {
    for (const target of ['product', 'ui'] as const) {
      expect(await buildsAtLaunch(target), target).toBe(true);
      const current = readFileSync(join(buildsOf[target], 'current.json'), 'utf8');
      expect(await buildsAtLaunch(target), target).toBe(false);
      expect(readFileSync(join(buildsOf[target], 'current.json'), 'utf8')).toBe(current);
      await build(target, false);
      expect(toolRuns(target), target).toBe(2);
      expect(await buildsAtLaunch(target), target).toBe(false);
    }
  });

  // 入力のファイルごとの表は、下の digest の単体（組み立ての道具を流さない）。
  it('builds again after one character of one input changes, even when the output is the same', async () => {
    for (const [target, path] of [['product', 'src/core/a.ts'], ['ui', 'apps/local-ui/src/styles/a.css']] as const) {
      const first = await build(target, true);
      appendFileSync(join(root, path), ' ');
      expect(await buildsAtLaunch(target), target).toBe(true);
      expect(readCurrentBuildId(buildsOf[target]), target).toBe(first);
      expect(await buildsAtLaunch(target), target).toBe(false);
    }
  });

  // 版と記録の確かめは、本体と画面で同じ（`publishBuild`）。組み立ての道具の process を起こさずに確かめる。
  it('builds again unless the current version and its record are confirmed', async () => {
    const builds = buildsOf.product;
    const recordPath = recordPathOf('product');
    let produced = 0;
    const buildsAgain = async (): Promise<boolean> => {
      const before = produced;
      await publishBuild({
        buildsDirectory: builds,
        packageJsonPath: join(root, 'package.json'),
        swapDigest: () => null,
        swappable: false,
        inputsDigest: () => 'a'.repeat(64),
        onlyIfChanged: true,
        produce: (dist) => {
          produced += 1;
          mkdirSync(dist);
          writeFileSync(join(dist, 'entry.js'), '');
        },
      });
      return produced > before;
    };
    const currentDirectory = (): string => join(builds, readCurrentBuildId(builds) ?? '');
    const record = (changes: object) => (): void => {
      writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(readFileSync(recordPath, 'utf8')) as object, ...changes }));
    };
    const breakers: readonly (readonly [string, () => void])[] = [
      ['a damaged version file', () => { writeFileSync(join(currentDirectory(), 'dist', 'entry.js'), 'broken'); }],
      ['a removed version', () => { rmSync(currentDirectory(), { recursive: true }); }],
      ['a removed current file', () => { unlinkSync(join(builds, 'current.json')); }],
      ['another current version', () => { writeFileSync(join(builds, 'current.json'), JSON.stringify({ buildId: 'e'.repeat(64) })); }],
      ['a removed record', () => { unlinkSync(recordPath); }],
      ['a broken record', () => { writeFileSync(recordPath, '{'); }],
      ['a record without the inputs', record({ inputsDigest: null })],
      ['a record of other inputs', record({ inputsDigest: 'd'.repeat(64) })],
      ['a record of another version', record({ buildId: 'd'.repeat(64) })],
    ];
    expect(await buildsAgain()).toBe(true);
    for (const [name, breakIt] of breakers) {
      breakIt();
      expect(await buildsAgain(), name).toBe(true);
      // 組み立て直しで直り、次は省く。
      expect(await buildsAgain(), name).toBe(false);
    }
  });

  it('builds the product again when an entry in dist is changed or removed', async () => {
    await build('product', true);
    for (const [name, breakIt] of [
      ['a changed entry', () => { appendFileSync(join(root, 'dist', 'cli', 'index.js'), '\n'); }],
      ['a removed entry', () => { unlinkSync(join(root, 'dist', 'control', 'setup-local.js')); }],
      ['a changed entry module', () => { writeFileSync(join(root, 'dist', 'core', 'build-versions.js'), 'old'); }],
    ] as const) {
      breakIt();
      expect(await buildsAtLaunch('product'), name).toBe(true);
      expect(await buildsAtLaunch('product'), name).toBe(false);
    }
  });

  it.each(['product', 'ui'] as const)('records nothing when an input of the %s changes during the build or cannot be read', async (target) => {
    writeTools(`fs.appendFileSync(${JSON.stringify(join(root, 'src/core/a.ts'))}, '2');`);
    expect(await buildsAtLaunch(target)).toBe(true);
    expect(existsSync(recordPathOf(target))).toBe(false);
    writeTools();
    expect(await buildsAtLaunch(target)).toBe(true);
    expect(await buildsAtLaunch(target)).toBe(false);
    unlinkSync(join(root, 'node_modules', '.package-lock.json'));
    expect(await buildsAtLaunch(target)).toBe(true);
    expect(await buildsAtLaunch(target)).toBe(true);
  });

  it('keeps the versions to swap from when it reuses', async () => {
    const roots = { sourceRoot: root, outputRoot: root };
    const first = await build('product', true);
    writeUnder('package.json','{"type":"commonjs","version":"2"}');
    await buildProductVersion(roots, { swappable: true });
    const before = readCurrentBuild(buildsOf.product);
    expect(before?.swappableFrom).toEqual([first]);
    expect(await buildsAtLaunch('product')).toBe(false);
    expect(readCurrentBuild(buildsOf.product)).toEqual(before);
  });

  it('takes --if-changed for both targets, and not with --swappable', () => {
    expect(parseBuildArguments(['product', '--if-changed'])).toEqual({ target: 'product', swappable: false, onlyIfChanged: true });
    expect(parseBuildArguments(['ui', '--if-changed'])).toEqual({ target: 'ui', swappable: false, onlyIfChanged: true });
    expect(parseBuildArguments(['product', '--if-changed', '--swappable'])).toBeNull();
    const { scripts } = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['ui']).toBe('node tools/build/build.mjs product --if-changed && node tools/build/build.mjs ui --if-changed && node apps/local-ui/launcher/serve.ts');
    expect(scripts['build:ui']).toBe('node tools/build/build.mjs ui');
  });
});

describe('the inputs of the build', () => {
  it('have a digest that changes with any one input and the Node version, and with nothing else', () => {
    for (const target of ['product', 'ui'] as const) {
      let digest = buildInputsDigestOf(target, root);
      expect(digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(buildInputsDigestOf(target, root, process.version)).toBe(digest);
      expect(buildInputsDigestOf(target, root, 'v0.0.0')).not.toBe(digest);
      const expectChange = (change: () => void, name: string): void => {
        change();
        const next = buildInputsDigestOf(target, root);
        expect(next, `${target}: ${name}`).toMatch(/^[0-9a-f]{64}$/u);
        expect(next, `${target}: ${name}`).not.toBe(digest);
        digest = next;
      };
      for (const path of target === 'product' ? PRODUCT_INPUTS : [...PRODUCT_INPUTS, ...UI_INPUTS]) {
        expectChange(() => appendFileSync(join(root, path), ' '), path);
      }
      for (const path of ['src/added.ts', 'tsconfig.other.json', 'schemas/added.json']) {
        expectChange(() => writeUnder(path, ''), `added ${path}`);
        expectChange(() => unlinkSync(join(root, path)), `removed ${path}`);
      }
      for (const path of target === 'product' ? [...NOT_INPUTS, ...UI_INPUTS] : NOT_INPUTS) {
        writeUnder(path, `changed for ${target}`);
        expect(buildInputsDigestOf(target, root), `${target}: ${path}`).toBe(digest);
      }
    }
  });

  // リポジトリの入力のファイルが相対の import・`?url` などで読むファイルは、すべて入力に入っている（出力の `routeTree.gen.ts` だけは、`src/routes` から作られる）。
  it('contains every file that the inputs in the repository refer to', () => {
    for (const target of ['product', 'ui'] as const) {
      const inputs = new Set(buildInputPathsOf(target, REPOSITORY_ROOT));
      const missing: string[] = [];
      let references = 0;
      for (const path of inputs) {
        if (!/\.(?:[cm]?ts|tsx|mjs)$/u.test(path)) {
          continue;
        }
        for (const specifier of findImportSpecifiers(readFileSync(join(REPOSITORY_ROOT, path), 'utf8'))) {
          // 相対でないもの（依存）と、`dist/` の入口の本文の中の、組み立てた指定子は見ない。
          if (!/^\.{1,2}\//u.test(specifier) || specifier.includes('${')) {
            continue;
          }
          references += 1;
          const resolved = posix.normalize(posix.join(posix.dirname(path), specifier.replace(/\?.*$/u, '')));
          const stem = resolved.replace(/\.js$/u, '');
          const candidates = [resolved, ...['.ts', '.tsx', '/index.ts'].map((suffix) => `${stem}${suffix}`)];
          if (!candidates.some((candidate) => inputs.has(candidate)) && stem !== 'apps/local-ui/src/routeTree.gen') {
            missing.push(`${target}: ${path} -> ${specifier}`);
          }
        }
      }
      expect(missing).toEqual([]);
      expect(references).toBeGreaterThan(100);
    }
  });
});

// F-06: ソースの ZIP（`tools/archive_beaksight.ps1`）の一覧は、組み立ての入力から作る。展開して依存を入れれば、組み立てと起動ができる。
describe('the source archive', () => {
  it('holds the inputs of both builds, the launchers and the example settings, and nothing installed', () => {
    const launchers = ['BeakSight.cmd', 'beaksight.sh', 'tools/launcher/start.mjs'];
    for (const path of launchers) {
      writeUnder(path, path);
    }
    rmSync(join(root, 'node_modules'), { recursive: true, force: true });
    expect([...sourceArchivePathsOf(root)].sort()).toEqual(
      [...PRODUCT_INPUTS.filter((path) => !path.startsWith('node_modules/')), ...UI_INPUTS, 'config/j.json', ...launchers].sort(),
    );
  });
});
