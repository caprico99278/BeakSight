// SWAP-1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 2 章）: 版ごとの組み立て（`tools/build/version-store.ts`）と、版を読む側
// （`src/core/build-versions.ts`）。出力の中身は偽物（tsc・Vite を動かさない）。場所は OS の一時のフォルダだけ。
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLocationOf, claimBuild, claimCurrentBuild, markOwnBuildInUse, readCurrentBuild, readCurrentBuildId, readSwapDigest } from '../../src/core/build-versions.js';
import { buildProductVersion, buildUiVersion, parseBuildArguments } from '../../tools/build/build-targets.js';
import { swapDigestOf } from '../../tools/build/swap-digest.js';
import { publishBuild } from '../../tools/build/version-store.js';

/** 名前の変更の差し替え（断る・終わった後に割り込む）。 */
const renames = vi.hoisted(() => ({
  refuse: (_from: string, _to: string): boolean => false,
  after: (_from: string, _to: string): void => undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    rename: async (from: string, to: string): Promise<void> => {
      if (renames.refuse(from, to)) {
        throw new Error('refused');
      }
      await original.rename(from, to);
      renames.after(from, to);
    },
  };
});

let root: string;
let builds: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'beaksight-builds-'));
  builds = join(root, 'builds');
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
});

afterEach(() => {
  renames.refuse = () => false;
  renames.after = () => undefined;
  for (const child of children.splice(0)) {
    child.kill();
  }
  rmSync(root, { recursive: true, force: true });
});

/** 中身が `text` の版を作る（`swappable` は「入れ替えてよい」の印）。 */
const publish = (text: string, swappable = false): Promise<string> => publishBuild({
  buildsDirectory: builds,
  packageJsonPath: join(root, 'package.json'),
  swapDigest: () => null,
  swappable,
  produce: (dist) => {
    mkdirSync(join(dist, 'schemas'), { recursive: true });
    writeFileSync(join(dist, 'entry.js'), text);
    writeFileSync(join(dist, 'schemas', 'a.json'), '{}');
  },
});

/** 動いている別の process（その ID の「使用中の印」を置く）。 */
const runningProcessId = (): number => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1e6)'], { stdio: 'ignore', windowsHide: true });
  children.push(child);
  return child.pid ?? 0;
};

/** もう終わった process の ID。 */
const endedProcessId = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolveExit) => child.once('exit', resolveExit));
  return child.pid ?? 0;
};

/** `processId` の process が `buildId` の版を使っている印。 */
const markInUse = (buildId: string, processId: number): string => {
  mkdirSync(join(builds, 'in-use'), { recursive: true });
  const path = join(builds, 'in-use', `${buildId}.${processId}`);
  writeFileSync(path, '');
  return path;
};

const versionsIn = (): readonly string[] => readdirSync(builds).filter((name) => /^[0-9a-f]{64}$/u.test(name)).sort();

