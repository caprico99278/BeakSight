// DEF-393: 点検の押下 1 件（`AUDIT_PRESS`）の段ごとの時間。ブラウザを使わず、偽の時計で測る。
// - 部品（`auditInteraction`）: 段の境目を、起きた順に口へ知らせる。口の有無で結果は変わらない。
// - 段（Page Auditor）: 開いた状態の監査の内訳まで入れた `phases` の和が、その行の ms と同じ。切なら口を渡さない。
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageId } from '../../src/core/contracts.js';
import { AuditPressPhaseClock, type DebugTimingEntry, type DebugTimingLog, type NoteAuditPressPhase } from '../../src/core/debug-timing.js';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { auditInteraction, type InteractionAuditSession } from '../../src/interaction/isolated-auditor.js';
import { LoadWaitRequests } from '../../src/interaction/load-wait-requests.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import type { AuditInteractionOutcome, AuditView } from '../../src/orchestration/page-audit/audit-ports.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { dom } from '../helpers/audit-run-fixture.js';
import { EMPTY_STRESS_LAYOUT, FAKE_PAGE, createFakeAuditLoadPorts, fakeAuditorDependencies, fakeTabPageOf, verifiedInteraction } from '../helpers/fake-audit-load-ports.js';
import { fakePlaywrightRequest } from '../helpers/fake-playwright-request.js';
import { clockOf } from '../helpers/fake-clock.js';

/** 偽の時計と、偽の部品の答え（部品ごとに、時計を決めた ms だけ進める）。 */
const fake = vi.hoisted(() => ({
  nowMs: 0,
  pass(ms: number): void { this.nowMs += ms; },
  candidates: [] as unknown[],
  reference: null as unknown,
  pressed: false,
}));
vi.mock('../../src/interaction/discover-candidates.js', async (importActual) => ({
  ...await importActual<object>(),
  discoverInteractionCandidates: async () => {
    fake.pass(1);
    return { candidates: fake.candidates, completeness: 'COMPLETE', domWorkUsed: 0 };
  },
  resolveInteractionCandidateHandle: async () => ({ status: 'FOUND', reference: fake.reference, domWorkUsed: 0 }),
  inspectInteractionCandidateHandle: async () => {
    fake.pass(1);
    return {
      status: 'CONNECTED', candidate: { ...fake.candidates[0] as object, ...(fake.pressed ? { ariaExpanded: 'true' } : {}) }, attributes: {}, detailsOpen: null, domWorkUsed: 0,
    };
  },
  readInteractionCandidateElements: async () => null,
}));
vi.mock('../../src/interaction/notification-overlay.js', async (importActual) => ({ ...await importActual<object>(), readOpenModalDialogKeys: async () => null }));
vi.mock('../../src/evidence/opened-changes.js', async (importActual) => ({ ...await importActual<object>(), readShownElements: async () => null }));
vi.mock('../../src/interaction/submission-probe.js', async (importActual) => ({
  ...await importActual<object>(),
  reachTargetOf: async () => {
    fake.pass(2);
    return null;
  },
  submitterHitOf: async () => null,
}));
vi.mock('../../src/browser/page-settling.js', async (importActual) => ({
  ...await importActual<object>(),
  waitForPageSettled: async () => {
    fake.pass(500);
    return { status: 'SETTLED' };
  },
}));

