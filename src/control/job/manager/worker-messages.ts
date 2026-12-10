// D-04（Q39）: ワーカーとの IPC の、ジョブの値とメッセージだけで決まる部分（ジョブの管理 `../audit-job-manager.ts` の `#receive` から分けた。振る舞いは同じ）。
// `START` の組み立て、`FINISHED` を受けてよいかと決まる終わり方、ログインの段の記録の値、自動ログインの結果を記録できるか。受けた順・ジョブの状態の移り・
// 管理データへの記録・`STOP` の送り先は、ジョブの管理が持つ（ここは値を返すだけ）。
import type { RunId } from '../../../core/contracts.js';
import { dateOfCompactUtcTimestamp } from '../auto-login-limits.js';
import type { ProfileDisplaySettings } from '../../store/profile-store.js';
import {
  WORKER_AUDIT_JOB_KIND,
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_ENTRY_CHECK_JOB_KIND,
  WORKER_JOB_KINDS_ACCEPTING_AUDIT_SEND_POLICY,
  WORKER_JOB_KINDS_WITH_JOB_BROWSER,
  WORKER_PROTOCOL_VERSION,
  WORKER_READ_CHECK_JOB_KIND,
  type ParentToWorkerMessage,
  type WorkerAutomatedLoginReport,
  type WorkerRunOutcome,
  type WorkerToParentMessage,
} from '../../worker-protocol.js';
import type { FinishedJobEnding, WorkerLaunch, WorkerPhase } from './job-state.js';

/** ワーカーから受けたメッセージのうち、種類が `type` のもの。 */
type WorkerMessageOf<T extends WorkerToParentMessage['type']> = Extract<WorkerToParentMessage, { readonly type: T }>;

/**
 * `READY` の後に送る `START`（`job` はワーカーの起動の値、`settings` はジョブの開始のときに読んだプロファイルの表示と送信の扱い、
 * `previousNavigationAtMs` は同じサイトを読んだ前のワーカーが終わった時刻。DEF-180）。
 */
export const workerStartMessageOf = (
  job: WorkerLaunch,
  settings: ProfileDisplaySettings,
  previousNavigationAtMs: number | null,
): Extract<ParentToWorkerMessage, { readonly type: 'START' }> => ({
  protocol: WORKER_PROTOCOL_VERSION,
  type: 'START',
  jobId: job.jobId,
  jobKind: job.jobKind,
  targetConfigPath: job.targetConfigPath,
  startNew: job.startNew,
  targetConfigSha256: job.targetConfigSha256,
  ...(job.authentication === null ? {} : { authentication: job.authentication }),
  ...(job.readChecks === null ? {} : { readChecks: job.readChecks }),
  ...(job.searchChecks === null ? {} : { searchChecks: job.searchChecks }),
  // FM-2: Run の Browser を起動するジョブは、プロファイルの表示の設定（既定は表示）を、ジョブの開始のときに読んで渡す。
  ...(WORKER_JOB_KINDS_WITH_JOB_BROWSER.includes(job.jobKind)
    ? { showJobBrowser: settings.showJobBrowser }
    : {}),
  // AS-b: 監査・発見・READ の確かめのジョブは、プロファイルの監査の段の送信の扱い（既定は読み取りだけ）を、ジョブの開始のときに読んで渡す。OP-N（設計書
  // 4.1.7 の N2）: 書き込みのジョブも渡す（書き込みの段の Context にも、監査の段と同じ送信の扱いを当てる）。
  ...(WORKER_JOB_KINDS_ACCEPTING_AUDIT_SEND_POLICY.includes(job.jobKind)
    ? { auditSendPolicy: settings.auditSendPolicy }
    : {}),
  // PRE42-BN（2026-10-24 のユーザーの判断）: 監査のジョブは、プロファイルの名前（画面の「名前（profileId）」をそのまま）を渡す。ChatGPT 用バンドルの
  // ファイル名だけに使う（ワーカーは管理データを読まないので、`START` で渡す。成果物の中身には入れない）。
  ...(job.jobKind === WORKER_AUDIT_JOB_KIND ? { profileName: job.profileId } : {}),
  // FM2d: まとめて実行の段の並び（最初の段のジョブだけが `START` を送る）。
  // OP-2: チェックした画面があれば、読み取りの段の後に書き込みの段を続ける印を入れる。OP-H: 印と一緒に、チェックした画面の数だけを渡す（監査の段の報告が、
  // この後に登録・更新することを言う。報告は判定しない）。
  ...(job.chain === null ? {} : {
    chain: {
      stages: job.chain.stages,
      ...(job.chain.writeTargets.length > 0 ? { writeStages: true as const, writeScreenCount: job.chain.writeTargets.length } : {}),
      // WSO: 「チェックした画面だけ」の点検は、点検の段が読む画面を渡す。
      ...(job.chain.checkedScreenPages === null ? {} : { checkedScreenPages: job.chain.checkedScreenPages }),
      // RS1: 点検の段を飛ばして続けるときは、その Run のディレクトリ（ワーカーはジョブの種類の段から始める）。
      ...(job.chain.finishedAuditRunDirectory === null ? {} : { finishedAuditRunDirectory: job.chain.finishedAuditRunDirectory }),
      // RS2: 止まった操作さがしの段を続けるときは、その Run と前のジョブ（ワーカーは保存が使えなければ新しい Run を始める）。
      ...(job.chain.discoveryResume === null ? {} : { discoveryResume: job.chain.discoveryResume }),
    },
  }),
  ...(previousNavigationAtMs === null ? {} : { previousNavigationAtMs }),
  ...(job.handedOver === null ? {} : { resumeRunId: job.handedOver.runId }),
});

