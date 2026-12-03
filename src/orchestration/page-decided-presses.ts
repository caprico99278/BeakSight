/**
 * DEF-390（設計書 `doc/design/2026-12-02-beaksight-def-390-press-once-per-page-design.md` 2 章の 1）: 同じページ・同じビューポートで結果の決まった確かめの数を、鍵（候補の
 * ID・事実・場所）ごとに持つ。主の画面とどの開いた状態の確かめも、記録（`interaction` の Evidence）から作る。
 */
import type { EvidenceRecord, ViewportProfile } from '../core/contracts.js';
import { createSha256Fingerprint } from '../core/ids.js';
import type { InteractionEvidence } from '../core/evidence-types.js';
import { sameInteractionIdentity } from '../interaction/discover-candidates.js';
import { interactionRediscoveryLost, interactionResultDecided, passiveRejectedInteractionResult, type InteractionPressStep } from '../interaction/isolated-auditor.js';
import {
  interactionStateFactsOf, PAGE_PLACE, placeKindOf, regionHeadingsNoteOf, regionKeyOf, regionLayoutOf, textPlaceOf, WINDOW_PLACE_PREFIX,
} from '../interaction/trail-replay.js';
import { compareCodeUnits } from '../core/text.js';
import type { InteractionCandidate } from '../safety/interaction-policy.js';
import { candidateShapeOf } from './audit-page-structure.js';
import type { OpenedCandidateVerdict } from './opened-state.js';

/** 主の画面（`trail` は空）か、1 つの開いた状態の、見つけた候補。 */
export interface PressScope {
  readonly trail: readonly InteractionPressStep[];
  readonly candidates: readonly InteractionCandidate[];
  /** 候補の鍵（`regionKeyOf`）から、場所（読めなければ `null`）。 */
  readonly places: ReadonlyMap<string, string> | null;
  /** 読み込んだときからあった、開く中身の分からない候補の `aria-controls`（主の画面は、すべて読み込んだときからあるので渡さない）。 */
  readonly loadedControls?: ReadonlySet<string> | undefined;
}

/**
 * 候補の鍵（判定はここだけ）。順番と数は入れない（描き直すサイトで変わる）。場所を読めない・押した後に現れて開く中身が分からない（DEF-335 の I-1: 同じ ID でも別の
 * 物でありうる）候補は `null`（省かない）。
 */
export function pagePressKeyOf({ places, loadedControls }: PressScope, candidate: InteractionCandidate): string | null {
  const place = places?.get(regionKeyOf(candidate));
  const contentKnown = candidate.controlledContentDigest !== null || loadedControls === undefined
    || (candidate.ariaControls !== null && loadedControls.has(candidate.ariaControls));
  return place === undefined || !contentKnown ? null : pressKeyAt(candidate, textPlaceOf(place));
}

/** 候補の識別・事実と、場所から作る鍵の形（A・B で共通）。 */
const pressKeyAt = (candidate: InteractionCandidate, place: string): string =>
  JSON.stringify([candidate.candidateId, interactionStateFactsOf(candidate), candidate.controlledContentDigest ?? null, place]);

/** DEF-411: 区画の作りの場所の頭（B の鍵だけ）。 */
const REGION_LAYOUT_PLACE_PREFIX = 'REGION_LAYOUT ';

/** DEF-411: 状態ごとの、区画の作り（`regionLayoutOf`）から、B の鍵の場所（作りと、中の候補の形の種類の集合の digest）。 */
const layoutPlaces = new WeakMap<PressScope, Map<string, string>>();

/**
 * DEF-411（設計書 8 章）: B の鍵の場所。見出しのある区画は、見出しの文の代わりに、区画の作り（見出しの段・同じ段の区画の何番目か）と、区画の中の候補の形の種類の
 * 集合で作る。作りのない場所は A と同じ。
 */
