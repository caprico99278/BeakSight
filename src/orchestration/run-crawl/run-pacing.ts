import type { AuditStageServiceRequests } from '../../browser/context-factory.js';
import type { AuditConfig } from '../../config/types.js';
import type { RunExecutionEndReason } from '../../core/contracts.js';
import type { Clock } from '../../core/clock.js';
import { lastRunExecutionOf } from '../../core/run-executions.js';
import { createLoadMeter, type RunLoadMeter } from '../../crawl/load-meter.js';
import {
  createNavigationPacer,
  wrapNavigationPacer,
  type NavigationPacer,
  type NavigationPacerSnapshot,
} from '../../crawl/navigation-pacer.js';
import {
  createAuditStageRunState,
  intervalTrackingNavigationPacer,
  serviceRequestPacedNavigationPacer,
  type AuditStageRunState,
  type RunStageCarry,
  type ServiceRequestPacingNotice,
} from '../audit-stage-run.js';
import type { RunCheckpoint, RunCheckpointAuditStageCounts } from '../run-checkpoint.js';
import { slowedNavigationIntervalMs } from '../site-availability.js';

/** A-02: この実行の、読み込みの間隔と負荷の部品（`createRunPacing`。Run の初めに 1 回だけ作る）。 */
export interface RunPacing {
  /** Run で 1 つの pacer（間隔の記録と、承認したサービスの Origin への要求の上限の待ちで包んだもの）。 */
  readonly navigationPacer: NavigationPacer;
  /** 上げた最小の間隔の記録（FM2R の C-1。減速の有無と、次の段への持ち越し）。 */
  readonly intervalTracking: ReturnType<typeof intervalTrackingNavigationPacer>;
  /** スクリプトで送るログインの監査の Run だけの、監査の段の部品（ほかは `null`）。 */
  readonly auditStage: AuditStageRunState | null;
  readonly loadMeter: RunLoadMeter;
}

/**
 * A-02: この実行の pacer・監査の段の部品・meter を、この順に作る（Run Coordinator の `#execute` の初め。サイトへの負荷の制御の設計書 4.1、4.5）。
 * 設定の間隔が不正なら、ここで `RangeError` を投げる（Run のディレクトリを作る前、Browser を起動する前）。再開のときは、pacer と meter を
 * 保存の負荷の記録から続ける（中断した Run の再開の設計書 4.9）。pacer の最後の読み込みの開始の時刻は、保存の値と、この実行の開始の時刻の
 * 遅い方にする（再開の直後の最初の読み込みも、前の回の実際の最後の読み込みから、最小の間隔以上空ける。RR の Minor-1。R7b）。
 * CCX-22: 外から pacer を渡された新しい Run は、その pacer を使う（記録は、ここからの差だけを数える）。自分の pacer も作るのは、設定の間隔の
 * 確かめ（`RangeError`）を、外から渡したときも同じ時点で行うため。再開のときは、外の pacer を使わない（`navigationPacer` の依存の説明）。
 */
