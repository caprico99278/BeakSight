import type { PageId } from '../core/contracts.js';
import { isPositiveSafeInteger } from '../core/guards.js';
import type { DebugTimingLog } from '../core/debug-timing.js';
import { waitUnlessCancelled } from '../core/deadline.js';
import { RUN_LANE_MIN_READ_INTERVAL_MS, type RunLaneChange, type RunLaneGovernorFactory } from '../core/run-lane-governor.js';
import { createPageWork, transitionPageWork, type PageWork, type PageWorkId } from './page-work.js';

/**
 * PERF-02 の S2（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章）: 点検の段のページの作業を、取得（claim）→ 実行 → 確定 の
 * 3 つで並べるスケジューラの核。待ち行列・網羅の判定・停止の理由は持たない（port の向こうの `RunCoordinator` と `CrawlFrontier` の持ち物）。
 * - 実行だけを最大 P 本（`parallelism`）重ねる。取得と確定は 1 つの流れで順に行い、確定の await の間に取得しない。
 *   PERF-09 G3: 枠の口（`capacity`）があれば、実行の数をその枠（P 以下）までにする（途中で変わってよい。実行中の作業は捨てない）。
 *   DEF-414: 枠で止まっている間は、読み直しの口（`recheck`）の間隔でも枠を読み、上がれば作業の終わりを待たずに始める。
 * - 確定は取った順（論理の順）。先の作業が終わるまで、後の作業の結果は確定を待つ（`AWAITING_COMMIT`）。
 * - 確定を待つ窓 W（`window`）: 確定を待つ結果（先頭でない実行中の作業も、終われば待つので数える）が W 件に達したら、新しく取らない（背圧）。
 * - 作り直し（確定の口が `RETRY`）の作業は、新しい取得より先に枠をもらう。
 * - 終わりの条件: 取得の口が何も返さず、`WAITING`・`RUNNING`・`AWAITING_COMMIT` の作業がどれも 0。取得の口が何も返さなくても、実行中か確定待ちの作業があれば、
 *   それが確定した後（子が増えうる）にもう一度取る。
 * - 実行か確定が失敗したら、新しく取らず、確定もせず、実行中の作業が終わるのを待ってから、最初の失敗を投げる。
 * - P23: 実行の口は、結果より先に枠を返してよい（`releaseLane`）。返した枠には次の作業を始め、返した作業は終わるまで実行中（確定を待つ数・終わりの条件）に数える。
 * - P25: 実行の口は、途中で取得の口が返す作業が増えたことを知らせてよい（`wake`）。知らせを受けたら、空いた枠を埋め直す。
 * 並列度と窓の既定は 1（直列。今の輪と同じ順に、取得・実行・確定を 1 件ずつ行う）。新しい秒の値を持たない。
 */

/** 取得の口が返す 1 件（`item` は port の側の記録。スケジューラは中を見ない）。 */
export interface PageWorkClaim<Item> {
  readonly pageId: PageId;
  readonly revisit: number | null;
  readonly item: Item;
}

/** 実行と確定の口が受け取る作業（今の試行の識別と、取得の口が返した記録）。 */
export interface ScheduledPageWork<Item> {
  readonly id: PageWorkId;
  readonly item: Item;
}

/** 実行の結果。`FINISHED` は確定を待ち、`DROPPED` は捨てる（確定しない）。 */
export type PageWorkRunOutcome<Result> =
  | { readonly kind: 'FINISHED'; readonly result: Result }
  | { readonly kind: 'DROPPED' };

/** 確定の結果。`RETRY` は作り直し（試行を 1 増やして、もう一度実行する）。`DROPPED` は確定せずに捨てる（作り直せない作業。port の側は何も書かない）。 */
export type PageWorkCommitOutcome = 'COMMITTED' | 'RETRY' | 'DROPPED';

