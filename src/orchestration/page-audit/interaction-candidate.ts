/**
 * Q37f（A-01）: Interaction の候補 1 つを、隔離した Context（Isolated Interaction Context）で確かめる段（読み込み・押下・後片付け）と、候補に渡す期限。
 * Page Auditor から分けた（振る舞いは同じ）。Passive の部品とは共通にしない。
 */

import { AUDIT_SEND_PAGE_LEAVE_TIMEOUT_MS } from '../../browser/context-factory.js';
import type { MainFrameLoadObservation } from '../../browser/main-frame-load.js';
import type { AuditConfig, Viewport } from '../../config/types.js';
import type { Clock } from '../../core/clock.js';
import { isHttpErrorOrNonStandardStatus } from '../../core/http-status.js';
import { INTERACTION_CLEANUP_ALLOWANCE_MS, INTERACTION_TIMEOUT_COUNT_PER_CANDIDATE } from '../../core/limits.js';
import type { NormalizedHttpUrlEvidence } from '../../core/evidence-types.js';
import type { ObservationWindows } from '../../core/observation-windows.js';
import { progressWatchEndReason, watchProgress, type ProgressSignals, type ProgressWatchEnd } from '../../core/progress-watch.js';
import { OPEN_ENDED_STAGE_MS } from '../../core/stage-deadline.js';
import { NAVIGATED_SAME_SITE_CHANGED_FIELD } from '../../evidence/interaction-collector.js';
import type { PressChangeNote } from '../../interaction/discover-candidates.js';
import type { InteractionPressStep, OpenedPressFacts, SettlePacing } from '../../interaction/isolated-auditor.js';
import type { CoverFacts } from '../../interaction/submission-probe.js';
import type { InteractionCandidate, ReadOnlyFormPress } from '../../safety/interaction-policy.js';
import type { ResolvedPassiveSessionDeadlines } from '../passive-session-open.js';
import type { SiteUnavailabilityStage } from '../site-availability.js';
import type {
  AuditInteractionInput,
  AuditInteractionOutcome,
  AuditLoadPorts,
  AuditView,
  InteractionCandidateOutcome,
} from './audit-ports.js';
import type { AuditWatch } from './audit-watch.js';
import { noteOpenedStateNotAudited } from './interaction-opened-state.js';
import type { PressEnd } from './interaction-press-log.js';
import type { InteractionRollCallPort } from './interaction-target.js';
import { closeFailureReasons, SESSION_FAILURE_LABELS } from './session-failure-reasons.js';
import type { CollectionState } from './viewport-state.js';

/** 候補 1 つの段が使う、Page Auditor の口（Run で同じもの）。 */
export interface InteractionCandidateContext {
  /** RB-10: 監査の読み込みの口（`auditInteraction`）。 */
  readonly ports: AuditLoadPorts;
  readonly config: AuditConfig;
  readonly clock: Clock;
  /** session の作成と終了の期限（DEF-008）。 */
  readonly deadlines: ResolvedPassiveSessionDeadlines;
  /** RB-2: 観察の窓の一式（後片付けの期限）。 */
  readonly windows: ObservationWindows;
  /** L0・L1: 見張りと待ち（Run の時間の上限・見張りの設定）。 */
  readonly watch: AuditWatch;
  /** SD-2: 読み込んだ画面の URL が点検の範囲の外か（省略は判定しない）。 */
  readonly isOutsideAuditScope: ((url: string) => boolean) | undefined;
  /** R12-U7: 見るだけの GET の form のボタンを押す範囲（公開の Run だけ。`null` は押さない）。 */
  readonly readOnlyForms: ReadOnlyFormPress | null;
}

/** Interaction の各候補の読み込みの段階の名前（不調を検知した段階。`SITE_UNAVAILABILITY_STAGES` の1つ）。 */
const INTERACTION_STAGE: Extract<SiteUnavailabilityStage, 'interaction'> = 'interaction';

/**
 * L14（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6 の L14）: 利用者が期限を指定していないときに、Interaction の部品（`auditInteraction`。
 * `src/interaction/isolated-auditor.ts`）に渡す、部品の中の期限（ms）。部品は正の整数を求めるので、前の値を名前つきで渡す。部品の中の期限の撤廃は L5
 * （表 A の T11・T21）。設定の `crawl.navigationTimeoutMs`・`crawl.interactionTimeoutMs` を指定したときは、その値を渡す。
 */
const INTERACTION_COMPONENT_NAVIGATION_TIMEOUT_MS = 30_000;