export function createRunPacing(input: {
  readonly config: AuditConfig;
  readonly clock: Clock;
  readonly sleep: (ms: number) => Promise<void>;
  /** 再開の入力の保存（新しい Run では `undefined`）。 */
  readonly saved: RunCheckpoint | undefined;
  /** この実行の開始の時刻（時計の `now()` で 1 回だけ読んだ値）。 */
  readonly startedAtMs: number;
  readonly externalNavigationPacer: NavigationPacer | null;
  readonly stageCarry: RunStageCarry | null;
  /** スクリプトで送るログインの監査の段の口（ほかの Run では `undefined`）。 */
  readonly auditStageRequests: AuditStageServiceRequests | undefined;
  /** 再開のときの、保存の監査の段の数（T35R2-fix。ほかは `undefined`）。 */
  readonly resumedCounts: RunCheckpointAuditStageCounts | undefined;
  readonly notify: (notice: ServiceRequestPacingNotice) => void;
}): RunPacing {
  const { config, clock, saved, auditStageRequests } = input;
  const ownNavigationPacer = createNavigationPacer({
    minIntervalMs: config.crawl.minNavigationIntervalMs,
    now: () => clock.now(),
    sleep: input.sleep,
    ...(saved === undefined ? {} : { initial: resumedNavigationPacerRecord(saved.load.pacer, input.startedAtMs) }),
    // DEF-338 の M-6: 前の実行がサイトの不調で止まった再開は、始めから Run 全体の間隔。
    runWideInterval: stoppedBySiteUnavailabilityBefore(saved ?? null),
  });
  // FM2R の C-1: 上げた最小の間隔を覚える（まとめて実行の次の段へ持ち越す。再開のときも同じ）。
  // PERF-09 G5: 外の pacer（前の段の持ち越しから作ったもの）を使う新しい Run は、前の段で上げた間隔を始めの値にする（再開は自分の pacer なので渡さない）。
  const externalPacer = saved === undefined ? input.externalNavigationPacer : null;
  const intervalTracking = intervalTrackingNavigationPacer(
    externalPacer !== null ? runScopedNavigationPacer(externalPacer) : ownNavigationPacer,
    config.crawl.minNavigationIntervalMs,
    externalPacer !== null ? input.stageCarry?.carriedMinIntervalMs : undefined,
  );
  const intervalPacer = intervalTracking.pacer;
  // DEF-338 の M-6: 減速も始めから（governor が見る減速と、次の段への持ち越しにも入る）。設定の値なら何も変わらない。
  if (saved !== undefined) {
    intervalPacer.raiseMinimumInterval(startingMinIntervalMsOf(config, saved));
  }
  // T35c（Task 35 の設計書 3.4）: スクリプトで送るログインの監査の Run だけ、この実行の監査の段の部品を作り、負荷の部品に承認したサービスの Origin の
  // 区分を持たせる（再開のときは、保存の区分と数から続ける。上限の数は、保存と負荷の記録の大きい方から。T35R2-fix）。
  const auditStage = auditStageRequests === undefined
    ? null
    // FM2d: まとめて実行の段なら、前の段の 1 分の窓から始める（持ち越しがなければ空。今のまま）。
    : createAuditStageRunState(() => clock.now(), input.resumedCounts, input.stageCarry?.serviceRequestWindowMs ?? []);
  // DEF-141（設計書 `2026-10-20-beaksight-service-request-pacing-design.md` 2.2、2.4）: 監査の段の口がある Run だけ、承認したサービスの Origin への要求の
  // 1 分あたりの上限で、次の読み込み（ページ・ビューポート・幅）の前に待つ（発見・READ の確かめと共用する部品。待ちは注入した `sleep`。待つたびに
  // 知らせる）。口がなければ、今の pacer のまま。
  const navigationPacer = serviceRequestPacedNavigationPacer(intervalPacer, auditStage, input.sleep, input.notify);
  const loadMeter = createLoadMeter({
    allowedOrigins: config.site.allowedOrigins,
    now: () => clock.now(),
    ...(saved === undefined ? {} : { initial: saved.load.meter }),
    ...(auditStageRequests === undefined
      ? {}
      : {
        approvedServiceOrigins: auditStageRequests.approvedServiceOrigins,
        ...(saved?.load.approvedServiceOrigins === undefined ? {} : { initialServiceOriginRequests: saved.load.approvedServiceOrigins }),
      }),
  });
  return { navigationPacer, intervalTracking, auditStage, loadMeter };
}

/** サイトの不調で止めた実行の終わり方（`decideRunExecutionEndReason` が決める値の1つ。ここでは、前の実行の記録を読むだけに使う）。 */
const SITE_UNAVAILABLE_END_REASON: Extract<RunExecutionEndReason, 'STOPPED_BY_SITE_UNAVAILABLE'> = 'STOPPED_BY_SITE_UNAVAILABLE';

/**
 * 前の実行が、robots.txt と sitemap.xml の段階で、サイトの不調で止まったか（サイトが応答しないときに Run を止める設計書 3.2.1 の最後の項目）。
 * 再開の入力の保存で、取得の結果がなく（`siteMetadata` が `null`）、実行の記録の最後の終わり方が `STOPPED_BY_SITE_UNAVAILABLE` のとき真。
 * 新しい Run（保存なし）では偽。最後の実行は core の `lastRunExecutionOf` で選ぶ（PRE42-CC 組 UI-K。CC-048）。
 */
