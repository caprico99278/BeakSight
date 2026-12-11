// PERF-02 の S1（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章・9 章）: ページの作業の型と遷移の表。
import { describe, expect, it } from 'vitest';
import { createPageId } from '../../src/core/ids.js';
import {
  PAGE_WORK_STATES,
  createPageWork,
  transitionPageWork,
  type PageWork,
  type PageWorkState,
} from '../../src/orchestration/page-work.js';

const PAGE_ID = createPageId(1);

/** 設計書 1 章の遷移（ほかはすべて誤り）。 */
const ALLOWED: ReadonlySet<string> = new Set([
  'WAITING->RUNNING',
  'RUNNING->AWAITING_COMMIT',
  'RUNNING->DROPPED',
  'AWAITING_COMMIT->COMMITTED',
  'AWAITING_COMMIT->WAITING',
  'AWAITING_COMMIT->DROPPED',
]);

/** 状態 `state` の作業を、許す遷移だけでたどって作る。 */
const workIn = (state: PageWorkState): PageWork => {
  const waiting = createPageWork({ pageId: PAGE_ID, order: 0, revisit: null });
  const running = (): PageWork => transitionPageWork(waiting, 'RUNNING');
  const awaiting = (): PageWork => transitionPageWork(running(), 'AWAITING_COMMIT');
  switch (state) {
    case 'WAITING': return waiting;
    case 'RUNNING': return running();
    case 'AWAITING_COMMIT': return awaiting();
    case 'COMMITTED': return transitionPageWork(awaiting(), 'COMMITTED');
    case 'DROPPED': return transitionPageWork(running(), 'DROPPED');
  }
};

describe('page work transitions (PERF-02 S1)', () => {
  it('allows only the transitions of the design and rejects every other pair', () => {
    for (const from of PAGE_WORK_STATES) {
      for (const to of PAGE_WORK_STATES) {
        const attempt = (): PageWork => transitionPageWork(workIn(from), to);
        if (ALLOWED.has(`${from}->${to}`)) {
          expect(attempt().state).toBe(to);
        } else {
          expect(attempt, `${from}->${to}`).toThrow();
        }
      }
    }
  });

  it('starts waiting at the first pass and moves to the next pass only when it is redone, at most once', () => {
    const first = workIn('AWAITING_COMMIT');
    expect(first.id.pass).toBe(1);
    const redone = transitionPageWork(first, 'WAITING');
    expect(redone.id).toEqual({ ...first.id, pass: 2 });
    const again = transitionPageWork(transitionPageWork(redone, 'RUNNING'), 'AWAITING_COMMIT');
    expect(again.id.pass).toBe(2);
    expect(() => transitionPageWork(again, 'WAITING')).toThrow();
  });

  it('rejects an ID that is not a page ID, a logical order or a revisit number', () => {
    expect(() => createPageWork({ pageId: 'page-x' as typeof PAGE_ID, order: 0, revisit: null })).toThrow(RangeError);
    expect(() => createPageWork({ pageId: PAGE_ID, order: -1, revisit: null })).toThrow(RangeError);
    expect(() => createPageWork({ pageId: PAGE_ID, order: 0, revisit: 0 })).toThrow(RangeError);
  });
});
