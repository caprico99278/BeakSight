// PERF-06 の D2（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 4 章）: 操作のさがしの Run で 1 つの共有の覚え。
import { describe, expect, it } from 'vitest';
import { CoverageQueue, unfrozenLoadRefusalOf } from '../../src/discovery/coverage-queue.js';
import { DiscoveryRunMemory } from '../../src/discovery/discovery-run-memory.js';

const digest = (char: string): string => `sha256:${char.repeat(64)}`;
const key = { structureKey: digest('a'), candidateIdentityDigest: digest('b'), ordinal: 0 };
const other = { structureKey: digest('a'), candidateIdentityDigest: digest('c'), ordinal: 0 };
const work = (order: number): { readonly order: number } => ({ order });

describe('PERF-06 D2: DiscoveryRunMemory', () => {
  it('gives a press to only one work, frees it when the work is released, and writes only confirmed presses', () => {
    const queue = new CoverageQueue();
    const memory = new DiscoveryRunMemory(queue);
    const first = memory.pressRegistryOf(work(0));
    const second = memory.pressRegistryOf(work(1));
    expect(first.acceptPress(key)).toBe(true);
    expect(second.acceptPress(key)).toBe(false);
    expect(second.hasPressed(key)).toBe(true);
    expect(second.acceptPress(other)).toBe(true);
    expect(queue.snapshot().pressed).toEqual([]);
    memory.release(work(0));
    memory.confirm(work(1));
    expect(queue.snapshot().pressed).toEqual([other]);
    expect(memory.pressRegistryOf(work(2)).acceptPress(key)).toBe(true);
    expect(memory.pressRegistryOf(work(3)).acceptPress(other)).toBe(false);
  });

  it('D3: takes nothing else until the first work is confirmed, and never two states of the same data-free path at once', () => {
    const memory = new DiscoveryRunMemory(new CoverageQueue());
    const at = (path: string): { readonly url: string } => ({ url: `http://127.0.0.1${path}` });
    memory.begin(work(0), at('/'));
    expect(memory.canTake(at('/other'))).toBe(false);
    memory.confirm(work(0));
    memory.begin(work(1), at('/items/1'));
    expect(memory.canTake(at('/items/2'))).toBe(false);
    expect(memory.canTake(at('/other'))).toBe(true);
    memory.release(work(1));
    expect(memory.canTake(at('/items/2'))).toBe(true);
  });

  it('D3: loads a root outside the freeze once, and refuses an unfrozen URL carrying a marker of a work not yet confirmed', () => {
    const memory = new DiscoveryRunMemory(new CoverageQueue());
    expect(memory.claimUnfrozenLoad('http://127.0.0.1/root')).toBe(true);
    expect(memory.claimUnfrozenLoad('http://127.0.0.1/root')).toBe(false);
    memory.addMarkerValues(['bsmark7']);
    const load = { url: 'http://127.0.0.1/search?q=bsmark7', frozenRequired: false, redactedQueryNames: [] };
    expect(unfrozenLoadRefusalOf(load, memory.markerValues())).toBe('MARKER_VALUE');
  });

  it('keeps shared layout presses the same way, starting from the saved ones', () => {
    const memory = new DiscoveryRunMemory(new CoverageQueue(), ['saved']);
    const first = memory.sharedLayoutOf(work(0));
    const second = memory.sharedLayoutOf(work(1));
    first.onPressed('x');
    second.onPressed('x');
    second.onPressed('y');
    expect([...second.pressed]).toEqual(['saved', 'x', 'y']);
    memory.release(work(0));
    memory.confirm(work(1));
    expect([...second.pressed]).toEqual(['saved', 'y']);
    expect(memory.confirmedSharedLayoutDigests()).toEqual(['saved', 'y']);
  });
});
