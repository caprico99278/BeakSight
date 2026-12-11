// L2（サイトへの負荷の制御の設計書 4.1、第7章）: ページの読み込みの間隔を守る部品 `NavigationPacer`。
// 時刻と待ちを注入し、実際には待たずに確かめる。待ちは、偽の時計の予約として扱い、テストが時刻の順に終わらせる。
// L2-fix-round-1: 1回の呼び出しの待ちの上限（時計が戻った場合）と、`sleep` を呼ぶ回数の上限（時計が進まない場合）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TIMER_DELAY_MS, wait } from '../../src/core/deadline.js';
import { slowedNavigationIntervalMs } from '../../src/orchestration/site-availability.js';
import {
  createNavigationPacer,
  MAX_SLEEPS_PER_NAVIGATION,
  NavigationPacerHaltedError,
  navigationPacerForLane,
  noteSiteRateLimited,
  wrapNavigationPacer,
  type LaneNavigationPacer,
  type NavigationPacer,
  type NavigationPacerSnapshot,
} from '../../src/crawl/navigation-pacer.js';

const START_MS = 1_000_000;
const INTERVAL_MS = 5_000;
/** 時計が大きく戻る場合の戻り幅（10分。`START_MS` より小さくして、戻った後の時刻を 0 以上に保つ）。 */
const LARGE_CLOCK_SET_BACK_MS = 10 * 60 * 1_000;
/** 時計が少しだけ戻る場合の戻り幅（間隔より短い）。 */
const SMALL_CLOCK_SET_BACK_MS = 2_000;
/**
 * 1回の呼び出しで `sleep` が呼ばれる回数が、これを超えたら偽の `sleep` が例外を投げる（上限の定数より十分に多い回数）。
 * 待ちをやめない実装でも、Promise の鎖が回り続けてテストが止まるのではなく、失敗として観察できるようにするため。
 * 上限の定数そのものからは作らない（定数がない実装でも、この見張りは働く必要がある）。
 */
const RUNAWAY_SLEEP_COUNT = 100;

/**
 * 偽の時計。`sleep(ms)` は、今の時刻から `ms` 後に終わる予約を作る（同時に始めた待ちは、同じ時刻に終わる）。
 * `settle` は、渡した Promise が決まるまで、予約を時刻の順に終わらせる。`earlyMs` を指定すると、次の1回の待ちだけ、
 * 指定より `earlyMs` だけ早く終わる（タイマーが早く発火する場合を表す）。
 */
class FakeTime {
  nowMs = START_MS;
  readonly sleeps: number[] = [];
  earlyMs = 0;
  readonly #timers: { readonly atMs: number; readonly resolve: () => void }[] = [];

  readonly now = (): number => this.nowMs;

  readonly sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    const earlyMs = this.earlyMs;
    this.earlyMs = 0;
    return new Promise<void>((resolve) => {
      this.#timers.push({ atMs: this.nowMs + ms - earlyMs, resolve });
    });
  };

  advance(ms: number): void {
    this.nowMs += ms;
  }

  async settle<T>(promise: Promise<T>): Promise<T> {
    let settled = false;
    const observed = promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (;;) {
      await flush();
      if (settled) {
        await observed;
        return promise;
      }
      this.#timers.sort((left, right) => left.atMs - right.atMs);
      const next = this.#timers.shift();
      if (next === undefined) {
        throw new Error('the promise did not settle and no sleep is pending');
      }
      this.nowMs = Math.max(this.nowMs, next.atMs);
      next.resolve();
    }
  }
}

/** 予約した待ちの後の処理（Promise の鎖）を進める。 */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function pacerWith(time: FakeTime, minIntervalMs = INTERVAL_MS, initial?: NavigationPacerSnapshot): LaneNavigationPacer {
  return createNavigationPacer({
    minIntervalMs,
    now: time.now,
    sleep: time.sleep,
    ...(initial === undefined ? {} : { initial }),
  });
}

