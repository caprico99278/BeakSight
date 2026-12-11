// L2（サイトへの負荷の制御の設計書 4.1、4.4、第7章）: ページの読み込みの間隔と、待ち時間を期限から除くこと。
// - 間隔: BeakSight が始めるすべてのページの読み込み（Passive の Desktop と Mobile、幅の走査の各幅、Interaction の各候補、robots.txt と
//   sitemap.xml）は、Run で1つの `NavigationPacer` の待ちを通り、読み込みの開始の間隔が設定以上になる。
//   fixture のサーバの記録には時刻がないので、読み込みの開始の時刻は pacer の記録（`snapshot().lastNavigationStartedAtMs`）で、
//   読み込みの要求の時刻は、Context の `request` の事象（main frame のナビゲーション）を受けた時刻で記録する。そのうえで、
//   「k 番目の開始 ≦ k 番目の要求 ≦ k+1 番目の開始」（どの要求も、それぞれの開始の後に送られた）と、「開始の間隔 ≧ 設定」を確かめる。
//   要求の数は、fixture のサーバが受け取った数とも比べる。
//   RL-fix（RL の Minor-4 (b)）: ページの監査の間隔は、サーバの側で受け取った文書の要求の時刻の間隔でも確かめる（テストの中だけの
//   小さなサーバで、受け取った時刻を記録する）。サーバの側の間隔は、開始から届くまでの遅れの分だけ揺れるので、従の確かめとして、
//   根拠を測った許容（`SERVER_ARRIVAL_DELAY_TOLERANCE_MS`。DEF-034-fix）を置いていた（DEF-100 fix から 0）。開始の間隔も許容なしに確かめる。
//   DEF-100 fix: pacer は、開始と、前の読み込みの文書の要求を送った時刻・その応答を受けた時刻（Guard が記録する）の最も遅い方から間隔を
//   数える。サイトに届く間隔が設定以上であることは、間隔の待ちの後の Context の作成を遅らせた場合（ページの監査と Run）で、許容なしで確かめる。
// - 期限から待ち時間を除く確かめは、SPEC-1 で消した（ページの期限は L1 で撤廃した）。
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Request } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../fixtures/server.js';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { AuditConfig } from '../../src/config/types.js';
import type { EvidenceRecord, EvidenceRecordFor, EvidenceType, PageAuditOutcome, ViewportProfile } from '../../src/core/contracts.js';
import { wait } from '../../src/core/deadline.js';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { createNavigationPacer, type NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { collectSiteMetadata } from '../../src/orchestration/site-metadata.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { browserDelayingNewContext, overrideBrowser } from '../helpers/browser-proxies.js';
import { testContextsOf, useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { forwardingNavigationPacer } from '../helpers/navigation-pacer.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig, type TestConfigOverrides } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** Interaction の候補が1つ（aria-expanded を切り替えるボタン）だけのページ。リンクはない。 */
const TOGGLE_PAGE = '/page-auditor-interaction-toggle.html';
/**
 * 間隔のテストの、ページの読み込みの最小の間隔（ms）。幅の走査の幅と幅の間（読み込み、layout、セッションの終了と作成）は、
 * ループバックの fixture では、これより十分に短いので、少なくとも1回は待つ。
 */
const PACING_INTERVAL_MS = 1_000;
/**
 * 1 つの候補のページ（`TOGGLE_PAGE`）を、幅の走査の 2 つの幅で監査するときの読み込みの数。Desktop、Interaction の候補、開いた状態からの入れ子の押下
 * （COV-4 の区切り 3。開いた状態の中の同じ候補を押し直す）、幅の走査の 2 回（SWR: 大きさを変えて回す読み込みと、一番狭い幅の照らし合わせ）、Mobile（L5 の N5:
 * Mobile は Desktop と同じ候補を押し直さない）。
 */
const TOGGLE_PAGE_LOADS = 6;
/** 幅の走査・performance・accessibility・スクリーンショットの有無（Interaction は有効）。幅は、主要な2つのビューポートの幅と違う。 */
const PACING_OVERRIDES: TestConfigOverrides = {
  crawl: { minNavigationIntervalMs: PACING_INTERVAL_MS },
  viewports: { stressWidths: [320, 768] },
  audit: { performance: false, accessibility: false, screenshots: false, interactions: true },
};

let browser: Browser;
const servers: FixtureServer[] = [];
const timedServers: LoopbackHttpServer[] = [];
const temporaryDirectories: string[] = [];
const runLaunchers: ReturnType<typeof createRunLauncher>[] = [];

useHeadlessChromium((launched) => {
  browser = launched;
});

afterEach(async () => {
  const leftoverContexts = testContextsOf(browser);
  for (const context of leftoverContexts) {
    await context.close();
  }
  let leftoverBrowsers = 0;
  for (const launcher of runLaunchers.splice(0)) {
    leftoverBrowsers += await launcher.closeAll();
  }
  for (const server of servers.splice(0)) {
    await server.close();
  }
  for (const server of timedServers.splice(0)) {
    await server.close();
  }
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
  expect(leftoverContexts, 'Contexts left in the browser after the test').toHaveLength(0);
  expect(leftoverBrowsers, 'Browsers left connected after the Run').toBe(0);
});

async function startServer(): Promise<FixtureServer> {
  const server = await startFixtureServer();
  servers.push(server);
  return server;
}

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/** テストの中だけの小さなサーバが受け取った要求。`atMs` は、サーバが要求を受け取った時刻（`Date.now()`）。 */
interface ReceivedRequest {
  readonly pathname: string;
  readonly atMs: number;
}

/**
 * `TOGGLE_PAGE` だけを、fixture と同じ本文（`fixtures/site/` のファイル）で返す、テストの中だけの小さなサーバ（RL-fix。RL の Minor-4 (b)）。
 * fixture のサーバの記録には時刻がないので、サーバの側で要求を受け取った時刻を、このサーバで記録する。ほかのパスには 404 を返す。
 */
async function startTimedTogglePageServer(): Promise<{ readonly origin: string; readonly received: readonly ReceivedRequest[] }> {
  const body = await readFile(fileURLToPath(new URL(`../../fixtures/site${TOGGLE_PAGE}`, import.meta.url)), 'utf8');
  const received: ReceivedRequest[] = [];
  const server = await startLoopbackHttpServer((request, response) => {
    const pathname = (request.url ?? '/').split(/[?#]/u, 1)[0] ?? '/';
    received.push({ pathname, atMs: Date.now() });
    const found = pathname === TOGGLE_PAGE;
    response.statusCode = found ? 200 : 404;
    response.setHeader('Content-Type', found ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
    response.end(found ? body : 'not found\n');
  });
  timedServers.push(server);
  return { origin: server.origin, received };
}

/** ページの読み込み（main frame のナビゲーション）の要求。`atMs` は、Node 側で事象を受けた時刻。 */
interface DocumentRequest {
  readonly url: string;
  readonly atMs: number;
}

const isMainFrameNavigation = (request: Request): boolean => {
  try {
    return request.isNavigationRequest() && request.frame().parentFrame() === null;
  } catch {
    // Service Worker の要求などは frame を持たない（ページの読み込みではない）。
    return false;
  }
};

/**
 * 作ったすべての Context の、ネットワークに出るページの読み込み（HTTP(S) の main frame のナビゲーション）の要求を、受けた順に
 * `requests` に記録する Browser の Proxy。`about:blank` の読み込み（環境の事実の読み取り）は、サイトに要求を送らないので記録しない。
 */
function recordingDocumentRequests(real: Browser, requests: DocumentRequest[]): Browser {
  return overrideBrowser(real, {
    newContext: async (...args: Parameters<Browser['newContext']>) => {
      const context = await real.newContext(...args);
      context.on('request', (request) => {
        if (isMainFrameNavigation(request) && /^https?:/u.test(request.url())) {
          requests.push({ url: request.url(), atMs: Date.now() });
        }
      });
      return context;
    },
  });
}

/** `pacer` の待ちを通すたびに、記録された読み込みの開始の時刻を `starts` に記録する（待ちと記録は `pacer` が行う）。 */
function recordingPacer(pacer: NavigationPacer, starts: number[]): NavigationPacer {
  return forwardingNavigationPacer(pacer, async (lane, load) => {
    const waitedMs = await pacer.beforeNavigation(lane, load);
    starts.push(pacer.snapshot().lastNavigationStartedAtMs ?? Number.NaN);
    return waitedMs;
  });
}

/** k 番目の要求が k 番目の開始の後、次の開始の前に送られる。 */
function expectPacedRequests(starts: readonly number[], requests: readonly DocumentRequest[]): void {
  expect(requests).toHaveLength(starts.length);
  for (const [index, request] of requests.entries()) {
    const start = starts[index] ?? Number.NaN;
    expect(request.atMs, `request ${index} (${request.url}) is sent after its start`).toBeGreaterThanOrEqual(start);
    const nextStart = starts[index + 1];
    if (nextStart !== undefined) {
      expect(request.atMs, `request ${index} is sent before the next start`).toBeLessThanOrEqual(nextStart);
    }
  }
}

function auditedUrl(origin: string, pathname: string): NormalizedHttpUrlEvidence {
  const normalized = normalizeUrl(`${origin}${pathname}`, `${origin}${pathname}`, new Set());
  if (!normalized.ok) {
    throw new Error(`fixture URL must normalize: ${pathname}`);
  }
  return normalized.url;
}

function evidenceOf<TType extends EvidenceType>(
  outcome: PageAuditOutcome,
  type: TType,
  viewport: ViewportProfile,
): EvidenceRecordFor<TType>[] {
  return outcome.result.evidence.filter(
    (record): record is EvidenceRecordFor<TType> & EvidenceRecord => record.type === type && record.viewport === viewport,
  );
}

async function auditWith(
  origin: string,
  config: AuditConfig,
  navigationPacer: NavigationPacer,
  targetBrowser: Browser,
): Promise<PageAuditOutcome> {
  const allocator = new IdAllocator();
  const auditor = new PageAuditor({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    // 本番（Run Coordinator）と同じく、同じ pacer を factory にも渡す（Guard が送った時刻を記録する。DEF-100 fix）。
    contextFactory: new BrowserContextFactory(targetBrowser, config, () => new SafetyLedger(), { navigationPacer }),
    config,
    allocator,
    clock: SYSTEM_CLOCK,
    screenshotRootDirectory: await temporaryDirectory('beaksight-navigation-pacing-'),
    navigationPacer,
    safetyViolationRecorded: () => false,
  });
  return await auditor.audit(auditedUrl(origin, TOGGLE_PAGE), allocator.allocatePageId());
}

/**
 * 届く間隔の test（DEF-100 fix）の、ページの読み込みの最小の間隔（ms）。前の読み込みの遅らせた Context の作成（`DESKTOP_CONTEXT_CREATION_DELAY_MS`）と、
 * Run の始まり（robots.txt の待ちまで）を足しても、この間隔に届かないので、robots.txt の前で pacer は待つ。前の読み込みの要求が、その開始より遅れて
 * サーバに届いた分だけ、開始から数える間隔ではサーバの側の間隔が短くなる（DEF-100）。
 */
const ARRIVAL_INTERVAL_MS = 5_000;
/**
 * 届く間隔の test で、Desktop の幅の Context（前の読み込みと、Desktop の Passive の監査と Interaction の候補。どれも、間隔の待ちの後に作る）の作成を
 * 遅らせる時間（ms）。混雑した環境で Context の作成が遅い場合（DEF-100 の調査で、CLI の監査で最大約 0.7 s）を作る。ほかの幅の Context
 * （幅の走査と Mobile）は遅らせない（揺れ）。
 */
const DESKTOP_CONTEXT_CREATION_DELAY_MS = 1_200;
/** 届く間隔の test の設定（`PACING_OVERRIDES` の間隔だけを変える）。 */
const ARRIVAL_PACING_OVERRIDES: TestConfigOverrides = {
  ...PACING_OVERRIDES,
  crawl: { minNavigationIntervalMs: ARRIVAL_INTERVAL_MS },
};

/** Desktop の幅（`desktopWidth`）の Context だけ、作成を `DESKTOP_CONTEXT_CREATION_DELAY_MS` 遅らせる（`browserDelayingNewContext` に渡す）。 */
const delayingDesktopContexts = (desktopWidth: number) => (options: Parameters<Browser['newContext']>[0]): number =>
  (options?.viewport?.width === desktopWidth ? DESKTOP_CONTEXT_CREATION_DELAY_MS : 0);

// SLIM-GROUP（設計書 `2026-11-14-beaksight-slim-and-simplify-design.md` 5.4）: 前の「ページの監査の間隔」の describe（Page Auditor 1 回の、開始の間隔と
// サーバに届く間隔）は、Run 版（下の「Run の間隔」。Passive・幅の走査・Interaction・robots.txt・sitemap.xml を全部含み、待った後の Context の作成を
// 遅らせる DEF-100 の場面もある）が上位の集合なので消した。単体は `tests/unit/navigation-pacer.test.ts`。下の値と根拠の記録は、ほかのテストが名前で
// 参照するので、コメントとして残す（`SERVER_ARRIVAL_DELAY_TOLERANCE_MS` = 0）。
  /*
   * `SERVER_ARRIVAL_DELAY_TOLERANCE_MS`: サーバが受け取った文書の要求の時刻の間隔で許す、設定の間隔からの不足（ms。RL-fix。RL の Minor-4 (b)。DEF-034-fix で根拠を測り直した）。
   * DEF-100 fix から 0（許容なし）。pacer は、開始と、前の読み込みの文書の要求を送った時刻・その応答を受けた時刻（Guard が記録する）の最も遅い方
   * から間隔を数える。応答はサーバが要求を受けた後にしか来ないので、次の要求がサーバに届くのは、前の要求が届いてから必ず間隔以上後である
   * （下の「前回の遅れ」は、サーバの側の間隔を短くしない）。この名前は、ほかのテスト（`write-job-harness.ts`）が根拠として参照するので残す。以下は、DEF-100 fix の前の根拠の記録である。
   *
   * 間隔の保証そのものは、pacer の側の開始の時刻（`snapshot().lastNavigationStartedAtMs`）の間隔が設定以上であることで、
   * `expectPacedRequests` が許容なしで確かめる（主な確かめ）。この許容は、サーバの側の間隔の確かめ（従の確かめ）だけに使う。
   *
   * pacer は、待ちの終わりを読み込みの開始として記録し、要求がサーバに届くのは、その後である。「開始から届くまで」を遅れと呼ぶと、
   * サーバの側の間隔 = pacer の側の間隔 + 今回の遅れ − 前回の遅れ である。今回の遅れは 0 以上（届く時刻 ≧ 開始は別に確かめる）なので、
   * サーバの側の間隔が pacer の側の間隔より短くなる量は、前回の遅れ以下である。遅れの中身は、読み込みの種類で違う。
   * - 幅の走査の幅: セッション（Context と page）は待つ前に作るので、待った後は、`goto` から要求が Guard を通ってサーバに届くまで、
   *   だけである（SPEC-3 の前は、読み込みの観察の開始（CDP の session と `Network.enable`）も入っていた。測った値はその頃のもの）。
   * - Passive の監査と Interaction の候補: 待った後に Context と page を作ってから読み込む。
   * この test で間隔のちょうどで待つのは、幅と幅の間と、幅から Interaction の候補の間で、どちらも前回は幅の走査の幅である。
   * Desktop の Passive から1つ目の幅の間と、Interaction の候補から Mobile の Passive の間は、前回の読み込みの後の処理（Passive の監査の
   * 固定の待ち、Interaction の操作と落ち着くまでの待ち）が間隔より長くかかるので、サーバの側の間隔も設定の間隔より十分に長い。
   *
   * 測った値（DEF-034-fix。2026-10-09、Windows 11、16 論理 CPU。この test を 207 回。混雑は、`tests/integration` の並行の実行
   * （最大2つ）、この test の並行の実行（最大3つ）、CPU を回し続ける 12 個の process を重ねた。最も重い混雑では、この test 1回が、
   * 混雑のないときの約 3〜6 倍の時間かかり、全体の検証の中で失敗した 4 回の不足（60〜100 ms 程度）を上回る不足を再現した）:
   * - 幅の走査の幅の遅れ: 混雑のないとき 9〜20 ms。最も重い混雑で最大 183 ms（内訳は、後の 37 回で測った。観察の開始の
   *   完了まで最大 113 ms、その後サーバに届くまで最大 77 ms）。
   * - Passive と Interaction の遅れ（Context の作成と観察の開始を含む）: 混雑のないとき 72〜113 ms、最も重い混雑で最大約 5 s。
   * - pacer の側の間隔の最小: 1,000 ms（設定どおり。設定より短い回は 0 回）。
   * - サーバの側の間隔の最小: 幅と幅の間 931 ms、幅から Interaction の候補の間 1,076 ms、Desktop の Passive から1つ目の幅の間
   *   1,204 ms、Interaction の候補から Mobile の Passive の間 1,311 ms。
   * DEF-100 fix の前の許容は、ちょうどで待つ間隔の前回（幅の走査の幅）の遅れの最大 183 ms に、余裕を足した 250 ms だった（その前の 50 ms は、
   * 混雑のないときの遅れだけを根拠にしていたので、混雑のときに足りなかった。DEF-034）。
   */

// SPEC-1: ページの期限（L1 で撤廃）を待ちが消費しないことの確かめ（L2 の設計書 4.4、RL-fix）は消した。幅の走査の待ちの順（DEF-209）だけを残す。
describe('Navigation pacing of the stress sweep (DEF-209)', () => {
  /**
   * 呼ばれた順に `delaysMs` の時間だけ実際に待ち、その時間を返す pacer（足りない分は待たない）。待ちが終わるたびに、その待ちの順番
   * （0 から）を `onWaitEnded` に渡してから返る。
   */
  function delayingPacer(
    delaysMs: readonly number[],
    onWaitEnded: (index: number) => void = () => undefined,
  ): NavigationPacer & { readonly calls: () => number } {
    let navigationCount = 0;
    let totalWaitMs = 0;
    let lastNavigationStartedAtMs: number | null = null;
    return {
      calls: () => navigationCount,
      beforeNavigation: async () => {
        const index = navigationCount;
        const delayMs = delaysMs[index] ?? 0;
        navigationCount += 1;
        await wait(delayMs);
        totalWaitMs += delayMs;
        lastNavigationStartedAtMs = Date.now();
        onWaitEnded(index);
        return delayMs;
      },
      // DEF-236: 見せたままの待ちは、待たない（この偽物は、読み込みの前の待ちだけを決める）。
      waitUntilNextNavigationDue: async () => 0,
      snapshot: () => Object.freeze({ navigationCount, totalWaitMs, lastNavigationStartedAtMs }),
      // 独立の偽物なので、最小の間隔を上げる操作（SU6）と、送った時刻の記録（DEF-100 fix）は何もしない。
      raiseMinimumInterval: () => undefined,
      recordDocumentRequestSent: () => undefined,
    };
  }

  // DEF-209: 幅の走査は、読み込みの間隔を待ってから、その幅の Context（と空の page）を作る（ビューポートの監査と同じ順）。待つ間に、空の page の窓を
  // 出さない。どの読み込みの前の待ちでも、その始まりの時点で、テストの Browser に Context が 1 つもないことを確かめる。待ちの数と、サーバに届いた文書の
  // 要求の数は変わらない。
  it('waits for the navigation interval of each stress width before it creates the Context of the width (DEF-209)', async () => {
    const server = await startServer();
    server.resetRequestObservations();
    const config = createTestConfig(server.origin, '/', {
      viewports: { stressWidths: [320, 768] },
      audit: { performance: false, accessibility: false, screenshots: false, interactions: false },
    });
    const STRESS_WAIT_MS = 300;
    const delaying = delayingPacer([0, STRESS_WAIT_MS, STRESS_WAIT_MS, 0]);
    /** 各待ちの始まりの時点の、テストの Browser の Context の数。 */
    const contextsAtWaitStart: number[] = [];
    const pacer: NavigationPacer & { readonly calls: () => number } = {
      ...delaying,
      beforeNavigation: async () => {
        contextsAtWaitStart.push(testContextsOf(browser).length);
        return await delaying.beforeNavigation();
      },
    };

    const outcome = await auditWith(server.origin, config, pacer, browser);

    // Desktop、幅の走査の 2 回（SWR: 大きさを変えて回す読み込みと、一番狭い幅の照らし合わせ）、Mobile の 4 回だけ待ち、どの待ちの間にも Context がない。
    expect(pacer.calls()).toBe(4);
    expect(contextsAtWaitStart).toEqual([0, 0, 0, 0]);
    const [layout] = evidenceOf(outcome, 'layout', 'desktop');
    expect(layout?.payload.stressSweep?.map(({ width, status }) => [width, status])).toEqual([[768, 'COMPLETE'], [320, 'COMPLETE']]);
    expect(outcome.result.viewports.desktop).toMatchObject({ status: 'AUDITED', incompleteReasons: [] });
    // サーバに届いた文書の要求は、4 回の読み込みの分だけ。
    expect(server.getRequestObservations().filter(({ pathname }) => pathname === TOGGLE_PAGE)).toHaveLength(4);
  });
});

// L2（設計書 4.1）: Run で1つの pacer が、robots.txt と sitemap.xml も含めた、すべての読み込みの前で待つ（本番の待ちを使う）。
describe('Navigation pacing of a Run (load control design 4.1)', () => {
  it('paces robots.txt, sitemap.xml and every page navigation of the Run with one pacer, and a one-page Run waits for none of them (P03)', async () => {
    const server = await startServer();
    server.resetRequestObservations();
    const requests: DocumentRequest[] = [];
    const launcher = createRunLauncher((launched) => recordingDocumentRequests(launched, requests));
    runLaunchers.push(launcher);
    const config = createTestConfig(server.origin, TOGGLE_PAGE, PACING_OVERRIDES);
    let runPacer: NavigationPacer | undefined;
    const pageStarts: number[] = [];
    /** metadata の待ちが呼ばれた時点で、サーバが受け取っていた robots.txt と sitemap.xml の要求の数。 */
    const metadataRequestsAtWaits: number[] = [];
    /** metadata の待ちが返した、待った時間。 */
    const metadataWaits: number[] = [];
    const metadataRequestCount = (): number => server.getRequestObservations()
      .filter(({ pathname }) => pathname === '/robots.txt' || pathname === '/sitemap.xml').length;

    const result = await new RunCoordinator({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      config,
      launchBrowser: launcher.launcher,
      createSafetyLedger: () => new SafetyLedger(),
      clock: SYSTEM_CLOCK,
      outputDirectory: await temporaryDirectory('beaksight-navigation-pacing-run-'),
      collectSiteMetadata: async (options) => {
        const { beforeNavigation } = options;
        if (beforeNavigation === undefined) {
          throw new Error('the site metadata must receive the navigation pacing');
        }
        return await collectSiteMetadata({
          ...options,
          beforeNavigation: async () => {
            metadataRequestsAtWaits.push(metadataRequestCount());
            const waitedMs = await beforeNavigation();
            metadataWaits.push(waitedMs);
            return waitedMs;
          },
        });
      },
      createPageAuditor: (dependencies) => {
        runPacer = dependencies.navigationPacer;
        return new PageAuditor({ ...dependencies, navigationPacer: recordingPacer(dependencies.navigationPacer, pageStarts) });
      },
    }).run();

    const pageUrl = `${server.origin}${TOGGLE_PAGE}`;
    expect(requests.map(({ url }) => url)).toEqual([
      `${server.origin}/robots.txt`,
      `${server.origin}/sitemap.xml`,
      ...Array.from({ length: TOGGLE_PAGE_LOADS }, () => pageUrl),
    ]);
    // robots.txt と sitemap.xml は、それぞれの要求の前に待ちを通す。Run の最初の読み込み（robots.txt）は待たず、P03: sitemap.xml も robots.txt を
    // 待たない（robots.txt は間隔の起点を残さない）。
    expect(metadataRequestsAtWaits).toEqual([0, 1]);
    expect(metadataWaits).toEqual([0, 0]);
    // すべての読み込みが、Run で1つの pacer を通った。前の読み込みのない 1 画面の Run は、どこでも待たない（P03: 最初の画面も robots.txt・sitemap.xml を
    // 待たない。DEF-338: 画面の中は待たない）。
    expect(runPacer?.snapshot().navigationCount).toBe(requests.length);
    expect(runPacer?.snapshot().totalWaitMs).toBe(0);
    const observed = server.getRequestObservations();
    expect(observed.filter(({ pathname }) => pathname === TOGGLE_PAGE)).toHaveLength(TOGGLE_PAGE_LOADS);
    expect(observed.filter(({ pathname }) => pathname === '/robots.txt')).toHaveLength(1);
    expect(observed.filter(({ pathname }) => pathname === '/sitemap.xml')).toHaveLength(1);
    // ページの読み込みは、それぞれの開始の後に送られる。DEF-338: 間隔は、画面の最初の読み込みの前だけ（下の test がサーバの側で確かめる）。
    expectPacedRequests(pageStarts, requests.slice(2));
    expect(result.pages.summaries().map((page) => page.status)).toEqual(['AUDITED']);
    expect(result.run.incompleteReasons.filter(({ code }) => code === 'DEADLINE_EXCEEDED')).toEqual([]);
  });

  it('keeps robots.txt, sitemap.xml and the first document of the page at least the interval after the previous load reached the server (DEF-100), and holds none of them behind the site files (P03) or within the page (DEF-338)', async () => {
    const server = await startTimedTogglePageServer();
    const config = createTestConfig(server.origin, TOGGLE_PAGE, ARRIVAL_PACING_OVERRIDES);
    const delayingDesktop = delayingDesktopContexts(config.viewports.primaryDesktop.width);
    const launcher = createRunLauncher((launched) => browserDelayingNewContext(launched, delayingDesktop));
    runLaunchers.push(launcher);
    // 前の読み込み（前の段・前の起動の最後の読み込みの代わり。Run に同じ pacer を渡す）: 間隔の待ちの後に Context の作成が遅れ、要求は開始より遅れて届く。
    // Run の始まりを間隔の中に収めるため、その Context は Run の後に閉じる。
    const pacer = createNavigationPacer({ minIntervalMs: ARRIVAL_INTERVAL_MS, now: () => Date.now(), sleep: wait });
    const factory = new BrowserContextFactory(browserDelayingNewContext(browser, delayingDesktop), config, () => new SafetyLedger(), { navigationPacer: pacer });
    let result: Awaited<ReturnType<RunCoordinator['run']>>;
    let previous: readonly ReceivedRequest[];
    let runStart: number;
    try {
      await pacer.beforeNavigation();
      const context = await factory.createPassiveContext(config.viewports.primaryDesktop);
      const page = await factory.createPassivePage(context);
      await page.goto(`${server.origin}${TOGGLE_PAGE}`);
      previous = server.received.filter(({ pathname }) => pathname === TOGGLE_PAGE);
      runStart = server.received.length;
      result = await new RunCoordinator({
        observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
        config,
        launchBrowser: launcher.launcher,
        createSafetyLedger: () => new SafetyLedger(),
        clock: SYSTEM_CLOCK,
        outputDirectory: await temporaryDirectory('beaksight-navigation-arrival-run-'),
        navigationPacer: pacer,
      }).run();
      await factory.closePassiveContext(context);
    } finally {
      await factory.close();
    }
    expect(previous).toHaveLength(1);

    // robots.txt と sitemap.xml（どちらも 404）、ページの読み込み（`TOGGLE_PAGE_LOADS`）の順に届く。
    const received = server.received.slice(runStart).filter(({ pathname }) => ['/robots.txt', '/sitemap.xml', TOGGLE_PAGE].includes(pathname));
    expect(received.map(({ pathname }) => pathname)).toEqual(['/robots.txt', '/sitemap.xml', ...Array.from({ length: TOGGLE_PAGE_LOADS }, () => TOGGLE_PAGE)]);
    // DEF-100: どれも、前の読み込みの要求が届いてから間隔以上後に届く（遅れて送った時刻から数える）。P03: robots.txt・sitemap.xml は前の読み込みの起点を消さない。
    for (const request of received.slice(0, 3)) {
      expect(request.atMs - (previous[0]?.atMs ?? Number.NaN), `server-side interval from the previous load to ${request.pathname}`)
        .toBeGreaterThanOrEqual(ARRIVAL_INTERVAL_MS);
    }
    // P03: 待つのは robots.txt だけ（前の読み込みから。間隔以下）。sitemap.xml と最初の画面は、robots.txt・sitemap.xml を待たない。
    expect(result.run.load.pacingWaitMs).toBeGreaterThan(0);
    expect(result.run.load.pacingWaitMs).toBeLessThanOrEqual(ARRIVAL_INTERVAL_MS);
    const withinPageMs = received.slice(3).map((request, index) => request.atMs - (received[index + 2]?.atMs ?? Number.NaN));
    expect(Math.min(...withinPageMs)).toBeLessThan(ARRIVAL_INTERVAL_MS);
    expect(result.pages.summaries().map((page) => page.status)).toEqual(['AUDITED']);
  });
});
