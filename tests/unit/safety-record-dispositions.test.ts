// DEF-418（ユーザーの判断 2026-12-03）: Safety Ledger は、コードの分け方の表（`SAFETY_RECORD_DISPOSITIONS`）で、送信が届いたおそれのある違反（Run を止める）と
// 内部の不調（記録して続ける）を分ける。分けるのは点検の Run の Ledger だけ（ログイン・書き込み・発見などのジョブは、今どおりどのコードも違反）。
import { describe, expect, it } from 'vitest';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';

const continuing = (): SafetyLedger => new SafetyLedger({ internalTroubles: 'RECORD_AND_CONTINUE' });

describe('DEF-418: the Safety Ledger sorts each code by the disposition table', () => {
  it('keeps an internal trouble with its message, outside the violations', () => {
    const ledger = continuing();
    ledger.recordInvariantViolation({ code: 'WEBSOCKET_CLOSE_FAILED', message: 'route is gone' });
    const snapshot = ledger.snapshot();
    expect(snapshot.invariantViolationCount).toBe(0);
    expect(snapshot.invariantViolations).toEqual([]);
    expect(snapshot.ownerCleanupAnomalies).toEqual({ count: 1, events: [{ code: 'WEBSOCKET_CLOSE_FAILED', message: 'route is gone' }] });
  });

  it('counts a code where a send may have reached the site, and a code the table does not know', () => {
    const ledger = continuing();
    ledger.recordInvariantViolation({ code: 'CDP_FAIL_REQUEST_FAILED', message: 'fail failed' });
    ledger.recordInvariantViolation({ code: 'A_CODE_OUTSIDE_THE_TABLE', message: 'unknown' });
    expect(ledger.invariantViolationCount).toBe(2);
    expect(ledger.snapshot().ownerCleanupAnomalies).toBeUndefined();
  });

  it('keeps every code a violation in a Ledger that did not choose to continue', () => {
    const ledger = new SafetyLedger();
    ledger.recordInvariantViolation({ code: 'WEBSOCKET_CLOSE_FAILED', message: 'route is gone' });
    expect(ledger.invariantViolationCount).toBe(1);
    expect(ledger.snapshot().ownerCleanupAnomalies).toBeUndefined();
  });
});
