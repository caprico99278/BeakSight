// D-04（Q39）: ジョブの管理（`../audit-job-manager.ts` の `JobManager`）の、親の側の状態の型の持ち主。値はジョブの管理だけが作って書き換え、部品には型の
// ある値として渡す（ここは型と、型に結んだ小さな定数だけ。振る舞いを持たない）。ワーカーの process（`ChildProcess`）を持つ追っているジョブの型は、子 process の
// 部品を参照してよいファイル（`tests/architecture/child-process-policy.ts`）に残すため、ジョブの管理に置く。
import type { IncompleteReasonCode, RunId } from '../../../core/contracts.js';
import type { CandidateLocation } from '../../../discovery/candidate-contracts.js';
import type { DiscoveryDocument } from '../../../discovery/discovery-result.js';
import type { ReadEvidenceDocument } from '../../../discovery/read-check-evaluation.js';
import type { ActionRunDocument } from '../../actions/action-contracts.js';
import type { CheckedApprovals } from '../../approval/write-screen-listing.js';
import type { EntryCheckDocument } from '../../entry-check.js';
import type { ProfileDisplaySettings } from '../../store/profile-store.js';
import {
  WORKER_AUDIT_JOB_KIND,
  type WorkerChainStageSequence,
  type WorkerDiscoverySummary,
  type WorkerEntryCheckSummary,
  type WorkerReadCheckSummary,
  type WorkerReloginStageJobKind,
  type WorkerRunOutcome,
  type WorkerStartAuthentication,
  type WorkerStartReadCheck,
  type WorkerStartSearchCheck,
  type WorkerWriteSubmissionMessage,
} from '../../worker-protocol.js';
import type { AuditJobFailureReason, AuditJobKind, WriteReportCheck } from '../job-records.js';
import type { ChainDiscoveryResume, ChainStageState, ChainState, ChainStopReason, ChainWriteResume, ChainWriteStep, ChainWriteTarget } from '../stage-chain-policy.js';
import type { WorkerVersionLaunch } from '../worker-versions.js';
/** ジョブの段（親から見たワーカーとのやりとり）。 */
export type WorkerPhase = 'FORKED' | 'STARTED' | 'RUN' | 'DONE';

/**
 * 決まった終わり方（T24h-1 の M2）。ワーカーの process が終わってから、管理データに記録する（記録するまで、ジョブは終わっていない状態の
 * ままで、同時に 1 つの枠を空けない）。
 */
export type JobEnding =
  | {
    readonly kind: 'FINISHED';
    readonly outcome: WorkerRunOutcome;
    /** 発見のジョブの件数の要約（T27d。発見のジョブの Run を実行した結果だけ。ほかは `null`）。 */
    readonly discovery: WorkerDiscoverySummary | null;
    /** READ の確かめのジョブの件数の要約（T27e。READ の確かめのジョブの Run を実行した結果だけ。ほかは `null`）。 */
    readonly readCheck: WorkerReadCheckSummary | null;
    /** 入口の確かめのジョブの件数の要約（T43c。入口の確かめのジョブの Run を実行した結果だけ。ほかは `null`）。 */
    readonly entryCheck: WorkerEntryCheckSummary | null;
    /** FM2d: まとめて実行の段の未完了の理由のコード（まとめて実行の段の Run を実行した結果だけ。ほかは空）。 */
    readonly incompleteReasonCodes: readonly IncompleteReasonCode[];
    /** SWAP-2 束 C2a: 引き継ぎのために画面の区切りで止めた（`FINISHED.handedOver`）。ワーカーは次の段を待たずに終わる。 */
    readonly handedOver: boolean;
  }
  | { readonly kind: 'ENDED'; readonly state: 'FAILED' | 'INTERRUPTED'; readonly reason: AuditJobFailureReason };

/** 引き継ぎ・結果の読み取り・連鎖の判定が受ける、Run を終えた終わり方（`JobEnding` の `FINISHED`）。 */
export type FinishedJobEnding = Extract<JobEnding, { readonly kind: 'FINISHED' }>;

/**
 * ジョブの結果のファイルを確かめた結果（T27d の発見、T27e の READ の確かめ）。`INVALID` は、読めない・合わない（理由は、ジョブの種類ごとの失敗の
 * 理由）。
 */
export type JobResultVerdict =
  | { readonly kind: 'DISCOVERY'; readonly document: DiscoveryDocument }
  | { readonly kind: 'READ_CHECK'; readonly document: ReadEvidenceDocument }
  /** T32g: `reportCheck` は、報告の確かめの結果（`checkWriteReport`。締めで記録する）。 */
  | { readonly kind: 'WRITE'; readonly document: ActionRunDocument; readonly reportCheck: WriteReportCheck }
  /** T43c: 確かめた入口の確かめの成果物（管理データには記録しない）。 */
  | { readonly kind: 'ENTRY_CHECK'; readonly document: EntryCheckDocument }
  | { readonly kind: 'INVALID'; readonly reason: AuditJobFailureReason };

