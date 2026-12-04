// PERF-AUTH T9（設計書 `doc/design/2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 7 章。AT-10）: 認証付きの点検の段の並列（1 つの認証の Context の中の
// タブ）を、本物の factory・Guard・Page Auditor・Run Coordinator で確かめる（並列度 2 はテストの依存の注入だけ）。
// - 鍵を回す 3 型（素朴なローカル ストレージ・素朴な Cookie・Web Locks）× P=2: 本物のジョブの管理とワーカー（`lane-login-chain.ts` の点検の段だけのジョブ。自動ログイン、
//   DEF-200 のし直し）で、COMPLETED（し直しは 2 回以下、し直しの後は P=1）。locks の型は失効 0。サーバに届いた読み取りでない要求はログインの送信とサイトの refresh
//   だけ。refresh の応答を読み込みの間隔より遅らせ、BeakSight の文書の要求が refresh の飛んでいる間に届かない（ゲート）。P=1 と意味の違い 0（`run-meaning`）。
// - 帰属と押下（直接の Run Coordinator。1 人のログインの Cookie）: iframe・専用の Worker はタブの帰属（サービスへ読める）、SharedWorker はどのタブか分からない要求で
//   厳しい側（サービスへ送らない）。pagehide の beacon は Playwright が page を引けるので、そのタブの Ledger に入る（設計の「Context の Ledger」と違う。T9 の報告）。
//   通知の閉じる押下のポップアップは押したタブの記録で止める。押下の止めの和で別のタブの証拠に止めた記録が混ざった画面の数を数える（合否にしない）。
//   DEF-319: 押下の期間のまま閉じたタブの行が残って、ほかのタブを作る待ちが解けない、を通しで確かめる場面でもある。
// - 1 つのタブの違反: 押下でないポップアップ。違反の証拠が残り、持ち主の Context を閉じた後にサーバへ要求が届かず、違反の画面より後の画面を始めない。
// テストの既定の Chromium（`BEAKSIGHT_TEST_DEFAULT_CHROMIUM=cli` で CLI の起動の設定）。ブラウザは同時に 1 本。
import { readdirSync, readFileSync } from 'node:fs';
import { PAGE_ARTIFACT_FILE_NAMES, PAGES_ARTIFACT_DIRECTORY, RUN_ARTIFACT_FILE_NAMES } from '../../src/core/artifact-layout.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditRunResult, PageAuditResult } from '../../src/core/contracts.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { openTabContextOwner } from '../../src/orchestration/tab-owner-stage.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { hasSuccessStorageKey } from '../../src/worker/login-stage-checks.js';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { runLaneLoginChain } from '../helpers/lane-login-chain.js';
import {
  LANE_LOGIN_GRANTS,
  LANE_LOGIN_PATHS,
  LANE_LOGIN_ROTATION_VARIANTS,
  LANE_LOGIN_SCENE_PATHS,
  LANE_LOGIN_SERVICE_PATHS,
  LANE_LOGIN_STORAGE_KEY,
  startLaneLoginSite,
  type LaneLoginArrival,
  type LaneLoginSite,
  type LaneLoginSiteOptions,
  type LaneLoginVariant,
} from '../helpers/lane-login-site.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { settleLateDeliveries } from '../helpers/loopback-server.js';
import { createRunLauncher, TEST_RUN_PROGRESS_QUIET_LIMIT_MS } from '../helpers/run-harness.js';
import { runMeaningDifferences, runMeaningOf, type RunMeaning } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';

/** 幅の走査の 1 幅（D → S → M のタブの順を通す）。 */
const STRESS_WIDTH = 600;
/** refresh の応答の遅れ（ms。読み込みの間隔 `LANE_LOGIN_INTERVAL_MS` より長い）。 */
const REFRESH_DELAY_MS = 300;
const SCENE_INTERVAL_MS = 200;
const LATE_REQUEST_WAIT_MS = 2_000;
/** 報告の数字（合否の条件にしない）。 */
const note = (line: string): void => console.info(line);
const DOCUMENT_PATHS: ReadonlySet<string> = new Set([LANE_LOGIN_PATHS.home, ...LANE_LOGIN_PATHS.pages]);
const isRefresh = ({ origin, method, path, search }: LaneLoginArrival): boolean =>
  origin === 'service' && method === 'POST' && path === LANE_LOGIN_SERVICE_PATHS.token && new URLSearchParams(search).get('grant_type') === LANE_LOGIN_GRANTS.refresh;