describe('NavigationPacer (load control design 4.1)', () => {
  it('does not wait before the first navigation and records its start', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);

    expect(pacer.snapshot()).toEqual({ navigationCount: 0, totalWaitMs: 0, lastNavigationStartedAtMs: null });
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);

    expect(time.sleeps).toEqual([]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
  });

  it('waits only for the rest of the interval when called before it has passed, and records the start after the wait', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_200);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(3_800);

    expect(time.sleeps).toEqual([3_800]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: 3_800,
      lastNavigationStartedAtMs: START_MS + INTERVAL_MS,
    });
  });

  it.each([INTERVAL_MS, INTERVAL_MS + 1_000])('does not wait when %i ms have passed since the previous start', async (elapsedMs) => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(elapsedMs);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);

    expect(time.sleeps).toEqual([]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 2, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS + elapsedMs });
  });

  it('counts the navigations and sums the waits', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const waits: number[] = [];
    for (const elapsedMs of [0, 1_000, 6_000, 4_999]) {
      time.advance(elapsedMs);
      waits.push(await time.settle(pacer.beforeNavigation()));
    }

    expect(waits).toEqual([0, 4_000, 0, 1]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 4,
      totalWaitMs: 4_001,
      // 開始: 0、5,000、11,000、16,000（待った後）。
      lastNavigationStartedAtMs: START_MS + 16_000,
    });
  });

  it('keeps the interval in the order of the calls when calls overlap', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const starts: number[] = [];
    const call = async (): Promise<number> => {
      const waited = await pacer.beforeNavigation();
      starts.push(pacer.snapshot().lastNavigationStartedAtMs ?? Number.NaN);
      return waited;
    };

    // 前の呼び出しが終わる前に、3回呼ぶ。
    const calls = Promise.all([call(), call(), call()]);
    await expect(time.settle(calls)).resolves.toEqual([0, INTERVAL_MS, INTERVAL_MS]);

    expect(starts).toEqual([START_MS, START_MS + INTERVAL_MS, START_MS + 2 * INTERVAL_MS]);
    expect(time.sleeps).toEqual([INTERVAL_MS, INTERVAL_MS]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 3,
      totalWaitMs: 2 * INTERVAL_MS,
      lastNavigationStartedAtMs: START_MS + 2 * INTERVAL_MS,
    });
  });

  it('waits again for the rest when the wait ends before the interval has passed', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    // タイマーが 3ms 早く発火する。
    time.earlyMs = 3;

    const waited = await time.settle(pacer.beforeNavigation());

    // 1回目の待ちは 3ms 早く終わるので、残りの 3ms を待ち直す。
    expect(time.sleeps).toEqual([INTERVAL_MS, 3]);
    expect(waited).toBe(INTERVAL_MS);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: INTERVAL_MS,
      lastNavigationStartedAtMs: START_MS + INTERVAL_MS,
    });
  });

  it.each([LARGE_CLOCK_SET_BACK_MS, SMALL_CLOCK_SET_BACK_MS])(
    'waits no longer than the interval from the call when the clock has gone back %i ms before the previous start',
    async (setBackMs) => {
      const time = new FakeTime();
      const pacer = pacerWith(time);
      await time.settle(pacer.beforeNavigation());
      // 時計が後ろに戻る（利用者が時刻を直した、OS が時刻を合わせ直した、など）。
      const calledAtMs = START_MS - setBackMs;
      time.nowMs = calledAtMs;

      const waited = await time.settle(pacer.beforeNavigation());

      // 戻った分は待たず、呼ばれた時刻から間隔の分だけ待つ。
      expect(time.sleeps.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(INTERVAL_MS);
      expect(time.sleeps).toEqual([INTERVAL_MS]);
      expect(waited).toBe(INTERVAL_MS);
      expect(pacer.snapshot()).toEqual({
        navigationCount: 2,
        totalWaitMs: INTERVAL_MS,
        lastNavigationStartedAtMs: calledAtMs + INTERVAL_MS,
      });
    },
  );

  it('passes no more than the interval to every sleep when the clock goes back during the first sleep (L2-fix-round-2)', async () => {
    let nowMs = START_MS;
    const sleeps: number[] = [];
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: () => nowMs,
      // 待った分だけ時計が進む。ただし、1回目の待ちの途中で、時計が大きく戻る。
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
        if (sleeps.length === 1) {
          nowMs -= LARGE_CLOCK_SET_BACK_MS;
        }
      },
    });
    await pacer.beforeNavigation();

    const waited = await pacer.beforeNavigation();

    // どの回の待ちも間隔以下に切り詰め、上限の回数で待ちをやめる。戻った分（10分）を待ち直さない。
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(INTERVAL_MS);
    expect(sleeps).toEqual(Array.from({ length: MAX_SLEEPS_PER_NAVIGATION }, () => INTERVAL_MS));
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(MAX_SLEEPS_PER_NAVIGATION * INTERVAL_MS);
    const startedAtMs = START_MS + MAX_SLEEPS_PER_NAVIGATION * INTERVAL_MS - LARGE_CLOCK_SET_BACK_MS;
    // 開始の時刻は呼ばれた時刻より前（時計が戻った）なので、待った時間は 0 と記録する。
    expect(waited).toBe(0);
    expect(pacer.snapshot()).toEqual({ navigationCount: 2, totalWaitMs: 0, lastNavigationStartedAtMs: startedAtMs });
  });

  it('stops waiting after the maximum number of sleeps when the clock does not advance, and records the time then as the start', async () => {
    const sleeps: number[] = [];
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      // 時計が進まない（偽の時計と、すぐに終わる待ちを組み合わせた場合）。
      now: () => START_MS,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length > RUNAWAY_SLEEP_COUNT) {
          throw new Error(`sleep was called more than ${RUNAWAY_SLEEP_COUNT} times in one navigation`);
        }
      },
    });
    await pacer.beforeNavigation();

    await expect(pacer.beforeNavigation()).resolves.toBe(0);

    expect(sleeps).toHaveLength(MAX_SLEEPS_PER_NAVIGATION);
    expect(sleeps).toEqual(Array.from({ length: MAX_SLEEPS_PER_NAVIGATION }, () => INTERVAL_MS));
    expect(pacer.snapshot()).toEqual({ navigationCount: 2, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
  });

  it('stops waiting after the maximum number of sleeps when every sleep ends early, and records the time then as the start', async () => {
    let nowMs = START_MS;
    const sleeps: number[] = [];
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: () => nowMs,
      // どの待ちも、指定の半分（切り上げ）で終わる（タイマーが早く発火し続ける場合）。
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length > RUNAWAY_SLEEP_COUNT) {
          throw new Error(`sleep was called more than ${RUNAWAY_SLEEP_COUNT} times in one navigation`);
        }
        nowMs += Math.ceil(ms / 2);
      },
    });
    await pacer.beforeNavigation();

    const waited = await pacer.beforeNavigation();

    // 待ち直すたびに、残りを指定する。上限の回数で、目標に届いていなくても待ちをやめる。
    const expectedSleeps: number[] = [];
    let expectedNowMs = START_MS;
    for (let index = 0; index < MAX_SLEEPS_PER_NAVIGATION; index += 1) {
      const remainingMs = START_MS + INTERVAL_MS - expectedNowMs;
      expectedSleeps.push(remainingMs);
      expectedNowMs += Math.ceil(remainingMs / 2);
    }
    expect(sleeps).toEqual(expectedSleeps);
    expect(expectedNowMs).toBeLessThan(START_MS + INTERVAL_MS);
    expect(waited).toBe(expectedNowMs - START_MS);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: expectedNowMs - START_MS,
      lastNavigationStartedAtMs: expectedNowMs,
    });
  });

  it('never sleeps when the interval is 0', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time, 0);

    for (let index = 0; index < 3; index += 1) {
      await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);
    }

    expect(time.sleeps).toEqual([]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 3, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
  });

  it('continues from the initial record and keeps the interval from its last start (resume)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time, INTERVAL_MS, {
      navigationCount: 7,
      totalWaitMs: 12_000,
      lastNavigationStartedAtMs: START_MS - 1_000,
    });

    expect(pacer.snapshot()).toEqual({ navigationCount: 7, totalWaitMs: 12_000, lastNavigationStartedAtMs: START_MS - 1_000 });
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(4_000);

    expect(time.sleeps).toEqual([4_000]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 8,
      totalWaitMs: 16_000,
      lastNavigationStartedAtMs: START_MS + 4_000,
    });
  });

  it('does not wait before the first navigation when the initial record has no last start', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time, INTERVAL_MS, { navigationCount: 0, totalWaitMs: 0, lastNavigationStartedAtMs: null });

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);
    expect(time.sleeps).toEqual([]);
  });

  it('returns a frozen snapshot', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());

    expect(Object.isFrozen(pacer.snapshot())).toBe(true);
  });

  it('does not record a navigation whose wait failed, and keeps pacing the next calls', async () => {
    const time = new FakeTime();
    let failNext = false;
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: time.now,
      sleep: async (ms) => {
        if (failNext) {
          failNext = false;
          throw new Error('injected sleep failure');
        }
        await time.sleep(ms);
      },
    });
    await time.settle(pacer.beforeNavigation());
    failNext = true;

    await expect(time.settle(pacer.beforeNavigation())).rejects.toThrow('injected sleep failure');
    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: INTERVAL_MS,
      lastNavigationStartedAtMs: START_MS + INTERVAL_MS,
    });
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5000' as unknown as number])(
    'rejects the minimum interval %s with RangeError',
    (minIntervalMs) => {
      const time = new FakeTime();
      expect(() => createNavigationPacer({ minIntervalMs, now: time.now, sleep: time.sleep })).toThrow(RangeError);
    },
  );

  it.each([
    ['a negative navigation count', { navigationCount: -1, totalWaitMs: 0, lastNavigationStartedAtMs: null }],
    ['a fractional navigation count', { navigationCount: 1.5, totalWaitMs: 0, lastNavigationStartedAtMs: null }],
    ['a negative total wait', { navigationCount: 1, totalWaitMs: -1, lastNavigationStartedAtMs: START_MS }],
    ['a non-finite total wait', { navigationCount: 1, totalWaitMs: Number.POSITIVE_INFINITY, lastNavigationStartedAtMs: START_MS }],
    ['a negative last start', { navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: -1 }],
    ['a NaN last start', { navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: Number.NaN }],
    ['a missing last start', { navigationCount: 1, totalWaitMs: 0 }],
  ])('rejects an initial record with %s with RangeError', (_label, initial) => {
    const time = new FakeTime();
    expect(() => createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: time.now,
      sleep: time.sleep,
      initial: initial as NavigationPacerSnapshot,
    })).toThrow(RangeError);
  });

  it('rejects an initial record that is not an object, and a clock or a sleep that is not a function, with TypeError', () => {
    const time = new FakeTime();
    const base = { minIntervalMs: INTERVAL_MS, now: time.now, sleep: time.sleep };
    expect(() => createNavigationPacer({ ...base, initial: null as unknown as NavigationPacerSnapshot })).toThrow(TypeError);
    expect(() => createNavigationPacer({ ...base, now: 'now' as unknown as () => number })).toThrow(TypeError);
    expect(() => createNavigationPacer({ ...base, sleep: undefined as unknown as (ms: number) => Promise<void> })).toThrow(TypeError);
  });

  it('rejects the navigation with RangeError when the clock returns a time that is not a non-negative safe integer', async () => {
    const pacer = createNavigationPacer({ minIntervalMs: INTERVAL_MS, now: () => Number.NaN, sleep: async () => undefined });

    await expect(pacer.beforeNavigation()).rejects.toThrow(RangeError);
    expect(pacer.snapshot()).toEqual({ navigationCount: 0, totalWaitMs: 0, lastNavigationStartedAtMs: null });
  });
});

