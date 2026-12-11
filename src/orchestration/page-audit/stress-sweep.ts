/**
 * Q37b（A-01）: Desktop の幅の走査（設計書 4.5.6・DEF-191・SWR）。幅ごとの Context の開け閉め、各幅の落ち着き・通知の枠・形の測り・画像とフォーカスの確かめ、
 * 次の幅を始めない確かめ（違反 → 不調 → セッションの切れ）、大きさを変えて回す走査と読み込み直し。Page Auditor から分けた（振る舞いは同じ）。
 */

import { rm } from 'node:fs/promises';
import type { AuditConfig, Viewport } from '../../config/types.js';
import { viewportSizeFor } from '../../config/viewport-size.js';
import { screenshotRelativePath } from '../../core/artifact-layout.js';
import { VIEWPORT_PROFILES, type EvidenceCapture, type EvidencePayloadByType, type EvidenceStateId, type PageId } from '../../core/contracts.js';
import type { Clock } from '../../core/clock.js';
import { PhaseClock, type DebugTimingLog, type StressWidthPhase } from '../../core/debug-timing.js';
import type { FocusCheckEvidence, LayoutEvidence, NormalizedHttpUrlEvidence } from '../../core/evidence-types.js';
import type { ObservationWindows } from '../../core/observation-windows.js';
import { PROGRESS_SIGNAL_KINDS, progressWatchEndReason, watchProgress, type ProgressSignals, type WatchedOutcome } from '../../core/progress-watch.js';
import { collectorIncompleteReason } from '../../core/status.js';
import type { LaneBoundNavigationPacer } from '../../crawl/navigation-pacer.js';
import type { NotificationDismissalProgress } from '../../interaction/notification-overlay.js';
import { AUTH_SESSION_LOST_SKIP_REASON, SESSION_LOSS_CHECK_POINTS } from '../authenticated-run.js';
import { stressWidthAbortOf } from '../page-audit-plan.js';
import { PassiveContextCloseDeadlineError } from '../passive-session-close.js';
import type { ResolvedPassiveSessionDeadlines } from '../passive-session-open.js';
import { SITE_UNAVAILABLE_SKIP_REASON, type SiteUnavailabilityStage } from '../site-availability.js';
import { sameStressLayoutFacts, stressWidthIncompleteReasonOf, stressWidthSessionCloser } from '../stress-width-end.js';
import type { AuditLoadPorts, AuditStressLayoutOptions, AuditStressSession, AuditView } from './audit-ports.js';
import type { AuditWatch } from './audit-watch.js';
import {
  layoutResultWithHiddenFrameCount,
  markTargetsOf,
  revealTargetsOf,
  stageCaptureOf,
  withHiddenFrameCount,
  type PageScreenshots,
  type ShotRecord,
} from './screenshots.js';
import type { SessionLossLoad, ViewportSessionLoss } from './session-loss.js';
import type { StageFailureReason, StageRunner } from './stage-runner.js';
import {
  hasNotificationFacts,
  notificationOverlayAfterTimeout,
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON,
  SAFETY_VIOLATION_ABORT_CODE,
  type CollectionState,
  type DeferredStressSweep,
  type ViewportSafetySources,
} from './viewport-state.js';

/**
 * 幅の走査が使う、Page Auditor の口と判定（今のページの試行の撮影 `shots` を含むので、走査のたびに作る）。違反の判定と、見せたままの待ち・点検の範囲・
 * 見た通知の枠の覚えは、Passive の読み込みと同じ Page Auditor の 1 か所を使う。不調とセッションの切れは、ビューポートの値（`state`）を使う。
 */
export interface StressSweepContext {
  readonly ports: Pick<AuditLoadPorts, 'stressSessions' | 'collectStressLayout' | 'collectResizedStressLayout'>;
  readonly config: AuditConfig;
  readonly clock: Clock;
  readonly deadlines: ResolvedPassiveSessionDeadlines;
  readonly debugTiming: DebugTimingLog;
  /** PERF-03 の S6: このレーンに結んだ、同じ画面の中の読み込みの pacer。 */
  readonly pacer: LaneBoundNavigationPacer;
  readonly windows: ObservationWindows;
  readonly shots: PageScreenshots;
  readonly watch: AuditWatch;
  readonly safetyViolationRecorded: () => boolean;
  /** DEF-236: 止めたことを記録しない違反の確かめ。 */
  readonly safetyViolationDetected: () => boolean;
  /** DEF-236: 前の画面を見せたまま、読み込みの間隔を待つ。 */
  readonly waitWithPageShown: (view: AuditView, safety: ViewportSafetySources, signals: Pick<ProgressSignals, 'mark'> | null) => Promise<void>;
  /** REV-SD の I-1: `view` の main frame の今の URL が、点検の範囲の中か。 */
  readonly inAuditScope: (view: Pick<AuditView, 'url'>, requestedUrl: string) => boolean;
  /** DEF-210: 見た通知の枠の digest の覚えの口。 */
  readonly claimSeenNotificationDigestOf: (scope: string) => (digest: string) => boolean;
}

/** 幅の走査の各幅の読み込みの段階の名前（不調を検知した段階。`SITE_UNAVAILABILITY_STAGES` の1つ）。 */
const STRESS_LAYOUT_STAGE: Extract<SiteUnavailabilityStage, 'stress-layout'> = 'stress-layout';

/** 違反を検出したため、幅の走査の次の幅のセッションを作らなかったことを、段階の例外として伝える（C18f）。 */
class SafetyViolationAbortError extends Error {
  constructor() {
    super('a safety invariant violation was recorded; the next stress sweep session was not started');
    this.name = 'SafetyViolationAbortError';
  }
}

/**
 * サイトの不調を検知したため、幅の走査の次の幅のセッションを作らなかったことを、段階の例外として伝える（サイトが応答しないときに Run を
 * 止める設計書 3.1。`SafetyViolationAbortError` と同じ形）。
 */