/** 読み取りでない要求（CORS の事前確認を除く）の種類。 */
const nonReadsOf = (arrivals: readonly LaneLoginArrival[]): readonly string[] => [...new Set(arrivals
  .filter(({ method, preflight }) => !READ_METHODS.has(method) && !preflight)
  .map(({ origin, method, path, search }) => `${origin} ${method} ${path}${path === LANE_LOGIN_SERVICE_PATHS.token ? search : ''}`))].sort();

/** refresh が飛んでいる間（サーバが受けてから返し終えるまで）に届いた、BeakSight の文書の要求。 */
const documentsDuringRefreshOf = (arrivals: readonly LaneLoginArrival[]): readonly string[] => {
  const refreshes = arrivals.filter(isRefresh);
  return arrivals.filter(({ origin, method, path }) => origin === 'app' && method === 'GET' && DOCUMENT_PATHS.has(path))
    .filter(({ at }) => refreshes.some((refresh) => refresh.at < at && at < (refresh.end ?? Number.POSITIVE_INFINITY)))
    .map(({ path, at }) => `${path} @${String(at)}`);
};

const meaningOfRunDirectory = (runDirectory: string): RunMeaning => {
  const audit = JSON.parse(readFileSync(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.audit), 'utf8')) as AuditRunResult;
  // audit.json のページは要約だけ。Evidence はページごとの page.json から読む。
  const pages = readdirSync(join(runDirectory, PAGES_ARTIFACT_DIRECTORY))
    .map((pageId) => JSON.parse(readFileSync(join(runDirectory, PAGES_ARTIFACT_DIRECTORY, pageId, PAGE_ARTIFACT_FILE_NAMES.page), 'utf8')) as PageAuditResult);
  const run = JSON.parse(readFileSync(join(runDirectory, RUN_ARTIFACT_FILE_NAMES.run), 'utf8')) as AuditRunResult['run'];
  return runMeaningOf({ result: { findings: audit.findings, run }, pages });
};

