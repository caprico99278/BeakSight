// U17a（Task 14〜17 の設計書 第7章、6.1.8、実装計画 Task 17 の Step 1・2）: fixture のサイトを 127.0.0.1 で起動し、それを対象にした設定を
// 一時ディレクトリに書いて、一時的なビルドの CLI で `run` を実行する。終了コード、出力先、書き出したファイル、標準出力の要約、
// プロセスが決まった時間の中で終わることを確かめる。
// 実行時間を抑えるため、ページ数の少ない fixture を使い、幅の走査（`stressWidths`）は行わない。
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../fixtures/server.js';
import { EXIT_CODES } from '../../src/core/exit-codes.js';
import {
  CHECKPOINT_ARTIFACT_DIRECTORY,
  CHECKPOINT_ARTIFACT_FILE_NAMES,
  RUN_ARTIFACT_FILE_NAMES,
  artifactFilePath,
  bundleFileName,
  checkpointArtifactRelativePath,
  isBundleFileName,
} from '../../src/core/artifact-layout.js';
import type { Finding, PageAuditResult, RunSummary } from '../../src/core/contracts.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { RUN_STATUS_CATALOG, SEVERITY_CATALOG } from '../../src/presentation/catalog.js';
import { formatCount, formatTimes } from '../../src/presentation/format.js';
import type { RunCheckpoint } from '../../src/orchestration/run-checkpoint.js';
import { CLI_TEXT, HTML_REPORT_TEXT, RUN_SUMMARY_TEXT, cliCountText, resumingRunText } from '../../src/presentation/messages.js';
import {
  expectFinishedInTime,
  onlyRunDirectory,
  runCliProcess,
  startCliProcess,
  STACK_TRACE_LINE,
  type CliProcessResult,
} from '../helpers/cli-process.js';
import { readRunAudit } from '../helpers/run-harness.js';
import { useSharedTemporaryBuild } from '../helpers/shared-temporary-build.js';
import type { TemporaryBuild } from '../helpers/temporary-build.js';

const SUITE_TIMEOUT_MS = 300_000;
const JAPANESE_CHARACTER = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

let server: FixtureServer;
let build: TemporaryBuild;
let workDirectory: string;

beforeAll(async () => {
  server = await startFixtureServer();
  build = await useSharedTemporaryBuild();
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-cli-integration-'));
}, SUITE_TIMEOUT_MS);

afterAll(async () => {
  await build?.remove();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
});

/** 一時的なビルドの CLI を、作業のディレクトリ `workDirectory` で、別のプロセスとして起動する（`runCliProcess`）。 */
const runCli = (...arguments_: string[]): Promise<CliProcessResult> => runCliProcess(build, workDirectory, arguments_);

/**
 * 設定のファイルを書く。`extra` は、最上位のセクションを置き換える。
 * ページの読み込みの最小の間隔は 0 にする（対象はループバックの fixture のサーバ。サイトへの負荷の制御の設計書 4.2）。
 * `extra` で `crawl` を置き換える場合は、`minNavigationIntervalMs: 0` も書く。
 */
