// SWAP-2 REV-SWAP2 の I-1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` の変更履歴）: 引き継ぎで止めた点検を続けるかの、理由のコードの表。
import { describe, expect, it } from 'vitest';
import { HANDOVER_REASON_CODE_DECISIONS, continuesAfterHandover, type HandoverContinuationFacts } from '../../src/control/job/handover-policy.js';
import { INCOMPLETE_REASON_CODES, RUN_STATUSES, type IncompleteReasonCode } from '../../src/core/contracts.js';
import { deriveRunStatus, type RunStatusInput } from '../../src/core/status.js';

/** 引き継ぎで止めた Run の Run Status（実在の判定で求める）。 */
const runStatusOf = (codes: readonly IncompleteReasonCode[], extra: Partial<RunStatusInput> = {}): HandoverContinuationFacts['stageRunStatus'] => deriveRunStatus({
  preflightFailed: false, safetyInvariantViolations: 0, safetyLedgerTruncated: false, incompleteReasons: codes.map((code) => ({ code, detail: null })),
  unhandledFailures: 0, crawlLimitReached: false, requiredArtifactsValid: true, executionComplete: true, skippedRequiredWork: 0, blockedRequiredWork: 0,
  timedOutRequiredWork: 0, notObservedRequiredWork: 0, notVerifiedRequiredWork: 0, failedRequiredWork: 0, incompleteCollectorCount: 0, ...extra,
});
const factsOf = (...codes: readonly IncompleteReasonCode[]): HandoverContinuationFacts => {
  const incompleteReasonCodes: readonly IncompleteReasonCode[] = ['RUN_INTERRUPTED', ...codes];
  return { stopRequested: false, sessionLost: false, stageRunStatus: runStatusOf(incompleteReasonCodes), incompleteReasonCodes };
};

describe('whether an audit stopped for a handover continues', () => {
  it('stops only for the reasons the Run cannot or must not go on with', () => {
    expect(Object.keys(HANDOVER_REASON_CODE_DECISIONS).sort()).toEqual([...INCOMPLETE_REASON_CODES].sort());
    expect(INCOMPLETE_REASON_CODES.filter((code) => !continuesAfterHandover(factsOf(code))).sort()).toEqual([
      'AUTH_SESSION_LOST', 'CHECKPOINT_WRITE_FAILED', 'PREFLIGHT_FAILED', 'RUN_DIRECTORY_UNAVAILABLE', 'SAFETY_INVARIANT_VIOLATION', 'SAFETY_VIOLATION_ABORT',
      'SERVICE_REQUEST_LIMIT_REACHED', 'SITE_UNAVAILABLE',
    ]);
    expect(continuesAfterHandover(factsOf())).toBe(true);
    expect(continuesAfterHandover({ ...factsOf(), incompleteReasonCodes: ['NOT_A_CODE' as IncompleteReasonCode] })).toBe(false);
  });

  it('goes on with the status of a page that failed, and not with the statuses of a failed or unsafe Run, a stop or a lost session', () => {
    const codes: readonly IncompleteReasonCode[] = ['RUN_INTERRUPTED', 'UNHANDLED_FAILURE', 'REQUIRED_ARTIFACT_INVALID'];
    const failedPage = { ...factsOf(), incompleteReasonCodes: codes, stageRunStatus: runStatusOf(codes, { unhandledFailures: 1, requiredArtifactsValid: false }) };
    expect(failedPage.stageRunStatus).toBe('PARTIAL');
    expect(continuesAfterHandover(failedPage)).toBe(true);
    for (const extra of [{ preflightFailed: true }, { safetyInvariantViolations: 1 }]) {
      expect(continuesAfterHandover({ ...failedPage, stageRunStatus: runStatusOf(codes, extra) })).toBe(false);
    }
    expect([...RUN_STATUSES, null].filter((stageRunStatus) => continuesAfterHandover({ ...factsOf(), stageRunStatus }))).toEqual(['PARTIAL']);
    expect(continuesAfterHandover({ ...factsOf(), stopRequested: true })).toBe(false);
    expect(continuesAfterHandover({ ...factsOf(), sessionLost: true })).toBe(false);
  });
});
