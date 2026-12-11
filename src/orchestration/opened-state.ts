/**
 * COV-4 の区切り 3（網羅の設計書 3.2 の 6。設計者の判断 2026-11-10）: 見るだけの点検の操作で開いた状態の監査の、純粋な部品。
 * - 開いた状態の指摘は、開いた状態の記録だけで Rule を評価して作る。そのうち、開く前の画面の指摘と fingerprint が同じもの（開く前からある問題）は除き、
 *   除いた数を数える（消えたように見えないよう、操作の記録の `openedState.duplicateFindingCount` に残し、バンドルの summary に出す）。
 */
import type { Finding } from '../core/contracts.js';
import { UNPRESSABLE_REASONS, type InteractionEvidence } from '../core/evidence-types.js';
import { digitTemplateOf } from '../discovery/state-keys.js';
import { createSha256Fingerprint } from '../core/ids.js';
import {
  hasGeneratedControls,
  sameIdentityExceptNames,
  sameIdentityOccurrence,
  sameInteractionCandidateFacts,
  sameInteractionIdentity,
  type InteractionCandidateIdentity,
  type PressChangeNote,
  type UnchangedInteractionCandidate,
} from '../interaction/discover-candidates.js';
import {
  interactionResultDecided, passiveRejectedInteractionResult, type CoverSighting, type InteractionPressStep, type UnpressableCandidate,
} from '../interaction/isolated-auditor.js';
import { sameInteractionStateFacts, type TrailPressFacts } from '../interaction/trail-replay.js';
import type { InteractionCandidate, ReadOnlyFormPress } from '../safety/interaction-policy.js';
import { candidateShapeOf } from './audit-page-structure.js';

/** 開いた状態の指摘のうち、開く前の画面になかったもの（開いた状態の順）と、除いた数。 */
export interface OpenedStateFindings {
  readonly kept: readonly Finding[];
  readonly droppedCount: number;
}

/** 開いた状態の指摘から、開く前の画面と fingerprint が同じものを除く（判定はここだけ）。 */
export function findingsNotInBase(base: readonly Finding[], opened: readonly Finding[]): OpenedStateFindings {
  const seen = new Set(base.map(({ fingerprint }) => fingerprint));
  const kept = opened.filter(({ fingerprint }) => !seen.has(fingerprint));
  return { kept, droppedCount: opened.length - kept.length };
}

/**
 * REV-338 の I-1: 開いた状態の中で押す組が同じかを見る鍵（唯一の決まり。`OpenedPressKey.expandKey`）。開く中身の文を入れない構造の鍵 `replayKey` なので、文が変わる
 * だけでは新しい組にならない（入れ子が終わる）。2 回目の I-1: 採番の id を持つ候補（中身の分からないものを含む）は、同じ ID でも別のボタンでありうるので、最後に押した
 * 候補の見分けと、画面（query の値を含む URL）も入れる（最後に押した候補の名前が変わり続けるときは、`openedStateRepeatsOwnTrail` で終わる）。
 */
export const openedPressExpandKeyOf = ({ replayKey, candidate, trail, url }: {
  readonly replayKey: string;
  readonly candidate: Pick<InteractionCandidate, 'ariaControls'>;
  readonly trail: readonly InteractionPressStep[];
  readonly url: string;
}): string => {
  const last = trail.at(-1);
  return hasGeneratedControls(candidate)
    ? createSha256Fingerprint(JSON.stringify(['OPENED_PRESS', replayKey, last?.candidateId ?? null, last?.identityOccurrence?.position ?? null, url]))
    : replayKey;
};

/** DEF-341: 押した並びの中の、開いた状態 1 つ（形 `openedStateShapeOf` と、それを開いた候補の押す前と押した後。読めなければ `null`）。 */
export interface OpenedTrailState {
  readonly shape: string;
  readonly pressed: InteractionCandidate;
  readonly after: InteractionCandidate | null;
  /** DEF-379: 押し直しが再現したかを見る、押した結果の事実（読めなければ、ない）。 */
  readonly facts?: TrailPressFacts | undefined;
}