/** 書き込みのジョブの、親の側の状態（T30e）。 */
export interface WriteJobState {
  readonly grantId: string;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  /** 確かめ直しの依頼を受けた。 */
  recheckRequested: boolean;
  /** 確かめ直しで許した（送った・分からないの報告は、この後だけ）。 */
  recheckAllowed: boolean;
  /** 確かめ直しで拒んだ（2 回目の依頼を含む。`STOP` を送った）。 */
  rejected: boolean;
  /** 送信の報告（受けていなければ null）。 */
  submission: Pick<WorkerWriteSubmissionMessage, 'submission' | 'blockReason'> | null;
  /** OP-2: まとめて実行の書き込みの段で、次の段へ進む前に書き込みの結果を締めた（ワーカーが終わったときに締め直さない）。 */
  settled: boolean;
}

/**
 * ワーカーの起動の値（`#launchWorker` の引数。T27d で 1 つの値にまとめた）。SWAP-2 束 C1: この作業の版（`version`）と戻り先（`fallback`）を持つ。同じワーカーで
 * 続ける段（連鎖の次の段・ログインし直し・書き込みの段）は、その作業の版のまま、戻り先なし。
 */
export interface WorkerLaunch extends WorkerVersionLaunch {
  readonly jobId: string;
  readonly jobKind: AuditJobKind;
  readonly profileId: string;
  readonly outputDirectory: string;
  readonly targetConfigPath: string;
  readonly startNew: boolean;
  readonly targetConfigSha256: string;
  readonly authentication: WorkerStartAuthentication | null;
  /** READ の確かめの定義の一覧（T27e。`READ_CHECK` だけ。ほかは `null`）。 */
  readonly readChecks: readonly WorkerStartReadCheck[] | null;
  /** RCA-6: 検索の確かめの組（`READ_CHECK` だけ。ほかは `null`）。 */
  readonly searchChecks: readonly WorkerStartSearchCheck[] | null;
  /** FM2d: まとめて実行（その段のジョブだけ。ほかは `null`）。 */
  readonly chain: ChainRun | null;
  /** FM2d: まとめて実行の段の位置（0 から。まとめて実行でなければ 0）。 */
  readonly chainStageIndex: number;
  /** DEF-180: ワーカーが読み込むサイト（ターゲット設定の許可 Origin）。ワーカーが終わった時刻を、この Origin ごとに記録する。 */
  readonly siteOrigins: readonly string[];
  /** SWAP-2 束 C2a: 始めたときのプロファイルの改訂（引き継ぐ前と後の確かめ）。 */
  readonly profileRevision: number;
  /** SWAP-2 束 C2a: ターゲット設定が Run の時間の上限（`maxRuntimeMs`）を指定したか（引き継がない）。 */
  readonly runtimeLimited: boolean;
  /** SWAP-2 束 C2a: 最初の `START` で送った、ブラウザの表示と送信の扱い（引き継いだ続きの `START` も同じ値を送る。まだ送っていなければ `null`）。 */
  readonly startSettings: ProfileDisplaySettings | null;
  /** SWAP-2 束 C2a: 引き継いだ続きなら、続ける Run の ID と、引き継いだワーカーの終わり方（ほかは `null`）。 */
  readonly handedOver: { readonly runId: RunId; readonly ending: FinishedJobEnding } | null;
}

/**
 * FM2d: まとめて実行の親の側の状態（メモリの中だけ。管理データに書かない。設計の判断 2026-10-22 の 3）。段ごとのジョブの行は今の作りのまま。
 * `chainId` は最初の段のジョブの ID。
 */
