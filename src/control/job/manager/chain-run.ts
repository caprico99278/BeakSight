// D-04（Q39b）: まとめて実行（FM2d）の親の側の状態（`ChainRun`）の作り方・終え方と、連鎖の値と管理データだけで決まる部分の持ち主（ジョブの管理
// `../audit-job-manager.ts` から分けた。振る舞いは同じ）。連鎖の値はジョブの管理だけが持ち、ここは受けた値を書き換えるか、値を返すだけ。段の行を作る・
// ワーカーを置き換える・`NEXT_STAGE` と `CHAIN_END` を送るのは、ジョブの管理に残す。
import type { CandidateLocation } from '../../../discovery/candidate-contracts.js';
import type { DiscoveryDocument } from '../../../discovery/discovery-result.js';
import { UPDATE_SCENARIO_KIND } from '../../../core/scenario-kind.js';
import { updateLedgerScenarioIdOf } from '../../approval/scenario-contracts.js';
import { listScenarios, readScenario } from '../../approval/scenario-store.js';
import type { ApprovalExternalFacts } from '../../approval/scenario-facts.js';
import type { AutoDraftClock } from '../../approval/update-autodraft.js';
import {
  checkedApprovalsOf,
  NO_CHECKED_APPROVALS,
  writeScreenBasesOf,
  writeScreenRowsOf,
  type CheckedApprovals,
} from '../../approval/write-screen-listing.js';
import { WRITE_AUDIT_MODE, type SiteProfile } from '../../contracts.js';
import type { ControlDatabase } from '../../store/control-database.js';
import { ACTIVE_PROFILE_STATUS } from '../../store/profile-records.js';
import { getProfile, type StoredProfile } from '../../store/profile-store.js';
import type { WorkerChainStageSequence } from '../../worker-protocol.js';
import type { AuditJobFailureReason } from '../job-records.js';
import { listReadChecks } from '../read-check-store.js';
import {
  chainAdvanceDecisionOf,
  chainWriteTargetsOf,
  checkedScreenPagesOf,
  // PRE42-CC 組 UI-K3（CC-113）: 連鎖と段の状態の名前つきの定数（文字列で比べない）。組 Z: 代入とオブジェクトの値も定数で書く。
  DONE_CHAIN_STAGE_STATE,
  FINISHED_CHAIN_STATE,
  NOT_NEEDED_CHAIN_STAGE_STATE,
  NOT_STARTED_CHAIN_STAGE_STATE,
  PENDING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STAGE_STATE,
  RUNNING_CHAIN_STATE,
  STOPPED_CHAIN_STAGE_STATE,
  STOPPED_CHAIN_STATE,
  type CheckedScreenPageFact,
  type ChainDiscoveryResume,
  NO_CHAIN_WRITE_RESUME,
  type ChainStopReason,
  type ChainWriteResume,
  type ChainWriteTarget,
} from '../stage-chain-policy.js';
import { readListPagePathForWriteOf } from '../write-job-start.js';
import type { ChainRun, JobEnding } from './job-state.js';
import { readCheckLaunchesOf } from './read-check-launch.js';
import { workerAwaitsRelogin, type ReloginJob } from './relogin.js';

/** RS1: 止まった連なりを続けるときの値（`chainStartPointOf` の `CONTINUE`）。 */
export interface ChainContinuation {
  readonly chainId: string;
  /** 始める段の位置。 */
  readonly stageIndex: number;
  /** それより前の段の最後のジョブ。 */
  readonly doneStageJobIds: readonly string[];
  /** 点検の段を飛ばすときの、その Run のディレクトリ（点検から続けるときは null）。 */
  readonly auditRunDirectory: string | null;
  /** RS2: 止まった操作さがしの段を続けるときの、その Run と前のジョブ（ほかは null）。 */
  readonly discoveryResume: ChainDiscoveryResume | null;
  /** RS3: READ の確かめの段から続けるときに飛ばす（同じ連なりで確かめ終えた）定義（ほかは空）。 */
  readonly skippedReadCheckIds: readonly string[];
  /** RS4: 同じ連なりの書き込みの記録（書き込みの段で送らないシナリオと、照合まで済んだ登録）。 */
  readonly writeResume: ChainWriteResume;
}

/** RS4（D8）: 書き込みの段から続けるか（読み取りの段の全部が済んだ続き。最後の読み取りの段は、ログインのためだけに始める）。 */
export const resumesAtWriteStage = (continuation: ChainContinuation | null, stages: WorkerChainStageSequence | null): boolean =>
  continuation !== null && stages !== null && continuation.stageIndex >= stages.length;

