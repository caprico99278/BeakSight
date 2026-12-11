/**
 * 引き継ぎ（`FINISHED.handedOver`）で止めた点検を、続きのワーカーで続けるかの判定（SWAP-2。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章・
 * 変更履歴の REV-SWAP2）の唯一の owner。純粋な関数。連鎖でない点検と、連鎖の点検の段で同じ。
 * 次の段へ進むかの判定（`stage-chain-policy.ts`）とは別: 引き継ぎがなければ Run が読み続けた理由（画面 1 つの失敗など）では、続ける。
 */
import type { IncompleteReasonCode, RunStatus } from '../../core/contracts.js';

/** 判定の材料。 */
export interface HandoverContinuationFacts {
  /** 利用者の止める要求・操作画面の終了。 */
  readonly stopRequested: boolean;
  readonly sessionLost: boolean;
  /** Run を実行した結果の Run Status（実行しなかったなら `null`）。 */
  readonly stageRunStatus: RunStatus | null;
  readonly incompleteReasonCodes: readonly IncompleteReasonCode[];
}

/**
 * 理由のコードごとの、続けるかの分類（すべてのコードを型で強制する）。止める（`STOP`）のは、Run を続けられない・続けてはいけない理由（安全の違反、サイトの不調、
 * ログインの切れ、サービスの要求の上限、保存・始まりの失敗）だけ。引き継ぎの理由（`RUN_INTERRUPTED`）と、ほかの理由は続ける。
 */
export const HANDOVER_REASON_CODE_DECISIONS: { readonly [Code in IncompleteReasonCode]: 'CONTINUE' | 'STOP' } = Object.freeze({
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
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED: 'CONTINUE',
  DOCUMENT_LEFT_DURING_AUDIT: 'CONTINUE',
  DOWNLOAD_RESPONSE: 'CONTINUE',
  PREFLIGHT_FAILED: 'STOP',
  RUN_DIRECTORY_UNAVAILABLE: 'STOP',
  SAFETY_INVARIANT_VIOLATION: 'STOP',
  SAFETY_LEDGER_TRUNCATED: 'CONTINUE',
  UNHANDLED_FAILURE: 'CONTINUE',
  MAX_PAGES_REACHED: 'CONTINUE',
  MAX_DEPTH_REACHED: 'CONTINUE',
  MAX_RUNTIME_REACHED: 'CONTINUE',
  REQUIRED_ARTIFACT_INVALID: 'CONTINUE',
  EXECUTION_INCOMPLETE: 'CONTINUE',
  REQUIRED_WORK_SKIPPED: 'CONTINUE',
  REQUIRED_WORK_BLOCKED: 'CONTINUE',
  REQUIRED_WORK_TIMED_OUT: 'CONTINUE',
  REQUIRED_WORK_NOT_OBSERVED: 'CONTINUE',
  REQUIRED_WORK_NOT_VERIFIED: 'CONTINUE',
  REQUIRED_WORK_FAILED: 'CONTINUE',
  COLLECTOR_INCOMPLETE: 'CONTINUE',
  RULE_EVALUATION_FAILED: 'CONTINUE',
  PAGE_CRASHED: 'CONTINUE',
  SAFETY_VIOLATION_ABORT: 'STOP',
  CHECKPOINT_WRITE_FAILED: 'STOP',
  RUN_INTERRUPTED: 'CONTINUE',
  SITE_UNAVAILABLE: 'STOP',
  AUTH_SESSION_LOST: 'STOP',
  SERVICE_REQUEST_LIMIT_REACHED: 'STOP',
  STAGE_UNRESPONSIVE: 'CONTINUE',
  STAGE_NEVER_QUIET: 'CONTINUE',
  SAME_CONTENT_AS_EARLIER_PAGE: 'CONTINUE',
  SAME_TEMPLATE_AS_EARLIER_PAGE: 'CONTINUE',
});

/** 続けてよいか（引き継ぎで止めた Run は、残りの画面があるので必ず `PARTIAL`。表にない理由は止める）。 */
export const continuesAfterHandover = ({ stopRequested, sessionLost, stageRunStatus, incompleteReasonCodes }: HandoverContinuationFacts): boolean =>
  !stopRequested && !sessionLost && stageRunStatus === 'PARTIAL'
  && incompleteReasonCodes.every((code) => (HANDOVER_REASON_CODE_DECISIONS as Readonly<Record<string, string | undefined>>)[code] === 'CONTINUE');
