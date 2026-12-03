// DEF-379（設計書 `doc/design/2026-12-01-beaksight-def-379-trail-verification-design.md`）: 押し直しの照合を、押した並びの結果で見る。ブラウザを使わない。
// - 部品: 押した後の事実・画面の場所・開いた窓を、1 つずつ破る。
// - 点検（`auditInteraction`）: 対象の文書の順番・ほかの候補が違っても再現し、違えば押さずに、何番目の何が違ったかを残す。前の版の記録では今までの照合。
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InteractionAuditResult, InteractionAuditSession } from '../../src/interaction/isolated-auditor.js';
import { auditInteraction } from '../../src/interaction/isolated-auditor.js';
import {
  openedRegionShapesOf, openWindowShapeOf, pressChangeReproduced, pressLocationOf, regionKeyOf, replayedPressDifference, type TrailPressFacts,
} from '../../src/interaction/trail-replay.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';

/** 偽の画面: 今の候補と、見えている窓、小窓の中の候補の番号。`press` は、候補の押下で画面を替える。 */
const screen = vi.hoisted(() => ({
  candidates: [] as unknown[],
  windows: [] as string[] | null,
  inside: null as number[] | null,
  /** 候補の文書の順番から、囲む区画の形（なければ区画がない）。`null` は読めない。 */
  regions: ((ordinal: number) => 'R') as ((ordinal: number) => string | undefined) | null,
  url: 'http://127.0.0.1:1/',
  connected: true,
  press: (_id: string): void => undefined,
  pressed: [] as string[],
}));
vi.mock('../../src/interaction/discover-candidates.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/discover-candidates.js')>();
  const at = (ordinal: number) => screen.candidates[ordinal] as InteractionCandidate;
  return {
    ...actual,
    discoverInteractionCandidates: async () => ({ candidates: screen.candidates, completeness: 'COMPLETE', domWorkUsed: 0 }),
    resolveInteractionCandidateHandle: async (_page: unknown, ordinal: number) => {
      const { candidateId } = at(ordinal);
      return {
        status: 'FOUND',
        reference: {
          backendNodeId: candidateId,
          handle: {
            click: async () => {
              screen.pressed.push(candidateId);
              screen.press(candidateId);
            },
            evaluate: async () => undefined, hover: async () => undefined, dispose: async () => undefined, scrollIntoViewIfNeeded: async () => undefined,
          },
        },
      };
    },
    inspectInteractionCandidateHandle: async (reference: { backendNodeId: unknown }) => {
      const found = (screen.candidates as InteractionCandidate[]).find(({ candidateId }) => candidateId === reference.backendNodeId);
      return found === undefined || !screen.connected
        ? { status: 'DISCONNECTED', domWorkUsed: 0 }
        : { status: 'CONNECTED', candidate: found, attributes: { status: 'UNRECORDED' }, detailsOpen: null, domWorkUsed: 0 };
    },
  };
});
vi.mock('../../src/interaction/notification-overlay.js', async (importActual) => ({
  ...await importActual<object>(),
  readOpenWindowShapes: async () => screen.windows,
  readModalCandidateOrdinals: async () => screen.inside,
  readOpenedRegionShapes: async (_page: unknown, _selector: string, candidates: readonly InteractionCandidate[]) => {
    const { regions } = screen;
    return regions === null ? null : new Map(candidates.flatMap((candidate): [string, string][] => {
      const shape = regions(candidate.ordinal);
      return shape === undefined ? [] : [[JSON.stringify([candidate.candidateId, null, null]), shape]];
    }));
  },
  readOpenModalDialogKeys: async () => [],
}));
vi.mock('../../src/interaction/submission-probe.js', async (importActual) => ({
  ...await importActual<object>(), reachTargetOf: async () => null, submitterHitOf: async () => null,
}));
vi.mock('../../src/browser/page-settling.js', async (importActual) => ({ ...await importActual<object>(), waitForPageSettled: async () => undefined }));

