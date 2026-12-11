import {
  INTERACTION_HREF_KINDS,
  type InteractionBoundingBoxEvidence,
  type InteractionCandidateEvidence,
  type InteractionFormSubmissionEvidence,
  type InteractionHrefKindEvidence,
  type InteractionIdentityOccurrence,
  type InteractionRejectionReasonEvidence,
} from '../core/evidence-types.js';
import { isNonNegativeSafeInteger } from '../core/guards.js';
import { isSha256Fingerprint } from '../core/ids.js';
import { classifyUrl } from '../core/admission-policy.js';

/** Interaction の候補の `href` の種類。定義は `src/core/evidence-types.ts` に1か所だけ置く。 */
export type InteractionHrefKind = InteractionHrefKindEvidence;

/** Interaction の候補の境界の矩形（ページ座標）。定義は `src/core/evidence-types.ts` に1か所だけ置く。 */
export type InteractionBoundingBox = InteractionBoundingBoxEvidence;

/** Interaction の候補の事実。定義は `src/core/evidence-types.ts` に1か所だけ置く。 */
export type InteractionCandidate = InteractionCandidateEvidence;

// L10（設計書 `2026-11-09-beaksight-remove-limits-design.md` 4。INV-LIMITS の N3・N4）: Interaction の候補の数と長さの上限（前の
// `INTERACTION_CANDIDATE_LIMITS`。候補 100・文字 256・テキストのノード 512・属性 512・class 4,096・URL 2,048・順番 99・DOM の作業量 16,384）は撤廃した
// （定数は LZ-1 で消した）。

/**
 * Interaction の候補を実行しない理由。閉じた一覧は `src/core/evidence-types.ts` の `INTERACTION_REJECTION_REASONS` に
 * 1か所だけ置く（Safety の Evidence の `excludedInteractionCandidates` の理由と同じ型）。
 */
export type InteractionRejectionReason = InteractionRejectionReasonEvidence;

export type InteractionAdmission =
  | { readonly action: 'ALLOW'; readonly reason: 'MECHANICALLY_SAFE' }
  | { readonly action: 'REJECT'; readonly reason: InteractionRejectionReason };

/** Interaction候補IDの接頭辞。IDは `interaction-candidate:` の後に `sha256:` の書式（`src/core/ids.ts`）が続く。 */
export const INTERACTION_CANDIDATE_ID_PREFIX = 'interaction-candidate:';

function isInteractionCandidateId(value: unknown): boolean {
  return typeof value === 'string'
    && value.startsWith(INTERACTION_CANDIDATE_ID_PREFIX)
    && isSha256Fingerprint(value.slice(INTERACTION_CANDIDATE_ID_PREFIX.length));
}

/** null か文字列か（L10: 長さは見ない）。 */
function nullableString(value: string | null): boolean {
  return value === null || typeof value === 'string';
}

function finiteRectangle(rect: InteractionBoundingBox, visible: boolean): boolean {
  return [rect.x, rect.y, rect.width, rect.height, rect.top, rect.right, rect.bottom, rect.left]
    .every(Number.isFinite)
    && rect.width >= 0
    && rect.height >= 0
    && (!visible || (rect.width > 0 && rect.height > 0))
    && Math.abs(rect.x - rect.left) < 0.01
    && Math.abs(rect.y - rect.top) < 0.01
    && Math.abs(rect.right - rect.left - rect.width) < 0.01
    && Math.abs(rect.bottom - rect.top - rect.height) < 0.01;
}

function validAriaBoolean(value: string | null): boolean {
  return value === null || value === 'true' || value === 'false';
}

function validControlledState(
  ariaControls: string | null,
  controlledVisible: boolean | null,
  controlledHidden: boolean | null,
): boolean {
  if (ariaControls === null) {
    return controlledVisible === null && controlledHidden === null;
  }
  if (controlledVisible === null || controlledHidden === null) {
    return controlledVisible === null && controlledHidden === null;
  }
  return typeof controlledVisible === 'boolean'
    && typeof controlledHidden === 'boolean'
    && controlledVisible !== controlledHidden;
}

