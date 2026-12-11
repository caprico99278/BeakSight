// PERF-02 の S2（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章・9 章・10 章の AT-02〜AT-04）: スケジューラの核を
// fake の port（取得・実行・確定の口）で動かす。待ちは本番の長さを使わず、実行の終わりをテストが手で決める（await の順で決まる）。
import { describe, expect, it } from 'vitest';
import { DEBUG_TIMING_OFF, type DebugTimingEntry } from '../../src/core/debug-timing.js';
import { createPageId } from '../../src/core/ids.js';
import { createRunLaneGovernor, RUN_LANE_RAISE_CALM_MS, type RunLaneGovernorFactory } from '../../src/core/run-lane-governor.js';
import type { PageWorkId } from '../../src/orchestration/page-work.js';
import {
  laneSchedulerOptionsOf,
  schedulePageWorks,
  type PageWorkCommitOutcome,
  type PageWorkRunOutcome,
  type PageWorkSchedulerOptions,
} from '../../src/orchestration/page-work-scheduler.js';

/** 待っている Promise の続きを、すべて流し終える。 */
const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

interface FakeSite {
  /** 待ち行列に最初からあるページ（番号）。 */
  readonly queued: readonly number[];
  /** 確定したときに待ち行列に足すページ（親の番号から子の番号）。 */
  readonly children?: Readonly<Record<number, readonly number[]>>;
  /** 実行をテストが手で終えるページ（ほかはすぐ終わる）。 */
  readonly manual?: readonly number[];
  /** 1 回目の確定で作り直しを求めるページ。 */
  readonly redo?: readonly number[];
  /** 実行が失敗するページ。 */
  readonly failing?: readonly number[];
  /** P23: 実行の初めに、結果より先に枠を返すページ。 */
  readonly released?: readonly number[];
}

/** fake の port と、呼ばれた記録。 */
const fakePorts = (site: FakeSite) => {
  const queue = [...site.queued];
  const log: string[] = [];
  const lanesInUse = new Set<number>();
  let maxRunning = 0;
  let committing = false;
  const waiters = new Map<number, (outcome: PageWorkRunOutcome<string>) => void>();
  const ports = {
    claim: () => {
      if (committing) {
        throw new Error('claim during a commit');
      }
      const page = queue.shift();
      log.push(`claim ${page ?? '-'}`);
      return page === undefined ? undefined : { pageId: createPageId(page), revisit: null, item: page };
    },
    run: async (work: { readonly id: PageWorkId; readonly item: number }, lane: number, releaseLane: () => void): Promise<PageWorkRunOutcome<string>> => {
      if (lanesInUse.has(lane)) {
        throw new Error(`lane ${lane} is used twice`);
      }
      lanesInUse.add(lane);
      maxRunning = Math.max(maxRunning, lanesInUse.size);
      log.push(`run ${work.item}#${work.id.pass}`);
      let holding = true;
      if (site.released?.includes(work.item) === true) {
        holding = false;
        lanesInUse.delete(lane);
        releaseLane();
      }
      try {
        if (site.failing?.includes(work.item) === true) {
          throw new Error(`run ${work.item} failed`);
        }
        if (site.manual?.includes(work.item) !== true) {
          return { kind: 'FINISHED', result: `result ${work.item}#${work.id.pass}` };
        }
        return await new Promise((resolve) => { waiters.set(work.item, resolve); });
      } finally {
        if (holding) {
          lanesInUse.delete(lane);
        }
      }
    },
    commit: async (work: { readonly id: PageWorkId; readonly item: number }, result: string): Promise<PageWorkCommitOutcome> => {
      committing = true;
      await Promise.resolve();
      committing = false;
      if (work.id.pass === 1 && site.redo?.includes(work.item) === true) {
        log.push(`redo ${work.item}`);
        return 'RETRY';
      }
      log.push(`commit ${result}`);
      queue.push(...(site.children?.[work.item] ?? []));
      return 'COMMITTED';
    },
  };
  const finish = async (page: number): Promise<void> => {
    const resolve = waiters.get(page);
    if (resolve === undefined) {
      throw new Error(`page ${page} is not running`);
    }
    waiters.delete(page);
    resolve({ kind: 'FINISHED', result: `result ${page}#1` });
    await settle();
  };
  return { ports, log, finish, maxRunning: () => maxRunning };
};

