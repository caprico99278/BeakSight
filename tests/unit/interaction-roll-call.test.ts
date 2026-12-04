// DEF-373（設計書 `doc/design/2026-12-01-beaksight-def-373-interaction-roll-call-design.md`）: 押せずに終わる候補に、専用の読み込みを使わない（点呼）。ブラウザを使わない。
// - 部品（`auditInteraction`）: 読み込んだ後の発見で残りの候補を照らし、押せる最初の 1 つを確かめる。凍結の前と後で同じに見えた押せない候補だけを観測にする。
// - 段（Page Auditor）: 観測だけの候補は読み込まずに、候補の順で記録する。
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EvidenceRecord, IncompleteReason, PageId } from '../../src/core/contracts.js';
import { wait } from '../../src/core/deadline.js';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import type { InteractionAuditResult, InteractionAuditSession } from '../../src/interaction/isolated-auditor.js';
import { auditInteraction } from '../../src/interaction/isolated-auditor.js';
import { PageAuditor, type PageAuditorDependencies } from '../../src/orchestration/page-auditor.js';
import type { AuditInteractionInput, AuditInteractionOutcome, AuditView } from '../../src/orchestration/page-audit/audit-ports.js';
import type { PageWorkId } from '../../src/orchestration/page-work.js';
import { RunAuditMemory, interactionReuseKeyOf } from '../../src/orchestration/run-audit-memory.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { dom } from '../helpers/audit-run-fixture.js';
import {
  FAKE_PAGE, createFakeAuditLoadPorts, fakeAuditorDependencies, fakeTabPageOf, verifiedInteraction, type FakeAuditScript,
} from '../helpers/fake-audit-load-ports.js';
import type { TestConfigOverrides } from '../helpers/test-config.js';

/** 発見の答え（呼ばれた順に返す。最後の答えは繰り返す）。 */
const discovered = vi.hoisted(() => ({ answers: [] as unknown[][], calls: 0 }));
vi.mock('../../src/interaction/discover-candidates.js', async (importActual) => ({
  ...await importActual<object>(),
  discoverInteractionCandidates: async () => {
    const candidates = discovered.answers[Math.min(discovered.calls, discovered.answers.length - 1)] ?? [];
    discovered.calls += 1;
    return { candidates, completeness: 'COMPLETE', domWorkUsed: 0 };
  },
  resolveInteractionCandidateHandle: async () => ({ status: 'NOT_FOUND' }),
}));