const sharedPlaceOf = (scope: PressScope, place: string): string => {
  const layout = regionLayoutOf(place);
  if (layout === null) {
    return textPlaceOf(place);
  }
  const known = layoutPlaces.get(scope) ?? new Map<string, string>();
  layoutPlaces.set(scope, known);
  const cached = known.get(layout);
  if (cached !== undefined) {
    return cached;
  }
  const shapes = [...new Set(scope.candidates.flatMap((other) => {
    const own = scope.places?.get(regionKeyOf(other));
    return own !== undefined && regionLayoutOf(own) === layout ? [candidateShapeOf(other)] : [];
  }))].sort(compareCodeUnits);
  const shared = `${REGION_LAYOUT_PLACE_PREFIX}${createSha256Fingerprint(JSON.stringify([layout, shapes]))}`;
  known.set(layout, shared);
  return shared;
};

/**
 * この画面で確かめて結果が決まった記録か。別の画面の VERIFIED の使い回しは、この画面で一度も開いていないので入れない（DEF-331 と同じ）。押した物が消えたもの
 * （`RETAINED_IDENTITY_LOST`）は、開いた先を見ていないので入れない（設計書 1 章の「決まらない」の数え方。別の状態で消えずに開くことがある）。
 */
const decidedHere = (check: InteractionEvidence): boolean => interactionResultDecided({ ...check, safety: { invariantViolationCount: 0 } })
  && check.reason !== 'RETAINED_IDENTITY_LOST' && (check.reusedFrom === undefined || check.status !== 'VERIFIED');

/**
 * DEF-405（設計書 7 章の末尾。ユーザーの判断）: 主の画面の、別のページの結果の使い回しで決まった記録（`decidedHere` に入らない物）。開いた状態の中の同じ鍵の候補は、
 * このページで決まった物として押さない（DEF-331 の (b) の例外をこの場合だけ外す）。小窓の中の候補は、B を使わない決まり（REV-390 の I-2）のまま、入れない。
 */
const reusedOnMainScreen = (check: InteractionEvidence, place: string | undefined): boolean => !decidedHere(check) && check.pressTrail === undefined
  && check.reusedFrom !== undefined && check.reason !== 'RETAINED_IDENTITY_LOST' && interactionResultDecided({ ...check, safety: { invariantViolationCount: 0 } })
  && place !== undefined && !place.startsWith(WINDOW_PLACE_PREFIX);

/** このページで決まった確かめの結果（`reused` は、主の画面の別のページの結果の使い回しだけで決まった鍵。DEF-405）。 */
export interface PageDecidedVerdict extends OpenedCandidateVerdict {
  readonly reused: boolean;
}

/**
 * 5 章（条件つきの B）: ほかのページの結果を使い回す鍵（ビューポートと、このページの鍵）。場所が「ページ」・読めない候補は `null`（使い回さない）。鍵の形はここだけ。
 */
export function sharedPressKeyOf(viewport: ViewportProfile, scope: PressScope, candidate: InteractionCandidate): { readonly key: string; readonly kind: string } | null {
  const place = scope.places?.get(regionKeyOf(candidate));
  const key = pagePressKeyOf(scope, candidate);
  // REV-390 の I-2（案 甲）: 小窓の中の候補は使い回さない（中身はページで変わり、押す前の形と文では見分けられない。小窓の中は A だけ）。
  return place === undefined || place === PAGE_PLACE || place.startsWith(WINDOW_PLACE_PREFIX) || key === null || passiveRejectedInteractionResult(candidate) !== null ? null
    : { key: JSON.stringify(['INTERACTION_PLACE', viewport, pressKeyAt(candidate, sharedPlaceOf(scope, place))]), kind: placeKindOf(place) };
}

/** 5 章の 3: ほかのページで使い回してよい記録か（このページで決まった物のうち、変化を見たか、押して変化がないと決まった物。使い回し・点呼の記録は元にしない）。 */
export const sharedAcrossPages = (check: InteractionEvidence): boolean => decidedHere(check) && check.reusedFrom === undefined && check.observedIn === undefined
  && (check.status === 'VERIFIED' || check.reason === 'NO_OBSERVABLE_CHANGE');