const CANDIDATE: InteractionCandidate = {
  candidateId: `interaction-candidate:sha256:${'a'.repeat(64)}`, textFingerprint: `sha256:${'0'.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: 'a', ariaExpanded: 'false', ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
};
const sumOf = (phases: object): number => Object.values(phases).reduce((sum: number, ms: number) => sum + ms, 0);

afterEach(() => {
  fake.nowMs = 0;
  fake.pressed = false;
});

describe('DEF-393: the phases of one press', () => {
  const pressOf = async (notePhase: NoteAuditPressPhase | undefined, trail: number, loadWait?: LoadWaitRequests) => {
    fake.candidates = [CANDIDATE];
    fake.pressed = false;
    fake.reference = {
      backendNodeId: 1,
      handle: {
        scrollIntoViewIfNeeded: async () => fake.pass(5),
        hover: async () => fake.pass(5),
        click: async () => {
          fake.pass(40);
          fake.pressed = trail === 0;
        },
        dispose: async () => undefined,
        evaluate: async () => undefined,
      },
    };
    let closed = false;
    // 読み込みの中の事象（転送の応答・文書の応答・load）。DEF-398 の追加: 文書の応答までと、load までに分ける。DEF-409: 要求の始め・終わりと load の事象。
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const emit = (name: string, event: unknown = undefined): void => { for (const listener of listeners.get(name) ?? []) listener(event); };
    const mainFrame = {};
    const requestOf = (url: string, resourceType: string, bytes: number) => fakePlaywrightRequest(
      { url, resourceType, navigation: resourceType === 'document', frame: mainFrame },
      { sizes: async () => ({ responseBodySize: bytes }) },
    );
    const document = requestOf('http://127.0.0.1:1/', 'document', 300);
    const responseOf = (status: number) => ({ status: () => status, request: () => document });
    const page = {
      on: (name: string, listener: (event: unknown) => void) => { listeners.set(name, (listeners.get(name) ?? new Set()).add(listener)); },
      off: (name: string, listener: (event: unknown) => void) => { listeners.get(name)?.delete(listener); },
      mainFrame: () => mainFrame,
      isClosed: () => closed, url: () => 'http://127.0.0.1:1/', context: () => ({}),
      evaluate: async () => {
        fake.pass(7);
        return true;
      },
      goto: async () => {
        emit('request', document);
        fake.pass(50);
        emit('response', responseOf(302));
        fake.pass(70);
        emit('response', responseOf(200));
        const video = requestOf('http://127.0.0.1:1/v.mp4', 'media', 4_000);
        const feed = requestOf('http://127.0.0.1:2/feed', 'fetch', 0);
        emit('request', video);
        emit('request', feed);
        fake.pass(20);
        emit('requestfinished', document);
        fake.pass(160);
        emit('requestfinished', video);
        emit('load');
        return null;
      },
    } as unknown as Page;
    const session: InteractionAuditSession = {
      page, ledger: new SafetyLedger(), isClosed: () => closed,
      activateInteractionFreeze: async () => fake.pass(20),
      close: async () => {
        fake.pass(30);
        closed = true;
      },
    };
    return auditInteraction({
      sessionFactory: async () => {
        fake.pass(100);
        return session;
      },
      targetUrl: 'http://127.0.0.1:1/', candidate: CANDIDATE,
      viewport: { width: 800, height: 600 }, navigationTimeoutMs: 10_000, timeoutMs: 10_000, deadlineAtMs: Date.now() + 60_000,
      afterVerified: async () => {
        notePhase?.('OPENED_DOM');
        fake.pass(60);
      },
      ...(notePhase === undefined ? {} : { notePhase }),
      ...(loadWait === undefined ? {} : { loadWait }),
      ...(trail === 0 ? {} : {
        pressTrail: Array.from({ length: trail }, () => ({ candidateId: CANDIDATE.candidateId, ordinal: 0 })),
        verifyTrail: async () => {
          fake.pass(9);
          return true;
        },
      }),
    });
  };

  it('charges every moment of a check to one phase, in the order of the work', async () => {
    const clock = new AuditPressPhaseClock(() => fake.nowMs);
    const result = await pressOf(clock.enter, 0);
    expect(result).toMatchObject({ status: 'VERIFIED' });
    const phases = clock.totals();
    expect(Object.keys(phases)).toEqual([
      'OTHER', 'CONTEXT', 'LOAD', 'LOAD_EVENT', 'RENDER', 'DISCOVER', 'PREPARE', 'FREEZE', 'PRESS', 'SETTLE', 'OBSERVE', 'OPENED_DOM', 'CLEANUP',
    ]);
    // LOAD は文書の応答まで（転送の応答は数えない）、LOAD_EVENT は load の事象まで、RENDER は初めの描画の待ち。
    expect(phases).toEqual({
      OTHER: 0, CONTEXT: 100, LOAD: 120, LOAD_EVENT: 180, RENDER: 7, DISCOVER: 1, PREPARE: 28, FREEZE: 20, PRESS: 42, SETTLE: 500, OBSERVE: 1, OPENED_DOM: 60, CLEANUP: 30,
    });
    expect(sumOf(phases)).toBe(fake.nowMs);
  });

  it('adds up the replayed presses of a trail by phase', async () => {
    const clock = new AuditPressPhaseClock(() => fake.nowMs);
    await pressOf(clock.enter, 2);
    expect(clock.totals()).toMatchObject({ FREEZE: 20, REPLAY_DISCOVER: 2, REPLAY_PREPARE: 4, REPLAY_PRESS: 80, REPLAY_SETTLE: 1_000, REPLAY_OBSERVE: 0, REPLAY_VERIFY: 9 });
    expect(sumOf(clock.totals())).toBe(fake.nowMs);
  });

  it.each([0, 1])('has the same result without the phases (trail of %i)', async (trail) => {
    const measured = await pressOf(new AuditPressPhaseClock(() => fake.nowMs).enter, trail, new LoadWaitRequests(() => fake.nowMs, () => true));
    expect(await pressOf(undefined, trail)).toEqual(measured);
  });

  // DEF-409: 文書の応答から load の事象までに終わった要求と、load の直前まで終わっていなかった要求を数える（Origin は同じか許可の外かだけ）。
  it('counts the requests the wait for the load event waited for', async () => {
    const loadWait = new LoadWaitRequests(() => fake.nowMs, (url) => url.startsWith('http://127.0.0.1:1/'));
    await pressOf(new AuditPressPhaseClock(() => fake.nowMs).enter, 0, loadWait);
    expect(loadWait.totals()).toEqual({
      'SAME:DOCUMENT': 1, 'SAME:DOCUMENT:bytes': 300, 'SAME:MEDIA': 1, 'SAME:MEDIA:bytes': 4_000, 'pending:OUTSIDE:FETCH_XHR': 1,
      'last:SAME:MEDIA': 180, lastTook: 180,
    });
  });
});

describe('DEF-393: the row of a press in the audit', () => {
  const NESTED: InteractionCandidate = { ...CANDIDATE, candidateId: 'n', accessibleName: 'n' };
  const passing = (ms: number, value: unknown = undefined) => async (): Promise<never> => {
    fake.pass(ms);
    return value as never;
  };
  const openedView = (): AuditView => createFakeAuditLoadPorts({
    candidates: () => [NESTED],
    view: () => ({
      collectDomEvidence: passing(1, dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload),
      collectLayoutEvidence: passing(2, { status: 'COMPLETE', layout: null }),
      collectAccessibilityEvidence: passing(4, { status: 'COMPLETE', violations: [] }),
      captureViewportScreenshot: passing(8, { captureType: 'VIEWPORT' }),
      revealAndCapture: passing(16),
      collectFocusChecks: passing(64, { items: [] }),
      readCoveredCandidates: passing(128, []),
    }),
  }).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });

  const auditOf = async (on: boolean): Promise<{ readonly presses: readonly string[]; readonly given: readonly boolean[]; readonly rows: readonly DebugTimingEntry[] }> => {
    const rows: DebugTimingEntry[] = [];
    const presses: string[] = [];
    const given: boolean[] = [];
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, record: () => undefined,
      measure: async (point, scope, work) => {
        const startedAt = fake.nowMs;
        try {
          return await work();
        } finally {
          rows.push({ ...scope(), point, ms: fake.nowMs - startedAt });
        }
      },
    };
    const ports = createFakeAuditLoadPorts({
      candidates: (name) => (name === 'desktop' ? [CANDIDATE] : []),
      interaction: async (input): Promise<AuditInteractionOutcome> => {
        const nested = input.pressTrail !== undefined;
        presses.push(nested ? 'a>n' : 'a');
        given.push('notePhase' in input, 'loadWait' in input);
        input.notePhase?.('LOAD');
        // DEF-409: 文書の応答の後に、同じ Origin の画像と許可の外の script が終わる。
        input.loadWait?.documentResponded();
        const image = { url: () => FAKE_PAGE.url, resourceType: () => 'image' };
        const script = { url: () => 'https://outside.invalid/a.js', resourceType: () => 'script' };
        input.loadWait?.started(image);
        input.loadWait?.started(script);
        fake.pass(100);
        input.loadWait?.ended(image, false);
        fake.pass(200);
        input.loadWait?.ended(script, false);
        input.loadWait?.loaded();
        if (nested) {
          return { kind: 'AUDITED', result: { ...verifiedInteraction('n'), status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE', notVerifiableKind: 'OBSERVED_NO_CHANGE' } as never };
        }
        await input.afterVerified?.(openedView(), { loadedControls: new Set(), after: null, changes: { pressed: '#a', selectors: ['#b'], complete: true } as never });
        input.notePhase?.('CLEANUP');
        fake.pass(30);
        return { kind: 'AUDITED', result: verifiedInteraction('a') };
      },
    });
    await new PageAuditor(fakeAuditorDependencies(ports, { clock: clockOf(() => new Date(0), () => fake.nowMs), ...(on ? { debugTiming } : {}) }, {
      audit: { screenshots: true, accessibility: true, performance: false, interactions: true }, viewports: { stressWidths: [] },
    })).audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, 'PAGE-000001' as PageId);
    return { presses, given, rows: rows.filter(({ point }) => point === 'AUDIT_PRESS') };
  };

  it('has the phases of the opened state audit, which add up to the time of the row', async () => {
    const { rows } = await auditOf(true);
    expect(rows).toHaveLength(2);
    for (const { ms, phases } of rows) {
      expect(sumOf(phases ?? {})).toBe(ms);
    }
    const [opened, nested] = rows;
    // REV-390 の I-1: 覆いは、押した直後（DOM の読みの後）と監査の最後の 2 回読む（どちらも覆いの段）。
    expect(Object.keys(opened?.phases ?? {})).toEqual([
      'OTHER', 'LOAD', 'OPENED_DOM', 'OPENED_COVERED', 'OPENED_LAYOUT', 'OPENED_AXE', 'OPENED_IMAGE', 'OPENED_REVEAL', 'OPENED_RECHECK', 'OPENED_FOCUS', 'CLEANUP',
    ]);
    expect(opened?.phases).toMatchObject({
      OTHER: 0, LOAD: 300, OPENED_DOM: 1, OPENED_LAYOUT: 2, OPENED_AXE: 4, OPENED_IMAGE: 8, OPENED_REVEAL: 16, OPENED_FOCUS: 64, OPENED_COVERED: 256, CLEANUP: 30,
    });
    expect(nested?.phases).toEqual({ OTHER: 0, LOAD: 300 });
    // DEF-409: 読み込みの完了の待ちの要求の数え（種類と Origin の別だけ）。
    expect(opened?.loadWait).toEqual({ 'SAME:IMAGE': 1, 'OUTSIDE:SCRIPT': 1, 'last:OUTSIDE:SCRIPT': 300, lastTook: 300 });
  });

  it('gives no port of the phases, and presses the same, when the timing is off', async () => {
    const off = await auditOf(false);
    const on = await auditOf(true);
    expect(off.presses).toEqual(on.presses);
    expect(off.given).toEqual([false, false, false, false]);
    expect(on.given).toEqual([true, true, true, true]);
  });
});

// DEF-398 の追加: 幅の走査の 1 つの幅（`AUDIT_STRESS_WIDTH`）の段ごとの時間。和が、その行の ms と同じ。記録の切で、口の呼び出しは変わらない。
describe('DEF-398: the phases of one stress width', () => {
  const auditOf = async (on: boolean) => {
    const rows: DebugTimingEntry[] = [];
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, record: () => undefined,
      measure: async (point, scope, work) => {
        const startedAt = fake.nowMs;
        try {
          return await work();
        } finally {
          rows.push({ ...scope(), point, ms: fake.nowMs - startedAt });
        }
      },
    };
    const passing = <T>(ms: number, value: T) => async (): Promise<T> => {
      fake.pass(ms);
      return value;
    };
    const ports = createFakeAuditLoadPorts({
      stressLoad: () => {
        fake.pass(21);
        return { navigationOutcome: 'OK', httpStatus: 200, failureDetail: null };
      },
      stressLayout: () => {
        fake.pass(13);
        return EMPTY_STRESS_LAYOUT;
      },
      view: (name) => (!name.startsWith('stress') ? {} : {
        dismissNotificationFrames: passing(5, { readStatus: 'READ', frames: [], pressCount: 0, navigated: false, truncated: false } as never),
        captureViewportScreenshot: passing(8, { captureType: 'VIEWPORT' } as never),
      }),
    });
    await new PageAuditor(fakeAuditorDependencies(ports, { clock: clockOf(() => new Date(0), () => fake.nowMs), ...(on ? { debugTiming } : {}) }, {
      audit: { screenshots: true, accessibility: true, performance: false, interactions: false }, viewports: { stressWidths: [1024] },
    })).audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, 'PAGE-000001' as PageId);
    return { calls: ports.calls, rows: rows.filter(({ point }) => point === 'AUDIT_STRESS_WIDTH') };
  };

  it('charges every moment of a width to one phase', async () => {
    const { rows } = await auditOf(true);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(Object.keys(row?.phases ?? {})).toEqual(['OTHER', 'PACING', 'LOAD', 'SETTLE', 'NOTIFICATION', 'LAYOUT', 'IMAGE', 'REVEAL', 'FOCUS']);
    expect(row?.phases).toMatchObject({ LOAD: 21, NOTIFICATION: 5, LAYOUT: 13, IMAGE: 8 });
    expect(sumOf(row?.phases ?? {})).toBe(row?.ms);
    expect((await auditOf(false)).calls).toEqual((await auditOf(true)).calls);
  });
});

// DEF-398: 覆われて終えた押下の行に、覆った要素の種類と画面いっぱいかを書く（読めたときだけ）。DEF-408 から、記録が切でも読む口は渡す。
describe('DEF-398: the cover of a covered press', () => {
  const auditOf = async (on: boolean, cover: { readonly position: 'FIXED' | 'STICKY' | 'OTHER'; readonly fullScreen: boolean } | null) => {
    const rows: DebugTimingEntry[] = [];
    const given: boolean[] = [];
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, record: () => undefined,
      measure: async (point, scope, work) => {
        try {
          return await work();
        } finally {
          rows.push({ ...scope(), point, ms: 0 });
        }
      },
    };
    const ports = createFakeAuditLoadPorts({
      candidates: (name) => (name === 'desktop' ? [CANDIDATE] : []),
      interaction: async (input): Promise<AuditInteractionOutcome> => {
        given.push('noteCover' in input);
        if (cover !== null) input.noteCover?.({ ...cover, role: 'NONE', front: 'OTHER' });
        return { kind: 'AUDITED', result: { ...verifiedInteraction('a'), status: 'NOT_VERIFIABLE', reason: 'TARGET_COVERED_BY_OTHER', notVerifiableKind: 'OBSERVED_NO_CHANGE' } as never };
      },
    });
    await new PageAuditor(fakeAuditorDependencies(ports, { clock: clockOf(() => new Date(0), () => fake.nowMs), ...(on ? { debugTiming } : {}) }, {
      audit: { screenshots: false, accessibility: false, performance: false, interactions: true }, viewports: { stressWidths: [] },
    })).audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, 'PAGE-000001' as PageId);
    return { given, labels: rows.filter(({ point }) => point === 'AUDIT_PRESS').map(({ labels }) => [labels?.['cover'], labels?.['coverFull']]) };
  };

  it('writes the kind of the cover and whether it fills the screen, only when it was read', async () => {
    expect((await auditOf(true, { position: 'FIXED', fullScreen: true })).labels).toEqual([['FIXED', 'FULL']]);
    expect((await auditOf(true, { position: 'STICKY', fullScreen: false })).labels).toEqual([['STICKY', 'PART']]);
    expect((await auditOf(true, null)).labels).toEqual([[undefined, undefined]]);
    // DEF-408: 覆いの印は後の開いた状態の判定に使うので、記録が切でも読む口を渡す（行は書かない）。
    expect((await auditOf(false, null)).given).toEqual([true]);
  });
});
