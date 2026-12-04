/**
 * Q37b（A-01）: 1 つのビューポートの監査の状態の型（集める段の状態 `CollectionState`、セッションの切れ・サイトの不調・Safety の記録・通知の枠の事実、
 * 幅の走査の控え、監査した開いた状態）。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { MainFrameLoadObservation } from '../../browser/main-frame-load.js';
import type { Viewport } from '../../config/types.js';
import type {
  EvidenceCapture,
  EvidenceId,
  EvidencePayloadByType,
  EvidenceRecord,
  EvidenceStateId,
  IncompleteReason,
  IncompleteReasonCode,
  PageId,
  ViewportProfile,
} from '../../core/contracts.js';
import type {
  LayoutCollectionResult,
  NormalizedHttpUrlEvidence,
  NotificationOverlayEvidence,
  OpenedStateEvidence,
  StressNotificationOverlayEvidence,
} from '../../core/evidence-types.js';
import type { NetworkCollectorHandle } from '../../evidence/network-collector.js';
import type { PressChangeNote, UnchangedInteractionCandidate } from '../../interaction/discover-candidates.js';
import type { InteractionPressStep } from '../../interaction/isolated-auditor.js';
import type { NotificationDismissalProgress } from '../../interaction/notification-overlay.js';
import type { SafetyLedger, SafetyLedgerSnapshot } from '../../safety/safety-ledger.js';
import type { InteractionCandidate } from '../../safety/interaction-policy.js';
import type { SessionLossNavigationObserver, SessionLossNavigationRecord } from '../authenticated-run.js';
import type { OpenedTrailState } from '../opened-state.js';
import {
  SITE_UNAVAILABLE_SKIP_REASON,
  siteUnavailabilityOf,
  siteUnavailableStageDetail,
  type SiteUnavailability,
  type SiteUnavailabilityStage,
} from '../site-availability.js';
import type { PacingWaitWindow } from '../visible-pacing-wait.js';
import type { AuditView } from './audit-ports.js';
import type { PendingRecheck } from './recheck.js';
import type { RecordEvidence } from './screenshots.js';
import type { AttemptStage, StageRunner } from './stage-runner.js';

/**
 * 違反を検出したため、始めなかった監査の理由のコード（Task 19 の前の整理の設計書 4.5。C18f）。
 * 幅の走査と Interaction の段階の理由の `detail` にも、同じ文字列を使う。
 */
export const SAFETY_VIOLATION_ABORT_CODE: Extract<IncompleteReasonCode, 'SAFETY_VIOLATION_ABORT'> = 'SAFETY_VIOLATION_ABORT';

/**
 * 1 つのビューポートで、セッションの切れを検知した段階（T25c）。最初の 1 つだけを持つ。DEF-138: `source` は、証拠を組み立てるための、判定した読み込みの
 * page と Context と経路の記録（Context を閉じた後に、factory が読んだ状態の名前と合わせて組み立てる）。
 * DF-3: `stage` は場所の印の段階の部分（`sessionLossStageDetailOf`。読み込みの直後は `passive`・`stress-layout`、後の時機は `passive:settled` など）。
 */
export interface ViewportAuthSessionLoss {
  stage: string | null;
  source: SessionLossSource | null;
}

/** DF-3: このビューポートで読み込んだ page（Passive と、幅の走査の各幅）。決めた時機に、セッションの切れを確かめ直すために、読み込んだ順に持つ。 */
export interface SessionLossLoad {
  readonly stage: Extract<SiteUnavailabilityStage, 'passive' | 'stress-layout'>;
  readonly view: AuditView;
  /** DEF-138: 経路の記録（認証つきの Run だけ）。ビューポートの Context を閉じる前に外す。 */
  readonly route: SessionLossNavigationObserver | null;
}

/** DEF-138: セッションの切れを判定した読み込みの、証拠の材料（値は持たない。page と Context は閉じた後に読む）。 */
export interface SessionLossSource {
  readonly view: AuditView;
  readonly navigation: SessionLossNavigationRecord | null;
}

