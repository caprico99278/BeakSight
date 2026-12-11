import {
  beforeNavigationOf,
  isLaneNavigationPacer,
  NavigationPacerHaltedError,
  wrapNavigationPacer,
  type LaneNavigationPacer,
  type NavigationLoadKind,
  type NavigationPacer,
} from '../crawl/navigation-pacer.js';

/**
 * PERF-06 の D7（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 設計変更履歴の D4〜D6 の (5)。PERF-02・03 設計書 6 章）:
 * ページの作業の止めの制御の唯一の部品。点検の段（`RunCoordinator`）と操作のさがし（`discovery-run.ts`）が同じ形で使う。
 * - 止めの印（`halt`）: 並列度が 2 以上のときだけ立て、Run で 1 つの pacer を止める（`halt`）。P=1 は印も包みもなし（今のまま）。
 * - halt で断られた覚え: 包んだ pacer（`trackingPacer`）が、止めた pacer に許可を断られたレーンを覚える（`startLane` で外す。`isHaltRefusal`）。
 * - 捨てた作業の列（`drop`・`takeDropped`）: 取った順に残し、待ち行列より先に取り直す（何を捨てるかの記録の形は呼ぶ側の口。点検の段は `AUDITING`、
 *   操作のさがしは `READING` のまま）。
 * - 確かめ直しのきっかけ: 止めの中で最初に確定した不調の作業だけ（`laterTrigger`・`commitTrigger`）。
 * - 再開: 止めの中の作業がすべて確定するか捨てられた後の取り出し（`admitsClaim`）で印を外す（pacer の `resume`）。
 * - 実行中の作業の数と、ほかと重ねない作業（確かめ直しなど。どれかは呼ぶ側が決める）の印（`claimed`・`settled`）。
 * halt・resume を呼ぶのは、この部品だけ。新しい秒の値を持たない。
 */
export class PageWorkHalt<Dropped> {
  readonly #parallelism: number;
  readonly #pacer: LaneNavigationPacer | null;
  #halted = false;
  #triggerCommitted = false;
  #worksInFlight = 0;
  #exclusiveInFlight = false;
  readonly #rejectedLanes = new Set<number>();
  readonly #dropped: Dropped[] = [];

  constructor(parallelism: number, pacer: NavigationPacer) {
    this.#parallelism = parallelism;
    this.#pacer = parallelism >= 2 && isLaneNavigationPacer(pacer) ? pacer : null;
  }

  /** 止めの印が立っているか。 */
  get halted(): boolean {
    return this.#halted;
  }

  /** 取って確定も捨てもしていない作業の数。 */
  get worksInFlight(): number {
    return this.#worksInFlight;
  }

  /** 止める（P≥2 だけ。立っていれば何もしない）。 */
  halt(): void {
    if (this.#parallelism < 2 || this.#halted) {
      return;
    }
    this.#halted = true;
    this.#triggerCommitted = false;
    this.#pacer?.halt();
  }

  /**
   * 取り出しの前の確かめ。ほかと重ねない作業の中と、止めの中で片付いていない作業がある間は偽。止めの中の作業がすべて片付いていれば、印を外して真。
   */
  admitsClaim(): boolean {
    if (this.#exclusiveInFlight || (this.#halted && this.#worksInFlight > 0)) {
      return false;
    }
    if (this.#halted) {
      this.#halted = false;
      this.#triggerCommitted = false;
      this.#pacer?.resume();
    }
    return true;
  }

  /** 作業を取った（`exclusive` は、ほかと重ねない作業か）。 */
  claimed(exclusive: boolean): void {
    this.#worksInFlight += 1;
    this.#exclusiveInFlight = exclusive;
  }

  /** 作業を確定したか捨てた。 */
  settled(): void {
    this.#worksInFlight -= 1;
    this.#exclusiveInFlight = false;
  }

  /** レーンに渡す pacer（P≥2 なら、止めた pacer に許可を断られたレーンを覚える包み。P=1 はそのまま）。 */
  trackingPacer(pacer: NavigationPacer): NavigationPacer {
    if (this.#parallelism < 2) {
      return pacer;
    }
    return wrapNavigationPacer(pacer, {
      beforeNavigation: async (lane?: number, load?: NavigationLoadKind): Promise<number> => {
        try {
          return await beforeNavigationOf(pacer, lane, load);
        } catch (error) {
          if (error instanceof NavigationPacerHaltedError) {
            this.#rejectedLanes.add(lane ?? 0);
          }
          throw error;
        }
      },
    });
  }

  /** レーンの作業を始める（前の作業の断られた覚えを外す）。 */
  startLane(lane: number): void {
    this.#rejectedLanes.delete(lane);
  }

  /** このレーンの今の作業が、止めた pacer に許可を断られたか。 */
  rejected(lane: number): boolean {
    return this.#rejectedLanes.has(lane);
  }

  /** 作業の例外が、止めた pacer の断りによるものか（ほかの例外は呼ぶ側が今どおり投げる）。 */
  isHaltRefusal(error: unknown, lane: number): boolean {
    return error instanceof NavigationPacerHaltedError || this.rejected(lane);
  }

  /** 確定せずに捨てた作業を、取った順に残す。 */
  drop(item: Dropped): void {
    this.#dropped.push(item);
  }

  /** 捨てた作業が残っているか。 */
  get hasDropped(): boolean {
    return this.#dropped.length > 0;
  }

  /** 捨てた作業のうち、取れる最初のものを取り直す（なければ `undefined`）。 */
  takeDropped(canTake: (item: Dropped) => boolean = () => true): Dropped | undefined {
    const index = this.#dropped.findIndex(canTake);
    return index < 0 ? undefined : this.#dropped.splice(index, 1)[0];
  }

  /** 不調の作業が、止めの中できっかけより後に確定した作業か（確かめ直さずに捨てる）。 */
  laterTrigger(): boolean {
    return this.#halted && this.#triggerCommitted;
  }

  /** 不調の作業を確定した（止めの中なら、その作業を確かめ直しのきっかけにする）。 */
  commitTrigger(): void {
    if (this.#halted) {
      this.#triggerCommitted = true;
    }
  }
}
