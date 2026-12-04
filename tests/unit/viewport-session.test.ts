/**
 * Q37e: ビューポートの Passive の資源の閉じ方（`ViewportSession.close`）。閉じる順（collector → crash の見張り → 経路の記録 → 見せたままの待ち → 点検の範囲の
 * 見張り → Context）は、BeakSight がページを離れる移動を記録しない・同時に 2 つの Context を生かさないための決まり（設計書 4.5.2 の 6・DEF-138・DEF-236・
 * REV-SD の I-1）。
 */
import { describe, expect, it } from 'vitest';
import type { AuditView } from '../../src/orchestration/page-audit/audit-ports.js';
import { ViewportSession } from '../../src/orchestration/page-audit/viewport-session.js';
import type { NetworkCollectorHandle } from '../../src/evidence/network-collector.js';
import type { CollectorHandle } from '../../src/evidence/collector-handle.js';
import type { AuditScopeWatch } from '../../src/safety/audit-scope-watch.js';
import type { EvidencePayloadByType } from '../../src/core/contracts.js';
import type { PassiveSessionCloseFailure } from '../../src/orchestration/passive-session-close.js';

const failure: PassiveSessionCloseFailure = Object.freeze({ step: 'context', error: new Error('close failed') });

function openedSession(calls: string[]): ViewportSession {
  const session = new ViewportSession();
  session.opened({} as AuditView, async () => {
    calls.push('close-context');
    return [failure];
  });
  session.watchScope({ outsideUrl: () => { calls.push('scope-url'); return null; }, dispose: () => calls.push('scope-dispose') } as unknown as AuditScopeWatch);
  session.watchCrash(() => calls.push('crash-watch'));
  session.attachNetwork({ detach: () => calls.push('network') } as unknown as NetworkCollectorHandle);
  session.attachConsole({ detach: () => calls.push('console') } as unknown as CollectorHandle<EvidencePayloadByType['console']>);
  return session;
}

describe('ViewportSession.close', () => {
  it('detaches collectors and watches, waits with the page shown, then closes the context and returns its close failures', async () => {
    const calls: string[] = [];
    const failures = await openedSession(calls).close({
      disposeRoutes: () => calls.push('routes'),
      waitWithPageShown: async () => { calls.push('wait'); },
    });
    expect(calls).toEqual(['network', 'console', 'crash-watch', 'routes', 'wait', 'scope-url', 'scope-dispose', 'close-context']);
    expect(failures).toEqual([failure]);
  });

  it('does not wait with the page shown when the context did not open, and still closes it', async () => {
    const calls: string[] = [];
    const session = new ViewportSession();
    session.openFailed(async () => {
      calls.push('close-context');
      return [];
    });
    await session.close({ disposeRoutes: () => calls.push('routes'), waitWithPageShown: async () => { calls.push('wait'); } });
    expect(calls).toEqual(['routes', 'close-context']);
  });
});
