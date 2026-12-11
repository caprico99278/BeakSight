/**
 * Q37e（A-01）: 主の読み込みの収集（設計書 4.5.2 の 5）のうち、Passive の page の accessibility（axe）と性能の段。Page Auditor から分けた（振る舞いは同じ）。
 * L1b（見張りは 1 つだけ）: collector には期限を渡さず、この段の見張りの口（`watch.progress`）を渡す。collector は自分では見張らず、その口に進みの印を付け、
 * 口の abort で途中の記録を返す。見張りが段を終えたら、その記録を Evidence に残し、理由は見張りの 1 つだけにする（collector の PARTIAL の理由を重ねない）。
 */

import type { EvidencePayloadByType } from '../../core/contracts.js';
import { collectorIncompleteReason } from '../../core/status.js';
import { signalsOf } from './stage-runner.js';
import type { CollectionState } from './viewport-state.js';

/** accessibility の段の入力。 */
export type AccessibilityStageTarget = Pick<CollectionState, 'view' | 'attempt' | 'record' | 'reasons'>;

/** 性能の段の入力（測る前に BeakSight がページにした操作と、scroll の段の前に読んだ値を含む）。 */
export type PerformanceStageTarget = Pick<CollectionState, 'view' | 'attempt' | 'record' | 'reasons' | 'network' | 'scrolled' | 'notification' | 'beforeScroll' | 'freshContext'>;

/**
 * R12-U5: 測った条件。Page Auditor は、ページとビューポートごとに新しい Context（空のキャッシュ）で読み込み、性能を 1 回だけ測る（測り直さない）。
 * Context を共有して読んだ（`freshContext` が偽の）ときは、条件を記録しない。
 */
const MEASUREMENT_CONDITIONS = Object.freeze({ cacheState: 'EMPTY_CACHE_FIRST_LOAD', measurementCount: 1 } as const);

/** axe を流して記録する。AUD-2d・2e: 集めた結果を返す（確かめ直しで、1 回目と同じ設定の axe を流し直すか決め、比べたルールを記録するため）。集めなければ `null`。 */
export async function collectAccessibilityStage(target: AccessibilityStageTarget): Promise<EvidencePayloadByType['accessibility'] | null> {
  const { view, attempt, record, reasons } = target;
  const accessibility = await attempt('accessibility', (signals) =>
    view.collectAccessibilityEvidence({ watch: { progress: signalsOf(signals) } }), true, undefined, true);
  if (!accessibility.ok) {
    return null;
  }
  record('accessibility', accessibility.value);
  if (accessibility.value.status === 'PARTIAL' && accessibility.watchEnded === undefined) {
    reasons.push(collectorIncompleteReason('accessibility', accessibility.value.reason));
  }
  return accessibility.value;
}

/** 性能を測って記録する（通信の記録の今の写しを渡す）。 */
export async function collectPerformanceStage(target: PerformanceStageTarget): Promise<void> {
  const { view, attempt, record, reasons, network } = target;
  const performance = await attempt('performance', async (signals) => {
    const watch = { progress: signalsOf(signals) };
    // AUD-6c: 測る前に BeakSight がページにした操作（scroll の段と、通知の枠の閉じるボタンの押下）を、性能の記録に残す。
    const operationsBeforeMeasurement = { scrolled: target.scrolled, notificationFramePressed: (target.notification.overlay?.pressCount ?? 0) > 0 };
    // EV-1: scroll の段の前に読んだ LCP を、判定に使う値として渡す（R12-U5: CLS とスクロールの位置は、記録に残すだけ）。
    return view.collectPerformance(await network.snapshot({ watch }), {
      watch,
      operationsBeforeMeasurement,
      beforeScroll: target.beforeScroll,
      measurementConditions: target.freshContext ? MEASUREMENT_CONDITIONS : undefined,
    });
  }, true, undefined, true);
  if (performance.ok) {
    record('performance', performance.value);
    if (performance.value.status === 'PARTIAL' && performance.watchEnded === undefined) {
      reasons.push(collectorIncompleteReason('performance', performance.value.reason));
    }
  }
}