/** スケジューラの口（取得・実行・確定）。 */
export interface PageWorkSchedulerPorts<Item, Result> {
  /**
   * 次の作業を取る（新しいページを始めない理由の確かめ・待ち行列の取り出し・`AUDITING` への印を、await を挟まずに続けて行う）。今は取れなければ `undefined`。
   * 確定の途中には呼ばれない。
   */
  readonly claim: () => PageWorkClaim<Item> | undefined;
  /**
   * 作業を実行する（`lane` は 0 から P−1 の実行の枠の番号。同時に同じ枠で 2 つの作業を実行しない）。共有の状態には書かない。
   * P23: `releaseLane` を呼ぶと、結果を待たずに枠を返す（その後は枠を使わない。2 回目からは何もしない）。呼ばなければ、終わったときに返す。
   * P25: `wake` を呼ぶと、作業の終わりを待たずに、空いた枠を埋め直す（実行の途中で取得の口が返す作業が増えたとき。確定はしない）。
   */
  readonly run: (work: ScheduledPageWork<Item>, lane: number, releaseLane: () => void, wake: () => void) => Promise<PageWorkRunOutcome<Result>>;
  /** 結果を確定する（論理の順に 1 件ずつ。共有の状態にはここで書く）。 */
  readonly commit: (work: ScheduledPageWork<Item>, result: Result) => Promise<PageWorkCommitOutcome>;
}

/** 並列度 P と確定を待つ窓 W（どちらも正の整数。P の既定は 1、W の既定は P。設計者の判断 2026-11-25）。 */
export interface PageWorkSchedulerOptions {
  readonly parallelism?: number;
  readonly window?: number;
  /**
   * PERF-09 G3: 今の実行の枠（正の整数。P を超える値は P として扱う）。作業を始める前に毎回読む。下がると、実行中の数が枠を下回るまで新しく始めない
   * （実行中の作業は捨てない）。上がると、次に埋める時に枠まで始める。省略は P 固定（今と同じ）。窓 W と終わりの条件は変えない。
   */
  readonly capacity?: () => number;
  /**
   * DEF-414: 枠の読み直し（`capacity` があるときだけ）。実行の数が枠で止まって P より少なく、取れる作業が残っている（作り直しを待つ作業があるか、
   * 前の確定の後に取得の口がまだ空を返していない）間は、`intervalMs` ごとに `capacity` を読み直し、上がれば次の作業を始める。待ちは `wait`
   * （打ち切りの印 `cancel` が付けば返る）。作業の終わり・止める合図（`stopSignal`）・終わりで待ちを打ち切る。止める合図の後は読み直さない。
   */
  readonly recheck?: {
    readonly intervalMs: number;
    readonly wait: (ms: number, cancel: AbortSignal) => Promise<void>;
    readonly stopSignal?: AbortSignal | undefined;
  };
}

/**
 * PERF-09 G4: 段のスケジューラの選択（3 つの段の共通）。governor があれば、上限 `parallelism`（`runLaneLimitOf` の結果）と減速の読み取りで作り、その枠を渡す。
 * なければ固定の並列度だけ（今と同じ）。窓は既定（上限のまま）。
 * G5（設計書 4 章）: 測りの記録が入なら、枠の変化を `LANE_CAP` に 1 行ずつ書く（理由の閉じた一覧と新しい枠だけ。URL・秘密を含めない）。切なら受け手を渡さない。
 */
export const laneSchedulerOptionsOf = (
  parallelism: number,
  governor: RunLaneGovernorFactory | undefined,
  stage: {
    readonly decelerated: () => boolean;
    readonly debugTiming: DebugTimingLog;
    /** DEF-414: 段の止める合図（読み直しの待ちを打ち切り、その後は読み直さない）。 */
    readonly stopSignal?: AbortSignal | undefined;
    /** DEF-414: 読み直しの待ちの口（テストの注入。省略は本物のタイマー）。 */
    readonly recheckWait?: ((ms: number, cancel: AbortSignal) => Promise<void>) | undefined;
  },
):PageWorkSchedulerOptions => {
  if (governor === undefined) {
    return { parallelism };
  }
  const { debugTiming, decelerated } = stage;
  const onChange = debugTiming.enabled
    ? (change: RunLaneChange): void => debugTiming.record(() => ({ point: 'LANE_CAP', part: change.reason, counts: { capacity: change.capacity } }))
    : undefined;
  return {
    parallelism,
    capacity: governor({ maxParallelism: parallelism, decelerated, onChange }).capacity,
    // DEF-414: 枠を読む間の最小（governor の SSOT）ごとに読み直す。
    recheck: { intervalMs: RUN_LANE_MIN_READ_INTERVAL_MS, wait: stage.recheckWait ?? waitUnlessCancelled, stopSignal: stage.stopSignal },
  };
};

interface Slot<Item, Result> {
  work: PageWork;
  readonly item: Item;
  result: Result | undefined;
}

