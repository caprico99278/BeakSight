// PERF-09 G1（設計書 `doc/design/2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章の表の各行）: 純粋な governor を、偽の読み取りと偽の時計で動かす。
import { describe, expect, it } from 'vitest';
import {
  createRunLaneGovernor,
  RUN_LANE_CEILING,
  RUN_LANE_MIN_READ_INTERVAL_MS,
  RUN_LANE_RAISE_CALM_MS,
  RUN_LANE_RAISE_INTERVAL_MS,
} from '../../src/core/run-lane-governor.js';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** 偽の端末（メモリの使用率・CPU の使用率・減速）と時計。読み取りの回数を数える。 */
const fakeMachine = (initial: { memory?: number; cpu?: number; totalBytes?: number } = {}) => {
  const state = { memory: initial.memory ?? 0.5, cpu: initial.cpu ?? 0.3, decelerated: false, now: 0, memoryReads: 0 };
  const totalBytes = initial.totalBytes ?? 64 * GIB;
  const readings = {
    memory: () => {
      state.memoryReads += 1;
      return { freeBytes: totalBytes * (1 - state.memory), totalBytes };
    },
    cpuUsage: () => state.cpu,
    decelerated: () => state.decelerated,
    now: () => state.now,
  };
  /** 読みの間の最小を空けて、もう 1 回読む。 */
  const nextRead = (governor: { capacity: () => number }): number => {
    state.now += RUN_LANE_MIN_READ_INTERVAL_MS;
    return governor.capacity();
  };
  return { state, readings, nextRead };
};

