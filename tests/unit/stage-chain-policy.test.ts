// FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1、5 章の 2026-10-22 の FM2d の Blocker の行）: まとめて実行の決まり
// （`src/control/job/stage-chain-policy.ts`。純粋な関数と閉じた一覧だけ）。
// - 段の並びはモードで決める（`TEST_AUTH_PASSIVE`: 監査 → 発見 → READ、公開の監査: なし）。MI-5（設計書
//   `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 書き込みのモードでも監査を始められるので、`TEST_APPROVED_WRITE` も監査 → 発見 → READ にした
//   （前は発見 → READ）。
// - 次の段へ進むか: 進むのは `COMPLETE` と、止める理由のない `PARTIAL`（ページ・時間の上限、ページ単位の理由）。止める理由は閉じた一覧（利用者の停止、Safety の
//   違反、サイトの不調、セッションの切れ、`FAILED`、サービスの要求の上限、改訂の変化）。
// - READ の確かめは、定義が 1 件以上のときだけ。0 件なら「行わなかった」（失敗にしない）。
import { describe, expect, it } from 'vitest';
import { INCOMPLETE_REASON_CODES } from '../../src/core/contracts.js';
import {
  CHAIN_REASON_CODE_DECISIONS,
  CHAIN_STOP_REASONS,
  chainAdvanceDecisionOf,
  chainReadCheckDecisionOf,
  chainStagesOfMode,
  chainStartPointOf,
  type ChainAdvanceInput,
  type ChainStartFacts,
  type ChainStartJobFact,
  type ChainStartLastEndReason,
  type ChainStartPoint,
} from '../../src/control/job/stage-chain-policy.js';
import type { WorkerChainStageSequence } from '../../src/control/worker-protocol.js';

const ran = (overrides: Partial<ChainAdvanceInput> = {}): ChainAdvanceInput => ({
  stopRequested: false,
  outcomeRan: true,
  stageResultValid: true,
  stageRunStatus:'COMPLETE',
  incompleteReasonCodes: [],
  sessionLost: false,
  profileRevisionUnchanged: true,
  ...overrides,
});

describe('FM2d: the stages of the chained run by the mode', () => {
  it('chains the audit, the discovery and the READ check in TEST_AUTH_PASSIVE and in TEST_APPROVED_WRITE (MI-5)', () => {
    expect(chainStagesOfMode('TEST_AUTH_PASSIVE')).toEqual(['AUDIT', 'DISCOVERY', 'READ_CHECK']);
    expect(chainStagesOfMode('TEST_APPROVED_WRITE')).toEqual(['AUDIT', 'DISCOVERY', 'READ_CHECK']);
    expect(chainStagesOfMode('PUBLIC_PASSIVE')).toBeNull();
  });
});

