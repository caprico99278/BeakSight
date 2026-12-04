// DEF-417（改訂 1。ユーザーの判断 2026-12-03）: 確かめの持ち主の close の期限切れ・やり直しの不調は、Run を止める違反にしない（Ledger の不調の記録に残す）。
// B-03（ユーザーの判断 2026-12-03「許した送信は数えない」）: 不調の後に方針で許した送信が通っても違反にせず、記録に残す。不調の後に方針の外の通過（Guard の
// 違反）があれば、その確かめを安全の失敗にする。ブラウザを使わず、偽の持ち主で確かめる（期限は短い値を注入する）。
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { auditInteraction, InteractionOwnerCleanupError, type InteractionAuditSession } from '../../src/interaction/isolated-auditor.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';

const CANDIDATE: InteractionCandidate = {
  candidateId: `interaction-candidate:sha256:${'a'.repeat(64)}`, textFingerprint: `sha256:${'0'.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: 'a', ariaExpanded: 'false', ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
};
const TARGET = 'http://127.0.0.1:1/';

/** 最初の期限（`cleanupTimeoutMs` の半分）の後、後片付けの期限の前に、最初の close が閉じ終わる時間。 */
const LATE_CLOSE_MS = 150;
/** B-04: 後片付けの期限（`cleanupTimeoutMs`）の後、確かめが手放した後に、最初の close が閉じ終わる時間。 */
const ABANDONED_CLOSE_MS = 400;

/**
 * 偽の持ち主。本物の factory の `closePassiveContext` を写す（DEF-423）: 最初の close は `closesLate` なら最初の期限の後に閉じて Context を手放し
 * （手放す直前に `beforeRelease` を呼ぶ）、そうでなければ決着しない。その途中で呼ばれた 2 回目の close は、Context が手放された後に投げる。
 * 読み込みは失敗させ、押さずに後片付けへ進む。
 */
const ownerOf = (
  ledger: SafetyLedger,
  options: { readonly closesLate: boolean; readonly closeAfterMs?: number; readonly beforeRelease?: () => void },
) => {
  let closed = false;
  let first: Promise<void> | null = null;
  const owner = {
    closeCalls: 0,
    /** 最初の close の約束（呼ばれる前は null）。 */
    firstClose: (): Promise<void> | null => first,
    session: {
      page: { context: () => ({}), url: () => TARGET, goto: async (): Promise<never> => { throw new Error('load failed'); } } as unknown as Page,
      ledger,
      activateInteractionFreeze: async () => undefined,
      isClosed: () => closed,
      close: () => {
        owner.closeCalls += 1;
        if (first !== null) {
          return first.then(() => { throw new Error('BrowserContext is not owned by this factory or is no longer active'); });
        }
        first = options.closesLate
          ? new Promise<void>((resolve) => setTimeout(() => {
            options.beforeRelease?.();
            closed = true;
            resolve();
          }, options.closeAfterMs ?? LATE_CLOSE_MS))
          : new Promise<void>(() => undefined);
        return first;
      },
    } satisfies InteractionAuditSession,
  };
  return owner;
};

/** 点検の Run の Ledger（DEF-418: 内部の不調を記録して続ける）。 */
const runLedger = (): SafetyLedger => new SafetyLedger({ internalTroubles: 'RECORD_AND_CONTINUE' });

const auditWith = (session: InteractionAuditSession) => auditInteraction({
  sessionFactory: async () => session,
  targetUrl: TARGET, candidate: CANDIDATE, viewport: { width: 800, height: 600 },
  navigationTimeoutMs: 10_000, timeoutMs: 10_000, cleanupTimeoutMs: 200, deadlineAtMs: Date.now() + 60_000,
});

describe('DEF-417: an owner close that misses its deadline', () => {
  it('is not a violation when it closes later, and keeps the late close as a record', async () => {
    const ledger = runLedger();
    // 期限の前に通した要求（押す前の送信の扱い）は、期限の後の事実に数えない。
    ledger.recordPassedAuditSendRequest({ method: 'POST', url: `${TARGET}before` });
    const owner = ownerOf(ledger, { closesLate: true });
    const result = await auditWith(owner.session);
    // DEF-423: やり直しは close を呼び直さず、最初の close を待ち直す（呼び直すと、手放した Context で投げて違反になる）。
    expect(owner.closeCalls).toBe(1);
    expect(result.safety.invariantViolationCount).toBe(0);
    expect(result.safety.ownerCleanupAnomalies?.events.map(({ code }) => code))
      .toEqual(['INTERACTION_OWNER_CLOSE_TIMED_OUT', 'INTERACTION_OWNER_CLOSED_LATE']);
    // Q12（B-02）: 違反がなければ、確かめの結果は作業の結果のまま（安全のために止めたことにしない）。閉じ方の遅れは lifecycle に残る。
    expect(result).toMatchObject({ status: result.work.status, reason: result.work.reason, lifecycle: { status: 'CLOSED', reason: 'OWNER_CLOSE_TIMED_OUT' } });
    expect(result.status).not.toBe('BLOCKED_BY_SAFETY');
  });

  it('is not a violation when it never closes (the Context is left unused)', async () => {
    const error = await auditWith(ownerOf(runLedger(), { closesLate: false }).session).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InteractionOwnerCleanupError);
    const { safety } = error as InteractionOwnerCleanupError;
    expect(safety.invariantViolationCount).toBe(0);
    expect(safety.ownerCleanupAnomalies?.events.map(({ code }) => code)).toContain('INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED');
  });

  it('is not a violation when a send allowed by the policy passed after the deadline, and records that it passed', async () => {
    const ledger = runLedger();
    const result = await auditWith(ownerOf(ledger, {
      closesLate: true,
      beforeRelease: () => ledger.recordPassedAuditSendRequest({ method: 'POST', url: `${TARGET}after` }),
    }).session);
    expect(result.safety.invariantViolationCount).toBe(0);
    expect(result.safety.ownerCleanupAnomalies?.events.map(({ code }) => code)).toEqual([
      'INTERACTION_OWNER_CLOSE_TIMED_OUT', 'INTERACTION_OWNER_CLEANUP_ALLOWED_SENDS_PASSED', 'INTERACTION_OWNER_CLOSED_LATE',
    ]);
    expect(result.status).not.toBe('BLOCKED_BY_SAFETY');
  });

  it('is a safety failure of the check when a send outside the policy may have passed after the deadline', async () => {
    const ledger = runLedger();
    const result = await auditWith(ownerOf(ledger, {
      closesLate: true,
      beforeRelease: () => ledger.recordInvariantViolation({ code: 'HTTP_ABORT_FAILED', message: 'abort failed' }),
    }).session);
    expect(result.safety.invariantViolations.map(({ code }) => code)).toEqual(['HTTP_ABORT_FAILED']);
    expect(result).toMatchObject({ status: 'BLOCKED_BY_SAFETY', reason: 'OWNER_CLOSE_SAFETY_FAILURE' });
  });

  // B-04: 確かめが手放した後に閉じ終えたら、その時点の数で比べ直す（方針で許した送信は、生きている Ledger の記録に残す。違反にしない）。
  it('records a send allowed by the policy that passed before an abandoned owner closed after the check gave up', async () => {
    const ledger = runLedger();
    const owner = ownerOf(ledger, {
      closesLate: true,
      closeAfterMs: ABANDONED_CLOSE_MS,
      beforeRelease: () => ledger.recordPassedAuditSendRequest({ method: 'POST', url: `${TARGET}after` }),
    });
    const error = await auditWith(owner.session).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InteractionOwnerCleanupError);
    await owner.firstClose();
    await expect.poll(() => ledger.snapshot().ownerCleanupAnomalies?.events.map(({ code }) => code))
      .toContain('INTERACTION_OWNER_CLEANUP_ALLOWED_SENDS_PASSED');
    expect(ledger.invariantViolationCount).toBe(0);
  });
});
