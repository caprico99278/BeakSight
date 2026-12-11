// PERF-03 の S7（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: Run で 1 つの共有の覚え（FRET の押した鍵・通知の枠の digest）。
import { describe, expect, it } from 'vitest';
import { createPageId, createSha256Fingerprint } from '../../src/core/ids.js';
import type { PageWorkId } from '../../src/orchestration/page-work.js';
import type { EvidenceId, IncompleteReason } from '../../src/core/contracts.js';
import { progressWatchEndReason } from '../../src/core/progress-watch.js';
import { collectorIncompleteReason } from '../../src/core/status.js';
import { INTERACTION_REASON_CODES_BY_STATUS, type InteractionEvidence } from '../../src/core/evidence-types.js';
import {
  RunAuditMemory, holdSavedInteractions, interactionReuseKeyOf, savedInteractionReusesOf, type AuditMemoryClaims, type HeldSavedInteraction, type InteractionReuseSource,
} from '../../src/orchestration/run-audit-memory.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { PAGE_1, dom, fixtureUrl, interaction } from '../helpers/audit-run-fixture.js';

const workOf = (order: number, pass = 1): PageWorkId => Object.freeze({ pageId: createPageId(order + 1), order, pass, revisit: null });

describe('RunAuditMemory', () => {
  it('gives a key to only one work across lanes, confirmed or not', () => {
    const memory = new RunAuditMemory();
    expect(memory.claim('fret:a', workOf(0))).toBe(true);
    expect(memory.claim('fret:a', workOf(1))).toBe(false);
    expect(memory.claim('fret:a', workOf(0))).toBe(false);
    memory.confirm(workOf(0));
    expect(memory.claim('fret:a', workOf(2))).toBe(false);
  });

  it('lets a later work take the keys of a released (redone) work, but keeps confirmed ones', () => {
    const memory = new RunAuditMemory();
    memory.claim('kept', workOf(0));
    memory.confirm(workOf(0));
    memory.claim('kept-2', workOf(1));
    memory.claim('redo', workOf(1));
    memory.release(workOf(1));
    expect(memory.claim('kept', workOf(1, 2))).toBe(false);
    expect(memory.claim('redo', workOf(2))).toBe(true);
    expect(memory.claim('kept-2', workOf(1, 2))).toBe(true);
  });

  it('binds a lane view to the work the lane runs now', () => {
    const memory = new RunAuditMemory();
    let current = workOf(0);
    const lane = memory.claimsFor(() => current);
    expect(lane.claim('x')).toBe(true);
    current = workOf(1);
    expect(lane.claim('y')).toBe(true);
    memory.release(workOf(1));
    expect(memory.claim('y', workOf(2))).toBe(true);
    expect(memory.claim('x', workOf(2))).toBe(false);
  });
});

