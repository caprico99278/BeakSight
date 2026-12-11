/**
 * Q37f（A-01）: Interaction の段（Isolated Interaction Context）。Passive の page で候補を見つけ、候補ごとに隔離した Context で確かめ、開いた状態を幅優先で
 * 広げる（予約・使い回し・後に回す・点呼）。Page Auditor の `#collect` から呼ばれる。Page Auditor から分けた（振る舞いは同じ）。Passive の部品とは共通にしない。
 */

import type { AuditConfig } from '../../config/types.js';
import type { Clock } from '../../core/clock.js';
import type { EvidenceId, EvidencePayloadByType, EvidenceRecord } from '../../core/contracts.js';
import { awaitBeforeDeadline } from '../../core/deadline.js';
import { AuditPressPhaseClock, type DebugTimingLog, type DebugTimingScope } from '../../core/debug-timing.js';
import { collectorIncompleteReason } from '../../core/status.js';
import type { LaneBoundNavigationPacer } from '../../crawl/navigation-pacer.js';
import { sameInteractionIdentity } from '../../interaction/discover-candidates.js';
import {
  interactionPressStepOf,
  passiveRejectedInteractionResult,
  trailFirstPressMissing,
  unpressedInteractionResult,
  type AbandonedInteractionSession,
  type CoverSighting,
  type InteractionPressStep,
  type OpenedPressFacts,
} from '../../interaction/isolated-auditor.js';
import type { CoverFacts } from '../../interaction/submission-probe.js';
import type { InteractionCandidate, ReadOnlyFormPress } from '../../safety/interaction-policy.js';
import type { SafetyLedgerSnapshot } from '../../safety/safety-ledger.js';
import type { OpenedPressKey } from '../crawl-frontier.js';
import { mobileOnlyInteractionCandidates } from '../interaction-viewport-difference.js';
import {
  nestedCheckRepeatsMainScreen,
  openedCandidatesToPress,
  openedCandidateVerdictOf,
  openedPressExpandKeyOf,
  trailFactsOf,
  whyOfResult,
  type OpenedVerdictOf,
} from '../opened-state.js';
import { interactionCandidateStepOf } from '../page-audit-plan.js';
import {
  mainScreenOnlyKeyOf,
  PageDecidedPresses,
  pressedElementsIn,
  sharedAcrossPages,
  sharedOnMainScreenOnly,
  sharedPressKeyOf,
  type PressScope,
} from '../page-decided-presses.js';
import { interactionIdentityShared, interactionReusable, interactionReuseKeyOf, type AuditMemoryClaims } from '../run-audit-memory.js';
import type { AuditView } from './audit-ports.js';
import type { AuditWatch } from './audit-watch.js';
import { auditInteractionCandidate, interactionCandidateDeadline, type InteractionCandidateContext } from './interaction-candidate.js';
import { auditOpenedState, openedStructureKeyOf, type OpenedStateContext } from './interaction-opened-state.js';
import { loadWaitRequestsOf, PressLeftOutTally, pressScopeOf, type PressEnd } from './interaction-press-log.js';
import {
  INTERACTION_STOP_REASONS,
  InteractionRecordOrder,
  interactionStoppedReason,
  reusedInteractionPayloadOf,
  type ExpandableState,
  type InteractionGroupCheck,
  type InteractionTarget,
  type ObservedInteraction,
  type PendingInteraction,
} from './interaction-target.js';
import type { CollectionState, PendingOpenedState } from './viewport-state.js';

/** Interaction の段が使う、Page Auditor の口（今のページの試行の撮影を含むので、段ごとに作る）。 */
export interface InteractionStageContext {
  readonly config: AuditConfig;
  readonly clock: Clock;
  /** L0・L1: 見張りと待ち（Run の時間の上限・候補の発見の期限）。 */
  readonly watch: AuditWatch;
  /** DBG-1: 測りの記録（切なら何もしない口）。 */
  readonly debugTiming: DebugTimingLog;
  /** PERF-03 の S6: 同じ画面の中の読み込みの口（候補の読み込みを送らずに終えたら、許可を決着させる）。 */
  readonly pacer: LaneBoundNavigationPacer;
  /** DBG-1: 読み込みの間隔の待ち（`pacer` で待つ。測りの記録が入のときだけ測る）。 */
  readonly pacedNavigation: (scope: DebugTimingScope) => Promise<number>;
  /** PERF-03 の S7・DEF-317・DEF-327: Run で 1 つの覚え（決まった結果の使い回しと、確かめの予約）。 */
  readonly memory: AuditMemoryClaims;
  /** 違反を記録したか（止めたことを記録する。C18f）。 */
  readonly safetyViolationRecorded: () => boolean;
  /** DEF-236 の修正: 止めたことを記録しない違反の確かめ。 */
  readonly safetyViolationDetected: () => boolean;
  /** DEF-373: 点呼を使うか。 */
  readonly rollCall: boolean;
  /** COV-4 の区切り 3（入れ子の開いた状態）: 開いた状態の中で押す組を受け付ける口。 */
  readonly acceptOpenedPress: (press: OpenedPressKey) => boolean;
  /** COV-4 の区切り 3: 開いた状態の構造の鍵を受け付ける口。 */
  readonly acceptOpenedStructure: (structureKey: string) => boolean;
  /** M-3: 受け付けた鍵を外す口。 */
  readonly releaseOpenedStructure: (structureKey: string) => void;
  /** L5 の N5: 今のページの Desktop で見つけた候補（Desktop の段が書き、Mobile の段が読む。ページを始めるたびに `null`）。 */
  readonly desktopCandidates: { value: readonly InteractionCandidate[] | null };
  /** B-04: 後片付けで閉じきれずに手放した session（ページの終わりに閉じ直す）。 */
  readonly abandoned: Set<AbandonedInteractionSession>;
  /** DEF-408: ページ・ビューポートごとの、固定の物に覆われて押さなかった候補と、覆った物の印（確かめた順）。 */
  readonly coverSightings: WeakMap<CollectionState, CoverSighting[]>;
  /** R12-U7: 見るだけの GET の form のボタンを押す範囲（公開の Run だけ。`null` は押さない）。Passive の記録で決める判定も同じ値で行う。 */
  readonly readOnlyForms: ReadOnlyFormPress | null;
  /** 候補 1 つの段の口。 */
  readonly candidate: InteractionCandidateContext;
  /** 開いた状態の段の口。 */
  readonly openedState: OpenedStateContext;
}

