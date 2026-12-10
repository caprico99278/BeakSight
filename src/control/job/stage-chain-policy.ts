/**
 * まとめて実行の決まり（FM2d。設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1、5 章の 2026-10-22 の FM2d の Blocker の行）。純粋な関数と
 * 閉じた一覧だけ（管理データ・ジョブの管理・ブラウザに触れない）。ジョブの管理
 * （`audit-job-manager.ts`）と、画面の表示と、表示のカタログの網羅の確かめが使う。
 * - 段の並び（`chainStagesOfMode`）: `TEST_AUTH_PASSIVE` と `TEST_APPROVED_WRITE`（MI-5 から。前は発見 → READ の確かめ）は監査 → 発見 → READ の確かめ
 *   （並びの一覧は IPC の契約 `WORKER_CHAIN_STAGE_SEQUENCES`）。公開の監査はログインしないので連鎖しない。
 * - 次の段へ進むか（`chainAdvanceDecisionOf`）: 止める理由（`CHAIN_STOP_REASONS`）に当たらなければ進む（`COMPLETE` と、ページ・時間の上限やページ単位の理由の
 *   `PARTIAL`）。止める理由は、利用者の停止、Safety の違反、セッションの切れ、サイトの不調、サービスの要求の上限、段の失敗（`FAILED`・Run を実行しなかった・
 *   結果を読めない）、プロファイルの改訂の変化。`NEXT_STAGE_REJECTED` は、進むと決めた後に次の段のジョブの行を作れなかったとき（ジョブの管理が付ける）。
 * - READ の確かめ（`chainReadCheckDecisionOf`）: 定義が 1 件以上なら行い、0 件なら「行わなかった」（`NOT_NEEDED`。失敗にしない）。
 * - 連鎖の表示（`StageChainView`）: メモリの中だけ（管理データに書かない。画面のサーバが止まれば消える）。状態と理由の表示は、画面のカタログが持つ。
 * - RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2・D3・D9）: 次の開始をどの段から始めるか（`chainStartPointOf`）。連なりの ID は
 *   管理データの `jobs.chain_id`（読み書きの持ち主は `job-store.ts`）。判定の持ち主はここだけ。
 */
import type { AuditMode } from '../contracts.js';
import type { AuditPageScopeKind } from '../../core/audit-page-scope.js';
import type { CandidateLocation } from '../../discovery/candidate-contracts.js';
import { isOriginInAllowedOrigins } from '../../core/normalize-url.js';
import {
  WORKER_AUDIT_JOB_KIND,
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_CHAIN_STAGE_SEQUENCES,
  WORKER_READ_CHECK_JOB_KIND,
  type WorkerChainStageKind,
  type WorkerChainStageSequence,
  type WorkerOutcomeKind,
} from '../worker-protocol.js';
import type { IncompleteReasonCode, RunStatus } from '../../core/contracts.js';
import { CHAIN_STAGE_END_REASON_CODES, type ChainStageEndReason } from '../../discovery/stage-end-reason-codes.js';
import type { AuditJobKind, AuditJobState } from './job-records.js';
import {
  CHAIN_STAGE_STATES,
  CHAIN_STATES,
  DONE_CHAIN_STAGE_STATE,
  FINISHED_CHAIN_STATE,
  NOT_NEEDED_CHAIN_STAGE_STATE,
  NOT_STARTED_CHAIN_STAGE_STATE,
  PENDING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STATE,
  STOPPED_CHAIN_STAGE_STATE,
  STOPPED_CHAIN_STATE,
  type ChainStageState,
  type ChainState,
} from '../../core/stage-chain-states.js';

/** まとめて実行を止めた理由（閉じた一覧。判定の順）。 */
export const CHAIN_STOP_REASONS = Object.freeze([
  'USER_STOPPED',
  'SAFETY_VIOLATION',
  'SESSION_LOST',
  'SITE_UNAVAILABLE',
  'SERVICE_REQUEST_LIMIT_REACHED',
  'STAGE_FAILED',
  'PROFILE_REVISION_CHANGED',
  'NEXT_STAGE_REJECTED',
  // OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D8'）: 書き込みの段の結果が分からない（送ったか・照合できたかが分からない）。残りの書き込みを止める。
  'WRITE_RESULT_UNKNOWN',
  // OP-F（安全のレビューの M-1）: チェックした画面のうち、試せなかった画面があった（許可を発行できない・値を作れないなど。送っていない）。ほかの画面は試した。
  'WRITE_NOT_TRIED',
] as const);
export type ChainStopReason = (typeof CHAIN_STOP_REASONS)[number];