class SiteUnavailableAbortError extends Error {
  constructor() {
    super('site unavailability was detected; the next stress sweep session was not started');
    this.name = 'SiteUnavailableAbortError';
  }
}

/**
 * 認証つきの Run で、セッションの切れを検知したため、幅の走査の次の幅のセッションを作らなかったことを、段階の例外として伝える（T25c。
 * `SiteUnavailableAbortError` と同じ形）。
 */
class AuthSessionLostAbortError extends Error {
  constructor() {
    super('the authenticated session was lost; the next stress sweep session was not started');
    this.name = 'AuthSessionLostAbortError';
  }
}

/** セッションの切れを検知した理由のコード（`AUTH_SESSION_LOST_SKIP_REASON` のコード。幅の走査の段階の理由の `detail` にも使う）。 */
const AUTH_SESSION_LOST_CODE = AUTH_SESSION_LOST_SKIP_REASON.code;

/** DEF-210: 幅の走査の、見た枠の digest の集合の鍵（ビューポートの種類と別に持つ）。 */
const STRESS_NOTIFICATION_SEEN_KEY = 'stress-sweep';

/** DEF-191: D の Context を閉じた後の幅の走査の、決まった理由のない失敗の理由（前の順で D の page が生きていたときの `pageFailureReason` と同じ値）。 */
const STRESS_SWEEP_FAILED_REASON = 'EVALUATION_FAILED';

/** AUD-3d・4d: 幅の走査の幅の viewport の画像とフォーカスの確かめを残す口（ページ・試行の番号・画像を撮るか、Evidence を残す関数）。 */
export interface StressScreenshotSink {
  readonly pageId: PageId;
  readonly retryAttempt: number | null;
  readonly screenshots: boolean;
  readonly record: ShotRecord;
  /** SWR: その幅の画像とフォーカスの確かめの Evidence を捨てる（大きさを変えて集め、読み込み直しに戻した幅）。 */
  readonly discardWidths: (widths: ReadonlySet<number>) => Promise<void>;
  /** AUD-4: その幅の、今の記録の隠した通知の枠の数（状態の印に足す）。 */
  readonly hiddenFrameCountOf: (width: number) => number;
}

/**
 * 幅の走査のセッションを閉じる処理が期限を過ぎた段階の理由（`COLLECTOR_INCOMPLETE` の `detail` の `stress-layout:CLOSE_DEADLINE_EXCEEDED`。
 * RP18r の Minor-2）。新しい理由のコードは加えず、既存のコードの `detail` で表す。
 */
const CLOSE_DEADLINE_EXCEEDED_REASON = 'CLOSE_DEADLINE_EXCEEDED';

/** 閉じる処理の期限切れ（Context）を、例外そのものか、`AggregateError` の中（入れ子を含む）に含むか。 */
function includesCloseDeadline(error: unknown): boolean {
  if (error instanceof PassiveContextCloseDeadlineError) {
    return true;
  }
  return error instanceof AggregateError && Array.isArray(error.errors) && error.errors.some(includesCloseDeadline);
}

/**
 * 幅の走査の段階の例外から、理由を決める（RP18r の Minor-2、C18f）。
 * - 違反を検出したため、次の幅のセッションを作らなかった: `SAFETY_VIOLATION_ABORT`
 * - サイトの不調を検知したため、次の幅のセッションを作らなかった: `SITE_UNAVAILABLE`（サイトが応答しないときに Run を止める設計書 3.1）
 * - 認証つきの Run で、セッションの切れを検知したため、次の幅のセッションを作らなかった: `AUTH_SESSION_LOST`（T25c）
 * - セッションを閉じる処理の期限切れを含む: `CLOSE_DEADLINE_EXCEEDED`
 * - そのほか: `null`（既定の `pageFailureReason(page)`）
 */
const stressSweepFailureReason: StageFailureReason = (error) => {
  if (error instanceof SafetyViolationAbortError) {
    return SAFETY_VIOLATION_ABORT_CODE;
  }
  if (error instanceof SiteUnavailableAbortError) {
    return SITE_UNAVAILABLE_SKIP_REASON.code;
  }
  if (error instanceof AuthSessionLostAbortError) {
    return AUTH_SESSION_LOST_CODE;
  }
  return includesCloseDeadline(error) ? CLOSE_DEADLINE_EXCEEDED_REASON : null;
};

/** L1: 幅の走査の結果（幅ごとの Evidence の並び）。 */
export type StressSweepResults = NonNullable<EvidencePayloadByType['layout']['stressSweep']>;

/**
 * 幅の走査で調べる幅。設定の `stressWidths`（この順）に、L14 で media query の境目の両側の幅（`breakpointWidths`。小さい順。設定にある幅は重ねない）を
 * 足し、主要な2つのビューポートの幅を除く（設計書 4.5.6）。SWR: 広い順に並べる（狭い幅で開いた枠を、広い幅へ持ち越さない）。
 */
function stressSweepWidths(config: AuditConfig, breakpointWidths: readonly number[]): readonly number[] {
  const primaryWidths = new Set(VIEWPORT_PROFILES.map((profile) => viewportSizeFor(config, profile).width));
  const widths = [...new Set([...config.viewports.stressWidths, ...breakpointWidths])];
  return widths.filter((width) => !primaryWidths.has(width)).sort((left, right) => right - left);
}

/**
 * AUD-3d（整理の文書 `2026-11-09-beaksight-audit-precision-triage.md` の AUD-3d）: 幅の走査の幅の layout を読んだ直後に、その幅の viewport の画像を撮る口。
 * - 撮った画像の Evidence は、段 `stress-layout`・Desktop の読み込みの状態 ID で残す（その幅の layout の `capture` と同じ状態）。
 * - 撮れなかった幅は、書きかけのファイルを消し、Evidence を残さない（幅の layout の結果は変えない。例外を投げない）。撮る数に上限は置かない。
 */