// SU6（サイトが応答しないときに Run を止める設計書 3.6.2）: 最小の間隔を上げる操作。確かめ直しで通った後に、Run Coordinator が
// 間隔を倍にして続けるために使う。下げない（今より小さい値は無視する）。記録（`snapshot`）の形は変えない。間隔の意味の owner は pacer のまま。
describe('NavigationPacer.raiseMinimumInterval (site unavailability design 3.6.2, SU6)', () => {
  it('waits for the raised interval from the next navigation on, counted from the last start', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_000);

    pacer.raiseMinimumInterval(2 * INTERVAL_MS);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(2 * INTERVAL_MS - 1_000);
    expect(time.sleeps).toEqual([2 * INTERVAL_MS - 1_000]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: 2 * INTERVAL_MS - 1_000,
      lastNavigationStartedAtMs: START_MS + 2 * INTERVAL_MS,
    });
    // 上げた後の読み込みも、新しい間隔で待つ（1回だけではない）。
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(2 * INTERVAL_MS);
    expect(time.sleeps).toEqual([2 * INTERVAL_MS - 1_000, 2 * INTERVAL_MS]);
  });

  it('ignores a value that is not larger than the current interval (never lowers the interval)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());

    pacer.raiseMinimumInterval(INTERVAL_MS - 1_000);
    pacer.raiseMinimumInterval(INTERVAL_MS);
    pacer.raiseMinimumInterval(0);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
    expect(time.sleeps).toEqual([INTERVAL_MS]);

    // 上げた後に、それより小さい値を渡しても、上げた間隔のまま。
    pacer.raiseMinimumInterval(3 * INTERVAL_MS);
    pacer.raiseMinimumInterval(2 * INTERVAL_MS);
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(3 * INTERVAL_MS);
    expect(time.sleeps).toEqual([INTERVAL_MS, 3 * INTERVAL_MS]);
  });

  it('raises the interval of a pacer made with the interval 0 (the caller decides whether to keep 0)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time, 0);
    await time.settle(pacer.beforeNavigation());

    pacer.raiseMinimumInterval(INTERVAL_MS);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
    expect(time.sleeps).toEqual([INTERVAL_MS]);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5000' as unknown as number])(
    'rejects %s with RangeError and keeps the interval',
    async (value) => {
      const time = new FakeTime();
      const pacer = pacerWith(time);
      await time.settle(pacer.beforeNavigation());

      expect(() => pacer.raiseMinimumInterval(value)).toThrow(RangeError);

      await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
      expect(time.sleeps).toEqual([INTERVAL_MS]);
    },
  );

  // N13: 設定の上限（setTimeout の上限）の間隔を、減速が倍にすると、本番の `wait` に渡る待ちが setTimeout の上限を超える。
  // そのときも、上げた間隔がたつまで次の読み込みを始めない。本番と同じ `wait` と時計を、偽のタイマーで進める。
  describe('with the production wait and a raised interval beyond the longest Node.js timer delay (N13)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('does not start the next navigation before the raised interval has passed', async () => {
      vi.useFakeTimers();
      const pacer = createNavigationPacer({ minIntervalMs: MAX_TIMER_DELAY_MS, now: () => Date.now(), sleep: wait });
      await pacer.beforeNavigation();
      const raisedIntervalMs = slowedNavigationIntervalMs(MAX_TIMER_DELAY_MS, MAX_TIMER_DELAY_MS);
      expect(raisedIntervalMs).toBeGreaterThan(MAX_TIMER_DELAY_MS);
      pacer.raiseMinimumInterval(raisedIntervalMs);

      let waitedMs: number | undefined;
      const next = pacer.beforeNavigation().then((value) => {
        waitedMs = value;
      });
      await vi.advanceTimersByTimeAsync(raisedIntervalMs - 1);
      expect(waitedMs).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await next;

      expect(waitedMs).toBe(raisedIntervalMs);
    });
  });

  it('does not change the shape of the snapshot (the raised interval is not recorded)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());

    pacer.raiseMinimumInterval(2 * INTERVAL_MS);
    const snapshot = pacer.snapshot();

    expect(Object.keys(snapshot).sort()).toEqual(['lastNavigationStartedAtMs', 'navigationCount', 'totalWaitMs']);
    expect(snapshot).toEqual({ navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
    expect(Object.isFrozen(snapshot)).toBe(true);
  });
});

