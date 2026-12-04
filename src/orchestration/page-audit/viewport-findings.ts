/**
 * Q37d（A-01）: 1 つのビューポートの、Context を閉じた後の Safety の Evidence の記録（手順 7）と page rule の評価（手順 8）。ブラウザに触れない（Evidence と
 * Ledger だけを読む）。Page Auditor から分けた（振る舞いは同じ）。
 */

import type {
  EvidenceCapture,
  EvidenceId,
  EvidencePayloadByType,
  EvidenceRecord,
  EvidenceStateId,
  EvidenceType,
  Finding,
  IncompleteReason,
  PageId,
  ViewportProfile,
  ViewportRecheckRecord,
} from '../../core/contracts.js';
import { safeErrorMessage } from '../../core/errors.js';
import type { NormalizedHttpUrlEvidence, SafetyEvidenceLoad } from '../../core/evidence-types.js';
import { ruleEvaluationFailureReason } from '../../core/status.js';
import { safetyEventsEvidenceFromSnapshot, type SafetyLedger } from '../../safety/safety-ledger.js';
import { findingsNotInBase } from '../opened-state.js';
import { withoutPacingWaitEvents } from '../visible-pacing-wait.js';
import { recheckRecordOf, type PendingRecheck, type RecheckRules } from './recheck.js';
import type { RecordEvidence } from './screenshots.js';
import type { PendingOpenedState, ViewportSafetySources } from './viewport-state.js';

/** BN-a: ページの監査の読み込み（Desktop と Mobile の Passive の Context）の safety の Evidence の読み込みの印。 */
const PAGE_AUDIT_LOAD: SafetyEvidenceLoad = Object.freeze({ kind: 'PAGE_AUDIT' });

/** Safety の Evidence に付ける、ビューポートを始めた時から今までの集めた状態と時刻（段は `safety`）。呼ぶたびに今の時刻で作る。 */
export type SafetyCaptureOf = () => EvidenceCapture;

/**
 * 7. Safety の Evidence を、Ledger ごとに1つ作る（Passive の Context、Interaction の候補ごと、幅の走査のセッション）。BN-a（設計書
 * `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.1 の 2・4）: Context を閉じた後の snapshot で作る（閉じる途中・ページを離れた後に止めた
 * 要求も、時点 `CLOSING` で page.json に残す。違反の集計 `summarizePageSafety` と同じ時点）。各 Evidence に、読み込みの印を付ける。
 * DEF-236: 前の画面を見せたまま待った Ledger は、待ちの間の事象を Rule の入力から除いた写しを作る（Evidence には全部を残す）。返す表は、Evidence から Rule の
 * 入力の写しへの対応（写しのない Evidence は、そのまま入力にする）。
 */
export function recordViewportSafety(
  safety: ViewportSafetySources,
  record: RecordEvidence,
  safetyCaptureOf: SafetyCaptureOf,
): ReadonlyMap<EvidenceRecord, EvidenceRecord> {
  const ruleInputs = new Map<EvidenceRecord, EvidenceRecord>();
  const recordSafety = (ledger: SafetyLedger, payload: EvidencePayloadByType['safety']): void => {
    const created = record('safety', payload, safetyCaptureOf());
    const window = safety.pacingWaits.get(ledger);
    if (window !== undefined && created.type === 'safety') {
      ruleInputs.set(created, Object.freeze({ ...created, payload: withoutPacingWaitEvents(created.payload, window) }));
    }
  };
  for (const ledger of safety.passiveLedgers) {
    recordSafety(ledger, safetyEventsEvidenceFromSnapshot(ledger.snapshot(), 'PASSIVE', PAGE_AUDIT_LOAD));
  }
  for (const { snapshot, candidateIndex } of safety.interactionSnapshots) {
    record('safety', safetyEventsEvidenceFromSnapshot(snapshot, 'INTERACTION', { kind: 'INTERACTION', candidateIndex }), safetyCaptureOf());
  }
  for (const { ledger, width, widths } of safety.stressLedgers) {
    // REV-SWR の M-1: 大きさを変えた Context は、結果を残した幅がなくても `widths`（空）を持つ（どの幅の指摘にも結び付けない）。
    recordSafety(ledger, safetyEventsEvidenceFromSnapshot(ledger.snapshot(), 'PASSIVE', widths === undefined
      ? { kind: 'STRESS_WIDTH', width }
      : { kind: 'STRESS_WIDTH', width, widths: Object.freeze([...widths]) }));
  }
  return ruleInputs;
}