/**
 * 連鎖の状態と段の状態（閉じた一覧。PRE42-CC 組 UI-K2（CC-113）: 定義と値の意味は、画面のブラウザ側からも読める純粋なファイル
 * `src/core/stage-chain-states.ts` に移し、ここは同じ名前で公開し直す）。
 */
export {
  CHAIN_STAGE_STATES,
  CHAIN_STATES,
  DONE_CHAIN_STAGE_STATE,
  FINISHED_CHAIN_STATE,
  NOT_NEEDED_CHAIN_STAGE_STATE,
  NOT_STARTED_CHAIN_STAGE_STATE,
  PENDING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STATE,
  STOPPED_CHAIN_STAGE_STATE,
  STOPPED_CHAIN_STATE,
  type ChainStageState,
  type ChainState,
};

/** モードの段の並び（連鎖しないモードは `null`）。 */
export const chainStagesOfMode = (mode: AuditMode): WorkerChainStageSequence | null => {
  switch (mode) {
    case 'TEST_AUTH_PASSIVE':
      return WORKER_CHAIN_STAGE_SEQUENCES[0];
    // MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 書き込みのモードでも監査を始められる（`execution-policy.ts` の `AUDIT` の行）ので、
    // 認証つきの読み取りの監査と同じ監査 → 発見 → READ の確かめ（前は発見 → READ の確かめ。MI-C で、どのモードも使わなくなった前の並びを IPC の契約の
    // 並びの一覧から外した）。
    case 'TEST_APPROVED_WRITE':
      return WORKER_CHAIN_STAGE_SEQUENCES[0];
    case 'PUBLIC_PASSIVE':
      return null;
  }
};

/**
 * WSO: 範囲つきの段の並び（範囲がなければ、モードの並び `chainStagesOfMode`）。「チェックした画面だけ」（`CHECKED_WRITE_SCREENS`）は、書き込みのモードだけ、
 * 点検の段 1 つ（その後に書き込みの段）。ほかのモードは連鎖しない（`null`）。
 */
export const chainStagesOf = (mode: AuditMode, scope: AuditPageScopeKind | null): WorkerChainStageSequence | null => {
  if (scope === null) {
    return chainStagesOfMode(mode);
  }
  return mode === 'TEST_APPROVED_WRITE' ? WORKER_CHAIN_STAGE_SEQUENCES[1] : null;
};

/** WSO: チェックした画面 1 つの、読む画面を決める事実。 */
export interface CheckedScreenPageFact {
  /** チェックした画面（登録の画面。承認したシナリオの根拠の Origin と path）。 */
  readonly page: CandidateLocation;
  /**
   * 関係する画面（答え合わせの画面・一覧の行の更新の一覧の画面など。分からなければ null）。REV-WSO の M-3: Origin は、その画面自身の Origin（承認したシナリオの
   * 根拠や、READ の定義の対象の画面のもの）。
   */
  readonly relatedPages: readonly (CandidateLocation | null)[];
}

/** 型の印（`{id}` など）を含む path か（作ったデータの番号が要る画面は、点検の段では読めない）。 */
const isTemplatePath = (path: string): boolean => path.includes('{') || path.includes('}');

/**
 * WSO: 「チェックした画面だけ」の点検が読む画面（チェックした画面ごとに、登録の画面 → 関係する画面の順。同じ画面は 1 回だけ。型の path と分からない画面は
 * 読まない。REV-WSO の M-3: 許可 Origin の外の画面は読まない）。数で打ち切らない。
 */