/** DEF-335: 同じ ID の中の順番（1 から数まで）と数（2 以上）。 */
function validIdentityOccurrence({ position, count }: InteractionIdentityOccurrence): boolean {
  return Number.isSafeInteger(position) && Number.isSafeInteger(count) && position >= 1 && count >= 2 && position <= count;
}

/** R12-U7: form の中のボタンの送り方の事実の形。 */
function validFormSubmission({ method, action, sensitiveField, dangerousWords }: InteractionFormSubmissionEvidence): boolean {
  return typeof method === 'string' && typeof action === 'string' && typeof sensitiveField === 'boolean' && typeof dangerousWords === 'boolean';
}

/**
 * 候補が形の契約を満たすか。L10（設計書 `2026-11-09-beaksight-remove-limits-design.md` 4。INV-LIMITS の N3・N4）: 数と長さの上限（前は順番が `maxOrdinal` 99
 * 以下、属性の長さが `maxAttributeLength`・`maxTextLength`・`maxUrlLength` 以下）は撤廃した。数と長さでは拒まず、形（種類・印の形・矩形など）だけを見る。
 */
function candidateIsWellFormed(candidate: InteractionCandidate): boolean {
  return candidate !== null
    && typeof candidate === 'object'
    && isInteractionCandidateId(candidate.candidateId)
    && isSha256Fingerprint(candidate.textFingerprint)
    && isNonNegativeSafeInteger(candidate.ordinal)
    && typeof candidate.tagName === 'string'
    && candidate.tagName.length > 0
    && nullableString(candidate.role)
    && typeof candidate.accessibleName === 'string'
    && nullableString(candidate.ariaExpanded)
    && nullableString(candidate.ariaControls)
    && nullableString(candidate.ariaSelected)
    && validAriaBoolean(candidate.ariaExpanded)
    && validAriaBoolean(candidate.ariaSelected)
    && nullableString(candidate.formMethod)
    && nullableString(candidate.formAction)
    && nullableString(candidate.href)
    && nullableString(candidate.type)
    && (INTERACTION_HREF_KINDS as readonly string[]).includes(candidate.hrefKind)
    && typeof candidate.formAssociated === 'boolean'
    && typeof candidate.download === 'boolean'
    && typeof candidate.disabled === 'boolean'
    && typeof candidate.visible === 'boolean'
    && typeof candidate.destructiveAction === 'boolean'
    && (candidate.aiAction === undefined || typeof candidate.aiAction === 'boolean')
    && (candidate.commitAction === undefined || typeof candidate.commitAction === 'boolean')
    && (candidate.toggleAction === undefined || typeof candidate.toggleAction === 'boolean')
    && (candidate.identityOccurrence === undefined || validIdentityOccurrence(candidate.identityOccurrence))
    && (candidate.controlledContentDigest === undefined || candidate.controlledContentDigest === null || isSha256Fingerprint(candidate.controlledContentDigest))
    && (candidate.formSubmission === undefined || (candidate.formAssociated && validFormSubmission(candidate.formSubmission)))
    && finiteRectangle(candidate.boundingBox, candidate.visible)
    && (candidate.href === null) === (candidate.hrefKind === 'NONE')
    && validControlledState(candidate.ariaControls, candidate.controlledVisible, candidate.controlledHidden);
}

/** 例外を投げずに、候補が上限付きの契約を満たすかを判定する（null の boundingBox などの TypeError を契約違反として扱う）。 */
function candidateSatisfiesContract(candidate: InteractionCandidate): boolean {
  try {
    return candidateIsWellFormed(candidate);
  } catch {
    return false;
  }
}

export function freezeInteractionCandidate(candidate: InteractionCandidate): InteractionCandidate {
  if (!candidateSatisfiesContract(candidate)) {
    throw new Error('Interaction candidate is malformed or exceeds bounded contract');
  }
  return Object.freeze({
    ...candidate,
    boundingBox: Object.freeze({ ...candidate.boundingBox }),
  });
}

