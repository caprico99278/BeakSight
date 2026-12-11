// PERF-09 G4: 段に渡す偽の governor（枠を呼ばれた順に返す）と、同時に動く作業の数の最大を数える部品（3 つの段の単体で共用）。
import type { RunLaneGovernorFactory } from '../../src/core/run-lane-governor.js';

/**
 * 枠を `capacities` の順に返す偽の governor（最後の値の後は最後の値のまま）。段が渡した上限（`maxParallelism`）と、作った時の減速の読み取り（`slowedAtStart`）を
 * 覚える。
 */
export const fakeRunLaneGovernor = (capacities: readonly number[]) => {
  const limits: number[] = [];
  const slowedAtStart: boolean[] = [];
  let calls = 0;
  const factory: RunLaneGovernorFactory = ({ maxParallelism, decelerated }) => {
    limits.push(maxParallelism);
    slowedAtStart.push(decelerated());
    return { capacity: () => capacities[Math.min(calls++, capacities.length - 1)] ?? 1 };
  };
  return { factory, limits, slowedAtStart };
};

/** 同時に動く作業の数。作業の始めに `enter`、終わりに `leave`（macrotask を 1 つ挟んでから数を減らし、ほかの作業が重なれる間を作る）。 */
export const concurrencyMeter = () => {
  let running = 0;
  let max = 0;
  return {
    enter: (): void => {
      running += 1;
      max = Math.max(max, running);
    },
    leave: async (): Promise<void> => {
      await new Promise((resolve) => { setImmediate(resolve); });
      running -= 1;
    },
    max: (): number => max,
  };
};
