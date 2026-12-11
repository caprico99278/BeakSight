// 本体の build（`tsconfig.build.json`）の型の決まり。本体の build は、テストの道具（vitest）の型に頼らない。テストの型検査（root の
// `tsconfig.json`）は、vitest の globals の型を使い続ける。
// - 本体の build: リポジトリの外の一時のフォルダに、`tsconfig.build.json` を継ぐ設定を置き、型の置き場を `node_modules/@types` だけにして型検査する
//   （vitest の型を、リポジトリの `node_modules` からの解決で拾わない）。vitest の型を求めていれば、型の定義が見つからずに失敗する。
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from '../architecture/source-scan.js';

/** リポジトリの TypeScript の型検査の CLI。 */
const TSC = join(REPOSITORY_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/** 設定の `compilerOptions.types`（無ければ undefined）。 */
const typesOf = async (relativePath: string): Promise<unknown> => {
  const config = JSON.parse(await readFile(join(REPOSITORY_ROOT, relativePath), 'utf8')) as { compilerOptions?: { types?: unknown } };
  return config.compilerOptions?.types;
};

describe('本体の build の型（tsconfig.build.json）', () => {
  let outside = '';

  beforeEach(async () => {
    outside = await mkdtemp(join(tmpdir(), 'beaksight-build-types-'));
  });

  afterEach(async () => {
    if (outside !== '') await rm(outside, { recursive: true, force: true });
  });

  it('vitest の型なしで、本体の型検査が通る（型の置き場は node_modules/@types だけ）', async () => {
    const configPath = join(outside, 'tsconfig.json');
    await writeFile(
      configPath,
      JSON.stringify({
        extends: join(REPOSITORY_ROOT, 'tsconfig.build.json'),
        compilerOptions: { noEmit: true, typeRoots: [join(REPOSITORY_ROOT, 'node_modules', '@types')] },
      }),
      'utf8',
    );
    const result = spawnSync(process.execPath, [TSC, '-p', configPath], { cwd: outside, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain('vitest');
    expect(result.status, output).toBe(0);
  });

  it('本体の build の型は node だけを求める', async () => {
    expect(await typesOf('tsconfig.build.json')).toEqual(['node']);
  });
});

describe('テストの型検査（tsconfig.json）', () => {
  it('vitest の globals の型を使い続ける', async () => {
    expect(await typesOf('tsconfig.json')).toEqual(['node', 'vitest/globals']);
  });
});
