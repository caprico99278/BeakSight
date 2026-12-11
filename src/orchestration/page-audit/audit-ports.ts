/**
 * Q37（A-01）: Page Auditor の監査の読み込みの口の型（RB-10）。本物は `playwrightAuditLoadPortsOf`（`src/orchestration/audit-load-ports.ts`）が作り、
 * テストだけが偽の口を渡す。口は判定しない（段の順・理由・止め方は Page Auditor に残る）。
 */

import type { controlledScroll } from '../../browser/controlled-scroll.js';
import type { waitForPageSettled } from '../../browser/page-settling.js';
import type { Viewport } from '../../config/types.js';
import type { EvidenceId, EvidenceCaptureScrollPosition, EvidencePayloadByType } from '../../core/contracts.js';
import type { ResizedStressLayoutOptions, StressLayoutOptions } from '../../evidence/layout-collector.js';
import type { InteractionAuditInput } from '../../interaction/isolated-auditor.js';
import type { DialogFocusCheckOptions } from '../../interaction/dialog-focus-check.js';
import type { SessionLossEvidenceInput } from '../authenticated-run.js';
import type { attachPageProgressSignals } from '../../browser/page-progress-signals.js';
import type { LayoutEvidence, StressLayoutEvidence, DialogFocusEvidence } from '../../core/evidence-types.js';
import type { discoverLinks } from '../../browser/discover-links.js';
import type { collectAccessibilityEvidence } from '../../evidence/accessibility-collector.js';
import type { CollectorHandle } from '../../evidence/collector-handle.js';
import type { collectDomEvidence } from '../../evidence/dom-collector.js';
import type { collectLayoutEvidence, collectResizedStressLayout, collectStressLayout } from '../../evidence/layout-collector.js';
import type { checkSequentialTab, collectFocusChecks } from '../../evidence/focus-check-collector.js';
import type { readMediaQueryConditionTexts, readPageFrame, readStyleSources } from '../../evidence/media-query-widths.js';
import type { DataActivityCollector, NetworkCollectorHandle } from '../../evidence/network-collector.js';
import type { PerformanceCollector } from '../../evidence/performance-collector.js';
import type { captureAsIs, checkScrollableRegions, revealAndCapture } from '../../evidence/reveal-and-capture.js';
import type { captureScreenshots, captureViewportScreenshot } from '../../evidence/screenshot-collector.js';
import type { dismissNotificationFrames, readCandidatePlaces } from '../../interaction/notification-overlay.js';
import type { discoverInteractionCandidates } from '../../interaction/discover-candidates.js';
import type {
  AbandonedInteractionSession,
  readCoveredCandidates,
  readSameCoverCandidates,
  InteractionAuditResult,
  OpenedPressFacts,
} from '../../interaction/isolated-auditor.js';
import type { pageLoadFactsOf } from '../../safety/passive-request-guard.js';
import type { SafetyLedger, SafetyLedgerSnapshot } from '../../safety/safety-ledger.js';
import type { SessionLossNavigationObserver } from '../authenticated-run.js';
import type { navigatePage } from '../page-navigation.js';
import type { AuditScopeJudge, AuditScopeWatch } from '../../safety/audit-scope-watch.js';
import type { PassiveSessionCloseFailure } from '../passive-session-close.js';
import type { ResolvedPassiveSessionDeadlines } from '../passive-session-open.js';
import type { PacingWaitOptions, PacingWaitWindow } from '../visible-pacing-wait.js';
import type { AuditDocumentLeftCause } from '../stress-width-end.js';
import type { StressSessionOptions } from '../stress-session.js';

/**
 * Page Auditor が呼ぶ collector と Link の抽出と、Interaction の候補の発見。既定は本番の関数で、テストでは一部を差し替えて
 * 例外や PARTIAL を起こせる。差し替えは呼び出しの口を変えるだけで、Link の抽出の入口（`discoverLinks`）、候補の発見の入口
 * （`discoverInteractionCandidates`）や collector の判断を別に持つものではない。
 */