/** page rule の評価の入力（Context を閉じ、Safety の Evidence を記録した後のビューポート）。 */
export interface ViewportRuleInput {
  readonly url: NormalizedHttpUrlEvidence;
  readonly pageId: PageId;
  readonly profile: ViewportProfile;
  /** AUD-2a: この読み込みの状態 ID（確かめ直しの表に付ける）。 */
  readonly stateId: EvidenceStateId;
  /** このビューポートの Evidence。開いた状態を開いた操作の記録は、除いた指摘の数と確かめ直しの表を書き足した写しに置き換える。 */
  readonly evidence: EvidenceRecord[];
  /** 評価の失敗（`RULE_EVALUATION_FAILED`）を足す。 */
  readonly reasons: IncompleteReason[];
  /** `recordViewportSafety` が返した、Rule の入力の写し。 */
  readonly ruleInputs: ReadonlyMap<EvidenceRecord, EvidenceRecord>;
  /** DUP: Rule に渡す記録の種類（`pageAuditStagesOf(...).ruleEvidenceTypes`。`null` なら全部）。 */
  readonly ruleEvidenceTypes: readonly EvidenceType[] | null;
  /** AUD-2d: 落ち着いた後の確かめ直しの結果（確かめ直さなかったら `null`）。 */
  readonly recheck: PendingRecheck | null;
  /** COV-4 の区切り 3: このビューポートで監査した開いた状態。 */
  readonly openedStates: readonly PendingOpenedState[];
}

export interface ViewportRuleResult {
  readonly findings: readonly Finding[];
  readonly recheck: ViewportRecheckRecord | null;
}

/**
 * 8. page rule を評価する。Safety の Evidence は、ここまでに Rule の入力にそろっている（設計書 4.3）。Rule は Evidence だけを読む（page と Context を
 * 閉じた後でもよい）。DEF-236: 見せたままの待ちの間の事象は、Rule の入力に入れない。
 * AUD-2d の直し・AUD-2e: 確かめ直しの Evidence（axe と主の layout）は、1 回目の Rule の評価の入力に入れない（確かめ直しの評価で比べる）。
 */