// DEF-100 fix（サイトへの負荷の制御の設計書 4.1。手順書 `doc/spec/site-load.md`）: 間隔は、読み込みの開始と、main frame の文書の要求を
// サイトに送った時刻（Guard が記録する）の遅い方から数える。送った時刻の記録のない読み込みは、開始の時刻だけで数える（今と同じ）。
describe('NavigationPacer.recordDocumentRequestSent (DEF-100 fix)', () => {
  it('waits for the interval from the time the previous document request was sent when it was sent after the start', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    // 開始の後、Context の作成などで 1,500 ms たってから送った。
    time.advance(1_500);
    pacer.recordDocumentRequestSent();
    time.advance(2_000);

    // 開始からは 3,500 ms、送った時刻からは 2,000 ms。送った時刻から間隔が空くまで待つ。
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS - 2_000);
    expect(time.sleeps).toEqual([INTERVAL_MS - 2_000]);
    expect(pacer.snapshot()).toEqual({
      navigationCount: 2,
      totalWaitMs: INTERVAL_MS - 2_000,
      lastNavigationStartedAtMs: START_MS + 1_500 + INTERVAL_MS,
    });
  });

  it('keeps the latest sent time (redirects and later documents of the same navigation)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(100);
    pacer.recordDocumentRequestSent();
    time.advance(400);
    pacer.recordDocumentRequestSent();
    time.advance(500);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS - 500);
    expect(pacer.snapshot().lastNavigationStartedAtMs).toBe(START_MS + 500 + INTERVAL_MS);
  });

  it('counts only from the start when nothing was sent after it (unchanged behavior)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    pacer.recordDocumentRequestSent();
    time.advance(1_000);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_000);

    // 送った時刻は前の開始より前なので、開始から数える。
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS - 1_000);
  });

  it('waits before the first navigation of the pacer when a document request was already sent', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    pacer.recordDocumentRequestSent();
    time.advance(1_000);

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS - 1_000);
    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: INTERVAL_MS - 1_000, lastNavigationStartedAtMs: START_MS + INTERVAL_MS });
  });

  it('waits again for the interval from a send that is recorded while the next navigation waits', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_000);
    const next = pacer.beforeNavigation();
    await flush();
    expect(time.sleeps).toEqual([INTERVAL_MS - 1_000]);
    // 待っている途中（開始から 3,000 ms）で、前の読み込みの要求が送られた。
    time.advance(2_000);
    pacer.recordDocumentRequestSent();

    await expect(time.settle(next)).resolves.toBe(2_000 + INTERVAL_MS);
    // 1回目の待ちは前の開始から間隔のちょうど（開始から 5,000 ms）で終わり、送った時刻（開始から 3,000 ms）から間隔が空くまで待ち直す。
    expect(time.sleeps).toEqual([INTERVAL_MS - 1_000, 3_000]);
    expect(pacer.snapshot().lastNavigationStartedAtMs).toBe(START_MS + 3_000 + INTERVAL_MS);
  });

  it('never sleeps when the interval is 0', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time, 0);
    await time.settle(pacer.beforeNavigation());
    pacer.recordDocumentRequestSent();

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);
    expect(time.sleeps).toEqual([]);
  });

  it('does not change the shape of the snapshot (the sent time is not recorded)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(700);
    pacer.recordDocumentRequestSent();

    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
  });

  it('throws RangeError when the clock returns a time that is not a non-negative safe integer, and keeps the record', async () => {
    let nowMs = START_MS;
    const sleeps: number[] = [];
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
    });
    await pacer.beforeNavigation();
    nowMs = Number.NaN;
    expect(() => pacer.recordDocumentRequestSent()).toThrow(RangeError);
    nowMs = START_MS + 1_000;

    // 送った時刻は記録されていないので、開始から数える。
    await expect(pacer.beforeNavigation()).resolves.toBe(INTERVAL_MS - 1_000);
    expect(sleeps).toEqual([INTERVAL_MS - 1_000]);
  });
});