function stressWidthScreenshot(
  context: StressSweepContext,
  stateId: EvidenceStateId,
  sink: StressScreenshotSink,
  /** SWR: 読んだフォーカスの確かめを受ける口（照らし合わせの読み込み直しの幅）。 */
  onFocusChecks?: (checks: FocusCheckEvidence) => void,
  /** DEF-398 の追加: 幅の段に入ったことを知らせる口（測りの記録が入のときだけ数える）。 */
  notePhase?: (phase: StressWidthPhase) => void,
): (stressView: AuditView, width: number, layout: LayoutEvidence) => Promise<void> {
  return async (stressView, width, layout) => {
    notePhase?.('IMAGE');
    if (sink.screenshots) {
      const startedAt = context.clock.date().toISOString();
      const relativeArtifactPath = screenshotRelativePath(
        sink.pageId, 'desktop', 'VIEWPORT', sink.retryAttempt, width, false, null, null, null, context.shots.revisit,
      );
      const outputPath = context.shots.fileOf(relativeArtifactPath);
      try {
        const screenshot = await stressView.captureViewportScreenshot(
          { outputPath, relativeArtifactPath },
          { pageId: sink.pageId, viewport: 'desktop', stressWidth: width, markTargets: markTargetsOf(layout) },
        );
        sink.record('screenshot', withHiddenFrameCount(screenshot, sink.hiddenFrameCountOf(width)), stageCaptureOf(context.clock, stateId, 'stress-layout', startedAt));
      } catch {
        await rm(outputPath, { force: true }).catch(() => undefined);
      }
    }
    // EV-2: その幅のセッションを閉じる前に、その幅の重なりと覆いの指摘の対象まで動かして撮る。
    notePhase?.('REVEAL');
    await context.shots.revealTargets({
      ...sink, view: stressView, targets: sink.screenshots ? revealTargetsOf(layout, false) : [], stateId, viewport: 'desktop', stressWidth: width, phase: 'stress-layout',
    });
    // AUD-4d: その幅の layout と画像の後（次の幅の読み込みの前）に、その幅のフォーカスの確かめを読む（その幅の最後の読み取り）。
    notePhase?.('FOCUS');
    const startedAt = context.clock.date().toISOString();
    // AUD-3（REV-AUD3 の後の判断）: 幅の走査の幅では、通常の Tab の確かめはしない（主の読み込みだけ）。
    const checks = await stressView.collectFocusChecks({
      stressWidth: width,
      settleIntervalMs: context.windows.scroll.stepWaitMs,
      onFocused: context.shots.focused({ ...sink, view: stressView, stateId, viewport: 'desktop', stressWidth: width }),
    });
    sink.record('focus', checks, stageCaptureOf(context.clock, stateId, 'focus-check', startedAt));
    onFocusChecks?.(checks);
    notePhase?.('OTHER');
  };
}

/**
 * DEF-191（設計書 `2026-11-04-beaksight-login-session-design.md` 3.1 の 1）: Desktop の幅の走査（設計書 4.5.6）。Desktop の Context（D）を閉じた後に呼ぶ
 * （D と幅の走査の Context が同時に生きない。サービスの Origin へ送れる Context は同時に 1 つ）。幅ごとの Context は順に開け閉めし、作るときに、最後に閉じた
 * Context の状態を受け継ぐ（factory の決め方）。L1: 走査の期限（控えた残りの時間）は撤廃した。幅のセッションの作成の期限の上限は Run の時間の上限、collector に
 * 渡す期限は切らない値（`openEndedStageDeadline`）。各幅の落ち着きの待ちと通知の枠の扱いは、その幅の page を進みの見張りで包む（`#watchOnPage`）。
 * 段階の実行は `runner`（D の page の crash とは競わせない。見放さずに終わりを待つ）。幅の走査の結果を返す（段階が終わらなければ `null`）。
 * 違反・サイトの不調・セッションの切れの確かめ、幅の Ledger と読み込みの一覧の記録は、前の順のときと同じ。
 * SWR（設計者の判断 2026-11-17。案 B）: 幅が 2 つ以上なら、REVISIT の Context を 1 つだけ作り、一番広い幅で 1 回だけ読み込み、広い順に viewport の大きさだけを
 * 変えて測る（一番狭い幅は、照らし合わせのために測るだけで、証拠を残さない）。その後に一番狭い幅を新しい REVISIT の Context で読み込み直して測り（今の幅ごと
 * の読み込みと同じ）、その幅の事実（`sameStressLayoutFacts`）が大きさを変えて測ったものと違えば、大きさを変えて集めた幅の証拠を捨てて、残りの幅を今どおり
 * 幅ごとに読み込み直す。大きさを変えて回す途中で幅が終わった（失敗・page を閉じた・見張りが静まらない幅を終えた）ときも、全部の幅を幅ごとに読み込み直す。
 * 1 画面の幅の走査の読み込みは、ふだん 2 回、違いが出た画面は幅の数 + 1 回まで。違反・不調・セッションの切れの確かめは、大きさを変える前にも行う。
 * P12: 認証のない Context では、幅のセッションの page が離れたら、閉じる前の待ちと重ねて次の幅のセッションを始め、閉じる処理は走査の段の中で待ち合わせる。
 */
