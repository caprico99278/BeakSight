// PERF-07 の R1（設計書 `doc/design/2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: 2 つの見るだけの確かめの成果物を意味で比べる部品。
import { describe, expect, it } from 'vitest';
import type { ReadEvidenceDocument } from '../../src/discovery/read-check-evaluation.js';
import { readEvidenceMeaningDifferences, readEvidenceMeaningOf } from '../helpers/read-evidence-meaning.js';

const digest = (char: string): string => `sha256:${char.repeat(64)}`;

function documentOf(searchDetail: string, runId: string): ReadEvidenceDocument {
  return {
    schemaVersion: '1.3', jobId: 'job-1', runId, startedAt: '20261126000000', finishedAt: '20261126000100', runStatus: 'COMPLETE', endReason: 'COMPLETED',
    checks: [{
      readCheckId: 'read-1', readCheckRevision: 1, targetKind: 'CANDIDATE', targetIdentityDigest: digest('a'), state: 'EXECUTED', result: 'UNDETERMINED',
      detail: 'CANDIDATE_NOT_FOUND', url: null, httpStatus: null, blockedRequests: 0, structure: null, expectations: [],
    }],
    searchChecks: [{
      key: digest('b'), trigger: 'FORM', pagePath: '/a', how: { kind: 'TEXT', field: 'q', text: 'HALF_WIDTH' }, state: 'EXECUTED', result: 'ERROR',
      detail: searchDetail, httpStatus: 500, reads: [],
    }],
  } as unknown as ReadEvidenceDocument;
}

describe('PERF-07 R1: the meaning of a READ check run without the run ID and the times', () => {
  it('finds no difference for runs that differ only in the run ID, and a difference when only the detail of one combo differs', () => {
    const serial = readEvidenceMeaningOf(documentOf('SERVER_ERROR', 'run-1'));
    expect(readEvidenceMeaningDifferences(serial, readEvidenceMeaningOf(documentOf('SERVER_ERROR', 'run-2')))).toEqual([]);
    expect(readEvidenceMeaningDifferences(serial, readEvidenceMeaningOf(documentOf('CLIENT_ERROR_STATUS', 'run-1'))).map((line) => line.slice(0, line.indexOf(': '))))
      .toEqual([`search ${digest('b')}`]);
  });
});