/**
 * Interaction の段階（設計書 4.3.1、4.5.7、4.5.8）。Passive の page で候補を見つけ、除外されるものも含めて、
 * 見つけた順に `auditInteraction` に渡す（呼び出しの前に取り除かない。DEF-314: Passive の記録だけで押さないと決まる候補は、読み込み直さずに同じ形で
 * 記録する。`auditOneInteraction`）。渡すのは、1ページの上限（`crawl.maxInteractionsPerPage`）
 * までで、残りは理由 `interaction:limit:remaining=<件数>` で記録する（サイトへの負荷の制御の設計書 4.3）。このビューポートでサイトの
 * 不調を検知した後は、残りの候補を始めず、理由 `interaction:SITE_UNAVAILABLE:remaining=<件数>` で記録する（サイトが応答しないときに
 * Run を止める設計書 3.1）。
 * 各候補の結果は、Evidence の部分を `interaction` の Evidence に記録し、Safety の snapshot は、INTERACTION の safety の
 * Evidence と違反の集計に使う。候補の結果の状態（NOT_VERIFIABLE など）では、ビューポートの状態を変えない。
 */
export async function auditInteractions(context: InteractionStageContext, state: CollectionState): Promise<void> {
  const { view, reasons, safety, siteUnavailability, attempt, stages } = state;

  // 候補の発見は Passive の page で行うので、Passive の段階と同じく、crash と競わせ、進みの見張りで待つ（L1）。読み取りの期限（部品の既定 10 秒）は、
  // 呼び出し側から切らない値を渡して外す（`maxDomWork` は部品の既定。件数の上限は L5）。
  const discovery = await attempt('interaction-discovery', async () => {
    const found = await view.discoverInteractionCandidates(undefined, context.watch.openEndedAtMs());
    // DEF-390: 候補の場所（読めなければ、開いた状態の物と同じとは言わない）。
    return { ...found, places: await view.readCandidatePlaces(found.candidates).catch(() => null) };
  });
  if (!discovery.ok) {
    return;
  }
  // L1: Interaction の段階の期限（`overallPageTimeoutMs`）と、それに収まらない候補を始めない予算の決まりは撤廃した。候補ごとの期限（候補1つの見積もり。
  // L5 の範囲）だけを、候補を始める時刻から数える。Run の時間の上限に候補1つの見積もりが収まらなければ、残りの候補は始めない（`budget`）。
  const { completeness } = discovery.value;
  if (completeness !== 'COMPLETE') {
    reasons.push(collectorIncompleteReason('interaction-discovery', completeness));
  }
  // L5 の N5（設計者の判断 2026-11-10）: Desktop は見つけた候補を全部確かめ、その候補を控える。Mobile は、Desktop の同じページになかった候補だけを確かめる
  // （Desktop の候補が分からなければ全部）。
  const candidates = state.profile === 'desktop'
    ? discovery.value.candidates
    : mobileOnlyInteractionCandidates(context.desktopCandidates.value, discovery.value.candidates);
  if (state.profile === 'desktop') {
    context.desktopCandidates.value = discovery.value.candidates;
  } else {
    state.interactionCandidatesSameAsDesktop.value = discovery.value.candidates.length - candidates.length;
  }

  // DEF-327（設計書 `2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.2）: 前の作業が確かめている最中の候補は後に回す（`deferred`。回した順）。記録
  // （Evidence・理由・Safety・開いた状態）は、回さないときと同じ候補の順に並べ直す（辺の順・指摘の順を変えない。1 つも回さなければ何もしない）。
  const deferred: InteractionTarget[] = [];
  const recordOrder = new InteractionRecordOrder([state.evidence, reasons, safety.interactionSnapshots, state.openedStates]);
  const auditOne = async (target: InteractionTarget, remaining: number, mayDefer = true, group?: InteractionGroupCheck): Promise<'CONTINUE' | 'STOP'> => {
    const step = await recordOrder.collect(() => (group?.checked() ?? target).order, () => auditOneInteraction(context, state, target, remaining, mayDefer, group));
    if (step === 'DEFERRED') {
      deferred.push(target);
      return 'CONTINUE';
    }
    return step;
  };
  /** 後に回した候補を、前の作業の結果を待ってから確かめる（`rest` は、まだ始めていないほかの候補の数）。待つ間は間隔の許可を持たない。 */
  const auditDeferred = async (rest: number): Promise<'CONTINUE' | 'STOP'> => {
    for (let target = deferred[0]; target !== undefined; target = deferred[0]) {
      const remaining = deferred.length + rest;
      if (!mayAudit(target.index, remaining)) {
        return 'STOP';
      }
      context.pacer.releaseNavigationPermit();
      // M-1: 自分の画面の違反・crash・範囲の外への移動でも、待ちを終える。
      await stages.waitWhileUsable(
        awaitBeforeDeadline(context.memory.earlierInteractionChecksSettled(interactionReuseKeyOf(state.profile, target.candidate, target.trail)), context.watch.runDeadlineAtMs),
        context.safetyViolationDetected,
      );
      if (!mayAudit(target.index, remaining)) {
        return 'STOP';
      }
      deferred.shift();
      if (await auditOne(target, remaining, false) === 'STOP') {
        return 'STOP';
      }
    }
    return 'CONTINUE';
  };
  /** 次の候補を始めるか。1 ページの上限に達していれば、上限の中の後に回した候補を先に確かめ終える（上限は候補の順で数える）。 */
  const mayStart = async (index: number, remaining: number): Promise<boolean> => {
    const { maxInteractionsPerPage } = context.config.crawl;
    if (maxInteractionsPerPage !== undefined && index >= maxInteractionsPerPage && await auditDeferred(remaining) === 'STOP') {
      return false;
    }
    return mayAudit(index, remaining + deferred.length);
  };
  /**
   * 次の候補を始めるか（順は `interactionCandidateStepOf`: 段が止まった → 違反（Task 19 の前の整理の設計書 4.5）→ このビューポートの不調（設計書 3.1）→
   * 1 ページの上限（負荷の制御の設計書 4.3。L14: 利用者が指定したときだけ）。始めない候補では、ページの読み込みの間隔の待ちも呼ばない。止めたら、始めなかった
   * 候補の件数を理由に残し、偽を返す。`index` は監査を始めた候補の数（失敗した候補も数える）。
   */
  const mayAudit = (index: number, remaining: number): boolean => {
    const step = interactionCandidateStepOf({
      stopped: stages.stopped,
      violationRecorded: context.safetyViolationRecorded,
      siteUnavailable: siteUnavailability.detected !== null,
      index,
      maxInteractionsPerPage: context.config.crawl.maxInteractionsPerPage,
    });
    if (step.kind === 'STOP') {
      reasons.push(interactionStoppedReason(step.reason, remaining));
    }
    return step.kind === 'AUDIT';
  };
  /**
   * DEF-373（設計書 `2026-12-01-beaksight-def-373-interaction-roll-call-design.md`）: 同じ読み込みで照らせる候補の組（主の画面か、1 つの開いた状態）を確かめる。
   * まだ見ていない候補が残る間だけ読み込み、1 回の読み込みでは 1 つだけ確かめる（押せる最初の候補）。読み込みで押せないと見えた候補は残し、後の読み込みで
   * 押せれば押す。見ていない候補がなくなったら（止めるときも）、残りを最後に見た読み込みの結果で記録する。始めた候補は `start` が受け付ける（断れば `null`）。
   */
  const auditGroup = async (
    members: readonly { readonly candidate: InteractionCandidate; readonly start: () => InteractionTarget | null }[],
    trail: readonly InteractionPressStep[],
    startIndex: () => number,
    remainingOf: (unobserved: number) => number,
    /** DEF-395: ほかのページの結果を使い回せる候補か（点呼に入れず、自分の番で使い回す）。 */
    reusedElsewhere: (candidate: InteractionCandidate) => boolean = () => false,
  ): Promise<'CONTINUE' | 'STOP'> => {
    const pending = members.map((member): PendingInteraction => {
      let target: InteractionTarget | null = null;
      return {
        candidate: member.candidate,
        target: () => target,
        start: () => {
          target ??= member.start();
          return target;
        },
        observed: null,
      };
    });
    const remove = (entry: PendingInteraction): void => {
      pending.splice(pending.indexOf(entry), 1);
    };
    /** 止めるときの、見た候補の記録（読み込まない）。 */
    const stop = async (): Promise<'STOP'> => {
      for (const { observed, start } of pending) {
        const target = observed === null ? null : start();
        if (observed !== null && target !== null) {
          await recordOrder.collect(() => target.order, async () => recordObservedInteraction(context, state, target, observed));
        }
      }
      return 'STOP';
    };
    const keyOf = (candidate: InteractionCandidate): string => interactionReuseKeyOf(state.profile, candidate, trail);
    /** 点呼に入れる候補か（Passive の記録・使い回しで決まる候補と、前の作業が確かめている候補は、自分の番で扱う）。 */
    const callable = (candidate: InteractionCandidate): boolean => passiveRejectedInteractionResult(candidate, context.readOnlyForms) === null
      && context.memory.decidedInteraction(keyOf(candidate)) === null && !reusedElsewhere(candidate)
      && (!interactionIdentityShared(candidate, trail) || context.memory.startInteractionCheck(keyOf(candidate), true));
    for (;;) {
      const unobserved = pending.filter(({ observed }) => observed === null);
      const entry = unobserved[0] ?? pending[0];
      if (entry === undefined) {
        return 'CONTINUE';
      }
      const remaining = remainingOf(unobserved.length);
      if (unobserved.length > 0 && !mayAudit(entry.target()?.index ?? startIndex(), remaining)) {
        return await stop();
      }
      const target = entry.start();
      if (target === null) {
        remove(entry);
        continue;
      }
      let checked = entry;
      let checkedWasObserved = false;
      // DEF-390: 並びの最初の押下が再現しないと分かった並びの残りは、開き直さずに同じ理由で記録する。
      const trailEnd = trailEnds.get(trail);
      if (trailEnd !== undefined && trailEnd !== 'REPLAYED' && entry.observed === null) {
        const { evidenceId, reasonDetail } = trailEnd;
        const known = { result: unpressedInteractionResult(target.candidate, 'TRAIL_NOT_REPRODUCED', reasonDetail), evidenceId, why: 'TRAIL_FIRST_PRESS_LOST' };
        remove(entry);
        if (await auditOne({ ...target, known }, remaining) === 'STOP') {
          return await stop();
        }
        continue;
      }
      const step = await auditOne(target, remaining, true, {
        observed: entry.observed,
        recorded: ({ evidenceId, payload }) => {
          if (trail.length > 0 && !trailEnds.has(trail)) {
            trailEnds.set(trail, trailFirstPressMissing(payload) ? { evidenceId, reasonDetail: payload.reasonDetail } : 'REPLAYED');
          }
        },
        checked: () => checked.target() ?? target,
        restAfterChecked: () => remaining - (checkedWasObserved ? 0 : 1),
        rollCall: !context.rollCall ? undefined : () => {
          const called = pending.filter((other) => other === entry || callable(other.candidate));
          return {
            candidates: called.map(({ candidate }) => candidate),
            position: called.indexOf(entry),
            admit: (position) => {
              const other = called[position];
              if (other === undefined || checked !== entry) {
                return false;
              }
              if (other.start() === null) {
                remove(other);
                return false;
              }
              checked = other;
              checkedWasObserved = other.observed !== null;
              return true;
            },
            observe: (observations, evidenceId) => {
              for (const { position, result } of observations) {
                const other = called[position];
                if (other !== undefined) {
                  other.observed = result === null ? null : { result, evidenceId };
                }
              }
            },
          };
        },
      });
      remove(checked);
      if (step === 'STOP') {
        return await stop();
      }
    }
  };
  // 主の画面の記録（主の候補を確かめ終えるまでは、その時点のもの）。
  const mainChecksOf = (): readonly EvidencePayloadByType['interaction'][] =>
    state.evidence.flatMap((record) => (record.type === 'interaction' && record.payload.pressTrail === undefined ? [record.payload] : []));
  // DEF-374: 広げた状態（押した並び）ごとの、候補の結果の口。親は幅優先で先に広げている（まだ決まっていない候補は `null` で、今までどおり押す）。
  const expanded = new Map<string, OpenedVerdictOf>();
  // DEF-374 の 6 章: 置かれた所が変わったので押した物で開いた状態（押した並び）。その先では、同じ決まりを当てない。
  const affectedTrails = new Set<string>();
  const checksAt = (trail: readonly InteractionPressStep[]): readonly EvidencePayloadByType['interaction'][] => {
    const text = JSON.stringify(trail);
    return state.evidence.flatMap((record) => (
      record.type === 'interaction' && record.payload.pressTrail !== undefined && JSON.stringify(record.payload.pressTrail) === text ? [record.payload] : []));
  };
  const verdictsOf = (trail: readonly InteractionPressStep[], mainChecks: readonly EvidencePayloadByType['interaction'][]): OpenedVerdictOf => (trail.length === 0
    ? (before, noteUnknown) => openedCandidateVerdictOf({ candidate: before, candidates, checks: mainChecks, parent: null, noteUnknown, readOnlyForms: context.readOnlyForms })
    : expanded.get(JSON.stringify(trail)) ?? ((_before, noteUnknown) => {
      noteUnknown?.('PARENT_NOT_EXPANDED');
      return null;
    }));
  // DEF-390: 同じページの、結果が決まった確かめ（鍵ごとの数）。
  const decidedPresses = new PageDecidedPresses(state.evidence);
  const mainScope = { trail: [], candidates, places: discovery.value.places };
  decidedPresses.addScope(mainScope);
  /**
   * DEF-390 の 5 章: 候補の、ほかのページと共通の鍵（`reuse` が真なら、ほかのページの結果を使い回してよい）。`occurrence` は、同じ状態の同じ鍵の候補の中の何番目か。
   */
  const sharedOf = (scope: PressScope, candidate: InteractionCandidate, reuse: boolean): Pick<InteractionTarget, 'shared'> => {
    const shared = sharedPressKeyOf(state.profile, scope, candidate);
    if (shared === null) {
      return {};
    }
    const occurrence = scope.candidates.filter((other) => other.ordinal < candidate.ordinal && sharedPressKeyOf(state.profile, scope, other)?.key === shared.key).length;
    return { shared: { ...shared, occurrence, reuse } };
  };
  /** 5 章・DEF-395: ほかのページで同じ鍵の結果が決まっているか（REV-390 の M-1: 照会だけ。使い回しの依存は、記録を作るときに登録する）。 */
  const decidedOnOtherPage = (scope: PressScope, candidate: InteractionCandidate): boolean => {
    const { shared } = sharedOf(scope, candidate, true);
    return shared !== undefined && (context.memory.hasDecidedInteraction?.(shared.key, shared.occurrence) === true
      // DEF-415: 主の画面の候補は、もう一度見つけられないで終わった結果も使い回す。
      || (scope.trail.length === 0 && context.memory.hasDecidedInteraction?.(mainScreenOnlyKeyOf(shared.key), shared.occurrence) === true));
  };
  /** 開いた状態の候補のうち、今の時点で押す物（`press`）と、押さないわけ（何も変えない）。 */
  const planOf = (opened: ExpandableState, traced: boolean) => {
    const mainChecks = mainChecksOf();
    // DEF-374: 押下が変えなかった同じ要素で、親の状態で結果が決まったものは確かめない（DEF-331 と同じく、予約・記録・上限の数に入れない）。
    const parentVerdictOf = verdictsOf(opened.trail.slice(0, -1), mainChecks);
    const whys = new Map<InteractionCandidate, string>();
    const mainWhys = new Map<InteractionCandidate, string>();
    const split = openedCandidatesToPress({
      trace: traced ? { changes: opened.pressChanges ?? [], why: (candidate, why) => { whys.set(candidate, why); } } : undefined,
      candidates: opened.candidates, unchanged: opened.unchanged, verdictOf: parentVerdictOf, afterAffected: opened.trail.some((_step, index) => affectedTrails.has(JSON.stringify(opened.trail.slice(0, index + 1)))),
    });
    const repeatsMain = new Set(split.press.filter((candidate) => nestedCheckRepeatsMainScreen(
      { candidate, trail: opened.trail, mainCandidates: candidates, mainChecks, loadedControls: opened.loadedControls, readOnlyForms: context.readOnlyForms },
      traced ? (why) => { mainWhys.set(candidate, why); } : undefined,
    )));
    // DEF-390 の 1: 置かれた所が変わったので押す物（groupOnce）と、直前に押した要素そのもの（案 乙）は省かない。
    const alwaysPressed = new Set([...split.affected, ...pressedElementsIn(opened.candidates, opened.trailStates.at(-1))]);
    const decidedElsewhere = decidedPresses.decidedAmong(opened, new Set(split.press.filter((candidate) => !repeatsMain.has(candidate) && !alwaysPressed.has(candidate))));
    return {
      split, repeatsMain, decidedElsewhere, whys, mainWhys, parentVerdictOf, alwaysPressed,
      press: split.press.filter((candidate) => !repeatsMain.has(candidate) && !decidedElsewhere.has(candidate)),
    };
  };
  const nestedToPress = (opened: ExpandableState): readonly InteractionCandidate[] =>
    planOf(opened, false).press.filter((candidate) => passiveRejectedInteractionResult(candidate, context.readOnlyForms) === null);
  // DEF-390: 押した並び（開いた状態が持つ並びそのもの）ごとの、押し直しの最初の結果（最初の押下の候補がなければ、その記録）。
  const trailEnds = new Map<readonly InteractionPressStep[], 'REPLAYED' | { readonly evidenceId: EvidenceId; readonly reasonDetail: string | null }>();
  let leftOut = 0;
  // DEF-389: 押下ごとの記録（測りの記録が切なら `null` で、何も組み立てない）。
  const tally = context.debugTiming.enabled ? new PressLeftOutTally(context.debugTiming, state) : null;
  // DEF-398: `pageKey` は、押すと決めた時点の鍵の部品と違い（入のときだけ求める）。
  const traceOf = (why: string, mainWhy: string | undefined, pageKey: () => Readonly<Record<string, string>>): Pick<InteractionTarget, 'trace'> => (tally === null ? {}
    : { trace: { why, main: mainWhy, leftOut: tally.add, pageKey: pageKey() } });
  try {
    // I-1（同じ設計書 4 章）: これから確かめる主の候補すべてに印を置く（1 ページの上限の外は除く）。
    const withinLimit = candidates.slice(0, context.config.crawl.maxInteractionsPerPage);
    reserveInteractionChecks(context, state, withinLimit, []);
    const beyondLimit = candidates.length - withinLimit.length;
    const main = withinLimit.map((candidate, index) => ({
      candidate, start: (): InteractionTarget => ({
        candidate, index, order: index, trail: [], trailStructureKey: null, earlierStates: [], nestedToPress,
        ...traceOf('MAIN', undefined, () => decidedPresses.explain(mainScope, candidate, 'MAIN')),
        // DEF-395: 主の画面の候補も、今の使い回し（DEF-317）で使い回せなければ、5 章の鍵でほかのページの結果を使い回す（小窓の中・場所が「ページ」・読めない物は
        // 使い回さない）。結果は、ほかのページのためにも覚える。
        ...sharedOf(mainScope, candidate, true),
      }),
    }));
    // 主の候補は、上限の中なので、番号を渡さなくてよい（0 は、いつも上限の中か、上限が 0 で組が空）。
    if (await auditGroup(main, [], () => 0, (unobserved) => unobserved + beyondLimit + deferred.length, (candidate) => decidedOnOtherPage(mainScope, candidate)) === 'STOP') {
      return;
    }
    if (beyondLimit > 0 && !await mayStart(withinLimit.length, beyondLimit)) {
      return;
    }
    // DEF-327: 主の画面の後に回した候補は、入れ子の候補より前に確かめ終える（開いた状態を広げる順も、候補の順）。
    if (await auditDeferred(0) === 'STOP') {
      return;
    }
    recordOrder.restore();
    tally?.write([]);

    // COV-4 の区切り 3（入れ子の開いた状態。設計者の判断 2026-11-10）: 開いた状態を幅優先で広げる（開いた順。`state.openedStates` は、確かめるたびに後ろに
    // 増える）。開いた状態の中の候補は、（その状態の構造の鍵、候補の ID、順番）がまだ見ていない組だけを、開くまでの押下の並びを押し直してから確かめる。
    // 終わりは、新しい構造の鍵の開いた状態が出なくなったとき（深さ・回数の上限は置かない）。
    let nextIndex = candidates.length;
    let nextOrder = candidates.length;
    for (let position = 0; position < state.openedStates.length; position += 1) {
      const opened = state.openedStates[position];
      if (opened === undefined) {
        continue;
      }
      decidedPresses.addScope(opened);
      let plan = planOf(opened, tally !== null);
      // DEF-390: 同じ鍵の確かめが後に回っているなら、その結果を待ってから決める（並列でも、待たないときと同じ物を押す）。
      const keys = new Set(plan.press.map((candidate) => decidedPresses.keyAt(opened.trail, candidate)));
      if (deferred.some(({ trail, candidate }) => {
        const key = decidedPresses.keyAt(trail, candidate);
        return key !== null && keys.has(key);
      })) {
        if (await auditDeferred(0) === 'STOP') {
          return;
        }
        plan = planOf(opened, tally !== null);
      }
      const { split, repeatsMain, decidedElsewhere, whys, mainWhys, parentVerdictOf } = plan;
      for (const candidate of split.affected) {
        affectedTrails.add(JSON.stringify([...opened.trail, interactionPressStepOf(candidate)]));
      }
      for (const { candidate, verdict } of split.left) {
        tally?.add(`${verdict.decided ? 'PARENT_DECIDED' : 'PARENT_REPEATED'}:${whyOfResult(verdict.reason)}`);
        context.memory.endInteractionCheck(interactionReuseKeyOf(state.profile, candidate, opened.trail));
        leftOut += 1;
      }
      const leftVerdicts = new Map(split.left.map(({ candidate, verdict }) => [candidate, verdict]));
      expanded.set(JSON.stringify(opened.trail), (before, noteUnknown) => {
        const own = opened.candidates.filter((candidate) => sameInteractionIdentity(candidate, before));
        const [only] = own;
        if (only === undefined || own.length > 1) {
          noteUnknown?.(only === undefined ? 'NO_CANDIDATE' : 'CANDIDATES_NOT_UNIQUE');
          return null;
        }
        const earlier = opened.unchanged.find(({ after }) => after.ordinal === only.ordinal && sameInteractionIdentity(after, only))?.before;
        return leftVerdicts.get(only) ?? decidedElsewhere.get(only) ?? openedCandidateVerdictOf({
          candidate: only,
          candidates: opened.candidates,
          checks: checksAt(opened.trail),
          parent: earlier === undefined ? null : parentVerdictOf(earlier),
          noteUnknown,
          readOnlyForms: context.readOnlyForms,
        });
      });
      // DEF-331・DEF-390: 主の画面で確かめた候補の繰り返しと、同じ鍵の確かめがこのページで決まった候補は確かめない（組の予約を取らず、記録も作らず、上限の数にも
      // 入れない）。
      for (const candidate of split.press.filter((other) => !plan.press.includes(other))) {
        // DEF-405: 主の画面の、別のページの結果の使い回しだけで決まった鍵は `REUSED_DECIDED`。
        tally?.add(repeatsMain.has(candidate) ? 'MAIN_SCREEN' : decidedElsewhere.get(candidate)?.reused === true ? 'REUSED_DECIDED' : 'PAGE_DECIDED');
        context.memory.endInteractionCheck(interactionReuseKeyOf(state.profile, candidate, opened.trail));
        leftOut += 1;
      }
      tally?.write(opened.trail);
      const nested = plan.press.map((candidate) => {
        const order = nextOrder;
        nextOrder += 1;
        const trace = traceOf(whys.get(candidate) ?? 'OTHER', mainWhys.get(candidate), () => decidedPresses.explain(opened, candidate,
          split.affected.includes(candidate) ? 'GROUP_ONCE' : plan.alwaysPressed.has(candidate) ? 'PRESSED_ELEMENT' : undefined));
        return {
          candidate,
          start: (): InteractionTarget | null => {
            if (!context.acceptOpenedPress({
              structureKey: opened.openedState.structureKey,
              // REV-338 の I-1: 押す組は、開く中身の文が変わるだけでは新しくならない鍵で見る（入れ子が終わる）。
              expandKey: openedPressExpandKeyOf({ replayKey: opened.replayKey, candidate, trail: opened.trail, url: state.url }),
              candidateId: candidate.candidateId,
              ordinal: candidate.ordinal,
            })) {
              context.memory.endInteractionCheck(interactionReuseKeyOf(state.profile, candidate, opened.trail));
              tally?.add('PRESS_SEEN');
              return null;
            }
            const index = nextIndex;
            nextIndex += 1;
            return {
              candidate, index, order, trail: opened.trail, trailStructureKey: opened.replayKey, earlierStates: opened.trailStates, nestedToPress, ...trace,
              ...sharedOf(opened, candidate, !plan.alwaysPressed.has(candidate)),
            };
          },
        };
      });
      // DEF-390 の 5 章: ほかのページで同じ鍵の結果が決まった候補は、開き直さずに使い回しの記録を作る（組の点呼には入れない）。
      const sharedReused = new Set(nested.flatMap(({ candidate }) => (!plan.alwaysPressed.has(candidate) && decidedOnOtherPage(opened, candidate) ? [candidate] : [])));
      for (const { start } of nested.filter((member) => sharedReused.has(member.candidate) && !opened.covered.has(member.candidate))) {
        if (!await mayStart(nextIndex, 1)) {
          return;
        }
        const target = start();
        if (target !== null && await auditOne(target, 1 + deferred.length) === 'STOP') {
          return;
        }
      }
      // DEF-390 の 2: 覆われていると読めた候補は、開き直さずに記録する（前の作業が確かめているなら、今までどおり後に回す）。
      for (const { candidate, start } of nested.filter((member) => opened.covered.has(member.candidate))) {
        if (!await mayStart(nextIndex, 1)) {
          return;
        }
        const target = start();
        const known = {
          result: unpressedInteractionResult(candidate, 'TARGET_COVERED_BY_OTHER', null), evidenceId: opened.interactionEvidenceId,
          why: opened.covered.get(candidate) ?? 'COVERED_READ',
        };
        if (target !== null && await auditOne({ ...target, known }, 1 + deferred.length) === 'STOP') {
          return;
        }
      }
      const toLoad = nested.filter(({ candidate }) => !opened.covered.has(candidate) && !sharedReused.has(candidate));
      // DEF-373: 上限は候補の順で数えるので、1 ページの上限に残る数ずつ組にする（断った候補は数えない）。
      while (toLoad.length > 0) {
        if (!await mayStart(nextIndex, 1)) {
          return;
        }
        const limit = context.config.crawl.maxInteractionsPerPage;
        const members = toLoad.splice(0, limit === undefined ? toLoad.length : limit - nextIndex);
        if (await auditGroup(members, opened.trail, () => nextIndex, () => 1 + deferred.length) === 'STOP') {
          return;
        }
      }
      tally?.write(opened.trail);
      // DEF-327: 広げ終えたら、後に回した入れ子の候補を確かめる（新しく開いた状態があれば、続けて広げる）。
      if (position === state.openedStates.length - 1 && await auditDeferred(0) === 'STOP') {
        return;
      }
    }
  } finally {
    recordOrder.restore();
    tally?.write([]);
    // DEF-331: 確かめなかった候補の数（効きの確かめ用。ビューポートごとに 1 行）。
    context.debugTiming.record(() => ({ point: 'AUDIT_NESTED_LEFT_OUT', pageId: state.pageId, stateId: state.stateId, counts: { candidates: leftOut } }));
    // 確かめずに終えた候補の印を残さない（後の作業が待ち続けない）。
    context.memory.endInteractionChecks();
  }
}