/** 検知したサイトの不調（サイトが応答しないときに Run を止める設計書 3.1）。`detail` の組み立ては `site-availability.ts` が行う。 */
export interface DetectedSiteUnavailability {
  /** 不調を検知した段階。 */
  readonly stage: SiteUnavailabilityStage;
  /** 判定の結果（`siteUnavailabilityOf` が返したもの）。 */
  readonly unavailability: SiteUnavailability;
}

/**
 * 1つのビューポートで、最初に検知したサイトの不調を1つだけ持つ（サイトが応答しないときに Run を止める設計書 3.1）。
 * Passive、幅の走査、Interaction の読み込みの観測を受け取り、`siteUnavailabilityOf` で判定する（判定は site-availability.ts だけが持つ）。
 * 最初に検知したときだけ、ビューポートの理由 `SITE_UNAVAILABLE`（`detail` は `<段階>:<判定の詳細>`）を1件加える。後で検知した不調は
 * 記録しない（同じビューポートの理由は1件だけである）。
 */
export class ViewportSiteUnavailability {
  readonly #reasons: IncompleteReason[];
  #detected: DetectedSiteUnavailability | null = null;

  constructor(reasons: IncompleteReason[]) {
    this.#reasons = reasons;
  }

  /** 最初に検知した不調。検知していなければ `null`。 */
  get detected(): DetectedSiteUnavailability | null {
    return this.#detected;
  }

  /**
   * `stage` の読み込みの観測を判定する。不調で、まだ検知していなければ、記録して理由を加える。この観測が不調なら真を返す。
   */
  observe(stage: SiteUnavailabilityStage, observation: MainFrameLoadObservation): boolean {
    const unavailability = siteUnavailabilityOf(observation);
    if (unavailability === null) {
      return false;
    }
    if (this.#detected === null) {
      this.#detected = Object.freeze({ stage, unavailability });
      this.#reasons.push(Object.freeze({ code: SITE_UNAVAILABLE_SKIP_REASON.code, detail: siteUnavailableStageDetail(stage, unavailability) }));
    }
    return true;
  }
}

/**
 * 1つのビューポートの Safety の記録。Safety の Evidence は、この順に作る（設計書 4.5.2 の手順6）。
 * - `passiveLedgers`: Passive の Context の Ledger（Context を作れた場合だけ）
 * - `interactionSnapshots`: Interaction の候補ごとの、隔離した Context の Ledger の snapshot（Desktop だけ）。
 *   `auditInteraction` が Context を閉じた後に取ったものである。
 * - `stressLedgers`: 幅の走査のセッションの Ledger（Desktop だけ）
 * BN-a（設計書 `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.1 の 4）: Interaction の snapshot は候補の番号（候補の発見の順で 0 から）と、
 * 幅の走査の Ledger はその幅と組にして持つ（safety の Evidence の読み込みの印 `load` に写す。Evidence の並びに頼らない）。
 */
export interface ViewportSafetySources {
  readonly passiveLedgers: SafetyLedger[];
  readonly interactionSnapshots: { readonly snapshot: SafetyLedgerSnapshot; readonly candidateIndex: number }[];
  /** SWR: 大きさを変えて回した Context は、走査した幅の一覧（`widths`。走査の順に足す）も持つ。 */
  readonly stressLedgers: { readonly ledger: SafetyLedger; readonly width: number; readonly widths?: readonly number[] }[];
  /**
   * DEF-236: 前の画面を見せたまま読み込みの間隔を待った Ledger の、待ちの範囲（Passive と幅の走査の Context）。その範囲の事象は、safety の Evidence には残すが、
   * Rule の入力から除く（`withoutPacingWaitEvents`）。
   */
  readonly pacingWaits: Map<SafetyLedger, PacingWaitWindow>;
}

/**
 * DEF-191: Desktop の Context を閉じた後に回す幅の走査の控え。`primary` は Desktop の主の形（layout の Evidence の `primary`）。L1: 走査に残す時間の控え
 * （`budgetMs`）は撤廃した。
 */
