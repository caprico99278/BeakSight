/**
 * Q37f（A-01）: Interaction の段（Isolated Interaction Context）の、確かめる候補の型と、記録の並び・使い回しの記録・段を止めた理由。Page Auditor から分けた
 * （振る舞いは同じ）。Passive の部品とは共通にしない。
 */

import type { EvidenceId, EvidencePayloadByType, EvidenceRecord, IncompleteReason } from '../../core/contracts.js';
import { collectorIncompleteReason } from '../../core/status.js';
import { identityFieldsOf } from '../../interaction/discover-candidates.js';
import type {
  InteractionAuditResult,
  InteractionPressStep,
  InteractionRollCallInput,
  InteractionRollCallObservation,
} from '../../interaction/isolated-auditor.js';
import type { InteractionCandidate } from '../../safety/interaction-policy.js';
import type { OpenedTrailState } from '../opened-state.js';
import { interactionReuseKeyOf, type InteractionReuseSource } from '../run-audit-memory.js';
import { SITE_UNAVAILABLE_SKIP_REASON } from '../site-availability.js';
import { SAFETY_VIOLATION_ABORT_CODE, type CollectionState, type PendingOpenedState } from './viewport-state.js';

/**
 * サイトの不調を検知したことを表す理由のコード（サイトが応答しないときに Run を止める設計書 3.1）。始めなかったビューポートの理由
 * （`SITE_UNAVAILABLE_SKIP_REASON`。owner は `site-availability.ts`）のコードを使う。不調を検知したビューポートの理由と、幅の走査と
 * Interaction の段階を途中で止めた理由の `detail` にも、同じ文字列を使う。
 */
const SITE_UNAVAILABLE_CODE = SITE_UNAVAILABLE_SKIP_REASON.code;

/** Interaction の段階を途中で止めた理由（`COLLECTOR_INCOMPLETE` の `detail` の `interaction:<理由>:remaining=<件数>`）。 */
export const INTERACTION_STOP_REASONS = Object.freeze({
  /** 次の候補の見積もりが、段階の期限に収まらない（4.5.7）。 */
  budget: 'budget',
  /** `InteractionOwnerCleanupError` が起きた（4.5.8）。 */
  cleanup: 'cleanup',
  /** 安全の不変条件の違反を検出した（Task 19 の前の整理の設計書 4.5。C18f）。 */
  safety: SAFETY_VIOLATION_ABORT_CODE,
  /** 監査を始めた候補の数が、設定の上限（`crawl.maxInteractionsPerPage`）に達した（サイトへの負荷の制御の設計書 4.3）。 */
  limit: 'limit',
  /**
   * このビューポートで、サイトの不調を検知した（幅の走査か、前の候補の読み込み。サイトが応答しないときに Run を止める設計書 3.1）。
   */
  siteUnavailable: SITE_UNAVAILABLE_CODE,
} as const);
export type InteractionStopReason = (typeof INTERACTION_STOP_REASONS)[keyof typeof INTERACTION_STOP_REASONS];

/**
 * Interaction の段階を途中で止めた理由。`detail` は `interaction:<理由>:remaining=<監査しなかった候補の件数>`（設計書 4.5.7、4.5.8）。
 */
export function interactionStoppedReason(reason: InteractionStopReason, remainingCandidateCount: number): IncompleteReason {
  return collectorIncompleteReason('interaction', `${reason}:remaining=${remainingCandidateCount}`);
}

/**
 * 確かめる Interaction の候補。`index` は候補の発見の順（入れ子は、その後に確かめる順）、`trail` は開いた状態まで押し直す押下の並び（主の画面の候補は空）、
 * `trailStructureKey` は押し直した後に同じ構造かを確かめる鍵。
 */
export interface InteractionTarget {
  readonly candidate: InteractionCandidate;
  readonly index: number;
  /** DEF-373: 記録を並べる順（見つけた候補の順。入れ子は、確かめなかった候補も数える）。 */
  readonly order: number;
  readonly trail: readonly InteractionPressStep[];
  readonly trailStructureKey: string | null;
  /** DEF-341: この候補までの押した並びの開いた状態（主の画面は空）。 */
  readonly earlierStates: readonly OpenedTrailState[];
  /** DEF-390: この候補で開いた状態の中で、今の時点で押す予定の候補（監査の最後に、覆われているかを読む）。 */
  readonly nestedToPress: (opened: ExpandableState) => readonly InteractionCandidate[];
  /** DEF-390: 開き直さずに決まった結果（なければ、読み込んで確かめる）。 */
  readonly known?: KnownInteraction;
  /** DEF-390 の 5 章: ほかのページと共通の鍵（場所の種類と、同じ状態の同じ鍵の中の何番目か。`reuse` が真なら、ほかのページの結果を使い回してよい）。 */
  readonly shared?: { readonly key: string; readonly kind: string; readonly occurrence: number; readonly reuse: boolean };
  /** DEF-389: なぜ押すか・主の画面の確かめの繰り返しと言えなかった条件と、読み込まずに終えた数の口（測りの記録が入のときだけ）。 */
  readonly trace?: {
    readonly why: string; readonly main: string | undefined; readonly leftOut: (why: string) => void;
    /** DEF-398: 鍵の部品の digest と、同じ識別の決まった確かめとの違い。 */
    readonly pageKey: Readonly<Record<string, string>>;
  };
}

