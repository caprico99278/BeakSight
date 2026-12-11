/**
 * PL-2（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・5、4 章の 2、13 章の 11・13）: 作業の画面の要点を決める 1 か所
 * （`server/audit-job-functions.ts` の `jobSummaryOf`）と、作業が終わるまでの見積もり（`progressRemainingMs`。DEF-192）を、作業の状態ごとに確かめる。
 * - 主のボタンは 1 つまでで、押す先がないときは出さない。
 * - 成功のときだけ、次の画面へ移す先を返す（入口の確かめ → サイト、点検 → サイト、まとめて実行 → 次のステップの作業かサイト、書き込み → 続けて始めた
 *   更新の作業か書き込みの手順）。失敗・中断・安全の違反・ログインの切れ・書き込みの結果が分からない（UNKNOWN）・自動の登録を待つ間は返さない。
 *   OP-U: 移す先は、ページが出す送信の扱い（既定はサイトの通信を止めない）によらない。
 * - 自動の登録が済んだ後は、ログインの段の行の登録を「済み」にする（済んだ操作を出さない）。
 * 値は匿名（ループバック）。画面のサーバとブラウザは起動しない。
 */
import { describe, expect, it } from 'vitest';
import { LOCAL_UI_AUDIT_TEXT, LOCAL_UI_JOB_SUMMARY_TEXT } from '../../../src/presentation/messages.js';
import {
  jobSummaryOf,
  progressRemainingMs,
  type AuditJobDetailView,
} from '../src/server/audit-job-functions';

type Facts = Omit<AuditJobDetailView, 'summary'>;

/** 終わった公開の点検の作業（何も足さない形）。 */
const BASE: Facts = Object.freeze({
  jobId: 'job-pl2-summary',
  jobKind: 'AUDIT',
  profileId: 'pl2-site',
  profileRevision: 1,
  state: 'FINISHED',
  startNew: true,
  runId: 'RUN-20261026000000',
  runStatus: 'COMPLETE',
  endKind: 'RAN',
  exitCode: 0,
  failureReason: null,
  createdAt: '2026-10-26T00:00:00Z',
  startedAt: '2026-10-26T00:00:01Z',
  finishedAt: '2026-10-26T00:01:00Z',
  stopRequestedAt: null,
  lastProgress: null,
  lastNotice: null,
  active: false,
  forceStopAvailable: false,
  forceStopOfferAfterMs: 1,
  artifacts: [],
  artifactsPending: false,
  lastAuthState: null,
  sessionLostUrl: null,
  sessionLoss: null,
  autoLogin: null,
  write: null,
  stageChain: null,
  chainStageProgress: null,
  stageChainWriteKind: null,
  inspectionWrite: null,
  loginSetup: null,
  jobBrowserShown: false,
  loginStage: null,
  auditStage: null,
  safetyViolation: null,
  externalSchemeProbes: null,
  pageIncompleteReasons: null,
  auditSend: null,
  currentProfile: { mode: 'PUBLIC_PASSIVE', auth: 'NONE' },
  automatedLoginContext: true,
  entryCheck: null,
  entryCheckAuthSetup: null,
  runEnd: null,
  profileJobEnd: null,
  searchCheck: null,
  writePrecheckDetail: null,
  reportSummary: null,
  loginEndDetection: null,
  entryCheckFollowUp: null,
} satisfies Facts);

const REPORT = Object.freeze({ kind: 'REPORT', relativePath: 'report.html', href: '/artifacts/job-pl2-summary/report.html' } as const);

const summaryOf = (overrides: Partial<Facts>, awaitingRegistration = false) =>
  jobSummaryOf({ ...BASE, ...overrides }, { estimateLimits: null, awaitingRegistration });

/** 書き込みの結果（結果だけを変える）。 */
const writeOf = (result: NonNullable<Facts['write']>['result'], reportHref: string | null = '/artifacts/job-pl2-summary/action-report.html') => ({
  jobId: BASE.jobId,
  writeKind: 'CREATE',
  update: null,
  scenarioId: 'scenario-pl2',
  scenarioRevision: 1,
  result,
  reason: null,
  submission: null,
  blockReason: null,
  httpStatus: null,
  responseJudgement: null,
  recordId: null,
  readVerification: null,
  reservationState: null,
  recordedAt: BASE.createdAt,
  submittedAt: null,
  settledAt: null,
  submittedValues: [],
  report: { check: null, reportHref, bundleHref: null },
  transport: 'FORM',
  api: null,
}) satisfies NonNullable<Facts['write']>;

/** まとめて実行の連鎖（点検 → 操作さがし → 見るだけの確かめ）。 */
const chainOf = (state: 'RUNNING' | 'FINISHED' | 'STOPPED', stages: readonly (readonly [string, string | null])[]): NonNullable<Facts['stageChain']> => ({
  chainId: BASE.jobId,
  profileId: BASE.profileId,
  profileRevision: 1,
  state,
  stopReason: state === 'STOPPED' ? 'STAGE_FAILED' : null,
  stages: (['AUDIT', 'DISCOVERY', 'READ_CHECK'] as const).map((kind, index) => ({
    kind,
    state: (stages[index]?.[0] ?? 'PENDING') as NonNullable<Facts['stageChain']>['stages'][number]['state'],
    jobId: stages[index]?.[1] ?? null,
  })),
  // OP-2: 書き込みの段は行っていない。
  writeStageJobIds: [],
  writeUnknownScenarioIds: [],
  loginOnlyJobId: null,
  pageScope: null,
});

/** ログインの段のまとめ（登録できる token の送信の行が 1 つ）。 */
const LOGIN_STAGE: NonNullable<Facts['loginStage']> = Object.freeze({
  scriptLogin: null,
  blockedRequests: {
    requests: [{
      origin: 'https://service.example.invalid', path: '/auth/v1/token', resourceType: 'fetch', reason: 'NON_READ_METHOD', count: 1,
      query: { names: ['grant_type'], omitted: 0, values: [{ name: 'grant_type', value: 'password' }] },
    }],
    unlisted: 0,
  },
}) as NonNullable<Facts['loginStage']>;