export async function sweepStressWidths(
  context: StressSweepContext,
  url: NormalizedHttpUrlEvidence,
  pending: DeferredStressSweep,
  runner: StageRunner,
  state: Pick<CollectionState, 'reasons' | 'safety' | 'siteUnavailability' | 'notification'> & {
    /** T25c・DF-3: このビューポートのセッションの切れ（読み込んだ幅を加え、決めた時機に確かめる）。 */
    readonly sessionLoss: ViewportSessionLoss;
    /** DEF-236: 次の読み込みを始めうるか（違反・不調・セッションの切れ・Run の時間の上限）。 */
    readonly nextLoadMayStart: () => boolean;
    /** AUD-3d・4d: 幅の画像とフォーカスの確かめを残す口。 */
    readonly stressScreenshots: StressScreenshotSink;
    /** fix round 3・SWR の 4: 押す期間に移動かポップアップを止めた幅（ここで足し、捨てた幅は除く）。 */
    readonly pressBlockedWidths: Set<number>;
  },
): Promise<EvidencePayloadByType['layout']['stressSweep']> {
  const { reasons, safety, siteUnavailability } = state;
  const config = context.config;
  // 違反を検出した後は、幅の走査の次の幅を始めない（Task 19 の前の整理の設計書 4.5）。各幅の読み込みの間隔の待ちの前（DEF-209。セッションを作る前）に
  // 確かめ、違反があれば待たず、作らずに段階を止める（理由は `stress-layout:SAFETY_VIOLATION_ABORT`）。始めた幅のセッションの Ledger は、今までどおり残る。
  // 幅の走査のセッションの作成と終了も、期限付きで待つ（DEF-008）。作成の期限の上限は、走査の期限を、それまでに走査の中で待った時間の分だけ延ばしたもの
  // である（幅の走査が自分の期限を延ばすのと同じ量）。上限は幅ごとに変わるので、幅ごとにセッションの factory を作る。期限の注入（R15r-4）も、そのまま渡す。
  // 作ったセッションの Ledger は、作成の途中で失敗した場合も含めて、作った順に残す。
  // サイトの不調を検知した後も、次の幅を始めない（サイトが応答しないときに Run を止める設計書 3.1。理由は `stress-layout:SITE_UNAVAILABLE`）。
  // 読み込み中の幅の値（通知の枠の記録に付ける）。幅ごとの見張り（`watchWidth`）が、その幅の段を始めるときに入れる（SWR: 大きさを変えて回す幅も、
  // 読み込み直す幅も、幅の段は 1 つずつ直列に行う）。
  let loadingStressWidth: number | null = null;
  // T25c: 読み込み中の幅のセッションの page と、DEF-138 の経路の記録（認証つきの Run だけ）。読み込みの後に、セッションの切れを確かめるため。
  // DF-3: 読み込んだ幅は、このビューポートの読み込みの一覧（`state.sessionLoss`）にも加え、後の時機にも確かめ直す。
  let loadingStressLoad: SessionLossLoad | null = null;
  // DEF-247: 読み込み中の幅の session を閉じる口（1 回だけ閉じる。`stressWidthSessionCloser`）。
  let loadingStressClose: (() => Promise<void>) | null = null;
  // P12: 次の幅のセッションと重ねている、幅のセッションの閉じる処理（閉じる失敗は `error` に持つ。走査の終わりに待ち合わせる）。
  const overlappedCloses: Promise<{ readonly error: unknown } | null>[] = [];
  // L1: 今の幅の進みの見張りの口（幅ごとに `#watchStressWidth` が作る）。
  let widthSignals: ProgressSignals | null = null;
  // DEF-398 の追加: 今の幅の段ごとの時間（測りの記録が入のときだけ、幅ごとに作る）。
  let widthPhases: PhaseClock<StressWidthPhase> | null = null;
  const noteWidthPhase = (phase: StressWidthPhase): void => widthPhases?.enter(phase);
  /** L1: 今の幅の読み込みが終わったか（`afterNavigation` を受けたか）。 */
  let widthNavigated = false;
  // DEF-209: 次の幅を始めないかの確かめは、その幅の読み込みの間隔の待ち（`beforeNavigation`）の前に行う（待ちを移す前と同じく、始めない幅では待たない。
  // 待ちの数を変えない）。当たれば、待たずに投げる（collector は、待ちの失敗をセッションの作成の失敗と同じく例外で返す）。
  // SWR: 大きさを変える幅の前も、同じ確かめで次の幅を始めない（読み込まないので、間隔は待たない）。
  const abortIfNextWidthMustNotStart = (): void => {
    // 順は `stressWidthAbortOf`（違反 → 不調 → セッションの切れ）。DF-3（DEF-167）: 幅の走査の前と、各幅の前に、それまでに読み込んだ page（Passive と前の幅）を
    // 確かめ直す。当たれば、この幅を始めない。
    switch (stressWidthAbortOf({
      violationRecorded: context.safetyViolationRecorded,
      siteUnavailable: siteUnavailability.detected !== null,
      sessionLost: () => state.sessionLoss.stage !== null || state.sessionLoss.detect(SESSION_LOSS_CHECK_POINTS.beforeNextLoad) !== null,
    })) {
      case 'SAFETY_VIOLATION_ABORT':
        throw new SafetyViolationAbortError();
      case 'SITE_UNAVAILABLE':
        throw new SiteUnavailableAbortError();
      case 'AUTH_SESSION_LOST':
        throw new AuthSessionLostAbortError();
      case null:
        return;
    }
  };
  const beforeStressNavigation = async (): Promise<number> => {
    abortIfNextWidthMustNotStart();
    // DBG-1: 幅の走査の読み込みの間隔の待ちを測る（切なら何もしない）。
    return await context.debugTiming.measure('PACING_WAIT', () => ({ pageId: state.stressScreenshots.pageId, part: 'stress-layout' }), () => context.pacer.beforeNavigation());
  };
  // SWR の 3: 大きさを変えて回す Context は、Ledger 1 つに走査した幅の一覧（`sweptWidths`。走査の順に足す）を付ける。読み込み直す幅は `null`（今どおり幅ごと）。
  const createSessionFor = (sweptWidths: number[] | null) => async (viewport: Viewport): Promise<AuditStressSession> => {
    loadingStressWidth = viewport.width;
    loadingStressLoad = null;
    loadingStressClose = null;
    // 幅の走査の Context は、ページの読み込み直しなので、役割は `REVISIT` である（負荷の制御の設計書 4.7）。
    // DEF-209: セッションは、その幅の待ちの後に作るので、作成の期限の上限（`notAfterMs`）は、その幅の待ちも含めて延ばしたもの（collector がその幅の
    // 読み込みに使う期限と同じ量）になる。
    const sessions = context.ports.stressSessions({
      deadlines: context.deadlines,
      notAfterMs: context.watch.runDeadlineAtMs,
      role: 'REVISIT',
    });
    try {
      const session = await sessions.createSession(viewport);
      const shownView = session.view;
      // PERF-04: その幅の許可を、その幅の Context に明示して結ぶ。
      context.pacer.bindNavigationPermit(shownView.navigationPermitSource());
      // L1: その幅の page の自発の変化の印を、その幅の見張りに付ける（その幅のセッションを閉じると、page の事象も止まる）。
      if (widthSignals !== null) {
        shownView.attachProgressSignals(widthSignals);
      }
      // DEF-138: 読み込みの前に、経路の記録を付ける（認証つきの Run だけ）。
      loadingStressLoad = state.sessionLoss.track(STRESS_LAYOUT_STAGE, shownView);
      // DEF-236（設計書 3.1 の 5）: その幅の証拠を集め終えた後、閉じる前に、その幅の画面を見せたまま読み込みの間隔を待つ（幅の走査の後には、次の幅か Mobile が
      // 続く。始めない条件のときは待たない）。待つ間も、その幅の見張りに中身の進みの印を付ける（BeakSight 自身の間隔は「反応なし」に数えない）。
      // DEF-247: その幅の session を閉じる口（factory が持ち主として Context ごと閉じる）を、1 回だけ閉じる形にする。幅を早く終える所（外部スキームの記録・
      // 見張りが終えた幅）と、collector の後片付けの両方が使う（page だけを閉じると、Guard が印のない session の切れを違反にする）。
      const closeSession = stressWidthSessionCloser((onReleased) => session.close(onReleased));
      loadingStressClose = closeSession;
      return Object.freeze({
        view: shownView,
        close: async (): Promise<void> => {
          // PERF-03 の S6: 送らずに終えた幅の読み込みの許可を決着させる（見せたままの待ちより前。送った許可は決着済みなので何もしない）。
          context.pacer.releaseNavigationPermit();
          if (!shownView.isClosed() && state.nextLoadMayStart()) {
            await context.waitWithPageShown(shownView, safety, widthSignals);
          }
          // P12（P02 と同じ形）: その幅の page が離れたら（factory の `onReleased`。認証つきの Context とポップアップの残る Context は閉じ終えたら）、閉じる前の待ちと
          // 重ねて次の幅のセッションへ進み、閉じる処理は走査の終わりに待ち合わせる（`sweepThenJoinCloses`）。離れる前に閉じる処理が失敗したら、今どおり collector へ返す。
          let release: () => void = () => undefined;
          const released = new Promise<'RELEASED'>((resolve) => {
            release = () => resolve('RELEASED');
          });
          const closing = closeSession(() => release());
          if (await Promise.race([released, closing.then(() => 'CLOSED' as const)]) === 'RELEASED') {
            overlappedCloses.push(closing.then(() => null, (error: unknown) => ({ error })));
          }
        },
      });
    } catch (error) {
      // PERF-03 の S6: その幅のセッションを作れなかった（読み込みを送らずに終えた）ので、許可を決着させる。
      context.pacer.releaseNavigationPermit();
      throw error;
    } finally {
      // BN-a: 幅のセッションの Ledger を、その幅と組にして残す（safety の Evidence の読み込みの印）。SWR の 3: 大きさを変えて回す Context は、走査した幅の一覧も。
      safety.stressLedgers.push(...sessions.ledgers().map((ledger) => (sweptWidths === null
        ? { ledger, width: viewport.width }
        : { ledger, width: viewport.width, widths: sweptWidths })));
    }
  };
  // 走査は、自分で期限を守る（見放さない）。各幅の読み込みの前には、ページの読み込みの間隔を守る（負荷の制御の設計書 4.1）。
  // セッションを閉じる処理の期限切れは、`stress-layout:CLOSE_DEADLINE_EXCEEDED` として記録する（RP18r の Minor-2）。幅のセッションの中で違反が起き、
  // Guard がその Context を閉じた場合も、違反で止まったことが分かる `stress-layout:SAFETY_VIOLATION_ABORT` にする（C18i、RC18b の N2）。
  // そのほかの失敗は、前の順（D の page が生きていた）と同じ `EVALUATION_FAILED`（D の page は閉じたので、page の状態からは決めない）。
  // 各幅の読み込みの観測は、受け口で受け取り、サイトの不調を判定して記録する（設計書 2.1、3.1）。
  // L1: 幅ごとに、その幅の読み込み・落ち着き・測りを進みの見張りで包む（幅の page の通信・画面の変化と、幅の区切りの印を、どれも中身の進みに数える。
  // 幅の走査の期限は撤廃した）。見張りが幅を終えたら、理由を残し、止まった幅の page を閉じて、その幅を collector に失敗として返させる（それまでの幅の
  // 記録を残す）。応答しない・Run の時間の上限なら、残りの幅は始めない。静まらないなら、次の幅へ進む。
  // AUD-2b・2d の指示書の 3: 各幅の結果に、その幅を集めた状態と時刻を付ける（状態 ID は Desktop の読み込みのもの。位置は読まない）。
  const withCapture = (results: StressSweepResults, startedAt: string): StressSweepResults => {
    const capture: EvidenceCapture = Object.freeze({
      stateId: pending.stateId,
      phase: 'stress-layout',
      startedAt,
      finishedAt: context.clock.date().toISOString(),
      url: null,
      scrollPosition: null,
    });
    // AUD-4: 幅の layout の状態の印に、その幅の今の記録の隠した通知の枠の数を足す（その幅の画像も同じ数を足す）。
    return Object.freeze(results.map((result) => Object.freeze({
      ...layoutResultWithHiddenFrameCount(result, state.stressScreenshots.hiddenFrameCountOf(result.width)),
      capture,
    })));
  };
  /**
   * 1 つの幅の段を見張る（`run` が、その幅を読み込むか大きさを変えて測る）。`hardStop` は、応答しない・Run の時間の上限で、残りの幅を始めないこと。
   * SWR: 大きさを変えた幅（`resized`）は、読み込み済みの page を続けて使う（読み込みは終わっている。その幅の見張りに page の印を付け直す）。押す期間の移動は、
   * その幅の間に増えた数で決める（SWR の 4）。
   */
  // DBG-1: 幅の走査の幅ごとの時間を測る（切なら何もしない）。
  const watchWidth = (
    width: number,
    resized: boolean,
    run: () => Promise<StressSweepResults>,
  ): Promise<{ readonly results: StressSweepResults; readonly hardStop: boolean }> => {
    const phases = context.debugTiming.enabled ? new PhaseClock<StressWidthPhase>(() => context.clock.now()) : null;
    return context.debugTiming.measure('AUDIT_STRESS_WIDTH', () => ({
      pageId: state.stressScreenshots.pageId, counts: { width }, ...(phases === null ? {} : { phases: phases.totals() }),
    }), async () => {
      widthPhases = phases;
      try {
        return await watchOneWidth(width, resized, run);
      } finally {
        widthPhases = null;
      }
    });
  };
  const watchOneWidth = async (
    width: number,
    resized: boolean,
    run: () => Promise<StressSweepResults>,
  ): Promise<{ readonly results: StressSweepResults; readonly hardStop: boolean }> => {
    let running: Promise<StressSweepResults> | undefined;
    widthNavigated = resized;
    loadingStressWidth = width;
    const widthStartedAt = context.clock.date().toISOString();
    if (!resized) {
      loadingStressClose = null;
    }
    const loadBefore = resized ? loadingStressLoad as SessionLossLoad | null : null;
    const pressesBefore = loadBefore?.view.pressNavigations() ?? 0;
    // C（DEF-245 の続き。発見の側の `documentGoneOf` と同じ考え方）: その幅の page が外部スキームへ移ろうとした記録が入るか、読み込んだ後に文書が消えたら
    // （誤りの画面に替わった・閉じた）、その幅の page を閉じて終える（collector は、その幅を失敗として返す）。Playwright の 1 手には期限を付けず、事実を
    // 確かめの間隔ごとに見る。
    let widthDocumentEnded = false;
    const widthDocumentWatch = setInterval(() => {
      const load = loadingStressLoad;
      if (widthDocumentEnded || load === null) {
        return;
      }
      // REV-SD の I-1: 読み込んだ後に範囲の外へ移った幅の page も、使うのをやめる。
      if (load.view.documentLeftCause(widthNavigated) !== null || (widthNavigated && !context.inAuditScope(load.view, url))) {
        widthDocumentEnded = true;
        // DEF-247: page だけを閉じず、その幅の session の口で Context ごと閉じる（collector の後片付けと共有する 1 回の閉じ）。
        void loadingStressClose?.().catch(() => undefined);
      }
    }, context.windows.pageSettle.pollIntervalMs);
    const attached: { detach: (() => void) | null } = { detach: null };
    let watched: WatchedOutcome<StressSweepResults>;
    try {
      watched = await watchProgress((signals) => {
        widthSignals = signals;
        if (loadBefore !== null) {
          attached.detach = loadBefore.view.attachProgressSignals(signals);
        }
        running = run();
        return running;
      }, context.watch.options(PROGRESS_SIGNAL_KINDS));
    } finally {
      clearInterval(widthDocumentWatch);
      attached.detach?.();
    }
    widthSignals = null;
    if (watched.status === 'REJECTED') {
      throw watched.reason;
    }
    const notePresses = (): void => {
      const load = loadingStressLoad as SessionLossLoad | null;
      if ((load?.view.pressNavigations() ?? 0) > (load === loadBefore ? pressesBefore : 0)) {
        state.pressBlockedWidths.add(width);
      }
    };
    if (watched.status === 'FULFILLED') {
      notePresses();
      return { results: withCapture(watched.value, widthStartedAt), hardStop: false };
    }
    reasons.push(progressWatchEndReason('stress-layout', watched.end));
    // 読み込みの最中なら、読み込みは部品の中の期限（Playwright の既定。L2 の範囲）で終わり、時間切れの観測でサイトの不調を今までどおり判定するので、
    // 閉じない。読み込みの後（落ち着き・測り）で止まったなら、その幅の page を閉じて終わらせる。
    // DEF-247: page だけを閉じず、その幅の session の口で Context ごと閉じる（collector の後片付けと共有する 1 回の閉じ）。
    // 閉じる口は、collector が作った幅の session で決まる（この関数の外の受け口で入れるので、型の絞り込みを外す）。
    const closeStalled = loadingStressClose as (() => Promise<void>) | null;
    if (widthNavigated) {
      await closeStalled?.().catch(() => undefined);
    }
    const results = running === undefined ? Object.freeze([]) : withCapture(await running, widthStartedAt);
    notePresses();
    return { results, hardStop: watched.end !== 'STAGE_NEVER_QUIET' };
  };
  const stressOptions: AuditStressLayoutOptions = {
      deadlineAtMs: context.watch.openEndedAtMs(),
      beforeNavigation: async () => {
        noteWidthPhase('PACING');
        try {
          return await beforeStressNavigation();
        } finally {
          noteWidthPhase('LOAD');
        }
      },
      // T44 P1-5: 幅の走査の読み込みも、最初の読み込みと同じ落ち着きの待ち（`#waitForSettled`）の後に形を測る。L1: 期限は撤廃し、その幅の page を見張る
      // （見張りが終えたら待ちをやめる）。結果は使わない。
      settleBeforeLayout: async (stressView) => {
        noteWidthPhase('SETTLE');
        await context.watch.waitForSettledWatched(stressView);
        noteWidthPhase('NOTIFICATION');
        // L1: 幅の落ち着きの待ちが終わった（中身の進み）。
        widthSignals?.mark('BROWSER_RESPONSE');
        // DEF-210（設計書 3.2）: 幅の走査の各幅でも、測る前に通知の枠を閉じる（閉じられない枠は隠す）。閉じる前の layout は測らない。L1: 予算（15 秒）は撤廃し、
        // その幅の page を見張る。見張りが終えたら、途中の結果を打ち切りの印つきで残す。
        const width = loadingStressWidth;
        const progress: NotificationDismissalProgress = { current: null };
        // REV-SD の I-1: 範囲の外へ移った幅の page では押さず、その幅を測らない（その幅を失敗にする）。
        const inAuditScope = (): boolean => context.inAuditScope(stressView, url);
        if (!inAuditScope()) {
          throw new Error('the stress page moved out of the audit scope');
        }
        // AUD-2（5.2）: その幅で隠す前の画面の画像（隠したときだけ残す）。
        const sink = state.stressScreenshots;
        const shotStartedAt = context.clock.date().toISOString();
        const beforeHide = width === null
          ? null
          : context.shots.beforeHide({ view: stressView, pageId: sink.pageId, profile: 'desktop', retryAttempt: sink.retryAttempt, stressWidth: width });
        const handled = await context.watch.onPage(stressView, () => stressView.dismissNotificationFrames({
          deadlineAtMs: context.watch.openEndedAtMs(),
          pressMode: 'AUDIT',
          claimSeenDigest: context.claimSeenNotificationDigestOf(STRESS_NOTIFICATION_SEEN_KEY),
          progress,
          inAuditScope,
          ...(beforeHide === null ? {} : { beforeFirstHide: beforeHide.capture }),
        }));
        const overlay = handled.status === 'FULFILLED' ? handled.value : notificationOverlayAfterTimeout(progress);
        await beforeHide?.commit(overlay.frames, (shot) => {
          sink.record('screenshot', shot, stageCaptureOf(context.clock, pending.stateId, 'stress-layout', shotStartedAt));
        });
        if (!inAuditScope()) {
          throw new Error('the stress page moved out of the audit scope');
        }
        if (width !== null && hasNotificationFacts(overlay)) {
          state.notification.stress.push(Object.freeze({ width, overlay }));
        }
        // fix round 2（設計書 3.2.1 の 4）: 閉じる押下で main frame の移動を試みた幅は、誤りの画面を測らない（理由を残し、その幅を失敗にする）。
        if (overlay.navigated) {
          if (!reasons.some((reason) => reason.code === NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON.code)) {
            reasons.push(NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON);
          }
          throw new Error('the close press of a notification frame tried to move the page');
        }
        // DF-3（DEF-167）: 落ち着きを待った後にも確かめる（当たれば、次の幅を始めない）。
        state.sessionLoss.detect(SESSION_LOSS_CHECK_POINTS.settled, state.sessionLoss.loads.filter((load) => load.view === stressView));
        noteWidthPhase('LAYOUT');
      },
      // AUD-3d: その幅の layout を読んだ直後に、その幅の viewport の画像を撮る（画像を撮る設定のときだけ）。
      afterLayout: stressWidthScreenshot(context, pending.stateId, state.stressScreenshots, undefined, noteWidthPhase),
      afterNavigation: (observation) => {
        // PERF-03 の S6: 幅の読み込みが終わった（送らずに終わった読み込みも）ので、許可を決着させる（送った許可は決着済みなので何もしない）。
        context.pacer.releaseNavigationPermit();
        // T25c: セッションの切れを先に確かめる（当たれば、次の幅を始めない。サイトの不調とは取り違えない）。
        const stressLoad = loadingStressLoad;
        if (stressLoad === null || state.sessionLoss.detect(SESSION_LOSS_CHECK_POINTS.navigation, [stressLoad]) === null) {
          siteUnavailability.observe(STRESS_LAYOUT_STAGE, observation);
        }
        // L1: 幅の読み込みが終わった（中身の進み）。
        widthNavigated = true;
        widthSignals?.mark('BROWSER_RESPONSE');
      },
  };
  const afterStressLayout = stressOptions.afterLayout;
  /** 幅ごとに読み込み直す（今の形）。`hardStop` なら、残りの幅を始めない。 */
  const reloadWidths = async (
    widths: readonly number[],
    afterLayout = afterStressLayout,
  ): Promise<{ readonly results: StressSweepResults; readonly hardStop: boolean }> => {
    const results: StressSweepResults[number][] = [];
    for (const width of widths) {
      const outcome = await watchWidth(width, false, () => context.ports.collectStressLayout(createSessionFor(null), url, [width], { ...stressOptions, afterLayout }));
      results.push(...outcome.results);
      if (outcome.hardStop) {
        return { results: Object.freeze(results), hardStop: true };
      }
    }
    return { results: Object.freeze(results), hardStop: false };
  };
  /** SWR: 大きさを変えて集めた幅の証拠（画像・フォーカスの確かめ・通知の枠の記録・押す期間の移動）を捨てる（読み込み直した幅で集め直す）。 */
  const discardResizedWidths = async (widths: readonly number[]): Promise<void> => {
    const discarded = new Set(widths);
    await state.stressScreenshots.discardWidths(discarded);
    for (const width of discarded) {
      state.pressBlockedWidths.delete(width);
    }
    const { stress } = state.notification;
    for (let index = stress.length - 1; index >= 0; index -= 1) {
      if (discarded.has(stress[index]?.width ?? Number.NaN)) {
        stress.splice(index, 1);
      }
    }
  };
  const sweepAllWidths = async (): Promise<StressSweepResults> => {
    const widths = stressSweepWidths(config, pending.breakpointWidths);
    const narrowest = widths.at(-1);
    if (widths.length < 2 || narrowest === undefined) {
      return (await reloadWidths(widths)).results;
    }
    // 1. 一番広い幅で 1 回だけ読み込み、広い順に大きさだけを変えて測る。一番狭い幅は、照らし合わせのために測るだけ（証拠は残さない）。
    const sweptWidths: number[] = [];
    const resizedState: { focus: FocusCheckEvidence | null; hardStop: boolean } = { focus: null, hardStop: false };
    const resized = await context.ports.collectResizedStressLayout(createSessionFor(sweptWidths), url, widths, {
      ...stressOptions,
      afterLayout: async (view, width, layout) => {
        if (width === narrowest) {
          noteWidthPhase('FOCUS');
          resizedState.focus = await view.collectFocusChecks({ stressWidth: width, settleIntervalMs: context.windows.scroll.stepWaitMs });
          noteWidthPhase('OTHER');
          return;
        }
        await afterStressLayout?.(view, width, layout);
      },
      aroundWidth: async (width, work) => {
        const resizedWidth = width !== widths[0];
        if (resizedWidth) {
          abortIfNextWidthMustNotStart();
        }
        const outcome = await watchWidth(width, resizedWidth, async () => [await work()]);
        sweptWidths.push(width);
        resizedState.hardStop ||= outcome.hardStop;
        const [result] = outcome.results;
        if (result === undefined) {
          throw new Error('the resized stress width produced no result');
        }
        return result;
      },
    });
    // REV-SWR の M-1: 大きさを変えた Context の Ledger の `widths` は、大きさを変えて測り、結果を残した幅だけにする（`beaksight-block-relation` が、ほかの幅の
    // 指摘を、この Context の止めた要求に結び付けないため）。
    const keepSweptWidths = (kept: readonly StressSweepResults[number][]): void => {
      sweptWidths.splice(0, sweptWidths.length, ...kept.map((result) => result.width));
    };
    if (resizedState.hardStop) {
      // REV-SWR の M-2: 一番狭い幅は結果を残さないので、ほかの終わり方と同じく、その幅の記録を捨てる。
      await discardResizedWidths([narrowest]);
      const kept = resized.filter((result) => result.width !== narrowest);
      keepSweptWidths(kept);
      return Object.freeze(kept);
    }
    // 大きさを変えて回す途中で幅が終わったら、全部の幅を幅ごとに読み込み直す。
    if (resized.length !== widths.length || resized.some((result) => result.status === 'FAILED')) {
      await discardResizedWidths(widths);
      keepSweptWidths([]);
      return (await reloadWidths(widths)).results;
    }
    // 2. 一番狭い幅を読み込み直して測り（証拠は、ここで残す）、大きさを変えて測った事実と照らし合わせる。
    await discardResizedWidths([narrowest]);
    const loadedFacts: { focus: FocusCheckEvidence | null } = { focus: null };
    const verified = await reloadWidths([narrowest], stressWidthScreenshot(context, pending.stateId, state.stressScreenshots, (checks) => {
      loadedFacts.focus = checks;
    }, noteWidthPhase));
    const others = resized.slice(0, -1);
    keepSweptWidths(others);
    const loadedLayout = verified.results[0]?.layout ?? null;
    const resizedLayout = resized.at(-1)?.layout ?? null;
    if (verified.hardStop || loadedLayout === null || (resizedLayout !== null && sameStressLayoutFacts(
      { layout: resizedLayout, focus: resizedState.focus },
      { layout: loadedLayout, focus: loadedFacts.focus },
    ))) {
      return Object.freeze([...others, ...verified.results]);
    }
    // 3. 違いが出たら、大きさを変えて集めた幅の証拠を捨てて、残りの幅を幅ごとに読み込み直す。
    const otherWidths = others.map((result) => result.width);
    await discardResizedWidths(otherWidths);
    keepSweptWidths([]);
    const reloaded = await reloadWidths(otherWidths);
    return Object.freeze([...reloaded.results, ...verified.results]);
  };
  /**
   * P12: 走査の後に、重ねた幅のセッションの閉じる処理を、段の中で待ち合わせる（走査を例外で終えたときも）。閉じる失敗は、重ねないときに次の幅より先に
   * collector が投げたのと同じく、走査の例外より先に投げる（段の理由は `stressSweepFailureReason` で決まり、重ねないときと同じ）。
   */
  const sweepThenJoinCloses = async (): Promise<StressSweepResults> => {
    const outcome = await sweepAllWidths().then((value) => ({ value }), (error: unknown) => ({ error }));
    const closeFailure = (await Promise.all(overlappedCloses)).find((failure) => failure !== null);
    if (closeFailure !== undefined) {
      throw closeFailure.error;
    }
    if ('error' in outcome) {
      throw outcome.error;
    }
    return outcome.value;
  };
  const swept = await runner.attempt(
    'stress-layout',
    sweepThenJoinCloses,
    false,
    (error) => (context.safetyViolationRecorded() ? SAFETY_VIOLATION_ABORT_CODE : stressSweepFailureReason(error) ?? STRESS_SWEEP_FAILED_REASON),
  );
  if (!swept.ok) {
    return null;
  }
  // B（C18i）: 幅の結果が `PAGE_CLOSED` で違反が記録されていれば、Guard が違反でその幅の Context を閉じたので `SAFETY_VIOLATION_ABORT` にする（止めたことは
  // 記録しない確かめ。止めるのは次を始めない所）。
  const violationDetected = context.safetyViolationDetected();
  const sweepReasons = new Set(swept.value.flatMap((result) => (
    result.status === 'COMPLETE' ? [] : [stressWidthIncompleteReasonOf(result.reason, violationDetected)])));
  reasons.push(...[...sweepReasons].map((reason) => collectorIncompleteReason('stress-layout', reason)));
  return swept.value;
}