/** スケジューラを始め、終わったかを見られるようにする。 */
const start = (fake: ReturnType<typeof fakePorts>, options?: PageWorkSchedulerOptions) => {
  let done = false;
  const finished = schedulePageWorks(fake.ports, options).then(() => { done = true; });
  return { finished, isDone: () => done };
};

const committedOf = (log: readonly string[]): string[] => log.filter((line) => line.startsWith('commit '));

describe('page work scheduler (PERF-02 S2)', () => {
  it('runs one work at a time by default: claim, run and commit before the next claim', async () => {
    const fake = fakePorts({ queued: [1, 2] });
    await schedulePageWorks(fake.ports);
    expect(fake.log).toEqual([
      'claim 1', 'run 1#1', 'commit result 1#1',
      'claim 2', 'run 2#1', 'commit result 2#1',
      'claim -',
    ]);
    expect(() => schedulePageWorks(fake.ports, { parallelism: 0 })).toThrow(RangeError);
  });

  it('commits in the logical (claim) order even when the works finish in reverse, and never claims or runs a work twice', async () => {
    const fake = fakePorts({ queued: [1, 2, 3], manual: [1, 2, 3] });
    const { finished } = start(fake, { parallelism: 3 });
    await settle();
    await fake.finish(3);
    await fake.finish(2);
    expect(committedOf(fake.log)).toEqual([]);
    await fake.finish(1);
    await finished;
    expect(committedOf(fake.log)).toEqual(['commit result 1#1', 'commit result 2#1', 'commit result 3#1']);
    expect(fake.log.filter((line) => line.startsWith('run '))).toEqual(['run 1#1', 'run 2#1', 'run 3#1']);
    expect(fake.maxRunning()).toBe(3);
  });

  it('does not end while the queue is empty but a running work may add children, and runs the children after its commit', async () => {
    const fake = fakePorts({ queued: [1], children: { 1: [2] }, manual: [1, 2] });
    const { finished, isDone } = start(fake, { parallelism: 2 });
    await settle();
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim -']);
    expect(isDone()).toBe(false);
    await fake.finish(1);
    expect(fake.log.slice(-3)).toEqual(['claim 2', 'run 2#1', 'claim -']);
    expect(isDone()).toBe(false);
    await fake.finish(2);
    await finished;
    expect(committedOf(fake.log)).toEqual(['commit result 1#1', 'commit result 2#1']);
  });

  it('holds new claims while the window of results awaiting commit is full behind a long work, then drains without starving', async () => {
    const fake = fakePorts({ queued: [1, 2, 3, 4, 5], manual: [1] });
    const { finished, isDone } = start(fake, { parallelism: 2, window: 1 });
    await settle();
    // 長い 1 の後ろで 2 が確定を待ち、窓（1 件）が埋まったので 3 を取らない。
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim 2', 'run 2#1']);
    expect(isDone()).toBe(false);
    await fake.finish(1);
    await finished;
    expect(committedOf(fake.log)).toEqual([1, 2, 3, 4, 5].map((page) => `commit result ${page}#1`));
  });

  it('reruns a work whose commit asks for a redo before claiming new works, and commits it in its logical place', async () => {
    const fake = fakePorts({ queued: [1, 2, 3], redo: [1], manual: [2] });
    const { finished } = start(fake, { parallelism: 2 });
    await settle();
    await fake.finish(2);
    await finished;
    expect(fake.log.indexOf('run 1#2')).toBeLessThan(fake.log.indexOf('claim 3'));
    expect(committedOf(fake.log)).toEqual(['commit result 1#2', 'commit result 2#1', 'commit result 3#1']);
  });

  it('stops claiming and committing when a run fails, and rejects after the running works settle', async () => {
    const fake = fakePorts({ queued: [1, 2, 3], manual: [1], failing: [2] });
    const { finished } = start(fake, { parallelism: 2 });
    const rejected = expect(finished).rejects.toThrow('run 2 failed');
    await settle();
    await fake.finish(1);
    await rejected;
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim 2', 'run 2#1']);
  });

  // P23: 結果より先に返した枠では、次の作業を始める。返した作業は、終わるまで確定を待たせ、段の終わりと失敗もそれを待つ。
  it('starts the next work on a lane handed back before the result, and commits and ends only after that run settles', async () => {
    const fake = fakePorts({ queued: [1, 2, 3], manual: [1, 2, 3], released: [1] });
    const { finished, isDone } = start(fake, { parallelism: 2 });
    await settle();
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim 2', 'run 2#1', 'claim 3', 'run 3#1']);
    await fake.finish(2);
    await fake.finish(3);
    expect(committedOf(fake.log)).toEqual([]);
    expect(isDone()).toBe(false);
    await fake.finish(1);
    await finished;
    expect(committedOf(fake.log)).toEqual([1, 2, 3].map((page) => `commit result ${page}#1`));
  });

  it('rejects after a run that handed back its lane settles, when another run fails', async () => {
    const fake = fakePorts({ queued: [1, 2], manual: [1], released: [1], failing: [2] });
    let ended = false;
    const finished = schedulePageWorks(fake.ports, { parallelism: 2 }).finally(() => { ended = true; });
    const rejected = expect(finished).rejects.toThrow('run 2 failed');
    await settle();
    expect(ended).toBe(false);
    await fake.finish(1);
    await rejected;
  });

  // PERF-09 G3（設計書 `doc/design/2026-11-26-beaksight-perf-09-lane-governor-design.md` 5 章）: 実行の枠を途中で変える口。
  it('stops claiming while the running works are not below a lowered capacity, keeps them, and fills again when it rises', async () => {
    const fake = fakePorts({ queued: [1, 2, 3, 4, 5], manual: [1, 2, 3, 4, 5] });
    let capacity = 2;
    const { finished } = start(fake, { parallelism: 3, capacity: () => capacity });
    await settle();
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim 2', 'run 2#1']);
    capacity = 1;
    await fake.finish(1);
    // 2 が実行中のまま（捨てない）で、枠 1 に達しているので 3 を取らない。
    expect(fake.log.at(-1)).toBe('commit result 1#1');
    await fake.finish(2);
    expect(fake.log.slice(-2)).toEqual(['claim 3', 'run 3#1']);
    capacity = 3;
    await fake.finish(3);
    expect(fake.log.slice(-5)).toEqual(['claim 4', 'run 4#1', 'claim 5', 'run 5#1', 'claim -']);
    await fake.finish(4);
    await fake.finish(5);
    await finished;
    expect(committedOf(fake.log)).toEqual([1, 2, 3, 4, 5].map((page) => `commit result ${page}#1`));
    expect(fake.maxRunning()).toBe(2);
  });

  // PERF-09 G5（設計書 4 章）: 段の選択は、枠の変化を DTIME の `LANE_CAP` に 1 行ずつ書く（入のときだけ。理由と新しい枠だけ）。
  it('records each change of the lane capacity as one LANE_CAP line when the debug timing is on, and nothing when it is off', () => {
    const governor: RunLaneGovernorFactory = ({ onChange }) => {
      onChange?.({ reason: 'START', capacity: 2 });
      onChange?.({ reason: 'CPU_HIGH', capacity: 1 });
      return { capacity: () => 1 };
    };
    const entries: DebugTimingEntry[] = [];
    const on = { ...DEBUG_TIMING_OFF, enabled: true, record: (build: () => DebugTimingEntry) => { entries.push(build()); } };
    laneSchedulerOptionsOf(2, governor, { decelerated: () => false, debugTiming: on });
    expect(entries).toEqual([
      { point: 'LANE_CAP', part: 'START', counts: { capacity: 2 } },
      { point: 'LANE_CAP', part: 'CPU_HIGH', counts: { capacity: 1 } },
    ]);
    let built = 0;
    const off = { ...DEBUG_TIMING_OFF, record: () => { built += 1; } };
    laneSchedulerOptionsOf(2, governor, { decelerated: () => false, debugTiming: off });
    expect(built).toBe(0);
  });
});

