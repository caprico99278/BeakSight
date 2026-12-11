// D-04（Q39b）: ログインし直し（DEF-200。設計書 `2026-11-04-beaksight-login-session-design.md` 3.4）の、ジョブと連鎖の値と成果物だけで決まる部分の持ち主
// （ジョブの管理 `../audit-job-manager.ts` の `#reloginStage` から分けた。振る舞いは同じ）。ログインし直す段の種類、続けるかの条件（残り・回数・その後に読んだか）、
// 間隔の中で待つ上限、待ち方、`RELOGIN_STAGE` の中身。開始の前の確かめ・ジョブの行の作り直し・ワーカーの置き換えと送信は、ジョブの管理に残す。
import { READ_EVIDENCE_ARTIFACT_FILE_NAME } from '../../../core/artifact-layout.js';
import { MAX_AUTOMATIC_RELOGINS_PER_STAGE } from '../../../core/contracts.js';
import type { ReadEvidenceDocument } from '../../../discovery/read-check-evaluation.js';
import {
  WORKER_AUDIT_JOB_KIND,
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_PROTOCOL_VERSION,
  WORKER_READ_CHECK_JOB_KIND,
  WORKER_RELOGIN_STAGE_JOB_KINDS,
  type ParentToWorkerMessage,
  type WorkerReloginStageJobKind,
  type WorkerStartAuthentication,
  type WorkerStartReadCheck,
  type WorkerStartSearchCheck,
} from '../../worker-protocol.js';
import { AUTO_LOGIN_MIN_INTERVAL_MS, dateOfCompactUtcTimestamp } from '../auto-login-limits.js';
import type { AuditJobKind } from '../job-records.js';
import { readRunArtifact } from './job-results.js';
import { reloginStageGroupOf, type ChainRun, type FinishedJobEnding, type ReloginStageGroup } from './job-state.js';

/**
 * DEF-200: ログインし直す段の種類（閉じた一覧 `WORKER_RELOGIN_STAGE_JOB_KINDS`）。監査と操作さがしは Run の続きから（操作さがしは状態の保存
 * `checkpoint/discovery-state.json`）、READ の確かめは段を最初からやり直す。
 */
const RELOGIN_ENABLED_STAGE_KINDS: ReadonlySet<WorkerReloginStageJobKind> = new Set<WorkerReloginStageJobKind>(WORKER_RELOGIN_STAGE_JOB_KINDS);

/**
 * DEF-200: 自動ログインの間隔の中で待つ上限（ms）。これより先の時刻まで待つ必要がある（24 時間の上限・`Retry-After`）ときは待たずに止める。ワーカーは
 * `WORKER_RELOGIN_STAGE_TIMEOUT_MS` だけ待つので、それより短くする。
 */
const RELOGIN_MAX_INTERVAL_WAIT_MS = AUTO_LOGIN_MIN_INTERVAL_MS;

/** ログインし直すかを決めるジョブの値（ジョブの管理の追っているジョブのうち、読む欄）。 */
export interface ReloginJob {
  readonly jobId: string;
  readonly jobKind: AuditJobKind;
  readonly outputDirectory: string;
  readonly authentication: WorkerStartAuthentication | null;
  readonly sessionLost: boolean;
  readonly readChecks: readonly WorkerStartReadCheck[] | null;
  readonly searchChecks: readonly WorkerStartSearchCheck[] | null;
  readonly relogin: { readonly count: number; readonly pagesBefore: number } | null;
  readonly pagesFinished: number;
}

/** RCA-6・REV-RCA の I-4: READ の確かめのジョブで確かめた検索の確かめの組の鍵と、セッションが切れたときに確かめていた組の鍵。 */
export interface SearchCheckProgress {
  readonly executedKeys: ReadonlySet<string>;
  readonly sessionLostKey: string | null;
}

/** ログインし直して続ける段（`reloginPlanOf` が決める）。 */
export interface ReloginPlan {
  readonly kind: WorkerReloginStageJobKind;
  readonly group: ReloginStageGroup;
  /** その段の組の、これまでにログインし直した回数。 */
  readonly count: number;
  /** RCA-6: 新しいジョブに渡す検索の確かめの組（前のジョブで確かめた組を除いた残り）。 */
  readonly remainingSearchChecks: readonly WorkerStartSearchCheck[] | null;
  /** REV-RCA の I-4: 新しいジョブが最初に 1 回だけやり直す、ログインの画面へ戻された組の鍵（なければ null）。 */
  readonly bouncedSearchCheckKey: string | null;
}

/** DEF-200: ワーカーが、ログインし直す段の指定（`RELOGIN_STAGE`）を待つ形で段を終えたか（自動ログイン・セッションの切れ・ログインし直す段の種類）。 */
export const workerAwaitsRelogin = (job: Pick<ReloginJob, 'sessionLost' | 'authentication' | 'jobKind'>): boolean =>
  job.sessionLost && job.authentication?.automatedLogin !== undefined
  && (WORKER_RELOGIN_STAGE_JOB_KINDS as readonly string[]).includes(job.jobKind);

/** ログインし直す段の種類（作り終えた段の種類で、自動ログインの指定があるときだけ。ほかは `null`）。 */
export const reloginStageKindOf = (job: Pick<ReloginJob, 'jobKind' | 'authentication'>): WorkerReloginStageJobKind | null => {
  const kind = job.jobKind as WorkerReloginStageJobKind;
  return !RELOGIN_ENABLED_STAGE_KINDS.has(kind) || job.authentication?.automatedLogin === undefined || job.authentication === null ? null : kind;
};

