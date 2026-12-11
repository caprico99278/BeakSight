// PERF-03 の S7・PERF-06 の D2: 作業の順で鍵を予約する覚え（`WorkClaims`）の境目。
import { describe, expect, it } from 'vitest';
import { WorkClaims } from '../../src/core/work-claims.js';

const FIRST = { order: 0 };
const SECOND = { order: 1 };

describe('PERF-03: claiming keys by the order of the work', () => {
  it('gives a key to the first work only, also against the same work', () => {
    const claims = new WorkClaims('test claims');
    expect(claims.claim('a', FIRST)).toBe(true);
    expect(claims.claim('a', SECOND)).toBe(false);
    expect(claims.claim('a', FIRST)).toBe(false);
    expect(claims.has('a')).toBe(true);
  });

  it('releases only the keys of the work that are not confirmed, so a later work can take them', () => {
    const claims = new WorkClaims('test claims');
    claims.claim('kept', FIRST);
    expect(claims.confirm(FIRST)).toEqual(['kept']);
    claims.claim('dropped', FIRST);
    claims.claim('other', SECOND);
    expect(claims.release(FIRST)).toEqual(['dropped']);
    expect([claims.has('kept'), claims.has('dropped'), claims.has('other')]).toEqual([true, false, true]);
    expect(claims.claim('dropped', SECOND)).toBe(true);
    expect(claims.claim('kept', SECOND)).toBe(false);
  });

  it('lists the confirmed keys in the order they were taken, whatever the order of the confirmation', () => {
    const claims = new WorkClaims('test claims');
    claims.claim('a', SECOND);
    claims.claim('b', FIRST);
    claims.addConfirmed('carried');
    claims.addConfirmed('b');
    expect(claims.confirmedKeys()).toEqual(['carried']);
    claims.confirm(FIRST);
    claims.confirm(SECOND);
    expect(claims.confirmedKeys()).toEqual(['a', 'b', 'carried']);
  });

  it('rejects an empty key and a work without a non-negative integer order', () => {
    const claims = new WorkClaims('test claims');
    expect(() => claims.claim('', FIRST)).toThrow(RangeError);
    expect(() => claims.addConfirmed('')).toThrow(RangeError);
    for (const order of [-1, 1.5, Number.NaN]) {
      expect(() => claims.claim('a', { order })).toThrow(new RangeError('test claims needs a page work ID'));
    }
    expect(claims.has('a')).toBe(false);
  });
});
