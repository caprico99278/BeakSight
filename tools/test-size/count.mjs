/**
 * E-12: テストの大きさを数える道具（Node の標準だけ。Gate ではない。数を出すだけ）。束の報告に、テストの行の増減を 1 行で入れるために使う。
 * 使い方: `node tools/test-size/count.mjs [<版>...] [--report <Vitest の JSON の報告>...]`
 * - 版を渡さなければ作業ツリー（Git の追跡するファイルと、無視しない未追跡のファイル。消したファイルは除く）を数える。版を渡せば、その版の中身を `git cat-file` で読む
 *   （作業ツリーを戻さない）。2 つ以上の版を渡すと、最初の版から最後の版への増減も出す。
 * - テスト: `*.test.ts` のファイルの数と行の数。src: `src/` と `apps/local-ui/src/` の `.ts`・`.tsx` の行の数。行は改行の数（`wc -l` と同じ）。
 * - 遅い組: その版の `tests/suites.ts` の `SLOW_TEST_FILES` の数。`--report` を渡すと、報告（`vitest run --reporter=json --outputFile=<path>`）にある
 *   遅い組のファイルの時間（`endTime - startTime`）の和を、最後の版の遅い組で出す。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..', '..');
const SUITES_PATH = 'tests/suites.ts';
const isTestFile = (path) => path.endsWith('.test.ts');
const isSourceFile = (path) => /^(?:src|apps\/local-ui\/src)\/.*\.tsx?$/u.test(path);
const NEWLINE = 0x0a;

const git = (args, input) => execFileSync('git', args, { cwd: REPOSITORY_ROOT, input, maxBuffer: 1024 * 1024 * 1024 });
const linesOf = (bytes) => bytes.reduce((count, byte) => count + (byte === NEWLINE ? 1 : 0), 0);
const format = (value) => value.toLocaleString('en-US');
const signed = (value) => `${value >= 0 ? '+' : ''}${format(value)}`;

/** 版（`null` は作業ツリー。消したファイルを除く）のパスの一覧。 */
const pathsOf = (revision) => String(revision === null
  ? git(['ls-files', '--cached', '--others', '--exclude-standard'])
  : git(['ls-tree', '-r', '--name-only', revision])).split('\n')
  .filter((path) => path.length > 0 && (revision !== null || existsSync(join(REPOSITORY_ROOT, path))));

/** 版のファイルの中身（`git cat-file --batch` の 1 回で読む）。 */
function contentsOf(revision, paths) {
  if (revision === null) {
    return paths.map((path) => readFileSync(join(REPOSITORY_ROOT, path)));
  }
  const output = git(['cat-file', '--batch'], paths.map((path) => `${revision}:${path}`).join('\n') + '\n');
  const contents = [];
  let at = 0;
  for (const path of paths) {
    const headerEnd = output.indexOf(NEWLINE, at);
    const [, type, size] = String(output.subarray(at, headerEnd)).split(' ');
    if (type !== 'blob') {
      throw new Error(`${revision}:${path} is not a blob`);
    }
    contents.push(output.subarray(headerEnd + 1, headerEnd + 1 + Number(size)));
    at = headerEnd + 1 + Number(size) + 1;
  }
  return contents;
}

/** 版の遅い組（`tests/suites.ts` を一時のファイルに写して読む。なければ `null`）。 */
async function slowFilesOf(revision) {
  if (revision === null) {
    return (await import(pathToFileURL(join(REPOSITORY_ROOT, SUITES_PATH)).href)).SLOW_TEST_FILES ?? null;
  }
  const directory = mkdtempSync(join(tmpdir(), 'beaksight-test-size-'));
  try {
    const copy = join(directory, 'suites.ts');
    writeFileSync(copy, git(['show', `${revision}:${SUITES_PATH}`]));
    return (await import(pathToFileURL(copy).href)).SLOW_TEST_FILES ?? null;
  } catch {
    return null;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function measure(revision) {
  const paths = pathsOf(revision);
  const tests = paths.filter(isTestFile);
  const sources = paths.filter(isSourceFile);
  const testLines = contentsOf(revision, tests).reduce((sum, bytes) => sum + linesOf(bytes), 0);
  const sourceLines = contentsOf(revision, sources).reduce((sum, bytes) => sum + linesOf(bytes), 0);
  return { label: revision ?? '作業ツリー', testFiles: tests.length, testLines, sourceLines, slowFiles: await slowFilesOf(revision) };
}

/** 報告にある、遅い組のファイルの時間の和（秒）と、報告にあった遅い組のファイルの数。 */
function slowSecondsOf(reportPaths, slowFiles) {
  const slow = new Set(slowFiles);
  const seen = new Map();
  for (const reportPath of reportPaths) {
    for (const { name, startTime, endTime } of JSON.parse(readFileSync(reportPath, 'utf8')).testResults ?? []) {
      const path = relative(REPOSITORY_ROOT, name).replaceAll('\\', '/');
      if (slow.has(path)) {
        seen.set(path, (seen.get(path) ?? 0) + (endTime - startTime) / 1000);
      }
    }
  }
  return { seconds: [...seen.values()].reduce((sum, value) => sum + value, 0), files: seen.size };
}

const args = process.argv.slice(2);
const reportAt = args.indexOf('--report');
const revisions = reportAt < 0 ? args : args.slice(0, reportAt);
const reports = reportAt < 0 ? [] : args.slice(reportAt + 1);
const measures = [];
for (const revision of revisions.length === 0 ? [null] : revisions) {
  measures.push(await measure(revision));
}
for (const { label, testFiles, testLines, sourceLines, slowFiles } of measures) {
  const slow = slowFiles === null ? '遅い組の一覧なし' : `遅い組 ${format(slowFiles.length)} ファイル`;
  console.log(`${label}: テスト ${format(testFiles)} ファイル・${format(testLines)} 行／src ${format(sourceLines)} 行（比 ${(testLines / sourceLines).toFixed(2)}）／${slow}`);
}
const first = measures[0];
const last = measures.at(-1);
if (measures.length > 1) {
  console.log(`増減（${first.label} → ${last.label}）: テスト ${signed(last.testFiles - first.testFiles)} ファイル・${signed(last.testLines - first.testLines)} 行／src ${signed(last.sourceLines - first.sourceLines)} 行`);
}
if (reports.length > 0 && last.slowFiles !== null) {
  const { seconds, files } = slowSecondsOf(reports, last.slowFiles);
  console.log(`遅い組の時間の和（${last.label} の遅い組。報告にあった ${files}/${last.slowFiles.length} ファイル）: ${seconds.toFixed(1)} 秒`);
}