/**
 * DEF-414: 偽の時計と端末の読み取りで動く本物の governor（上限 3。P03: `crowdedAtStart` なら作った時だけ空きが足りず始めの枠 1、でなければ上限）と、待ちの口。待ちは `advance` なら時計を待った長さだけ進めて返り、
 * そうでなければ打ち切り（cancel）まで返らない。待ちの打ち切りの印を覚える。
 */
const lanesWithFakeClock = (cpuUsage: number, advance: boolean, crowdedAtStart = true) => {
  let now = 0;
  const cancels: AbortSignal[] = [];
  let memoryReads = 0;
  const memory = () => ({ totalBytes: 16 * 1024 ** 3, freeBytes: (crowdedAtStart && memoryReads++ === 0 ? 2 : 12) * 1024 ** 3 });
  const governor: RunLaneGovernorFactory = ({ maxParallelism, decelerated, onChange }) => createRunLaneGovernor({
    maxParallelism,
    onChange,
    readings: { memory, cpuUsage: () => cpuUsage, decelerated, now: () => now },
  });
  const recheckWait = async (ms: number, cancel: AbortSignal): Promise<void> => {
    cancels.push(cancel);
    if (advance) {
      await settle();
      now += ms;
      return;
    }
    await new Promise<void>((resolve) => { cancel.addEventListener('abort', () => { resolve(); }, { once: true }); });
  };
  return { governor, recheckWait, cancels, now: () => now };
};

