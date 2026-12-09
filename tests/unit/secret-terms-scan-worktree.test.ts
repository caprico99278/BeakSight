// RF1: 作業用の写し（`git worktree add`）の中の `--staged` は、写しに一覧がなければ本体の作業ツリーの `local/secret-terms.txt` で調べる。
// 一時のフォルダに本体と写しを作り、部品（`tools/secret-terms/scan.mjs`）を本体のコミットに入れて、写しの中の部品を流す
// （部品はファイルの場所からリポジトリを決めるため）。架空の一覧だけを使い、環境変数の一覧と利用者の Git の設定は読まない。
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  containsFakeTerm,
  createWorkDirectory,
  FAKE_ASCII_TERM,
  FAKE_ASCII_TERM_LINE,
  FAKE_LIST_CONTENT,
  isolatedEnvironment,
  removeWorkDirectory,
  runGit,
  runNode,
  SCAN_SCRIPT,
  SECRET_TERMS_FILE_ENV,
} from '../helpers/secret-terms-scan.js';

let workDirectory = '';
let mainList = '';
let worktree = '';
let env: NodeJS.ProcessEnv = {};

const scanInWorktree = () => runNode(join(worktree, 'tools', 'secret-terms', 'scan.mjs'), ['--staged'], { cwd: worktree, env });

beforeAll(async () => {
  workDirectory = await createWorkDirectory('worktree');
  const emptyConfig = join(workDirectory, 'empty-gitconfig');
  await writeFile(emptyConfig, '', 'utf8');
  env = isolatedEnvironment('', emptyConfig);
  delete env[SECRET_TERMS_FILE_ENV];
  const main = join(workDirectory, 'main');
  await mkdir(join(main, 'tools', 'secret-terms'), { recursive: true });
  await copyFile(SCAN_SCRIPT, join(main, 'tools', 'secret-terms', 'scan.mjs'));
  runGit(main, env, ['init', '-q', '-b', 'main']);
  runGit(main, env, ['add', '--', 'tools']);
  runGit(main, env, ['commit', '-q', '-m', 'base']);
  worktree = join(workDirectory, 'copy');
  runGit(main, env, ['worktree', 'add', '-q', '-b', 'copy', worktree]);
  await mkdir(join(main, 'local'));
  mainList = join(main, 'local', 'secret-terms.txt');
  await writeFile(mainList, FAKE_LIST_CONTENT, 'utf8');
  await writeFile(join(worktree, 'leak.md'), `${FAKE_ASCII_TERM}\n`, 'utf8');
  runGit(worktree, env, ['add', '--', 'leak.md']);
});

afterAll(async () => {
  await removeWorkDirectory(workDirectory);
});

describe('secret-terms scan --staged in a worktree', () => {
  it('写しに一覧がなくても、本体の作業ツリーの一覧で語に当たる（終了コード 1）', () => {
    const result = scanInWorktree();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`leak.md:1: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('本体にも一覧がなければ、注意を出して通す（終了コード 0）', async () => {
    await rm(mainList);
    const result = scanInWorktree();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('がないため、調べずに通します');
  });
});