/** DEF-379: 押した並びの押下ごとの、押した結果の事実（1 つでも欠ければ `undefined`。今までの照合に戻す）。 */
export const trailFactsOf = (trail: readonly InteractionPressStep[], states: readonly OpenedTrailState[]): readonly TrailPressFacts[] | undefined => {
  const facts = states.flatMap((state) => (state.facts === undefined ? [] : [state.facts]));
  return facts.length === trail.length && states.length === trail.length ? facts : undefined;
};

/** DEF-341: 押した並びの前の押下と同じボタンか（名前のほかの見分けが同じで、名前の型が、押す前か押した後のどちらかと同じ）。 */
const samePressedButton = (earlier: OpenedTrailState, pressed: InteractionCandidate): boolean => [earlier.pressed, earlier.after]
  .some((button) => button !== null && sameIdentityExceptNames(button, pressed) && digitTemplateOf(button.accessibleName) === digitTemplateOf(pressed.accessibleName));

/**
 * DEF-341（設計書 `doc/design/2026-11-30-beaksight-def-335-stable-button-identity-design.md` の変更履歴）: 開いた状態が、自分の押した並び（`earlier`。主の画面・別の並びとは
 * 比べない）の中の、前の開いた状態と同じ形の繰り返しか（判定はここだけ）。真なら、監査はするが、それ以上は広げない。並びに前にも押したボタンで開いたときだけ真
 * （入れ子のメニューのように、開いた先で現れた別のボタンで開いた状態は、形が同じでも広げる）。
 */
export const openedStateRepeatsOwnTrail = (earlier: readonly OpenedTrailState[], opened: OpenedTrailState): boolean =>
  earlier.some(({ shape }) => shape === opened.shape) && earlier.some((state) => samePressedButton(state, opened.pressed));

/** DEF-374: 候補の、1 つの状態での確かめの結果（`repeated` は、親の状態と同じ決まらなさのくり返し）。 */
export interface OpenedCandidateVerdict {
  readonly decided: boolean;
  readonly reason: string;
  readonly repeated: boolean;
}

/** DEF-389: 判定の枝のわけ（閉じた語）を受け取る口（測りの記録が入のときだけ渡す。判定は変えない）。 */
export type NoteWhy = (why: string) => void;

/** DEF-389: 確かめの結果（`<status> <reason>`）を、測りの記録の語にする。 */
export const whyOfResult = (result: string): string => result.replace(' ', ':');

/** DEF-374: 候補の、押す前の要素の、親の状態での結果（`null` は分からない。そのわけは `noteUnknown` に渡す）。 */
export type OpenedVerdictOf = (before: InteractionCandidate, noteUnknown?: NoteWhy) => OpenedCandidateVerdict | null;

/** DEF-374: 開いた状態の候補を、押す物（`press`）と、その押下の成果でない物（`left`。親での結果つき）に分けたもの。 */
export interface OpenedCandidateSplit {
  readonly press: readonly InteractionCandidate[];
  /** `press` のうち、置かれた所が変わったので押すもの（6 章の groupOnce。この先のすべてで、この決まりを当てない）。 */
  readonly affected: readonly InteractionCandidate[];
  readonly left:readonly { readonly candidate: InteractionCandidate; readonly verdict: OpenedCandidateVerdict }[];
}

/**
 * DEF-374（設計書 `doc/design/2026-12-01-beaksight-def-374-expand-only-what-press-changed-design.md` 2 章の 1〜3）: 押下が変えなかった同じ要素（`unchanged`）で、親の
 * 状態で結果が決まったか、親まで続けて同じ決まらなさの候補は、開いた先で押さない（判定はここだけ）。`verdictOf` は、押す前の候補の、親の状態での結果（分からなければ
 * `null`。今までどおり押す）。6 章の groupOnce: 置かれた所が変わった候補（`affectedByPress`）は、`afterAffected`（この状態までの押した並びに、同じ決まりで
 * 押した物がある。7 章）でなければ押す。I-1・DEF-387: 覆い・画面の外のくり返しは、開いた状態でもまだ同じ理由で押せないと読めた
 * ときだけ、くり返しと言う。
 */