describe('PL-2: the result line and the primary button of the job screen', () => {
  it.each([
    ['running', { active: true, state: 'RUNNING', runStatus: null, finishedAt: null }, 'RUNNING', null],
    ['starting', { active: true, state: 'STARTING', runStatus: null, finishedAt: null }, 'STARTING', null],
    ['awaiting the manual login', { active: true, state: 'RUNNING', runStatus: null, finishedAt: null, lastAuthState: 'AWAITING_LOGIN' }, 'AWAITING_LOGIN', 'CONFIRM_LOGIN'],
    ['stopping', { active: true, state: 'STOPPING', runStatus: null, finishedAt: null, lastAuthState: 'AWAITING_LOGIN' }, 'STOPPING', null],
    ['a complete audit with the report', { artifacts: [REPORT] }, 'AUDIT_COMPLETE', 'OPEN_REPORT'],
    ['a complete audit without the report', {}, 'AUDIT_COMPLETE', null],
    ['a partial audit', { runStatus: 'PARTIAL', artifacts: [REPORT] }, 'AUDIT_PARTIAL', 'OPEN_REPORT'],
    ['an audit stopped for safety', { runStatus: 'ABORTED_BY_SAFETY', artifacts: [REPORT] }, 'SAFETY_VIOLATION', 'OPEN_REPORT'],
    ['a failed job', { state: 'FAILED', runStatus: null, failureReason: 'WORKER_START_FAILED' }, 'FAILED', null],
    ['an interrupted job', { state: 'INTERRUPTED', runStatus: null, failureReason: 'SERVER_RESTARTED' }, 'INTERRUPTED', null],
    ['a session loss', { runStatus: 'PARTIAL', sessionLostUrl: 'http://127.0.0.1:9/admin/logout', lastAuthState: 'SESSION_LOST' }, 'SESSION_LOST', null],
    ['a verified write', { jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf('VERIFIED') }, 'WRITE_VERIFIED', 'OPEN_WRITE_REPORT'],
    ['an unknown write', { jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf('UNKNOWN', null) }, 'WRITE_UNKNOWN', null],
    // 書き込みの作業が中断で終わっても、書き込みの結果の記録（送ったかどうか分からない）を先に出す（7 章）。
    ['an unknown write of an interrupted job', {
      jobKind: 'WRITE_CREATE', runStatus: null, state: 'INTERRUPTED', failureReason: 'WORKER_EXITED', write: writeOf('UNKNOWN', null),
    }, 'WRITE_UNKNOWN', null],
    ['a failed write job without its record', { jobKind: 'WRITE_CREATE', runStatus: null, state: 'FAILED', failureReason: 'WORKER_START_FAILED' }, 'FAILED', null],
    ['a partial write', { jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf('PARTIAL') }, 'WRITE_PARTIAL', 'OPEN_WRITE_REPORT'],
    ['a blocked write', { jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf('BLOCKED', null) }, 'WRITE_NOT_SENT', null],
    ['a write without its record yet', { jobKind: 'WRITE_UPDATE', runStatus: null, write: null }, 'WRITE_PENDING', null],
    ['a finished discovery', { jobKind: 'DISCOVERY' }, 'DISCOVERY_FINISHED', 'OPEN_DISCOVERY'],
    ['a finished read check', { jobKind: 'READ_CHECK' }, 'READ_CHECK_FINISHED', 'OPEN_READ_CHECKS'],
    ['a successful login check', { jobKind: 'LOGIN_CHECK', runStatus: null, autoLogin: { result: 'SUCCEEDED', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null } }, 'LOGIN_CHECK_SUCCEEDED', null],
  ] as const)('%s', (_name, overrides, result, primary) => {
    const summary = summaryOf(overrides as Partial<Facts>);
    expect(summary.result).toBe(result);
    expect(summary.primary).toBe(primary);
  });

  it('decides the entry check by the end reason, the auth setup state and whether a login page was seen', () => {
    const entry = (endReason: string, loginPage: boolean, entryCheckAuthSetup: Facts['entryCheckAuthSetup']) => summaryOf({
      jobKind: 'ENTRY_CHECK',
      runStatus: null,
      entryCheck: { endReason, facts: { loginPage } } as unknown as Facts['entryCheck'],
      entryCheckAuthSetup,
    });
    expect(entry('READ', true, 'PRESENT')).toMatchObject({ result: 'ENTRY_CHECK_LOGIN_PAGE', primary: 'START_AUDIT', advance: { kind: 'SITE' } });
    expect(entry('READ', false, 'NOT_USED')).toMatchObject({ result: 'ENTRY_CHECK_READ', primary: 'START_AUDIT', advance: { kind: 'SITE' } });
    expect(entry('READ', true, 'PROPOSAL_INVALID')).toMatchObject({ result: 'ENTRY_CHECK_NEEDS_SETUP', primary: null, advance: null });
    expect(entry('LEFT_ALLOWED_ORIGINS', false, 'NOT_READ')).toMatchObject({ result: 'ENTRY_CHECK_NOT_READ', primary: null, advance: null });
    expect(summaryOf({ jobKind: 'ENTRY_CHECK', runStatus: null, entryCheck: null })).toMatchObject({ result: 'ENTRY_CHECK_NOT_READ', advance: null });
  });
});

// PL-R（設計書 14 章、13 章の 13。PL-2 の持ち越し）: 点検が最後まで終わったときだけ、報告を作る時に書いた小さなまとめ（`report-summary.json`）の問題の件数を、
// 結果の 1 行に出す。途中で終わった点検、まとめがない・読めない点検は、今の文のまま（件数を出さない）。
describe('PL-R: the number of problems in the result line of a finished audit', () => {
  const reportSummary = (problemCount: number) => ({ problemCount, notFullyCheckedPageCount: 0 });

  it('gives the number of problems of a complete audit whose small summary was read', () => {
    expect(summaryOf({ artifacts: [REPORT], reportSummary: reportSummary(2) })).toMatchObject({ result: 'AUDIT_COMPLETE', problemCount: 2 });
    expect(summaryOf({ artifacts: [REPORT], reportSummary: reportSummary(0) })).toMatchObject({ result: 'AUDIT_COMPLETE', problemCount: 0 });
  });

  it('gives no number when the audit ended part way, ended for safety, or has no readable small summary', () => {
    expect(summaryOf({ artifacts: [REPORT] }).problemCount).toBeNull();
    expect(summaryOf({ runStatus: 'PARTIAL', artifacts: [REPORT], reportSummary: reportSummary(2) }).problemCount).toBeNull();
    expect(summaryOf({ runStatus: 'ABORTED_BY_SAFETY', artifacts: [REPORT], reportSummary: reportSummary(2) }).problemCount).toBeNull();
    expect(summaryOf({ state: 'INTERRUPTED', runStatus: null, reportSummary: reportSummary(2) }).problemCount).toBeNull();
    expect(summaryOf({ jobKind: 'DISCOVERY', reportSummary: reportSummary(2) }).problemCount).toBeNull();
    expect(summaryOf({ active: true, state: 'RUNNING', runStatus: null, finishedAt: null, reportSummary: reportSummary(2) }).problemCount).toBeNull();
  });
});

