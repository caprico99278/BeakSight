import type { Page, Request, Response } from 'playwright';
import type { InteractionGuardedSession } from '../browser/context-factory.js';
import {
  isMainFrameNavigationRequest,
  observeMainFrameLoad,
  settleMainFrameLoad,
  trackMainFrameDocument,
  type MainFrameLoadObservation,
  type MainFrameLoadSettlement,
} from '../browser/main-frame-load.js';
import { isPlaywrightTimeoutError } from '../safety/playwright-errors.js';
import type { Viewport } from '../config/types.js';
import type { InteractionStatus } from '../core/contracts.js';
import { isHttpStatusInRange, REDIRECTION_HTTP_STATUS_RANGE } from '../core/http-status.js';
import type { NoteAuditPressPhase } from '../core/debug-timing.js';
import { awaitBeforeDeadline, deadlineWithinTimeoutAtMs, yieldMacrotask } from '../core/deadline.js';
import { safeErrorMessage } from '../core/errors.js';
import {
  CONTEXT_CLOSE_TIMEOUT_MS,
  PAGE_SETTLING_PACING,
  SESSION_OPEN_TIMEOUT_MS,
} from '../core/limits.js';
import type { ProgressSignals } from '../core/progress-watch.js';
import { attachPageProgressSignals } from '../browser/page-progress-signals.js';
import { waitForPageSettled } from '../browser/page-settling.js';
import type { ObservationWindows } from '../core/observation-windows.js';
import { DataActivityCollector } from '../evidence/network-collector.js';
import { changedTargetsSince, readShownElements, type OpenedChanges, type PageValueHandle } from '../evidence/opened-changes.js';
import type {
  InteractionChangeEvidence,
  InteractionClosedLifecycle,
  InteractionEvidence,
  InteractionLifecycleReasonCode,
  InteractionNotVerifiableKind,
  InteractionNotVerifiableReasonCode,
  InteractionReasonCode,
  InteractionReasonCodeFor,
  InteractionWorkOutcome,
  UnpressableReason,
} from '../core/evidence-types.js';
import { INTERACTION_REASON_CODES_BY_STATUS } from '../core/evidence-types.js';
import { isPositiveSafeInteger } from '../core/guards.js';
import {
  normalizeWhitespace,
  removeBidiControls,
  removeLoneSurrogates,
  replaceControlCharacters,
} from '../core/text.js';
import { isHttpProtocol } from '../core/normalize-url.js';
import { auditScopeLeftUrl, type AuditScopeJudge } from '../safety/audit-scope-watch.js';
import {
  collectInteractionChangeEvidence,
  collectDisconnectedInteractionEvidence,
  NAVIGATED_SAME_SITE_CHANGED_FIELD,
  POPUP_SAME_SITE_CHANGED_FIELD,
  type InteractionStateDifference,
} from '../evidence/interaction-collector.js';
import { pageLoadFactsOf } from '../safety/passive-request-guard.js';
import { isBlockedExternalActionReason, SafetyLedger, type SafetyLedgerSnapshot } from '../safety/safety-ledger.js';
import {
  classifyInteractionCandidate,
  freezeInteractionCandidate,
  interactionRejectionLedgerRecord,
  type InteractionCandidate,
  type InteractionRejectionReason,
  type ReadOnlyFormPress,
} from '../safety/interaction-policy.js';
import {
  changedInteractionAttributeNames,
  changedInteractionClassNames,
  discoverInteractionCandidates,
  identityFieldsOf,
  INTERACTION_CANDIDATE_READ_TIMEOUT_MS,
  INTERACTION_CANDIDATE_SELECTOR,
  inspectInteractionCandidateHandle,
  interactionCandidateSelectorOf,
  matchInteractionCandidate,
  readInteractionCandidateElements,
  resolveInteractionCandidateHandle,
  sameInteractionCandidateFacts,
  unchangedCandidatesOf,
  type InteractionAttributeRecord,
  type InteractionCandidateElements,
  type InteractionCandidateIdentity,
  type InteractionCandidateReference,
  type InteractionHandleResolution,
  type InteractionHandleSnapshot,
  type NotePressChange,
  type UnchangedInteractionCandidate,
} from './discover-candidates.js';
import { readModalCandidateOrdinals, readOpenedRegionShapes, readOpenModalDialogKeys, readOpenWindowShapes } from './notification-overlay.js';
import { hasModalWindow, pressChangeReproduced, pressLocationOf, regionKeyOf, replayedPressDifference, type TrailPressFacts } from './trail-replay.js';
import {
  coverAppearedOnPressOf, coverFactsOf, reachTargetOf, readCoverBatch, sameCoverAt, submitterHitOf, targetOutsideViewportOf,
  type CoverBatchScroll, type CoverFacts, type CoverMark, type SubmitterHit,
} from './submission-probe.js';
import type { LoadWaitRequests } from './load-wait-requests.js';
import { SYSTEM_CLOCK } from '../core/clock.js';

export type InteractionAuditSession = InteractionGuardedSession;

/** 押した後の落ち着きの待ち方（`waitForPageSettled` の間隔と静まり。ms）。 */
export type SettlePacing = Readonly<Pick<ObservationWindows['pageSettle'], 'pollIntervalMs' | 'stableWindowMs'>>;

export interface InteractionAuditInput {
  readonly sessionFactory: (viewport: Viewport) => Promise<InteractionAuditSession>;
  readonly targetUrl: string;
  readonly candidate: InteractionCandidate;
  readonly viewport: Viewport;
  /**
   * 隔離された Context での読み込み（`goto`）と初期描画の期限（ms）。呼び出す側が、設定の `crawl.navigationTimeoutMs` を渡す
   * （設計書 2026-09-23 4.4.1、R6 の I-2）。
   */
  readonly navigationTimeoutMs: number;
  /**
   * Interaction の期限（ms。設定の `crawl.interactionTimeoutMs`）。読み込みと初期描画が終わった時点から数える（R6 の I-2）。
   * owner のクリーンアップの期限にも使う。
   */
  readonly timeoutMs: number;
  /** 監査の全体の期限（時刻）。読み込みの期限と Interaction の期限は、この時刻を超えない。 */
  readonly deadlineAtMs: number;
  /**
   * 隔離した session の作成（`sessionFactory`）を待つ上限（ms。DEF-008、R15r-4）。既定は `SESSION_OPEN_TIMEOUT_MS`。
   * 作成の期限は、今からこの時間の後と、読み込みの期限（`navigationTimeoutMs` と `deadlineAtMs` の早い方）の、早い方である
   * （候補の予算の中に収める。Task 18 の前の整理の設計書 4.2、4.4）。
   */
  readonly sessionOpenTimeoutMs?: number | undefined;
  /**
   * 凍結（`activateInteractionFreeze`）を待つ上限（ms。DEF-008、R15r-4）。既定は `CONTEXT_CLOSE_TIMEOUT_MS`。
   * 凍結の失敗の後の無効化（Guard の `failClosed`。Context を閉じる処理）が終わらない場合に、待つのをやめるためである。
   */
  readonly freezeActivationTimeoutMs?: number | undefined;
  /**
   * session の作成が期限を過ぎた後に、作成の失敗（拒否）が届いた場合に、その失敗を受け取る口（DEF-008）。
   * 呼び出し側は、失敗が持つ Context（`ContextConstructionError` の Context など）を閉じる。口は `auditInteraction` が戻った後に
   * 呼ばれる。口の例外は封じ込める。省略すると、遅れた失敗は捨てる。遅れて届いた session は、この口を使わずに `close()` で閉じる。
   */
  readonly releaseLateSessionFailure?: ((error: unknown) => void) | undefined;
  /**
   * 候補の対象のページの読み込み（`page.goto`）の観測を受け取る口（サイトが応答しないときに Run を止める設計書 2.1）。読み込みを始めた場合に1回、
   * 読み込みが終わった（応答か例外が返った）直後に呼ぶ。読み込みを始めなかった場合（読み込みの予算が 0）は呼ばない。
   * 観測は `src/browser/main-frame-load.ts` の部品で作る。Interaction は判定をしない（判定は、受け取った Page Auditor が行う）。
   * 結果と例外の扱いは、受け口の有無で変わらない。省略できる。省略すると、観測を作らず、page の事象の受け口も付けない。
   * 関数でない値は、session を開かずに例外を投げる。
   */
  readonly afterTargetLoad?: ((observation: MainFrameLoadObservation) => void) | undefined;
  /**
   * L5（INV-LIMITS の表 A の T11・T21。設計者の判断 2026-11-10）: 進みの見張り（`watchProgress`）の口。渡すと、呼び出し側は期限を置かない（利用者が期限を
   * 指定していない）とみなし、次のように振る舞う。
   * - 隔離した page の自発の変化に、見張りの印を付ける（`attachPageProgressSignals`）。
   * - 押した後の落ち着きの待ち（`waitForPageSettled`）に、見張りを渡す（期限を置かない）。
   * - 見張りが終えたら（`signal` の abort）、session を閉じて待ちを終わらせ、結果を `NOT_VERIFIABLE`（理由は `STAGE_UNRESPONSIVE`・`STAGE_NEVER_QUIET`）にする。
   * 省略すると、落ち着きの待ちを期限で終える（SPEC-5: どちらも、落ち着いた後に 1 回だけ観測する）。
   */
  readonly progress?: ProgressSignals | undefined;
  /**
   * L5: 後片付け（owner の close）の期限（ms）。BeakSight 自身の処理の守り（Safety Ledger の不変条件の違反に結び付く）なので残す。省略は `timeoutMs`。
   */
  readonly cleanupTimeoutMs?: number | undefined;
  /**
   * COV-4 の区切り 3（設計者の判断 2026-11-10）: 確かめ終えた（`VERIFIED`）操作で開いた状態の page を受け取る口（後片付けの前に 1 回呼ぶ）。page は凍結した
   * ままなので、サイトへの送信は Guard が止めたまま。呼び出し側は、読み込み直さずに今の段を当てる。口の例外は封じ込める（操作の結果を変えない）。
   */
  readonly afterVerified?: ((page: Page, facts: OpenedPressFacts) => Promise<void>) | undefined;
  /** DEF-389: 変わらない候補に入れなかったわけを受け取る口（測りの記録が入のときだけ渡す。結果は変えない）。 */
  readonly notePressChange?: NotePressChange | undefined;
  /** DEF-393: 段の境目を受け取る口（測りの記録が入のときだけ渡す。結果は変えない）。 */
  readonly notePhase?: NoteAuditPressPhase | undefined;
  /** DEF-398: 覆われて押さなかったときの、覆った要素の事実を受け取る口（測りの記録が入のときだけ渡す。結果は変えない）。 */
  readonly noteCover?: NoteCover | undefined;
  /** DEF-409: 読み込みの完了の待ちの要求を数える先（測りの記録が入のときだけ渡す。事象を受けるだけで、読み込み・結果は変えない）。 */
  readonly loadWait?: LoadWaitRequests | undefined;
  /** RB-2: 押した後の落ち着きの待ち方（観察の窓の一式の `pageSettle` の間隔と静まり）。省略すると本番の値（`PAGE_SETTLING_PACING`）。 */
  readonly settlePacing?: SettlePacing | undefined;
  /**
   * COV-4 の区切り 3（入れ子の開いた状態。設計者の判断 2026-11-10）: 対象の候補を押す前に、開いた状態まで押し直す押下の並び（候補の ID と、同じ ID の中の順番。
   * 読み込みの後、凍結してから順に押す）。渡すと、凍結の前の下準備（スクロール・hover）を凍結の後に行う（入れ子の対象だけ。送信を伴わない
   * 操作なので、サイトへ届く送信は増えない）。押し直せなかった・再現を確かめる口（`verifyTrail`）が偽を返したら `TRAIL_NOT_REPRODUCED`。省略・空は今までどおり。
   */
  readonly pressTrail?: readonly InteractionPressStep[] | undefined;
  /**
   * DEF-379（設計書 `2026-12-01-beaksight-def-379-trail-verification-design.md`）: 押下ごとの、記録のときの結果（`pressTrail` と同じ順）。渡すと、画面全体が
   * 違うときも、各押下の結果と、確かめる候補を囲む区画が記録と同じなら確かめる（4 章の乙）。数が `pressTrail` と違う・省略は、今までの照合（`verifyTrail`）だけ。
   */
  readonly trailFacts?: readonly TrailPressFacts[] | undefined;
  /**
   * COV-4 の区切り 3: 押し直した後の page が、記録した開いた状態と同じ構造かを確かめる口（偽なら `TRAIL_NOT_REPRODUCED`）。DEF-379: 真なら
   * 今までどおり確かめ（4 章の甲）、偽でも `trailFacts` の照合が通れば確かめる（乙）。
   */
  readonly verifyTrail?: ((page: Page) => Promise<boolean>) | undefined;
  /**
   * REV-SD の I-1: URL が点検の範囲の外か（呼ぶ側が Run の範囲で作る）。凍結の後と押す直前に、隔離した page の main frame の URL を見直し（判定は
   * `auditScopeLeftUrl`）、範囲の外へ移っていれば押さない（`INITIAL_LOAD_AFTER_LOAD`。詳細は `OUTSIDE_AUDIT_SCOPE`）。省略は見ない。
   */
  readonly isOutsideAuditScope?: AuditScopeJudge | undefined;
  /**
   * DEF-373（設計書 `2026-12-01-beaksight-def-373-interaction-roll-call-design.md`）: 同じ画面・同じビューポート・同じ押した並びの残りの候補（`candidate` を含む。
   * 候補の順）。渡すと、読み込んだ後の発見で照らし、押せる最初の 1 つを確かめる（なければ `candidate`）。省略は `candidate` だけを確かめる。
   */
  readonly rollCall?: InteractionRollCallInput | undefined;
  /**
   * R12-U7（ユーザーの判断 2026-12-11）: 公開の Run の、見るだけの GET の form のボタンを押す範囲（判定は `classifyInteractionCandidate`）。省略と `null` は、
   * 今までどおり form のボタンを押さない。
   */
  readonly readOnlyForms?: ReadOnlyFormPress | null | undefined;
}

/** DEF-373: 点呼の入力。 */
export interface InteractionRollCallInput {
  readonly candidates: readonly InteractionCandidate[];
  /** `candidate` の位置。 */
  readonly position: number;
  /** `candidate` でない、押せる候補を確かめてよいか（真なら、その候補を確かめる。1 回の読み込みで真は 1 回だけ）。 */
  readonly admit: (position: number) => boolean;
  /** 読み込んだ文書が、候補を見つけた画面と同じか（`url` は、凍結の後の main frame の URL）。偽なら、ほかの候補を決めない（今までどおり 1 つずつ読み込む）。 */
  readonly sameDocument: (url: string) => boolean;
}

/** DEF-373: 点呼の、確かめなかった候補 1 つの観測。`result` は決まった結果（押せるか、凍結の前と後で食い違えば `null`）。 */
export interface InteractionRollCallObservation {
  readonly position: number;
  readonly result: InteractionAuditResult | null;
}

/** DEF-373: 点呼の結果（確かめた候補の位置と、ほかの候補の観測。凍結の後の発見まで進まなければ、観測は空）。 */
export interface InteractionRollCallResult {
  readonly checked: number;
  readonly observations: readonly InteractionRollCallObservation[];
}

/** DEF-318（設計書 2.2 章）: Guard が見分けた同一サイトの窓の数（口のない session と、読めないときは 0）。 */
const sameSitePopupCountOf = (session: InteractionAuditSession): number => {
  try {
    return session.sameSitePopupUrls?.().length ?? 0;
  } catch {
    return 0;
  }
};

/**
 * DEF-318（設計書 2 章の 4。REV-INTERACTION-FREEZE の I-1）: 押した後の凍結の窓で Guard が通した読み取りの数（Guard の数え方 `pageLoadFactsOf` の
 * `frozenReadRequests` をそのまま使う。閉じた後に読む。文書を受けていない page は 0）。
 */
const frozenReadRequestsOf = (session: InteractionAuditSession): number => pageLoadFactsOf(session.page)?.frozenReadRequests ?? 0;

/** REV-SD の I-1: 範囲の外へ移った page で押さなかったときの詳細。 */
const OUTSIDE_AUDIT_SCOPE_DETAIL = 'OUTSIDE_AUDIT_SCOPE';

/** REV-SD の I-1: 隔離した page の main frame が、点検の範囲の外へ移ったか（判定は `auditScopeLeftUrl` の 1 か所）。 */
const movedOutsideAuditScope = (session: InteractionAuditSession, input: InteractionAuditInput): boolean =>
  input.isOutsideAuditScope !== undefined && auditScopeLeftUrl(session.page.url(), input.isOutsideAuditScope, input.targetUrl) !== null;

/** 確かめ終えた操作で開いた状態の、押下の事実。 */
export interface OpenedPressFacts {
  /** DEF-335 の I-1: この読み込みで押す前からあった、開く中身の分からない候補の `aria-controls`。 */
  readonly loadedControls: ReadonlySet<string>;
  /** DEF-341: 押した後の、押した候補（読めなかったら `null`）。 */
  readonly after: InteractionCandidate | null;
  /** DEF-374: 押下が変えなかった候補（押す直前と直後の同じ要素。押した要素は除く。読めなければ空か、ない）。 */
  readonly unchanged?: readonly UnchangedInteractionCandidate[] | undefined;
  /** DEF-375: 押した要素と、押下で変わった部分（開いた状態の画像に必ず写す対象。読めなければ `null`）。 */
  readonly changes?: OpenedChanges | null | undefined;
  /** DEF-379: 押し直しの照合に使う、押した結果の事実（読めなければ、ない）。 */
  readonly trailFacts?: TrailPressFacts | undefined;
}

/** DEF-374: 押す直前の候補と要素の番号（読めなければ `null`）と、押した要素の番号。DEF-375: 押す直前に見えていた要素（ページの中の値への参照。読めなければ `null`）。 */
interface PressedElements {
  before: InteractionCandidateElements | null;
  pressedElementId: number | null;
  shown: PageValueHandle | null;
  /** DEF-379: 押下で増えたか減った、押した要素の class の名前。 */
  changedClasses: readonly string[];
}

/** DEF-375: 結果を変えない読み取りを、期限まで待つ（間に合わない・失敗は `null`）。遅れて届いたページの値への参照は放す。 */
async function readUntil<T>(
  work: () => Promise<T | null>,
  deadlineAtMs: number,
  { release, signal }: { readonly release?: (late: T | null) => Promise<void>; readonly signal?: AbortSignal | undefined } = {},
): Promise<T | null> {
  let ended: () => void = () => undefined;
  // 見張りの終わり（`signal`）でも待つのをやめる（閉じた session の読み取りが返らないときのため）。
  const atEnd = new Promise<null>((resolve) => { ended = () => { resolve(null); }; });
  signal?.addEventListener('abort', ended, { once: true });
  try {
    if (signal?.aborted === true) {
      return null;
    }
    const settled = awaitBrowserWork(work, deadlineAtMs, async (late) => { await release?.(late); });
    return await Promise.race([settled.then((outcome) => (outcome.status === 'SETTLED' ? outcome.value : null)), atEnd]);
  } catch {
    return null;
  } finally {
    signal?.removeEventListener('abort', ended);
  }
}

/** DEF-374: 候補と要素の番号を、期限まで読む（読めない・間に合わない・失敗は `null`。結果を変えない読み取り）。押した後は、押した要素の番号を渡す。 */
const candidateElementsUntil = (
  page: Page,
  pressedElement: number | null,
  deadlineAtMs: number,
  signal?: AbortSignal,
): Promise<InteractionCandidateElements | null> => readUntil(() => readInteractionCandidateElements(page, pressedElement, deadlineAtMs), deadlineAtMs, { signal });

