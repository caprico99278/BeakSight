import type { RunProgressPageWork } from '../core/contracts.js';

/** 1 つの作業の、終わった試行の時間（`spentMs`）と、今の試行の始まり（実行していなければ `null`）。 */
interface WorkTime {
  readonly inRemaining: boolean;
  spentMs: number;
  startedAtMs: number | null;
}

/**
 * DEF-332（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.4）: 点検の段の、画面の作業の時間の唯一の持ち主（残り時間の
 * 見積もりの元。1 つの実行の間だけで、保存しない）。作業の時間は、実行（`schedulePageWorks` の `run`）の間だけで、論理の順の確定を待つ時間を入れない。作り直しの
 * 試行の時間は足す。時計が戻っても負にしない。
 */
export class PageWorkTimes<Work extends object> {
  readonly #now: () => number;
  readonly #works = new Map<Work, WorkTime>();
  #finishedWorkMs = 0;
  #finishedPages = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** 作業の試行を始める。`inRemaining` は、残りの画面の 1 つか（EV-5 の読み直しは偽。読んでいる途中の画面に出さない）。 */
  start(work: Work, inRemaining: boolean): void {
    const time = this.#works.get(work) ?? { inRemaining, spentMs: 0, startedAtMs: null };
    time.startedAtMs = this.#now();
    this.#works.set(work, time);
  }

  /** 作業の試行を終える（この後の確定を待つ時間は数えない）。 */
  stop(work: Work): void {
    const time = this.#works.get(work);
    if (time !== undefined) {
      time.spentMs = this.#elapsedOf(time);
      time.startedAtMs = null;
    }
  }

  /** 画面を読み終えた（結果を残した）。 */
  finish(work: Work): void {
    const time = this.#works.get(work);
    if (time !== undefined) {
      this.#finishedWorkMs += this.#elapsedOf(time);
      this.#finishedPages += 1;
      this.#works.delete(work);
    }
  }

  /** 作業を捨てた（読み終えた後は何もしない）。 */
  discard(work: Work): void {
    this.#works.delete(work);
  }

  snapshot(): RunProgressPageWork {
    return {
      finishedWorkMs: this.#finishedWorkMs,
      finishedPages: this.#finishedPages,
      inProgressMs: [...this.#works.values()].filter(({ inRemaining }) => inRemaining).map((time) => this.#elapsedOf(time)),
    };
  }

  #elapsedOf(time: WorkTime): number {
    return time.spentMs + (time.startedAtMs === null ? 0 : Math.max(0, this.#now() - time.startedAtMs));
  }
}