/** 連鎖を始めた時の値（ジョブの管理の開始が、ターゲット設定を読み直した後に決める）。 */
export interface ChainRunStart {
  /** この起動で最初に始める段のジョブの ID（新しい連鎖なら連鎖の ID）。 */
  readonly jobId: string;
  /** RS1: 止まった連なりの続き（新しい連鎖なら null）。 */
  readonly continuation: ChainContinuation | null;
  readonly profileId: string;
  readonly profileRevision: number;
  readonly stages: WorkerChainStageSequence;
  readonly startUrl: string | null;
  readonly crawlLimited: boolean;
  readonly writeTargets: readonly ChainWriteTarget[];
  readonly checkedApprovals: CheckedApprovals;
  readonly checkedScreenPages: readonly CandidateLocation[] | null;
}

/** FM2d: まとめて実行の親の側の状態（メモリの中だけ）。最初の段は今始めるジョブ。 */
export const chainRunOf = ({
  jobId, continuation, profileId, profileRevision, stages, startUrl, crawlLimited, writeTargets, checkedApprovals, checkedScreenPages,
}: ChainRunStart): ChainRun => ({
  chainId: continuation?.chainId ?? jobId,
  launchJobId: jobId,
  loginOnlyJobId: resumesAtWriteStage(continuation, stages) ? jobId : null,
  finishedAuditRunDirectory: continuation?.auditRunDirectory ?? null,
  discoveryResume: continuation?.discoveryResume ?? null,
  profileId,
  profileRevision,
  stages,
  startUrl,
  crawlLimited,
  // RS1: 続けた連なりの前の段は、前の起動で済んだ段（そのジョブ）。
  stageStates: stages.map((_kind, index) => {
    const startIndex = continuation?.stageIndex ?? 0;
    if (index < startIndex) {
      return { state: DONE_CHAIN_STAGE_STATE, jobId: continuation?.doneStageJobIds[index] ?? null };
    }
    return index === startIndex ? { state: RUNNING_CHAIN_STAGE_STATE, jobId } : { state: PENDING_CHAIN_STAGE_STATE, jobId: null };
  }),
  state: RUNNING_CHAIN_STATE,
  stopReason: null,
  stopRequested: false,
  writeTargets,
  writeResume: continuation?.writeResume ?? NO_CHAIN_WRITE_RESUME,
  writeUnknownScenarioIds: [],
  checkedApprovals,
  checkedScreenPages,
  updatesPrepared: false,
  writeNotTried: false,
  currentWriteStep: null,
  lastWrite: null,
  writeStageJobIds: [],
  relogins: { AUDIT: 0, DISCOVERY_AND_LATER: 0 },
  reloginWaitAbort: null,
});

/** 連鎖のプロファイルが、有効で、連鎖の改訂のままなら、今のプロファイル（ほかは `null`）。 */
export const chainProfileOf = (database: ControlDatabase, chain: Pick<ChainRun, 'profileId' | 'profileRevision'>): StoredProfile | null => {
  const current = getProfile(database, chain.profileId);
  return current === null || current.status !== ACTIVE_PROFILE_STATUS || current.profile.revision !== chain.profileRevision ? null : current;
};

/**
 * FM2d: 連鎖を終える（止める理由があれば `STOPPED`、なければ `FINISHED`）。行っている段は `DONE`、まだ始めていない段は `pending` の状態にする（止めたなら
 * `NOT_STARTED`、READ を行わなかったなら `NOT_NEEDED`）。終えた連鎖は変えない。
 */
export const closeChain = (
  chain: ChainRun,
  stopReason: ChainStopReason | null,
  pending: typeof NOT_STARTED_CHAIN_STAGE_STATE | typeof NOT_NEEDED_CHAIN_STAGE_STATE,
): void => {
  if (chain.state !== RUNNING_CHAIN_STATE) {
    return;
  }
  chain.state = stopReason === null ? FINISHED_CHAIN_STATE : STOPPED_CHAIN_STATE;
  chain.stopReason = stopReason;
  for (const stage of chain.stageStates) {
    if (stage.state === RUNNING_CHAIN_STAGE_STATE) {
      // FM2R の I-5: 連鎖が止まった段には印を付ける。
      stage.state = stopReason === null ? DONE_CHAIN_STAGE_STATE : STOPPED_CHAIN_STAGE_STATE;
    } else if (stage.state === PENDING_CHAIN_STAGE_STATE) {
      stage.state = pending;
    }
  }
};