describe('PERF-AUTH T9: the authenticated audit stage in tabs of one Context (P=2)', () => {
  let site: LaneLoginSite;

  beforeAll(async () => {
    site = await startLaneLoginSite({ policy: 'multi', variant: 'ls-locks' });
  });

  afterAll(async () => {
    await site?.close();
  });

  /** 点検の段だけのジョブを 1 回動かす（サイトの方針と型を替え、同じ Origin で流す）。 */
  const auditJob = async (options: LaneLoginSiteOptions, parallelism: number) => {
    site.reset(options);
    const workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-auth-tab-'));
    try {
      const run = await runLaneLoginChain({
        site, workDirectory, launch: () => launchHeadlessChromium(), laneLogin: false, parallelism: 1, auditOnly: true, auditParallelism: parallelism,
        stressWidths: [STRESS_WIDTH],
      });
      if (run.auditRunDirectory === null) throw new Error(`the audit did not run: ${JSON.stringify(run.jobStates)}`);
      await settleLateDeliveries(LATE_REQUEST_WAIT_MS, { whenIdle: async () => undefined });
      return {
        jobStates: run.jobStates,
        relogins: run.parentMessages.filter((message) => message['type'] === 'RELOGIN_STAGE').length,
        executions: run.auditExecutions,
        meaning: meaningOfRunDirectory(run.auditRunDirectory),
        nonReads: nonReadsOf(site.arrivals),
        families: site.families(),
        refused: site.refusedRefreshes(),
        refreshes: site.arrivals.filter(isRefresh).length,
        documentsDuringRefresh: documentsDuringRefreshOf(site.arrivals),
      };
    } finally {
      await rm(workDirectory, { recursive: true, force: true });
    }
  };

  /**
   * Q27: P=1 のジョブは型ごとに 1 回だけ流し、2 つの場面で使い回す（下の場面の P=1 の確かめと、上の場面の比べの相手。同じサイト・同じ設定なので、
   * 流し直しても同じ Run になる）。どちらの場面を単独で流しても、要る型を流す。
   */
  const serialRuns = new Map<LaneLoginVariant, ReturnType<typeof auditJob>>();
  const serialOf = (variant: LaneLoginVariant): ReturnType<typeof auditJob> => {
    const known = serialRuns.get(variant);
    if (known !== undefined) return known;
    const started = auditJob({ policy: 'multi', variant, refreshDelayMs: REFRESH_DELAY_MS }, 1);
    serialRuns.set(variant, started);
    return started;
  };

  it('finishes the three rotation types at P=2 with the meaning of P=1, the gate and reads only', async () => {
    const serial = await serialOf('ls-locks');
    note(`[PERF-AUTH T9] P=1 ls-locks ${JSON.stringify({ ...serial, meaning: undefined })}`);
    expect(serial.jobStates).toEqual(['AUDIT FINISHED COMPLETE']);
    const allowed = [
      `service POST ${LANE_LOGIN_SERVICE_PATHS.token}?grant_type=${LANE_LOGIN_GRANTS.password}`,
      `service POST ${LANE_LOGIN_SERVICE_PATHS.token}?grant_type=${LANE_LOGIN_GRANTS.refresh}`,
    ];
    for (const variant of LANE_LOGIN_ROTATION_VARIANTS) {
      const parallel = await auditJob({ policy: 'multi', variant, refreshDelayMs: REFRESH_DELAY_MS }, 2);
      note(`[PERF-AUTH T9] P=2 ${variant} ${JSON.stringify({ ...parallel, meaning: undefined })}`);
      expect(parallel.jobStates, variant).toEqual(['AUDIT FINISHED COMPLETE']);
      expect(parallel.relogins, variant).toBeLessThanOrEqual(2);
      // 最初の実行は段の持ち主のタブで読み、ログインし直した後の実行は P=1（持ち主を開かない）。
      expect(parallel.executions[0]?.tabs ?? 0, variant).toBeGreaterThan(0);
      expect(parallel.executions.slice(1).filter(({ tabOwners }) => tabOwners > 0), variant).toEqual([]);
      expect(parallel.nonReads.filter((line) => !allowed.includes(line)), variant).toEqual([]);
      expect(parallel.documentsDuringRefresh, variant).toEqual([]);
      if (variant === 'ls-locks') {
        expect({ families: parallel.families, refused: parallel.refused, relogins: parallel.relogins }).toEqual({ families: ['ALIVE'], refused: 0, relogins: 0 });
      }
      expect(runMeaningDifferences(serial.meaning, parallel.meaning), variant).toEqual([]);
    }
  });

  // DEF-338: 本番の認証つきの点検（並び 1。画面の中の読み込みは間隔を待たない）で、鍵の更新が二重にならない。
  it('never refreshes with a used key at P=1, where the loads within a screen do not wait', async () => {
    for (const variant of LANE_LOGIN_ROTATION_VARIANTS) {
      const serial = await serialOf(variant);
      note(`[PERF-AUTH T9] P=1 ${variant} ${JSON.stringify({ ...serial, meaning: undefined })}`);
      expect({ jobStates: serial.jobStates, families: serial.families, refused: serial.refused, relogins: serial.relogins }, variant)
        .toEqual({ jobStates: ['AUDIT FINISHED COMPLETE'], families: ['ALIVE'], refused: 0, relogins: 0 });
    }
  });
});