export function stoppedAtSiteMetadataBefore(saved: RunCheckpoint | null): boolean {
  return saved !== null && saved.siteMetadata === null && stoppedBySiteUnavailabilityBefore(saved);
}

/** 再開の入力の保存の、最後の実行がサイトの不調で止まったか（新しい Run では偽）。 */
function stoppedBySiteUnavailabilityBefore(saved: RunCheckpoint | null): boolean {
  return saved !== null && lastRunExecutionOf(saved.executions)?.endReason === SITE_UNAVAILABLE_END_REASON;
}

/**
 * DEF-338 の M-6: この実行の始めの最小の間隔。前の実行がサイトの不調で止まった Run の再開は、確かめ直しで通った後と同じ 1 段の減速
 * （`slowedNavigationIntervalMs`）から始める（画面の中も Run 全体で空ける）。ほかは設定の値（保存の形は変えない。実行の記録から判定する）。
 */
export function startingMinIntervalMsOf(config: AuditConfig, saved: RunCheckpoint | null): number {
  const configuredMs = config.crawl.minNavigationIntervalMs;
  return stoppedBySiteUnavailabilityBefore(saved) ? slowedNavigationIntervalMs(configuredMs, configuredMs) : configuredMs;
}

/**
 * 再開した実行の pacer の `initial`（中断した Run の再開の設計書 4.9 の最後の項目。RR の Minor-1。R7b）。読み込みの回数と待ちの合計は、保存の
 * 値のまま。最後の読み込みの開始の時刻は、保存の値と、この実行の開始の時刻（`run()` の初めに 時計の `now()` で1回読んだ値）の遅い方にする（保存の
 * 値が `null` なら、この実行の開始の時刻）。
 * 理由: 監査の途中のページの読み込みは、保存に入らない（ページの保存は、そのページの監査を終えた後に書く）。そのため、保存の値は、前の回の
 * 実際の最後の読み込みより前の時刻になりうる（2回目の Ctrl+C や停電で、そのページの保存の前に終わった場合）。前の回の実際の最後の読み込みは、
 * この実行の開始より前なので、この実行の開始から最小の間隔を空ければ、実際の最後の読み込みからも、最小の間隔以上空く（再開のたびに、最大で
 * 最小の間隔の分だけ待つ）。
 */
function resumedNavigationPacerRecord(saved: NavigationPacerSnapshot, executionStartedAtMs: number): NavigationPacerSnapshot {
  const { lastNavigationStartedAtMs } = saved;
  return {
    navigationCount: saved.navigationCount,
    totalWaitMs: saved.totalWaitMs,
    lastNavigationStartedAtMs: lastNavigationStartedAtMs === null
      ? executionStartedAtMs
      : Math.max(lastNavigationStartedAtMs, executionStartedAtMs),
  };
}

/**
 * 外から渡した pacer を、この Run の記録だけを返す形に包む（CCX-22）。待ち・間隔の引き上げ・送った時刻の記録は、そのまま渡す（待ちの owner は
 * pacer のまま）。記録（`snapshot`）の回数と待ちの合計は、包んだ時点の記録からの差にする（呼ぶ側が先に行った読み込み（ログインの段）を、Run の
 * 負荷の記録と保存に入れない）。最後の読み込みの開始の時刻は、そのまま返す（再開の起点は、遅い方が安全な側）。
 */
function runScopedNavigationPacer(pacer: NavigationPacer): NavigationPacer {
  const baseline = pacer.snapshot();
  // PERF-03 S6: レーンとレーンの口は、包みの共通の形でそのまま渡す。
  return wrapNavigationPacer(pacer, {
    snapshot: (): NavigationPacerSnapshot => {
      const current = pacer.snapshot();
      return Object.freeze({
        navigationCount: current.navigationCount - baseline.navigationCount,
        totalWaitMs: current.totalWaitMs - baseline.totalWaitMs,
        lastNavigationStartedAtMs: current.lastNavigationStartedAtMs,
      });
    },
  });
}