describe('PL-2: the automatic move after a success (3 章の 5)', () => {
  it('moves a complete audit and a partial audit to the site, and nothing else of the audits', () => {
    expect(summaryOf({ artifacts: [REPORT] }).advance).toEqual({ kind: 'SITE' });
    // PL-U（設計書 14.1 の U1）: 一部のページを見られなかった点検（`AUDIT_PARTIAL`）も、完了と同じくサイトの画面へ移す。
    expect(summaryOf({ runStatus: 'PARTIAL', artifacts: [REPORT] })).toMatchObject({ result: 'AUDIT_PARTIAL', advance: { kind: 'SITE' } });
    // PL-U の修正の 1 回目（14.1 の判断）: 利用者が「止める」で止めた点検（Run の終わりの理由が `STOPPED_BY_SIGNAL`）は、作業の画面に残す。
    // OP-1 修正の 2 回目: 人が止めたかは、ジョブに残る「止める」の要求の記録（`stopRequestedAt`）で決める（止めた点検の行には、いつも要求の日時が残る）。
    const stoppedEnd = {
      lastExecutionEndReason: 'STOPPED_BY_SIGNAL', reasons: ['RUN_INTERRUPTED'], partialPageCount: 0, failedPageCount: 0, skippedPageCount: 1, checkedScreensOnly: false,
    } as const;
    const stopRequestedAt = '2026-10-26T00:00:30Z';
    expect(summaryOf({ runStatus: 'PARTIAL', artifacts: [REPORT], runEnd: stoppedEnd, stopRequestedAt } as Partial<Facts>))
      .toMatchObject({ result: 'AUDIT_PARTIAL', advance: null });
    expect(summaryOf({ runStatus: 'PARTIAL', artifacts: [REPORT], runEnd: { ...stoppedEnd, lastExecutionEndReason: 'COMPLETED' } } as Partial<Facts>).advance)
      .toEqual({ kind: 'SITE' });
    // OP-1 修正の 2 回目（14.1 の U1）: ログインを待つ間に止めた点検は、Run がまだなく、Run の終わりの記録がない（`runEnd` が `null`）。それでも、止める要求の
    // 記録があれば、作業の画面に残す（単独の点検・まとめて実行の段・続けて始めた下調べのどれでも）。
    expect(summaryOf({ runStatus: null, runId: null, runEnd: null, stopRequestedAt }).advance).toBeNull();
    expect(summaryOf({ runStatus: 'COMPLETE', artifacts: [REPORT], runEnd: null, stopRequestedAt }).advance).toBeNull();
    expect(summaryOf({ jobKind: 'ENTRY_CHECK', runEnd: null, stopRequestedAt, entryCheckFollowUp: { state: 'SKIPPED' } } as Partial<Facts>).advance).toBeNull();
    for (const overrides of [
      { active: true, state: 'RUNNING', runStatus: null, finishedAt: null },
      { runStatus: 'ABORTED_BY_SAFETY' },
      { state: 'FAILED', runStatus: null, failureReason: 'WORKER_START_FAILED' },
      { state: 'INTERRUPTED', runStatus: null, failureReason: 'SERVER_RESTARTED' },
      { runStatus: 'PARTIAL', sessionLostUrl: 'http://127.0.0.1:9/admin/logout' },
    ] as const) {
      expect(summaryOf(overrides as Partial<Facts>).advance, JSON.stringify(overrides)).toBeNull();
    }
  });

  // OP-U（設計者の判断の 1）: 移り先は送信の扱いによらない。既定の「サイトの通信を止めない」で通した点検も、読み取りだけと同じ所へ移す（前は移さなかった）。
  it('moves a finished audit and the stages of a finished chain to the same place whatever the send policy', () => {
    const passed = {
      policy: 'PASS_EXCEPT_DELETE', passedRequests: 2, passedOtherOriginRequests: 0, passedWebSockets: 0,
      passedWebSocketsOutsideGuard: 0, passedDangerousWebSockets: 0, webSocketCaution: false,
    } as const;
    const readOnly = { ...passed, policy: 'READ_ONLY', passedRequests: 0 } as const;
    // 発見と READ の確かめの記録は、通した数を持たない。
    const passedWithoutCount = { ...passed, passedRequests: null, passedOtherOriginRequests: null, passedWebSockets: null } as const;
    const finished = chainOf('FINISHED', [['DONE', BASE.jobId], ['DONE', 'job-pl2-discovery'], ['DONE', 'job-pl2-read']]);
    for (const overrides of [
      {},
      { runStatus: 'PARTIAL' },
      { stageChain: finished },
      { jobKind: 'DISCOVERY', runStatus: null, stageChain: finished },
      { jobKind: 'READ_CHECK', runStatus: null, stageChain: finished },
      { jobKind: 'ENTRY_CHECK', runStatus: null, entryCheckFollowUp: { state: 'SKIPPED' } },
    ] as const) {
      const expected = summaryOf({ ...overrides, auditSend: readOnly } as Partial<Facts>).advance;
      expect(expected, JSON.stringify(overrides)).not.toBeNull();
      expect(summaryOf({ ...overrides, auditSend: passed } as Partial<Facts>).advance, JSON.stringify(overrides)).toEqual(expected);
      expect(summaryOf({ ...overrides, auditSend: passedWithoutCount } as Partial<Facts>).advance, JSON.stringify(overrides)).toEqual(expected);
    }
    expect(summaryOf({ auditSend: passed }).advance).toEqual({ kind: 'SITE' });
  });

  it('does not move while the automatic registration from the manual login is awaited', () => {
    expect(summaryOf({}, true)).toMatchObject({ advance: null, awaitingRegistration: true });
  });

  it('moves a verified write to its scenario, and never an unknown or partial write', () => {
    expect(summaryOf({ jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf('VERIFIED') }).advance).toEqual({ kind: 'SCENARIO', scenarioId: 'scenario-pl2' });
    for (const result of ['UNKNOWN', 'PARTIAL', 'BLOCKED', 'FAILED', null] as const) {
      expect(summaryOf({ jobKind: 'WRITE_CREATE', runStatus: null, write: writeOf(result) }).advance, String(result)).toBeNull();
    }
  });

  // OP-G2（OP-G の指示書の 6。PL 3 章の 5）: まとめて実行の段が進んでも、見ている点検の作業の画面にとどめる（前は、動いている次の段の作業へ移していたので、
  // 書き込みの段の間は「操作さがしが終わりました。」だけの画面になった）。最後まで行ったらサイトの画面へ移す（今どおり）。
  it('keeps the inspection screen while the chain runs, and moves to the site when the chain finished', () => {
    const running = chainOf('RUNNING', [['DONE', BASE.jobId], ['RUNNING', 'job-pl2-discovery']]);
    expect(summaryOf({ stageChain: running }).advance).toBeNull();
    // 次のステップをまだ始めていない間も、移さない。
    expect(summaryOf({ stageChain: chainOf('RUNNING', [['DONE', BASE.jobId], ['PENDING', null]]) }).advance).toBeNull();
    const finished = chainOf('FINISHED', [['DONE', BASE.jobId], ['DONE', 'job-pl2-discovery'], ['NOT_NEEDED', null]]);
    expect(summaryOf({ stageChain: finished }).advance).toEqual({ kind: 'SITE' });
    expect(summaryOf({ jobId: 'job-pl2-discovery', jobKind: 'DISCOVERY', stageChain: finished }).advance).toEqual({ kind: 'SITE' });
    expect(summaryOf({ stageChain: chainOf('STOPPED', [['STOPPED', BASE.jobId]]) }).advance).toBeNull();
    // OP-G（指示書の 4）: チェックした画面を 1 つも試せずに終えた点検（書き込みの段がない）も、読み取りの段は終えたので、どの段の作業からもサイトの画面へ。
    const notTried = { ...chainOf('STOPPED', [['DONE', BASE.jobId], ['STOPPED', 'job-pl2-discovery'], ['NOT_NEEDED', null]]), stopReason: 'WRITE_NOT_TRIED' as const };
    expect(summaryOf({ stageChain: notTried }).advance).toEqual({ kind: 'SITE' });
    expect(summaryOf({ jobId: 'job-pl2-discovery', jobKind: 'DISCOVERY', stageChain: notTried }).advance).toEqual({ kind: 'SITE' });
    // PL-U（14.1 の U1）: 点検のステップが一部のページを見られずに終わったときも、連鎖が動いている間は、点検の画面にとどまる。
    expect(summaryOf({ runStatus: 'PARTIAL', stageChain: running }).advance).toBeNull();
  });

  // OP-G2: 点検の画面にとどまる間は、要点の 1 行目で今の段を言う（判定はサーバの要点の 1 か所。画面は描くだけ）。結果の報告はまだ出さない（点検は続いている）。
  it('tells the stage the chain is running now, while the inspection screen waits', () => {
    const discovering = chainOf('RUNNING', [['DONE', BASE.jobId], ['RUNNING', 'job-pl2-discovery']]);
    const reading = chainOf('RUNNING', [['DONE', BASE.jobId], ['DONE', 'job-pl2-discovery'], ['RUNNING', 'job-pl2-read']]);
    const between = chainOf('RUNNING', [['DONE', BASE.jobId], ['DONE', 'job-pl2-discovery'], ['NOT_NEEDED', null]]);
    const writing = { ...between, writeStageJobIds: ['job-pl2-create'] };
    const finishedAudit = { artifacts: [REPORT] } as const;
    expect(summaryOf({ ...finishedAudit, stageChain: discovering })).toMatchObject({ chainStage: 'DISCOVERY', primary: null });
    expect(summaryOf({ ...finishedAudit, stageChain: reading }).chainStage).toBe('READ_CHECK');
    expect(summaryOf({ ...finishedAudit, stageChain: between }).chainStage).toBe('NEXT');
    expect(summaryOf({ ...finishedAudit, stageChain: writing, stageChainWriteKind: 'WRITE_CREATE' })).toMatchObject({ chainStage: 'WRITE_CREATE', primary: null });
    expect(summaryOf({ ...finishedAudit, stageChain: writing, stageChainWriteKind: 'WRITE_UPDATE' }).chainStage).toBe('WRITE_UPDATE');
    // 書き込みの段を締めた後、次の段を準備している間。
    expect(summaryOf({ ...finishedAudit, stageChain: writing }).chainStage).toBe('NEXT');
    // 見ている作業が動いている間は、その作業の 1 行（今どおり）。連鎖が終わったら、今どおりの結果と主のボタン。
    expect(summaryOf({ active: true, state: 'RUNNING', runStatus: null, finishedAt: null, stageChain: chainOf('RUNNING', [['RUNNING', BASE.jobId]]) }).chainStage)
      .toBeNull();
    const finished = chainOf('FINISHED', [['DONE', BASE.jobId], ['DONE', 'job-pl2-discovery'], ['NOT_NEEDED', null]]);
    expect(summaryOf({ ...finishedAudit, stageChain: finished })).toMatchObject({ chainStage: null, primary: 'OPEN_REPORT' });
    expect(summaryOf({ ...finishedAudit }).chainStage).toBeNull();
  });

  it('does not move the single discovery, read check and login check jobs (no next screen in the flow)', () => {
    expect(summaryOf({ jobKind: 'DISCOVERY' }).advance).toBeNull();
    expect(summaryOf({ jobKind: 'READ_CHECK' }).advance).toBeNull();
    expect(summaryOf({ jobKind: 'LOGIN_CHECK', runStatus: null, autoLogin: { result: 'SUCCEEDED', submitted: 'YES', retryAfterUntil: null, formInvalidReason: null } }).advance)
      .toBeNull();
  });
});

