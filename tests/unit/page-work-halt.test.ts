// PERF-06 の D7: 点検の段と操作のさがしが共通に使う止めの制御（`PageWorkHalt`）。受け入れ条件ごとに 1 つ。
import { describe, expect, it } from 'vitest';
import { createNavigationPacer, NavigationPacerHaltedError } from '../../src/crawl/navigation-pacer.js';
import { PageWorkHalt } from '../../src/orchestration/page-work-halt.js';

const pacerOf = () => createNavigationPacer({ minIntervalMs: 0, now: () => 0, sleep: async () => undefined });

describe('PERF-06 D7: the page work halt shared by the audit stage and the discovery', () => {
  it('halts the pacer only at two works or more, and remembers the lane refused by the halted pacer', async () => {
    const serialPacer = pacerOf();
    const serial = new PageWorkHalt<string>(1, serialPacer);
    serial.halt();
    expect(serial.halted).toBe(false);
    expect(serial.trackingPacer(serialPacer)).toBe(serialPacer);

    const pacer = pacerOf();
    const halt = new PageWorkHalt<string>(2, pacer);
    halt.halt();
    expect(halt.halted).toBe(true);
    await expect(halt.trackingPacer(pacer).beforeNavigation(1)).rejects.toBeInstanceOf(NavigationPacerHaltedError);
    expect([halt.rejected(0), halt.rejected(1)]).toEqual([false, true]);
    halt.startLane(1);
    expect(halt.rejected(1)).toBe(false);
  });

  it('resumes at the claim after every work in the halt is settled, and does not claim beside an exclusive work', async () => {
    const pacer = pacerOf();
    const halt = new PageWorkHalt<string>(2, pacer);
    halt.claimed(false);
    halt.claimed(false);
    halt.halt();
    halt.settled();
    expect(halt.admitsClaim()).toBe(false);
    halt.settled();
    expect(halt.admitsClaim()).toBe(true);
    expect(halt.halted).toBe(false);
    await expect(pacer.beforeNavigation(0)).resolves.toBe(0);
    halt.claimed(true);
    expect(halt.admitsClaim()).toBe(false);
  });

  it('makes only the first unavailable work committed in the halt the recheck trigger, and retakes dropped works in order', () => {
    const halt = new PageWorkHalt<string>(2, pacerOf());
    halt.halt();
    expect(halt.laterTrigger()).toBe(false);
    halt.commitTrigger();
    expect(halt.laterTrigger()).toBe(true);
    halt.drop('a');
    halt.drop('b');
    expect(halt.takeDropped((item) => item !== 'a')).toBe('b');
    expect(halt.takeDropped()).toBe('a');
    expect(halt.hasDropped).toBe(false);
  });
});