const candidateOf = (seed: string, overrides: Partial<InteractionCandidate> = {}): InteractionCandidate => ({
  candidateId: `interaction-candidate:sha256:${seed.repeat(64)}`, textFingerprint: `sha256:${seed.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: seed, ariaExpanded: null, ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 }, ...overrides,
});
const A = candidateOf('a');
const B = candidateOf('b');
const C = candidateOf('c');
const D = candidateOf('d', { disabled: true });
const twoOf = (candidate: InteractionCandidate): readonly InteractionCandidate[] =>
  [1, 2].map((position) => ({ ...candidate, identityOccurrence: { position, count: 2 } }));

describe('DEF-373: the roll call of one load', () => {
  afterEach(() => {
    discovered.answers = [];
    discovered.calls = 0;
  });

  const auditOf = async ({ looks, candidates, position = 0, refused = [], trail = false, reproduced = true, blockedByLoad = false }: {
    readonly looks: readonly (readonly InteractionCandidate[])[]; readonly candidates: readonly InteractionCandidate[]; readonly position?: number;
    readonly refused?: readonly number[]; readonly trail?: boolean; readonly reproduced?: boolean; readonly blockedByLoad?: boolean;
  }): Promise<{ readonly result: InteractionAuditResult; readonly admitted: readonly number[]; readonly freezes: number }> => {
    discovered.answers = looks.map((look) => [...look]);
    const admitted: number[] = [];
    let closed = false;
    let freezes = 0;
    const ledger = new SafetyLedger();
    if (blockedByLoad) ledger.recordBlockedInteractionRequest({ method: 'GET', url: 'https://other.test/x', resourceType: 'fetch', reason: 'INTERACTION_FROZEN' } as never);
    const page = {
      on: () => undefined, off: () => undefined, isClosed: () => closed, goto: async () => null, evaluate: async () => true, url: () => 'http://127.0.0.1:1/', context: () => ({}),
    } as unknown as Page;
    const session: InteractionAuditSession = {
      page, ledger, isClosed: () => closed, activateInteractionFreeze: async () => { freezes += 1; }, close: async () => { closed = true; },
    };
    const result = await auditInteraction({
      sessionFactory: async () => session, targetUrl: 'http://127.0.0.1:1/', candidate: candidates[position] as InteractionCandidate,
      viewport: { width: 800, height: 600 }, navigationTimeoutMs: 10_000, timeoutMs: 10_000, deadlineAtMs: Date.now() + 60_000,
      rollCall: { candidates, position, admit: (at) => { admitted.push(at); return !refused.includes(at); }, sameDocument: () => true },
      ...(trail ? { pressTrail: [{ candidateId: A.candidateId, ordinal: 0 }], verifyTrail: async () => reproduced } : {}),
    });
    return { result, admitted, freezes };
  };
  const seen = ({ result }: { readonly result: InteractionAuditResult }) =>
    (result.rollCall?.observations ?? []).map((observation) => [observation.position, observation.result?.reason ?? null]);

  it('checks the first pressable candidate in the order, and observes the ones it cannot press', async () => {
    const audited = await auditOf({ looks: [[B, D, C]], candidates: [A, D, B, C] });
    expect(audited.admitted).toEqual([2]);
    expect(audited.result.candidateId).toBe(B.candidateId);
    expect(audited.result.rollCall?.checked).toBe(2);
    // C は押せるので、観測にしない（残す）。
    expect(seen(audited)).toEqual([[0, 'CANDIDATE_IDENTITY_NOT_REDISCOVERED'], [1, 'DISABLED'], [3, null]]);
    expect(audited.freezes).toBe(1);
  });

  it('gives an observation only the own facts of the candidate, without the Ledger of the load', async () => {
    const audited = await auditOf({ looks: [[B, candidateOf('e', { aiAction: true })]], candidates: [candidateOf('e', { aiAction: true }), B], blockedByLoad: true });
    const [observed] = audited.result.rollCall?.observations ?? [];
    expect(observed?.result).toMatchObject({ status: 'REJECTED_UNSAFE', reason: 'AI_ACTION_SKIPPED' });
    expect(observed?.result?.frozenReadRequests).toBeUndefined();
    expect(observed?.result?.safety.blockedInteractionRequests).toEqual([]);
    expect(observed?.result?.safety.excludedInteractionCandidates.map(({ reason }) => reason)).toEqual(['AI_ACTION_SKIPPED']);
    expect(audited.result.safety.blockedInteractionRequests).toHaveLength(1);
  });

  it('decides the given candidate by the load when no candidate can be pressed, and observes the others', async () => {
    const [first, second] = twoOf(C) as [InteractionCandidate, InteractionCandidate];
    const audited = await auditOf({ looks: [[C]], candidates: [first, A, second], position: 1 });
    expect(audited.result).toMatchObject({ candidateId: A.candidateId, reason: 'CANDIDATE_IDENTITY_NOT_REDISCOVERED', frozenReadRequests: 0 });
    expect(seen(audited)).toEqual([[0, 'CANDIDATE_IDENTITY_AMBIGUOUS'], [2, 'CANDIDATE_IDENTITY_AMBIGUOUS']]);
  });

  it.each([
    { name: 'appears', looks: [[B], [B, A]] },
    { name: 'is gone', looks: [[B, D], [B]] },
  ])('observes nothing of a candidate that $name between the look before the freeze and the one after', async ({ looks }) => {
    const other = looks[0]?.length === 2 ? D : A;
    const audited = await auditOf({ looks, candidates: [B, other] });
    expect(seen(audited)).toEqual([[1, null]]);
  });

  it('passes over a candidate that is not admitted, and leaves it undecided', async () => {
    const audited = await auditOf({ looks: [[B, C]], candidates: [A, B, C], refused: [1] });
    expect(audited.admitted).toEqual([1, 2]);
    expect(audited.result.rollCall?.checked).toBe(2);
    expect(seen(audited)).toEqual([[0, 'CANDIDATE_IDENTITY_NOT_REDISCOVERED'], [1, null]]);
  });

  it('calls no roll when the trail is not reproduced, and calls it when it is', async () => {
    // 押し直しの発見は、押す候補を見つけられないので、再現しない。
    const failed = await auditOf({ looks: [[]], candidates: [B, C], trail: true });
    expect(failed.result).toMatchObject({ candidateId: B.candidateId, reason: 'TRAIL_NOT_REPRODUCED' });
    expect(seen(failed)).toEqual([]);
    expect(failed.admitted).toEqual([]);
  });

  it('is the check of one candidate without a roll call', async () => {
    discovered.answers = [[B]];
    const audited = await auditOf({ looks: [[B]], candidates: [A] });
    expect(audited.result).toMatchObject({ candidateId: A.candidateId, reason: 'CANDIDATE_IDENTITY_NOT_REDISCOVERED' });
    expect(seen(audited)).toEqual([]);
  });
});

describe('DEF-373: the Interaction stage with the roll call', () => {
  const CONFIG: TestConfigOverrides = {
    audit: { screenshots: false, accessibility: false, performance: false, interactions: true }, viewports: { stressWidths: [] },
  };
  type Outcome = Awaited<ReturnType<PageAuditor['audit']>>;
  const named = (name: string, overrides: Partial<InteractionCandidate> = {}): InteractionCandidate => candidateOf('0', { candidateId: name, accessibleName: name, ...overrides });
  const unpressed = (candidateId: string, reason = 'CANDIDATE_IDENTITY_NOT_REDISCOVERED'): InteractionAuditResult =>
    ({ ...verifiedInteraction(candidateId), status: 'NOT_VERIFIABLE', reason, notVerifiableKind: 'CHECK_NOT_COMPLETED' }) as InteractionAuditResult;
  /** 読み込み 1 回: `present` の候補だけが押せる（部品と同じく、候補の順で最初の、受け入れられた 1 つを確かめる）。 */
  const loadOf = (input: AuditInteractionInput, present: (name: string) => boolean): { readonly checked: string; readonly outcome: AuditInteractionOutcome } => {
    const roll = input.rollCall ?? { candidates: [input.candidate], position: 0, admit: () => false };
    const names = roll.candidates.map(({ candidateId }) => candidateId);
    const at = names.findIndex((name, position) => present(name) && (position === roll.position || roll.admit(position)));
    const checked = at === -1 ? roll.position : at;
    const checkedName = names[checked] ?? '';
    return {
      checked: checkedName,
      outcome: {
        kind: 'AUDITED',
        result: {
          ...(at === -1 ? unpressed(checkedName) : verifiedInteraction(checkedName)),
          rollCall: {
            checked,
            observations: names.flatMap((name, position) => (position === checked ? [] : [{ position, result: present(name) ? null : unpressed(name) }])),
          },
        },
      },
    };
  };
  const pageOf = (order: number) => ({ url: `https://site.test/p${String(order)}` as NormalizedHttpUrlEvidence, pageId: `PAGE-00000${String(order + 1)}` as PageId });
  const auditPage = async ({ main, present, opens = {}, order = 0, memory = new RunAuditMemory(), limit, overrides, interaction, view }: {
    readonly main: readonly InteractionCandidate[]; readonly present: (name: string, load: number, trail: string) => boolean;
    readonly opens?: Readonly<Record<string, readonly InteractionCandidate[]>>; readonly order?: number; readonly memory?: RunAuditMemory; readonly limit?: number;
    readonly overrides?: Partial<PageAuditorDependencies>; readonly view?: FakeAuditScript['view'];
    readonly interaction?: (load: number, audited: AuditInteractionOutcome) => AuditInteractionOutcome | Promise<AuditInteractionOutcome>;
  }): Promise<{ readonly loads: readonly string[]; readonly outcome: Outcome }> => {
    const loads: string[] = [];
    const { url, pageId } = pageOf(order);
    const work: PageWorkId = Object.freeze({ pageId, order, pass: 1, revisit: null });
    const fake = createFakeAuditLoadPorts({
      candidates: (name) => (name === 'desktop' ? main : []),
      ...(view === undefined ? {} : { view }),
      interaction: async (input) => {
        const trail = (input.pressTrail ?? []).map(({ candidateId }) => candidateId).join('>');
        const load = loads.length + 1;
        const { checked, outcome } = loadOf(input, (name) => present(name, load, trail));
        const path = trail === '' ? checked : `${trail}>${checked}`;
        loads.push(path);
        const opened = opens[path];
        if (opened !== undefined && outcome.kind === 'AUDITED' && outcome.result.status === 'VERIFIED') {
          await input.afterVerified?.(openedViewOf(opened), { loadedControls: new Set(), after: null });
        }
        return await interaction?.(load, outcome) ?? outcome;
      },
    });
    const outcome = await new PageAuditor(fakeAuditorDependencies(fake, { auditMemory: memory.claimsFor(() => work), interactionRollCall: true, ...overrides },
      limit === undefined ? CONFIG : { ...CONFIG, crawl: { maxInteractionsPerPage: limit } })).audit(url, pageId);
    return { loads, outcome };
  };
  const openedViewOf = (candidates: readonly InteractionCandidate[]): AuditView => createFakeAuditLoadPorts({
    candidates: () => candidates,
    view: () => ({ collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload }),
  }).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });
  const interactionsOf = (outcome: Outcome) => outcome.result.evidence.flatMap((record: EvidenceRecord) => (record.type === 'interaction' ? [record] : []));
  const linesOf = (outcome: Outcome) => interactionsOf(outcome).map(({ payload }) =>
    [...(payload.pressTrail ?? []).map(({ candidateId }) => candidateId), payload.candidateId].join('>') + (payload.status === 'VERIFIED' ? '' : ` ${payload.reason}`));
  const indexesOf = (outcome: Outcome) => outcome.result.evidence.flatMap((record) =>
    (record.type === 'safety' && record.payload.load.kind === 'INTERACTION' ? [record.payload.load.candidateIndex] : []));
  const reasonsOf = (outcome: Outcome) => outcome.result.viewports.desktop.incompleteReasons.map(({ detail }: IncompleteReason) => detail);
  const MISSING = 'CANDIDATE_IDENTITY_NOT_REDISCOVERED';

  it('uses as many loads as the pressed candidates, and records in the order of the candidates with the load they were seen in', async () => {
    const { loads, outcome } = await auditPage({ main: ['u1', 'a', 'u2', 'b', 'u3'].map((name) => named(name)), present: (name) => !name.startsWith('u') });
    expect(loads).toEqual(['a', 'b']);
    expect(linesOf(outcome)).toEqual([`u1 ${MISSING}`, 'a', `u2 ${MISSING}`, 'b', `u3 ${MISSING}`]);
    const records = interactionsOf(outcome);
    const last = records.find(({ payload }) => payload.candidateId === 'b')?.evidenceId;
    expect(records.map(({ payload }) => payload.observedIn?.evidenceId ?? null)).toEqual([last, null, last, null, last]);
    expect(indexesOf(outcome)).toEqual([0, 1, 2, 3, 4]);
  });

  it.each([0, 1, 3])('loads once when none of the candidates can be pressed (with %i more)', async (more) => {
    const main = Array.from({ length: more + 1 }, (_, index) => named(`u${String(index)}`));
    const { loads, outcome } = await auditPage({ main, present: () => false });
    expect(loads).toEqual(['u0']);
    expect(linesOf(outcome)).toEqual(main.map(({ candidateId }) => `${candidateId} ${MISSING}`));
    expect(interactionsOf(outcome).map(({ payload }) => payload.observedIn !== undefined)).toEqual(main.map((_, index) => index > 0));
  });

  it('presses a candidate that appears in a later load of the group', async () => {
    const { loads, outcome } = await auditPage({ main: ['late', 'a', 'b'].map((name) => named(name)), present: (name, load) => name !== 'late' || load >= 2 });
    expect(loads).toEqual(['a', 'late', 'b']);
    expect(linesOf(outcome)).toEqual(['late', 'a', 'b']);
  });

  it('loads a candidate again when a load did not decide it', async () => {
    // 1 回目の読み込みは、照らす前に終えた（覆いなど）。観測がないので、次の読み込みで確かめる。
    const { loads, outcome } = await auditPage({
      main: ['a', 'u'].map((name) => named(name)), present: (name) => name === 'a',
      interaction: (load, audited) => (load === 1 && audited.kind === 'AUDITED' ? { kind: 'AUDITED', result: { ...audited.result, rollCall: { checked: 0, observations: [] } } } : audited),
    });
    expect(loads).toEqual(['a', 'u']);
    expect(linesOf(outcome)).toEqual(['a', `u ${MISSING}`]);
  });

  it('checks the opened states in groups by the trail, and decides only one candidate when the trail is not reproduced', async () => {
    const opened = ['n1', 'n2', 'n3'].map((name) => named(name));
    const grouped = await auditPage({ main: [named('a')], opens: { a: opened }, present: (name, _load, trail) => trail === '' || name === 'n2' });
    expect(grouped.loads).toEqual(['a', 'a>n2']);
    expect(linesOf(grouped.outcome)).toEqual(['a', `a>n1 ${MISSING}`, 'a>n2', `a>n3 ${MISSING}`]);
    const failed = await auditPage({
      main: [named('a')], opens: { a: opened }, present: (_name, _load, trail) => trail === '',
      interaction: (load, audited) => (load > 1 && audited.kind === 'AUDITED'
        ? { kind: 'AUDITED', result: { ...unpressed(audited.result.candidateId, 'TRAIL_NOT_REPRODUCED'), rollCall: { checked: 0, observations: [] } } }
        : audited),
    });
    expect(failed.loads).toEqual(['a', 'a>n1', 'a>n2', 'a>n3']);
  });

  it('takes the press reservation of a nested candidate only when it is checked or decided', async () => {
    const accepted: string[] = [];
    const { loads, outcome } = await auditPage({
      main: [named('a')], opens: { a: ['n1', 'n2', 'n3'].map((name) => named(name)) }, present: (name, _load, trail) => trail === '' || name !== 'n1',
      overrides: { acceptOpenedPress: ({ candidateId }) => { accepted.push(candidateId); return candidateId !== 'n2'; } },
    });
    expect(loads).toEqual(['a', 'a>n3']);
    expect([...accepted].sort()).toEqual(['n1', 'n2', 'n3']);
    expect(linesOf(outcome)).toEqual(['a', `a>n1 ${MISSING}`, 'a>n3']);
  });

  it.each([
    { name: 'the main screen', limit: 2, main: ['u1', 'u2', 'a'], loads: ['u1'], lines: [`u1 ${MISSING}`, `u2 ${MISSING}`], remaining: 1 },
    { name: 'an opened state', limit: 3, main: ['a'], opened: ['n1', 'n2', 'n3'], loads: ['a', 'a>n2'], lines: ['a', `a>n1 ${MISSING}`, 'a>n2'], remaining: 1 },
  ])('counts the page limit in the order of the candidates: $name', async ({ limit, main, opened, loads, lines, remaining }) => {
    const page = await auditPage({
      main: main.map((name) => named(name)), limit, present: (name) => ['a', 'n2', 'n3'].includes(name),
      opens: opened === undefined ? {} : { a: opened.map((name) => named(name)) },
    });
    expect(page.loads).toEqual(loads);
    expect(linesOf(page.outcome)).toEqual(lines);
    expect(reasonsOf(page.outcome)).toEqual([`interaction:limit:remaining=${String(remaining)}`]);
  });

  it.each(['violation', 'cleanup', 'exception'])('keeps what was seen and counts the rest as remaining when a load ends with: %s', async (end) => {
    let violated = false;
    const page = await auditPage({
      main: ['u1', 'a', 'b', 'c'].map((name) => named(name)), present: (name) => name !== 'u1',
      overrides: { safetyViolationRecorded: () => violated },
      interaction: (load, audited) => {
        if (load === 1) return audited;
        if (end === 'violation') { violated = true; return audited; }
        if (end === 'cleanup') return { kind: 'CLEANUP_FAILED', safety: new SafetyLedger().snapshot(), abandoned: { isClosed: () => true, retryClose: async () => undefined } };
        throw new Error('the load failed');
      },
    });
    expect(page.loads).toEqual(end === 'exception' ? ['a', 'b', 'c'] : ['a', 'b']);
    expect(linesOf(page.outcome)).toEqual([`u1 ${MISSING}`, 'a', ...(end === 'violation' ? ['b'] : [])]);
    expect(reasonsOf(page.outcome)).toEqual(
      end === 'violation' ? ['interaction:SAFETY_VIOLATION_ABORT:remaining=1'] : end === 'cleanup' ? ['interaction:cleanup:remaining=1']
        : [expect.stringContaining('interaction:'), expect.stringContaining('interaction:')],
    );
  });

  // 使い回し（DEF-317）と、前の作業が確かめている候補（DEF-327）は、点呼で押さない・決めない。
  it.each([1, 2])('reuses the candidates of the earlier page and records in the same order (lanes: %i)', async (lanes) => {
    const memory = new RunAuditMemory();
    const main = ['u1', 's1', 'u2', 's2', 'own'];
    const start = (order: number) => auditPage({
      main: main.map((name) => named(name === 'own' ? `own${String(order)}` : name)), memory, order, present: (name) => !name.startsWith('u'),
      interaction: async (_load, audited) => { await wait(1); return audited; },
    });
    const pages = lanes === 1 ? [await start(0), await start(1)] : await Promise.all([start(0), start(1)]);
    expect(pages.map(({ outcome }) => linesOf(outcome))).toEqual([0, 1].map((order) => [`u1 ${MISSING}`, 's1', `u2 ${MISSING}`, 's2', `own${String(order)}`]));
    expect(pages[0]?.loads).toEqual(['s1', 's2', 'own0']);
    expect(pages[1]?.loads.filter((name) => name.startsWith('s'))).toEqual([]);
    const reused = interactionsOf(pages[1]?.outcome as Outcome).filter(({ payload }) => payload.reusedFrom !== undefined).map(({ payload }) => payload.candidateId);
    // DEF-415（設計書 def-390 の 10 章）: もう一度見つけられないで終わった主の画面の候補も、同じ状態と理由で使い回す。
    expect(reused).toEqual(['u1', 's1', 'u2', 's2']);
  });

  it('holds back no mark of a candidate after the stage', async () => {
    const memory = new RunAuditMemory();
    await auditPage({ main: ['u1', 'a'].map((name) => named(name)), memory, present: (name) => name === 'a' });
    const later: PageWorkId = { pageId: pageOf(3).pageId, order: 3, pass: 1, revisit: null };
    expect(memory.startInteractionCheck(interactionReuseKeyOf('desktop', named('u1'), []), later)).toBe(true);
  });
});