async function writeTargetConfig(name: string, startPath: string, extra: Record<string, unknown>): Promise<string> {
  const path = join(workDirectory, name);
  await writeFile(
    path,
    JSON.stringify({
      target: { id: `cli-${name.replace(/\.json$/u, '')}` },
      site: { startUrl: `${server.origin}${startPath}`, allowedOrigins: [server.origin] },
      crawl: { minNavigationIntervalMs: 0 },
      viewports: { stressWidths: [] },
      ...extra,
    }),
    'utf8',
  );
  return path;
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8')) as unknown;

/** 標準出力の、進み具合の行（ページの監査が 1 つ終わるたびに 1 行）。 */
const progressLinesOf = (stdout: string): readonly string[] => stdout.split('\n').filter((line) => line.startsWith(`${CLI_TEXT.progress.heading}: `));

/** Run のディレクトリの `checkpoint/` に、`state.json`（保存の状態は FINISHED）だけがある。 */
async function expectOnlyFinishedState(runDirectory: string): Promise<void> {
  const checkpointDirectory = artifactFilePath(runDirectory, CHECKPOINT_ARTIFACT_DIRECTORY);
  expect(await readdir(checkpointDirectory)).toEqual([CHECKPOINT_ARTIFACT_FILE_NAMES.state]);
  const state = (await readJson(artifactFilePath(runDirectory, checkpointArtifactRelativePath('state')))) as { readonly state: string };
  expect(state.state).toBe('FINISHED');
}

describe('CLI run: a COMPLETE Run with site ERROR Findings (Task 17 Step 1)', () => {
  let result: CliProcessResult;
  let outputDirectory: string;
  let runDirectory: string;
  let run: RunSummary;
  let findings: readonly Finding[];

  beforeAll(async () => {
    const config = await writeTargetConfig('complete.json', '/js-error.html', { output: { directory: 'configured-output' } });
    outputDirectory = join(workDirectory, 'overridden-output');
    result = await runCli('run', '--config', config, '--output', outputDirectory, '--headless');
    runDirectory = await onlyRunDirectory(outputDirectory);
    run = (await readJson(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run))) as RunSummary;
    // REC-2: audit.json は目録なので、Run のすべての Finding は、目録と page.json から読む（`readRunAudit`）。
    findings = (await readRunAudit(runDirectory)).findings;
  }, SUITE_TIMEOUT_MS);

  it('exits with 0 for COMPLETE even though the site has ERROR Findings', () => {
    expect(run.runStatus).toBe('COMPLETE');
    expect(findings.some((finding) => finding.severity === 'ERROR')).toBe(true);
    expect(result.status, result.stderr).toBe(EXIT_CODES.COMPLETE);
  });

  it('finishes the process within the limit, without a stack trace', () => {
    expectFinishedInTime(result);
    expect(result.stderr).not.toMatch(STACK_TRACE_LINE);
  });

  it('writes into the --output directory instead of the configured one', async () => {
    expect(run.effectiveConfig.output.directory).toBe(outputDirectory);
    await expect(readdir(join(workDirectory, 'configured-output'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes run.json, audit.json, report.html, the bundle and every page.json, and they match their schemas', async () => {
    await expect(validateArtifact('run', run)).resolves.toEqual({ ok: true });
    await expect(validateArtifact('audit', await readJson(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.audit)))).resolves.toEqual({ ok: true });
    const pages = ((await readJson(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.audit))) as { readonly pages: readonly string[] }).pages;
    expect(pages.length).toBeGreaterThan(0);
    for (const path of pages) {
      await expect(validateArtifact('page', await readJson(join(runDirectory, path)))).resolves.toEqual({ ok: true });
    }
    const html = await readFile(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.report), 'utf8');
    expect(html).toContain('<html lang="ja">');
    expect(html).toContain(HTML_REPORT_TEXT.title);
    // BN1: バンドルの名前は、最後の実行の終わりの時刻（UTC）を含み、Run のディレクトリに1つだけある（バンドルのファイル名の設計書 2.1、2.2）。
    const bundleName = bundleFileName(run.executions[run.executions.length - 1]?.finishedAt ?? '');
    expect((await readdir(runDirectory)).filter(isBundleFileName)).toEqual([bundleName]);
    expect(result.stdout).toContain(artifactFilePath(runDirectory, bundleName));
    const bundle = unzipSync(new Uint8Array(await readFile(join(runDirectory, bundleName))));
    const manifest = JSON.parse(new TextDecoder().decode(bundle['manifest.json'])) as { readonly runId: string; readonly runStatus: string };
    expect(manifest).toMatchObject({ runId: run.runId, runStatus: run.runStatus });
    expect(Object.keys(bundle)).toContain('run.json');
    expect(new TextDecoder().decode(bundle['run.json'])).toBe(await readFile(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run), 'utf8'));
  });

  // R5a（中断した Run の再開の設計書 4.7.1）: 最後まで終えた Run の `checkpoint/` には、`state.json`（FINISHED）だけが残る。ページの保存、
  // `state.prev.json`、ロックは残らない。
  it('leaves only state.json (FINISHED) in checkpoint/, without the page checkpoints, state.prev.json and the lock', async () => {
    await expectOnlyFinishedState(runDirectory);
  });

  it('prints the Run Status, the output directory and the counts from the view model in Japanese', () => {
    expect(result.stdout).toMatch(JAPANESE_CHARACTER);
    expect(result.stdout).toContain(RUN_STATUS_CATALOG.COMPLETE.label);
    expect(result.stdout).toContain(runDirectory);
    expect(result.stdout).toContain(CLI_TEXT.run.outputDirectory);
    expect(result.stdout).toContain(`${RUN_SUMMARY_TEXT.coverage.audited} ${formatCount(run.auditedPageCount)}`);
    const errorCount = findings.filter((finding) => finding.severity === 'ERROR').length;
    expect(result.stdout).toContain(`${SEVERITY_CATALOG.ERROR.label} ${formatCount(errorCount)}`);
    expect(result.stdout).not.toContain(RUN_SUMMARY_TEXT.reasonsHeading);
  });

  // L7（サイトへの負荷の制御の設計書 4.8）: 実行中に、ページの監査が1つ終わるたびに、進み具合の1行を標準出力に示す。
  it('prints one progress line for every audited page during the Run, after the start lines and before the result', () => {
    const lines = result.stdout.split('\n');
    const progressLines = lines.filter((line) => line.startsWith(`${CLI_TEXT.progress.heading}: `));
    const finishedPages = run.auditedPageCount + run.partialPageCount + run.failedPageCount;
    expect(finishedPages).toBeGreaterThan(0);
    expect(progressLines).toHaveLength(finishedPages);
    progressLines.forEach((line, index) => {
      expect(line).toContain(`${CLI_TEXT.progress.pagesFinished} ${formatCount(index + 1)}（`);
    });
    // 最後のページの後には、ページの読み込みも発見もないので、最後の行の値は、run.json の値と同じになる。
    const first = progressLines[0] ?? '';
    const last = progressLines.at(-1) ?? '';
    expect(last).toContain(`${RUN_SUMMARY_TEXT.coverage.discovered} ${formatCount(run.discoveredPageCount)}`);
    expect(last).toContain(`${CLI_TEXT.run.navigationCount} ${formatTimes(run.load.navigationCount)}`);
    expect(lines.indexOf(CLI_TEXT.run.started)).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf(CLI_TEXT.run.started)).toBeLessThan(lines.indexOf(first));
    expect(lines.indexOf(last)).toBeLessThan(lines.indexOf(CLI_TEXT.run.resultHeading));
  });
});