/** DEF-373: 点呼で見た、押せない候補の結果と、見た読み込みで確かめた候補の Evidence。 */
export interface ObservedInteraction {
  readonly result: InteractionAuditResult;
  readonly evidenceId: EvidenceId;
}

/** DEF-390: 開き直さずに決まった結果（見た読み込みで確かめた候補の Evidence と、測りの記録に書くわけ）。 */
export interface KnownInteraction extends ObservedInteraction {
  readonly why: string;
}

/** DEF-390: 広げる開いた状態（監査の途中でも作れる部分）。 */
export type ExpandableState = Pick<PendingOpenedState, 'trail' | 'candidates' | 'unchanged' | 'loadedControls' | 'places' | 'pressChanges' | 'trailStates'>;

/** DEF-373: 組の、まだ記録していない候補（`observed` は、最後に見た読み込みの結果。見ていない・押せる・食い違ったときは `null`）。 */
export interface PendingInteraction {
  readonly candidate: InteractionCandidate;
  readonly target: () => InteractionTarget | null;
  readonly start: () => InteractionTarget | null;
  observed: ObservedInteraction | null;
}

/** DEF-373: 1 回の読み込みの点呼の口（`observe` は、確かめた候補を記録した後に呼ぶ）。 */
export interface InteractionRollCallPort extends Omit<InteractionRollCallInput, 'sameDocument'> {
  readonly observe: (observations: readonly InteractionRollCallObservation[], evidenceId: EvidenceId) => void;
}

/** DEF-373: 組の中の候補 1 つの確かめ（見た結果の記録か、点呼つきの読み込み）。 */
export interface InteractionGroupCheck {
  readonly observed: ObservedInteraction | null;
  /** DEF-390: 読み込んで確かめた記録を受け取る口。 */
  readonly recorded: (record: Extract<EvidenceRecord, { readonly type: 'interaction' }>) => void;
  /** 点呼を始める（読み込みの直前に 1 回。点呼を使わなければ `undefined`）。 */
  readonly rollCall: (() => InteractionRollCallPort) | undefined;
  /** 確かめる（確かめた）候補。 */
  readonly checked: () => InteractionTarget;
  /** 確かめた候補のほかの、まだ見ていない候補の数。 */
  readonly restAfterChecked: () => number;
}

/** DEF-317: 候補の、Run で 1 回にする鍵（このビューポートの）。 */
export const interactionKeyOf = (state: Pick<CollectionState, 'profile'>, { candidate, trail }: InteractionTarget): string =>
  interactionReuseKeyOf(state.profile, candidate, trail);

/**
 * DEF-327: 候補を後に回しても、記録の並びを候補の順に保つ。候補ごとに、その間に各記録の末尾へ足された範囲を覚え（`collect`）、候補の順に並べ直す（`restore`。
 * 候補の順に確かめたなら何もしない）。候補の確かめの間だけ記録が増える前提（ビューポートの中は直列）。
 */
export class InteractionRecordOrder {
  readonly #lists: readonly unknown[][];
  #groups: { readonly index: number; readonly starts: readonly number[]; readonly items: readonly (readonly unknown[])[] }[] = [];

  constructor(lists: readonly unknown[][]) {
    this.#lists = lists;
  }

  /** `index` は、`work` の後に読む（DEF-373: 確かめる候補は、読み込みの中で決まる）。 */
  async collect<T>(index: () => number, work: () => Promise<T>): Promise<T> {
    const starts = this.#lists.map((list) => list.length);
    try {
      return await work();
    } finally {
      this.#groups.push({ index: index(), starts, items: this.#lists.map((list, position) => list.slice(starts[position])) });
    }
  }

  restore(): void {
    const groups = this.#groups;
    this.#groups = [];
    const first = groups[0];
    if (first === undefined || groups.every(({ index }, position) => position === 0 || index >= (groups[position - 1]?.index ?? index))) {
      return;
    }
    const ordered = [...groups].sort((left, right) => left.index - right.index);
    this.#lists.forEach((list, position) => {
      const items = ordered.flatMap((group) => group.items[position] ?? []);
      list.splice(first.starts[position] ?? list.length, items.length, ...items);
    });
  }
}

/**
 * DEF-317: 前の画面の結果を使い回す `interaction` の記録。結果の欄だけを写し（開いた状態と操作の後の URL は最初の画面の物なので写さない）、この画面の押した並びと、
 * 最初の画面の Evidence への参照 `reusedFrom` を付ける。
 */
export function reusedInteractionPayloadOf(
  source: InteractionReuseSource, trail: readonly InteractionPressStep[], candidate: InteractionCandidate,
): EvidencePayloadByType['interaction'] {
  const { payload } = source;
  return Object.freeze({
    candidateId: payload.candidateId,
    // DEF-390 の 5 章: 見分けは、この画面の候補のもの（同じ ID の中の順番と数は、ページで違いうる）。
    ...identityFieldsOf(candidate),
    status: payload.status,
    reason: payload.reason,
    reasonDetail: payload.reasonDetail,
    evidence: payload.evidence,
    work: payload.work,
    lifecycle: payload.lifecycle,
    notVerifiableKind: payload.notVerifiableKind,
    ...(trail.length === 0 ? {} : { pressTrail: trail }),
    reusedFrom: Object.freeze({ pageId: source.pageId, evidenceId: source.evidenceId }),
  });
}