describe('PL-2: the registration of the login stage rows (4 章の 2)', () => {
  it('is done after the automatic registration, needed when a row can still be registered, and none otherwise', () => {
    expect(summaryOf({ loginStage: { ...LOGIN_STAGE, autoRegistration: { result: 'SAVED', profileRevision: 2, addedServiceOrigins: [] } } }).loginStageRegistration)
      .toBe('DONE');
    expect(summaryOf({ loginStage: { ...LOGIN_STAGE, autoRegistration: { result: 'SKIPPED', reason: 'NOTHING_NEW' } } }).loginStageRegistration).toBe('DONE');
    expect(summaryOf({ loginStage: { ...LOGIN_STAGE, autoRegistration: { result: 'SKIPPED', reason: 'MULTIPLE_TOKEN_TARGETS' } } }).loginStageRegistration)
      .toBe('NEEDED');
    expect(summaryOf({ state: 'FAILED', runStatus: null, failureReason: 'LOGIN_TIMEOUT', loginStage: LOGIN_STAGE }).loginStageRegistration).toBe('NEEDED');
    expect(summaryOf({ loginStage: LOGIN_STAGE }, true).loginStageRegistration).toBe('NONE');
    expect(summaryOf({ loginStage: { ...LOGIN_STAGE, blockedRequests: { requests: [], unlisted: 0 } } }).loginStageRegistration).toBe('NONE');
    expect(summaryOf({}).loginStageRegistration).toBe('NONE');
  });

  // DEF-194（設計書 `2026-11-04-beaksight-login-session-design.md` 3.3）: 自動ログインの段で通した行と、削除・危険な語で止めた行だけなら、「行を選んで登録して
  // ください」を出さない（登録の案がない）。決まりで止めたのでない登録のない行が残れば、今のとおり出す。
  it('is none when only the rows passed as the site sends and the rows blocked by the send rule remain (DEF-194)', () => {
    const rowOf = (reason: 'AUTOMATED_LOGIN_PASSED' | 'AUTOMATED_LOGIN_RULE_BLOCKED' | 'UNREGISTERED_NON_READ', path: string) =>
      ({ origin: 'https://service.example.invalid', path, resourceType: 'fetch' as const, reason, count: 1 });
    const automatedOnly = {
      scriptLogin: null,
      blockedRequests: { requests: [rowOf('AUTOMATED_LOGIN_RULE_BLOCKED', '/rest/v1/rpc/delete_member')], unlisted: 0 },
      passedRequests: { requests: [rowOf('AUTOMATED_LOGIN_PASSED', '/functions/v1/sync_access')], unlisted: 0 },
    } as unknown as NonNullable<Facts['loginStage']>;
    expect(summaryOf({ state: 'FAILED', runStatus: null, failureReason: 'LOGIN_TIMEOUT', loginStage: automatedOnly }).loginStageRegistration).toBe('NONE');
    expect(summaryOf({ loginStage: automatedOnly }).loginStageRegistration).toBe('NONE');
    const withUnregistered = {
      ...automatedOnly,
      blockedRequests: { requests: [...automatedOnly.blockedRequests!.requests, rowOf('UNREGISTERED_NON_READ', '/rest/v1/rpc/resolve_tenant')], unlisted: 0 },
    } as unknown as NonNullable<Facts['loginStage']>;
    expect(summaryOf({ state: 'FAILED', runStatus: null, failureReason: 'LOGIN_TIMEOUT', loginStage: withUnregistered }).loginStageRegistration).toBe('NEEDED');
  });
});

