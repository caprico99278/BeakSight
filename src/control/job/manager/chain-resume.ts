// RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2・D3・D9）: 止まった連なりの続きの判定（`chainStartPointOf`）に渡す事実を、管理データの
// 行と Run の成果物から読む口。判定はしない（判定の持ち主は `../stage-chain-policy.ts`）。成果物は、ジョブの結果と同じ読み方（`readRunArtifact`。リンクをたどらず、
// スキーマで確かめる）で読み、読めなければ null にする（例外を投げない）。
import {
  checkpointArtifactRelativePath, DISCOVERY_ARTIFACT_FILE_NAME, DISCOVERY_CHECKPOINT_RELATIVE_PATH, READ_EVIDENCE_ARTIFACT_FILE_NAME,
} from '../../../core/artifact-layout.js';
import { resumeConfigDifferences } from '../../../core/effective-config-comparison.js';
import type { EffectiveAuditConfig } from '../../../core/evidence-types.js';
import { isRecord } from '../../../core/guards.js';
import type { ChainStageEndReason } from '../../../discovery/stage-end-reason-codes.js';
import { WORKER_DISCOVERY_JOB_KIND, WORKER_READ_CHECK_JOB_KIND, WORKER_SESSION_LOST_STATE } from '../../worker-protocol.js';
import type { AuditJobView } from '../job-store.js';
import type { ChainStartAuditRunFact, ChainStartJobFact } from '../stage-chain-policy.js';
import { readRunArtifact } from './job-results.js';

/** 段のジョブの行から、判定に使う事実。 */
export const chainStartJobFactOf = (job: AuditJobView): ChainStartJobFact => Object.freeze({
  jobId: job.jobId,
  jobKind: job.jobKind,
  profileRevision: job.profileRevision,
  state: job.state,
  endKind: job.endKind,
  resultRunStatus: job.resultRunStatus,
  runDirectory: job.runDirectory,
  stopRequested: job.stopRequestedAt !== null,
  sessionLost: job.lastAuthState === WORKER_SESSION_LOST_STATE,
});

/**
 * 点検の段の Run の保存（`checkpoint/state.json`）から、終えたか・安全の違反・実効の設定が今と同じか（`current` と比べる。比べない項目は除く）。読めなければ null。
 */
export async function chainAuditRunFactOf(
  outputDirectory: string,
  runDirectory: string,
  current: EffectiveAuditConfig,
): Promise<ChainStartAuditRunFact | null> {
  const state = await readRunArtifact(outputDirectory, runDirectory, checkpointArtifactRelativePath('state'), 'checkpoint');
  if (!isRecord(state) || !isRecord(state['progress']) || !isRecord(state['effectiveConfig'])) {
    return null;
  }
  return Object.freeze({
    finished: state['state'] === 'FINISHED',
    safetyViolation: state['progress']['safetyViolationDetected'] === true,
    sameConfig: resumeConfigDifferences(state['effectiveConfig'] as unknown as EffectiveAuditConfig, current).length === 0,
  });
}

/** 操作さがし・READ の確かめの段の Run の成果物の終わり方（ほかの段・読めなければ null）。 */
export async function chainStageEndReasonOf(outputDirectory: string, job: Pick<AuditJobView, 'jobKind' | 'runDirectory'>): Promise<ChainStageEndReason | null> {
  const fileName = job.jobKind === WORKER_DISCOVERY_JOB_KIND
    ? DISCOVERY_ARTIFACT_FILE_NAME
    : job.jobKind === WORKER_READ_CHECK_JOB_KIND ? READ_EVIDENCE_ARTIFACT_FILE_NAME : null;
  if (fileName === null || job.runDirectory === null) {
    return null;
  }
  const document = await readRunArtifact(outputDirectory, job.runDirectory, fileName, job.jobKind === WORKER_DISCOVERY_JOB_KIND ? 'discovery' : 'read-evidence');
  return isRecord(document) && typeof document['endReason'] === 'string' ? document['endReason'] as ChainStageEndReason : null;
}

/**
 * RS2b（設計書 D4）: 操作さがしの段の Run の続きのための保存（`checkpoint/discovery-state.json`）に、安全の違反の印があるか（ほかの段・Run がない・読めなければ偽。成果物を書く前に
 * 落ちた Run も、印で違反が分かる）。
 */
export async function chainDiscoveryCheckpointSafetyViolationOf(
  outputDirectory: string,
  job: Pick<AuditJobView, 'jobKind' | 'runDirectory'>,
): Promise<boolean> {
  if (job.jobKind !== WORKER_DISCOVERY_JOB_KIND || job.runDirectory === null) {
    return false;
  }
  const document = await readRunArtifact(outputDirectory, job.runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH, 'discovery-checkpoint');
  return isRecord(document) && document['safetyViolationDetected'] === true;
}