export interface ChainRun {
  /** RS1: 連なりの ID（管理データの `jobs.chain_id`。連なりの最初の段のジョブの ID。止まった連なりを続けるときは、前の起動の連なりの ID）。 */
  readonly chainId: string;
  /** RS1: この起動で最初に始めた段のジョブ（ログインの段を行ったジョブ。新しい連なりなら `chainId` と同じ）。 */
  readonly launchJobId: string;
  /** RS6: 書き込みの段から続けたときに、ログインのためだけに始めた読み取りの段のジョブ（`launchJobId`。ほかは null）。 */
  readonly loginOnlyJobId: string | null;
  /** RS1: 点検の段を飛ばして続けたときの、その点検の段の Run のディレクトリ（出力先からの相対。`START` の `chain.finishedAuditRunDirectory`。ほかは null）。 */
  readonly finishedAuditRunDirectory: string | null;
  /** RS2: 止まった操作さがしの段を続けるときの、その Run と前のジョブ（`START` の `chain.discoveryResume`。ほかは null）。 */
  readonly discoveryResume: ChainDiscoveryResume | null;
  readonly profileId: string;
  /**
   * 連鎖を始めた時のプロファイルの改訂（連鎖はこの改訂に結ぶ）。OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 1）: ログインの直後の登録で
   * 親が自分で進めた改訂だけ、ここを進めて受け入れる（ほかの改訂の変化は、今どおり `PROFILE_REVISION_CHANGED` で止める）。
   */
  profileRevision: number;
  readonly stages: WorkerChainStageSequence;
  /** ターゲット設定の開始の URL（READ の確かめの画面の path の定義の対象の画面を決めるため。開始の直前に読み直したもの）。 */
  readonly startUrl: string | null;
  /**
   * REV-PARALLEL の M-2: ターゲット設定が読む画面の数（`maxPages`）か時間（`maxRuntimeMs`）の上限を指定したか（開始の直前に読み直したもの）。ワーカーは上限のある Run の
   * 操作のさがしを P=1 にする（`discoveryParallelismOf` の `limited`）ので、真なら 2 本目のログインを付けない（`#laneLoginPreflight`）。
   */
  readonly crawlLimited: boolean;
  /** 段ごとの状態とジョブの ID。 */
  readonly stageStates: { state: ChainStageState; jobId: string | null }[];
  state: ChainState;
  stopReason: ChainStopReason | null;
  /** 利用者が止めた（画面の「やめる」。連鎖の全体を止める）。 */
  stopRequested: boolean;
  /**
   * OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.2 の案 C）: 読み取りの段の後の書き込みの段の対象（チェックした画面。連鎖を始めた時に決める。
   * 空なら書き込みの段はない）。Q19b（D-02）: 一覧でチェックした行が持つ承認（`checkedApprovals`）の中だけから決める。
   */
  writeTargets: readonly ChainWriteTarget[];
  /** RS4（D8）: 止まった連なりを続けるときの、同じ連なりの書き込みの記録（送らないシナリオと、照合まで済んだ登録。新しい連なりは何もない）。 */
  readonly writeResume: ChainWriteResume;
  /** RS4（D8）: 送ったか分からないので、この開始で送らずに残した書き込みの対象のシナリオ（書き込みの段の対象を決めた後に入れる）。 */
  writeUnknownScenarioIds: readonly string[];
  /**
   * Q19b（D-02）: 連鎖を始めた時に、一覧でチェックした行が持っていた承認（`checkedApprovalsOf`）。最初の書き込みの段の前に、この点検で承認した更新を足す。
   * ほかの承認は、書き込みの段の対象にしない。
   */
  checkedApprovals: CheckedApprovals;
  /**
   * WSO: 「チェックした画面だけ」の点検で、点検の段が読む画面（連鎖を始めた時に決める。サイトの全部の画面の点検は null）。`START` の `chain.checkedScreenPages`。
   */
  readonly checkedScreenPages: readonly CandidateLocation[] | null;
  /**
   * OP-2 の修正の 3 回目（設計書 4.1.2 の R1）: 最初の書き込みの段の前の、更新の下書きと承認を済ませたか（1 回の点検で 1 回だけ。済ませた後に書き込みの段の対象を
   * 求め直す）。
   */
  updatesPrepared: boolean;
  /** OP-2: 今の書き込みの段（行っていなければ null）。 */
  currentWriteStep: ChainWriteStep | null;
  /**
   * OP-2: 終えた最後の書き込みの段と、登録が照合まで済んだときの番号（次の段を決める）。DEF-198（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.9 の 3）:
   * 登録が照合まで済んだときは、その登録の成果物（締めで確かめた `action-run.json`）のページが決める鍵の値も、番号と一緒に持つ（同じ点検の更新の照らす値。
   * 連鎖の状態と同じくメモリの中だけ。管理データ・成果物・ログに書かない。連鎖が終われば捨てる）。
   */
  lastWrite: {
    readonly step: ChainWriteStep;
    readonly createRecordId: string | null;
    readonly createPageKeyValues?: Readonly<Record<string, string | null>> | null;
  } | null;
  /** OP-2: 行った書き込みの段のジョブ（行った順）。 */
  readonly writeStageJobIds: string[];
  /**
   * OP-F（安全のレビューの M-1）: チェックした画面のうち、試せなかった（許可を発行できない・書き込みの準備が通らない）段があったか。あれば、連鎖を「最後まで
   * 行った」にせず、`WRITE_NOT_TRIED` で終える。
   */
  writeNotTried: boolean;
  /**
   * DEF-200（設計書 `2026-11-04-beaksight-login-session-design.md` 3.4 の 3）: ログインし直した回数（段の組ごと。見るだけの点検の段と、操作さがしの段（とその後の READ の
   * 確かめ）を別に数え、どちらも `MAX_AUTOMATIC_RELOGINS_PER_STAGE` 回まで。自動ログインの全体の上限は、別に今の部品で守る）。メモリの中だけ。
   */
  readonly relogins: Record<ReloginStageGroup, number>;
  /** DEF-258: ログインし直しの間隔を待っている間だけ持つ、待ちを打ち切る口（止める要求で abort する）。メモリの中だけ。 */
  reloginWaitAbort: AbortController | null;
}

/** DEF-200: ログインし直しの回数を数える段の組（見るだけの点検と、操作さがし以降）。 */
export type ReloginStageGroup = 'AUDIT' | 'DISCOVERY_AND_LATER';

/** DEF-200: 段の種類の、ログインし直しの回数を数える組。 */
export const reloginStageGroupOf = (kind: WorkerReloginStageJobKind): ReloginStageGroup => (kind === WORKER_AUDIT_JOB_KIND ? 'AUDIT' : 'DISCOVERY_AND_LATER');