/**
 * M-2: 押す前の、結果を変えない読み取り 1 つの期限（候補の読み取りの期限と、残りの時間の半分の早い方）。読み取りが詰まっても、押す時間を残す。
 */
const beforePressReadDeadlineAtMs = (deadlineAtMs: number): number => {
  const now = SYSTEM_CLOCK.now();
  return Math.min(now + INTERACTION_CANDIDATE_READ_TIMEOUT_MS, now + Math.max(0, deadlineAtMs - now) / 2);
};

/** 主の画面で、押す前に押せないと読めた候補と、その理由。 */
export interface UnpressableCandidate {
  readonly candidate: InteractionCandidate;
  readonly reason: UnpressableReason;
}

/** DEF-294・DEF-387: 押す前の確かめの結果が、押せない理由か（覆い・画面の外。ほかは `null`。判定はここだけ）。 */
const unpressableReasonOf = (hit: SubmitterHit | null | 'DEADLINE'): UnpressableReason | null => {
  if (hit === null || hit === 'DEADLINE') {
    return null;
  }
  return hit.kind === 'COVERED' ? 'TARGET_COVERED_BY_OTHER' : hit.kind === 'UNKNOWN' && hit.cause === 'OUTSIDE_VIEWPORT' ? 'TARGET_OUTSIDE_VIEWPORT' : null;
};

/**
 * DEF-374 の I-1（設計書 `2026-12-01-beaksight-def-374-expand-only-what-press-changed-design.md` 6 章）・DEF-387: 開いた状態の page の候補のうち、置き直しても、主の
 * 画面と同じ理由（覆い・画面の外）で押せないもの（押す前の hit-test の部品 `reachTargetOf` と同じ判定）。見つからない・届く・読めないものは入れない。
 * DEF-422: 候補は 1 回の isolated world の読みでまとめて読む（`readCoverBatch`）。置き直したときは、描画を待ち、区切りの始めの scroll に戻して同じ読みをもう
 * 1 回行い、違えば（scroll に反応して画面が変わるなど）まとめた読みを捨て、1 件ずつの今の道（`readCoveredCandidatesEach`）で読み直す（`onFallback`）。置き直した
 * 読みは、読み終えたら scroll を読む前の位置に戻す。
 */
export async function readCoveredCandidates(
  page: Page,
  candidates: readonly UnpressableCandidate[],
  pressed: InteractionCandidate | null,
  deadlineAtMs: number,
  options: CoveredReadOptions,
): Promise<readonly CoveredCandidate[]> {
  const { keepPosition = false, appeared = null, onReached, onFallback, ledger } = options;
  const asked = await askedOrdinalsOf(page, candidates, pressed, deadlineAtMs);
  if (asked === null || asked.order.length === 0) {
    return [];
  }
  let took = false;
  try {
    const reads = await readCoverBatchReach(page, asked.order, deadlineAtMs, keepPosition, appeared, () => { took = true; });
    if (reads === null) {
      // 今の道は、読む前の scroll から読む。
      if (took) {
        await readCoverBatch(page, { selector: '', ordinals: [], place: false, appeared: null, scroll: 'BACK' }, deadlineAtMs).catch(() => null);
      }
      onFallback?.();
      return await readCoveredCandidatesEach(page, candidates, pressed, deadlineAtMs, { keepPosition, appeared, onReached, ledger });
    }
    return coveredOf(candidates, asked.ordinals, reads, onReached);
  } finally {
    if (took) {
      await readCoverBatch(page, { selector: '', ordinals: [], place: false, appeared: null, scroll: 'END' }, deadlineAtMs).catch(() => null);
    }
  }
}

type CandidateReach = { readonly hit: SubmitterHit | null | 'DEADLINE'; readonly coverAppeared: boolean };

/**
 * DEF-422: 候補（`ordinals`。順に）の、届くかの読みと、覆いが押下で現れた部分の中か（見つからなければ `null`）。置き直しても画面の外の物で区切り、その物は
 * 見える面積の確かめ（`outsideViewportIn` と同じ今の部品）を読んでから、続きを次の区切りで読む。守りの 2 回目が違う・読めないなら null（呼ぶ側が今の道で
 * 読み直す）。`onTake` は、読む前の scroll を覚えにかかったときに呼ぶ。
 */
async function readCoverBatchReach(
  page: Page,
  ordinals: readonly number[],
  deadlineAtMs: number,
  keepPosition: boolean,
  appeared: readonly string[] | null,
  onTake: () => void,
): Promise<ReadonlyMap<number, CandidateReach | null> | null> {
  const reads = new Map<number, CandidateReach | null>();
  const selector = interactionCandidateSelectorOf('PUBLIC');
  let rest = ordinals;
  let scroll: CoverBatchScroll = keepPosition ? 'KEEP' : 'FIRST';
  while (rest.length > 0) {
    const request = { selector, ordinals: rest, place: !keepPosition, appeared };
    if (scroll === 'FIRST') {
      onTake();
    }
    const batch = await readCoverBatch(page, { ...request, scroll }, deadlineAtMs);
    if (batch === null) {
      return null;
    }
    // 守り: 描画を待ち（ページの scroll の事象を走らせ）、区切りの始めの scroll に戻して同じ読みをもう 1 回。違えば捨てる。
    if (batch.moved) {
      if (!await awaitSettleFrames(page, deadlineAtMs)) {
        return null;
      }
      const again = await readCoverBatch(page, { ...request, scroll: 'RESTORE' }, deadlineAtMs);
      if (again === null || again.key !== batch.key) {
        return null;
      }
    }
    for (const { ordinal, hit, coverAppeared, outside } of batch.reads) {
      if (!outside) {
        reads.set(ordinal, hit === null ? null : { hit, coverAppeared });
        continue;
      }
      const { outsideId } = batch;
      const unseen = outsideId !== undefined && await outsideViewportIn({ page }, { backendNodeId: outsideId }, deadlineAtMs);
      reads.set(ordinal, { hit: unseen ? { kind: 'UNKNOWN', cause: 'OUTSIDE_VIEWPORT' } : hit, coverAppeared: false });
    }
    const done = new Set(batch.reads.map(({ ordinal }) => ordinal));
    rest = rest.filter((ordinal) => !done.has(ordinal));
    scroll = keepPosition ? 'KEEP' : 'TAKE';
  }
  return reads;
}

/**
 * DEF-374 の I-1・DEF-387: 開いた状態の覆いの読みの、1 件ずつの今の道（候補ごとに解決・hit-test・置き直し・覆いの出どころを往復する）。DEF-422: まとめた読みの
 * 守りが違ったときに使う（置き直しは戻さない。戻すのは呼ぶ側）。
 */
export async function readCoveredCandidatesEach(
  page: Page,
  candidates: readonly UnpressableCandidate[],
  pressed: InteractionCandidate | null,
  deadlineAtMs: number,
  { keepPosition = false, appeared = null, onReached, ledger }: CoveredReadOptions,
): Promise<readonly CoveredCandidate[]> {
  const asked = await askedOrdinalsOf(page, candidates, pressed, deadlineAtMs);
  if (asked === null) {
    return [];
  }
  const reads = new Map<number, CandidateReach | null>();
  for (const ordinal of asked.order) {
    reads.set(ordinal, await readCandidateReach(page, ordinal, deadlineAtMs, keepPosition, appeared, ledger));
  }
  return coveredOf(candidates, asked.ordinals, reads, onReached);
}

/**
 * 頼まれた候補ごとの、開いた page の候補の順番（見つからなければ null）と、読む順番（DEF-421 の R2: 同じ要素は 1 回だけ読む）。押した物の事実が、押した後の
 * 記録と違えば（REV-374 2 回目の M-1。監査の間に閉じたなど）、読めないとして null。
 */
async function askedOrdinalsOf(
  page: Page,
  candidates: readonly UnpressableCandidate[],
  pressed: InteractionCandidate | null,
  deadlineAtMs: number,
): Promise<{ readonly ordinals: readonly (number | null)[]; readonly order: readonly number[] } | null> {
  const found = candidates.length === 0 || pressed === null ? [] : (await discoverInteractionCandidates(page, undefined, deadlineAtMs)).candidates;
  if (pressed === null || !found.some((candidate) => candidate.ordinal === pressed.ordinal && sameInteractionCandidateFacts(candidate, pressed))) {
    return null;
  }
  const ordinals = candidates.map((asked) => {
    const match = matchInteractionCandidate(found, asked.candidate);
    return match.status === 'FOUND' ? match.candidate.ordinal : null;
  });
  return { ordinals, order: [...new Set(ordinals.filter((ordinal): ordinal is number => ordinal !== null))] };
}

/** 読みから、頼まれた理由と同じ理由で押せない候補（頼まれた順。届くと読めた物は `onReached` に渡す）。 */
function coveredOf(
  candidates: readonly UnpressableCandidate[],
  ordinals: readonly (number | null)[],
  reads: ReadonlyMap<number, CandidateReach | null>,
  onReached: CoveredReadOptions['onReached'],
): readonly CoveredCandidate[] {
  const covered: CoveredCandidate[] = [];
  candidates.forEach((asked, index) => {
    const ordinal = ordinals[index];
    const read = ordinal === null || ordinal === undefined ? null : reads.get(ordinal) ?? null;
    if (read === null) {
      return;
    }
    if (read.hit !== null && read.hit !== 'DEADLINE' && read.hit.kind === 'REACHABLE') {
      onReached?.(asked);
    }
    if (unpressableReasonOf(read.hit) === asked.reason) {
      covered.push(read.coverAppeared && asked.reason === 'TARGET_COVERED_BY_OTHER' ? Object.freeze({ ...asked, coverAppeared: true as const }) : asked);
    }
  });
  return covered;
}

/** DEF-421: 開いた状態の覆いの読み方。 */
export interface CoveredReadOptions {
  /** REV-390 の I-1: 真なら置き直さない（押した直後の読み。画面の外の物は、届かないと言わない）。 */
  readonly keepPosition?: boolean | undefined;
  /** DEF-421: 押下で現れた部分（押した要素を除く selector。読めなければ `null`）。渡すと、覆われた物の覆いがこの中にあり動いていないかも読む。 */
  readonly appeared?: readonly string[] | null | undefined;
  /** DEF-421 の R3: 届くと読めた候補を受け取る口。 */
  readonly onReached?: ((asked: UnpressableCandidate) => void) | undefined;
  /** DEF-422: まとめた読みを捨てて、1 件ずつの今の道で読み直したときに呼ぶ口（測りの記録）。 */
  readonly onFallback?: (() => void) | undefined;
  /** B-05: 読む page の Context の Ledger（handle を放せなかったことを記録する）。 */
  readonly ledger: SafetyLedger;
}

/** DEF-421: 覆われていると読めた候補（`coverAppeared` は、覆いが押下で現れた部分の中にあり、動いていないと読めた）。 */
export interface CoveredCandidate extends UnpressableCandidate {
  readonly coverAppeared?: true;
}

/** DEF-421: 開いた page の候補 1 つの、届くかの読みと、覆いが押下で現れた部分の中か（見つからなければ `null`）。 */
async function readCandidateReach(
  page: Page,
  ordinal: number,
  deadlineAtMs: number,
  keepPosition: boolean,
  appeared: readonly string[] | null,
  ledger: SafetyLedger,
): Promise<CandidateReach | null> {
  const resolution = await resolveInteractionCandidateHandle(page, ordinal, undefined, deadlineAtMs);
  if (resolution.status !== 'FOUND') {
    return null;
  }
  try {
    const hit = await reachTargetIn({ page }, resolution.reference, deadlineAtMs, keepPosition);
    const coverAppeared = appeared !== null && unpressableReasonOf(hit) === 'TARGET_COVERED_BY_OTHER'
      && await awaitBrowserWork(() => coverAppearedOnPressOf(page, resolution.reference.backendNodeId, appeared), deadlineAtMs)
        .then((work) => work.status === 'SETTLED' && work.value, () => false);
    return { hit, coverAppeared };
  } finally {
    await releaseHandle(resolution.reference.handle, ledger);
  }
}

/** DEF-408: 前の状態で固定の物に覆われた候補（開いた状態の、同じ識別・事実の候補）と、覆った物の印。 */
export interface CoverSighting {
  readonly candidate: InteractionCandidate;
  readonly mark: CoverMark;
}

/**
 * DEF-408: 開いた状態の page の候補のうち、記録と同じ位置（ページの座標）で、同じ固定の物に今も覆われていると読めたもの（`sameCoverAt`。scroll を記録の位置に
 * 置く）。見つからない・読めない・違うものは入れない。押した物の事実が押した後の記録と違えば、何も入れない（`readCoveredCandidates` と同じ）。
 * B-05: handle を放せなかったことは、読む page の Context の Ledger `ledger` に記録する。
 */
export async function readSameCoverCandidates(
  page: Page,
  sightings: readonly CoverSighting[],
  pressed: InteractionCandidate | null,
  deadlineAtMs: number,
  ledger: SafetyLedger,
): Promise<readonly InteractionCandidate[]> {
  const covered: InteractionCandidate[] = [];
  const found = sightings.length === 0 || pressed === null ? [] : (await discoverInteractionCandidates(page, undefined, deadlineAtMs)).candidates;
  if (pressed === null || !found.some((candidate) => candidate.ordinal === pressed.ordinal && sameInteractionCandidateFacts(candidate, pressed))) {
    return covered;
  }
  for (const { candidate, mark } of sightings) {
    const match = matchInteractionCandidate(found, candidate);
    const resolution = match.status === 'FOUND' ? await resolveInteractionCandidateHandle(page, match.candidate.ordinal, undefined, deadlineAtMs) : null;
    if (resolution?.status === 'FOUND') {
      const work = await awaitBrowserWork(() => sameCoverAt(page, resolution.reference.backendNodeId, mark), deadlineAtMs).catch(() => null);
      await releaseHandle(resolution.reference.handle, ledger);
      if (work?.status === 'SETTLED' && work.value) {
        covered.push(candidate);
      }
    }
  }
  return covered;
}

/** COV-4 の区切り 3: 押し直す押下の 1 つ（候補の ID と、文書の中の候補の順番。DEF-335: 同じ ID の候補が 2 つ以上あれば、その中の順番と数も）。 */
export interface InteractionPressStep extends InteractionCandidateIdentity {
  readonly ordinal: number;
}

/** DEF-335: 候補の、押した並びに残す 1 つ。 */
export const interactionPressStepOf = (candidate: InteractionCandidate): InteractionPressStep =>
  Object.freeze({ candidateId: candidate.candidateId, ordinal: candidate.ordinal, ...identityFieldsOf(candidate) });

/** DEF-335 の I-1: 読み込んだとき（押す前）からあった、開く中身の分からない候補の `aria-controls`（同じ読み込みの中では替わらない）を覚える。 */
const rememberLoadedControls = (loadedControls: Set<string>, candidates: readonly InteractionCandidate[]): void => {
  for (const { ariaControls, controlledContentDigest } of candidates) {
    if (ariaControls !== null && controlledContentDigest === null) {
      loadedControls.add(ariaControls);
    }
  }
};

/**
 * L5: 進みの見張りが終えた理由から、Interaction の理由のコード（見張りが終えていない・Run の時間の上限などは `null`）。判定はここだけ。
 */
export function interactionStageEndReasonOf(signal: AbortSignal | undefined): 'STAGE_UNRESPONSIVE' | 'STAGE_NEVER_QUIET' | null {
  if (signal === undefined || !signal.aborted) {
    return null;
  }
  const reason: unknown = signal.reason;
  return reason === 'STAGE_UNRESPONSIVE' || reason === 'STAGE_NEVER_QUIET' ? reason : null;
}

/** Interaction の Evidence（`InteractionEvidence`）と、その Interaction の Context の Safety Ledger の記録。 */
export interface InteractionAuditResult extends InteractionEvidence {
  readonly safety: SafetyLedgerSnapshot;
  /** DEF-373: 点呼の結果（`rollCall` を渡したときだけ）。 */
  readonly rollCall?: InteractionRollCallResult;
}

/**
 * クリーンアップの期限か回数を使い切っても終端に達しなかった状態。`InteractionOwnerCleanupError` だけが持つ。
 * 理由は、lifecycle の理由のコードと、技術的な詳細（Evidence の lifecycle と同じ形。C18n）。
 */
export interface InteractionNonTerminalLifecycle {
  readonly status: 'NON_TERMINAL';
  readonly reason: InteractionLifecycleReasonCode;
  readonly reasonDetail: string | null;
}

const INTERACTION_OWNER_CLOSE_ATTEMPT_LIMIT = 2;
const INTERACTION_OWNER_CLEANUP_EXHAUSTED_MESSAGE = 'Interaction owner cleanup retry budget exhausted';
/** owner の close が期限を過ぎたときの、Ledger の違反の文言（lifecycle の理由のコードは `OWNER_CLOSE_TIMED_OUT`）。 */
const INTERACTION_OWNER_CLOSE_TIMEOUT_MESSAGE = 'Interaction owner close timed out before terminal Guard state';
/** owner の close が終端に達せずに終わったときの、Ledger の違反の文言（lifecycle の理由のコードは `OWNER_CLOSE_NON_TERMINAL`）。 */
const INTERACTION_OWNER_CLOSE_NON_TERMINAL_MESSAGE = 'Interaction owner close fulfilled without terminal Guard state';
const INTERACTION_OWNER_CLEANUP_DEADLINE_MESSAGE = 'Interaction owner cleanup deadline exceeded';
/** DEF-417: 後片付けの不調（内部の不調。DEF-418 の分け方の表で記録して続ける）の、Ledger の不調の記録の文言。 */
type HeldCleanupAnomalyCode =
  | 'INTERACTION_OWNER_CLOSE_TIMED_OUT'
  | 'INTERACTION_OWNER_CLOSE_NON_TERMINAL'
  | 'INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED'
  | 'INTERACTION_OWNER_CLEANUP_RETRY_EXHAUSTED';
const OWNER_CLEANUP_ANOMALY_MESSAGES: Readonly<Record<HeldCleanupAnomalyCode, string>> = Object.freeze({
  INTERACTION_OWNER_CLOSE_TIMED_OUT: INTERACTION_OWNER_CLOSE_TIMEOUT_MESSAGE,
  INTERACTION_OWNER_CLOSE_NON_TERMINAL: INTERACTION_OWNER_CLOSE_NON_TERMINAL_MESSAGE,
  INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED: INTERACTION_OWNER_CLEANUP_DEADLINE_MESSAGE,
  INTERACTION_OWNER_CLEANUP_RETRY_EXHAUSTED: INTERACTION_OWNER_CLEANUP_EXHAUSTED_MESSAGE,
});
const INTERACTION_OWNER_CLOSED_LATE_MESSAGE = 'Interaction owner closed after a cleanup trouble';

/**
 * DEF-417・B-03: その確かめの Context で、Guard が方針で通した読み取りでない送信の数（Ledger の通した要求・WebSocket の接続・押した後の frame と、Guard の凍結の段で
 * 通した token の更新）。後片付けの最初の不調の後に増えた数を、不調の記録に残す（方針の内の通過なので、違反にしない）。
 */
function passedNonReadSendsOf(session: InteractionAuditSession): number {
  const { passedAuditSendRequests, passedAuditSendWebSockets } = session.ledger.snapshot();
  return (passedAuditSendRequests?.count ?? 0)
    + (passedAuditSendWebSockets?.count ?? 0)
    + (passedAuditSendWebSockets?.framesAfterDialogPress ?? 0)
    + (pageLoadFactsOf(session.page)?.frozenTokenRefreshRequests ?? 0);
}

