/**
 * DEF-379（設計書 `doc/design/2026-12-01-beaksight-def-379-trail-verification-design.md`）: 押し直しが再現したかを、押した並びの結果で見る、純粋な部品（判定は
 * ここだけ）。覚える事実は Page Auditor のメモリの中だけで、記録には残さない。
 */
import type { InteractionChangeEvidence } from '../core/evidence-types.js';
import { createSha256Fingerprint } from '../core/ids.js';
import { compareCodeUnits, normalizeWhitespace } from '../core/text.js';
import { digitTemplateOf } from '../discovery/state-keys.js';
import { INTERACTION_NON_EVIDENCE_NAME_PATTERN, MODAL_DIALOG_OPENED_CHANGED_FIELD } from '../evidence/interaction-collector.js';
import type { InteractionCandidate } from '../safety/interaction-policy.js';
import type { InteractionCandidateIdentity } from './discover-candidates.js';

/** 候補の状態の事実（位置・文言など、押す前後の状態を表さない欄は見ない）。 */
const STATE_FACT_FIELDS = ['ariaExpanded', 'ariaSelected', 'visible', 'disabled', 'controlledVisible'] as const;

/** DEF-331: 候補の状態の事実が同じか（判定はここだけ）。 */
export const sameInteractionStateFacts = (left: InteractionCandidate, right: InteractionCandidate): boolean =>
  STATE_FACT_FIELDS.every((field) => left[field] === right[field]);

/** DEF-390: 候補の状態の事実の値（`STATE_FACT_FIELDS` の順）。 */
export const interactionStateFactsOf = (candidate: InteractionCandidate): readonly unknown[] => STATE_FACT_FIELDS.map((field) => candidate[field]);

/** 見えている窓 1 つの、ページから読んだ事実（`headings` は見える見出しの段と文）。 */
export interface OpenWindowFacts {
  readonly modal: boolean;
  readonly headings: readonly (readonly [level: number, text: string])[];
  /** `aria-label` の値（なければ空）。 */
  readonly label: string;
}

/** モーダルの窓の形の頭。 */
const MODAL_WINDOW_PREFIX = 'MODAL ';

/** 窓の、データを抜いた形（モーダルかと、数字を型に替えた見出し・名前の digest。文は入れない）。 */
export const openWindowShapeOf = ({ modal, headings, label }: OpenWindowFacts): string => {
  const shape = createSha256Fingerprint(JSON.stringify([distinctSorted(headings.map(([level, text]) => [level, templateOf(text)])), templateOf(label)]));
  return `${modal ? MODAL_WINDOW_PREFIX : ''}${shape}`;
};

/** 候補を囲む区画 1 つの、ページから読んだ事実（`ordinals` は中の候補の文書の順番、`fields` は欄の名前の要素・型・名前）。 */
export interface OpenedRegionFacts {
  readonly headings: readonly (readonly [level: number, text: string])[];
  readonly fields: readonly (readonly [tag: string, type: string, name: string])[];
  readonly ordinals: readonly number[];
}

/** 候補の、区画の形を引く鍵（候補の ID と、同じ ID の中の順番と数）。 */
export const regionKeyOf = ({ candidateId, identityOccurrence }: InteractionCandidateIdentity): string =>
  JSON.stringify([candidateId, identityOccurrence?.position ?? null, identityOccurrence?.count ?? null]);

/** 見出し・欄の名前の、数字を型に替えた文。 */
const templateOf = (text: string): string => digitTemplateOf(normalizeWhitespace(text));

const distinctSorted = (items: readonly (readonly unknown[])[]): readonly string[] => [...new Set(items.map((item) => JSON.stringify(item)))].sort(compareCodeUnits);

/**
 * 候補の鍵から、囲む区画（候補のいちばん近い祖先。`regionOf` は候補の文書の順番から区画の番号、区画がなければ -1）の形の digest。区画のない候補は入れない。形は、
 * 見出し・候補の ID・欄の形の集合だけで、文と値は残さない。
 */
export function openedRegionShapesOf(
  candidates: readonly InteractionCandidate[],
  regions: readonly OpenedRegionFacts[],
  regionOf: readonly number[],
): ReadonlyMap<string, string> {
  const idOf = new Map(candidates.map(({ ordinal, candidateId }) => [ordinal, candidateId]));
  const shapes = regions.map(({ headings, fields, ordinals }) => createSha256Fingerprint(JSON.stringify([
    distinctSorted(headings.map(([level, text]) => [level, templateOf(text)])),
    distinctSorted(ordinals.map((ordinal) => [idOf.get(ordinal) ?? null])),
    distinctSorted(fields.map(([tag, type, name]) => [tag, type, templateOf(name)])),
  ])));
  return new Map(candidates.flatMap((candidate): [string, string][] => {
    const shape = shapes[regionOf[candidate.ordinal] ?? -1];
    return shape === undefined ? [] : [[regionKeyOf(candidate), shape]];
  }));
}