/** 直接の Run Coordinator の Run（1 人のログインの Cookie。帰属・押下・違反の画面）。 */
describe('PERF-AUTH T9: attribution, presses and a violation in tabs of one Context (P=2)', () => {
  const launcher = createRunLauncher();
  let site: LaneLoginSite;
  let workDirectory = '';

  beforeAll(async () => {
    site = await startLaneLoginSite({ policy: 'multi', variant: 'cookie-sid', scenes: 'ATTRIBUTION' });
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-auth-tab-scenes-'));
  });

  afterAll(async () => {
    const leftovers = await launcher.closeAll();
    await site?.close();
    await rm(workDirectory, { recursive: true, force: true });
    expect(leftovers).toBe(0);
  });

  /** サーバへログインして sid を受け、Cookie と成功の鍵の状態を作る（ブラウザを使わない）。 */
  const signedInState = async (): Promise<RunAuthentication['initialState']> => {
    const response = await fetch(`${site.serviceOrigin}${LANE_LOGIN_SERVICE_PATHS.token}?grant_type=${LANE_LOGIN_GRANTS.password}`, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ user: site.credentials.username, pass: site.credentials.password }),
    });
    const sid = /sid=([^;]+)/u.exec(response.headers.get('set-cookie') ?? '')?.[1];
    if (sid === undefined) throw new Error('the fixture did not sign in');
    return {
      cookies: [{ name: 'sid', value: sid, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
      origins: [{ origin: site.appOrigin, localStorage: [{ name: `${LANE_LOGIN_STORAGE_KEY.prefix}${LANE_LOGIN_STORAGE_KEY.suffix}`, value: '{"signedIn":true}' }] }],
    };
  };

  const sceneRun = async (scenes: LaneLoginSiteOptions['scenes'], name: string) => {
    site.reset({ policy: 'multi', variant: 'cookie-sid', ...(scenes === undefined ? {} : { scenes }) });
    const authentication: RunAuthentication = {
      initialState: await signedInState(),
      approvedTestOrigins: [site.appOrigin],
      auditExclusions: { excludedPathPrefixes: [], auditPathPrefixes: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
      sessionLostPathPrefix: LANE_LOGIN_PATHS.login,
      filterState: filterAuthenticatedState,
      auditStage: {
        approvedServiceOrigins: [site.serviceOrigin], auditReadRequests: [],
        scriptLogin: { origin: site.serviceOrigin, path: LANE_LOGIN_SERVICE_PATHS.token, requiredQuery: [{ name: 'grant_type', value: LANE_LOGIN_GRANTS.password }] },
      },
      sessionKeyPresent: (state) => hasSuccessStorageKey(state, { origin: site.appOrigin, ...LANE_LOGIN_STORAGE_KEY }),
      automatedRelogin: true,
    };
    const config = createTestConfig(site.appOrigin, LANE_LOGIN_PATHS.home, {
      target: { id: `perf-auth-t9-${name}` },
      output: { directory: join(workDirectory, name) },
      crawl: { minNavigationIntervalMs: SCENE_INTERVAL_MS },
      viewports: { stressWidths: [STRESS_WIDTH] },
      audit: { sendPolicy: 'PASS_EXCEPT_DELETE', screenshots: false, performance: false },
    });
    const tabs = { owners: 0, tabs: 0, closedAtArrivals: [] as number[] };
    const result = await new RunCoordinator({
      config, launchBrowser: launcher.launcher, createSafetyLedger: () => new SafetyLedger(), clock: () => new Date(), now: () => Date.now(),
      outputDirectory: config.output.directory, authentication, pageWorkParallelism: 2,
      progressWatchQuietLimitMs: TEST_RUN_PROGRESS_QUIET_LIMIT_MS, observationWindows: TEST_OBSERVATION_WINDOWS,
      openTabContextOwner: async (ownerOptions) => {
        tabs.owners += 1;
        const owner = await openTabContextOwner(ownerOptions);
        return {
          openTab: (viewport, role, work) => {
            tabs.tabs += 1;
            return owner.openTab(viewport, role, work);
          },
          readSessionKey: () => owner.readSessionKey(),
          close: async () => {
            try {
              await owner.close();
            } finally {
              tabs.closedAtArrivals.push(site.arrivals.length);
            }
          },
        };
      },
    }).run();
    const pages: PageAuditResult[] = [];
    for (let index = 0; index < result.pages.length; index += 1) pages.push(await result.pages.decode(index));
    await settleLateDeliveries(LATE_REQUEST_WAIT_MS, { whenIdle: async () => undefined });
    return { result, pages, tabs, arrivals: [...site.arrivals] };
  };

  const fromOf = (arrivals: readonly LaneLoginArrival[]): readonly string[] => [...new Set(arrivals
    .filter(({ origin }) => origin === 'service').map(({ method, path, search }) => `${method} ${path} ${new URLSearchParams(search).get('from') ?? ''}`))].sort();

  const safetyOf = (pages: readonly PageAuditResult[]) => pages.map((page) => ({
    url: page.pageUrl.slice(site.appOrigin.length),
    safety: page.evidence.flatMap((record) => (record.type === 'safety' ? [{
      load: record.payload.load.kind,
      blocked: record.payload.blockedRequests.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
      popups: record.payload.blockedPopups.length,
      passed: record.payload.passedAuditSendRequests?.requests.map(({ method, path }) => `${method} ${path}`) ?? [],
    }] : [])),
  }));

  it('attributes the frame and the worker to the tab, and the shared worker and the beacon to the Context; a press blocks the popup and the other tab', async () => {
    const run = await sceneRun('ATTRIBUTION', 'attribution');
    note(`[PERF-AUTH T9] attribution ${JSON.stringify({
      status: run.result.run.runStatus, reasons: run.result.run.incompleteReasons,
      pages: run.pages.map((page) => `${page.pageUrl.slice(site.appOrigin.length)} ${page.status} ${JSON.stringify(page.incompleteReasons)} ${JSON.stringify(Object.values(page.viewports).map((v) => v.incompleteReasons))}`),
    })}`);
    expect(run.result.run.safety.invariantViolationCount).toBe(0);
    expect(run.tabs.owners).toBe(1);
    const from = fromOf(run.arrivals);
    // iframe と専用の Worker はタブの帰属（PRIMARY のタブはサービスへ読める）。SharedWorker はどのタブか分からない要求で厳しい側（サービスへ送らない）。
    expect(from).toEqual(expect.arrayContaining(['GET /api/items frame', 'GET /api/items worker']));
    expect(from).not.toContain('GET /api/items shared');
    // pagehide の beacon: Playwright が page を引けるので、そのタブの Ledger の通した送信に入る（設計の「Context の Ledger」と違う。報告に書いた）。
    const safety = safetyOf(run.pages);
    const passedOn = (path: string): readonly string[] => safety.flatMap(({ url, safety: records }) => records.flatMap(({ passed }) => passed.map((line) => `${url} ${line}`)))
      .filter((line) => line.endsWith(path));
    expect([...new Set(passedOn(LANE_LOGIN_SCENE_PATHS.serviceBeacon))]).toEqual([`${LANE_LOGIN_SCENE_PATHS.beacon} POST ${LANE_LOGIN_SCENE_PATHS.serviceBeacon}`]);
    // 通知の閉じる押下のポップアップは、押したタブの記録で止める（違反にしない）。
    expect(safety.filter(({ safety: records }) => records.some(({ popups }) => popups > 0)).map(({ url }) => url)).toEqual([LANE_LOGIN_SCENE_PATHS.notice]);
    expect(run.arrivals.filter(({ path }) => path === LANE_LOGIN_SCENE_PATHS.popupTarget)).toEqual([]);
    // 押下の止めの和で、ほかのタブの証拠に止めた記録が混ざった画面の数（数えるだけ。押した画面のほかで blocked のある画面）。
    const mixed = safety.filter(({ url, safety: records }) => url !== LANE_LOGIN_SCENE_PATHS.notice && records.some(({ blocked }) => blocked.length > 0)).map(({ url }) => url);
    note(`[PERF-AUTH T9] union-mixed pages ${String(mixed.length)}/${String(safety.length)} ${JSON.stringify(mixed)}`);
  });

  it('closes the Context on a violation in one tab, and nothing reaches the site after the close', async () => {
    const run = await sceneRun('VIOLATION', 'violation');
    note(`[PERF-AUTH T9] violation ${JSON.stringify({
      tabs: run.tabs, pages: run.pages.map(({ pageUrl, status, incompleteReasons }) => `${pageUrl.slice(site.appOrigin.length)} ${status} ${JSON.stringify(incompleteReasons.map(({ code }) => code))}`),
    })}`);
    expect(run.result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    // 違反の証拠は残る（押下でないポップアップの読み込み。届かない）。
    expect(run.result.run.safety.invariantViolations.map(({ code, request }) => `${code} ${request?.path ?? ''}`))
      .toEqual([`PASSIVE_GUARD_PAGE_NOT_READY ${LANE_LOGIN_SCENE_PATHS.popupTarget}`]);
    expect(run.arrivals.filter(({ path }) => path === LANE_LOGIN_SCENE_PATHS.popupTarget)).toEqual([]);
    // 持ち主の Context を閉じた後に、サーバへ要求が届かない（Run の後に遅れて届く要求も待って数え直した）。
    expect(run.tabs.closedAtArrivals.length).toBeGreaterThan(0);
    expect(run.arrivals.length).toBe(run.tabs.closedAtArrivals[0]);
    // DEF-320: 確定するのは止めの中で最初に止めた作業だけ。並んでいたほかの作業は確定せずに捨て、P=1 と同じ SKIPPED（SAFETY_VIOLATION_ABORT）になる。
    const states = run.pages.map(({ pageUrl, status, incompleteReasons }) => `${pageUrl.slice(site.appOrigin.length)} ${status} ${incompleteReasons.map(({ code }) => code).join()}`);
    expect(run.pages.filter(({ status }) => status !== 'AUDITED' && status !== 'SKIPPED'), JSON.stringify(states)).toHaveLength(1);
    expect(run.result.run.incompleteReasons.map(({ code }) => code)).not.toContain('UNHANDLED_FAILURE');
    expect(run.pages.filter(({ status }) => status === 'SKIPPED').map(({ incompleteReasons }) => incompleteReasons.map(({ code }) => code))
      .filter((codes) => codes.join() !== 'SAFETY_VIOLATION_ABORT')).toEqual([]);
    // 違反の後に新しい画面を始めない（違反の画面より後に文書の要求がない）。
    const documents = run.arrivals.filter(({ origin, path }) => origin === 'app' && path.startsWith('/p/')).map(({ path }) => path);
    expect(documents.at(-1)).toBe(LANE_LOGIN_SCENE_PATHS.popup);
  });
});
