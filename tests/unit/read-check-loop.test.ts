// RB-11（再構築の設計書 2 章 1・3、INV-REBUILD の plan 2 章の 12）: READ の確かめの段の輪（`executeReadCheckRun` の `check`）を、偽の段の口
// （`readCheckPorts`）で、ブラウザなしに確かめる。1 画面の読み取りの中身（候補の確かめ・READ の URL・構造の照らし合わせ・Guard）は口の向こうにあり、
// ここでは口の答えを前提として信じる（決まり 3）。
// - まとめ方: 同じ画面の候補の定義は、対象の画面を 1 回だけ読む。画面の分からない定義・事前の判定に当たる画面は読まない。
// - 止まり方: セッションの切れ（残りは NOT_EXECUTED、URL は伏せ字）、違反、止める印（今の定義を終えてから）、Run の前の確認の失敗、サイトの不調の確かめ直し。
// - 最後の読み込みだけ、見せたまま待たずに閉じる（DEF-236）。
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import type { WorkerStartReadCheck, WorkerStartSearchCheck } from '../../src/control/worker-protocol.js';
import type { RunProgressReport } from '../../src/core/contracts.js';
import { READ_EVIDENCE_ARTIFACT_FILE_NAME, artifactFilePath } from '../../src/core/artifact-layout.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import {
  READ_CHECK_DETAIL_RESULTS,
  readCheckEvidenceTargetOf,
  type ReadCheckDetail,
  type ReadCheckExecutedEvidence,
  type ReadEvidenceDocument,
} from '../../src/discovery/read-check-evaluation.js';
import type { ReadCandidatePage } from '../../src/browser/discovery/discover-page.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import {
  executeReadCheckRun,
  type ReadCheckPageVisitOptions,
  type ReadCheckPorts,
  type ReadCheckRunOutcome,
  type ReadCheckRunRequest,
  type ReadCheckSession,
  type ReadCheckStageSession,
  type ScriptSearchVisit,
} from '../../src/worker/read-check-run.js';
import type { GuardedPageVisit } from '../../src/worker/worker-run-session.js';
import type { JobRunNotice } from '../../src/worker/job-site-availability.js';
import { createNavigationPacer, NavigationPacerHaltedError, type NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { recordingLoadsWithoutWaiting } from '../helpers/navigation-pacer.js';
import { concurrencyMeter, fakeRunLaneGovernor } from '../helpers/fake-run-lane-governor.js';
import { createTestConfig } from '../helpers/test-config.js';

const ORIGIN = 'http://127.0.0.1:4174';

const authentication: RunAuthentication = Object.freeze({
  initialState: { cookies: [], origins: [] },
  approvedTestOrigins: [ORIGIN],
  auditExclusions: { excludedPathPrefixes: ['/admin/private'], auditPathPrefixes: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
  sessionLostPathPrefix: '/login',
  filterState: filterAuthenticatedState,
});

let nextId = 0;
const candidateCheck = (path: string | null, digest = `sha256:${'a'.repeat(64)}`): WorkerStartReadCheck => {
  nextId += 1;
  return {
    readCheckId: `read-${String(nextId)}`, readCheckRevision: 1, targetPage: path === null ? null : { origin: ORIGIN, path },
    definition: { targetIdentityDigest: digest, parameters: { q: 'x' }, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 0 }] },
  };
};

/** 口が返す、読んで決まった 1 つの定義の結果（構造は持たない。詳しい理由から結果を決める）。 */
const evidenceOf = (readCheck: WorkerStartReadCheck, detail: Exclude<ReadCheckDetail, 'EXPECTATIONS_EVALUATED'>, url: string | null = null): ReadCheckExecutedEvidence => ({
  readCheckId: readCheck.readCheckId, readCheckRevision: readCheck.readCheckRevision, ...readCheckEvidenceTargetOf(readCheck.definition),
  state: 'EXECUTED', result: READ_CHECK_DETAIL_RESULTS[detail] ?? 'UNDETERMINED', detail, url, httpStatus: 200, blockedRequests: 0, structure: null,
  expectations: [],
});

type Checked = Awaited<ReturnType<ReadCheckSession['visitAndRead']>>;
const checked = (evidence: ReadCheckExecutedEvidence, facts: Partial<Checked> = {}): Checked =>
  ({ evidence, sessionLostUrl: null, sessionLostDetail: null, violation: false, ...facts });

const VISITED_FACTS = Object.freeze({
  blockedRequests: 0, violation: false, auditStageObservation: null,
  pageLoad: { limitReached: false },
});
const CANDIDATES: ReadCandidatePage = Object.freeze({ candidates: [], reliable: true });

/** 偽の口に頼んだ読み込み（何を・どの指定で）。 */
interface PortCall {
  readonly kind: 'CANDIDATES' | 'READ' | 'PAGE';
  readonly target: string;
  readonly lastLoad: boolean;
}

interface FakeAnswers {
  readonly read?: (readCheck: WorkerStartReadCheck, index: number) => Checked;
  /** 画面の path の定義の答え（省略すると `TARGET_PAGE_UNREADABLE`）。 */
  readonly page?: (readCheck: WorkerStartReadCheck, options: ReadCheckPageVisitOptions) => Promise<Checked>;
  readonly opened?: boolean;
  /** 対象の画面の読み込みで、サイトの不調だった回数（その後は読める）。 */
  readonly unavailableCandidateVisits?: number;
  /** RCA-7: スクリプトの組の n 回目の答え（省略すると、口はスクリプトの組を動かせない）。 */
  readonly script?: (index: number, options: ReadCheckPageVisitOptions) => GuardedPageVisit<ScriptSearchVisit> | Promise<GuardedPageVisit<ScriptSearchVisit>>;
}