export const checkedScreenPagesOf = (facts: readonly CheckedScreenPageFact[], allowedOrigins: readonly string[]): readonly CandidateLocation[] => {
  const seen = new Set<string>();
  const pages: CandidateLocation[] = [];
  for (const { page, relatedPages } of facts) {
    for (const candidate of [page, ...relatedPages]) {
      if (candidate === null || isTemplatePath(candidate.path) || !isOriginInAllowedOrigins(allowedOrigins, candidate.origin)) {
        continue;
      }
      const key = `${candidate.origin}${candidate.path}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      pages.push(Object.freeze({ origin: candidate.origin, path: candidate.path }));
    }
  }
  return Object.freeze(pages);
};

/** 次の段へ進むかの判定の入力（終えた段の事実）。 */
export interface ChainAdvanceInput {
  /** 利用者が止めた（画面の「やめる」。連鎖の全体を止める）。 */
  readonly stopRequested: boolean;
  /** 段が Run を実行した（`FINISHED` の `RAN`）。 */
  readonly outcomeRan: boolean;
  /** 段の結果のファイルを読めて、記録できた（発見の索引など。読まない段は真）。 */
  readonly stageResultValid: boolean;
  /** 段の Run Status（`FINISHED` の結果の写し。Run を実行しなかったなら `null`）。 */
  readonly stageRunStatus: RunStatus | null;
  /** 段の未完了の理由のコード（`FINISHED` の `incompleteReasonCodes`）。 */
  readonly incompleteReasonCodes: readonly IncompleteReasonCode[];
  /** 段の途中でセッションの切れの知らせ（`AUTH_STATE` の `SESSION_LOST`）を受けた。 */
  readonly sessionLost: boolean;
  /** プロファイルの改訂が、連鎖を始めた時のままで、プロファイルが使える。 */
  readonly profileRevisionUnchanged: boolean;
}

export type ChainAdvanceDecision = { readonly kind: 'CONTINUE' } | { readonly kind: 'STOP'; readonly reason: ChainStopReason };

/**
 * 理由のコードごとの、次の段へ進むかの分類（FM2R の I-4。すべてのコードを型で強制する。core の一覧に値が増え、ここにないと型のエラーになる）。
 * - ページ単位の理由（読み込み・描画・測りの失敗、ページ・深さ・時間の上限）は進む（`CONTINUE`）。
 * - Run 単位の理由（Run の記録・安全の記録・実行の欠け）は止める（`STAGE_FAILED`）。必須の作業の理由（`REQUIRED_WORK_*`）と成果物の不正
 *   （`REQUIRED_ARTIFACT_INVALID`）は、分類に迷うので止める側にした（FM2R の報告）。
 * - 止める要求・安全の違反・セッションの切れ・サイトの不調・サービスの要求の上限は、それぞれの止める理由。
 */
export const CHAIN_REASON_CODE_DECISIONS: { readonly [Code in IncompleteReasonCode]: ChainStopReason | 'CONTINUE' } = Object.freeze({
  DEADLINE_EXCEEDED: 'CONTINUE',
  EVALUATION_FAILED: 'CONTINUE',
  PAGE_CLOSED: 'CONTINUE',
  NAVIGATION_FAILED: 'CONTINUE',
  DOM_READINESS_FAILED: 'CONTINUE',
  SCROLL_TARGET_UNRESOLVED: 'CONTINUE',
  SCROLL_NOT_ADVANCED: 'CONTINUE',
  INNER_SCROLL_CONTAINER_NOT_TRAVERSED: 'CONTINUE',
  INNER_SCROLL_SCAN_LIMIT_REACHED: 'CONTINUE',
  SCROLL_TARGET_UNSTABLE: 'CONTINUE',
  POSITION_NOT_AT_ORIGIN: 'CONTINUE',
  LAYOUT_COMPARISON_LIMIT_REACHED: 'CONTINUE',
  RESOURCE_LIMIT_REACHED: 'CONTINUE',
  INVALID_BROWSER_DATA: 'CONTINUE',
  PAGE_NAVIGATION_LIMIT_REACHED: 'CONTINUE',
  PAGE_SUBRESOURCE_LIMIT_REACHED: 'CONTINUE',
  // DEF-210: 通知の枠の閉じる押下の移動を止めた（ページ単位の理由）。
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED: 'CONTINUE',
  // DEF-250 の c: 点検の途中で、画面が外部スキームへ移ろうとしたか、誤りの画面に替わった（ページ単位の理由）。
  DOCUMENT_LEFT_DURING_AUDIT: 'CONTINUE',
  // DEF-225: 開くとファイルのダウンロードになる画面（ページ単位の理由）。
  DOWNLOAD_RESPONSE: 'CONTINUE',
  PREFLIGHT_FAILED: 'STAGE_FAILED',
  RUN_DIRECTORY_UNAVAILABLE: 'STAGE_FAILED',
  SAFETY_INVARIANT_VIOLATION: 'SAFETY_VIOLATION',
  SAFETY_LEDGER_TRUNCATED: 'STAGE_FAILED',
  UNHANDLED_FAILURE: 'STAGE_FAILED',
  MAX_PAGES_REACHED: 'CONTINUE',
  MAX_DEPTH_REACHED: 'CONTINUE',
  MAX_RUNTIME_REACHED: 'CONTINUE',
  REQUIRED_ARTIFACT_INVALID: 'STAGE_FAILED',
  EXECUTION_INCOMPLETE: 'STAGE_FAILED',
  REQUIRED_WORK_SKIPPED: 'STAGE_FAILED',
  REQUIRED_WORK_BLOCKED: 'STAGE_FAILED',
  REQUIRED_WORK_TIMED_OUT: 'STAGE_FAILED',
  REQUIRED_WORK_NOT_OBSERVED: 'STAGE_FAILED',
  REQUIRED_WORK_NOT_VERIFIED: 'STAGE_FAILED',
  REQUIRED_WORK_FAILED: 'STAGE_FAILED',
  COLLECTOR_INCOMPLETE: 'CONTINUE',
  RULE_EVALUATION_FAILED: 'CONTINUE',
  PAGE_CRASHED: 'CONTINUE',
  SAFETY_VIOLATION_ABORT: 'SAFETY_VIOLATION',
  CHECKPOINT_WRITE_FAILED: 'STAGE_FAILED',
  RUN_INTERRUPTED: 'USER_STOPPED',
  SITE_UNAVAILABLE: 'SITE_UNAVAILABLE',
  AUTH_SESSION_LOST: 'SESSION_LOST',
  SERVICE_REQUEST_LIMIT_REACHED: 'SERVICE_REQUEST_LIMIT_REACHED',
  // L0: 進みの見張りが段を終えた（ページ単位の理由。それまでの記録で次へ進む）。
  STAGE_UNRESPONSIVE: 'CONTINUE',
  STAGE_NEVER_QUIET: 'CONTINUE',
  // DUP: 表示の中身が点検した画面と同じなので、Mobile を始めなかった（途中で止まった理由ではない）。
  SAME_CONTENT_AS_EARLIER_PAGE: 'CONTINUE',
  // 同じ型の画面は 1 件だけ詳しく点検する: 同じ型の見本を詳しく点検したので、Mobile を始めなかった（途中で止まった理由ではない）。
  SAME_TEMPLATE_AS_EARLIER_PAGE: 'CONTINUE',
});

/** 理由のコードの止める理由（進むなら `null`。表にない値（型の外から来たもの）は、止める側に倒して段の失敗）。 */
const stopReasonOfCode = (code: IncompleteReasonCode): ChainStopReason | null => {
  const decision = (CHAIN_REASON_CODE_DECISIONS as Readonly<Record<string, ChainStopReason | 'CONTINUE' | undefined>>)[code];
  return decision === 'CONTINUE' ? null : (decision ?? 'STAGE_FAILED');
};

/** 進む Run Status（ほかは段の失敗）。 */
const CONTINUING_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['COMPLETE', 'PARTIAL']);

const STOP = (reason: ChainStopReason): ChainAdvanceDecision => Object.freeze({ kind: 'STOP', reason });
const CONTINUE: ChainAdvanceDecision = Object.freeze({ kind: 'CONTINUE' });

/** 終えた段の後に、次の段へ進むか（止めるなら理由。理由は `CHAIN_STOP_REASONS` の順で最初に当たったもの）。 */
export const chainAdvanceDecisionOf = (input: ChainAdvanceInput): ChainAdvanceDecision => {
  const found = new Set<ChainStopReason>(input.incompleteReasonCodes.flatMap((code) => {
    const reason = stopReasonOfCode(code);
    return reason === null ? [] : [reason];
  }));
  if (input.stopRequested) {
    found.add('USER_STOPPED');
  }
  if (input.stageRunStatus === 'ABORTED_BY_SAFETY') {
    found.add('SAFETY_VIOLATION');
  }
  if (input.sessionLost) {
    found.add('SESSION_LOST');
  }
  if (!input.outcomeRan || !input.stageResultValid || input.stageRunStatus === null || !CONTINUING_RUN_STATUSES.has(input.stageRunStatus)) {
    found.add('STAGE_FAILED');
  }
  if (!input.profileRevisionUnchanged) {
    found.add('PROFILE_REVISION_CHANGED');
  }
  const reason = CHAIN_STOP_REASONS.find((candidate) => found.has(candidate));
  return reason === undefined ? CONTINUE : STOP(reason);
};

/** READ の確かめの段を行うか（定義の件数から）。 */
export const chainReadCheckDecisionOf = (definitions: number): 'RUN' | 'NOT_NEEDED' => (definitions > 0 ? 'RUN' : 'NOT_NEEDED');

// ---------------------------------------------------------------------------------------------------------------
// OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'〜D9'、4.1.2 の案 C）: 連鎖の最後の書き込みの段
// ---------------------------------------------------------------------------------------------------------------

/** 書き込みの段の対象（チェックした画面 1 つ。登録のシナリオと、その台帳に結ぶ更新のシナリオ（なければ null））。 */
export interface ChainWriteTarget {
  readonly createScenarioId: string;
  readonly updateScenarioId: string | null;
}

/** 書き込みの段の対象を決める入力（プロファイルのシナリオ 1 件の事実）。 */
export interface ChainWriteScenarioFact {
  readonly scenarioId: string;
  readonly kind: 'CREATE' | 'UPDATE';
  /** 承認した状態か（チェックした画面のシナリオ。チェックの保存が承認を兼ねる）。 */
  readonly approved: boolean;
  /** 更新の台帳（登録のシナリオ。更新でなければ null）。 */
  readonly ledgerScenarioId: string | null;
}

/**
 * 書き込みの段の対象（チェックした画面ごと。シナリオの順）: 承認した登録のシナリオと、その台帳に結ぶ承認した更新のシナリオ（最初の 1 つ）。承認の有効さ
 * （改訂・認証の設定・期限など）は、段の前の許可の発行が今の判定で確かめる（ここでは決めない。無効なら、その画面は送らない）。
 */
export const chainWriteTargetsOf = (scenarios: readonly ChainWriteScenarioFact[]): readonly ChainWriteTarget[] =>
  Object.freeze(scenarios.filter(({ kind, approved }) => kind === 'CREATE' && approved).map(({ scenarioId }) => Object.freeze({
    createScenarioId: scenarioId,
    updateScenarioId: scenarios.find((item) => item.kind === 'UPDATE' && item.approved && item.ledgerScenarioId === scenarioId)?.scenarioId ?? null,
  })));

/** 書き込みの段 1 つ（対象の位置と、登録か更新か）。 */
export interface ChainWriteStep {
  readonly targetIndex: number;
  readonly kind: 'CREATE' | 'UPDATE';
}

/**
 * 次の書き込みの段（なければ null）。登録の後は、同じ対象の更新（更新のシナリオがあり、登録が照合まで済んで番号が取れたときだけ）、ほかは次の対象の登録。
 * 1 つの画面につき、登録 1 件と更新 1 件まで（同じ段を 2 回返さない。送り直さない）。
 */
export const nextChainWriteStepOf = (
  targets: readonly ChainWriteTarget[],
  last: { readonly step: ChainWriteStep; readonly createRecordId: string | null } | null,
): ChainWriteStep | null => {
  if (last === null) {
    return targets.length > 0 ? { targetIndex: 0, kind: 'CREATE' } : null;
  }
  const target = targets[last.step.targetIndex];
  if (last.step.kind === 'CREATE' && target?.updateScenarioId !== null && target !== undefined && last.createRecordId !== null) {
    return { targetIndex: last.step.targetIndex, kind: 'UPDATE' };
  }
  const next = last.step.targetIndex + 1;
  return next < targets.length ? { targetIndex: next, kind: 'CREATE' } : null;
};

/** 書き込みの段の後に、残りの書き込みを続けるかの判定の入力。 */
export interface ChainWriteAdvanceInput {
  readonly stopRequested: boolean;
  /** 書き込みの結果（締めた結果。締めていなければ null）。 */
  readonly result: string | null;
  /** 段の Run Status（Run を実行しなかったなら null）。 */
  readonly stageRunStatus: RunStatus | null;
  readonly sessionLost: boolean;
  readonly profileRevisionUnchanged: boolean;
}

/** 結果が分からない書き込みの結果（`ActionResult` の `UNKNOWN`）。 */
const UNKNOWN_WRITE_RESULT = 'UNKNOWN';

/**
 * 書き込みの段の後に、残りの書き込みを続けるか（D8'・R2）: 止める要求、安全の違反（Run の状態）、ログインの切れ（ログインし直さない）、改訂の変化、結果が
 * 分からない（締めていない・`UNKNOWN`）なら止める。照合できなかった・送らなかった・失敗した画面の後は、次の画面へ進む（その画面の結果は行に出る）。
 */
export const chainWriteAdvanceDecisionOf = (input: ChainWriteAdvanceInput): ChainAdvanceDecision => {
  if (input.stopRequested) {
    return STOP('USER_STOPPED');
  }
  if (input.stageRunStatus === 'ABORTED_BY_SAFETY') {
    return STOP('SAFETY_VIOLATION');
  }
  if (input.sessionLost) {
    return STOP('SESSION_LOST');
  }
  if (!input.profileRevisionUnchanged) {
    return STOP('PROFILE_REVISION_CHANGED');
  }
  return input.result === null || input.result === UNKNOWN_WRITE_RESULT ? STOP('WRITE_RESULT_UNKNOWN') : CONTINUE;
};

/** 連鎖の段 1 つの表示（ジョブの ID は始めた段だけ）。 */
export interface StageChainStageView {
  readonly kind: WorkerChainStageKind;
  readonly state: ChainStageState;
  readonly jobId: string | null;
}

/** 連鎖の表示（メモリの中だけ）。`chainId` は最初の段のジョブの ID。 */
export interface StageChainView {
  readonly chainId: string;
  readonly profileId: string;
  readonly profileRevision: number;
  readonly state: ChainState;
  readonly stopReason: ChainStopReason | null;
  readonly stages: readonly StageChainStageView[];
  /** OP-2: 行った書き込みの段のジョブ（登録・更新。行った順。なければ空）。点検の要点の 1 行と、行ごとの結果に使う。 */
  readonly writeStageJobIds: readonly string[];
  /** WSO: 点検の範囲（「チェックした画面だけ」なら `CHECKED_WRITE_SCREENS`。サイトの全部の画面なら null）。作業の画面の 1 行に使う。 */
  readonly pageScope: AuditPageScopeKind | null;
}

// ---------------------------------------------------------------------------------------------------------------
// RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2・D3・D9）: 次の開始をどの段から始めるか
// ---------------------------------------------------------------------------------------------------------------

/** 最後の連なりの段のジョブ 1 行の事実（`jobs` の行から。作った順に並べて渡す）。 */
export interface ChainStartJobFact {
  readonly jobId: string;
  readonly jobKind: AuditJobKind;
  readonly profileRevision: number;
  readonly state: AuditJobState;
  readonly endKind: WorkerOutcomeKind | null;
  readonly resultRunStatus: RunStatus | null;
  /** 出力先の中の Run のディレクトリ（Run を始めていなければ null）。 */
  readonly runDirectory: string | null;
  /** 利用者が止めた（止める要求の記録がある）。 */
  readonly stopRequested: boolean;
  /** 最後の認証の状態がセッションの切れ。 */
  readonly sessionLost: boolean;
}

/** 最後の行の段（操作さがし・READ の確かめ）の Run の成果物の終わり方。 */
export type ChainStartLastEndReason = ChainStageEndReason;

/** 連なりの最後の点検の段の Run の保存（`checkpoint/state.json`）から分かること。 */
export interface ChainStartAuditRunFact {
  /** 保存が `FINISHED`（最後まで終えた）。 */
  readonly finished: boolean;
  /** 安全の決まりに反する事象を検出した。 */
  readonly safetyViolation: boolean;
  /** 保存の実効の設定が今の設定と同じ（比べない項目を除く。`resumeConfigDifferences` が空）。 */
  readonly sameConfig: boolean;
}

/** RS3（設計書 2 章の D7）: READ の確かめの定義 1 件の今の版（段で読む定義だけ）。 */
export interface ChainReadCheckDefinitionFact {
  readonly readCheckId: string;
  readonly revision: number;
}

/** RS3: 記録した READ の確かめの結果 1 件（`read_check_results` の行。記録するのは確かめた（`EXECUTED`）定義だけ）。 */
export interface ChainReadCheckResultFact {
  readonly jobId: string;
  readonly readCheckId: string;
  readonly readCheckRevision: number;
}

/** RS3: 止まった READ の確かめの段を続けるかの事実。 */
export interface ChainStartReadCheckFacts {
  readonly definitions: readonly ChainReadCheckDefinitionFact[];
  /** そのプロファイルの記録した結果（ほかの連なりのものを含んでよい。使うのは連なりの READ のジョブの結果だけ）。 */
  readonly results: readonly ChainReadCheckResultFact[];
  /** 今の検索の確かめの組の数（開始と同じ決め方。分からなければ null）。 */
  readonly searchCheckCount: number | null;
}

/** 次の開始の判定の入力。 */
export interface ChainStartFacts {
  /** 今のモードの段の並び。 */
  readonly stages: WorkerChainStageSequence;
  /** 今のプロファイルの改訂。 */
  readonly profileRevision: number;
  /** 利用者が「新しく始める」を選んだ。 */
  readonly startNew: boolean;
  /** そのプロファイルの最後の連なり（なければ null）。 */
  readonly lastChain: {
    readonly chainId: string;
    readonly jobs: readonly ChainStartJobFact[];
    /** 連なりの最後の点検の段の Run の保存（点検の行がない・Run がない・読めなければ null）。 */
    readonly auditRun: ChainStartAuditRunFact | null;
    /** 最後の行が操作さがし・READ の確かめのとき、その Run の成果物の終わり方（読めなければ null）。 */
    readonly lastJobEndReason: ChainStartLastEndReason | null;
    /** RS2b: 最後の行が操作さがしのとき、その Run の続きのための保存に安全の違反の印がある（成果物を書く前に落ちた Run の違反も分かる）。 */
    readonly lastJobSafetyViolationDetected: boolean;
    /** RS3: 最後の行が READ の確かめのときの、定義と記録した結果（ほかの段・読めなければ null）。 */
    readonly readCheck: ChainStartReadCheckFacts | null;
  } | null;
}

/**
 * RS2（設計書 2 章の D4）: 止まった操作さがしの段を続ける Run。`runDirectory` はその Run のディレクトリ（出力先からの相対）、`previousJobIds` は同じ連なりの
 * 操作さがしのジョブ（作った順）。ワーカーは、Run の続きのための保存が、このどれかのジョブの保存のときだけ続ける（`checkpoint.resume`）。
 */
export interface ChainDiscoveryResume {
  readonly runDirectory: string;
  readonly previousJobIds: readonly string[];
}

/**
 * 次の開始の始め方。`NEW` は新しい連なりを点検から（今のまま）。`CONTINUE` は同じ連なり（`chainId`）を段 `stageIndex` から（操作さがしは `discoveryResume` の
 * Run の続きから、READ の確かめは `skippedReadCheckIds` を除いて、ほかの段と `discoveryResume` が null の操作さがしは最初から。書き込みの続きは RS4）。`doneStageJobIds` は、それより前の段の最後の
 * ジョブ。`auditRunDirectory` は、点検を飛ばすときの点検の段の Run のディレクトリ（点検から続けるときは null）。RS3: `skippedReadCheckIds` は、READ の確かめの段
 * から続けるときに飛ばす（同じ連なりで確かめ終えた）定義（ほかは空）。
 */
export type ChainStartPoint =
  | { readonly kind: 'NEW' }
  | {
    readonly kind: 'CONTINUE';
    readonly chainId: string;
    readonly stageIndex: number;
    readonly doneStageJobIds: readonly string[];
    readonly auditRunDirectory: string | null;
    readonly discoveryResume: ChainDiscoveryResume | null;
    readonly skippedReadCheckIds: readonly string[];
  };

const NEW_CHAIN: ChainStartPoint = Object.freeze({ kind: 'NEW' });

/** 最後の行の段の終わり方（進んだ＝次の段へ進む終わり方、止まった、安全の違反）。 */
type LastStageEnd = 'WENT_ON' | 'STOPPED' | 'SAFETY_VIOLATION';

/**
 * RS3（D7）: 続ける READ の確かめの段で飛ばす定義（連なりの READ のジョブが、今の版で確かめた記録のある定義）。記録が残らなかった定義（ワーカーの異常終了）は
 * 飛ばさない。
 */
const skippedReadCheckIdsOf = (jobs: readonly ChainStartJobFact[], readCheck: ChainStartReadCheckFacts | null): readonly string[] => {
  if (readCheck === null) {
    return [];
  }
  const readJobIds = new Set(jobs.flatMap(({ jobId, jobKind }) => (jobKind === WORKER_READ_CHECK_JOB_KIND ? [jobId] : [])));
  return readCheck.definitions.flatMap(({ readCheckId, revision }) => (readCheck.results.some((result) =>
    readJobIds.has(result.jobId) && result.readCheckId === readCheckId && result.readCheckRevision === revision) ? [readCheckId] : []));
};

const lastStageEndOf = (
  last: ChainStartJobFact,
  { auditRun, lastJobEndReason, lastJobSafetyViolationDetected }: NonNullable<ChainStartFacts['lastChain']>,
): LastStageEnd => {
  if (last.resultRunStatus === 'ABORTED_BY_SAFETY' || lastJobSafetyViolationDetected) {
    return 'SAFETY_VIOLATION';
  }
  if (last.jobKind === WORKER_AUDIT_JOB_KIND) {
    // 点検は Run の保存で決める（保存がなければ、続きの判断は点検の段の今の決まりに任せる）。時間の上限で止まった点検は、連なりが先へ進んだときだけ進んだ扱い（D9）。
    if (auditRun?.safetyViolation === true) {
      return 'SAFETY_VIOLATION';
    }
    return auditRun?.finished === true ? 'WENT_ON' : 'STOPPED';
  }
  // 操作さがし・READ の確かめは、段の後に進むかの判定（`chainAdvanceDecisionOf`）と同じ決まりで決める（成果物を読めなければ段の失敗）。
  const decision = chainAdvanceDecisionOf({
    stopRequested: last.stopRequested,
    outcomeRan: last.state === 'FINISHED' && last.endKind === 'RAN',
    stageResultValid: lastJobEndReason !== null,
    stageRunStatus: last.resultRunStatus,
    incompleteReasonCodes: lastJobEndReason === null ? [] : CHAIN_STAGE_END_REASON_CODES[lastJobEndReason],
    sessionLost: last.sessionLost,
    profileRevisionUnchanged: true,
  });
  if (decision.kind === 'CONTINUE') {
    return 'WENT_ON';
  }
  return decision.reason === 'SAFETY_VIOLATION' ? 'SAFETY_VIOLATION' : 'STOPPED';
};

/**
 * 次の開始をどの段から始めるか（RS1。判定の持ち主はここだけ）。
 * - 「新しく始める」の選択、連なりがない、最後の連なりの後に改訂が変わった、書き込みの段に入った連なり（続きは RS4）→ 新しい連なり。
 * - 最後の行の段が安全の違反で止まった → 新しい連なり（今の点検の決まりと同じ）。
 * - 最後の行の段が進む終わり方なら次の段から、止まったならその段から。読み取りの段を最後まで終えた（D3）、または READ の確かめの行がないまま操作さがしを
 *   終えた（READ を行わなかったのか、行う前に止まったのかを行から分けられない）→ 新しい連なり。
 * - 点検より後の段から始めるのは、点検の Run の保存の実効の設定が今と同じときだけ（D2。違えば新しい連なり）。点検の段から続けるときも、保存が読めて設定が
 *   違えば新しい連なり（読めなければ、続きの判断は点検の段の今の決まり）。
 * - RS2（D4）: 止まった操作さがしの段は、その Run の続き（`discoveryResume`）。Run を始めていない・最後まで読んだ（`COMPLETED`）Run は続けず、段を最初から。
 *   終わり方が読めない（成果物を書く前に終わった）Run は続きにし、保存が使えるかはワーカーが確かめる（使えなければ新しい Run）。RS2b: 保存に安全の違反の印が
 *   あれば、成果物がなくても安全の違反で止まった段とみなす（新しい連なり）。
 * - RS3（D7）: 止まった READ の確かめの段は、同じ連なりの READ のジョブが今の版で確かめた定義を飛ばす（`skippedReadCheckIds`）。確かめる定義も検索の確かめの組も
 *   残らなければ、段を済みにする（READ の確かめは最後の読み取りの段なので、最後まで終えた連なりと同じく新しい連なり。書き込みの段の続きは RS4）。
 */
export const chainStartPointOf = ({ stages, profileRevision, startNew, lastChain }: ChainStartFacts): ChainStartPoint => {
  const last = lastChain?.jobs.at(-1);
  if (startNew || lastChain === null || last === undefined || last.profileRevision !== profileRevision) {
    return NEW_CHAIN;
  }
  const stageKinds: readonly string[] = stages;
  if (lastChain.jobs.some(({ jobKind }) => !stageKinds.includes(jobKind))) {
    return NEW_CHAIN;
  }
  const end = lastStageEndOf(last, lastChain);
  if (end === 'SAFETY_VIOLATION') {
    return NEW_CHAIN;
  }
  const lastIndex = stageKinds.indexOf(last.jobKind);
  const skippedReadCheckIds = last.jobKind === WORKER_READ_CHECK_JOB_KIND ? skippedReadCheckIdsOf(lastChain.jobs, lastChain.readCheck) : [];
  // RS3: 止まった READ の確かめの段に、確かめる定義も検索の確かめの組も残らなければ、段を済みにする（進んだ段と同じ）。
  const readCheckDone = end === 'STOPPED' && lastChain.readCheck !== null && lastChain.readCheck.searchCheckCount !== null
    && chainReadCheckDecisionOf(lastChain.readCheck.definitions.length - skippedReadCheckIds.length + lastChain.readCheck.searchCheckCount) === 'NOT_NEEDED';
  const stageIndex = end === 'WENT_ON' || readCheckDone ? lastIndex + 1 : lastIndex;
  const nextKind = stages[stageIndex];
  if (nextKind === undefined || (stageIndex > lastIndex && nextKind === WORKER_READ_CHECK_JOB_KIND)) {
    return NEW_CHAIN;
  }
  const { auditRun } = lastChain;
  if (stageIndex > 0 ? auditRun?.sameConfig !== true : auditRun?.sameConfig === false) {
    return NEW_CHAIN;
  }
  const lastJobOf = (kind: string): ChainStartJobFact | undefined => lastChain.jobs.findLast(({ jobKind }) => jobKind === kind);
  const resumeRunDirectory = stageIndex === lastIndex && last.jobKind === WORKER_DISCOVERY_JOB_KIND && lastChain.lastJobEndReason !== 'COMPLETED'
    ? last.runDirectory
    : null;
  return Object.freeze({
    kind: 'CONTINUE',
    chainId: lastChain.chainId,
    stageIndex,
    doneStageJobIds: Object.freeze(stages.slice(0, stageIndex).map((kind) => lastJobOf(kind)?.jobId ?? '')),
    auditRunDirectory: stageIndex > 0 ? (lastJobOf(WORKER_AUDIT_JOB_KIND)?.runDirectory ?? null) : null,
    discoveryResume: resumeRunDirectory === null ? null : Object.freeze({
      runDirectory: resumeRunDirectory,
      previousJobIds: Object.freeze(lastChain.jobs.filter(({ jobKind }) => jobKind === WORKER_DISCOVERY_JOB_KIND).map(({ jobId }) => jobId)),
    }),
    skippedReadCheckIds: Object.freeze(stageIndex === lastIndex ? skippedReadCheckIds : []),
  });
};