/** 待ちの口が何度も返るのを流す（作業の終わりは待たない）。 */
const settleMany = async (): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) {
    await settle();
  }
};

describe('lane capacity rechecked at the read interval while lanes are free (DEF-414)', () => {
  it('starts the next work after a calm stretch without waiting for the long running works to end', async () => {
    const lanes = lanesWithFakeClock(0.1, true);
    const fake = fakePorts({ queued: [1, 2, 3, 4], manual: [1, 2, 3, 4] });
    const options = laneSchedulerOptionsOf(3, lanes.governor, { decelerated: () => false, debugTiming: DEBUG_TIMING_OFF, recheckWait: lanes.recheckWait });
    const { finished } = start(fake, options);
    await settleMany();
    expect(fake.log).toEqual(['claim 1', 'run 1#1', 'claim 2', 'run 2#1', 'claim 3', 'run 3#1']);
    expect(lanes.now()).toBeGreaterThanOrEqual(RUN_LANE_RAISE_CALM_MS);
    // 上限に達したので読まない（待ちを置かない）。
    const waitsAtCeiling = lanes.cancels.length;
    await settleMany();
    expect(lanes.cancels.length).toBe(waitsAtCeiling);
    for (const page of [1, 2, 3, 4]) {
      await fake.finish(page);
    }
    await finished;
    expect(lanes.cancels.every((cancel) => cancel.aborted)).toBe(true);
  });

  it('does not start the next work while the CPU is busy, and keeps the works running', async () => {
    const lanes = lanesWithFakeClock(0.7, true);
    const fake = fakePorts({ queued: [1, 2, 3], manual: [1, 2, 3] });
    const options = laneSchedulerOptionsOf(3, lanes.governor, { decelerated: () => false, debugTiming: DEBUG_TIMING_OFF, recheckWait: lanes.recheckWait });
    const { finished } = start(fake, options);
    await settleMany();
    expect(lanes.now()).toBeGreaterThan(RUN_LANE_RAISE_CALM_MS * 2);
    expect(fake.log).toEqual(['claim 1', 'run 1#1']);
    await fake.finish(1);
    await fake.finish(2);
    await fake.finish(3);
    await finished;
  });

  it('drops the wait on the stop signal and reads no more while stopped, and leaves no wait behind when the works end', async () => {
    const lanes = lanesWithFakeClock(0.1, false);
    const stop = new AbortController();
    const fake = fakePorts({ queued: [1, 2, 3], manual: [1, 2, 3] });
    const options = laneSchedulerOptionsOf(3, lanes.governor, {
      decelerated: () => false, debugTiming: DEBUG_TIMING_OFF, recheckWait: lanes.recheckWait, stopSignal: stop.signal,
    });
    const { finished } = start(fake, options);
    await settle();
    expect(lanes.cancels).toHaveLength(1);
    expect(lanes.cancels[0]?.aborted).toBe(false);
    stop.abort();
    await settleMany();
    expect(lanes.cancels[0]?.aborted).toBe(true);
    const waitsAfterStop = lanes.cancels.length;
    await fake.finish(1);
    await fake.finish(2);
    await fake.finish(3);
    await finished;
    expect(lanes.cancels).toHaveLength(waitsAfterStop);
    expect(lanes.cancels.every((cancel) => cancel.aborted)).toBe(true);
  });

  it('does not wait when the claim has nothing left', async () => {
    const lanes = lanesWithFakeClock(0.1, false, false);
    const fake = fakePorts({ queued: [1], manual: [1] });
    const options = laneSchedulerOptionsOf(3, lanes.governor, { decelerated: () => false, debugTiming: DEBUG_TIMING_OFF, recheckWait: lanes.recheckWait });
    const { finished } = start(fake, options);
    await settle();
    expect(lanes.cancels).toHaveLength(0);
    await fake.finish(1);
    await finished;
  });
});