/**
 * L5（設計者の判断 2026-11-10）: 利用者が `crawl.interactionTimeoutMs` を指定していないときの、Interaction の後片付け（owner の close）の期限（ms）。BeakSight
 * 自身の処理の守り（Safety Ledger の不変条件の違反に結び付く）なので、操作の期限から切り離して残す。
 * Q12（B-02）: 値は今の閉じ方から決める（前の固定の 3 秒は L5 の時点の閉じ方の値で、最初の close の期限 1.5 秒が、その後に足した離れる手順と待ちだけで
 * 尽きていた）。最初の close の期限（この半分。`auditInteraction`）に、ページを離れる移動の上限（`AUDIT_SEND_PAGE_LEAVE_TIMEOUT_MS`）、離れた後の待ち
 * （観察の窓の `beforeClose.auditSendCloseSettleMs`。RB-4b・SD-2 で押す前の Context も待つ）、Context と page を閉じる処理の余裕
 * （`INTERACTION_CLEANUP_ALLOWANCE_MS`）が収まる。
 */
export const interactionCleanupTimeoutMs = (windows: ObservationWindows): number =>
  2 * (AUDIT_SEND_PAGE_LEAVE_TIMEOUT_MS + windows.beforeClose.auditSendCloseSettleMs + INTERACTION_CLEANUP_ALLOWANCE_MS);

/** Interaction の部品に渡す期限（`openEnded` は、利用者が操作の期限を指定していない＝期限を置かず、L0 の進みの見張りで終える）。 */
export interface InteractionTimeouts {
  readonly openEnded: boolean;
  readonly navigationTimeoutMs: number;
  readonly timeoutMs: number;
  readonly cleanupTimeoutMs: number;
}

/** RB-2: 押した後の落ち着きの待ち方（観察の窓の一式の `pageSettle` から。本番の入口は一式を渡さないので本番の値）。 */
export const interactionSettlePacingOf = (windows: ObservationWindows): SettlePacing =>
  Object.freeze({ pollIntervalMs: windows.pageSettle.pollIntervalMs, stableWindowMs: windows.pageSettle.stableWindowMs });

/**
 * Interaction の部品に渡す期限（読み込み・操作・後片付け）。L5（INV-LIMITS の表 A の T11・T21）: 利用者が `crawl.interactionTimeoutMs` を指定していないときは、
 * 操作と読み込みの期限を置かない（`OPEN_ENDED_STAGE_MS`。読み込みは `crawl.navigationTimeoutMs` を指定していればその値）。後片付けは
 * `interactionCleanupTimeoutMs`（観察の窓の一式 `windows` から）。指定したときは、今までどおりその値で終える（後片付けも同じ値）。
 */
export function interactionTimeoutsOf(config: AuditConfig, windows: ObservationWindows): InteractionTimeouts {
  const { interactionTimeoutMs, navigationTimeoutMs } = config.crawl;
  if (interactionTimeoutMs === undefined) {
    return {
      openEnded: true,
      navigationTimeoutMs: navigationTimeoutMs ?? OPEN_ENDED_STAGE_MS,
      timeoutMs: OPEN_ENDED_STAGE_MS,
      cleanupTimeoutMs: interactionCleanupTimeoutMs(windows),
    };
  }
  return {
    openEnded: false,
    navigationTimeoutMs: navigationTimeoutMs ?? INTERACTION_COMPONENT_NAVIGATION_TIMEOUT_MS,
    timeoutMs: interactionTimeoutMs,
    cleanupTimeoutMs: interactionTimeoutMs,
  };
}

/**
 * 候補1つを `auditInteraction` で監査する。`InteractionOwnerCleanupError` の場合は、エラーが保持する session を、閉じ直す口で
 * 1回だけ、`INTERACTION_CLEANUP_ALLOWANCE_MS` を上限に閉じ直し、エラーが保持する Safety の snapshot と閉じ直す口を返す（設計書 4.5.8。閉じきれなければ、
 * ページの終わりにもう一度閉じ直す。B-04）。
 * session を作る処理が `ContextConstructionError` を投げた場合は、Guard がまだ Context を閉じていなければ閉じてから、投げ直す。
 * エラーが持つ Ledger は、閉じた後の snapshot を INTERACTION の Safety の記録に加える（Guard が Context を閉じていた場合も含む）。
 * 閉じる処理の失敗は、場面 `interaction-context-close` の理由として記録する（設計書 4.3、4.5.5、R14 の I2、R14r の Important-1・Minor-3）。
 * 候補の対象のページの読み込みの観測は、受け口で受け取り、サイトの不調を判定して記録する（サイトが応答しないときに Run を止める
 * 設計書 2.1、3.1）。`index` は、確かめた候補の順の番号（候補の発見の順で 0 から。DEF-373: 点呼で選んだ候補）を返す。
 */