/** ワーカーが終わったときの連鎖の終わり方を決める段のジョブの値。 */
export interface ChainExitJob {
  readonly chainStageIndex: number;
  readonly ending: JobEnding | null;
  readonly stopRequested: boolean;
  readonly sessionLost: boolean;
}

/**
 * FM2d: ワーカーが終わったときの連鎖の終わり方。止める要求なら利用者の停止、`FINISHED` を受けていなければ段の失敗（FM2R の I-5: 最後の段でも同じ）。途中の段
 * なら段の失敗（次の段へ進まずに終わった）。最後の段を `FINISHED` で終えたら、途中の段と同じ進むかの判定（`chainAdvanceDecisionOf`）で決め、止める理由が
 * あればその理由で止まった（FM2R 確かめ直しの R-1: Run の状態・理由のコード・結果を読めたか・セッションの切れを見る）、なければ最後まで行った。最後の段の後に
 * 始める段はないので、改訂の変化は見ない（段のジョブの行は、始めた時の改訂で記録する）。SWAP-2 束 C2a: 引き継ぎで止めて続けなかった点検の段も、同じ判定
 * （`RUN_INTERRUPTED` の停止）で止まる。
 */
export const closeChainAtExit = (job: ChainExitJob, chain: ChainRun, failedReason: AuditJobFailureReason | null): void => {
  const lastStage = job.chainStageIndex >= chain.stages.length - 1;
  const ending = job.ending;
  if (job.stopRequested || chain.stopRequested) {
    closeChain(chain, 'USER_STOPPED', NOT_STARTED_CHAIN_STAGE_STATE);
  } else if (ending?.kind !== 'FINISHED' || (!lastStage && !ending.handedOver)) {
    closeChain(chain, 'STAGE_FAILED', NOT_STARTED_CHAIN_STAGE_STATE);
  } else {
    const decision = chainAdvanceDecisionOf({
      stopRequested: false,
      outcomeRan: ending.outcome.kind === 'RAN',
      stageResultValid: failedReason === null,
      stageRunStatus: ending.outcome.runStatus,
      incompleteReasonCodes: ending.incompleteReasonCodes,
      sessionLost: job.sessionLost,
      profileRevisionUnchanged: true,
    });
    closeChain(chain, decision.kind === 'STOP' ? decision.reason : null, NOT_STARTED_CHAIN_STAGE_STATE);
  }
};

/** OP-2: 段の `FINISHED` の後に、ワーカーが親の `NEXT_STAGE`・`CHAIN_END` を待つか（途中の読み取りの段か、書き込みの段の印のある連鎖の後の段）。 */
export const chainAwaitsParent = (
  job: Pick<ReloginJob, 'sessionLost' | 'authentication' | 'jobKind'> & { readonly chainStageIndex: number },
  chain: Pick<ChainRun, 'stages' | 'writeTargets'>,
): boolean =>
  // DEF-200: 自動ログインの連鎖で、ログインし直す段の種類の段がセッションの切れで終えたら、最後の段でもワーカーは親の指定を待つ（ワーカーの待ち方と同じ条件）。
  job.chainStageIndex < chain.stages.length - 1 || chain.writeTargets.length > 0 || workerAwaitsRelogin(job);

/** Q19b（D-02）: 一覧でチェックした行が持つ承認を求める事実（最新の操作さがしの文書・承認の判定の事実は、呼ぶ側が読んで渡す）。 */
export interface CheckedApprovalsFacts {
  readonly latest: DiscoveryDocument | null;
  readonly external: ApprovalExternalFacts | null;
  readonly now: Date;
  readonly clock: AutoDraftClock;
}

/**
 * Q19b（D-02）: 書き込みのモードのプロファイルで、一覧でチェックした行が持つ承認（判定は画面の一覧と同じ 1 か所 `checkedApprovalsOf`）。一覧を出さないサイト・
 * 最新の操作さがしの文書か承認の判定の事実を読めないときは、どの行もチェックした行にならないので、何もない（fail-closed）。
 */
export const checkedApprovalsFor = (database: ControlDatabase, stored: StoredProfile, { latest, external, now, clock }: CheckedApprovalsFacts): CheckedApprovals => {
  const screens = stored.profile.mode === WRITE_AUDIT_MODE ? writeScreenBasesOf({ database, stored, latest, clock }) : null;
  return screens === null || external === null
    ? NO_CHECKED_APPROVALS
    : checkedApprovalsOf(writeScreenRowsOf({ database, profileId: stored.profile.profileId, screens, external, now }));
};

