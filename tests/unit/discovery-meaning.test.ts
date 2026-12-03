// PERF-06 の D1（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 6 章）: 2 つの操作のさがしの成果物を意味で比べる部品。
import { describe, expect, it } from 'vitest';
import type { CoverageQueueSnapshot } from '../../src/discovery/coverage-queue.js';
import { discoveryMeaningDifferences, discoveryMeaningOf, type DiscoveryMeaningRun } from '../helpers/discovery-meaning.js';

const digest = (char: string): string => `sha256:${char.repeat(64)}`;

function runOf(probeReason: string | null, stateIdSuffix: string): DiscoveryMeaningRun {
  const url = 'http://127.0.0.1/a.html';
  const candidate = {
    kind: 'FORM', formMethod: 'GET', submitterWords: ['search'], identityDigest: digest('a'), ruleDigest: digest('b'),
    classification: 'READ', reasonCode: 'READ_METHOD',
    submissionProbe: { result: 'NOT_OBSERVED', reason: probeReason, shapeDigest: null },
  };
  const coverage = {
    format: 'beaksight-coverage-queue/2',
    states: [{ stateId: `${url}${stateIdSuffix}`, kind: 'LINK', url, frame: null, openedRegion: null, observedStructureKey: null, status: 'READ', parentStateId: null }],
    pending: [],
    pressed: [],
    closedChains: [],
  } as unknown as CoverageQueueSnapshot;
  return {
    document: { pages: [{ url, state: 'READ', record: { location: null, incompleteReasons: [], candidates: [candidate] }, blockedRequests: 0 }] } as unknown as DiscoveryMeaningRun['document'],
    checkpoint: { coverage },
  };
}

describe('PERF-06 D1: the meaning of a discovery run without IDs and order', () => {
  it('finds no difference for runs that differ only in state IDs, and a difference when only the reason of a press differs', () => {
    const serial = discoveryMeaningOf(runOf('SAME_STATE_PRESSED', '#1'));
    expect(discoveryMeaningDifferences(serial, discoveryMeaningOf(runOf('SAME_STATE_PRESSED', '#2')))).toEqual([]);
    expect(discoveryMeaningDifferences(serial, discoveryMeaningOf(runOf('TARGET_VANISHED', '#1'))).map((line) => line.slice(0, line.indexOf(': '))))
      .toEqual(['page http://127.0.0.1/a.html candidates']);
  });
});
