// RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1・D2・D3・D9）: 止まった連なりの続きの判定（`chainStartPointOf`）に渡す事実を、管理データの
// 行と Run の成果物から読む口。判定はしない（判定の持ち主は `../stage-chain-policy.ts`）。成果物は、ジョブの結果と同じ読み方（`readRunArtifact`。リンクをたどらず、
// スキーマで確かめる）で読み、読めなければ null にする（例外を投げない）。
import {
  ACTION_RUN_ARTIFACT_FILE_NAME, checkpointArtifactRelativePath, DISCOVERY_ARTIFACT_FILE_NAME, DISCOVERY_CHECKPOINT_RELATIVE_PATH, READ_EVIDENCE_ARTIFACT_FILE_NAME,
} from '../../../core/artifact-layout.js';
import { resumeConfigDifferences } from '../../../core/effective-config-comparison.js';
import type { EffectiveAuditConfig } from '../../../core/evidence-types.js';
import { isRecord } from '../../../core/guards.js';
import type { ChainStageEndReason } from '../../../discovery/stage-end-reason-codes.js';
import type { ActionRunDocument } from '../../actions/action-contracts.js';
import { readWriteResult } from '../../actions/write-result-facts.js';
import { readExecutionGrantOfJob } from '../../approval/scenario-store.js';
import { validateAuthSetup } from '../../auth/auth-setup-policy.js';
import { operationRequiresAuthSetup } from '../../execution-policy.js';
import { validateSiteProfile, type ProfileValidationContext } from '../../profile-policy.js';
import { CURRENT_AUTH_SETUP_FRESHNESS, getAuthSetup } from '../../store/auth-setup-store.js';
import type { ControlDatabase } from '../../store/control-database.js';
import type { StoredProfile } from '../../store/profile-store.js';
import {
  isWorkerChainWriteStageJobKind, WORKER_DISCOVERY_JOB_KIND, WORKER_READ_CHECK_JOB_KIND, WORKER_SESSION_LOST_STATE,
} from '../../worker-protocol.js';
import type { AuditJobView } from '../job-store.js';
import type { ChainStartAuditRunFact, ChainStartJobFact, ChainVerifiedCreate, ChainWriteJobFact } from '../stage-chain-policy.js';
import { readRunArtifact } from './job-results.js';
import { searchChecksOf } from './read-check-launch.js';
import { searchCheckAuthenticationOf } from './start-checks.js';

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

/**
 * RS3（設計書 D7）: 続ける READ の確かめの段の、今の検索の確かめの組の数。開始と同じ決め方（`searchChecksOf`。行き先の確かめに渡す認証の指定は、開始の画面と
 * 同じ `searchCheckAuthenticationOf`）。プロファイル・認証の設定が検証を通らない、認証の設定が要るのに今の改訂のものがないときは null（数えない。開始が今の理由で拒む）。
 */
export async function chainSearchCheckCountOf(
  database: ControlDatabase,
  stored: StoredProfile,
  context: ProfileValidationContext,
  outputDirectory: string,
): Promise<number | null> {
  const { profileId, mode, auth } = stored.profile;
  const validation = validateSiteProfile(stored.profile, context);
  if (!validation.ok) {
    return null;
  }
  const setupRequired = operationRequiresAuthSetup(WORKER_READ_CHECK_JOB_KIND, mode, auth);
  const storedSetup = setupRequired ? getAuthSetup(database, profileId) : null;
  if (setupRequired && storedSetup?.freshness !== CURRENT_AUTH_SETUP_FRESHNESS) {
    return null;
  }
  const checked = storedSetup === null ? null : validateAuthSetup(storedSetup.setup, validation.profile, context);
  if (checked !== null && !checked.ok) {
    return null;
  }
  const authentication = searchCheckAuthenticationOf(checked?.setup ?? null, validation.profile, WORKER_READ_CHECK_JOB_KIND);
  const { startUrl, allowedOrigins } = context.targetConfig.site;
  return (await searchChecksOf(database, profileId, outputDirectory, { startUrl, allowedOrigins, authentication })).length;
}


/**
 * RS4（設計書 D8）: 連なりの書き込みの段のジョブの記録（そのジョブの許可・予約・書き込みの結果）。許可のないジョブ（許可を出す前に止まった）は記録がない。
 * 送ったおそれは、許可を消費し、予約を返していない（`RELEASED` でない）こと。どの記録を使うか（済み・分からない・まだ）は判定が決める。
 */
export const chainWriteJobFactsOf = (database: ControlDatabase, jobs: readonly Pick<AuditJobView, 'jobId' | 'jobKind'>[]): readonly ChainWriteJobFact[] =>
  Object.freeze(jobs.flatMap(({ jobId, jobKind }) => {
    const grant = isWorkerChainWriteStageJobKind(jobKind) ? readExecutionGrantOfJob(database, jobId) : null;
    if (grant === null) {
      return [];
    }
    const result = readWriteResult(database, jobId);
    return [Object.freeze({
      jobId,
      scenarioId: grant.scenarioId,
      result: result?.result ?? null,
      submission: result?.submission ?? null,
      mayHaveSent: grant.consumedAt !== null && grant.reservation.state !== 'RELEASED',
      recordId: result?.recordId ?? null,
    })];
  }));

/**
 * RS4（D8。DEF-198 の設計書 5.9 の 3）: 前の開始で照合まで済んだ登録の、成果物（`action-run.json`）のページが決める鍵の値（同じ連なりの更新の照らす値）。登録の
 * ジョブと番号が、成果物の値と同じときだけ（ほかは null。更新の値を作れなければ、その更新は送らない）。
 */
export async function chainCreatePageKeyValuesOf(
  outputDirectory: string,
  runDirectory: string | null,
  create: ChainVerifiedCreate,
): Promise<Readonly<Record<string, string | null>> | null> {
  const document = runDirectory === null
    ? null
    : await readRunArtifact(outputDirectory, runDirectory, ACTION_RUN_ARTIFACT_FILE_NAME, 'action-run') as ActionRunDocument | null;
  return document === null || document.jobId !== create.jobId || document.scenarioId !== create.scenarioId || document.recordId !== create.recordId
    ? null
    : document.api?.pageKeyValues ?? null;
}