describe('publishing a build version', () => {
  it('names the version by its contents, reuses the same one, and switches current to a different one', async () => {
    const first = await publish('1');
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(readCurrentBuildId(builds)).toBe(first);
    expect(JSON.parse(readFileSync(join(builds, first, 'build-info.json'), 'utf8'))).toEqual({ buildId: first });
    expect(readFileSync(join(builds, first, 'package.json'), 'utf8')).toBe('{"type":"module"}\n');
    expect(existsSync(join(builds, first, 'dist', 'schemas', 'a.json'))).toBe(true);
    expect(await publish('1')).toBe(first);
    markInUse(first, runningProcessId());
    const second = await publish('2');
    expect(second).not.toBe(first);
    expect(readCurrentBuildId(builds)).toBe(second);
    expect(versionsIn()).toEqual([first, second].sort());
    // 同じ中身に戻しても、前の版をそのまま使う。
    expect(await publish('1')).toBe(first);
    expect(readCurrentBuildId(builds)).toBe(first);
  });

  it('keeps current and the previous version when the build fails on the way, and leaves no half-made version', async () => {
    const first = await publish('1');
    const before = readdirSync(builds).sort();
    await expect(publishBuild({
      buildsDirectory: builds,
      packageJsonPath: join(root, 'package.json'),
      swapDigest: () => null,
      swappable: false,
      produce: (dist) => {
        mkdirSync(dist, { recursive: true });
        writeFileSync(join(dist, 'entry.js'), 'half');
        throw new Error('the compiler failed');
      },
    })).rejects.toThrow('the compiler failed');
    expect(readCurrentBuildId(builds)).toBe(first);
    expect(readdirSync(builds).sort()).toEqual(before);
    expect(readFileSync(join(builds, first, 'dist', 'entry.js'), 'utf8')).toBe('1');
  });

  it('keeps current on a complete version when builds run at the same time', async () => {
    const published = await Promise.all(['a', 'a', 'b', 'c'].map((text) => publish(text)));
    expect(published[0]).toBe(published[1]);
    const current = claimCurrentBuild(builds);
    expect(published).toContain(current?.buildId);
    expect(existsSync(join(current?.directory ?? '', 'dist', 'entry.js'))).toBe(true);
    expect(readdirSync(builds).filter((name) => name.startsWith('.'))).toEqual([]);
  });

  it('replaces a damaged version of the same name instead of using it', async () => {
    const first = await publish('1');
    writeFileSync(join(builds, first, 'dist', 'entry.js'), 'damaged');
    expect(await publish('1')).toBe(first);
    expect(readFileSync(join(builds, first, 'dist', 'entry.js'), 'utf8')).toBe('1');
  });
});

describe('recovering from a failure on the way', () => {
  it('puts the moved version back when the new one cannot take its place', async () => {
    const first = await publish('1');
    writeFileSync(join(builds, first, 'dist', 'entry.js'), 'damaged');
    renames.refuse = (from) => from.includes('.staging-');
    await expect(publish('1')).rejects.toThrow('refused');
    expect(readFileSync(join(builds, first, 'dist', 'entry.js'), 'utf8')).toBe('damaged');
    expect(readCurrentBuildId(builds)).toBe(first);
    expect(versionsIn()).toEqual([first]);
  });

  it('puts back a version that a removal left aside while it is in use, and removes it when it is not', async () => {
    const used = await publish('used');
    const processId = runningProcessId();
    markInUse(used, processId);
    const unused = await publish('unused');
    const ended = await endedProcessId();
    // 片付けが名前を変えた後に終わった（戻しに失敗した・強制終了した）形。
    for (const buildId of [used, unused]) {
      renameSync(join(builds, buildId), join(builds, `.removing-${ended}-${buildId}-x`));
    }
    const current = await publish('current');
    expect(versionsIn()).toEqual([current, used].sort());
    expect(readFileSync(join(builds, used, 'dist', 'entry.js'), 'utf8')).toBe('used');
    expect(readdirSync(builds).filter((name) => name.startsWith('.'))).toEqual([]);
  });

  it('keeps the version under a name that shows its id when the removal cannot put it back', async () => {
    const used = await publish('used');
    const processId = runningProcessId();
    // 片付けが名前を変えた直後に、使われ始める。戻しの名前の変更は失敗する。
    renames.after = (from, to) => {
      if (to.includes('.removing-')) {
        markInUse(used, processId);
      }
    };
    renames.refuse = (from) => from.includes('.removing-');
    await publish('current');
    const aside = readdirSync(builds).filter((name) => name.startsWith('.removing-'));
    expect(aside).toHaveLength(1);
    expect(aside[0]).toContain(`-${used}-`);
    expect(readFileSync(join(builds, aside[0] ?? '', 'dist', 'entry.js'), 'utf8')).toBe('used');
  });
});