/** DEF-327（I-1）: これから確かめる候補に印を置く（Passive の記録だけで決まる候補は読み込まないので除く）。 */
function reserveInteractionChecks(context: InteractionStageContext, state: CollectionState, candidates: readonly InteractionCandidate[], trail: readonly InteractionPressStep[]): void {
  context.memory.reserveInteractionChecks(candidates
    // DEF-335 の I-1: 別の画面で使い回さない候補は、ほかの作業を待たせない。
    .filter((candidate) => passiveRejectedInteractionResult(candidate, context.readOnlyForms) === null && interactionIdentityShared(candidate, trail))
    .map((candidate) => interactionReuseKeyOf(state.profile, candidate, trail)));
}

/**
 * Interaction の候補を 1 つ確かめ、記録する（主の画面の候補と、COV-4 の区切り 3 の入れ子の候補で共通）。止めるべき理由を記録したら `STOP`。DEF-327:
 * `mayDefer` が真で、論理の順で前の作業が確かめている最中なら、何も記録せずに `DEFERRED`（後に回す）。DEF-373: `group` は、同じ読み込みで照らす組の口（前の
 * 読み込みで見た結果があれば、読み込まずにその結果を記録する）。
 */
async function auditOneInteraction(
  context: InteractionStageContext,
  state: CollectionState,
  target: InteractionTarget,
  remaining: number,
  mayDefer: boolean,
  group?: InteractionGroupCheck,
): Promise<'CONTINUE' | 'STOP' | 'DEFERRED'> {
  const { candidate, index, trail } = target;
  // DEF-314（ユーザーの判断 2026-11-26）: Passive の記録だけで押さないと決まる候補（見えない・送信のボタン・削除の操作。判定は読み込み直した後と同じ
  // `classifyInteractionCandidate`）は、読み込み直さずに記録する（隔離した Context も、間隔の待ちと許可もない）。主の画面・開いた状態の中・Mobile の候補で共通。
  const decided = passiveRejectedInteractionResult(candidate, context.readOnlyForms);
  if (decided !== null) {
    const { safety: snapshot, ...interaction } = decided;
    state.record('interaction', { ...interaction, ...(trail.length === 0 ? {} : { pressTrail: trail }) });
    state.safety.interactionSnapshots.push({ snapshot, candidateIndex: index });
    target.trace?.leftOut('PASSIVE_RECORD');
    return 'CONTINUE';
  }
  // DEF-317（ユーザーの判断 2026-11-26）: 同じ Run・同じビューポートで前の画面が確かめ、結果の決まった候補（入れ子は押した並びも同じ）は、読み込み直さずに
  // （隔離した Context も、間隔の待ちと許可もない）最初の画面の記録を参照する印つきで記録する。Safety の記録は最初の画面にあるので足さない（指摘を二重に作らない）。
  // DEF-324: 読み込みで別の URL へ移った画面（302 の先など）でも使い回す。移った先の辺は、Passive の読み込みの最終の URL から作る（`auditPageOutcomeOf`）。
  const key = interactionReuseKeyOf(state.profile, target.candidate, target.trail);
  const reused = context.memory.decidedInteraction(key);
  if (reused !== null) {
    context.memory.endInteractionCheck(key);
    state.record('interaction', reusedInteractionPayloadOf(reused, trail, candidate));
    target.trace?.leftOut('REUSED');
    return 'CONTINUE';
  }
  // DEF-390 の 5 章: ほかのページで同じ鍵（候補の識別・事実・場所）の結果が決まっていれば、読み込み直さずに使い回す（記録の形は DEF-317 と同じ）。
  const { shared } = target;
  // DEF-415: 主の画面の候補は、もう一度見つけられないで終わった結果も使い回す（開いた状態の中の候補は引かない）。
  const sharedSource = shared?.reuse !== true ? null : context.memory.decidedInteraction(shared.key, shared.occurrence)
    ?? (trail.length === 0 ? context.memory.decidedInteraction(mainScreenOnlyKeyOf(shared.key), shared.occurrence) : null);
  if (shared !== undefined && sharedSource !== null) {
    context.memory.endInteractionCheck(key);
    state.record('interaction', reusedInteractionPayloadOf(sharedSource, trail, candidate));
    target.trace?.leftOut(`PAGE_REUSED:${shared.kind}`);
    return 'CONTINUE';
  }
  // DEF-327: 前の作業が確かめる（確かめている）候補なら、後に回す。待った後（`mayDefer` が偽）は、ほかの作業を待たずに自分で確かめる（M-2）。
  if (interactionIdentityShared(candidate, trail) && !context.memory.startInteractionCheck(key, mayDefer)) {
    return 'DEFERRED';
  }
  const known = group?.observed ?? target.known ?? null;
  if (known !== null) {
    recordObservedInteraction(context, state, target, known);
    return 'CONTINUE';
  }
  try {
    // ページの読み込みの間隔を守る（負荷の制御の設計書 4.1）。候補の監査は、隔離した Context で対象のページを読み込むためである。
    // 2件目以降の候補の開始の時刻は、待った後の現在の時刻である。
    await context.pacedNavigation({ pageId: state.pageId, stateId: state.stateId });
    if (!context.debugTiming.enabled) {
      return await auditPacedInteraction(context, state, target, remaining, null, group);
    }
    const ended: PressEnd = {
      result: 'NOT_RECORDED', opened: 'NONE', changes: [], phases: new AuditPressPhaseClock(() => context.clock.now()), cover: null,
      loadWait: loadWaitRequestsOf(context.clock, state.url, context.config.site.allowedOrigins),
    };
    try {
      return await context.debugTiming.measure('AUDIT_PRESS', () => pressScopeOf(state, group?.checked() ?? target, ended),
        () => auditPacedInteraction(context, state, target, remaining, ended, group));
    } finally {
      // DEF-389: 押下の直後に追記する（待たない。書く順は口が守る）。
      void context.debugTiming.flush();
    }
  } finally {
    // PERF-03 の S6（設計書 4 章の (b)）: 候補の読み込みを送らずに終えた（期限で始めなかった・作れなかった・例外）なら、許可を決着させる（送った許可は
    // 決着済みなので何もしない。候補には見せたままの待ちはない）。
    context.pacer.releaseNavigationPermit();
    // DEF-327: 確かめ終えた（結果は、この前に記録した）。待つ後の作業を起こす（DEF-373: 点呼で選んだ候補。残した候補の印は残す）。
    const checked = group?.checked() ?? target;
    context.memory.endInteractionCheck(interactionReuseKeyOf(state.profile, checked.candidate, checked.trail));
  }
}

