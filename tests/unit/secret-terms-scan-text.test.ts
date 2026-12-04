// ST-1: Git に載せない語の検査の共通の部品（`tools/secret-terms/scan.mjs`）の `--text`（標準入力の文字列）と、一覧の読み方。
// 架空の一覧（BOM・CRLF・注釈の行・空の行・前後の空白を含む）で確かめる。当たったときの出力に語そのものを出さないこと。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  containsFakeTerm,
  createWorkDirectory,
  FAKE_ASCII_TERM,
  FAKE_ASCII_TERM_LINE,
  FAKE_COMMENT_ONLY_TERM,
  FAKE_JAPANESE_TERM,
  FAKE_JAPANESE_TERM_CP932,
  FAKE_JAPANESE_TERM_LINE,
  isolatedEnvironment,
  removeWorkDirectory,
  runNode,
  SCAN_SCRIPT,
  utf16leWithBom,
  writeFakeList,
  writeListBytes,
} from '../helpers/secret-terms-scan.js';

let workDirectory = '';
let listPath = '';

beforeAll(async () => {
  workDirectory = await createWorkDirectory('text');
  listPath = await writeFakeList(workDirectory);
  await writeFile(join(workDirectory, 'empty-gitconfig'), '', 'utf8');
});

afterAll(async () => {
  await removeWorkDirectory(workDirectory);
});

const scanText = (input: string | Buffer, list = listPath) =>
  runNode(SCAN_SCRIPT, ['--text', 'doc/example.md'], {
    cwd: workDirectory,
    env: isolatedEnvironment(list, join(workDirectory, 'empty-gitconfig')),
    input,
  });

describe('secret-terms scan --text', () => {
  it('大文字と小文字を区別せずに、部分一致で当たる（終了コード 1、path・行・語の番号を出す）', () => {
    const result = scanText(`一行目\r\nprefix-${FAKE_ASCII_TERM.toUpperCase()}-suffix\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`doc/example.md:2: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(result.stderr).toContain('一般の形（登録の画面、/rest/v1/<x> など）');
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('日本語の語に当たり、同じ行の 2 つの語の番号を並べる', () => {
    const result = scanText(`前${FAKE_JAPANESE_TERM}後 ${FAKE_ASCII_TERM.toLowerCase()}\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`doc/example.md:1: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目・${FAKE_JAPANESE_TERM_LINE} 行目の語`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('当たらなければ終了コード 0 で何も出さない（注釈の行の語・空の行は語にしない）', () => {
    const result = scanText(`ふつうの文\n${FAKE_COMMENT_ONLY_TERM}\n\n   \n`);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('一覧がないときは、1 行の注意を出して通す', () => {
    const result = scanText(`${FAKE_ASCII_TERM}\n`, join(workDirectory, 'no-such-list.txt'));
    expect(result.status).toBe(0);
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).toContain('一覧');
  });

  it('使い方が違うときは終了コード 2', () => {
    const result = runNode(SCAN_SCRIPT, ['--unknown'], { cwd: workDirectory, env: process.env });
    expect(result.status).toBe(2);
  });
});

describe('secret-terms scan --text の文字コードと、全角と半角', () => {
  it('BOM つき UTF-16LE のバイト列の語に当たる（行の番号は UTF-16 の文字の行）', () => {
    const result = scanText(utf16leWithBom(`ふつうの文\r\nx ${FAKE_ASCII_TERM} y\r\n`));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`doc/example.md:2: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('cp932 のバイト列の日本語の語に当たる', () => {
    const result = scanText(Buffer.concat([Buffer.from('rem '), FAKE_JAPANESE_TERM_CP932, Buffer.from('\r\n')]));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`doc/example.md:1: 伏せる語の一覧の ${FAKE_JAPANESE_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('調べる文字列の全角の英字の語に当たる', () => {
    const fullWidth = 'ｚｚｆｏｒｂｉｄｄｅｎｚｚ';
    const result = scanText(`前 ${fullWidth} 後\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`doc/example.md:1: 伏せる語の一覧の ${FAKE_ASCII_TERM_LINE} 行目の語が含まれています`);
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });

  it('一覧の側の語が全角の英字でも、半角の語に当たる', async () => {
    const fullWidthList = await writeListBytes(workDirectory, 'full-width-list.txt', Buffer.from('ＺｚＦｏｒｂｉｄｄｅｎＺｚ\n', 'utf8'));
    const result = scanText(`x ${FAKE_ASCII_TERM.toLowerCase()} y\n`, fullWidthList);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('doc/example.md:1: 伏せる語の一覧の 1 行目の語が含まれています');
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  });
});

describe('secret-terms scan の、読めたが使えない一覧（一覧がないときと区別して、通さない）', () => {
  const expectUnusable = (result: ReturnType<typeof scanText>) => {
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('使えません');
    expect(containsFakeTerm(result.stdout + result.stderr)).toBe(false);
  };

  it('BOM つき UTF-16LE の一覧は使えない一覧として 2 を返す', async () => {
    const list = await writeListBytes(workDirectory, 'utf16-list.txt', utf16leWithBom(`${FAKE_ASCII_TERM.toLowerCase()}\r\n${FAKE_JAPANESE_TERM}\r\n`));
    expectUnusable(scanText(`x ${FAKE_ASCII_TERM.toLowerCase()} y\n`, list));
  });

  it('UTF-8 として正しくない（cp932 の）一覧は 2 を返す', async () => {
    const list = await writeListBytes(workDirectory, 'cp932-list.txt', Buffer.concat([FAKE_JAPANESE_TERM_CP932, Buffer.from('\r\n')]));
    expectUnusable(scanText('ふつうの文\n', list));
  });

  it('語に制御文字（NUL）がある一覧は 2 を返す', async () => {
    const list = await writeListBytes(workDirectory, 'nul-list.txt', Buffer.from(`${FAKE_ASCII_TERM}\0\n`, 'utf8'));
    expectUnusable(scanText('ふつうの文\n', list));
  });

  it('語が 1 つもない一覧（注釈の行と空の行だけ）は 2 を返す', async () => {
    const list = await writeListBytes(workDirectory, 'empty-terms-list.txt', Buffer.from('# 注釈だけ\r\n\r\n   \r\n', 'utf8'));
    expectUnusable(scanText('ふつうの文\n', list));
  });

  it('一覧の path がフォルダで読めないとき（ない、以外の読み取りの失敗）は 2 を返す', () => {
    expectUnusable(scanText('ふつうの文\n', workDirectory));
  });
});