describe('removing unused versions', () => {
  it('keeps current and the versions that running processes use, and removes the rest with the marks of ended processes', async () => {
    const used = await publish('used');
    markInUse(used, runningProcessId());
    const unused = await publish('unused');
    const ended = markInUse(unused, await endedProcessId());
    const current = await publish('current');
    expect(versionsIn()).toEqual([current, used].sort());
    expect(existsSync(ended)).toBe(false);
  });

  it('removes only version folders: never links, other names, or anything outside the builds folder', async () => {
    await publish('1');
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    const link = join(builds, 'f'.repeat(64));
    symlinkSync(outside, link, 'junction');
    for (const name of ['notes', 'F'.repeat(64), 'a'.repeat(63)]) {
      mkdirSync(join(builds, name), { recursive: true });
    }
    writeFileSync(join(builds, 'b'.repeat(64)), 'a file');
    await publish('2');
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
    for (const name of ['f'.repeat(64), 'notes', 'F'.repeat(64), 'a'.repeat(63), 'b'.repeat(64)]) {
      expect(existsSync(join(builds, name)), name).toBe(true);
    }
    unlinkSync(link);
  });

  it('refuses a builds folder that is empty, relative, of another name, or a link', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const link = join(root, 'linked', 'builds');
    mkdirSync(join(root, 'linked'));
    symlinkSync(outside, link, 'junction');
    for (const buildsDirectory of ['', 'builds', join(root, 'other'), link]) {
      await expect(
        publishBuild({ buildsDirectory, packageJsonPath: join(root, 'package.json'), swapDigest: () => null, swappable: false, produce: () => undefined }),
        buildsDirectory,
      ).rejects.toThrow();
    }
    expect(readdirSync(outside)).toEqual([]);
    unlinkSync(link);
  });
});

describe('reading the build versions', () => {
  it('claims the current version with a mark of this process, and nothing when there is no usable current', async () => {
    expect(claimCurrentBuild(builds)).toBeNull();
    const buildId = await publish('1');
    expect(claimCurrentBuild(builds)).toEqual({ buildId, directory: join(builds, buildId) });
    expect(existsSync(join(builds, 'in-use', `${buildId}.${process.pid}`))).toBe(true);
    for (const text of ['', '{}', '{"buildId":"../x"}', '{"buildId":""}', JSON.stringify({ buildId: 'e'.repeat(64) })]) {
      writeFileSync(join(builds, 'current.json'), text);
      expect(claimCurrentBuild(builds), text).toBeNull();
    }
  });

  it('still claims the current version when the mark cannot be placed', async () => {
    const buildId = await publish('1');
    rmSync(join(builds, 'in-use'), { recursive: true });
    writeFileSync(join(builds, 'in-use'), 'not a folder');
    expect(claimCurrentBuild(builds)?.buildId).toBe(buildId);
  });

  it('finds the version of a module from its own place, and marks it in use', async () => {
    const buildId = await publish('1');
    const moduleUrl = pathToFileURL(join(builds, buildId, 'dist', 'worker', 'x.js')).href;
    expect(buildLocationOf(moduleUrl)).toEqual({ buildsDirectory: builds, buildId });
    expect(buildLocationOf(pathToFileURL(join(root, 'dist', 'worker', 'x.js')).href)).toBeNull();
    markOwnBuildInUse(moduleUrl);
    expect(existsSync(join(builds, 'in-use', `${buildId}.${process.pid}`))).toBe(true);
  });

  // SWAP-2 束 A: 決まった版を取る（印 → 版の実在の順。印を置けなければ取らない）。
  it('claims a given version with a mark, and not when the version is missing or the mark cannot be placed', async () => {
    const first = await publish('1');
    const mark = join(builds, 'in-use', `${first}.${process.pid}`);
    expect(claimBuild(builds, first)).toEqual({ buildId: first, directory: join(builds, first) });
    expect(existsSync(mark)).toBe(true);
    // 印のある版は、今の版でなくなっても残り、取れる。
    await publish('2');
    expect(claimBuild(builds, first)?.buildId).toBe(first);
    expect(claimBuild(builds, 'e'.repeat(64))).toBeNull();
    expect(claimBuild(builds, '../x')).toBeNull();
    rmSync(join(builds, 'in-use'), { recursive: true });
    writeFileSync(join(builds, 'in-use'), 'not a folder');
    expect(claimBuild(builds, first)).toBeNull();
  });

  it('reads the list of versions to swap from, and none from the old or a broken form', async () => {
    const buildId = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    expect(readCurrentBuild(builds)).toBeNull();
    mkdirSync(builds);
    for (const [value, swappableFrom] of [
      [{ buildId, swappableFrom: [other] }, [other]],
      [{ buildId, swappableFrom: [] }, []],
      [{ buildId }, null],
      [{ buildId, swappableFrom: other }, null],
      [{ buildId, swappableFrom: [other, '../x'] }, null],
      [{ buildId, swappableFrom: { 0: other } }, null],
    ] as const) {
      writeFileSync(join(builds, 'current.json'), JSON.stringify(value));
      expect(readCurrentBuild(builds), JSON.stringify(value)).toEqual({ buildId, swappableFrom });
      expect(readCurrentBuildId(builds)).toBe(buildId);
    }
    writeFileSync(join(builds, 'current.json'), '{"swappableFrom":[]}');
    expect(readCurrentBuild(builds)).toBeNull();
  });

  it('reads no swap digest from a missing or broken file', () => {
    const file = join(root, 'dist', 'swap-digest.json');
    expect(readSwapDigest(root)).toBeNull();
    mkdirSync(join(root, 'dist'));
    for (const text of ['', 'null', '{}', '{"digest":null}', '{"digest":"x"}', '{"digest":1}']) {
      writeFileSync(file, text);
      expect(readSwapDigest(root), text).toBeNull();
    }
    writeFileSync(file, JSON.stringify({ digest: 'd'.repeat(64) }));
    expect(readSwapDigest(root)).toBe('d'.repeat(64));
  });
});