describe('NavigationPacer.waitUntilNextNavigationDue (DEF-236)', () => {
  it('waits for the rest of the interval without recording a navigation, and adds the wait to the total', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_200);

    await expect(time.settle(pacer.waitUntilNextNavigationDue())).resolves.toBe(3_800);

    expect(time.sleeps).toEqual([3_800]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: 3_800, lastNavigationStartedAtMs: START_MS });
  });

  it('lets the next navigation start without waiting after the wait', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    time.advance(1_000);
    await time.settle(pacer.waitUntilNextNavigationDue());

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(0);

    expect(time.sleeps).toEqual([4_000]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 2, totalWaitMs: 4_000, lastNavigationStartedAtMs: START_MS + INTERVAL_MS });
  });

  it('does not wait before the first navigation, nor when the interval has passed or is 0', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await expect(time.settle(pacer.waitUntilNextNavigationDue())).resolves.toBe(0);
    await time.settle(pacer.beforeNavigation());
    time.advance(INTERVAL_MS);
    await expect(time.settle(pacer.waitUntilNextNavigationDue())).resolves.toBe(0);
    const zero = pacerWith(time, 0);
    await time.settle(zero.beforeNavigation());
    await expect(time.settle(zero.waitUntilNextNavigationDue())).resolves.toBe(0);

    expect(time.sleeps).toEqual([]);
    expect(pacer.snapshot()).toEqual({ navigationCount: 1, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
  });

  it('waits again from a document request sent during the wait, before the next navigation', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    await time.settle(pacer.waitUntilNextNavigationDue());
    // 待ちの後に、画面が自分で文書を読み込んだ（送った時刻）。次の読み込みは、そこから間隔を空ける。
    time.advance(500);
    pacer.recordDocumentRequestSent();

    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
    expect(pacer.snapshot().totalWaitMs).toBe(INTERVAL_MS * 2);
  });

  it('keeps the order with the navigations (one chain)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    const due = pacer.waitUntilNextNavigationDue();
    const next = pacer.beforeNavigation();

    await expect(time.settle(due)).resolves.toBe(INTERVAL_MS);
    await expect(time.settle(next)).resolves.toBe(0);
    expect(pacer.snapshot()).toEqual({ navigationCount: 2, totalWaitMs: INTERVAL_MS, lastNavigationStartedAtMs: START_MS + INTERVAL_MS });
  });
});

