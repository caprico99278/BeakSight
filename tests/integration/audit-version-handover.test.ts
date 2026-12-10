// SWAP-2 束 D1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 5・7 章）: 一時の場所に作った 2 つの版（本物の組み立ての出力と版の置き場）の
// 本物のワーカーと、本物のジョブの管理で、ログインなしの点検を画面の区切りで引き継ぐ。127.0.0.1 のサーバだけ。
// - 同じジョブの行・同じ Run で続く、新旧の process が重ならない、画面の読み直し 0、間隔の最小（版の境も）、読み取りでない要求・違反 0、Chromium の残り 0、
//   `executions`・`buildId`・`executionIndex` が版どおり、入れ替えなしの Run と意味が同じ（既知の違いを除く）。P=1 と P=2。
// - 印のない版・digest の違い・操作画面の版の違いでは入れ替わらない。READY の前に倒れる候補から戻る。STOP・操作画面の終了では続けない。
// - ワーカーの Chromium は、ふつうはテストの既定の headless shell、CLI の回（`BEAKSIGHT_TEST_DEFAULT_CHROMIUM=cli`）は CLI の起動の設定。
import type { ChildProcess } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load-config.js';
import { MIN_PROFILE_REVISION, SITE_PROFILE_SCHEMA_VERSION } from '../../src/control/contracts.js';
import { createAuditJobManager, type AuditJobManager, type AuditWorkerVersions } from '../../src/control/job/audit-job-manager.js';
import { readJob, type AuditJobView } from '../../src/control/job/job-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile } from '../../src/control/store/profile-store.js';
import { RUN_ARTIFACT_FILE_NAMES } from '../../src/core/artifact-layout.js';
import { BUILDS_DIRECTORY_NAME, claimBuild, markBuildInUse, readCurrentBuild, readSwapDigest } from '../../src/core/build-versions.js';
import type { RunSummary } from '../../src/core/contracts.js';
import { publishBuild } from '../../tools/build/version-store.js';
import { isJobEnded, waitForJob, type JobViewSource } from '../helpers/job-test-support.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { waitUntilExited, type ProcessIdentity } from '../helpers/process-tree.js';
import { cliTargetConfig, readJson, readRunAudit } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf, type RunMeaning } from '../helpers/run-meaning.js';
import { useSharedTemporaryBuild } from '../helpers/shared-temporary-build.js';
import type { TemporaryBuild } from '../helpers/temporary-build.js';
import { TEST_DEFAULT_CHROMIUM_AUDIT_WORKER_ENTRY_SOURCE, installTestAuditWorkerEntry } from '../helpers/test-audit-worker-entry.js';
import { CLI_CHROMIUM_SELECTION, TEST_DEFAULT_CHROMIUM_ENVIRONMENT_VARIABLE } from '../helpers/test-run-environment.js';
import { createRecordingFork, hideJobBrowser, processTreeOf } from '../helpers/worker-fork-support.js';

const SUITE_TIMEOUT_MS = 300_000;
const WAIT_OPTIONS = Object.freeze({ limitMs: 240_000, pollMs: 100 });
const PROCESS_EXIT_LIMIT_MS = 15_000;
/** 画面の移りの最小の間隔（ms）。 */
const INTERVAL_MS = 500;
/** 起動の案内のファイル（画面の移りに数えない）。 */
const SITE_FILE_PATHS: ReadonlySet<string> = new Set(['/robots.txt', '/sitemap.xml']);
/**
 * 画面の数。引き継ぎは「この実行で 1 画面以上を確定し、待ち行列に画面が残る」区切りでだけ受ける（設計書 7 章）。P=2 では、実行の最初の確定の前に
 * 最大 3 画面（先頭と、確定を待つ窓 W=2 の分）を取りうるので、入れ替えありの Run の 2 回の引き継ぎ（3 + 3 画面）の後に、なお 1 画面を残す数にする。
 */