// SWAP-2 束 A（設計書 7 章）: 「入れ替えてよい」の印。`swappableFrom` は、どの版からの入れ替えかの一覧。
describe('the versions that the current version may be swapped from', () => {
  const swappableFrom = (): readonly string[] | null => readCurrentBuild(builds)?.swappableFrom ?? null;
  /** 中身が `text` の版を作り、動いている process が使っている印を置く（片付けに消されない）。 */
  const publishUsed = async (text: string, processId: number, swappable = false): Promise<string> => {
    const buildId = await publish(text, swappable);
    markInUse(buildId, processId);
    return buildId;
  };

  it('lists the previous versions of marked builds, and starts over at an unmarked one', async () => {
    const processId = runningProcessId();
    const first = await publishUsed('1', processId);
    expect(swappableFrom()).toEqual([]);
    const second = await publishUsed('2', processId, true);
    expect(swappableFrom()).toEqual([first]);
    const third = await publishUsed('3', processId, true);
    expect(swappableFrom()).toEqual([second, first]);
    const unmarked = await publishUsed('4', processId);
    expect(swappableFrom()).toEqual([]);
    // 印のない版を挟むと、その前の版は入らない。
    await publishUsed('5', processId, true);
    expect(swappableFrom()).toEqual([unmarked]);
    // 前の版へ戻しても、自分は入らない。
    await publish('3', true);
    expect(swappableFrom()).toEqual([expect.any(String), unmarked]);
    expect(swappableFrom()).not.toContain(third);
  });

  it('keeps the list when the same version is built again, with or without the mark', async () => {
    const first = await publishUsed('1', runningProcessId());
    await publish('2', true);
    for (const swappable of [false, true]) {
      await publish('2', swappable);
      expect(swappableFrom()).toEqual([first]);
    }
    await publish('3');
    await publish('3', true);
    expect(swappableFrom()).toEqual([]);
  });

  it('lists only the versions that remain, and only the previous version after a current file of the old form', async () => {
    const removed = await publish('1');
    const second = await publishUsed('2', runningProcessId(), true);
    expect(swappableFrom()).toEqual([removed]);
    expect(existsSync(join(builds, removed))).toBe(false);
    await publish('3', true);
    expect(swappableFrom()).toEqual([second]);
    writeFileSync(join(builds, 'current.json'), JSON.stringify({ buildId: second }));
    await publish('4', true);
    expect(swappableFrom()).toEqual([second]);
  });
});

