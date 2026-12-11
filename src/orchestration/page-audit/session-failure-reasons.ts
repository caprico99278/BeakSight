/**
 * Q37f（A-01）: Context を作る処理と閉じる処理の失敗の理由（場面の名前つき。Passive の Context と、Interaction の session の Context）。Page Auditor から
 * 分けた（振る舞いは同じ）。
 */

import { ContextConstructionError } from '../../browser/context-factory.js';
import type { IncompleteReason, PartialFailureReason } from '../../core/contracts.js';
import { safeErrorMessage } from '../../core/errors.js';
import { unhandledFailureReason } from '../../core/status.js';
import type { PassiveSessionCloseFailure } from '../passive-session-close.js';

/** 閉じる処理と、Context を作る処理の失敗を、理由の `detail`（`<場面>:<メッセージ>`）で区別するための場面の名前（設計書 4.5.5）。 */
export const SESSION_FAILURE_LABELS = Object.freeze({
  open: 'passive-context',
  contextClose: 'passive-context-close',
  /** 構築に失敗した Interaction の session の Context を閉じる処理（R14r の Minor-3）。 */
  interactionContextClose: 'interaction-context-close',
} as const);
type ContextCloseLabel = (typeof SESSION_FAILURE_LABELS)['contextClose' | 'interactionContextClose'];

/** ページの期限を過ぎた段階の理由（`COLLECTOR_INCOMPLETE` の `detail` の `<段階>:DEADLINE_EXCEEDED`。設計書 4.5.7）。 */
const DEADLINE_EXCEEDED_REASON: Extract<PartialFailureReason, 'DEADLINE_EXCEEDED'> = 'DEADLINE_EXCEEDED';

/**
 * 場面 `label` の `UNHANDLED_FAILURE` の理由（組み立ては `unhandledFailureReason`）。
 * `ContextConstructionError` の場合は、元の原因（`cause`）のメッセージも、`<メッセージ>: <原因のメッセージ>` の形で含める（LZ-2: 切り詰めない）（R14r2 の Minor-1。エラー自体のメッセージは固定の文言で、原因を表さないため）。
 */
export function sessionFailureReason(label: string, error: unknown): IncompleteReason {
  const message = error instanceof ContextConstructionError
    ? `${safeErrorMessage(error)}: ${safeErrorMessage(error.cause)}`
    : error;
  return unhandledFailureReason(label, message);
}

/**
 * 閉じる処理の失敗を、場面（`contextCloseLabel`）の `UNHANDLED_FAILURE` の理由にする。失敗は Context を閉じる処理のものだけ（page は個別に
 * 閉じない。DEF-038。CCX-21 で page の場面の名前を消した）。
 */
export function closeFailureReasons(
  failures: readonly PassiveSessionCloseFailure[],
  contextCloseLabel: ContextCloseLabel = SESSION_FAILURE_LABELS.contextClose,
): IncompleteReason[] {
  return failures.map(({ error }) => sessionFailureReason(contextCloseLabel, error));
}

/**
 * Passive の Context と page の作成が期限を過ぎたときの理由（DEF-008。Task 18 の前の整理の設計書 4.4）。コードは `DEADLINE_EXCEEDED`、
 * `detail` は作成の場面の名前（`passive-context`）。ページの期限を過ぎた段階の理由（`<段階>:DEADLINE_EXCEEDED`）と同じく期限切れを表し、
 * 作成のほかの失敗（`UNHANDLED_FAILURE` の `passive-context:<メッセージ>`）とは区別する。
 */
export function sessionOpenDeadlineReason(): IncompleteReason {
  return Object.freeze({ code: DEADLINE_EXCEEDED_REASON, detail: SESSION_FAILURE_LABELS.open });
}