/**
 * 除外した候補を Safety Ledger のどの記録に残すか（設計書 2026-09-23 4.6）。
 * - `BLOCKED_EXTERNAL_ACTION`: 外部への作用（外部Origin、`tel:`・`mailto:` などの特殊scheme、ダウンロード）。
 *   `blockedExternalActions` に残す。
 * - `EXCLUDED_CANDIDATE`: 外部への作用ではないが、安全のため機械的に除外した候補（送信・リセット・フォーム関連・同一Originの遷移・削除に関する操作）。
 *   `excludedInteractionCandidates` に残す。
 * - `NONE`: 安全のための除外ではない（無効・不可視・不正な候補）。Ledger には残さない。
 */
export type InteractionRejectionLedgerRecord = 'BLOCKED_EXTERNAL_ACTION' | 'EXCLUDED_CANDIDATE' | 'NONE';

const INTERACTION_REJECTION_LEDGER_RECORDS: Readonly<Record<InteractionRejectionReason, InteractionRejectionLedgerRecord>> =
  Object.freeze({
    SUBMISSION_CONTROL: 'EXCLUDED_CANDIDATE',
    RESET_CONTROL: 'EXCLUDED_CANDIDATE',
    FORM_ASSOCIATED: 'EXCLUDED_CANDIDATE',
    NAVIGATION_HREF: 'EXCLUDED_CANDIDATE',
    DESTRUCTIVE_ACTION_SKIPPED: 'EXCLUDED_CANDIDATE',
    AI_ACTION_SKIPPED: 'EXCLUDED_CANDIDATE',
    COMMIT_ACTION_SKIPPED: 'EXCLUDED_CANDIDATE',
    TOGGLE_ACTION_SKIPPED: 'EXCLUDED_CANDIDATE',
    EXTERNAL_ACTION: 'BLOCKED_EXTERNAL_ACTION',
    DOWNLOAD: 'BLOCKED_EXTERNAL_ACTION',
    DISABLED: 'NONE',
    NOT_VISIBLE: 'NONE',
    MALFORMED_CANDIDATE: 'NONE',
  });

/**
 * 除外理由の、Safety Ledger の記録先を返す。表にない理由（`constructor` などの、Object の既定のプロパティ名を含む）は、
 * 記録先を決めずに `TypeError` を投げる（fail-closed。DEF-003）。
 */
export function interactionRejectionLedgerRecord(reason: InteractionRejectionReason): InteractionRejectionLedgerRecord {
  if (typeof reason !== 'string' || !Object.hasOwn(INTERACTION_REJECTION_LEDGER_RECORDS, reason)) {
    throw new TypeError('Interaction rejection reason has no Safety Ledger record');
  }
  return INTERACTION_REJECTION_LEDGER_RECORDS[reason];
}

function reject(reason: InteractionRejectionReason): InteractionAdmission {
  return Object.freeze({ action: 'REJECT', reason });
}

/**
 * B4（設計書 `2026-11-30-beaksight-auth-read-interactions-design.md` 2 章の 6）: Interaction の候補の選び方と判定の範囲。`PUBLIC` は公開の Run（今までの決まり）、
 * `AUTHENTICATED` は認証つきの Run（読み取りの操作の候補を足し、確定の操作と切り替えを押さない）。発見・解決・読み取り・判定に同じ値を渡す。
 */
export type InteractionReadScope = 'PUBLIC' | 'AUTHENTICATED';

/**
 * R12-U7（ユーザーの判断 2026-12-11）: 公開の Run（ログインなし。書き込みの段はログインの Run だけにある）で、見るだけの GET の form のボタンを押してよい範囲。
 * 作るのは Run の持ち主（`RunCoordinator`）だけで、ログインの Run と省略（`null`）は今までどおり form のボタンを押さない。
 */
export interface ReadOnlyFormPress {
  /** 実効の送り先が入っていなければならない、許可した Origin。 */
  readonly allowedOrigins: ReadonlySet<string>;
}

/**
 * R12-U7: form の中のボタンを押してよいか（判定はここだけ）。次の全部を満たすときだけ真。押した後は今の凍結と Guard が読み取りでない要求を止める。
 * - 公開の Run の範囲（`forms`）が渡されている。
 * - 実効の method が GET（ボタンの `formmethod` を含む。不明・dialog・POST などは偽）。
 * - 実効の送り先が、許可した Origin の中の http(s) の URL。
 * - form に password・file の欄がなく、enctype が multipart でない。
 * - form の中のボタンの語が、危険な語（削除・確定・AI）に当たらない（候補自身の削除・AI の印は、この後の判定が今どおり見る）。
 */
