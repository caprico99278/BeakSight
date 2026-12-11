/**
 * Q37（A-01）: 落ち着いた後の確かめ直し（AUD-2d・2e）。確かめ直しの段（`recheckAfterSettled`）と、Rule の評価の後に 1 回目の指摘と比べた表
 * （`recheckRecordOf`）。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { RuleEngine } from '../../audit/rule-engine.js';
import type { PageSettlingResult } from '../../browser/page-settling.js';
import type { Viewport } from '../../config/types.js';
import type {
  EvidenceCapture,
  EvidenceId,
  EvidencePayloadByType,
  EvidenceRecord,
  Finding,
  PageId,
  EvidenceStateId,
  RecheckFindingRecord,
  RecheckHeadingRecord,
  ViewportProfile,
  ViewportRecheckRecord,
  ViewportSettlingRecord,
} from '../../core/contracts.js';
import { createFindingId } from '../../core/ids.js';
import { stateReadyOf } from '../../core/page-readiness.js';
import { recheckStatesOf } from '../../core/recheck.js';
import type { Clock } from '../../core/clock.js';
import type { ProgressSignals, ProgressWatchEnd } from '../../core/progress-watch.js';
import type { NormalizedHttpUrlEvidence } from '../../core/evidence-types.js';
import type { DataRequestActivity, NetworkCollectorHandle } from '../../evidence/network-collector.js';
import type { IdAllocator } from '../id-allocator.js';
import type { AuditView } from './audit-ports.js';
import { signalsOf, type StageAttempt, type StageRunner } from './stage-runner.js';
import type { PageScreenshots, RecheckShotTarget } from './screenshots.js';

/** 確かめ直しの段が使う口（時計・撮影・落ち着きの待ち）。 */
export interface RecheckContext {
  readonly clock: Clock;
  readonly shots: PageScreenshots;
  /** 落ち着きの待ち（主の読み込みと同じ部品。データの要求も待つ）。 */
  readonly waitForSettled: (view: AuditView, signals: ProgressSignals, dataActivity: () => DataRequestActivity) => Promise<PageSettlingResult>;
}

/** 確かめ直しの表を作るときの Rule の評価と採番器（`LATE` の指摘だけを、採番器の今の連番から振り直す）。 */
export interface RecheckRules {
  readonly createRuleEngine: (firstFindingSequence: number) => Pick<RuleEngine, 'evaluate'>;
  readonly allocator: IdAllocator;
}

/**
 * AUD-2d・2e の確かめ直しを当てる先（読み込みの状態と、COV-4 の区切り 3 の開いた状態の両方）。開いた状態は `openedStateIndex` を持つ
 * （確かめ直しの画像の置き場が、その状態の下になる）。
 */
export type RecheckTarget = RecheckShotTarget & {
  readonly viewportSize: Viewport;
  /** AUD-2a: 直前に終えた段の、集めた状態と時刻。 */
  readonly currentCapture: () => EvidenceCapture | null;
  readonly network: Pick<NetworkCollectorHandle, 'dataRequestActivity'>;
  readonly stages: Pick<StageRunner, 'lastWatchEnd'>;
};

/**
 * AUD-2d・2e: 落ち着いた後の確かめ直し（読み込み直さない。ページへの要求を足さない）。段は `recheck`（進みの見張りで待つ。期限は置かない）。
 * 1. DOM の形が静まるまで待つ（落ち着きの判定と同じ部品。データの要求も待つ）。
 * 2. DOM の見出しを読み直し、1 回目の見出しと比べて印を付ける（`recheckStatesOf`。鍵は段と文字）。
 * 3. AUD-2e: 1 回目に axe を流したら、1 回目と同じ設定（全部のルール）で axe を流し直す（1 回目になかったルールの新しい違反も拾う）。
 * 4. AUD-2e: 1 回目に主の layout を集めたら、主の layout を集め直す（幅の走査は、読み込み直しが要るので確かめ直さない）。
 * 指摘の印は、Rule の評価の後に `recheckRecordOf` が付ける。
 * 1 回目の DOM がなければ確かめ直さない（`FIRST_PASS_NOT_COMPLETED`）。段を終えられなければ `STAGE_NOT_COMPLETED`。
 */
