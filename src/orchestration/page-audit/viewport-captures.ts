/**
 * Q37f（A-01）: 1 つのビューポート（Passive の主の読み込み）の、段の集めた状態と時刻の記録（AUD-2a）と、段を時刻つきで実行する口。Page Auditor の
 * `#auditViewport` から分けた（振る舞いは同じ）。
 */

import type { Clock } from '../../core/clock.js';
import type { EvidenceCapture, EvidenceStateId, PageAuditStage, PageId } from '../../core/contracts.js';
import type { DebugTimingLog } from '../../core/debug-timing.js';
import type { ProgressSignals } from '../../core/progress-watch.js';
import type { AuditView, CaptureLocation } from './audit-ports.js';
import type { AttemptStage, StageAttempt, StageFailureReason, StageRunner } from './stage-runner.js';

/**
 * AUD-2a: ビューポートの状態 ID と、ビューポートを始めた時刻（作った時刻。間隔の待ちの後）と、直前に終えた段の集めた状態と時刻（段を始めていなければ
 * `null`）。
 */
export class ViewportCaptures {
  readonly stateId: EvidenceStateId;
  readonly #clock: Clock;
  readonly #startedAt: string;
  #last: EvidenceCapture | null = null;

  constructor(clock: Clock, stateId: EvidenceStateId) {
    this.#clock = clock;
    this.stateId = stateId;
    this.#startedAt = clock.date().toISOString();
  }

  /** 直前に終えた段の、集めた状態と時刻（Evidence の既定）。 */
  get last(): EvidenceCapture | null {
    return this.#last;
  }

  /** ビューポートを始めた時刻から今までの、`phase` の集めた状態と時刻（読み込み全体から集めた Evidence。位置は持たない）。 */
  viewport(phase: PageAuditStage, url: string | null): EvidenceCapture {
    return Object.freeze({
      stateId: this.stateId,
      phase,
      startedAt: this.#startedAt,
      finishedAt: this.#clock.date().toISOString(),
      url,
      scrollPosition: null,
    });
  }

  /** 段の始めの時刻。 */
  stageStartedAt(): string {
    return this.#clock.date().toISOString();
  }

  /** 段の終わりに、始めの時刻と、終えたときの URL と位置（読まなかったら `null`）を、直前に終えた段として残す。 */
  finishStage(phase: PageAuditStage, startedAt: string, location: CaptureLocation | null): void {
    this.#last = Object.freeze({
      stateId: this.stateId,
      phase,
      startedAt,
      finishedAt: this.#clock.date().toISOString(),
      url: location?.url ?? null,
      scrollPosition: location?.scrollPosition ?? null,
    });
  }
}

/** 段を時刻つきで実行する口の材料。 */
export interface CapturedAttemptInput {
  readonly runner: StageRunner;
  readonly view: Pick<AuditView, 'captureLocation'>;
  readonly captures: ViewportCaptures;
  readonly pageId: PageId;
  readonly debugTiming: DebugTimingLog;
}

/**
 * L1: Passive の段階は、既定で、進みの見張りで待つ（期限はない）。AUD-2a: 段の始めと終わりの時刻と、終えたときの URL と位置を、集めた状態と時刻
 * （`captures.last`）に残す。位置は、見張りの中で段の値を得た後に読む（見張りが段を終えた後は読まない。L1b の途中の記録を待たずに返すため）。見放さない段
 * （別の Context）は、Passive の page の位置を読まない。
 */
export function capturedAttemptOf({ runner, view, captures, pageId, debugTiming }: CapturedAttemptInput): AttemptStage {
  return async <T>(
    stage: PageAuditStage,
    work: (signals: ProgressSignals | null) => Promise<T>,
    watched = true,
    failureReason?: StageFailureReason,
    keepOnWatchEnd = false,
  ): Promise<StageAttempt<T>> => {
    const startedAt = captures.stageStartedAt();
    let location: CaptureLocation | null = null;
    // DBG-1: 段ごと（落ち着き・axe・撮影・開いた状態の確かめなど）の時間を測る（切なら何もしない）。
    const result = await debugTiming.measure('AUDIT_STAGE', () => ({ pageId, stateId: captures.stateId, part: stage }), () => runner.attempt(stage, async (signals) => {
      const value = await work(signals);
      if (watched && signals?.signal.aborted !== true) {
        location = await view.captureLocation();
      }
      return value;
    }, watched, failureReason, keepOnWatchEnd));
    // 段の中（閉包）で代入するので、型の絞り込みを外して読む。
    captures.finishStage(stage, startedAt, location as CaptureLocation | null);
    return result;
  };
}