/**
 * 候補の文書の順番から、囲む区画（`regions` の番号。なければ -1）と、DEF-407: 区画の中で候補より前の、いちばん近い見える見出し（区画の `headings` の番号。
 * なければ -1。省略はどれもない）。
 */
export interface CandidateRegions {
  readonly regions: readonly OpenedRegionFacts[];
  readonly regionOf: readonly number[];
  readonly headingOf?: readonly number[];
}

/**
 * DEF-390: 候補の鍵から、場所（判定はここだけ）。開いた小窓（`windows`）の中なら、その小窓の形（`openedRegionShapesOf`）。ほかは、並んだ行（`rows`）の文か、見出しの
 * ある区画（`regions`）の見出しの段と文の digest、5 章: ページの共通の枠（`landmarks`。header・footer・nav・aside の要素の名前と、候補の文を除く文）の digest。どれもなければ
 * 「ページ」（`PAGE_PLACE`）。行と見出しの文は、数字も比べる（違えば別の場所にして、押す）。
 * DEF-407（設計書 def-390 の 9 章）: 区画の見出しは、区画の中で候補より前の、いちばん近い見える見出し 1 つ（遅れて現れる部品の見出しで、主の画面と開いた状態の場所が
 * 外れないため）。候補より前に見える見出しがなければ、区画の見える見出しすべて（今までの決まり）。
 */
export function candidatePlacesOf(
  candidates: readonly InteractionCandidate[],
  { rows, landmarks = [], windows, regions }: {
    readonly rows: readonly (readonly string[] | null)[];
    readonly landmarks?: readonly (readonly string[] | null)[];
    readonly windows: CandidateRegions;
    readonly regions: CandidateRegions;
  },
): ReadonlyMap<string, string> {
  const shapes = openedRegionShapesOf(candidates, windows.regions, windows.regionOf);
  // DEF-411: 見出しのある区画の作り（最初の見出しの段と、同じ段の見出しの区画の中の何番目か。区画は候補の順に見つけた順）。
  const layouts = regions.regions.map(({ headings }, at) => {
    const level = headings[0]?.[0];
    return level === undefined ? null
      : `${String(level)}:${String(regions.regions.slice(0, at).filter((other) => other.headings[0]?.[0] === level).length)}`;
  });
  return new Map(candidates.map((candidate): [string, string] => {
    const key = regionKeyOf(candidate);
    const window = shapes.get(key);
    const row = rows[candidate.ordinal] ?? [];
    const region = regions.regionOf[candidate.ordinal] ?? -1;
    const headings = regions.regions[region]?.headings ?? [];
    const nearest = headings[regions.headingOf?.[candidate.ordinal] ?? -1];
    const named = nearest === undefined ? headings : [nearest];
    const landmark = landmarks[candidate.ordinal] ?? null;
    return [key, window !== undefined ? `${WINDOW_PLACE_PREFIX}${window}`
      : row.length > 0 ? `ROW ${createSha256Fingerprint(JSON.stringify(row))}`
        : headings.length > 0 ? `${REGION_PLACE_PREFIX}${createSha256Fingerprint(JSON.stringify(named.map(([level, text]) => [level, normalizeWhitespace(text)])))}`
          // DEF-407（測りの記録の印）: 区画の見えた見出しの数と段の並び。A の鍵には入れない（`textPlaceOf`）。
          + ` ${String(headings.length)} ${createSha256Fingerprint(JSON.stringify(headings.map(([level]) => level)))} ${layouts[region] ?? ''}`
          : landmark !== null ? `LANDMARK ${createSha256Fingerprint(JSON.stringify(landmark))}` : PAGE_PLACE];
  }));
}

/** DEF-390: 区画も行も枠もない候補の場所（5 章: ほかのページの結果を使い回さない）。 */
export const PAGE_PLACE = 'PAGE';

/** 開いた小窓の中の場所の頭（REV-390 の I-2: 5 章の B は、小窓の中の候補に当てない）。 */
export const WINDOW_PLACE_PREFIX = 'WINDOW ';

/** 見出しのある区画の場所の頭。 */
const REGION_PLACE_PREFIX = 'REGION ';

/** DEF-390 の 5 章: 場所の種類（測りの記録の語）。 */
export const placeKindOf = (place: string): string => place.split(' ')[0] ?? PAGE_PLACE;

/**
 * DEF-411: A（同じページの中）の鍵の場所。見出しのある区画は、見出しの digest だけ（区画の作りの部分と、DEF-407 の記録の印を除く。見出しの文で見分ける）。ほかはそのまま。
 */