describe('FM2d: whether the chained run goes to the next stage', () => {
  it('continues after COMPLETE, and after PARTIAL by the page or the time limit and by page level reasons', () => {
    expect(chainAdvanceDecisionOf(ran())).toEqual({ kind: 'CONTINUE' });
    for (const codes of [['MAX_PAGES_REACHED'], ['MAX_RUNTIME_REACHED'], ['MAX_DEPTH_REACHED'], ['NAVIGATION_FAILED', 'COLLECTOR_INCOMPLETE']] as const) {
      expect(chainAdvanceDecisionOf(ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: codes })), codes.join()).toEqual({ kind: 'CONTINUE' });
    }
  });

  it.each([
    ['the user stop', ran({ stopRequested: true }), 'USER_STOPPED'],
    ['the run interrupted', ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: ['RUN_INTERRUPTED'] }), 'USER_STOPPED'],
    ['the safety violation', ran({ stageRunStatus:'ABORTED_BY_SAFETY', incompleteReasonCodes: ['SAFETY_INVARIANT_VIOLATION'] }), 'SAFETY_VIOLATION'],
    ['the safety violation abort', ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: ['SAFETY_VIOLATION_ABORT'] }), 'SAFETY_VIOLATION'],
    ['the aborted by safety status', ran({ stageRunStatus:'ABORTED_BY_SAFETY' }), 'SAFETY_VIOLATION'],
    ['the site unavailable', ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: ['SITE_UNAVAILABLE'] }), 'SITE_UNAVAILABLE'],
    ['the session lost', ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: ['AUTH_SESSION_LOST'] }), 'SESSION_LOST'],
    ['the session lost state', ran({ stageRunStatus:'PARTIAL', sessionLost: true }), 'SESSION_LOST'],
    ['the service request limit', ran({ stageRunStatus:'PARTIAL', incompleteReasonCodes: ['MAX_PAGES_REACHED', 'SERVICE_REQUEST_LIMIT_REACHED'] }),
      'SERVICE_REQUEST_LIMIT_REACHED'],
    ['FAILED', ran({ stageRunStatus:'FAILED', incompleteReasonCodes: ['PREFLIGHT_FAILED'] }), 'STAGE_FAILED'],
    ['the stage that did not run', ran({ outcomeRan: false, stageRunStatus:null }), 'STAGE_FAILED'],
    ['the stage result that cannot be read', ran({ stageResultValid: false }), 'STAGE_FAILED'],
    ['the profile revision changed', ran({ profileRevisionUnchanged: false }), 'PROFILE_REVISION_CHANGED'],
  ] as const)('stops by %s', (_case, input, reason) => {
    expect(chainAdvanceDecisionOf(input)).toEqual({ kind: 'STOP', reason });
    expect(CHAIN_STOP_REASONS).toContain(reason);
  });

  // FM2R の I-4: 一覧にない理由で「進む」に倒れない。すべての理由のコードを、止める理由か「進む」に分ける（型で強制）。Run 単位の理由は止める。
  it.each([
    ['CHECKPOINT_WRITE_FAILED'], ['SAFETY_LEDGER_TRUNCATED'], ['UNHANDLED_FAILURE'], ['EXECUTION_INCOMPLETE'], ['REQUIRED_ARTIFACT_INVALID'],
    ['PREFLIGHT_FAILED'], ['RUN_DIRECTORY_UNAVAILABLE'],
    ['REQUIRED_WORK_SKIPPED'], ['REQUIRED_WORK_BLOCKED'], ['REQUIRED_WORK_TIMED_OUT'], ['REQUIRED_WORK_NOT_OBSERVED'], ['REQUIRED_WORK_NOT_VERIFIED'],
    ['REQUIRED_WORK_FAILED'],
  ] as const)('stops by the run level reason %s (the stage failed)', (code) => {
    expect(chainAdvanceDecisionOf(ran({ stageRunStatus: 'PARTIAL', incompleteReasonCodes: [code] }))).toEqual({ kind: 'STOP', reason: 'STAGE_FAILED' });
  });

  it('classifies every incomplete reason code (no code falls back to continue unnoticed)', () => {
    expect(Object.keys(CHAIN_REASON_CODE_DECISIONS).sort()).toEqual([...INCOMPLETE_REASON_CODES].sort());
    const continuing = INCOMPLETE_REASON_CODES.filter((code) => CHAIN_REASON_CODE_DECISIONS[code] === 'CONTINUE');
    expect(continuing).toEqual([
      'DEADLINE_EXCEEDED', 'EVALUATION_FAILED', 'PAGE_CLOSED', 'NAVIGATION_FAILED', 'DOM_READINESS_FAILED', 'SCROLL_TARGET_UNRESOLVED', 'SCROLL_NOT_ADVANCED',
      'INNER_SCROLL_CONTAINER_NOT_TRAVERSED', 'INNER_SCROLL_SCAN_LIMIT_REACHED', 'SCROLL_TARGET_UNSTABLE', 'POSITION_NOT_AT_ORIGIN', 'LAYOUT_COMPARISON_LIMIT_REACHED',
      'RESOURCE_LIMIT_REACHED', 'INVALID_BROWSER_DATA', 'PAGE_NAVIGATION_LIMIT_REACHED', 'PAGE_SUBRESOURCE_LIMIT_REACHED',
      // DEF-210: 通知の枠の閉じる押下の移動を止めた（ページ単位の理由）。
      'NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED',
      // DEF-250 の c: 点検の途中で、画面が外部スキームへ移ろうとしたか、誤りの画面に替わった（ページ単位の理由）。
      'DOCUMENT_LEFT_DURING_AUDIT',
      // DEF-225: 開くとファイルのダウンロードになる画面（ページ単位の理由）。
      'DOWNLOAD_RESPONSE', 'MAX_PAGES_REACHED', 'MAX_DEPTH_REACHED',
      'MAX_RUNTIME_REACHED', 'COLLECTOR_INCOMPLETE', 'RULE_EVALUATION_FAILED', 'PAGE_CRASHED',
      // L0: 進みの見張りが段を終えた（ページ単位の理由）。
      'STAGE_UNRESPONSIVE', 'STAGE_NEVER_QUIET',
      // DUP: 表示の中身が点検した画面と同じなので、Mobile を始めなかった。
      'SAME_CONTENT_AS_EARLIER_PAGE',
      // 同じ型の画面は 1 件だけ詳しく点検する: 同じ型の見本を詳しく点検したので、Mobile を始めなかった。
      'SAME_TEMPLATE_AS_EARLIER_PAGE',
    ]);
    // 一覧にない値（型の外から来たもの）は、止める側に倒す。
    expect(chainAdvanceDecisionOf(ran({ stageRunStatus: 'PARTIAL', incompleteReasonCodes: ['NOT_A_CODE' as never] })))
      .toEqual({ kind: 'STOP', reason: 'STAGE_FAILED' });
  });

  it('puts the user stop and the safety violation before the other reasons', () => {
    expect(chainAdvanceDecisionOf(ran({ stopRequested: true, stageRunStatus:'ABORTED_BY_SAFETY' }))).toEqual({ kind: 'STOP', reason: 'USER_STOPPED' });
    expect(chainAdvanceDecisionOf(ran({ stageRunStatus:'ABORTED_BY_SAFETY', sessionLost: true, profileRevisionUnchanged: false })))
      .toEqual({ kind: 'STOP', reason: 'SAFETY_VIOLATION' });
  });

  it('has the closed list of the stop reasons', () => {
    expect(CHAIN_STOP_REASONS).toEqual([
      'USER_STOPPED',
      'SAFETY_VIOLATION',
      'SESSION_LOST',
      'SITE_UNAVAILABLE',
      'SERVICE_REQUEST_LIMIT_REACHED',
      'STAGE_FAILED',
      'PROFILE_REVISION_CHANGED',
      'NEXT_STAGE_REJECTED',
      // OP-2: 書き込みの段の結果が分からない。
      'WRITE_RESULT_UNKNOWN',
      // OP-F: チェックした画面のうち、試せなかった画面があった。
      'WRITE_NOT_TRIED',
    ]);
  });
});