export interface DeferredStressSweep {
  readonly primary: EvidencePayloadByType['layout']['primary'];
  /** AUD-2a: 主の形を測った段の、集めた状態と時刻（幅の走査の後に包む layout の Evidence に付ける）。 */
  readonly primaryCapture: EvidenceCapture | null;
  /** AUD-2b・2d の指示書の 3: Desktop の読み込みの状態 ID（幅の走査の各幅の結果に付ける）。 */
  readonly stateId: EvidenceStateId;
  /** L14: Desktop の page の CSS の media query の境目の両側の幅（`breakpointSideWidthsOf`）。 */
  readonly breakpointWidths: readonly number[];
  /** DUP: 幅の走査をするか（偽なら、走査をせずに主の形だけを記録する。`pageAuditStagesOf`）。 */
  readonly sweep: boolean;
}

/** DEF-210（設計書 3.2・3.3・3.6）: 1 つのビューポートの通知の枠の事実。 */
export interface ViewportNotification {
  overlay: NotificationOverlayEvidence | null;
  beforeDismissal: LayoutCollectionResult | null;
  readonly stress: StressNotificationOverlayEvidence[];
}

/** fix round 2（設計書 3.2.1 の 4）: 閉じる押下の移動を止めたビューポートの理由。 */
export const NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON: IncompleteReason = Object.freeze({ code: 'NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED', detail: null });

/** fix round 2（設計書 3.2.1 の 6）: 期限で打ち切ったときの事実（途中の結果があれば、打ち切りの印つきで残す。なければ読めなかった）。 */
export const notificationOverlayAfterTimeout = (progress: NotificationDismissalProgress): NotificationOverlayEvidence =>
  (progress.current === null ? UNREADABLE_NOTIFICATION_OVERLAY : Object.freeze({ ...progress.current, truncated: true }));

/** DEF-210: 期限までに通知の枠の処理が戻らなかったときの事実（読めなかった）。 */
export const UNREADABLE_NOTIFICATION_OVERLAY: NotificationOverlayEvidence = Object.freeze({
  readStatus: 'FAILED', frames: Object.freeze([]), pressCount: 0, navigated: false, truncated: false,
});

/** 記録する事実があるか（読めなかったか、枠を見つけた）。読めて枠がなければ、Evidence に項目を足さない（前の Evidence の形のまま）。 */
export const hasNotificationFacts = (overlay: NotificationOverlayEvidence): boolean => overlay.readStatus === 'FAILED' || overlay.frames.length > 0;

export interface CollectionState {
  readonly url: NormalizedHttpUrlEvidence;
  readonly pageId: PageId;
  readonly profile: ViewportProfile;
  /** RB-10: 監査する page（口の page）。 */
  readonly view: AuditView;
  readonly viewportSize: Viewport;
  readonly allowedQueryParameters: ReadonlySet<string>;
  readonly performanceInstalled: boolean;
  readonly network: NetworkCollectorHandle;
  /** 再試行の前の試行なら、その試行の番号（スクリーンショットを `retry-<番号>` に置く。DEF-007）。そうでなければ `null`。 */
  readonly screenshotRetryAttempt: number | null;
  readonly reasons: IncompleteReason[];
  /** このビューポートの Evidence（`record` が末尾に足す。DEF-327: Interaction の段が、後に回した候補の記録を候補の順に並べ直す）。 */
  readonly evidence: EvidenceRecord[];
  readonly safety: ViewportSafetySources;
  /** このビューポートで最初に検知したサイトの不調。幅の走査と Interaction の読み込みの観測も、ここで判定して記録する（設計書 3.1）。 */
  readonly siteUnavailability: ViewportSiteUnavailability;
  /** このビューポートで最初に検知したセッションの切れ（T25c）。幅の走査の各幅の読み込みの後にも確かめて記録する。 */
  readonly authSessionLoss: ViewportAuthSessionLoss;
  /** DF-3: このビューポートで読み込んだ page（Passive と、幅の走査の各幅。読み込んだ順）。幅の走査は、読み込んだ幅を加える。 */
  readonly sessionLossLoads: SessionLossLoad[];
  /** DEF-191: Desktop の幅の走査を、Context を閉じた後に回すための控え（`#collect` が書き、`#auditViewport` が閉じた後に読む）。 */
  readonly deferredStressSweep: { value: DeferredStressSweep | null };
  /** DEF-210: このビューポートの通知の枠の事実（`#auditViewport` が作り、閉じる処理と幅の走査が書き、layout の Evidence に入れる）。 */
  readonly notification: ViewportNotification;
  /** AUD-6c: 収集の前に、scroll の段でページを縦に動かして確かめたか（性能の記録の、測る前の操作）。 */
  readonly scrolled: boolean;
  /** EV-1: scroll の段の前に読んだ LCP（読まなかった・読めなかったときは `undefined`）。 */
  readonly lcpBeforeScroll?: Awaited<ReturnType<AuditView['readLcpBeforeScroll']>>;
  /** Evidence を包んで残す。AUD-2a: `capture` を省略すると、直前に終えた段の集めた状態と時刻を付ける。 */
  readonly record: RecordEvidence;
  /** 段階を実行する（`AttemptStage`）。 */
  readonly attempt: AttemptStage;
  readonly stages: StageRunner;
  /** AUD-2a: 直前に終えた段の、集めた状態と時刻（`attempt` が残す。段を始めていなければ `null`）。 */
  readonly currentCapture: () => EvidenceCapture | null;
  /** AUD-2d: 落ち着いた後の確かめ直しの結果（`#collect` が書き、Rule の評価の後に `#auditViewport` が指摘と比べる）。 */
  readonly recheck: { value: PendingRecheck | null };
  /** COV-4 の区切り 3: このビューポートで監査した開いた状態（Rule の評価の段で、開いた状態ごとに評価する）。 */
  readonly openedStates: PendingOpenedState[];
  /** AUD-2a: この読み込みの状態 ID。 */
  readonly stateId: EvidenceStateId;
}

