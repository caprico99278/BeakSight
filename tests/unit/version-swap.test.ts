// SWAP-2 束 A（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 動いている版を、今の版へ入れ替えてよいかの判定の表。
import { describe, expect, it } from 'vitest';
import { decideVersionSwap, type VersionSwapFacts } from '../../src/control/job/version-swap.js';

const RUNNING = 'a'.repeat(64);
const CANDIDATE = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const DIGEST = 'd'.repeat(64);
const DIFFERENT = 'e'.repeat(64);

/** 入れ替えてよい組（表では、ここから 1 つずつ変える）。 */
const SWAPPABLE: VersionSwapFacts = {
  running: { buildId: RUNNING, digest: DIGEST },
  candidate: { buildId: CANDIDATE, swappableFrom: [OTHER, RUNNING], digest: DIGEST },
  localUiDigest: DIGEST,
};

describe('decideVersionSwap', () => {
  it.each<readonly [string, VersionSwapFacts, ReturnType<typeof decideVersionSwap>]>([
    ['every condition holds', SWAPPABLE, 'SWAP'],
    ['the candidate is the running version', { ...SWAPPABLE, candidate: { buildId: RUNNING, swappableFrom: [], digest: DIGEST } }, 'SAME'],
    ['the running version is not in the list', { ...SWAPPABLE, candidate: { buildId: CANDIDATE, swappableFrom: [OTHER], digest: DIGEST } }, 'NOT_MARKED'],
    ['the list is empty', { ...SWAPPABLE, candidate: { buildId: CANDIDATE, swappableFrom: [], digest: DIGEST } }, 'NOT_MARKED'],
    ['the current file is of the old form', { ...SWAPPABLE, candidate: { buildId: CANDIDATE, swappableFrom: null, digest: null } }, 'NOT_MARKED'],
    ['the running digest differs', { ...SWAPPABLE, running: { buildId: RUNNING, digest: DIFFERENT } }, 'DIGEST_DIFFERS'],
    ['the candidate digest differs', { ...SWAPPABLE, candidate: { buildId: CANDIDATE, swappableFrom: [RUNNING], digest: DIFFERENT } }, 'DIGEST_DIFFERS'],
    ['the digest of the local UI differs', { ...SWAPPABLE, localUiDigest: DIFFERENT }, 'DIGEST_DIFFERS'],
    ['the running digest is unknown', { ...SWAPPABLE, running: { buildId: RUNNING, digest: null } }, 'UNKNOWN'],
    ['the candidate digest is unknown', { ...SWAPPABLE, candidate: { buildId: CANDIDATE, swappableFrom: [RUNNING], digest: null } }, 'UNKNOWN'],
    ['the digest of the local UI is unknown', { ...SWAPPABLE, localUiDigest: null }, 'UNKNOWN'],
    ['no digest is known', { running: { buildId: RUNNING, digest: null }, candidate: { buildId: CANDIDATE, swappableFrom: [RUNNING], digest: null }, localUiDigest: null }, 'UNKNOWN'],
    ['the running version is unknown', { ...SWAPPABLE, running: null }, 'UNKNOWN'],
    ['the current version is unknown', { ...SWAPPABLE, candidate: null }, 'UNKNOWN'],
  ])('%s', (_name, facts, expected) => {
    expect(decideVersionSwap(facts)).toBe(expected);
  });
});
