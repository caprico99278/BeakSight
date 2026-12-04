/**
 * Q37b（A-01）: Page Auditor の見張りと待ち（L1）。反応なしの長さ・Run の時間の上限・観察の窓から、進みの見張りの指定、page を見張りながら待つ形、
 * 期限を撤廃した段に渡す値、落ち着きの待ちを作る。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { PageSettlingResult } from '../../browser/page-settling.js';
import type { Clock } from '../../core/clock.js';
import type { ObservationWindows } from '../../core/observation-windows.js';
import {
  watchProgress,
  type ProgressSignalKind,
  type ProgressSignals,
  type ProgressWatchOptions,
  type WatchedOutcome,
} from '../../core/progress-watch.js';
import { openEndedStageDeadline } from '../../core/stage-deadline.js';
import type { DataRequestActivity } from '../../evidence/network-collector.js';
import type { AuditView } from './audit-ports.js';

/** 見張りと待ちの設定（Page Auditor の依存から決めた値）。 */
export interface AuditWatchSettings {
  readonly clock: Clock;
  /** L1: 進みの見張りの反応なしの長さ（ms）。 */
  readonly quietLimitMs: number;
  /** L0: Run の時間の上限の時刻（上限なしは `undefined`）。 */
  readonly runDeadlineAtMs: number | undefined;
  /** RB-2: 観察の窓の一式（落ち着きとスクロール）。 */
  readonly windows: ObservationWindows;
}

export class AuditWatch {
  readonly #clock: Clock;
  readonly #quietLimitMs: number;
  readonly #windows: ObservationWindows;
  /** L0: Run の時間の上限の時刻（期限の上限 `notAfterMs` に渡す形。上限なしは `undefined`）。 */
  readonly runDeadlineAtMs: number | undefined;

  constructor({ clock, quietLimitMs, runDeadlineAtMs, windows }: AuditWatchSettings) {
    this.#clock = clock;
    this.#quietLimitMs = quietLimitMs;
    this.runDeadlineAtMs = runDeadlineAtMs;
    this.#windows = windows;
  }

  /** L1: この Page Auditor の見張りの指定（反応なしの長さ・Run の時間の上限・中身の進みに数える印）。 */
  options(contentKinds?: readonly ProgressSignalKind[]): ProgressWatchOptions {
    return {
      quietLimitMs: this.#quietLimitMs,
      runDeadlineAtMs: this.runDeadlineAtMs ?? null,
      ...(contentKinds === undefined ? {} : { contentKinds }),
    };
  }

  /**
   * L1: `page` を見張りながら `work` を待つ（`watchProgress`。ページの自発の変化の印は `attachPageProgressSignals`）。反応なしの長さと Run の時間の上限は、
   * この Page Auditor のもの。`contentKinds` は、中身の進みに数える印（読み込みの段は全部）。
   */
  onPage<T>(
    view: AuditView,
    work: (signals: ProgressSignals) => Promise<T>,
    contentKinds?: readonly ProgressSignalKind[],
  ): Promise<WatchedOutcome<T>> {
    return watchProgress(async (signals) => {
      const detach = view.attachProgressSignals(signals);
      try {
        return await work(signals);
      } finally {
        detach();
      }
    }, this.options(contentKinds));
  }

  /** L1: 期限を撤廃した段で、期限の数を必ず受け取る部品に渡す値（Run の時間の上限より後にしない）。 */
  openEndedAtMs(): number {
    return openEndedStageDeadline(this.#clock.now(), this.runDeadlineAtMs);
  }

  /** L0: Run の時間の上限を過ぎたか（上限なしなら偽）。 */
  runTimeLimitPassed(): boolean {
    return this.runDeadlineAtMs !== undefined && this.#clock.now() >= this.runDeadlineAtMs;
  }

  /**
   * 落ち着きの待ち（T44R2 の M-5: 最初の読み込みと幅の走査の、唯一の呼び出しの形）。部品は `waitForPageSettled`、待ち方は `PAGE_SETTLING_PACING`。
   * L1: 期限（`crawl.resourceSettlingTimeoutMs`）は撤廃し、進みの見張りの口（`signals`）を渡す（新しい高さを読んだときだけ中身の進み）。部品が期限の数を
   * 必ず受け取るので、切らない値（`openEndedStageDeadline`）を渡す。
   */
  waitForSettled(view: AuditView, signals: ProgressSignals, dataActivity?: () => DataRequestActivity): Promise<PageSettlingResult> {
    return view.waitForSettled({
      deadlineAtMs: this.openEndedAtMs(),
      pollIntervalMs: this.#windows.pageSettle.pollIntervalMs,
      stableWindowMs: this.#windows.pageSettle.stableWindowMs,
      openDataRequestQuietMs: this.#windows.pageSettle.openDataRequestQuietMs,
      progress: signals,
      // AUD-2b: 主の読み込みでは、データの要求（network の collector の数）が届いたことも、落ち着きの条件にする。
      dataActivity,
      // EV-3: 内容の規則を当てる読み取り（データの要求を渡す主の読み込みと確かめ直し）では、見える読み込み中の表示が消えたことも条件にする（残ったまま
      // 何も動かなくなったら、準備が終わらないまま終えて、読み取りは続ける）。幅の走査は形だけを測るので、今のまま。
      awaitLoadingIndicators: dataActivity !== undefined,
    });
  }

  /** L1: 段の見張りの外（幅の走査の各幅）で落ち着きを待つ。その page を自分で見張り、見張りが終えたら待ちをやめる（結果は使わない）。 */
  async waitForSettledWatched(view: AuditView): Promise<void> {
    await this.onPage(view, (signals) => this.waitForSettled(view, signals));
  }
}