describe('run lane governor (PERF-09 G1)', () => {
  // P03: 始めの枠は上限（Pmax と天井の小さい方）。
  it('starts at the limit when there is room for another lane and the pacer is not slowed, and at one otherwise, never above Pmax or the ceiling', () => {
    expect(createRunLaneGovernor({ maxParallelism: 4, readings: fakeMachine().readings }).capacity()).toBe(4);
    expect(createRunLaneGovernor({ maxParallelism: 8, readings: fakeMachine().readings }).capacity()).toBe(RUN_LANE_CEILING);
    expect(createRunLaneGovernor({ maxParallelism: 2, readings: fakeMachine().readings }).capacity()).toBe(2);
    expect(createRunLaneGovernor({ maxParallelism: 1, readings: fakeMachine().readings }).capacity()).toBe(1);
    expect(createRunLaneGovernor({ maxParallelism: 4, readings: fakeMachine({ memory: 0.65 }).readings }).capacity()).toBe(4);
    expect(createRunLaneGovernor({ maxParallelism: 4, readings: fakeMachine({ memory: 0.65, totalBytes: 1_500 * MIB }).readings }).capacity()).toBe(1);
    const slowed = fakeMachine();
    slowed.state.decelerated = true;
    expect(createRunLaneGovernor({ maxParallelism: 4, readings: slowed.readings }).capacity()).toBe(1);
  });

  it('lowers one step after two readings in a row at the memory line or the CPU line, and to one at the high memory line', () => {
    for (const pressure of [{ memory: 0.75 }, { cpu: 0.9 }]) {
      const machine = fakeMachine();
      const governor = createRunLaneGovernor({ maxParallelism: 4, readings: machine.readings });
      Object.assign(machine.state, pressure);
      expect(machine.nextRead(governor)).toBe(4);
      expect(machine.nextRead(governor)).toBe(3);
    }
    const machine = fakeMachine();
    const governor = createRunLaneGovernor({ maxParallelism: 4, readings: machine.readings });
    machine.state.memory = 0.85;
    expect(machine.nextRead(governor)).toBe(1);
  });

  it('keeps one lane for the rest of the run once the pacer is slowed', () => {
    const machine = fakeMachine();
    const governor = createRunLaneGovernor({ maxParallelism: 4, readings: machine.readings });
    machine.state.decelerated = true;
    expect(machine.nextRead(governor)).toBe(1);
    machine.state.decelerated = false;
    machine.state.now += RUN_LANE_RAISE_INTERVAL_MS * 3;
    expect(governor.capacity()).toBe(1);
    expect(machine.nextRead(governor)).toBe(1);
  });

  it('raises one step after a calm stretch with room for one more lane, at most one step per interval and never above the ceiling', () => {
    // 空きの足りない時に作って 1 から始め、空いてから上げる。
    const machine = fakeMachine({ memory: 0.75 });
    const governor = createRunLaneGovernor({ maxParallelism: 8, readings: machine.readings });
    machine.state.memory = 0.5;
    expect(machine.nextRead(governor)).toBe(1);
    machine.state.now += RUN_LANE_RAISE_CALM_MS;
    expect(governor.capacity()).toBe(2);
    machine.state.now += RUN_LANE_RAISE_INTERVAL_MS;
    expect(governor.capacity()).toBe(3);
    machine.state.now += RUN_LANE_RAISE_INTERVAL_MS / 2;
    expect(governor.capacity()).toBe(3);
    machine.state.now += RUN_LANE_RAISE_INTERVAL_MS / 2;
    expect(governor.capacity()).toBe(4);
    machine.state.now += RUN_LANE_RAISE_INTERVAL_MS;
    expect(governor.capacity()).toBe(RUN_LANE_CEILING);

    // 落ち着いていても、空きが全体の 30% と 1 レーン分（400 MiB。設計書 8 章）に足りなければ上げない（全体の小さい端末）。
    // DEF-394: メモリの使用 65%（60% を超える）でも、空きが足りるかだけで決まる。
    const raisedBy = (totalMib: number): number => {
      const small = fakeMachine({ memory: 0.75, cpu: 0.36, totalBytes: totalMib * MIB });
      const smallGovernor = createRunLaneGovernor({ maxParallelism: 4, readings: small.readings });
      small.state.memory = 0.65;
      const before = small.nextRead(smallGovernor);
      small.state.now += RUN_LANE_RAISE_CALM_MS;
      return smallGovernor.capacity() - before;
    };
    expect(raisedBy(64 * 1024)).toBe(1);
    expect(raisedBy(1_500)).toBe(0);
  });

  // DEF-394: 端末全体のメモリの使用が 60% を超えていても上げ、下げる線（70%）は今のまま。
  it('raises with the machine memory in use above sixty percent, and still lowers above the pressure line', () => {
    const machine = fakeMachine({ memory: 0.75, cpu: 0.36 });
    const governor = createRunLaneGovernor({ maxParallelism: 4, readings: machine.readings });
    machine.state.memory = 0.65;
    expect(machine.nextRead(governor)).toBe(1);
    machine.state.now += RUN_LANE_RAISE_CALM_MS;
    expect(governor.capacity()).toBe(2);
    machine.state.memory = 0.72;
    expect(machine.nextRead(governor)).toBe(2);
    expect(machine.nextRead(governor)).toBe(1);
  });

  it('reads the machine only when asked and at most once per five seconds (design section 8)', () => {
    const machine = fakeMachine();
    const governor = createRunLaneGovernor({ maxParallelism: 4, readings: machine.readings });
    expect(machine.state.memoryReads).toBe(1);
    machine.state.memory = 0.85;
    machine.state.now += 4_999;
    expect(governor.capacity()).toBe(4);
    expect(machine.state.memoryReads).toBe(1);
    machine.state.now += 1;
    expect(governor.capacity()).toBe(1);
    expect(machine.state.memoryReads).toBe(2);
  });

  // PERF-09 G5: 枠が変わったときだけ、理由（閉じた一覧）と新しい枠を知らせる（DTIME の `LANE_CAP`）。
  it('tells each change of the capacity with its reason, and nothing while it stays', () => {
    const changes: string[] = [];
    const machine = fakeMachine();
    const governor = createRunLaneGovernor({
      maxParallelism: 4, readings: machine.readings, onChange: ({ reason, capacity }) => changes.push(`${reason}:${String(capacity)}`),
    });
    machine.nextRead(governor);
    Object.assign(machine.state, { cpu: 0.9 });
    machine.nextRead(governor);
    machine.nextRead(governor);
    Object.assign(machine.state, { cpu: 0.3, memory: 0.75 });
    machine.nextRead(governor);
    machine.nextRead(governor);
    machine.state.memory = 0.5;
    machine.nextRead(governor);
    machine.state.now += RUN_LANE_RAISE_CALM_MS;
    governor.capacity();
    machine.state.decelerated = true;
    machine.nextRead(governor);
    machine.nextRead(governor);
    expect(changes).toEqual(['START:4', 'CPU_HIGH:3', 'MEMORY_HIGH:2', 'RECOVERED:3', 'SLOWDOWN:1']);
    const slowed = fakeMachine();
    const slowedChanges: string[] = [];
    const slowedGovernor = createRunLaneGovernor({
      maxParallelism: 4, readings: slowed.readings, onChange: ({ reason, capacity }) => slowedChanges.push(`${reason}:${String(capacity)}`),
    });
    slowed.state.decelerated = true;
    slowed.nextRead(slowedGovernor);
    expect(slowedChanges).toEqual(['START:4', 'SLOWDOWN:1']);
  });
});