export function openedCandidatesToPress({ candidates, unchanged, verdictOf, afterAffected, trace }: {
  readonly candidates: readonly InteractionCandidate[];
  readonly unchanged: readonly UnchangedInteractionCandidate[];
  readonly verdictOf: OpenedVerdictOf;
  readonly afterAffected: boolean;
  /** DEF-389: なぜ押すかを受け取る口と、変わらない候補に入れなかったわけ（測りの記録が入のときだけ）。 */
  readonly trace?: { readonly changes: readonly PressChangeNote[]; readonly why: (candidate: InteractionCandidate, why: string) => void } | undefined;
}): OpenedCandidateSplit {
  const press: InteractionCandidate[] = [];
  const affected: InteractionCandidate[] = [];
  const left: { readonly candidate: InteractionCandidate; readonly verdict: OpenedCandidateVerdict }[] = [];
  for (const candidate of candidates) {
    // 候補の一覧は、要素を読んだ後の別の読み取りなので、場所と事実がすべて同じものだけを対応させる。
    const isCandidate = (after: InteractionCandidate): boolean => after.ordinal === candidate.ordinal
      && sameIdentityOccurrence(after.identityOccurrence, candidate.identityOccurrence) && sameInteractionCandidateFacts(after, candidate);
    const same = unchanged.find(({ after }) => isCandidate(after));
    let unknown = 'OTHER';
    const verdict = same === undefined ? null : verdictOf(same.before, trace === undefined ? undefined : (why) => { unknown = why; });
    const unpressable = verdict === null ? undefined : UNPRESSABLE_REASONS.find((reason) => verdict.reason === `NOT_VERIFIABLE ${reason}`);
    const repeats = verdict !== null && (verdict.decided || (verdict.repeated && (unpressable === undefined || same?.stillCovered === unpressable)));
    if (same !== undefined && repeats && !afterAffected && affectedByPress(same)) {
      affected.push(candidate);
      press.push(candidate);
      trace?.why(candidate, 'GROUP_ONCE');
    } else if (repeats) {
      left.push({ candidate, verdict });
    } else {
      press.push(candidate);
      // DEF-389: 変わらない候補でなければ、そのわけ（後の読み取りで場所か事実が違えば `OTHER:READ_APART`）。変わらない候補なら、親で決まらないわけ。
      trace?.why(candidate, same === undefined
        ? trace.changes.find(({ after }) => after === null || isCandidate(after))?.why ?? 'OTHER:READ_APART'
        : `PARENT_UNDECIDED:${verdict === null ? unknown : `${whyOfResult(verdict.reason)}${verdict.repeated ? ':NOT_READ_AS_STILL_SO' : ''}`}`);
    }
  }
  return { press, affected, left };
}

/**
 * DEF-374 の 6 章（groupOnce）: 押下で、置かれた所が変わったか（判定はここだけ）。文が替わったか、「選んだ押下」で、押した物と組（今の形 `candidateShapeOf` と押す前の
 * class）が違う（並んだ選択肢どうしは、組が同じなので押さない）。
 */
const affectedByPress = ({ before, surroundings }: UnchangedInteractionCandidate): boolean => surroundings !== undefined
  && (surroundings.text
    || (surroundings.chosen && !(surroundings.pressedClasses && candidateShapeOf(before) === candidateShapeOf(surroundings.pressed))));

/**
 * I-1・DEF-387: 開いた状態のいちばん最後に、まだ押せないかを読む候補（2 段目より深い状態の、変わらない候補のうち、主の画面で覆われて・画面の外で押せなかった
 * もの）と、その理由。
 */
export const coveredCandidatesToRead = ({ trailLength, unchanged, mainChecks }: {
  readonly trailLength: number;
  readonly unchanged: readonly UnchangedInteractionCandidate[];
  readonly mainChecks: readonly InteractionEvidence[];
}): readonly UnpressableCandidate[] => (trailLength < 2 ? [] : unchanged.flatMap(({ after }) => UNPRESSABLE_REASONS
  .filter((reason) => mainChecks.some((check) => check.reason === reason && sameInteractionIdentity(check, after)))
  .map((reason) => ({ candidate: after, reason }))));