describe('PL-2: the estimate while waiting (13 章の 11。DEF-192: 2026-11-04 改)', () => {
  /** 進み具合の知らせ（読んだページ・見つけたページ・ページの上限・経過だけを変える）。 */
  const progressOf = (pagesFinished: number, pagesDiscovered: number, maxPages: number, elapsedMs: number) => ({
    pagesFinished, pagesDiscovered, maxPages, elapsedMs, navigationCount: pagesFinished, pacingWaitMs: 0,
    requests: { allowedOrigins: { count: 3, peakPerMinute: 3 }, otherOrigins: { count: 0, peakPerMinute: 0 }, servedFromCache: 0, withheldOtherOrigins: 0 },
    recentPerMinute: { allowedOrigins: 3, otherOrigins: 0 },
  });
  /** DPROG (b): 見積もりの基準（そのワーカーの実行から最初に受けた進み）。ここでは実行の始まり（0 ページ・0 ms）。 */
  const FROM_START = { pagesFinished: 0, elapsedMs: 0 };
  const limits = { maxRuntimeMs: 3 * 3_600_000, baseline: FROM_START };
  const running: Partial<Facts> = { active: true, state: 'RUNNING', runStatus: null, finishedAt: null };

  it('is the remaining pages times the actual time of one page, not over the rest of the runtime limit', () => {
    // 140 ページを 140 × 50 秒で読んだ。残り 3 ページ × 50 秒 = 150 秒。
    expect(progressRemainingMs({ pagesFinished: 140, pagesTotal: 143, elapsedMs: 140 * 50_000, maxRuntimeMs: 3 * 3_600_000, baseline: FROM_START })).toBe(150_000);
    // 時間の上限の残り（10 秒）を超えない。
    expect(progressRemainingMs({ pagesFinished: 2, pagesTotal: 20, elapsedMs: 3_590_000, maxRuntimeMs: 3_600_000, baseline: FROM_START })).toBe(10_000);
    // L14: 時間の上限を指定していなければ、残りのページの時間だけ（18 ページ × 1,795 秒）。
    expect(progressRemainingMs({ pagesFinished: 2, pagesTotal: 20, elapsedMs: 3_590_000, maxRuntimeMs: undefined, baseline: FROM_START })).toBe(18 * 1_795_000);
    expect(progressRemainingMs({ pagesFinished: 20, pagesTotal: 20, elapsedMs: 0, maxRuntimeMs: 3_600_000, baseline: FROM_START })).toBe(0);
    expect(progressRemainingMs({ pagesFinished: 1, pagesTotal: 20, elapsedMs: 4_000_000, maxRuntimeMs: 3_600_000, baseline: FROM_START })).toBe(0);
    // 読んだページがまだなければ、求めない。
    expect(progressRemainingMs({ pagesFinished: 0, pagesTotal: 20, elapsedMs: 1_000, maxRuntimeMs: 3_600_000, baseline: FROM_START })).toBeNull();
  });

  it('DPROG (b): measures one page by the pages this worker run read since its first progress, not by the pages of the earlier runs', () => {
    // 続きの実行: 前の実行で 100 ページ。この実行の最初の進みは 101 ページ・50 秒。今 120 ページ・1,000 秒 → 19 ページを 950 秒（1 ページ 50 秒）。残り 3 ページ = 150 秒。
    const resumed = { pagesFinished: 120, pagesTotal: 123, elapsedMs: 1_000_000, maxRuntimeMs: undefined, baseline: { pagesFinished: 101, elapsedMs: 50_000 } };
    expect(progressRemainingMs(resumed)).toBe(150_000);
    // 最初の 1 回の進みだけでは求めない。
    expect(progressRemainingMs({ ...resumed, pagesFinished: 101, elapsedMs: 50_000 })).toBeNull();
    // 基準がない（画面のサーバがその実行の進みを受けていない）ときも、見積もりを出さない。
    expect(jobSummaryOf({ ...BASE, ...running, lastProgress: progressOf(3, 5, 20, 30_000) }, {
      estimateLimits: { maxRuntimeMs: undefined, baseline: null }, awaitingRegistration: false,
    }).estimate).toBeNull();
  });

  describe('DEF-332: from the work time of the pages the audit sends', () => {
    type Input = Parameters<typeof progressRemainingMs>[0];
    const remainingOf = (pageWork: Input['pageWork'], input: Partial<Input> = {}) =>
      progressRemainingMs({ pagesFinished: 4, pagesTotal: 10, elapsedMs: 400, maxRuntimeMs: undefined, baseline: FROM_START, ...input, pageWork });

    it('is the remaining work (less the part of the pages in progress, up to the mean page) over the degree of parallel work', () => {
      // 途中の画面がない: 平均 100、並びの度合い 400 ÷ 400 = 1。残り 6 画面 = 600。
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [] })).toBe(600);
      // 途中の画面 1 つ（40）: 残りの仕事 600 − 40、度合い (400 + 40) ÷ 440 = 1。
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [40] }, { elapsedMs: 440 })).toBe(560);
      // 途中の画面が平均より長い（500）: 引くのは平均まで。度合い 900 ÷ 900 = 1。
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [500] }, { elapsedMs: 900 })).toBe(500);
      // 並列: 平均 100、度合い (400 + 200) ÷ 150 = 4。残りの仕事 600 − (50 + 100 + 0) = 450。
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [50, 150, 0] }, { elapsedMs: 150 })).toBe(112.5);
      // 時間の上限の残りとの小さい方。
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [] }, { maxRuntimeMs: 450 })).toBe(50);
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [] }, { maxRuntimeMs: 300 })).toBe(0);
    });

    it('asks for a page read in this run after a resume, and never divides by zero, is negative or is not finite', () => {
      // 再開の後、まだ 1 画面も読み終えていない（前の実行の 4 画面の時間は入れない）。
      expect(remainingOf({ finishedWorkMs: 0, finishedPages: 0, inProgressMs: [300] })).toBeNull();
      // 再開の後の最初の 1 画面（100）: 基準からの進みが 0 でも求める。
      expect(remainingOf({ finishedWorkMs: 100, finishedPages: 1, inProgressMs: [] }, { elapsedMs: 100, baseline: { pagesFinished: 4, elapsedMs: 100 } })).toBe(600);
      expect(remainingOf({ finishedWorkMs: 0, finishedPages: 4, inProgressMs: [0] })).toBe(0);
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [] }, { elapsedMs: 0 })).toBe(0);
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [100, 100] }, { pagesTotal: 5 })).toBe(0);
      expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [] }, { pagesTotal: 3 })).toBe(0);
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(remainingOf({ finishedWorkMs: bad, finishedPages: 4, inProgressMs: [] })).toBeNull();
        expect(remainingOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [bad] })).toBeNull();
      }
    });

    it('is used by the estimate of the job, and without it the estimate stays the same', () => {
      const estimateOf = (pageWork: Input['pageWork']) => jobSummaryOf(
        { ...BASE, ...running, lastProgress: { ...progressOf(4, 10, 1000, 400), ...(pageWork === undefined ? {} : { pageWork }) } },
        { estimateLimits: limits, awaitingRegistration: false },
      ).estimate?.remainingMs;
      expect(estimateOf({ finishedWorkMs: 800, finishedPages: 4, inProgressMs: [] })).toBe(600);
      expect(estimateOf({ finishedWorkMs: 400, finishedPages: 4, inProgressMs: [100, 100] })).toBe(400 * 400 / 600);
      expect(estimateOf(undefined)).toBe(600);
    });
  });

  it('divides by the found pages up to the page limit, which grows with the found pages', () => {
    const at = (pagesDiscovered: number) =>
      jobSummaryOf({ ...BASE, ...running, lastProgress: progressOf(140, pagesDiscovered, 1000, 140 * 50_000) }, { estimateLimits: limits, awaitingRegistration: false }).estimate;
    expect(at(143)).toEqual({ jobKind: 'AUDIT', pagesFinished: 140, pagesTotal: 143, remainingMs: 150_000 });
    expect(at(150)).toEqual({ jobKind: 'AUDIT', pagesFinished: 140, pagesTotal: 150, remainingMs: 500_000 });
    // 見つけたページがページの上限を超えても、分母は上限まで。
    expect(at(1500)?.pagesTotal).toBe(1000);
    // 時間の上限の残りを超えない。
    expect(jobSummaryOf(
      { ...BASE, ...running, lastProgress: progressOf(3, 500, 1000, 3_500_000) },
      { estimateLimits: { maxRuntimeMs: 3_600_000, baseline: FROM_START }, awaitingRegistration: false },
    ).estimate).toEqual({ jobKind: 'AUDIT', pagesFinished: 3, pagesTotal: 500, remainingMs: 100_000 });
  });

  it('shows nothing before the first page is read, or without the limits', () => {
    expect(jobSummaryOf({ ...BASE, ...running }, { estimateLimits: limits, awaitingRegistration: false }).estimate).toBeNull();
    expect(jobSummaryOf({ ...BASE, ...running, lastProgress: progressOf(3, 5, 20, 30_000) }, { estimateLimits: null, awaitingRegistration: false }).estimate)
      .toBeNull();
  });

  it('DEF-195: gives the discovery job the same estimate', () => {
    expect(jobSummaryOf(
      { ...BASE, ...running, jobKind: 'DISCOVERY', lastProgress: progressOf(2, 6, 20, 20_000) },
      { estimateLimits: limits, awaitingRegistration: false },
    ).estimate).toEqual({ jobKind: 'DISCOVERY', pagesFinished: 2, pagesTotal: 6, remainingMs: 40_000 });
  });

  // DSEED2: 連鎖の操作さがしは、見つけた画面の分け方（ワーカーの数）を、分母が見つけた画面そのものの間だけ見積もりに添える。語は 1 か所で組み立てる。
  it('DSEED2: adds the split of the found screens of a chained discovery to the estimate, worded in one place', () => {
    const split = { fromAuditStage: 4, newlyFound: 2 };
    const estimateOf = (maxPages: number) => jobSummaryOf(
      { ...BASE, ...running, jobKind: 'DISCOVERY', lastProgress: { ...progressOf(2, 6, maxPages, 20_000), pagesDiscoveredSplit: split } },
      { estimateLimits: limits, awaitingRegistration: false },
    ).estimate;
    expect(estimateOf(20)).toEqual({ jobKind: 'DISCOVERY', pagesFinished: 2, pagesTotal: 6, pagesTotalSplit: split, remainingMs: 40_000 });
    // ページの上限で分母が見つけた画面より小さいときは、分けない。
    expect(estimateOf(5)?.pagesTotalSplit).toBeUndefined();
    expect(LOCAL_UI_AUDIT_TEXT.job.screensDiscoveredSplit('237', '225', '12')).toBe('237（点検から引き継いだ 225・新しく見つけた 12）');
  });

  // RCA-8（検索の確かめの設計書 2.3）: 見るだけの確かめも、この段が数えた検索の確かめの組（確かめた N / 全部 M）で見積もる。
  it('RCA-8: gives the READ check job the estimate of its search checks', () => {
    expect(jobSummaryOf(
      { ...BASE, ...running, jobKind: 'READ_CHECK', lastProgress: progressOf(2, 6, 20, 20_000) },
      { estimateLimits: limits, awaitingRegistration: false },
    ).estimate).toEqual({ jobKind: 'READ_CHECK', pagesFinished: 2, pagesTotal: 6, remainingMs: 40_000 });
  });

  it('DPROG: gives the inspection screen the estimate of the running stage while the chain runs', () => {
    const discovering = chainOf('RUNNING', [['DONE', BASE.jobId], ['RUNNING', 'job-dprog-discovery']]);
    const stage = { jobId: 'job-dprog-discovery', kind: 'DISCOVERY', progress: progressOf(2, 6, 20, 20_000) } as const;
    // 点検の作業は終わり、自分の進み具合（点検の数）は見積もりに使わない。
    expect(jobSummaryOf(
      { ...BASE, lastProgress: progressOf(217, 217, 1000, 1_000_000), stageChain: discovering, chainStageProgress: stage },
      { estimateLimits: limits, awaitingRegistration: false },
    ).estimate).toEqual({ jobKind: 'DISCOVERY', pagesFinished: 2, pagesTotal: 6, remainingMs: 40_000 });
  });

  it('does not say "at most" in the line (見つけたページが増えうる)', () => {
    const line = LOCAL_UI_JOB_SUMMARY_TEXT.progressEstimate('140', '143', '3');
    expect(line).toBe('読んだページ 140 / 143。あと 約 3 分');
    expect(line).not.toContain('長くても');
    // DPROG: 操作さがしの段は画面の語で、新しい画面が見つかると延びることを言う。
    expect(LOCAL_UI_JOB_SUMMARY_TEXT.stageProgressEstimate('2', '6', '1')).toBe('確かめた画面 2 / 見つけた画面 6。あと 約 1 分（新しい画面が見つかると延びます）');
  });
});