export interface PageAuditCollectors {
  readonly collectDomEvidence: typeof collectDomEvidence;
  readonly collectLayoutEvidence: typeof collectLayoutEvidence;
  readonly collectStressLayout: typeof collectStressLayout;
  /** SWR: 1 回だけ読み込み、幅ごとに大きさだけを変えて回す幅の走査。 */
  readonly collectResizedStressLayout: typeof collectResizedStressLayout;
  readonly collectAccessibilityEvidence: typeof collectAccessibilityEvidence;
  readonly performance: Pick<PerformanceCollector, 'installBeforeNavigation' | 'collect' | 'readBeforeScroll'>;
  readonly captureScreenshots: typeof captureScreenshots;
  /** AUD-3d: 1 枚の viewport の画像を撮る部品（幅の走査の幅と、落ち着いた後の確かめ直しの段）。 */
  readonly captureViewportScreenshot: typeof captureViewportScreenshot;
  /** AUD-4d: 画面の外の、フォーカスできる要素のフォーカスの確かめ。 */
  readonly collectFocusChecks: typeof collectFocusChecks;
  readonly discoverLinks: typeof discoverLinks;
  readonly discoverInteractionCandidates: typeof discoverInteractionCandidates;
  /** DEF-210（設計書 `2026-11-06-beaksight-notification-overlay-design.md` 3.2・3.4）: 通知の枠を閉じる・隠す部品。 */
  readonly dismissNotificationFrames: typeof dismissNotificationFrames;
}

/** RB-10: 先頭の引数の page を結んだ関数の型（監査の読み込みの口は page を見せない）。 */
export type PageBound<F> = F extends (page: never, ...rest: infer R) => infer O ? (...rest: R) => O : never;

/**
 * RB-10（再構築の設計書 2 章 1・3 章。plan 2 章の 9）: 監査の読み込みの口が見せる、読み込んだ 1 つの page への操作（Passive の page・幅の走査の各幅・開いた状態）。
 * 本物は `playwrightAuditLoadPortsOf` が page に結んで作り、テストだけが偽の口を渡す。口は判定しない（段の順・理由・止め方は Page Auditor に残る）。
 * Guard の事実（`loadFacts`・`pressNavigations`・`documentLeftCause`・`ledger`）は、Context を閉じた後も読める。
 */
