/**
 * DEF-332（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.4）: 画面の作業の時間の持ち主。残り時間の見積もりの元になる、
 * この実行で読み終えた画面の作業の時間の合計・数と、読んでいる途中の画面ごとの経過。確定を待つ時間は入れない。時計は偽物。
 */
import { describe, expect, it } from 'vitest';
import { PageWorkTimes } from '../../src/orchestration/page-work-times.js';

const create = () => {
  const clock = { nowMs: 1_000 };
  return { clock, times: new PageWorkTimes(() => clock.nowMs) };
};
const WORK = (name: string) => ({ name });

describe('PageWorkTimes (DEF-332)', () => {
  it('adds the time of a page when it is finished, and gives the elapsed time of every page in progress', () => {
    const { clock, times } = create();
    expect(times.snapshot()).toEqual({ finishedWorkMs: 0, finishedPages: 0, inProgressMs: [] });
    const [a, b] = [WORK('a'), WORK('b')];
    times.start(a, true);
    clock.nowMs += 30;
    times.start(b, true);
    clock.nowMs += 20;
    expect(times.snapshot()).toEqual({ finishedWorkMs: 0, finishedPages: 0, inProgressMs: [50, 20] });
    times.stop(a);
    times.finish(a);
    expect(times.snapshot()).toEqual({ finishedWorkMs: 50, finishedPages: 1, inProgressMs: [20] });
  });

  it('does not count the wait for the commit, adds the time of a redo, and forgets a discarded work', () => {
    const { clock, times } = create();
    const [a, b] = [WORK('a'), WORK('b')];
    times.start(a, true);
    clock.nowMs += 40;
    times.stop(a);
    clock.nowMs += 500;
    expect(times.snapshot().inProgressMs).toEqual([40]);
    times.start(a, true);
    clock.nowMs += 10;
    times.start(b, true);
    expect(times.snapshot().inProgressMs).toEqual([50, 0]);
    times.stop(a);
    times.discard(b);
    times.finish(a);
    // 2 回目の終わりと、読み終えた後の捨ては何もしない。
    times.finish(a);
    times.discard(a);
    expect(times.snapshot()).toEqual({ finishedWorkMs: 50, finishedPages: 1, inProgressMs: [] });
  });

  it('does not list a page read again (EV-5: it is not one of the remaining pages) while it is read, but adds its time when finished', () => {
    const { clock, times } = create();
    const revisit = WORK('revisit');
    times.start(revisit, false);
    clock.nowMs += 70;
    expect(times.snapshot().inProgressMs).toEqual([]);
    times.stop(revisit);
    times.finish(revisit);
    expect(times.snapshot()).toEqual({ finishedWorkMs: 70, finishedPages: 1, inProgressMs: [] });
  });

  it('is never negative when the clock goes back', () => {
    const { clock, times } = create();
    const a = WORK('a');
    times.start(a, true);
    clock.nowMs -= 100;
    expect(times.snapshot().inProgressMs).toEqual([0]);
    times.stop(a);
    times.finish(a);
    expect(times.snapshot()).toEqual({ finishedWorkMs: 0, finishedPages: 1, inProgressMs: [] });
  });
});