const PAGE_COUNT = 7;
const START_PATH = '/index.html';
/** 一時の版の並列度を渡す環境変数（版の写しだけを書き換えて読ませる。製品に口は作らない）。 */
const PARALLELISM_VARIABLE = 'BEAKSIGHT_TEST_VERSION_HANDOVER_LANES';
const RUN_LANES_SOURCE = /export const PRODUCTION_RUN_LANES = Object\.freeze\(\{[^}]*\}\);/u;
const DIGEST = 'd'.repeat(64);
const OTHER_DIGEST = 'e'.repeat(64);

type Candidate = NonNullable<ReturnType<AuditWorkerVersions['readCandidate']>>;
interface WorkerMessage { readonly type: string }
interface WorkerRecord {
  readonly buildId: string;
  child: ChildProcess | null;
  readonly forkedAtMs: number;
  readonly aliveBefore: number;
  readonly sent: string[];
  readonly received: { readonly type: string; readonly atMs: number }[];
  exitedAtMs: number | null;
  tree: Promise<readonly ProcessIdentity[]> | null;
}
interface RequestRecord { readonly method: string; readonly path: string; readonly document: boolean; readonly atMs: number }

let site: LoopbackHttpServer;
let requests: RequestRecord[] = [];
let shared: TemporaryBuild;
let buildsRoot: string;
let workDirectory: string;
let database: ControlDatabase;
let manager: AuditJobManager | undefined;
let workers: WorkerRecord[] = [];
/** 版ごとの、`builds/current.json` を読んだ値（その版を今の版にした直後）と、ワーカーの入口。 */
const versions = new Map<string, { readonly candidate: Candidate; readonly entry: string }>();
let candidate: Candidate | null = null;
/** ワーカーのメッセージの受け手（場面ごと）。 */
let onMessage: (worker: WorkerRecord, type: string) => void = () => undefined;