/**
 * DEF-415（設計書 10 章）: 主の画面の候補が、もう一度見つけられないで終わった記録（使い回し・点呼の記録は元にしない）。ほかのページの主の画面の候補だけが使い回す
 * （開いた状態の中の候補は、見つけられる場合があるので、今どおり押す）。
 */
export const sharedOnMainScreenOnly = (check: InteractionEvidence): boolean => check.pressTrail === undefined && check.reusedFrom === undefined
  && check.observedIn === undefined && interactionRediscoveryLost({ ...check, safety: { invariantViolationCount: 0 } });

/** DEF-415: 5 章の鍵（`sharedPressKeyOf`）から、主の画面の候補だけが引く鍵（`sharedOnMainScreenOnly` の記録を覚える。鍵の形はここだけ）。 */
export const mainScreenOnlyKeyOf = (sharedKey: string): string => JSON.stringify(['MAIN_SCREEN_ONLY', sharedKey]);

/** DEF-399（設計書 7 章）:押下で変わったかを見る、要素自身の事実（開閉・選択・制御先の見え方・名前。押下の印は候補が持たないので見ない）。 */
const OWN_FACT_FIELDS = ['candidateId', 'accessibleName', 'ariaExpanded', 'ariaSelected', 'controlledVisible', 'controlledHidden'] as const;

/**
 * 開いた状態の候補のうち、その状態を開いた（直前に押した）要素そのもの。省かない（案 乙。同じボタンで続きが出る画面を失わない）。`after` は、押した後のその要素。番号が変わって
 * 見分けられなければ、同じ ID の物すべて（判定はここだけ）。DEF-399: その押下で自身の事実が変わった（`pressed` と `after` で違う）なら、ない（A の鍵で決める）。
 */
export function pressedElementsIn(
  candidates: readonly InteractionCandidate[], state: { readonly pressed: InteractionCandidate; readonly after: InteractionCandidate | null } | undefined,
): readonly InteractionCandidate[] {
  const after = state?.after ?? null;
  if (state !== undefined && after !== null && OWN_FACT_FIELDS.some((field) => state.pressed[field] !== after[field])) {
    return [];
  }
  const sameId = candidates.filter(({ candidateId }) => candidateId === after?.candidateId);
  const own = sameId.filter(({ ordinal }) => ordinal === after?.ordinal);
  return own.length > 0 ? own : sameId;
}

/** DEF-398: 場所を読めなかった候補の、場所の種類（測りの記録の語）。 */
export const UNREAD_PLACE_KIND = 'UNREAD';

/**
 * DEF-398: 同じ識別の決まった確かめと比べた結果の閉じた一覧（違った部品は `:` で結ぶ）。`UNREAD`・`CONTENT_UNKNOWN` は、この候補の鍵がない（省けない）わけ。
 */
export const PAGE_KEY_DECISIONS = Object.freeze(['UNREAD', 'CONTENT_UNKNOWN', 'NOT_DECIDED_YET', 'DECIDED_BUT_PRESSED', 'FACTS', 'PLACE_KIND', 'PLACE_DIGEST'] as const);

/** DEF-398: 鍵の同じ確かめが決まっていたのに押した枝（主の画面・groupOnce・直前に押した要素・決まった数を使い切った）。 */
export const PAGE_KEY_PRESS_BRANCHES = Object.freeze(['MAIN', 'GROUP_ONCE', 'PRESSED_ELEMENT', 'COUNT_USED'] as const);
export type PageKeyPressBranch = (typeof PAGE_KEY_PRESS_BRANCHES)[number];

/** DEF-398: 文字の digest の先頭（測りの記録の印。元の文字は書かない）。 */
export const shortDigestOf = (text: string, length: number): string => createSha256Fingerprint(text).replace(/^[^:]*:/u, '').slice(0, length);

/** DEF-398: 鍵（`pagePressKeyOf`）の部品の digest。 */
interface PagePressParts {
  readonly id: string;
  readonly facts: string;
  readonly place: string;
  readonly placeDigest?: string;
  /** DEF-407: 見出しのある区画なら、見えた見出しの数と段の並びの digest。 */
  readonly headings?: string;
  readonly levels?: string;
}

