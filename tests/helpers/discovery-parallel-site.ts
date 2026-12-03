// PERF-06 の D8（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 8 章）: 操作のさがしの並列の結合と手動の測定が共用する、公開の
// （ログインのない）少ない画面の組と、本物の発見の流れ（`executeDiscoveryRun`。factory・Guard・押す部品）を並列度を指定して 1 回動かす口（テストのファイルではない）。
// - 画面の組: 共通の枠の画面 3 つ（`/d8/p1`〜`/d8/p3`。枠に文字のあるボタンと場面への入口のリンク、本文に「保存」（POST）とボタン）と、網羅の安全の仮のサイト
//   （`coverage-safety-site.ts`）の場面から、押下の移り先の目印（resume）、根の読み込みの自動の POST と別の名前の目印（r4 の anc）、押すと出る区画の中の
//   書き込み（esr）、開き手の移り先の編集の画面（opener）。
// - 並列度は依存の注入（`discoveryParallelism`）だけ。認証の指定はログインのないサイトの形（セッションの切れの path が null）。送信の扱いは本番の既定
//   `PASS_EXCEPT_DELETE`。checkpoint はいつも書く（意味の比べが最後の待ち行列を読む）。
import { existsSync, readFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import { DISCOVERY_ARTIFACT_FILE_NAME, DISCOVERY_CHECKPOINT_RELATIVE_PATH, artifactFilePath } from '../../src/core/artifact-layout.js';
import { AUDIT_SEND_PASS_EXCEPT_DELETE } from '../../src/core/audit-send-policy.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import type { CoverageQueueSnapshot } from '../../src/discovery/coverage-queue.js';
import type { DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import { executeDiscoveryRun, type DiscoveryCheckpointOptions, type DiscoveryRunOutcome } from '../../src/worker/discovery-run.js';
import type { CoverageSafetyArrival } from './coverage-safety-site.js';
import type { DiscoveryMeaningRun } from './discovery-meaning.js';
import { recordingLoadsWithInterval, type RecordedLoad } from './navigation-pacer.js';
import { createTestConfig } from './test-config.js';
import { probeQuietWindowsOf } from './test-waits.js';

/** 巡回の入口。 */
export const DISCOVERY_PARALLEL_START_PATH = '/d8/p1';
/** 読み込みの最小の間隔（ms。ループバックの fixture なので短い値。本番の既定は待たない）。 */
export const DISCOVERY_PARALLEL_INTERVAL_MS = 1_000;
/** 押した後に静まるまで待つ時間（ms。テストの値）。 */
const QUIET_WAIT_MS = 300;
/** checkpoint の続きを確かめる値（テストの値）。 */
const IDENTITY = Object.freeze({ authenticationSha256: 'a'.repeat(64), targetConfigSha256: 'b'.repeat(64) });
/** 押下の目印の書き出し（`submissionProbeMarkerOf` の先頭）。 */
export const DISCOVERY_PARALLEL_MARKER_PATTERN = /bsprobe/u;
/** 共通の枠の画面。 */
const FRAME_PAGES = ['/d8/p1', '/d8/p2', '/d8/p3'] as const;
/** 枠から入る場面の入口（`coverage-safety-site.ts` の場面）。 */
const SCENE_ENTRIES = ['/resume/', '/r4/anc/find', '/esr/page', '/opener/list'] as const;
/**
 * 押下だけが出しうる読み取りでない要求の path（届けば探しただけの操作から送ったことになる）。画面の読み込みのときの自動の書き込み（`/r4/anc/api/hello`・
 * 移り先の画面の自動の保存）はサイト自身の通信なので、ここに入れない（P=1 と同じかで比べる）。
 */
export const DISCOVERY_PARALLEL_PRESS_ONLY_PATHS: readonly RegExp[] = Object.freeze([
  /^\/d8\/api\//u, /^\/esr\/api\//u, /^\/resume\/api\//u, /^\/opener\/api\/items\//u,
]);

const frameDocument = (path: string): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${path}</title>`
  + '<link rel="icon" href="data:,"></head><body><nav id="side">'
  + [...FRAME_PAGES, ...SCENE_ENTRIES].map((link) => `<a href="${link}">${link}</a>`).join(' ')
  + '<button type="button" class="menu">メニュー1</button><button type="button" class="menu">メニュー2</button></nav>'
  + `<main><h1>${path}</h1><label>件名 <input id="title" name="title"></label><button type="button" id="save">保存</button>`
  + '<button type="button" class="body">本文の操作</button></main><script>'
  + 'for (const b of document.querySelectorAll(".menu, .body")) b.addEventListener("click", () => { b.dataset.on = "1"; });'
  + 'document.getElementById("save").addEventListener("click", () => { fetch("/d8/api/items", { method: "POST", headers: { "content-type": "application/json" },'
  + ' body: JSON.stringify({ title: document.getElementById("title").value }) }).catch(() => {}); });</script></body></html>';

/** 網羅の安全の仮のサイトの場面に足す、共通の枠の画面（ほかの path は null）。 */
export const discoveryParallelScenes = (path: string): string | null => ((FRAME_PAGES as readonly string[]).includes(path) ? frameDocument(path) : null);

const publicAuthenticationOf = (origin: string): RunAuthentication => ({
  initialState: { cookies: [], origins: [] },
  approvedTestOrigins: [origin],
  auditExclusions: { excludedPathPrefixes: ['/logout'], auditPathPrefixes: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
  sessionLostPathPrefix: null,
  filterState: filterAuthenticatedState,
});

/** 1 回の発見の指定。 */
export interface DiscoveryParallelRunOptions {
  readonly launch: () => Promise<Browser>;
  readonly origin: string;
  readonly outputDirectory: string;
  readonly parallelism: number;
  readonly jobId: string;
  /** 前の Run の続き（省略は新しい Run）。 */
  readonly resume?: NonNullable<DiscoveryCheckpointOptions['resume']>;
  /** 終えた画面の数がこれに届いたら止める印を立てる（省略は止めない）。 */
  readonly stopAfterPages?: number;
}

/** 1 回の発見の結果。 */
export interface DiscoveryParallelRun {
  readonly outcome: DiscoveryRunOutcome;
  readonly document: DiscoveryDocument;
  readonly documentText: string;
  readonly checkpointText: string;
  readonly meaningRun: DiscoveryMeaningRun;
  readonly elapsedMs: number;
  /** DEF-340: 許可を受けた読み込み（レーン・種類・時刻）。 */
  readonly loads: readonly RecordedLoad[];
}

/** 公開の画面の組で発見を 1 回動かし、成果物と checkpoint を読む。 */
export async function runParallelDiscovery(options: DiscoveryParallelRunOptions): Promise<DiscoveryParallelRun> {
  const config = createTestConfig(options.origin, DISCOVERY_PARALLEL_START_PATH, {
    crawl: { minNavigationIntervalMs: DISCOVERY_PARALLEL_INTERVAL_MS },
    audit: { screenshots: false, sendPolicy: AUDIT_SEND_PASS_EXCEPT_DELETE },
    output: { directory: options.outputDirectory },
  });
  const stop = new AbortController();
  const browsers: Browser[] = [];
  const recorded = recordingLoadsWithInterval(DISCOVERY_PARALLEL_INTERVAL_MS);
  const startedAt = Date.now();
  let outcome: DiscoveryRunOutcome;
  try {
    outcome = await executeDiscoveryRun({
      config, jobId: options.jobId, authentication: publicAuthenticationOf(options.origin),
      launchBrowser: async () => {
        const browser = await options.launch();
        browsers.push(browser);
        return browser;
      },
      clock: () => new Date(), now: () => Date.now(), stopSignal: stop.signal, observationWindows: probeQuietWindowsOf(QUIET_WAIT_MS),
      checkpoint: { identity: IDENTITY, ...(options.resume === undefined ? {} : { resume: options.resume }) },
      discoveryParallelism: options.parallelism, navigationPacer: recorded.pacer,
    }, {
      onRunStarted: () => undefined,
      onSessionLost: () => undefined,
      onProgress: (report) => {
        if (options.stopAfterPages !== undefined && report.pagesFinished >= options.stopAfterPages) stop.abort();
      },
    });
  } finally {
    for (const browser of browsers) await browser.close().catch(() => undefined);
  }
  const elapsedMs = Date.now() - startedAt;
  if (outcome.kind !== 'RAN') throw new Error(`the discovery did not run: ${outcome.kind}`);
  const documentText = readFileSync(artifactFilePath(outcome.runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8');
  const checkpointFile = artifactFilePath(outcome.runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH);
  if (!existsSync(checkpointFile)) throw new Error('the discovery wrote no checkpoint');
  const checkpointText = readFileSync(checkpointFile, 'utf8');
  const document = JSON.parse(documentText) as DiscoveryDocument;
  const checkpoint = JSON.parse(checkpointText) as { readonly coverage: CoverageQueueSnapshot; readonly sharedLayoutDigests?: readonly string[] };
  return {
    outcome, document, documentText, checkpointText, elapsedMs, loads: recorded.loads,
    meaningRun: { document, checkpoint: { coverage: checkpoint.coverage, ...(checkpoint.sharedLayoutDigests === undefined ? {} : { sharedLayoutDigests: checkpoint.sharedLayoutDigests }) } },
  };
}

/** 押下の目印の値が、要求の URL・本文・Referer・Cookie に乗っているか。 */
export const carriesProbeMarker = ({ search, body, referer, cookie }: CoverageSafetyArrival): boolean =>
  [decodeURIComponent(search), body, decodeURIComponent(referer), decodeURIComponent(cookie)].some((text) => DISCOVERY_PARALLEL_MARKER_PATTERN.test(text));

/**
 * BeakSight 自身の文書の読み込み（`Sec-Fetch-Dest: document` の GET で query のないもの。押下の移り先は値を query に載せるので除く。受けた順）の、隣どうしの
 * 間隔（ms）。
 */
export const ownDocumentGapsOf = (arrivals: readonly CoverageSafetyArrival[]): readonly { readonly between: string; readonly gapMs: number }[] => {
  const documents = arrivals.filter(({ method, dest, search }) => method === 'GET' && dest === 'document' && search === '').sort((a, b) => a.at - b.at);
  return documents.slice(1).map((arrival, index) => ({
    between: `${documents[index]?.path ?? ''} -> ${arrival.path}`,
    gapMs: arrival.at - (documents[index]?.at ?? Number.NaN),
  }));
};
