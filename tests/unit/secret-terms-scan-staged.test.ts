// ST-1: Git に載せない語の検査の共通の部品（`tools/secret-terms/scan.mjs`）の `--staged`（コミットする中身。pre-commit が使う）。
// 一時のフォルダに `git init` した小さなリポジトリで、架空の一覧で確かめる。利用者の Git の設定（global・system）は読まない。
// - index の中の、追加・変更されたファイルの中身（UTF-8・BOM つきの UTF-16・cp932）と path を調べる。消すファイルとバイナリは調べない。
//   語そのものは出さない（path に語があれば、その区切りを伏せて出す）。
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  containsFakeTerm,
  createWorkDirectory,
  FAKE_ASCII_TERM,
  FAKE_ASCII_TERM_LINE,
  FAKE_JAPANESE_TERM,
  FAKE_JAPANESE_TERM_CP932,
  FAKE_JAPANESE_TERM_LINE,
  importCommits,
  isolatedEnvironment,
  removeWorkDirectory,
  runGit,
  runNode,
  SCAN_SCRIPT,
  utf16beWithBom,
  utf16leWithBom,
  writeFakeList,
} from '../helpers/secret-terms-scan.js';

let workDirectory = '';
let repository = '';
let env: NodeJS.ProcessEnv = {};

const git = (...args: string[]) => runGit(repository, env, args);
const scan = () => runNode(SCAN_SCRIPT, ['--staged'], { cwd: repository, env });
const write = (path: string, content: string | Buffer) => writeFile(join(repository, path), content);

beforeAll(async () => {
  workDirectory = await createWorkDirectory('staged');
  const listPath = await writeFakeList(workDirectory);
  const emptyConfig = join(workDirectory, 'empty-gitconfig');
  await writeFile(emptyConfig, '', 'utf8');
  env = isolatedEnvironment(listPath, emptyConfig);
  repository = join(workDirectory, 'repo');
  await mkdir(repository);
  git('init', '-q', '-b', 'main');
  // 前のコミットに、語を含むファイル（old-leak.md）がある。
  importCommits(repository, env, join(workDirectory, 'marks'), [
    { message: 'base', files: { 'clean.md': 'ふつうの文\n', 'old-leak.md': `${FAKE_ASCII_TERM}\n` } },
  ]);
  git('read-tree', 'HEAD');
});

afterAll(async () => {
  await removeWorkDirectory(workDirectory);
});

describe('secret-terms scan --staged', () => {
  it('語を含むファイルを消すことと、語を含むバイナリを足すことは止めない（終了コード 0）', async () => {
    await write('binary.bin', Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(FAKE_ASCII_TERM)]));
    git('add', 'binary.bin');
    git('rm', '-q', '--cached', 'old-leak.md');
    const result = scan();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('追加したファイル（日本語の語）と変更したファイル（大文字の語）に当たる（終了コード 1。path・行・語の番号だけを出す）', async () => {
    await write('leak.md', `一行目\n二行目 ${FAKE_JAPANESE_TERM}\n`);
    await write('clean.md', `ふつうの文\r\n${FAKE_ASCII_TERM.toUpperCase()}\r\n`);
    git('add', 'leak.md', 'clean.md');
    const result = scan();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`leak.md:2: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(result.stderr).toContain(`clean.md:2: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(result.stderr).toContain('一般の形（登録の画面、/rest/v1/<x> など）');
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });
});

/** 場面ごとの新しいリポジトリ（index を場面の間で共有しない）。`base` があれば、それを前のコミットにして index に読む。 */
async function freshRepository(name: string, base?: Record<string, string>): Promise<string> {
  const directory = join(workDirectory, name);
  await mkdir(directory, { recursive: true });
  runGit(directory, env, ['init', '-q', '-b', 'main']);
  if (base !== undefined) {
    importCommits(directory, env, join(workDirectory, `${name}.marks`), [{ message: 'base', files: base }]);
    runGit(directory, env, ['read-tree', 'HEAD']);
  }
  return directory;
}

/** ファイルを書いて index に足す（path は `/` 区切り）。 */
async function stage(directory: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(directory, ...path.split('/'));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  runGit(directory, env, ['add', '--', ...Object.keys(files)]);
}

const scanIn = (directory: string) => runNode(SCAN_SCRIPT, ['--staged'], { cwd: directory, env });

describe('secret-terms scan --staged の文字コード', () => {
  it('BOM つき UTF-16LE のファイルの語に当たる（ASCII の語と日本語の語の両方。path と行を出す）', async () => {
    const directory = await freshRepository('utf16le');
    await stage(directory, { 'b-utf16.txt': utf16leWithBom(`x ${FAKE_ASCII_TERM} y\r\n${FAKE_JAPANESE_TERM}\r\n`) });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`b-utf16.txt:1: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(result.stderr).toContain(`b-utf16.txt:2: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('BOM つき UTF-16BE のファイルの語に当たる', async () => {
    const directory = await freshRepository('utf16be');
    await stage(directory, { 'b-utf16be.txt': utf16beWithBom(`ふつうの文\n${FAKE_JAPANESE_TERM}\n`) });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`b-utf16be.txt:2: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('cp932 のファイルの日本語の語に当たる', async () => {
    const directory = await freshRepository('cp932');
    await stage(directory, { 'c-sjis.cmd': Buffer.concat([Buffer.from('rem '), FAKE_JAPANESE_TERM_CP932, Buffer.from('\r\n')]) });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`c-sjis.cmd:1: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('UTF-8 として正しくない（cp932 の）ファイルの、ASCII の語にも当たる', async () => {
    const directory = await freshRepository('cp932-ascii');
    await stage(directory, {
      'c-mixed.cmd': Buffer.concat([Buffer.from('rem '), FAKE_JAPANESE_TERM_CP932, Buffer.from(`\r\necho ${FAKE_ASCII_TERM}\r\n`)]),
    });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`c-mixed.cmd:2: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('語のない UTF-8 のファイルには当てない', async () => {
    const directory = await freshRepository('clean-utf8');
    await stage(directory, { 'clean.md': 'ふつうの文\n' });
    const result = scanIn(directory);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});

describe('secret-terms scan --staged のファイルの path', () => {
  it('追加したファイルの path にだけある語に当たり、語を含む名前を伏せて出す', async () => {
    const directory = await freshRepository('path-only');
    await stage(directory, { [`notes-${FAKE_ASCII_TERM.toLowerCase()}.md`]: 'clean\n' });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`<伏せた名前>: ファイルの path に、伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('語を含む区切りだけを伏せ、ほかの区切りは残す（中身の当たりの表示も伏せた path を使う）', async () => {
    const directory = await freshRepository('path-and-content');
    await stage(directory, { [`docs/zz-${FAKE_ASCII_TERM}/readme.md`]: `${FAKE_JAPANESE_TERM}\n` });
    const result = scanIn(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `docs/<伏せた名前>/readme.md: ファイルの path に、伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`,
    );
    expect(result.stderr).toContain(`docs/<伏せた名前>/readme.md:1: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('消すファイルの path にある語では止めない', async () => {
    const oldPath = `old-${FAKE_ASCII_TERM.toLowerCase()}.md`;
    const directory = await freshRepository('path-delete', { [oldPath]: 'clean\n' });
    runGit(directory, env, ['rm', '-q', '--cached', oldPath]);
    const result = scanIn(directory);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});