const pagePressPartsOf = ({ places }: PressScope, candidate: InteractionCandidate): PagePressParts => {
  const read = places?.get(regionKeyOf(candidate));
  // DEF-411: A の鍵と同じ場所（区画の作りの部分と、DEF-407 の記録の印を除く）。
  const place = read === undefined ? undefined : textPlaceOf(read);
  const headings = read === undefined ? null : regionHeadingsNoteOf(read);
  return {
    id: shortDigestOf(candidate.candidateId, 12),
    facts: shortDigestOf(JSON.stringify([interactionStateFactsOf(candidate), candidate.controlledContentDigest ?? null]), 12),
    place: place === undefined ? UNREAD_PLACE_KIND : placeKindOf(place),
    ...(place === undefined ? {} : { placeDigest: shortDigestOf(place, 8) }),
    ...(headings === null ? {} : { headings: headings.count, levels: shortDigestOf(headings.levels, 8) }),
  };
};

/** DEF-407: 場所の digest だけが違ったときの、比べた主の画面の場所（種類・digest・REGION なら見出しの数と段の並び）。 */
const mainPlaceOf = ({ place, placeDigest, headings, levels }: PagePressParts): Readonly<Record<string, string>> => ({
  mainPlace: place,
  ...(placeDigest === undefined ? {} : { mainPlaceDigest: placeDigest }),
  ...(headings === undefined ? {} : { mainHeadings: headings }),
  ...(levels === undefined ? {} : { mainLevels: levels }),
});

const differingPartsOf = (own: PagePressParts, other: PagePressParts): readonly string[] => [
  ...(own.facts === other.facts ? [] : ['FACTS']),
  ...(own.place !== other.place ? ['PLACE_KIND'] : own.placeDigest === other.placeDigest ? [] : ['PLACE_DIGEST']),
];

export class PageDecidedPresses {
  readonly #records: readonly EvidenceRecord[];
  readonly #scopes = new Map<string, PressScope>();
  readonly #read = new Set<string>();
  readonly #decided = new Map<string, { readonly count: number; readonly verdict: PageDecidedVerdict }>();

  /** `records` は、この画面・このビューポートの記録（増えていく並び）。 */
  constructor(records: readonly EvidenceRecord[]) {
    this.#records = records;
  }

  addScope(scope: PressScope): void {
    this.#scopes.set(JSON.stringify(scope.trail), scope);
  }