// SWAP-2 束 A（設計書 7 章）: 監査の本体と操作画面の版に置く digest。組み立ての道具は、一時の根の偽物。
describe('the swap digest', () => {
  const SOURCES = ['schemas/a.json', 'schemas/control/b.json', 'src/audit/rules/c.ts', 'src/config/d.ts', 'src/control/worker-protocol.ts', 'src/orchestration/run-checkpoint.ts', 'package.json', 'package-lock.json'];
  const writeUnder = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  /** 偽の道具（`--outDir` に 1 つのファイルを作る。`before` は、その前にすること）。 */
  const writeTools = (before = ''): void => {
    for (const [name, bin] of [['typescript', 'bin/tsc'], ['vite', 'bin/vite.js']] as const) {
      writeUnder(`node_modules/${name}/package.json`, '{"version":"1.0.0"}');
      writeUnder(`node_modules/${name}/${bin}`, `const fs = require('node:fs');
const out = process.argv[process.argv.indexOf('--outDir') + 1] + '/core';
${before}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(out + '/build-versions.js', '');
`);
    }
  };
  const buildBoth = async (): Promise<readonly (readonly [string, string | null])[]> => {
    const roots = { sourceRoot: root, outputRoot: root };
    const product = await buildProductVersion(roots, { swappable: false });
    const ui = await buildUiVersion(roots);
    return [[product, readSwapDigest(join(builds, product))], [ui, readSwapDigest(join(root, 'apps', 'local-ui', 'builds', ui))]];
  };

  beforeEach(() => {
    for (const path of SOURCES) {
      writeUnder(path, path === 'package.json' ? '{"type":"commonjs"}' : `1 ${path}`);
    }
    writeTools();
  });

  it('is the same in the product and the UI, and changes with the version id when any one source changes', async () => {
    const first = await buildBoth();
    expect(first[0]?.[1]).toMatch(/^[0-9a-f]{64}$/u);
    expect(first[1]?.[1]).toBe(first[0]?.[1]);
    expect(await buildBoth()).toEqual(first);
    // 対象でないソースは、digest を変えない。
    writeUnder('src/control/other.ts', 'other');
    expect(await buildBoth()).toEqual(first);
    const digests = new Set([first[0]?.[1]]);
    for (const path of SOURCES) {
      writeUnder(path, `${readFileSync(join(root, path), 'utf8')} `);
      digests.add(swapDigestOf(root));
    }
    writeUnder('src/audit/rules/added.ts', '');
    digests.add(swapDigestOf(root));
    expect(digests.size).toBe(SOURCES.length + 2);
    const second = await buildBoth();
    expect(second[0]?.[0]).not.toBe(first[0]?.[0]);
    expect(second[1]?.[0]).not.toBe(first[1]?.[0]);
    expect(second.map(([, digest]) => digest)).toEqual([swapDigestOf(root), swapDigestOf(root)]);
  });

  it('is null when a source changes during the build, or cannot be read', async () => {
    writeTools(`fs.appendFileSync(${JSON.stringify(join(root, 'src/audit/rules/c.ts'))}, '2');`);
    expect((await buildBoth()).map(([, digest]) => digest)).toEqual([null, null]);
    writeTools();
    unlinkSync(join(root, 'package-lock.json'));
    expect((await buildBoth()).map(([, digest]) => digest)).toEqual([null, null]);
  });

  it('finds every source in the repository', () => {
    expect(swapDigestOf(fileURLToPath(new URL('../../', import.meta.url)))).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe('the arguments of the build', () => {
  it('marks only the product with --swappable, and refuses anything else', () => {
    expect(parseBuildArguments(['product'])).toEqual({ target: 'product', swappable: false, onlyIfChanged: false });
    expect(parseBuildArguments(['product', '--swappable'])).toEqual({ target: 'product', swappable: true, onlyIfChanged: false });
    expect(parseBuildArguments(['ui'])).toEqual({ target: 'ui', swappable: false, onlyIfChanged: false });
    for (const args of [[], ['other'], ['toString'], ['--swappable'], ['ui', '--swappable'], ['product', '--other'], ['product', '--swappable', '--swappable']]) {
      expect(parseBuildArguments(args), args.join(' ')).toBeNull();
    }
  });
});