// D436（13 章の 11 の「まとめの段」）: 点検が全ページの作業を終えた後の終わりの処理の間は、ワーカーの段の知らせを要点に渡し、見積もりを出さない。段の知らせが
// ないときは今のまま。まとめて実行の点検の段でも同じ。
describe('D436: the finishing steps after the work on the pages', () => {
  const progress = {
    pagesFinished: 1071, pagesDiscovered: 1071, elapsedMs: 1_000_000, navigationCount: 1071, pacingWaitMs: 0,
    requests: { allowedOrigins: { count: 3, peakPerMinute: 3 }, otherOrigins: { count: 0, peakPerMinute: 0 }, servedFromCache: 0, withheldOtherOrigins: 0 },
    recentPerMinute: { allowedOrigins: 3, otherOrigins: 0 },
  };
  const limits = { estimateLimits: { maxRuntimeMs: undefined, baseline: { pagesFinished: 0, elapsedMs: 0 } }, awaitingRegistration: false };
  const running: Partial<Facts> = { active: true, state: 'RUNNING', runStatus: null, finishedAt: null };
  const report = { step: 'REPORT', bundleParts: { written: 120, total: 247 } } as const;

  it('gives the step instead of the estimate, and keeps the estimate without the step', () => {
    expect(jobSummaryOf({ ...BASE, ...running, lastProgress: { ...progress, finishing: { step: 'RECORD' } } }, limits))
      .toMatchObject({ result: 'RUNNING', finishing: { step: 'RECORD' }, estimate: null });
    expect(jobSummaryOf({ ...BASE, ...running, lastProgress: { ...progress, finishing: report } }, limits))
      .toMatchObject({ finishing: report, estimate: null });
    expect(jobSummaryOf({ ...BASE, ...running, lastProgress: progress }, limits))
      .toMatchObject({ finishing: null, estimate: { jobKind: 'AUDIT', pagesFinished: 1071, pagesTotal: 1071 } });
    // 止めている間は、止めた文のまま。
    expect(jobSummaryOf({ ...BASE, ...running, state: 'STOPPING', lastProgress: { ...progress, finishing: report } }, limits).finishing).toBeNull();
  });

  it('gives the step of the audit stage of a running chain', () => {
    const auditing = chainOf('RUNNING', [['RUNNING', 'job-d436-audit']]);
    const stage = { jobId: 'job-d436-audit', kind: 'AUDIT', progress: { ...progress, finishing: report } } as const;
    expect(jobSummaryOf({ ...BASE, jobKind: 'ENTRY_CHECK', stageChain: auditing, chainStageProgress: stage }, limits))
      .toMatchObject({ chainStage: 'AUDIT', finishing: report, estimate: null });
  });

  it('words the summary and the steps in the catalog', () => {
    const text = LOCAL_UI_JOB_SUMMARY_TEXT.finishing;
    expect(text.summary).toBe('ページの点検は終わりました。結果をまとめています。');
    expect(text.step).toEqual({ RECORD: '結果の記録を書いています（1 / 2）。', REPORT: '報告とまとめファイルを作っています（2 / 2）。' });
    expect(text.bundleParts('120', '247')).toBe('まとめファイル 120 / 247 個');
  });
});

// OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D3・D11、4.1.3 の 3・4）:
// - 手でのログインを待つ間、BeakSight がログインの終わりを判定できる（`loginEndDetection`）ときは、「ログインを終えた」を出さない。
// - 印つきの下調べ（作成の画面の「点検を始める」）は、続けて始めた点検の作業へ移す。始めるのを待つ間は移さずに読み直す。始めなかったときはサイトの画面へ移す。
describe('OP-1: the login confirmation and the audit started after the entry check', () => {
  const awaiting = { active: true, state: 'RUNNING', runStatus: null, finishedAt: null, lastAuthState: 'AWAITING_LOGIN' } as const;

  it('hides the login confirmation when BeakSight detects the end of the login', () => {
    expect(summaryOf({ ...awaiting, loginEndDetection: true } as Partial<Facts>).primary).toBeNull();
    expect(summaryOf({ ...awaiting, loginEndDetection: false } as Partial<Facts>).primary).toBe('CONFIRM_LOGIN');
    expect(summaryOf({ ...awaiting, loginEndDetection: null } as Partial<Facts>).primary).toBe('CONFIRM_LOGIN');
  });

  it('moves to the audit started after the entry check, waits while it is pending, and goes to the site when it did not start', () => {
    const entry = (entryCheckFollowUp: Facts['entryCheckFollowUp'], endReason = 'READ', loginPage = true) => summaryOf({
      jobKind: 'ENTRY_CHECK',
      runStatus: null,
      entryCheck: { endReason, facts: { loginPage } } as unknown as Facts['entryCheck'],
      entryCheckAuthSetup: 'PRESENT',
      entryCheckFollowUp,
    });
    expect(entry({ state: 'STARTED', jobId: 'job-chain' })).toMatchObject({ advance: { kind: 'JOB', jobId: 'job-chain' }, awaitingRegistration: false });
    expect(entry({ state: 'WAITING' })).toMatchObject({ advance: null, awaitingRegistration: true });
    expect(entry({ state: 'SKIPPED' })).toMatchObject({ advance: { kind: 'SITE' } });
    // 下調べが読めなかったときも、始めなかったのでサイトの画面へ移る（サイトの画面が理由を出す）。
    expect(entry({ state: 'SKIPPED' }, 'LEFT_ALLOWED_ORIGINS', false)).toMatchObject({ advance: { kind: 'SITE' } });
    expect(entry(null)).toMatchObject({ advance: { kind: 'SITE' } });
  });
});

