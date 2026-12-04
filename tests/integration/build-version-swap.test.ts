// SWAP-1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 2・5 章）: 本物の組み立て（tsc）で、動いているものがある間の組み立てが、
// 動いているものの版を変えないことと、`dist/` の入口の互換（`dist/cli/index.js`・`dist/control/setup-local.js`）を確かめる。
// - 一時の根（`node_modules/.cache` の下）だけに書く。リポジトリの `dist/`・`builds/` を読み書きしない。
// - 組み立ては 3 回だけ（動いているものの版 → 違う版 → 同じ版）で、始めに流して事実を集める。
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUCCESS_EXIT_CODE } from '../../src/core/exit-codes.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { buildProductVersion } from '../../tools/build/build-targets.js';
import { snapshotDirectory } from '../helpers/temporary-build.js';

/** 組み立てを待つ上限（ミリ秒）。 */
const BUILD_TIMEOUT_MS = 180_000;
const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CACHE_DIRECTORY = resolve(REPOSITORY_ROOT, 'node_modules', '.cache');
const OLD_OUTPUT = '// the output of an older build\n';

/** 動いているもの: 今の版を取り、監査の本体の一部を読み込んで待つ（残りの部品と schemas は、組み立ての後に初めて読む）。 */
const RUNNING_ENTRY_SOURCE = `import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimCurrentBuild } from './dist/core/build-versions.js';
const { directory } = claimCurrentBuild(join(import.meta.dirname, 'builds'));
const load = (path) => import(pathToFileURL(join(directory, 'dist', path)).href);
const { validateArtifact } = await load('core/schema-validator.js');
process.once('message', async () => {
  const { readToolVersion } = await load('orchestration/environment.js');
  const { validateControlDocument } = await load('control/control-schema-validator.js');
  process.send({ artifact: (await validateArtifact('run', {})).ok, control: validateControlDocument('profile', {}).ok, version: await readToolVersion() });
});
process.send('ready');
`;

let root: string;
let child: ChildProcess | undefined;
const facts = {
  ids: [] as string[],
  before: null as unknown,
  after: null as unknown,
  answer: null as unknown,
  oldOutput: '',
  runningRemains: true,
};

/** 今のソースから、一時の根に版を作る（`version` は、版の中身を変える package.json の版）。 */
const build = (version: string): Promise<string> => {
  const packageJson = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ ...packageJson, version }));
  return buildProductVersion({ sourceRoot: REPOSITORY_ROOT, outputRoot: root });
};

beforeAll(async () => {
  mkdirSync(CACHE_DIRECTORY, { recursive: true });
  root = mkdtempSync(join(CACHE_DIRECTORY, 'beaksight-swap-'));
  // 前の形の `dist/` の出力（前の形で動いているワーカーが、後から読む）。
  const oldOutput = join(root, 'dist', 'worker', 'old-output.js');
  mkdirSync(join(root, 'dist', 'worker'), { recursive: true });
  writeFileSync(oldOutput, OLD_OUTPUT);
  facts.ids.push(await build('0.0.1'));
  const running = join(root, 'builds', facts.ids[0] ?? '');
  writeFileSync(join(root, 'running.mjs'), RUNNING_ENTRY_SOURCE);
  const started = spawn(process.execPath, [join(root, 'running.mjs')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  child = started;
  await once(started, 'message');
  facts.before = await snapshotDirectory(running);
  facts.ids.push(await build('0.0.2'));
  facts.after = await snapshotDirectory(running);
  const answered = once(started, 'message');
  started.send('load');
  [facts.answer] = await answered;
  const exited = once(started, 'exit');
  started.kill();
  await exited;
  facts.ids.push(await build('0.0.2'));
  facts.runningRemains = existsSync(running);
  facts.oldOutput = readFileSync(oldOutput, 'utf8');
}, BUILD_TIMEOUT_MS);

afterAll(() => {
  child?.kill();
  rmSync(root, { recursive: true, force: true });
});

describe('building while a version is running', () => {
  it('changes no file of the running version, which still loads its modules and schemas; the version goes away after it ends', () => {
    expect(facts.ids[1]).not.toBe(facts.ids[0]);
    expect(facts.before).not.toBeNull();
    expect(facts.after).toEqual(facts.before);
    expect(facts.answer).toEqual({ artifact: false, control: false, version: '0.0.1' });
    expect(facts.runningRemains).toBe(false);
    expect(facts.oldOutput).toBe(OLD_OUTPUT);
  });

  it('gives the same version for the same sources', () => {
    expect(facts.ids[2]).toBe(facts.ids[1]);
  });
});

describe('the entries of dist/', () => {
  const run = (entry: string, args: readonly string[] = []) =>
    spawnSync(process.execPath, [join(root, 'dist', ...entry.split('/')), ...args], { cwd: REPOSITORY_ROOT, encoding: 'utf8', windowsHide: true });

  it('dist/cli/index.js runs the CLI of the current version', () => {
    copyFileSync(join(REPOSITORY_ROOT, 'config', 'targets', 'example.json'), join(root, 'example.json'));
    const result = run('cli/index.js', ['validate-config', '--config', join(root, 'example.json')]);
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(SUCCESS_EXIT_CODE);
  });

  it('dist/control/setup-local.js prepares the data under the repository root, not under the version', () => {
    const result = run('control/setup-local.js');
    expect(result.status, result.stderr).toBe(SUCCESS_EXIT_CODE);
    expect(existsSync(resolveControlDatabasePath(root))).toBe(true);
  });
});