/** DEF-373・DEF-390: 前の読み込みで見た結果を、読み込まずに記録する（Safety は自分の除外の事実だけ。読み込みの参照を付ける）。 */
function recordObservedInteraction(context: InteractionStageContext, state: CollectionState, target: InteractionTarget, { result, evidenceId, why }: ObservedInteraction & { readonly why?: string }): void {
  const { safety: snapshot, rollCall: _rollCall, ...interaction } = result;
  const recorded = state.record('interaction', {
    ...interaction,
    observedIn: Object.freeze({ evidenceId }),
    ...(target.trail.length === 0 ? {} : { pressTrail: target.trail }),
  });
  target.trace?.leftOut(why ?? 'OBSERVED_IN_ROLL_CALL');
  recordReusableInteraction(context, state, target, recorded, snapshot);
  state.safety.interactionSnapshots.push({ snapshot, candidateIndex: target.index });
  context.memory.endInteractionCheck(interactionReuseKeyOf(state.profile, target.candidate, target.trail));
}

/** DEF-317: 結果が決まり、画面に依らない（辺になる URL の変化がなく、開いた状態の監査が途中で終わっていない）なら、後の画面で使い回せるように記録する。 */
function recordReusableInteraction(context: InteractionStageContext, state: CollectionState, target: InteractionTarget, recorded: EvidenceRecord, snapshot: SafetyLedgerSnapshot): void {
  if (recorded.type === 'interaction' && interactionReusable(state.url, recorded.payload, snapshot, state.reasons)) {
    const source = { pageId: state.pageId, evidenceId: recorded.evidenceId, payload: recorded.payload };
    context.memory.recordDecidedInteraction(interactionReuseKeyOf(state.profile, target.candidate, target.trail), source);
    // DEF-390 の 5 章: ほかのページの、同じ鍵の候補のためにも覚える。DEF-415: もう一度見つけられないで終わった主の画面の候補は、主の画面の候補だけが引く鍵で覚える。
    if (target.shared !== undefined && sharedAcrossPages(recorded.payload)) {
      context.memory.recordDecidedInteraction(target.shared.key, source);
    } else if (target.shared !== undefined && target.trail.length === 0 && sharedOnMainScreenOnly(recorded.payload)) {
      context.memory.recordDecidedInteraction(mainScreenOnlyKeyOf(target.shared.key), source);
    }
  }
}

