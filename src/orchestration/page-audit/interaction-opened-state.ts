/**
 * Q37f（A-01）: 確かめ終えた操作で開いた状態（凍結したままの隔離した page。Isolated Interaction Context）の監査の段（COV-4 の区切り 3）。Page Auditor から
 * 分けた（振る舞いは同じ）。Passive の部品とは共通にしない。
 */

import { rm } from 'node:fs/promises';
import type { AuditConfig } from '../../config/types.js';
import { screenshotRelativePath } from '../../core/artifact-layout.js';
import type { Clock } from '../../core/clock.js';
import {
  openedEvidenceStateIdOf,
  type EvidenceCapture,
  type EvidenceId,
  type EvidencePayloadByType,
  type EvidenceRecord,
  type IncompleteReason,
  type PageId,
} from '../../core/contracts.js';
import type { NoteAuditPressPhase } from '../../core/debug-timing.js';
import type {
  NormalizedHttpUrlEvidence,
  OpenedStateEvidence,
  OpenedStateStatus,
  RevealTargetSpec,
} from '../../core/evidence-types.js';
import type { ObservationWindows } from '../../core/observation-windows.js';
import { progressWatchEndReason } from '../../core/progress-watch.js';
import { collectorIncompleteReason } from '../../core/status.js';
import { recordedDomEvidenceOf } from '../../evidence/dom-collector.js';
import type {
  CoveredCandidate,
  CoverSighting,
  InteractionPressStep,
  OpenedPressFacts,
  UnpressableCandidate,
} from '../../interaction/isolated-auditor.js';
import type { InteractionCandidate } from '../../safety/interaction-policy.js';
import { openedCandidateKeyOf, openedStateShapeOf, openedStateStructureKeyOf } from '../audit-page-structure.js';
import {
  coveredCandidatesToRead,
  coverSightingsToRead,
  openedStateRepeatsOwnTrail,
  type OpenedTrailState,
} from '../opened-state.js';
import type { AuditView } from './audit-ports.js';
import type { AuditWatch } from './audit-watch.js';
import type { InteractionTarget } from './interaction-target.js';
import { recheckAfterSettled, type PendingRecheck, type RecheckContext } from './recheck.js';
import { markTargetsOf, revealTargetsOf, stageCaptureOf, type PageScreenshots } from './screenshots.js';
import { layoutPayloadOf, type CollectionState, type CoveredWhy, type PendingOpenedState } from './viewport-state.js';

/** 開いた状態の段が使う、Page Auditor の口（今のページの試行の撮影 `shots` を含むので、Interaction の段ごとに作る）。 */
export interface OpenedStateContext {
  readonly config: AuditConfig;
  readonly clock: Clock;
  /** L0・L1: 見張りと待ち（開いた page を見張る進みの見張り）。 */
  readonly watch: AuditWatch;
  /** RB-2: 観察の窓の一式（フォーカスの確かめの位置の落ち着き）。 */
  readonly windows: ObservationWindows;
  readonly shots: PageScreenshots;
  /** AUD-2d・2e: 確かめ直しの段の口。 */
  readonly recheck: RecheckContext;
  /** DEF-408: このビューポートで、固定の物に覆われて押さなかった候補と覆った物の印（確かめた順）。 */
  readonly coverSightings: (state: CollectionState) => readonly CoverSighting[];
}

/** COV-4 の区切り 3: page の今の状態の、開いた状態の構造の鍵（DOM と、見つけた操作の候補の ID から。読み取りだけ）。 */
export async function openedStructureKeyOf(watch: Pick<AuditWatch, 'openEndedAtMs'>, view: AuditView, pageId: PageId, url: NormalizedHttpUrlEvidence): Promise<string> {
  const dom = await view.collectDomEvidence(pageId);
  const discovered = await view.discoverInteractionCandidates(undefined, watch.openEndedAtMs());
  return openedStateStructureKeyOf(dom, url, discovered.candidates.map(({ candidateId }) => candidateId));
}