function readOnlyFormPressable(candidate: InteractionCandidate, forms: ReadOnlyFormPress | null): boolean {
  const facts = candidate.formSubmission;
  return forms !== null
    && facts !== undefined
    && facts.method === 'get'
    && !facts.sensitiveField
    && !facts.dangerousWords
    && actionInAllowedOrigins(facts.action, forms.allowedOrigins);
}

/** R12-U7: 送り先が、許可した Origin の中の URL か（判定は `classifyUrl`。解析できない URL・http(s) でない URL・認証情報を含む URL は偽）。 */
function actionInAllowedOrigins(action: string, allowedOrigins: ReadonlySet<string>): boolean {
  const url = URL.parse(action);
  return url !== null && classifyUrl(url, { allowedOrigins }).kind === 'INTERNAL_NAVIGABLE';
}

/**
 * 候補を押してよいか。`AUTHENTICATED` は、認証つきの発見が付ける印（`commitAction`・`toggleAction`）のない候補を押さない（公開の発見の候補を取り違えない）。印が
 * 真の候補は、範囲によらず押さない（公開の発見は印を付けないので、公開の Run の判定は変わらない）。
 */
export function classifyInteractionCandidate(
  candidate: InteractionCandidate,
  scope: InteractionReadScope = 'PUBLIC',
  forms: ReadOnlyFormPress | null = null,
): InteractionAdmission {
  try {
    if (!candidateIsWellFormed(candidate) || candidate.hrefKind === 'MALFORMED') {
      return reject('MALFORMED_CANDIDATE');
    }
    if (scope !== 'PUBLIC' && (candidate.commitAction === undefined || candidate.toggleAction === undefined)) {
      return reject('MALFORMED_CANDIDATE');
    }
    const type = candidate.type?.toLowerCase() ?? null;
    // R12-U7: 公開の Run の、見るだけの GET の form のボタンは、送信もクリアも押す（欄は空のまま。ほかの判定は今どおり当てる）。
    const readOnlyForm = scope === 'PUBLIC' && readOnlyFormPressable(candidate, forms);
    if (type === 'submit' && !readOnlyForm) {
      return reject('SUBMISSION_CONTROL');
    }
    if (type === 'reset' && !readOnlyForm) {
      return reject('RESET_CONTROL');
    }
    if (candidate.formAssociated && !readOnlyForm) {
      return reject('FORM_ASSOCIATED');
    }
    if (candidate.download) {
      return reject('DOWNLOAD');
    }
    if (candidate.hrefKind === 'SPECIAL_SCHEME' || candidate.hrefKind === 'EXTERNAL_ORIGIN_HTTP') {
      return reject('EXTERNAL_ACTION');
    }
    if (candidate.href !== null) {
      return reject('NAVIGATION_HREF');
    }
    // SD-1（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.3）: 削除に関する操作は押さない（判定は候補を作るときの `isDestructiveAction`）。
    if (candidate.destructiveAction) {
      return reject('DESTRUCTIVE_ACTION_SKIPPED');
    }
    // AIW（ユーザーの判断 2026-11-20）: AI の操作は押さない（判定は候補を作るときの `isAiAction`）。
    if (candidate.aiAction === true) {
      return reject('AI_ACTION_SKIPPED');
    }
    // B4: 認証つきの Run の、確定の操作と切り替えは押さない（判定は候補を作るときの `isCommitAction` と切り替えの事実）。
    if (candidate.commitAction === true) {
      return reject('COMMIT_ACTION_SKIPPED');
    }
    if (candidate.toggleAction === true) {
      return reject('TOGGLE_ACTION_SKIPPED');
    }
    if (candidate.disabled) {
      return reject('DISABLED');
    }
    if (!candidate.visible) {
      return reject('NOT_VISIBLE');
    }
    return Object.freeze({ action: 'ALLOW', reason: 'MECHANICALLY_SAFE' });
  } catch {
    return reject('MALFORMED_CANDIDATE');
  }
}
