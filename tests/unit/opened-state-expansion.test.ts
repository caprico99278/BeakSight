// DEF-374（設計書 `doc/design/2026-12-01-beaksight-def-374-expand-only-what-press-changed-design.md`）: 開いた先では、その押下で変わった物だけを押す。ブラウザを使わない。
// - 段: 偽の画面（要素の並び。押すと名前・開閉が変わる、要素が増える、作り直される）で、押した並びと確かめの数を見る。
// - 部品: 押す直前と直後の同じ要素（番号）の、変わっていない候補の見分け（`unchangedCandidatesOf`）。
import { describe, expect, it } from 'vitest';
import type { EvidenceRecord, PageId } from '../../src/core/contracts.js';
import type { DebugTimingEntry, DebugTimingLog } from '../../src/core/debug-timing.js';
import type { InteractionEvidence, NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { identityFieldsOf, unchangedCandidatesOf, type InteractionCandidateElements, type PressChangeNote } from '../../src/interaction/discover-candidates.js';
import {
  INTERACTION_NOT_VERIFIABLE_REASONS, interactionResultDecided, type CoveredReadOptions, type CoverSighting, type InteractionAuditResult, type UnpressableCandidate,
} from '../../src/interaction/isolated-auditor.js';
import type { CoverFacts, CoverMark } from '../../src/interaction/submission-probe.js';
import { candidatePlacesOf, regionKeyOf } from '../../src/interaction/trail-replay.js';
import { PageDecidedPresses, pagePressKeyOf, pressedElementsIn, sharedAcrossPages, sharedPressKeyOf } from '../../src/orchestration/page-decided-presses.js';
import { coveredCandidatesToRead, openedCandidatesToPress } from '../../src/orchestration/opened-state.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import type { AuditInteractionOutcome, AuditView } from '../../src/orchestration/page-audit/audit-ports.js';
import type { PageWorkId } from '../../src/orchestration/page-work.js';
import { RunAuditMemory } from '../../src/orchestration/run-audit-memory.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { dom } from '../helpers/audit-run-fixture.js';
import { FAKE_PAGE, createFakeAuditLoadPorts, fakeAuditorDependencies, fakeTabPageOf, verifiedInteraction } from '../helpers/fake-audit-load-ports.js';
import type { TestConfigOverrides } from '../helpers/test-config.js';

const BASE: InteractionCandidate = {
  candidateId: 'x', textFingerprint: `sha256:${'0'.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: 'x', ariaExpanded: null, ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
};

/** 偽の画面の要素（`key` は要素そのもの。作り直すと別の `key`）。 */
interface Element {
  readonly key: string;
  readonly name: string;
  readonly expanded?: boolean;
  /** 置かれた所: 枠・class・aria の選択・文（6 章の groupOnce）。 */
  readonly frame?: string;
  readonly classes?: string;
  readonly selected?: boolean;
  readonly text?: string;
}
type Screen = readonly Element[];
/** 押す要素（`key`）から、押した後の画面（変わらなければ同じ画面）。 */
type Press = (screen: Screen, key: string) => Screen;

const candidatesOf = (screen: Screen): readonly InteractionCandidate[] => screen.map(({ name, expanded, selected }, ordinal) => {
  const same = screen.flatMap((other, at) => (other.name === name ? [at] : []));
  return {
    ...BASE, candidateId: name, accessibleName: name, ordinal,
    ...(expanded === undefined ? {} : { ariaExpanded: String(expanded) }),
    ...(selected === undefined ? {} : { ariaSelected: String(selected) }),
    ...(same.length < 2 ? {} : { identityOccurrence: { position: same.indexOf(ordinal) + 1, count: same.length } }),
  };
});
const elementsOf = (screen: Screen): InteractionCandidateElements =>
  ({ candidates: candidatesOf(screen), elementIds: screen.map(({ key }) => Number.parseInt(key.replace(/\D/gu, ''), 10) + (key.startsWith('q') ? 1_000 : 0)) });
/** 押した後の画面の、置かれた所の変化つき（ページの中の比べの代わり）。 */
const elementsAfter = (before: Screen, after: Screen, pressedKey: string): InteractionCandidateElements => {
  const pressed = before.find(({ key }) => key === pressedKey);
  return {
    ...elementsOf(after),
    // 押した物が開いた先（開閉）に現れた候補だけを、増えた候補とする。
    grown: pressed?.expanded === false && after.find(({ key }) => key === pressedKey)?.expanded === true
      && after.some((element) => element.frame !== undefined && element.frame === pressed.frame && !before.some(({ key }) => key === element.key)),
    changes: after.map(({ key }) => {
      const earlier = before.find((element) => element.key === key);
      const now = after.find((element) => element.key === key);
      return {
        text: earlier?.text !== now?.text,
        frameState: earlier?.frame !== undefined && after.some((other) => other.key !== key && other.frame === earlier.frame
          && before.some((element) => element.key === other.key && element.selected !== other.selected)),
        pressedFrame: earlier?.frame !== undefined && earlier.frame === pressed?.frame,
        pressedClasses: earlier?.classes === pressed?.classes,
      };
    }),
  };
};

const CONFIG: TestConfigOverrides = {
  audit: { screenshots: false, accessibility: false, performance: false, interactions: true }, viewports: { stressWidths: [] },
};
/** DEF-408: 覆った固定の物の印（偽の画面では中身を見ない）。 */
const COVER_MARK: CoverMark = { tag: 'header', cover: [0, 0, 1280, 80], point: [5, 5], scroll: [0, 0], target: [0, 0, 10, 10] };
/** 画面の候補の場所（DEF-390）。 */
type PlaceOf = (element: Element, screen: Screen) => string;
const placesOf = (screen: Screen, placeOf: PlaceOf | undefined): ReadonlyMap<string, string> | null => (placeOf === undefined ? null
  : new Map(candidatesOf(screen).map((candidate, at) => [regionKeyOf(candidate), placeOf(screen[at] as Element, screen)])));
/** DEF-421: 開いた page の覆いの読み（押した直後は、覆い・届く・分からない。最後は、覆いが押下で現れた部分の中か）。 */
interface FakeCoverReads {
  readonly covered: (candidate: InteractionCandidate, atPress: boolean) => boolean;
  readonly reachedAtPress?: (candidate: InteractionCandidate) => boolean;
  readonly appearedCover?: boolean;
  readonly onEndRead?: (asked: readonly UnpressableCandidate[]) => void;
  /** DEF-422: 最後の読みで、まとめた読みを捨てて今の道に戻った。 */
  readonly batchFallback?: boolean;
}
const openedViewOf = (
  screen: Screen, reads: FakeCoverReads = { covered: () => false }, placeOf?: PlaceOf,
  sameCover: (candidate: InteractionCandidate) => boolean = () => false,
): AuditView => createFakeAuditLoadPorts({
  candidates: () => candidatesOf(screen),
  view: () => ({
    collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload,
    readCoveredCandidates: async (asked: readonly UnpressableCandidate[], _pressed: unknown, _deadline: number, options: CoveredReadOptions) => {
      const atPress = options.keepPosition === true;
      if (!atPress) reads.onEndRead?.(asked);
      if (!atPress && reads.batchFallback === true) options.onFallback?.();
      for (const one of atPress ? asked : []) {
        if (reads.reachedAtPress?.(one.candidate) === true) options.onReached?.(one);
      }
      const appeared = reads.appearedCover === true && (options.appeared?.length ?? 0) > 0;
      return asked.filter(({ candidate }) => reads.covered(candidate, atPress)).map((one) => (appeared ? { ...one, coverAppeared: true as const } : one));
    },
    readSameCoverCandidates: async (asked: readonly CoverSighting[]) => asked.filter(({ candidate }) => sameCover(candidate)).map(({ candidate }) => candidate),
    readCandidatePlaces: async () => placesOf(screen, placeOf),
  }),
}).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });

/** 偽の画面を点検する（`failing` の要素は押せない。`lateBand` は、押し直しの後に時間で現れる要素）。押した並び（要素の `key` を `>` で結ぶ）を返す。 */
const audit = async (screen: Screen, press: Press, options: {
  readonly failing?: (key: string, trail: readonly string[]) => boolean; readonly lateBand?: Element;
  /** 押す前の要素の番号を読めない画面（今までの判定だけ）。 */
  readonly withoutElements?: boolean;
  readonly memory?: RunAuditMemory; readonly order?: number;
  readonly debugTiming?: DebugTimingLog;
  /** DEF-390: 候補の場所（省略は、場所を読めない）・押し直しが再現しないときの詳細・開いた状態で覆われていると読める要素（省略は `failing`）。 */
  readonly placeOf?: PlaceOf;
  readonly lost?: (trail: readonly string[]) => string | null;
  readonly readCovered?: (key: string, trail: readonly string[]) => boolean;
  /** REV-390 の I-1: 押した直後の読み（省略は、覆われている）。`REACHED` は届く（監査の途中で覆いが出た）。DEF-421: `UNKNOWN` は分からない（画面の外など）。 */
  readonly atPress?: 'COVERED' | 'REACHED' | 'UNKNOWN';
  /** DEF-421: 最後の読みで、覆いが押下で現れた部分の中にあり、動いていない（省略は、押下で変わった部分を渡さない）。`partsUnread` は、変わった部分を読めない。 */
  readonly appearedCover?: boolean;
  readonly partsUnread?: boolean;
  /** DEF-421: 最後の覆いの読みに頼んだ候補を受け取る。 */
  readonly onEndRead?: (asked: readonly UnpressableCandidate[]) => void;
  /** DEF-422: 最後の読みで、まとめた読みを捨てて今の道に戻る。 */
  readonly batchFallback?: boolean;
  /** DEF-408: 開いた page で、前の状態と同じ位置・同じ固定の物に覆われていると読める要素と、`failing` の覆いの種類（省略は固定の物）。 */
  readonly sameCover?: (key: string, trail: readonly string[]) => boolean;
  readonly coverPosition?: CoverFacts['position'];
  /** DEF-415: 開き直した後にもう一度見つけられない要素と、その理由。 */
  readonly unfound?: (key: string) => 'CANDIDATE_IDENTITY_NOT_REDISCOVERED' | 'CANDIDATE_IDENTITY_AMBIGUOUS' | null;
} = {}): Promise<{ readonly presses: readonly string[]; readonly reproduced: readonly boolean[]; readonly opened: readonly string[]; readonly records: readonly InteractionEvidence[] }> => {
  const presses: string[] = [];
  const reproduced: boolean[] = [];
  const opened: string[] = [];
  const order = options.order ?? 0;
  const work: PageWorkId = { pageId: `PAGE-00000${String(order + 1)}` as PageId, order, pass: 1, revisit: null };
  const fake = createFakeAuditLoadPorts({
    candidates: (name) => (name === 'desktop' ? candidatesOf(screen) : []),
    view: () => ({ readCandidatePlaces: async () => placesOf(screen, options.placeOf) }),
    interaction: async (input): Promise<AuditInteractionOutcome> => {
      let now = screen;
      const keys: string[] = [];
      for (const { ordinal } of input.pressTrail ?? []) {
        const key = now[ordinal]?.key ?? '';
        keys.push(key);
        now = press(now, key);
      }
      const trail = [...keys];
      const replayed = options.lateBand === undefined || keys.length === 0 ? now : [...now, options.lateBand];
      const target = now[input.candidate.ordinal]?.key ?? '';
      presses.push([...keys, target].join('>'));
      const { candidateId } = input.candidate;
      const verified = { ...verifiedInteraction(candidateId), ...identityFieldsOf(input.candidate) };
      const unfinished = (reason: string, reasonDetail: string | null = null): AuditInteractionOutcome => ({
        kind: 'AUDITED',
        result: { ...verified, status: 'NOT_VERIFIABLE', reason, reasonDetail, notVerifiableKind: 'CHECK_NOT_COMPLETED' } as InteractionAuditResult,
      });
      const unfound = options.unfound?.(target) ?? null;
      if (unfound !== null) return unfinished(unfound);
      const lost = keys.length === 0 ? null : options.lost?.(keys) ?? null;
      if (lost !== null) return unfinished('TRAIL_NOT_REPRODUCED', lost);
      if (input.verifyTrail !== undefined) {
        const same = await input.verifyTrail(openedViewOf(replayed));
        reproduced.push(same);
        if (!same) return unfinished('TRAIL_NOT_REPRODUCED');
      }
      if (options.failing?.(target, trail) === true) {
        input.noteCover?.({ position: options.coverPosition ?? 'FIXED', fullScreen: false, role: 'NONE', front: 'OTHER', mark: COVER_MARK });
        return unfinished('TARGET_COVERED_BY_OTHER');
      }
      const after = press(now, target);
      if (after === now) {
        return { kind: 'AUDITED', result: { ...verified, status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE', notVerifiableKind: 'OBSERVED_NO_CHANGE' } as InteractionAuditResult };
      }
      opened.push([...keys, target].join('>'));
      const atPress = options.atPress ?? 'COVERED';
      const covered = (candidate: InteractionCandidate, pressed: boolean): boolean => !(pressed && atPress !== 'COVERED')
        && (options.readCovered ?? options.failing)?.(after[candidate.ordinal]?.key ?? '', [...trail, target]) === true;
      const sameCover = (candidate: InteractionCandidate): boolean => options.sameCover?.(after[candidate.ordinal]?.key ?? '', [...trail, target]) === true;
      const reads: FakeCoverReads = {
        covered, reachedAtPress: () => atPress === 'REACHED', appearedCover: options.appearedCover === true,
        ...(options.onEndRead === undefined ? {} : { onEndRead: options.onEndRead }),
        batchFallback: options.batchFallback === true,
      };
      await input.afterVerified?.(openedViewOf(after, reads, options.placeOf, sameCover), {
        loadedControls: new Set(), after: candidatesOf(after)[input.candidate.ordinal] ?? null,
        // DEF-421: 押下で現れた部分（押した要素を除いて 1 つ）。`partsUnread` は、読めなかった（押した要素だけ）。
        ...(options.appearedCover === undefined ? {} : { changes: { selectors: ['#pressed', '#part'], complete: options.partsUnread !== true, pressed: '#pressed' } }),
        ...(options.withoutElements === true ? {}
          : {
            unchanged: unchangedCandidatesOf(
              elementsOf(now), elementsAfter(now, after, target), elementsOf(now).elementIds[input.candidate.ordinal] ?? null, input.notePressChange,
            ),
          }),
      });
      return { kind: 'AUDITED', result: verified };
    },
  });
  const { result: { evidence } } = await new PageAuditor(fakeAuditorDependencies(fake, {
    auditMemory: (options.memory ?? new RunAuditMemory()).claimsFor(() => work),
    ...(options.debugTiming === undefined ? {} : { debugTiming: options.debugTiming }),
  }, CONFIG))
    .audit(`https://site.test/p${String(order)}` as NormalizedHttpUrlEvidence, work.pageId);
  return { presses, reproduced, opened, records: evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : [])) };
};

