import type { EvidenceId, IncompleteReason, PageAuditResult, PageAuditStage, PageId, ViewportProfile } from '../core/contracts.js';
import type { InteractionEvidence } from '../core/evidence-types.js';
import { WorkClaims } from '../core/work-claims.js';
import type { InteractionCandidateIdentity } from '../interaction/discover-candidates.js';
import { interactionRediscoveryLost, interactionResultDecided, type InteractionPressStep } from '../interaction/isolated-auditor.js';
import type { SafetyLedgerSnapshot } from '../safety/safety-ledger.js';
import { interactionEdgeOf } from './audit-page-structure.js';
import type { PageWorkId } from './page-work.js';

/** 開いた状態の監査の段。 */
const OPENED_STATE_STAGE: PageAuditStage = 'opened-state';

/**
 * PERF-03 の S7（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: Run で 1 つの共有の覚え。FRET の押した物の鍵と、通知の枠の
 * 見た digest を、レーン（Page Auditor）をまたいで Run で 1 回にする。checkpoint には残さない（今の Page Auditor の自前の覚えと同じ）。
 * - `claim` は、判定と記録を await を挟まずに続けて行う（どの作業の鍵でも、取られていれば偽）。
 * - `confirm` は確定した作業（不調などで捨てた作業も、今の直列と同じく確定する）、`release` は DUP の作り直しのときだけ（確定していない鍵を外す）。
 * 作業は取った順（`PageWorkId.order`。作り直しでも変わらない）で見分ける。予約の仕組みは共通の部品 `WorkClaims`（PERF-06 の `DiscoveryRunMemory` と共用）。
 * DEF-317（設計書 `doc/design/2026-11-26-beaksight-def-317-interaction-once-per-run-design.md` 2 章）: 点検の段の Interaction の候補の、結果の決まった記録も、ここで
 * Run で 1 回にする（`recordDecidedInteraction`・`decidedInteraction`）。使い回すのは、論理の順で最初の、ほかの画面の記録（DEF-325: 確定の前でも見込みで使い、
 * 確定のときに `interactionReuseHolds` で照らす）。外した作業の記録と、Run に残らない Evidence の記録は消す。
 * DEF-328: 再開の後は、保存済みの確定した画面の Interaction の記録から作り直す（`adoptSavedInteractions`。第二の保存は作らない）。
 */
export class RunAuditMemory {
  readonly #claims = new WorkClaims('run audit memory');
  /** DEF-317: Interaction の候補の鍵から、結果の決まった記録（同じ鍵を 2 つの作業が確かめれば 2 つ）。 */
  readonly #interactions = new Map<string, DecidedInteraction[]>();
  /** DEF-325: 作業（`order`）ごとの、使い回した記録（確定・外しで消す）。 */
  readonly #reusesByWork = new Map<number, Set<DecidedInteraction>>();
  /** DEF-327: Interaction の候補の鍵から、それを自分で確かめる（確かめる予定の）作業の順と、その候補の残りの数。 */
  readonly #interactionChecks = new Map<string, Map<number, number>>();
  /** DEF-327: 待つ作業を起こす口（事象のたびにすべて起こして空にする）。 */
  readonly #waiters: (() => void)[] = [];
  readonly #structures: OpenedStructureKeepers;

  /** `structures` は、開いた状態の構造の証拠を持つ画面（DEF-330 の I-1。省略は、どの構造も分からない）。 */
  constructor(structures: OpenedStructureKeepers = { ownersOf: () => new Set(), rereadPending: () => false }) {
    this.#structures = structures;
  }

  /** 鍵が初めてなら `work` の鍵として記録して真、取られていれば偽。空の鍵・形の違う作業は `RangeError`。 */
  claim(key: string, work: PageWorkId): boolean {
    return this.#claims.claim(key, work);
  }

  /**
   * `work` の鍵を確定する（後で外さない）。I-3（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 4 章）: Interaction の記録は、Run に残る
   * Evidence（`keeps`）のものだけを残す。
   */
  confirm(work: PageWorkId, keeps: (evidenceId: EvidenceId) => boolean = () => true): void {
    this.#claims.confirm(work);
    this.#reusesByWork.delete(work.order);
    for (const record of this.#recordsWhere(({ order }) => order === work.order)) {
      record.confirmed = true;
    }
    this.#removeInteractions(({ order, source }) => order === work.order && !keeps(source.evidenceId));
  }

