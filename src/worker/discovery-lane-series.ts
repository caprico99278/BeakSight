/**
 * PERF-06 L5（設計書 `doc/design/2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 2 章・8 章）: 操作のさがしの作業のレーンと認証の系列の唯一の持ち主。
 * - 2 本目のログインがない段（`NONE`）: どの作業も系列 0（印のない Context。今と同じ）。並べ方はスケジューラの並列度のまま。
 * - 2 本目のログインが成功しなかった段（`FAILED`）: 系列 0 で P=1。最初に答えの出た作業（読めたか、切れたか）で 1 本目が生きているかを 1 回だけ知らせる。
 * - 2 本目のログインの状態を系列 2 に入れた段（`SEEDED`）: 確かめの間は系列 1 で 1 つずつ読む。最初に答えの出た作業が読めたら、系列 1 と 2 の 2 本（レーン 0 が
 *   系列 1、レーン 1 が系列 2）。切れていたら系列 1 を捨て、その作業を捨てて系列 2 で 1 つずつ（2 本目が一番新しいログインなので生き残る。ログインし直さない）。
 *   2 本の途中でどちらかの系列が切れたら、その系列を捨てて生き残りの系列で 1 つずつ。生き残りも切れたら今のセッションの切れ（止めて DEF-200）。
 * 読めなかった（読み込みの失敗・不調など）作業は答えにしない（確かめを続ける。確かめのないまま終われば知らせない＝親は今の決まりで止める）。
 * 新しい秒の値を持たない。判断はプロファイルに覚えさせない（Run ごと）。
 * PERF-07 の R5: READ の段も同じ部品を使う（操作のさがしの段の 2 系列を持ち越した段は `carried`。確かめをせずに系列 1・2 の 2 本から始め、途中の片方の切れは同じ扱い）。
 * 操作のさがしの段の終わりに持ち越す 2 系列は `carriedSeries`。
 */
import type { DiscoveryLanesDecision } from '../discovery/discovery-result.js';
import { FIRST_LANE_AUTH_SERIES, LANE_LOGIN_AUTH_SERIES, LANE_LOGIN_FAILED_DECISION, type LaneLoginSeed } from './chain-stage.js';

// PERF-06 L6: 判断の閉じた一覧（`DISCOVERY_LANES_DECISIONS`）の持ち主は成果物の値の一覧（`src/discovery/discovery-result.ts`。schema の enum と同じ）。

/** 印のない Context の系列（`UNMARKED_AUTH_SERIES` と同じ値。factory を import しない）。 */
const UNMARKED_SERIES = 0;

/** 答えの出た作業の扱い（`ALIVE` は読めた、`SURVIVED` はその作業を捨てて生き残りの系列で読み直す、`LOST` は今のセッションの切れ）。 */
export type DiscoveryLaneOutcome = 'ALIVE' | 'SURVIVED' | 'LOST';

export class DiscoveryLaneSeries {
  readonly #mode: 'NONE' | 'FAILED' | 'SEEDED';
  readonly #parallel: boolean;
  readonly #onChecked: ((alive: boolean) => void) | undefined;
  #checking: boolean;
  /** `SEEDED` の生きている系列（レーンの順）。確かめの間は系列 1 だけ。 */
  #live: number[] = [FIRST_LANE_AUTH_SERIES];
  #decision: DiscoveryLanesDecision | null;

  /**
   * `seed` は段の始めの 2 本目のログインの結果（なければ `undefined`）、`seeded` はその状態を系列 2 に入れられたか（入れられなければ成功しなかった段と同じ）、
   * `parallel` は並列度が 2 以上か、`onChecked` は 1 本目の確かめの受け手（1 回だけ呼ぶ）。
   */
  constructor(options: {
    readonly seed: LaneLoginSeed | undefined;
    readonly seeded: boolean;
    readonly parallel: boolean;
    readonly onChecked?: ((alive: boolean) => void) | undefined;
    /**
     * PERF-07 の R5（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 6 章）: READ の段が、操作のさがしの段の 2 系列（判断 `P2` で 2 系列とも生きて
     * いた）を持ち越して系列 1・2 に入れたか。真なら確かめをせずに系列 1 と 2 の 2 本から始める（`seed` は使わない）。途中の片方の切れは `SEEDED` と同じ。
     */
    readonly carried?: boolean | undefined;
  }) {
    const carried = options.carried === true;
    this.#mode = carried ? 'SEEDED' : options.seed === undefined ? 'NONE' : options.seeded ? 'SEEDED' : 'FAILED';
    this.#parallel = options.parallel;
    this.#onChecked = options.onChecked;
    this.#checking = !carried && this.#mode !== 'NONE';
    if (carried) {
      this.#live = [FIRST_LANE_AUTH_SERIES, LANE_LOGIN_AUTH_SERIES];
    }
    this.#decision = this.#mode === 'FAILED' ? LANE_LOGIN_FAILED_DECISION : null;
  }

  /**
   * PERF-07 の R5: 次の段（READ）へ持ち越す 2 系列（判断が `P2` で、段の終わりに 2 系列とも生きているときだけ。ほかは `null`）。
   */
  get carriedSeries(): readonly [number, number] | null {
    const [first, second] = this.#live;
    return this.#decision === 'P2' && this.#live.length === 2 && first !== undefined && second !== undefined ? [first, second] : null;
  }

  /** ほかの作業と重ねずに取るか（確かめの間と、系列が 1 つだけの間）。2 本目のログインのない段は、スケジューラの並列度のまま（偽）。 */
  get exclusive(): boolean {
    return this.#checking || (this.#mode === 'SEEDED' && this.#live.length < 2);
  }

  /** そのレーンの作業の系列。 */
  seriesOf(lane: number): number {
    if (this.#mode !== 'SEEDED') {
      return UNMARKED_SERIES;
    }
    return this.#live.length >= 2 ? this.#live[lane] ?? this.#live[0] ?? FIRST_LANE_AUTH_SERIES : this.#live[0] ?? FIRST_LANE_AUTH_SERIES;
  }

  /**
   * 系列 `series` で読んだ作業の答え（`lost` はセッションの切れを見つけたか。読めた作業と切れた作業だけを渡す）。確かめの間なら 1 本目の確かめを知らせる。
   */
  answered(series: number, lost: boolean): DiscoveryLaneOutcome {
    if (this.#checking) {
      this.#checking = false;
      this.#onChecked?.(!lost);
      if (this.#mode !== 'SEEDED') {
        return lost ? 'LOST' : 'ALIVE';
      }
      this.#live = lost ? [LANE_LOGIN_AUTH_SERIES] : [FIRST_LANE_AUTH_SERIES, LANE_LOGIN_AUTH_SERIES];
      this.#decision = !this.#parallel ? 'P1_NOT_ELIGIBLE' : lost ? 'P1_SINGLE_SESSION' : 'P2';
      return lost ? 'SURVIVED' : 'ALIVE';
    }
    if (!lost) {
      return 'ALIVE';
    }
    if (this.#mode === 'SEEDED' && this.#live.length >= 2 && this.#live.includes(series)) {
      this.#live = this.#live.filter((live) => live !== series);
      return 'SURVIVED';
    }
    return 'LOST';
  }

  /** レーンの判断（2 本目のログインのない段と、確かめの答えの出ないまま終わった段は `null`）。 */
  get decision(): DiscoveryLanesDecision | null {
    return this.#decision;
  }
}