/** 同じ名前の開閉（開くと名前が変わり、中に自分だけの名前のボタンが出る）。 */
const DISCLOSURES = (count: number): Screen => Array.from({ length: count }, (_, at) => ({ key: `d${String(at + 1)}`, name: '続きを読む' }));
const toggle: Press = (screen, key) => (!key.startsWith('d') ? screen : screen.flatMap((element): Screen => {
  if (element.key === `q${key}`) return [];
  if (element.key !== key) return [element];
  return element.name === '続きを読む' ? [{ ...element, name: '閉じる' }, { key: `q${key}`, name: `中の${key}` }] : [{ ...element, name: '続きを読む' }];
}));

const KANJI = '零甲乙丙丁戊己庚辛壬癸';
/** 小窓の中の選択肢（名前と aria が変わる）と操作（進む: 選んだ物ごとの先を足す。切替: 自分の名前が変わる）。 */
function chooseWindow(choices: number, operations: number, toggles: boolean): { readonly screen: Screen; readonly press: Press } {
  const inside: Screen = [
    ...Array.from({ length: choices }, (_, at) => ({ key: `c${String(at + 1)}`, name: `選択肢${String(KANJI[at + 1])}`, frame: 'w', classes: 'choice', selected: false })),
    ...Array.from({ length: operations }, (_, at) => ({ key: `o${String(at + 21)}`, name: `操作${String(KANJI[at + 1])}`, frame: 'w', classes: `op${String(at)}` })),
  ];
  const flip = (element: Element): Element => {
    const on = element.name.endsWith('済');
    return { ...element, name: on ? element.name.replace('済', '') : `${element.name}済`, ...(element.selected === undefined ? {} : { selected: !on }) };
  };
  const press: Press = (screen, key) => {
    if (key === 'f50') return screen.length > 1 ? screen : [...screen, ...inside];
    if (key.startsWith('c') || (toggles && key.startsWith('o'))) return screen.map((element) => (element.key === key ? flip(element) : element));
    if (!key.startsWith('o')) return screen;
    const chosen = screen.filter((element) => element.key.startsWith('c') && element.name.endsWith('済')).map((element) => element.name.slice(3, 4)).join('');
    const name = `先${key === 'o21' ? '' : String(KANJI[Number(key.slice(1)) - 20])} ${chosen}`;
    const index = [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 100_003, 7);
    return screen.some((element) => element.name === name) ? screen : [...screen.filter((element) => !element.key.startsWith('r')), { key: `r${String(index + 1_000)}`, name, frame: 'w' }];
  };
  return { screen: [{ key: 'f50', name: '窓を開く' }], press };
}

/** 頁を送ると、同じ名前の「詳細」のまま行の文だけが替わる一覧（`framed` は小窓の中。主の画面では 2 頁目の行が 1 つ）。 */
function pagedRows(framed: boolean): { readonly screen: Screen; readonly press: Press } {
  const frame = framed ? { frame: 'w' } : {};
  const pageOf = (page: number): Screen => [1, 2].slice(0, page === 2 && !framed ? 1 : 2)
    .map((row) => ({ key: `d${String(row)}`, name: '詳細', classes: 'd', text: `品 ${String(page * 2 + row)}`, expanded: false, ...frame }));
  const first: Screen = [...pageOf(0), { key: 'x40', name: '次の頁', classes: '', ...frame }];
  const press: Press = (screen, key) => {
    const turned = screen.some((element) => element.name === '終わり');
    if (key === 'f50') return screen.length > 1 ? screen : [...screen, ...first];
    if (key === 'x40') {
      return turned ? screen : [...screen.filter((element) => element.key === 'f50'),
        ...pageOf(2).map((row) => ({ ...row, expanded: screen.find((element) => element.key === row.key)?.expanded ?? false })),
        ...screen.filter((element) => element.key.startsWith('r')), { key: 'x40', name: '終わり', classes: '', ...frame }];
    }
    if (!key.startsWith('d')) return screen;
    const name = `${turned ? '後' : '前'}の品の操作${String(KANJI[Number(key.slice(1))])}`;
    return screen.some((element) => element.name === name) ? screen
      : [...screen.filter((element) => !element.key.startsWith('r')).map((element) => (element.key === key ? { ...element, expanded: true } : element)),
        { key: `r${String((turned ? 200 : 100) + Number(key.slice(1)))}`, name }];
  };
  return { screen: framed ? [{ key: 'f50', name: '一覧' }] : first, press };
}

/** 小窓の中の開閉 m 個（開くと札が k 個現れ、札は押すと名前が変わる）。`apply` は適用、`ticks` は押すたびに替わる行の文、`plain` は開閉に aria がない。 */
function drawerWindow(disclosures: number, tags: number, options: { readonly apply?: true; readonly ticks?: true; readonly plain?: true } = {}): { readonly screen: Screen; readonly press: Press } {
  let clock = 0;
  const headOf = (at: number): Element => ({ key: `h${String(at)}`, name: `区分${String(KANJI[at])}`, classes: 'h', frame: 'w', text: 't', ...(options.plain === true ? {} : { expanded: false }) });
  const inside: Screen = [...Array.from({ length: disclosures }, (_, at) => headOf(at + 1)), ...(options.apply === true ? [{ key: 'a90', name: '適用', classes: 'a', frame: 'w' }] : [])];
  const ownTag = (head: string, element: Element): boolean => element.key.startsWith('k') && Math.floor(Number(element.key.slice(1)) / 100) === Number(head.slice(1));
  const press: Press = (screen, key) => {
    if (key === 'f50') return screen.length > 1 ? screen : [...screen, ...inside];
    if (key.startsWith('k')) return screen.map((element) => (element.key === key ? { ...element, name: element.name.endsWith('済') ? element.name.replace('済', '') : `${element.name}済` } : element));
    if (key === 'a90') {
      const name = `結果${screen.filter((element) => element.name.endsWith('済')).map((element) => element.name.slice(1, 3)).join('')}`;
      const number = [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 100_003, 7);
      return screen.some((element) => element.name === name) ? screen : [...screen.filter((element) => !element.key.startsWith('r')), { key: `r${String(number + 2_000)}`, name, frame: 'w' }];
    }
    if (!key.startsWith('h')) return screen;
    const opened = screen.some((element) => ownTag(key, element));
    clock += 1;
    return screen.filter((element) => !ownTag(key, element)).flatMap((element): Screen => {
      const ticked = options.ticks === true && element.key.startsWith('h') ? { ...element, text: `t${String(clock)}` } : element;
      if (element.key !== key) return [ticked];
      const own = options.plain === true ? { ...ticked, name: opened ? element.name.replace('開', '') : `${element.name}開` } : { ...ticked, expanded: !opened };
      return opened ? [own] : [own, ...Array.from({ length: tags }, (_, at) => ({ key: `k${String(Number(key.slice(1)) * 100 + at)}`, name: `札${String(KANJI[Number(key.slice(1))])}${String(KANJI[at + 1])}`, classes: 'k', frame: 'w' }))];
    });
  };
  return { screen: [{ key: 'f50', name: '窓を開く' }], press };
}