// E-13（中断した Run の再開の設計書 4.7、4.7.1）: ビルドした CLI で、1 ページ目の進み具合の行を見てから止めの合図（1 回目の Ctrl+C と同じ）を送り、
// 同じ設定と出力先でもう一度動かす。合図を受けた CLI は今のページを終えて止まり、再開できる保存を残す。次の起動は、同じ Run のディレクトリで続きから
// 監査し、止める前に終えたページを読み直さない。
describe('CLI run: interrupted, then resumed in the same output directory', () => {
  let interrupted: CliProcessResult;
  let resumed: CliProcessResult;
  let outputDirectory: string;
  let runDirectory: string;
  let interruptedRun: RunSummary;
  let interruptedState: RunCheckpoint;
  let finishedPaths: readonly string[];
  let pathsRequestedOnResume: readonly string[];

  beforeAll(async () => {
    const config = await writeTargetConfig('resume.json', '/crawl/index.html', {});
    outputDirectory = join(workDirectory, 'resume-output');
    const arguments_ = ['run', '--config', config, '--output', outputDirectory, '--headless'];
    const running = startCliProcess(build, workDirectory, arguments_);
    await running.stdoutMatching((stdout) => progressLinesOf(stdout).length >= 1);
    running.interrupt();
    interrupted = await running.result;
    runDirectory = await onlyRunDirectory(outputDirectory);
    interruptedRun = (await readJson(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run))) as RunSummary;
    interruptedState = (await readJson(artifactFilePath(runDirectory, checkpointArtifactRelativePath('state')))) as RunCheckpoint;
    finishedPaths = (await readRunAudit(runDirectory)).pages.filter(({ status }) => status !== 'SKIPPED').map(({ pageUrl }) => new URL(pageUrl).pathname);
    server.resetRequestObservations();
    resumed = await runCli(...arguments_);
    pathsRequestedOnResume = server.getRequestObservations().map(({ pathname }) => pathname);
  }, SUITE_TIMEOUT_MS);

  it('stops after the page in progress with a PARTIAL Run and a resumable checkpoint', () => {
    expectFinishedInTime(interrupted);
    expect(interrupted.stderr).toContain(CLI_TEXT.interrupt.stopRequested);
    expect([interrupted.status, interruptedRun.runStatus, interruptedState.state]).toEqual([EXIT_CODES.PARTIAL, 'PARTIAL', 'STOPPED']);
    expect(finishedPaths.length).toBeGreaterThan(0);
    expect(interruptedState.completedPageIds).toHaveLength(finishedPaths.length);
  });

  it('resumes the same Run in the same directory, without requesting the finished pages again', async () => {
    expectFinishedInTime(resumed);
    expect(resumed.stdout).toContain(resumingRunText(interruptedRun.runId, cliCountText(CLI_TEXT.progress.pagesFinished, formatCount(finishedPaths.length))));
    expect(await onlyRunDirectory(outputDirectory)).toBe(runDirectory);
    const run = (await readJson(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run))) as RunSummary;
    expect(run.runId).toBe(interruptedRun.runId);
    expect(run.executions).toHaveLength(2);
    expect((await readRunAudit(runDirectory)).pages.filter(({ status }) => status === 'SKIPPED')).toEqual([]);
    expect(pathsRequestedOnResume.filter((path) => finishedPaths.includes(path))).toEqual([]);
    await expectOnlyFinishedState(runDirectory);
  });
});

// SLIM-GROUP: 前の「PARTIAL の Run（ページの上限）」の describe は外した。終了コードの表は `tests/unit/cli.test.ts`、ページの上限の PARTIAL は
// `auditor-gates.test.ts` の GATE-A09、ページの上限の Run を再開しない（保存の状態が FINISHED）は単体の Run Coordinator と保存。