/**
 * RCA-6: READ の確かめのジョブの成果物 `read-evidence.json` で、確かめた（`EXECUTED`）検索の確かめの組の鍵と、REV-RCA の I-4: セッションが切れたときに確かめて
 * いた組の鍵（なければ null）。Run のディレクトリがない・読めない・合わないときは空と null（全部を残りにする）。例外を投げない。
 */
export async function searchCheckProgressOf(job: Pick<ReloginJob, 'jobId' | 'outputDirectory'>, ending: FinishedJobEnding): Promise<SearchCheckProgress> {
  const { runDirectory } = ending.outcome;
  const value = runDirectory === null
    ? null
    : await readRunArtifact(job.outputDirectory, runDirectory, READ_EVIDENCE_ARTIFACT_FILE_NAME, 'read-evidence');
  if (value === null || (value as ReadEvidenceDocument).jobId !== job.jobId) {
    return { executedKeys: new Set(), sessionLostKey: null };
  }
  const document = value as ReadEvidenceDocument;
  return {
    executedKeys: new Set(document.searchChecks.flatMap(({ key, state }) => (state === 'EXECUTED' ? [key] : []))),
    sessionLostKey: document.sessionLostSearchCheckKey ?? null,
  };
}

/**
 * 3.4 の 1 と 3: 段の値だけで決まる、ログインし直して続けるかの条件。READ の確かめの残り（人の定義と検索の確かめの組）がない、その段の組の回数が上限に
 * 届いた、ログインし直した後に 1 ページも読まずにまた切れた（READ の確かめは、定義か検索の確かめの組を 1 つも確かめずに）ときは `null`。
 */
export const reloginPlanOf = (
  job: ReloginJob,
  chain: Pick<ChainRun, 'relogins'>,
  ending: FinishedJobEnding,
  kind: WorkerReloginStageJobKind,
  searchProgress: SearchCheckProgress,
): ReloginPlan | null => {
  const group = reloginStageGroupOf(kind);
  const count = chain.relogins[group];
  const executedSearchKeys = searchProgress.executedKeys;
  const remainingSearchChecks = job.searchChecks === null ? null : job.searchChecks.filter(({ key }) => !executedSearchKeys.has(key));
  const bouncedSearchCheckKey = remainingSearchChecks?.some(({ key }) => key === searchProgress.sessionLostKey) === true ? searchProgress.sessionLostKey : null;
  if (kind === WORKER_READ_CHECK_JOB_KIND && (job.readChecks?.length ?? 0) + (remainingSearchChecks?.length ?? 0) === 0) {
    // 残りがなければ、ログインし直さない（確かめることがない）。
    return null;
  }
  const readSinceRelogin = job.relogin === null
    || (kind === WORKER_AUDIT_JOB_KIND
      ? job.pagesFinished > job.relogin.pagesBefore
      : kind === WORKER_DISCOVERY_JOB_KIND
        ? (ending.discovery?.pagesRead ?? 0) > job.relogin.pagesBefore
        : (ending.readCheck?.executed ?? 0) > 0 || executedSearchKeys.size > 0);
  if (count >= MAX_AUTOMATIC_RELOGINS_PER_STAGE || !readSinceRelogin) {
    return null;
  }
  return { kind, group, count, remainingSearchChecks, bouncedSearchCheckKey };
};

/**
 * 3.4 の 2: 自動ログインの間隔の中（次に始められる時刻 `nextAllowedAt`）で、待つ時刻（ms）。`RELOGIN_MAX_INTERVAL_WAIT_MS` より先なら `null`（待たずに止める）。
 */
export const reloginWaitUntilMsOf = (nextAllowedAt: string, nowMs: number): number | null => {
  const untilMs = dateOfCompactUtcTimestamp(nextAllowedAt).getTime();
  return untilMs - nowMs > RELOGIN_MAX_INTERVAL_WAIT_MS ? null : untilMs;
};

/** DEF-258: ログインし直しの間隔の待ち方の既定（その時刻まで待つ。止める要求で打ち切る）。テストは差し替える。 */
export const reloginWaitWith = (now: () => Date) => (untilMs: number, signal: AbortSignal): Promise<void> => new Promise((resolvePromise) => {
  const timer = setTimeout(resolvePromise, Math.max(0, untilMs - now().getTime()));
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    resolvePromise();
  }, { once: true });
});

/** 新しいジョブの、ログインし直す前に終えたページの数（すぐ切れたかの判定に使う。操作さがしは成果物の読んだ数、ほかは受けた進み具合）。 */
export const pagesBeforeReloginOf = (kind: WorkerReloginStageJobKind, ending: FinishedJobEnding, pagesFinished: number): number =>
  (kind === WORKER_DISCOVERY_JOB_KIND ? (ending.discovery?.pagesRead ?? 0) : pagesFinished);

/** 3.4 の 4: ワーカーへ送る `RELOGIN_STAGE`（回数つき。READ の確かめは、人の定義・残りの検索の確かめの組・戻された組の鍵も）。 */
export const reloginStageMessageOf = (
  plan: ReloginPlan,
  nextJobId: string,
  readChecks: readonly WorkerStartReadCheck[] | null,
): ParentToWorkerMessage => {
  const { kind, count, remainingSearchChecks, bouncedSearchCheckKey } = plan;
  return {
    protocol: WORKER_PROTOCOL_VERSION,
    type: 'RELOGIN_STAGE',
    jobId: nextJobId,
    jobKind: kind,
    count: count + 1,
    ...(kind === WORKER_READ_CHECK_JOB_KIND && readChecks !== null ? { readChecks } : {}),
    ...(kind === WORKER_READ_CHECK_JOB_KIND && remainingSearchChecks !== null ? { searchChecks: remainingSearchChecks } : {}),
    ...(kind === WORKER_READ_CHECK_JOB_KIND && bouncedSearchCheckKey !== null ? { bouncedSearchCheckKey } : {}),
  };
};