/** `FINISHED` を受けてよいかを決めるジョブの値。 */
export interface FinishedSource extends Pick<WorkerLaunch, 'jobKind' | 'chain'> {
  readonly phase: WorkerPhase;
  readonly handover: 'CHECKING' | 'RECHECK' | 'SENT' | 'ACCEPTED' | null;
  readonly runStarted: { readonly runId: RunId; readonly runDirectory: string } | null;
}

/**
 * 結果の Run の ID と Run のディレクトリが、`RUN_STARTED` で受けたものと同じか（T24h-1 の M1）。`RUN_STARTED` を受けていなければ、
 * Run を実行した結果（`RAN`）ではないこと（Run を始めなかった結果だけ）。
 */
const matchesRunStarted = (job: Pick<FinishedSource, 'runStarted'>, outcome: WorkerRunOutcome): boolean => {
  if (job.runStarted === null) {
    return outcome.kind !== 'RAN';
  }
  return outcome.runId === job.runStarted.runId && outcome.runDirectory === job.runStarted.runDirectory;
};

/** `FINISHED` を受けてよければ、決まる終わり方（契約に反していれば `null`。ジョブの管理が信用しない）。 */
export const finishedEndingOf = (job: FinishedSource, message: WorkerMessageOf<'FINISHED'>): FinishedJobEnding | null => {
  // T27d: 件数の要約は、発見のジョブの Run を実行した結果（`RAN`）だけが、必ず持つ（ほかのジョブと結果は持たない）。
  // T27e: READ の確かめの件数の要約も同じ（READ の確かめのジョブの Run を実行した結果だけが、必ず持つ）。
  const ran = message.outcome.kind === 'RAN';
  const expectsSummary = job.jobKind === WORKER_DISCOVERY_JOB_KIND && ran;
  const expectsReadCheckSummary = job.jobKind === WORKER_READ_CHECK_JOB_KIND && ran;
  // T43c: 入口の確かめの件数の要約も同じ（入口の確かめのジョブの Run を実行した結果だけが、必ず持つ）。
  const expectsEntryCheckSummary = job.jobKind === WORKER_ENTRY_CHECK_JOB_KIND && ran;
  // FM2d: まとめて実行の段の Run を実行した結果だけが、未完了の理由のコードを必ず持つ（ほかは持たない）。
  // SWAP-2 束 C2a: 引き継ぎの印は、`HANDOVER` を送った点検のジョブだけ。印のある結果は、連鎖でなくても理由のコードを持つ。
  const handedOver = message.handedOver === true;
  const expectsReasonCodes = (job.chain !== null || handedOver) && ran;
  if (
    (job.phase !== 'STARTED' && job.phase !== 'RUN')
    || (handedOver && job.handover !== 'SENT')
    || !matchesRunStarted(job, message.outcome)
    || expectsSummary !== (message.discovery !== undefined)
    || expectsReadCheckSummary !== (message.readCheck !== undefined)
    || expectsEntryCheckSummary !== (message.entryCheck !== undefined)
    || expectsReasonCodes !== (message.incompleteReasonCodes !== undefined)
  ) {
    return null;
  }
  return {
    kind: 'FINISHED',
    outcome: message.outcome,
    discovery: message.discovery ?? null,
    readCheck: message.readCheck ?? null,
    entryCheck: message.entryCheck ?? null,
    incompleteReasonCodes: message.incompleteReasonCodes ?? [],
    handedOver,
  };
};

/**
 * T34e・T43d・DEF-139: ログインの段の結果が持つ、数のまとめ・止めた読み取りでない要求の一覧・観察・通した送信の一覧・状態の名前（ジョブの行に残す値。
 * どれもなければ `null`）。
 */
export const loginStageOf = (message: WorkerMessageOf<'AUTH_STATE'>) => {
  const { scriptLogin, blockedRequests, loginObservation, passedRequests, loginStateNames } = message;
  return scriptLogin === undefined && blockedRequests === undefined && loginObservation === undefined && passedRequests === undefined
    && loginStateNames === undefined
    ? null
    : {
      scriptLogin: scriptLogin ?? null,
      blockedRequests: blockedRequests ?? null,
      ...(loginObservation === undefined ? {} : { observation: loginObservation }),
      ...(passedRequests === undefined ? {} : { passedRequests }),
      ...(loginStateNames === undefined ? {} : { stateNames: loginStateNames }),
    };
};

/** 自動ログインの結果を記録できるか（T26d-2。`Retry-After` の期限が、実在する時刻か）。 */
export const isRecordableAutoLoginReport = (report: WorkerAutomatedLoginReport): boolean => {
  if (report.retryAfterUntil === null) {
    return true;
  }
  try {
    dateOfCompactUtcTimestamp(report.retryAfterUntil);
    return true;
  } catch {
    return false;
  }
};