export async function auditInteractionCandidate(
  context: InteractionCandidateContext,
  url: NormalizedHttpUrlEvidence,
  candidate: InteractionCandidate,
  index: () => number,
  viewportSize: Viewport,
  deadlineAtMs: number,
  sink: Pick<CollectionState, 'reasons' | 'safety' | 'siteUnavailability' | 'view'>,
  afterVerified?: AuditInteractionInput['afterVerified'],
  nested?: Pick<AuditInteractionInput, 'trailFacts'> & { readonly pressTrail: readonly InteractionPressStep[]; readonly verifyTrail: (view: AuditView) => Promise<boolean> },
  rollCall?: InteractionRollCallPort,
  measured?: Pick<PressEnd, 'changes' | 'phases' | 'cover' | 'loadWait'>,
  /** DEF-408: 覆われて押さなかったときの、覆った要素の事実の受け口（測りの記録の入切によらず渡す）。 */
  noteCover?: (facts: CoverFacts) => void,
): Promise<InteractionCandidateOutcome> {
  const deadlines = context.deadlines;
  let targetLoad: MainFrameLoadObservation | null = null;
  // DEF-373: 読み込んだ文書が候補を見つけた画面と同じときだけ、ほかの候補を決める（失敗・誤りの応答・不調・別の URL へ移った読み込みでは決めない。入れ子は、押し直した
  // 結果が記録と同じことを確かめている）。
  const expectedUrl = sink.view.url();
  const sameDocument = (loadedUrl: string): boolean => {
    const load = targetLoad as MainFrameLoadObservation | null;
    return load !== null && load.navigationOutcome === 'OK' && load.httpStatus !== null && !isHttpErrorOrNonStandardStatus(load.httpStatus)
      && sink.siteUnavailability.detected === null && (nested !== undefined || loadedUrl === expectedUrl);
  };
  const { openEnded, navigationTimeoutMs, timeoutMs, cleanupTimeoutMs } = interactionTimeoutsOf(context.config, context.windows);
  let openedGiven = false;
  const audit = (progress: ProgressSignals | undefined): Promise<AuditInteractionOutcome> => context.ports.auditInteraction({
    targetUrl: url,
    candidate,
    viewport: viewportSize,
    navigationTimeoutMs,
    timeoutMs,
    cleanupTimeoutMs,
    deadlineAtMs,
    settlePacing: interactionSettlePacingOf(context.windows),
    // session の作成と、凍結の失敗の後の無効化を、期限付きで待つ（DEF-008。Task 18 の前の整理の設計書 4.4）。凍結を待つ処理は、
    // Context を閉じる処理を待つので、その期限（`contextCloseTimeoutMs`）を使う。L5（T21）: 利用者が期限を指定していなければ、凍結の待ちは見張りに任せる
    // （凍結できないまま見張りが終えたら session を閉じる。fail-closed は変わらない）。
    sessionOpenTimeoutMs: deadlines.sessionOpenTimeoutMs,
    freezeActivationTimeoutMs: openEnded ? OPEN_ENDED_STAGE_MS : deadlines.contextCloseTimeoutMs,
    afterTargetLoad: (observation) => {
      targetLoad = observation;
      sink.siteUnavailability.observe(INTERACTION_STAGE, observation);
    },
    ...(progress === undefined ? {} : { progress }),
    ...(afterVerified === undefined ? {} : {
      afterVerified: (view: AuditView, facts: OpenedPressFacts): Promise<void> => {
        openedGiven = true;
        return afterVerified(view, facts);
      },
    }),
    ...(measured === undefined ? {} : {
      notePressChange: (note: PressChangeNote): void => { measured.changes.push(note); },
      notePhase: measured.phases.enter,
      loadWait: measured.loadWait,
    }),
    ...(measured === undefined && noteCover === undefined ? {} : {
      noteCover: (facts: CoverFacts): void => {
        if (measured !== undefined) {
          measured.cover = facts;
        }
        noteCover?.(facts);
      },
    }),
    ...(rollCall === undefined ? {} : {
      rollCall: { candidates: rollCall.candidates, position: rollCall.position, admit: rollCall.admit, sameDocument },
    }),
    // COV-4 の区切り 3: 入れ子の候補は、開いた状態まで押し直してから確かめる。
    ...(nested === undefined ? {} : nested),
    // REV-SD の I-1: 隔離した page が範囲の外へ移っていたら押さない。
    ...(context.isOutsideAuditScope === undefined ? {} : { isOutsideAuditScope: context.isOutsideAuditScope }),
    readOnlyForms: context.readOnlyForms,
  }, deadlines, () => context.clock.now() + INTERACTION_CLEANUP_ALLOWANCE_MS);
  const watch: { end: ProgressWatchEnd | null } = { end: null };
  const outcome = await watchedInteraction(context.watch, openEnded, audit, (end) => { watch.end = end; });
  // REV-375 2 回目の M-1: 押した後の読み取りの間に見張りが終え、開いた状態を受け取れなかった（同一サイトの別の画面へ移った押下は、開いた状態がない）。
  if (afterVerified !== undefined && watch.end !== null && !openedGiven && outcome.kind === 'AUDITED' && outcome.result.status === 'VERIFIED'
    && !outcome.result.evidence.changedFields.includes(NAVIGATED_SAME_SITE_CHANGED_FIELD)) {
    noteOpenedStateNotAudited(sink.reasons, progressWatchEndReason('opened-state', watch.end));
  }
  if (outcome.kind === 'CONSTRUCTION_FAILED') {
    // Guard が Context を閉じた場合も、エラーが持つ Ledger を含める（R14r の Important-1）。口が閉じた後の snapshot を受ける。
    sink.reasons.push(...closeFailureReasons(outcome.closeFailures, SESSION_FAILURE_LABELS.interactionContextClose));
    sink.safety.interactionSnapshots.push({ snapshot: outcome.safety, candidateIndex: index() });
    throw outcome.error;
  }
  return outcome;
}