export async function recheckAfterSettled(
  context: RecheckContext,
  state: RecheckTarget,
  firstDom: EvidencePayloadByType['dom'] | null,
  firstAccessibility: EvidencePayloadByType['accessibility'] | null,
  firstLayoutCollected: boolean,
): Promise<PendingRecheck> {
  const { view, pageId, attempt } = state;
  const startedAt = context.clock.date().toISOString();
  const firstAxeRuleIds = firstAccessibility === null ? [] : firstAccessibility.violations.map(({ ruleId }) => ruleId);
  const evidenceIds: EvidenceId[] = [];
  const notRechecked = (reason: NonNullable<ViewportRecheckRecord['reason']>, settling: ViewportSettlingRecord | null): PendingRecheck => Object.freeze({
    status: 'NOT_RECHECKED',
    reason,
    startedAt,
    finishedAt: context.clock.date().toISOString(),
    settling,
    axeRuleIds: Object.freeze([...new Set(firstAxeRuleIds)]),
    accessibility: null,
    // 途中まで残した確かめ直しの Evidence も、1 回目の Rule の評価の入力から除く（表は空のまま）。
    evidenceIds: Object.freeze([...evidenceIds]),
    layout: null,
    headings: Object.freeze([]),
    pageReady: null,
  });
  if (firstDom === null) {
    return notRechecked('FIRST_PASS_NOT_COMPLETED', null);
  }
  const network = state.network;
  const settlingStartedAtMs = context.clock.now();
  const settled = await attempt('recheck', (signals) =>
    context.waitForSettled(view, signalsOf(signals), () => network.dataRequestActivity()));
  const settling = settlingRecordOf(settled, Math.max(0, context.clock.now() - settlingStartedAtMs), state.stages.lastWatchEnd);
  if (!settled.ok) {
    return notRechecked('STAGE_NOT_COMPLETED', settling);
  }
  const dom = await attempt('recheck', () => view.collectDomEvidence(pageId));
  if (!dom.ok) {
    return notRechecked('STAGE_NOT_COMPLETED', settling);
  }
  // AUD-2d の直し・AUD-2e: 確かめ直しの結果は、集めた直後に Evidence に残す（段は `recheck`。`LATE` の指摘が参照する一次の証拠。1 回目の Rule の評価の
  // 入力には入れない）。
  let accessibility: EvidencePayloadByType['accessibility'] | null = null;
  if (firstAccessibility !== null) {
    // AUD-2e: 1 回目と同じ設定（全部のルール）で流す。
    const rechecked = await attempt('recheck', (signals) =>
      view.collectAccessibilityEvidence({ watch: { progress: signalsOf(signals) } }));
    if (!rechecked.ok || rechecked.value.status !== 'COMPLETE') {
      return notRechecked('STAGE_NOT_COMPLETED', settling);
    }
    accessibility = rechecked.value;
    evidenceIds.push(state.record('accessibility', rechecked.value).evidenceId);
  }
  let layout: PendingRecheck['layout'] = null;
  if (firstLayoutCollected) {
    // AUD-2e: 主の layout だけを集め直す（1 回目の主の layout と同じ部品・同じ大きさ）。Evidence は主の形だけ（幅の走査と通知の枠の事実は持たない）。
    // Evidence は、1 回目の layout の Evidence の後に残す（Desktop の 1 回目の layout は、幅の走査の後に残すため。`#recordRecheckLayout`）。
    const rechecked = await attempt('recheck', () => view.collectLayoutEvidence(state.viewportSize));
    if (!rechecked.ok) {
      return notRechecked('STAGE_NOT_COMPLETED', settling);
    }
    layout = Object.freeze({ payload: Object.freeze({ primary: rechecked.value, stressSweep: null }), capture: state.currentCapture() });
    // AUD-3d の続き（証拠の欠けを埋める）: 集め直した layout の直後に、確かめ直しの段の viewport の画像を撮る（確かめ直しの指摘が参照する。後から出た問題が
    // 写る）。画像を撮る設定のときだけ。撮れなくても確かめ直しの結果は変えない。
    if (context.shots.enabled) {
      await context.shots.recheck(state, rechecked.value.layout);
    }
  }
  const headingKey = ({ level, text }: { readonly level: number; readonly text: string }): string => `${String(level)}:${text}`;
  const headings = recheckStatesOf(firstDom.headings, dom.value.headings, headingKey)
    .map(({ item, state: mark }): RecheckHeadingRecord => Object.freeze({ level: item.level, text: item.text, state: mark }));
  // AUD-2e: `axeRuleIds` は、比べた axe のルール（1 回目か確かめ直しに違反のあったルール。確かめ直しは全部のルールで流す）。
  const axeRuleIds = [...new Set([...firstAxeRuleIds, ...(accessibility?.violations.map(({ ruleId }) => ruleId) ?? [])])];
  return Object.freeze({
    status: 'RECHECKED',
    reason: null,
    startedAt,
    finishedAt: context.clock.date().toISOString(),
    settling,
    axeRuleIds: Object.freeze(axeRuleIds),
    accessibility,
    evidenceIds: Object.freeze(evidenceIds),
    layout,
    headings: Object.freeze(headings),
    // EV-3: 同じ条件で待ち直した後の準備の状態（待ちの終わり方と、読み直した DOM の読み込み中の表示。判定は `stateReadyOf` の 1 か所）。
    pageReady: stateReadyOf(settled.value.reason, dom.value.loadingIndicators),
  });
}

