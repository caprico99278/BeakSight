/**
 * SLIM-GROUP UI-5 の束 S5a（発見の偽のワーカーで動かす画面）。1 つの画面のサーバ（一時の root 1 つ、headless の Chromium 1 つ）を、元のファイルごとの
 * describe で分けて使う（`helpers/ui-server.ts` の `sharedUiServerKitOf`）。偽のワーカーの入口（一時の root の `TEST_WORKER_ENTRY`）は、ジョブを
 * 始める前に、その describe の偽のワーカー（`discovery`・`read-check`）に書き換える（どのジョブも終わりを待ってから次へ進むので、同時に動かない）。
 * 元のファイル:
 * - `discovery-functions.test.ts`（T27f・T28b。丸ごと）
 * - `scenario-autodraft-ui.test.ts`（FM2b。一部: 「registers the Server Functions and rejects the inputs that do not match the schemas」を消した）
 * - `write-stage-screens-ui.test.ts`（PL-5・PL-U・OP-2・LU-13・OP-S・OP-T。丸ごと。OP-T の拒否 2 件は、速い組の `check-approval.test.ts` に同じ確かめが
 *   ないので残した）
 * 削った場面と別の所:
 * - scenario-autodraft-ui の「スキーマに合わない入力を拒む」: 名前の一覧（`createScenarioAutoDraftsFn` がビルドにあること）は `server-guards.test.ts`
 *   の「every POST Server Function of the sources is in the build」、入力のスキーマで 400 にする仕組み（`requestOf`）は同じファイルの「rejects inputs that do
 *   not match the schemas with 400」（別の関数の表）。`ui-scenario-auto-draft` の名前は `tests/unit/control-contracts.test.ts` の一覧。下書きを作らないことは、
 *   次の場面の最初の `listScenarios` が空の確かめ。
 * 束の決まり: プロファイルの ID は元のまま（`t27f-two-origins`・`t27f-public`・`t28b-write`・`fm2b-auto`・`pl5-screens*`。重ならない）。偽のワーカーの出力先と
 * 置き場もファイルごとに別。画面のサーバの子孫（偽のワーカー）の記録は束で 1 つにし、元と同じく、サーバを止めた後に消えたことを確かめる（一番外の afterAll）。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { approvalExternalFactsOf } from '../../../src/control/approval-external-facts.js';
import { listScenarios, readScenario, revokeScenarioApproval } from '../../../src/control/approval/scenario-store.js';
import { writeScreenRowKeyOf } from '../../../src/control/approval/autodraft-shared.js';
import { approveForCheck } from '../../../src/control/approval/update-autodraft.js';
import { readLatestRuleSet } from '../../../src/control/data-rules/rule-store.js';
import { EXTERNAL_NOTIFICATION_AT_APPROVAL } from '../../../src/control/data-rules/field-evaluation.js';
import { planRuleSet, varyingFieldNamesOf } from '../../../src/control/data-rules-view.js';
import { createStartingJob, recordFinished, recordRunStarted } from '../../../src/control/job/job-store.js';
import { listReadChecks } from '../../../src/control/job/read-check-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../../src/control/store/database-path.js';
import { getProfile } from '../../../src/control/store/profile-store.js';
import { apiRequestShapeOf } from '../../../src/core/api-request-shape.js';
import { pageArtifactRelativePath } from '../../../src/core/artifact-layout.js';
import { WORKER_AUDIT_JOB_KIND } from '../../../src/core/audit-job-values.js';
import { CHECKED_WRITE_SCREENS_SCOPE } from '../../../src/core/audit-page-scope.js';
import type { RunId } from '../../../src/core/contracts.js';
import { createPageId } from '../../../src/core/ids.js';
import type { ScenarioDraftRejectionReason } from '../../../src/core/scenario-draft-rejection-reasons.js';
import type { DiscoveredCandidate, DiscoveryCandidate } from '../../../src/discovery/candidate-contracts.js';
import { classifyCandidate } from '../../../src/discovery/classify.js';
import { DISCOVERY_ARTIFACT_SCHEMA_VERSION, discoverySummaryOf, type DiscoveryDocument } from '../../../src/discovery/discovery-result.js';
import { computeCandidateDigests } from '../../../src/discovery/fingerprint.js';
import { observedSubmissionProbeOf, type SubmissionProbeInputField } from '../../../src/discovery/submission-probe-contracts.js';
import { CANDIDATE_CLASSIFICATION_CATALOG, READ_CHECK_EXPECTATION_KIND_CATALOG } from '../../../src/presentation/catalog.js';
import { formatCount, formatInteger } from '../../../src/presentation/format.js';
import {
  DRAFT_VALUE_TEXT,
  LOCAL_UI_AUDIT_TEXT,
  LOCAL_UI_AUTH_TEXT,
  LOCAL_UI_AUTO_DRAFT_TEXT,
  LOCAL_UI_DISCOVERY_TEXT,
  LOCAL_UI_JOB_CONSOLE_TEXT,
  LOCAL_UI_NEXT_STEP_TEXT,
  LOCAL_UI_READ_CHECK_TEXT,
  LOCAL_UI_TEXT,
  LOCAL_UI_WRITE_SCREENS_TEXT,
  LOCAL_UI_WRITE_STAGE_TEXT,
  READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS,
} from '../../../src/presentation/messages.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../../../tests/helpers/auth-setup-samples.js';
import { writeFakeWorker, type FakeWorkerMode, type FakeWorkerValues } from '../../../tests/helpers/fake-audit-worker.js';
import { fakeWorkerValuesOf } from '../../../tests/helpers/job-test-support.js';
import { descendantsOf, listProcesses, waitUntilExited, type ProcessIdentity } from '../../../tests/helpers/process-tree.js';
import { NO_JS_BINDING, sampleAction, sampleButton, sampleField, sampleForm } from '../../../tests/unit/discovery-candidate-samples.js';
import { writeScreenNotCheckableKindOf } from '../src/shared/write-screen-values';
import { isolationUnverifiedEvidenceRefOf } from '../src/server/isolation-evidence-ref';
import { READ_CHECK_ADVANCED_SETTINGS, openAdvancedSettings } from './helpers/advanced-settings.ts';
import { TEST_WORKER_ENTRY, rawRequest } from './helpers/local-server.ts';
import { LOAD_FAILURE_PATTERN, abortRequest, expectRequestFailedLine } from './helpers/request-failure.ts';
import { encodeServerFunctionPayload, isServerFunctionUrlOf } from './helpers/server-functions.ts';
import { createProfileInStore, saveAuthSetupRequestInStore } from './helpers/profile-store-setup.ts';
import { axeViolationsOf, expectAtMostOnePrimaryButton, primaryButtonLabelsInMain } from './helpers/screen-shape.ts';
import { waitForJobViaServerFunctions } from './helpers/server-function-job-wait.ts';
import { createUiPageKit } from './helpers/ui-page.ts';
import { createUiServerKit, sharedUiServerKitOf } from './helpers/ui-server.ts';

/** 束のサーバの準備の上限（ms）。 */
const SERVER_SETUP_TIMEOUT_MS = 120_000;
/** process が消えるのを待つ上限（ms）。 */
const PROCESS_EXIT_LIMIT_MS = 20_000;
/** ジョブを待つ間に記録した、画面のサーバの子孫（束の全部の describe。サーバを止めた後に消えたことを確かめる）。 */
const descendants: ProcessIdentity[] = [];

/** 束の 1 つのサーバ（`setUp`・`tearDown` は、ここで 1 回だけ）。 */
const serverKit = createUiServerKit();
beforeAll(() => serverKit.setUp(), SERVER_SETUP_TIMEOUT_MS);
afterAll(async () => {
  await serverKit.tearDown();
  expect(await waitUntilExited(descendants, PROCESS_EXIT_LIMIT_MS)).toEqual([]);
});

// ---------------------------------------------------------------------------------------------------------------
// 元: discovery-functions.test.ts
// ---------------------------------------------------------------------------------------------------------------
/**
 * 操作の候補と READ の確かめの Server Functions と画面を、ビルドした画面のサーバ（一時の root）で確かめる（Task 27 の設計書 4.5、4.7、4.8。T27f）。
 * 監査のワーカーは、一時の root の入口を偽のワーカー（`tests/helpers/fake-audit-worker.ts` の `discovery`・`read-check`。サイトに接続しない）に
 * 替えて動かす（本物のワーカーと Chromium での発見・READ の確かめは、`full-flow.test.ts` と `discovery-approval-secret-markers.test.ts`）。
 * - 名前の一覧・入力の検証（400）・CSRF（403）は、`server-guards.test.ts` の Server Function の表で確かめる。
 * - 開始できない理由: 公開の監査のプロファイル（`MODE_NOT_EXECUTABLE`）、定義が 0 件（`READ_CHECK_DEFINITIONS_MISSING`）。
 * - 許可 Origin が 2 つ: 同じ path の候補を、画面の Origin で区別して示す（T27c の申し送り 3）。
 * - 定義の保存の拒否の理由（秘密に見える名前、送れない欄、READ でない候補、分からない候補、版の衝突、削除した定義）を項目ごとに返す。
 * - READ の確かめの結果（定義ごとの結果、詳しい理由、`read-evidence.json` へのリンク）。
 * - 定義を作る画面（送れる欄だけ、秘密に見える欄の拒否、版の衝突。SLIM-GROUP UI-5 で `discovery-ui-flows.test.ts` から移した）。
 * 管理データ、ターゲット設定、出力先は、一時の root の中だけ。偽のワーカーはサイトに接続しない。Chromium は headless だけ。
 */