  #collect(): void {
    for (const record of this.#records) {
      if (record.type !== 'interaction' || this.#read.has(record.evidenceId)) {
        continue;
      }
      this.#read.add(record.evidenceId);
      const check = record.payload;
      const scope = this.#scopes.get(JSON.stringify(check.pressTrail ?? []));
      const candidate = scope?.candidates.find((own) => sameInteractionIdentity(own, check));
      const counted = scope === undefined || candidate === undefined ? null : this.#countedAs(scope, candidate, check);
      const key = scope === undefined || candidate === undefined || counted === null ? null : pagePressKeyOf(scope, candidate);
      if (key !== null) {
        const known = this.#decided.get(key);
        const reused = (known?.verdict.reused ?? true) && counted === 'REUSED';
        this.#decided.set(key, {
          count: (known?.count ?? 0) + 1,
          verdict: { ...(known?.verdict ?? { decided: true, reason: `${check.status} ${check.reason}`, repeated: false }), reused },
        });
      }
    }
  }

  /** 記録を数えるか（`HERE` はこのページで決まった、`REUSED` は DEF-405 の主の画面の使い回し、`null` は数えない）。 */
  #countedAs(scope: PressScope, candidate: InteractionCandidate, check: InteractionEvidence): 'HERE' | 'REUSED' | null {
    return passiveRejectedInteractionResult(candidate) !== null ? null
      : decidedHere(check) ? 'HERE'
        : reusedOnMainScreen(check, scope.places?.get(regionKeyOf(candidate))) ? 'REUSED' : null;
  }

  /**
   * `scope` の候補のうち、`among` の中の、同じ鍵の確かめがもう決まっている物と、その結果。決まった数だけ省く（`among` でない同じ鍵の候補が、先にその数を使う）。
   * Passive の記録だけで決まる候補は、読み込まないので見ない。
   */
  decidedAmong(scope: PressScope, among: ReadonlySet<InteractionCandidate>): ReadonlyMap<InteractionCandidate, PageDecidedVerdict> {
    this.#collect();
    const used = new Map<string, number>();
    const decided = new Map<InteractionCandidate, PageDecidedVerdict>();
    const inOrder = scope.candidates.filter((candidate) => passiveRejectedInteractionResult(candidate) === null);
    for (const candidate of [...inOrder.filter((other) => !among.has(other)), ...inOrder.filter((other) => among.has(other))]) {
      const key = pagePressKeyOf(scope, candidate);
      const known = key === null ? undefined : this.#decided.get(key);
      const count = key === null ? 0 : used.get(key) ?? 0;
      if (key === null || known === undefined || count >= known.count) {
        continue;
      }
      used.set(key, count + 1);
      if (among.has(candidate)) {
        decided.set(candidate, known.verdict);
      }
    }
    return decided;
  }

  /**
   * DEF-398（測りの記録だけ。入のときだけ呼ぶ）: 押すと決めた候補の、鍵の部品の digest と、同じ識別の、このページで決まった確かめとの違い（違いの少ない物と比べる）。
   * 記録を読むだけで、数え（`decidedAmong`）の状態は変えない。`branch` は、鍵の同じ確かめが決まっていても押す枝（省略は、決まった数を使い切った）。
   */
  explain(scope: PressScope, candidate: InteractionCandidate, branch?: PageKeyPressBranch): Readonly<Record<string, string>> {
    const own = pagePressPartsOf(scope, candidate);
    const key = pagePressKeyOf(scope, candidate);
    const others: { readonly parts: readonly string[]; readonly compared: PagePressParts; readonly main: boolean }[] = [];
    for (const record of this.#records) {
      if (record.type !== 'interaction') {
        continue;
      }
      const check = record.payload;
      const known = this.#scopes.get(JSON.stringify(check.pressTrail ?? []));
      const decided = known?.candidates.find((other) => sameInteractionIdentity(other, check));
      if (known !== undefined && decided !== undefined && decided.candidateId === candidate.candidateId && this.#countedAs(known, decided, check) !== null) {
        const compared = pagePressPartsOf(known, decided);
        others.push({ parts: differingPartsOf(own, compared), compared, main: known.trail.length === 0 });
      }
    }
    const nearest = others.reduce<(typeof others)[number] | undefined>((best, other) => (best === undefined || other.parts.length < best.parts.length ? other : best), undefined);
    const decided = key === null ? (own.placeDigest === undefined ? 'UNREAD' : 'CONTENT_UNKNOWN')
      : nearest === undefined ? 'NOT_DECIDED_YET' : nearest.parts.length === 0 ? 'DECIDED_BUT_PRESSED' : nearest.parts.join(':');
    // DEF-407: 場所の digest だけが違ったなら、同じ違いの主の画面の確かめの場所を並べる。
    const mainCompared = decided !== 'PLACE_DIGEST' ? undefined
      : others.find((other) => other.main && other.parts.length === 1 && other.parts[0] === 'PLACE_DIGEST')?.compared;
    return {
      ...own, decided, ...(decided === 'DECIDED_BUT_PRESSED' ? { branch: branch ?? 'COUNT_USED' } : {}),
      ...(mainCompared === undefined ? {} : mainPlaceOf(mainCompared)),
    };
  }

  /** `trail` の状態の候補の鍵（状態を知らない・鍵がなければ `null`）。 */
  keyAt(trail: readonly InteractionPressStep[], candidate: InteractionCandidate): string | null {
    const scope = this.#scopes.get(JSON.stringify(trail));
    return scope === undefined ? null : pagePressKeyOf(scope, candidate);
  }
}