/**
 * AUD-2d・2e: 確かめ直しの表を作る（Rule の評価の後）。確かめ直しの Evidence（axe と主の layout）を、種類ごとに 1 つずつ Rule に通し（採番器は進めない）、
 * 1 回目の指摘（同じ種類の 1 回目の Evidence を参照するもの）と fingerprint で比べて印を付ける（`recheckStatesOf` の 1 か所）。
 * layout の 1 回目の指摘は、確かめ直せるものだけを比べる: 1 回目の layout の主の形だけを Rule に通して出る fingerprint の指摘（幅の走査の指摘と、
 * 通知の枠の事実の指摘は、確かめ直さないので表に載せない）。確かめ直さなかった（`NOT_RECHECKED`）ら、表は空。
 */
export function recheckRecordOf(
  rules: RecheckRules,
  pending: PendingRecheck,
  stateId: EvidenceStateId,
  url: NormalizedHttpUrlEvidence,
  pageId: PageId,
  profile: ViewportProfile,
  evidence: readonly EvidenceRecord[],
  findings: readonly Finding[],
): { readonly record: ViewportRecheckRecord; readonly lateFindings: readonly Finding[] } {
  const recheckedIds = new Set<EvidenceId>(pending.evidenceIds);
  const firstFindings: Finding[] = [];
  const recheckedFindings: Finding[] = [];
  // 1 つの Evidence だけを Rule に通した指摘（その Evidence を参照するもの）。採番器はここでは進めない（`LATE` の指摘だけを、下で採番し直す）。
  const findingsOf = (record: EvidenceRecord): readonly Finding[] => {
    try {
      const engine = rules.createRuleEngine(rules.allocator.nextFindingSequence);
      return engine.evaluate({ pageId, pageUrl: url, viewport: profile, evidence: [record] }).findings
        .filter((finding) => finding.evidenceRefs.includes(record.evidenceId));
    } catch {
      return [];
    }
  };
  for (const recheckedRecord of pending.status === 'RECHECKED' ? evidence.filter(({ evidenceId }) => recheckedIds.has(evidenceId)) : []) {
    const firstRecord = evidence.find((record) => record.type === recheckedRecord.type && !recheckedIds.has(record.evidenceId));
    if (firstRecord === undefined) {
      continue;
    }
    let first = findings.filter((finding) => finding.evidenceRefs.includes(firstRecord.evidenceId));
    if (firstRecord.type === 'layout') {
      // 確かめ直せる 1 回目の layout の指摘（主の形だけから出るもの）。
      const comparable = new Set(findingsOf({ ...firstRecord, payload: { primary: firstRecord.payload.primary, stressSweep: null } })
        .map(({ fingerprint }) => fingerprint));
      first = first.filter(({ fingerprint }) => comparable.has(fingerprint));
    }
    firstFindings.push(...first);
    recheckedFindings.push(...findingsOf(recheckedRecord));
  }
  const states = recheckStatesOf(firstFindings, recheckedFindings, ({ fingerprint }) => fingerprint);
  const marked = states.map(({ item, state: mark }): RecheckFindingRecord => Object.freeze({ fingerprint: item.fingerprint, ruleId: item.ruleId, state: mark }));
  // AUD-2d の直し: 確かめ直しで新しく出た問題（`LATE`）も Finding にする（見落とさないため）。ID は、採番器の今の連番から振り直す。
  const late = states.filter(({ state: mark }) => mark === 'LATE').map(({ item }) => item);
  const firstSequence = rules.allocator.nextFindingSequence;
  const lateFindings: readonly Finding[] = Object.freeze(late.map((finding, index) => Object.freeze({ ...finding, findingId: createFindingId(firstSequence + index) })));
  rules.allocator.advanceFindingSequence(firstSequence + late.length);
  const record: ViewportRecheckRecord = Object.freeze({
    status: pending.status,
    reason: pending.reason,
    stateId,
    startedAt: pending.startedAt,
    finishedAt: pending.finishedAt,
    settling: pending.settling,
    axeRuleIds: pending.axeRuleIds,
    findings: Object.freeze(marked),
    headings: pending.headings,
    ...(pending.pageReady === null ? {} : { pageReady: pending.pageReady }),
  });
  return { record, lateFindings };
}