/**
 * `auditOneInteraction` の、間隔を待った後の本体。DEF-373: 点呼（`group`）があれば、確かめるのは読み込みの中で選んだ候補（`checked`）。DEF-389: `ended` は、測りの記録に
 * 書く終わり方の受け口（切なら `null`）。
 */
async function auditPacedInteraction(
  context: InteractionStageContext,
  state: CollectionState,
  given: InteractionTarget,
  remaining: number,
  ended: PressEnd | null,
  group?: InteractionGroupCheck,
): Promise<'CONTINUE' | 'STOP'> {
  const { trail, trailStructureKey } = given;
  const checked = (): InteractionTarget => group?.checked() ?? given;
  const { url, viewportSize, reasons, safety, record, attempt } = state;
  const deadlineAtMs = interactionCandidateDeadline(context.candidate, context.clock.now());
  if (deadlineAtMs === null) {
    reasons.push(interactionStoppedReason(INTERACTION_STOP_REASONS.budget, remaining));
    return 'STOP';
  }
  // 候補は隔離した Context で監査するので、Passive の page の crash とも、ページの期限とも競わせない（幅の走査と同じ）。
  // 候補の監査は、候補ごとの期限（`deadlineAtMs`）を受け取って自分で守る。
  // COV-4 の区切り 3: 確かめ終えた操作で開いた状態の監査（操作の部品の口 `afterVerified` から呼ばれる）。
  let opened: Omit<PendingOpenedState, 'interactionEvidenceId'> | null = null;
  // M-3: この確かめで受け付けた構造の鍵（開いた状態の記録を残さずに終わったら外す。終わった後に遅れて来た受け付けは断る）。
  const acceptance: { key: string | null; ended: boolean } = { key: null, ended: false };
  const acceptStructure = (structureKey: string): boolean => {
    if (acceptance.ended || !context.acceptOpenedStructure(structureKey)) {
      return false;
    }
    acceptance.key = structureKey;
    return true;
  };
  const endAcceptance = (recorded: boolean): void => {
    acceptance.ended = true;
    if (!recorded && acceptance.key !== null) {
      context.releaseOpenedStructure(acceptance.key);
    }
  };
  const afterVerified = async (openedView: AuditView, facts: OpenedPressFacts): Promise<void> => {
    // DBG-1: 開いた状態の確かめの時間を測る（切なら何もしない）。
    const { candidate: pressed, earlierStates, nestedToPress, trace } = checked();
    opened = await context.debugTiming.measure('AUDIT_STAGE', () => ({ pageId: state.pageId, stateId: state.stateId, part: 'opened-state' }),
      () => auditOpenedState(context.openedState, state, openedView, [...trail, interactionPressStepOf(pressed)], acceptStructure, { ...facts, pressed, earlierStates, nestedToPress, ...(trace === undefined ? {} : { trace }) }, ended?.phases.enter));
  };
  const rollCall = group?.rollCall?.();
  // 入れ子の候補は、押し直した結果が記録と同じかを確かめる（DEF-379: 事実のない並びは、画面全体が同じ構造かを見る）。
  const nested = trail.length === 0 || trailStructureKey === null
    ? undefined
    : {
      pressTrail: trail,
      trailFacts: trailFactsOf(trail, given.earlierStates),
      verifyTrail: async (pressedView: AuditView): Promise<boolean> => (await openedStructureKeyOf(context.watch, pressedView, state.pageId, url)) === trailStructureKey,
    };
  // DEF-408: 覆われて押さなかったときの、覆った物の事実（測りの記録の入切によらず読む）。
  let coverSeen: CoverFacts | null = null;
  const audited = await attempt(
    'interaction',
    () => auditInteractionCandidate(context.candidate, url, given.candidate, () => checked().index, viewportSize, deadlineAtMs, state, afterVerified, nested, rollCall, ended ?? undefined,
      (facts) => { coverSeen = facts; }),
    false,
  );
  ended?.phases.enter('OTHER');
  const target = checked();
  const { index } = target;
  if (!audited.ok) {
    endAcceptance(false);
    return 'CONTINUE';
  }
  if (audited.value.kind === 'CLEANUP_FAILED') {
    endAcceptance(false);
    if (ended !== null) {
      ended.result = audited.value.kind;
    }
    safety.interactionSnapshots.push({ snapshot: audited.value.safety, candidateIndex: index });
    reasons.push(interactionStoppedReason(INTERACTION_STOP_REASONS.cleanup, group?.restAfterChecked() ?? remaining - 1));
    if (!audited.value.abandoned.isClosed()) {
      context.abandoned.add(audited.value.abandoned);
    }
    return 'STOP';
  }
  const { safety: snapshot, rollCall: called, ...interaction } = audited.value.result;
  // DEF-408: 固定の物に覆われて押さなかった候補を覚える（後の開いた状態で、同じ位置・同じ物に覆われていれば、開き直さない）。
  const cover = coverSeen as CoverFacts | null;
  if (interaction.reason === 'TARGET_COVERED_BY_OTHER' && cover?.position === 'FIXED' && cover.mark !== undefined) {
    const sightings = context.coverSightings.get(state) ?? [];
    sightings.push({ candidate: target.candidate, mark: cover.mark });
    context.coverSightings.set(state, sightings);
  }
  const openedResult = opened as Omit<PendingOpenedState, 'interactionEvidenceId'> | null;
  if (ended !== null) {
    ended.result = whyOfResult(`${interaction.status} ${interaction.reason}`);
    ended.opened = openedResult?.openedState.status ?? 'NONE';
  }
  endAcceptance(openedResult !== null);
  const interactionRecord = record('interaction', {
    ...interaction,
    ...(trail.length === 0 ? {} : { pressTrail: trail }),
    ...(openedResult === null ? {} : { openedState: openedResult.openedState }),
  });
  rollCall?.observe(called?.observations ?? [], interactionRecord.evidenceId);
  if (interactionRecord.type === 'interaction') {
    group?.recorded(interactionRecord);
  }
  if (openedResult !== null && openedResult.openedState.status !== 'SAME_STRUCTURE_SEEN') {
    state.openedStates.push({ ...openedResult, ...(ended === null ? {} : { pressChanges: ended.changes }), interactionEvidenceId: interactionRecord.evidenceId });
    // I-1: 開いた状態の中の候補にも、記録した時点で印を置く（1 ページの上限の外は除く）。
    const limit = context.config.crawl.maxInteractionsPerPage;
    const nestedLimit = limit === undefined ? undefined : Math.max(0, limit - index - 1);
    reserveInteractionChecks(context, state, openedResult.candidates.slice(0, nestedLimit), openedResult.trail);
  }
  recordReusableInteraction(context, state, target, interactionRecord, snapshot);
  // BN-a: 候補の番号（候補の発見の順）と組にして残す。
  safety.interactionSnapshots.push({ snapshot, candidateIndex: index });
  return 'CONTINUE';
}