export interface AuditView {
  /** main frame の URL（`page.url()`）。 */
  readonly url: () => string;
  readonly isClosed: () => boolean;
  /** viewport の幅（なければ `null`）。 */
  readonly viewportWidth: () => number | null;
  /** 段の例外のときの理由（`pageFailureReason`）。 */
  readonly failureReason: () => string;
  /** 描画プロセスの crash の事象を受ける。外す関数を返す。 */
  readonly onCrash: (listener: () => void) => () => void;
  /** AUD-2a: 段を終えたときの URL と位置。 */
  readonly captureLocation: () => Promise<CaptureLocation>;
  readonly attachProgressSignals: PageBound<typeof attachPageProgressSignals>;
  readonly waitForSettled: PageBound<typeof waitForPageSettled>;
  readonly controlledScroll: PageBound<typeof controlledScroll>;
  readonly readMediaQueryConditionTexts: PageBound<typeof readMediaQueryConditionTexts>;
  /** DEF-403: 家族の鍵に入れる、CSS と script の出どころ（読むだけ。読めなければ `null`）。 */
  readonly readStyleSources: PageBound<typeof readStyleSources>;
  /** 同じ型の画面は 1 件だけ詳しく点検する: 型の印に入れる、文書の骨組み（読むだけ。読めなければ `null`）。 */
  readonly readPageFrame: PageBound<typeof readPageFrame>;
  readonly attachDataActivity: PageBound<typeof DataActivityCollector.attach>;
  readonly collectDomEvidence: PageBound<typeof collectDomEvidence>;
  readonly collectLayoutEvidence: PageBound<typeof collectLayoutEvidence>;
  readonly collectAccessibilityEvidence: PageBound<typeof collectAccessibilityEvidence>;
  readonly collectPerformance: PageBound<PerformanceCollector['collect']>;
  /** EV-1・R12-U5: scroll の段の前の LCP・CLS・スクロールの位置（`PerformanceCollector.readBeforeScroll`）。 */
  readonly readBeforeScroll: PageBound<PerformanceCollector['readBeforeScroll']>;
  readonly captureScreenshots: PageBound<typeof captureScreenshots>;
  readonly captureViewportScreenshot: PageBound<typeof captureViewportScreenshot>;
  readonly collectFocusChecks: PageBound<typeof collectFocusChecks>;
  /** EV-2: 対象まで動かして測り直して撮る部品（`revealAndCapture`）と、動かさずに測って撮る部品（`captureAsIs`。フォーカスの確かめ）。 */
  readonly revealAndCapture: PageBound<typeof revealAndCapture>;
  readonly captureAsIs: PageBound<typeof captureAsIs<EvidenceId>>;
  /** EV-4: 横にスクロールする領域の、キーボードの実操作（`checkScrollableRegions`）。 */
  readonly checkScrollableRegions: PageBound<typeof checkScrollableRegions>;
  /** AUD-3: 通常の Tab の確かめ（`checkSequentialTab`。キーを押す期間は、この page の Guard の口）。 */
  readonly checkSequentialTab: PageBound<typeof checkSequentialTab>;
  /** FRET: 窓を開くボタンの確かめ（`checkDialogFocus`。キーを押す期間は、この page の Guard の口）。 */
  readonly checkDialogFocus: (options: Omit<DialogFocusCheckOptions, 'keyPressGuard'>) => Promise<DialogFocusEvidence>;
  readonly discoverLinks: PageBound<typeof discoverLinks>;
  readonly discoverInteractionCandidates: PageBound<typeof discoverInteractionCandidates>;
  readonly dismissNotificationFrames: PageBound<typeof dismissNotificationFrames>;
  /**
   * REV-AUD2 の I-1: 開いた状態がモーダルのとき、小窓の中の操作の候補の番号（モーダルでなければ null。`readModalCandidateOrdinals`）。DEF-397: `changed`（押下で
   * 変わった部分の selector）を渡すと、印のないモーダルでも、画面いっぱいの幕の後ろの候補を除く。
   */
  readonly readModalCandidateOrdinals: (deadlineAtMs: number, changed?: readonly string[] | null) => Promise<readonly number[] | null>;
  /** DEF-374 の I-1・DEF-387: 開いた状態でもまだ覆われている・画面の外にある候補（`readCoveredCandidates`。置き直すので、その page の監査のいちばん最後に読む）。 */
  readonly readCoveredCandidates: PageBound<typeof readCoveredCandidates>;
  /** DEF-408: 前の状態と同じ位置で、同じ固定の物に今も覆われている候補（`readSameCoverCandidates`。scroll を動かすので、その page の監査のいちばん最後に読む）。 */
  readonly readSameCoverCandidates: PageBound<typeof readSameCoverCandidates>;
  /** DEF-390: 操作の候補の場所（`readCandidatePlaces`。読むだけ）。 */
  readonly readCandidatePlaces: PageBound<typeof readCandidatePlaces>;
  /** DEF-129・DEF-225: Guard が数えた文書の読み込みの事実（`pageLoadFactsOf`）。 */
  readonly loadFacts: () => ReturnType<typeof pageLoadFactsOf>;
  /** fix round 3: 押す期間に Guard が見た移動とポップアップの数（`notificationPressNavigationsOf`。RB-14a: 移動は止めずに数える）。 */
  readonly pressNavigations: () => number;
  /** RB-14a: 押す期間に Guard が止めずに数えた移動の行き先（`notificationPressNavigationTargetsOf`。セッションの切れの判定に使う）。 */
  readonly pressNavigationTargets: () => readonly string[];
  /** C・DEF-250 の c: page を使うのをやめる原因（その page の Ledger の記録で見る）。 */
  readonly documentLeftCause: (navigated: boolean) => AuditDocumentLeftCause | null;
  /** REV-SD の I-1: main frame の移動を見張り、点検の範囲の外へ移ったかを答える（`watchAuditScope`。判定がなければ見張らない）。読み込みの前に付ける。 */
  readonly watchAuditScope: (isOutside: AuditScopeJudge | undefined, requestedUrl: string) => AuditScopeWatch;
  /** その page の Context の Ledger（Guard が閉じた Context では投げうる）。 */
  readonly ledger: () => SafetyLedger;
  /** DEF-138: factory が残した、その Context の状態の名前（読めなければ `null`）。 */
  readonly authenticatedStateNames: () => SessionLossEvidenceInput['stateNames'];
  readonly observeSessionLossNavigation: () => SessionLossNavigationObserver;
  readonly waitWithPageShown: (options: Omit<PacingWaitOptions, 'page'>) => Promise<PacingWaitWindow | null>;
  /** PERF-04: 読み込みの許可を結ぶ印（その page の Context。Guard の結びと決着の口と同じ印）。 */
  readonly navigationPermitSource: () => object;
}