/** DEF-390 の 2・DEF-421: 開いた状態で覆われていると読めた候補の、記録のなぜ（DEF-389 の `why`。DTIME で数える）。 */
export type CoveredWhy = 'COVERED_READ' | 'COVERED_READ:PRESS_APPEARED';

/** COV-4 の区切り 3: 監査した開いた状態（Rule の評価の段で、その状態の記録だけで評価し、操作の記録の除いた数を書き直す）。 */
export interface PendingOpenedState {
  /** その状態の確かめ直し（AUD-2d・2e。集めなかったら `null`）。 */
  readonly recheck: PendingRecheck | null;
  /** 入れ子の開いた状態: 読み込みの後、この状態まで押す押下の並び（この状態を開いた押下を含む）。 */
  readonly trail: readonly InteractionPressStep[];
  /** 入れ子の開いた状態: この状態の中で見つけた操作の候補（幅優先で広げる。同じ構造の状態は空）。 */
  readonly candidates: readonly InteractionCandidate[];
  /** DEF-374: この状態を開いた押下が変えなかった候補。 */
  readonly unchanged: readonly UnchangedInteractionCandidate[];
  /** DEF-389: 変わらない候補に入れなかったわけ（測りの記録が切なら、ない）。 */
  readonly pressChanges?: readonly PressChangeNote[];
  /** DEF-335 の I-1: 押し直した後に同じ状態かを確かめる鍵（開く中身の digest を入れない）。 */
  readonly replayKey: string;
  /** DEF-335 の I-1: この状態の読み込みで、押す前からあった、開く中身の分からない候補の `aria-controls`。 */
  readonly loadedControls: ReadonlySet<string>;
  /** DEF-390: 見つけた候補の場所（読めなければ `null`）と、監査の最後に、ほかの表示に覆われていると読めた候補。 */
  readonly places: ReadonlyMap<string, string> | null;
  /** DEF-421: 値は、記録のなぜ（DEF-389。覆いが押下で現れた物として記録した物は `COVERED_READ:PRESS_APPEARED`）。 */
  readonly covered: ReadonlyMap<InteractionCandidate, CoveredWhy>;
  /** DEF-341: この状態までの押した並びの開いた状態（この状態を含む）。 */
  readonly trailStates: readonly OpenedTrailState[];
  /** その状態を開いた操作の記録の ID。 */
  readonly interactionEvidenceId: EvidenceId;
  readonly openedState: OpenedStateEvidence;
  /** その状態の記録の ID（DOM・layout・axe・フォーカスの確かめ・画像）。 */
  readonly evidenceIds: readonly EvidenceId[];
}