// PERF-03 S4（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 4 章）: 許可にレーンを付け、決着まで次の許可を計算しない。
describe('NavigationPacer lanes (PERF-03 S4)', () => {
  it('keeps the interval between the sends even when the lanes send in the reverse order of their permits', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const sends: number[] = [];
    const lane = async (id: number, startAfterMs: number, sendAfterMs: number): Promise<void> => {
      await time.sleep(startAfterMs);
      await pacer.beforeNavigation(id);
      await time.sleep(sendAfterMs);
      sends.push(time.nowMs);
      pacer.recordDocumentRequestSent(id);
      pacer.settleNavigationPermit(id);
    };
    // レーン 1 は Context を作るのが遅く、レーン 2 の許可の後に送りうる（今の形では送る間隔が 400 ms になる）。
    await time.settle(Promise.all([lane(1, 0, INTERVAL_MS + 500), lane(2, 10, 100)]));
    expect(sends[1]! - sends[0]!).toBeGreaterThanOrEqual(INTERVAL_MS);
  });

  it('lets a released permit (not sent) or the next call of the same lane give the turn to the other lane', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation(1));
    const other = pacer.beforeNavigation(2);
    pacer.releaseNavigationPermit(1);
    await expect(time.settle(other)).resolves.toBe(INTERVAL_MS);
    // レーン 2 は送らないまま、次の呼び出しで前の許可を決着させる。
    await expect(time.settle(pacer.beforeNavigation(2))).resolves.toBe(INTERVAL_MS);
  });

  it('reserves the next permit of the lane that waited with its page shown, so that it does not wait twice', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const log: string[] = [];
    const a = async (): Promise<void> => {
      await pacer.beforeNavigation(1);
      pacer.recordDocumentRequestSent(1);
      await time.sleep(1_000);
      await pacer.waitUntilNextNavigationDue(1);
      await time.sleep(50);
      log.push(`A:${await pacer.beforeNavigation(1)}`);
      pacer.recordDocumentRequestSent(1);
      pacer.settleNavigationPermit(1);
    };
    const b = async (): Promise<void> => {
      await time.sleep(1_500);
      log.push(`B:${await pacer.beforeNavigation(2)}`);
      pacer.recordDocumentRequestSent(2);
      pacer.settleNavigationPermit(2);
    };
    await time.settle(Promise.all([a(), b()]));
    expect(log[0]).toBe('A:0');
  });

  // PERF-03 S6: Guard は 1 回の main frame の読み込みで、送った時と応答を受けた時の 2 回知らせる。遅れた知らせ（決着の後）は、ほかのレーンの許可を
  // 決着させず、間隔を遅い方へ動かすだけ。
  it('does not let a late notice of a load settle the permit of another lane, and only moves the interval later', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation(1));
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1);
    const second = pacer.beforeNavigation(2);
    await time.settle(second);
    const started: number[] = [];
    const third = pacer.beforeNavigation(3).then(() => {
      started.push(time.nowMs);
    });
    time.advance(50);
    const responseAtMs = time.nowMs;
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1);
    await flush();
    expect(started).toEqual([]);
    pacer.recordDocumentRequestSent(2);
    pacer.settleNavigationPermit(2);
    await time.settle(third);
    expect(started[0]! - responseAtMs).toBeGreaterThanOrEqual(INTERVAL_MS);
  });

  // PERF-03 fix round 1（C-1a）: リダイレクトの各歩の送信では許可を決着させず、main frame の読み込みの確定（最後の応答）で決着させる。予約は確定でも
  // 決着しない（待つ間の画面の自分の読み込み）。
  it('keeps the interval from every redirect step of a lane, settling its permit only when its load settles', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const sends: number[] = [];
    const send = (lane: number): void => {
      sends.push(time.nowMs);
      pacer.recordDocumentRequestSent(lane);
    };
    const redirecting = async (): Promise<void> => {
      await pacer.beforeNavigation(1);
      send(1);
      // 302 の応答（間隔より遅い）の後に 2 歩目を送り、最後の応答で読み込みが確定する。
      await time.sleep(INTERVAL_MS + 500);
      pacer.recordDocumentRequestSent(1);
      send(1);
      await time.sleep(100);
      pacer.recordDocumentRequestSent(1);
      pacer.settleNavigationPermit(1);
    };
    const other = async (): Promise<void> => {
      await time.sleep(10);
      await pacer.beforeNavigation(2);
      send(2);
      pacer.settleNavigationPermit(2);
    };
    await time.settle(Promise.all([redirecting(), other()]));
    const ordered = [...sends].sort((left, right) => left - right);
    expect(ordered.slice(1).map((sentAtMs, index) => sentAtMs - ordered[index]!).filter((gapMs) => gapMs < INTERVAL_MS)).toEqual([]);

    // 予約は確定の知らせで決着しない（ほかのレーンは予約を持つレーンの次の呼び出しを待つ）。
    await time.settle(pacer.waitUntilNextNavigationDue(1));
    const waiting = pacer.beforeNavigation(2);
    let granted = false;
    void waiting.then(() => {
      granted = true;
    });
    pacer.settleNavigationPermit(1);
    await flush();
    expect(granted).toBe(false);
    pacer.releaseNavigationPermit(1);
    await time.settle(waiting);
  });

  // fix round 2（N-1）: 許可は、許可の後にそのレーンで最初に main frame の文書の要求を送った Context の確定だけで決着する。同じレーンで開いたままの画面
  // （許可の前に送った自分の移動の応答・後から送った移動）の確定の知らせでは決着しない。
  it('settles the permit only by the load of the context that first sent after the permit', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const shown = {};
    const loading = {};
    await time.settle(pacer.beforeNavigation(1));
    let granted = false;
    const other = pacer.beforeNavigation(2).then(() => {
      granted = true;
    });
    // 開いたままの画面が、許可の前に始めた自分の移動の応答を受けた。
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1, shown);
    await flush();
    // ほかのレーンの許可は計算されない（待ちも始まらない）。
    expect(time.sleeps).toEqual([]);
    // 許可の読み込みが送り、その後に開いたままの画面も送って応答を受けた。
    pacer.bindNavigationPermit(1, loading);
    pacer.recordDocumentRequestSent(1);
    pacer.bindNavigationPermit(1, shown);
    pacer.settleNavigationPermit(1, shown);
    await flush();
    expect(time.sleeps).toEqual([]);
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1, loading);
    await time.settle(other);
    expect(granted).toBe(true);
  });

  // PERF-04（PERF-03 の 3 回目のレビューの Minor）: 許可を受ける側（Page Auditor）が、これから読む Context を明示して結ぶ。許可から自分の Context が送るまでの
  // 間に、同じレーンの開いたままの画面が自分で移っても、その画面には結ばれず、その確定の知らせで決着しない。
  it('binds the permit of a lane-bound caller only to the context it names, not to a shown page that navigates by itself first', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    const laneBound = navigationPacerForLane(pacer, () => 1);
    const shown = {};
    const loading = {};
    await time.settle(laneBound.beforeNavigation());
    let granted = false;
    const other = pacer.beforeNavigation(2).then(() => {
      granted = true;
    });
    // 許可の読み込みの Context を作る間に、開いたままの画面が自分で移って送り、読み込みが確定した（Guard の結びと決着の知らせ）。
    pacer.bindNavigationPermit(1, shown);
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1, shown);
    await flush();
    expect(granted).toBe(false);
    expect(time.sleeps).toEqual([]);
    // 許可を受けた側が、作った Context を明示して結び、その Context が送って確定した。
    laneBound.bindNavigationPermit(loading);
    pacer.bindNavigationPermit(1, loading);
    pacer.recordDocumentRequestSent(1);
    pacer.settleNavigationPermit(1, loading);
    await time.settle(other);
    expect(granted).toBe(true);
  });

  it('gives no permit after halt until resume', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation(1));
    const queued = pacer.beforeNavigation(2);
    pacer.halt();
    await expect(queued).rejects.toBeInstanceOf(NavigationPacerHaltedError);
    await expect(pacer.beforeNavigation(3)).rejects.toBeInstanceOf(NavigationPacerHaltedError);
    await expect(pacer.waitUntilNextNavigationDue(1)).rejects.toBeInstanceOf(NavigationPacerHaltedError);
    pacer.resume();
    await expect(time.settle(pacer.beforeNavigation(3))).resolves.toBe(INTERVAL_MS);
    expect(pacer.snapshot().navigationCount).toBe(2);
  });
});