const candidateOf = (seed: string, overrides: Partial<InteractionCandidate> = {}): InteractionCandidate => ({
  candidateId: `interaction-candidate:sha256:${seed.repeat(64)}`, textFingerprint: `sha256:${seed.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: seed, ariaExpanded: 'false', ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 }, ...overrides,
});
const OPENER = candidateOf('a');
const OPENED = { ...OPENER, ariaExpanded: 'true' };
const TARGET = candidateOf('b');
const BAND = candidateOf('c');
const MODAL = openWindowShapeOf({ modal: true, headings: [[2, '編集']], label: '' });
const PANEL = openWindowShapeOf({ modal: false, headings: [], label: '案内' });
const FACTS: TrailPressFacts = {
  after: OPENED, changedFields: ['ariaExpanded'], changedAttributes: [], changedClasses: [], location: pressLocationOf('http://127.0.0.1:1/'), windows: [],
  regions: new Map([[regionKeyOf(TARGET), 'R']]),
};

describe('DEF-379: the facts of a replayed press', () => {
  const observed = { after: OPENED, location: FACTS.location, windows: [] as readonly string[] | null };
  it.each([
    ['the same facts', FACTS, observed, null],
    ['a closed control', FACTS, { ...observed, after: OPENER }, 'FACTS_DIFFER ariaExpanded'],
    ['another selection and name', FACTS, { ...observed, after: { ...OPENED, ariaSelected: 'true', accessibleName: 'x' } }, 'FACTS_DIFFER ariaSelected,accessibleName'],
    ['a hidden, disabled control', FACTS, { ...observed, after: { ...OPENED, visible: false, disabled: true } }, 'FACTS_DIFFER visible,disabled'],
    ['a hidden controlled part', { ...FACTS, after: { ...OPENED, controlledVisible: true } }, { ...observed, after: { ...OPENED, controlledVisible: false } }, 'FACTS_DIFFER controlledVisible'],
    ['a replaced element', FACTS, { ...observed, after: null }, 'PRESSED_ELEMENT_LOST'],
    ['another place', FACTS, { ...observed, location: pressLocationOf('http://127.0.0.1:1/other') }, 'LOCATION_DIFFERS'],
    ['no window', { ...FACTS, windows: [MODAL] }, observed, 'WINDOWS_DIFFER'],
    ['unread windows', FACTS, { ...observed, windows: null }, 'WINDOWS_DIFFER'],
    ['another window', { ...FACTS, windows: [MODAL] }, { ...observed, windows: [openWindowShapeOf({ modal: true, headings: [[2, '通知']], label: '' })] }, 'WINDOWS_DIFFER'],
    ['one more modal window', FACTS, { ...observed, windows: [MODAL] }, 'WINDOWS_DIFFER'],
    ['one window fewer', { ...FACTS, windows: [MODAL, MODAL] }, { ...observed, windows: [MODAL] }, 'WINDOWS_DIFFER'],
    ['one more of the same modal window', { ...FACTS, windows: [MODAL] }, { ...observed, windows: [MODAL, MODAL] }, 'WINDOWS_DIFFER'],
    ['one more window that is not modal', FACTS, { ...observed, windows: [PANEL] }, null],
  ] as const)('tells %s', (_name, expected, now, difference) => {
    expect(replayedPressDifference(expected, now)).toBe(difference);
  });

  it('keeps digits, queries and the position of a candidate out of the comparison', () => {
    expect(openWindowShapeOf({ modal: true, headings: [[2, '12:01 の 編集']], label: '' })).toBe(openWindowShapeOf({ modal: true, headings: [[2, '9:30  の 編集']], label: '' }));
    expect(openWindowShapeOf({ modal: true, headings: [[2, '編集']], label: '' })).not.toContain('編集');
    expect(pressLocationOf('http://127.0.0.1:1/a?t=1')).toBe(pressLocationOf('http://127.0.0.1:1/a?t=2'));
    expect(replayedPressDifference(FACTS, { ...observed, after: { ...OPENED, ordinal: 9, boundingBox: { ...OPENED.boundingBox, y: 40 } } })).toBeNull();
  });

  it('tells whether the press made every recorded change of the pressed element again', () => {
    const made = { changedFields: ['attributes', 'ariaExpanded'], changedAttributes: ['class'], changedClasses: ['open'] };
    const classes = (changedClasses: readonly string[]) => pressChangeReproduced({ ...FACTS, changedFields: ['attributes'], changedAttributes: ['class'], changedClasses }, made);
    // I-4: class は名前ごとに見る（hover・focus の名前は見ない）。
    expect([classes(['open']), classes(['lit']), classes(['open', 'is-hovered'])]).toEqual([true, false, true]);
    expect(pressChangeReproduced({ ...FACTS, changedFields: ['attributes'], changedAttributes: ['class'] }, made)).toBe(true);
    expect(pressChangeReproduced({ ...FACTS, changedFields: ['attributes'], changedAttributes: ['class', 'open'] }, made)).toBe(false);
    expect(pressChangeReproduced({ ...FACTS, changedFields: ['detailsOpen'] }, made)).toBe(false);
    // 開いた窓は、窓の形で見る。
    expect(pressChangeReproduced({ ...FACTS, changedFields: ['modalDialogOpened'] }, { changedFields: [], changedAttributes: [], changedClasses: [] })).toBe(true);
  });

  it('makes the shape of the region around a candidate from its headings, candidates and fields, and tells any difference', () => {
    const inside = [OPENER, TARGET].map((candidate, ordinal) => ({ ...candidate, ordinal }));
    const region = { headings: [[2, '第 1 編集']], fields: [['input', 'text', 'row1']], ordinals: [1] } as const;
    const shapeOf = (changed: Partial<Parameters<typeof openedRegionShapesOf>[1][number]> = {}, candidates = inside) =>
      openedRegionShapesOf(candidates, [{ ...region, ...changed }], [-1, 0]).get(regionKeyOf(TARGET));
    expect(shapeOf()).toMatch(/^sha256:/u);
    expect(openedRegionShapesOf(inside, [region], [-1, 0]).has(regionKeyOf(OPENER))).toBe(false);
    // 数字だけの違い・並びの重なりでは変わらない。
    expect(shapeOf({ headings: [[2, '第  2 編集'], [2, '第 3 編集']], fields: [['input', 'text', 'row9']] })).toBe(shapeOf());
    for (const changed of [{ headings: [[3, '第 1 編集']] }, { headings: [[2, '通知']] }, { fields: [['input', 'checkbox', 'row1']] }, { fields: [] }, { ordinals: [0, 1] }] as const) {
      expect(shapeOf(changed as never), JSON.stringify(changed)).not.toBe(shapeOf());
    }
  });
});

describe('DEF-379: the check of a candidate in an opened state', () => {
  afterEach(() => {
    Object.assign(screen, { candidates: [], windows: [], inside: null, regions: () => 'R', url: 'http://127.0.0.1:1/', connected: true, press: () => undefined, pressed: [] });
  });
  const place = (candidates: readonly InteractionCandidate[]): void => {
    screen.candidates = candidates.map((candidate, ordinal) => ({ ...candidate, ordinal }));
  };
  /** 押下 1 つで開いた状態（記録は候補の順番 0）の中の `TARGET` を確かめる。 */
  const auditOf = async ({ before = [OPENER], after, facts = FACTS, structure = false }: {
    readonly before?: readonly InteractionCandidate[]; readonly after: readonly InteractionCandidate[]; readonly facts?: TrailPressFacts | null; readonly structure?: boolean;
  }): Promise<{ readonly result: InteractionAuditResult; readonly structures: number }> => {
    let closed = false;
    let structures = 0;
    place(before);
    screen.press = (id) => { if (id === OPENER.candidateId) place(after); };
    const page = {
      on: () => undefined, off: () => undefined, isClosed: () => closed, goto: async () => null, evaluate: async () => true, url: () => screen.url, context: () => ({}),
    } as unknown as Page;
    const session: InteractionAuditSession = {
      page, ledger: new SafetyLedger(), isClosed: () => closed, activateInteractionFreeze: async () => undefined, close: async () => { closed = true; },
    };
    const result = await auditInteraction({
      sessionFactory: async () => session, targetUrl: 'http://127.0.0.1:1/', candidate: TARGET,
      viewport: { width: 800, height: 600 }, navigationTimeoutMs: 10_000, timeoutMs: 10_000, deadlineAtMs: Date.now() + 60_000,
      pressTrail: [{ candidateId: OPENER.candidateId, ordinal: 0 }],
      ...(facts === null ? {} : { trailFacts: [facts] }),
      verifyTrail: async () => {
        structures += 1;
        return structure;
      },
    });
    return { result, structures };
  };
  const pressedTarget = (): boolean => screen.pressed.includes(TARGET.candidateId);

  it('presses the target with a band that appears before everything, when the whole screen differs but the region is the same', async () => {
    const { result } = await auditOf({ before: [BAND, OPENER], after: [BAND, OPENED, TARGET] });
    expect(result.reason).toBe('NO_OBSERVABLE_CHANGE');
    expect(pressedTarget()).toBe(true);
  });

  it.each([
    { name: 'the region differs', regions: () => 'X' },
    { name: 'there is no region', regions: () => undefined },
    { name: 'the regions cannot be read', regions: null },
  ])('does not press when the whole screen differs and $name', async ({ regions }) => {
    screen.regions = regions;
    expect((await auditOf({ after: [OPENED, TARGET] })).result).toMatchObject({ reason: 'TRAIL_NOT_REPRODUCED', reasonDetail: 'REGION_DIFFERS' });
    expect(pressedTarget()).toBe(false);
  });

  it('does not press when the record has no region of the target', async () => {
    expect((await auditOf({ after: [OPENED, TARGET], facts: { ...FACTS, regions: new Map() } })).result.reasonDetail).toBe('REGION_DIFFERS');
    expect(pressedTarget()).toBe(false);
  });

  it('presses as before when the whole screen is the same, whatever the press and the region tell', async () => {
    screen.regions = () => undefined;
    expect((await auditOf({ after: [OPENER, TARGET], structure: true })).result.reason).toBe('NO_OBSERVABLE_CHANGE');
    expect(pressedTarget()).toBe(true);
  });

  it.each([
    { name: 'the candidate of the press is missing', before: [BAND], after: [], detail: 'press 1/1 CANDIDATE_MISSING' },
    { name: 'there is one more candidate of the same identity', before: [OPENER, OPENER].map((candidate, at) => ({ ...candidate, identityOccurrence: { position: at + 1, count: 2 } })), after: [], detail: 'press 1/1 CANDIDATE_MISSING' },
    { name: 'the control stayed closed', after: [OPENER, TARGET], detail: 'press 1/1 FACTS_DIFFER ariaExpanded' },
    { name: 'the element was replaced', after: [BAND, TARGET], detail: 'press 1/1 PRESSED_ELEMENT_LOST' },
    { name: 'the target is not there', after: [OPENED], detail: 'TARGET_MISSING' },
  ])('does not press when $name', async ({ before, after, detail }) => {
    const { result } = await auditOf({ ...(before === undefined ? {} : { before }), after });
    expect(result).toMatchObject({ reason: 'TRAIL_NOT_REPRODUCED', reasonDetail: expect.stringContaining(detail) });
    expect(pressedTarget()).toBe(false);
  });

  it('does not press when another window opened, the page moved, or the target is behind the window', async () => {
    const windowed = { ...FACTS, windows: [MODAL] };
    screen.windows = [openWindowShapeOf({ modal: true, headings: [], label: '' })];
    expect((await auditOf({ after: [OPENED, TARGET], facts: windowed })).result.reasonDetail).toContain('press 1/1 WINDOWS_DIFFER');
    screen.windows = [MODAL];
    screen.inside = [0];
    expect((await auditOf({ after: [OPENED, TARGET], facts: windowed })).result).toMatchObject({ reason: 'TRAIL_NOT_REPRODUCED', reasonDetail: 'REGION_DIFFERS' });
    // M-3: 記録にある小窓が、押した後に消えた。
    screen.inside = null;
    expect((await auditOf({ after: [OPENED, TARGET], facts: windowed })).result.reasonDetail).toBe('REGION_DIFFERS');
    screen.inside = [1];
    screen.url = 'http://127.0.0.1:1/moved';
    expect((await auditOf({ after: [OPENED, TARGET], facts: windowed })).result.reasonDetail).toContain('press 1/1 LOCATION_DIFFERS');
    expect(pressedTarget()).toBe(false);
    screen.url = 'http://127.0.0.1:1/';
    expect((await auditOf({ after: [OPENED, TARGET], facts: windowed })).result.reason).toBe('NO_OBSERVABLE_CHANGE');
    expect(pressedTarget()).toBe(true);
  });

  it('compares only the whole screen without the facts, and tells the press that changed nothing that was recorded', async () => {
    expect((await auditOf({ after: [OPENED, TARGET], facts: null })).result).toMatchObject({ reason: 'TRAIL_NOT_REPRODUCED', reasonDetail: 'STRUCTURE_DIFFERS' });
    expect(await auditOf({ after: [OPENED, TARGET], facts: null, structure: true })).toMatchObject({ result: { reason: 'NO_OBSERVABLE_CHANGE' }, structures: 1 });
    // 前の版の記録では、文書の順番も今までどおり見る。
    expect((await auditOf({ before: [BAND, OPENER], after: [BAND, OPENED, TARGET], facts: null, structure: true })).result.reasonDetail).toContain('press 1/1 CANDIDATE_MISSING');
    // class だけが変わる開閉の、変化が起きなかった押し直し。
    const classOnly = { ...FACTS, after: OPENER, changedFields: ['attributes'], changedAttributes: ['class'], changedClasses: ['open'] };
    expect((await auditOf({ after: [OPENER, TARGET], facts: classOnly })).result.reasonDetail).toContain('press 1/1 CHANGE_MISSING');
  });
});
