#!/usr/bin/env node
// Git に載せない語（伏せる語の一覧）の検査の共通の部品。3 つの検査（Git の pre-commit・pre-push と、Claude Code の書く前のフック）が使う。
// Node の標準だけを使う（依存を足さない）。
//
// 一覧: 既定は `<リポジトリ>/local/secret-terms.txt`（`local/` は Git の外）。作業用の写し（`git worktree add`）でそこにないときは、
//   本体の作業ツリーの `local/secret-terms.txt` を使う。環境変数 `BEAKSIGHT_SECRET_TERMS_FILE` で変えられる。
//   1 行に 1 語。`#` で始まる行と空の行は飛ばす。前後の空白は取る。ただの部分一致（正規表現ではない）。
//   大文字と小文字、全角と半角（NFKC で揃える）は区別しない。
//   UTF-8（BOM があってもよい）、改行は CRLF か LF。
//   一覧がないときは、何も止めずに標準エラーに 1 行の注意を出して通す（クラウドやほかの PC の clone には一覧がないため）。
//   一覧が読めたが使えないとき（UTF-16、UTF-8 として正しくない、語に制御文字がある、語が 1 つもない、読み取りの失敗）は、
//   「ない」と同じには扱わず、調べられないとして止める（終了コード 2）。
//
// 調べるもの: ファイルの中身（UTF-8、BOM つきの UTF-16、UTF-8 として正しくないときは cp932 と UTF-8 の両方で読む）と、ファイルの path。
//   push では、送るコミットのメッセージも調べる。BOM がなく NUL を含むファイルは、バイナリとして中身を調べない。
// 当たったときは、ファイルの path・行の番号・当たった語の番号（一覧の何行目か）だけを出す。語そのものは出さない（端末やログに残さないため）。
//   path の区切り（`/` の間）に語があれば、その区切りを `<伏せた名前>` に置き換えて出す。
//
// 使い方（当たれば終了コード 1、当たらなければ 0。Git の失敗や使えない一覧などで調べられなければ 2）:
//   node tools/secret-terms/scan.mjs --staged                 コミットする中身（index の、追加・変更されたファイルの中身と path）を調べる
//   node tools/secret-terms/scan.mjs --push <local> <remote>  push で送るコミット（<remote>..<local>）で変わったファイルの中身と path、コミットのメッセージを調べる
//   node tools/secret-terms/scan.mjs --text <path>            標準入力のバイト列を調べる（<path> は表示だけに使う）

import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 一覧の場所を変える環境変数の名前。 */
export const SECRET_TERMS_FILE_ENV = 'BEAKSIGHT_SECRET_TERMS_FILE';

/** このファイルのあるリポジトリの root（`tools/secret-terms/` の 2 つ上）。 */
export const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 出力の頭に付ける名前。 */
const LABEL = 'secret-terms';

/** バイナリとみなす目安（Git と同じく、先頭のこのバイト数の中に NUL があればバイナリ）。 */
const BINARY_SNIFF_BYTES = 8000;

/** Git の出力を受ける上限。 */
const GIT_MAX_BUFFER = 1024 * 1024 * 1024;

/** 中身を調べない Git の mode（submodule）。 */
const GITLINK_MODE = '160000';

/** 語を含む path の区切りの代わりに出す名前。 */
const MASKED_SEGMENT = '<伏せた名前>';

/** 区切りを伏せても語が残る（語が `/` をまたぐ）path の代わりに出す名前。 */
const MASKED_PATH = '<伏せた path>';

/** 語に入っていてはいけない制御文字（UTF-16 の一覧の NUL など）。 */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/** リポジトリの中の、一覧の置き場（`local/` は Git の外）。 */
function listPathIn(root) {
  return resolve(root, 'local', 'secret-terms.txt');
}

/** 本体の作業ツリー（作業用の写しのときは、写しを作った元）の root。Git から求められなければ null。 */
function mainWorktreeRoot() {
  const result = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: REPOSITORY_ROOT, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) return null;
  return dirname(resolve(REPOSITORY_ROOT, result.stdout.trim()));
}

/**
 * 一覧の path。3 つの検査（pre-commit・pre-push・Claude Code のフック）が同じ決まりを使う。
 * 1. 環境変数があれば、それ。
 * 2. このリポジトリの `local/secret-terms.txt`。
 * 3. 2 がなく、このリポジトリが作業用の写し（`git worktree add`）のときは、本体の作業ツリーの `local/secret-terms.txt`（あれば）。
 * どれもなければ 2 を返す（読む側が「ない」として注意を出して通す）。
 */