describe('NavigationPacer Retry-After (R12-U1)', () => {
  /** 本番の上限（8 分。注入できない値）。 */
  const PRODUCTION_MAX_HOLD_MS = 480_000;

  it('switches to the run-wide interval and waits max(interval, Retry-After) before the next navigation', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());

    noteSiteRateLimited(pacer, '120');
    expect(pacer.usesRunWideInterval()).toBe(true);
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(120_000);

    // 過ぎた後は、間隔だけ（Retry-After が間隔より短ければ間隔）。HTTP の日付の形も読む。
    noteSiteRateLimited(pacer, new Date(time.nowMs + 2_000).toUTCString());
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
  });

  it('waits at most the production limit from the start of the wait, even when a later 429 extends it', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());

    pacer.holdForRetryAfter('3600');
    time.advance(100_000);
    pacer.holdForRetryAfter('3600');
    const startedAtMs = time.nowMs;
    await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(PRODUCTION_MAX_HOLD_MS - 100_000);
    expect(time.nowMs - startedAtMs + 100_000).toBe(PRODUCTION_MAX_HOLD_MS);
  });

  it.each([null, 'soon', '-5', 'Sat, 31 Feb 1970 12:00:00 GMT', 'Thu, 01 Jan 1970 00:00:00 GMT'])(
    'ignores a Retry-After it cannot read or that has passed (%s)',
    async (value) => {
      const time = new FakeTime();
      const pacer = pacerWith(time);
      await time.settle(pacer.beforeNavigation());

      pacer.holdForRetryAfter(value);
      await expect(time.settle(pacer.beforeNavigation())).resolves.toBe(INTERVAL_MS);
    },
  );

  it('stops the wait on halt (the waiting navigation is refused)', async () => {
    const time = new FakeTime();
    const pacer = pacerWith(time);
    await time.settle(pacer.beforeNavigation());
    pacer.holdForRetryAfter('300');
    const waiting = pacer.beforeNavigation();
    await flush();

    const haltedAtMs = time.nowMs;
    pacer.halt();
    await expect(time.settle(waiting)).rejects.toBeInstanceOf(NavigationPacerHaltedError);
    expect(time.nowMs).toBe(haltedAtMs);
  });
});