/** 凍結を待つ処理が期限（`freezeActivationTimeoutMs`）の中で終わらなかったときの、失敗のメッセージ（DEF-008）。 */
const INTERACTION_FREEZE_DEADLINE_MESSAGE = 'Interaction freeze activation did not finish before its deadline';

/**
 * NOT_VERIFIABLE の理由のコードと、区分（`InteractionNotVerifiableKind`）の対応表（Task 14〜17 の設計書 5.4.1、I15a。
 * Task 19 の前の整理の設計書 5.1）。コードの一覧は `src/core/evidence-types.ts` の `INTERACTION_NOT_VERIFIABLE_REASON_CODES`。
 * NOT_VERIFIABLE の結果は、この表のコードを受け取る `notVerifiable` だけが作るので、区分はコードと1対1に決まる。
 * 型（`satisfies`）で、すべてのコードに区分があり、ほかのコードがないことを保証する。
 * - `OBSERVED_NO_CHANGE`: 確かめる手順を最後まで行い、変化が見えなかったか、サイトの振る舞いのために確かめられないと結論した。
 * - `CHECK_NOT_COMPLETED`: 確かめる手順を終えられなかった（期限切れ、下準備の失敗、作業量や探索の上限、比べられない、対象を特定できない）。
 *   判断に迷う理由も、完了の偽りを避けるために、こちらに寄せる。
 */
export const INTERACTION_NOT_VERIFIABLE_REASONS = Object.freeze({
  // 隔離した session（Context と page）の作成の期限切れ（DEF-008。Task 18 の前の整理の設計書 4.4）。session がないので、読み込みも
  // 操作もしていない。遅れて届いた session は、待たずに閉じる。
  SESSION_OPEN_DEADLINE: 'CHECK_NOT_COMPLETED',

  // 読み込みと初期描画の期限（`navigationTimeoutMs` と全体の期限の早い方）の期限切れ（R6 の I-2）。Interaction の期限切れの理由と
  // 区別できるように、読み込みのどの段階かを示す。
  INITIAL_LOAD_BEFORE_LOAD: 'CHECK_NOT_COMPLETED',
  INITIAL_LOAD_DURING_LOAD: 'CHECK_NOT_COMPLETED',
  INITIAL_LOAD_AFTER_LOAD: 'CHECK_NOT_COMPLETED',
  INITIAL_LOAD_BEFORE_RENDER: 'CHECK_NOT_COMPLETED',

  // 凍結の前の下準備（SPEC-5: スクロール・hover・描画 2 回・観測 1 回。focus と安定の窓はやめた）。
  /** 下準備（スクロール・hover・描画の待ち・観測）を、期限までに終えられなかった。 */
  SCROLL_PREPARATION_DEADLINE: 'CHECK_NOT_COMPLETED',
  /** 下準備のスクロールか hover の失敗。詳細は、整えたエラーの文言。文言から詳細に使える部分が残らなければ、詳細は null。 */
  SCROLL_PREPARATION_FAILED: 'CHECK_NOT_COMPLETED',

  // 凍結の後の、探し直し・handle の解決・受け入れの判定・click。
  CANDIDATE_IDENTITY_NOT_REDISCOVERED: 'CHECK_NOT_COMPLETED',
  CANDIDATE_IDENTITY_AMBIGUOUS: 'CHECK_NOT_COMPLETED',
  TARGET_HANDLE_NOT_RESOLVED: 'CHECK_NOT_COMPLETED',
  TARGET_DISCONNECTED_BEFORE_ADMISSION: 'CHECK_NOT_COMPLETED',
  TARGET_CHANGED_DURING_EXACT_NODE_RESOLUTION: 'CHECK_NOT_COMPLETED',
  /** 下準備をしなかった（凍結の前に対象を一意に特定できなかったなど）対象が、凍結の後に受け入れられた。click しない。 */
  TARGET_NOT_SCROLL_PREPARED: 'CHECK_NOT_COMPLETED',
  /** 凍結の後、click を始める前に、期限が切れた（探し直し・handle の解決・押す前の観測のどこでも）。 */
  DEADLINE_BEFORE_EXACT_NODE_CLICK: 'CHECK_NOT_COMPLETED',
  /** DEF-294: 押す前の hit-test で、対象がほかの表示（暗転・全面の層など）に覆われていた。押さない（サイトの表示の結果として扱う）。 */
  TARGET_COVERED_BY_OTHER: 'OBSERVED_NO_CHANGE',
  /** DEF-387: 押す前に、どこに置き直しても対象の見える面積がないと読めた。押さない（サイトの表示の結果として扱う）。 */
  TARGET_OUTSIDE_VIEWPORT: 'OBSERVED_NO_CHANGE',
  /**
   * click が期限切れになった。詳細は、整えた click のエラーの文言（残らなければ null）。click のほかの失敗は、
   * EXECUTION_FAILED の `CLICK_FAILED` で、コードで見分けられる。
   */
  CLICK_TIMED_OUT: 'CHECK_NOT_COMPLETED',

  // click の後の観測（SPEC-5: 落ち着きを待ってから 1 回だけ観測する）。
  /** click の後の 1 回の観測を、期限までに終えられなかった（落ち着きの待ちが期限まで続いた場合を含む）。 */
  DEADLINE_DURING_POST_CONDITION_OBSERVATION: 'CHECK_NOT_COMPLETED',
  /**
   * click の後の観測を終え、根拠となる変化が見えなかった。位置と大きさ（`boundingBox`）だけの変化も、ここに寄せる（SPEC-5。前の版の
   * `GEOMETRY_ONLY_*` は読むだけ）。
   */
  NO_OBSERVABLE_CHANGE: 'OBSERVED_NO_CHANGE',
  /**
   * click の後に、保持した対象が切断され、同じ要素と確かめられなくなった。詳細は、切断の後の identityStatus の値。
   * click と観測を終えたうえで、サイトの振る舞い（対象の置き換えや削除）のために確かめられないと結論した場合である。
   */
  RETAINED_IDENTITY_LOST: 'OBSERVED_NO_CHANGE',
  // L5: 利用者が期限を指定していない操作を、L0 の進みの見張りが終えた（確かめる手順を終えられなかった）。
  STAGE_UNRESPONSIVE: 'CHECK_NOT_COMPLETED',
  STAGE_NEVER_QUIET: 'CHECK_NOT_COMPLETED',
  // COV-4 の区切り 3: 入れ子の開いた状態まで押し直す並びを再現できなかった（確かめる手順を終えられなかった）。
  TRAIL_NOT_REPRODUCED: 'CHECK_NOT_COMPLETED',
} as const satisfies Readonly<Record<InteractionNotVerifiableReasonCode, InteractionNotVerifiableKind>>);

/** 下準備の hover の後、凍結の前に待つ描画の回数。 */
const SCROLL_PREPARATION_SETTLE_FRAMES = 2;

const UNINSPECTABLE_INTERACTION_ERROR_MESSAGE = 'Interaction error could not be safely normalized';
/** owner の close の拒否のエラーの文言から、不要な部分を除いた結果が空になった場合の、Ledger の違反の文言。 */
const OWNER_CLOSE_FAILURE_FALLBACK_MESSAGE = 'Interaction owner close failed';
/** handle の破棄の失敗のエラーの文言から、不要な部分を除いた結果が空になった場合の、Ledger の違反の文言。 */
const HANDLE_DISPOSE_FAILURE_FALLBACK_MESSAGE = 'Interaction handle dispose failed';
/**
 * 端末の色付けなどに使うエスケープシーケンス。左から順に、次のものに一致する（R5 の N-6）。
 * - 本体を持つ制御文字列（DCS・SOS・OSC・PM・APC）。7ビットの導入（`ESC P` など）と C1 の導入（0x90 など）の両方。
 *   本体は BEL か ST（`ESC \` または C1 の 0x9C）まで。終端がなければ、文言の終わりまでを本体とみなす。
 * - CSI（`ESC [` または C1 の 0x9B）。終端の文字（final byte）のない断片も含む。
 * - 2文字のエスケープシーケンス。
 */