/** RB-10: 開いた Passive の読み込み（主の page）。 */
export interface AuditPassiveLoad {
  readonly view: AuditView;
  readonly installPerformance: () => Promise<void>;
  readonly navigate: PageBound<typeof navigatePage>;
  /** network の collector を付ける（BN-a の時点の印は Guard の決め方で付ける）。 */
  readonly attachNetwork: (approvedServiceOrigins: readonly string[]) => NetworkCollectorHandle;
  readonly attachConsole: () => CollectorHandle<EvidencePayloadByType['console']>;
}

/**
 * Passive の Context を閉じ、失敗を返す口。P02: `onReleased` は、閉じ終える前に同じ画面の次のセッションを始めてよくなったときに呼ばれうる（factory の
 * `closePassiveContext`。呼ばれなければ、閉じ終えるまで次を始めない）。
 */
export type AuditPassiveClose = (onReleased?: () => void) => Promise<readonly PassiveSessionCloseFailure[]>;

/** RB-10: Passive の Context と page を開いた結果（`openPassiveSessionBeforeDeadline` の形。`close` は Context を閉じ、失敗を返す）。 */
export type AuditPassiveOpening =
  | { readonly status: 'OPENED'; readonly ledger: SafetyLedger; readonly load: AuditPassiveLoad; readonly close: AuditPassiveClose }
  | { readonly status: 'FAILED'; readonly ledger: SafetyLedger | null; readonly error: unknown; readonly close: AuditPassiveClose }
  | { readonly status: 'DEADLINE_EXCEEDED'; readonly ledger: SafetyLedger | null; readonly closeFailures: readonly PassiveSessionCloseFailure[] };

/** RB-10: 幅の走査の 1 つの幅のセッション。 */
export interface AuditStressSession {
  readonly view: AuditView;
  /** P12: `onReleased` は、閉じ終える前に次の幅のセッションを始めてよくなったときに呼ばれうる（`AuditPassiveClose` と同じ。呼ばれなければ、閉じ終えるまで待つ）。 */
  readonly close: (onReleased?: () => void) => Promise<void>;
}

/** RB-10: 幅の走査のセッションを作る口（`createStressSessionFactory` の形）。 */
export interface AuditStressSessions {
  readonly createSession: (viewport: Viewport) => Promise<AuditStressSession>;
  readonly ledgers: () => readonly SafetyLedger[];
}

/** RB-10: 幅の走査の collector の受け口（page の代わりに口の page を受ける）。 */
export interface AuditStressLayoutOptions extends Omit<StressLayoutOptions, 'settleBeforeLayout' | 'afterLayout'> {
  readonly settleBeforeLayout: (view: AuditView, deadlineAtMs: number) => Promise<void>;
  readonly afterLayout?: ((view: AuditView, width: number, layout: LayoutEvidence) => Promise<void>) | undefined;
}