export function secretTermsFilePath(env = process.env) {
  const fromEnv = env[SECRET_TERMS_FILE_ENV];
  if (typeof fromEnv === 'string' && fromEnv !== '') return resolve(fromEnv);
  const own = listPathIn(REPOSITORY_ROOT);
  if (existsSync(own)) return own;
  const mainRoot = mainWorktreeRoot();
  if (mainRoot === null) return own;
  const main = listPathIn(mainRoot);
  return main !== own && existsSync(main) ? main : own;
}

/** 照合のために揃えた形（全角と半角・大文字と小文字を区別しない）。 */
function matchKey(text) {
  return text.normalize('NFKC').toLowerCase();
}

function hasUtf16Bom(bytes) {
  return bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

/**
 * 一覧を読む。
 * - `missing`: 一覧がない（ENOENT・ENOTDIR）。
 * - `unusable`: 読めたが使えない、または読み取りに失敗した。`reason` には語や一覧の中身を入れない。
 * - `ok`: 使える語が 1 つ以上ある。
 * @returns {{ status: 'missing', path: string }
 *   | { status: 'unusable', path: string, reason: string }
 *   | { status: 'ok', path: string, terms: { number: number, key: string }[] }}
 */
export function loadSecretTerms(path = secretTermsFilePath()) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error)) throw error;
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { status: 'missing', path };
    return { status: 'unusable', path, reason: `読み取りに失敗しました（${error.code}）` };
  }
  if (hasUtf16Bom(bytes)) return { status: 'unusable', path, reason: 'UTF-16 で書かれています。UTF-8 で書き直してください' };
  if (!isUtf8(bytes)) return { status: 'unusable', path, reason: 'UTF-8 として読めません。UTF-8 で書き直してください' };
  const terms = [];
  const controlLines = [];
  stripBom(bytes.toString('utf8'))
    .split(/\r?\n/)
    .forEach((line, index) => {
      const term = line.trim();
      if (term === '' || term.startsWith('#')) return;
      if (CONTROL_CHARACTER.test(term)) {
        controlLines.push(index + 1);
        return;
      }
      terms.push({ number: index + 1, key: matchKey(term) });
    });
  if (controlLines.length > 0) {
    return { status: 'unusable', path, reason: `${termNumbersText(controlLines)}に制御文字があります` };
  }
  if (terms.length === 0) return { status: 'unusable', path, reason: '語が 1 つもありません' };
  return { status: 'ok', path, terms };
}

/** 一覧がないときの 1 行の注意。 */
export function missingListNotice(path) {
  return `${LABEL}: 伏せる語の一覧（${path}）がないため、調べずに通します。`;
}

/** 一覧が使えないときの 1 行の知らせ。 */
export function unusableListNotice(path, reason) {
  return `${LABEL}: 伏せる語の一覧（${path}）が使えません（${reason}）。一覧を直すまで、調べられないので止めます。`;
}

/** 文字列（1 行）に含まれる語の番号（一覧の行の番号）。 */
export function matchingTermNumbers(text, terms) {
  const key = matchKey(text);
  return terms.filter((term) => key.includes(term.key)).map((term) => term.number);
}

/**
 * 文字列の中の当たりを探す。
 * @returns {{ line: number, termNumbers: number[] }[]} 行（1 から）ごとの、当たった語の番号（一覧の行の番号）
 */
export function findSecretTermHits(text, terms) {
  const hits = [];
  stripBom(text)
    .split('\n')
    .forEach((line, index) => {
      const termNumbers = matchingTermNumbers(line, terms);
      if (termNumbers.length > 0) hits.push({ line: index + 1, termNumbers });
    });
  return hits;
}

/** 同じ中身を別の読み方で読んだ文字列の当たりを、行ごとにまとめる（語の番号は小さい順、重ねない）。 */
function findHitsInReadings(readings, terms) {
  const byLine = new Map();
  for (const reading of readings) {
    for (const hit of findSecretTermHits(reading, terms)) {
      const numbers = byLine.get(hit.line) ?? new Set();
      for (const number of hit.termNumbers) numbers.add(number);
      byLine.set(hit.line, numbers);
    }
  }
  return [...byLine.entries()]
    .sort(([a], [b]) => a - b)
    .map(([line, numbers]) => ({ line, termNumbers: [...numbers].sort((a, b) => a - b) }));
}

