// FM2d・RS1: 操作さがしと READ の確かめの終わり方（ジョブの終わり方の語彙 `JOB_END_REASONS` から選んだもの）から、まとめて実行の段の未完了の理由のコードへの
// 対応の唯一の owner（A-06: 2 つのジョブで 1 つの表。成果物の一覧に値が増え、ここにないと型のエラーになる）。ワーカーは段の `FINISHED` に載せ、ジョブの管理は
// 止まった連なりの続きを決める（`src/control/job/stage-chain-policy.ts` の `chainStartPointOf`）。止める理由の判定は、ジョブの管理の決まりが持つ。
import type { IncompleteReasonCode } from '../core/contracts.js';
import type { DiscoveryEndReason } from './discovery-result.js';
import type { ReadCheckEndReason } from './read-check-evaluation.js';

/** 操作さがしと READ の確かめの終わり方。 */
export type ChainStageEndReason = DiscoveryEndReason | ReadCheckEndReason;

/** 終わり方ごとの、未完了の理由のコード（凍結）。 */
export const CHAIN_STAGE_END_REASON_CODES: { readonly [Reason in ChainStageEndReason]: readonly IncompleteReasonCode[] } = Object.freeze({
  COMPLETED: [],
  MAX_PAGES_REACHED: ['MAX_PAGES_REACHED'],
  MAX_RUNTIME_REACHED: ['MAX_RUNTIME_REACHED'],
  STOPPED: ['RUN_INTERRUPTED'],
  AUTH_SESSION_LOST: ['AUTH_SESSION_LOST'],
  SERVICE_REQUEST_LIMIT_REACHED: ['SERVICE_REQUEST_LIMIT_REACHED'],
  SITE_UNAVAILABLE: ['SITE_UNAVAILABLE'],
  SAFETY_VIOLATION: ['SAFETY_INVARIANT_VIOLATION'],
  PREFLIGHT_FAILED: ['PREFLIGHT_FAILED'],
});