/**
 * DEF-408: 押す予定の候補（`candidates`）のうち、前の状態で固定の物に覆われた、同じ識別・事実（状態の事実と開く中身の digest）の候補の記録（`sightings`。古い順）が
 * あるものと、そのいちばん新しい記録の印（判定はここだけ）。
 */
export const coverSightingsToRead = (candidates: readonly InteractionCandidate[], sightings: readonly CoverSighting[]): readonly CoverSighting[] =>
  candidates.flatMap((candidate) => {
    const seen = [...sightings].reverse().find(({ candidate: earlier }) => sameInteractionIdentity(earlier, candidate)
      && sameInteractionStateFacts(earlier, candidate) && earlier.controlledContentDigest === candidate.controlledContentDigest);
    return seen === undefined ? [] : [{ candidate, mark: seen.mark }];
  });

/**
 * DEF-374: 候補の、1 つの状態（主の画面か、1 つの開いた状態）での記録から、結果を作る。その状態に同じ見分けの候補と記録が 1 つずつあるときだけ（ほかは `null`）。
 * `parent` は、押す前の同じ要素の、さらに親での結果（同じ理由で決まらないなら、くり返し）。DEF-331 と同じく、Passive の記録だけで決まる候補と、別の画面の VERIFIED の
 * 使い回し（この画面で一度も開いていない）は `null`。
 */
export function openedCandidateVerdictOf({ candidate, candidates, checks, parent, noteUnknown, readOnlyForms = null }: {
  readonly candidate: InteractionCandidate;
  readonly candidates: readonly InteractionCandidate[];
  readonly checks: readonly InteractionEvidence[];
  readonly parent: OpenedCandidateVerdict | null;
  readonly noteUnknown?: NoteWhy | undefined;
  /** R12-U7: 見るだけの GET の form のボタンを押す範囲（Passive の記録で決める判定に渡す。省略は押さない）。 */
  readonly readOnlyForms?: ReadOnlyFormPress | null | undefined;
}): OpenedCandidateVerdict | null {
  const sameIdentity = (other: InteractionCandidateIdentity): boolean => sameInteractionIdentity(other, candidate);
  const [own, ...others] = candidates.filter(sameIdentity);
  const [check, ...otherChecks] = checks.filter(sameIdentity);
  const unknown = (why: string): null => {
    noteUnknown?.(why);
    return null;
  };
  if (own === undefined || others.length > 0) {
    return unknown(own === undefined ? 'NO_CANDIDATE' : 'CANDIDATES_NOT_UNIQUE');
  }
  if (check === undefined || otherChecks.length > 0) {
    return unknown(check === undefined ? 'NO_RESULT' : 'RESULTS_NOT_UNIQUE');
  }
  if (passiveRejectedInteractionResult(own, readOnlyForms) !== null) {
    return unknown('PASSIVE_RECORD');
  }
  if (check.reusedFrom !== undefined && check.status === 'VERIFIED') {
    return unknown('REUSED_VERIFIED');
  }
  const decided = interactionResultDecided({ ...check, safety: { invariantViolationCount: 0 } });
  const reason = `${check.status} ${check.reason}`;
  return { decided, reason, repeated: !decided && parent !== null && !parent.decided && parent.reason === reason };
}

/** `nestedCheckRepeatsMainScreen` の入力。 */
export interface NestedCheckInput {
  /** 開いた状態の中の候補と、開くまでの押下の並び。 */
  readonly candidate: InteractionCandidate;
  readonly trail: readonly InteractionPressStep[];
  /** 同じビューポートの主の画面の候補と、その Interaction の記録（`pressTrail` のないもの）。 */
  readonly mainCandidates: readonly InteractionCandidate[];
  readonly mainChecks: readonly InteractionEvidence[];
  /** DEF-335 の I-1: 開いた状態の読み込みで、押す前からあった、開く中身の分からない候補の `aria-controls`。 */
  readonly loadedControls?: ReadonlySet<string> | undefined;
  /** R12-U7: 見るだけの GET の form のボタンを押す範囲（Passive の記録で決める判定に渡す。省略は押さない）。 */
  readonly readOnlyForms?: ReadOnlyFormPress | null | undefined;
}