describe('DEF-374: the opened states expand only what the press changed', () => {
  it('does not press again the other disclosures of the same name, whose number changes when one is opened', async () => {
    const { presses } = await audit(DISCLOSURES(3), toggle);
    // 押すのは、開いて現れた中のボタンと、名前の変わった（閉じる）自分だけ。
    expect(presses.filter((trail) => trail.split('>').length === 2)).toEqual(['d1', 'd2', 'd3'].flatMap((key) => [`${key}>${key}`, `${key}>q${key}`]));
  });

  it('checks independent components in a number linear in the components', async () => {
    const counts: number[] = [];
    for (const count of [3, 4, 5, 6]) {
      counts.push((await audit(DISCLOSURES(count), toggle)).presses.length);
    }
    const steps = counts.slice(1).map((count, at) => count - (counts[at] ?? 0));
    expect(steps, String(counts)).toEqual([3, 3, 3]);
  });

  it('shows the cause: without the elements before the press, the checks grow faster than the components', async () => {
    const counts: number[] = [];
    for (const count of [3, 4, 5]) {
      counts.push((await audit(DISCLOSURES(count), toggle, { withoutElements: true })).presses.length);
    }
    const [first = 0, second = 0, third = 0] = counts;
    expect(third - second, String(counts)).toBeGreaterThan(second - first);
  });

  it('shows the cause: an element that appears in time makes every replay of the trail another structure', async () => {
    const opens: Press = (screen, key) => (key === 'm1' ? [...screen, { key: 'n2', name: '中' }, { key: 'n3', name: '外' }] : screen);
    const { reproduced } = await audit([{ key: 'm1', name: '開く' }], opens, { lateBand: { key: 'b9', name: '帯' }, withoutElements: true });
    expect(reproduced.length).toBeGreaterThan(1);
    expect(new Set(reproduced)).toEqual(new Set([false]));
  });

  it('presses what the press added, also with the name of another button, and what it renamed', async () => {
    const adds: Press = (screen, key) => (key === 'a1' && screen.length === 2 ? [...screen, { key: 'x3', name: '詳しく' }]
      : key === 'a1' ? screen.filter((element) => element.key !== 'x3') : screen);
    const added = await audit([{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく' }], adds);
    expect(added.presses).toContain('a1>x3');
    expect(added.presses).not.toContain('a1>x2');
    const renames: Press = (screen, key) => (key === 'a1' ? screen.map((element) => (element.key === 'x2' ? { ...element, name: '新しい名前' } : element)) : screen);
    expect((await audit([{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく' }], renames)).presses).toContain('a1>x2');
  });

  it('presses the button just pressed again (a window whose steps go on by one button)', async () => {
    const steps: Press = (screen, key) => (key === 'n1' && screen.length < 3 ? [...screen, { key: `s${String(screen.length + 1)}`, name: `段${String(screen.length)}` }] : screen);
    expect((await audit([{ key: 'n1', name: '次へ' }], steps)).presses).toContain('n1>n1');
  });

  // DEF-389: 確かめ 1 件ごとの記録（なぜ押したか・結果・開いた状態の扱い）。押すたびに書く。記録の入切で、押す物は変わらない。
  it('DEF-389: records each press with why it was pressed as soon as it ends, and the number left out by reason', async () => {
    const rows: DebugTimingEntry[] = [];
    let unwritten = 0;
    const waiting: number[] = [];
    const debugTiming: DebugTimingLog = {
      enabled: true,
      flush: async () => { unwritten = 0; },
      record: (build) => { rows.push(build()); },
      measure: async (point, scope, work) => {
        const press = point === 'AUDIT_PRESS';
        if (press) waiting.push(unwritten);
        try { return await work(); } finally { rows.push({ ...scope(), point, ms: 0 }); unwritten += press ? 1 : 0; }
      },
    };
    // f1 は、p3 を足し、x2 の名前を変え、c4 の文を替える（c4 は別の組）。c5 は主の画面で覆われている。k6 は変わらない。
    const screen: Screen = [
      { key: 'f1', name: '開く' }, { key: 'x2', name: '名' }, { key: 'c4', name: '文', text: 't' }, { key: 'c5', name: '覆' }, { key: 'k6', name: '同' },
    ];
    const press: Press = (now, key) => (key !== 'f1' || now.length > 5 ? now : [
      ...now.map((element) => (element.key === 'x2' ? { ...element, name: '新' } : element.key === 'c4' ? { ...element, text: 'u' } : element)), { key: 'p3', name: '中' },
    ]);
    const failing = (key: string): boolean => key === 'c5';
    const { presses } = await audit(screen, press, { failing, debugTiming });
    expect(presses).toEqual((await audit(screen, press, { failing })).presses);
    expect(Math.max(...waiting)).toBe(0);
    const pressed = rows.filter(({ point }) => point === 'AUDIT_PRESS');
    expect(pressed).toHaveLength(presses.length);
    expect(pressed.map(({ labels, counts }) => [counts?.['trail'], labels?.['why'], labels?.['main'], labels?.['result'], labels?.['opened']])).toEqual([
      [0, 'MAIN', undefined, 'VERIFIED:OBSERVABLE_STATE_CHANGED', 'AUDITED'],
      ...['NO_OBSERVABLE_CHANGE', 'NO_OBSERVABLE_CHANGE', 'TARGET_COVERED_BY_OTHER', 'NO_OBSERVABLE_CHANGE'].map((reason) => [0, 'MAIN', undefined, `NOT_VERIFIABLE:${reason}`, 'NONE']),
      [1, 'SELF', 'IN_TRAIL', 'NOT_VERIFIABLE:NO_OBSERVABLE_CHANGE', 'NONE'],
      [1, 'CHANGED_FACTS:accessibleName.candidateId', 'NOT_ON_MAIN', 'NOT_VERIFIABLE:NO_OBSERVABLE_CHANGE', 'NONE'],
      [1, 'NEW','NOT_ON_MAIN', 'NOT_VERIFIABLE:NO_OBSERVABLE_CHANGE', 'NONE'],
    ]);
    expect(rows.filter(({ point }) => point === 'AUDIT_PRESS_LEFT_OUT').map(({ counts }) => counts)).toEqual([
      { trail: 1, 'PARENT_DECIDED:NOT_VERIFIABLE:NO_OBSERVABLE_CHANGE': 1, MAIN_SCREEN: 1 },
      // DEF-390 の 2: 開いた状態で覆われていると読めた c5。
      { trail: 1, COVERED_READ: 1 },
    ]);
    // 同じ押した並びの行は、並びの最後の候補の digest が、開いた押下の行の候補の digest と同じ。
    expect(new Set(pressed.slice(5).map(({ labels }) => labels?.['last']))).toEqual(new Set([pressed[0]?.labels?.['candidate']]));
    expect(JSON.stringify(rows)).not.toMatch(/[ぁ-んァ-ヶ一-龠]|https?:/u);
  });

  it('DEF-389: names the branch that presses a candidate whose surroundings changed, whose parent is unknown, or that cannot be compared', () => {
    const decided = { decided: true, reason: 'VERIFIED OBSERVABLE_STATE_CHANGED', repeated: false };
    const same = { after: BASE, before: BASE };
    const whyOf = (unchanged: Parameters<typeof openedCandidatesToPress>[0]['unchanged'], known: boolean, changes: readonly PressChangeNote[] = []): readonly string[] => {
      const whys: string[] = [];
      openedCandidatesToPress({
        candidates: [BASE], unchanged, afterAffected: false, trace: { changes, why: (_candidate, why) => { whys.push(why); } },
        verdictOf: (_before, noteUnknown) => {
          if (!known) noteUnknown?.('REUSED_VERIFIED');
          return known ? decided : null;
        },
      });
      return whys;
    };
    const unread: PressChangeNote[] = [];
    unchangedCandidatesOf(null, null, null, (note) => { unread.push(note); });
    expect(whyOf([{ ...same, surroundings: { text: true, chosen: false, pressedClasses: true, pressed: BASE } }], true)).toEqual(['GROUP_ONCE']);
    expect(whyOf([same], false)).toEqual(['PARENT_UNDECIDED:REUSED_VERIFIED']);
    expect(whyOf([], true, unread)).toEqual(['UNREADABLE:BEFORE']);
    expect(whyOf([], true)).toEqual(['OTHER:READ_APART']);
    expect(whyOf([same], true)).toEqual([]);
  });

  it('does not call a rebuilt element the same, and goes on with the main screen check', async () => {
    // 作り直した要素（別の番号）は、主の画面と同じ ID・順番・数・状態なら今までの判定で省き、数が変われば押す。
    const rebuilds = (drop: boolean): Press => (screen, key) => (key === 'a1'
      ? screen.filter((element) => !drop || element.key !== 'x3').map((element) => (element.key.startsWith('x') ? { ...element, key: `${element.key}9` } : element))
      : screen);
    const main: Screen = [{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく' }, { key: 'x3', name: '詳しく' }];
    expect((await audit(main, (screen, key) => (key === 'a1' ? [...rebuilds(false)(screen, key), { key: 'y4', name: '新' }] : screen))).presses).not.toContain('a1>x29');
    expect((await audit(main, rebuilds(true))).presses).toContain('a1>x29');
  });

  it('presses in the opened state what the main screen could not decide, and does not repeat it in the depth of the trail', async () => {
    const opens: Press = (screen, key) => (key === 'm1' && screen.length === 2 ? [...screen, { key: 'n3', name: '中' }]
      : key === 'n3' && screen.length === 3 ? [...screen, { key: 'o4', name: '奥' }] : screen);
    const main: Screen = [{ key: 'm1', name: '開く' }, { key: 'c2', name: '覆われた' }];
    const decidedLater = await audit(main, opens, { failing: (key, trail) => key === 'c2' && trail.length === 0 });
    expect(decidedLater.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2', 'm1>c2']);
    // 開いた状態でもまだ覆われていると読めた物は、深さでくり返さない。1 段目で決まった物も、2 段目で押さない。
    const never = await audit(main, opens, { failing: (key) => key === 'c2' });
    // DEF-390 の 2: 1 段目でも、開いた状態で覆われていると読めたので、開き直さない。
    expect(never.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2']);
    const decidedOnce = await audit(main, opens, { failing: (key, trail) => key === 'c2' && trail.length !== 1 });
    expect(decidedOnce.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2', 'm1>c2']);
  });

  it('presses what only two presses uncover (REV-374 I-1), and what could not be read', async () => {
    // 外と内を開くと、事実の変わらない奥のボタンに届く。
    const opens: Press = (screen, key) => screen.map((element) => (element.key === key && element.name.endsWith('開く') ? { ...element, name: element.name.replace('開く', '閉じる') } : element));
    const main: Screen = [{ key: 'o1', name: '外を開く' }, { key: 'i2', name: '内を開く' }, { key: 'b3', name: '奥' }];
    const covered = (key: string, trail: readonly string[]): boolean => (key === 'i2' && !trail.includes('o1')) || (key === 'b3' && !trail.includes('i2'));
    const { presses } = await audit(main, opens, { failing: covered });
    expect(presses).toContain('o1>i2>b3');
  });

  it.each([
    // 選んでから進む・適用する（名前だけが変わる選択肢。/wizard・/filter）。
    { scene: 'choose and go on', build: () => chooseWindow(2, 1, false), reached: /^f50>c1>o21>r/u },
    // 頁を送った先の行（/pager の小窓、/rows の主の画面。行の文が替わる）。
    { scene: 'the rows of the next page in a window', build: () => pagedRows(true), reached: /^f50>x40>d1>r/u },
    { scene: 'the rows of the next page of the screen', build: () => pagedRows(false), reached: /^x40>d1>r/u },
  ])('reaches $scene (REV-374 I-2)', async ({ build, reached }) => {
    const { screen, press } = build();
    expect((await audit(screen, press)).presses.filter((trail) => reached.test(trail)).length).toBeGreaterThan(0);
  });

  it.each([
    { scene: 'one tag', tags: 1, options: {} }, { scene: 'two tags', tags: 2, options: {} }, { scene: 'one tag and apply', tags: 1, options: { apply: true } as const },
    { scene: 'a text of each row that changes', tags: 1, options: { ticks: true } as const }, { scene: 'disclosures without aria', tags: 1, options: { plain: true } as const },
  ])('counts a window of m disclosures that show choices: at most quadratic in m ($scene, REV-374 2 I-1)', async ({ scene, tags, options }) => {
    const counts: number[] = [];
    for (const disclosures of [1, 2, 3, 4, 5]) {
      const { screen, press } = drawerWindow(disclosures, tags, options);
      counts.push((await audit(screen, press)).presses.length);
    }
    const differences = (values: readonly number[]): readonly number[] => values.slice(1).map((value, at) => value - (values[at] ?? 0));
    console.info(`[DEF-374] drawer ${scene}: ${JSON.stringify(counts)}`);
    expect(new Set(differences(differences(counts))).size, String(counts)).toBe(1);
  });

  it.each([false, true])('counts a window of n choices and m operations: linear in n, quadratic in m (operations that toggle: %s)', async (toggles) => {
    const count = async (choices: number, operations: number): Promise<number> => {
      const { screen, press } = chooseWindow(choices, operations, toggles);
      return (await audit(screen, press)).presses.length;
    };
    const differences = (counts: readonly number[]): readonly number[] => counts.slice(1).map((value, at) => value - (counts[at] ?? 0));
    const byChoices = [await count(2, 1), await count(4, 1), await count(6, 1), await count(8, 1)];
    expect(new Set(differences(byChoices)).size, String(byChoices)).toBe(1);
    const byOperations = [await count(2, 1), await count(2, 2), await count(2, 3), await count(2, 4), await count(2, 5)];
    // 2 つ目の差が一定（2 乗まで。指数・階乗でない）。
    expect(new Set(differences(differences(byOperations))).size, String(byOperations)).toBe(1);
    const largest = await count(8, 3);
    console.info(`[DEF-374] toggles ${String(toggles)}: n ${JSON.stringify(byChoices)} m ${JSON.stringify(byOperations)} 8x3 ${String(largest)}`);
    expect(largest).toBeLessThan(150);
  });

  it('presses in the first opened state a button whose VERIFIED result is of another page (as before)', async () => {
    const memory = new RunAuditMemory();
    const opensX: Press = (screen, key) => (key === 'x1' ? screen.map((element) => (element.key === 'x1' ? { ...element, expanded: true } : element)) : screen);
    await audit([{ key: 'x1', name: '共通', expanded: false }], opensX, { memory, order: 0 });
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    const opens: Press = (screen, key) => (key === 'm2' && screen.length === 2 ? [...screen, { key: 'n3', name: '中' }] : opensX(screen, key));
    const later = await audit([{ key: 'x1', name: '共通', expanded: false }, { key: 'm2', name: '開く' }], opens, { memory, order: 1 });
    expect(later.presses).not.toContain('x1');
    expect(later.presses).toContain('m2>x1');
  });

  it.each([1, 2])('presses the same on each page (lanes: %i)', async (lanes) => {
    const memory = new RunAuditMemory();
    const pageOf = (order: number) => audit(DISCLOSURES(3).map((element) => ({ ...element, key: `${element.key}${String(order)}` })), toggle, { memory, order });
    const pages = lanes === 1 ? [await pageOf(0), await pageOf(1)] : await Promise.all([pageOf(0), pageOf(1)]);
    const pressesOf = (page: { readonly presses: readonly string[] } | undefined): readonly string[] => [...page?.presses ?? []].sort();
    expect(pressesOf(pages[0]).filter((trail) => !trail.includes('>'))).toEqual(['d10', 'd20', 'd30']);
    expect(pressesOf(pages[1]).filter((trail) => !trail.includes('>'))).toEqual([]);
  });
});

// DEF-390（設計書 `doc/design/2026-12-02-beaksight-def-390-press-once-per-page-design.md`）: 同じボタン・同じ事実・同じ場所は、1 ページに 1 回だけ確かめる。
describe('DEF-390: the same button with the same facts in the same place is checked once in a page', () => {
  const PAGE = (): string => 'PAGE';
  const nestedOf = (presses: readonly string[]): readonly string[] => presses.filter((trail) => trail.includes('>'));
  /** 押すと `add` の要素を足す画面。 */
  const adds = (added: Readonly<Record<string, Screen>>): Press => (screen, key) =>
    (added[key] === undefined || screen.some((element) => added[key]?.some((other) => other.key === element.key)) ? screen : [...screen, ...added[key]]);

  it('counts the checks of a screen whose parts are rebuilt: as many as the different keys', async () => {
    for (const count of [3, 4, 5, 6]) {
      const { presses } = await audit(DISCLOSURES(count), toggle, { withoutElements: true, placeOf: PAGE });
      // 続きを読む（数の分）・中のボタン（数の分）・開いた物自身の「閉じる」（DEF-399: 押下で名前が変わったので乙で押さず、A の鍵で 1 回だけ）。部品の数に比例する。
      expect(presses).toHaveLength(2 * count + 1);
    }
  });

  it('counts by the formula of the records: the decided once, and (with the read of the covered) none of the covered', async () => {
    // 独立の部品 n（押すと名前が変わる）と、いつも覆われている部品 k。
    const screenOf = (parts: number, covered: number): Screen => [
      ...DISCLOSURES(parts), ...Array.from({ length: covered }, (_, at) => ({ key: `c${String(at + 50)}`, name: `覆い${String(KANJI[at + 1])}` })),
    ];
    const press = toggle;
    const failing = (key: string): boolean => key.startsWith('c');
    for (const [parts, covered] of [[3, 2], [4, 2], [4, 3]] as const) {
      const base = { failing, withoutElements: true };
      const today = await audit(screenOf(parts, covered), press, { ...base, readCovered: () => false });
      const a = await audit(screenOf(parts, covered), press, { ...base, placeOf: PAGE, readCovered: () => false });
      const ac = await audit(screenOf(parts, covered), press, { ...base, placeOf: PAGE });
      const of = (records: readonly InteractionEvidence[], reason: string): number => records.filter((record) => record.pressTrail !== undefined && record.reason === reason).length;
      const coveredRecords = of(a.records, 'TARGET_COVERED_BY_OTHER');
      console.info(`[DEF-390] parts ${String(parts)} covered ${String(covered)}: ${String(today.presses.length)} -> A ${String(a.presses.length)} -> A and C ${String(ac.presses.length)}`);
      // 主（n + k）＋ 決まる入れ子（中のボタン n・直前に押した物自身 1。DEF-399: 押下で名前が変わるので、同じ鍵の 2 つ目からは省く）＋ 決まらない入れ子（覆われた物 × 広げた状態）。
      expect(a.presses).toHaveLength(parts + covered + parts + 1 + coveredRecords);
      expect(coveredRecords).toBeGreaterThanOrEqual(covered * parts);
      // A と C: 覆われた物の分だけ減る（1 段目の状態では必ず記録する。深い状態のくり返しは DEF-374 の決まりで記録しない）。
      expect(ac.presses).toHaveLength(a.presses.length - coveredRecords);
      expect(of(ac.records, 'TARGET_COVERED_BY_OTHER')).toBeGreaterThanOrEqual(covered * parts);
      expect(today.presses.length).toBeGreaterThan(a.presses.length);
    }
  });

  it('leaves out as many as the decided checks of the key, and presses the rest', async () => {
    const main: Screen = [{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく' }, { key: 'x3', name: '詳しく' }];
    const added = await audit(main, adds({ a1: [{ key: 'x4', name: '詳しく' }] }), { withoutElements: true, placeOf: PAGE });
    expect(nestedOf(added.presses)).toEqual(['a1>a1', 'a1>x4']);
    // 名前の同じ 3 つのうち、主の画面で 2 つ目だけが決まった。
    const three: Screen = [{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく' }, { key: 'x3', name: '詳しく' }, { key: 'x4', name: '詳しく' }];
    const second = await audit(three, adds({ a1: [{ key: 'y5', name: '別' }] }), {
      withoutElements: true, placeOf: PAGE, failing: (key, trail) => key !== 'x3' && key.startsWith('x') && trail.length === 0, readCovered: () => false,
    });
    expect(nestedOf(second.presses).filter((trail) => trail.includes('x'))).toHaveLength(2);
    expect(nestedOf(second.presses).filter((trail) => trail.startsWith('a1>y5'))).toEqual(['a1>y5']);
  });

  it.each([
    { scene: 'another window', place: (element: Element, screen: Screen): string => (element.frame === undefined ? 'PAGE' : `WINDOW ${screen.filter(({ frame }) => frame === element.frame).map(({ name }) => name).join()}`), pressed: true },
    { scene: 'the same window', place: (element: Element): string => (element.frame === undefined ? 'PAGE' : 'WINDOW'), pressed: false },
  ])('presses the button of the same identity in $scene: $pressed', async ({ place, pressed }) => {
    const opens = adds({
      w1: [{ key: 'x3', name: '中の操作', frame: 'v' }], w2: [{ key: 'x4', name: '中の操作', frame: 'w' }, { key: 'z5', name: '別の操作', frame: 'w' }],
    });
    const { presses } = await audit([{ key: 'w1', name: '窓甲' }, { key: 'w2', name: '窓乙' }], opens, { withoutElements: true, placeOf: place });
    expect(presses).toContain('w1>x3');
    expect(presses.includes('w2>x4')).toBe(pressed);
  });

  it('presses a window whose steps go on by one button (its place changes), and a part whose row text, mark or facts changed', async () => {
    const steps: Press = (screen, key) => (key === 'n1' && screen.length < 3 ? [...screen, { key: `s${String(screen.length + 1)}`, name: `段${String(screen.length)}` }] : screen);
    const stepped = await audit([{ key: 'n1', name: '次へ' }], steps, { placeOf: (_element, screen) => `WINDOW ${String(screen.length)}` });
    expect(stepped.presses).toContain('n1>n1');
    for (const [change, pressed] of [[{ text: '別の行' }, true], [{ selected: true }, true], [{ expanded: true }, true], [{ classes: 'other' }, false]] as const) {
      const changes: Press = (screen, key) => (key === 'a1' && screen.length === 2 ? [...screen.map((element) => (element.key === 'x2' ? { ...element, ...change } : element)), { key: 'y9', name: '詳しく' }] : screen);
      const { presses } = await audit([{ key: 'a1', name: '追加' }, { key: 'x2', name: '詳しく', text: '行', selected: false, expanded: false }], changes, {
        withoutElements: true, placeOf: ({ text }) => text ?? 'PAGE',
      });
      expect(presses.includes('a1>x2'), JSON.stringify(change)).toBe(pressed);
    }
  });

  it('does not leave out what groupOnce presses and what the place could not be read for', async () => {
    const { screen, press } = chooseWindow(2, 1, false);
    expect((await audit(screen, press, { placeOf: ({ frame }) => frame ?? 'PAGE' })).presses.filter((trail) => /^f50>c1>o21>r/u.test(trail)).length).toBeGreaterThan(0);
    const unread = await audit(DISCLOSURES(3), toggle, { withoutElements: true });
    const read = await audit(DISCLOSURES(3), toggle, { withoutElements: true, placeOf: PAGE });
    expect(unread.presses.length).toBeGreaterThan(read.presses.length);
  });

  it('records what the opened state covers without a load, and presses it where it is reached', async () => {
    const opens = adds({ m1: [{ key: 'n3', name: '中' }], n3: [{ key: 'o4', name: '奥' }] });
    const main: Screen = [{ key: 'm1', name: '開く' }, { key: 'c2', name: '覆われた' }];
    const never = await audit(main, opens, { failing: (key) => key === 'c2' });
    expect(never.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2']);
    const record = never.records.find(({ candidateId, pressTrail }) => candidateId === '覆われた' && pressTrail !== undefined);
    expect([record?.status, record?.reason, record?.notVerifiableKind, record?.observedIn !== undefined]).toEqual(['NOT_VERIFIABLE', 'TARGET_COVERED_BY_OTHER', 'OBSERVED_NO_CHANGE', true]);
    const reached = await audit(main, opens, { failing: (key, trail) => key === 'c2' && trail.length < 2 });
    expect(reached.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2', 'm1>n3>c2']);
    const unreadable = await audit(main, opens, { failing: (key) => key === 'c2', readCovered: () => false });
    expect(unreadable.presses).toContain('m1>c2');
    // REV-390 の I-1: 押した直後には届き、監査の最後にだけ覆われていた物は、開き直して確かめる。
    const coveredLater = await audit(main, opens, { failing: (key) => key === 'c2', atPress: 'REACHED' });
    expect(coveredLater.presses).toContain('m1>c2');
  });

  // DEF-421: 押した直後に分からなかった物は、最後の読みで覆いが押下で現れた部分の中にあり動いていなければ、開き直さずに記録する。
  it('DEF-421: records without a load what a part brought up by the press covers, and presses it otherwise', async () => {
    const counts: Record<string, number> = {};
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, measure: async (_point, _scope, work) => await work(),
      record: (build) => {
        const { point, counts: row } = build();
        if (point === 'AUDIT_PRESS_LEFT_OUT') for (const [name, value] of Object.entries(row ?? {})) counts[name] = (counts[name] ?? 0) + value;
      },
    };
    const opens = adds({ m1: [{ key: 'n3', name: '中' }] });
    const main: Screen = [{ key: 'm1', name: '開く' }, { key: 'c2', name: '覆われた' }];
    const base = { failing: (key: string) => key === 'c2', atPress: 'UNKNOWN' as const };
    const appeared = await audit(main, opens, { ...base, appearedCover: true, debugTiming });
    expect(appeared.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2']);
    expect(counts['COVERED_READ:PRESS_APPEARED']).toBe(1);
    expect(counts['COVERED_READ:BATCH_FALLBACK']).toBeUndefined();
    // DEF-422: まとめた読みから今の道に戻った回数を数える。
    await audit(main, opens, { ...base, appearedCover: true, debugTiming, batchFallback: true });
    expect(counts['COVERED_READ:BATCH_FALLBACK']).toBe(1);
    // 押下と関係なく出た覆い・現れた部分を読めない・押した直後に届いた物は、今までどおり開き直す。
    expect((await audit(main, opens, { ...base, appearedCover: false })).presses).toContain('m1>c2');
    expect((await audit(main, opens, { ...base, appearedCover: true, partsUnread: true })).presses).toContain('m1>c2');
    // 押した直後に届いた物は、最後に読まない（R3）。
    const asked: string[] = [];
    const reached = await audit(main, opens, {
      failing: base.failing, atPress: 'REACHED', appearedCover: true, onEndRead: (list) => { asked.push(...list.map(({ candidate }) => candidate.candidateId)); },
    });
    expect(reached.presses).toContain('m1>c2');
    expect(asked).not.toContain('覆われた');
  });

  // DEF-408: 前の状態で固定の物に覆われた候補は、開いた page で同じ位置・同じ固定の物に当たると読めたら、開き直さずに記録する。読めない・消えた・違うなら押す。
  it('DEF-408: records without a load what the same fixed element still covers at the same place, and presses it when it does not', async () => {
    const opens = adds({ m1: [{ key: 'n3', name: '中' }], n3: [{ key: 'o4', name: '奥' }] });
    // 覆われた物を先に確かめる（覆いの記録より前に監査した状態では読まない）。
    const main: Screen = [{ key: 'c2', name: '覆われた' }, { key: 'm1', name: '開く' }];
    // 押した直後の読み（置き直さない）では届かないと言えない物（DEF-390 の C が当たらない）。
    const base = { failing: (key: string) => key === 'c2', readCovered: () => false };
    const same = await audit(main, opens, { ...base, sameCover: (key) => key === 'c2' });
    expect(same.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2']);
    const nested = same.records.filter(({ candidateId, pressTrail }) => candidateId === '覆われた' && pressTrail !== undefined);
    expect(nested.map(({ reason, observedIn }) => [reason, observedIn !== undefined])).toEqual([['TARGET_COVERED_BY_OTHER', true], ['TARGET_COVERED_BY_OTHER', true]]);
    // ヘッダーが消えた（同じ物に当たらない）状態では、今までどおり押す。
    const gone = await audit(main, opens, { ...base, sameCover: () => false });
    expect(gone.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2', 'm1>c2', 'm1>n3>c2']);
    // 覆いが固定の物でない（記録に印がない）なら、読まずに押す。
    const other = await audit(main, opens, { ...base, sameCover: (key) => key === 'c2', coverPosition: 'OTHER' });
    expect(other.presses.filter((trail) => trail.endsWith('c2'))).toEqual(['c2', 'm1>c2', 'm1>n3>c2']);
  });

  it('does not load the rest of a trail whose first press is missing, and loads it for any other difference', async () => {
    const opens = adds({ m1: [{ key: 'n2', name: '甲' }, { key: 'n3', name: '乙' }, { key: 'n4', name: '丙' }] });
    const run = (detail: (call: number) => string | null) => {
      let calls = 0;
      return audit([{ key: 'm1', name: '開く' }], opens, { lost: () => { calls += 1; return detail(calls); } });
    };
    const missing = await run(() => 'press 1/1 CANDIDATE_MISSING x');
    expect(nestedOf(missing.presses)).toHaveLength(1);
    const lost = missing.records.filter(({ reason }) => reason === 'TRAIL_NOT_REPRODUCED');
    expect(lost.map(({ reasonDetail }) => reasonDetail)).toEqual(Array.from({ length: 4 }, () => 'press 1/1 CANDIDATE_MISSING x'));
    expect(lost.map(({ observedIn }) => observedIn !== undefined)).toEqual([false, true, true, true]);
    for (const other of ['press 1/1 COVERED x', 'press 2/2 CANDIDATE_MISSING x', 'STRUCTURE_DIFFERS', 'TARGET_MISSING', 'REGION_DIFFERS']) {
      expect(nestedOf((await run(() => other)).presses), other).toHaveLength(4);
    }
    // 前に再現した並びでは、1 回の失敗で残りを決めない。
    expect(nestedOf((await run((call) => (call === 1 ? null : 'press 1/1 CANDIDATE_MISSING x'))).presses)).toHaveLength(4);
  });

  // DEF-398: 押した行に、鍵の部品の digest と、同じ識別の決まった確かめと比べてどこが違ったかを書く。記録の入切で、押す物は変わらない。
  it('DEF-398: writes the parts of the key and what differed from the decided check, without changing what is pressed', async () => {
    const rows: DebugTimingEntry[] = [];
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, record: (build) => { rows.push(build()); },
      measure: async (point, scope, work) => { try { return await work(); } finally { rows.push({ ...scope(), point, ms: 0 }); } },
    };
    const opens = adds({ m1: [{ key: 'n3', name: '中' }] });
    const main: Screen = [{ key: 'm1', name: '開く' }];
    const { presses } = await audit(main, opens, { placeOf: PAGE, debugTiming });
    expect(presses).toEqual((await audit(main, opens, { placeOf: PAGE })).presses);
    const pressed = rows.filter(({ point }) => point === 'AUDIT_PRESS');
    expect(pressed.map(({ pageKey }) => [pageKey?.['place'], pageKey?.['decided'], pageKey?.['branch']])).toEqual([
      ['PAGE', 'NOT_DECIDED_YET', undefined], ['PAGE', 'DECIDED_BUT_PRESSED', 'PRESSED_ELEMENT'], ['PAGE', 'NOT_DECIDED_YET', undefined],
    ]);
    expect(pressed[1]?.pageKey?.['id']).toBe(pressed[0]?.labels?.['candidate']);
    expect(JSON.stringify(rows)).not.toMatch(/[ぁ-んァ-ヶ一-龠]|https?:/u);
  });

  it('presses the element just pressed once more in the state it opened, also in the same place (a list that grows), and only that element', async () => {
    const grows: Press = (screen, key) => (key === 'm1' && screen.length < 4 ? [...screen, { key: `r${String(screen.length + 1)}`, name: `項目${String(KANJI[screen.length])}` }] : screen);
    const main: Screen = [{ key: 'm1', name: 'もっと見る' }, { key: 'x2', name: '詳しく' }];
    for (const withoutElements of [false, true]) {
      const { presses } = await audit(main, grows, { withoutElements, placeOf: PAGE });
      expect(presses).toContain('m1>m1');
      expect(presses.filter((trail) => trail.endsWith('x2'))).toEqual(['x2']);
    }
    // 直前に押した要素だけ: 同じ名前のほかの要素は省く。
    const pressedIn = (candidates: readonly InteractionCandidate[], after: InteractionCandidate | null) => pressedElementsIn(candidates, { pressed: BASE, after }).map(({ ordinal }) => ordinal);
    const same = [0, 3].map((ordinal) => ({ ...BASE, ordinal }));
    expect(pressedIn(same, { ...BASE, ordinal: 3 })).toEqual([3]);
    // 時間で出る部品で番号が変わったら、同じ ID の物をどれも省かない。読めなければない。
    expect(pressedIn(same, { ...BASE, ordinal: 1 })).toEqual([0, 3]);
    expect(pressedIn(same, null)).toEqual([]);
    // DEF-399（7 章）: 押下で自身の事実（開閉・選択・制御先の見え方・名前）が変わった要素は、A の鍵に任せる。位置などは見ない。
    for (const change of [{ ariaExpanded: 'true' }, { ariaSelected: 'true' }, { controlledVisible: true }, { accessibleName: 'y' }, { candidateId: 'y' }]) {
      expect(pressedIn(same, { ...BASE, ordinal: 3, ...change }), JSON.stringify(change)).toEqual([]);
    }
    expect(pressedIn(same, { ...BASE, ordinal: 3, boundingBox: { ...BASE.boundingBox, y: 5 } })).toEqual([3]);
  });

  // DEF-399（7 章）: 直前に押した要素を省かないのは、その押下で自身の事実が変わらなかったときだけ。
  describe('DEF-399: presses again the element just pressed only when the press left its own facts', () => {
    /** 同じ名前の部品 3 つ。押すたびに自身の事実が `cycle` の順に回り、開いている間は自分だけの中のボタンが出る。 */
    const cycled = (cycle: readonly Pick<Element, 'expanded' | 'selected'>[]): { readonly screen: Screen; readonly press: Press } => {
      const stepOf = (element: Element): number => cycle.findIndex(({ expanded, selected }) => expanded === element.expanded && selected === element.selected);
      const press: Press = (screen, key) => (!key.startsWith('d') ? screen : screen.flatMap((element): Screen => {
        if (element.key === `q${key}`) return [];
        if (element.key !== key) return [element];
        const next = { ...element, ...cycle[(stepOf(element) + 1) % cycle.length] };
        return next.expanded === true ? [next, { key: `q${key}`, name: `中の${key}` }] : [next];
      }));
      return { screen: ['d1', 'd2', 'd3'].map((key) => ({ key, name: 'メニュー', ...cycle[0] })), press };
    };
    const ownRepresses = (presses: readonly string[]): readonly string[] => presses.filter((trail) => /^(d\d)(>\1)+$/u.test(trail));

    it.each([false, true])('does not press again an opened disclosure (aria-expanded) whose key is decided (without the elements: %s)', async (withoutElements) => {
      const { screen, press } = cycled([{ expanded: false }, { expanded: true }]);
      const { presses } = await audit(screen, press, { withoutElements, placeOf: PAGE });
      // 開いた自身を閉じる確かめは、1 つ目の開いた状態だけ（2 つ目からは同じ鍵が決まっている）。中のボタンは、どれも押す。
      expect(ownRepresses(presses)).toEqual(['d1>d1']);
      expect(presses.filter((trail) => /^d\d>qd\d$/u.test(trail))).toEqual(['d1>qd1', 'd2>qd2', 'd3>qd3']);
    });

    it('pays for a button of three states: the second step of the others is not seen when its key is decided', async () => {
      const { screen, press } = cycled([{ expanded: false, selected: false }, { expanded: true, selected: false }, { expanded: true, selected: true }]);
      const { presses } = await audit(screen, press, { placeOf: PAGE });
      expect(ownRepresses(presses).filter((trail) => !trail.startsWith('d1'))).toEqual([]);
      expect(ownRepresses(presses)).toContain('d1>d1');
    });
  });

  // DEF-405（設計書 7 章の末尾。ユーザーの判断）: 主の画面のボタンの結果が別のページからの使い回しで決まったなら、開いた状態の中の同じ鍵（識別・事実・場所）の物は
  // このページで決まった物として押さず、記録も作らない。場所が違えば今どおり（押すか、5 章の B）。小窓の中は今どおり押す。
  it.each([
    { scene: 'the same header', place: (): string => 'LANDMARK h', otherPlace: (): string => 'LANDMARK h', pressed: false },
    { scene: 'a header of another text on the other page', place: (): string => 'LANDMARK h', otherPlace: (): string => 'LANDMARK i', pressed: false },
    { scene: 'no region (the page)', place: PAGE, otherPlace: PAGE, pressed: false },
    { scene: 'a header whose text the opening changed', place: (screen: Screen): string => `LANDMARK ${String(screen.length)}`, otherPlace: (screen: Screen): string => `LANDMARK ${String(screen.length)}`, pressed: true },
    { scene: 'a window', place: (): string => 'WINDOW h', otherPlace: (): string => 'WINDOW h', pressed: true },
  ])('DEF-405: presses again in the opened state the main-screen button another page decided, in $scene: $pressed', async ({ place, otherPlace, pressed }) => {
    const memory = new RunAuditMemory();
    const counts: Record<string, number> = {};
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, measure: async (_point, _scope, work) => await work(),
      record: (build) => {
        const { point, counts: row } = build();
        if (point === 'AUDIT_PRESS_LEFT_OUT') for (const [name, value] of Object.entries(row ?? {})) counts[name] = (counts[name] ?? 0) + value;
      },
    };
    const menu = (screen: Screen): Press => (now, key) => (key === 'x1' ? now.map((element) => (element.key === 'x1' ? { ...element, expanded: !(element.expanded ?? false) } : element))
      : key.startsWith('o') && now.length === screen.length ? [...now, { key: 'p9', name: '中' }] : now);
    const pageOf = (order: number, own: string, at: (screen: Screen) => string) => {
      const screen: Screen = [{ key: 'x1', name: 'メニュー', frame: 'h', expanded: false }, { key: `o${String(order + 2)}`, name: own }];
      return audit(screen, menu(screen), { memory, order, withoutElements: true, debugTiming, placeOf: ({ frame }, now) => (frame === 'h' ? at(now) : 'PAGE') });
    };
    await pageOf(0, '開く甲', place);
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    Object.keys(counts).forEach((name) => { delete counts[name]; });
    const later = await pageOf(1, '開く乙', otherPlace);
    // 主の画面のメニューは、別のページの結果の使い回し。
    expect(later.records.find(({ candidateId, pressTrail }) => candidateId === 'メニュー' && pressTrail === undefined)?.reusedFrom).toBeDefined();
    expect(later.presses.filter((trail) => trail.endsWith('x1'))).toEqual(pressed ? ['o3>x1'] : []);
    const nested = later.records.find(({ candidateId, pressTrail }) => candidateId === 'メニュー' && pressTrail !== undefined);
    expect(nested === undefined).toBe(!pressed);
    expect(counts['REUSED_DECIDED'] ?? 0).toBe(pressed ? 0 : 1);
  });

  // DEF-407（設計書 9 章）: 見出しのある区画の場所は、区画の中で候補より前の、いちばん近い見える見出し 1 つで見分ける。主の画面は scroll の後に読むので、遅れて現れる
  // 部品の見出しが区画に増え、開いた状態では少ない（区画の最初の見出しの段も変わり、B の鍵は外れる）。遅れた見出しが候補の前の見出しを替えなければ同じ場所（押し直さ
  // ない）、候補との間に入るなら別の場所（押す）。
  it.each([
    { scene: 'not between the heading and the button', between: false, pressed: false },
    { scene: 'between the heading and the button', between: true, pressed: true },
  ])('DEF-407: presses again in the opened state a main-screen button of a headed section whose late heading is $scene: $pressed', async ({ between, pressed }) => {
    const memory = new RunAuditMemory();
    const menu: Press = (now, key) => (key === 'x1' ? now.map((element) => (element.key === 'x1' ? { ...element, expanded: !(element.expanded ?? false) } : element))
      : key.startsWith('o') && now.length === 2 ? [...now, { key: 'p9', name: '中' }] : now);
    const placeOf: PlaceOf = (element, now) => {
      const candidates = candidatesOf(now);
      const main = now.length === 2;
      const regionOf = now.map(({ frame }) => (frame === 's' ? 0 : -1));
      const headings = main ? [[3, '遅れて現れた部品'], [2, '区画'], [3, '遅れて現れた部品の続き']] as const : [[2, '区画']] as const;
      const region = { headings, fields: [], ordinals: regionOf.flatMap((at, ordinal) => (at === 0 ? [ordinal] : [])) };
      // 候補の前の、いちばん近い見える見出しの番号（主の画面: 「区画」か、遅れた「続き」）。
      const headingOf = regionOf.map((at) => (at < 0 ? -1 : !main ? 0 : between ? 2 : 1));
      const places = candidatePlacesOf(candidates, { rows: now.map(() => null), windows: { regions: [], regionOf: now.map(() => -1) }, regions: { regions: [region], regionOf, headingOf } });
      return places.get(regionKeyOf(candidates[now.indexOf(element)] ?? BASE)) ?? 'PAGE';
    };
    const pageOf = (order: number, own: string) =>
      audit([{ key: 'x1', name: 'メニュー', frame: 's', expanded: false }, { key: `o${String(order + 2)}`, name: own }], menu, { memory, order, withoutElements: true, placeOf });
    await pageOf(0, '開く甲');
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    const later = await pageOf(1, '開く乙');
    expect(later.records.find(({ candidateId, pressTrail }) => candidateId === 'メニュー' && pressTrail === undefined)?.reusedFrom).toBeDefined();
    expect(later.presses.filter((trail) => trail.endsWith('x1'))).toEqual(pressed ? ['o3>x1'] : []);
  });

  // DEF-415（設計書 10 章）: もう一度見つけられないで終わった主の画面のボタンは、ほかのページの主の画面で押さず、同じ状態と理由の記録を `reusedFrom` つきで残す。
  // 開いた状態の中では「決まった」に数えず、今どおり押す（開いた状態では見つけられる場合がある）。
  it.each(['CANDIDATE_IDENTITY_NOT_REDISCOVERED', 'CANDIDATE_IDENTITY_AMBIGUOUS'] as const)('DEF-415: reuses on another page a main-screen button that ended with %s, and presses it in the opened state', async (reason) => {
    const memory = new RunAuditMemory();
    const menu: Press = (now, key) => (key.startsWith('o') && now.length === 2 ? [...now, { key: 'p9', name: '中' }] : now);
    const pageOf = (order: number, own: string) => audit([{ key: 'x1', name: 'メニュー', frame: 'h' }, { key: `o${String(order + 2)}`, name: own }], menu, {
      memory, order, withoutElements: true, placeOf: ({ frame }) => (frame === 'h' ? 'LANDMARK h' : 'PAGE'), unfound: (key) => (key === 'x1' ? reason : null),
    });
    await pageOf(0, '開く甲');
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    const later = await pageOf(1, '開く乙');
    expect(later.presses.filter((trail) => trail.endsWith('x1'))).toEqual(['o3>x1']);
    const main = later.records.find(({ candidateId, pressTrail }) => candidateId === 'メニュー' && pressTrail === undefined);
    expect([main?.status, main?.reason, main?.reusedFrom !== undefined]).toEqual(['NOT_VERIFIABLE', reason, true]);
  });

  // DEF-395: どのページにもあるヘッダー・フッターのボタンは、本文に同じ名前の物がページごとに違う数あると、DEF-317 の鍵（同じ ID の中の順番と数）が外れる。
  it('DEF-395: reuses the result of another page for a main-screen button of the same header, whatever the number of the same name in the body', async () => {
    const memory = new RunAuditMemory();
    // ヘッダーのメニュー（開閉。VERIFIED）と電話（変化なし。NO_OBSERVABLE_CHANGE）、フッターの電話。本文にも同じ名前の電話とメニューがある。
    const menu: Press = (now, key) => (key.startsWith('m') ? now.map((element) => (element.key === key ? { ...element, expanded: !(element.expanded ?? false) } : element)) : now);
    const pageOf = (order: number, body: number) => {
      const screen: Screen = [
        { key: 'm1', name: 'メニュー', frame: 'h', expanded: false }, { key: 't2', name: '電話で予約', frame: 'h' },
        ...Array.from({ length: body }, (_, at): Element => ({ key: `t${String(at + 10)}`, name: '電話で予約' })),
        ...Array.from({ length: body }, (_, at): Element => ({ key: `m${String(at + 20)}`, name: 'メニュー', expanded: false })),
        { key: 't3', name: '電話で予約', frame: 'f' },
      ];
      return audit(screen, menu, { memory, order, withoutElements: true, placeOf: ({ frame }) => (frame === undefined ? 'PAGE' : `LANDMARK ${frame}`) });
    };
    await pageOf(0, 1);
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    const later = await pageOf(1, 2);
    const mainPresses = later.presses.filter((trail) => !trail.includes('>'));
    // 枠（ヘッダー・フッター）のボタンは押さず、使い回しの印を残す。本文（場所が「ページ」）の物は今のまま押す。
    expect(mainPresses.filter((key) => ['m1', 't2', 't3'].includes(key))).toEqual([]);
    // 2 ページ目の並び: メニューは m1・m20・m21、電話は t2・t10・t11・t3。
    const frameRecords = later.records.filter(({ pressTrail, candidateId, identityOccurrence }) => pressTrail === undefined
      && (candidateId === 'メニュー' ? identityOccurrence?.position === 1 : identityOccurrence?.position === 1 || identityOccurrence?.position === 4));
    expect(frameRecords.map(({ reusedFrom }) => reusedFrom !== undefined)).toEqual([true, true, true]);
    expect(mainPresses.filter((key) => /^[tm][12]\d$/u.test(key))).toHaveLength(4);
  });

  // DEF-411（設計書 8 章）: B の鍵に限り、見出しのある区画は、見出しの文ではなく作り（見出しの段・同じ段の区画の何番目か・中の候補の形の種類）で見分ける。
  it.each([
    { scene: 'the same structure with another heading text', sections: [[2, '二ページ目の見出し']], pressed: false },
    { scene: 'a heading of another level', sections: [[3, '一ページ目の見出し']], pressed: true },
    { scene: 'a section of the same level before it', sections: [[2, '前の区画'], [2, '一ページ目の見出し']], pressed: true },
  ] as const)('DEF-411: reuses on a sibling page a button of a headed section by its structure, in $scene: $pressed', async ({ sections, pressed }) => {
    const memory = new RunAuditMemory();
    const menu: Press = (now, key) => (key === 'm1' ? now.map((element) => (element.key === key ? { ...element, expanded: !(element.expanded ?? false) } : element)) : now);
    const pageOf = (order: number, headings: readonly (readonly [number, string])[]) => {
      // 最後の区画の中に、開閉のメニューと詳しく。前の区画には別の名前のボタン。本文（区画の外）にはページごとに違う数の同じ名前のメニュー（DEF-317 の鍵が外れる）。
      const screen: Screen = [
        ...headings.slice(0, -1).map((_heading, at): Element => ({ key: `p${String(at + 30)}`, name: `前の${String(at)}`, frame: String(at) })),
        { key: 'm1', name: 'メニュー', frame: String(headings.length - 1), expanded: false },
        { key: 'd2', name: '詳しく', frame: String(headings.length - 1) },
        ...Array.from({ length: order + 1 }, (_, at): Element => ({ key: `m${String(at + 20)}`, name: 'メニュー', expanded: false })),
      ];
      const placeOf: PlaceOf = (element, now) => {
        const candidates = candidatesOf(now);
        const regionOf = now.map(({ frame }) => (frame === undefined ? -1 : Number(frame)));
        const regions = headings.map((heading, at) => ({ headings: [heading], fields: [], ordinals: regionOf.flatMap((region, ordinal) => (region === at ? [ordinal] : [])) }));
        const places = candidatePlacesOf(candidates, { rows: now.map(() => null), windows: { regions: [], regionOf: now.map(() => -1) }, regions: { regions, regionOf } });
        return places.get(regionKeyOf(candidates[now.indexOf(element)] ?? BASE)) ?? 'PAGE';
      };
      return audit(screen, menu, { memory, order, withoutElements: true, placeOf });
    };
    await pageOf(0, [[2, '一ページ目の見出し']]);
    memory.confirm({ pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null });
    const later = await pageOf(1, sections);
    expect(later.presses.filter((trail) => trail === 'm1')).toEqual(pressed ? ['m1'] : []);
    expect(later.records.find(({ candidateId, pressTrail }) => candidateId === 'メニュー' && pressTrail === undefined)?.reusedFrom !== undefined).toBe(!pressed);
  });

  it('DEF-411: keeps the heading text in the key of a page (A), and the structure only in the key across pages (B)', () => {
    const candidates = [BASE];
    const placeIn = (heading: readonly [number, string]): ReadonlyMap<string, string> => candidatePlacesOf(candidates, {
      rows: [null], windows: { regions: [], regionOf: [-1] }, regions: { regions: [{ headings: [heading], fields: [], ordinals: [0] }], regionOf: [0] },
    });
    const scopeOf = (heading: readonly [number, string]) => ({ trail: [], candidates, places: placeIn(heading) });
    expect(pagePressKeyOf(scopeOf([2, '甲']), BASE)).not.toBe(pagePressKeyOf(scopeOf([2, '乙']), BASE));
    expect(sharedPressKeyOf('desktop', scopeOf([2, '甲']), BASE)?.key).toBe(sharedPressKeyOf('desktop', scopeOf([2, '乙']), BASE)?.key);
    expect(sharedPressKeyOf('desktop', scopeOf([2, '甲']), BASE)?.key).not.toBe(sharedPressKeyOf('desktop', scopeOf([3, '甲']), BASE)?.key);
    expect(sharedPressKeyOf('desktop', scopeOf([2, '甲']), BASE)?.kind).toBe('REGION');
    // 中の候補の形の種類が違えば、別の区画。
    const link = { ...BASE, candidateId: 'l', ordinal: 1, tagName: 'a', hrefKind: 'SAME_ORIGIN_HTTP' as const, href: 'https://site.test/a' };
    const withLink = { trail: [], candidates: [BASE, link], places: candidatePlacesOf([BASE, link], {
      rows: [null, null], windows: { regions: [], regionOf: [-1, -1] }, regions: { regions: [{ headings: [[2, '甲']], fields: [], ordinals: [0, 1] }], regionOf: [0, 0] },
    }) };
    expect(sharedPressKeyOf('desktop', withLink, BASE)?.key).not.toBe(sharedPressKeyOf('desktop', scopeOf([2, '甲']), BASE)?.key);
  });

  it('5: reuses only as many results as the first page decided, of the decided kinds, with the identity of this page', () => {
    const memory = new RunAuditMemory();
    const first = { pageId: 'PAGE-000001' as PageId, order: 0, pass: 1, revisit: null };
    const second = { ...first, pageId: 'PAGE-000002' as PageId, order: 1 };
    const source = (evidenceId: string) => ({ pageId: first.pageId, evidenceId, payload: verifiedInteraction('x') }) as never;
    memory.recordDecidedInteraction('k', source('EVD-000001'), first);
    memory.recordDecidedInteraction('k', source('EVD-000002'), first);
    expect([0, 1, 2].map((occurrence) => memory.decidedInteraction('k', second, occurrence)?.evidenceId ?? null)).toEqual(['EVD-000001', 'EVD-000002', null]);
    const unchanged = { status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE' };
    const sharedOf = (change: object): boolean => sharedAcrossPages({ ...verifiedInteraction('x'), ...change });
    expect([sharedOf({}), sharedOf(unchanged)]).toEqual([true, true]);
    expect([
      sharedOf({ status: 'REJECTED_UNSAFE', reason: 'AI_ACTION_SKIPPED' }), sharedOf({ ...unchanged, reason: 'RETAINED_IDENTITY_LOST' }),
      sharedOf({ ...unchanged, reason: 'TARGET_COVERED_BY_OTHER' }), sharedOf({ ...unchanged, reusedFrom: { pageId: 'PAGE-000009', evidenceId: 'EVD-000009' } }),
      sharedOf({ ...unchanged, observedIn: { evidenceId: 'EVD-000009' } }),
    ]).toEqual([false, false, false, false, false]);
    const scopeOf = (place: string) => ({ trail: [], candidates: [BASE], places: new Map([[regionKeyOf(BASE), place]]) });
    expect(sharedPressKeyOf('desktop', scopeOf('PAGE'), BASE)).toBeNull();
    // REV-390 の I-2（案 甲）: 小窓の中の候補も使い回さない。
    expect(sharedPressKeyOf('desktop', scopeOf('WINDOW x'), BASE)).toBeNull();
    expect(sharedPressKeyOf('desktop', scopeOf('ROW x'), BASE)?.kind).toBe('ROW');
    expect(sharedPressKeyOf('mobile', scopeOf('ROW x'), BASE)?.key).not.toBe(sharedPressKeyOf('desktop', scopeOf('ROW x'), BASE)?.key);
  });

  it('does not count the checks whose pressed element was lost, or the VERIFIED of another page except on the main screen out of a window (DEF-405)', () => {
    const decidedOf = (change: object, place = 'PAGE', trail: readonly { readonly candidateId: string; readonly ordinal: number }[] = []): string | null => {
      const scope = { trail, candidates: [BASE], places: new Map([[regionKeyOf(BASE), place]]) };
      const payload = { ...verifiedInteraction(BASE.candidateId), ...(trail.length === 0 ? {} : { pressTrail: trail }), ...change };
      const presses = new PageDecidedPresses([{ type: 'interaction', evidenceId: 'EVD-000001', payload } as unknown as EvidenceRecord]);
      presses.addScope(scope);
      const verdict = presses.decidedAmong(scope, new Set([BASE])).get(BASE);
      return verdict === undefined ? null : verdict.reused ? 'REUSED' : 'HERE';
    };
    const reusedFrom = { pageId: 'PAGE-000009', evidenceId: 'EVD-000009' };
    const unchanged = { status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE' };
    expect([decidedOf({}), decidedOf(unchanged), decidedOf({ ...unchanged, reusedFrom })]).toEqual(['HERE', 'HERE', 'HERE']);
    expect([decidedOf({ reusedFrom }), decidedOf({ reusedFrom }, 'LANDMARK h')]).toEqual(['REUSED', 'REUSED']);
    expect([
      decidedOf({ reusedFrom }, 'WINDOW h'), decidedOf({ reusedFrom }, 'PAGE', [{ candidateId: 'o', ordinal: 9 }]),
      decidedOf({ ...unchanged, reason: 'RETAINED_IDENTITY_LOST' }), decidedOf({ ...unchanged, reason: 'TARGET_COVERED_BY_OTHER' }),
      decidedOf({ ...unchanged, reason: 'TARGET_COVERED_BY_OTHER', reusedFrom }),
    ]).toEqual([null, null, null, null, null]);
  });

  it('DEF-398: names the parts of the key by digests, and the part that differed from the decided check of the same identity', () => {
    const at = (place: string | null, candidate = BASE): ReadonlyMap<string, string> | null => (place === null ? null : new Map([[regionKeyOf(candidate), place]]));
    const presses = new PageDecidedPresses([{ type: 'interaction', evidenceId: 'EVD-000001', payload: verifiedInteraction(BASE.candidateId) } as unknown as EvidenceRecord]);
    presses.addScope({ trail: [], candidates: [BASE], places: at('ROW sha256:aa') });
    const explain = (change: Partial<InteractionCandidate>, place: string | null, branch?: 'GROUP_ONCE', loadedControls?: ReadonlySet<string>) => {
      const candidate = { ...BASE, ...change };
      return presses.explain({ trail: [{ candidateId: 'o', ordinal: 9 }], candidates: [candidate], places: at(place, candidate), loadedControls }, candidate, branch);
    };
    const same = explain({}, 'ROW sha256:aa');
    expect(same).toMatchObject({ place: 'ROW', decided: 'DECIDED_BUT_PRESSED', branch: 'COUNT_USED' });
    expect([same['id'], same['facts'], same['placeDigest']].map((digest) => digest?.length)).toEqual([12, 12, 8]);
    expect(JSON.stringify(same)).toMatch(/^[^x]*$/u);
    expect(explain({}, 'ROW sha256:aa', 'GROUP_ONCE')['branch']).toBe('GROUP_ONCE');
    expect([
      explain({ ariaExpanded: 'true' }, 'ROW sha256:aa'), explain({}, 'REGION sha256:aa'), explain({}, 'ROW sha256:bb'), explain({ ariaExpanded: 'true' }, 'ROW sha256:bb'),
      explain({ candidateId: 'y' }, 'ROW sha256:aa'), explain({ ariaControls: ':r1:', controlledContentDigest: null }, 'ROW sha256:aa', undefined, new Set()),
    ].map(({ decided }) => decided)).toEqual(['FACTS', 'PLACE_KIND', 'PLACE_DIGEST', 'FACTS:PLACE_DIGEST', 'NOT_DECIDED_YET', 'CONTENT_UNKNOWN']);
    const unread = explain({}, null);
    expect([unread['place'], unread['placeDigest'], unread['decided']]).toEqual(['UNREAD', undefined, 'UNREAD']);
  });

  // DEF-407（記録だけ）: 場所の digest だけが違って押したときは、比べた主の画面の場所と、この状態の場所を並べる（REGION は、見えた見出しの数と段の並びの digest。文は書かない）。
  it('DEF-407: writes the place of the main screen it was compared with, and for a region the number and the levels of the visible headings', () => {
    const regionOf = (headings: readonly (readonly [number, string])[]): ReadonlyMap<string, string> => candidatePlacesOf([BASE], {
      rows: [null], windows: { regions: [], regionOf: [-1] }, regions: { regions: [{ headings, fields: [], ordinals: [0] }], regionOf: [0] },
    });
    const presses = new PageDecidedPresses([{ type: 'interaction', evidenceId: 'EVD-000001', payload: verifiedInteraction(BASE.candidateId) } as unknown as EvidenceRecord]);
    presses.addScope({ trail: [], candidates: [BASE], places: regionOf([[2, '見出し甲'], [3, '見出し乙']]) });
    const opened = (headings: readonly (readonly [number, string])[]) =>
      presses.explain({ trail: [{ candidateId: 'o', ordinal: 9 }], candidates: [BASE], places: regionOf(headings) }, BASE);
    const differs = opened([[2, '見出し甲']]);
    expect(differs).toMatchObject({ decided: 'PLACE_DIGEST', place: 'REGION', headings: '1', mainPlace: 'REGION', mainHeadings: '2' });
    expect([differs['mainPlaceDigest'], differs['levels'], differs['mainLevels']].map((digest) => digest?.length)).toEqual([8, 8, 8]);
    expect(differs['mainPlaceDigest']).not.toBe(differs['placeDigest']);
    expect(differs['mainLevels']).not.toBe(differs['levels']);
    // 段が同じで文だけ違えば、段の並びの digest は同じ。
    expect(opened([[2, '見出し丙'], [3, '見出し乙']])).toMatchObject({ decided: 'PLACE_DIGEST', headings: '2', levels: differs['mainLevels'] });
    expect(JSON.stringify(differs)).not.toMatch(/[ぁ-んァ-ヶ一-龠]/u);
    // 鍵が同じなら、主の画面の場所は書かない。
    expect(opened([[2, '見出し甲'], [3, '見出し乙']])).not.toHaveProperty('mainPlace');
  });

  it('names the place by the open window, else by the row or the headed region, else the page', () => {
    const none = { regions: [], regionOf: [-1] };
    const around = (region: { readonly headings?: readonly (readonly [number, string])[]; readonly ordinals?: readonly number[] }) => ({ regions: [{ headings: [], fields: [], ordinals: [0], ...region }], regionOf: [0] });
    const placeOf = (facts: Partial<Parameters<typeof candidatePlacesOf>[1]>): string | undefined =>
      candidatePlacesOf([BASE], { rows: [null], windows: none, regions: none, ...facts }).get(regionKeyOf(BASE));
    expect(placeOf({})).toBe('PAGE');
    expect(placeOf({ rows: [[]] })).toBe('PAGE');
    const region = around({ headings: [[2, '段 1']] });
    expect(placeOf({ regions: region })).toMatch(/^REGION sha256:/u);
    // 見出しと行の文は、数字の違いも別の場所にする（段が進んだ画面を押す）。
    expect(placeOf({ regions: around({ headings: [[2, '段 2']] }) })).not.toBe(placeOf({ regions: region }));
    expect(placeOf({ rows: [['品 1']], regions: region })).toMatch(/^ROW sha256:/u);
    expect(placeOf({ rows: [['品 1']] })).not.toBe(placeOf({ rows: [['品 2']] }));
    const window = around({ headings: [[2, '窓']] });
    expect(placeOf({ rows: [['品 1']], regions: region, windows: window })).toBe(placeOf({ windows: window }));
    expect(placeOf({ windows: around({ headings: [[2, '別の窓']] }) })).not.toBe(placeOf({ windows: window }));
    expect(placeOf({ windows: around({ headings: [[2, '窓']], ordinals: [] }) })).not.toBe(placeOf({ windows: window }));
  });

  it('names a button by its identity, its facts and its place, whatever its order and number; unknown places and contents have no name', () => {
    const keyOf = (change: Partial<InteractionCandidate> = {}, place: string | null = 'PAGE', loadedControls?: ReadonlySet<string>): string | null => {
      const candidate = { ...BASE, ...change };
      return pagePressKeyOf({ trail: [], candidates: [candidate], places: place === null ? null : new Map([[regionKeyOf(candidate), place]]), loadedControls }, candidate);
    };
    expect(keyOf({ ordinal: 7, identityOccurrence: { position: 2, count: 3 }, boundingBox: { ...BASE.boundingBox, y: 5 } })).toBe(keyOf());
    for (const change of [
      { candidateId: 'y' }, { ariaExpanded: 'true' }, { ariaSelected: 'true' }, { visible: false }, { disabled: true }, { controlledVisible: true }, { controlledContentDigest: `sha256:${'1'.repeat(64)}` },
    ]) {
      expect(keyOf(change), JSON.stringify(change)).not.toBe(keyOf());
    }
    expect(keyOf({}, 'ROW a')).not.toBe(keyOf());
    expect(keyOf({}, null)).toBeNull();
    // 押した後に現れた、開く中身の分からない物（DEF-335 の I-1）。
    expect(keyOf({ ariaControls: ':r1:', controlledContentDigest: null }, 'PAGE', new Set())).toBeNull();
    expect(keyOf({ ariaControls: ':r1:', controlledContentDigest: null }, 'PAGE', new Set([':r1:']))).not.toBeNull();
  });

  it('writes why nothing was pressed', async () => {
    const counts: Record<string, number> = {};
    const debugTiming: DebugTimingLog = {
      enabled: true, flush: async () => undefined, measure: async (_point, _scope, work) => await work(),
      record: (build) => {
        const { point, counts: row } = build();
        if (point === 'AUDIT_PRESS_LEFT_OUT') for (const [name, value] of Object.entries(row ?? {})) counts[name] = (counts[name] ?? 0) + value;
      },
    };
    await audit([...DISCLOSURES(3), { key: 'c9', name: '覆' }], toggle, { withoutElements: true, placeOf: PAGE, failing: (key) => key === 'c9', debugTiming });
    await audit([{ key: 'm1', name: '開く' }], adds({ m1: [{ key: 'n2', name: '甲' }, { key: 'n3', name: '乙' }] }), { lost: () => 'press 1/1 CANDIDATE_MISSING x', debugTiming });
    expect(counts).toMatchObject({ PAGE_DECIDED: expect.any(Number), COVERED_READ: expect.any(Number), TRAIL_FIRST_PRESS_LOST: 2 });
  });
});

describe('DEF-374: the candidates a press left unchanged', () => {
  const A = { ...BASE, candidateId: 'a', identityOccurrence: { position: 1, count: 2 } };
  const of = (candidates: readonly InteractionCandidate[], elementIds: readonly number[]): InteractionCandidateElements => ({ candidates, elementIds });

  it('is the same element with the same facts, whatever the order and the number of the same identity', () => {
    const after = { ...A, ordinal: 4, identityOccurrence: undefined as never, boundingBox: { ...BASE.boundingBox, y: 90, top: 90, bottom: 100 } };
    expect(unchangedCandidatesOf(of([A], [7]), of([after], [7]), 1)).toEqual([{ after, before: A }]);
    expect(unchangedCandidatesOf(of([A], [7]), of([after], [8]), 1)).toEqual([]);
    // 押した要素そのものは、事実が変わらなくても入れない。
    expect(unchangedCandidatesOf(of([A], [7]), of([after], [7]), 7)).toEqual([]);
  });

  it.each([
    { candidateId: 'b' }, { role: 'tab' }, { accessibleName: 'y' }, { visible: false }, { disabled: true }, { ariaExpanded: 'true' }, { ariaSelected: 'true' },
    { href: 'https://site.test/' }, { ariaControls: 'p' }, { controlledVisible: true }, { controlledHidden: true }, { controlledContentDigest: `sha256:${'1'.repeat(64)}` },
    { aiAction: true }, { destructiveAction: true },
  ] as readonly Partial<InteractionCandidate>[])('is not a candidate whose facts changed: %o', (change) => {
    expect(unchangedCandidatesOf(of([A], [7]), of([{ ...A, ...change }], [7]), 1)).toEqual([]);
  });

  it('is nothing when the elements could not be read, or the numbers are not one to one', () => {
    expect(unchangedCandidatesOf(null, of([A], [7]), 1)).toEqual([]);
    expect(unchangedCandidatesOf(of([A], [7]), null, 1)).toEqual([]);
    expect(unchangedCandidatesOf(of([A], [7]), of([A], [7]), null)).toEqual([]);
    expect(unchangedCandidatesOf(of([A, A], [7, 7]), of([A], [7]), 1)).toEqual([]);
  });

  it('names a choosing press only in the frame of the pressed element, with a changed fact or choice and no grown candidate', () => {
    const choice = { ...A, candidateId: 'choice' };
    const beforeElements = of([choice, A], [0, 1]);
    const change = { text: false, frameState: false, pressedFrame: true, pressedClasses: false };
    const surroundingsOf = (after: readonly InteractionCandidate[], ids: readonly number[], own: Partial<typeof change>) =>
      unchangedCandidatesOf(beforeElements, { ...of(after, ids), changes: after.map(() => ({ ...change, ...own })) }, 0).find(({ after: found }) => found === A)?.surroundings;
    const renamed = { ...choice, accessibleName: 'chosen' };
    expect(surroundingsOf([renamed, A], [0, 1], {})).toEqual({ text: false, chosen: true, pressedClasses: false, pressed: choice });
    expect(surroundingsOf([choice, A], [0, 1], { frameState: true })?.chosen).toBe(true);
    expect(surroundingsOf([choice, A], [0, 1], {})).toBeUndefined();
    expect(surroundingsOf([renamed, A], [0, 1], { pressedFrame: false })).toBeUndefined();
    // 足されただけの候補（外すボタンなど）は数えない。押した物が開いた先に現れた候補（`grown`）があれば、選んだ押下でない。
    expect(surroundingsOf([renamed, A, { ...A, candidateId: 'new' }], [0, 1, -3], {})?.chosen).toBe(true);
    expect(unchangedCandidatesOf(beforeElements, { ...of([renamed, A], [0, 1]), changes: [change, change], grown: true }, 0)[0]?.surroundings).toBeUndefined();
    expect(surroundingsOf([choice, A], [0, 1], { text: true, pressedFrame: false })?.text).toBe(true);
  });

  it('presses an unchanged candidate whose surroundings changed, of another group, once in a trail', () => {
    const verdict = { decided: true, reason: 'VERIFIED', repeated: false };
    const splitOf = (surroundings: { readonly text?: boolean; readonly chosen?: boolean; readonly pressedClasses?: boolean; readonly pressed?: InteractionCandidate }, afterAffected = false) =>
      openedCandidatesToPress({
        candidates: [A], unchanged: [{ after: A, before: A, surroundings: { text: false, chosen: false, pressedClasses: true, pressed: BASE, ...surroundings } }],
        verdictOf: () => verdict, afterAffected,
      }).affected.length;
    expect(splitOf({ text: true })).toBe(1);
    expect(splitOf({ chosen: true })).toBe(0);
    expect(splitOf({ chosen: true, pressedClasses: false })).toBe(1);
    expect(splitOf({ chosen: true, pressed: { ...BASE, role: 'option' } })).toBe(1);
    expect(splitOf({ text: true }, true)).toBe(0);
    expect(splitOf({ chosen: true, pressedClasses: false }, true)).toBe(0);
  });

  it.each([
    ['TARGET_COVERED_BY_OTHER', 'TARGET_OUTSIDE_VIEWPORT'], ['TARGET_OUTSIDE_VIEWPORT', 'TARGET_COVERED_BY_OTHER'],
  ] as const)('calls a candidate that could not be pressed (%s) repeated only when it is read as still so', (reason, other) => {
    const verdict = { decided: false, reason: `NOT_VERIFIABLE ${reason}`, repeated: true };
    const leftOf = (stillCovered?: typeof reason | typeof other): number => openedCandidatesToPress({
      candidates: [A], unchanged: [{ after: A, before: A, ...(stillCovered === undefined ? {} : { stillCovered }) }], verdictOf: () => verdict, afterAffected: false,
    }).left.length;
    expect(leftOf()).toBe(0);
    expect(leftOf(other)).toBe(0);
    expect(leftOf(reason)).toBe(1);
  });

  it.each(['TARGET_COVERED_BY_OTHER', 'TARGET_OUTSIDE_VIEWPORT'] as const)('reads again in a deeper state a candidate whose main check ended by %s', (reason) => {
    const { candidateId } = A;
    const mainChecks = [{ candidateId, identityOccurrence: A.identityOccurrence, reason }, { candidateId, identityOccurrence: A.identityOccurrence, reason }] as unknown as readonly InteractionEvidence[];
    const unchanged = [{ after: A, before: A }];
    expect(coveredCandidatesToRead({ trailLength: 2, unchanged, mainChecks })).toEqual([{ candidate: A, reason }]);
    expect(coveredCandidatesToRead({ trailLength: 1, unchanged, mainChecks })).toEqual([]);
    expect(INTERACTION_NOT_VERIFIABLE_REASONS[reason]).toBe('OBSERVED_NO_CHANGE');
    expect(interactionResultDecided({ status: 'NOT_VERIFIABLE', reason, lifecycle: { reason: null } as InteractionAuditResult['lifecycle'], safety: { invariantViolationCount: 0 } })).toBe(false);
  });

  it('leaves out only the candidate of the same place and facts whose parent check is decided or repeats', () => {
    const unchanged = [{ after: A, before: A }];
    const decided = { decided: true, reason: 'VERIFIED', repeated: false };
    const leftOf = (candidate: InteractionCandidate, verdict: typeof decided | null): number =>
      openedCandidatesToPress({ candidates: [candidate], unchanged, verdictOf: () => verdict, afterAffected: false }).left.length;
    expect(leftOf(A, decided)).toBe(1);
    expect(leftOf(A, { ...decided, decided: false, repeated: true })).toBe(1);
    expect(leftOf(A, { ...decided, decided: false })).toBe(0);
    expect(leftOf(A, null)).toBe(0);
    expect(leftOf({ ...A, ordinal: 9 }, decided)).toBe(0);
    expect(leftOf({ ...A, visible: false }, decided)).toBe(0);
  });
});