describe('FM2d: the READ check stage needs a definition', () => {
  it('runs the READ check with one or more definitions, and does not run it (not a failure) with none', () => {
    expect(chainReadCheckDecisionOf(1)).toBe('RUN');
    expect(chainReadCheckDecisionOf(0)).toBe('NOT_NEEDED');
  });
});

// RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2・D3・D9）: 次の開始をどの段から始めるか。最後の連なりの段のジョブの行と、
// 点検の Run の保存・最後の段の成果物の終わり方から決める。
describe('RS1: where the next start of the chained run begins', () => {
  const STAGES = chainStagesOfMode('TEST_AUTH_PASSIVE') as WorkerChainStageSequence;
  const REVISION = 3;
  const job = (jobKind: ChainStartJobFact['jobKind'], overrides: Partial<ChainStartJobFact> = {}): ChainStartJobFact => ({
    jobId: `job-${jobKind.toLowerCase()}`,
    jobKind,
    profileRevision: REVISION,
    state: 'FINISHED',
    endKind: 'RAN',
    resultRunStatus: 'COMPLETE',
    runDirectory: `run-${jobKind.toLowerCase()}`,
    stopRequested: false,
    sessionLost: false,
    ...overrides,
  });
  const FINISHED_AUDIT = { finished: true, safetyViolation: false, sameConfig: true } as const;
  const facts = (lastChain: ChainStartFacts['lastChain'], startNew = false): ChainStartFacts =>
    ({ stages: STAGES, profileRevision: REVISION, startNew, lastChain });
  const chain = (
    jobs: readonly ChainStartJobFact[],
    auditRun: NonNullable<ChainStartFacts['lastChain']>['auditRun'] = FINISHED_AUDIT,
    lastJobEndReason: ChainStartLastEndReason | null = 'COMPLETED',
    lastJobSafetyViolationDetected = false,
    readCheck: NonNullable<ChainStartFacts['lastChain']>['readCheck'] = null,
  ): NonNullable<ChainStartFacts['lastChain']> => ({ chainId: 'job-audit', jobs, auditRun, lastJobEndReason, lastJobSafetyViolationDetected, readCheck });
  const at = (
    stageIndex: number,
    discoveryResume: Extract<ChainStartPoint, { kind: 'CONTINUE' }>['discoveryResume'] = null,
    auditRunDirectory: string | null = stageIndex === 0 ? null : 'run-audit',
    skippedReadCheckIds: readonly string[] = [],
  ): ChainStartPoint => ({
    kind: 'CONTINUE',
    chainId: 'job-audit',
    stageIndex,
    doneStageJobIds: ['job-audit', 'job-discovery'].slice(0, stageIndex),
    auditRunDirectory,
    discoveryResume,
    skippedReadCheckIds,
  });
  /** RS2: 止まった操作さがしの Run の続き。 */
  const RESUME_DISCOVERY = { runDirectory: 'run-discovery', previousJobIds: ['job-discovery'] } as const;

  it('starts a new chain from the audit without a chain, after a chain that went to the end, and when the user chose to start new', () => {
    expect(chainStartPointOf(facts(null))).toEqual({ kind: 'NEW' });
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY'), job('READ_CHECK')])))).toEqual({ kind: 'NEW' });
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { stopRequested: true })], FINISHED_AUDIT, 'STOPPED'), true)))
      .toEqual({ kind: 'NEW' });
  });

  it('continues the chain at the audit stage while the audit is not finished', () => {
    const unfinished = { finished: false, safetyViolation: false, sameConfig: true };
    expect(chainStartPointOf(facts(chain([job('AUDIT', { resultRunStatus: 'PARTIAL', stopRequested: true })], unfinished)))).toEqual(at(0));
    // ワーカーが Run を始める前に終わった（保存がない）。続きの判断は点検の段の今の決まりに任せる。
    expect(chainStartPointOf(facts(chain([job('AUDIT', { state: 'INTERRUPTED', endKind: null, resultRunStatus: null, runDirectory: null })], null))))
      .toEqual(at(0));
  });

  it('skips the finished audit with the same settings, and starts the chain again from the audit when the settings differ', () => {
    expect(chainStartPointOf(facts(chain([job('AUDIT')])))).toEqual(at(1));
    expect(chainStartPointOf(facts(chain([job('AUDIT')], { ...FINISHED_AUDIT, sameConfig: false })))).toEqual({ kind: 'NEW' });
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { stopRequested: true })], { ...FINISHED_AUDIT, sameConfig: false }, 'STOPPED'))))
      .toEqual({ kind: 'NEW' });
  });

  it('starts at the stage where the chain stopped after the earlier stages went on', () => {
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { resultRunStatus: 'PARTIAL', stopRequested: true })], FINISHED_AUDIT, 'STOPPED'))))
      .toEqual(at(1, RESUME_DISCOVERY));
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { resultRunStatus: 'PARTIAL' })], FINISHED_AUDIT, 'SITE_UNAVAILABLE'))))
      .toEqual(at(1, RESUME_DISCOVERY));
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY'), job('READ_CHECK', { state: 'INTERRUPTED', endKind: null, resultRunStatus: null })], FINISHED_AUDIT, null))))
      .toEqual(at(2));
  });

  it('treats a stage stopped by the time limit as gone on (D9): the audit stopped by the time limit is skipped once the chain went past it', () => {
    const timeLimited = { finished: false, safetyViolation: false, sameConfig: true };
    expect(chainStartPointOf(facts(chain([job('AUDIT', { resultRunStatus: 'PARTIAL' }), job('DISCOVERY', { stopRequested: true })], timeLimited, 'STOPPED'))))
      .toEqual(at(1, RESUME_DISCOVERY));
  });

  it('does not continue a chain stopped by a safety violation', () => {
    expect(chainStartPointOf(facts(chain([job('AUDIT', { resultRunStatus: 'ABORTED_BY_SAFETY' })], { finished: true, safetyViolation: true, sameConfig: true }))))
      .toEqual({ kind: 'NEW' });
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { resultRunStatus: 'ABORTED_BY_SAFETY' })], FINISHED_AUDIT, 'SAFETY_VIOLATION'))))
      .toEqual({ kind: 'NEW' });
    // RS2b: 違反を見つけた後、成果物を書く前に終わった操作さがし（続きのための保存に違反の印がある）も続けない。
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { state: 'INTERRUPTED', endKind: null, resultRunStatus: null })], FINISHED_AUDIT, null, true))))
      .toEqual({ kind: 'NEW' });
  });

  // RS2（D4）: 止まった操作さがしの段は、その Run の続きから（同じ連なりの前の操作さがしのジョブの保存だけを使う）。最後まで終えた Run は続けない
  // （段を最初から）。安全の違反で止まった Run は、連なりごと新しく始める（上の場面）。
  it('continues the stopped discovery stage from its Run with the discovery jobs of the same chain, and not a Run that went to the end (RS2)', () => {
    const stopped = { resultRunStatus: 'PARTIAL', stopRequested: true } as const;
    // ログインし直した続き（同じ Run）の後に止まった: 連なりの操作さがしのジョブを、どれも前のジョブとして渡す。
    expect(chainStartPointOf(facts(chain([
      job('AUDIT'), job('DISCOVERY', { jobId: 'job-discovery-1', sessionLost: true }), job('DISCOVERY', { ...stopped, jobId: 'job-discovery' }),
    ], FINISHED_AUDIT, 'STOPPED')))).toEqual({ ...at(1), discoveryResume: { runDirectory: 'run-discovery', previousJobIds: ['job-discovery-1', 'job-discovery'] } });
    // ワーカーが成果物を書く前に終わった（終わり方が読めない）: 保存の確かめはワーカーに任せる。
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { state: 'INTERRUPTED', endKind: null, resultRunStatus: null })], FINISHED_AUDIT, null))))
      .toEqual(at(1, RESUME_DISCOVERY));
    // 最後まで読んだ後に止める要求が届いた Run、Run を始める前に終わったジョブは、続けずに段を最初から。
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', stopped)], FINISHED_AUDIT, 'COMPLETED')))).toEqual(at(1));
    expect(chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY', { state: 'INTERRUPTED', endKind: null, resultRunStatus: null, runDirectory: null })], FINISHED_AUDIT, null))))
      .toEqual(at(1));
  });

  it('starts a new chain when the profile revision changed after the chain', () => {
    expect(chainStartPointOf(facts(chain([job('AUDIT', { profileRevision: REVISION - 1 })])))).toEqual({ kind: 'NEW' });
  });

  // RS3（D7）: 止まった READ の確かめの段は、同じ連なりの READ のジョブが確かめ終えた（記録のある）定義を飛ばし、残りから。定義の版が変わった定義、
  // ほかの連なりの結果は使わない。記録が残らなかった定義（ワーカーの異常終了）は、もう一度確かめる。残りが 0 件なら、段を済みにする。
  describe('RS3: the stopped READ check stage continues with the remaining definitions', () => {
    const READ_STOPPED = [job('AUDIT'), job('DISCOVERY'), job('READ_CHECK', { jobId: 'job-read-1', resultRunStatus: 'PARTIAL', stopRequested: true })];
    const DEFINITIONS = [{ readCheckId: 'a', revision: 1 }, { readCheckId: 'b', revision: 2 }, { readCheckId: 'c', revision: 1 }];
    const readStopped = (
      readCheck: NonNullable<ChainStartFacts['lastChain']>['readCheck'],
      jobs: readonly ChainStartJobFact[] = READ_STOPPED,
    ): ChainStartFacts => facts(chain(jobs, FINISHED_AUDIT, 'STOPPED', false, readCheck));

    it('skips the definitions the READ jobs of the same chain checked at the current revision', () => {
      expect(chainStartPointOf(readStopped({
        definitions: DEFINITIONS,
        results: [
          { jobId: 'job-read-1', readCheckId: 'a', readCheckRevision: 1 },
          // 定義の版が変わった（前の版で確かめた）: 確かめ直す。
          { jobId: 'job-read-1', readCheckId: 'b', readCheckRevision: 1 },
          // ほかの連なり（単独の READ・前の連なり）の結果: 使わない。
          { jobId: 'job-other-chain', readCheckId: 'c', readCheckRevision: 1 },
        ],
        searchCheckCount: 0,
      }))).toEqual(at(2, null, 'run-audit', ['a']));
    });

    it('checks again the definitions without a record (the worker ended without the evidence)', () => {
      const crashed = [job('AUDIT'), job('DISCOVERY'), job('READ_CHECK', { jobId: 'job-read-1', state: 'INTERRUPTED', endKind: null, resultRunStatus: null })];
      expect(chainStartPointOf(facts(chain(crashed, FINISHED_AUDIT, null, false, { definitions: DEFINITIONS, results: [], searchCheckCount: 0 }))))
        .toEqual(at(2));
    });

    it('uses the records of every READ job of the chain (a relogin in the stage made another job)', () => {
      const jobs = [...READ_STOPPED.slice(0, 2), job('READ_CHECK', { jobId: 'job-read-0', sessionLost: true }), ...READ_STOPPED.slice(2)];
      expect(chainStartPointOf(readStopped({
        definitions: DEFINITIONS,
        results: [{ jobId: 'job-read-0', readCheckId: 'a', readCheckRevision: 1 }, { jobId: 'job-read-1', readCheckId: 'c', readCheckRevision: 1 }],
        searchCheckCount: 0,
      }, jobs))).toEqual(at(2, null, 'run-audit', ['a', 'c']));
    });

    it('treats the stage as done when nothing remains, the same as a READ check stage that went on', () => {
      const allChecked = DEFINITIONS.map(({ readCheckId, revision }) => ({ jobId: 'job-read-1', readCheckId, readCheckRevision: revision }));
      const wentOn = chainStartPointOf(facts(chain([job('AUDIT'), job('DISCOVERY'), job('READ_CHECK')])));
      expect(chainStartPointOf(readStopped({ definitions: DEFINITIONS, results: allChecked, searchCheckCount: 0 }))).toEqual(wentOn);
      expect(chainStartPointOf(readStopped({ definitions: [], results: [], searchCheckCount: 0 }))).toEqual(wentOn);
      // 検索の確かめの組が残る・組の数が分からないときは、段を続ける（人の定義は全部飛ばす）。
      expect(chainStartPointOf(readStopped({ definitions: DEFINITIONS, results: allChecked, searchCheckCount: 1 })))
        .toEqual(at(2, null, 'run-audit', ['a', 'b', 'c']));
      expect(chainStartPointOf(readStopped({ definitions: DEFINITIONS, results: allChecked, searchCheckCount: null })))
        .toEqual(at(2, null, 'run-audit', ['a', 'b', 'c']));
    });

    it('does not continue the READ check stage stopped by a safety violation', () => {
      const violated = [job('AUDIT'), job('DISCOVERY'), job('READ_CHECK', { jobId: 'job-read-1', resultRunStatus: 'ABORTED_BY_SAFETY' })];
      expect(chainStartPointOf(facts(chain(violated, FINISHED_AUDIT, 'SAFETY_VIOLATION', false, { definitions: DEFINITIONS, results: [], searchCheckCount: 0 }))))
        .toEqual({ kind: 'NEW' });
    });
  });
});