/**
 * 中身のバイト列を、調べる文字列に読む。
 * BOM つきの UTF-16 は UTF-16 として読む。UTF-8 として正しければ UTF-8。
 * 正しくなければ、cp932（Windows PowerShell 5.1 の `Set-Content` の既定）と、UTF-8（読めない所は置き換え）の両方で読む。
 * cp932 の 2 バイトの字の 2 バイト目は 0x0A にならないので、どちらで読んでも行の番号は同じになる。
 */
function readingsOf(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return [new TextDecoder('utf-16le').decode(bytes)];
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return [new TextDecoder('utf-16be').decode(bytes)];
  if (isUtf8(bytes)) return [bytes.toString('utf8')];
  return [new TextDecoder('shift_jis').decode(bytes), new TextDecoder('utf-8').decode(bytes)];
}

function termNumbersText(numbers) {
  return numbers.map((number) => `${number} 行目`).join('・');
}

/** 当たりの 1 件の表示（語そのものは出さない）。 */
export function formatHit(displayPath, hit) {
  return `${LABEL}: ${displayPath}:${hit.line}: 伏せる語の一覧の ${termNumbersText(hit.termNumbers)}の語が含まれています`;
}

/** path の当たりの表示（`displayPath` は伏せた path）。 */
function formatPathHit(displayPath, termNumbers) {
  return `${LABEL}: ${displayPath}: ファイルの path に、伏せる語の一覧の ${termNumbersText(termNumbers)}の語が含まれています`;
}

/** 語を含む path の区切りを伏せる（`/` 区切りの path）。区切りを伏せても語が残れば、path 全体を伏せる。 */
export function maskPath(path, terms) {
  const masked = path
    .split('/')
    .map((segment) => (matchingTermNumbers(segment, terms).length > 0 ? MASKED_SEGMENT : segment))
    .join('/');
  return matchingTermNumbers(masked, terms).length > 0 ? MASKED_PATH : masked;
}