export function evaluateViewportRules(rules: RecheckRules, input: ViewportRuleInput): ViewportRuleResult {
  const { url, pageId, profile, stateId, evidence, reasons, ruleInputs, ruleEvidenceTypes, recheck, openedStates } = input;
  const evaluate = (records: readonly EvidenceRecord[]): readonly Finding[] => evaluateRules(rules, url, pageId, profile, records, reasons);
  const recheckedEvidenceIds = new Set<EvidenceId>(recheck?.evidenceIds ?? []);
  // COV-4 の区切り 3: 開いた状態の記録は、1 回目の評価の入力に入れない（開いた状態ごとに、その記録だけで評価する）。
  const openedEvidenceIds = new Set<EvidenceId>(openedStates.flatMap(({ evidenceIds, recheck: openedRecheck }) => [...evidenceIds, ...(openedRecheck?.evidenceIds ?? [])]));
  // DUP（設計者の判断 2026-11-18、REV-DUP の M-3・M-6）: Rule に渡す記録の種類は、深さの段の表（`ruleEvidenceTypes`。点検を省くページは安全・通信・console
  // だけ。layout などの事実は判定にだけ使い、同じ中身の画面の指摘と重なる表示の指摘を作らない）。
  const baseFindings = evaluate(evidence
    .filter((created) => !recheckedEvidenceIds.has(created.evidenceId) && !openedEvidenceIds.has(created.evidenceId))
    .filter((created) => ruleEvidenceTypes === null || ruleEvidenceTypes.includes(created.type))
    .map((created) => ruleInputs.get(created) ?? created));
  // COV-4 の区切り 3（設計者の判断 2026-11-10）: 開いた状態ごとに、その記録だけで Rule を評価し、開く前の画面と fingerprint が同じ指摘を除く。除いた数は、
  // その状態を開いた操作の記録（`openedState.duplicateFindingCount`）に書き直す（バンドルの summary に出す）。
  const openedFindings: Finding[] = [];
  for (const opened of openedStates) {
    const ids = new Set(opened.evidenceIds);
    const stateFindings = evaluate(evidence.filter((created) => ids.has(created.evidenceId)));
    // その状態の確かめ直し（AUD-2d・2e）の表と、後から出た問題（`LATE`）。比べるのは、その状態の記録と指摘だけ。
    const recheckIds = new Set(opened.recheck?.evidenceIds ?? []);
    const stateRecheck = opened.recheck === null
      ? null
      : recheckRecordOf(
        rules,
        opened.recheck,
        opened.openedState.stateId,
        url,
        pageId,
        profile,
        evidence.filter((created) => ids.has(created.evidenceId) || recheckIds.has(created.evidenceId)),
        stateFindings,
      );
    const { kept, droppedCount } = findingsNotInBase([...baseFindings, ...openedFindings], [...stateFindings, ...(stateRecheck?.lateFindings ?? [])]);
    openedFindings.push(...kept);
    const position = evidence.findIndex((created) => created.evidenceId === opened.interactionEvidenceId);
    const interactionRecord = evidence[position];
    if (interactionRecord?.type === 'interaction') {
      evidence[position] = Object.freeze({
        ...interactionRecord,
        payload: Object.freeze({
          ...interactionRecord.payload,
          openedState: Object.freeze({
            ...opened.openedState,
            duplicateFindingCount: droppedCount,
            ...(stateRecheck === null ? {} : { recheck: stateRecheck.record }),
          }),
        }),
      });
    }
  }
  const firstFindings: readonly Finding[] = [...baseFindings, ...openedFindings];
  // AUD-2d: 確かめ直しの表（指摘の印は、ここで 1 回目の指摘と比べて付ける）。`LATE` の指摘は、本体の Finding に足す。
  const rechecked = recheck === null
    ? null
    // COV-4 の区切り 3: 確かめ直しは、開く前の画面の指摘とだけ比べる（開いた状態の指摘は、確かめ直しの対象の外）。
    : recheckRecordOf(rules, recheck, stateId, url, pageId, profile, evidence, baseFindings);
  return {
    findings: rechecked === null ? firstFindings : [...firstFindings, ...rechecked.lateFindings],
    recheck: rechecked?.record ?? null,
  };
}

/**
 * 採番器の現在の Finding の連番から `RuleEngine` を作って評価し、`nextFindingSequence` を採番器に戻す（設計書 4.5.3）。
 * 評価の失敗は `RULE_EVALUATION_FAILED`（`detail` は `<ruleId>:<内容>`）として記録する。
 */
function evaluateRules(
  rules: RecheckRules,
  url: NormalizedHttpUrlEvidence,
  pageId: PageId,
  profile: ViewportProfile,
  evidence: readonly EvidenceRecord[],
  reasons: IncompleteReason[],
): readonly Finding[] {
  try {
    const engine = rules.createRuleEngine(rules.allocator.nextFindingSequence);
    const evaluated = engine.evaluate({ pageId, pageUrl: url, viewport: profile, evidence: [...evidence] });
    rules.allocator.advanceFindingSequence(evaluated.nextFindingSequence);
    reasons.push(...evaluated.failures.map(ruleEvaluationFailureReason));
    return evaluated.findings;
  } catch (error) {
    reasons.push(Object.freeze({ code: 'RULE_EVALUATION_FAILED', detail: safeErrorMessage(error) }));
    return [];
  }
}