describe('discovery-functions: the candidates, the READ checks and their screens (fake worker)', () => {
  const STATUS = Object.freeze({ OK: 200 });
  /** ジョブの終わりを待つ上限と、読み直す間隔（ms）。 */
  const WAIT_LIMIT_MS = 60_000;
  const WAIT_POLL_MS = 200;
  /** 画面の操作を待つ上限（ms）。 */
  const UI_TIMEOUT_MS = 15_000;
  /** 偽のワーカーの合図の間隔（ms）。 */
  const FAKE_HEARTBEAT_INTERVAL_MS = 200;
  const FAKE_RUN_ID = 'RUN-20261012000000';
  const OTHER_RUN_ID = 'RUN-20261012000999';
  /** 2 つの許可 Origin（偽のワーカーは接続しない。値は匿名のループバック）。 */
  const ORIGIN_A = 'http://127.0.0.1:4173';
  const ORIGIN_B = 'http://127.0.0.1:4174';
  const PROFILE_ID = 't27f-two-origins';
  const PUBLIC_PROFILE_ID = 't27f-public';
  const TARGET_NAME = 't27f-fake';
  const PUBLIC_TARGET_NAME = 't27f-fake-public';
  const OUTPUT_DIRECTORY = 't27f-fake-output';
  const SCREENSHOT_DIRECTORY = process.env['T27F_SCREENSHOT_DIR'];

  /** 偽のワーカーの入口（一時の root の、画面のサーバが fork する場所）。 */
  const WORKER_ENTRY = TEST_WORKER_ENTRY;

  /** サーバの準備と Server Function の呼び出し（束の 1 つのサーバ。`helpers/ui-server.ts`）。 */
  const { started, rootOf, contextOf, cookieOf, valueOf, setUp, tearDown, idsOf } = sharedUiServerKitOf(serverKit);

  // -------------------------------------------------------------------------------------------------------------
  // 候補と成果物（分類と指紋は本物の部品で求める）
  // -------------------------------------------------------------------------------------------------------------

  const ALLOWED: ReadonlySet<string> = new Set([ORIGIN_A, ORIGIN_B]);
  const candidateOf = (discovered: DiscoveredCandidate): DiscoveryCandidate => ({
    ...discovered,
    ...classifyCandidate(discovered, { allowedOrigins: ALLOWED }),
    ...computeCandidateDigests(discovered),
  });
  const ITEMS_PATH = '/admin/items';
  /** 同じ path の、2 つの Origin の検索（READ）。 */
  const SEARCH_A = candidateOf(sampleForm({
    page: { origin: ORIGIN_A, path: ITEMS_PATH }, formMethod: 'GET', action: sampleAction(ITEMS_PATH, [], ORIGIN_A), submitterText: '検索',
    fields: [
      sampleField('q', 'search'),
      sampleField('authenticity_token', 'hidden'),
      sampleField('kept', 'text', { readonly: true }),
      sampleField('api_key'),
      sampleField('status', 'select-one', { options: ['', 'open', 'closed'] }),
      // DEF-094（T28e fix round 1）: ファイルの欄は、名前にかかわらず値を送れない。
      sampleField('attachment', 'file'),
    ],
  }));
  const SEARCH_B = candidateOf(sampleForm({
    page: { origin: ORIGIN_B, path: ITEMS_PATH }, formMethod: 'GET', action: sampleAction(ITEMS_PATH, [], ORIGIN_B), submitterText: '検索',
    fields: [sampleField('q', 'search')],
  }));
  /** 登録（CREATE。実行できない）。 */
  const CREATE = candidateOf(sampleForm({
    page: { origin: ORIGIN_A, path: '/admin/new' }, formMethod: 'POST', action: sampleAction('/admin/items', [], ORIGIN_A), submitterText: '登録',
    fields: [sampleField('name'), sampleField('authenticity_token', 'hidden')],
  }));

  const discoveryDocument = (): DiscoveryDocument => ({
    schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION,
    jobId: '__JOB_ID__',
    runId: FAKE_RUN_ID,
    startedAt: '20261012000000',
    finishedAt: '20261012000100',
    runStatus: 'COMPLETE',
    endReason: 'COMPLETED',
    maxPages: 10,
    pages: [
      { url: `${ORIGIN_A}${ITEMS_PATH}`, state: 'READ', record: { location: SEARCH_A.page, incompleteReasons: [], candidates: [SEARCH_A] }, blockedRequests: 0 },
      { url: `${ORIGIN_B}${ITEMS_PATH}`, state: 'READ', record: { location: SEARCH_B.page, incompleteReasons: [], candidates: [SEARCH_B] }, blockedRequests: 0 },
      { url: `${ORIGIN_A}/admin/new`, state: 'READ', record: { location: CREATE.page, incompleteReasons: [], candidates: [CREATE] }, blockedRequests: 0 },
      { url: `${ORIGIN_A}/admin/logout`, state: 'NOT_READ', reason: 'EXCLUDED' },
    ],
    omittedUnreadPages: 0,
  });

  /** 一時の root の監査のワーカーの入口を、偽のワーカーに替える。 */
  const installFakeWorker = (mode: FakeWorkerMode, extra: Partial<FakeWorkerValues>): void => {
    const directory = `${rootOf().root}/fake-workers/${mode}`;
    mkdirSync(directory, { recursive: true });
    const worker = writeFakeWorker(directory, mode, fakeWorkerValuesOf({ runId: FAKE_RUN_ID, otherRunId: OTHER_RUN_ID }, {
      heartbeatIntervalMs: FAKE_HEARTBEAT_INTERVAL_MS,
      ...extra,
    }));
    writeFileSync(`${rootOf().root}/${WORKER_ENTRY}`, readFileSync(worker.path, 'utf8'), 'utf8');
  };

  interface JobDetail {
    readonly jobId: string;
    readonly jobKind: string;
    readonly state: string;
    readonly failureReason: string | null;
    readonly active: boolean;
    readonly artifacts: readonly { readonly kind: string; readonly href: string }[];
  }

  /** ジョブが終わるまで待つ（その間の画面のサーバの子孫を記録する。待ち方は補助 `waitForJobViaServerFunctions`。PRE42-CC 組 UI-K2）。 */
  const waitForEnd = (jobId: string): Promise<JobDetail> => waitForJobViaServerFunctions(
    (id) => valueOf<JobDetail | null>('getAuditJobFn', 'GET', { jobId: id }),
    jobId,
    (job) => !job.active,
    {
      limitMs: WAIT_LIMIT_MS,
      stepMs: WAIT_POLL_MS,
      onPending: async () => {
        descendants.push(...descendantsOf(started().child.pid ?? 0, await listProcesses()));
      },
    },
  );

  const writeTarget = (name: string, origins: readonly string[]): string => {
    const path = `config/targets/${name}.json`;
    mkdirSync(`${rootOf().root}/config/targets`, { recursive: true });
    writeFileSync(`${rootOf().root}/${path}`, `${JSON.stringify({
      target: { id: name },
      site: { startUrl: `${origins[0] ?? ''}/admin`, allowedOrigins: [...origins] },
      crawl: { minNavigationIntervalMs: 0, maxPages: 10 },
      viewports: { stressWidths: [] },
      audit: { performance: false, accessibility: false, interactions: false, screenshots: false },
      output: { directory: OUTPUT_DIRECTORY },
    }, null, 2)}\n`, 'utf8');
    return path;
  };

  const testProfile = (profileId: string, targetConfigPath: string): Record<string, unknown> => ({
    schemaVersion: 'beaksight-profile/1',
    profileId,
    revision: 1,
    targetConfigPath,
    environment: 'TEST',
    mode: 'TEST_AUTH_PASSIVE',
    auth: 'MANUAL_SESSION',
    approvedTestOrigins: [ORIGIN_A, ORIGIN_B],
    environmentEvidenceRef: 't27f-evidence',
  });

  const authSetup = (profileId: string): Record<string, unknown> => ({
    ...FORM_NAVIGATION_SETUP_ITEMS,
    profileId,
    profileRevision: 1,
    loginStartUrl: `${ORIGIN_A}/login`,
    loginPostEndpoints: [{ origin: ORIGIN_A, path: '/login' }],
    successCondition: { pathPrefix: '/admin', selector: null },
    sessionLostCondition: { pathPrefix: null },
    excludedPaths: ['/admin/logout'],
    auditPathPrefixes: ['/admin'],
    maxLoginAttempts: 1,
    allowedIdpOrigins: [],
    automatedLogin: null,
  });

  /** 記録つきのページ（CSP の違反、console の誤り、外部への要求。CCX-16 の共通の補助）。 */
  const { openPage, screenshot, expectCleanAndClosePages, takeConsoleErrors } = createUiPageKit({
    contextOf,
    originOf: () => started().origin,
    screenshotDirectory: SCREENSHOT_DIRECTORY,
  });

  beforeAll(async () => {
    const { target, publicTarget } = await setUp(() => ({
      target: writeTarget(TARGET_NAME, [ORIGIN_A, ORIGIN_B]),
      publicTarget: writeTarget(PUBLIC_TARGET_NAME, [ORIGIN_A]),
    }));
    expect(await valueOf('createProfileFn', 'POST', { profile: testProfile(PROFILE_ID, target) })).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(rootOf(), { setup: authSetup(PROFILE_ID) })).toMatchObject({ ok: true });
    expect(await valueOf('createProfileFn', 'POST', {
      profile: {
        schemaVersion: 'beaksight-profile/1',
        profileId: PUBLIC_PROFILE_ID,
        revision: 1,
        targetConfigPath: publicTarget,
        environment: 'PUBLIC',
        mode: 'PUBLIC_PASSIVE',
        auth: 'NONE',
        approvedTestOrigins: [],
        environmentEvidenceRef: null,
      },
    })).toMatchObject({ ok: true });
  });

  afterEach(async () => {
    await expectCleanAndClosePages();
  });

  afterAll(async () => {
    await tearDown();
  });

  // -------------------------------------------------------------------------------------------------------------
  // テスト
  // -------------------------------------------------------------------------------------------------------------

  describe('T27f: why a discovery or a READ check cannot start', () => {
    it('shows MODE_NOT_EXECUTABLE for a public profile and READ_CHECK_DEFINITIONS_MISSING without definitions, and the job manager rejects the same', async () => {
      expect(await valueOf('discoveryPageFn', 'GET', { profileId: 'not-there' })).toBeNull();
      expect(await valueOf('discoveryPageFn', 'GET', { profileId: PUBLIC_PROFILE_ID })).toMatchObject({
        eligible: false,
        start: { blocker: 'MODE_NOT_EXECUTABLE' },
        latest: null,
        candidates: [],
      });
      expect(await valueOf('startDiscoveryFn', 'POST', { profileId: PUBLIC_PROFILE_ID, expectedRevision: 1 }))
        .toEqual({ ok: false, reason: 'MODE_NOT_EXECUTABLE', errorCodes: [], authSetupErrors: [] });
      expect(await valueOf('readCheckPageFn', 'GET', { profileId: PROFILE_ID })).toMatchObject({
        eligible: true,
        editable: true,
        start: { blocker: 'READ_CHECK_DEFINITIONS_MISSING' },
      });
      expect(await valueOf('startReadCheckFn', 'POST', { profileId: PROFILE_ID, expectedRevision: 1 }))
        .toEqual({ ok: false, reason: 'READ_CHECK_DEFINITIONS_MISSING', errorCodes: [], authSetupErrors: [] });
      expect(await valueOf('discoveryPageFn', 'GET', { profileId: PROFILE_ID })).toMatchObject({ eligible: true, start: { blocker: null } });

      const page = await openPage(`/discovery/${PUBLIC_PROFILE_ID}`);
      expect(await page.getByTestId('discovery-not-eligible').textContent()).toBe(LOCAL_UI_DISCOVERY_TEXT.notEligible);
      expect(await page.getByTestId('start-reason').getAttribute('data-reason')).toBe('MODE_NOT_EXECUTABLE');
      expect(await page.getByRole('button', { name: LOCAL_UI_DISCOVERY_TEXT.submit }).count()).toBe(0);
      await screenshot(page, 'f01-discovery-public-profile');
    });
  });

  describe('T27f: two allowed origins, the definition rejections, the retired profile and the results (fake worker)', () => {
    it('runs a discovery and shows the candidates of the same path apart by their origins', async () => {
      const document = discoveryDocument();
      installFakeWorker('discovery', {
        discovery: {
          outputDirectory: `${rootOf().root}/${OUTPUT_DIRECTORY}`,
          documentText: JSON.stringify(document),
          summary: { ...discoverySummaryOf(document) },
          runStatus: 'COMPLETE',
        },
      });
      const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: PROFILE_ID, expectedRevision: 1 });
      expect(job.ok).toBe(true);
      const ended = await waitForEnd(job.jobId);
      expect(ended).toMatchObject({ jobKind: 'DISCOVERY', state: 'FINISHED', failureReason: null });
      expect(ended.artifacts.map((artifact) => artifact.kind)).toEqual(['DISCOVERY_JSON']);
      const artifact = await rawRequest(started().port, ended.artifacts[0]?.href ?? '', { headers: { cookie: cookieOf() } });
      expect(artifact.status).toBe(STATUS.OK);
      expect(String(artifact.headers['content-disposition'])).toContain('attachment');

      const view = await valueOf<{
        showOrigins: boolean;
        latest: { jobId: string; result: { endReason: string; pagesRead: number; unreadReasons: unknown[] } | null } | null;
        candidates: readonly { identityDigest: string; pagePath: string; drift: string; classification: string; readCheckable: boolean;
          detail: { pageOrigin: string; fields: readonly { name: string; sendable: boolean; secretLike: boolean; options: unknown }[] } | null }[];
      }>('discoveryPageFn', 'GET', { profileId: PROFILE_ID });
      expect(view.showOrigins).toBe(true);
      expect(view.latest).toMatchObject({ jobId: job.jobId, result: { endReason: 'COMPLETED', pagesRead: 3, unreadReasons: [{ reason: 'EXCLUDED', count: 1 }] } });
      const byDigest = new Map(view.candidates.map((candidate) => [candidate.identityDigest, candidate]));
      // 今のドリフトの値（`src/control/job/discovery-index-store.ts` の `DISCOVERY_INDEX_DRIFTS`）では、見つけた候補は `SEEN`。
      expect(byDigest.get(SEARCH_A.identityDigest)).toMatchObject({ pagePath: ITEMS_PATH, drift: 'SEEN', classification: 'READ', readCheckable: true, detail: { pageOrigin: ORIGIN_A } });
      expect(byDigest.get(SEARCH_B.identityDigest)).toMatchObject({ pagePath: ITEMS_PATH, drift: 'SEEN', classification: 'READ', readCheckable: true, detail: { pageOrigin: ORIGIN_B } });
      expect(byDigest.get(CREATE.identityDigest)).toMatchObject({ classification: 'CREATE', readCheckable: false });
      // 送れる欄の判定（見える・読み取り専用でない・無効でない）と、秘密に見える名前の欄の選択肢を返さないこと。
      expect(byDigest.get(SEARCH_A.identityDigest)?.detail?.fields.map(({ name, sendable, secretLike }) => [name, sendable, secretLike])).toEqual([
        ['q', true, false],
        ['authenticity_token', false, true],
        ['kept', false, false],
        ['api_key', true, true],
        ['status', true, false],
        // DEF-094（T28e fix round 1。意図した変化）: ファイルの欄は送れない欄として示す（修正の前は「送れる」だった）。
        ['attachment', false, false],
      ]);

      // PL-5（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 2）: 画面はサイトのアドレス（Origin）を出さないので、同じ path の候補は 1 つの画面の
      // まとまりに並べる（Origin で分けるのは、上の Server Function の値と成果物）。候補の種類・送信先・実行の可否は出さず、分類の語だけ（詳しい内容の中）。
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const groups = page.getByTestId('discovery-page');
      expect(await groups.count()).toBe(2);
      const itemsGroups = page.locator(`[data-testid="discovery-page"][data-page-path="${ITEMS_PATH}"]`);
      expect(await itemsGroups.count()).toBe(1);
      expect(await itemsGroups.locator('[data-testid="discovery-candidate"]').count()).toBe(2);
      expect(await page.locator('main').textContent()).not.toContain(ORIGIN_A);
      expect(await page.locator('main').textContent()).not.toContain(ORIGIN_B);
      const create = page.locator(`[data-testid="discovery-candidate"][data-digest="${CREATE.identityDigest}"]`);
      expect(await create.getAttribute('data-classification')).toBe('CREATE');
      expect(await create.getByTestId('candidate-execution').count()).toBe(0);
      expect(await create.getByText(CANDIDATE_CLASSIFICATION_CATALOG.CREATE.label).count()).toBe(1);
      await screenshot(page, 'f02-discovery-two-origins');
    });

    it('returns the reasons of a rejected definition by item, and saves, changes and removes a definition', async () => {
      const base = { targetIdentityDigest: SEARCH_A.identityDigest, parameters: { q: 'test-value' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] };
      const create = (definition: unknown) => valueOf<Record<string, unknown>>('createReadCheckFn', 'POST', { profileId: PROFILE_ID, definition });
      expect(await create({ ...base, parameters: { q: 'x', api_key: 'y', authenticity_token: 'z', kept: 'w', attachment: 'f', unknown: 'v' } })).toEqual({
        ok: false,
        reason: 'READ_PARAMETER_SECRET_LIKE',
        errors: [
          { code: 'READ_PARAMETER_SECRET_LIKE', parameter: 'api_key' },
          { code: 'READ_PARAMETER_SECRET_LIKE', parameter: 'authenticity_token' },
          { code: 'READ_PARAMETER_NOT_ALLOWED', parameter: 'kept' },
          // DEF-094（T28e fix round 1）: ファイルの欄の値は、保存を拒む。
          { code: 'READ_PARAMETER_NOT_ALLOWED', parameter: 'attachment' },
          { code: 'READ_PARAMETER_NOT_ALLOWED', parameter: 'unknown' },
        ],
      });
      expect(await create({ ...base, targetIdentityDigest: CREATE.identityDigest, parameters: { name: 'x' } }))
        .toEqual({ ok: false, reason: 'READ_CANDIDATE_NOT_READ', errors: [{ code: 'READ_CANDIDATE_NOT_READ', parameter: null }] });
      expect(await create({ ...base, targetIdentityDigest: `sha256:${'f'.repeat(64)}` }))
        .toEqual({ ok: false, reason: 'READ_CANDIDATE_UNKNOWN', errors: [{ code: 'READ_CANDIDATE_UNKNOWN', parameter: null }] });
      expect(await create({ ...base, expectations: [] })).toMatchObject({ ok: false, reason: 'READ_CHECK_INPUT_INVALID' });
      expect(Object.keys(READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS)).toContain('READ_CHECK_PROFILE_RETIRED');

      const saved = await create(base) as { ok: boolean; readCheckId: string; revision: number };
      expect(saved).toMatchObject({ ok: true, revision: 1 });
      const changed = { ...base, parameters: { q: 'other-value', status: 'open' } };
      expect(await valueOf('updateReadCheckFn', 'POST', { readCheckId: saved.readCheckId, expectedRevision: 1, definition: changed }))
        .toEqual({ ok: true, readCheckId: saved.readCheckId, revision: 2 });
      expect(await valueOf('updateReadCheckFn', 'POST', { readCheckId: saved.readCheckId, expectedRevision: 1, definition: changed }))
        .toEqual({ ok: false, reason: 'READ_CHECK_REVISION_CONFLICT', errors: [{ code: 'READ_CHECK_REVISION_CONFLICT', parameter: null }] });
      const page = await valueOf<{ definitions: readonly { readCheckId: string; revision: number; definition: unknown; candidate: unknown }[]; start: { blocker: unknown } }>(
        'readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      expect(page.definitions).toEqual([expect.objectContaining({ readCheckId: saved.readCheckId, revision: 2, definition: changed })]);
      expect(page.start.blocker).toBeNull();

      const second = await create({ ...base, targetIdentityDigest: SEARCH_B.identityDigest }) as { readCheckId: string };
      expect(await valueOf('cancelReadCheckFn', 'POST', { readCheckId: second.readCheckId, expectedRevision: 1 })).toEqual({ ok: true });
      expect(await valueOf('cancelReadCheckFn', 'POST', { readCheckId: second.readCheckId, expectedRevision: 1 }))
        .toEqual({ ok: false, reason: 'READ_CHECK_CANCELED' });
      expect(await valueOf('updateReadCheckFn', 'POST', { readCheckId: second.readCheckId, expectedRevision: 1, definition: base }))
        .toEqual({ ok: false, reason: 'READ_CHECK_CANCELED', errors: [{ code: 'READ_CHECK_CANCELED', parameter: null }] });
      expect(await valueOf('updateReadCheckFn', 'POST', { readCheckId: 'no-such-check', expectedRevision: 1, definition: base }))
        .toEqual({ ok: false, reason: 'READ_CHECK_NOT_FOUND', errors: [{ code: 'READ_CHECK_NOT_FOUND', parameter: null }] });
    });

    it('runs the READ checks and shows the results by definition with the detail and the link to read-evidence.json', async () => {
      installFakeWorker('read-check', { readCheck: { outputDirectory: `${rootOf().root}/${OUTPUT_DIRECTORY}`, results: ['NOT_MATCHED'] } });
      const job = await valueOf<{ ok: boolean; jobId: string }>('startReadCheckFn', 'POST', { profileId: PROFILE_ID, expectedRevision: 1 });
      expect(job.ok).toBe(true);
      const ended = await waitForEnd(job.jobId);
      expect(ended).toMatchObject({ jobKind: 'READ_CHECK', state: 'FINISHED', failureReason: null });
      expect(ended.artifacts.map((artifact) => artifact.kind)).toEqual(['DISCOVERY_JSON', 'READ_EVIDENCE_JSON']);
      const view = await valueOf<{ results: readonly { jobId: string; evidenceHref: string | null; endReason: string | null;
        results: readonly { result: string; detail: string | null }[] }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      expect(view.results).toEqual([expect.objectContaining({
        jobId: job.jobId,
        evidenceHref: `/artifacts/${job.jobId}/read-evidence.json`,
        endReason: 'COMPLETED',
        results: [expect.objectContaining({ result: 'NOT_MATCHED', detail: 'EXPECTATIONS_EVALUATED' })],
      })]);
      const evidence = await rawRequest(started().port, view.results[0]?.evidenceHref ?? '', { headers: { cookie: cookieOf() } });
      expect(evidence.status).toBe(STATUS.OK);

      const jobPage = await openPage(`/jobs/${job.jobId}`);
      expect(await jobPage.getByTestId('job-kind').getAttribute('data-kind')).toBe('READ_CHECK');
      // PL-2（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 2）: 技術の文（進み具合を送らない旨）は出さず、要点の結果の 1 行と主のボタンを出す。
      expect(await jobPage.getByTestId('job-no-progress').count()).toBe(0);
      await jobPage.locator('[data-testid="job-result"][data-result="READ_CHECK_FINISHED"]').waitFor();
      expect(await jobPage.getByTestId('job-open-read-checks').count()).toBe(1);
      expect(await jobPage.getByTestId('job-progress-empty').count()).toBe(0);
      await screenshot(jobPage, 'f03-read-check-job');

      const page = await openPage(`/read-checks/${PROFILE_ID}`);
      const row = page.locator(`[data-testid="read-check-result"][data-job-id="${job.jobId}"]`).first();
      expect(await row.getAttribute('data-result')).toBe('NOT_MATCHED');
      expect(await row.getAttribute('data-detail')).toBe('EXPECTATIONS_EVALUATED');
      expect(await page.getByTestId('read-check-evidence').getAttribute('href')).toBe(`/artifacts/${job.jobId}/read-evidence.json`);
      await screenshot(page, 'f04-read-check-results');
    });

    // SLIM-GROUP UI-5（前の `discovery-ui-flows.test.ts` の定義の画面の場面を、本物のワーカーの代わりに偽のワーカーの候補で確かめる）: 定義を作る画面は、
    // 送れる欄だけを入力にする。秘密に見える名前の欄の値は、その欄に理由を出して拒む。画面を開いた後に定義が変わると、保存で版の衝突を出す。
    // 取り消したプロファイルの定義の拒否（前の場面）は、保存の部品の結合 `tests/integration/control-read-check-store.test.ts`（速い組）で確かめる。
    it('offers only the sendable fields on the definition screen, rejects a secret-like field on that field, and shows the revision conflict', async () => {
      const form = await openPage(`/read-checks/${PROFILE_ID}/new?candidate=${encodeURIComponent(SEARCH_A.identityDigest)}`);
      await form.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      const parameters = form.getByTestId('read-check-parameters');
      const offered = await parameters.locator('[data-parameter]').evaluateAll((inputs) => inputs.map((input) => input.getAttribute('data-parameter')));
      expect(offered).toEqual(expect.arrayContaining(['q', 'api_key']));
      expect(offered.filter((name) => ['authenticity_token', 'kept', 'attachment'].includes(name ?? ''))).toEqual([]);
      await parameters.getByLabel('api_key', { exact: true }).fill('test-value');
      await parameters.getByLabel('q', { exact: true }).fill('test-value');
      const expectation = form.locator('[data-testid="read-check-expectation"][data-index="0"]');
      await expectation.getByLabel(LOCAL_UI_READ_CHECK_TEXT.expectationKind, { exact: true })
        .selectOption({ label: READ_CHECK_EXPECTATION_KIND_CATALOG.ROW_COUNT_AT_LEAST.label });
      await expectation.getByLabel(LOCAL_UI_READ_CHECK_TEXT.expectationCount, { exact: true }).fill('1');
      await form.getByTestId('read-check-save').click();
      await form.getByTestId('read-check-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await form.getByTestId('read-check-rejection').getAttribute('data-reason')).toBe('READ_PARAMETER_SECRET_LIKE');
      expect(await parameters.getByLabel('api_key', { exact: true }).getAttribute('aria-invalid')).toBe('true');
      expect(await parameters.getByLabel('q', { exact: true }).getAttribute('aria-invalid')).toBe('false');
      expect(new URL(form.url()).pathname).toBe(`/read-checks/${PROFILE_ID}/new`);

      const view = await valueOf<{ definitions: readonly { readCheckId: string; revision: number; definition: unknown }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      const [current] = view.definitions;
      const edit = await openPage(`/read-checks/${PROFILE_ID}/${current?.readCheckId ?? ''}`);
      await edit.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await valueOf('updateReadCheckFn', 'POST', { readCheckId: current?.readCheckId, expectedRevision: current?.revision, definition: current?.definition }))
        .toMatchObject({ ok: true, revision: (current?.revision ?? 0) + 1 });
      await edit.getByTestId('read-check-save').click();
      await edit.getByTestId('read-check-rejection').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await edit.getByTestId('read-check-rejection').getAttribute('data-reason')).toBe('READ_CHECK_REVISION_CONFLICT');
      await screenshot(edit, 'f05-read-check-conflict');
    });

    // 定義の画面の保存の要求が届かない（通信の誤り）ときも、何も出さずに消えず、要求の誤りの 1 行を出す（共通の読み方の REQUEST_FAILED）。
    // 保存のボタンはもう一度押せ、入れた値はフォームに残り、拒否の表示は出さない。定義は保存されない。
    it('shows the request error on the READ check form when the save request fails, and keeps the entered values', async () => {
      const UNSAVED_VALUE = 'unsaved-value';
      const before = await valueOf<{ definitions: readonly { readCheckId: string; revision: number; definition: unknown }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      const [current] = before.definitions;
      if (current === undefined) {
        throw new Error('the READ check definition was not found');
      }
      const editPath = `/read-checks/${PROFILE_ID}/${current.readCheckId}`;
      const edit = await openPage(editPath);
      await edit.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      const query = edit.getByTestId('read-check-parameters').getByLabel('q', { exact: true });
      await query.fill(UNSAVED_VALUE);
      // テストだけの操作: 画面が送る保存の要求を、通信の誤りで終える（Server Function の呼び出しが例外を投げる）。
      await edit.route((url) => isServerFunctionUrlOf(idsOf(), 'updateReadCheckFn', url), abortRequest);
      const save = edit.getByTestId('read-check-save');
      await save.click();
      await expectRequestFailedLine(edit, 'read-check-form-request-failed', UI_TIMEOUT_MS, 'save');
      await expect.poll(async () => save.isDisabled(), { timeout: UI_TIMEOUT_MS }).toBe(false);
      expect(await query.inputValue()).toBe(UNSAVED_VALUE);
      expect(await edit.getByTestId('read-check-rejection').count()).toBe(0);
      expect(new URL(edit.url()).pathname).toBe(editPath);
      // 保存されていない（版も中身も、開いたときのまま）。
      const after = await valueOf<{ definitions: readonly { readCheckId: string; revision: number; definition: unknown }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      expect(after.definitions.find(({ readCheckId }) => readCheckId === current.readCheckId))
        .toEqual(expect.objectContaining({ revision: current.revision, definition: current.definition }));
      await screenshot(edit, 'f06-read-check-save-request-failed');
      await edit.close();
      // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す（ほかの誤りは、各テストの後の確かめで誤りになる）。
      expect(takeConsoleErrors(edit, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
    });

    // 定義の画面の削除（確かめのダイアログの後）の要求が届かない（通信の誤り）ときも、ダイアログを閉じて、要求の誤りの 1 行を出す。
    // 定義の画面に残り、削除の拒否の表示は出さない。定義は削除されない。
    it('shows the request error and closes the dialog when the remove request of a READ check fails, and keeps the definition', async () => {
      const before = await valueOf<{ definitions: readonly { readCheckId: string; revision: number }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      const [current] = before.definitions;
      if (current === undefined) {
        throw new Error('the READ check definition was not found');
      }
      const editPath = `/read-checks/${PROFILE_ID}/${current.readCheckId}`;
      const edit = await openPage(editPath);
      await edit.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      await openAdvancedSettings(edit, READ_CHECK_ADVANCED_SETTINGS, UI_TIMEOUT_MS);
      // テストだけの操作: 画面が送る削除の要求を、通信の誤りで終える（Server Function の呼び出しが例外を投げる）。
      await edit.route((url) => isServerFunctionUrlOf(idsOf(), 'cancelReadCheckFn', url), abortRequest);
      await edit.getByTestId('read-check-remove').click();
      const dialog = edit.getByRole('dialog', { name: LOCAL_UI_READ_CHECK_TEXT.removeDialog.title });
      await dialog.waitFor({ timeout: UI_TIMEOUT_MS });
      await dialog.getByRole('button', { name: LOCAL_UI_READ_CHECK_TEXT.removeDialog.confirm, exact: true }).click();
      await expectRequestFailedLine(edit, 'read-check-remove-request-failed', UI_TIMEOUT_MS, 'remove');
      await expect.poll(async () => dialog.isVisible(), { timeout: UI_TIMEOUT_MS }).toBe(false);
      expect(await edit.getByTestId('read-check-remove-rejection').count()).toBe(0);
      expect(new URL(edit.url()).pathname).toBe(editPath);
      // 削除されていない（定義は同じ版のまま一覧にある）。
      const after = await valueOf<{ definitions: readonly { readCheckId: string; revision: number }[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      expect(after.definitions.find(({ readCheckId }) => readCheckId === current.readCheckId)).toEqual(expect.objectContaining({ revision: current.revision }));
      await screenshot(edit, 'f07-read-check-remove-request-failed');
      await edit.close();
      // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す（ほかの誤りは、各テストの後の確かめで誤りになる）。
      expect(takeConsoleErrors(edit, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
    });

    // READ の確かめの画面の「確かめる」の要求が届かない（通信の誤り）ときも、何も出さずに消えず、要求の誤りの 1 行を出す。作業の画面へ移らず、ボタンは
    // もう一度押せ、開始の拒否の表示は出さない。作業は始まらない（定義は上の場面で作ってあり、開始の Server Function は受け付ける状態）。
    it('shows the request error on the READ check screen when the start request fails, and starts nothing', async () => {
      const before = await valueOf<{ results: readonly unknown[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      const path = `/read-checks/${PROFILE_ID}`;
      const page = await openPage(path);
      const start = page.getByTestId('read-check-start');
      await start.waitFor({ timeout: UI_TIMEOUT_MS });
      // テストだけの操作: 画面が送る開始の要求を、通信の誤りで終える（Server Function の呼び出しが例外を投げる）。
      await page.route((url) => isServerFunctionUrlOf(idsOf(), 'startReadCheckFn', url), abortRequest);
      await start.click();
      await expectRequestFailedLine(page, 'read-check-start-request-failed', UI_TIMEOUT_MS, 'start');
      await expect.poll(async () => start.isDisabled(), { timeout: UI_TIMEOUT_MS }).toBe(false);
      expect(await start.textContent()).toBe(LOCAL_UI_READ_CHECK_TEXT.submit);
      expect(await page.getByText(LOCAL_UI_READ_CHECK_TEXT.rejectedHeading, { exact: true }).count()).toBe(0);
      expect(new URL(page.url()).pathname).toBe(path);
      const after = await valueOf<{ results: readonly unknown[] }>('readCheckPageFn', 'GET', { profileId: PROFILE_ID });
      expect(after.results.length).toBe(before.results.length);
      await screenshot(page, 'f08-read-check-start-request-failed');
      await page.close();
      // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す（ほかの誤りは、各テストの後の確かめで誤りになる）。
      expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
    });
  });

  // T28b（Task 28 の設計書 2 章のユーザーの判断 1、4.5、10 章の 5）: 書き込みのモード（`TEST_APPROVED_WRITE`）のプロファイルでも、認証の設定・発見・READ の
  // 確かめを使える（画面の出し分けは、`src/control/execution-policy.ts` の判定）。プロファイルの詳細に、認証の設定と、操作の候補・READ の確かめへの
  // 動線を出す。MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 認証つきの監査も、書き込みのモードで始められるようになった（開始の
  // 確かめの理由がなく、フォームの「このモードでは監査を始められない」の案内も出さない。前は `MODE_NOT_EXECUTABLE`）。ここではジョブを始めない。
  describe('T28b: a write mode profile uses the auth setup, the discovery and the READ checks, and (MI-5) the audit', () => {
    const WRITE_PROFILE_ID = 't28b-write';

    it('saves the auth setup, offers the discovery and the READ checks, and has no reason against the audit start (MI-5)', async () => {
      const target = `config/targets/${TARGET_NAME}.json`;
      expect(await valueOf('createProfileFn', 'POST', { profile: { ...testProfile(WRITE_PROFILE_ID, target), mode: 'TEST_APPROVED_WRITE' } }))
        .toMatchObject({ ok: true });
      expect(await valueOf('getAuthSetupFn', 'GET', { profileId: WRITE_PROFILE_ID })).toMatchObject({ eligible: true, stored: null });
      expect(await valueOf('discoveryPageFn', 'GET', { profileId: WRITE_PROFILE_ID })).toMatchObject({ eligible: true, start: { blocker: 'AUTH_SETUP_MISSING' } });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: authSetup(WRITE_PROFILE_ID) })).toMatchObject({ ok: true });
      expect(await valueOf('discoveryPageFn', 'GET', { profileId: WRITE_PROFILE_ID })).toMatchObject({ eligible: true, start: { blocker: null } });
      expect(await valueOf('readCheckPageFn', 'GET', { profileId: WRITE_PROFILE_ID })).toMatchObject({
        eligible: true,
        editable: true,
        start: { blocker: 'READ_CHECK_DEFINITIONS_MISSING' },
      });
      expect(await valueOf('auditStartSummaryFn', 'GET', { profileId: WRITE_PROFILE_ID })).toMatchObject({
        mode: 'TEST_APPROVED_WRITE',
        blocker: null,
        authRequired: true,
      });

      const detail = await openPage(`/profiles/${WRITE_PROFILE_ID}`);
      // MI-3（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）・PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）: 「ログインの設定を
      // 開く」と、操作さがし・見るだけの確かめへの入口は、サイトの画面の詳しい内容の中（閉じている間は役割で探せないので、目印で探す）。
      const details = detail.getByTestId('profile-edit-advanced-settings');
      await details.waitFor({ timeout: UI_TIMEOUT_MS });
      const authSetupOpen = details.locator('[data-action="AUTH_SETUP"]');
      expect(await authSetupOpen.getAttribute('href')).toBe(`/auth-setup/${WRITE_PROFILE_ID}`);
      expect(await authSetupOpen.textContent()).toBe(LOCAL_UI_AUTH_TEXT.profileDetail.open);
      expect(await details.getByTestId('profile-open-discovery').getAttribute('href')).toBe(`/discovery/${WRITE_PROFILE_ID}`);
      expect(await details.getByTestId('profile-open-discovery').textContent()).toBe(LOCAL_UI_DISCOVERY_TEXT.profileDetail.openDiscovery);
      expect(await details.getByTestId('profile-open-read-checks').getAttribute('href')).toBe(`/read-checks/${WRITE_PROFILE_ID}`);
      expect(await details.getByTestId('profile-open-read-checks').textContent()).toBe(LOCAL_UI_DISCOVERY_TEXT.profileDetail.openReadChecks);
      // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D5。意図して直した期待。前は、手動のログインなので資格情報の動線を出さなかった）:
      // ID とパスワードの画面への入口は、詳しい内容の中の直す道としてだけ出す（要点には出さない。`credential-ui-flows.test.ts` と同じ形）。
      // MI-5: 監査を始められるので、フォームの「このモードでは監査を始められない」の案内は出さない
      // （MI-1 の D で、その案内の文言そのものをカタログから消した。`auth-display.test.ts` が確かめる）。
      expect(await detail.getByTestId('profile-summary').count()).toBe(1);
      expect(await detail.getByTestId('profile-summary').locator('[data-action="CREDENTIAL"]').count()).toBe(0);
      expect(await details.locator('[data-action="CREDENTIAL"]').count()).toBe(1);
      expect(await detail.locator('main [data-action="CREDENTIAL"]').count()).toBe(1);
      await screenshot(detail, 't28b-write-profile-detail');

      const discovery = await openPage(`/discovery/${WRITE_PROFILE_ID}`);
      expect(await discovery.getByTestId('discovery-not-eligible').count()).toBe(0);
      expect(await discovery.getByRole('button', { name: LOCAL_UI_DISCOVERY_TEXT.submit }).count()).toBe(1);

      const list = await openPage('/');
      const row = list.locator(`[data-profile-id="${WRITE_PROFILE_ID}"]`);
      await row.waitFor();
      // MI-5: 書き込みのモードでも監査を始められる。PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章、4 章の 1。前は一覧の行に「監査を始める」）: 一覧の行は
      // 「続ける」1 つで、段はサイトの画面と同じ。OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'。意図して直した期待。前は書き込みの
      // 手順へ進む `SCENARIOS` の段）: 書き込みは点検の流れの一部なので、書き込みのモードのサイトも、ほかのサイトと同じ点検の段（まだ点検がなく、手でログイン）で進む。
      expect(await row.getByRole('link', { name: LOCAL_UI_NEXT_STEP_TEXT.continue }).count()).toBe(1);
      expect(await row.getByTestId('profile-row-next').getAttribute('data-stage')).toBe('AUDIT_MANUAL_LOGIN');
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 元: scenario-autodraft-ui.test.ts
// ---------------------------------------------------------------------------------------------------------------
/**
 * FM2b（手を減らす段 2 の設計書 3A.2、3A.3。5 章の 2026-10-22 の FM2b の Blocker の判断（案 2））: 発見の画面の「シナリオの下書きを作る」と、シナリオの画面の
 * 推測の項目を、ビルドした画面のサーバ（一時の root）で確かめる。監査のワーカーは、偽のワーカー（`discovery`。サイトに接続しない）で、最後の発見のジョブ
 * （API の登録と更新の型を持つ候補と、読めた画面）を作る。
 * - ボタン: 押すと、登録の下書き・推した値の印と根拠・照合の READ の定義・入力の規則を作る。作った下書きは `DRAFT` で、副作用の確認は偽（承認・実行の許可は
 *   作らない）。もう一度押すと「既にある」。
 * - 更新は規則 F で下書きを作る（OP-2）。SPEC-4: 作成の画面・承認のダイアログは外した。
 * - シナリオの画面に、推した値のまま残る項目と根拠を出す（読むだけ）。
 * - 最後の発見の時の改訂と今の改訂が違えば、押せず、理由と次にできることを出す。
 * - すべての画面で、CSP の違反と console の誤りが 0 件、外部への要求が 0 件（サイトへの要求が出ない）。目印の値は画面に出ない。
 * 管理データ、ターゲット設定、出力先は、一時の root の中だけ。Chromium は headless だけ。
 * 束: 「registers the Server Functions and rejects the inputs that do not match the schemas」は消した（頭の注の「削った場面と別の所」）。
 */
describe('scenario-autodraft-ui: the scenario drafts made by one press (FM2b)', () => {
  const WAIT_LIMIT_MS = 60_000;
  const WAIT_POLL_MS = 200;
  const UI_TIMEOUT_MS = 15_000;
  const MAX_TAB_PRESSES = 200;
  const FAKE_HEARTBEAT_INTERVAL_MS = 200;
  const FAKE_RUN_ID = 'RUN-20261022000000';
  const OTHER_RUN_ID = 'RUN-20261022000999';
  const ORIGIN = 'http://127.0.0.1:4173';
  const API_SERVICE_ORIGIN = 'https://api.example.invalid';
  const PROFILE_ID = 'fm2b-auto';
  const OUTPUT = 'fm2b-auto-output';
  const FIRST_REVISION = 1;
  const SCREENSHOT_DIRECTORY = process.env['FM2B_SCREENSHOT_DIR'];
  const WORKER_ENTRY = TEST_WORKER_ENTRY;
  /** probe の目印（値。シナリオと画面には出ない）。 */
  const MARKERS = ['bsprobe0000000000fm2a', 'bsprobe0000000000fm2b@example.invalid'];
  const NEW_PATH = '/admin/members/new';
  const EDIT_PATH = '/admin/members/1/edit';
  /** 読めた会員の詳しい画面（照合の READ の `{id}` の型を推す元）。 */
  const DETAIL_PATH = '/admin/members/12';
  const TEMPLATE = '/admin/members/{id}';

  const text = LOCAL_UI_AUTO_DRAFT_TEXT;

  /** サーバの準備と Server Function の呼び出し（束の 1 つのサーバ。`helpers/ui-server.ts`）。 */
  const { started, rootOf, contextOf, valueOf, setUp, tearDown, idsOf } = sharedUiServerKitOf(serverKit);
  const state = { createId: '', targetPath: '' };
  /** PL-D2: 作る前に開いておいた、もう 1 つのタブ（記録しないで開き、使う場面で記録に入れる。各テストの後に閉じないため）。 */
  let otherTab: Page | undefined;

  const withControlData = <T>(use: (database: ControlDatabase) => T): T => {
    const database = openControlDatabase(resolveControlDatabasePath(rootOf().root));
    try {
      return use(database);
    } finally {
      closeControlDatabase(database);
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // 候補と成果物（分類と指紋は本物の部品で求める）
  // -------------------------------------------------------------------------------------------------------------

  const candidateOf = (discovered: DiscoveredCandidate): DiscoveryCandidate => ({
    ...discovered,
    ...classifyCandidate(discovered, { allowedOrigins: new Set([ORIGIN]) }),
    ...computeCandidateDigests(discovered),
  });
  // DEF-220（設計書 `2026-11-08-beaksight-same-origin-api-and-spa-routes-design.md` 3.1）: API はテスト用のサイト自身の Origin（承認したテストの Origin の区分
  // `APPROVED_TEST`）に置く（シナリオの画面の推しの印が、承認したテストの Origin の一覧で番号を解くことを確かめる。承認したサービスの Origin の形は単体のテスト
  // `tests/unit/api-scenario-autodraft.test.ts` が確かめる）。
  const apiButtonOf = (pagePath: string, method: 'POST' | 'PATCH', query: string): DiscoveryCandidate => {
    const shape = apiRequestShapeOf({
      method,
      resourceType: 'fetch',
      url: `${ORIGIN}/rest/v1/members?${query}`,
      origin: { kind: 'APPROVED_TEST', index: 0 },
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: { kind: 'TEXT', text: JSON.stringify({ name: MARKERS[0], email: MARKERS[1] }) },
    }, { pagePath, markers: MARKERS });
    return {
      ...candidateOf(sampleButton({ page: { origin: ORIGIN, path: pagePath }, submitterText: '保存', jsBinding: { ...NO_JS_BINDING, submitter: ['click'] } })),
      submissionProbe: observedSubmissionProbeOf({ shapes: [shape], nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0 },
        { filledFieldCount: 2, skippedFieldCount: 0 }, [
          { name: 'name', selector: '#name', type: 'text', marker: 0 },
          { name: 'email', selector: '#member-email', type: 'email', marker: 1 },
        ]),
    };
  };
  const CREATE = apiButtonOf(NEW_PATH, 'POST', 'select=*');
  const UPDATE = apiButtonOf(EDIT_PATH, 'PATCH', 'id=eq.1&select=*');

  const documentOf = (): DiscoveryDocument => ({
    schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION,
    jobId: '__JOB_ID__',
    runId: FAKE_RUN_ID,
    startedAt: '20261022000000',
    finishedAt: '20261022000100',
    runStatus: 'COMPLETE',
    endReason: 'COMPLETED',
    maxPages: 10,
    pages: [
      ...[CREATE, UPDATE].map((candidate) => ({
        url: `${candidate.page.origin}${candidate.page.path}`,
        state: 'READ' as const,
        record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] },
        blockedRequests: 0,
      })),
      { url: `${ORIGIN}${DETAIL_PATH}`, state: 'READ' as const, record: { location: { origin: ORIGIN, path: DETAIL_PATH }, incompleteReasons: [], candidates: [] }, blockedRequests: 0 },
    ],
    omittedUnreadPages: 0,
  });

  const installFakeDiscovery = (): void => {
    const directory = `${rootOf().root}/fake-workers/${OUTPUT}`;
    mkdirSync(directory, { recursive: true });
    const document = documentOf();
    const worker = writeFakeWorker(directory, 'discovery', fakeWorkerValuesOf({ runId: FAKE_RUN_ID, otherRunId: OTHER_RUN_ID }, {
      heartbeatIntervalMs: FAKE_HEARTBEAT_INTERVAL_MS,
      discovery: {
        outputDirectory: `${rootOf().root}/${OUTPUT}`,
        documentText: JSON.stringify(document),
        summary: { ...discoverySummaryOf(document) },
        runStatus: 'COMPLETE',
      },
    }));
    writeFileSync(`${rootOf().root}/${WORKER_ENTRY}`, readFileSync(worker.path, 'utf8'), 'utf8');
  };

  /** ジョブが終わるまで待つ（その間の画面のサーバの子孫を記録する。待ち方は補助 `waitForJobViaServerFunctions`。PRE42-CC 組 UI-K2）。 */
  const waitForEnd = (jobId: string): Promise<{ readonly state: string }> => waitForJobViaServerFunctions(
    (id) => valueOf<{ state: string; active: boolean } | null>('getAuditJobFn', 'GET', { jobId: id }),
    jobId,
    (job) => !job.active,
    {
      limitMs: WAIT_LIMIT_MS,
      stepMs: WAIT_POLL_MS,
      onPending: async () => {
        descendants.push(...descendantsOf(started().child.pid ?? 0, await listProcesses()));
      },
    },
  );

  const profileDocument = (revision: number): Record<string, unknown> => ({
    schemaVersion: 'beaksight-profile/1',
    profileId: PROFILE_ID,
    revision,
    targetConfigPath: state.targetPath,
    environment: 'TEST',
    mode: 'TEST_APPROVED_WRITE',
    auth: 'MANUAL_SESSION',
    approvedTestOrigins: [ORIGIN],
    approvedServiceOrigins: [API_SERVICE_ORIGIN],
    environmentEvidenceRef: 'fm2b-evidence',
  });

  const { openPage, recordPage, tabTo, screenshot, expectCleanAndClosePages, takeConsoleErrors } = createUiPageKit({
    contextOf,
    originOf: () => started().origin,
    maxTabPresses: MAX_TAB_PRESSES,
    screenshotDirectory: SCREENSHOT_DIRECTORY,
  });

  beforeAll(async () => {
    await setUp((root) => {
      state.targetPath = 'local/targets/fm2b-auto.json';
      mkdirSync(`${root.root}/local/targets`, { recursive: true });
      writeFileSync(`${root.root}/${state.targetPath}`, `${JSON.stringify({
        target: { id: PROFILE_ID },
        site: { startUrl: `${ORIGIN}/admin`, allowedOrigins: [ORIGIN] },
        crawl: { minNavigationIntervalMs: 0, maxPages: 10 },
        viewports: { stressWidths: [] },
        audit: { performance: false, accessibility: false, interactions: false, screenshots: false },
        output: { directory: OUTPUT },
      }, null, 2)}\n`, 'utf8');
    });
    // MI-F1（設計書 4.7.1 の 1）: 承認したサービスの Origin は、画面の作成の口では受けない（手動のログインの観察だけが足す）。テストの準備は、観察の後の形の
    // プロファイルを保存の部品で直接作る。
    expect(await createProfileInStore(rootOf().root, profileDocument(FIRST_REVISION))).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(rootOf(), {
      setup: {
        ...FORM_NAVIGATION_SETUP_ITEMS,
        profileId: PROFILE_ID,
        profileRevision: FIRST_REVISION,
        loginStartUrl: `${ORIGIN}/login`,
        loginPostEndpoints: [{ origin: ORIGIN, path: '/login' }],
        successCondition: { pathPrefix: '/admin', selector: null },
        sessionLostCondition: { pathPrefix: null },
        excludedPaths: ['/admin/logout'],
        auditPathPrefixes: ['/admin'],
        maxLoginAttempts: 1,
        allowedIdpOrigins: [],
        automatedLogin: null,
      },
    })).toMatchObject({ ok: true });
    installFakeDiscovery();
    const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: PROFILE_ID, expectedRevision: FIRST_REVISION });
    expect(job.ok).toBe(true);
    expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
  });

  afterEach(async () => {
    await expectCleanAndClosePages();
  });

  afterAll(async () => {
    await tearDown();
  });

  describe('FM2b: the scenario drafts made by one press on the discovery screen', () => {
    // 束: 前の「registers the Server Functions and rejects the inputs that do not match the schemas」は消した（頭の注の「削った場面と別の所」）。

    // 作る要求が届かない（通信の誤り）ときも、何も出さずに消えず、要求の誤りの 1 行を出す（共通の読み方の REQUEST_FAILED）。ボタンはもう一度押せ、
    // 作れない理由（blocker）も作った結果も出さない。要求は届かないので何も作らない（次の場面の最初の確かめも、下書きが 0 件のまま）。
    // 束: 作った後はボタンが消えるので、下書きを作る場面より前に置く。
    it('shows the request error when the request to make the drafts fails, and the button can be pressed again', async () => {
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const panel = page.getByTestId('auto-draft-panel');
      await panel.waitFor({ timeout: UI_TIMEOUT_MS });
      // テストだけの操作: 画面が送る作る要求を、通信の誤りで終える（Server Function の呼び出しが例外を投げる）。
      await page.route((url) => isServerFunctionUrlOf(idsOf(), 'createScenarioAutoDraftsFn', url), abortRequest);
      const makeButton = panel.getByTestId('auto-draft-open');
      await makeButton.click();
      await expectRequestFailedLine(page, 'scenario-autodraft-request-failed', UI_TIMEOUT_MS, 'make drafts');
      await expect.poll(async () => makeButton.isDisabled(), { timeout: UI_TIMEOUT_MS }).toBe(false);
      expect(await page.getByTestId('auto-draft-result-blocker').count()).toBe(0);
      expect(await page.getByTestId('auto-draft-result').count()).toBe(0);
      expect(withControlData((database) => listScenarios(database, PROFILE_ID))).toEqual([]);
      await screenshot(page, 'fm2b-01-request-failed');
      await page.close();
      // わざと起こした読み込みの誤りだけを、console の誤りの記録から外す（ほかの誤りは、各テストの後の確かめで誤りになる）。
      expect(takeConsoleErrors(page, LOAD_FAILURE_PATTERN).length).toBeGreaterThan(0);
    });

    // PL-U の修正の 1 回目（設計書 14.1 の判断、U3）: 確認のダイアログはなくした（1 回の押下で作る。下書きは何も送らず、書き込みの OK の前に中身を見られる）。
    // 前の「確認のダイアログに作るものを出し、やめると何も作らない」の場面は、ダイアログがないので消した。作ったものは、結果の 1 行と一覧で確かめる。
    it('makes the drafts by one press without a dialog, and tells what it made in one line and in the list', async () => {
      // PL-D2: 作る前の画面を、もう 1 つのタブで開いておく（次の場面で、このタブから押す）。
      otherTab = await contextOf()?.newPage();
      await otherTab?.goto(`${started().origin}/discovery/${PROFILE_ID}`, { waitUntil: 'networkidle' });
      await otherTab?.getByTestId('auto-draft-open').waitFor({ timeout: UI_TIMEOUT_MS });
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const panel = page.getByTestId('auto-draft-panel');
      await panel.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await panel.getByTestId('auto-draft-blocker').count()).toBe(0);
      expect(withControlData((database) => listScenarios(database, PROFILE_ID))).toEqual([]);
      await tabTo(page, panel.getByTestId('auto-draft-open'));
      await page.keyboard.press('Enter');
      const result = panel.getByTestId('auto-draft-result');
      await result.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await page.getByRole('dialog').count()).toBe(0);
      // 結果の 1 行（作った書き込みの手順の数）。一覧には、画面と「下書きを作りました」。
      expect(await result.getByTestId('auto-draft-created-count').textContent()).toBe(text.createdCount(formatInteger(1)));
      const created = result.getByTestId('auto-draft-result-create');
      expect(await created.textContent()).toContain(`${NEW_PATH}: ${text.createdStatus}`);
      // PL-5（3 章の 2）: 結果の一覧は、画面と作ったかだけ（推した ID の項目・答え合わせの型・送り方の形は出さない）。
      expect(await result.textContent()).not.toContain(TEMPLATE);
      expect(await created.getAttribute('data-status')).toBe('CREATED');
      state.createId = (await created.getAttribute('data-scenario-id')) ?? '';
      // FM2R の Minor 9: 自動の下書きが作ったシナリオの id は、推測の印の出どころの頭を持つ。
      expect(state.createId.startsWith('auto-')).toBe(true);
      // PL-5: 入れる値の決まりを付けられなかったときだけ、その 1 行を出す（付けたので出さない）。
      expect(await created.getByTestId('auto-draft-rules-failed').count()).toBe(0);
      const update = result.getByTestId('auto-draft-result-update');
      // OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D10、規則 F）: 更新の変える鍵は BeakSight が決め、登録を保存した後の文脈で、台帳（結び付く
      // 登録が 1 つ）と型を決めて、更新の下書きも保存する（前は、人が作成の画面で変える鍵を選んだ。SPEC-4 で作成の画面は外した）。
      expect(await update.getAttribute('data-status')).toBe('CREATED');
      await screenshot(page, 'fm2b-02-result');

      // 管理データ: 登録の下書きと、規則 F の更新の下書き（OP-2）。`DRAFT`、副作用の確認はすべて偽、承認の記録なし。推した規則を付け、`{id}` の型の定義を作った。
      const saved = withControlData((database) => ({
        scenarios: listScenarios(database, PROFILE_ID),
        rules: readLatestRuleSet(database, state.createId),
        readChecks: listReadChecks(database, PROFILE_ID),
      }));
      expect(saved.scenarios.map(({ state: scenarioState, current }) => [scenarioState, current.kind]).sort())
        .toEqual([['DRAFT', 'CREATE'], ['DRAFT', 'UPDATE']]);
      const scenario = saved.scenarios.find(({ scenarioId }) => scenarioId === state.createId);
      expect(Object.values(scenario?.current.sideEffectConfirmations ?? {})).toEqual([false, false, false, false]);
      expect(scenario?.lastApprovalReceiptId).toBeNull();
      expect(scenario?.current.api?.recordId).toEqual({ source: 'RESPONSE_BODY_KEY', key: 'id' });
      expect(scenario?.current.inputRuleReference).not.toBeNull();
      expect(saved.rules?.ruleSet.fieldRules.map(({ fieldName }) => fieldName)).toEqual(['email', 'name']);
      expect(saved.readChecks.map(({ definition }) => definition.targetPagePath)).toEqual([TEMPLATE]);
      // 期待の欄は、規則の後に、実行のたびに変わる欄から推して、照合の READ に結んだ（推測の印は詳細の値。PL-5: 確認の結果には出さない）。
      const read = scenario?.current.verification.readVerification;
      expect(read?.readCheckId).toBe(saved.readChecks[0]?.readCheckId);
      expect(read?.bindings).toEqual([]);
      expect((await valueOf<{ inferredItems: readonly { item: string; ground: string; value: string }[] }>('scenarioDetailPageFn', 'GET', { scenarioId: state.createId }))
        .inferredItems.find(({ item }) => item === 'READ_EXPECTATION')).toMatchObject({ ground: 'READ_EXPECTATION_FROM_VARYING_FIELD' });
      // MI-C（MI-6 の報告の片付け）: 期待の欄は、承認の前の画面と同じ判定の前提（副作用を承認のダイアログで確認する前提 `EXTERNAL_NOTIFICATION_AT_APPROVAL`）で、
      // 実行のたびに変わる欄から推す（確認のない下書きでも、メールの欄を変わる欄に数える）。
      if (scenario === undefined || saved.rules === null) {
        throw new Error('the automatic draft or its rules were not saved');
      }
      const varyingAtApproval = varyingFieldNamesOf(planRuleSet(saved.rules.ruleSet, scenario.current, scenario.evidence, undefined, {
        notificationConfirmation: EXTERNAL_NOTIFICATION_AT_APPROVAL,
      }));
      expect(varyingAtApproval).toContain('email');
      expect(read?.expectations).toEqual([{ kind: 'TEXT_CONTAINS', fieldName: scenario.current.fieldNames.find((name) => varyingAtApproval.includes(name)) }]);
      // 目印の値は、画面に出ない。
      const body = await page.content();
      for (const marker of MARKERS) {
        expect(body.includes(marker), marker).toBe(false);
      }
    });

    // PL-D2: 作った書き込みの手順が 0 個のときは、「0 個作りました」ではなく、作らなかったことが分かる 1 行を出す（作る前に開いておいたタブから押す）。
    it('tells in one line that it made nothing when the drafts were already made from another tab', async () => {
      if (otherTab === undefined) {
        throw new Error('the other tab was not opened');
      }
      await recordPage(otherTab);
      const panel = otherTab.getByTestId('auto-draft-panel');
      await tabTo(otherTab, panel.getByTestId('auto-draft-open'));
      await otherTab.keyboard.press('Enter');
      const result = panel.getByTestId('auto-draft-result');
      await result.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await result.getByTestId('auto-draft-created-count').textContent()).toBe(text.noneCreated);
      expect(await result.getByTestId('auto-draft-result-create').getAttribute('data-status')).toBe('EXISTING');
      // OP-2: 登録と、規則 F の更新の 2 つのまま（作り直さない）。
      expect(withControlData((database) => listScenarios(database, PROFILE_ID)).length).toBe(2);
    });

    it('lists the existing draft on the second press and makes nothing new', async () => {
      const preview = await valueOf<{ creates: readonly { status: string; scenarioId: string | null }[]; updates: readonly { status: string }[] }>(
        'scenarioAutoDraftPreviewFn', 'GET', { profileId: PROFILE_ID },
      );
      expect(preview.creates).toEqual([expect.objectContaining({ status: 'EXISTING', scenarioId: state.createId })]);
      // PL-5（設計書 3 章の 1）: 作ってあるときは、要点に「作ってあります」と主のボタン「書き込みの手順を見る」を出し、もう一度作るボタンは出さない。
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      await page.getByTestId('discovery-drafted').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await page.getByTestId('auto-draft-open').count()).toBe(0);
      expect(await page.getByTestId('discovery-open-scenarios').getAttribute('href')).toBe(`/scenarios/${PROFILE_ID}`);
      // 画面を通さずにもう一度作っても、既にある（何も作らない）。
      const again = await valueOf<{ ok: boolean; creates: readonly { status: string }[] }>('createScenarioAutoDraftsFn', 'POST', {
        profileId: PROFILE_ID, expectedRevision: FIRST_REVISION, discoveryJobId: (await valueOf<{ discoveryJobId: string }>('scenarioAutoDraftPreviewFn', 'GET', {
          profileId: PROFILE_ID,
        })).discoveryJobId,
      });
      expect(again).toMatchObject({ ok: true, creates: [{ status: 'EXISTING' }] });
      expect(withControlData((database) => listScenarios(database, PROFILE_ID)).length).toBe(2);
      expect(withControlData((database) => listReadChecks(database, PROFILE_ID)).length).toBe(1);
    });

    // OP-2（設計書 4.1 の D10）: 前は、作成の画面で人が変える鍵を選んで保存した。今は、自動の下書きが規則 F で決めた更新を保存する。前の作成の画面の確かめと同じ
    // 値（変える鍵、台帳、写した照合の READ、推した規則）を、保存した更新の下書きで確かめる。
    it('saved the update with the changed key chosen by rule F, the ledger, the copied READ verification and the inferred rules', async () => {
      const [templateCheck] = withControlData((database) => listReadChecks(database, PROFILE_ID));
      const updateId = withControlData((database) => listScenarios(database, PROFILE_ID)).find(({ current }) => current.kind === 'UPDATE')?.scenarioId ?? '';
      const saved = withControlData((database) => ({ scenario: readScenario(database, updateId), rules: readLatestRuleSet(database, updateId) }));
      expect(saved.scenario?.current).toMatchObject({ kind: 'UPDATE', fieldNames: ['name'], api: { ledger: { targetCreateScenarioId: state.createId } } });
      expect(saved.scenario?.state).toBe('DRAFT');
      expect(saved.rules).not.toBeNull();
      // MI-7: 保存した照合の READ は、台帳の定義の今の版と、変える鍵の「本文が含む」（結び付けは 0 件）。推した規則で、比べる欄は実行のたびに変わる値になる
      // （許可の発行の `READ_VERIFICATION_NOT_VARYING` に当たらない）。
      expect(saved.scenario?.current.verification.readVerification).toEqual({
        readCheckId: templateCheck?.readCheckId, revision: templateCheck?.revision, bindings: [], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'name' }],
      });
      if (saved.scenario === null || saved.rules === null) {
        throw new Error('the update scenario or its rules were not saved');
      }
      expect(varyingFieldNamesOf(planRuleSet(saved.rules.ruleSet, saved.scenario.current, saved.scenario.evidence))).toContain('name');
      // PL-5 の 9 の (1): 規則は保存の口が 1 回だけ付ける（付け直さない。規則の集まりは版 1 のまま）。
      expect(saved.rules.ruleSet.revision).toBe(1);
    });

    it('shows the inferred items and their grounds on the scenario screen (read only)', async () => {
      const page = await openPage(`/scenarios/${PROFILE_ID}/${state.createId}`);
      const inferred = page.getByTestId('scenario-inferred');
      // PL-5（設計書 3 章の 1）: 推した項目は、詳しい内容の中（項目の名前と印。値は出さない）。
      await inferred.waitFor({ state: 'attached', timeout: UI_TIMEOUT_MS });
      const items = await inferred.locator('li').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-item')));
      expect(items).toEqual(['RECORD_ID_KEY', 'READ_PAGE_TEMPLATE', 'READ_EXPECTATION']);
      expect(await inferred.textContent()).toContain(DRAFT_VALUE_TEXT.grounds.RECORD_ID_KEY_FROM_UPDATE_FILTER);
      // SPEC-4: 詳細の画面は読むだけ（OK のボタンとダイアログは外した。副作用の確認は一覧のチェックが兼ねる）。
      expect(await page.getByTestId('scenario-approve').count()).toBe(0);
      await screenshot(page, 'fm2b-04-inferred');
      expect((await valueOf<{ inferredItems: readonly unknown[] }>('scenarioDetailPageFn', 'GET', { scenarioId: state.createId })).inferredItems).toHaveLength(3);
    });

    it('cannot be pressed when the profile revision is not the one of the latest discovery, and tells the reason and the next step', async () => {
      expect(await valueOf('updateProfileFn', 'POST', { profile: profileDocument(FIRST_REVISION + 1), expectedRevision: FIRST_REVISION }))
        .toMatchObject({ ok: true });
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const blocker = page.getByTestId('auto-draft-blocker');
      await blocker.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await blocker.getAttribute('data-reason')).toBe('DISCOVERY_STALE');
      expect(await blocker.textContent()).toContain(text.blockers.DISCOVERY_STALE.action);
      // PL-5（設計書 4 章の 6）: 押せないボタンは出さない（理由と次にすることを要点に出す）。
      expect(await page.getByTestId('auto-draft-open').count()).toBe(0);
      await screenshot(page, 'fm2b-06-stale');
      // サーバも作らない（画面を通さない要求）。
      const before = withControlData((database) => listScenarios(database, PROFILE_ID).length);
      const preview = await valueOf<{ discoveryJobId: string | null }>('scenarioAutoDraftPreviewFn', 'GET', { profileId: PROFILE_ID });
      expect(await valueOf('createScenarioAutoDraftsFn', 'POST', {
        profileId: PROFILE_ID, expectedRevision: FIRST_REVISION + 1, discoveryJobId: preview.discoveryJobId ?? 'job-none',
      })).toEqual({ ok: false, blocker: 'DISCOVERY_STALE' });
      expect(withControlData((database) => listScenarios(database, PROFILE_ID).length)).toBe(before);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 元: write-stage-screens-ui.test.ts
// ---------------------------------------------------------------------------------------------------------------
/**
 * PL-5（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 3 章の 1、4 章の 5・6、6 章の 7、7 章、11 章の 1〜4）: 書き込みのステップの画面の形を、
 * ビルドした画面のサーバ（一時の root）と headless の Chromium（`tests/helpers/chromium.ts` の既定）で確かめる。監査のワーカーは偽のワーカー（`discovery`。
 * サイトに接続しない）で、最後の発見のジョブ（API の登録と書き換えの形を持つ候補）を作る（上の scenario-autodraft-ui の describe と同じ作り）。
 * - どの画面のどの状態でも、main の主のボタンは 1 つまで（`expectAtMostOnePrimaryButton`）、アクセシビリティの違反 0（`axeViolationsOf`）。
 * - 操作さがし: 要点は「書き込める操作が N 件見つかりました」と主のボタン「書き込みの手順を作る」。押せないボタン・候補の種類・送信先・ドリフト・分類の
 *   理由・欄の型は出さない（詳しい内容にも出さない）。
 * - 書き込みの手順: 読むだけ（SPEC-4 で OK・開始のボタンとダイアログを外した）。次にすることは一覧のチェック。要求の形・検証の指定・版・digest・ID は出さない。
 * - OP-2 の修正の 1 回目（指示書の 6）: サイトの画面の「登録・更新を試せる画面」の一覧（`WriteScreenList`）。主のボタンは 1 つまで、axe の違反 0、チェックの保存の
 *   Server Function（入れる・外す・試せない行）、画面の名前（操作さがしの見出し）、メールなどを送ることがある行の 1 行、秘密の目印が出ないこと。
 * - 人の入力なしに（押すだけで）、操作さがし → 書き込みの手順を作る → 書き込みの手順の詳細まで進む（押下の数を数える）。
 * 管理データ、ターゲット設定、出力先は、一時の root の中だけ。
 */
describe('write-stage-screens-ui: the screens of the write stage', () => {
  const STATUS = Object.freeze({ OK: 200, BAD_REQUEST: 400 });
  const WAIT_LIMIT_MS = 60_000;
  const WAIT_POLL_MS = 200;
  const UI_TIMEOUT_MS = 15_000;
  const MAX_TAB_PRESSES = 200;
  const FAKE_HEARTBEAT_INTERVAL_MS = 200;
  const FAKE_RUN_ID = 'RUN-20261022000000';
  const OTHER_RUN_ID = 'RUN-20261022000999';
  const ORIGIN = 'http://127.0.0.1:4173';
  const API_SERVICE_ORIGIN = 'https://api.example.invalid';
  const PROFILE_ID = 'pl5-screens';
  const OUTPUT = 'pl5-screens-output';
  const FIRST_REVISION = 1;
  const SCREENSHOT_DIRECTORY = process.env['PL5_SCREENSHOT_DIR'];
  const WORKER_ENTRY = TEST_WORKER_ENTRY;
  /** probe の目印（値。シナリオと画面には出ない）。 */
  const MARKERS = ['bsprobe0000000000fm2a', 'bsprobe0000000000fm2b@example.invalid'];
  const NEW_PATH = '/admin/members/new';
  const EDIT_PATH = '/admin/members/1/edit';
  /** 読めた会員の詳しい画面（照合の READ の `{id}` の型を推す元）。 */
  const DETAIL_PATH = '/admin/members/12';

  /** サーバの準備と Server Function の呼び出し（束の 1 つのサーバ。`helpers/ui-server.ts`）。 */
  const { started, rootOf, contextOf, call, valueOf, setUp, tearDown, idsOf } = sharedUiServerKitOf(serverKit);
  const state = { createId: '', targetPath: '' };

  const withControlData = <T>(use: (database: ControlDatabase) => T): T => {
    const database = openControlDatabase(resolveControlDatabasePath(rootOf().root));
    try {
      return use(database);
    } finally {
      closeControlDatabase(database);
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // 候補と成果物（分類と指紋は本物の部品で求める）
  // -------------------------------------------------------------------------------------------------------------

  const candidateOf = (discovered: DiscoveredCandidate): DiscoveryCandidate => ({
    ...discovered,
    ...classifyCandidate(discovered, { allowedOrigins: new Set([ORIGIN]) }),
    ...computeCandidateDigests(discovered),
  });
  /** probe で入れた欄（名前と目印の番号を持つものだけを使う）。 */
  type ProbeFieldSample = SubmissionProbeInputField & { readonly name: string; readonly marker: number };
  /** 登録と更新の画面の、送る欄（名前とメール）。 */
  const BASE_SENT_FIELDS: readonly ProbeFieldSample[] = [
    { name: 'name', selector: '#name', type: 'text', marker: 0 },
    { name: 'email', selector: '#member-email', type: 'email', marker: 1 },
  ];
  /** API の形のボタン（`fields` は probe で入れて本文に送った欄、`markers` は probe の目印）。 */
  const apiButtonWithFieldsOf = (
    pagePath: string,
    method: 'POST' | 'PATCH',
    query: string,
    fields: readonly ProbeFieldSample[],
    markers: readonly string[],
  ): DiscoveryCandidate => {
    const shape = apiRequestShapeOf({
      method,
      resourceType: 'fetch',
      url: `${API_SERVICE_ORIGIN}/rest/v1/members?${query}`,
      origin: { kind: 'APPROVED_API', index: 0 },
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: { kind: 'TEXT', text: JSON.stringify(Object.fromEntries(fields.map(({ name, marker }) => [name, markers[marker]]))) },
    }, { pagePath, markers: [...markers] });
    return {
      ...candidateOf(sampleButton({ page: { origin: ORIGIN, path: pagePath }, submitterText: '保存', jsBinding: { ...NO_JS_BINDING, submitter: ['click'] } })),
      submissionProbe: observedSubmissionProbeOf({ shapes: [shape], nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0 },
        { filledFieldCount: fields.length, skippedFieldCount: 0 }, fields.map((field) => ({ ...field }))),
    };
  };
  const apiButtonOf = (pagePath: string, method: 'POST' | 'PATCH', query: string): DiscoveryCandidate =>
    apiButtonWithFieldsOf(pagePath, method, query, BASE_SENT_FIELDS, MARKERS);
  /** DEF-358: 一覧の行の鍵（候補の識別と型の組）。 */
  const rowKeyOf = (candidate: DiscoveryCandidate): string => writeScreenRowKeyOf(candidate.identityDigest, candidate.submissionProbe?.shapeDigest ?? null);
  const CREATE = apiButtonOf(NEW_PATH, 'POST', 'select=*');
  const CREATE_ROW_KEY = rowKeyOf(CREATE);
  const UPDATE = apiButtonOf(EDIT_PATH, 'PATCH', 'id=eq.1&select=*');

  const documentOf = (): DiscoveryDocument => ({
    schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION,
    jobId: '__JOB_ID__',
    runId: FAKE_RUN_ID,
    startedAt: '20261022000000',
    finishedAt: '20261022000100',
    runStatus: 'COMPLETE',
    endReason: 'COMPLETED',
    maxPages: 10,
    pages: [
      ...[CREATE, UPDATE].map((candidate) => ({
        url: `${candidate.page.origin}${candidate.page.path}`,
        state: 'READ' as const,
        record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] },
        blockedRequests: 0,
      })),
      { url: `${ORIGIN}${DETAIL_PATH}`, state: 'READ' as const, record: { location: { origin: ORIGIN, path: DETAIL_PATH }, incompleteReasons: [], candidates: [] }, blockedRequests: 0 },
    ],
    omittedUnreadPages: 0,
  });

  const installFakeDiscovery = (document: DiscoveryDocument = documentOf()): void => {
    const directory = `${rootOf().root}/fake-workers/${OUTPUT}`;
    mkdirSync(directory, { recursive: true });
    const worker = writeFakeWorker(directory, 'discovery', fakeWorkerValuesOf({ runId: FAKE_RUN_ID, otherRunId: OTHER_RUN_ID }, {
      heartbeatIntervalMs: FAKE_HEARTBEAT_INTERVAL_MS,
      discovery: {
        outputDirectory: `${rootOf().root}/${OUTPUT}`,
        documentText: JSON.stringify(document),
        summary: { ...discoverySummaryOf(document) },
        runStatus: 'COMPLETE',
      },
    }));
    writeFileSync(`${rootOf().root}/${WORKER_ENTRY}`, readFileSync(worker.path, 'utf8'), 'utf8');
  };

  /** ジョブが終わるまで待つ（その間の画面のサーバの子孫を記録する。待ち方は補助 `waitForJobViaServerFunctions`。PRE42-CC 組 UI-K2）。 */
  const waitForEnd = (jobId: string): Promise<{ readonly state: string }> => waitForJobViaServerFunctions(
    (id) => valueOf<{ state: string; active: boolean } | null>('getAuditJobFn', 'GET', { jobId: id }),
    jobId,
    (job) => !job.active,
    {
      limitMs: WAIT_LIMIT_MS,
      stepMs: WAIT_POLL_MS,
      onPending: async () => {
        descendants.push(...descendantsOf(started().child.pid ?? 0, await listProcesses()));
      },
    },
  );

  const profileDocument = (revision: number): Record<string, unknown> => ({
    schemaVersion: 'beaksight-profile/1',
    profileId: PROFILE_ID,
    revision,
    targetConfigPath: state.targetPath,
    environment: 'TEST',
    mode: 'TEST_APPROVED_WRITE',
    auth: 'MANUAL_SESSION',
    approvedTestOrigins: [ORIGIN],
    approvedServiceOrigins: [API_SERVICE_ORIGIN],
    // PL-5（設計書 7 章）: 本番から切り離されているかをまだ確かめていないサイト（書き込みの OK と開始のダイアログに注意が出る）。
    environmentEvidenceRef: isolationUnverifiedEvidenceRefOf(new Date('2026-10-27T00:00:00Z')),
  });

  /** 手でログインするフォームの認証の設定（テストの準備）。 */
  const authSetupOf = (revision: number): Record<string, unknown> => ({
    ...FORM_NAVIGATION_SETUP_ITEMS,
    profileId: PROFILE_ID,
    profileRevision: revision,
    loginStartUrl: `${ORIGIN}/login`,
    loginPostEndpoints: [{ origin: ORIGIN, path: '/login' }],
    successCondition: { pathPrefix: '/admin', selector: null },
    sessionLostCondition: { pathPrefix: null },
    excludedPaths: ['/admin/logout'],
    auditPathPrefixes: ['/admin'],
    maxLoginAttempts: 1,
    allowedIdpOrigins: [],
    automatedLogin: null,
  });

  const { openPage, screenshot, expectCleanAndClosePages } = createUiPageKit({
    contextOf,
    originOf: () => started().origin,
    maxTabPresses: MAX_TAB_PRESSES,
    screenshotDirectory: SCREENSHOT_DIRECTORY,
  });

  beforeAll(async () => {
    await setUp((root) => {
      state.targetPath = 'local/targets/pl5-screens.json';
      mkdirSync(`${root.root}/local/targets`, { recursive: true });
      writeFileSync(`${root.root}/${state.targetPath}`, `${JSON.stringify({
        target: { id: PROFILE_ID },
        site: { startUrl: `${ORIGIN}/admin`, allowedOrigins: [ORIGIN] },
        crawl: { minNavigationIntervalMs: 0, maxPages: 10 },
        viewports: { stressWidths: [] },
        audit: { performance: false, accessibility: false, interactions: false, screenshots: false },
        output: { directory: OUTPUT },
      }, null, 2)}\n`, 'utf8');
    });
    // MI-F1（設計書 4.7.1 の 1）: 承認したサービスの Origin は、画面の作成の口では受けない（手動のログインの観察だけが足す）。テストの準備は、観察の後の形の
    // プロファイルを保存の部品で直接作る。
    expect(await createProfileInStore(rootOf().root, profileDocument(FIRST_REVISION))).toMatchObject({ ok: true });
    expect(await saveAuthSetupRequestInStore(rootOf(), { setup: authSetupOf(FIRST_REVISION) })).toMatchObject({ ok: true });
    installFakeDiscovery();
    const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: PROFILE_ID, expectedRevision: FIRST_REVISION });
    expect(job.ok).toBe(true);
    expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
  });

  afterEach(async () => {
    await expectCleanAndClosePages();
  });

  afterAll(async () => {
    await tearDown();
  });


  const stageText = LOCAL_UI_WRITE_STAGE_TEXT;
  /** 押した数（人の入力なしに進むことの確かめ。押下だけを数える）。 */
  let presses = 0;
  const press = async (target: { click: () => Promise<void> }): Promise<void> => {
    presses += 1;
    await target.click();
  };

  /** 画面の形（主のボタンは 1 つまで、アクセシビリティの違反 0）。 */
  const expectScreenShape = async (page: Page, label: string): Promise<void> => {
    await expectAtMostOnePrimaryButton(page);
    expect(await axeViolationsOf(page), label).toEqual([]);
  };

  /** 画面に出さない技術の値（3 章の 2）が本文にないか。 */
  const expectNoTechnicalValues = async (page: Page, values: readonly string[]): Promise<void> => {
    const shown = (await page.locator('main').textContent()) ?? '';
    for (const value of values) {
      expect(shown.includes(value), value).toBe(false);
    }
  };

  // PL-U（設計書 14.1 の U4）: 書き込みの手順が 0 件の一覧は行き止まりにしない。主のボタン「書き込みの手順を作る」は、操作さがしの結果があれば下書きを作り
  // （操作さがしの画面と同じ部品とダイアログ）、使える結果がなければ操作さがしを始める。
  describe('PL-U: the empty list of the write steps', () => {
    it('offers one primary button "make the write steps" that makes the drafts from the discovery result (the same part as the discovery screen)', async () => {
      const page = await openPage(`/scenarios/${PROFILE_ID}`);
      await page.getByTestId('scenario-none').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(page)).toEqual([stageText.discovery.createDrafts]);
      await expectScreenShape(page, 'empty list');
      // ここでは押さない（押すと下書きを作る。作るのは、次の操作さがしから押すだけで進む確かめ。ボタンは操作さがしの画面と同じ部品）。
      expect(await page.getByRole('main').getByTestId('auto-draft-open').count()).toBe(1);
      expect(withControlData((database) => listScenarios(database, PROFILE_ID))).toEqual([]);
    });

  });

  describe('PL-5: the screens of the write stage (the shape of the screen 3, the safety texts 7)', () => {
    it('shows the found write operations and one primary button "make the write steps" on the discovery screen, and no technical values', async () => {
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const summary = page.getByTestId('discovery-summary');
      await summary.waitFor({ timeout: UI_TIMEOUT_MS });
      // 登録の形と書き換えの形の 2 つ。
      expect(await summary.getByTestId('discovery-found').textContent()).toBe(stageText.discovery.found(formatCount(2)));
      expect(await primaryButtonLabelsInMain(page)).toEqual([stageText.discovery.createDrafts]);
      // 押せない「下書きを作る」は出さない。候補の表（種類・送信先・ドリフト・分類の理由・欄の型）は出さない。
      expect(await page.locator('main button[disabled]').count()).toBe(0);
      for (const testId of ['candidate-drift', 'candidate-fields', 'candidate-execution', 'candidate-create-read-check', 'candidate-create-scenario']) {
        expect(await page.getByTestId(testId).count(), testId).toBe(0);
      }
      await expectNoTechnicalValues(page, ['/rest/v1/members', 'PATCH', 'POST', 'sha256:', API_SERVICE_ORIGIN]);
      await expectScreenShape(page, 'discovery');
      await screenshot(page, 'pl5-01-discovery');
    });

    // SPEC-4（設計書 `2026-11-14-beaksight-slim-and-simplify-design.md` 5.1）: 書き込みの手順の詳細は読むだけ（OK・開始のボタンとダイアログは外した）。試すかは
    // サイトの画面の一覧のチェックで決める（OP-2 の場面）。
    it('goes from the discovery to the read-only detail of the write steps by presses only, which tells to check on the site screen', async () => {
      presses = 0;
      const page = await openPage(`/discovery/${PROFILE_ID}`);
      const summary = page.getByTestId('discovery-summary');
      await summary.waitFor({ timeout: UI_TIMEOUT_MS });
      // PL-U の修正の 1 回目（設計書 14.1 の判断、U3）: 確認のダイアログはなく、1 回の押下で作る。作ったものは結果の 1 行で知らせる。
      await press(summary.getByRole('button', { name: stageText.discovery.createDrafts, exact: true }));
      await summary.getByTestId('auto-draft-created-count').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await page.getByRole('dialog').count()).toBe(0);
      // 作った後の要点: 書き込みの手順は作ってある。主のボタンは「書き込みの手順を見る」。
      await summary.getByTestId('discovery-drafted').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(page)).toEqual([stageText.discovery.openScenarios]);
      await expectScreenShape(page, 'discovery after the drafts');
      // OP-2（D10）: 自動の下書きは更新も保存するので、登録の書き込みの手順を種類で選ぶ（一覧の順は ID の順で、決まっていない）。
      const scenario = withControlData((database) => listScenarios(database, PROFILE_ID)).find(({ current }) => current.kind === 'CREATE');
      if (scenario === undefined) {
        throw new Error('the automatic draft was not made');
      }
      state.createId = scenario.scenarioId;
      await press(summary.getByRole('link', { name: stageText.discovery.openScenarios, exact: true }));
      // 書き込みの手順の一覧: 作った 1 つの書き込みの手順を開く。
      await page.waitForURL(new RegExp(`/scenarios/${PROFILE_ID}$`, 'u'), { timeout: UI_TIMEOUT_MS });
      await expectScreenShape(page, 'scenario list');
      await press(page.locator(`[data-testid="scenario-row"][data-scenario-id="${state.createId}"]`).getByRole('link').first());

      // 書き込みの手順の詳細: 読むだけ（押すボタンはない）。次にすることは、サイトの画面の一覧でチェックすること。要求の形・検証の指定・版・digest・ID は出さない。
      const detail = page.getByTestId('scenario-summary');
      await detail.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(page)).toEqual([]);
      expect(await detail.getByTestId('scenario-next-check').textContent()).toBe(stageText.scenario.nextCheck);
      expect(await page.getByRole('dialog').count()).toBe(0);
      for (const testId of ['scenario-request', 'scenario-verification-section', 'scenario-history', 'scenario-revisions', 'scenario-api-shape']) {
        expect(await page.getByTestId(testId).count(), testId).toBe(0);
      }
      await expectNoTechnicalValues(page, [state.createId, 'sha256:', '/rest/v1/members', API_SERVICE_ORIGIN]);
      await expectScreenShape(page, 'scenario detail');
      await screenshot(page, 'pl5-02-scenario-draft');
      // 押下の数: 作る・書き込みの手順を見る・開くの 3（入力は 0）。
      expect(presses).toBe(3);
    });

    // OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D10）: 更新の変える欄は BeakSight が決め、自動の下書きが更新の下書きも保存する（前は、案内の
    // リンクから更新の作成の画面を開き、人が選んだ）。更新の作成の画面はふだんの流れから外したので、保存した更新の書き込みの手順の画面で、同じ形を確かめる。
    it('shows the saved update of rule F, the list of the made data and the optional READ check screen in the same shape', async () => {
      const updateId = withControlData((database) => listScenarios(database, PROFILE_ID)).find(({ current }) => current.kind === 'UPDATE')?.scenarioId;
      if (updateId === undefined) {
        throw new Error('the update saved by the automatic draft was not found');
      }
      const form = await openPage(`/scenarios/${PROFILE_ID}/${updateId}`);
      await form.locator('h1.page-title').waitFor({ timeout: UI_TIMEOUT_MS });
      // 更新の答え合わせは、保存の口が登録から写した（画面は 1 行だけ。中身と選ぶ所は出さない）。
      expect(await form.getByTestId('scenario-verification-copied').textContent()).toBe(stageText.scenario.verificationCopied);
      expect(await form.getByTestId('scenario-read-from-ledger').count()).toBe(0);
      await expectNoTechnicalValues(form, ['sha256:', API_SERVICE_ORIGIN]);
      await expectScreenShape(form, 'saved update of rule F');

      const ledger = await openPage(`/ledger/${PROFILE_ID}`);
      await ledger.getByTestId('ledger').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await ledger.getByTestId('ledger-count').textContent()).toBe(stageText.ledger.none);
      await expectScreenShape(ledger, 'ledger');

      const readChecks = await openPage(`/read-checks/${PROFILE_ID}`);
      await readChecks.getByTestId('read-check-summary').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await readChecks.getByTestId('read-check-optional').textContent()).toBe(stageText.readChecks.optional);
      await expectScreenShape(readChecks, 'read checks');
      await screenshot(readChecks, 'pl5-05-read-checks');
    });

    // PL-5 の修正の 1 回目（設計書 3 章の 1・2）: 見るだけの確かめの作成と定義の画面も、要点（入力と主のボタン 1 つ）と詳しい内容 1 つ。何回目の変更か・送信先・
    // digest・ID は出さない。削除（取り消せない操作）は詳しい内容の中。
    it('shows the new and the definition screens of a READ check in the same shape', async () => {
      const created = await openPage(`/read-checks/${PROFILE_ID}/new?target=PAGE`);
      await created.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(created)).toEqual([LOCAL_UI_READ_CHECK_TEXT.save]);
      await expectNoTechnicalValues(created, ['sha256:', API_SERVICE_ORIGIN]);
      await expectScreenShape(created, 'new READ check');

      const [definition] = withControlData((database) => listReadChecks(database, PROFILE_ID));
      if (definition === undefined) {
        throw new Error('the READ check made by the draft was not found');
      }
      const edit = await openPage(`/read-checks/${PROFILE_ID}/${definition.readCheckId}`);
      await edit.getByTestId('read-check-form').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(edit)).toEqual([LOCAL_UI_READ_CHECK_TEXT.save]);
      // 削除は詳しい内容の中（閉じている間は見えない）。
      expect(await edit.getByTestId('read-check-remove').isVisible()).toBe(false);
      expect(await edit.getByTestId(READ_CHECK_ADVANCED_SETTINGS).count()).toBe(1);
      await expectNoTechnicalValues(edit, [definition.readCheckId, 'sha256:', LOCAL_UI_TEXT.profileForm.revisionText(definition.revision)]);
      await expectScreenShape(edit, 'READ check definition');
      await screenshot(edit, 'pl5-06-read-check-definition');
    });
  });

  // PL-U（14.1 の U4）: 操作さがしの結果がまだないサイト（別のサイト。同じ偽のワーカーの出力先を使うので、ほかの確かめの後に置く）。
  describe('PL-U: the empty list of the write steps without a discovery result', () => {
    it('starts the discovery from the empty list when there is no discovery result yet', async () => {
      const otherId = `${PROFILE_ID}-empty`;
      const otherPath = `local/targets/${otherId}.json`;
      writeFileSync(`${rootOf().root}/${otherPath}`, readFileSync(`${rootOf().root}/${state.targetPath}`, 'utf8').replace(`"id": "${PROFILE_ID}"`, `"id": "${otherId}"`), 'utf8');
      expect(await createProfileInStore(rootOf().root, { ...profileDocument(FIRST_REVISION), profileId: otherId, targetConfigPath: otherPath }))
        .toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: { ...authSetupOf(FIRST_REVISION), profileId: otherId } })).toMatchObject({ ok: true });
      const page = await openPage(`/scenarios/${otherId}`);
      await page.getByTestId('scenario-none').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await primaryButtonLabelsInMain(page)).toEqual([stageText.discovery.createDrafts]);
      await expectScreenShape(page, 'empty list without a discovery');
      await page.getByRole('main').getByRole('button', { name: stageText.discovery.createDrafts, exact: true }).click();
      await page.waitForURL(/\/jobs\/[a-z0-9-]+$/u, { timeout: UI_TIMEOUT_MS });
      const jobId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(await valueOf<{ jobKind: string; profileId: string }>('getAuditJobFn', 'GET', { jobId })).toMatchObject({ jobKind: 'DISCOVERY', profileId: otherId });
      expect(await waitForEnd(jobId)).toMatchObject({ state: 'FINISHED' });
    });
  });

  // -------------------------------------------------------------------------------------------------------------
  // OP-2 の修正の 1 回目（指示書の 6。設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'、4.1.2 の「チェックの保存」）: サイトの画面の一覧
  // -------------------------------------------------------------------------------------------------------------

  /** 値を読めない秘密に見える見えない欄のある登録の画面（フォームの形。その画面では作れないので、チェックできない行）。 */
  const STAFF_NEW_PATH = '/admin/staff/new';
  const STAFF_CREATE = candidateOf(sampleForm({
    page: { origin: ORIGIN, path: STAFF_NEW_PATH },
    action: sampleAction('/admin/staff', [], ORIGIN),
    submitterText: '登録',
    fields: [sampleField('name', 'text', { required: true }), sampleField('api_key', 'hidden', { hasValue: true })],
  }));
  /** 一覧の行の名前（操作さがしで記録した見出し）。 */
  const MEMBER_SCREEN_NAME = '会員の登録';

  /** 一覧の確かめの操作さがしの結果（API の登録と更新、読めた会員の画面、チェックできないフォームの登録。登録の画面は見出しを持つ）。 */
  const listDocumentOf = (): DiscoveryDocument => {
    const base = documentOf();
    const pages = base.pages.map((page) => (page.state === 'READ' && page.record.location?.path === NEW_PATH
      ? { ...page, record: { ...page.record, screenName: { heading: MEMBER_SCREEN_NAME, title: 'members' } } }
      : page));
    return {
      ...base,
      pages: [...pages, {
        url: `${ORIGIN}${STAFF_NEW_PATH}`, state: 'READ', record: { location: STAFF_CREATE.page, incompleteReasons: [], candidates: [STAFF_CREATE] }, blockedRequests: 0,
      }],
    };
  };

  interface WriteScreenRowValue {
    readonly rowKey: string;
    readonly screenName: string | null;
    readonly mayNotify: boolean;
    readonly state: string;
    readonly notCheckableReason: string | null;
  }

  describe('OP-2 fix round 1: the list of the screens to try the create and the update on the site screen', () => {
    const LIST_PROFILE_ID = `${PROFILE_ID}-list`;
    const rowsOf = async (): Promise<readonly WriteScreenRowValue[]> =>
      (await valueOf<{ rows: readonly WriteScreenRowValue[] } | null>('writeScreensFn', 'GET', { profileId: LIST_PROFILE_ID }))?.rows ?? [];
    const scenarioStatesOf = (): readonly (readonly [string, string])[] => withControlData((database) => listScenarios(database, LIST_PROFILE_ID))
      .map(({ current, state: scenarioState }): readonly [string, string] => [current.kind, scenarioState])
      .sort((left, right) => left.join().localeCompare(right.join()));

    beforeAll(async () => {
      const listPath = `local/targets/${LIST_PROFILE_ID}.json`;
      writeFileSync(`${rootOf().root}/${listPath}`, readFileSync(`${rootOf().root}/${state.targetPath}`, 'utf8').replace(`"id": "${PROFILE_ID}"`, `"id": "${LIST_PROFILE_ID}"`), 'utf8');
      expect(await createProfileInStore(rootOf().root, { ...profileDocument(FIRST_REVISION), profileId: LIST_PROFILE_ID, targetConfigPath: listPath }))
        .toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: { ...authSetupOf(FIRST_REVISION), profileId: LIST_PROFILE_ID } })).toMatchObject({ ok: true });
      installFakeDiscovery(listDocumentOf());
      const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: LIST_PROFILE_ID, expectedRevision: FIRST_REVISION });
      expect(job.ok).toBe(true);
      expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
    });

    it('shows the rows with the screen name, the line about mails and the reason of a row that cannot be checked, in the shape of the screen', async () => {
      const page = await openPage(`/profiles/${LIST_PROFILE_ID}`);
      const list = page.getByTestId('write-screens');
      await list.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await list.getByTestId('write-screens-intro').textContent()).toBe(LOCAL_UI_WRITE_SCREENS_TEXT.intro);
      const member = list.locator('[data-testid="write-screen-row"]').filter({ hasText: MEMBER_SCREEN_NAME });
      expect(await member.count()).toBe(1);
      expect(await member.getAttribute('data-state')).toBe('CHECKABLE');
      // 判断 1: メールなどを送ることがある画面には、その 1 行（チェックがその確認を兼ねる）。
      expect(await member.getByTestId('write-screen-may-notify').textContent()).toBe(LOCAL_UI_WRITE_SCREENS_TEXT.mayNotify);
      expect(await member.getByTestId('write-screen-check').isEnabled()).toBe(true);
      // 試せない行: チェックできず、理由の 1 行（名前が取れないので、やさしい形の 1 行）。
      const staff = list.locator('[data-testid="write-screen-row"][data-state="NOT_CHECKABLE"]');
      expect(await staff.count()).toBe(1);
      // OP-G（指示書の 7）: 名前が取れない行は、英字の path の語を出さず「登録の画面（1）」の形（名前のない行の中の順）。
      expect(await staff.textContent()).toContain(LOCAL_UI_WRITE_SCREENS_TEXT.unnamedScreen('1'));
      expect(await staff.textContent()).not.toContain('staff');
      expect(await staff.getByTestId('write-screen-check').isDisabled()).toBe(true);
      expect(await staff.getByTestId('write-screen-state').textContent()).toBe(LOCAL_UI_WRITE_SCREENS_TEXT.states.NOT_CHECKABLE);
      // OP-2 の修正の 2 回目（判断 2）: 理由ごとのやさしい 1 行（秘密に見える欄）。チェックできない行には、更新の 1 行を出さない。
      expect(await staff.getByTestId('write-screen-not-checkable-reason').textContent()).toBe(LOCAL_UI_WRITE_SCREENS_TEXT.notCheckable.SECRET_FIELD);
      // OP-L（L3）: 理由のコードは、文に出さず、行の属性に残す（次の点検で原因が分かるように）。コードは、やさしい 1 行の種類と同じ振り分けに当たる。
      const reasonCode = await staff.getByTestId('write-screen-not-checkable-reason').getAttribute('data-reason');
      expect(reasonCode).toMatch(/^SCENARIO_[A-Z_]+$/u);
      expect(writeScreenNotCheckableKindOf(reasonCode as ScenarioDraftRejectionReason)).toBe('SECRET_FIELD');
      expect(((await staff.textContent()) ?? '').includes(String(reasonCode))).toBe(false);
      expect(await staff.getByTestId('write-screen-update-state').count()).toBe(0);
      // 更新の画面（候補）がある行は、更新の 1 行を出さない（チェックすると、登録と更新を試す）。
      expect(await member.getByTestId('write-screen-update-state').count()).toBe(0);
      expect(await member.getByTestId('write-screen-not-checkable-reason').count()).toBe(0);
      // 一覧に、アドレスの path・技術の値・秘密の目印は出さない（サイトの画面の本文にも、path・digest・目印はない）。
      const listText = (await list.textContent()) ?? '';
      for (const value of [NEW_PATH, STAFF_NEW_PATH, 'sha256:', API_SERVICE_ORIGIN, ...MARKERS]) {
        expect(listText.includes(value), value).toBe(false);
      }
      await expectNoTechnicalValues(page, [NEW_PATH, STAFF_NEW_PATH, 'sha256:', ...MARKERS]);
      await expectScreenShape(page, 'site screen with the list');
      await screenshot(page, 'op2-01-write-screens');
    });

    it('saves the check at once: approves the create and the update of the screen, and revokes them when the check is taken off', async () => {
      const page = await openPage(`/profiles/${LIST_PROFILE_ID}`);
      const member = page.getByTestId('write-screens').locator('[data-testid="write-screen-row"]').filter({ hasText: MEMBER_SCREEN_NAME });
      await member.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(scenarioStatesOf()).toEqual([]);
      // 入れる: ボタンもダイアログもなく、その場で保存する（下書き・承認を 1 回で）。チェックの欄は、保存の後のサーバの値で描く（押した直後は変わらない）ので、
      // 押して、保存の後の状態を待つ。
      await member.getByTestId('write-screen-check').click();
      await expect.poll(() => member.getAttribute('data-state'), { timeout: UI_TIMEOUT_MS }).toBe('CHECKED');
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(await member.getByTestId('write-screen-rejection').count()).toBe(0);
      expect(scenarioStatesOf()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
      // チェックの保存は、副作用の確認を兼ねる（承認した版は 4 項目を確かめた版）。
      for (const scenario of withControlData((database) => listScenarios(database, LIST_PROFILE_ID))) {
        expect(Object.values(scenario.current.sideEffectConfirmations)).toEqual([true, true, true, true]);
      }
      expect((await rowsOf()).find(({ screenName }) => screenName === MEMBER_SCREEN_NAME)).toMatchObject({ state: 'CHECKED', mayNotify: true });
      await expectScreenShape(page, 'site screen after the check');
      await screenshot(page, 'op2-02-write-screen-checked');
      // 外す: 承認を取り消す（次の点検から書き込まない）。
      await member.getByTestId('write-screen-check').click();
      await expect.poll(() => member.getAttribute('data-state'), { timeout: UI_TIMEOUT_MS }).toBe('CHECKABLE');
      expect(scenarioStatesOf()).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
      // もう一度入れると、同じ手順を承認し直す（作り直さない）。
      await member.getByTestId('write-screen-check').click();
      await expect.poll(() => member.getAttribute('data-state'), { timeout: UI_TIMEOUT_MS }).toBe('CHECKED');
      expect(scenarioStatesOf()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    });

    // OP-F（OP-REV2 の m-1）: チェックの保存は、画面が描いたときの「知らせを送ることがある」の 1 行（`mayNotifyShown`）を受け取る。サーバの今の値と違えば（古い画面から
    // 保存した）、利用者が見ていない 1 行を根拠にしないので、更新は承認せず、登録だけを承認する。
    it('approves only the create when the screen did not show the line about notifications that the server has now', async () => {
      const member = (await rowsOf()).find(({ screenName }) => screenName === MEMBER_SCREEN_NAME);
      expect(member).toMatchObject({ mayNotify: true });
      const rowKey = member?.rowKey ?? '';
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey, checked: false })).toEqual({ ok: true });
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey, checked: true, mayNotifyShown: false })).toEqual({ ok: true });
      expect(scenarioStatesOf()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'REVOKED']]);
      // 画面が 1 行を出していたなら、更新も承認する。
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey, checked: false })).toEqual({ ok: true });
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey, checked: true, mayNotifyShown: true })).toEqual({ ok: true });
      expect(scenarioStatesOf()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    });

    it('rejects the check of a row that cannot be tried, and makes nothing for it; the answers carry no secret marker', async () => {
      const before = scenarioStatesOf();
      const staff = (await rowsOf()).find(({ state: rowState }) => rowState === 'NOT_CHECKABLE');
      expect(staff?.notCheckableReason).not.toBeNull();
      const rejected = await call('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey: staff?.rowKey ?? '', checked: true });
      expect(rejected.response.status).toBe(STATUS.OK);
      expect(rejected.value).toEqual({ ok: false, reason: 'SCREEN_NOT_DRAFTABLE' });
      expect(scenarioStatesOf()).toEqual(before);
      // 一覧の値と保存の答えに、probe の目印（送る値）と技術の値はない。
      const listed = await call('writeScreensFn', 'GET', { profileId: LIST_PROFILE_ID });
      for (const body of [listed.response.body, rejected.response.body]) {
        for (const value of [...MARKERS, API_SERVICE_ORIGIN, NEW_PATH]) {
          expect(body.includes(value), value).toBe(false);
        }
      }
      // 形の違う入力は、スキーマで拒む（保存しない）。
      expect((await call('saveWriteScreenCheckFn', 'POST', { profileId: LIST_PROFILE_ID, rowKey: staff?.rowKey ?? '' })).response.status).toBe(STATUS.BAD_REQUEST);
    });
  });

  // LU-13 fix round 1（設計書 `2026-11-02-beaksight-list-row-update-design.md` 4.0 の D3、5.6）: 一覧の画面の行の「編集」が名前のないアイコンだけで、その窓の中の
  // 保存が更新の形（`id=eq.1` の PATCH）だった画面。名前のない開き手の更新は扱わない（型の案を作らない）ので、行の更新の 1 行は今の `NOT_DECIDABLE` のまま、
  // 文だけを「この画面の更新は自動で扱えません。」にする。理由の値は画面に出さない。
  describe('LU-13 fix round 1: the row of a screen whose update opens only from an icon without a name', () => {
    const UNNAMED_PROFILE_ID = `${PROFILE_ID}-unnamed`;
    const MEMBER_LIST_PATH = '/admin/members';
    const unnamedOpenerUpdateOf = (): DiscoveryCandidate => {
      const base = apiButtonOf(MEMBER_LIST_PATH, 'PATCH', 'id=eq.1&select=*');
      const probe = base.submissionProbe;
      if (probe === undefined) {
        throw new Error('the probe is missing');
      }
      const shape = probe.shape;
      if (shape === null) {
        throw new Error('the shape is missing');
      }
      return {
        ...base,
        submissionProbe: observedSubmissionProbeOf({ shapes: [shape], nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0 },
          { filledFieldCount: BASE_SENT_FIELDS.length, skippedFieldCount: 0 }, BASE_SENT_FIELDS.map((field) => ({ ...field })), [],
          { identityDigest: `sha256:${'a'.repeat(64)}`, hasName: false, openerWords: [] }),
      };
    };
    const unnamedDocumentOf = (): DiscoveryDocument => {
      const base = documentOf();
      const update = unnamedOpenerUpdateOf();
      return {
        ...base,
        pages: [
          // 更新の画面（`/1/edit`）は除く（更新は一覧の行の名前のない開き手からだけ）。
          ...base.pages.filter(({ url }) => url !== `${ORIGIN}${EDIT_PATH}`),
          { url: `${ORIGIN}${MEMBER_LIST_PATH}`, state: 'READ' as const, record: { location: update.page, incompleteReasons: [], candidates: [update] }, blockedRequests: 0 },
        ],
      };
    };

    beforeAll(async () => {
      const listPath = `local/targets/${UNNAMED_PROFILE_ID}.json`;
      writeFileSync(`${rootOf().root}/${listPath}`, readFileSync(`${rootOf().root}/${state.targetPath}`, 'utf8').replace(`"id": "${PROFILE_ID}"`, `"id": "${UNNAMED_PROFILE_ID}"`), 'utf8');
      expect(await createProfileInStore(rootOf().root, { ...profileDocument(FIRST_REVISION), profileId: UNNAMED_PROFILE_ID, targetConfigPath: listPath }))
        .toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: { ...authSetupOf(FIRST_REVISION), profileId: UNNAMED_PROFILE_ID } })).toMatchObject({ ok: true });
      installFakeDiscovery(unnamedDocumentOf());
      const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: UNNAMED_PROFILE_ID, expectedRevision: FIRST_REVISION });
      expect(job.ok).toBe(true);
      expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
    });

    it('keeps the NOT_DECIDABLE line and says that the update of the screen cannot be handled automatically', async () => {
      const rows = (await valueOf<{ rows: readonly (WriteScreenRowValue & { readonly updateState: string | null; readonly updateOpenerUnnamedOnly: boolean })[] } | null>(
        'writeScreensFn', 'GET', { profileId: UNNAMED_PROFILE_ID }))?.rows ?? [];
      const row = rows.find(({ rowKey }) => rowKey === CREATE_ROW_KEY);
      expect(row).toMatchObject({ state: 'CHECKABLE', updateState: 'NOT_DECIDABLE', updateOpenerUnnamedOnly: true });
      const page = await openPage(`/profiles/${UNNAMED_PROFILE_ID}`);
      const list = page.getByTestId('write-screens');
      await list.waitFor({ timeout: UI_TIMEOUT_MS });
      const line = list.locator('[data-testid="write-screen-row"]').first().getByTestId('write-screen-update-state');
      expect(await line.textContent()).toBe(LOCAL_UI_WRITE_SCREENS_TEXT.updateOpenerUnnamed);
      expect(await line.getAttribute('data-state')).toBe('NOT_DECIDABLE');
      await expectNoTechnicalValues(page, [MEMBER_LIST_PATH, 'sha256:', ...MARKERS]);
      await expectScreenShape(page, 'site screen with the row whose update opens from an icon without a name');
    });
  });

  // -------------------------------------------------------------------------------------------------------------
  // OP-S（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'、4.1.9 の R1 と OP-REV6 の I-1）: チェックを入れたときは、その画面の書き込みの手順を、
  // 最後の操作さがしと今の自動の下書きの決まりで作り直す。中身が違えば新しい版にして、その版を承認する。同じなら、承認だけを行う（版を上げない）。
  // 本物のテスト環境の事実: 前の決まりで作った手順（推した詳細の画面での答え合わせ）は、チェックを入れ直しても承認だけが新しくなり、一覧の画面での答え合わせ
  // （R1）と、毎回違う欄の期待（I-1）が効かなかった。
  // ここでは、データのないサイト（詳細の画面を読めず、更新の画面もない）で、まず点検の段のリンクがないうちにチェックする（今の決まりでも、推した詳細の画面の形に
  // なる。前の決まりで作った手順の代わり）。その後に、点検の段で一覧の画面へのリンクを見つけた形（終わった点検のジョブと成果物）を足して、チェックを外して入れ直す。
  // 書き込みの段は流さない（下書きと承認の結合だけ）。
  // -------------------------------------------------------------------------------------------------------------

  describe('OP-S: the check rebuilds the write steps of the screen from the latest discovery with the current rules', () => {
    const REDRAFT_PROFILE_ID = `${PROFILE_ID}-redraft`;
    /** 登録の画面の 1 つ上の一覧の画面（点検の段のリンクにある）。 */
    const MEMBER_LIST_PATH = '/admin/members';
    /** 推した詳細の画面の形（データのないサイトの、よくある形）。 */
    const COMMON_DETAIL_TEMPLATE = '/admin/members/{id}';
    /** 足す点検のジョブ（操作さがしのジョブより前に作った形）。 */
    const AUDIT_JOB_ID = 'op-s-audit-job';
    const AUDIT_RUN_ID = 'RUN-20261001000000';
    const AUDIT_CREATED_AT = '20261001000000';
    /** 登録の画面だけの操作さがしの結果（詳細の画面も更新の画面もない）。 */
    const redraftDocumentOf = (): DiscoveryDocument => {
      const base = documentOf();
      return { ...base, pages: base.pages.filter(({ url }) => url === `${ORIGIN}${NEW_PATH}`) };
    };
    const createScenarioOf = () => {
      const scenarios = withControlData((database) => listScenarios(database, REDRAFT_PROFILE_ID));
      expect(scenarios.map(({ current }) => current.kind)).toEqual(['CREATE']);
      const [scenario] = scenarios;
      if (scenario === undefined) {
        throw new Error('the create scenario is missing');
      }
      return scenario;
    };
    const readCheckPathOf = (readCheckId: string | undefined): string | null | undefined =>
      withControlData((database) => listReadChecks(database, REDRAFT_PROFILE_ID)).find((definition) => definition.readCheckId === readCheckId)?.definition.targetPagePath;
    const check = async (checked: boolean): Promise<void> => {
      const row = (await valueOf<{ rows: readonly WriteScreenRowValue[] } | null>('writeScreensFn', 'GET', { profileId: REDRAFT_PROFILE_ID }))?.rows
        .find(({ rowKey }) => rowKey === CREATE_ROW_KEY);
      expect(row).toBeDefined();
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', {
        profileId: REDRAFT_PROFILE_ID, rowKey: CREATE_ROW_KEY, checked, mayNotifyShown: row?.mayNotify ?? false,
      })).toEqual({ ok: true });
    };
    /** 点検の段で、一覧の画面へのリンクを見つけた形（終わった点検のジョブと、その成果物の `page.json`）。 */
    const addAuditStageLinkToList = (): void => {
      withControlData((database) => {
        expect(createStartingJob(database, {
          jobId: AUDIT_JOB_ID, jobKind: WORKER_AUDIT_JOB_KIND, profileId: REDRAFT_PROFILE_ID, profileRevision: FIRST_REVISION, startNew: true, createdAt: AUDIT_CREATED_AT,
        }, () => null)).toEqual({ ok: true });
        expect(recordRunStarted(database, AUDIT_JOB_ID, { runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, startedAt: AUDIT_CREATED_AT })).toBe(true);
        expect(recordFinished(database, AUDIT_JOB_ID, { kind: 'RAN', exitCode: 0, runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, runStatus: 'COMPLETE' },
          AUDIT_CREATED_AT)).toBe(true);
      });
      const pageFile = `${rootOf().root}/${OUTPUT}/${AUDIT_RUN_ID}/${pageArtifactRelativePath(createPageId(1), 'page')}`;
      mkdirSync(pageFile.slice(0, pageFile.lastIndexOf('/')), { recursive: true });
      writeFileSync(pageFile, JSON.stringify({
        evidence: [{
          type: 'link', viewport: 'desktop',
          payload: { links: [{ anchorText: '会員', ariaLabel: null, title: null, normalized: { ok: true, url: `${ORIGIN}${MEMBER_LIST_PATH}` }, admission: { kind: 'INTERNAL_NAVIGABLE' } }] },
        }],
      }), 'utf8');
    };

    beforeAll(async () => {
      const redraftPath = `local/targets/${REDRAFT_PROFILE_ID}.json`;
      writeFileSync(`${rootOf().root}/${redraftPath}`, readFileSync(`${rootOf().root}/${state.targetPath}`, 'utf8')
        .replace(`"id": "${PROFILE_ID}"`, `"id": "${REDRAFT_PROFILE_ID}"`), 'utf8');
      expect(await createProfileInStore(rootOf().root, { ...profileDocument(FIRST_REVISION), profileId: REDRAFT_PROFILE_ID, targetConfigPath: redraftPath }))
        .toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: { ...authSetupOf(FIRST_REVISION), profileId: REDRAFT_PROFILE_ID } })).toMatchObject({ ok: true });
      installFakeDiscovery(redraftDocumentOf());
      const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId: REDRAFT_PROFILE_ID, expectedRevision: FIRST_REVISION });
      expect(job.ok).toBe(true);
      expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
    });

    it('rebuilds the old steps (the guessed detail screen) into the list screen and the field that differs each run, and approves the new revision', async () => {
      // 前の決まりの代わり: 点検の段のリンクがないうちのチェックは、推した詳細の画面の形で答え合わせをする手順になる。
      await check(true);
      const old = createScenarioOf();
      expect(old.state).toBe('APPROVED');
      const oldRead = old.current.verification.readVerification;
      expect(readCheckPathOf(oldRead?.readCheckId)).toBe(COMMON_DETAIL_TEMPLATE);
      expect(oldRead?.verificationOnly ?? false).toBe(false);
      await check(false);
      expect(createScenarioOf().state).toBe('REVOKED');
      // 点検の段が一覧の画面へのリンクを見つけた後に、チェックを入れ直す。
      addAuditStageLinkToList();
      await check(true);
      const rebuilt = createScenarioOf();
      expect(rebuilt.scenarioId).toBe(old.scenarioId);
      expect(rebuilt.revision).toBeGreaterThan(old.revision);
      expect(rebuilt.state).toBe('APPROVED');
      // チェックの保存は、副作用の確認を兼ねる（承認した新しい版は 4 項目を確かめた版）。
      expect(Object.values(rebuilt.current.sideEffectConfirmations)).toEqual([true, true, true, true]);
      const read = rebuilt.current.verification.readVerification;
      expect(readCheckPathOf(read?.readCheckId)).toBe(MEMBER_LIST_PATH);
      expect(read?.verificationOnly).toBe(true);
      // OP-REV6 の I-1: 一覧の画面の期待は、実行のたびに違う値になる欄（メール）と比べる（人の名前とは比べない）。
      expect(read?.expectations).toEqual([{ kind: 'TEXT_CONTAINS', fieldName: 'email' }]);
      // 送る欄・ID の取り方は、今の決まりのまま。
      expect(rebuilt.current.fieldNames).toEqual(old.current.fieldNames);
      expect(rebuilt.current.api?.recordId).toEqual(old.current.api?.recordId);
      // 前の照合の定義（照合の専用の印のない、推した詳細の画面の定義）は、取り消さずに残す。
      expect(readCheckPathOf(oldRead?.readCheckId)).toBe(COMMON_DETAIL_TEMPLATE);
    });

    it('only approves again without a new revision when the steps are the same as the current rules make', async () => {
      const before = createScenarioOf();
      await check(false);
      await check(true);
      const after = createScenarioOf();
      expect(after.state).toBe('APPROVED');
      expect(after.revision).toBe(before.revision);
      expect(after.current.verification).toEqual(before.current.verification);
    });
  });

  // -------------------------------------------------------------------------------------------------------------
  // OP-T（DEF-184）: チェックが入ったままの画面も、まとめて実行を始めるときに、手順の作り直しを確かめる（`startStageChainFn` の中で、ジョブを渡す前）。
  // 1. 中身が同じ: 何もしない（版を変えない）。2. 照合の READ だけが違う: 新しい版を承認する。3. 送る中身が違う: 承認を取り消し、もう一度チェックを求める
  // （書き込みの段に渡らない）。書き込みの段は流さない: 開始は、古い改訂の要求で、ジョブの管理が開始の直前に拒む（作り直しは、その前に行う）。
  // 加えて、OP-S のフォームの形の作り直し（チェックを入れ直す道）。
  // 束: 拒否の 2 件（取り消せないときと、承認の事実を読めないとき）は、速い組の `tests/integration/check-approval.test.ts` に同じ確かめがない（作り直しの判断は
  // 画面のサーバの `write-screen-functions.ts` の中だけにある）ので、ここに残した。
  // -------------------------------------------------------------------------------------------------------------

  describe('OP-T: the start of the stage chain rebuilds the steps of the screens that stay checked', () => {
    const READ_PROFILE_ID = `${PROFILE_ID}-chain-read`;
    const SENT_PROFILE_ID = `${PROFILE_ID}-chain-sent`;
    const FORM_PROFILE_ID = `${PROFILE_ID}-form-redraft`;
    const UNLISTED_PROFILE_ID = `${PROFILE_ID}-chain-unlisted`;
    const GUARD_PROFILE_ID = `${PROFILE_ID}-chain-guard`;
    const FACTS_PROFILE_ID = `${PROFILE_ID}-chain-facts`;
    const UPDATES_PROFILE_ID = `${PROFILE_ID}-chain-updates`;
    /** 増やした電話の欄の probe の目印。 */
    const PHONE_MARKER = 'bsprobe0000000000fm2c';
    const MEMBER_LIST_PATH = '/admin/members';
    const COMMON_DETAIL_TEMPLATE = '/admin/members/{id}';
    /** 開始を、ジョブの管理が開始の直前に拒む改訂（プロファイルの改訂は 1）。 */
    const STALE_REVISION = FIRST_REVISION + 1;
    const AUDIT_JOB_ID = 'op-t-audit-job';
    const AUDIT_RUN_ID = 'RUN-20261001000100';
    const AUDIT_CREATED_AT = '20261001000100';
    /** フォームの形の登録の画面（送り先は会員の一覧の path）。 */
    const FORM_CREATE = candidateOf(sampleForm({
      page: { origin: ORIGIN, path: NEW_PATH }, action: sampleAction(MEMBER_LIST_PATH, [], ORIGIN), submitterText: '登録',
      fields: [sampleField('name', 'text', { required: true }), sampleField('email', 'email')],
    }));
    /** 同じ表の更新の画面（ID の取り方の元）。 */
    const FORM_UPDATE = candidateOf(sampleForm({
      page: { origin: ORIGIN, path: '/admin/members/1001/edit' }, action: sampleAction('/admin/members/1001', [], ORIGIN), methodOverride: 'PATCH',
      submitterText: '更新', fields: [sampleField('_method', 'hidden', { hasValue: true }), sampleField('name'), sampleField('email', 'email')],
    }));
    /** 会員の検索（答え合わせの READ の元。`parameterName` は送る値の名前）。 */
    const searchOf = (parameterName: string): DiscoveryCandidate => candidateOf(sampleForm({
      page: { origin: ORIGIN, path: MEMBER_LIST_PATH }, formMethod: 'GET', action: sampleAction(MEMBER_LIST_PATH, [], ORIGIN), submitterText: '検索',
      fields: [sampleField(parameterName, 'search')],
    }));

    /** 操作さがしの結果（候補ごとに 1 ページ）。 */
    const documentWith = (candidates: readonly DiscoveryCandidate[]): DiscoveryDocument => ({
      ...documentOf(),
      pages: candidates.map((candidate) => ({
        url: `${ORIGIN}${candidate.page.path}`, state: 'READ' as const, record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] }, blockedRequests: 0,
      })),
    });
    /** 登録の画面だけの操作さがしの結果（`create` は登録の候補）。 */
    const createOnlyDocumentOf = (create: DiscoveryCandidate): DiscoveryDocument => documentWith([create]);
    const setUpProfile = async (profileId: string): Promise<void> => {
      const path = `local/targets/${profileId}.json`;
      writeFileSync(`${rootOf().root}/${path}`, readFileSync(`${rootOf().root}/${state.targetPath}`, 'utf8').replace(`"id": "${PROFILE_ID}"`, `"id": "${profileId}"`), 'utf8');
      expect(await createProfileInStore(rootOf().root, { ...profileDocument(FIRST_REVISION), profileId, targetConfigPath: path })).toMatchObject({ ok: true });
      expect(await saveAuthSetupRequestInStore(rootOf(), { setup: { ...authSetupOf(FIRST_REVISION), profileId } })).toMatchObject({ ok: true });
    };
    const discover = async (profileId: string, document: DiscoveryDocument): Promise<void> => {
      installFakeDiscovery(document);
      const job = await valueOf<{ ok: boolean; jobId: string }>('startDiscoveryFn', 'POST', { profileId, expectedRevision: FIRST_REVISION });
      expect(job.ok).toBe(true);
      expect(await waitForEnd(job.jobId)).toMatchObject({ state: 'FINISHED' });
    };
    const rowOf = async (profileId: string, rowKey: string): Promise<WriteScreenRowValue | undefined> =>
      (await valueOf<{ rows: readonly WriteScreenRowValue[] } | null>('writeScreensFn', 'GET', { profileId }))?.rows.find((row) => row.rowKey === rowKey);
    const check = async (profileId: string, rowKey: string, checked: boolean): Promise<void> => {
      const row = await rowOf(profileId, rowKey);
      expect(row).toBeDefined();
      expect(await valueOf('saveWriteScreenCheckFn', 'POST', { profileId, rowKey, checked, mayNotifyShown: row?.mayNotify ?? false })).toEqual({ ok: true });
    };
    const scenarioOf = (profileId: string, kind: 'CREATE' | 'UPDATE') => {
      const scenario = withControlData((database) => listScenarios(database, profileId)).find(({ current }) => current.kind === kind);
      if (scenario === undefined) {
        throw new Error(`the ${kind} scenario is missing`);
      }
      return scenario;
    };
    const readCheckOf = (profileId: string, readCheckId: string | undefined) =>
      withControlData((database) => listReadChecks(database, profileId)).find((definition) => definition.readCheckId === readCheckId)?.definition;
    /** まとめて実行を始める（古い改訂なので、ジョブの管理が拒む。ワーカーは起動しない）。 */
    const startChain = async (profileId: string): Promise<void> => {
      expect(await valueOf('startStageChainFn', 'POST', { profileId, expectedRevision: STALE_REVISION, startNew: true })).toMatchObject({ ok: false });
    };
    /** 点検の段で、一覧の画面へのリンクを見つけた形（OP-S の確かめと同じ作り。ジョブと Run はこの確かめのもの）。 */
    const addAuditStageLinkToList = (profileId: string): void => {
      withControlData((database) => {
        expect(createStartingJob(database, {
          jobId: AUDIT_JOB_ID, jobKind: WORKER_AUDIT_JOB_KIND, profileId, profileRevision: FIRST_REVISION, startNew: true, createdAt: AUDIT_CREATED_AT,
        }, () => null)).toEqual({ ok: true });
        expect(recordRunStarted(database, AUDIT_JOB_ID, { runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, startedAt: AUDIT_CREATED_AT })).toBe(true);
        expect(recordFinished(database, AUDIT_JOB_ID, { kind: 'RAN', exitCode: 0, runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, runStatus: 'COMPLETE' },
          AUDIT_CREATED_AT)).toBe(true);
      });
      const pageFile = `${rootOf().root}/${OUTPUT}/${AUDIT_RUN_ID}/${pageArtifactRelativePath(createPageId(1), 'page')}`;
      mkdirSync(pageFile.slice(0, pageFile.lastIndexOf('/')), { recursive: true });
      writeFileSync(pageFile, JSON.stringify({
        evidence: [{
          type: 'link', viewport: 'desktop',
          payload: { links: [{ anchorText: '会員', ariaLabel: null, title: null, normalized: { ok: true, url: `${ORIGIN}${MEMBER_LIST_PATH}` }, admission: { kind: 'INTERNAL_NAVIGABLE' } }] },
        }],
      }), 'utf8');
    };

    it('approves the new revision when only the READ check of the checked screen differs, and keeps the revision when the steps are the same', async () => {
      await setUpProfile(READ_PROFILE_ID);
      await discover(READ_PROFILE_ID, createOnlyDocumentOf(CREATE));
      // 前の決まりの代わり（OP-S と同じ）: 点検の段のリンクがないうちのチェックは、推した詳細の画面で答え合わせをする手順になる。
      await check(READ_PROFILE_ID, CREATE_ROW_KEY, true);
      const old = scenarioOf(READ_PROFILE_ID, 'CREATE');
      expect(old.state).toBe('APPROVED');
      expect(readCheckOf(READ_PROFILE_ID, old.current.verification.readVerification?.readCheckId)?.targetPagePath).toBe(COMMON_DETAIL_TEMPLATE);
      // チェックは入ったまま（外して入れ直さない）で、点検の段が一覧の画面のリンクを見つけた。
      addAuditStageLinkToList(READ_PROFILE_ID);
      expect(await rowOf(READ_PROFILE_ID, CREATE_ROW_KEY)).toMatchObject({ state: 'CHECKED' });
      await startChain(READ_PROFILE_ID);
      const rebuilt = scenarioOf(READ_PROFILE_ID, 'CREATE');
      expect(rebuilt.scenarioId).toBe(old.scenarioId);
      expect(rebuilt.revision).toBeGreaterThan(old.revision);
      expect(rebuilt.state).toBe('APPROVED');
      expect(Object.values(rebuilt.current.sideEffectConfirmations)).toEqual([true, true, true, true]);
      const read = rebuilt.current.verification.readVerification;
      expect(readCheckOf(READ_PROFILE_ID, read?.readCheckId)?.targetPagePath).toBe(MEMBER_LIST_PATH);
      expect(read?.verificationOnly).toBe(true);
      // 送る中身は同じ。
      expect(rebuilt.current.fieldNames).toEqual(old.current.fieldNames);
      expect(rebuilt.current.api).toEqual(old.current.api);
      expect(await rowOf(READ_PROFILE_ID, CREATE_ROW_KEY)).toMatchObject({ state: 'CHECKED' });
      // 1: 中身が同じなら、もう一度始めても版は変わらない。
      await startChain(READ_PROFILE_ID);
      const again = scenarioOf(READ_PROFILE_ID, 'CREATE');
      expect(again.revision).toBe(rebuilt.revision);
      expect(again.state).toBe('APPROVED');
      expect(again.current.verification).toEqual(rebuilt.current.verification);
    });

    // 送る中身（ID の取り方）が変わる形: 同じ表の更新の画面がないうちにチェックした登録（送り先の path の後ろに `{id}` を足した、推した形の ID の取り方）。次の
    // 操作さがしで更新の画面が見つかると、ID の取り方は更新の画面の形になる。
    it('revokes the approval and asks for the check again when the sent content differs, so the screen is not handed to the write stage', async () => {
      await setUpProfile(SENT_PROFILE_ID);
      await discover(SENT_PROFILE_ID, documentWith([FORM_CREATE, searchOf('q')]));
      await check(SENT_PROFILE_ID, FORM_CREATE.identityDigest, true);
      const old = scenarioOf(SENT_PROFILE_ID, 'CREATE');
      expect(old.state).toBe('APPROVED');
      expect(await valueOf('auditStartSummaryFn', 'GET', { profileId: SENT_PROFILE_ID })).toMatchObject({ writesOnCheckedScreens: true });
      await discover(SENT_PROFILE_ID, documentWith([FORM_CREATE, FORM_UPDATE, searchOf('q')]));
      expect(await rowOf(SENT_PROFILE_ID, FORM_CREATE.identityDigest)).toMatchObject({ state: 'CHECKED' });
      await startChain(SENT_PROFILE_ID);
      const after = scenarioOf(SENT_PROFILE_ID, 'CREATE');
      expect(after.state).not.toBe('APPROVED');
      expect(after.current.verification.recordId).not.toEqual(old.current.verification.recordId);
      // 利用者向けの文は増やさない（今の「もう一度チェックが要る」の表示）。
      expect(await rowOf(SENT_PROFILE_ID, FORM_CREATE.identityDigest)).toMatchObject({ state: 'RECHECK_NEEDED' });
      // 書き込みの段の対象（チェックした画面）に入らない。
      expect(await valueOf('auditStartSummaryFn', 'GET', { profileId: SENT_PROFILE_ID })).toMatchObject({ writesOnCheckedScreens: false });
      // もう一度チェックすれば、新しい版を承認する（チェックの保存の振る舞いは変えない）。
      await check(SENT_PROFILE_ID, FORM_CREATE.identityDigest, true);
      expect(scenarioOf(SENT_PROFILE_ID, 'CREATE').state).toBe('APPROVED');
      expect(await rowOf(SENT_PROFILE_ID, FORM_CREATE.identityDigest)).toMatchObject({ state: 'CHECKED' });
    });

    // OP-T fix round 1: API の形で送る中身の形が変わると、計画は別の画面の扱いにする（古い承認済みの手順は、どの行にも結び付かない）。一覧でチェックとして
    // 出ない手順には書き込まないので、まとめて実行の始めに、その承認を取り消す。
    it('revokes the approved steps that no checked row shows (the API shape changed), so they are not handed to the write stage', async () => {
      await setUpProfile(UNLISTED_PROFILE_ID);
      await discover(UNLISTED_PROFILE_ID, createOnlyDocumentOf(CREATE));
      await check(UNLISTED_PROFILE_ID, CREATE_ROW_KEY, true);
      const old = scenarioOf(UNLISTED_PROFILE_ID, 'CREATE');
      expect(old.state).toBe('APPROVED');
      // 次の操作さがしで、同じ画面の送る欄が変わった（電話の欄が増えた。送る中身の形が変わる）。
      const changed = apiButtonWithFieldsOf(NEW_PATH, 'POST', 'select=*', [...BASE_SENT_FIELDS, { name: 'phone', selector: '#phone', type: 'tel', marker: 2 }],
        [...MARKERS, PHONE_MARKER]);
      expect(changed.identityDigest).toBe(CREATE.identityDigest);
      await discover(UNLISTED_PROFILE_ID, createOnlyDocumentOf(changed));
      // 一覧には、チェックとして出ない（古い手順は、この行に結び付かない）。
      expect(await rowOf(UNLISTED_PROFILE_ID, rowKeyOf(changed))).toMatchObject({ state: 'CHECKABLE' });
      // DEF-199: 意図した取り消しは、誤りの出力（標準エラー・誤りの文）でなく、誤りでない知らせの文で、理由のコードだけを添えて出す。
      const errorOutput: string[] = [];
      const collectError = (chunk: string): void => {
        errorOutput.push(chunk);
      };
      started().child.stderr?.on('data', collectError);
      try {
        await startChain(UNLISTED_PROFILE_ID);
        await expect.poll(() => started().output(), { timeout: 10_000 })
          .toContain(`${LOCAL_UI_JOB_CONSOLE_TEXT.uncheckedApprovalRevoked} UNLISTED_APPROVAL_REVOKED`);
      } finally {
        started().child.stderr?.off('data', collectError);
      }
      expect(started().output()).not.toContain(`${LOCAL_UI_JOB_CONSOLE_TEXT.backgroundError} UNLISTED_APPROVAL_REVOKED`);
      expect(errorOutput.join('')).not.toContain('UNLISTED_APPROVAL_REVOKED');
      const scenarios = withControlData((database) => listScenarios(database, UNLISTED_PROFILE_ID));
      expect(scenarios.find(({ scenarioId }) => scenarioId === old.scenarioId)?.state).toBe('REVOKED');
      expect(scenarios.filter(({ state: scenarioState }) => scenarioState === 'APPROVED')).toEqual([]);
      expect(await valueOf('auditStartSummaryFn', 'GET', { profileId: UNLISTED_PROFILE_ID })).toMatchObject({ writesOnCheckedScreens: false });
      expect(await rowOf(UNLISTED_PROFILE_ID, rowKeyOf(changed))).toMatchObject({ state: 'CHECKABLE' });
    });

    // WSO: チェックした画面があるときだけ、開始の画面に「点検する画面」の 2 択が出る。既定は「サイトの全部の画面」。選んだ範囲を、点検の開始の要求に入れて送る。
    it('offers the choice of the screens to inspect only with a checked screen, defaulting to the whole site, and sends the chosen scope', async () => {
      const text = LOCAL_UI_AUDIT_TEXT.start.pageScope;
      const noCheckProfileId = `${PROFILE_ID}-scope-none`;
      const scopeProfileId = `${PROFILE_ID}-scope`;
      await setUpProfile(noCheckProfileId);
      await discover(noCheckProfileId, createOnlyDocumentOf(CREATE));
      const none = await openPage(`/start/${noCheckProfileId}`);
      await none.getByTestId('start-summary').waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await none.getByTestId('start-page-scope').count()).toBe(0);

      await setUpProfile(scopeProfileId);
      await discover(scopeProfileId, createOnlyDocumentOf(CREATE));
      await check(scopeProfileId, CREATE_ROW_KEY, true);
      // REV-WSO の M-2: 前の点検が最後まで終わらなかった形（終わり方の記録のない監査のジョブ。RS5: まとめて実行の連なりの最初の段）。
      withControlData((database) => {
        const jobId = 'wso-unfinished-audit';
        expect(createStartingJob(database, {
          jobId, jobKind: WORKER_AUDIT_JOB_KIND, profileId: scopeProfileId, profileRevision: FIRST_REVISION, startNew: true, createdAt: AUDIT_CREATED_AT, chainId: jobId,
        }, () => null)).toEqual({ ok: true });
        expect(recordRunStarted(database, jobId, { runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, startedAt: AUDIT_CREATED_AT })).toBe(true);
        expect(recordFinished(database, jobId, { kind: 'RAN', exitCode: 0, runId: AUDIT_RUN_ID as RunId, runDirectory: AUDIT_RUN_ID, runStatus: 'PARTIAL' },
          AUDIT_CREATED_AT)).toBe(true);
      });
      const page = await openPage(`/start/${scopeProfileId}`);
      const choice = page.getByTestId('start-page-scope');
      await choice.waitFor({ timeout: UI_TIMEOUT_MS });
      expect(await choice.locator('legend').textContent()).toBe(text.legend);
      expect(await page.getByRole('radio', { name: text.all }).isChecked()).toBe(true);
      expect(await page.getByRole('radio', { name: text.checkedOnly }).isChecked()).toBe(false);
      // REV-WSO の M-2: 「チェックした画面だけ」はいつも新しく始めるので、選んだ間は「前回の続き」の一文と始め方の選択を隠す。
      expect(await page.getByTestId('start-resume-note').count()).toBe(1);
      await page.getByRole('radio', { name: text.checkedOnly }).check();
      expect(await page.getByTestId('start-resume-note').count()).toBe(0);
      expect(await page.locator('input[name="start-mode"]').count()).toBe(0);
      await page.getByRole('radio', { name: text.all }).check();
      expect(await page.getByTestId('start-resume-note').count()).toBe(1);
      // テストだけの操作: 画面が送った開始の要求を記録し、古い改訂に差し替えて送る（ジョブの管理が拒むので、ワーカーは起動しない）。
      const sent: string[] = [];
      await page.route((url) => isServerFunctionUrlOf(idsOf(), 'startStageChainFn', url), async (route) => {
        sent.push(route.request().postData() ?? '');
        await route.continue({ postData: encodeServerFunctionPayload({ profileId: scopeProfileId, expectedRevision: STALE_REVISION, startNew: true }) });
      });
      const submit = page.getByRole('button', { name: LOCAL_UI_AUDIT_TEXT.start.submit });
      await submit.click();
      await expect.poll(() => sent.length, { timeout: UI_TIMEOUT_MS }).toBe(1);
      expect(sent[0]).not.toContain(CHECKED_WRITE_SCREENS_SCOPE);
      await page.getByRole('radio', { name: text.checkedOnly }).check();
      await expect.poll(() => submit.isEnabled(), { timeout: UI_TIMEOUT_MS }).toBe(true);
      await submit.click();
      await expect.poll(() => sent.length, { timeout: UI_TIMEOUT_MS }).toBe(2);
      expect(sent[1]).toContain(CHECKED_WRITE_SCREENS_SCOPE);
    });

    /** まとめて実行を始めた答え（改訂は古いので、ジョブの管理に渡れば、ジョブの管理が拒む）。 */
    const startChainAnswer = (profileId: string): Promise<{ readonly ok: boolean; readonly reason?: string }> =>
      valueOf('startStageChainFn', 'POST', { profileId, expectedRevision: STALE_REVISION, startNew: true });
    const jobCount = async (): Promise<number> => (await valueOf<readonly unknown[]>('listAuditJobsFn', 'GET')).length;
    /** 後の時刻（この時刻で承認し直した手順は、今の時刻では取り消せない。取り消しの口が、最後の変更より前の時刻を拒む）。 */
    const LATER_AT = '20991231000000';
    /** 承認した手順を、後の時刻で承認し直す（今の取り消しと承認の口。チェックの範囲の承認 `approveForCheck`）。 */
    const reapproveLater = async (profileId: string, scenarioId: string): Promise<void> => {
      const database = openControlDatabase(resolveControlDatabasePath(rootOf().root));
      try {
        const stored = getProfile(database, profileId);
        const external = stored === null ? null : await approvalExternalFactsOf(stored, {
          database, repositoryRoot: rootOf().root, credentialStore: { readMetadata: () => Promise.resolve(null) },
        });
        if (external === null) {
          throw new Error('the external facts are not available');
        }
        const scenario = listScenarios(database, profileId).find((item) => item.scenarioId === scenarioId);
        expect(revokeScenarioApproval(database, {
          scenarioId, expectedRevision: scenario?.revision ?? 0, receiptId: randomUUID(), at: LATER_AT,
        })).toMatchObject({ ok: true });
        expect(approveForCheck(database, [scenarioId], external, () => LATER_AT)).toEqual({ ok: true });
      } finally {
        closeControlDatabase(database);
      }
    };
    /** API の形で、送る中身の形が変わった後の操作さがし（古い承認済みの手順は、どの行にも結び付かない）。 */
    const changeCreateShape = async (profileId: string): Promise<void> => {
      const changed = apiButtonWithFieldsOf(NEW_PATH, 'POST', 'select=*', [...BASE_SENT_FIELDS, { name: 'phone', selector: '#phone', type: 'tel', marker: 2 }],
        [...MARKERS, PHONE_MARKER]);
      await discover(profileId, createOnlyDocumentOf(changed));
    };

    // OP-T fix round 2（I-1）: 一覧に出ない承認を取り消せなかった（取り消しの口の誤り）ときは、開始を拒む（ジョブの管理に渡さない。ジョブを作らない）。
    it('refuses the start when the approvals that no checked row shows cannot be revoked', async () => {
      await setUpProfile(GUARD_PROFILE_ID);
      await discover(GUARD_PROFILE_ID, createOnlyDocumentOf(CREATE));
      await check(GUARD_PROFILE_ID, CREATE_ROW_KEY, true);
      const old = scenarioOf(GUARD_PROFILE_ID, 'CREATE');
      // 取り消しの口が誤りになる形: 後の時刻で承認し直した（今の時刻の取り消しは、最後の変更より前の時刻なので拒まれる）。
      await reapproveLater(GUARD_PROFILE_ID, old.scenarioId);
      await changeCreateShape(GUARD_PROFILE_ID);
      const jobsBefore = await jobCount();
      expect(await startChainAnswer(GUARD_PROFILE_ID)).toMatchObject({ ok: false, reason: 'WRITE_GRANT_REJECTED' });
      expect(await jobCount()).toBe(jobsBefore);
      expect(scenarioOf(GUARD_PROFILE_ID, 'CREATE').state).toBe('APPROVED');
    });

    // OP-T fix round 2（Minor 2）: 承認の判定の事実を読めない（ターゲットの設定のファイルがない）ときは、チェックを消さずに開始を拒む。
    it('keeps the checks and refuses the start when the facts for the approval cannot be read', async () => {
      await setUpProfile(FACTS_PROFILE_ID);
      await discover(FACTS_PROFILE_ID, createOnlyDocumentOf(CREATE));
      await check(FACTS_PROFILE_ID, CREATE_ROW_KEY, true);
      const old = scenarioOf(FACTS_PROFILE_ID, 'CREATE');
      expect(old.state).toBe('APPROVED');
      const targetFile = `${rootOf().root}/local/targets/${FACTS_PROFILE_ID}.json`;
      const movedFile = `${targetFile}.moved`;
      renameSync(targetFile, movedFile);
      try {
        expect(await startChainAnswer(FACTS_PROFILE_ID)).toMatchObject({ ok: false, reason: 'WRITE_GRANT_REJECTED' });
      } finally {
        renameSync(movedFile, targetFile);
      }
      const after = scenarioOf(FACTS_PROFILE_ID, 'CREATE');
      expect(after.state).toBe('APPROVED');
      expect(after.revision).toBe(old.revision);
      expect(await rowOf(FACTS_PROFILE_ID, CREATE_ROW_KEY)).toMatchObject({ state: 'CHECKED' });
    });

    // OP-T fix round 2（I-2）: 1 つの登録に、承認済みの更新が 2 つ結び付く（更新の送る中身の形が変わり、チェックし直して新しい更新ができた）。行に出ていない更新は、
    // まとめて実行の始めに取り消す（書き込みの段の対象は、登録の台帳に結ぶ承認済みの最初の更新なので、行が出している更新だけが残る）。
    it('revokes the approved updates of a checked screen other than the one the row shows', async () => {
      await setUpProfile(UPDATES_PROFILE_ID);
      await discover(UPDATES_PROFILE_ID, documentOf());
      await check(UPDATES_PROFILE_ID, CREATE_ROW_KEY, true);
      const create = scenarioOf(UPDATES_PROFILE_ID, 'CREATE');
      const oldUpdate = scenarioOf(UPDATES_PROFILE_ID, 'UPDATE');
      expect([create.state, oldUpdate.state]).toEqual(['APPROVED', 'APPROVED']);
      // 次の操作さがしで、更新の画面の送る欄が変わった。チェックを外さずに、もう一度チェックする（新しい更新を作って承認する）。
      const changedUpdate = apiButtonWithFieldsOf(EDIT_PATH, 'PATCH', 'id=eq.1&select=*',
        [...BASE_SENT_FIELDS, { name: 'phone', selector: '#phone', type: 'tel', marker: 2 }], [...MARKERS, PHONE_MARKER]);
      const base = documentOf();
      await discover(UPDATES_PROFILE_ID, {
        ...base,
        pages: base.pages.map((page) => (page.state === 'READ' && page.record.location?.path === EDIT_PATH
          ? { ...page, record: { ...page.record, candidates: [changedUpdate] } }
          : page)),
      });
      await check(UPDATES_PROFILE_ID, CREATE_ROW_KEY, true);
      const approvedUpdatesOf = () => withControlData((database) => listScenarios(database, UPDATES_PROFILE_ID))
        .filter(({ current, state: scenarioState }) => current.kind === 'UPDATE' && scenarioState === 'APPROVED')
        .map(({ scenarioId }) => scenarioId);
      const before = approvedUpdatesOf();
      expect(before).toHaveLength(2);
      expect(before).toContain(oldUpdate.scenarioId);
      const newUpdateId = before.find((id) => id !== oldUpdate.scenarioId);
      await startChain(UPDATES_PROFILE_ID);
      // 行に出ていない（古い形の）更新は取り消され、行が出している更新だけが承認済みで残る（書き込みの段の対象は、この 1 つだけ）。
      expect(approvedUpdatesOf()).toEqual([newUpdateId]);
      expect(scenarioOf(UPDATES_PROFILE_ID, 'CREATE').state).toBe('APPROVED');
      expect(await rowOf(UPDATES_PROFILE_ID, CREATE_ROW_KEY)).toMatchObject({ state: 'CHECKED' });
    });

    it('rebuilds the steps of a form screen when the check is put again (OP-S, the form shape)', async () => {
      await setUpProfile(FORM_PROFILE_ID);
      await discover(FORM_PROFILE_ID, documentWith([FORM_CREATE, FORM_UPDATE, searchOf('q')]));
      await check(FORM_PROFILE_ID, FORM_CREATE.identityDigest, true);
      const old = scenarioOf(FORM_PROFILE_ID, 'CREATE');
      expect(old.state).toBe('APPROVED');
      expect(old.current.verification.readVerification?.bindings.map(({ parameterName }) => parameterName)).toEqual(['q']);
      // 次の操作さがしで、検索の送る値の名前が変わった（照合の READ だけが違う）。チェックを外して入れ直す。
      await discover(FORM_PROFILE_ID, documentWith([FORM_CREATE, FORM_UPDATE, searchOf('keyword')]));
      await check(FORM_PROFILE_ID, FORM_CREATE.identityDigest, false);
      await check(FORM_PROFILE_ID, FORM_CREATE.identityDigest, true);
      const rebuilt = scenarioOf(FORM_PROFILE_ID, 'CREATE');
      expect(rebuilt.scenarioId).toBe(old.scenarioId);
      expect(rebuilt.revision).toBeGreaterThan(old.revision);
      expect(rebuilt.state).toBe('APPROVED');
      const read = rebuilt.current.verification.readVerification;
      expect(read?.bindings.map(({ parameterName }) => parameterName)).toEqual(['keyword']);
      expect(read?.verificationOnly).toBe(true);
      expect(read?.readCheckId).not.toBe(old.current.verification.readVerification?.readCheckId);
      expect(readCheckOf(FORM_PROFILE_ID, read?.readCheckId)?.parameters).toEqual({ keyword: '' });
      // 送る欄と ID の取り方は同じ。
      expect(rebuilt.current.fieldNames).toEqual(old.current.fieldNames);
      expect(rebuilt.current.verification.recordId).toEqual(old.current.verification.recordId);
    });
  });
});