const pagePath = (index: number): string => (index === 0 ? START_PATH : `/page-${String(index)}.html`);
/** 画面（番号ごとに作りが違う。開く表示のボタン、ダイアログ、読み取りでない通信を 1 つ持つ）。 */
const pageHtml = (index: number): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>画面 ${String(index)}</title>
<link rel="icon" href="data:,"></head><body><main><h1>画面 ${String(index)}</h1>
<nav><ul>${Array.from({ length: PAGE_COUNT }, (_unused, other) => `<li><a href="${pagePath(other)}">画面 ${String(other)} へ</a></li>`).join('')}</ul></nav>
${'<section><h2>項目</h2><p>本文</p></section>'.repeat(index)}
<button type="button" id="more" aria-expanded="false" aria-controls="panel">詳しく</button><div id="panel" hidden>詳しい説明</div>
<button type="button" id="help" aria-haspopup="dialog">説明を開く</button><dialog id="dialog"><p>説明</p><button type="button" id="close">閉じる</button></dialog>
</main><script>
document.getElementById('more').addEventListener('click', (event) => { const panel = document.getElementById('panel'); panel.hidden = !panel.hidden; event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden)); });
document.getElementById('help').addEventListener('click', () => document.getElementById('dialog').showModal());
document.getElementById('close').addEventListener('click', () => document.getElementById('dialog').close());
fetch('/log', { method: 'POST', body: 'x' }).catch(() => undefined);
</script></body></html>`;

/** 版を 1 つ作る（今のソースの組み立ての写しに、版ごとの目印と、並列度の差し替えを足す）。 */
const publish = async (name: string, options: { readonly swappable: boolean; readonly digest?: string; readonly entrySource?: string }): Promise<void> => {
  const buildsDirectory = join(buildsRoot, BUILDS_DIRECTORY_NAME);
  const buildId = await publishBuild({
    buildsDirectory,
    packageJsonPath: join(shared.rootDirectory, 'package.json'),
    swapDigest: () => options.digest ?? DIGEST,
    swappable: options.swappable,
    produce: (dist) => {
      cpSync(shared.distDirectory, dist, { recursive: true });
      const lanesPath = join(dist, 'core', 'run-lane-governor.js');
      const source = readFileSync(lanesPath, 'utf8');
      expect(source).toMatch(RUN_LANES_SOURCE);
      writeFileSync(lanesPath, source.replace(RUN_LANES_SOURCE, () => `export const PRODUCTION_RUN_LANES = Object.freeze({ parallelism: Number(process.env.${PARALLELISM_VARIABLE}) });`));
      writeFileSync(join(dist, 'version-mark.txt'), name);
    },
  });
  markBuildInUse(buildsDirectory, buildId);
  const current = readCurrentBuild(buildsDirectory);
  const directory = join(buildsDirectory, buildId);
  expect(current?.buildId).toBe(buildId);
  if (current !== null) {
    const cli = process.env[TEST_DEFAULT_CHROMIUM_ENVIRONMENT_VARIABLE] === CLI_CHROMIUM_SELECTION;
    const entry = installTestAuditWorkerEntry(
      { rootDirectory: directory, distDirectory: join(directory, 'dist'), remove: async () => undefined },
      options.entrySource ?? (cli ? undefined : TEST_DEFAULT_CHROMIUM_AUDIT_WORKER_ENTRY_SOURCE),
    );
    versions.set(name, { candidate: { ...current, digest: readSwapDigest(directory) }, entry });
  }
};
const versionOf = (name: string): { readonly candidate: Candidate; readonly entry: string } => {
  const version = versions.get(name);
  if (version === undefined) {
    throw new Error(`no version ${name}`);
  }
  return version;
};
const idOf = (name: string): string => versionOf(name).candidate.buildId;

const newManager = (localUiDigest = DIGEST): AuditJobManager => {
  const first = versionOf('first');
  candidate = first.candidate;
  manager = createAuditJobManager({
    database,
    repositoryRoot: workDirectory,
    workerPath: first.entry,
    resolveContext: async (path) => ({ targetConfig: await loadConfig(join(workDirectory, path)) }),
    forkWorker: (modulePath, args, options) => {
      const record: WorkerRecord = {
        buildId: [...versions.values()].find(({ entry }) => entry === modulePath)?.candidate.buildId ?? '',
        child: null, forkedAtMs: Date.now(), aliveBefore: workers.filter((other) => other.exitedAtMs === null).length, sent: [], received: [], exitedAtMs: null, tree: null,
      };
      workers.push(record);
      return createRecordingFork({
        onChild: (child) => {
          record.child = child;
          child.on('exit', () => { record.exitedAtMs = Date.now(); });
        },
        onSent: (message) => record.sent.push((message as WorkerMessage).type),
        onReceived: (message) => {
          const { type } = message as WorkerMessage;
          record.received.push({ type, atMs: Date.now() });
          if (type === 'PROGRESS') {
            record.tree ??= processTreeOf(record.child?.pid ?? 0);
          }
          onMessage(record, type);
        },
      })(modulePath, args, options);
    },
    workerVersions: {
      initial: { buildId: first.candidate.buildId, digest: first.candidate.digest },
      localUiDigest,
      readCandidate: () => candidate,
      claimWorkerPath: (buildId) => {
        const claimed = claimBuild(join(buildsRoot, BUILDS_DIRECTORY_NAME), buildId);
        return claimed === null ? null : [...versions.values()].find(({ candidate: { buildId: id } }) => id === buildId)?.entry ?? null;
      },
    },
  });
  return manager;
};

/** 場面ごとのプロファイル（公開の監査か、連鎖を始められる、ログインのないテスト用のサイト）とターゲット JSON。並べて読むのは公開の監査だけ（`pageWorkParallelismOf`）。 */
const prepareProfile = async (name: string, chain = false): Promise<string> => {
  const targetConfigPath = `local/targets/${name}.json`;
  const outputDirectory = join(workDirectory, `${name}-output`);
  await writeFile(join(workDirectory, targetConfigPath), JSON.stringify(cliTargetConfig('version-handover', site.origin, START_PATH, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS }, audit: { screenshots: false, performance: false }, output: { directory: outputDirectory },
  })), 'utf8');
  const context = { targetConfig: await loadConfig(join(workDirectory, targetConfigPath)) };
  const created = createProfile(database, {
    schemaVersion: SITE_PROFILE_SCHEMA_VERSION, profileId: name, revision: MIN_PROFILE_REVISION, targetConfigPath, auth: 'NONE',
    ...(chain
      ? { environment: 'TEST', mode: 'TEST_APPROVED_WRITE', approvedTestOrigins: [site.origin], environmentEvidenceRef: 'evidence/example/isolation-check-1' }
      : { environment: 'PUBLIC', mode: 'PUBLIC_PASSIVE', approvedTestOrigins: [], environmentEvidenceRef: null }),
  }, { resolveContext: () => context });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  hideJobBrowser(database, name);
  return outputDirectory;
};

const jobs: JobViewSource = { getAuditJob: (jobId) => readJob(database, jobId) };
const start = async (jobManager: AuditJobManager, name: string, chain = false): Promise<string> => {
  const request = { profileId: name, expectedRevision: MIN_PROFILE_REVISION, startNew: true };
  const result = await (chain ? jobManager.startStageChain(request) : jobManager.startAuditJob(request));
  if (!result.ok) {
    throw new Error(`the job did not start: ${JSON.stringify(result)}`);
  }
  return result.job.jobId;
};

interface ObservedRun {
  readonly job: AuditJobView;
  readonly run: RunSummary;
  readonly meaning: RunMeaning;
  readonly executionOfPath: ReadonlyMap<string, number>;
  readonly documents: ReadonlyMap<string, number>;
  readonly requests: readonly RequestRecord[];
  readonly workers: readonly WorkerRecord[];
}

const documentsOf = (records: readonly RequestRecord[]): ReadonlyMap<string, number> =>
  new Map([...Map.groupBy(records.filter(({ document }) => document), ({ path }) => path)].map(([path, group]) => [path, group.length]));

/** 終わったジョブの Run を読み、どの Run にも共通の守りを確かめる。 */
const observe = async (job: AuditJobView, outputDirectory: string): Promise<ObservedRun> => {
  const directory = join(outputDirectory, job.runDirectory ?? '');
  const run = await readJson(join(directory, RUN_ARTIFACT_FILE_NAMES.run)) as RunSummary;
  const audit = await readRunAudit(directory);
  for (const worker of workers) {
    expect(await waitUntilExited(await (worker.tree ?? []), PROCESS_EXIT_LIMIT_MS)).toEqual([]);
  }
  expect(workers.filter(({ tree }) => tree !== null).length).toBeGreaterThan(0);
  expect(workers.map(({ aliveBefore }) => aliveBefore)).toEqual(workers.map(() => 0));
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  expect(run.safety.invariantViolationCount).toBe(0);
  return {
    job, run,
    meaning: runMeaningOf({ result: { run, findings: audit.findings }, pages: audit.pages }),
    executionOfPath: new Map(audit.pages.map((page) => [new URL(page.pageUrl).pathname, page.executionIndex ?? -1])),
    documents: documentsOf(requests), requests, workers,
  };
};

/** 点検を最後まで行う（`script` は、ワーカーのメッセージごとの場面の動き）。 */
const runToEnd = async (name: string, parallelism: number, script: typeof onMessage = () => undefined, localUiDigest = DIGEST): Promise<ObservedRun> => {
  process.env[PARALLELISM_VARIABLE] = String(parallelism);
  const outputDirectory = await prepareProfile(name);
  const jobManager = newManager(localUiDigest);
  onMessage = script;
  const jobId = await start(jobManager, name);
  const job = await waitForJob(jobs, jobId, isJobEnded, WAIT_OPTIONS);
  expect(job).toMatchObject({ state: 'FINISHED', endKind: 'RAN', failureReason: null });
  expect(jobManager.listAuditJobs().filter(({ profileId }) => profileId === name)).toHaveLength(1);
  return observe(job, outputDirectory);
};

/**
 * 画面の移り（前の画面の最後の文書の要求から、次の画面の最初の文書の要求まで）の間隔（ms。並列度 1 の Run）。P03: 起動の robots.txt・sitemap.xml は
 * 画面でなく、間隔の起点を残さない読み込み（`SITE_FILE`）なので数えない。
 */
const screenGapsOf = (records: readonly RequestRecord[]): readonly number[] => {
  const documents = records.filter(({ document, path }) => document && !SITE_FILE_PATHS.has(path));
  return documents.slice(1).flatMap(({ path, atMs }, index) => {
    const previous = documents[index];
    return previous === undefined || previous.path === path ? [] : [atMs - previous.atMs];
  });
};
/** 版の境の間隔（ms。前のワーカーの終わりから、次のワーカーの最初の文書の要求まで）。 */
const versionGapsOf = ({ workers: run, requests: records }: ObservedRun): readonly number[] => run.slice(1).flatMap((worker, index) => {
  const ended = run[index]?.exitedAtMs ?? 0;
  const first = records.find(({ document, atMs }) => document && atMs >= worker.forkedAtMs);
  return first === undefined || worker.received.length === 0 ? [] : [first.atMs - ended];
});
/** 画面を読んだ実行でない実行が、その画面を読み込んだもの（どの画面も 1 回は読み込んだ後の、Run の終わりの確かめ直しを除く）。 */
const otherExecutionLoadsOf = ({ workers: run, requests: records, executionOfPath }: ObservedRun): readonly string[] => {
  const executions = run.filter(({ received }) => received.length > 0);
  const documents = records.filter(({ document, path }) => document && executionOfPath.has(path));
  const allLoadedAtMs = Math.max(...[...executionOfPath.keys()].map((path) => documents.find((record) => record.path === path)?.atMs ?? Number.POSITIVE_INFINITY));
  return documents.flatMap(({ path, atMs }) => {
    const index = executions.findLastIndex(({ forkedAtMs }) => forkedAtMs <= atMs);
    return executionOfPath.get(path) === index || (index === executions.length - 1 && atMs > allLoadedAtMs) ? [] : [`${path} by the execution ${String(index)}`];
  });
};
/** 多重集合として、`left` の全部が `right` にあるか。 */
const missingFrom = (left: readonly string[], right: readonly string[]): readonly string[] => {
  const rest = [...right];
  return left.filter((item) => {
    const index = rest.indexOf(item);
    if (index >= 0) {
      rest.splice(index, 1);
    }
    return index < 0;
  });
};
/**
 * 入れ替えなし（`plain`）とあり（`swapped`）の Run の違い。既知の違い（保存に残らない「Run で 1 回」の覚えの証拠が増える。設計書 7 章）は、増える側だけを除く:
 * ページを外して比べる指摘と、窓を開くボタンの確かめの項目。
 */
const differencesOf = (plain: RunMeaning, swapped: RunMeaning): readonly string[] => [
  ...compareRunMeanings(plain, { ...swapped, shiftingFindings: plain.shiftingFindings, dialogFocusItems: plain.dialogFocusItems }).differences,
  ...missingFrom(plain.shiftingFindings, swapped.shiftingFindings),
  ...missingFrom(plain.dialogFocusItems, swapped.dialogFocusItems),
];
/** 報告の数字（合否の条件にしない）: ワーカーごとの、段の時刻の差（ms）。 */
const timesOf = ({ workers: run }: ObservedRun): string => JSON.stringify(run.map(({ forkedAtMs, exitedAtMs, received }) => {
  const at = (type: string): number | null => received.find((message) => message.type === type)?.atMs ?? null;
  return { ready: at('READY'), started: at('RUN_STARTED'), progress: at('PROGRESS'), finalizing: at('RUN_FINALIZING'), finished: at('FINISHED'), exited: exitedAtMs, forked: forkedAtMs };
}).map((times) => Object.fromEntries(Object.entries(times).map(([key, value]) => [key, value === null ? null : value - (run[0]?.forkedAtMs ?? 0)]))));

describe('the handover of an audit to another build version (SWAP-2 D1)', () => {
  beforeAll(async () => {
    site = await startLoopbackHttpServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://site.invalid').pathname;
      requests.push({ method: request.method ?? '', path, document: request.headers['sec-fetch-dest'] === 'document', atMs: Date.now() });
      const index = Array.from({ length: PAGE_COUNT }, (_unused, page) => pagePath(page)).indexOf(path);
      response.statusCode = index < 0 ? 404 : 200;
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(index < 0 ? '' : pageHtml(index));
    });
    shared = await useSharedTemporaryBuild();
    buildsRoot = await mkdtemp(join(dirname(shared.rootDirectory), 'beaksight-version-handover-'));
    await publish('first', { swappable: false });
    await publish('second', { swappable: true });
    await publish('broken', { swappable: true, entrySource: 'process.exit(1);\n' });
    await publish('other-digest', { swappable: true, digest: OTHER_DIGEST });
    await publish('unmarked', { swappable: false });
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-version-handover-'));
    await mkdir(join(workDirectory, 'local', 'targets'), { recursive: true });
    database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  }, SUITE_TIMEOUT_MS);

  afterEach(async () => {
    await manager?.close();
    manager = undefined;
    const left = workers.filter(({ exitedAtMs }) => exitedAtMs === null);
    left.forEach(({ child }) => child?.kill());
    workers = [];
    requests = [];
    onMessage = () => undefined;
    delete process.env[PARALLELISM_VARIABLE];
    expect(left).toEqual([]);
  }, SUITE_TIMEOUT_MS);

  afterAll(async () => {
    if (database !== undefined) {
      closeControlDatabase(database);
    }
    await shared?.remove();
    await site?.close();
    for (const directory of [workDirectory, buildsRoot].filter((path) => path !== undefined)) {
      await rm(directory, { recursive: true, force: true });
    }
  }, SUITE_TIMEOUT_MS);

  it.each([1, 2])('continues the same job and Run on the new version, with the meaning of the Run that was not swapped (P=%i)', async (parallelism) => {
    // 入れ替えなし: 印のない版・digest の違う版（P=2 は操作画面の版の違い）が現れても、最後まで動いていた版。
    const plain = await runToEnd(`plain-${String(parallelism)}`, parallelism, (worker, type) => {
      if (parallelism === 2) {
        candidate = versionOf('second').candidate;
      } else if (type === 'PROGRESS') {
        candidate = versionOf(worker.received.length % 2 === 0 ? 'unmarked' : 'other-digest').candidate;
      }
    }, parallelism === 2 ? OTHER_DIGEST : DIGEST);
    expect(plain.workers.map(({ buildId, sent }) => [buildId, sent])).toEqual([[idOf('first'), ['START']]]);
    expect(plain.run.runStatus, JSON.stringify(plain.run.incompleteReasons)).toBe('COMPLETE');
    await manager?.close();
    workers = [];
    requests = [];

    // 入れ替えあり: 1 回目は新しい版へ。2 回目は READY の前に倒れる版から、動いていた版へ戻る。
    const swapped = await runToEnd(`swapped-${String(parallelism)}`, parallelism, (worker, type) => {
      if (type === 'RUN_STARTED') {
        candidate = versionOf(worker.buildId === idOf('first') ? 'second' : 'broken').candidate;
      }
    });
    const builds = [idOf('first'), idOf('second'), idOf('broken'), idOf('second')];
    expect(swapped.workers.map(({ buildId }) => buildId)).toEqual(builds);
    expect(swapped.workers.map(({ sent }) => sent)).toEqual([['START', 'HANDOVER'], ['START', 'HANDOVER'], [], ['START']]);
    expect(swapped.run.runStatus, JSON.stringify(swapped.run.incompleteReasons)).toBe('COMPLETE');
    expect(swapped.run.executions.map(({ buildId, endReason }) => [buildId, endReason])).toEqual([
      [builds[0], 'STOPPED_BY_SIGNAL'], [builds[1], 'STOPPED_BY_SIGNAL'], [builds[3], 'COMPLETED'],
    ]);
    expect([...new Set(swapped.executionOfPath.values())].sort()).toEqual([0, 1, 2]);
    expect(swapped.executionOfPath.size).toBe(PAGE_COUNT);
    // 画面の読み直し 0: 画面は、その画面を読んだ実行だけが読む（Run の終わりの指摘の確かめ直しを除く）。並列度 1 では、画面ごとの文書の読み込みの回数も入れ替えなしと
    // 同じ（並列度 2 では、ボタンの確かめを使い回せるかが、隣の画面の進みで変わる。DEF-325）。
    expect(otherExecutionLoadsOf(swapped)).toEqual([]);
    if (parallelism === 1) {
      expect([...swapped.documents].sort()).toEqual([...plain.documents].sort());
    }
    for (const gap of [...versionGapsOf(swapped), ...(parallelism === 1 ? [...screenGapsOf(plain.requests), ...screenGapsOf(swapped.requests)] : [])]) {
      expect(gap).toBeGreaterThanOrEqual(INTERVAL_MS);
    }
    expect(versionGapsOf(swapped)).toHaveLength(2);
    // 並列度 2 では、2 つの画面の読み込みが混ざる（並列度 1 では、画面の移りはいつも最小の間隔以上）。
    for (const run of [plain, swapped]) {
      expect(screenGapsOf(run.requests).some((gap) => gap < INTERVAL_MS)).toBe(parallelism === 2);
    }
    console.info(`SWAP-2 D1 P=${String(parallelism)} version gaps ${JSON.stringify(versionGapsOf(swapped))} times ${timesOf(swapped)}`);
    console.info(`SWAP-2 D1 P=${String(parallelism)} more ${JSON.stringify(missingFrom(swapped.meaning.dialogFocusItems, plain.meaning.dialogFocusItems))}`);
    expect(differencesOf(plain.meaning, swapped.meaning)).toEqual([]);
  });

  it('continues the audit stage of a chained run without a login, and goes on to the next stage', async () => {
    process.env[PARALLELISM_VARIABLE] = '1';
    await prepareProfile('chain', true);
    const jobManager = newManager();
    onMessage = (_worker, type) => {
      if (type === 'RUN_STARTED') {
        candidate = versionOf('second').candidate;
      }
    };
    const jobId = await start(jobManager, 'chain', true);
    await waitForJob(jobs, jobId, isJobEnded, WAIT_OPTIONS);
    expect(readJob(database, jobId)).toMatchObject({ state: 'FINISHED', jobKind: 'AUDIT', resultRunStatus: 'COMPLETE' });
    await expect.poll(() => workers.map(({ buildId, sent }) => [buildId, sent.slice(0, 2)]), { timeout: PROCESS_EXIT_LIMIT_MS }).toEqual([
      [idOf('first'), ['START', 'HANDOVER']], [idOf('second'), ['START', 'NEXT_STAGE']],
    ]);
    expect(workers[1]?.aliveBefore).toBe(0);
    const chain = jobManager.getStageChainOfJob(jobId);
    expect(chain?.stages.map(({ state }) => state).slice(0, 2)).toEqual(['DONE', 'RUNNING']);
    const next = chain?.stages[1]?.jobId ?? '';
    expect(jobManager.stopAuditJob(next).ok).toBe(true);
    await waitForJob(jobs, next, isJobEnded, WAIT_OPTIONS);
    for (const worker of workers) {
      expect(await waitUntilExited(await (worker.tree ?? []), PROCESS_EXIT_LIMIT_MS)).toEqual([]);
    }
    expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  });

  it.each(['a stop request right after HANDOVER', 'the end of the local UI right after the handover was taken'])('keeps the saved Run and does not continue after %s', async (name) => {
    process.env[PARALLELISM_VARIABLE] = '1';
    const stop = name.startsWith('a stop');
    const profile = stop ? 'stopped' : 'closed';
    const outputDirectory = await prepareProfile(profile);
    const jobManager = newManager();
    let jobId = '';
    let ended: Promise<unknown> = Promise.resolve();
    onMessage = (worker, type) => {
      if (type === 'RUN_STARTED') {
        candidate = versionOf('second').candidate;
      } else if (stop && worker.sent.includes('HANDOVER') && !worker.sent.includes('STOP')) {
        jobManager.stopAuditJob(jobId);
      } else if (!stop && type === 'FINISHED') {
        ended = new Promise((resolvePromise) => { setImmediate(resolvePromise); }).then(() => jobManager.shutdownAuditJobs());
      }
    };
    jobId = await start(jobManager, profile);
    const job = await waitForJob(jobs, jobId, isJobEnded, WAIT_OPTIONS);
    await ended;
    expect(job).toMatchObject({ state: 'FINISHED', endKind: 'RAN', resultRunStatus: 'PARTIAL', failureReason: null });
    const { run } = await observe(job, outputDirectory);
    expect(workers.map(({ buildId }) => buildId)).toEqual([idOf('first')]);
    expect(workers[0]?.sent).toContain('HANDOVER');
    expect(run.incompleteReasons.map(({ code }) => code)).toContain('RUN_INTERRUPTED');
  });
});