  /** `work` の確定していない鍵と Interaction の記録を外す（DUP の作り直しのときだけ。後の作業が取れる）。 */
  release(work: PageWorkId): void {
    this.#claims.release(work);
    this.forgetInteractions(work);
    this.#reusesByWork.delete(work.order);
    this.endInteractionChecks(work);
  }

  /** I-3: `work` の Interaction の記録だけを外す（結果を捨てた作業。FRET・通知の鍵は残す）。 */
  forgetInteractions(work: PageWorkId): void {
    this.#removeInteractions(({ order }) => order === work.order);
  }

  /** I-3: `work`（読み直し）が置き換える、同じ画面の前の Interaction の記録を外す。 */
  forgetEarlierInteractionsOfPage(work: PageWorkId): void {
    this.#removeInteractions(({ order, source }) => source.pageId === work.pageId && order !== work.order);
  }

  /**
   * DEF-330: 捨てた作業が予約していた構造（`keys`）を、開いた先で「見た」とした（`SAME_STRUCTURE_SEEN`）Interaction の記録を外す（使い回すと、その構造の証拠が Run の
   * どこにも残らない。後の作業が自分で確かめて、その構造を受け付ける）。
   */
  forgetSeenStructures(keys: ReadonlySet<string>): void {
    if (keys.size > 0) {
      this.#removeInteractions(({ source }) => {
        const key = seenStructureKeyOf(source);
        return key !== null && keys.has(key);
      });
    }
  }

  #recordsWhere(matches: (record: DecidedInteraction) => boolean): readonly DecidedInteraction[] {
    return [...this.#interactions.values()].flat().filter(matches);
  }

  #removeInteractions(matches: (record: DecidedInteraction) => boolean): void {
    for (const [key, records] of [...this.#interactions]) {
      const kept = records.filter((record) => {
        const removed = matches(record);
        record.confirmed &&= !removed;
        return !removed;
      });
      if (kept.length === 0) {
        this.#interactions.delete(key);
      } else if (kept.length < records.length) {
        this.#interactions.set(key, kept);
      }
    }
  }

  /**
   * DEF-327（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.2・4 章の I-1）: `work` が、これから自分で確かめる候補の鍵（同じ鍵の候補が
   * 2 つあれば 2 つ）に印を置く。使い回せる候補と、論理の順で前の作業の印がある候補（後に回す）には置かない。印は `endInteractionCheck`（候補ごと）か
   * `endInteractionChecks`（段・作業の終わり）で必ず外す。判定と記録は await を挟まない。
   */
  reserveInteractionChecks(keys: readonly string[], work: PageWorkId): void {
    for (const key of keys) {
      if (this.#usableInteraction(key, work) === null && !this.#checkedEarlier(key, work)) {
        this.#markInteractionCheck(key, work, (this.#interactionChecks.get(key)?.get(work.order) ?? 0) + 1);
      }
    }
  }

  /**
   * DEF-327: `work` が候補を自分で確かめ始める。`mayDefer` が真で、論理の順で前の作業の印があれば偽（呼ぶ側は候補を後に回し、`earlierInteractionChecksSettled` を
   * 待ってから確かめる。M-2: 後に回した作業の印は外し、後の作業を待たせない）。ほかは印を置いて真。
   */
  startInteractionCheck(key: string, work: PageWorkId, mayDefer = true): boolean {
    if (mayDefer && this.#checkedEarlier(key, work)) {
      this.#markInteractionCheck(key, work, 0);
      return false;
    }
    this.#markInteractionCheck(key, work, Math.max(1, this.#interactionChecks.get(key)?.get(work.order) ?? 0));
    return true;
  }

  /** DEF-327: `work` の候補 1 つの印を外す（同じ鍵の候補が残っていれば、印は残る。印がなければ何もしない）。 */
  endInteractionCheck(key: string, work: PageWorkId): void {
    this.#markInteractionCheck(key, work, (this.#interactionChecks.get(key)?.get(work.order) ?? 0) - 1);
  }

  /** DEF-327: `work` の印をすべて外す（段・作業の実行の終わり。結果・例外・断りを問わない）。 */
  endInteractionChecks(work: PageWorkId): void {
    for (const key of [...this.#interactionChecks.keys()]) {
      this.#markInteractionCheck(key, work, 0);
    }
  }

  /** 印の数を置く（0 以下なら外し、外れたら待つ作業を起こす）。 */
  #markInteractionCheck(key: string, work: PageWorkId, count: number): void {
    const marks = this.#interactionChecks.get(key) ?? new Map<number, number>();
    if (count > 0) {
      marks.set(work.order, count);
      this.#interactionChecks.set(key, marks);
    } else if (marks.delete(work.order)) {
      if (marks.size === 0) {
        this.#interactionChecks.delete(key);
      }
      this.wakeWaiters();
    }
  }

  /**
   * DEF-327: 論理の順で前の作業のその候補の確かめが済むのを、事象だけで待つ（秒の値はない）。使い回せる記録ができたか、前の作業の印がなくなったか、`stopped`
   * （halt）で終える。待つのは後の作業だけなので、循環しない。
   */
  async earlierInteractionChecksSettled(key: string, work: PageWorkId, stopped: () => boolean): Promise<void> {
    while (!stopped() && this.#usableInteraction(key, work) === null && this.#checkedEarlier(key, work)) {
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }

  /** DEF-327: 待つ作業をすべて起こす（起きた作業が、待つ理由が残るかを自分で確かめる）。halt では、止める側が呼ぶ。 */
  wakeWaiters(): void {
    for (const wake of this.#waiters.splice(0)) {
      wake();
    }
  }

  #checkedEarlier(key: string, work: PageWorkId): boolean {
    return [...this.#interactionChecks.get(key)?.keys() ?? []].some((order) => order < work.order);
  }

  /**
   * 論理の順で最初の、`work` より前の、ほかの画面の記録（自分の画面の前の記録は、この試行が置き換えるので使わない）。DEF-390 の 5 章: `occurrence` は、その最初の画面の
   * 同じ鍵の記録の何番目か（同じ鍵の候補が 1 つの状態に 2 つ以上あるとき。なければ `null`）。
   */
  #usableInteraction(key: string, work: PageWorkId, occurrence = 0): DecidedInteraction | null {
    const usable = (this.#interactions.get(key) ?? [])
      .filter(({ order, source }) => order < work.order && source.pageId !== work.pageId
        // DEF-330 の I-1: 読み直しの作業は、自分だけが証拠を持つ構造を「見た」とした記録を使わない（使うと、置き換えでその証拠が消える）。
        && (work.revisit === null || !this.#seenOnlyOn(source, (pageId) => pageId === work.pageId)));
    const first = usable.reduce<DecidedInteraction | null>((earliest, record) => (earliest === null || record.order < earliest.order ? record : earliest), null);
    return first === null ? null : usable.filter(({ order }) => order === first.order)[occurrence] ?? null;
  }

  /**
   * DEF-325（設計書 5 章）: 確定のときの照らし。`work` が使い回した記録の持ち主の作業がどれも確定し、その記録が外されていないか（I-2: ほかの作業が後から同じ鍵を
   * 記録しても変わらない）。外されていれば偽（使い回した作業も作り直す）。使い回していなければ真。
   */
  interactionReuseHolds(work: PageWorkId): boolean {
    return this.brokenInteractionReuses(work) === 0;
  }

  /** DEF-410（測りの記録）: `work` が使い回した記録のうち、確定していない・外された物の数（`interactionReuseHolds` が偽になる数）。 */
  brokenInteractionReuses(work: PageWorkId): number {
    return [...this.#reusesByWork.get(work.order) ?? []].filter(({ confirmed }) => !confirmed).length;
  }

  /**
   * DEF-317: `work` が確かめて結果の決まった Interaction の候補を記録する（同期）。DEF-330 の I-1: まだ読み直しを待つ画面だけが証拠を持つ構造を「見た」とした結果は、
   * 使い回せる結果として覚えない（読み直しでその証拠が置き換わる）。
   */
  recordDecidedInteraction(key: string, source: InteractionReuseSource, work: PageWorkId): void {
    if (!this.#seenOnlyOn(source, this.#structures.rereadPending)) {
      this.#addInteraction(key, { source, order: work.order, confirmed: false });
    }
    this.wakeWaiters();
  }

  /** 記録が「見た」構造の証拠を、`matches` の画面だけが持つか（「見た」構造がない・持ち主が分からないなら偽）。 */
  #seenOnlyOn(source: InteractionReuseSource, matches: (pageId: PageId) => boolean): boolean {
    const key = seenStructureKeyOf(source);
    const owners = key === null ? [] : [...this.#structures.ownersOf(key)];
    return owners.length > 0 && owners.every(matches);
  }

  #addInteraction(key: string, record: DecidedInteraction): void {
    this.#interactions.set(key, [...this.#interactions.get(key) ?? [], record]);
  }

  /**
   * DEF-328: 再開の初めに、保存済みの画面の記録（`holdSavedInteractions` で鍵ごとに 1 つ）を、確定した記録として入れる。`rereadUrls` の画面（EV-5 で読み直す画面）の
   * 記録は、読み直しで置き換わるので入れない。DEF-330: 「見た」構造の証拠が残っていない（残らないかもしれない）記録も入れない（`structureKept` が偽）。
   */
  adoptSavedInteractions(
    saved: ReadonlyMap<string, HeldSavedInteraction>,
    rereadUrls: ReadonlySet<string>,
    structureKept: (structureKey: string) => boolean,
  ): void {
    for (const [key, { url, source }] of saved) {
      const seen = seenStructureKeyOf(source);
      if (!rereadUrls.has(url) && (seen === null || structureKept(seen))) {
        this.#addInteraction(key, { source, order: SAVED_INTERACTION_ORDER, confirmed: true });
      }
    }
  }

  /**
   * DEF-317: `work` が使い回せる記録（なければ `null`）。DEF-325（設計書 5 章）: 確定した記録と、論理の順で前の作業のまだ確定していない記録（見込みで使い、確定の
   * ときに `interactionReuseHolds` で照らす）。
   */
  /** REV-390 の M-1: 使い回せる記録があるかだけを見る（使い回しの依存を登録しない）。 */
  hasDecidedInteraction(key: string, work: PageWorkId, occurrence = 0): boolean {
    return this.#usableInteraction(key, work, occurrence) !== null;
  }

  decidedInteraction(key: string, work: PageWorkId, occurrence = 0): InteractionReuseSource | null {
    const record = this.#usableInteraction(key, work, occurrence);
    if (record === null) {
      return null;
    }
    this.#reusesByWork.set(work.order, (this.#reusesByWork.get(work.order) ?? new Set<DecidedInteraction>()).add(record));
    return record.source;
  }

  /** レーンの口（`currentWork` は、そのレーンが今実行している作業を返す。DEF-327: `stopped` は、待ちを終える止め（halt）の中か）。Page Auditor に注入する。 */
  claimsFor(currentWork: () => PageWorkId, stopped: () => boolean = () => false): AuditMemoryClaims {
    return Object.freeze({
      claim: (key: string): boolean => this.claim(key, currentWork()),
      recordDecidedInteraction: (key: string, source: InteractionReuseSource): void => this.recordDecidedInteraction(key, source, currentWork()),
      decidedInteraction: (key: string, occurrence?: number): InteractionReuseSource | null => this.decidedInteraction(key, currentWork(), occurrence),
      hasDecidedInteraction: (key: string, occurrence?: number): boolean => this.hasDecidedInteraction(key, currentWork(), occurrence),
      reserveInteractionChecks: (keys: readonly string[]): void => this.reserveInteractionChecks(keys, currentWork()),
      startInteractionCheck: (key: string, mayDefer: boolean): boolean => this.startInteractionCheck(key, currentWork(), mayDefer),
      endInteractionCheck: (key: string): void => this.endInteractionCheck(key, currentWork()),
      endInteractionChecks: (): void => this.endInteractionChecks(currentWork()),
      earlierInteractionChecksSettled: (key: string): Promise<void> => this.earlierInteractionChecksSettled(key, currentWork(), stopped),
    });
  }
}

/** DEF-330 の I-1: 開いた状態の構造の証拠を持つ画面（確定した鍵の持ち主）と、読み直しを待つ画面か。 */
export interface OpenedStructureKeepers {
  readonly ownersOf: (structureKey: string) => ReadonlySet<PageId>;
  readonly rereadPending: (pageId: PageId) => boolean;
}

/** DEF-317: 使い回す Interaction の候補の記録（最初に確かめた画面と、その `interaction` の Evidence）。 */
export interface InteractionReuseSource {
  readonly pageId: PageId;
  readonly evidenceId: EvidenceId;
  readonly payload: InteractionEvidence;
}

/** DEF-330: 記録が、開いた先を「見た」構造として監査しなかったなら、その構造の鍵（ほかは `null`）。 */
const seenStructureKeyOf = ({ payload }: InteractionReuseSource): string | null =>
  (payload.openedState?.status === 'SAME_STRUCTURE_SEEN' ? payload.openedState.structureKey : null);

/** 覚えの中の、結果の決まった記録（持ち主の作業の順と、確定して外されていないか）。 */
interface DecidedInteraction {
  readonly source: InteractionReuseSource;
  readonly order: number;
  confirmed: boolean;
}

/** 前の実行から引き継いだ記録の順（どの作業より前）。 */
const SAVED_INTERACTION_ORDER = -1;

/** DEF-328: 保存済みの画面の、使い回せる記録（鍵つき）。 */
export interface SavedInteractionReuse {
  readonly key: string;
  readonly source: InteractionReuseSource;
}

/** M-6: 再開で持つ、鍵ごとの 1 つの記録（画面の URL つき）。 */
export interface HeldSavedInteraction {
  readonly url: string;
  readonly source: InteractionReuseSource;
}

/**
 * M-6: 保存済みの画面 `url` の使い回せる記録を、鍵ごとに 1 つだけ持つ（終わった順に呼ぶ。最初の画面の記録が残る）。読み直しうる画面（`rereadable`。読み直せばその
 * 記録は使えない）の記録は、後の読み直さない画面の記録に替える。
 */
export const holdSavedInteractions = (
  held: Map<string, HeldSavedInteraction>,
  url: string,
  reuses: readonly SavedInteractionReuse[],
  rereadable: (url: string) => boolean,
): void => {
  for (const { key, source } of reuses) {
    const current = held.get(key);
    if (current === undefined || (rereadable(current.url) && !rereadable(url))) {
      held.set(key, { url, source });
    }
  }
};

/**
 * DEF-317: 後の画面で使い回せる結果か。結果が決まり（`interactionResultDecided`）、画面に依らない（辺になる URL の変化がなく、開いた状態の監査が途中で終わって
 * いない）とき。点検の中と、再開の作り直し（`savedInteractionReusesOf`）の唯一の判定。DEF-415（設計書 def-390 の 10 章）: 主の画面の候補が、もう一度見つけられないで
 * 終わった結果（`interactionRediscoveryLost`）も使い回す（開いた状態の中の候補の結果は、開いた状態では見つけられる場合があるので使い回さない）。
 */
export const interactionReusable = (
  pageUrl: string,
  payload: InteractionEvidence,
  safety: Pick<SafetyLedgerSnapshot, 'invariantViolationCount'>,
  reasons: readonly IncompleteReason[],
): boolean => (interactionResultDecided({ ...payload, safety }) || (payload.pressTrail === undefined && interactionRediscoveryLost({ ...payload, safety })))
  && interactionIdentityShared(payload, payload.pressTrail ?? [])
  && (payload.postInteractionUrl === undefined || interactionEdgeOf(pageUrl, payload.postInteractionUrl) === null)
  && payload.openedState?.status !== 'PARTIAL'
  // REV-374 2 回目の M-5: 開いた状態を監査できなかった（見張りの終わりなど。そのビューポートの未完了の理由に残る）なら、開いた状態のない VERIFIED は使い回さない。
  && (payload.status !== 'VERIFIED' || payload.openedState !== undefined || !reasons.some(isOpenedStateReason));

/** M-5: 開いた状態の監査の段の未完了の理由か。 */
const isOpenedStateReason = ({ detail }: IncompleteReason): boolean => detail === OPENED_STATE_STAGE || detail?.startsWith(`${OPENED_STATE_STAGE}:`) === true;

/**
 * DEF-328（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.3）: 保存済みの確定した画面から、使い回せる Interaction の記録を作り直す
 * （記録の順）。保存だけで判定できないものは使わない。
 * - 候補ごとの違反の数は保存にないので、画面のどれかの Ledger に違反があれば、その画面の記録は使わない。
 * - 隔離した session を開いた印（`frozenReadRequests`）のない記録（押さずに決めた・使い回した・前の版）は使わない。
 */
export const savedInteractionReusesOf = (page: {
  readonly result: Pick<PageAuditResult, 'pageId' | 'pageUrl' | 'evidence'> & {
    readonly viewports: Readonly<Record<ViewportProfile, Pick<PageAuditResult['viewports'][ViewportProfile], 'incompleteReasons'>>>;
  };
  readonly safetyLedgerSnapshots: readonly Pick<SafetyLedgerSnapshot, 'invariantViolationCount'>[];
}): readonly SavedInteractionReuse[] => {
  const { pageId, pageUrl, evidence } = page.result;
  const invariantViolationCount = page.safetyLedgerSnapshots.reduce((sum, snapshot) => sum + snapshot.invariantViolationCount, 0);
  return evidence.flatMap((record): readonly SavedInteractionReuse[] => {
    if (record.type !== 'interaction' || record.viewport === null) {
      return [];
    }
    const { evidenceId, payload, viewport } = record;
    if (payload.frozenReadRequests === undefined || payload.reusedFrom !== undefined || !interactionReusable(pageUrl, payload, { invariantViolationCount }, page.result.viewports[viewport].incompleteReasons)) {
      return [];
    }
    return [{ key: interactionReuseKeyOf(viewport, payload, payload.pressTrail ?? []), source: { pageId, evidenceId, payload } }];
  });
};

/**
 * DEF-317: Interaction の候補の、Run で 1 回にする鍵（ビューポート・候補の ID・開いた状態まで押した並び）。鍵の形はここだけ。DEF-335: 同じ ID の候補が 2 つ以上
 * あれば、その中の順番と数も入れる（同じ ID・同じ順番・同じ数のときだけ使い回す。1 つだけの候補の鍵の形は前と同じ）。
 */
export const interactionReuseKeyOf = (
  viewport: ViewportProfile,
  candidate: InteractionCandidateIdentity,
  pressTrail: readonly InteractionPressStep[],
): string => JSON.stringify([
  'INTERACTION',
  viewport,
  ...identityKeyPartsOf(candidate),
  pressTrail.map((step) => [...identityKeyPartsOf(step), step.ordinal]),
]);

/** DEF-335: 鍵に入れる候補の見分け（候補の ID と、同じ ID の中の順番と数。I-1: 開く中身の digest も）。 */
const identityKeyPartsOf = ({ candidateId, identityOccurrence, controlledContentDigest }: InteractionCandidateIdentity): readonly (string | number | null)[] => [
  candidateId,
  ...(identityOccurrence === undefined ? [] : [identityOccurrence.position, identityOccurrence.count]),
  ...(controlledContentDigest === undefined ? [] : [controlledContentDigest]),
];

/** DEF-335 の I-1: 別の画面と同じ候補と言えるか（候補も押した並びも、開く中身が分からないものを含まない。判定はここだけ）。 */
export const interactionIdentityShared = (candidate: Omit<InteractionCandidateIdentity, 'candidateId'>, pressTrail: readonly InteractionPressStep[]): boolean =>
  candidate.controlledContentDigest !== null && pressTrail.every(({ controlledContentDigest }) => controlledContentDigest !== null);

/** Page Auditor に注入する覚えの口（鍵が初めてなら記録して真。DEF-317 の Interaction の候補の記録と、使い回せる記録。DEF-327 の確かめの印と待ち）。 */
export interface AuditMemoryClaims {
  readonly claim: (key: string) => boolean;
  readonly recordDecidedInteraction: (key: string, source: InteractionReuseSource) => void;
  /** DEF-390 の 5 章: `occurrence` は、同じ鍵の記録の何番目か（省略は最初）。 */
  readonly decidedInteraction: (key: string, occurrence?: number) => InteractionReuseSource | null;
  /** REV-390 の M-1: 使い回せる記録があるかだけ（依存を登録しない。口のない覚えは、ないとする）。 */
  readonly hasDecidedInteraction?: (key: string, occurrence?: number) => boolean;
  readonly reserveInteractionChecks: (keys: readonly string[]) => void;
  readonly startInteractionCheck: (key: string, mayDefer: boolean) => boolean;
  readonly endInteractionCheck: (key: string) => void;
  readonly endInteractionChecks: () => void;
  readonly earlierInteractionChecksSettled: (key: string) => Promise<void>;
}

/**
 * 注入がないときの Page Auditor の自前の覚え（今と同じ、その Page Auditor の中だけの集合）。DEF-317 の使い回しはしない（作業の確定がないので、前の画面を
 * 見分けられない。製品の Page Auditor は、Run Coordinator がいつも `RunAuditMemory` を注入する）。
 */
export const ownAuditMemoryClaims = (): AuditMemoryClaims => {
  const seen = new Set<string>();
  return Object.freeze({
    claim: (key: string): boolean => {
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    },
    recordDecidedInteraction: (): void => undefined,
    decidedInteraction: (): null => null,
    reserveInteractionChecks: (): void => undefined,
    startInteractionCheck: (): boolean => true,
    endInteractionCheck: (): void => undefined,
    endInteractionChecks: (): void => undefined,
    earlierInteractionChecksSettled: async (): Promise<void> => undefined,
  });
};