/**
 * 作業を並べて、すべて確定するか捨てるまで進める。並列度と窓が正の整数でなければ `RangeError` を投げる（呼び出しの時点で）。
 */
export const schedulePageWorks = <Item, Result>(
  ports: PageWorkSchedulerPorts<Item, Result>,
  options: PageWorkSchedulerOptions = {},
): Promise<void> => {
  const parallelism = options.parallelism ?? 1;
  const window = options.window ?? parallelism;
  if (!isPositiveSafeInteger(parallelism)) {
    throw new RangeError('page work parallelism must be a positive safe integer');
  }
  if (!isPositiveSafeInteger(window)) {
    throw new RangeError('page work window must be a positive safe integer');
  }
  if (options.recheck !== undefined && !isPositiveSafeInteger(options.recheck.intervalMs)) {
    throw new RangeError('page work recheck interval must be a positive safe integer');
  }
  return driveScheduler(ports, parallelism, window, options.capacity, options.capacity === undefined ? undefined : options.recheck);
};

const driveScheduler = async <Item, Result>(
  ports: PageWorkSchedulerPorts<Item, Result>,
  parallelism: number,
  window: number,
  capacityOf: (() => number) | undefined,
  recheck: PageWorkSchedulerOptions['recheck'],
): Promise<void> => {
  /** 終わっていない作業（論理の順。先頭が次に確定する作業）。 */
  const open: Slot<Item, Result>[] = [];
  const freeLanes = Array.from({ length: parallelism }, (_, lane) => lane);
  let nextOrder = 0;
  /** 枠を使っている実行の数。 */
  let running = 0;
  /** 終わっていない実行の数（P23: 枠を先に返した実行を含む）。 */
  let inFlight = 0;
  /** 実行か確定の失敗（最初のものを投げる。実行の終わりの知らせの中でも足すので、配列で持つ）。 */
  const failures: unknown[] = [];
  const failed = (): boolean => failures.length > 0;
  // 実行の終わりの知らせ（終わった印と、待っている流れを起こす口）。
  let signaled = false;
  let wake: (() => void) | null = null;
  const signal = (): void => {
    signaled = true;
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  const nextSignal = (): Promise<void> => {
    if (signaled) {
      signaled = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      wake = () => {
        signaled = false;
        resolve();
      };
    });
  };
  const fail = (error: unknown): void => {
    failures.push(error);
  };
  /** DEF-414: 前の埋めが、枠だけで止まったか（空いた実行の枠があり、窓にも空きがあった）。 */
  let heldByCapacity = false;
  /** DEF-414: 取得の口が空を返してから、まだ何も確定していない（子が増えていない）。 */
  let claimEmpty = false;

  const startRun = (slot: Slot<Item, Result>): void => {
    const lane = freeLanes.shift();
    if (lane === undefined) {
      throw new Error('page work scheduler has no free lane');
    }
    slot.work = transitionPageWork(slot.work, 'RUNNING');
    running += 1;
    inFlight += 1;
    let laneHeld = true;
    const releaseLane = (): void => {
      if (!laneHeld) {
        return;
      }
      laneHeld = false;
      running -= 1;
      freeLanes.push(lane);
      freeLanes.sort((left, right) => left - right);
      signal();
    };
    let started: Promise<PageWorkRunOutcome<Result>>;
    try {
      started = ports.run({ id: slot.work.id, item: slot.item }, lane, releaseLane, signal);
    } catch (error) {
      started = Promise.reject(error);
    }
    started.then((outcome) => {
      if (outcome.kind === 'FINISHED') {
        slot.work = transitionPageWork(slot.work, 'AWAITING_COMMIT');
        slot.result = outcome.result;
      } else {
        slot.work = transitionPageWork(slot.work, 'DROPPED');
      }
    }).catch(fail).finally(() => {
      inFlight -= 1;
      // 知らせは 1 回（枠をまだ持っていれば、返すときに知らせる）。
      if (laneHeld) {
        releaseLane();
      } else {
        signal();
      }
    });
  };

  /** 確定を待つ結果になりうる作業の数（確定待ちと、先頭でない実行中の作業）。 */
  const pendingResults = (): number =>
    open.filter((slot, index) => slot.work.state === 'AWAITING_COMMIT' || (index > 0 && slot.work.state === 'RUNNING')).length;

  /** 今の実行の枠に空きがあるか（枠の口がなければ P 固定。枠が正の整数でなければ誤り）。 */
  const hasRoom = (): boolean => {
    if (freeLanes.length === 0) {
      return false;
    }
    if (capacityOf === undefined) {
      return true;
    }
    const capacity = capacityOf();
    if (!isPositiveSafeInteger(capacity)) {
      throw new RangeError('page work capacity must be a positive safe integer');
    }
    return running < Math.min(capacity, parallelism);
  };

  /** 空いた枠を埋める（作り直しの作業が先。次に、窓に空きがあれば新しく取る。取得の口が何も返さなければ、この回は止める）。 */
  const fill = (): void => {
    heldByCapacity = false;
    for (const slot of open) {
      if (slot.work.state !== 'WAITING') {
        continue;
      }
      if (!hasRoom()) {
        heldByCapacity = freeLanes.length > 0;
        return;
      }
      startRun(slot);
    }
    for (;;) {
      if (pendingResults() >= window || failed()) {
        return;
      }
      if (!hasRoom()) {
        heldByCapacity = freeLanes.length > 0;
        return;
      }
      const claimed = ports.claim();
      if (claimed === undefined) {
        claimEmpty = true;
        return;
      }
      const slot: Slot<Item, Result> = {
        work: createPageWork({ pageId: claimed.pageId, order: nextOrder, revisit: claimed.revisit }),
        item: claimed.item,
        result: undefined,
      };
      nextOrder += 1;
      open.push(slot);
      startRun(slot);
    }
  };

  /** 先頭から、確定を待つ作業を論理の順に確定する（捨てた作業は外す）。 */
  const commitReady = async (): Promise<void> => {
    for (let head = open[0]; head !== undefined && !failed(); head = open[0]) {
      if (head.work.state === 'DROPPED') {
        open.shift();
        continue;
      }
      if (head.work.state !== 'AWAITING_COMMIT') {
        return;
      }
      const outcome = await ports.commit({ id: head.work.id, item: head.item }, head.result as Result);
      if (outcome !== 'RETRY') {
        head.work = transitionPageWork(head.work, outcome);
        open.shift();
        claimEmpty &&= outcome !== 'COMMITTED';
      } else {
        head.work = transitionPageWork(head.work, 'WAITING');
        head.result = undefined;
      }
    }
  };

  /**
   * DEF-414: 枠を読み直すか（読み直しの口があり、失敗も止める合図もなく、前の埋めが枠だけで止まり、取れる作業が残っている）。
   * 枠が P のとき・作業がないときは読まない。
   */
  const shouldRecheck = (): boolean => recheck !== undefined && !failed() && heldByCapacity
    && recheck.stopSignal?.aborted !== true
    && (!claimEmpty || open.some((slot) => slot.work.state === 'WAITING'));

  /** DEF-414: 実行の終わりの知らせか、読み直しの間の早い方まで待つ。待ちは返る前に必ず打ち切る（止める合図でも打ち切る）。 */
  const nextSignalOrRecheck = async (interval: NonNullable<typeof recheck>): Promise<void> => {
    const cancel = new AbortController();
    const onStop = (): void => {
      cancel.abort();
    };
    interval.stopSignal?.addEventListener('abort', onStop, { once: true });
    const signaled = nextSignal();
    const ownWake = wake;
    let waited: Promise<void>;
    try {
      waited = interval.wait(interval.intervalMs, cancel.signal);
    } catch (error) {
      waited = Promise.reject(error);
    }
    try {
      await Promise.race([signaled, waited.catch(fail)]);
    } finally {
      // 知らせを待つ口を残さない（後の知らせを、捨てた待ちが受け取らないように）。
      if (wake === ownWake) {
        wake = null;
      }
      cancel.abort();
      interval.stopSignal?.removeEventListener('abort', onStop);
    }
  };

  for (;;) {
    try {
      await commitReady();
      if (!failed()) {
        fill();
      }
    } catch (error) {
      fail(error);
    }
    if (failed() ? inFlight === 0 : open.length === 0) {
      break;
    }
    if (!failed() && inFlight === 0) {
      // 実行中がなく、先頭が確定も実行もできない（起きない形。黙って止まらないための誤り）。
      fail(new Error('page work scheduler cannot make progress'));
      continue;
    }
    if (recheck !== undefined && shouldRecheck()) {
      await nextSignalOrRecheck(recheck);
      continue;
    }
    await nextSignal();
  }
  if (failed()) {
    throw failures[0];
  }
};