/**
 * DEF-331（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.1）: 開いた状態の中の候補の確かめが、主の画面の確かめの繰り返しか
 * （判定はここだけ）。同じ ID の主の候補がすべて記録を持ち、次をすべて満たすときだけ真（主の候補がない・記録がない・Passive の記録だけで決まったものは偽）。
 * - DEF-335: 同じ ID の中の順番と数と、開く中身の digest も同じ主の候補がある（数が違えば、開いた先で増えた物かもしれないので確かめる）。
 * - 開くまでの押下の並びに入っていない。状態の事実が同じ。
 * - 結果が決まっていて（I-3: `interactionResultDecided`。主の画面で覆われて押せなかったものなどは、開いた先で押す。違反があれば、呼ぶ前に段が止まっている）、この
 *   画面が自分で確かめたものか、使い回しで、VERIFIED でないか 2 段目より深いもの（使い回しで VERIFIED の候補は、この画面で一度も開いていないので、1 段目では押す）。
 * DEF-389: `note` は、満たさなかった最初の条件を受け取る。
 */
export function nestedCheckRepeatsMainScreen({ candidate, trail, mainCandidates, mainChecks, loadedControls, readOnlyForms = null }: NestedCheckInput, note?: NoteWhy): boolean {
  const { candidateId, identityOccurrence } = candidate;
  const mains = mainCandidates.filter((main) => main.candidateId === candidateId);
  const checks = mainChecks.filter((check) => check.candidateId === candidateId);
  // I-1: 開く中身が分からない候補は、読み込んだときからあった要素（主の画面で確かめたもの）のときだけ。
  const contentKnown = candidate.controlledContentDigest !== null || (candidate.ariaControls !== null && loadedControls?.has(candidate.ariaControls) === true);
  const decided = (check: InteractionEvidence): boolean => interactionResultDecided({ ...check, safety: { invariantViolationCount: 0 } });
  // 満たさない最初の条件（なければ、主の画面の確かめの繰り返し）。
  const why = !contentKnown ? 'CONTENT_UNKNOWN'
    : !mains.some((main) => sameIdentityOccurrence(main.identityOccurrence, identityOccurrence) && main.controlledContentDigest === candidate.controlledContentDigest)
      ? (note === undefined ? 'MAIN_IDENTITY_MISMATCH' : mainMismatchOf(candidate, mains))
      : checks.length !== mains.length ? 'MAIN_RESULTS_MISSING'
        // 押した並びの同じ ID の候補は、数が同じで順番が違うときだけ、別の候補と言える。
        : trail.some((step) => step.candidateId === candidateId
          && (step.identityOccurrence?.count !== identityOccurrence?.count || sameIdentityOccurrence(step.identityOccurrence, identityOccurrence))) ? 'IN_TRAIL'
          : mains.some((main) => passiveRejectedInteractionResult(main, readOnlyForms) !== null) ? 'MAIN_PASSIVE_RECORD'
            : !mains.every((main) => sameInteractionStateFacts(main, candidate)) ? 'MAIN_IDENTITY_MISMATCH:FACTS'
              : !checks.every(decided) ? 'MAIN_UNDECIDED'
                : !checks.every((check) => check.reusedFrom === undefined || check.status !== 'VERIFIED' || trail.length >= 2) ? 'MAIN_REUSED_VERIFIED'
                  : null;
  if (why !== null) {
    note?.(why);
  }
  return why === null;
}

/** DEF-389: 主の画面に、同じ順番・数・開く中身の候補がないわけ（数・順番・開く中身のどれが違うか）。 */
const mainMismatchOf = ({ identityOccurrence }: InteractionCandidate, mains: readonly InteractionCandidate[]): string => (mains.length === 0 ? 'NOT_ON_MAIN'
  : mains.every((main) => main.identityOccurrence?.count !== identityOccurrence?.count) ? 'MAIN_IDENTITY_MISMATCH:COUNT'
    : mains.every((main) => !sameIdentityOccurrence(main.identityOccurrence, identityOccurrence)) ? 'MAIN_IDENTITY_MISMATCH:POSITION'
      : 'MAIN_IDENTITY_MISMATCH:CONTENT');