const ANSI_ESCAPE_SEQUENCE_PATTERN =
  /(?:\u001b[PX\]^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|\u001b[@-Z\\-_]/gu;
/** エスケープシーケンスを除いた後に残る、C0・C1 の制御文字（Cc）の置き換え。判定は `src/core/text.ts` の `replaceControlCharacters`（CCX-3）。 */
const CONTROL_CHARACTER_REPLACEMENT = ' ';
/** Playwright がエラーの文言の後ろに付ける、操作の記録（`Call log:` の行から後ろ）。 */
const PLAYWRIGHT_CALL_LOG_PATTERN = /(?:^|\n)[ \t]*Call log:/u;

export interface InteractionCleanupFailure {
  readonly kind: 'DEADLINE_EXCEEDED' | 'ATTEMPT_BUDGET_EXHAUSTED';
  readonly attemptsStarted: number;
  readonly deadlineAtMs: number;
  readonly deadlineReached: boolean;
  readonly anomaly: 'TIMED_OUT' | 'REJECTED' | 'FULFILLED_NON_TERMINAL';
  readonly lastCloseRejected: boolean;
  readonly lastCloseError: unknown;
}

/**
 * B-04: 閉じきれずに手放した session を、後で閉じ直す口（`InteractionOwnerCleanupError.abandoned`）。閉じ直すたびと、決着していなかった close が決着した
 * ときに、後片付けの最初の不調の後に方針で許した読み取りでない送信が通った数を、その時点で数え直して不調の記録に残す（B-03。違反にしない）。方針の外の通過は、
 * Guard が生きている Ledger に違反として記録し、その違反で Run が止まる。
 */
export interface AbandonedInteractionSession {
  /** 閉じ終えたか（Guard が終端に達した）。 */
  isClosed(): boolean;
  /**
   * 閉じ直して、`deadlineAtMs` まで待つ。決着していない close があれば、呼び直さずにそれを待つ（DEF-423）。閉じ終えていれば何もしない。投げない。
   */
  retryClose(deadlineAtMs: number): Promise<void>;
}

/** クリーンアップに許された時間を使い切った後、まだ生存しているセッションの所有権を引き継ぐ。 */
export class InteractionOwnerCleanupError extends Error {
  readonly session: InteractionAuditSession;
  /** B-04: 引き継いだ session を後で閉じ直す口。 */
  readonly abandoned: AbandonedInteractionSession;
  readonly candidateId: string;
  readonly work: InteractionWorkOutcome;
  readonly lifecycle: InteractionNonTerminalLifecycle;
  readonly safety: SafetyLedgerSnapshot;
  readonly lastCloseRejected: boolean;
  readonly lastCloseError: unknown;
  readonly cleanup: InteractionCleanupFailure;

  constructor(input: {
    readonly session: InteractionAuditSession;
    readonly candidateId: string;
    readonly work: InteractionWorkOutcome;
    readonly lifecycle: InteractionNonTerminalLifecycle;
    readonly safety: SafetyLedgerSnapshot;
    readonly lastCloseRejected: boolean;
    readonly lastCloseError: unknown;
    readonly cleanup: InteractionCleanupFailure;
    readonly abandoned: AbandonedInteractionSession;
  }) {
    super(INTERACTION_OWNER_CLEANUP_EXHAUSTED_MESSAGE);
    this.name = 'InteractionOwnerCleanupError';
    this.session = input.session;
    this.abandoned = input.abandoned;
    this.candidateId = input.candidateId;
    this.work = input.work;
    this.lifecycle = input.lifecycle;
    this.safety = input.safety;
    this.lastCloseRejected = input.lastCloseRejected;
    this.lastCloseError = input.lastCloseError;
    this.cleanup = input.cleanup;
    Object.freeze(this);
  }
}

/** エラーの文言を、切り詰めずに取り出す（LZ-2: 理由の詳細と Ledger の文言の長さの上限（前は 512）は置かない）。 */
function fullErrorMessage(error: unknown): string {
  return safeErrorMessage(error, UNINSPECTABLE_INTERACTION_ERROR_MESSAGE);
}

function emptyEvidence(
  before: InteractionCandidate | null = null,
  identityStatus: 'MISSING' | 'AMBIGUOUS' | 'UNESTABLISHED' = 'UNESTABLISHED',
): InteractionChangeEvidence {
  return Object.freeze({
    before,
    after: null,
    identityStatus,
    changedFields: Object.freeze([]),
    changedAttributes: Object.freeze([]),
    changedAttributesTruncated: false,
    detailsOpenBefore: null,
    detailsOpenAfter: null,
  });
}

function matchedPreInteractionEvidence(before: InteractionCandidate): InteractionChangeEvidence {
  return Object.freeze({
    before,
    after: null,
    identityStatus: 'MATCHED',
    changedFields: Object.freeze([]),
    changedAttributes: Object.freeze([]),
    changedAttributesTruncated: false,
    detailsOpenBefore: null,
    detailsOpenAfter: null,
  });
}

/**
 * 作業の結果（Evidence の `work`）と、NOT_VERIFIABLE の区分（I15a）。区分は Evidence の最上位に置き、`work` には持たせない。
 * 作るのは `outcome` と `notVerifiable` だけである。
 */
interface ClassifiedWorkOutcome {
  readonly work: InteractionWorkOutcome;
  readonly notVerifiableKind: InteractionNotVerifiableKind | null;
}

/** NOT_VERIFIABLE の状態。この状態の結果は `notVerifiable` だけが作る（区分を理由の対応表から決めるため）。 */
const NOT_VERIFIABLE_STATUS = 'NOT_VERIFIABLE' satisfies InteractionStatus;

/**
 * NOT_VERIFIABLE 以外の作業の結果。区分は null。理由は、status に合うコード（`INTERACTION_REASON_CODES_BY_STATUS`）だけを
 * 型で受け取る（Task 19 の前の整理の設計書 5.1.2）。詳細がなければ `reasonDetail` は null。
 */
function outcome<S extends Exclude<InteractionStatus, typeof NOT_VERIFIABLE_STATUS>>(
  status: S,
  reason: InteractionReasonCodeFor<S>,
  reasonDetail: string | null,
  evidence: InteractionChangeEvidence,
): ClassifiedWorkOutcome {
  return Object.freeze({
    work: Object.freeze({ status, reason, reasonDetail, evidence }),
    notVerifiableKind: null,
  });
}

/**
 * NOT_VERIFIABLE の作業の結果。区分は、理由のコードから対応表（`INTERACTION_NOT_VERIFIABLE_REASONS`）で決める。
 * 技術的な詳細（completeness の値、identityStatus の値、整えたエラーの文言）は `reasonDetail` に渡す。詳細がなければ null。
 */
function notVerifiable(
  code: InteractionNotVerifiableReasonCode,
  evidence: InteractionChangeEvidence,
  reasonDetail: string | null = null,
): ClassifiedWorkOutcome {
  return Object.freeze({
    work: Object.freeze({
      status: NOT_VERIFIABLE_STATUS,
      reason: code,
      reasonDetail,
      evidence,
    }),
    notVerifiableKind: INTERACTION_NOT_VERIFIABLE_REASONS[code],
  });
}

/** 終端（`CLOSED`）に達した lifecycle。理由がなければ、理由も詳細も null。 */
function closedLifecycle(
  reason: InteractionLifecycleReasonCode | null,
  reasonDetail: string | null = null,
): InteractionClosedLifecycle {
  return Object.freeze({
    status: 'CLOSED',
    reason,
    reasonDetail: reason === null ? null : reasonDetail,
  });
}

function nonTerminalLifecycle(
  reason: InteractionLifecycleReasonCode,
  reasonDetail: string | null,
): InteractionNonTerminalLifecycle {
  return Object.freeze({
    status: 'NON_TERMINAL',
    reason,
    reasonDetail,
  });
}

/**
 * Interaction の失敗の詳細を、エラーの文言から作る。click・下準備・作業の失敗と、owner の close の失敗の詳細（`reasonDetail`）と、
 * Ledger に記録する文言（`interactionFailureMessage`）は、すべてこの関数で整形する。
 * エスケープシーケンス（制御文字列の本体を含む）と、Playwright の `Call log:` から後ろと、双方向の制御文字と、孤立したサロゲートを除き、
 * 残った制御文字と連続する空白を1つの空白にする。何も残らなかった場合は null を返す。
 * LZ-2: 切り詰めない（前は `MAX_INTERACTION_REASON_LENGTH` 512 まで）。
 */
function interactionFailureDetail(error: unknown): string | null {
  const withoutAnsi = fullErrorMessage(error).replace(ANSI_ESCAPE_SEQUENCE_PATTERN, '');
  const callLogAt = withoutAnsi.search(PLAYWRIGHT_CALL_LOG_PATTERN);
  const summary = callLogAt === -1 ? withoutAnsi : withoutAnsi.slice(0, callLogAt);
  const cleaned = normalizeWhitespace(
    // 双方向の制御文字（ALM・LRM・RLM、埋め込み・上書き、分離）と、孤立したサロゲートを除く（R6 の M-3）。残った Cc は空白にする。
    replaceControlCharacters(removeLoneSurrogates(removeBidiControls(summary)), CONTROL_CHARACTER_REPLACEMENT),
  );
  return cleaned === '' ? null : cleaned;
}

/** Ledger に記録する失敗の文言。整えたエラーの文言で、何も残らなかった場合は `fallbackMessage`。 */
function interactionFailureMessage(error: unknown, fallbackMessage: string): string {
  return interactionFailureDetail(error) ?? fallbackMessage;
}

/**
 * click の失敗の結果。期限切れ（Playwright の TimeoutError）は NOT_VERIFIABLE の `CLICK_TIMED_OUT`、ほかの失敗は
 * EXECUTION_FAILED の `CLICK_FAILED`。どちらも、詳細は整えた click のエラーの文言（残らなければ null）。
 */
function clickFailureOutcome(
  clickError: unknown,
  evidence: InteractionChangeEvidence,
): ClassifiedWorkOutcome {
  const reasonDetail = interactionFailureDetail(clickError);
  return isPlaywrightTimeoutError(clickError)
    ? notVerifiable('CLICK_TIMED_OUT', evidence, reasonDetail)
    : outcome('EXECUTION_FAILED', 'CLICK_FAILED', reasonDetail, evidence);
}

/**
 * freeze の後に、押下の効き目そのもの（main frame の移動・ポップアップ・ダウンロード・外部スキームへの移動）を遮断したか。Passive フェーズ（読み込み中）の
 * ダウンロード（`PASSIVE_DOWNLOAD`）と外部スキームへの移動の試み（`phase: 'PASSIVE'`。C18a）は、Ledger に記録されていれば足り、
 * Interaction の結果を BLOCKED にしない。
 * DEF-318（設計書 `2026-11-26-beaksight-def-318-interaction-freeze-reads-design.md` 2 章の 3）: 凍結で止めた要求（`blockedInteractionRequests`。読み取りも、読み取りで
 * ない要求も）と WebSocket（`blockedInteractionWebSockets`）は数えない。止めること自体と Ledger の記録は今のまま（押した後に止めた送信として数える）で、結果は観察
 * できた変化で決める（押下と関係のないサイトの定期の送信で、ボタンを BLOCKED にしない）。
 */
export function interactionFreezeEventRecorded(snapshot: SafetyLedgerSnapshot): boolean {
  return snapshot.blockedInteractionNavigations.length > 0
    || snapshot.blockedPopups.length > 0
    || snapshot.blockedDownloads.some(({ reason }) => reason === 'INTERACTION_FROZEN')
    || snapshot.externalSchemeNavigations.some(({ phase }) => phase === 'INTERACTION')
    // SAFE-2 の 4 の後: 凍結の後の `window.open` の外部スキームは、frame の判定の失敗にだけ残るので、凍結の後のその記録も作用として見る。
    || (snapshot.frameClassificationFailures?.events.some(({ phase }) => phase === 'INTERACTION') ?? false);
}

const hasFreezeEvent = interactionFreezeEventRecorded;

/**
 * 終端（`CLOSED`）に達した後の最終結果を決める。非終端の場合は結果を返さないので、ここには来ない。
 * Q12（B-02）: 後片付けで違反を記録したとき（`cleanupViolation`）だけ `OWNER_CLOSE_SAFETY_FAILURE` にする。違反は、close の失敗（いつも）と、
 * 最初の不調（期限切れ・閉じ終わったのに閉じた状態にならない）の後に Guard が違反を記録したこと（方針の外の通過。方針で通した送信は数えない。B-03）。違反にしない不調（遅れて閉じた close など。Ledger の `ownerCleanupAnomalies`）は結果を変えない（閉じ方の理由は lifecycle に残る）。
 * NOT_VERIFIABLE の区分は、最終の状態が作業の状態のまま NOT_VERIFIABLE の場合だけ持つ（BLOCKED_BY_SAFETY にした場合は null）。
 * BLOCKED_BY_SAFETY にした場合の理由の詳細は null（作業の理由と詳細は `work` に残る）。
 */
function finalizeInteractionOutcome(
  classified: ClassifiedWorkOutcome,
  cleanupViolation: boolean,
  safety: SafetyLedgerSnapshot,
): Pick<InteractionEvidence, 'status' | 'reason' | 'reasonDetail' | 'notVerifiableKind'> {
  if (hasFreezeEvent(safety)) {
    return Object.freeze({
      status: 'BLOCKED_BY_SAFETY',
      reason: 'SAFETY_FREEZE_BLOCKED',
      reasonDetail: null,
      notVerifiableKind: null,
    });
  }
  if (cleanupViolation) {
    return Object.freeze({
      status: 'BLOCKED_BY_SAFETY',
      reason: 'OWNER_CLOSE_SAFETY_FAILURE',
      reasonDetail: null,
      notVerifiableKind: null,
    });
  }
  return Object.freeze({
    status: classified.work.status,
    reason: classified.work.reason,
    reasonDetail: classified.work.reasonDetail,
    notVerifiableKind: classified.notVerifiableKind,
  });
}

function positiveFiniteInteger(value: number, name: string): void {
  if (!isPositiveSafeInteger(value)) {
    throw new Error(`${name} must be a positive finite integer`);
  }
}

function immutableViewport(viewport: Viewport): Viewport {
  positiveFiniteInteger(viewport.width, 'Interaction viewport width');
  positiveFiniteInteger(viewport.height, 'Interaction viewport height');
  return Object.freeze({ width: viewport.width, height: viewport.height });
}

async function awaitInitialRender(page: Page, deadlineAtMs: number): Promise<boolean> {
  const remainingMs = deadlineAtMs - SYSTEM_CLOCK.now();
  if (remainingMs <= 0) {
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const observed = await Promise.race([
      page.evaluate(() => new Promise<true>((resolveFrame) => {
        requestAnimationFrame(() => resolveFrame(true));
      })),
      new Promise<false>((resolveDeadline) => {
        timer = setTimeout(() => resolveDeadline(false), remainingMs);
      }),
    ]);
    return observed && SYSTEM_CLOCK.now() < deadlineAtMs;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** 描画を `SCROLL_PREPARATION_SETTLE_FRAMES` 回待つ（期限までに待てなければ偽）。 */
async function awaitSettleFrames(page: Page, deadlineAtMs: number): Promise<boolean> {
  for (let frame = 0; frame < SCROLL_PREPARATION_SETTLE_FRAMES; frame += 1) {
    if (!await awaitInitialRender(page, deadlineAtMs)) {
      return false;
    }
  }
  return true;
}

type CloseSettlement =
  | { readonly status: 'FULFILLED' }
  | { readonly status: 'REJECTED'; readonly error: unknown };

type BoundedCloseSettlement = CloseSettlement | { readonly status: 'TIMED_OUT' };

/**
 * B-04: 手放した session の後で閉じ直す口（`AbandonedInteractionSession`）。`pending` は、手放した時点で決着していない close。close が決着するたびと、
 * 閉じ直すたびに `recheck`（B-03 の方針で許した送信の数え直し）を呼ぶ。
 */
function abandonedSessionOf(
  session: InteractionAuditSession,
  pending: Promise<CloseSettlement> | null,
  recheck: () => void,
): AbandonedInteractionSession {
  let closing: Promise<CloseSettlement> | null = null;
  const follow = (settlement: Promise<CloseSettlement>): Promise<CloseSettlement> => {
    closing = settlement;
    void settlement.then(() => {
      if (closing === settlement) closing = null;
      recheck();
    });
    return settlement;
  };
  if (pending !== null) follow(pending);
  return Object.freeze({
    isClosed: (): boolean => session.isClosed(),
    retryClose: async (deadlineAtMs: number): Promise<void> => {
      recheck();
      if (session.isClosed()) return;
      await observeCloseUntil(closing ?? follow(containedCloseSettlement(session)), deadlineAtMs);
    },
  });
}

function containedCloseSettlement(session: InteractionAuditSession): Promise<CloseSettlement> {
  return settlementOf(Promise.resolve().then(() => session.close()));
}

/** 閉じる処理の約束の結果（例外を投げない）。DEF-294: 見張りが始めた閉じる処理の結果も、同じ形で見る。 */
function settlementOf(close: Promise<void>): Promise<CloseSettlement> {
  return close
    .then(
      (): CloseSettlement => Object.freeze({ status: 'FULFILLED' }),
      (error: unknown): CloseSettlement => Object.freeze({ status: 'REJECTED', error }),
    );
}

async function observeCloseUntil(
  settlement: Promise<CloseSettlement>,
  deadlineAtMs: number,
): Promise<BoundedCloseSettlement> {
  const remainingMs = Math.max(0, deadlineAtMs - SYSTEM_CLOCK.now());
  if (remainingMs === 0) return Object.freeze({ status: 'TIMED_OUT' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      settlement,
      new Promise<BoundedCloseSettlement>((resolve) => {
        timer = setTimeout(() => resolve(Object.freeze({ status: 'TIMED_OUT' })), remainingMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type BoundedBrowserWork<T> =
  | { readonly status: 'SETTLED'; readonly value: T }
  | { readonly status: 'PENDING_AT_DEADLINE' };

const PENDING_AT_DEADLINE: BoundedBrowserWork<never> = Object.freeze({ status: 'PENDING_AT_DEADLINE' });

/**
 * 作業フェーズのブラウザ内評価（discovery・handle の解決・保持した handle の検査）を始め、`deadlineAtMs` までの期限付きで待つ
 * （設計書 2026-09-23 4.3）。期限の待機を用意してから `start` を呼ぶので、待機は評価の開始から有効になる。
 *
 * - 呼び出した時点で期限を過ぎていれば、`start` を呼ばずに（ブラウザ内の評価を始めずに）`PENDING_AT_DEADLINE` を返す。
 * - 期限のタイマーより先に決着すれば、その値を返す（期限を過ぎてから決着を確かめた場合も、値を所有するために返す。
 *   期限切れの判定は、呼び出し側の既存の検査が行う）。拒否は、そのまま投げる。
 * - 期限までに決着しなければ `PENDING_AT_DEADLINE` を返す。放置した評価が後で拒否しても unhandledRejection にならない。
 *   後で値が届いた場合は `releaseLateValue` で解放する（handle の破棄、session を閉じる処理など）。後で拒否された場合は、
 *   その理由を `releaseLateFailure` に渡す（既定は捨てる）。どちらの例外も封じ込める。
 */
async function awaitBrowserWork<T>(
  start: () => Promise<T>,
  deadlineAtMs: number,
  releaseLateValue: (value: T) => Promise<void> | void = () => undefined,
  releaseLateFailure: (reason: unknown) => Promise<void> | void = () => undefined,
): Promise<BoundedBrowserWork<T>> {
  if (!Number.isFinite(deadlineAtMs) || SYSTEM_CLOCK.now() >= deadlineAtMs) {
    return PENDING_AT_DEADLINE;
  }
  let settled: { readonly value: T } | undefined;
  let resolveOperation!: (value: T | PromiseLike<T>) => void;
  let rejectOperation!: (reason: unknown) => void;
  const operation = new Promise<T>((resolve, reject) => {
    resolveOperation = resolve;
    rejectOperation = reject;
  });
  const observed = operation.then((value) => {
    settled = { value };
    return value;
  });
  const boundedWait = awaitBeforeDeadline(observed, deadlineAtMs);
  try {
    resolveOperation(start());
  } catch (error) {
    rejectOperation(error);
  }
  const bounded = await boundedWait;
  if (bounded.status === 'FULFILLED') {
    return Object.freeze({ status: 'SETTLED' as const, value: bounded.value });
  }
  if (bounded.status === 'REJECTED') {
    throw bounded.reason;
  }
  if (settled !== undefined) {
    return Object.freeze({ status: 'SETTLED' as const, value: settled.value });
  }
  observed
    .then(releaseLateValue, releaseLateFailure)
    .catch(() => undefined);
  return PENDING_AT_DEADLINE;
}

/** B-05: handle を放せなかったことを、内部の不調 `INTERACTION_HANDLE_DISPOSE_FAILED` として記録する（DEF-418 の分け方の表。点検の Run を止めない）。 */
function recordHandleDisposeFailure(ledger: SafetyLedger, error: unknown): void {
  ledger.recordInvariantViolation({
    code: 'INTERACTION_HANDLE_DISPOSE_FAILED',
    message: interactionFailureMessage(error, HANDLE_DISPOSE_FAILURE_FALLBACK_MESSAGE),
  });
}

/** B-05: 要素の handle を放す部品（放す所はどこもこれを使う）。放せなければ、その page の Context の `ledger` に記録する。投げない。 */
async function releaseHandle(handle: { dispose(): Promise<void> }, ledger: SafetyLedger): Promise<void> {
  try {
    await handle.dispose();
  } catch (error) {
    recordHandleDisposeFailure(ledger, error);
  }
}

/** 期限の後に届いた handle の解決結果を破棄する。破棄の失敗は、期限内に破棄した場合と同じく Ledger に記録する。 */
function disposeLateResolvedHandle(
  session: InteractionAuditSession,
): (resolution: InteractionHandleResolution) => Promise<void> {
  return async (resolution) => {
    if (resolution.status === 'FOUND') await releaseHandle(resolution.reference.handle, session.ledger);
  };
}

/**
 * 保持した handle を破棄し、`deadlineAtMs` までの期限付きで待つ。期限の前に破棄が失敗すれば Ledger に記録する。
 * 期限までに決着しなければ待たずに進み、後で失敗した場合は、期限の後に届いた handle の破棄（`disposeLateResolvedHandle`）と
 * 同じく Ledger に記録する。期限を過ぎていても、破棄そのものは必ず始める。
 */
async function disposeRetainedHandleUntil(
  session: InteractionAuditSession,
  handle: { dispose(): Promise<void> },
  deadlineAtMs: number,
): Promise<void> {
  // 期限の後に失敗しても、同じ部品が記録する（B-05: 内部の不調なので、記録が page.json の後になっても Run は止まらない。run.json の集計には入る）。
  await awaitBeforeDeadline(releaseHandle(handle, session.ledger), deadlineAtMs);
}

/**
 * 凍結（`activateInteractionFreeze`）を始め、`timeoutMs` の間だけ待つ（DEF-008。Task 18 の前の整理の設計書 4.4）。
 * - 凍結の失敗は、そのまま投げる（今の扱い。`auditInteraction` が EXECUTION_FAILED にする）。
 * - 期限の中で終わらなければ、待つのをやめて、`INTERACTION_FREEZE_DEADLINE_MESSAGE` の Error を投げる（凍結の失敗と同じ扱いになる）。
 *   凍結が終わらないのは、凍結の失敗の後の無効化（Guard の `failClosed`。Context を閉じる処理）が終わらない場合である。
 *   違反の記録は凍結の処理が行うので、ここでは加えない。Guard の状態も変えない（無効化が終わらない間も、Guard はリクエストを止め続ける）。
 * - 期限を過ぎた後に遅れて返る結果と例外は、封じ込める（`awaitBeforeDeadline`）。
 */
async function activateFreezeBeforeDeadline(session: InteractionAuditSession, timeoutMs: number): Promise<void> {
  const activation = await awaitBeforeDeadline(
    (async (): Promise<void> => session.activateInteractionFreeze())(),
    SYSTEM_CLOCK.now() + timeoutMs,
  );
  if (activation.status === 'REJECTED') {
    throw activation.reason;
  }
  if (activation.status === 'DEADLINE_EXCEEDED') {
    throw new Error(INTERACTION_FREEZE_DEADLINE_MESSAGE);
  }
}

/** 期限を過ぎた後に届いた session を、待たずに閉じる（DEF-008）。閉じる処理の結果と例外は捨てる（設計書 4.2 と同じ扱い）。 */
async function closeLateSession(session: InteractionAuditSession): Promise<void> {
  await containedCloseSettlement(session);
}

/**
 * session の作成が期限を過ぎた場合の結果（DEF-008。Task 18 の前の整理の設計書 4.4）。NOT_VERIFIABLE（CHECK_NOT_COMPLETED）とする。
 * session を持たないので、読み込みも操作もしていない。Safety の記録は、この audit が観測した事象がないので、空の Ledger の snapshot とする。
 * 遅れて届いた session は、`closeLateSession` が閉じる。lifecycle の理由は `SESSION_NOT_OPENED`（閉じる session がない）。
 */
function sessionOpenDeadlineResult(candidate: InteractionCandidate): InteractionAuditResult {
  const classified = notVerifiable('SESSION_OPEN_DEADLINE', emptyEvidence(candidate));
  const safety = new SafetyLedger().snapshot();
  const finalOutcome = finalizeInteractionOutcome(classified, false, safety);
  return Object.freeze({
    candidateId: candidate.candidateId,
    ...identityFieldsOf(candidate),
    status: finalOutcome.status,
    reason: finalOutcome.reason,
    reasonDetail: finalOutcome.reasonDetail,
    evidence: classified.work.evidence,
    work: classified.work,
    lifecycle: closedLifecycle('SESSION_NOT_OPENED'),
    notVerifiableKind: finalOutcome.notVerifiableKind,
    safety,
  });
}

/**
 * 安全の判定（`classifyInteractionCandidate`）で拒んだ候補の結果（`REJECTED_UNSAFE`）。除外の事実を Ledger の記録先（`interactionRejectionLedgerRecord`）に
 * 残す。読み込み直した後の判定と、DEF-314 の読み込み直しの前の判定（`passiveRejectedInteractionResult`）の共通の部品。
 */
function rejectedOutcome(ledger: SafetyLedger, candidate: InteractionCandidate, reason: InteractionRejectionReason): ClassifiedWorkOutcome {
  const ledgerRecord = interactionRejectionLedgerRecord(reason);
  // `isBlockedExternalActionReason` は、記録先の判断（`interactionRejectionLedgerRecord`）と一致する（テストで確かめる）。
  // ここでは、理由を記録の閉じた型（CC-014）に絞り込むためだけに使う。
  if (ledgerRecord === 'BLOCKED_EXTERNAL_ACTION' && isBlockedExternalActionReason(reason)) {
    ledger.recordBlockedExternalAction({ candidateId: candidate.candidateId, url: candidate.href, reason });
  } else if (ledgerRecord === 'EXCLUDED_CANDIDATE') {
    ledger.recordExcludedInteractionCandidate({ candidateId: candidate.candidateId, reason });
  }
  return outcome('REJECTED_UNSAFE', reason, null, matchedPreInteractionEvidence(candidate));
}

/**
 * DEF-314（ユーザーの判断 2026-11-26）: Passive の候補の記録だけで「押さない」が決まる理由。読み込み直しても、同じ判定（`classifyInteractionCandidate`）で
 * 押さないと決まる候補を、隔離した Context で読み込み直す前に決める（押す物は増やさない）。
 * - `NOT_VISIBLE`・`SUBMISSION_CONTROL`・`DESTRUCTIVE_ACTION_SKIPPED`: ユーザーの判断（2026-11-26）。
 * - `RESET_CONTROL`・`FORM_ASSOCIATED`・`DOWNLOAD`・`EXTERNAL_ACTION`・`NAVIGATION_HREF`（設計者の判断 2026-11-26）: 判定に使う属性（`type`・`formAssociated`・
 *   `download`・`hrefKind`・`href`）と、判定の順でその前にある属性が、どれも候補の ID（`discover-candidates.ts` の `identityFor`）に入る。読み込み直した後に
 *   同じ ID で見つかる候補は同じ理由で拒まれ、見つからなければ押さない（`CANDIDATE_IDENTITY_*`）ので、押すことはない。
 * - 足さない理由: `DISABLED`・`AI_ACTION_SKIPPED` は候補の ID に入らない事実（無効の状態・周りの枠やアイコン）で決まり、読み込み直した後に変わりうる。
 *   `MALFORMED_CANDIDATE` は記録の形の誤りで、読み込み直した後の候補の事実では決まらない。
 */
const PASSIVE_DECIDED_REJECTION_REASONS: ReadonlySet<InteractionRejectionReason> = new Set<InteractionRejectionReason>([
  'NOT_VISIBLE',
  'SUBMISSION_CONTROL',
  'DESTRUCTIVE_ACTION_SKIPPED',
  'RESET_CONTROL',
  'FORM_ASSOCIATED',
  'DOWNLOAD',
  'EXTERNAL_ACTION',
  'NAVIGATION_HREF',
]);

/**
 * DEF-314: Passive の候補の記録（主の画面・開いた状態の中・Mobile の候補）に、読み込み直した後と同じ判定（`classifyInteractionCandidate`）を当て、
 * 見えない・送信のボタン・削除の操作で拒むなら、読み込み直さずに結果を返す（形は読み込み直した後の `REJECTED_UNSAFE` と同じ。`after` は null）。
 * session を開かないので、lifecycle は理由のない `CLOSED`、Safety の snapshot は、この候補の除外の事実だけを持つ。ほかの候補は null（今までどおり読み込み直す）。
 */
export function passiveRejectedInteractionResult(candidate: InteractionCandidate, forms: ReadOnlyFormPress | null = null): InteractionAuditResult | null {
  const admission = classifyInteractionCandidate(candidate, 'PUBLIC', forms);
  if (admission.action !== 'REJECT' || !PASSIVE_DECIDED_REJECTION_REASONS.has(admission.reason)) {
    return null;
  }
  const ledger = new SafetyLedger();
  return unloadedResultOf(candidate, rejectedOutcome(ledger, candidate, admission.reason), ledger);
}

/** 専用の session を開かずに決まった結果（`ledger` は、この候補の除外の事実だけを持つ）。 */
function unloadedResultOf(candidate: InteractionCandidate, classified: ClassifiedWorkOutcome, ledger: SafetyLedger): InteractionAuditResult {
  const safety = ledger.snapshot();
  const finalOutcome = finalizeInteractionOutcome(classified, false, safety);
  return Object.freeze({
    candidateId: candidate.candidateId,
    ...identityFieldsOf(candidate),
    status: finalOutcome.status,
    reason: finalOutcome.reason,
    reasonDetail: finalOutcome.reasonDetail,
    evidence: classified.work.evidence,
    work: classified.work,
    lifecycle: closedLifecycle(null),
    notVerifiableKind: finalOutcome.notVerifiableKind,
    safety,
  });
}

/**
 * DEF-390: 開き直さずに決まった、開いた状態の候補の結果（覆われていると開いた状態で読めた・押し直しの最初の押下の候補がない）。形は読み込んだ後の結果と同じ。
 */
export const unpressedInteractionResult = (
  candidate: InteractionCandidate, reason: 'TARGET_COVERED_BY_OTHER' | 'TRAIL_NOT_REPRODUCED', reasonDetail: string | null,
): InteractionAuditResult => unloadedResultOf(candidate, notVerifiable(reason, emptyEvidence(candidate), reasonDetail), new SafetyLedger());

/** DEF-390: 押し直しの、最初の押下の候補が見つからなかった結果か（その並びのどの候補も確かめられない）。 */
export const trailFirstPressMissing = ({ reason, reasonDetail }: Pick<InteractionEvidence, 'reason' | 'reasonDetail'>): boolean =>
  reason === 'TRAIL_NOT_REPRODUCED' && reasonDetail !== null && /^press 1\/\d+ CANDIDATE_MISSING /u.test(reasonDetail);

/** DEF-373: 1 回の発見で見た候補（`reason` が `null` なら押せる）。 */
interface RollCallLook {
  readonly reason: 'CANDIDATE_IDENTITY_NOT_REDISCOVERED' | 'CANDIDATE_IDENTITY_AMBIGUOUS' | InteractionRejectionReason | null;
  readonly result: () => InteractionAuditResult | null;
}

/** DEF-373: 見つけた候補の中で `candidate` を照らす（対応と判定は、押す候補と同じ部品）。 */
function rollCallLookOf(found: readonly InteractionCandidate[], candidate: InteractionCandidate, forms: ReadOnlyFormPress | null): RollCallLook {
  const match = matchInteractionCandidate(found, candidate);
  if (match.status !== 'FOUND') {
    const reason = match.status === 'MISSING' ? 'CANDIDATE_IDENTITY_NOT_REDISCOVERED' : 'CANDIDATE_IDENTITY_AMBIGUOUS';
    return { reason, result: () => unloadedResultOf(candidate, notVerifiable(reason, emptyEvidence(candidate, match.status)), new SafetyLedger()) };
  }
  const admission = classifyInteractionCandidate(match.candidate, 'PUBLIC', forms);
  return admission.action !== 'REJECT' ? { reason: null, result: () => null } : {
    reason: admission.reason,
    result: () => {
      const ledger = new SafetyLedger();
      return unloadedResultOf(candidate, rejectedOutcome(ledger, match.candidate, admission.reason), ledger);
    },
  };
}

/**
 * DEF-373: 1 回の読み込みの点呼。1 回目の発見で確かめる候補を選び（`choose`）、2 回目の発見（主の画面では凍結の後）でも同じ理由で押せない候補だけを、決まった
 * 観測にする（`confirm`）。どちらも、今ある発見の読み取りだけを使う。
 */
class InteractionRollCall {
  readonly #candidates: readonly InteractionCandidate[];
  readonly #admit: (position: number) => boolean;
  #checked: number;
  #looks: readonly RollCallLook[] | null = null;
  #observations: readonly InteractionRollCallObservation[] = Object.freeze([]);

  /** R12-U7: 見るだけの GET の form のボタンを押す範囲（候補の判定に渡す）。 */
  readonly forms: ReadOnlyFormPress | null;

  constructor(candidate: InteractionCandidate, input: InteractionRollCallInput | undefined, forms: ReadOnlyFormPress | null) {
    this.forms = forms;
    this.#candidates = input?.candidates.map((given, position) => (position === input.position ? candidate : given)) ?? [candidate];
    this.#admit = input?.admit ?? ((): boolean => false);
    this.#checked = input?.position ?? 0;
  }

  /** 確かめる候補（選ぶ前は、渡された候補）。 */
  get candidate(): InteractionCandidate {
    const candidate = this.#candidates[this.#checked];
    if (candidate === undefined) {
      throw new Error('Interaction roll call position is out of range');
    }
    return candidate;
  }

  get result(): InteractionRollCallResult {
    return Object.freeze({ checked: this.#checked, observations: this.#observations });
  }

  choose(found: readonly InteractionCandidate[]): InteractionCandidate {
    const looks = this.#candidates.map((candidate) => rollCallLookOf(found, candidate, this.forms));
    const given = this.#checked;
    const chosen = looks.findIndex(({ reason }, position) => reason === null && (position === given || this.#admit(position)));
    this.#looks = looks;
    this.#checked = chosen === -1 ? given : chosen;
    return this.candidate;
  }

  confirm(found: readonly InteractionCandidate[], decideMissing: boolean): void {
    const looks = this.#looks;
    if (looks === null) {
      return;
    }
    this.#observations = Object.freeze(this.#candidates.flatMap((candidate, position): InteractionRollCallObservation[] => {
      if (position === this.#checked) {
        return [];
      }
      const look = rollCallLookOf(found, candidate, this.forms);
      const decided = look.reason === looks[position]?.reason && (decideMissing || matchInteractionCandidate(found, candidate).status === 'FOUND');
      return [Object.freeze({ position, result: decided ? look.result() : null })];
    }));
  }
}

/**
 * DEF-317（設計書 `doc/design/2026-11-26-beaksight-def-317-interaction-once-per-run-design.md` 2 章）: 読み込み直して確かめた結果のうち、同じ Run・同じビューポートの
 * 後の画面で使い回してよい（結果の決まった）理由。status ごとの今の理由の一覧から選ぶ（一覧にない理由と、ほかの status は確かめ直す）。
 * - `VERIFIED`: どの理由も（変化を見た）。
 * - `REJECTED_UNSAFE`: 候補の ID に入る属性か名前で決まる理由（送信・リセット・form・行き先・外・ダウンロード・削除・AI）。`DISABLED`・`NOT_VISIBLE` は
 *   画面の状態で変わり、`MALFORMED_CANDIDATE` は記録の形の誤りなので、使い回さない。
 * - `NOT_VERIFIABLE`: 手順を終えて変化がないと決まった `NO_OBSERVABLE_CHANGE`・`RETAINED_IDENTITY_LOST`。`TARGET_COVERED_BY_OTHER`・`TARGET_OUTSIDE_VIEWPORT` は
 *   その時だけでありうる。`CHECK_NOT_COMPLETED` の区分の理由は未完了。
 * - `BLOCKED_BY_SAFETY`・`EXECUTION_FAILED`: 使い回さない（安全の止め・不調）。
 */
const REUSABLE_INTERACTION_REASONS: Readonly<Record<InteractionStatus, ReadonlySet<InteractionReasonCode>>> = Object.freeze({
  VERIFIED: new Set<InteractionReasonCode>(INTERACTION_REASON_CODES_BY_STATUS.VERIFIED),
  REJECTED_UNSAFE: new Set<InteractionReasonCode>(INTERACTION_REASON_CODES_BY_STATUS.REJECTED_UNSAFE
    .filter((reason) => reason !== 'DISABLED' && reason !== 'NOT_VISIBLE' && reason !== 'MALFORMED_CANDIDATE')),
  NOT_VERIFIABLE: new Set<InteractionReasonCode>(['NO_OBSERVABLE_CHANGE', 'RETAINED_IDENTITY_LOST']),
  BLOCKED_BY_SAFETY: new Set<InteractionReasonCode>(),
  EXECUTION_FAILED: new Set<InteractionReasonCode>(),
});

/**
 * DEF-317: 確かめた結果が決まったか（後の画面で使い回してよいか）。理由が `REUSABLE_INTERACTION_REASONS` にあり、閉じる処理に理由がなく（終端に素直に達した）、
 * その候補の Context の Ledger に違反がないとき。画面に依る事実（開いた状態・操作の後の URL）は、呼ぶ側（`interactionReusable`）が別に確かめる。
 */
export function interactionResultDecided(
  result: Pick<InteractionAuditResult, 'status' | 'reason' | 'lifecycle'> & { readonly safety: Pick<SafetyLedgerSnapshot, 'invariantViolationCount'> },
): boolean {
  return REUSABLE_INTERACTION_REASONS[result.status].has(result.reason)
    && result.lifecycle.reason === null
    && result.safety.invariantViolationCount === 0;
}

/** DEF-415（設計書 def-390 の 10 章）: もう一度見つけられないで終わった理由（主の画面の候補だけ、ほかのページで使い回す）。 */
const REDISCOVERY_LOST_REASONS: ReadonlySet<InteractionReasonCode> = new Set<InteractionReasonCode>(['CANDIDATE_IDENTITY_NOT_REDISCOVERED', 'CANDIDATE_IDENTITY_AMBIGUOUS']);

/**
 * DEF-415: 開き直した後にもう一度見つけられないで終わった結果か（判定はここだけ）。閉じる処理に理由がなく、違反がないときだけ。`interactionResultDecided` には入れない
 * （開いた状態の中の決め・ページの中の A では「決まった」に数えない）。
 */
export function interactionRediscoveryLost(
  result: Pick<InteractionAuditResult, 'status' | 'reason' | 'lifecycle'> & { readonly safety: Pick<SafetyLedgerSnapshot, 'invariantViolationCount'> },
): boolean {
  return result.status === NOT_VERIFIABLE_STATUS && REDISCOVERY_LOST_REASONS.has(result.reason)
    && result.lifecycle.reason === null
    && result.safety.invariantViolationCount === 0;
}

/** 1回の観測で得た、対象の状態（候補の事実と、候補の事実の外にある状態）。 */
interface TargetObservation {
  readonly candidate: InteractionCandidate;
  readonly attributes: InteractionAttributeRecord;
  readonly detailsOpen: boolean | null;
}

/** 押す前と押した後の観測の間の、候補の事実の外にある状態の変化。 */
function targetStateDifference(before: TargetObservation, after: TargetObservation): InteractionStateDifference {
  return Object.freeze({
    changedAttributeNames: changedInteractionAttributeNames(before.attributes, after.attributes),
    changedClassNames: changedInteractionClassNames(before.attributes, after.attributes),
    detailsOpen: Object.freeze({ before: before.detailsOpen, after: after.detailsOpen }),
  });
}

/**
 * 凍結の前の下準備の結果（設計書 2026-09-23 4.4、選択肢 A。SPEC-5 で focus と安定の窓をやめた）。
 * - `PREPARED`: 対象を画面内にスクロールし、hover し、描画を 2 回待ち、対象を 1 回観測した。`candidateId` はその観測の候補の ID で、
 *   凍結の後の探し直しの目印にする（hover で文字が変わる対象のため。R5 の N-4）。
 * - `SKIPPED`: 対象を一意に特定できなかった、同じ要素と確かめられなかった、または受け入れの判定で除外される見込みなので、下準備をしなかった。
 *   結果は凍結の後の、これまでと同じ判定で決まる。受け入れられた場合は、click せずに `TARGET_NOT_SCROLL_PREPARED` にする。
 * - `STOPPED`: 期限切れか、スクロール・hover の失敗。凍結せずに、その結果で終える。
 */
type TargetPreparation =
  | { readonly status: 'PREPARED'; readonly candidateId: string }
  | { readonly status: 'SKIPPED' }
  | { readonly status: 'STOPPED'; readonly outcome: ClassifiedWorkOutcome };

/**
 * 凍結の前（Passive フェーズ）の下準備（設計書 2026-09-23 4.4.2 を SPEC-5 で置き換え。設計書 2026-11-14 5.1 の案 B）。候補を探し直して handle を
 * 解決し、同じ要素かを 1 回の観測で確かめ、期限付きで画面内にスクロールし、期限付きで対象に hover し、描画を 2 回待ってから、対象を 1 回観測して、
 * handle を破棄する。click のときにスクロールが起きないようにし、hover による変化を押す前の状態に含め、スクロールと hover で始まる遅延読み込みなどの
 * 通信を、凍結の前（Passive フェーズの通信として Guard の判定を受ける）に始めさせるためである。focus と安定の窓は持たない。
 * 探索や解決がブラウザから不正な値を受け取った場合は、凍結の後と同じく例外をそのまま投げる。
 */
async function prepareTarget(
  session: InteractionAuditSession,
  roll: InteractionRollCall,
  effectiveDeadlineAtMs: number,
  inOpenedState: (candidates: readonly InteractionCandidate[]) => Promise<readonly InteractionCandidate[]>,
  notePhase: NoteAuditPressPhase | undefined,
  noteCover: NoteCover | undefined,
): Promise<TargetPreparation> {
  notePhase?.('DISCOVER');
  const stop = (
    code: 'SCROLL_PREPARATION_DEADLINE' | 'SCROLL_PREPARATION_FAILED' | UnpressableReason,
    reasonDetail: string | null = null,
  ): TargetPreparation => Object.freeze({
    status: 'STOPPED' as const,
    outcome: notVerifiable(code, emptyEvidence(roll.candidate), reasonDetail),
  });
  const stopByError = (error: unknown): TargetPreparation => (isPlaywrightTimeoutError(error)
    ? stop('SCROLL_PREPARATION_DEADLINE')
    : stop('SCROLL_PREPARATION_FAILED', interactionFailureDetail(error)));
  const skipped: TargetPreparation = Object.freeze({ status: 'SKIPPED' });

  const discoveryWork = await awaitBrowserWork(async () => inOpenedState((await discoverInteractionCandidates(session.page)).candidates), effectiveDeadlineAtMs);
  if (discoveryWork.status === 'PENDING_AT_DEADLINE') {
    return stop('SCROLL_PREPARATION_DEADLINE');
  }
  notePhase?.('PREPARE');
  // DEF-373: 残りの候補を照らし、確かめる候補を選ぶ（点呼がなければ、渡された候補のまま）。
  const candidate = roll.choose(discoveryWork.value);
  // DEF-335: 同じ ID の候補が 2 つ以上あっても、数が同じなら同じ順番の候補を下準備する。
  const match = matchInteractionCandidate(discoveryWork.value, candidate);
  if (match.status !== 'FOUND') {
    return skipped;
  }
  const prepared = match.candidate;
  if (classifyInteractionCandidate(prepared, 'PUBLIC', roll.forms).action === 'REJECT') {
    return skipped;
  }

  const resolutionWork = await awaitBrowserWork(
    () => resolveInteractionCandidateHandle(session.page, prepared.ordinal),
    effectiveDeadlineAtMs,
    disposeLateResolvedHandle(session),
  );
  if (resolutionWork.status === 'PENDING_AT_DEADLINE') {
    return stop('SCROLL_PREPARATION_DEADLINE');
  }
  const resolution = resolutionWork.value;
  if (resolution.status !== 'FOUND') {
    return skipped;
  }
  const { reference } = resolution;
  /** 下準備の handle で対象を 1 回観測する。期限切れは undefined、つながっていなければ null。 */
  const observe = async (): Promise<InteractionCandidate | null | undefined> => {
    const inspectionWork = await awaitBrowserWork(
      () => inspectInteractionCandidateHandle(reference, prepared.ordinal),
      effectiveDeadlineAtMs,
    );
    if (inspectionWork.status === 'PENDING_AT_DEADLINE') {
      return undefined;
    }
    return inspectionWork.value.status === 'CONNECTED' ? inspectionWork.value.candidate : null;
  };
  try {
    // 下準備の handle が、探索で見つけた候補と同じ要素かを、スクロールの前に確かめる（R5 の N-4）。探索と解決の間に別の要素が差し込まれた
    // 場合に、別の要素を下準備しないためである。同じ要素でなければ、下準備をせずに（SKIPPED）、凍結の後のこれまでと同じ判定に任せる。
    const identity = await observe();
    if (identity === undefined) {
      return stop('SCROLL_PREPARATION_DEADLINE');
    }
    if (identity === null || identity.candidateId !== prepared.candidateId) {
      return skipped;
    }
    try {
      const scrollWork = await awaitBrowserWork(
        () => reference.handle.scrollIntoViewIfNeeded({ timeout: Math.max(1, effectiveDeadlineAtMs - SYSTEM_CLOCK.now()) }),
        effectiveDeadlineAtMs,
      );
      if (scrollWork.status === 'PENDING_AT_DEADLINE') {
        return stop('SCROLL_PREPARATION_DEADLINE');
      }
      // DEF-294（REV-AUD2）: hover の前に、対象がほかの表示に覆われていないかを確かめる（`reachTargetOf`）。覆われた対象は、hover も押下も待ち続けるので、
      // 下準備をやめて理由を残す。中心だけが覆われていれば、届く四隅の点に hover する。読めなければ今までどおり。DEF-387: どこに置き直しても画面の外の対象も同じ。
      const hit = await reachTargetIn(session, reference, effectiveDeadlineAtMs);
      if (hit === 'DEADLINE') {
        return stop('SCROLL_PREPARATION_DEADLINE');
      }
      const unpressable = unpressableReasonOf(hit);
      if (unpressable !== null) {
        await noteCoverIn(session, reference, effectiveDeadlineAtMs, unpressable, noteCover);
        return stop(unpressable);
      }
      const hoverPosition = hit?.kind === 'REACHABLE' ? hit.position : undefined;
      // 対象に hover し、hover の後の状態を押す前の状態にする（設計書 2026-09-23 4.4.1）。CSS の `:hover` や JavaScript の hover の処理による
      // 変化を、押す前と後の差に出さないためである。
      const hoverWork = await awaitBrowserWork(
        () => reference.handle.hover({
          timeout: Math.max(1, effectiveDeadlineAtMs - SYSTEM_CLOCK.now()), ...(hoverPosition === undefined ? {} : { position: hoverPosition }),
        }),
        effectiveDeadlineAtMs,
      );
      if (hoverWork.status === 'PENDING_AT_DEADLINE') {
        return stop('SCROLL_PREPARATION_DEADLINE');
      }
    } catch (error) {
      return stopByError(error);
    }
    // スクロールと hover の後の最初の描画で IntersectionObserver の通知が task として積まれるので、次の描画まで待ち、遅延読み込みなどの通信を
    // 凍結の前（Passive フェーズ）に始めさせる。
    if (!await awaitSettleFrames(session.page, effectiveDeadlineAtMs)) {
      return stop('SCROLL_PREPARATION_DEADLINE');
    }
    // hover の後の同じ要素の候補の ID を、凍結の後の探し直しの目印にする（hover で文字が変わる対象は、別の候補の ID になるため。R5 の N-4）。
    const hovered = await observe();
    if (hovered === undefined) {
      return stop('SCROLL_PREPARATION_DEADLINE');
    }
    return hovered === null ? skipped : Object.freeze({ status: 'PREPARED', candidateId: hovered.candidateId });
  } finally {
    await disposeRetainedHandleUntil(session, reference.handle, effectiveDeadlineAtMs);
  }
}

/**
 * 隔離された Context で対象のページを読み込み、初期描画を待つ（設計書 2026-09-23 4.4.1、R6 の I-2）。どちらも読み込みの期限
 * （`navigationDeadlineAtMs`）で待つ。期限を過ぎた場合は、読み込みの期限切れと分かる理由の NOT_VERIFIABLE を返し、終えた場合は null を返す。
 * 読み込みのほかの失敗は、そのまま投げる（`auditInteraction` が EXECUTION_FAILED にする）。
 * `afterTargetLoad` を渡した場合は、読み込みの前に main frame の文書の追跡を付け、読み込みの結果（応答は `FULFILLED`、例外は `REJECTED`）から
 * 観測を作って渡し、追跡を外す（サイトが応答しないときに Run を止める設計書 2.1）。読み込みを始めなかった場合は、呼ばない。
 */
async function loadInteractionTarget(
  session: InteractionAuditSession,
  targetUrl: string,
  candidate: InteractionCandidate,
  navigationDeadlineAtMs: number,
  afterTargetLoad: InteractionAuditInput['afterTargetLoad'],
  notePhase?: NoteAuditPressPhase,
  loadWait?: LoadWaitRequests,
): Promise<ClassifiedWorkOutcome | null> {
  const navigationBudgetMs = Math.max(0, navigationDeadlineAtMs - SYSTEM_CLOCK.now());
  if (navigationBudgetMs === 0) {
    return notVerifiable('INITIAL_LOAD_BEFORE_LOAD', emptyEvidence(candidate));
  }
  const tracker = afterTargetLoad === undefined ? null : trackMainFrameDocument(session.page);
  // DEF-398 の追加（測りの記録が入のときだけ）: main frame の文書の応答（転送の応答を除く）を受けたら、load の事象までの段に入る。読み込みは変えない。
  const onDocumentResponse = notePhase === undefined && loadWait === undefined ? null : (response: Response): void => {
    if (!isHttpStatusInRange(response.status(), REDIRECTION_HTTP_STATUS_RANGE) && isMainFrameNavigationRequest(session.page, response.request())) {
      notePhase?.('LOAD_EVENT');
      loadWait?.documentResponded();
    }
  };
  if (onDocumentResponse !== null) {
    session.page.on('response', onDocumentResponse);
  }
  const stopWatchingLoadWait = loadWait === undefined ? null : watchLoadWaitRequests(session.page, loadWait);
  let loaded: MainFrameLoadSettlement;
  try {
    loaded = await settleMainFrameLoad(session.page, targetUrl, { waitUntil: 'load', timeoutMs: navigationBudgetMs });
    if (tracker !== null && afterTargetLoad !== undefined) {
      afterTargetLoad(observeMainFrameLoad(tracker, loaded));
    }
  } finally {
    tracker?.dispose();
    if (onDocumentResponse !== null) {
      session.page.off('response', onDocumentResponse);
    }
    stopWatchingLoadWait?.();
  }
  notePhase?.('RENDER');
  if (loaded.status === 'REJECTED') {
    if (isPlaywrightTimeoutError(loaded.reason)) {
      return notVerifiable('INITIAL_LOAD_DURING_LOAD', emptyEvidence(candidate));
    }
    throw loaded.reason;
  }
  if (SYSTEM_CLOCK.now() >= navigationDeadlineAtMs) {
    return notVerifiable('INITIAL_LOAD_AFTER_LOAD', emptyEvidence(candidate));
  }
  if (!await awaitInitialRender(session.page, navigationDeadlineAtMs)) {
    return notVerifiable('INITIAL_LOAD_BEFORE_RENDER', emptyEvidence(candidate));
  }
  return null;
}

/**
 * DEF-409: 読み込みの間の要求の始め・終わり（受け取り終えた・失敗した）と load の事象を、数える先へ渡す（測りの記録が入のときだけ。返した関数で外す）。
 * 受け取りのバイトは、終わった後に分かったら足す（待たない）。事象を受けるだけで、要求・読み込みは変えない。数えの失敗は読み込みを変えない。
 */
function watchLoadWaitRequests(page: Page, loadWait: LoadWaitRequests): () => void {
  const guarded = <A extends unknown[]>(work: (...args: A) => void) => (...args: A): void => {
    try {
      work(...args);
    } catch {
      // 測りの記録は、読み込みを変えない。
    }
  };
  const onRequest = guarded((request: Request): void => { loadWait.started(request); });
  const onFinished = guarded((request: Request): void => {
    loadWait.ended(request, false);
    void request.sizes().then(({ responseBodySize }) => { loadWait.received(request, responseBodySize); }, () => undefined);
  });
  const onFailed = guarded((request: Request): void => { loadWait.ended(request, true); });
  const onLoad = guarded((): void => { loadWait.loaded(); });
  page.on('request', onRequest);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);
  page.on('load', onLoad);
  return () => {
    page.off('request', onRequest);
    page.off('requestfinished', onFinished);
    page.off('requestfailed', onFailed);
    page.off('load', onLoad);
  };
}

/**
 * COV-4 の区切り 3（入れ子の開いた状態。設計者の判断 2026-11-10）: 凍結の中で、押下の並びを順に押し直す。各押下は、探し直して同じ候補の ID と順番の要素を見つけ、
 * 安全の判定（`classifyInteractionCandidate`）で拒む要素は押さず、押した後はページの落ち着き（`waitForPageSettled` と口ごとの静まり）を待つ。見つからない・
 * 拒む・押せない・期限を過ぎたら `LOST`（押し直しが再現しない）。凍結の中なので、押下が出す送信は Guard が止める（止めた事実は Ledger に残り、呼び出し側が見る）。
 * DEF-379: 記録のときの結果（`trailFacts`）があれば、押下ごとに、押した要素の事実・画面の場所・開いた窓が同じかも見る。
 */
/**
 * DEF-294・REV-AUD2 の M-a: 押す（hover する）前に、対象がほかの表示に覆われていないかを確かめる（DEF-295: 操作さがしと共通の部品 `reachTargetOf`）。hit-test と
 * 置き直しは、この点検の期限つき（`awaitBrowserWork`）で行い、置き直しは保持した handle のスクロール。読めなければ null（今までどおり押す）、期限切れは
 * `DEADLINE`。下準備と、入れ子の押し直しが共有する。
 */
const reachTargetIn = (
  session: Pick<InteractionAuditSession, 'page'>,
  reference: Pick<InteractionCandidateReference, 'backendNodeId' | 'handle'>,
  deadlineAtMs: number,
  // REV-390 の I-1: 真なら置き直さない（今の位置で覆われていると読めた物だけが覆い。画面の外の物は分からないまま）。
  keepPosition = false,
): Promise<SubmitterHit | null | 'DEADLINE'> => reachTargetOf({
  hit: async () => {
    const hitWork = await awaitBrowserWork(() => submitterHitOf(session.page, reference.backendNodeId), deadlineAtMs);
    return hitWork.status === 'SETTLED' ? hitWork.value : null;
  },
  scrollTo: async (block) => keepPosition || (await awaitBrowserWork(
    () => reference.handle.evaluate((element, alignment) => { element.scrollIntoView({ block: alignment, inline: 'nearest' }); }, block),
    deadlineAtMs,
  )).status !== 'PENDING_AT_DEADLINE',
  ...(keepPosition ? {} : { outsideViewport: () => outsideViewportIn(session, reference, deadlineAtMs) }),
});

/** DEF-398: 覆われて押さなかった対象の、覆った要素の事実を受け取る口（測りの記録が入のときだけ渡す。結果は変えない）。 */
export type NoteCover = (facts: CoverFacts) => void;

/** DEF-398: 覆われて押さないと決めた対象の、覆った要素の事実を読んで渡す（口がない・覆いでない・読めないときは何もしない。例外は投げない）。 */
async function noteCoverIn(
  session: Pick<InteractionAuditSession, 'page'>,
  reference: Pick<InteractionCandidateReference, 'backendNodeId'>,
  deadlineAtMs: number,
  reason: UnpressableReason,
  noteCover: NoteCover | undefined,
): Promise<void> {
  if (noteCover === undefined || reason !== 'TARGET_COVERED_BY_OTHER') {
    return;
  }
  try {
    const work = await awaitBrowserWork(() => coverFactsOf(session.page, reference.backendNodeId), deadlineAtMs);
    if (work.status === 'SETTLED' && work.value !== null) {
      noteCover(work.value);
    }
  } catch {
    // 測りの記録の読みは、結果を変えない。
  }
}

/** 押し直しの記録に残す、押せない理由の語（押せないと読めていなければ `null`）。 */
const unreachableDetailOf = (hit: SubmitterHit | null | 'DEADLINE'): 'COVERED' | 'OUTSIDE_VIEWPORT' | null => {
  const reason = unpressableReasonOf(hit);
  return reason === null ? null : reason === 'TARGET_COVERED_BY_OTHER' ? 'COVERED' : 'OUTSIDE_VIEWPORT';
};

/** DEF-387: どこに置き直しても見える面積がないと、期限までに読めたか（`targetOutsideViewportOf`。読めなければ偽）。 */
async function outsideViewportIn(
  session: Pick<InteractionAuditSession, 'page'>,
  reference: Pick<InteractionCandidateReference, 'backendNodeId'>,
  deadlineAtMs: number,
): Promise<boolean> {
  const work = await awaitBrowserWork(
    () => targetOutsideViewportOf(session.page, reference.backendNodeId, () => awaitSettleFrames(session.page, deadlineAtMs)),
    deadlineAtMs,
  );
  return work.status === 'SETTLED' && work.value;
}

async function replayPressTrail(
  session: InteractionAuditSession,
  trail: readonly InteractionPressStep[],
  deadlineAtMs: number,
  settlePacing: SettlePacing,
  progress: ProgressSignals | undefined,
  loadedControls: Set<string>,
  trailFacts: readonly TrailPressFacts[] | undefined,
  notePhase: NoteAuditPressPhase | undefined,
  forms: ReadOnlyFormPress | null,
): Promise<TrailReplay> {
  let exact = true;
  let difference: string | null = null;
  for (const [index, step] of trail.entries()) {
    const detailOf = (why: string): string => `press ${String(index + 1)}/${String(trail.length)} ${why} ${step.candidateId}`;
    const lost = (why: string): TrailReplay => ({ status: 'LOST', detail: detailOf(why) });
    /** 押下の照合で違ったこと（押し直しは続け、今までの照合だけにする）。 */
    const differs = (why: string): void => { difference ??= detailOf(why); };
    const expected = trailFacts?.[index];
    const earlierFacts = trailFacts?.[index - 1];
    if (SYSTEM_CLOCK.now() >= deadlineAtMs || session.isClosed()) {
      return lost('NOT_STARTED');
    }
    notePhase?.('REPLAY_DISCOVER');
    const discovered = await discoverInteractionCandidates(session.page, undefined, deadlineAtMs);
    if (index === 0) {
      rememberLoadedControls(loadedControls, discovered.candidates);
    }
    // DEF-335: 同じ ID の中の順番か数が違えば、押したときと同じ候補とは言えない（再現できなかったことにする）。DEF-379: 押した結果で見るときは、文書の順番を見ない
    // （時間で出る部品で変わる）。
    const match = matchInteractionCandidate(discovered.candidates, step);
    const found = match.status === 'FOUND' && (expected !== undefined || match.candidate.ordinal === step.ordinal) ? match.candidate : undefined;
    if (found === undefined) {
      return lost('CANDIDATE_MISSING');
    }
    exact &&= found.ordinal === step.ordinal;
    if (classifyInteractionCandidate(found, 'PUBLIC', forms).action === 'REJECT') {
      return lost('CANDIDATE_REJECTED');
    }
    // M-2: 2 つ目からの押下は、記録と同じく、開いた小窓の中の候補だけ。
    if (earlierFacts !== undefined && !(await candidatesInOpenedWindow(session, [found], earlierFacts, deadlineAtMs)).includes(found)) {
      differs('CANDIDATE_OUTSIDE_WINDOW');
    }
    notePhase?.('REPLAY_PREPARE');
    const resolution = await resolveInteractionCandidateHandle(session.page, found.ordinal, undefined, deadlineAtMs);
    if (resolution.status !== 'FOUND') {
      return lost('CANDIDATE_MISSING');
    }
    const { reference } = resolution;
    try {
      // DEF-379: 同じ要素かの観測（探してから解決するまでに別の要素へ替わっていれば押さない）。
      const resolved = expected === undefined ? null : await inspectInteractionCandidateHandle(reference, found.ordinal, undefined, deadlineAtMs);
      if (resolved !== null && (resolved.status !== 'CONNECTED' || resolved.candidate.candidateId !== found.candidateId)) {
        return lost('CANDIDATE_MISSING');
      }
      // REV-AUD2 の M-a・DEF-387: 押し直す前にも、覆いと画面の外を確かめる（押せなければ押さずに、再現できなかったことにする。中心だけが覆われていれば、届く隅を
      // 押す）。
      let hit = await reachTargetIn(session, reference, deadlineAtMs);
      let unreachable = unreachableDetailOf(hit);
      if (hit === 'DEADLINE' || unreachable !== null) {
        return lost(unreachable ?? 'NOT_STARTED');
      }
      // REV-379 の I-4: 記録のときと同じく、hover の後の状態を押す前の状態にする（hover の変化を押下の変化と取り違えない）。覆いは、hover の後にもう一度見る。
      let before: InteractionHandleSnapshot | null = null;
      if (expected !== undefined) {
        const hoverPosition = hit?.kind === 'REACHABLE' ? hit.position : undefined;
        await reference.handle.hover({ timeout: Math.max(1, deadlineAtMs - SYSTEM_CLOCK.now()), ...(hoverPosition === undefined ? {} : { position: hoverPosition }) });
        before = await inspectInteractionCandidateHandle(reference, found.ordinal, undefined, deadlineAtMs);
        if (before.status === 'CONNECTED' && classifyInteractionCandidate(before.candidate, 'PUBLIC', forms).action === 'REJECT') {
          return lost('CANDIDATE_REJECTED');
        }
        hit = await reachTargetIn(session, reference, deadlineAtMs);
        unreachable = unreachableDetailOf(hit);
        if (hit === 'DEADLINE' || unreachable !== null) {
          return lost(unreachable ?? 'NOT_STARTED');
        }
      }
      const position = hit?.kind === 'REACHABLE' ? hit.position : undefined;
      // 落ち着きの待ちのためだけなので、要求ごとの記録を持たない口にする（設計者の判断 2026-11-11）。
      const network = DataActivityCollector.attach(session.page);
      try {
        notePhase?.('REPLAY_PRESS');
        await reference.handle.click({ timeout: Math.max(1, deadlineAtMs - SYSTEM_CLOCK.now()), ...(position === undefined ? {} : { position }) });
        notePhase?.('REPLAY_SETTLE');
        await waitForPageSettled(session.page, {
          deadlineAtMs,
          ...settlePacing,
          ...(progress === undefined ? {} : { progress }),
          dataActivity: () => network.dataRequestActivity(),
        });
      } finally {
        network.detach();
      }
      notePhase?.('REPLAY_OBSERVE');
      if (expected !== undefined && before !== null) {
        await replayedPressDetail(session, { expected, before, reference, deadlineAtMs }).then((why) => { if (why !== null) differs(why); }, () => differs('RESULT_UNREAD'));
      }
    } catch {
      return lost('PRESS_FAILED');
    } finally {
      await releaseHandle(reference.handle, session.ledger);
    }
  }
  return { status: 'REPLAYED', exact, difference };
}

/**
 * 押し直しの結果（`exact` は、押した候補の文書の順番も記録と同じか、`difference` は、押下の照合で最初に違ったこと、`detail` は、押せなかった理由。文と値は入れない）。
 */
type TrailReplay = { readonly status: 'REPLAYED'; readonly exact: boolean; readonly difference: string | null } | { readonly status: 'LOST'; readonly detail: string };

/** DEF-379: 押し直した押下 1 つの、記録との違い（同じなら `null`）。 */
async function replayedPressDetail(session: InteractionAuditSession, { expected, before, reference, deadlineAtMs }: {
  readonly expected: TrailPressFacts; readonly before: InteractionHandleSnapshot; readonly reference: InteractionCandidateReference; readonly deadlineAtMs: number;
}): Promise<string | null> {
  const after = await inspectInteractionCandidateHandle(reference, 0, undefined, deadlineAtMs);
  const why = replayedPressDifference(expected, {
    after: after.status === 'CONNECTED' ? after.candidate : null,
    location: pressLocationOf(session.page.url()),
    windows: await readOpenWindowShapes(session.page, deadlineAtMs),
  });
  if (why !== null || after.status !== 'CONNECTED' || before.status !== 'CONNECTED') {
    return why ?? 'PRESSED_ELEMENT_LOST';
  }
  const difference = targetStateDifference({ ...before }, { ...after });
  const made = collectInteractionChangeEvidence(before.candidate, after.candidate, { difference });
  return pressChangeReproduced(expected, { ...made, changedClasses: difference.changedClassNames ?? [] }) ? null : 'CHANGE_MISSING';
}

/** DEF-379: 開いた状態の中の候補（小窓が開いていれば、小窓の中だけ。記録に小窓があるのに開いていなければ、ない。M-3）。 */
async function candidatesInOpenedWindow(
  session: InteractionAuditSession,
  candidates: readonly InteractionCandidate[],
  { windows }: Pick<TrailPressFacts, 'windows'>,
  deadlineAtMs: number,
): Promise<readonly InteractionCandidate[]> {
  const inside = await readModalCandidateOrdinals(session.page, INTERACTION_CANDIDATE_SELECTOR, deadlineAtMs);
  if (inside === null) {
    return hasModalWindow(windows) ? [] : candidates;
  }
  return candidates.filter(({ ordinal }) => inside.includes(ordinal));
}

/** 押した物の `aria-controls` の id。 */
const controlsOf = ({ ariaControls }: InteractionCandidate): readonly string[] => (ariaControls ?? '').split(/\s+/u).filter((id) => id !== '');

/**
 * DEF-379（設計書 4 章の乙）: 開いた状態の中の候補のうち、囲む区画が記録と同じもの（区画がない・読めない・記録に区画がない候補は入れない）。`hovered` は、hover で ID が
 * 変わった対象（区画の中では、元の ID とみなす）。
 */
async function candidatesInSameRegion(
  session: InteractionAuditSession,
  candidates: readonly InteractionCandidate[],
  facts: TrailPressFacts,
  hovered: { readonly from: InteractionCandidate; readonly candidateId: string } | null,
  deadlineAtMs: number,
): Promise<readonly InteractionCandidate[]> {
  const named = candidates.map((candidate) => (hovered !== null && candidate.candidateId === hovered.candidateId ? { ...hovered.from, ordinal: candidate.ordinal } : candidate));
  const regions = await readOpenedRegionShapes(session.page, INTERACTION_CANDIDATE_SELECTOR, named, controlsOf(facts.after), deadlineAtMs);
  const inWindow = await candidatesInOpenedWindow(session, candidates, facts, deadlineAtMs);
  return candidates.filter((candidate, index) => {
    const key = regionKeyOf(named[index] ?? candidate);
    const recorded = facts.regions.get(key);
    return inWindow.includes(candidate) && recorded !== undefined && regions?.get(key) === recorded;
  });
}

/**
 * DEF-379: 押した結果の事実を、押して落ち着いた page から読む（押した要素が同じ要素と言えない・窓か区画を読めないときは `undefined`）。`candidates` は、押した直後に
 * 見つけた候補。
 */
async function trailPressFactsOf(
  session: InteractionAuditSession,
  { after, changedFields, changedAttributes }: InteractionChangeEvidence,
  candidates: readonly InteractionCandidate[] | undefined,
  changedClasses: readonly string[],
  deadlineAtMs: number,
  signal: AbortSignal | undefined,
): Promise<TrailPressFacts | undefined> {
  if (after === null || candidates === undefined) {
    return undefined;
  }
  const windows = await readUntil(() => readOpenWindowShapes(session.page, deadlineAtMs), deadlineAtMs, { signal });
  const regions = await readUntil(() => readOpenedRegionShapes(session.page, INTERACTION_CANDIDATE_SELECTOR, candidates, controlsOf(after), deadlineAtMs), deadlineAtMs, { signal });
  return windows === null || regions === null || session.isClosed() ? undefined
    : Object.freeze({ after, changedFields, changedAttributes, changedClasses, location: pressLocationOf(session.page.url()), windows, regions });
}

async function executeInteraction(
  session: InteractionAuditSession,
  input: InteractionAuditInput,
  roll: InteractionRollCall,
  navigationDeadlineAtMs: number,
  loadedControls: Set<string>,
  elements: PressedElements,
): Promise<ClassifiedWorkOutcome> {
  // 渡された候補（読み込みと押し直しの失敗は、この候補だけの結果。DEF-373: 点呼の後は、選んだ候補を使う）。
  const given = roll.candidate;
  const { notePhase } = input;
  notePhase?.('LOAD');
  const loadFailure = await loadInteractionTarget(
    session,
    input.targetUrl,
    given,
    navigationDeadlineAtMs,
    input.afterTargetLoad,
    notePhase,
    input.loadWait,
  );
  if (loadFailure !== null) {
    return loadFailure;
  }
  // Interaction の期限は、読み込みと初期描画が終わったここから数える（設計書 2026-09-23 4.4.1、R6 の I-2）。
  // 読み込みの遅いページで、読み込みの時間が、下準備・click・押した後の観測の時間を削らないようにするためである。
  const effectiveDeadlineAtMs = deadlineWithinTimeoutAtMs(input.deadlineAtMs, input.timeoutMs);
  const remaining = (): number => Math.max(0, effectiveDeadlineAtMs - SYSTEM_CLOCK.now());
  // SPEC-5: 凍結の後、click を始める前の期限切れは、どの段（探し直し・handle の解決・押す前の観測）でも 1 つの理由にする。
  const deadlineBeforeClick = (evidence: InteractionChangeEvidence): ClassifiedWorkOutcome => notVerifiable(
    'DEADLINE_BEFORE_EXACT_NODE_CLICK',
    evidence,
  );
  // L10・SPEC-5: DOM の作業量は数えない（前の上限と、1 回の audit で共有する作業量の差し引き（`maxDomWork`）は撤廃した）。読み取りの部品に上限を
  // 渡さないので、部品は作業量の上限に達した結果（`DOM_WORK_BUDGET_REACHED`）を返さない。
  // COV-4 の区切り 3（入れ子の開いた状態）: 押し直す並びがあれば、凍結してから押し直し、同じ構造まで再現したかを確かめる。凍結の前の下準備は、凍結の後に行う。
  const nested = (input.pressTrail?.length ?? 0) > 0;
  const trailFacts = nested && input.trailFacts?.length === input.pressTrail?.length ? input.trailFacts : undefined;
  // DEF-379（設計書 4 章）: 画面全体が記録と同じ（甲）なら今までどおり。違えば、押下の照合が通り、囲む区画も同じ候補（乙）だけを確かめる。
  let regional: TrailPressFacts | undefined;
  let hovered: { readonly from: InteractionCandidate; readonly candidateId: string } | null = null;
  let targetSeen: readonly InteractionCandidate[] = [];
  const inOpenedState = async (candidates: readonly InteractionCandidate[]): Promise<readonly InteractionCandidate[]> => {
    targetSeen = candidates;
    return regional === undefined ? candidates : candidatesInSameRegion(session, candidates, regional, hovered, effectiveDeadlineAtMs);
  };
  if (nested) {
    notePhase?.('FREEZE');
    await activateFreezeBeforeDeadline(session, input.freezeActivationTimeoutMs ?? CONTEXT_CLOSE_TIMEOUT_MS);
    // REV-SD の I-1: 押し直す前に、範囲の外へ移った page では押さない。
    if (movedOutsideAuditScope(session, input)) {
      return notVerifiable('INITIAL_LOAD_AFTER_LOAD', emptyEvidence(given), OUTSIDE_AUDIT_SCOPE_DETAIL);
    }
    const replayed = await replayPressTrail(session, input.pressTrail ?? [], effectiveDeadlineAtMs, input.settlePacing ?? PAGE_SETTLING_PACING, input.progress, loadedControls, trailFacts, notePhase, roll.forms);
    if (hasFreezeEvent(session.ledger.snapshot())) {
      return outcome('BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED', null, emptyEvidence(given));
    }
    if (replayed.status === 'LOST') {
      return notVerifiable('TRAIL_NOT_REPRODUCED', emptyEvidence(given), replayed.detail);
    }
    notePhase?.('REPLAY_VERIFY');
    if (!replayed.exact || (input.verifyTrail !== undefined && !(await input.verifyTrail(session.page)))) {
      regional = replayed.difference === null ? trailFacts?.at(-1) : undefined;
      if (regional === undefined) {
        return notVerifiable('TRAIL_NOT_REPRODUCED', emptyEvidence(given), replayed.difference ?? 'STRUCTURE_DIFFERS');
      }
    }
  }
  // REV-SD の I-1: 下準備（スクロール・hover）の前にも見直す。
  if (movedOutsideAuditScope(session, input)) {
    return notVerifiable('INITIAL_LOAD_AFTER_LOAD', emptyEvidence(given), OUTSIDE_AUDIT_SCOPE_DETAIL);
  }
  const preparation = await prepareTarget(session, roll, effectiveDeadlineAtMs, inOpenedState, notePhase, input.noteCover);
  const candidate = roll.candidate;
  if (preparation.status === 'STOPPED') {
    return preparation.outcome;
  }
  if (!nested) {
    notePhase?.('FREEZE');
    await activateFreezeBeforeDeadline(session, input.freezeActivationTimeoutMs ?? CONTEXT_CLOSE_TIMEOUT_MS);
  }
  notePhase?.('PRESS');

  hovered = preparation.status === 'PREPARED' && preparation.candidateId !== candidate.candidateId ? { from: candidate, candidateId: preparation.candidateId } : null;
  const rediscoveryWork = await awaitBrowserWork(async () => inOpenedState((await discoverInteractionCandidates(session.page)).candidates), effectiveDeadlineAtMs);
  if (rediscoveryWork.status === 'PENDING_AT_DEADLINE' || remaining() === 0) {
    return deadlineBeforeClick(emptyEvidence(candidate));
  }
  // DEF-373: 候補を見つけた画面と違う文書（誤りの画面・別の URL・範囲の外）と、凍結で止めた作用のある読み込みでは、ほかの候補を決めない。
  if (input.rollCall?.sameDocument(session.page.url()) === true && !movedOutsideAuditScope(session, input) && !hasFreezeEvent(session.ledger.snapshot())) {
    // 乙で、区画の中になかった候補は決めない（自分の読み込みで、甲も見る）。
    roll.confirm(rediscoveryWork.value, regional === undefined);
  }
  // 下準備を終えた場合は、下準備の handle で読んだ、hover の後の同じ要素の候補の ID を目印にして探し直す（R5 の N-4）。
  // hover で文字が変わる対象は、同じ要素でも、凍結の前の探索とは別の候補の ID になるためである。受け入れの判定は、この後に行う。
  // DEF-335: 同じ ID の候補が 2 つ以上あれば、Passive で見つけたときと数が同じときだけ、同じ順番の候補を押す。hover で ID が変わった対象は、順番では対応させない
  // （ID の変わった候補が 1 つだけのときだけ押す）。
  if (!nested) {
    rememberLoadedControls(loadedControls, rediscoveryWork.value);
  }
  const expected: InteractionCandidateIdentity = preparation.status === 'PREPARED' && preparation.candidateId !== candidate.candidateId
    ? { candidateId: preparation.candidateId }
    : candidate;
  const match = matchInteractionCandidate(rediscoveryWork.value, expected);
  // DEF-379: 確かめる候補が、記録と同じ区画の中になければ、再現したとは言えない。
  if (match.status !== 'FOUND' && regional !== undefined) {
    const seen = matchInteractionCandidate(targetSeen, expected).status;
    return notVerifiable('TRAIL_NOT_REPRODUCED', emptyEvidence(candidate, match.status), seen === 'FOUND' ? 'REGION_DIFFERS' : `TARGET_${seen}`);
  }
  if (match.status === 'MISSING') {
    return notVerifiable('CANDIDATE_IDENTITY_NOT_REDISCOVERED', emptyEvidence(candidate, 'MISSING'));
  }
  if (match.status !== 'FOUND') {
    return notVerifiable('CANDIDATE_IDENTITY_AMBIGUOUS', emptyEvidence(candidate, 'AMBIGUOUS'));
  }
  const before = match.candidate;
  const resolutionWork = await awaitBrowserWork(
    () => resolveInteractionCandidateHandle(session.page, before.ordinal),
    effectiveDeadlineAtMs,
    disposeLateResolvedHandle(session),
  );
  if (resolutionWork.status === 'PENDING_AT_DEADLINE') {
    return deadlineBeforeClick(emptyEvidence(before));
  }
  const resolution = resolutionWork.value;
  if (resolution.status !== 'FOUND') {
    return notVerifiable('TARGET_HANDLE_NOT_RESOLVED', emptyEvidence(before, 'MISSING'));
  }
  const targetReference = resolution.reference;

  try {
    // DEF-374・DEF-375: 押す直前の候補の要素と、見えている要素（開いた先で、押下が変えなかった物と変わった部分を見分ける。読むだけ。開いた先を受け取る口があるとき
    // だけ）。M-1: 安全の判定・覆いの判定と、押下の間には入れない。
    if (input.afterVerified !== undefined) {
      elements.pressedElementId = targetReference.backendNodeId;
      elements.before = await candidateElementsUntil(session.page, null, beforePressReadDeadlineAtMs(effectiveDeadlineAtMs));
      elements.shown = await readUntil(
        () => readShownElements(session.page, targetReference.handle), beforePressReadDeadlineAtMs(effectiveDeadlineAtMs), { release: async (late) => { if (late !== null) await releaseHandle(late, session.ledger); } },
      );
    }
    const resolvedSnapshotWork = await awaitBrowserWork(
      () => inspectInteractionCandidateHandle(targetReference, before.ordinal),
      effectiveDeadlineAtMs,
    );
    if (resolvedSnapshotWork.status === 'PENDING_AT_DEADLINE' || remaining() === 0) {
      return deadlineBeforeClick(emptyEvidence(before));
    }
    const resolvedSnapshot = resolvedSnapshotWork.value;
    if (resolvedSnapshot.status !== 'CONNECTED') {
      return notVerifiable('TARGET_DISCONNECTED_BEFORE_ADMISSION', emptyEvidence(before, 'MISSING'));
    }
    // DEF-335: 1 つの要素の読み取りは同じ ID の数を知らないので、探し直したときの順番と数を付ける。
    const resolvedCandidate = freezeInteractionCandidate({ ...resolvedSnapshot.candidate, ...(before.identityOccurrence === undefined ? {} : { identityOccurrence: before.identityOccurrence }) });
    // click の前の、対象の状態（候補の事実、対象自身の属性、親の details の開閉）。click の後の 1 回の観測と比べる（設計書 2026-09-23 4.4.1、SPEC-5）。
    // 下準備で hover をした後に取るので、hover による変化は、前後の差に出ない。
    const observationBeforeClick: TargetObservation = Object.freeze({
      candidate: resolvedCandidate,
      attributes: resolvedSnapshot.attributes,
      detailsOpen: resolvedSnapshot.detailsOpen,
    });
    if (resolvedCandidate.candidateId !== before.candidateId) {
      return notVerifiable('TARGET_CHANGED_DURING_EXACT_NODE_RESOLUTION', emptyEvidence(before));
    }
    const exactAdmission = classifyInteractionCandidate(resolvedCandidate, 'PUBLIC', roll.forms);
    if (exactAdmission.action === 'REJECT') {
      return rejectedOutcome(session.ledger, resolvedCandidate, exactAdmission.reason);
    }
    // 凍結の前に下準備をしていない対象（凍結の後に現れた要素など）は、押さない。
    if (preparation.status !== 'PREPARED') {
      return notVerifiable('TARGET_NOT_SCROLL_PREPARED', emptyEvidence(resolvedCandidate));
    }
    // REV-SD の I-1: 押す直前に、main frame の URL を見直す（範囲の外へ移った page では押さない）。
    if (movedOutsideAuditScope(session, input)) {
      return notVerifiable('INITIAL_LOAD_AFTER_LOAD', emptyEvidence(resolvedCandidate), OUTSIDE_AUDIT_SCOPE_DETAIL);
    }

    // AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.3）: 押す前に見えていたモーダルの小窓（読むだけ。要求を足さない）。読めなければ、
    // 小窓が開いたことを根拠にしない。
    const modalsBeforeWork = await awaitBrowserWork(() => readOpenModalDialogKeys(session.page, effectiveDeadlineAtMs), effectiveDeadlineAtMs);
    const modalsBefore = modalsBeforeWork.status === 'SETTLED' ? modalsBeforeWork.value : null;
    // DEF-294（REV-AUD2）: 押す前に、対象がほかの表示に覆われていないかを確かめる（押す前の hit-test の部品。操作さがしの `COVERED_BY_OTHER` と同じ考え）。
    // 覆われていれば押さずに理由を残す（押せるようになるのを待ち続けない）。中心だけが覆われていれば、届く四隅の点を押す。読めなければ今までどおり押す。
    const hitWork = await awaitBrowserWork(() => submitterHitOf(session.page, targetReference.backendNodeId), effectiveDeadlineAtMs);
    const hit = hitWork.status === 'SETTLED' ? hitWork.value : null;
    // DEF-387: 画面の外のままなら（hover で外へ出たなど）、どこに置き直しても見える面積がないかを読み、なければ押さない。
    const outside = hit?.kind === 'UNKNOWN' && hit.cause === 'OFFSCREEN' && await outsideViewportIn(session, targetReference, effectiveDeadlineAtMs);
    const unpressable = outside ? 'TARGET_OUTSIDE_VIEWPORT' : unpressableReasonOf(hit);
    if (unpressable !== null) {
      await noteCoverIn(session, targetReference, effectiveDeadlineAtMs, unpressable, input.noteCover);
      return notVerifiable(unpressable, emptyEvidence(resolvedCandidate));
    }
    const clickPosition = hit?.kind === 'REACHABLE' ? hit.position : undefined;
    const clickBudgetMs = remaining();
    if (clickBudgetMs === 0) {
      return deadlineBeforeClick(emptyEvidence(resolvedCandidate));
    }
    let clickFailure: { readonly error: unknown } | null = null;
    // SPEC-5（設計書 2026-11-14 5.1）: 押した後は、ページの落ち着き（落ち着きの待ちの唯一の部品 `waitForPageSettled` と口ごとの静まり）を待ってから、
    // 1 回だけ観測する。見張りの口がないとき（利用者が期限を指定したとき）も同じく待つ（期限で終わる）。押した後の要求の口ごとの事実は、落ち着きの待ちの
    // ためだけに数える（要求は増やさない。要求ごとの記録は持たない。設計者の判断 2026-11-11）。落ち着かないまま見張りが終えたら、session が閉じられて、
    // この後の観測が失敗する（見張りの理由の NOT_VERIFIABLE になる）。
    const network = DataActivityCollector.attach(session.page);
    // DEF-318（設計書 2.2 章）: 押下が main frame の文書を替えたか（Guard は、許可 Origin への移動だけを通す。止めた移動は記録が残り、凍結の事象で決まる）。
    let documentReplaced = false;
    const onDocumentReplaced = (): void => { documentReplaced = true; };
    session.page.on('domcontentloaded', onDocumentReplaced);
    // DEF-318（設計書 2.2 章）: 押す前に Guard が見分けていた同一サイトの窓の数（押下が開こうとした窓だけを数える）。
    const sameSitePopupsBefore = sameSitePopupCountOf(session);
    try {
      try {
        await targetReference.handle.click({ timeout: clickBudgetMs, ...(clickPosition === undefined ? {} : { position: clickPosition }) });
      } catch (error) {
        clickFailure = Object.freeze({ error });
      }
      if (clickFailure === null) {
        notePhase?.('SETTLE');
        await waitForPageSettled(session.page, {
          deadlineAtMs: effectiveDeadlineAtMs,
          ...(input.settlePacing ?? PAGE_SETTLING_PACING),
          ...(input.progress === undefined ? {} : { progress: input.progress }),
          dataActivity: () => network.dataRequestActivity(),
        });
      }
    } finally {
      network.detach();
      session.page.off('domcontentloaded', onDocumentReplaced);
    }
    notePhase?.('OBSERVE');
    if (hasFreezeEvent(session.ledger.snapshot())) {
      return outcome('BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED', null, emptyEvidence(resolvedCandidate));
    }
    // DEF-318（設計書 2.2 章）: 押下が同一サイトの別の画面へ移ったら、その時点で観察を終える（移った後の文書で読み取りの観察をしない）。移動を変化として VERIFIED に
    // する。移動の先は、呼び出し側が `postInteractionUrl` と辺で扱う。
    if (clickFailure === null && documentReplaced) {
      return outcome('VERIFIED', 'OBSERVABLE_STATE_CHANGED', null, Object.freeze({
        ...matchedPreInteractionEvidence(resolvedCandidate),
        changedFields: Object.freeze([NAVIGATED_SAME_SITE_CHANGED_FIELD]),
      }));
    }

    // 押した後の 1 回の観測。保持した要素が切断されていれば、探し直して、置き換えか削除かを記録する（同じ要素とは確かめられない）。
    // 期限までに観測を終えられなければ、観測の結果を持たない（null）。
    let observed: InteractionChangeEvidence | null = null;
    // 保持した対象が切断された場合の詳細（切断の後の identityStatus の値）。
    let identityLossDetail: string | null = null;
    try {
      const retainedSnapshotWork = await awaitBrowserWork(
        () => inspectInteractionCandidateHandle(targetReference, resolvedCandidate.ordinal),
        effectiveDeadlineAtMs,
      );
      if (retainedSnapshotWork.status === 'SETTLED') {
        const retainedSnapshot = retainedSnapshotWork.value;
        if (retainedSnapshot.status === 'CONNECTED') {
          // AUD-2（5.3）: 押した後に見えるモーダルの小窓（押す前になかった小窓が見えるようになった事実も根拠にする。読むだけ）。
          const modalsAfterWork = modalsBefore === null
            ? null
            : await awaitBrowserWork(() => readOpenModalDialogKeys(session.page, effectiveDeadlineAtMs), effectiveDeadlineAtMs);
          const modalsAfter = modalsAfterWork?.status === 'SETTLED' ? modalsAfterWork.value : null;
          // 対象の位置と大きさの変化は、根拠にしない（`collectInteractionChangeEvidence` は `boundingBox` を数えない）。属性は、ARIA の状態と
          // `open` と class の名前だけを根拠にする（SPEC-5。前はタブだけに当てた決まりを、全部の候補に当てる）。
          const difference = targetStateDifference(observationBeforeClick, retainedSnapshot);
          elements.changedClasses = difference.changedClassNames ?? [];
          observed = collectInteractionChangeEvidence(resolvedCandidate, retainedSnapshot.candidate, {
            difference,
            ...(modalsBefore === null || modalsAfter === null ? {} : { modalDialogs: { before: modalsBefore, after: modalsAfter } }),
          });
        } else {
          const liveCandidatesWork = await awaitBrowserWork(
            () => discoverInteractionCandidates(session.page),
            effectiveDeadlineAtMs,
          );
          if (liveCandidatesWork.status === 'SETTLED') {
            observed = collectDisconnectedInteractionEvidence(resolvedCandidate, liveCandidatesWork.value.candidates);
            identityLossDetail = observed.identityStatus;
          }
        }
      }
    } catch (error) {
      if (hasFreezeEvent(session.ledger.snapshot())) {
        return outcome('BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED', null, emptyEvidence(resolvedCandidate));
      }
      throw error;
    }
    const observedEvidence = observed ?? emptyEvidence(resolvedCandidate);
    if (hasFreezeEvent(session.ledger.snapshot())) {
      return outcome('BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED', null, observedEvidence);
    }
    if (clickFailure !== null) {
      return clickFailureOutcome(clickFailure.error, observedEvidence);
    }
    // DEF-318（設計書 2.2 章）: 押下が同一サイトの新しい窓を開こうとしたら、その事実を変化として VERIFIED にする（窓の URL は Guard が止めた要求として Ledger に
    // 残る。窓は中身を読み込まずに、今の決まりで Context とともに閉じる）。ほかに観察できた変化があれば、あわせて残す。
    if (sameSitePopupCountOf(session) > sameSitePopupsBefore) {
      const base = observed ?? matchedPreInteractionEvidence(resolvedCandidate);
      return outcome('VERIFIED', 'OBSERVABLE_STATE_CHANGED', null, Object.freeze({
        ...base,
        changedFields: Object.freeze([...base.changedFields, POPUP_SAME_SITE_CHANGED_FIELD]),
      }));
    }
    if (observed === null) {
      return notVerifiable('DEADLINE_DURING_POST_CONDITION_OBSERVATION', observedEvidence);
    }
    if (identityLossDetail !== null) {
      return notVerifiable('RETAINED_IDENTITY_LOST', observed, identityLossDetail);
    }
    return observed.changedFields.length > 0
      ? outcome('VERIFIED', 'OBSERVABLE_STATE_CHANGED', null, observed)
      : notVerifiable('NO_OBSERVABLE_CHANGE', observed);
  } finally {
    await disposeRetainedHandleUntil(session, targetReference.handle, effectiveDeadlineAtMs);
  }
}

export async function auditInteraction(input: InteractionAuditInput): Promise<InteractionAuditResult> {
  if (typeof input.sessionFactory !== 'function') {
    throw new Error('An owner-managed interaction session factory is required');
  }
  positiveFiniteInteger(input.navigationTimeoutMs, 'Interaction navigation timeout');
  positiveFiniteInteger(input.timeoutMs, 'Interaction timeout');
  const sessionOpenTimeoutMs = input.sessionOpenTimeoutMs ?? SESSION_OPEN_TIMEOUT_MS;
  positiveFiniteInteger(sessionOpenTimeoutMs, 'Interaction session open timeout');
  positiveFiniteInteger(input.freezeActivationTimeoutMs ?? CONTEXT_CLOSE_TIMEOUT_MS, 'Interaction freeze activation timeout');
  positiveFiniteInteger(input.cleanupTimeoutMs ?? input.timeoutMs, 'Interaction cleanup timeout');
  const { releaseLateSessionFailure } = input;
  if (releaseLateSessionFailure !== undefined && typeof releaseLateSessionFailure !== 'function') {
    throw new Error('The receiver of late interaction session failures must be a function');
  }
  if (input.afterTargetLoad !== undefined && typeof input.afterTargetLoad !== 'function') {
    throw new Error('The receiver of the interaction target load observation must be a function');
  }
  if (!Number.isFinite(input.deadlineAtMs)) {
    throw new Error('Interaction deadline must be finite');
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL(input.targetUrl);
  } catch {
    throw new Error('Interaction target URL must be absolute');
  }
  if (!isHttpProtocol(targetUrl.protocol)) {
    throw new Error('Interaction target URL must use HTTP(S)');
  }
  const candidate = freezeInteractionCandidate(input.candidate);
  const viewport = immutableViewport(input.viewport);
  // 読み込みの期限。Interaction の期限（`timeoutMs`）は、読み込みと初期描画の後に数え始める（R6 の I-2）。
  const navigationDeadlineAtMs = deadlineWithinTimeoutAtMs(input.deadlineAtMs, input.navigationTimeoutMs);
  if (navigationDeadlineAtMs <= SYSTEM_CLOCK.now()) {
    throw new Error('Interaction deadline has already expired');
  }

  // session の作成は、候補の予算の中（読み込みの期限と、今から `sessionOpenTimeoutMs` 後の早い方）で待つ（DEF-008）。
  // 期限の中の失敗は、今までどおり、そのまま投げる。期限を過ぎた場合は NOT_VERIFIABLE を返し、遅れて届いた session は閉じ、
  // 遅れて届いた失敗は受け取る口に渡す（Context を持つ失敗の Context は、呼び出し側が閉じる）。
  const sessionOpenDeadlineAtMs = deadlineWithinTimeoutAtMs(navigationDeadlineAtMs, sessionOpenTimeoutMs);
  input.notePhase?.('CONTEXT');
  const opened = await awaitBrowserWork(
    () => input.sessionFactory(viewport),
    sessionOpenDeadlineAtMs,
    closeLateSession,
    (error) => releaseLateSessionFailure?.(error),
  );
  if (opened.status === 'PENDING_AT_DEADLINE') {
    return sessionOpenDeadlineResult(candidate);
  }
  const session = opened.value;
  // L5: 進みの見張りの口があれば、隔離した page の変化に印を付け、見張りが終えたら session を閉じて待ちを終わらせる（閉じる処理の失敗は、後片付けが記録する）。
  const { progress } = input;
  const detachProgress = progress === undefined ? (): void => undefined : attachPageProgressSignals(session.page, progress);
  // DEF-294: 見張りが始めた閉じる処理は 1 回だけで、後片付けの最初の試みは、閉じ直さずにその結果を見る（同じ owner の閉じる処理を 2 回走らせない。
  // 前は、閉じ終えた owner を後片付けが閉じ直し、`already closed` の失敗を違反として記録していた）。
  let watchEndClose: Promise<void> | null = null;
  const closeOnWatchEnd = (): void => {
    watchEndClose ??= session.close();
    void watchEndClose.catch(() => undefined);
  };
  if (progress !== undefined) {
    if (progress.signal.aborted) {
      closeOnWatchEnd();
    } else {
      progress.signal.addEventListener('abort', closeOnWatchEnd, { once: true });
    }
  }
  const endProgress = (): void => {
    progress?.signal.removeEventListener('abort', closeOnWatchEnd);
    detachProgress();
  };
  let classifiedWork: ClassifiedWorkOutcome;
  const loadedControls = new Set<string>();
  const roll = new InteractionRollCall(candidate, input.rollCall, input.readOnlyForms ?? null);
  const elements: PressedElements = { before: null, pressedElementId: null, shown: null, changedClasses: [] };
  try {
    classifiedWork = await executeInteraction(session, input, roll, navigationDeadlineAtMs, loadedControls, elements);
  } catch (error) {
    classifiedWork = outcome('EXECUTION_FAILED', 'EXECUTION_FAILED', interactionFailureDetail(error), emptyEvidence(roll.candidate));
  }
  // L5: 見張りが終えて、確かめを終えられなかった（NOT_VERIFIABLE・EXECUTION_FAILED。閉じた session で失敗した）操作は、見張りの理由にする。確かめ終えた結果
  // （VERIFIED）・安全の判定（REJECTED_UNSAFE・BLOCKED_BY_SAFETY）は変えない（凍結の失敗の fail-closed は、閉じた session のまま変わらない）。
  const stageEnd = interactionStageEndReasonOf(progress?.signal);
  if (stageEnd !== null && (classifiedWork.work.status === NOT_VERIFIABLE_STATUS || classifiedWork.work.status === 'EXECUTION_FAILED')) {
    classifiedWork = notVerifiable(stageEnd, classifiedWork.work.evidence);
  }
  // COV-4 の区切り 3: 操作の後の文書の URL（文書が替わらずに URL が変わったら、巡回の辺にする）。閉じた session からは読まない。
  let postInteractionUrl: string | undefined;
  if (!session.isClosed()) {
    try {
      postInteractionUrl = session.page.url();
    } catch {
      postInteractionUrl = undefined;
    }
  }
  // COV-4 の区切り 3（設計者の判断 2026-11-10）: 確かめ終えた（VERIFIED）操作で開いた状態に、呼び出し側が今の段を当てる（凍結したままの page。読み込み直さない）。
  // 当てる処理の失敗は、操作の結果を変えない（呼び出し側が自分の記録に残す）。
  // DEF-318（設計書 2.2 章）: 同一サイトの別の画面へ移った押下は、移った後の文書を開いた状態として点検しない。
  const navigatedAway = classifiedWork.work.evidence.changedFields.includes(NAVIGATED_SAME_SITE_CHANGED_FIELD);
  if (
    classifiedWork.work.status === 'VERIFIED' && !navigatedAway && input.afterVerified !== undefined && !session.isClosed() && progress?.signal.aborted !== true
  ) {
    try {
      // REV-375 の I-4: 押した後の読み取りの間も、見張りの終わりで session を閉じ、読み取りを待つのをやめる（固まったページで待ち続けない）。
      const { signal } = progress ?? {};
      const afterElements = elements.before === null ? null : await candidateElementsUntil(session.page, elements.pressedElementId, input.deadlineAtMs, signal);
      const { shown } = elements;
      const changes = shown === null ? null : await readUntil(() => changedTargetsSince(session.page, shown), input.deadlineAtMs, { signal });
      const trailFacts = await trailPressFactsOf(session, classifiedWork.work.evidence, afterElements?.candidates, elements.changedClasses, input.deadlineAtMs, signal);
      // REV-375 の M-9: 押す直前に見えていた要素への参照は、もう要らないので放す（待たない。放せなくても、session を閉じれば消える）。
      if (shown !== null) void releaseHandle(shown, session.ledger);
      endProgress();
      if (!session.isClosed() && signal?.aborted !== true) {
        await input.afterVerified(session.page, {
          loadedControls, after: classifiedWork.work.evidence.after, changes,
          unchanged: unchangedCandidatesOf(elements.before, afterElements, afterElements?.pressedElementId ?? null, input.notePressChange),
          trailFacts,
        });
      }
    } catch {
      // 開いた状態の監査の失敗で、後片付けを止めない。
    }
  }
  endProgress();
  input.notePhase?.('CLEANUP');

  // Q12（B-02）: 後片付けで違反を記録したか（結果を `OWNER_CLOSE_SAFETY_FAILURE` にする）。
  let cleanupViolation = false;
  // 最新の閉じる処理の異常の、lifecycle の理由（コードと詳細）。異常がなければ null。
  let latestCleanupAnomalyReason: { readonly reason: InteractionLifecycleReasonCode; readonly reasonDetail: string | null } | null =
    null;
  let lastCloseRejected = false;
  let lastCloseError: unknown;
  let latestCleanupAnomaly: InteractionCleanupFailure['anomaly'] = 'FULFILLED_NON_TERMINAL';
  let attemptsStarted = 0;
  const cleanupStartedAtMs = SYSTEM_CLOCK.now();
  // L5: 後片付けの期限は、操作の期限から切り離せる（`cleanupTimeoutMs`。省略は操作の期限）。
  const cleanupTimeoutMs = input.cleanupTimeoutMs ?? input.timeoutMs;
  const cleanupDeadlineAtMs = cleanupStartedAtMs + cleanupTimeoutMs;
  const firstAttemptDeadlineAtMs = cleanupStartedAtMs + Math.floor(cleanupTimeoutMs / 2);
  // DEF-417（改訂 1。ユーザーの判断 2026-12-03）・B-03（2026-12-03「許した送信は数えない」）: 後片付けの期限切れ・やり直しの不調（4 種）は控え、終える時に
  // 内部の不調として記録する（DEF-418 の分け方の表。点検の Run では Run を止めない）。最初の不調の時点から後に、方針の外の通過（Guard が記録した違反。表の
  // `STOP_RUN`。Run はその違反で止まる）があれば、その確かめを安全の失敗にする。方針で許した読み取りでない送信が通ったら、その数を不調の記録に残す。
  const pendingAnomalies: HeldCleanupAnomalyCode[] = [];
  let violationsAtFirstAnomaly = 0;
  let sendsCountedUntil = 0;
  const noteCleanupAnomaly = (code: HeldCleanupAnomalyCode): void => {
    if (pendingAnomalies.length === 0) {
      violationsAtFirstAnomaly = session.ledger.invariantViolationCount;
      sendsCountedUntil = passedNonReadSendsOf(session);
    }
    pendingAnomalies.push(code);
  };
  // B-03: 前に数えた時点から後に、方針で許した読み取りでない送信が通っていれば、その数を記録する（B-04: 手放した後に閉じ終えたときも、ここで数え直す）。
  const recordAllowedSendsSinceAnomaly = (): void => {
    if (pendingAnomalies.length === 0) return;
    const sends = passedNonReadSendsOf(session);
    if (sends === sendsCountedUntil) return;
    session.ledger.recordInvariantViolation({
      code: 'INTERACTION_OWNER_CLEANUP_ALLOWED_SENDS_PASSED',
      message: `${String(sends - sendsCountedUntil)} non-read send(s) allowed by the policy passed after a cleanup trouble`,
    });
    sendsCountedUntil = sends;
  };
  const settleCleanupAnomalies = (closedLate: boolean): void => {
    if (pendingAnomalies.length === 0) return;
    cleanupViolation ||= session.ledger.invariantViolationCount > violationsAtFirstAnomaly;
    for (const code of pendingAnomalies) session.ledger.recordInvariantViolation({ code, message: OWNER_CLEANUP_ANOMALY_MESSAGES[code] });
    recordAllowedSendsSinceAnomaly();
    if (closedLate) session.ledger.recordInvariantViolation({ code: 'INTERACTION_OWNER_CLOSED_LATE', message: INTERACTION_OWNER_CLOSED_LATE_MESSAGE });
  };
  const finishClosed = (): InteractionAuditResult => {
    settleCleanupAnomalies(true);
    const lifecycle = closedLifecycle(latestCleanupAnomalyReason?.reason ?? null, latestCleanupAnomalyReason?.reasonDetail ?? null);
    const finalSafety = session.ledger.snapshot();
    const finalOutcome = finalizeInteractionOutcome(classifiedWork, cleanupViolation, finalSafety);
    return Object.freeze({
      candidateId: roll.candidate.candidateId,
      ...identityFieldsOf(roll.candidate),
      status: finalOutcome.status,
      reason: finalOutcome.reason,
      reasonDetail: finalOutcome.reasonDetail,
      evidence: classifiedWork.work.evidence,
      work: classifiedWork.work,
      lifecycle,
      notVerifiableKind: finalOutcome.notVerifiableKind,
      safety: finalSafety,
      ...(postInteractionUrl === undefined ? {} : { postInteractionUrl }),
      frozenReadRequests: frozenReadRequestsOf(session),
      ...(input.rollCall === undefined ? {} : { rollCall: roll.result }),
    });
  };
  const throwCleanupFailure = (
    kind: InteractionCleanupFailure['kind'],
  ): never => {
    const deadlineReached = SYSTEM_CLOCK.now() >= cleanupDeadlineAtMs;
    noteCleanupAnomaly(kind === 'DEADLINE_EXCEEDED' ? 'INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED' : 'INTERACTION_OWNER_CLEANUP_RETRY_EXHAUSTED');
    // 閉じきれていない Context は、呼び出し側がこれ以上使わず、`abandoned` で後で閉じ直す（B-04）。
    settleCleanupAnomalies(false);
    const lifecycle = nonTerminalLifecycle(
      latestCleanupAnomalyReason?.reason ?? 'OWNER_CLOSE_NON_TERMINAL',
      latestCleanupAnomalyReason?.reasonDetail ?? null,
    );
    const finalSafety = session.ledger.snapshot();
    const cleanup: InteractionCleanupFailure = Object.freeze({
      kind,
      attemptsStarted,
      deadlineAtMs: cleanupDeadlineAtMs,
      deadlineReached,
      anomaly: latestCleanupAnomaly,
      lastCloseRejected,
      lastCloseError,
    });
    throw new InteractionOwnerCleanupError({
      session,
      candidateId: roll.candidate.candidateId,
      work: classifiedWork.work,
      lifecycle,
      safety: finalSafety,
      lastCloseRejected,
      lastCloseError,
      cleanup,
      abandoned: abandonedSessionOf(session, pendingClose, recordAllowedSendsSinceAnomaly),
    });
  };
  // DEF-423: 決着していない close があれば、やり直しは close を呼び直さず、その約束を残りの期限まで待ち直す（呼び直すと factory の閉じる手順が 2 本並び、
  // 先の手順が手放した Context で後の手順が投げて、違反 `INTERACTION_OWNER_CLOSE_FAILED` になる）。
  let pendingClose: Promise<CloseSettlement> | null = null;
  for (let attempt = 0; attempt < INTERACTION_OWNER_CLOSE_ATTEMPT_LIMIT; attempt += 1) {
    lastCloseRejected = false;
    lastCloseError = undefined;
    attemptsStarted += 1;
    const attemptDeadlineAtMs = attempt === 0 ? firstAttemptDeadlineAtMs : cleanupDeadlineAtMs;
    const startedClose = attempt === 0 ? watchEndClose : null;
    const settlement: Promise<CloseSettlement> = pendingClose
      ?? (startedClose === null ? containedCloseSettlement(session) : settlementOf(startedClose));
    const closeSettlement = await observeCloseUntil(settlement, attemptDeadlineAtMs);
    pendingClose = closeSettlement.status === 'TIMED_OUT' ? settlement : null;
    if (closeSettlement.status === 'REJECTED') {
      lastCloseRejected = true;
      lastCloseError = closeSettlement.error;
      cleanupViolation = true;
      latestCleanupAnomaly = 'REJECTED';
      latestCleanupAnomalyReason = Object.freeze({
        reason: 'OWNER_CLOSE_FAILED',
        reasonDetail: interactionFailureDetail(closeSettlement.error),
      });
      session.ledger.recordInvariantViolation({
        code: 'INTERACTION_OWNER_CLOSE_FAILED',
        message: interactionFailureMessage(closeSettlement.error, OWNER_CLOSE_FAILURE_FALLBACK_MESSAGE),
      });
    } else if (closeSettlement.status === 'TIMED_OUT') {
      latestCleanupAnomaly = 'TIMED_OUT';
      latestCleanupAnomalyReason = Object.freeze({ reason: 'OWNER_CLOSE_TIMED_OUT', reasonDetail: null });
      noteCleanupAnomaly('INTERACTION_OWNER_CLOSE_TIMED_OUT');
    }

    const terminal = session.isClosed();
    if (closeSettlement.status === 'FULFILLED' && !terminal) {
      latestCleanupAnomaly = 'FULFILLED_NON_TERMINAL';
      latestCleanupAnomalyReason = Object.freeze({ reason: 'OWNER_CLOSE_NON_TERMINAL', reasonDetail: null });
      noteCleanupAnomaly('INTERACTION_OWNER_CLOSE_NON_TERMINAL');
    }
    if (terminal) {
      return finishClosed();
    }
    if (attempt === 0) {
      await yieldMacrotask();
      if (session.isClosed()) {
        return finishClosed();
      }
      if (SYSTEM_CLOCK.now() >= cleanupDeadlineAtMs) {
        throwCleanupFailure('DEADLINE_EXCEEDED');
      }
    }
  }

  return throwCleanupFailure(
    SYSTEM_CLOCK.now() >= cleanupDeadlineAtMs ? 'DEADLINE_EXCEEDED' : 'ATTEMPT_BUDGET_EXHAUSTED',
  );
}
