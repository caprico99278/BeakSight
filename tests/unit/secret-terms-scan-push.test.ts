// ST-1: Git に載せない語の検査の共通の部品（`tools/secret-terms/scan.mjs`）の `--push <local> <remote>`（送るコミット。pre-push が使う）。
// 一時のフォルダに `git init` した小さなリポジトリで、架空の一覧で確かめる。利用者の Git の設定（global・system）は読まない。
// - `<remote>..<local>` の各コミットで変わったファイルの中身と path、各コミットのメッセージを調べる。リモートが全部 0 なら、たどれる全部。
//   ローカルが全部 0 なら通す。
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  containsFakeTerm,
  createWorkDirectory,
  FAKE_ASCII_TERM,
  FAKE_ASCII_TERM_LINE,
  FAKE_JAPANESE_TERM,
  FAKE_JAPANESE_TERM_LINE,
  importCommits,
  isolatedEnvironment,
  removeWorkDirectory,
  runGit,
  runNode,
  SCAN_SCRIPT,
  utf16leWithBom,
  writeFakeList,
} from '../helpers/secret-terms-scan.js';

/** 全部 0 の sha。 */
const ZERO_SHA = '0'.repeat(40);

let workDirectory = '';
let repository = '';
let env: NodeJS.ProcessEnv = {};
let cleanCommit = '';
let leakCommit = '';
let fixCommit = '';

const scan = (local: string, remote: string) => runNode(SCAN_SCRIPT, ['--push', local, remote], { cwd: repository, env });

beforeAll(async () => {
  workDirectory = await createWorkDirectory('push');
  const listPath = await writeFakeList(workDirectory);
  const emptyConfig = join(workDirectory, 'empty-gitconfig');
  await writeFile(emptyConfig, '', 'utf8');
  env = isolatedEnvironment(listPath, emptyConfig);
  repository = join(workDirectory, 'repo');
  await mkdir(repository);
  runGit(repository, env, ['init', '-q', '-b', 'main']);
  [cleanCommit, leakCommit, fixCommit] = importCommits(repository, env, join(workDirectory, 'marks'), [
    { message: 'clean', files: { 'clean.md': 'ふつうの文\n' } },
    { message: 'leak', files: { 'leak.md': `一行目\n二行目 ${FAKE_JAPANESE_TERM}\n` } },
    { message: 'fix', files: { 'leak.md': null } },
  ]) as [string, string, string];
});

afterAll(async () => {
  await removeWorkDirectory(workDirectory);
});

describe('secret-terms scan --push', () => {
  it('送るコミットの中に語を足したコミットがあれば 1（後のコミットで消していても）。コミットと path・行・語の番号だけを出す', () => {
    const result = scan(fixCommit, cleanCommit);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `leak.md（コミット ${leakCommit.slice(0, 12)}）:2: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`,
    );
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('送るコミットに語がなければ 0', () => {
    expect(scan(fixCommit, leakCommit).status).toBe(0);
  });

  it('リモートが全部 0 なら、たどれる全部を調べる。ローカルが全部 0（ブランチを消す）なら通す', () => {
    expect(scan(fixCommit, ZERO_SHA).status).toBe(1);
    expect(scan(ZERO_SHA, fixCommit).status).toBe(0);
  });
});

describe('secret-terms scan --push のファイルの path・コミットのメッセージ・文字コード', () => {
  let pathRepository = '';
  let baseCommit = '';
  let addPathCommit = '';
  let removePathCommit = '';
  let messageCommit = '';
  let nextCommit = '';
  let utf16Commit = '';

  const scanPath = (local: string, remote: string) =>
    runNode(SCAN_SCRIPT, ['--push', local, remote], { cwd: pathRepository, env });

  beforeAll(async () => {
    pathRepository = join(workDirectory, 'repo-path-message');
    await mkdir(pathRepository);
    runGit(pathRepository, env, ['init', '-q', '-b', 'main']);
    [baseCommit, addPathCommit, removePathCommit, messageCommit, nextCommit, utf16Commit] = importCommits(
      pathRepository,
      env,
      join(workDirectory, 'marks-path-message'),
      [
        { message: 'base', files: { 'clean.md': 'ふつうの文\n' } },
        { message: 'add notes', files: { [`notes-${FAKE_ASCII_TERM.toLowerCase()}.md`]: 'clean\n' } },
        { message: 'remove notes', files: { [`notes-${FAKE_ASCII_TERM.toLowerCase()}.md`]: null } },
        { message: `add ${FAKE_ASCII_TERM} notes\n`, files: { 'a.md': 'clean\n' } },
        { message: 'next', files: { 'b.md': 'clean\n' } },
        { message: 'utf16', files: { 'u.txt': utf16leWithBom(`ふつうの文\r\n${FAKE_JAPANESE_TERM}\r\n`) } },
      ],
    ) as [string, string, string, string, string, string];
  });

  it('送るコミットで追加したファイルの path に当たる（後のコミットで消していても）。語を含む名前は伏せ、コミットを出す', () => {
    const result = scanPath(removePathCommit, baseCommit);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `<伏せた名前>（コミット ${addPathCommit.slice(0, 12)}）: ファイルの path に、伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`,
    );
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('送るコミットのメッセージに当たる（コミットと行だけを出し、メッセージは出さない）', () => {
    const result = scanPath(messageCommit, removePathCommit);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `コミット ${messageCommit.slice(0, 12)} のメッセージ:1: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`,
    );
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('送る範囲の外のコミットのメッセージには当てない。リモートが全部 0 なら、たどれる全部のメッセージを調べる', () => {
    const outside = scanPath(nextCommit, messageCommit);
    expect(outside.status).toBe(0);
    expect(outside.stderr).toBe('');
    const all = scanPath(nextCommit, ZERO_SHA);
    expect(all.status).toBe(1);
    expect(all.stderr).toContain(`コミット ${messageCommit.slice(0, 12)} のメッセージ:1:`);
    expect(containsFakeTerm(all.stdout + all.stderr)).toBe(false);
  });

  it('送るコミットの BOM つき UTF-16LE のファイルの語に当たる', () => {
    const result = scanPath(utf16Commit, nextCommit);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `u.txt（コミット ${utf16Commit.slice(0, 12)}）:2: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`,
    );
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });
});