// DEF-317（設計書 `doc/design/2026-11-26-beaksight-def-317-interaction-once-per-run-design.md` 2 章）: 前の画面で結果の決まった Interaction の候補を、Run で 1 回にする。
describe('RunAuditMemory: the decided interaction results (DEF-317)', () => {
  const decidedOf = (order: number): InteractionReuseSource => Object.freeze({
    pageId: createPageId(order + 1), evidenceId: `EV-INTERACTION-00000${String(order + 1)}` as EvidenceId, payload: {} as never,
  });

  // DEF-325（設計書 5 章）: 論理の順で前の作業の記録は、まだ確定していなくても使い回す。同じ作業と後の作業の記録は使わない。
  it('shares the result of an earlier work before its confirmation, and the first work in the logical order owns it', () => {
    const memory = new RunAuditMemory();
    let current = workOf(1);
    const lane = memory.claimsFor(() => current);
    lane.recordDecidedInteraction('k', decidedOf(1));
    expect(lane.decidedInteraction('k')).toBeNull();
    current = workOf(0);
    expect(lane.decidedInteraction('k')).toBeNull();
    lane.recordDecidedInteraction('k', decidedOf(0));
    current = workOf(2);
    expect(lane.decidedInteraction('k')?.pageId).toBe(createPageId(1));
    memory.confirm(workOf(0));
    memory.confirm(workOf(1));
    expect(lane.decidedInteraction('k')?.pageId).toBe(createPageId(1));
  });

  // DEF-325（設計書 5 章）: 確定のときの照らし。使い回した記録の持ち主が外されたら（作り直し・捨てた）、使い回した作業の照らしは違う。
  it('tells at the commit whether the earlier results a work used are still the results of the Run', () => {
    const memory = new RunAuditMemory();
    let current = workOf(0);
    const lane = memory.claimsFor(() => current);
    lane.recordDecidedInteraction('k', decidedOf(0));
    current = workOf(1);
    expect(lane.decidedInteraction('k')?.pageId).toBe(createPageId(1));
    memory.release(workOf(0));
    current = workOf(0, 2);
    lane.recordDecidedInteraction('k', decidedOf(5));
    memory.confirm(workOf(0, 2));
    expect(memory.interactionReuseHolds(workOf(1))).toBe(false);
    // 作り直した試行は、確定した記録を使い、照らしは合う。
    memory.release(workOf(1));
    current = workOf(1, 2);
    expect(lane.decidedInteraction('k')?.evidenceId).toBe(decidedOf(5).evidenceId);
    expect(memory.interactionReuseHolds(workOf(1, 2))).toBe(true);
    // 外されなかった記録を使った作業は合う。
    current = workOf(2);
    lane.decidedInteraction('k');
    expect(memory.interactionReuseHolds(workOf(2))).toBe(true);
  });

  it('forgets the result of a released (redone) work', () => {
    const memory = new RunAuditMemory();
    let current = workOf(0);
    const lane = memory.claimsFor(() => current);
    lane.recordDecidedInteraction('k', decidedOf(0));
    memory.release(workOf(0));
    memory.confirm(workOf(0));
    current = workOf(1);
    expect(lane.decidedInteraction('k')).toBeNull();
    lane.recordDecidedInteraction('k', decidedOf(1));
    memory.confirm(workOf(1));
    current = workOf(2);
    expect(lane.decidedInteraction('k')?.pageId).toBe(createPageId(2));
  });

  // I-2（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 4 章）: 照らしは、使い回した記録の持ち主が確定し、外されていないか。前の
  // 作業が後から記録しても、使い回した記録が残っていれば合う。
  it('holds a reuse whose owner is confirmed even when an earlier work records the key later', () => {
    const memory = new RunAuditMemory();
    memory.recordDecidedInteraction('k', decidedOf(1), workOf(1));
    expect(memory.decidedInteraction('k', workOf(2))).toEqual(decidedOf(1));
    memory.recordDecidedInteraction('k', decidedOf(0), workOf(0));
    memory.confirm(workOf(0));
    expect(memory.interactionReuseHolds(workOf(2))).toBe(false);
    memory.confirm(workOf(1));
    expect(memory.interactionReuseHolds(workOf(2))).toBe(true);
  });

  // I-3: 覚えに残すのは、Run に残る Evidence の記録だけ。置き換える読み直しは、その画面の前の記録を外す。自分の画面の記録は使わない。
  it('keeps only the results whose evidence stays in the Run, and never those of the same page', () => {
    const memory = new RunAuditMemory();
    memory.recordDecidedInteraction('kept', decidedOf(0), workOf(0));
    memory.recordDecidedInteraction('discarded', { ...decidedOf(0), evidenceId: 'EV-INTERACTION-000009' as EvidenceId }, workOf(0));
    expect(memory.decidedInteraction('discarded', workOf(1))).not.toBeNull();
    memory.confirm(workOf(0), (evidenceId) => evidenceId === decidedOf(0).evidenceId);
    expect([memory.decidedInteraction('discarded', workOf(2)), memory.interactionReuseHolds(workOf(1))]).toEqual([null, false]);
    expect(memory.decidedInteraction('kept', workOf(2))).toEqual(decidedOf(0));
    const reread: PageWorkId = { ...workOf(3), pageId: createPageId(1) };
    expect(memory.decidedInteraction('kept', reread)).toBeNull();
    memory.forgetEarlierInteractionsOfPage(reread);
    expect(memory.decidedInteraction('kept', workOf(4))).toBeNull();
  });

  // DEF-327（同じ設計書 2.2・4 章の M-2）: 待つのは論理の順で前の、自分で確かめる（確かめる予定の）作業だけ。後に回した作業は待たせない。
  it('waits only for the earlier works that check the key, until a decided result or the end of their checks', async () => {
    const memory = new RunAuditMemory();
    const lanes = [0, 1, 2].map((order) => memory.claimsFor(() => workOf(order)));
    const settledOf = async (promise: Promise<void>): Promise<boolean> => Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 5); })]);
    const [first, second, third] = lanes as [AuditMemoryClaims, AuditMemoryClaims, AuditMemoryClaims];
    // 同じ鍵の候補が 2 つある作業の印は、2 つとも済むまで残る。
    first.reserveInteractionChecks(['k', 'k']);
    second.reserveInteractionChecks(['k']);
    expect([first, second, third].map((lane) => lane.startInteractionCheck('k', true))).toEqual([true, false, false]);
    expect(await settledOf(first.earlierInteractionChecksSettled('k'))).toBe(true);
    const waits = [second, third].map((lane) => lane.earlierInteractionChecksSettled('k'));
    first.endInteractionCheck('k');
    expect(await Promise.all(waits.map(settledOf))).toEqual([false, false]);
    first.endInteractionCheck('k');
    expect(await Promise.all(waits.map(settledOf))).toEqual([true, true]);
    // 後の作業が先に見つけて印を置いても、前の作業が見つければ、後の作業は回す（印を外す）。
    second.reserveInteractionChecks(['m']);
    first.reserveInteractionChecks(['m']);
    expect(second.startInteractionCheck('m', true)).toBe(false);
    // 決まった結果は、待つ相手の印が残っていても使う。捨てた作業の印は残らない。
    const decidedWait = third.earlierInteractionChecksSettled('m');
    memory.recordDecidedInteraction('m', decidedOf(0), workOf(0));
    expect(await settledOf(decidedWait)).toBe(true);
    first.reserveInteractionChecks(['n']);
    const released = third.earlierInteractionChecksSettled('n');
    memory.release(workOf(0));
    expect(await settledOf(released)).toBe(true);
  });

  // DEF-328（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.3）: 再開の後は、保存済みの確定した画面の記録から作り直す。
  it('rebuilds the reusable results from the saved pages, and only those the saved record alone can judge', () => {
    const snapshot = new SafetyLedger().snapshot();
    const decided = interaction(1, PAGE_1, 'VERIFIED', null);
    const payloadOf = (overrides: Partial<InteractionEvidence>): InteractionEvidence => ({ ...decided.payload, frozenReadRequests: 0, ...overrides });
    const reusesOf = (overrides: Partial<InteractionEvidence>, violations = 0, reasons: readonly IncompleteReason[] = []) => savedInteractionReusesOf({
      result: {
        pageId: PAGE_1, pageUrl: fixtureUrl('/p.html'), evidence: [dom(2, PAGE_1, 'desktop', 'x'), { ...decided, payload: payloadOf(overrides) }],
        viewports: { desktop: { incompleteReasons: reasons }, mobile: { incompleteReasons: [] } },
      },
      safetyLedgerSnapshots: [snapshot, { ...snapshot, invariantViolationCount: violations }],
    });
    const trail = [{ candidateId: 'menu', ordinal: 1 }];
    const opened = { stateId: 's' as never, structureKey: 'k', duplicateFindingCount: 0 };
    const usable: readonly Partial<InteractionEvidence>[] = [
      {}, { pressTrail: trail }, { postInteractionUrl: fixtureUrl('/p.html') }, { openedState: { ...opened, status: 'AUDITED' } },
      { status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE' }, { identityOccurrence: { position: 2, count: 2 } },
      { controlledContentDigest: createSha256Fingerprint('A') },
    ];
    for (const overrides of usable) {
      expect(reusesOf(overrides), JSON.stringify(overrides)).toEqual([{
        key: interactionReuseKeyOf('desktop', { ...decided.payload, ...overrides }, overrides.pressTrail ?? []),
        source: { pageId: PAGE_1, evidenceId: decided.evidenceId, payload: payloadOf(overrides) },
      }]);
    }
    const unusable: readonly Partial<InteractionEvidence>[] = [
      { status: 'NOT_VERIFIABLE', reason: 'CLICK_TIMED_OUT' }, { status: 'BLOCKED_BY_SAFETY', reason: INTERACTION_REASON_CODES_BY_STATUS.BLOCKED_BY_SAFETY[0] },
      { lifecycle: { status: 'CLOSED', reason: 'OWNER_CLOSE_FAILED', reasonDetail: null } }, { postInteractionUrl: fixtureUrl('/moved.html') },
      { openedState: { ...opened, status: 'PARTIAL' } }, { reusedFrom: { pageId: PAGE_1, evidenceId: decided.evidenceId } },
      // DEF-335 の I-1: 開く中身が分からない候補（押した並びの中も）の結果は、別の画面で使い回さない。
      { controlledContentDigest: null }, { pressTrail: [{ candidateId: 'menu', ordinal: 1, controlledContentDigest: null }] },
      // 隔離した session を開いた印のない記録（押さずに決めた・前の版）は、保存だけでは判定できない。
      { frozenReadRequests: undefined as never },
    ];
    for (const overrides of unusable) {
      expect(reusesOf(overrides), JSON.stringify(overrides)).toEqual([]);
    }
    expect(reusesOf({}, 1)).toEqual([]);
    // REV-374 2 回目の M-5: 開いた状態を監査できなかった画面の、開いた状態のない VERIFIED は使い回さない（監査した物・ほかの段の理由では変わらない）。
    const missed = [progressWatchEndReason('opened-state', 'STAGE_UNRESPONSIVE')];
    expect(reusesOf({}, 0, missed)).toEqual([]);
    expect(reusesOf({}, 0, [collectorIncompleteReason('opened-state', 'PAGE_CRASHED')])).toEqual([]);
    expect(reusesOf({ openedState: { ...opened, status: 'AUDITED' } }, 0, missed)).toHaveLength(1);
    expect(reusesOf({}, 0, [progressWatchEndReason('layout', 'STAGE_UNRESPONSIVE')])).toHaveLength(1);
  });

  it('gives the results of the saved pages to every work as confirmed ones, except those of the pages read again', () => {
    const memory = new RunAuditMemory();
    const other: InteractionReuseSource = { ...decidedOf(1), payload: { candidateId: 'x' } as never };
    // M-6: 鍵ごとに 1 つだけ持つ（終わった順で最初の画面。読み直しうる画面の記録は、後の画面の記録に替える）。
    const held = new Map<string, HeldSavedInteraction>();
    const rereadable = (url: string): boolean => url.endsWith('/again');
    holdSavedInteractions(held, 'https://site.test/again', [{ key: 'again', source: decidedOf(3) }, { key: 'k', source: decidedOf(3) }], rereadable);
    holdSavedInteractions(held, 'https://site.test/a', [{ key: 'k', source: decidedOf(0) }], rereadable);
    // DEF-330: 「見た」構造の証拠が残っていない記録は使わない。
    const seenOf = (structureKey: string): InteractionReuseSource => ({ ...other, payload: { candidateId: 'x', openedState: { status: 'SAME_STRUCTURE_SEEN', structureKey } } as never });
    holdSavedInteractions(held, 'https://site.test/b', [{ key: 'k', source: other }, { key: 'seen', source: seenOf('lost') }, { key: 'seen-kept', source: seenOf('kept') }], rereadable);
    expect([...held.keys()]).toEqual(['again', 'k', 'seen', 'seen-kept']);
    memory.adoptSavedInteractions(held, new Set(['https://site.test/again']), (structureKey) => structureKey === 'kept');
    const work: PageWorkId = { ...workOf(0), pageId: createPageId(9) };
    expect(memory.decidedInteraction('k', work)).toEqual(decidedOf(0));
    expect(memory.decidedInteraction('again', work)).toBeNull();
    expect([memory.decidedInteraction('seen', work), memory.decidedInteraction('seen-kept', work)]).toEqual([null, seenOf('kept')]);
    memory.release(work);
    expect(memory.decidedInteraction('k', work)).toEqual(decidedOf(0));
    expect(memory.interactionReuseHolds(work)).toBe(true);
  });

  it('keys a candidate by the viewport and, inside an opened state, by the presses to it', () => {
    const trail = [{ candidateId: 'menu', ordinal: 0 }];
    const c = { candidateId: 'c' };
    expect(interactionReuseKeyOf('desktop', c, [])).toBe(interactionReuseKeyOf('desktop', { ...c }, []));
    // DEF-335: 同じ ID の候補は、順番と数も鍵に入る（押した並びの中も同じ）。
    const occurrences = [{ position: 1, count: 2 }, { position: 2, count: 2 }, { position: 2, count: 3 }];
    expect(new Set([
      interactionReuseKeyOf('desktop', c, []),
      interactionReuseKeyOf('mobile', c, []),
      interactionReuseKeyOf('desktop', c, trail),
      interactionReuseKeyOf('desktop', c, [{ candidateId: 'menu', ordinal: 1 }]),
      ...occurrences.map((identityOccurrence) => interactionReuseKeyOf('desktop', { ...c, identityOccurrence }, [])),
      ...occurrences.map((identityOccurrence) => interactionReuseKeyOf('desktop', c, [{ candidateId: 'menu', ordinal: 0, identityOccurrence }])),
      // I-1: 開く中身の digest も鍵に入る。
      ...['A', 'B'].map((controlledContentDigest) => interactionReuseKeyOf('desktop', { ...c, controlledContentDigest }, [])),
      ...['A', 'B'].map((controlledContentDigest) => interactionReuseKeyOf('desktop', c, [{ candidateId: 'menu', ordinal: 0, controlledContentDigest }])),
    ]).size).toBe(14);
  });
});
