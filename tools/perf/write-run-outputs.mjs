/**
 * Q51a（DEF-427）: Run の終わりの書き出しを、決まった入力で流して、時間と出力のハッシュを出す道具（Node の標準だけ。Gate ではない）。
 * 使い方: `node tools/perf/write-run-outputs.mjs <リポジトリの根か、組み立てた版の dist> <入力の JSONL> <出力のディレクトリ> [writeRun の回数]`
 * - 入力の JSONL: 1 行目は、ページの一覧を空にした確定した Run（`{ ...result, pages: [] }`）、2 行目からは、ページの結果（伏せ字の前）を 1 行に 1 つ。
 * - リポジトリの根を渡せば `src/` の部品を型の除去でそのまま読み、組み立てた版の `dist`（`builds/<buildId>/dist`）を渡せば、その `.js` を読む（前の版と今の版を
 *   渡せば、同じ入力で前と後を比べられる）。
 * - ページは、本番と同じく置き場所（`createRunPageStore`）に入れて渡す。Q51b: 版が伏せ字の表の材料（`recordedRequestUrlRedactionMaterialOf`）を持てば、Run
 *   Coordinator と同じく、ページを入れるときに材料を注記に作る（入れるのにかかった時間は `storeMs`。止めた後の処理の外）。
 * - `writeRun` だけを指定の回数（既定は 1）流して、それぞれの時間（ミリ秒）を出し、最後に `writeAuditRunOutputs`（writeRun・表示用モデル・HTML・バンドル）を
 *   1 回流して、出力のディレクトリの全部のファイルの sha256 を出す。最後の行は、測った値と、プロセスの RSS の最大（`maxRSS`。worker を含む）の JSON。
 * - Q51b: `writeAuditRunOutputs` の段ごとの時間（`stagesMs`。測りの記録の口の `RUN_FINISH` の行の段ごと）も出す。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const [rootText, inputPath, outputText, repeatText = '1'] = process.argv.slice(2);
if (rootText === undefined || inputPath === undefined || outputText === undefined) {
  throw new Error('usage: node tools/perf/write-run-outputs.mjs <repository root> <input JSONL> <output directory> [writeRun repeats]');
}
const root = resolve(rootText);
const output = resolve(outputText);
const built = existsSync(join(root, 'report', 'artifact-writer.js'));
const moduleUrl = (path) => pathToFileURL(join(root, built ? `${path}.js` : `src/${path}.ts`)).href;
if (!built) {
  await import(pathToFileURL(join(root, 'tools/build/resolve-ts-sources.mjs')).href);
}
const { ArtifactWriter } = await import(moduleUrl('report/artifact-writer'));
const { writeAuditRunOutputs } = await import(moduleUrl('orchestration/audit-run'));
const { createRunPageStore } = await import(moduleUrl('core/run-page-store'));
const { recordedRequestUrlRedactionMaterialOf } = await import(moduleUrl('safety/redact'));

const lines = readFileSync(inputPath, 'utf8').split('\n').filter((line) => line.length > 0);
const runPart = JSON.parse(lines[0]);
const store = createRunPageStore(recordedRequestUrlRedactionMaterialOf === undefined ? {} : { annotate: recordedRequestUrlRedactionMaterialOf });
const storeStarted = performance.now();
for (const line of lines.slice(1)) {
  await store.add(JSON.parse(line), null);
}
const storeMs = Math.round(performance.now() - storeStarted);
const result = { ...runPart, pages: store };

const listFiles = async (directory) => {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
};

const writeRunMs = [];
for (let round = 0; round < Number(repeatText); round += 1) {
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const started = performance.now();
  await new ArtifactWriter().writeRun(result, { outputDirectory: output });
  writeRunMs.push(Math.round(performance.now() - started));
}
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const started = performance.now();
// Q51b: 段ごとの時間（測りの記録の口の `RUN_FINISH` の行の `part` ごと）。
const stagesMs = {};
const stageLog = {
  enabled: true,
  measure: async (_point, scope, work) => {
    const stageStarted = performance.now();
    try {
      return await work();
    } finally {
      stagesMs[scope().part] = Math.round(performance.now() - stageStarted);
    }
  },
  record: () => undefined,
  flush: async () => undefined,
};
await writeAuditRunOutputs(result, output, undefined, undefined, undefined, undefined, stageLog);
const outputsMs = Math.round(performance.now() - started);
for (const path of await listFiles(output)) {
  const hash = createHash('sha256').update(await readFile(path)).digest('hex');
  console.log(`${hash}  ${relative(output, path).replaceAll('\\', '/')}`);
}
console.log(JSON.stringify({ pages: store.length, storeMs, writeRunMs, outputsMs, stagesMs, maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024) }));