/** 当たったときの締めの案内。 */
export const FIX_GUIDANCE =
  'Git に載せない語です。一般の形（登録の画面、/rest/v1/<x> など）で書き直してください（語の中身は local/secret-terms.txt で確かめます）。';

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isBinary(buffer) {
  return buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

class GitError extends Error {}

function git(args, input) {
  const result = spawnSync('git', args, {
    input,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
  if (result.error) throw new GitError(`git ${args[0]} を起動できませんでした: ${result.error.message}`);
  if (result.status !== 0) {
    throw new GitError(`git ${args[0]} が失敗しました（終了コード ${result.status}）: ${result.stderr.toString('utf8').trim()}`);
  }
  return result.stdout;
}

function gitSucceeds(args) {
  const result = spawnSync('git', args, { windowsHide: true, stdio: 'ignore' });
  return !result.error && result.status === 0;
}

/**
 * `--raw -z --no-abbrev` の出力から、追加・変更されたファイルの blob を取り出す。
 * 生の項目（`:` で始まる。頭の改行は除く）の次の区切りが path。それ以外の区切り（`git log --format=%H` の commit の id）は、続く項目の commit として扱う。
 * @returns {{ blob: string, path: string, commit: string | null }[]}
 */
function parseRawEntries(output) {
  const tokens = output.toString('utf8').split('\0');
  const entries = [];
  let commit = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = (tokens[index] ?? '').replace(/^\n+/, '');
    if (token === '') continue;
    if (token.startsWith(':')) {
      const path = tokens[index + 1] ?? '';
      index += 1;
      const [, newMode, , newBlob, status] = token.slice(1).split(' ');
      if (newMode === GITLINK_MODE || newBlob === undefined || /^0+$/.test(newBlob) || (status ?? '').startsWith('D')) continue;
      entries.push({ blob: newBlob, path, commit });
    } else {
      commit = token.trim();
    }
  }
  return entries;
}

/** blob の中身をまとめて読む（`git cat-file --batch` の 1 回）。 */
function readBlobs(blobs) {
  const unique = [...new Set(blobs)];
  const contents = new Map();
  if (unique.length === 0) return contents;
  const output = git(['cat-file', '--batch'], `${unique.join('\n')}\n`);
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(0x0a, offset);
    if (headerEnd < 0) break;
    const header = output.subarray(offset, headerEnd).toString('utf8');
    offset = headerEnd + 1;
    const [sha, type, sizeText] = header.split(' ');
    if (type === 'missing' || sizeText === undefined || sha === undefined) continue;
    const size = Number(sizeText);
    contents.set(sha, output.subarray(offset, offset + size));
    offset += size + 1;
  }
  return contents;
}

/** blob の一覧（ファイルの path と中身）を調べ、当たりの表示を返す。 */
function scanEntries(entries, terms) {
  const contents = readBlobs(entries.map((entry) => entry.blob));
  const lines = [];
  const seen = new Set();
  for (const entry of entries) {
    const key = `${entry.blob}\0${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const maskedPath = maskPath(entry.path, terms);
    const displayPath = entry.commit === null ? maskedPath : `${maskedPath}（コミット ${entry.commit.slice(0, 12)}）`;
    const pathTermNumbers = matchingTermNumbers(entry.path, terms);
    if (pathTermNumbers.length > 0) lines.push(formatPathHit(displayPath, pathTermNumbers));
    const content = contents.get(entry.blob);
    if (content === undefined || (!hasUtf16Bom(content) && isBinary(content))) continue;
    for (const hit of findHitsInReadings(readingsOf(content), terms)) {
      lines.push(formatHit(displayPath, hit));
    }
  }
  return lines;
}

/** a. コミットする中身を調べる。 */
function scanStaged(terms) {
  const output = git(['diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', '--diff-filter=ACMRT']);
  return scanEntries(parseRawEntries(output), terms);
}

/**
 * push で送るコミットの範囲（`git log` に渡す引数）。
 * リモートの sha が全部 0（新しいブランチ）か、リモートのコミットが手元にない（取り込んでいない）ときは、ローカルからたどれる全部。
 */
function pushRange(localSha, remoteSha) {
  if (/^0+$/.test(remoteSha) || !gitSucceeds(['cat-file', '-e', `${remoteSha}^{commit}`])) return [localSha];
  return [localSha, '--not', remoteSha];
}

/** 送るコミットのメッセージを調べる。 */
function scanCommitMessages(range, terms) {
  const output = git(['log', '--no-color', '-z', '--format=%H%n%B', ...range]);
  const lines = [];
  for (const record of output.toString('utf8').split('\0')) {
    const text = record.replace(/^\n+/, '');
    if (text === '') continue;
    const newline = text.indexOf('\n');
    const commit = newline < 0 ? text : text.slice(0, newline);
    const message = newline < 0 ? '' : text.slice(newline + 1);
    for (const hit of findSecretTermHits(message, terms)) {
      lines.push(formatHit(`コミット ${commit.slice(0, 12)} のメッセージ`, hit));
    }
  }
  return lines;
}

/** b. push で送るコミットを調べる（`git log` の 1 回で送るコミットごとに変わったファイルを、もう 1 回でメッセージを得る）。 */
function scanPush(localSha, remoteSha, terms) {
  if (/^0+$/.test(localSha)) return [];
  const range = pushRange(localSha, remoteSha);
  const output = git(['log', '--no-color', '--format=%H', '--raw', '-z', '--no-abbrev', '--root', '-m', '--no-renames', '--diff-filter=ACMRT', ...range]);
  return [...scanEntries(parseRawEntries(output), terms), ...scanCommitMessages(range, terms)];
}

/** c. バイト列を調べる（中身と同じ読み方）。 */
function scanBytes(bytes, displayPath, terms) {
  return findHitsInReadings(readingsOf(bytes), terms).map((hit) => formatHit(displayPath, hit));
}

function usage() {
  return `${LABEL}: 使い方: --staged | --push <local> <remote> | --text <path>`;
}

/** 入口。終了コードを返す。 */
export function main(argv, { stdinBytes = () => readFileSync(0), stderr = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const [mode, ...rest] = argv;
  if (mode !== '--staged' && mode !== '--push' && mode !== '--text') {
    stderr(usage());
    return 2;
  }
  if ((mode === '--push' && rest.length !== 2) || (mode === '--text' && rest.length !== 1)) {
    stderr(usage());
    return 2;
  }
  const list = loadSecretTerms();
  if (list.status === 'missing') {
    stderr(missingListNotice(list.path));
    return 0;
  }
  if (list.status === 'unusable') {
    stderr(unusableListNotice(list.path, list.reason));
    return 2;
  }
  let lines;
  try {
    if (mode === '--staged') lines = scanStaged(list.terms);
    else if (mode === '--push') lines = scanPush(rest[0], rest[1], list.terms);
    else lines = scanBytes(stdinBytes(), rest[0], list.terms);
  } catch (error) {
    if (error instanceof GitError) {
      stderr(`${LABEL}: 調べられませんでした。${error.message}`);
      return 2;
    }
    throw error;
  }
  if (lines.length === 0) return 0;
  for (const line of lines) stderr(line);
  stderr(`${LABEL}: ${FIX_GUIDANCE}`);
  return 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