const fakePorts = (answers: FakeAnswers = {}): {
  readonly ports: ReadCheckPorts; readonly calls: PortCall[]; readonly closed: number[]; readonly seeds: number[]; readonly lostSeries: number[];
} => {
  const calls: PortCall[] = [];
  const closed: number[] = [];
  const seeds: number[] = [];
  const lostSeries: number[] = [];
  let reads = 0;
  let candidateVisits = 0;
  let scripts = 0;
  const lastLoad = (options: ReadCheckPageVisitOptions): boolean => options.pacingWaitBeforeClose === false;
  const session: ReadCheckStageSession = {
    readTargetCandidates: async (url, options) => {
      calls.push({ kind: 'CANDIDATES', target: url, lastLoad: lastLoad(options) });
      await options.lanePacer?.beforeNavigation();
      candidateVisits += 1;
      const siteUnavailable = candidateVisits <= (answers.unavailableCandidateVisits ?? 0);
      return { kind: 'VISITED', value: { candidates: siteUnavailable ? null : CANDIDATES, siteUnavailable }, ...VISITED_FACTS };
    },
    visitAndRead: async (readCheck, _confirmation, options) => {
      calls.push({ kind: 'READ', target: readCheck.readCheckId, lastLoad: lastLoad(options) });
      await options.lanePacer?.beforeNavigation();
      reads += 1;
      return answers.read?.(readCheck, reads - 1) ?? checked(evidenceOf(readCheck, 'CANDIDATE_NOT_FOUND'));
    },
    visitAndReadPage: async (readCheck, options) => {
      calls.push({ kind: 'PAGE', target: readCheck.readCheckId, lastLoad: lastLoad(options) });
      if (answers.page !== undefined) return answers.page(readCheck, options);
      await options.lanePacer?.beforeNavigation();
      return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
    },
    // REV-RCA の M-4: 番号を埋めた画面の読み取りは、書き込みの照合だけが使う（READ の確かめの段は呼ばない）。
    visitAndReadRecordPage: () => Promise.reject(new Error('the READ check stage reads no record page')),
    ...(answers.script === undefined ? {} : {
      runScriptSearch: async (_combo, options) => (await answers.script?.(scripts++, options)) ?? { kind: 'NOT_OPENED', violation: false },
    }),
    // PERF-07 の R5: 持ち越した 2 系列を入れる口と、切れた系列の口。
    seedAuthSeries: (series) => { seeds.push(series); },
    markAuthSeriesLost: (series) => { lostSeries.push(series); },
    useStageLaneLimit: () => undefined,
    carry: { latestAuthenticatedState: () => null },
    close: async () => {
      closed.push(closed.length);
    },
  };
  return { ports: { open: async () => (answers.opened === false ? null : session) }, calls, closed, seeds, lostSeries };
};