// OP-2 の修正の 1 回目（指示書の 8）: 書き込みの段を含む点検（まとめて実行）の後は、サイトの画面へ移す。操作さがし・見るだけの確かめ・書き込みの手順への
// 案内（主のボタン）は出さない。書き込みの段の作業の画面からも、書き込みの手順の詳細へは移さない。止めた点検と、安全の違反で止まった点検は移さない（今どおり）。
describe('OP-2 fix round 1: the inspection with the write stages', () => {
  const withWrites = (state: 'RUNNING' | 'FINISHED' | 'STOPPED', stopReason: NonNullable<Facts['stageChain']>['stopReason'] = null): NonNullable<Facts['stageChain']> => ({
    ...chainOf(state, [['DONE', BASE.jobId], ['DONE', 'job-op2-discovery'], ['DONE', 'job-op2-read']]),
    stopReason,
    writeStageJobIds: ['job-op2-create', 'job-op2-update'],
  });
  const readStage = { jobId: 'job-op2-read', jobKind: 'READ_CHECK' } as const;
  const writeStage = { jobId: 'job-op2-update', jobKind: 'WRITE_UPDATE', runStatus: null, write: writeOf('VERIFIED') } as const;

  it('moves to the site when the inspection with the write stages ended, from the read stage and from a write stage', () => {
    expect(summaryOf({ ...readStage, stageChain: withWrites('FINISHED') }).advance).toEqual({ kind: 'SITE' });
    expect(summaryOf({ ...writeStage, stageChain: withWrites('FINISHED') }).advance).toEqual({ kind: 'SITE' });
    // 結果が分からない書き込みの後で止まった点検も、サイトの画面へ（行に結果が出る）。
    expect(summaryOf({ ...writeStage, write: writeOf('UNKNOWN'), stageChain: withWrites('STOPPED', 'WRITE_RESULT_UNKNOWN') }).advance).toEqual({ kind: 'SITE' });
  });

  it('waits while the write stages run, and keeps the screen after a safety stop and a stop by the person', () => {
    expect(summaryOf({ ...readStage, stageChain: withWrites('RUNNING') }).advance).toBeNull();
    expect(summaryOf({ ...writeStage, stageChain: withWrites('STOPPED', 'SAFETY_VIOLATION') }).advance).toBeNull();
    expect(summaryOf({ ...writeStage, stopRequestedAt: '2026-10-27T00:00:00Z', stageChain: withWrites('STOPPED', 'USER_STOPPED') }).advance).toBeNull();
  });

  // RS6: 書き込みの段から続けたときの、ログインのためだけの読み取りの段の作業は、書き込みの段が始まったら、その作業の画面へ移す。
  it('moves the login-only read stage of a resumed chain to the first write stage once it started', () => {
    const resumed = (writeStageJobIds: readonly string[]): NonNullable<Facts['stageChain']> =>
      ({ ...withWrites('RUNNING'), loginOnlyJobId: readStage.jobId, writeStageJobIds });
    expect(summaryOf({ ...readStage, stageChain: resumed([]) }).advance).toBeNull();
    expect(summaryOf({ ...readStage, stageChain: resumed(['job-op2-create']) }).advance).toEqual({ kind: 'JOB', jobId: 'job-op2-create' });
  });

  it('shows no guidance to the discovery, the read checks or the write procedures', () => {
    expect(summaryOf({ ...readStage, stageChain: withWrites('FINISHED') }).primary).toBeNull();
    expect(summaryOf({ jobId: 'job-op2-discovery', jobKind: 'DISCOVERY', stageChain: withWrites('FINISHED') }).primary).toBeNull();
    // 書き込みの段の報告は今どおり見られる（書き込みの手順への案内ではない）。
    expect(summaryOf({ ...writeStage, stageChain: withWrites('FINISHED') }).primary).toBe('OPEN_WRITE_REPORT');
  });
});
