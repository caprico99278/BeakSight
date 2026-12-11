import { describe, expect, it } from 'vitest';
import { OPEN_ENDED_STAGE_MS, openEndedStageDeadline } from '../../src/core/stage-deadline.js';

// L1（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6 の L1）: 期限を撤廃した段で、期限の数を必ず受け取る部品に渡す値。
describe('openEndedStageDeadline (L1)', () => {
  it('is far beyond any page deadline (the maximum timer delay), and not later than the run time limit', () => {
    expect(OPEN_ENDED_STAGE_MS).toBe(2_147_483_647);
    // LZ-1: Run の時間の上限がないことは、番兵（`Infinity`）でなく、指定なし（省略）で表す。
    expect(openEndedStageDeadline(1_000)).toBe(1_000 + OPEN_ENDED_STAGE_MS);
    expect(openEndedStageDeadline(1_000, undefined)).toBe(1_000 + OPEN_ENDED_STAGE_MS);
    expect(openEndedStageDeadline(1_000, 5_000)).toBe(5_000);
    expect(() => openEndedStageDeadline(Number.NaN, 5_000)).toThrow(RangeError);
  });
});
