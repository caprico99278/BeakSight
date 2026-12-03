// DEF-417（改訂 1。ユーザーの判断 2026-12-03）: 確かめの持ち主の close の期限切れ・やり直しの不調は、Run を止める違反にしない（Ledger の別の記録に残す）。
// 期限の後に読み取りでない要求が通った事実があるときだけ、今どおり違反にする。ブラウザを使わず、偽の持ち主で確かめる（期限は短い値を注入する）。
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

/**
 * 偽の持ち主。最初の close は決着しない。後片付けのやり直し（2 回目の close。最初の期限の後にだけ呼ばれる）で `onRetry` を呼び、`closesOnRetry` なら閉じる。
 * 読み込みは失敗させ、押さずに後片付けへ進む。
 */
const ownerOf = (ledger: SafetyLedger, options: { readonly closesOnRetry: boolean; readonly onRetry?: () => void }): InteractionAuditSession => {
  let closed = false;
  let calls = 0;
  let finish!: () => void;
  const closing = new Promise<void>((resolve) => { finish = resolve; });
  return {
    page: { context: () => ({}), url: () => TARGET, goto: async (): Promise<never> => { throw new Error('load failed'); } } as unknown as Page,
    ledger,
    activateInteractionFreeze: async () => undefined,
    isClosed: () => closed,
    close: () => {
      calls += 1;
      if (calls === 2) {
        options.onRetry?.();
        if (options.closesOnRetry) {
          closed = true;
          finish();
        }
      }
      return closing;
    },
  };
};

const auditWith = (session: InteractionAuditSession) => auditInteraction({
  sessionFactory: async () => session,
  targetUrl: TARGET, candidate: CANDIDATE, viewport: { width: 800, height: 600 },
  navigationTimeoutMs: 10_000, timeoutMs: 10_000, cleanupTimeoutMs: 200, deadlineAtMs: Date.now() + 60_000,
});

describe('DEF-417: an owner close that misses its deadline', () => {
  it('is not a violation when it closes later, and keeps the late close as a record', async () => {
    const ledger = new SafetyLedger();
    // 期限の前に通した要求（押す前の送信の扱い）は、期限の後の事実に数えない。
    ledger.recordPassedAuditSendRequest({ method: 'POST', url: `${TARGET}before` });
    const result = await auditWith(ownerOf(ledger, { closesOnRetry: true }));
    expect(result.safety.invariantViolationCount).toBe(0);
    expect(result.safety.ownerCleanupAnomalies?.events.map(({ code }) => code))
      .toEqual(['INTERACTION_OWNER_CLOSE_TIMED_OUT', 'INTERACTION_OWNER_CLOSED_LATE']);
    // その押下の結果は、今の閉じる処理の不調の扱いのまま。
    expect(result).toMatchObject({ status: 'BLOCKED_BY_SAFETY', reason: 'OWNER_CLOSE_SAFETY_FAILURE', lifecycle: { status: 'CLOSED', reason: 'OWNER_CLOSE_TIMED_OUT' } });
  });

  it('is not a violation when it never closes (the Context is left unused)', async () => {
    const error = await auditWith(ownerOf(new SafetyLedger(), { closesOnRetry: false })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InteractionOwnerCleanupError);
    const { safety } = error as InteractionOwnerCleanupError;
    expect(safety.invariantViolationCount).toBe(0);
    expect(safety.ownerCleanupAnomalies?.events.map(({ code }) => code)).toContain('INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED');
  });

  it('is a violation when a non-read request passed after the deadline', async () => {
    const ledger = new SafetyLedger();
    const result = await auditWith(ownerOf(ledger, {
      closesOnRetry: true,
      onRetry: () => ledger.recordPassedAuditSendRequest({ method: 'POST', url: `${TARGET}after` }),
    }));
    expect(result.safety.invariantViolations.map(({ code }) => code)).toContain('INTERACTION_OWNER_CLOSE_TIMED_OUT');
  });
});
