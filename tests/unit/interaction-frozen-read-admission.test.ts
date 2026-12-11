import type { BrowserContext } from 'playwright';
import { describe, expect, it } from 'vitest';
import { guardFrozenReadOptionOf } from '../../src/browser/context-factory.js';
import { interactionFreezeEventRecorded } from '../../src/interaction/isolated-auditor.js';
import { admitsFrozenReads, installPassiveRequestGuard } from '../../src/safety/passive-request-guard.js';
import { SafetyLedger, type SafetyLedgerSnapshot } from '../../src/safety/safety-ledger.js';
import { SubmissionObservation } from '../../src/safety/submission-observation.js';

const createSubmissionObservation = (): SubmissionObservation =>
  new SubmissionObservation({ approvedApiOrigins: [], approvedTestOrigins: [], allowedOrigins: ['https://example.test'] });

/**
 * L10 の後の安全の側の設計の変更（設計者の判断）: Isolated Interaction Context でも、凍結の段で、凍結の読み取りの判定（`isFrozenReadAdmissible`）に当たる
 * 読み取り（GET・HEAD。main frame の移動でない。許可 Origin。資格情報・危険な語なし）を、監査の段と同じ判定にかけて通す。書き込み・削除・資格情報・
 * main frame の移動は、今どおり凍結で止める（判定の部品は変えない）。押した後に fetch でデータが届いて開く部品を、確かめられるようにする。
 */
describe('frozen reads in the Isolated Interaction Context', () => {
  it('admits frozen reads for the Interaction Context guard and the observing PRIMARY guard only', () => {
    expect(admitsFrozenReads({ admitFrozenReads: true })).toBe(true);
    expect(admitsFrozenReads({ submissionObservation: createSubmissionObservation() })).toBe(true);
    expect(admitsFrozenReads({})).toBe(false);
  });

  it('asks the guard of the Interaction Context, and no other context, to admit frozen reads', () => {
    expect(guardFrozenReadOptionOf('INTERACTION')).toEqual({ admitFrozenReads: true });
    expect(guardFrozenReadOptionOf('PASSIVE')).toEqual({});
  });

  it('does not combine the frozen read admission with the login stage or the write stage', async () => {
    const context = {} as BrowserContext;
    await expect(installPassiveRequestGuard(context, new SafetyLedger(), new Set(['https://example.test']), {
      admitFrozenReads: true,
      loginStage: { loginPostEndpoints: [], remainingPosts: 1 },
    } as never)).rejects.toThrow(/frozen read admission/u);
  });

  // DEF-318（設計書 2 章の 3）: 凍結で止めた要求（読み取りも、読み取りでない要求も）と WebSocket は、結果を止めの印にしない（観察できた変化で判定する。止めと記録は
  // 今のまま）。印に残すのは、押下の効き目そのものを止めたもの（main frame の移動など）だけ。
  it('does not let a frozen request or a frozen WebSocket decide the result, and keeps a stopped main frame move decisive', () => {
    const snapshotOf = (record: (ledger: SafetyLedger) => void): SafetyLedgerSnapshot => {
      const ledger = new SafetyLedger();
      record(ledger);
      return ledger.snapshot();
    };
    for (const method of ['GET', 'HEAD', 'POST', 'DELETE', 'OPTIONS']) {
      expect(interactionFreezeEventRecorded(snapshotOf((ledger) => ledger.recordBlockedInteractionRequest({
        method, url: 'https://api.example.test/rest/items', reason: 'INTERACTION_FROZEN',
      })))).toBe(false);
    }
    expect(interactionFreezeEventRecorded(snapshotOf((ledger) => ledger.recordBlockedInteractionWebSocket({
      url: 'wss://api.example.test/realtime', reason: 'INTERACTION_FROZEN',
    })))).toBe(false);
    expect(interactionFreezeEventRecorded(snapshotOf((ledger) => ledger.recordBlockedInteractionNavigation({
      method: 'GET', url: 'https://app.example.test/next', reason: 'INTERACTION_FROZEN',
    })))).toBe(true);
  });
});