/** SWR: 大きさを変えて回す幅の走査の受け口（`collectResizedStressLayout` の `aroundWidth` を足したもの）。 */
export interface AuditResizedStressLayoutOptions extends AuditStressLayoutOptions {
  readonly aroundWidth?: ResizedStressLayoutOptions['aroundWidth'];
}

/** RB-10: Interaction の候補 1 つの入力（session の作り方は口が持つ）。 */
export interface AuditInteractionInput extends Omit<InteractionAuditInput, 'sessionFactory' | 'releaseLateSessionFailure' | 'afterVerified' | 'verifyTrail'> {
  readonly afterVerified?: ((view: AuditView, facts: OpenedPressFacts) => Promise<void>) | undefined;
  readonly verifyTrail?: ((view: AuditView) => Promise<boolean>) | undefined;
}

/**
 * RB-10: Interaction の候補 1 つの結果。後片付けの失敗（4.5.8）は、口が session を 1 回だけ閉じ直してから、閉じ直す口（B-04）を付けて返す。Context の構築の失敗（R14 の I2）は、口が Context を閉じ、
 * 閉じた後の snapshot を付けて返す（Page Auditor が理由を残し、段の失敗にする）。
 */
export type AuditInteractionOutcome =
  | InteractionCandidateOutcome
  | { readonly kind: 'CONSTRUCTION_FAILED'; readonly error: unknown; readonly closeFailures: readonly PassiveSessionCloseFailure[]; readonly safety: SafetyLedgerSnapshot };

/** 候補1つの監査の結果。後片付けの失敗は、エラーが保持する Safety の snapshot と、閉じきれなかった session を閉じ直す口（B-04）を持つ（4.5.8）。 */
export type InteractionCandidateOutcome =
  | { readonly kind: 'AUDITED'; readonly result: InteractionAuditResult }
  | { readonly kind: 'CLEANUP_FAILED'; readonly safety: SafetyLedgerSnapshot; readonly abandoned: AbandonedInteractionSession };

/**
 * RB-10: 監査の読み込みの口（Passive の読み込み・幅の走査・Interaction）。本物は `playwrightAuditLoadPortsOf`（`src/orchestration/audit-load-ports.ts`。factory と collector から作る）。テストだけが
 * `PageAuditorDependencies.auditLoadPorts` で偽の口を渡す（本番の入口は渡さない。Gate `discovery-crawl-ports-entry`）。
 */
export interface AuditLoadPorts {
  readonly openPassive: (viewport: Viewport, deadlineAtMs: number, deadlines: ResolvedPassiveSessionDeadlines) => Promise<AuditPassiveOpening>;
  readonly stressSessions: (options: StressSessionOptions) => AuditStressSessions;
  readonly collectStressLayout: (
    createSession: AuditStressSessions['createSession'],
    url: string,
    widths: readonly number[],
    options: AuditStressLayoutOptions,
  ) => Promise<readonly StressLayoutEvidence[]>;
  /** SWR: 1 つのセッションで 1 回だけ読み込み、幅ごとに大きさだけを変えて回す（`collectResizedStressLayout`）。 */
  readonly collectResizedStressLayout: (
    createSession: AuditStressSessions['createSession'],
    url: string,
    widths: readonly number[],
    options: AuditResizedStressLayoutOptions,
  ) => Promise<readonly StressLayoutEvidence[]>;
  readonly auditInteraction: (
    input: AuditInteractionInput,
    deadlines: ResolvedPassiveSessionDeadlines,
    cleanupDeadlineAtMs: () => number,
  ) => Promise<AuditInteractionOutcome>;
}

/** AUD-2a: 段を終えたときの main frame の URL と、文書のスクロールの位置。 */
export interface CaptureLocation {
  readonly url: string | null;
  readonly scrollPosition: EvidenceCaptureScrollPosition | null;
}