/**
 * COV-4 の区切り 3（網羅の設計書 3.2 の 6。設計者の判断 2026-11-10）: 確かめ終えた操作で開いた状態（凍結したままの隔離した page）に、今の段を読み込み直さずに
 * 当てる（DOM・layout・axe・画像・フォーカスの確かめ。段は `opened-state`、状態 ID は読み込みの状態 ID に `:state-<番号>`）。
 * - 開いた状態の構造の鍵（`openedStateStructureKeyOf`）が Run の全体で見た鍵なら、監査しない（`SAME_STRUCTURE_SEEN`。DOM の読み取りの記録も残さない）。
 * - その page を見張る進みの見張りで包む。見張りに終えられたら、それまでの記録を残して `PARTIAL`。読み取りの失敗も `PARTIAL`。
 * - 指摘は、Rule の評価の段で、この状態の記録だけで作る（開く前の画面と同じ指摘を除く）。
 */
export async function auditOpenedState(
  context: OpenedStateContext,
  state: CollectionState,
  view: AuditView,
  trail: readonly InteractionPressStep[],
  acceptStructure: (structureKey: string) => boolean,
  { loadedControls, after, unchanged = [], changes = null, trailFacts, pressed, earlierStates, nestedToPress, trace }:
    OpenedPressFacts & Pick<InteractionTarget, 'earlierStates' | 'nestedToPress' | 'trace'> & { readonly pressed: InteractionCandidate },
  notePhase?: NoteAuditPressPhase,
): Promise<Omit<PendingOpenedState, 'interactionEvidenceId'> | null> {
  const { pageId, profile, url, viewportSize, record } = state;
  const config = context.config;
  const startedAt = context.clock.date().toISOString();
  const openedStateIndex = state.openedStates.length + 1;
  const stateId = openedEvidenceStateIdOf(state.stateId, openedStateIndex);
  const capture = (): EvidenceCapture => stageCaptureOf(context.clock, stateId, 'opened-state', startedAt);
  const evidenceIds: EvidenceId[] = [];
  const keep = (created: EvidenceRecord): void => {
    evidenceIds.push(created.evidenceId);
  };
  let structureKey: string | null = null;
  let replayKey: string | null = null;
  let trailState: OpenedTrailState | null = null;
  // DEF-422: 覆いのまとめた読みを捨てて、1 件ずつの今の道で読み直した回数（測りの記録）。
  const onFallback = (): void => { trace?.leftOut('COVERED_READ:BATCH_FALLBACK'); };
  let seen = false;
  let recheck: PendingRecheck | null = null;
  // DEF-375: 画像に必ず写す対象（押した物と、押下で変わった部分）と、読めなかった事実（全部を読めたら残さない）。
  const changedTargets = changes?.selectors ?? [];
  // REV-375 2 回目の M-5: 読めた部分のうち、画像に残せなかった物があるか。
  let changedPartsMissing = false;
  const changedPartsOf = (): Pick<OpenedStateEvidence, 'changedParts'> => {
    if (!config.audit.screenshots || (changes?.complete === true && !changedPartsMissing)) {
      return {};
    }
    return { changedParts: changes === null ? 'UNREAD' : changes.complete ? 'PARTIAL' : 'PRESSED_ONLY' };
  };
  // AUD-2d・2e の確かめ直しの、データの要求の口ごとの事実（凍結の中なので、ふつうは要求が止められたまま）。落ち着きの待ちのためだけなので、要求ごとの記録を
  // 持たない口にする（設計者の判断 2026-11-11）。
  const openedNetwork = view.attachDataActivity();
  // 入れ子の開いた状態（設計者の判断 2026-11-10）: 開いた状態の中の操作の候補（構造の鍵の候補の識別と、幅優先で広げる候補）。
  let openedCandidates: readonly InteractionCandidate[] = [];
  let places: ReadonlyMap<string, string> | null = null;
  // REV-390 の I-1: 押した直後に覆われていると読めた候補。DEF-421: 押した直後に届くと読めた候補（最後の読みで、押す予定の物としては読まない）。
  const coveredAtPress = new Set<InteractionCandidate>();
  const reachedAtPress = new Set<InteractionCandidate>();
  // DEF-397・DEF-421: 押下で現れた部分（押下で変わった部分を読めたときだけ。押した要素は、変わっていなくても入るので除く）。
  const appearedParts = changes?.complete === true ? changes.selectors.filter((selector) => selector !== changes.pressed) : null;
  // DEF-393: 見張りが終えた後に遅れて進んだ監査は、段を替えない。
  let noting = notePhase;
  const watched = await context.watch.onPage(view, async (signals) => {
    noting?.('OPENED_DOM');
    const dom = await view.collectDomEvidence(pageId);
    openedCandidates = (await view.discoverInteractionCandidates(undefined, context.watch.openEndedAtMs())).candidates;
    // DEF-335 の I-1: 構造の鍵は、開く中身でも見分ける。押し直しの確かめ（`replayKey`）は、読み込みごとに替わりうる文を入れない今までの鍵。
    structureKey = openedStateStructureKeyOf(dom, url, openedCandidates.map(openedCandidateKeyOf));
    replayKey = openedStateStructureKeyOf(dom, url, openedCandidates.map(({ candidateId }) => candidateId));
    trailState = { shape: openedStateShapeOf(dom, url, openedCandidates), pressed, after, facts: trailFacts };
    // REV-AUD2 の I-1（設計書 5.3 の「REV-AUD2 の後の判断」）: 開いた状態がモーダルなら、入れ子の点検の候補は小窓の中だけにする（背景は操作できない）。
    // 構造の鍵は、今までどおり全部の候補から作る。DEF-397: 印のないモーダルでも、押下で現れた画面いっぱいの幕の後ろの候補は除く（押下で変わった部分を読めた
    // ときだけ。押した要素は、変わっていなくても入るので除く）。
    const insideModal = await view.readModalCandidateOrdinals(context.watch.openEndedAtMs(), appearedParts);
    const found = openedCandidates;
    if (insideModal !== null) {
      openedCandidates = openedCandidates.filter(({ ordinal }) => insideModal.includes(ordinal));
    }
    if (!acceptStructure(structureKey)) {
      seen = true;
      return;
    }
    // DEF-390: 候補の場所（読めなければ、同じ物とは言わずに押す）。
    places = await view.readCandidatePlaces(found).catch(() => null);
    // REV-390 の I-1: 押した直後（監査の前）に、押す予定の候補が今の位置で覆われているかを読む（置き直さない）。監査の最後にも覆われているときだけ、開き直さない。
    const ownState = trailState as OpenedTrailState | null;
    const early = ownState === null || openedStateRepeatsOwnTrail(earlierStates, ownState) ? []
      : nestedToPress({ trail, candidates: openedCandidates, unchanged, loadedControls, places, trailStates: [...earlierStates, ownState] })
        .map((candidate): UnpressableCandidate => ({ candidate, reason: 'TARGET_COVERED_BY_OTHER' }));
    if (early.length > 0) {
      noting?.('OPENED_COVERED');
      const onReached = ({ candidate }: UnpressableCandidate): void => { reachedAtPress.add(candidate); };
      for (const { candidate } of await view.readCoveredCandidates(early, after, context.watch.openEndedAtMs(), { keepPosition: true, onReached, onFallback, ledger: view.ledger() }).catch(() => [])) {
        coveredAtPress.add(candidate);
      }
    }
    keep(record('dom', recordedDomEvidenceOf(dom), capture()));
    noting?.('OPENED_LAYOUT');
    const layout = await view.collectLayoutEvidence(viewportSize);
    keep(record('layout', layoutPayloadOf(layout, null, { overlay: null, beforeDismissal: null, stress: [] }), capture()));
    let accessibility: EvidencePayloadByType['accessibility'] | null = null;
    if (config.audit.accessibility) {
      noting?.('OPENED_AXE');
      accessibility = await view.collectAccessibilityEvidence({ watch: { progress: signals } });
      keep(record('accessibility', accessibility, capture()));
    }
    if (config.audit.screenshots) {
      noting?.('OPENED_IMAGE');
      const relativeArtifactPath = screenshotRelativePath(
        pageId, profile, 'VIEWPORT', state.screenshotRetryAttempt, null, false, null, openedStateIndex, null, context.shots.revisit,
      );
      const outputPath = context.shots.fileOf(relativeArtifactPath);
      try {
        // DEF-375: 押した（測った）位置のまま撮り、押下で変わった部分の矩形を状態の印に残す。
        const screenshot = await view.captureViewportScreenshot(
          { outputPath, relativeArtifactPath },
          { pageId, viewport: profile, stressWidth: null, keepPosition: true, markTargets: [...new Set([...changedTargets, ...(markTargetsOf(layout.layout) ?? [])])] },
        );
        keep(record('screenshot', screenshot, capture()));
      } catch {
        await rm(outputPath, { force: true }).catch(() => undefined);
      }
    }
    // DEF-375: この状態の対象まで動かして撮る（撮った後に押した位置へ戻す。番号は、この状態の中で続ける）。
    const revealCount = { value: 0 };
    const reveal = (targets: readonly RevealTargetSpec[]): Promise<void> => context.shots.revealTargets({
      view,
      targets,
      pageId,
      retryAttempt: state.screenshotRetryAttempt,
      screenshots: config.audit.screenshots,
      stateId,
      viewport: profile,
      stressWidth: null,
      phase: 'opened-state',
      openedStateIndex,
      revealCount,
      pressedSelector: changes?.pressed,
      onOpenedPartMissing: () => { changedPartsMissing = true; },
      record: (type, payload, revealCapture) => {
        const created = record(type, payload, revealCapture);
        keep(created);
        return created;
      },
      track: (work) => signals.track(work),
    });
    noting?.('OPENED_REVEAL');
    await reveal(revealTargetsOf(layout.layout, true));
    noting?.('OPENED_RECHECK');
    // 主の画面と同じく、落ち着いた後の確かめ直し（AUD-2d・2e。読み込み直さない）を当てる（段は `recheck`、状態 ID は開いた状態のもの。画像は
    // `state-<番号>/recheck/viewport.png`）。確かめ直しの記録は、1 回目の評価の入力に入れない（`PendingRecheck.evidenceIds`）。
    const recheckStartedAt = context.clock.date().toISOString();
    const recheckCapture = (): EvidenceCapture => stageCaptureOf(context.clock, stateId, 'recheck', recheckStartedAt);
    const recheckIds: EvidenceId[] = [];
    recheck = await recheckAfterSettled(context.recheck, {
      view,
      pageId,
      profile,
      viewportSize,
      screenshotRetryAttempt: state.screenshotRetryAttempt,
      openedStateIndex,
      network: openedNetwork,
      stages: { lastWatchEnd: null },
      currentCapture: recheckCapture,
      record: (type, payload, recordCapture) => {
        const created = record(type, payload, recordCapture ?? recheckCapture());
        recheckIds.push(created.evidenceId);
        return created;
      },
      attempt: async (_stage, work) => {
        try {
          return { ok: true, value: await work(signals) };
        } catch {
          return { ok: false };
        }
      },
    }, dom, accessibility, true);
    // AUD-2e: 集め直した主の layout は、この状態の 1 回目の layout の後に残す（段 `recheck` の状態と時刻のまま）。
    if (recheck.layout !== null) {
      recheckIds.push(record('layout', recheck.layout.payload, recheck.layout.capture).evidenceId);
    }
    // 確かめ直しの画像など、確かめ直しの中で残した記録も、この状態の確かめ直しの記録にする。
    recheck = Object.freeze({ ...recheck, layout: null, evidenceIds: Object.freeze([...new Set([...recheck.evidenceIds, ...recheckIds])]) });
    noting?.('OPENED_FOCUS');
    // 主の画面と同じく、フォーカスしても隠れたままの部品は、フォーカスを当てたままの画像を撮る（その状態の `state-<番号>/focus-<番号>`）。
    const focusStartedAt = context.clock.date().toISOString();
    // AUD-3（REV-AUD3 の後の判断）: 開いた状態では、通常の Tab の確かめはしない（主の読み込みだけ）。M-4: 位置の落ち着きの待ちは、この段の期限で終える。
    const checks = await view.collectFocusChecks({
      stressWidth: null,
      // DEF-375: 押した位置のまま確かめる。
      keepPosition: true,
      settleIntervalMs: context.windows.scroll.stepWaitMs,
      track: (work) => signals.track(work),
      signal: signals.signal,
      onFocused: context.shots.focused({
        view,
        pageId,
        retryAttempt: state.screenshotRetryAttempt,
        screenshots: config.audit.screenshots,
        stateId,
        viewport: profile,
        stressWidth: null,
        openedStateIndex,
        record: (type, payload, focusCapture) => {
          const created = record(type, payload, focusCapture);
          keep(created);
          return created;
        },
      }),
    });
    keep(record('focus', checks, stageCaptureOf(context.clock, stateId, 'focus-check', focusStartedAt)));
    // DEF-375: 押下で変わった部分のうち、状態の画像に全部は見えていないものを撮る。REV-375 の I-3・2 回目の I-2: 動かすと閉じる物があるので、確かめ直しと
    // フォーカスの確かめの後にする。
    noting?.('OPENED_REVEAL');
    await reveal(changedTargets.map((selector) => ({ purpose: 'OPENED_STATE', selectors: [selector] })));
  });
  noting = undefined;
  notePhase?.('OTHER');
  openedNetwork.detach();
  // DEF-374 の I-1・DEF-387: いちばん最後に、主の画面で覆われて・画面の外で押せなかった物が、この状態でもまだ同じかを読む（読めなければ、押す）。
  const askCovered = seen ? [] : coveredCandidatesToRead({
    trailLength: trail.length,
    unchanged,
    mainChecks: state.evidence.flatMap((record) => (record.type === 'interaction' && record.payload.pressTrail === undefined ? [record.payload] : [])),
  });
  // DEF-390 の 2: この状態で押す予定の候補も、覆われているかを同じ所で読む（覆われた物は開き直さない。自分の並びの繰り返しの状態は広げないので読まない）。
  const askToPress = seen || trailState === null || openedStateRepeatsOwnTrail(earlierStates, trailState) ? []
    : nestedToPress({ trail, candidates: openedCandidates, unchanged, loadedControls, places, trailStates: [...earlierStates, trailState] })
      .map((candidate): UnpressableCandidate => ({ candidate, reason: 'TARGET_COVERED_BY_OTHER' }));
  // DEF-421 の R3: 押した直後に届くと読めた物は、押す予定の物としては最後に読まない（覆いとは記録しないので、読んでも結果は変わらない）。
  const askToRead = askToPress.filter(({ candidate }) => !reachedAtPress.has(candidate));
  const ask = [...askCovered, ...askToRead];
  const covered = new Map<InteractionCandidate, CoveredWhy>();
  if (watched.status === 'FULFILLED' && ask.length > 0) {
    let read: readonly CoveredCandidate[] = [];
    notePhase?.('OPENED_COVERED');
    await context.watch.onPage(view, async () => {
      read = await view.readCoveredCandidates(ask, after, context.watch.openEndedAtMs(), { appeared: appearedParts, onFallback, ledger: view.ledger() });
    });
    notePhase?.('OTHER');
    unchanged = unchanged.map((item) => {
      const still = read.find(({ candidate }) => candidate === item.after);
      return still === undefined ? item : Object.freeze({ ...item, stillCovered: still.reason });
    });
    const toPress = new Set(askToRead.map(({ candidate }) => candidate));
    for (const { candidate, reason, coverAppeared } of read) {
      if (!toPress.has(candidate) || reason !== 'TARGET_COVERED_BY_OTHER') {
        continue;
      }
      // REV-390 の I-1: 押した直後と監査の最後の 2 回とも届かないと読めた物。DEF-421: 押した直後に分からなかった物は、最後の覆いがその押下で現れた部分の中にあり、
      // 動いていないと読めたとき。
      if (coveredAtPress.has(candidate)) {
        covered.set(candidate, 'COVERED_READ');
      } else if (coverAppeared === true && !reachedAtPress.has(candidate)) {
        covered.set(candidate, 'COVERED_READ:PRESS_APPEARED');
      }
    }
  }
  // DEF-408: 前の状態で固定の物に覆われた候補は、記録と同じ位置で同じ固定の物に今も覆われていると読めたら、開き直さない（読めない・違うなら押す）。
  const askSame = coverSightingsToRead(askToPress.flatMap(({ candidate }) => (covered.has(candidate) ? [] : [candidate])), context.coverSightings(state));
  if (watched.status === 'FULFILLED' && askSame.length > 0) {
    let same: readonly InteractionCandidate[] = [];
    notePhase?.('OPENED_COVERED');
    await context.watch.onPage(view, async () => {
      same = await view.readSameCoverCandidates(askSame, after, context.watch.openEndedAtMs(), view.ledger());
    });
    notePhase?.('OTHER');
    for (const candidate of same) {
      covered.set(candidate, 'COVERED_READ');
    }
  }
  if (structureKey === null || replayKey === null || trailState === null) {
    // 構造の鍵を作る前に終えた（DOM を読めなかった）。監査できなかった（REV-375 2 回目の M-1: 未完了の理由に残す）。
    noteOpenedStateNotAudited(state.reasons, watched.status === 'ENDED'
      ? progressWatchEndReason('opened-state', watched.end)
      : collectorIncompleteReason('opened-state', view.failureReason()));
    return null;
  }
  if (seen) {
    return {
      openedState: { stateId: state.stateId, structureKey, status: 'SAME_STRUCTURE_SEEN', duplicateFindingCount: 0 }, evidenceIds: [], recheck: null, trail, candidates: [], unchanged,
      replayKey, loadedControls, places, covered, trailStates: [...earlierStates, trailState],
    };
  }
  // DEF-341: 自分の押した並びの中の、前の開いた状態と同じ形の繰り返しなら、監査だけして広げない。
  const candidates = openedStateRepeatsOwnTrail(earlierStates, trailState) ? [] : openedCandidates;
  const status: OpenedStateStatus = watched.status === 'FULFILLED' ? 'AUDITED' : 'PARTIAL';
  return {
    openedState: { stateId, structureKey, status, duplicateFindingCount: 0, ...changedPartsOf() }, evidenceIds, recheck, trail, candidates, unchanged, replayKey, loadedControls,
    places, covered, trailStates: [...earlierStates, trailState],
  };
}

/** REV-375 2 回目の M-1: 開いた状態の監査をできなかった理由を残す（同じ理由は、1 つのビューポートに 1 つ）。 */
export function noteOpenedStateNotAudited(reasons: IncompleteReason[], reason: IncompleteReason): void {
  if (!reasons.some(({ code, detail }) => code === reason.code && detail === reason.detail)) {
    reasons.push(reason);
  }
}