export const textPlaceOf = (place: string): string => (place.startsWith(REGION_PLACE_PREFIX) ? place.split(' ').slice(0, 2).join(' ') : place);

/** DEF-411: 見出しのある区画の作り（`<段>:<同じ段の区画の何番目か>`。区画でない・作りのない場所は `null`）。 */
export const regionLayoutOf = (place: string): string | null => {
  const layout = place.startsWith(REGION_PLACE_PREFIX) ? place.split(' ')[4] : undefined;
  return layout === undefined || layout === '' ? null : layout;
};

/** DEF-407（測りの記録だけ）: 見出しのある区画の場所の、見えた見出しの数と段の並びの digest（区画でない・印のない場所は `null`）。文は返さない。 */
export const regionHeadingsNoteOf = (place: string): { readonly count: string; readonly levels: string } | null => {
  const [, , count, levels] = place.startsWith(REGION_PLACE_PREFIX) ? place.split(' ') : [];
  return count === undefined || levels === undefined ? null : { count, levels };
};

/** 画面の場所（Origin・path・`#` の後。query は入れない）。解析できなければ値そのもの。 */
export const pressLocationOf = (url: string): string => {
  try {
    const { origin, pathname, hash } = new URL(url);
    return createSha256Fingerprint(`${origin}${pathname}${hash}`);
  } catch {
    return createSha256Fingerprint(url);
  }
};

/** 押した並びの押下 1 つの、記録のときの結果（同じ page の、押して落ち着いた後）。 */
export interface TrailPressFacts extends Pick<InteractionChangeEvidence, 'changedFields' | 'changedAttributes'> {
  readonly after: InteractionCandidate;
  /** 押下で増えたか減った class の名前。 */
  readonly changedClasses: readonly string[];
  readonly location: string;
  /** 見えている窓の形（`openWindowShapeOf`）。 */
  readonly windows: readonly string[];
  /** 開いた状態の候補の、囲む区画の形（`openedRegionShapesOf`）。 */
  readonly regions: ReadonlyMap<string, string>;
}

/** 押し直した押下 1 つの結果（`after` は、押した要素がつながっていなければ `null`。`windows` は、読めなければ `null`）。 */
export interface ReplayedPress {
  readonly after: InteractionCandidate | null;
  readonly location: string;
  readonly windows: readonly string[] | null;
}

/** 窓の形の並びに、モーダルの窓があるか。 */
export const hasModalWindow = (windows: readonly string[]): boolean => windows.some((shape) => shape.startsWith(MODAL_WINDOW_PREFIX));

/**
 * 記録した窓が同じ数だけ開いていて、モーダルの窓がほかに増えていないか。モーダルでない窓は、時間で出る知らせがありうるので、増えてもよい。
 */
const windowsReproduced = (expected: readonly string[], observed: readonly string[]): boolean => {
  const countOf = (windows: readonly string[], shape: string): number => windows.filter((other) => other === shape).length;
  return [...expected, ...observed].every((shape) => (shape.startsWith(MODAL_WINDOW_PREFIX)
    ? countOf(expected, shape) === countOf(observed, shape) : countOf(expected, shape) <= countOf(observed, shape)));
};

/** 押し直した押下の結果の、記録との違い（同じなら `null`。文と値は入れない）。 */
export function replayedPressDifference(expected: TrailPressFacts, replayed: ReplayedPress): string | null {
  const { after } = replayed;
  if (after === null) {
    return 'PRESSED_ELEMENT_LOST';
  }
  const fields = [...STATE_FACT_FIELDS, 'accessibleName' as const].filter((field) => expected.after[field] !== after[field]);
  if (fields.length > 0) {
    return `FACTS_DIFFER ${fields.join(',')}`;
  }
  if (expected.location !== replayed.location) {
    return 'LOCATION_DIFFERS';
  }
  return replayed.windows !== null && windowsReproduced(expected.windows, replayed.windows) ? null : 'WINDOWS_DIFFER';
}

/**
 * 押した要素の、記録にある変化（窓が開いた変化は窓の形で見る。class は名前ごと）を、押し直しもすべて起こしたか。起こしていなければ、押した後の事実が同じでも、その
 * 押下で開いたとは言えない（class だけが変わる開閉など）。記録にあるものだけを見る。
 */
export const pressChangeReproduced = (
  expected: TrailPressFacts,
  made: Pick<InteractionChangeEvidence, 'changedFields' | 'changedAttributes'> & { readonly changedClasses: readonly string[] },
): boolean => expected.changedFields.every((field) => field === MODAL_DIALOG_OPENED_CHANGED_FIELD || made.changedFields.includes(field))
  && expected.changedAttributes.every((name) => made.changedAttributes.includes(name))
  && expected.changedClasses.every((name) => INTERACTION_NON_EVIDENCE_NAME_PATTERN.test(name) || made.changedClasses.includes(name));