describe('RB-11: the READ check loop on a fake stage port', () => {
  let directory = '';
  let runs = 0;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'beaksight-read-check-loop-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  interface LoopRun {
    readonly outcome: ReadCheckRunOutcome;
    readonly document: ReadEvidenceDocument | null;
    readonly sessionLost: readonly string[];
  }

  const run = async (
    readChecks: readonly WorkerStartReadCheck[],
    ports: ReadCheckPorts,
    stop?: AbortController,
    search: {
      readonly searchChecks?: readonly WorkerStartSearchCheck[];
      readonly onProgress?: (report: RunProgressReport) => void;
      readonly bouncedSearchCheckKey?: string;
      /** PERF-07 の R2: 並列度（依存の注入）と、ログインのないサイトの認証の指定。 */
      readonly readCheckParallelism?: number;
      readonly authentication?: RunAuthentication;
      /** PERF-07 の R3a: 時間の上限・Run の pacer と時計（省略は上限なし・流れが作る pacer・本物の時計）。R3b: 知らせの受け手。 */
      readonly maxRuntimeMs?: number;
      readonly navigationPacer?: NavigationPacer;
      readonly now?: () => number;
      readonly onNotice?: (notice: JobRunNotice) => void;
      /** PERF-07 の R5: 操作のさがしの段から持ち越した 2 系列の状態（省略は 1 系列）。 */
      readonly laneSeriesSeed?: ReadCheckRunRequest['laneSeriesSeed'];
      /** PERF-09 G4: 並列度の governor を作る口（省略は固定）。 */
      readonly runLaneGovernor?: ReadCheckRunRequest['runLaneGovernor'];
      /** PERF-09 G5: 前の段の最後の最小の間隔（省略は持ち越さない）。 */
      readonly carriedMinIntervalMs?: number;
    } = {},
  ): Promise<LoopRun> => {
    runs += 1;
    const config = createTestConfig(ORIGIN, '/admin', {
      crawl: { minNavigationIntervalMs: 1_000, ...(search.maxRuntimeMs === undefined ? {} : { maxRuntimeMs: search.maxRuntimeMs }) },
      audit: { screenshots: false }, output: { directory: join(directory, `run-${String(runs)}`) },
    });
    const sessionLost: string[] = [];
    const outcome = await executeReadCheckRun({
      config, jobId: 'job-read-loop', authentication: search.authentication ?? authentication, readChecks,
      ...(search.readCheckParallelism === undefined ? {} : { readCheckParallelism: search.readCheckParallelism }),
      launchBrowser: () => Promise.reject(new Error('the fake stage port starts no browser')),
      clock: () => new Date(), now: search.now ?? (() => Date.now()), sleep: async () => undefined, siteUnavailableRecheckDelayMs: 1,
      ...(search.navigationPacer === undefined ? {} : { navigationPacer: search.navigationPacer }),
      ...(search.laneSeriesSeed === undefined ? {} : { laneSeriesSeed: search.laneSeriesSeed }),
      ...(search.runLaneGovernor === undefined ? {} : { runLaneGovernor: search.runLaneGovernor }),
      ...(search.carriedMinIntervalMs === undefined ? {} : {
        stageCarry: { serviceRequestWindowMs: [], record: () => undefined, carriedMinIntervalMs: search.carriedMinIntervalMs },
      }),
      stopSignal: (stop ?? new AbortController()).signal, readCheckPorts: ports,
      ...(search.searchChecks === undefined ? {} : { searchChecks: search.searchChecks }),
      bouncedSearchCheckKey: search.bouncedSearchCheckKey,
    }, {
      onRunStarted: () => undefined, onSessionLost: (url) => sessionLost.push(url),
      ...(search.onProgress === undefined ? {} : { onProgress: search.onProgress }),
      ...(search.onNotice === undefined ? {} : { onNotice: search.onNotice }),
    });
    if (outcome.kind !== 'RAN') {
      return { outcome, document: null, sessionLost };
    }
    const document = JSON.parse(readFileSync(artifactFilePath(outcome.runDirectory, READ_EVIDENCE_ARTIFACT_FILE_NAME), 'utf8')) as ReadEvidenceDocument;
    const validation = await validateArtifact('read-evidence', document);
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    return { outcome, document, sessionLost };
  };
  const statesOf = (document: ReadEvidenceDocument | null): readonly string[] =>
    (document?.checks ?? []).map((check) => (check.state === 'EXECUTED' ? check.detail : check.reason));

  // RCA-7（検索の確かめの設計書 2.2・2.3）: GET のフォームの組は、定義の READ と同じ手順で読み、状態の番号で判定する。進み具合は 0 / M から組ごとに送る。
  it('checks the GET form combos with the same READ steps, judges by the status, and reports the progress N / M from 0', async () => {
    const formCombo = (letter: string, parameters: Readonly<Record<string, string>>): WorkerStartSearchCheck => ({
      kind: 'FORM', key: `sha256:${letter.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, targetIdentityDigest: `sha256:${'d'.repeat(64)}`,
      parameters, change: { kind: 'TEXT', field: 'q', text: 'HALF_WIDTH' }, unsentHiddenFields: false,
    });
    const fake = fakePorts({
      read: (readCheck, index) => checked({ ...evidenceOf(readCheck, 'HTTP_ERROR_STATUS'), httpStatus: index === 0 ? 404 : 500 }),
    });
    const progress: string[] = [];
    const { document } = await run([], fake.ports, undefined, {
      searchChecks: [formCombo('a', { q: 'a' }), formCombo('b', { q: 'あ' })],
      onProgress: (report) => progress.push(`${String(report.pagesFinished)}/${String(report.pagesDiscovered)}`),
    });
    expect(fake.calls.map(({ kind }) => kind)).toEqual(['CANDIDATES', 'READ', 'READ']);
    expect(document?.searchChecks.map((check) => (check.state === 'EXECUTED' ? check.detail : check.reason))).toEqual(['CLIENT_ERROR_STATUS', 'SERVER_ERROR']);
    expect(document?.checks).toEqual([]);
    expect(progress).toEqual(['0/2', '1/2', '2/2']);
  });

  // RCA-7（同 2.2・2.3）: スクリプトの組は、組ごとに押す口で動かし、きっかけの読み取りの状態で判定する。
  it('runs the script combos on the pressing port, and judges by the reads', async () => {
    const scriptCombo = (letter: string, text: 'EMPTY' | 'HALF_WIDTH' | 'FULL_WIDTH'): WorkerStartSearchCheck => ({
      kind: 'SCRIPT', key: `sha256:${letter.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, text,
      trigger: { kind: 'PRESS', stage: 1, priorPresses: [], identityDigest: `sha256:${'d'.repeat(64)}`, ordinal: 0, inputFields: [] },
    });
    const visited = (outcome: ScriptSearchVisit['outcome']): GuardedPageVisit<ScriptSearchVisit> =>
      ({ kind: 'VISITED', value: { outcome, siteUnavailable: false }, ...VISITED_FACTS });
    const ran = (status: number): ScriptSearchVisit['outcome'] =>
      ({ kind: 'RAN', reads: [{ method: 'GET', resourceType: 'fetch', url: `${ORIGIN}/api/orders?q=x`, status }] });
    const portsWith = (visits: readonly GuardedPageVisit<ScriptSearchVisit>[]): ReadCheckPorts =>
      fakePorts({ script: (index) => visits[index] ?? visited({ kind: 'NOT_REBUILT' }) }).ports;
    const combos = [scriptCombo('a', 'HALF_WIDTH'), scriptCombo('b', 'FULL_WIDTH'), scriptCombo('c', 'EMPTY')];
    const progress: string[] = [];
    const judged = await run([], portsWith([visited(ran(500)), visited(ran(404)), visited({ kind: 'NOT_REBUILT' })]), undefined, {
      searchChecks: combos, onProgress: (report) => progress.push(`${String(report.pagesFinished)}/${String(report.pagesDiscovered)}`),
    });
    expect(judged.document?.searchChecks.map((check) => (check.state === 'EXECUTED' ? check.detail : check.reason)))
      .toEqual(['SERVER_ERROR', 'CLIENT_ERROR_STATUS', 'STATE_NOT_REBUILT']);
    expect(progress).toEqual(['0/3', '1/3', '2/3', '3/3']);
  });

  // REV-RCA の M-6: 進み具合の M は人の定義と組の数。読んでよい URL でない画面の組は、始める前に除く（守りが止めた組として残し、M に入れない）。
  it('counts the definitions of a person in M, and leaves out the combo of a page not to read before the start', async () => {
    const formOn = (letter: string, path: string): WorkerStartSearchCheck => ({
      kind: 'FORM', key: `sha256:${letter.repeat(64)}`, page: { origin: ORIGIN, path }, targetIdentityDigest: `sha256:${'d'.repeat(64)}`,
      parameters: { q: 'a' }, change: { kind: 'TEXT', field: 'q', text: 'HALF_WIDTH' }, unsentHiddenFields: false,
    });
    const progress: string[] = [];
    const { document } = await run([candidateCheck('/admin/orders')], fakePorts().ports, undefined, {
      searchChecks: [formOn('a', '/admin/orders'), formOn('b', '/admin/private/x')],
      onProgress: (report) => progress.push(`${String(report.pagesFinished)}/${String(report.pagesDiscovered)}`),
    });
    expect(progress).toEqual(['0/2', '1/2', '2/2']);
    expect(document?.searchChecks.map((check) => (check.state === 'EXECUTED' ? check.detail : check.reason))).toEqual(['STATE_NOT_REBUILT', 'BLOCKED_BY_BEAKSIGHT']);
  });

  // REV-RCA の M-1（検索の確かめの設計書 2.2）: 検索の不調（429・502〜504・応答なし）は 1 回だけ確かめ直し、まだ不調でも画面が開ければ、検索だけ開けない誤り。
  it('rechecks a search that stays unavailable once, and says NOT_OPENED when the page itself opens', async () => {
    const script: WorkerStartSearchCheck = {
      kind: 'SCRIPT', key: `sha256:${'e'.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, text: 'HALF_WIDTH',
      trigger: { kind: 'PRESS', stage: 1, priorPresses: [], identityDigest: `sha256:${'d'.repeat(64)}`, ordinal: 0, inputFields: [] },
    };
    const form: WorkerStartSearchCheck = {
      kind: 'FORM', key: `sha256:${'f'.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, targetIdentityDigest: `sha256:${'d'.repeat(64)}`,
      parameters: { q: 'a' }, change: { kind: 'TEXT', field: 'q', text: 'HALF_WIDTH' }, unsentHiddenFields: false,
    };
    const unavailableRead: GuardedPageVisit<ScriptSearchVisit> = {
      kind: 'VISITED', ...VISITED_FACTS,
      value: { outcome: { kind: 'RAN', reads: [{ method: 'GET', resourceType: 'fetch', url: `${ORIGIN}/api/orders?q=a`, status: 503 }] }, siteUnavailable: false },
    };
    let scripts = 0;
    const fake = fakePorts({
      read: (readCheck) => ({ ...checked(evidenceOf(readCheck, 'HTTP_ERROR_STATUS')), siteUnavailable: true }),
      script: () => {
        scripts += 1;
        return unavailableRead;
      },
    });
    const { document } = await run([], fake.ports, undefined, { searchChecks: [form, script] });
    expect(scripts).toBe(2);
    expect(fake.calls.map(({ kind }) => kind)).toEqual(['CANDIDATES', 'READ', 'READ', 'CANDIDATES']);
    expect(document?.searchChecks.map((check) => (check.state === 'EXECUTED' ? check.detail : check.reason))).toEqual(['NOT_OPENED', 'NOT_OPENED']);
  });

  // REV-RCA の I-4: ログインし直したジョブは、親が渡した「戻された組」を最初に流し、その組でまた戻されたときだけ 2 回目の戻し（誤り）。戻された組の鍵を成果物に残す。
  // 鍵がない（人の定義で戻された）なら、最初の組で切れても 2 回目の戻しにしない。
  it('runs the bounced combo first after a re-login, and says LOGIN_BOUNCE only when that combo is bounced again', async () => {
    const scriptCombo = (letter: string): WorkerStartSearchCheck => ({
      kind: 'SCRIPT', key: `sha256:${letter.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, text: 'HALF_WIDTH',
      trigger: { kind: 'PRESS', stage: 1, priorPresses: [], identityDigest: `sha256:${'d'.repeat(64)}`, ordinal: 0, inputFields: [] },
    });
    const formCombo: WorkerStartSearchCheck = {
      kind: 'FORM', key: `sha256:${'f'.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, targetIdentityDigest: `sha256:${'d'.repeat(64)}`,
      parameters: { q: 'a' }, change: { kind: 'TEXT', field: 'q', text: 'HALF_WIDTH' }, unsentHiddenFields: false,
    };
    const lost: GuardedPageVisit<ScriptSearchVisit> = { kind: 'SESSION_LOST', url: `${ORIGIN}/login`, detail: null, blockedRequests: 0, violation: false, sessionLoss: null };
    const lostRead = (readCheck: WorkerStartReadCheck): Checked => checked(evidenceOf(readCheck, 'SESSION_LOST'), { sessionLostUrl: `${ORIGIN}/login` });
    const detailsOf = (document: ReadEvidenceDocument | null) =>
      document?.searchChecks.map((check) => `${check.key.slice(7, 8)}:${check.state === 'EXECUTED' ? check.detail : check.reason}`);
    const combos = [formCombo, scriptCombo('a'), scriptCombo('b')];
    // スクリプトの組 b で戻された後: b を最初に流し（人の定義とフォームの組より先）、また戻されたので誤り。
    const scriptBounced = fakePorts({ script: () => lost, read: (readCheck) => lostRead(readCheck) });
    const again = await run([candidateCheck('/admin/orders')], scriptBounced.ports, undefined, { searchChecks: combos, bouncedSearchCheckKey: `sha256:${'b'.repeat(64)}` });
    expect(scriptBounced.calls).toEqual([]);
    expect(detailsOf(again.document)).toEqual(['f:AUTH_SESSION_LOST', 'a:AUTH_SESSION_LOST', 'b:LOGIN_BOUNCE']);
    expect(again.document?.sessionLostSearchCheckKey).toBe(`sha256:${'b'.repeat(64)}`);
    // フォームの組 f で戻された後: f を人の定義より先に読み、また戻されたので誤り。
    const formBounced = fakePorts({ read: (readCheck) => lostRead(readCheck) });
    const formAgain = await run([candidateCheck('/admin/orders')], formBounced.ports, undefined, { searchChecks: combos, bouncedSearchCheckKey: formCombo.key });
    expect(formBounced.calls.filter(({ kind }) => kind === 'READ')).toHaveLength(1);
    expect(detailsOf(formAgain.document)).toEqual(['f:LOGIN_BOUNCE', 'a:AUTH_SESSION_LOST', 'b:AUTH_SESSION_LOST']);
    // 人の定義で戻された後（鍵なし）: 最初の組で切れても 2 回目の戻しにせず、切れた組の鍵を残す。
    const noKey = await run([], fakePorts({ script: () => lost }).ports, undefined, { searchChecks: [scriptCombo('a'), scriptCombo('b')] });
    expect(detailsOf(noKey.document)).toEqual(['a:AUTH_SESSION_LOST', 'b:AUTH_SESSION_LOST']);
    expect(noKey.document?.sessionLostSearchCheckKey).toBe(`sha256:${'a'.repeat(64)}`);
  });

  it('reads the target page once per page, decides an unknown page and a blocked page without reading, and closes the last load at once', async () => {
    const checks = [candidateCheck('/admin/orders'), candidateCheck('/admin/orders'), candidateCheck(null), candidateCheck('/admin/private/x')];
    const fake = fakePorts();
    const { document } = await run(checks, fake.ports);
    expect(document?.endReason).toBe('COMPLETED');
    expect(statesOf(document)).toEqual(['CANDIDATE_NOT_FOUND', 'CANDIDATE_NOT_FOUND', 'TARGET_PAGE_UNKNOWN', 'REQUEST_POLICY']);
    expect(fake.calls).toEqual([
      // DEF-340: 同じ画面の中の読み込みの前は、見せたまま待たない。
      { kind: 'CANDIDATES', target: `${ORIGIN}/admin/orders`, lastLoad: true },
      { kind: 'READ', target: checks[0]?.readCheckId, lastLoad: true },
      // 最後のまとまりは読まない画面なので、この画面の最後の読み込みは見せたまま待つ（最後のまとまりの最後の READ は待たない）。
      { kind: 'READ', target: checks[1]?.readCheckId, lastLoad: false },
    ]);
    expect(fake.closed).toHaveLength(1);
  });

  it('closes the last READ of the job without the pacing wait (DEF-236)', async () => {
    const checks = [candidateCheck('/admin/orders'), candidateCheck('/admin/orders')];
    const fake = fakePorts();
    await run(checks, fake.ports);
    expect(fake.calls.map(({ lastLoad }) => lastLoad)).toEqual([true, true, true]);
  });

  it('stops at a lost session, tells the URL once and leaves the rest NOT_EXECUTED', async () => {
    const checks = [1, 2, 3].map(() => candidateCheck('/admin/orders'));
    const fake = fakePorts({
      read: (readCheck, index) => (index === 1
        ? checked(evidenceOf(readCheck, 'SESSION_LOST'), { sessionLostUrl: `${ORIGIN}/login?token=secret-value` })
        : checked(evidenceOf(readCheck, 'CANDIDATE_NOT_FOUND'))),
    });
    const { document, sessionLost } = await run(checks, fake.ports);
    expect(document?.endReason).toBe('AUTH_SESSION_LOST');
    expect(statesOf(document)).toEqual(['CANDIDATE_NOT_FOUND', 'SESSION_LOST', 'AUTH_SESSION_LOST']);
    expect(sessionLost).toHaveLength(1);
    expect(sessionLost[0]).not.toContain('secret-value');
    expect(fake.calls.filter(({ kind }) => kind === 'READ')).toHaveLength(2);
  });

  it('stops at a safety violation and leaves the rest NOT_EXECUTED', async () => {
    const checks = [candidateCheck('/admin/orders'), candidateCheck('/admin/orders')];
    const fake = fakePorts({ read: (readCheck) => checked(evidenceOf(readCheck, 'CANDIDATE_NOT_FOUND'), { violation: true }) });
    const { document } = await run(checks, fake.ports);
    expect(document?.endReason).toBe('SAFETY_VIOLATION');
    expect(statesOf(document)).toEqual(['CANDIDATE_NOT_FOUND', 'SAFETY_VIOLATION']);
  });

  it('stops after the current definition when asked to stop', async () => {
    const stop = new AbortController();
    const checks = [1, 2, 3].map(() => candidateCheck('/admin/orders'));
    const fake = fakePorts({
      read: (readCheck) => {
        stop.abort();
        return checked(evidenceOf(readCheck, 'CANDIDATE_NOT_FOUND'));
      },
    });
    const { document } = await run(checks, fake.ports, stop);
    expect(document?.endReason).toBe('STOPPED');
    expect(statesOf(document)).toEqual(['CANDIDATE_NOT_FOUND', 'STOPPED', 'STOPPED']);
  });

  it('ends with PREFLIGHT_FAILED and reads nothing when the stage port cannot open', async () => {
    const fake = fakePorts({ opened: false });
    const { document } = await run([candidateCheck('/admin/orders')], fake.ports);
    expect(document?.endReason).toBe('PREFLIGHT_FAILED');
    expect(statesOf(document)).toEqual(['PREFLIGHT_FAILED']);
    expect(fake.calls).toEqual([]);
  });

  it('reads the target page again once after the site was unavailable (DEF-136)', async () => {
    const fake = fakePorts({ unavailableCandidateVisits: 1 });
    const { document } = await run([candidateCheck('/admin/orders')], fake.ports);
    expect(document?.endReason).toBe('COMPLETED');
    expect(fake.calls.filter(({ kind }) => kind === 'CANDIDATES')).toHaveLength(2);
  });

  it('reads every page path definition once each, more than the former limit of 20 (L4)', async () => {
    const checks = Array.from({ length: 21 }, (_value, index): WorkerStartReadCheck => ({
      readCheckId: `read-page-${String(index)}`, readCheckRevision: 1, targetPage: { origin: ORIGIN, path: '/admin' },
      definition: { targetPagePath: '/admin', parameters: {}, expectations: [{ kind: 'TEXT_CONTAINS', text: 'x' }] },
    }));
    const fake = fakePorts();
    const { document } = await run(checks, fake.ports);
    expect(fake.calls.map(({ kind, target }) => [kind, target])).toEqual(checks.map(({ readCheckId }) => ['PAGE', readCheckId]));
    expect(statesOf(document)).toEqual(checks.map(() => 'TARGET_PAGE_UNREADABLE'));
  });

  /** PERF-07: 画面の path の定義（1 つの作業）。 */
  const pageCheck = (path: string): WorkerStartReadCheck => ({
    readCheckId: `read-page${path.replaceAll('/', '-')}`, readCheckRevision: 1, targetPage: { origin: ORIGIN, path },
    definition: { targetPagePath: path, parameters: {}, expectations: [{ kind: 'TEXT_CONTAINS', text: 'x' }] },
  });
  /** PERF-07: 数回の順番を譲る（直列の輪では、後の作業を待たずに先へ進むため）。 */
  const turns = async (count: number): Promise<void> => {
    for (let turn = 0; turn < count; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  /** PERF-07: 呼ぶと解ける約束。 */
  const latch = (): { readonly done: Promise<void>; readonly open: () => void } => {
    let open: () => void = () => undefined;
    const done = new Promise<void>((resolve) => { open = resolve; });
    return { done, open };
  };
  const publicAuthentication: RunAuthentication = Object.freeze({ ...authentication, sessionLostPathPrefix: null });

  // PERF-07 の R2（設計書 5 章）: 並べても、確定は論理の順（後の作業が先に終わっても、先の作業を先に確定する）で、進み具合は単調。後の作業の違反で止まっても、先の作業の結果は残る。
  it('commits the works in the logical order with a monotone progress when a later work finishes first (PERF-07 R2)', async () => {
    const [first, later] = [pageCheck('/admin/a'), pageCheck('/admin/b')];
    let laterStarted: () => void = () => undefined;
    const laterStart = new Promise<void>((resolve) => {
      laterStarted = resolve;
    });
    const events: string[] = [];
    const fake = fakePorts({
      page: async (readCheck) => {
        events.push(`start ${readCheck.readCheckId}`);
        if (readCheck === first) {
          await Promise.race([laterStart, turns(20)]);
        } else {
          laterStarted();
        }
        events.push(`end ${readCheck.readCheckId}`);
        return readCheck === first ? checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE')) : checked(evidenceOf(readCheck, 'NAVIGATION_FAILED'), { violation: true });
      },
    });
    const progress: string[] = [];
    const { document } = await run([first, later] as WorkerStartReadCheck[], fake.ports, undefined, {
      readCheckParallelism: 2, authentication: publicAuthentication,
      onProgress: (report) => progress.push(`${String(report.pagesFinished)}/${String(report.pagesDiscovered)}`),
    });
    expect(events).toEqual([`start ${first?.readCheckId}`, `start ${later?.readCheckId}`, `end ${later?.readCheckId}`, `end ${first?.readCheckId}`]);
    expect(document?.endReason).toBe('SAFETY_VIOLATION');
    expect(statesOf(document)).toEqual(['TARGET_PAGE_UNREADABLE', 'NAVIGATION_FAILED']);
    expect(progress).toEqual(['0/2', '1/2', '2/2']);
  });

  // PERF-07 の R3a（設計書 5 章）: 並べるのはログインのないサイトの上限のない Run だけ（認証付き・時間の上限ありは 1 つずつ）。P≥2 は見せたまま待たない。
  it('keeps one work at a time for an authenticated Run and a Run with a time limit, and does not wait with the page shown at P=2 (PERF-07 R3a)', async () => {
    const shape = async (search: Parameters<typeof run>[3]): Promise<{ readonly overlap: number; readonly lastLoads: readonly boolean[] }> => {
      let running = 0;
      let overlap = 0;
      const fake = fakePorts({
        page: async (readCheck) => {
          running += 1;
          overlap = Math.max(overlap, running);
          await turns(5);
          running -= 1;
          return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
        },
      });
      await run([pageCheck('/admin/a'), pageCheck('/admin/b')], fake.ports, undefined, { readCheckParallelism: 2, ...search });
      return { overlap, lastLoads: fake.calls.map(({ lastLoad }) => lastLoad) };
    };
    expect(await shape({})).toEqual({ overlap: 1, lastLoads: [false, true] });
    expect(await shape({ authentication: publicAuthentication, maxRuntimeMs: 3_600_000 })).toEqual({ overlap: 1, lastLoads: [false, true] });
    expect(await shape({ authentication: publicAuthentication })).toEqual({ overlap: 2, lastLoads: [true, true] });
  });

  // PERF-09 G4（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 5 章）: READ の段は governor の枠で並べる。
  it('runs one work at a time with a capacity of one, and keeps the serial results when the capacity moves 2, 1, 2 (PERF-09 G4)', async () => {
    const checks = ['/admin/a', '/admin/b', '/admin/c', '/admin/d'].map((path) => pageCheck(path));
    const metered = async (search: Parameters<typeof run>[3]) => {
      const meter = concurrencyMeter();
      const fake = fakePorts({
        page: async (readCheck) => {
          meter.enter();
          await meter.leave();
          return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
        },
      });
      const { document } = await run(checks, fake.ports, undefined, { authentication: publicAuthentication, ...search });
      return { max: meter.max(), states: statesOf(document) };
    };
    expect((await metered({ readCheckParallelism: 2 })).max).toBe(2);
    expect((await metered({ readCheckParallelism: 2, runLaneGovernor: fakeRunLaneGovernor([1]).factory })).max).toBe(1);
    const serial = await metered({});
    const moving = await metered({ readCheckParallelism: 2, runLaneGovernor: fakeRunLaneGovernor([2, 2, 1, 1, 2]).factory });
    expect(moving).toEqual({ max: 2, states: serial.states });
  });

  it('sees an interval raised by the previous stage as a slowdown from the start (PERF-09 G5)', async () => {
    const slowedWith = async (carriedMinIntervalMs: number): Promise<readonly boolean[]> => {
      const governor = fakeRunLaneGovernor([1]);
      // 段の pacer は、前の段の持ち越しから作ったもの（ワーカーと同じ）。
      const navigationPacer = createNavigationPacer({ minIntervalMs: carriedMinIntervalMs, now: () => Date.now(), sleep: async () => undefined });
      await run([pageCheck('/admin/a')], fakePorts().ports, undefined, {
        authentication: publicAuthentication, readCheckParallelism: 2, runLaneGovernor: governor.factory, carriedMinIntervalMs, navigationPacer,
      });
      return governor.slowedAtStart;
    };
    expect(await slowedWith(2_000)).toEqual([true]);
    expect(await slowedWith(1_000)).toEqual([false]);
  });

  // DEF-340（PERF-07 の R3a）: 2 つのレーンの読み込みは、ほかのレーンを待たず、レーンの次の画面の前だけ間隔を空ける。作業ごとの帰属（レーン）で読む（数が混ざらない）。
  it('waits only before the next screen of each of two lanes, attributing each load to its lane (DEF-340)', async () => {
    const { pacer, loads } = recordingLoadsWithoutWaiting();
    const lanes: (number | undefined)[] = [];
    const fake = fakePorts({
      page: async (readCheck, options) => {
        if (options.lanePacer === undefined) throw new Error('the work has no lane-bound pacer');
        lanes.push(options.laneAttribution?.lane);
        await options.lanePacer.beforeNavigation();
        await turns(2);
        return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
      },
    });
    const checks = ['/admin/a', '/admin/b', '/admin/c', '/admin/d'].map(pageCheck);
    const { document } = await run(checks, fake.ports, undefined, { readCheckParallelism: 2, authentication: publicAuthentication, navigationPacer: pacer });
    expect(statesOf(document)).toEqual(checks.map(() => 'TARGET_PAGE_UNREADABLE'));
    expect(loads.map(({ lane }) => lane).sort()).toEqual([...lanes].sort());
    expect(new Set(loads.map(({ load }) => load))).toEqual(new Set(['NEXT_SCREEN']));
    expect(lanes.slice(0, 2).sort()).toEqual([0, 1]);
  });

  // DEF-340: 候補の画面の READ の URL・同じ画面の検索の組・同じ path の定義は、同じ画面の中。間隔は、別の画面の前だけ（見せたまま待つのも、その前だけ）。
  it('waits before another screen only: not for the READ URLs, the combos and the definitions of the same page (DEF-340)', async () => {
    const { pacer, loads } = recordingLoadsWithoutWaiting();
    const script = (path: string): WorkerStartSearchCheck => ({
      kind: 'SCRIPT', key: `sha256:${'a'.repeat(64)}`, page: { origin: ORIGIN, path }, text: 'HALF_WIDTH',
      trigger: { kind: 'PRESS', stage: 1, priorPresses: [], identityDigest: `sha256:${'d'.repeat(64)}`, ordinal: 0, inputFields: [] },
    });
    const scriptWaits: boolean[] = [];
    const fake = fakePorts({
      script: async (_index, options) => {
        scriptWaits.push(options.pacingWaitBeforeClose !== false);
        await options.lanePacer?.beforeNavigation();
        return { kind: 'VISITED', value: { outcome: { kind: 'NOT_REBUILT' }, siteUnavailable: false }, ...VISITED_FACTS };
      },
    });
    await run([candidateCheck('/admin/orders'), candidateCheck('/admin/orders'), pageCheck('/admin/b'), pageCheck('/admin/b')], fake.ports, undefined, {
      navigationPacer: pacer, searchChecks: [script('/admin/b'), script('/admin/c'), script('/admin/c')],
    });
    expect(fake.calls.map(({ kind, lastLoad }) => `${kind} ${lastLoad ? '-' : 'shown'}`)).toEqual([
      'CANDIDATES -', 'READ -', 'READ shown', 'PAGE -', 'PAGE -',
    ]);
    expect(scriptWaits).toEqual([true, false, false]);
    expect(loads.map(({ load }) => load)).toEqual([
      'NEXT_SCREEN', 'WITHIN_SCREEN', 'WITHIN_SCREEN', 'NEXT_SCREEN', 'WITHIN_SCREEN', 'WITHIN_SCREEN', 'NEXT_SCREEN', 'WITHIN_SCREEN',
    ]);
  });

  // PERF-07 の R3b（設計書 5 章、PERF-06 D6 と同じ形）: 2 つのレーンが同時に不調を見つけたら、最初の作業だけをほかと重ねずに 1 回確かめ直し、もう一方は読み直す。
  it('rechecks only the first of two lanes finding the site unavailable at once, then reads the other again (PERF-07 R3b)', async () => {
    const notices: JobRunNotice[] = [];
    const both = latch();
    const seen = new Map<string, number>();
    const fake = fakePorts({
      page: async (readCheck) => {
        const count = (seen.get(readCheck.readCheckId) ?? 0) + 1;
        seen.set(readCheck.readCheckId, count);
        if (count > 1) return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
        if (seen.size === 2) both.open();
        await Promise.race([both.done, turns(20)]);
        return { ...checked(evidenceOf(readCheck, 'HTTP_ERROR_STATUS')), siteUnavailable: true };
      },
    });
    const checks = [pageCheck('/admin/a'), pageCheck('/admin/b')];
    const { document } = await run(checks, fake.ports, undefined, {
      readCheckParallelism: 2, authentication: publicAuthentication, onNotice: (notice) => notices.push(notice),
    });
    expect(document?.endReason).toBe('COMPLETED');
    expect(statesOf(document)).toEqual(['TARGET_PAGE_UNREADABLE', 'TARGET_PAGE_UNREADABLE']);
    expect(notices.filter(({ kind }) => kind === 'SITE_UNAVAILABLE_RECHECK')).toHaveLength(1);
    expect(fake.calls.map(({ target }) => target)).toEqual(checks.map(({ readCheckId }) => readCheckId).concat(checks.map(({ readCheckId }) => readCheckId)));
  });

  // PERF-07 の R3b: 違反を見つけたら止め（halt）、ほかのレーンの次の読み込みを送らない。捨てた定義は確かめなかった印（`NOT_EXECUTED`）。
  it('sends nothing more after a lane finds a violation, and leaves the dropped definition NOT_EXECUTED (PERF-07 R3b)', async () => {
    const violated = latch();
    const sends: string[] = [];
    const [first, later] = [pageCheck('/admin/a'), pageCheck('/admin/b')];
    const fake = fakePorts({
      page: async (readCheck, options) => {
        if (readCheck === first) {
          setTimeout(violated.open, 5);
          return checked(evidenceOf(readCheck, 'NAVIGATION_FAILED'), { violation: true });
        }
        await violated.done;
        try {
          await options.lanePacer?.beforeNavigation();
          sends.push('sent');
        } catch (error) {
          sends.push(error instanceof NavigationPacerHaltedError ? 'halted' : 'error');
          // 本物の口（`visitGuardedPage`）は、断られた許可をそのまま投げる。
          throw error;
        }
        return checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
      },
    });
    const { document } = await run([first, later] as WorkerStartReadCheck[], fake.ports, undefined, {
      readCheckParallelism: 2, authentication: publicAuthentication,
    });
    expect(sends).toEqual(['halted']);
    expect(document?.endReason).toBe('SAFETY_VIOLATION');
    expect(statesOf(document)).toEqual(['NAVIGATION_FAILED', 'SAFETY_VIOLATION']);
  });

  // PERF-07 の R3b: 2 つの組が同時にログインの切れを見つけても、知らせは 1 回で、切れた組の鍵は論理の順で最初の組。
  it('tells a lost session once and keeps the key of the logically first combo when two lanes lose it at once (PERF-07 R3b)', async () => {
    const scriptCombo = (letter: string): WorkerStartSearchCheck => ({
      kind: 'SCRIPT', key: `sha256:${letter.repeat(64)}`, page: { origin: ORIGIN, path: '/admin/orders' }, text: 'HALF_WIDTH',
      trigger: { kind: 'PRESS', stage: 1, priorPresses: [], identityDigest: `sha256:${'d'.repeat(64)}`, ordinal: 0, inputFields: [] },
    });
    const lost: GuardedPageVisit<ScriptSearchVisit> = { kind: 'SESSION_LOST', url: `${ORIGIN}/login`, detail: null, blockedRequests: 0, violation: false, sessionLoss: null };
    const laterLost = latch();
    const fake = fakePorts({
      script: async (index) => {
        if (index === 0) await Promise.race([laterLost.done, turns(20)]);
        else laterLost.open();
        return lost;
      },
    });
    const { document, sessionLost } = await run([], fake.ports, undefined, {
      searchChecks: [scriptCombo('a'), scriptCombo('b')], readCheckParallelism: 2, authentication: publicAuthentication,
    });
    expect(sessionLost).toHaveLength(1);
    expect(document?.sessionLostSearchCheckKey).toBe(`sha256:${'a'.repeat(64)}`);
  });

  // PERF-07 の R5（設計書 6 章）: 認証付きでも、操作のさがしの段から 2 系列を持ち越したら、系列 1・2 に入れ、レーン 0 を系列 1、レーン 1 を系列 2 にして並べる。
  // 途中で片方の系列が切れたら、その作業を捨てて生き残りの系列で 1 つずつ（知らせず止めない）。生き残りも切れたら今のセッションの切れ。
  const SERIES_SEED = Object.freeze({ first: { cookies: [], origins: [] }, second: { cookies: [], origins: [] } });
  /** 偽の口の画面の path の答え（同時に読んでいた数の最大と、`<path>@<レーン>:<系列>` の並びを数える。`lost` が真の読み込みはセッションの切れ）。 */
  const seriesPages = (lost: (readCheck: WorkerStartReadCheck, series: number | undefined, seen: readonly string[]) => boolean) => {
    const state = { running: 0, max: 0, seen: [] as string[] };
    const page = async (readCheck: WorkerStartReadCheck, options: ReadCheckPageVisitOptions): Promise<Checked> => {
      const series = options.laneAttribution?.authSeries;
      const isLost = lost(readCheck, series, state.seen);
      state.seen.push(`${readCheck.targetPage?.path ?? ''}@${String(options.laneAttribution?.lane)}:${String(series)}`);
      state.running += 1;
      state.max = Math.max(state.max, state.running);
      await turns(5);
      state.running -= 1;
      return isLost
        ? checked(evidenceOf(readCheck, 'SESSION_LOST'), { sessionLostUrl: `${ORIGIN}/login` })
        : checked(evidenceOf(readCheck, 'TARGET_PAGE_UNREADABLE'));
    };
    return { page, state };
  };

  it('reads two works at once on series 1 and 2 when both series were carried over, even with a sign-in (PERF-07 R5)', async () => {
    const { page, state } = seriesPages(() => false);
    const fake = fakePorts({ page });
    const checks = ['/admin/a', '/admin/b', '/admin/c'].map(pageCheck);
    const { document } = await run(checks, fake.ports, undefined, { readCheckParallelism: 2, laneSeriesSeed: SERIES_SEED });
    expect(fake.seeds).toEqual([1, 2]);
    expect(state.max).toBe(2);
    expect(state.seen.slice(0, 2)).toEqual(['/admin/a@0:1', '/admin/b@1:2']);
    expect(document?.endReason).toBe('COMPLETED');
    // 持ち越しがなければ、認証付きは 1 系列で 1 つずつ（R3a）。
    const plain = seriesPages(() => false);
    const plainFake = fakePorts({ page: plain.page });
    await run(checks, plainFake.ports, undefined, { readCheckParallelism: 2 });
    expect(plainFake.seeds).toEqual([]);
    expect(plain.state.max).toBe(1);
  });

  it('drops the work of a lost series and reads it again on the surviving series one at a time; falls only when that is lost too (PERF-07 R5)', async () => {
    const { page, state } = seriesPages((readCheck, series) => readCheck.targetPage?.path === '/admin/a' && series === 1);
    const fake = fakePorts({ page });
    const checks = ['/admin/a', '/admin/b', '/admin/c', '/admin/d'].map(pageCheck);
    const survived = await run(checks, fake.ports, undefined, { readCheckParallelism: 2, laneSeriesSeed: SERIES_SEED });
    expect(survived.sessionLost).toEqual([]);
    expect(survived.document?.endReason).toBe('COMPLETED');
    expect(statesOf(survived.document)).toEqual(checks.map(() => 'TARGET_PAGE_UNREADABLE'));
    expect(fake.lostSeries).toEqual([1]);
    const afterLoss = state.seen.slice(state.seen.indexOf('/admin/a@0:1') + 1);
    expect(afterLoss.filter((seen) => seen.endsWith(':1'))).toEqual([]);
    expect(afterLoss).toContain('/admin/a@0:2');
    const fallen = seriesPages((readCheck) => readCheck.targetPage?.path === '/admin/a');
    const fallenRun = await run(checks, fakePorts({ page: fallen.page }).ports, undefined, { readCheckParallelism: 2, laneSeriesSeed: SERIES_SEED });
    expect(fallenRun.sessionLost).toHaveLength(1);
    expect(fallenRun.document?.endReason).toBe('AUTH_SESSION_LOST');
  });
});