/**
 * L5（T11・T21）: 利用者が操作の期限を指定していなければ、候補 1 つを、隔離した page を見張る進みの見張りで包む（幅の走査と同じ形）。見張りが終えたら、部品が
 * session を閉じて `NOT_VERIFIABLE`（`STAGE_*`）を返すので、その結果を待つ。Run の時間の上限は、候補の期限（`deadlineAtMs`）が守る。
 */
async function watchedInteraction(
  watch: Pick<AuditWatch, 'options'>,
  openEnded: boolean,
  audit: (progress: ProgressSignals | undefined) => Promise<AuditInteractionOutcome>,
  onWatchEnd: (end: ProgressWatchEnd) => void,
): Promise<AuditInteractionOutcome> {
  if (!openEnded) {
    return audit(undefined);
  }
  let running: Promise<AuditInteractionOutcome> | undefined;
  const watched = await watchProgress((signals) => {
    running = audit(signals);
    return running;
  }, { ...watch.options(), runDeadlineAtMs: null });
  if (watched.status === 'FULFILLED') {
    return watched.value;
  }
  if (watched.status === 'REJECTED') {
    throw watched.reason;
  }
  if (running === undefined) {
    throw new Error('the interaction candidate did not start before the progress watch ended');
  }
  onWatchEnd(watched.end);
  return running;
}

/**
 * 次の Interaction の候補の期限（設計書 4.5.7。計算はここだけで行う）。「候補の開始の時刻（間隔の待ちの後）+ 候補1つの予算」とする（候補1つの予算は、
 * `navigationTimeoutMs` と、`interactionTimeoutMs` の2倍の和。部品の中の期限で、L5 の範囲）。L1: 段階の期限は撤廃した。予算の全体が Run の時間の上限に
 * 収まらない場合だけ、`null`（そこで止める）を返す。
 */
export function interactionCandidateDeadline(
  context: Pick<InteractionCandidateContext, 'config' | 'windows' | 'watch'>,
  candidateStartedAtMs: number,
): number | null {
  const { openEnded, navigationTimeoutMs, timeoutMs } = interactionTimeoutsOf(context.config, context.windows);
  // L5: 利用者が操作の期限を指定していなければ、候補の予算を置かない（Run の時間の上限だけ。見張りが終える）。
  if (openEnded) {
    return context.watch.openEndedAtMs();
  }
  const candidateBudgetMs = navigationTimeoutMs + timeoutMs * INTERACTION_TIMEOUT_COUNT_PER_CANDIDATE;
  const deadlineAtMs = candidateStartedAtMs + candidateBudgetMs;
  return context.watch.runDeadlineAtMs === undefined || deadlineAtMs <= context.watch.runDeadlineAtMs ? deadlineAtMs : null;
}