/** 書き込みのモードで、承認した手順があるか（なければ、一覧を求めなくても書き込みの段の対象はない）。 */
export const hasApprovedScenario = (database: ControlDatabase, profileId: string, mode: SiteProfile['mode']): boolean =>
  mode === WRITE_AUDIT_MODE && listScenarios(database, profileId).some(({ state }) => state === 'APPROVED');

/**
 * OP-2: 書き込みの段の対象（チェックした画面）。書き込みのモードのプロファイルの、承認した登録のシナリオと、その台帳に結ぶ承認した更新のシナリオ（決まりは
 * `chainWriteTargetsOf`）。Q19b（D-02）: 承認は、一覧でチェックした行が持つもの（`checked`）だけを見る。ほかのモードは空。
 */
export const chainWriteTargets = (
  database: ControlDatabase,
  profileId: string,
  mode: SiteProfile['mode'],
  checked: CheckedApprovals,
): readonly ChainWriteTarget[] => {
  if (mode !== WRITE_AUDIT_MODE) {
    return [];
  }
  const checkedIds = (kind: string): ReadonlySet<string> => (kind === UPDATE_SCENARIO_KIND ? checked.updateScenarioIds : checked.createScenarioIds);
  return chainWriteTargetsOf(listScenarios(database, profileId).map((scenario) => ({
    scenarioId: scenario.scenarioId,
    kind: scenario.current.kind,
    approved: scenario.state === 'APPROVED' && checkedIds(scenario.current.kind).has(scenario.scenarioId),
    ledgerScenarioId: updateLedgerScenarioIdOf(scenario.current),
  })));
};

/** WSO: 点検の段が読む画面を決める、ターゲット設定の値（開始の直前に読み直したもの）。 */
export interface CheckedScreenSite {
  readonly outputDirectory: string;
  readonly startUrl: string;
  readonly allowedOrigins: readonly string[];
}

/**
 * WSO: 「チェックした画面だけ」の点検で、点検の段が読む画面（読む画面の決め方は `checkedScreenPagesOf`）。チェックした画面ごとに、登録の画面と、登録と更新の
 * 照合の READ の画面（書き込みの段と同じ決め方 `readCheckLaunchesOf`）、一覧の行の更新の一覧の画面を、関係する画面にする。読めないシナリオは飛ばす。
 */
export async function checkedScreenPages(
  database: ControlDatabase,
  profileId: string,
  targets: readonly ChainWriteTarget[],
  { outputDirectory, startUrl, allowedOrigins }: CheckedScreenSite,
): Promise<readonly CandidateLocation[]> {
  const readChecks = listReadChecks(database, profileId);
  // REV-WSO の M-3: 関係する画面は、その画面自身の Origin で読む（シナリオの根拠の画面の Origin、READ の定義の対象の画面の Origin）。
  const relatedPagesOf = async (scenario: ReturnType<typeof readScenario>): Promise<readonly (CandidateLocation | null)[]> => {
    if (scenario === null) {
      return [];
    }
    const { origin } = scenario.evidence.page;
    const at = (path: string | null): CandidateLocation | null => (path === null ? null : { origin, path });
    const readCheckId = scenario.current.verification.readVerification?.readCheckId;
    const readCheck = readChecks.find((check) => check.readCheckId === readCheckId);
    const [launch] = readCheck === undefined ? [] : await readCheckLaunchesOf(database, profileId, [readCheck], outputDirectory, startUrl);
    return [
      launch?.targetPage ?? null,
      at(readListPagePathForWriteOf(scenario.current, scenario.evidence)),
      at(scenario.current.update?.listRow?.listPagePath ?? null),
      scenario.current.kind === UPDATE_SCENARIO_KIND ? scenario.evidence.page : null,
    ];
  };
  const facts: CheckedScreenPageFact[] = [];
  for (const target of targets) {
    const create = readScenario(database, target.createScenarioId);
    if (create === null) {
      continue;
    }
    const update = target.updateScenarioId === null ? null : readScenario(database, target.updateScenarioId);
    facts.push({ page: create.evidence.page, relatedPages: [...await relatedPagesOf(create), ...await relatedPagesOf(update)] });
  }
  // 許可 Origin の外の画面は読まない（ワーカーも許可 Origin の外は読まないが、渡す前に外す）。
  return checkedScreenPagesOf(facts, allowedOrigins);
}