export interface PendingRecheck {
  readonly status: ViewportRecheckRecord['status'];
  readonly reason: ViewportRecheckRecord['reason'];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly settling: ViewportSettlingRecord | null;
  readonly axeRuleIds: readonly string[];
  /** 確かめ直しの axe の結果（流さなかったら `null`）。 */
  readonly accessibility: EvidencePayloadByType['accessibility'] | null;
  /**
   * AUD-2d の直し・AUD-2e: 確かめ直しで残した Evidence の ID（axe と主の layout。`LATE` の指摘が参照する。1 回目の Rule の評価の入力には入れない）。
   * 集めなかったものは含まない。
   */
  readonly evidenceIds: readonly EvidenceId[];
  /**
   * AUD-2e: 集め直した主の layout（まだ Evidence にしていないもの。集めた段の状態と時刻つき）。1 回目の layout の Evidence の後に残し、その ID を
   * `evidenceIds` に足す（`#recordRecheckLayout`）。集めなかったら `null`。
   */
  readonly layout: { readonly payload: EvidencePayloadByType['layout']; readonly capture: EvidenceCapture | null } | null;
  /** 印を付けた見出し。 */
  readonly headings: readonly RecheckHeadingRecord[];
  /** EV-3: 読み直した DOM の準備の状態（確かめ直さなかったら `null`）。 */
  readonly pageReady: boolean | null;
}

/** AUD-2a: 安定の判定の段の結果から、ビューポートの記録を作る。段を終えられなければ `NOT_COMPLETED`（見張りが終えたなら、その理由）。 */
export function settlingRecordOf(
  settling: StageAttempt<PageSettlingResult>,
  elapsedMs: number,
  watchEnd: ProgressWatchEnd | null,
): ViewportSettlingRecord {
  if (!settling.ok) {
    return Object.freeze({ status: 'NOT_COMPLETED', reason: null, elapsedMs, observationCount: 0, lastScrollHeight: null, watchEnd });
  }
  const { observations, loadPhases } = settling.value;
  return Object.freeze({
    status: settling.value.status,
    reason: settling.value.reason,
    elapsedMs,
    observationCount: observations.length,
    lastScrollHeight: observations.at(-1)?.scrollHeight ?? null,
    watchEnd: settling.watchEnded ?? null,
    // AUD-2b: 読み込みの段の移り変わり（時刻は ISO 8601）。
    ...(loadPhases === undefined
      ? {}
      : { loadPhases: Object.freeze(loadPhases.map(({ phase, observedAtMs }) => Object.freeze({ phase, at: new Date(observedAtMs).toISOString() }))) }),
  });
}
