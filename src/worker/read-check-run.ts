/**
 * READ の確かめのジョブ（`READ_CHECK`）の流れ（Task 27 の設計書 3 章、4.5、4.8 と、変更履歴の「T27a の報告」の (6)、「Blocker: T27c」の行。
 * T27e）。ワーカーの流れ（`audit-worker-session.ts`）が、ログインの段の後に、認証の指定（`RunAuthentication`）と `START` の定義の一覧を付けて
 * 呼ぶ。今の監査の流れには手を入れない。サイトへの要求は GET（Guard の付いた Passive の Context の読み込み）だけ。
 *
 * 1. Run の始めと終わり（発見のジョブと同じ部品 `startWorkerRun`・`endWorkerRun`。出力先のロック）。
 * 2. Run の前の確認（`runPreflight`。認証の指定を付けた factory）。失敗したら、どの定義も確かめずに `PREFLIGHT_FAILED`。
 * 3. 定義を、対象の候補の画面ごとにまとめ（`START` の順に、最初に出た画面の順）、画面ごとに:
 *    a. 対象の画面の URL を、事前の判定（`isReadUrlAllowed`）に通す（止まれば、その画面の定義はすべて `READ_BLOCKED_BY_POLICY`）。
 *    b. 新しい Context で画面を読み込み（間隔を守る。`visitGuardedPage`）、発見の入口で候補を読む（`readCandidatePage`。凍結をかける）。
 *    c. 定義ごとに、候補の今の形を確かめる（`confirmReadTargetOnPage`。識別の digest が同じ候補が 1 つあり、今の分類が `READ`）。
 *    d. URL を組み立てる（`buildReadCheckUrl`。候補の送信先と、定義の送る値だけ。秘密に見える名前を確かめ直し、送る値の名前と値が発見の分類の
 *       危険な語に当たれば読まずに `READ_BLOCKED_BY_POLICY`・`PARAMETER_DANGEROUS_WORD`。T27R-fix-1。DEF-088）。送る値の名前が、今の候補の
 *       送れる欄（純粋な契約の `unsendableReadCheckParameterNames`。保存の確かめと同じ判定）であることを確かめ直す（保存の後に欄が見えない・
 *       readonly・disabled に変わったら、読まずに `READ_BLOCKED_BY_POLICY`・`PARAMETER_NOT_SENDABLE`。fail-closed。CCX-10）。
 *    e. 事前の判定（`isReadUrlAllowed`。止まれば読まずに `READ_BLOCKED_BY_POLICY`）。
 *    f. 凍結した Context では読み込めないので、別の新しい Context で、間隔を守って READ の URL を読み込む（GET）。HTTP の状態を記録する。4xx・5xx は
 *       照らさずに `UNDETERMINED`。落ち着いた後に、構造を 1 回の evaluate で読み（`readSettledPageStructure`）、期待と照らす。
 * 4. 止まり方（発見のジョブと同じ）: 止める要求（今の定義を終えてから）、実行の時間の上限（`crawl.maxRuntimeMs`）、セッションの切れ（Task 25 の
 *    判定。止まった画面の URL を伏せ字を通して知らせる。再開しない）、Safety Ledger の不変条件の違反。止まった後の定義は `NOT_EXECUTED`。DEF-144: 違反で
 *    止まったら、違反の中身（`src/safety/job-safety-violation.ts`）を成果物の `safetyViolation` と件数の要約（IPC）に残す。
 * 5. 成果物: Run のディレクトリの `read-evidence.json` を、ArtifactWriter（URL の秘密を伏せる書き手）の `writeReadEvidence` で書く。表の全体は
 *    写さない（件数と照らした項目だけ）。結果は、Run の ID、Run のディレクトリ、Run Status、件数の要約（IPC に結果を載せない）。
 * 事前の判定（`isReadUrlAllowed`）: 読み込みの事前の判定の共通の部品（`isRunNavigationBlocked`。巡回の候補の除外 `isExcludedCrawlCandidate` と
 * 同じ部品。CCX-10）を、どの BLOCK でも止める範囲（`ANY_BLOCK`）で呼ぶ。要求の判定の owner（`classifyPassiveRequest`）に、main frame の
 * ナビゲーションの GET として、設定の許可 Origin と認証の設定の監査の段の除外（読まないパス、読む範囲、既定の危険な語）を渡し、BLOCK なら
 * 止め、セッションの切れの path（ログインの画面）も止める。加えて、プロファイルの許可 Origin の外も止める（fail-closed）。
 * 秘密（Cookie、localStorage）は、メモリの認証の指定のまま factory に渡し、ここで読まない・書かない。
 * T37a（Task 37 の設計書 3.1）: 認証の指定に監査の段の口があれば（`jobContextFactoryOptions`。登録した読み取りの手続きの呼び出しを通す `REGISTERED`）:
 * - 承認したサービスの Origin への要求は数えるだけ（LZ-3c: 上限に届いて残りの定義を確かめずに終える分岐は、L11 から届かないので捨てた）。
 * - 読み込みの後に、ログインの状態の鍵がなくなっていれば、セッションの切れと同じ終わり方にする（詳しい理由 `endReasonDetail` は `session-key`）。
 * - 対象の画面の Context で上限で断った要求か 401 があれば、その画面は読み切れていない（候補が見つからなくても、消えたと言わず `UNDETERMINED`）。
 * - 成果物に監査の段の数（`authentication`）を書き、件数の要約にも同じ値を載せる。
 * T37d（Task 37 の設計書 3.5）:
 * - 画面の path の定義（`targetPagePath`）は、1 つずつ、設定の開始の URL の Origin とその path の画面を、新しい Context で 1 回だけ読み込み、落ち着きを
 *   待って構造を読み、期待と照らす（`executePageReadCheck`。候補の digest の照合はしない。登録した読み取りの手続きの呼び出しは、監査の段の口の
 *   `REGISTERED` で通す）。
 * - 候補の READ と画面の READ の両方で、読んで照らした定義の読み込みの間に、上限で断ったサービスの Origin への要求か 401、登録した読み取りの手続きの
 *   呼び出しを回数の上限か送り方で止めた、承認したサービスの Origin への読み取りでない要求を止めた、のどれかがあれば、照らした結果に関係なく
 *   `UNDETERMINED`（`SERVICE_READ_REFUSED`・`AUDIT_STAGE_REQUEST_BLOCKED`。`readAndEvaluate`）。許可 Origin への計測の送信は数えない。鍵の消失は
 *   今どおりセッションの切れ（`SESSION_LOST`）。
 * - 書き込みの照合の READ（`verifyReadCheck`）は、画面の path の定義を読まずに止める（`REQUEST_POLICY`）。
 * T40b-2（Task 40 の設計書 3.3、7 章の「T40b-2 の設計（照合の READ の確かめ直し）」）: API の登録の書き込みの照合の READ は、`{id}` の型の画面の path の
 * 定義だけを、取れた登録の ID を入れた具体的な URL で読む（`verifyRecordPageReadCheck`。form の書き込みの `verifyReadCheck` は今のまま画面の path の定義を
 * 拒む）。読む URL の決め方（`recordPageReadTargetOf`）: 使える ID（`isUsableRecordId`）だけを `{id}` に入れ、設定の開始の URL の Origin と組み立てた path で
 * URL を作り、親が入れた対象の画面（Origin と型の path）と合うかを確かめる（合わなければ `URL_NOT_BUILT`）。組み立てた path に、保存の時と同じ画面の path の
 * 確かめ（唯一の owner `readCheckPagePathRejectionsOf`）と事前の判定 `isReadUrlAllowed` をかけ、どれかに当たれば読まずに `REQUEST_POLICY`。通れば画面の
 * path の READ と同じ手順（`readAndEvaluate`）で 1 回だけ読む。
 * DEF-136（設計書 `2026-10-18-beaksight-job-site-unavailability-design.md`）: READ の確かめのジョブ（`check`）は、対象の画面の候補の読み込みと READ の
 * URL の読み込みごとに、読み取りの監査と同じ不調の判定（`job-site-availability.ts` の `pageLoadVerdictOf`）をかける。不調なら、その結果を捨て、読み取りの
 * 監査の最初の待ちだけ待って同じ読み込みを 1 回だけ確かめ直す（`createJobSiteRecheck`。待つ間は知らせ `NOTICE`、止める印で確かめ直さずに止める）。まだ
 * 不調なら止める（終わり方 `SITE_UNAVAILABLE`。その定義と残りの定義は `NOT_EXECUTED`）。通ったら続け、読み込みの間隔を 2 倍にする。不調の判定は
 * `siteUnavailable` の印で渡し、証拠は今までどおり（4xx・5xx は `UNDETERMINED`）。書き込みの照合の READ（`verifyReadCheck`・`verifyRecordPageReadCheck`）は
 * 確かめ直さない（今のまま）。
 * DEF-141（設計書 `2026-10-20-beaksight-service-request-pacing-design.md`）: 監査の段の口があれば、承認したサービスの Origin への要求の 1 分あたりの上限で、
 * 次の読み込みの前に待つ（`serviceRequestPacedNavigationPacer`。Run Coordinator・発見と共用する部品。待つたびに知らせ `NOTICE` を出す）。待った回数と時間は
 * 成果物の `authentication` に残る。1 回の Run あたりの上限は今どおり止める。
 * PERF-07 の R2（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: `check` の輪は、取り出し（`claimWork`。同期）・実行（`runGroupWork`・
 * `runScriptWork`。作業の中だけで直列にするもの）・確定（`commitWork`。単一の owner が論理の順に書く）に分け、`schedulePageWorks` に載せる。並列度は依存の注入
 * `readCheckParallelism`（既定 1。P=1 は今の輪と同じ順）。R3a: 適格は `readCheckParallelismOf`（認証付き・時間の上限ありは 1）。P≥2 の作業はレーンに結んだ pacer
 * （`trackingPacer`・`createScreenNavigationPacers`）と作業の帰属（`laneAttribution` → `WorkContextFactory`）で読み、見せたまま待たない。P=1 は帰属を渡さない（今のまま）。
 * DEF-340（設計書 `2026-11-30-beaksight-def-338-interval-between-pages-design.md` 5 章）: 間隔は、レーンが別の画面へ移るときだけ、そのレーンの前の読み込みから空ける
 * （候補の画面とその READ の URL・同じ画面の検索の組は待たない）。不調・減速の後は Run 全体。
 * R3b: 止めは `PageWorkHalt`（PERF-06 D6 と同じ形。P≥2 では作業の中で確かめ直さず、きっかけの作業だけをほかと重ねずに 1 回。止めで途中まで進んだ作業は、決まった
 * 結果を確定し、続きの位置から取り直す）。違反の中身は作業ごとに集め、確定の口が論理の順に知らせる（止める理由は違反が先）。
 */
import { resolve } from 'node:path';
import type { Page } from 'playwright';
import type { BrowserContextFactory } from '../browser/context-factory.js';
import { EXIT_CODES } from '../core/exit-codes.js';
import type { AuditConfig } from '../config/types.js';
import { isUsableRecordId } from '../control/actions/action-outcome.js';
import { readCheckPagePathRejectionsOf, type ReadCheckPageContext } from '../control/read-check-page-path.js';
import type { WorkerStartReadCheck, WorkerStartSearchCheck } from '../control/worker-protocol.js';
import { createLoadMeter } from '../crawl/load-meter.js';
import { ROW_COUNT_AT_LEAST_EXPECTATION_KIND } from '../core/read-check-expectation-kinds.js';
import { auditSendPolicyOf } from '../core/audit-send-policy.js';
import type { JobSafetyViolation, RunId, RunProgressReport, RunStatus, SessionLostDetail } from '../core/contracts.js';
import type { SessionLossEvidence } from '../core/evidence-types.js';
import { wait } from '../core/deadline.js';
import { isHttpErrorOrNonStandardStatus } from '../core/http-status.js';
import { runSearchTrigger, type SearchTriggerOutcome } from '../interaction/submission-probe.js';
import { searchReadRecordOf, searchReadsNeedRecheck } from '../discovery/search-read-contracts.js';
import { searchCheckTextOf } from '../discovery/submission-probe-contracts.js';
import { observationWindowsOrProduction, type ObservationWindows } from '../core/observation-windows.js';
import { formatCompactUtcTimestamp } from '../core/utc-timestamp.js';
import { createNavigationPacer, createScreenNavigationPacers, noteSiteUnavailable, type NavigationPacer } from '../crawl/navigation-pacer.js';
import { WorkContextFactory } from '../browser/work-context-factory.js';
import type { CandidateLocation } from '../discovery/candidate-contracts.js';
import { pageLoadIncompleteReasonsOf, readInFullAfterIncompleteReasons, readInFullAfterServiceRefusal } from '../discovery/discovery-result.js';
import {
  isReadCheckPageTemplatePath,
  readCheckPagePathOfTemplate,
  readCheckPageTemplateUrlOf,
  readCheckPageUrlOf,
  unsendableReadCheckParameterNames,
} from '../discovery/read-check-contracts.js';
import {
  READ_CHECK_DETAIL_RESULTS,
  READ_EVIDENCE_ARTIFACT_SCHEMA_VERSION,
  SEARCH_CHECK_DETAIL_RESULTS,
  buildReadCheckUrl,
  confirmReadTargetOnPage,
  evaluateReadExpectations,
  readCheckAuditStageDetailOf,
  readCheckEvidenceTargetOf,
  readCheckResultOf,
  readEvidenceRunStatusOf,
  readEvidenceSummaryOf,
  readStructureSummaryOf,
  withReadCheckAuditStageDetail,
  formSearchCheckEvidenceOf,
  searchCheckEvidenceBaseOf,
  searchCheckVerdictOf,
  type SearchCheckEvidence,
  type SearchCheckObservation,
  type ReadCandidateConfirmation,
  type ReadCheckDetail,
  type ReadCheckEndReason,
  type ReadCheckEvidence,
  type ReadCheckExecutedEvidence,
  type ReadEvidenceDocument,
  type ReadEvidenceSummary,
} from '../discovery/read-check-evaluation.js';
import { readCandidatePage, type ReadCandidatePage } from '../browser/discovery/discover-page.js';
import {
  findListRowsContainingValue,
  readSettledPageStructure,
  type ListRowReference,
  type ReadStructureOutcome,
} from '../browser/discovery/read-executor.js';
import { TEXT_CONTAINS_EXPECTATION_KIND } from '../core/read-check-expectation-kinds.js';
import type { ReadCheckExpectation } from '../discovery/read-check-contracts.js';
import type { DiscoverySettlePolicy } from '../browser/discovery/settle.js';
import {
  isAuditStageReadObstructed,
  intervalTrackingNavigationPacer,
  jobContextFactoryOptions,
  readCheckParallelismOf,
  recordRunStageCarry,
  runAuthenticationSummaryOf,
  serviceRequestPacedNavigationPacer,
  type JobAuditStage,
  type LaneSeriesStates,
  type RunStageCarry,
} from '../orchestration/audit-stage-run.js';
import { DiscoveryLaneSeries } from './discovery-lane-series.js';
import { FIRST_LANE_AUTH_SERIES, LANE_LOGIN_AUTH_SERIES } from './chain-stage.js';
import { auditSendOptionsOf } from '../browser/audit-send-options.js';
import { createPageId } from '../core/ids.js';
import { PageWorkHalt } from '../orchestration/page-work-halt.js';
import {
  laneSchedulerOptionsOf,
  schedulePageWorks,
  type PageWorkClaim,
  type PageWorkCommitOutcome,
  type PageWorkRunOutcome,
  type ScheduledPageWork,
} from '../orchestration/page-work-scheduler.js';
import { runLaneLimitOf, type RunLaneGovernorFactory } from '../core/run-lane-governor.js';
import { DEBUG_TIMING_OFF } from '../core/debug-timing.js';
import { isRunNavigationBlocked, type RunAuthentication } from '../orchestration/authenticated-run.js';
import type { BrowserLauncher, BrowserLease } from '../orchestration/preflight.js';
import { ArtifactWriter } from '../report/artifact-writer.js';
import { isPageLoadLimitReached } from '../safety/passive-request-guard.js';
import { redactUrlSecrets } from '../safety/redact.js';
import { hasAllowedOrigin } from '../safety/request-policy.js';
import { SafetyLedger } from '../safety/safety-ledger.js';
import {
  JOB_SITE_UNAVAILABLE_RECHECK_DELAY_MS,
  createJobSiteRecheck,
  pageLoadVerdictOf,
  type JobRunNotice,
  type JobSiteVisit,
} from './job-site-availability.js';
import { authSeriesOperationsOf, playwrightStagePortsOf, stageLaneLimitOperationOf, type StageAuthSeries, type StageLaneLimit, type StagePorts, type StageSession } from './stage-ports.js';
import { endWorkerRun, startWorkerRun, visitGuardedPage, type GuardedPageVisit, type GuardedPageVisitOptions } from './worker-run-session.js';

/**
 * TS-c: READ の流れの読み込みの指定（`GuardedPageVisitOptions` に、読む前の落ち着きの待ちの指定を足す。省略は本番の `DISCOVERY_SETTLE_POLICY`）。L4: 読み取りの
 * 進みの見張りの反応なしの長さ（テストだけが渡す。省略は `PROGRESS_WATCH_QUIET_LIMIT_MS`）。
 */
export type ReadCheckPageVisitOptions = GuardedPageVisitOptions & {
  readonly settlePolicy?: DiscoverySettlePolicy | undefined;
  readonly progressQuietLimitMs?: number | undefined;
  /** RCA-7: スクリプトの組の押下の後の最短の観察（ms。観察の窓の一式から決める。書き込みのジョブの照合の READ は渡さない）。 */
  readonly submissionProbeQuietWaitMs?: number | undefined;
  /**
   * PERF-07 の R3a: この読み込みの作業のレーンと認証の系列（READ の段の P≥2 の作業だけが渡す）。あれば、読み込みの Context をその帰属の `WorkContextFactory` で開き、
   * 監査の段の数・401・鍵の消失をその作業の数で読む（並べた別の作業の数が混ざらない。`workAttributedVisitOptionsOf`）。省略すると今どおり Run の数。
   */
  readonly laneAttribution?: { readonly lane: number; readonly authSeries: number } | undefined;
};

/** PERF-07 の R3a: 読み込みの指定に、作業の帰属があれば、その帰属の `WorkContextFactory` を付ける（読み込みごとに作る。操作のさがしの `visitPage` と同じ形）。 */
const workAttributedVisitOptionsOf = (factory: BrowserContextFactory, options: ReadCheckPageVisitOptions): ReadCheckPageVisitOptions => {
  const { laneAttribution } = options;
  return laneAttribution === undefined ? options : { ...options, work: new WorkContextFactory(factory, laneAttribution.lane, laneAttribution.authSeries) };
};

/** 日時の名前（誤りの文に使う）。 */
const READ_CHECK_TIME_SUBJECT = 'read check run time';

/** READ の確かめの流れの入力。秘密（認証の状態）はメモリの認証の指定の中だけ。 */
export interface ReadCheckRunRequest {
  /** ワーカーが読んだ設定（`WORKER_CONFIG_OVERRIDES` の headless）。 */
  readonly config: AuditConfig;
  /** ジョブの ID（成果物に書き、親が照らし合わせる）。 */
  readonly jobId: string;
  /** ログインの段の後の、認証つきの Run の指定。 */
  readonly authentication: RunAuthentication;
  /** `START` の定義の一覧（RCA-6: 空でもよい。L4: 件数の上限なし。秘密に見える名前なし）。 */
  readonly readChecks: readonly WorkerStartReadCheck[];
  /** RCA-7: 検索の確かめの組（`START`・`NEXT_STAGE`・`RELOGIN_STAGE` の `searchChecks`。省略は 0 件）。 */
  readonly searchChecks?: readonly WorkerStartSearchCheck[] | undefined;
  /**
   * REV-RCA の I-4: ログインし直す前のジョブで、ログインの画面へ戻された組の鍵（親が `RELOGIN_STAGE` で渡す。人の定義で戻されたときは省略）。その組を最初に確かめ、
   * その組でまた戻されたときだけ、2 回目の戻しとして誤りにする。
   */
  readonly bouncedSearchCheckKey?: string | undefined;
  /** RCA-7: 観察の窓の一式（スクリプトの組の押下の後の最短の観察に使う。ワーカーの流れは渡さない。テストが短くする。省略は本番の値）。 */
  readonly observationWindows?: ObservationWindows | undefined;
  readonly launchBrowser: BrowserLauncher;
  /** RB-5: ワーカーの Browser の lease（あれば `launchBrowser` を呼ばずに借りる。`runPreflight` の `browserLease`）。 */
  readonly browserLease?: BrowserLease | undefined;
  readonly clock: () => Date;
  readonly now: () => number;
  /** 止める印（今の定義を終えてから止まる）。 */
  readonly stopSignal: AbortSignal;
  /** 読み込みの間隔を守る部品（省略すると、設定の `crawl.minNavigationIntervalMs` で作る。テストが読み込みの開始の時刻を記録するために渡す）。 */
  readonly navigationPacer?: NavigationPacer | undefined;
  /**
   * DEF-136: サイトの不調の確かめ直しの前の待ち（ms。省略すると `JOB_SITE_UNAVAILABLE_RECHECK_DELAY_MS`）。ワーカーの流れは渡さない。テストが短くする。
   */
  readonly siteUnavailableRecheckDelayMs?: number | undefined;
  /**
   * DEF-141: 待つ関数（省略すると本番の待ち `wait`）。ワーカーの流れは渡さない。読み込みの間隔の部品を作るときと、承認したサービスの Origin への要求の
   * 1 分あたりの上限の待ちに使う。テストが `now` と組にして、待ちを短くする。
   */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /**
   * TS-c: 読む前の落ち着きの待ちの指定（候補の画面と READ の画面。省略すると `DISCOVERY_SETTLE_POLICY`）。ワーカーの流れは渡さない。テストが、落ち着かない
   * 画面の場面を短く確かめるために渡す。期限そのものは、落ち着きの待ちの単体テストと発見の probe の結合テストが確かめる。
   */
  readonly settlePolicy?: DiscoverySettlePolicy | undefined;
  /**
   * L4（L0 につなぐ）: 読み取りの進みの見張りの反応なしの長さ（ms。省略すると `PROGRESS_WATCH_QUIET_LIMIT_MS`）。ワーカーの流れは渡さない。テストが、固まる画面の場面を
   * 短く確かめるために渡す。
   */
  readonly progressQuietLimitMs?: number | undefined;
  /**
   * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の段の持ち越し（ワーカーだけが渡す。メモリの中だけ）。発見の流れと同じ使い方
   * （前の段の 1 分の窓から始め、Browser を閉じた後に最新の状態と窓を渡す）。省略すると今のまま。
   */
  readonly stageCarry?: RunStageCarry | undefined;
  /**
   * RB-11（再構築の設計書 2 章 1）: READ の確かめの段の口（Run の前の確認と、1 画面を Guard 付きで開いて読む操作）。省略すると本物
   * （`PLAYWRIGHT_READ_CHECK_PORTS`）。ワーカーの流れは渡さない。テストが偽の口を渡し、段の輪（まとめ方・止まり方・番号の埋め方）をブラウザなしで確かめる
   * （Gate `discovery-crawl-ports-entry` の段の口の表）。
   */
  readonly readCheckPorts?: ReadCheckPorts | undefined;
  /**
   * PERF-07 の R2（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章）: 作業（定義のまとまり・画面の path の定義・スクリプトの組）を並べる
   * 並列度（依存の注入。省略は 1。ワーカーの流れは渡さない。利用者の口は作らない）。テストが偽の段の口と組にして、並べたときの確定の順を確かめる。
   */
  readonly readCheckParallelism?: number | undefined;
  /**
   * PERF-09 G4（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章）: 並列度を自動で上げ下げする governor を作る口。あれば、上限を `runLaneLimitOf` に
   * し、その枠でスケジューラを動かす（減速は、この段で間隔を設定より上げたか）。省略は今と同じ固定。
   */
  readonly runLaneGovernor?: RunLaneGovernorFactory | undefined;
  /**
   * PERF-07 の R5（設計書 6 章）: 前の操作のさがしの段が判断 `P2` で 2 系列とも切れずに持ち越し、親が印（`NEXT_STAGE.laneSeries`）を付けたときだけの、系列 1・2 の
   * 状態（ワーカーだけが渡す。メモリの中だけ。成果物・IPC・ログに出さない）。あれば、系列 1・2 に入れ、レーン 0 を系列 1、レーン 1 を系列 2 にして並べる。省略は 1 系列。
   */
  readonly laneSeriesSeed?: LaneSeriesStates | undefined;
}

/**
 * RB-11（INV-REBUILD の plan 2 章の 12）: 開いた READ の確かめの段の口。どの操作も 1 画面を新しい Context で Guard 付きで開いて読み（`visitGuardedPage`）、例外を
 * 投げない。読み込みの間隔は、口を開くときに渡した pacer が守る。
 * - `readTargetCandidates`: 対象の画面の候補（凍結して 1 回）。
 * - `visitAndRead`: 候補の定義の READ（READ の URL を開いて構造を読み、期待と照らす）。`visitAndReadPage`: 画面の path の定義。
 *   `visitAndReadRecordPage`: 番号を埋めた画面の path の定義（書き込みの照合の READ。確かめ直しつき）。
 * REV-RCA の M-4: DEF-235 の一覧の画面のリンクの読み取り（`readListPageLinks`）は、段で型の定義を読まなくなったので消した。
 */
export interface ReadCheckSession extends StageSession {
  readonly readTargetCandidates: (pageUrl: string, options: ReadCheckPageVisitOptions) => Promise<GuardedPageVisit<TargetCandidates>>;
  readonly visitAndRead: (
    readCheck: WorkerStartReadCheck,
    confirmation: ReadCandidateConfirmation,
    options: ReadCheckPageVisitOptions,
    rowSelection?: ReadCheckRowSelection,
  ) => Promise<CheckedReadCheck<ReadCheckExecutedEvidence>>;
  readonly visitAndReadPage: (readCheck: WorkerStartReadCheck, options: ReadCheckPageVisitOptions) => Promise<CheckedReadCheck<ReadCheckExecutedEvidence>>;
  readonly visitAndReadRecordPage: (
    readCheck: WorkerStartReadCheck,
    recordId: string,
    options: ReadCheckPageVisitOptions,
    rowSelection?: ReadCheckRowSelection,
  ) => Promise<CheckedReadCheck<ReadCheckExecutedEvidence>>;
  /** RCA-7: スクリプトの組 1 つを動かす（`runScriptSearch`。省略した口ではスクリプトの組を動かせない）。 */
  readonly runScriptSearch?: (
    combo: Extract<WorkerStartSearchCheck, { readonly kind: 'SCRIPT' }>,
    options: ReadCheckPageVisitOptions,
  ) => Promise<GuardedPageVisit<ScriptSearchVisit>>;
}

/** RB-11: 照合の READ（`verifyReadCheck`）が使う、READ の確かめの段の口の操作（書き込みの段の口も同じ操作を持つ）。 */
export type ReadVerificationOperations = Pick<ReadCheckSession, 'readTargetCandidates' | 'visitAndRead'>;

/** RB-11: READ の確かめの段の口。 */
export type ReadCheckPorts = StagePorts<ReadCheckStageSession>;

/** PERF-07 の R5: READ の確かめの段の口（読み込みの操作と、持ち越した 2 系列の認証の系列の口。書き込みの段の口は系列の口を持たない）。 */
export interface ReadCheckStageSession extends ReadCheckSession, StageAuthSeries, StageLaneLimit {}

/** 観測の口（ワーカーの流れが IPC に写す）。 */
export interface ReadCheckRunObserver {
  /** Run のディレクトリとロックを作った（`RUN_STARTED`）。 */
  readonly onRunStarted: (event: { readonly runId: RunId; readonly runDirectory: string }) => void;
  /**
   * セッションの切れを見つけた（`AUTH_STATE` の `SESSION_LOST`。URL は伏せ字を通した値）。DEF-138: `sessionLoss` はその証拠（値を持たない。組み立てられ
   * なければ `null`）。
   */
  readonly onSessionLost: (url: string, sessionLoss: SessionLossEvidence | null) => void;
  /**
   * DEF-136: サイトの不調の確かめ直しを待つ・通って減速した（`NOTICE`。URL は伏せ字を通した値）。DEF-141: 承認したサービスの Origin への要求の 1 分あたりの
   * 上限で、次の読み込みの前に待つ（`SERVICE_REQUEST_PACING_WAIT`。数だけ）。
   */
  readonly onNotice?: ((notice: JobRunNotice) => void) | undefined;
  /**
   * DEF-143（設計書 `2026-10-20-beaksight-worker-heartbeat-heavy-steps-design.md` 4 章の判断）: 成果物（`read-evidence.json`）を組み立てて書く段に入る（確かめの
   * 後に 1 回。`RUN_FINALIZING`。監査の「Run の終わり」の段と同じ口）。
   */
  readonly onFinalizing?: (() => void) | undefined;
  /** RCA-7: 検索の確かめの進み具合（確かめた組 N / 全部の組 M。組があるときだけ。`PROGRESS`）。 */
  readonly onProgress?: ((report: RunProgressReport) => void) | undefined;
}

/** READ の確かめの流れの結果（Run のディレクトリは絶対パス）。 */
export type ReadCheckRunOutcome =
  | {
    readonly kind: 'RAN';
    readonly runId: RunId;
    readonly runDirectory: string;
    readonly runStatus: RunStatus;
    readonly exitCode: number;
    readonly summary: ReadEvidenceSummary;
    /** FM2d: 終わり方（成果物の `endReason`。ワーカーが理由のコードへ写す。IPC には写したコードだけを載せる）。 */
    readonly endReason: ReadCheckEndReason;
  }
  | { readonly kind: 'RUN_ACTIVE'; readonly exitCode: number }
  | {
    readonly kind: 'RUN_DIRECTORY_UNAVAILABLE';
    readonly runId: RunId;
    readonly runDirectory: string;
    readonly runStatus: RunStatus;
    readonly exitCode: number;
  };

/** 確かめた結果（`checks` は `START` の定義の ID から）。 */
interface CheckResult {
  readonly endReason: ReadCheckEndReason;
  readonly checks: ReadonlyMap<string, ReadCheckEvidence>;
  /** 終わり方の詳しい理由（T37a。鍵の消失によるセッションの切れのときだけ）。 */
  readonly endReasonDetail?: SessionLostDetail | null;
  /** DEF-138: セッションの切れで止まったときの証拠（なければ省略か `null`）。 */
  readonly sessionLoss?: SessionLossEvidence | null;
  /** REV-RCA の I-4: セッションが切れたときに動かしていたスクリプトの組の位置（`START` の順。スクリプトの組で切れたときだけ）。 */
  readonly sessionLostScriptIndex?: number;
}

/** RCA-7: スクリプトの組（`START` の順の位置つき）。 */
interface ScriptComboEntry {
  readonly index: number;
  readonly combo: Extract<WorkerStartSearchCheck, { readonly kind: 'SCRIPT' }>;
}

/**
 * PERF-07 の R2（設計書 5 章の並べる単位）: 1 つの作業。候補の定義のまとまり（候補の画面の読みと、その確認を使う READ の URL の読み込みを作業の中で直列）・画面の path の
 * 定義 1 つ（どちらも `groupByPage` のまとまり）・スクリプトの組 1 つ。REV-RCA の I-4: ログインし直しの後に先に流す組（`exclusive`）は、ほかと重ねない最初の作業。
 */
type ReadCheckWork =
  | { readonly kind: 'GROUP'; readonly group: PageGroup }
  | ({ readonly kind: 'SCRIPT'; readonly exclusive: boolean } & ScriptComboEntry);

/** DEF-340: 作業の画面（候補の画面・定義の画面・組の画面の URL）。分からなければ、その作業だけの印（ほかの作業と同じ画面とみなさない）。 */
const screenOfWork = (work: ReadCheckWork): unknown => {
  const page = work.kind === 'SCRIPT' ? work.combo.page : work.group.kind === 'PAGE' ? work.group.readCheck.targetPage : work.group.page;
  return page === null ? work : pageUrlOf(page);
};

/** PERF-07 の R2: 作業の中で決まった 1 件（確定の口が論理の順に書く）。 */
type ReadCheckWorkStep =
  /** 定義の結果（REV-RCA の M-1: `searchNotOpened` は、確かめ直しの後も検索だけ開けず、フォームの画面は開けた GET のフォームの組の内部の定義）。 */
  | { readonly kind: 'CHECK'; readonly readCheckId: string; readonly evidence: ReadCheckEvidence; readonly searchNotOpened: boolean }
  | { readonly kind: 'SCRIPT'; readonly index: number; readonly evidence: SearchCheckEvidence };

/** PERF-07 の R2: 作業が止まるべき事象で終わったときの終わり方（セッションの切れなら、その URL（伏せる前）と証拠。スクリプトの組で切れたら、その位置）。 */
interface ReadCheckWorkEnd {
  readonly endReason: Exclude<ReadCheckEndReason, 'COMPLETED'>;
  readonly sessionLost?: {
    readonly url: string;
    readonly detail: SessionLostDetail | null;
    readonly sessionLoss: SessionLossEvidence | null;
    readonly scriptIndex?: number;
    /**
     * PERF-07 の R5: 切れた読み込みの位置と、その切れで残した結果の数（0 か 1）。持ち越した 2 系列の片方が切れて生き残りの系列があれば、その結果を捨てて、この位置から
     * 生き残りの系列で読み直す。
     */
    readonly resume: ReadCheckResume;
    readonly lostSteps: number;
  };
}

/**
 * PERF-07 の R3b: 作業の続きの位置（止めで途中まで進んだ作業を、そこから取り直す）。`first` は、確かめ直しのきっかけの作業が見た不調の読み込み（確かめ直しの 1 回目に
 * 使う）。ほかと重ねない確かめ直しでない取り直しは `null`（その位置から読み込み直す）。
 */
type ReadCheckResume =
  | { readonly kind: 'PAGE'; readonly first: CheckedReadCheck<ReadCheckExecutedEvidence> | null }
  | { readonly kind: 'CANDIDATES'; readonly first: GuardedPageVisit<TargetCandidates> | null }
  | {
    readonly kind: 'READ';
    readonly index: number;
    readonly candidatePage: ReadCandidatePage | null;
    readonly first: CheckedReadCheck<ReadCheckExecutedEvidence> | null;
  }
  | { readonly kind: 'SCRIPT'; readonly first: GuardedPageVisit<ScriptSearchVisit> | null };

/** PERF-07 の R3b: スケジューラに渡す作業（作業と、止めの後の続きの位置。`recheck` は、ほかと重ねない確かめ直しか）。 */
interface ReadCheckWorkItem {
  readonly work: ReadCheckWork;
  readonly resume: ReadCheckResume | null;
  readonly recheck: boolean;
}

/** PERF-07 の R2: 1 つの作業の実行の結果（共有の状態には書かない。確定の口が `steps` を順に書き、`end` で止める）。 */
interface ReadCheckWorkResult {
  readonly steps: readonly ReadCheckWorkStep[];
  readonly end: ReadCheckWorkEnd | null;
  /**
   * PERF-07 の R3b: 止めで途中まで進んだ作業の続き（`halted` は、この作業が不調を見つけて止めたか。偽なら、止めた pacer に読み込みを断られた）。`end` と同時には
   * 持たない。
   */
  readonly stop: { readonly halted: boolean; readonly resume: ReadCheckResume } | null;
  /** PERF-07 の R3b: この作業の画面の Context の違反の中身（起きた順。確定の口が論理の順に Run へ知らせる）。 */
  readonly violations: readonly JobSafetyViolation[];
}

/** PERF-07 の R3b: 作業の中の 1 回の読み込みの結果（`HALTED` は不調を見つけて止めた、`REFUSED` は止めた pacer に断られた）。 */
type ReadCheckWorkVisit<T> =
  | JobSiteVisit<T>
  | { readonly kind: 'HALTED'; readonly value: T }
  | { readonly kind: 'REFUSED' };

/** PERF-07 の R2: 止まる理由のうち、それより後に確定を待っていた作業を確定せずに捨てるもの（利用者の停止と時間の上限は、実行中の作業を確定する）。 */
const haltingReadCheckEnd = (reason: ReadCheckEndReason): boolean =>
  reason === 'SAFETY_VIOLATION' || reason === 'AUTH_SESSION_LOST' || reason === 'SITE_UNAVAILABLE';

/** 止まるべき事象（セッションの切れと違反）つきの、1 つの定義の結果。T37a: セッションの切れの詳しい理由（鍵の消失なら `session-key`）も返す。 */
export interface CheckedReadCheck<Evidence extends ReadCheckEvidence> {
  readonly evidence: Evidence;
  readonly sessionLostUrl: string | null;
  readonly sessionLostDetail: SessionLostDetail | null;
  readonly violation: boolean;
  /** DEF-138: セッションの切れの証拠（セッションの切れのときだけ。組み立てられなければ `null`。省略は `null`）。 */
  readonly sessionLoss?: SessionLossEvidence | null;
  /**
   * DEF-136: READ の URL の読み込みが、サイトの不調（読み取りの監査と同じ判定）だったか（省略は偽）。証拠は今までどおり（4xx は `HTTP_ERROR_STATUS`、
   * 時間切れ・接続の失敗は `NAVIGATION_FAILED`）。READ の確かめのジョブだけが、これで確かめ直しと止めるかを決める（書き込みの照合の READ は今のまま）。
   */
  readonly siteUnavailable?: boolean;
  /**
   * LU-SFIX4（設計書 5.5 の 0）: 行の選び方（`ReadCheckRowSelection`）を渡して画面を読めたときの、選んだ行が「本文が含む」の期待の文字のどれかをもう含むか
   * （`ListRowPresence`。省略は分からない）。一覧の行の更新の送る前の READ（`preSubmitReadStop`）だけが使う。
   */
  readonly listRowPresence?: ListRowPresence;
}

/**
 * 定義のまとまり（`START` の順に、最初に出た順）。候補の定義は、対象の候補の画面ごと（`CANDIDATES`）。T37d: 画面の path の定義は、1 つずつ（`PAGE`。
 * 1 定義あたり読み込み 1 回）。
 */
type PageGroup =
  | { readonly kind: 'CANDIDATES'; readonly page: CandidateLocation | null; readonly readChecks: readonly WorkerStartReadCheck[] }
  | { readonly kind: 'PAGE'; readonly readCheck: WorkerStartReadCheck };

/** 対象の画面の URL（Origin と path）。 */
const pageUrlOf = (page: CandidateLocation): string => `${page.origin}${page.path}`;

/** 定義を、対象の画面ごとにまとめる（画面の分からない定義は、1 つずつ。T37d: 画面の path の定義も 1 つずつ）。 */
const groupByPage = (readChecks: readonly WorkerStartReadCheck[]): readonly PageGroup[] => {
  const groups: PageGroup[] = [];
  const byUrl = new Map<string, { kind: 'CANDIDATES'; page: CandidateLocation | null; readChecks: WorkerStartReadCheck[] }>();
  for (const readCheck of readChecks) {
    if (readCheck.definition.targetPagePath !== undefined) {
      groups.push({ kind: 'PAGE', readCheck });
      continue;
    }
    if (readCheck.targetPage === null) {
      groups.push({ kind: 'CANDIDATES', page: null, readChecks: [readCheck] });
      continue;
    }
    const url = pageUrlOf(readCheck.targetPage);
    const group = byUrl.get(url);
    if (group === undefined) {
      const created = { kind: 'CANDIDATES' as const, page: readCheck.targetPage, readChecks: [readCheck] };
      byUrl.set(url, created);
      groups.push(created);
    } else {
      group.readChecks.push(readCheck);
    }
  }
  return groups;
};

/**
 * 事前の判定（ファイルの先頭の説明）。読み込みの事前の判定の共通の部品を、どの BLOCK でも止める範囲で呼び、止まれば偽（要求の判定の BLOCK と、
 * セッションの切れの path）。プロファイルの許可 Origin の外も偽。
 */
export const isReadUrlAllowed = (url: string, config: AuditConfig, authentication: RunAuthentication): boolean =>
  !isRunNavigationBlocked(url, new Set(config.site.allowedOrigins), authentication, 'ANY_BLOCK')
  && hasAllowedOrigin(url, new Set(authentication.approvedTestOrigins));

/** 読まずに結果が決まった定義（詳しい理由から結果を決める）。 */
const decidedEvidence = (
  readCheck: WorkerStartReadCheck,
  detail: Exclude<ReadCheckDetail, 'EXPECTATIONS_EVALUATED'>,
  values: {
    readonly url?: string | null;
    readonly httpStatus?: number | null;
    readonly blockedRequests?: number;
  } = {},
): ReadCheckExecutedEvidence => {
  const result = READ_CHECK_DETAIL_RESULTS[detail];
  if (result === null) {
    throw new RangeError(`the READ check detail ${detail} has no result of its own`);
  }
  return Object.freeze({
    readCheckId: readCheck.readCheckId,
    readCheckRevision: readCheck.readCheckRevision,
    ...readCheckEvidenceTargetOf(readCheck.definition),
    state: 'EXECUTED',
    result,
    detail,
    url: values.url ?? null,
    httpStatus: values.httpStatus ?? null,
    blockedRequests: values.blockedRequests ?? 0,
    structure: null,
    expectations: Object.freeze([]),
  });
};

/** 確かめなかった定義。 */
const notExecutedEvidence = (readCheck: WorkerStartReadCheck, reason: Exclude<ReadCheckEndReason, 'COMPLETED'>): ReadCheckEvidence => Object.freeze({
  readCheckId: readCheck.readCheckId,
  readCheckRevision: readCheck.readCheckRevision,
  ...readCheckEvidenceTargetOf(readCheck.definition),
  state: 'NOT_EXECUTED',
  reason,
});

/** READ の URL の読み込みの、読み取りの結果（DEF-136: `siteUnavailable` はサイトの不調だったか。不調の画面は読まない）。 */
type ResultPageRead =
  | { readonly kind: 'NAVIGATION_FAILED'; readonly siteUnavailable: boolean }
  | { readonly kind: 'HTTP_ERROR'; readonly httpStatus: number; readonly siteUnavailable: boolean }
  | {
    readonly kind: 'READ';
    readonly httpStatus: number | null;
    readonly structure: ReadStructureOutcome;
    readonly siteUnavailable: false;
    /** LU-10: 行の選び方（`ReadCheckRowSelection`）を渡したときの、行の確かめの結果（渡さなければ null）。 */
    readonly rowMatched: boolean | null;
    /** LU-SFIX4: 行の選び方を渡したときの、選んだ行が文字をもう含むか（渡さなければ null）。 */
    readonly rowPresence: ListRowPresence | null;
  };

/**
 * LU-10（設計書 `2026-11-02-beaksight-list-row-update-design.md` 4.0.1 の K3、5.5 の 7）: 一覧の行から開く更新の照合の READ の、行の選び方（書き込みのジョブの
 * 一覧の行の更新だけが渡す）。`rowKeyValue` は行を選ぶ欄の、台帳で最後に分かっている値（BeakSight が作ったテストの値。記録しない）。
 */
export interface ReadCheckRowSelection {
  readonly rowKeyValue: string;
}

/** 2 つの行の参照が、同じ行か（位置と CDP の要素の番号）。 */
const sameListRow = (left: ListRowReference, right: ListRowReference): boolean =>
  left.backendNodeId === right.backendNodeId && left.path.length === right.path.length && left.path.every((step, index) => right.path[index] === step);

/**
 * LU-SFIX4（LU-REV の I-1・I-1b。設計書 5.5 の 0・2）: 選んだ行が、文字のどれかをもう含むか（送る前の READ と、書き込みの段の押す前の確かめが使う）。
 * - `PRESENT`: どれか 1 つの文字を含む行がちょうど 1 つで、それが選んだ行。
 * - `ABSENT`: どの文字も、含む行がない、か、ちょうど 1 つで選んだ行でない。
 * - `UNDETERMINED`: 文字がない、読めない、含む行が 2 つ以上の文字がある（選んだ行が含むか分からない）。
 * - `ROW_NOT_UNIQUE`: 行を選ぶ値を含む行がちょうど 1 つでない（選べない。行の確かめ `listRowMatchedOf` だけが返す）。
 * 行の決まりと比べ方は、行を探す唯一の部品（`findListRowsContainingValue`）のまま。
 */
export type ListRowPresence = 'PRESENT' | 'ABSENT' | 'UNDETERMINED' | 'ROW_NOT_UNIQUE';

/** LU-SFIX4: 選んだ行（`row`）が、文字（`texts`）のどれかをもう含むか（`ListRowPresence`。ページの中を読むだけ。要求は出さない）。 */
export async function listRowTextPresenceOf(page: Page, row: ListRowReference, texts: readonly string[]): Promise<ListRowPresence> {
  if (texts.length === 0) {
    return 'UNDETERMINED';
  }
  let undetermined = false;
  for (const text of texts) {
    const found = await findListRowsContainingValue(page, text);
    if (found.status !== 'READ') {
      return 'UNDETERMINED';
    }
    if (found.row !== null && sameListRow(found.row, row)) {
      return 'PRESENT';
    }
    undetermined ||= found.row === null && found.matchedRowCount > 0;
  }
  return undetermined ? 'UNDETERMINED' : 'ABSENT';
}

/** LU-SFIX4: 定義の「本文が含む」の期待の文字（行の確かめが比べる文字）。 */
const textContainsTextsOf = (expectations: readonly ReadCheckExpectation[]): readonly string[] =>
  expectations.flatMap((expectation) => (expectation.kind === TEXT_CONTAINS_EXPECTATION_KIND ? [expectation.text] : []));

/** LU-SFIX4: 行の確かめの結果（照合の一致と、送る前の READ の、選んだ行がもう含むか）。 */
interface ListRowCheck {
  readonly matched: boolean;
  readonly presence: ListRowPresence;
}

/**
 * LU-10: 行の確かめ（ページの中を読むだけ。要求は出さない）。`rowKeyValue` を含む行が主な領域にちょうど 1 つあり、定義の「本文が含む」の期待の文字が、どれも、
 * 含む行がちょうど 1 つで、その行が選んだ行と同じときだけ `matched` は真。「本文が含む」の期待がない、読めないときは偽。行の決まりと比べ方は、行を探す唯一の部品
 * （`findListRowsContainingValue`）のまま（ここで複製しない）。LU-SFIX4: 送る前の READ のために、選んだ行が文字のどれかをもう含むか（`presence`）も返す。
 */
async function listRowMatchedOf(page: Page, selection: ReadCheckRowSelection, expectations: readonly ReadCheckExpectation[]): Promise<ListRowCheck> {
  const texts = textContainsTextsOf(expectations);
  const keyRow = await findListRowsContainingValue(page, selection.rowKeyValue);
  if (texts.length === 0 || keyRow.status !== 'READ' || keyRow.row === null) {
    return { matched: false, presence: texts.length > 0 && keyRow.status === 'READ' ? 'ROW_NOT_UNIQUE' : 'UNDETERMINED' };
  }
  const presence = await listRowTextPresenceOf(page, keyRow.row, texts);
  for (const text of texts) {
    const found = await findListRowsContainingValue(page, text);
    if (found.status !== 'READ' || found.row === null || !sameListRow(found.row, keyRow.row)) {
      return { matched: false, presence };
    }
  }
  return { matched: true, presence };
}

/** 1 つの定義の READ（ファイルの先頭の 3 の c〜f）。止まるべき事象（セッションの切れ、違反）も返す。 */
async function executeReadCheck(
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  readCheck: WorkerStartReadCheck,
  confirmation: ReadCandidateConfirmation,
  options: ReadCheckPageVisitOptions,
  rowSelection?: ReadCheckRowSelection,
): Promise<CheckedReadCheck<ReadCheckExecutedEvidence>> {
  const done = (evidence: ReadCheckExecutedEvidence): CheckedReadCheck<ReadCheckExecutedEvidence> =>
    ({ evidence, sessionLostUrl: null, sessionLostDetail: null, violation: false });
  switch (confirmation.kind) {
    case 'UNREADABLE':
      return done(decidedEvidence(readCheck, 'TARGET_PAGE_UNREADABLE'));
    case 'NOT_FOUND':
      return done(decidedEvidence(readCheck, 'CANDIDATE_NOT_FOUND'));
    case 'NOT_READ':
      return done(decidedEvidence(readCheck, 'CANDIDATE_NOT_READ'));
    case 'CONFIRMED':
      break;
  }
  const { action } = confirmation.candidate;
  const built = action === null ? { ok: false as const, detail: 'URL_NOT_BUILT' as const } : buildReadCheckUrl(action, readCheck.definition.parameters);
  if (!built.ok) {
    return done(decidedEvidence(readCheck, built.detail));
  }
  // 保存の後に欄が変わった（見えない・readonly・disabled・ない）なら、読まない（保存の確かめと同じ判定。CCX-10）。URL は記録しない。
  if (unsendableReadCheckParameterNames(confirmation.candidate, readCheck.definition.parameters).length > 0) {
    return done(decidedEvidence(readCheck, 'PARAMETER_NOT_SENDABLE'));
  }
  const { url } = built;
  if (!isReadUrlAllowed(url, options.config, options.authentication)) {
    return done(decidedEvidence(readCheck, 'REQUEST_POLICY', { url }));
  }
  return readAndEvaluate(factory, pacer, readCheck, url, options, rowSelection);
}

/**
 * 画面の path の定義の READ（T37d。Task 37 の設計書 3.5）: 画面の URL を、プロファイルの開始の URL（設定の `site.startUrl`）の Origin と定義の path で
 * 組み立て（契約の `readCheckPageUrlOf`。正規の形の path だけ）、親が入れた対象の画面と同じかを確かめる（違えば読まずに `URL_NOT_BUILT`。fail-closed）。
 * 事前の判定（`isReadUrlAllowed`。止まれば読まずに `REQUEST_POLICY`）の後に、新しい Context で 1 回だけ読み込み、照らす（`readAndEvaluate`）。候補の
 * digest の照合はしない。送る値は持たない。
 */
async function executePageReadCheck(
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  readCheck: WorkerStartReadCheck,
  options: ReadCheckPageVisitOptions,
): Promise<CheckedReadCheck<ReadCheckExecutedEvidence>> {
  const done = (evidence: ReadCheckExecutedEvidence): CheckedReadCheck<ReadCheckExecutedEvidence> =>
    ({ evidence, sessionLostUrl: null, sessionLostDetail: null, violation: false });
  const path = readCheck.definition.targetPagePath ?? '';
  const startOrigin = startOriginOf(options.config);
  const url = startOrigin === null ? null : readCheckPageUrlOf(startOrigin, path);
  const { targetPage } = readCheck;
  // 親が入れた対象の画面（Origin と path）が、組み立てた URL と同じ（`pageUrlOf` は Origin と path をつなぐだけ）。
  if (url === null || targetPage === null || pageUrlOf(targetPage) !== url) {
    return done(decidedEvidence(readCheck, 'URL_NOT_BUILT'));
  }
  if (!isReadUrlAllowed(url, options.config, options.authentication)) {
    return done(decidedEvidence(readCheck, 'REQUEST_POLICY', { url }));
  }
  return readAndEvaluate(factory, pacer, readCheck, url, options);
}

/** 画面の path の確かめの文脈（設定と認証の指定から。保存の時と同じ owner `readCheckPagePathRejectionsOf` に渡す）。 */
const readCheckPageContextOf = (config: AuditConfig, authentication: RunAuthentication): ReadCheckPageContext => ({
  startUrl: config.site.startUrl,
  allowedOrigins: config.site.allowedOrigins,
  approvedTestOrigins: authentication.approvedTestOrigins,
  excludedPathPrefixes: authentication.auditExclusions.excludedPathPrefixes,
  auditPathPrefixes: authentication.auditExclusions.auditPathPrefixes,
  sessionLostPathPrefix: authentication.sessionLostPathPrefix,
});

/** 設定の開始の URL の Origin（読めなければ null。画面の path の READ が、読む URL を組み立てる Origin）。 */
const startOriginOf = (config: AuditConfig): string | null => {
  try {
    return new URL(config.site.startUrl).origin;
  } catch {
    return null;
  }
};

/** T40b-2: 照合の READ の `{id}` の画面の読む URL（組み立てた URL か、読まずに決めた詳しい理由と、分かれば URL）。 */
export type RecordPageReadTarget =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly detail: Extract<ReadCheckDetail, 'URL_NOT_BUILT' | 'REQUEST_POLICY'>; readonly url: string | null };

const URL_NOT_BUILT_TARGET: RecordPageReadTarget = Object.freeze({ ok: false, detail: 'URL_NOT_BUILT', url: null });

/**
 * T40b-2: API の登録の書き込みの照合の READ の、`{id}` の画面の読む URL を決める（純粋。ファイルの先頭の T40b-2）。OP-R（設計書 4.1.9 の R1）: 定義が `{id}` の
 * ない画面の path（IPC が、登録の画面の 1 つ上の一覧の画面だけを受ける）なら、ID を入れずにその path を読む（確かめ直しは同じ）。定義が `{id}` の型の画面の path でない、
 * ID が使える形でない、開始の URL が分からない、親が入れた対象の画面（Origin と型の path）と開始の URL の Origin・型が合わないなら `URL_NOT_BUILT`。組み立てた
 * 具体的な path が、画面の path の確かめ（`readCheckPagePathRejectionsOf`。保存の時と同じ owner）か事前の判定（`isReadUrlAllowed`）に当たれば
 * `REQUEST_POLICY`（URL つき）。
 */
export const recordPageReadTargetOf = (
  readCheck: WorkerStartReadCheck,
  recordId: string,
  config: AuditConfig,
  authentication: RunAuthentication,
): RecordPageReadTarget => {
  const template = readCheck.definition.targetPagePath;
  const startOrigin = startOriginOf(config);
  const { targetPage } = readCheck;
  // 親が入れた対象の画面（Origin と型の path）が、開始の URL の Origin と定義の型と同じ（`pageUrlOf` は Origin と path をつなぐだけ。画面の path の READ と
  // 同じ比べ方）。
  if (template === undefined || startOrigin === null || targetPage === null || pageUrlOf(targetPage) !== pageUrlOf({ origin: startOrigin, path: template })) {
    return URL_NOT_BUILT_TARGET;
  }
  // OP-R（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.9 の R1）: `{id}` のない画面の path（API の登録の一覧の画面。IPC が登録の画面の 1 つ上だけを
  // 受ける）は、ID を入れずに、その画面を読む（確かめ直しは同じ）。
  const listPage = !isReadCheckPageTemplatePath(template);
  const url = listPage ? readCheckPageUrlOf(startOrigin, template) : readCheckPageTemplateUrlOf(startOrigin, template, recordId, isUsableRecordId);
  const path = url === null ? null : listPage ? template : readCheckPagePathOfTemplate(template, recordId);
  if (url === null || path === null) {
    return URL_NOT_BUILT_TARGET;
  }
  if (readCheckPagePathRejectionsOf(path, readCheckPageContextOf(config, authentication)).length > 0 || !isReadUrlAllowed(url, config, authentication)) {
    return Object.freeze({ ok: false, detail: 'REQUEST_POLICY', url });
  }
  return Object.freeze({ ok: true, url });
};

/**
 * T40b-2: API の登録の書き込みの照合の READ（ファイルの先頭の T40b-2）。`{id}` に取った登録の ID を入れた画面を、確かめ直しを通したときだけ、画面の path の READ と
 * 同じ手順（`readAndEvaluate`。新しい Context で 1 回だけ読む。監査の段の状態は `options` で渡す）で読む。通らなければ読まずに決めた証拠。止まるべき事象
 * （セッションの切れ、違反）も返す。例外を投げない（読み込みの部品が投げない）。
 */
export async function verifyRecordPageReadCheck(
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  readCheck: WorkerStartReadCheck,
  recordId: string,
  options: ReadCheckPageVisitOptions,
  rowSelection?: ReadCheckRowSelection,
): Promise<CheckedReadCheck<ReadCheckExecutedEvidence>> {
  const target = recordPageReadTargetOf(readCheck, recordId, options.config, options.authentication);
  if (!target.ok) {
    return {
      evidence: decidedEvidence(readCheck, target.detail, { url: target.url }), sessionLostUrl: null, sessionLostDetail: null, violation: false,
    };
  }
  // LU-10: 一覧の画面の定義か（URL の組み立ての部品と同じ判定）。行の確かめは一覧の画面の定義だけに当てる。
  const listPage = !isReadCheckPageTemplatePath(readCheck.definition.targetPagePath ?? '');
  return readAndEvaluate(factory, pacer, readCheck, target.url, options, listPage ? rowSelection : undefined);
}

/**
 * 読む URL を、新しい Context で間隔を守って 1 回読み込み（GET）、HTTP の状態を記録し、落ち着いた後に構造を 1 回の evaluate で読み
 * （`readSettledPageStructure`）、期待と照らす（ファイルの先頭の 3 の f。候補の READ と画面の READ が共有する）。4xx・5xx は照らさずに `UNDETERMINED`。
 * T37d: 読み込みの間に、上限で断ったサービスの Origin への要求か 401（`serviceReadRefused`）、登録した読み取りの手続きの呼び出しを回数の上限か送り方で
 * 止めた、承認したサービスの Origin への読み取りでない要求を止めた、のどれかがあれば、照らした結果に関係なく `UNDETERMINED`
 * （`withReadCheckAuditStageDetail`）。鍵の消失は、読み込みの部品がセッションの切れ（`SESSION_LOST`）にする。
 */
async function readAndEvaluate(
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  readCheck: WorkerStartReadCheck,
  url: string,
  options: ReadCheckPageVisitOptions,
  rowSelection?: ReadCheckRowSelection,
): Promise<CheckedReadCheck<ReadCheckExecutedEvidence>> {
  const visit = await visitGuardedPage(factory, pacer, url, workAttributedVisitOptionsOf(factory, options), async ({ page, counter, navigation }): Promise<ResultPageRead> => {
    // DEF-136: サイトの不調かを、読み取りの監査と同じ判定で見分ける（証拠は今までどおり。不調の 4 つの状態は 4xx・5xx か読み込みの失敗）。
    const siteUnavailable = pageLoadVerdictOf(navigation).kind === 'SITE_UNAVAILABLE';
    if (navigation.navigationOutcome !== 'OK') {
      return { kind: 'NAVIGATION_FAILED', siteUnavailable };
    }
    // 4xx・5xx と、600 以上の決まっていない status は照らさない（PRE42-CC 組 R。CC-042）。
    if (navigation.httpStatus !== null && isHttpErrorOrNonStandardStatus(navigation.httpStatus)) {
      return { kind: 'HTTP_ERROR', httpStatus: navigation.httpStatus, siteUnavailable };
    }
    // L4: 読み取りは期限を置かず、進みの見張りで包む（全く反応がない・静まらないときだけ、理由つきで終える）。
    const structure = await readSettledPageStructure(page, counter, options.settlePolicy, { quietLimitMs: options.progressQuietLimitMs });
    // LU-10: 行の確かめは、落ち着いた後の同じ画面で行う（読み込みは足さない）。
    const rowCheck = rowSelection === undefined || structure.status !== 'READ'
      ? null
      : await listRowMatchedOf(page, rowSelection, readCheck.definition.expectations);
    return {
      kind: 'READ', httpStatus: navigation.httpStatus, structure, siteUnavailable: false, rowMatched: rowCheck?.matched ?? null, rowPresence: rowCheck?.presence ?? null,
    };
  });
  switch (visit.kind) {
    case 'NOT_OPENED':
      return { evidence: decidedEvidence(readCheck, 'NAVIGATION_FAILED', { url }), sessionLostUrl: null, sessionLostDetail: null, violation: visit.violation };
    case 'FAILED':
      return {
        evidence: decidedEvidence(readCheck, 'NAVIGATION_FAILED', { url, blockedRequests: visit.blockedRequests }),
        sessionLostUrl: null, sessionLostDetail: null,
        violation: visit.violation,
      };
    case 'SESSION_LOST':
      return {
        evidence: decidedEvidence(readCheck, 'SESSION_LOST', { url, blockedRequests: visit.blockedRequests }),
        sessionLostUrl: visit.url,
        sessionLostDetail: visit.detail,
        violation: visit.violation,
        sessionLoss: visit.sessionLoss,
      };
    case 'VISITED':
      break;
  }
  const read = visit.value;
  const common = { url, blockedRequests: visit.blockedRequests };
  if (read.kind === 'NAVIGATION_FAILED') {
    return {
      evidence: decidedEvidence(readCheck, 'NAVIGATION_FAILED', common), sessionLostUrl: null, sessionLostDetail: null, violation: visit.violation,
      siteUnavailable: read.siteUnavailable,
    };
  }
  if (read.kind === 'HTTP_ERROR') {
    return {
      evidence: decidedEvidence(readCheck, 'HTTP_ERROR_STATUS', { ...common, httpStatus: read.httpStatus }),
      sessionLostUrl: null, sessionLostDetail: null,
      violation: visit.violation,
      siteUnavailable: read.siteUnavailable,
    };
  }
  // LU-SFIX4: 行の選び方を渡したときは、選んだ行が文字をもう含むか（送る前の READ が使う）を添える（証拠は変えない）。
  const listRowPresence = read.rowPresence === null ? {} : { listRowPresence: read.rowPresence };
  // LU-10: 行の選び方を渡したのに、行がちょうど 1 つでない・その行に期待の文字がないときは、照らさずに判定しない（読めなかった画面と同じ扱い）。
  if (read.structure.status !== 'READ' || (rowSelection !== undefined && read.rowMatched !== true)) {
    // L4: 進みの見張りが読み取りを終えたときは、その理由（応答しなかった・静まらない）を残す。
    const watchEnd = read.structure.status === 'FAILED' ? read.structure.end : undefined;
    return {
      evidence: decidedEvidence(readCheck, watchEnd ?? 'RESULT_PAGE_UNREADABLE', { ...common, httpStatus: read.httpStatus }),
      sessionLostUrl: null, sessionLostDetail: null,
      violation: visit.violation,
      ...listRowPresence,
    };
  }
  // DEF-129: ページが始めた読み込み（main frame か、T37R2-fix で子の frame）を Guard が上限で止めた画面は、落ち着いていない画面として照らす（読んだ
  // 内容が途中のものかもしれない。見つかった文字のほかは `UNDETERMINED`（`PAGE_NOT_SETTLED`））。
  const structure = isPageLoadLimitReached(visit.pageLoad) ? Object.freeze({ ...read.structure.structure, settled: false }) : read.structure.structure;
  const expectations = evaluateReadExpectations(structure, readCheck.definition.expectations);
  const evaluated: ReadCheckExecutedEvidence = Object.freeze({
    readCheckId: readCheck.readCheckId,
    readCheckRevision: readCheck.readCheckRevision,
    ...readCheckEvidenceTargetOf(readCheck.definition),
    state: 'EXECUTED',
    result: readCheckResultOf(expectations),
    detail: 'EXPECTATIONS_EVALUATED',
    url,
    httpStatus: read.httpStatus,
    blockedRequests: visit.blockedRequests,
    structure: readStructureSummaryOf(structure),
    expectations,
  });
  // T37d: この読み込みの間の監査の段の事実（読み込みの部品が閉じた後に数えた差。画面は 1 つずつ読むので、差はこの定義の読み込みの分）。T37R-fix-B
  // （T37R の M-2）: 数え方は、発見と共有する読み込みの部品の 1 か所（`auditStageObservation`）。
  const detail = visit.auditStageObservation === null ? null : readCheckAuditStageDetailOf(visit.auditStageObservation);
  return {
    evidence: withReadCheckAuditStageDetail(evaluated, detail),
    sessionLostUrl: null, sessionLostDetail: null,
    violation: visit.violation,
    ...listRowPresence,
  };
}

/**
 * 対象の画面を、新しい Context で 1 回だけ読み、発見の入口で候補を読む（ファイルの先頭の 3 の b。凍結をかけるので、READ の URL は別の Context で
 * 読む）。読み込みか HTTP の状態が失敗なら、候補は null。
 */
const readTargetCandidates = (
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  pageUrl: string,
  options: ReadCheckPageVisitOptions,
): Promise<GuardedPageVisit<TargetCandidates>> => {
  const classificationPolicy = { allowedOrigins: new Set(options.authentication.approvedTestOrigins) };
  return visitGuardedPage(factory, pacer, pageUrl, workAttributedVisitOptionsOf(factory, options), async ({ page, counter, navigation }): Promise<TargetCandidates> => ({
    candidates: navigation.navigationOutcome === 'OK' && !isHttpErrorOrNonStandardStatus(navigation.httpStatus)
      ? await readCandidatePage(page, { classificationPolicy, requestCounter: counter, settlePolicy: options.settlePolicy })
      : null,
    // DEF-136: サイトの不調か（読み取りの監査と同じ判定。不調の画面は読まない）。
    siteUnavailable: pageLoadVerdictOf(navigation).kind === 'SITE_UNAVAILABLE',
  }));
};

/** RCA-7: スクリプトの組を動かした画面の結果（DEF-136: サイトの不調だったか）。 */
export interface ScriptSearchVisit {
  readonly outcome: SearchTriggerOutcome;
  readonly siteUnavailable: boolean;
}

/**
 * RCA-7（検索の確かめの設計書 2.2、RCA-7 の Blocker の判断）: スクリプトの組 1 つ。組の画面を、押す口の Context（`submissionProbeRun`）で新しく開き、発見の入口
 * （落ち着きの待ち → 凍結 → 候補の読み取り）で凍結し、記録した押下の並びをたどり直して、最後のきっかけを決まった値で動かす（押す部品 `runSearchTrigger`。送信は
 * 凍結の Guard が届けない）。読み込みが失敗・エラーの状態・押す口がないなら、動かさない（`NOT_REBUILT`）。
 */
const runScriptSearch = (
  factory: BrowserContextFactory,
  pacer: NavigationPacer,
  combo: Extract<WorkerStartSearchCheck, { readonly kind: 'SCRIPT' }>,
  options: ReadCheckPageVisitOptions,
): Promise<GuardedPageVisit<ScriptSearchVisit>> => {
  const classificationPolicy = { allowedOrigins: new Set(options.authentication.approvedTestOrigins) };
  return visitGuardedPage(factory, pacer, pageUrlOf(combo.page), workAttributedVisitOptionsOf(factory, options), async ({ page, counter, navigation, enterSubmissionProbe }): Promise<ScriptSearchVisit> => {
    const siteUnavailable = pageLoadVerdictOf(navigation).kind === 'SITE_UNAVAILABLE';
    if (navigation.navigationOutcome !== 'OK' || isHttpErrorOrNonStandardStatus(navigation.httpStatus)) {
      return { outcome: { kind: 'NOT_REBUILT' }, siteUnavailable };
    }
    await readCandidatePage(page, { classificationPolicy, requestCounter: counter, settlePolicy: options.settlePolicy });
    const observation = factory.submissionObservationOf(page.context());
    if (observation === null) {
      return { outcome: { kind: 'NOT_REBUILT' }, siteUnavailable };
    }
    // 押す前に、次の Context へ渡す状態を読んでおく（押下でページが書き換えた状態を受け継がない。操作さがしと同じ）。
    await factory.pinAuthenticatedStateBeforeProbe(page.context());
    enterSubmissionProbe(null);
    const { trigger } = combo;
    const outcome = await runSearchTrigger(page, observation, combo.page, {
      priorPresses: trigger.priorPresses,
      trigger: trigger.kind === 'PRESS'
        ? { kind: 'PRESS', identityDigest: trigger.identityDigest, ordinal: trigger.ordinal }
        : { kind: 'TYPED', field: trigger.field },
      // REV-RCA fix round 2: 決まった値は、組ごとに作る目印（空・半角・全角）。
      text: searchCheckTextOf(combo.text),
    }, {
      quietWaitMs: options.submissionProbeQuietWaitMs ?? observationWindowsOrProduction(undefined).afterPress.probeQuietWaitMs,
      dataActivity: () => counter.dataActivity(),
    });
    return { outcome, siteUnavailable };
  });
};

/**
 * DEF-136: スクリプトの組の読み込みが、サイトの不調だったか。REV-RCA の M-1（検索の確かめの設計書 2.2）: 画面は読めても、きっかけが出した読み取りが 429・502・503・
 * 504・応答なしなら不調とする（1 回だけ確かめ直す）。
 */
const scriptVisitUnavailable = (visit: GuardedPageVisit<ScriptSearchVisit>): boolean =>
  visit.kind === 'VISITED' && !visit.violation && (visit.value.siteUnavailable
    || (visit.value.outcome.kind === 'RAN' && searchReadsNeedRecheck(visit.value.outcome.reads.map(({ status }) => status))));

/** 対象の画面の候補の読み取り（読めなければ候補は null。DEF-136: サイトの不調だったか）。 */
export interface TargetCandidates {
  readonly candidates: ReadCandidatePage | null;
  readonly siteUnavailable: boolean;
}

/**
 * 対象の画面の候補（読めなければ null）。T37a: その画面の Context で上限で断った要求か 401 があれば、読み切れていない（候補が見つからなくても、
 * 消えたと言わない。判定は発見の owner の `readInFullAfterServiceRefusal`）。T37R-fix-B（T37R の M-2）: 描けなかった画面かは、発見と共有する
 * `isAuditStageReadObstructed`（止めた登録した手続きの呼び出しなども数える）。
 */
const candidatePageOf = (visit: GuardedPageVisit<TargetCandidates>): ReadCandidatePage | null => {
  const candidates = visit.kind === 'VISITED' ? visit.value.candidates : null;
  if (visit.kind !== 'VISITED' || candidates === null) {
    return null;
  }
  // DEF-129: ページが始めた読み込み（main frame か子の frame）を上限で止めた画面も、読み切れていない（判定は発見の owner の理由の一覧）。DEF-130-fix:
  // 文書でない要求を上限で止めた画面も同じ。
  const reliable = readInFullAfterIncompleteReasons(readInFullAfterServiceRefusal(candidates.reliable, isAuditStageReadObstructed(visit.auditStageObservation)),
    pageLoadIncompleteReasonsOf(visit.pageLoad));
  return reliable === candidates.reliable ? candidates : Object.freeze({ ...candidates, reliable });
};

/** DEF-136: 対象の画面の候補の読み込みが、サイトの不調だったか（違反のある読み込みは、違反の扱いを先にする）。 */
const candidateVisitUnavailable = (visit: GuardedPageVisit<TargetCandidates>): boolean =>
  visit.kind === 'VISITED' && visit.value.siteUnavailable && !visit.violation;

/** DEF-136: 1 つの定義の READ の読み込みが、サイトの不調だったか（違反とセッションの切れは、それぞれの扱いを先にする）。 */
const checkedUnavailable = (checked: CheckedReadCheck<ReadCheckEvidence>): boolean =>
  checked.siteUnavailable === true && !checked.violation && checked.sessionLostUrl === null;

/**
 * 1 つの定義の READ の確かめ（T30f。書き込みのジョブの照合の READ が使う。READ の確かめのジョブの 1 画面 1 定義と同じ手順）: 対象の画面の
 * 事前の判定 → 対象の画面の候補の読み取り（`readTargetCandidates`）→ 候補の確かめ → READ（`executeReadCheck`）。止まるべき事象（セッションの切れ、
 * 違反）も返す。例外を投げない（読み込みの部品が投げない）。
 */
export async function verifyReadCheck(
  /** RB-11: 読み込みは段の口の操作に頼む（本物は `readCheckOperationsOf`）。 */
  operations: ReadVerificationOperations,
  readCheck: WorkerStartReadCheck,
  options: ReadCheckPageVisitOptions,
  /**
   * LU-12b（設計書 `2026-11-02-beaksight-list-row-update-design.md` 4.0.1 の K3、5.5 の 7）: フォームの一覧の行の更新の、行の選び方（書き込みのジョブだけが渡す）。
   * 判定と行の決まりは画面の path の READ と同じ（`readAndEvaluate` の `listRowMatchedOf`）。省けば今のまま。
   */
  rowSelection?: ReadCheckRowSelection,
): Promise<CheckedReadCheck<ReadCheckEvidence>> {
  // T37d（設計者の判断 5）: 書き込みの照合の READ に、画面の path の定義は使わない（親と IPC の契約も拒む。ここでも読まずに止める。fail-closed）。
  if (readCheck.definition.targetIdentityDigest === undefined) {
    return { evidence: decidedEvidence(readCheck, 'REQUEST_POLICY'), sessionLostUrl: null, sessionLostDetail: null, violation: false };
  }
  if (readCheck.targetPage === null) {
    return { evidence: decidedEvidence(readCheck, 'TARGET_PAGE_UNKNOWN'), sessionLostUrl: null, sessionLostDetail: null, violation: false };
  }
  const pageUrl = pageUrlOf(readCheck.targetPage);
  if (!isReadUrlAllowed(pageUrl, options.config, options.authentication)) {
    return { evidence: decidedEvidence(readCheck, 'REQUEST_POLICY'), sessionLostUrl: null, sessionLostDetail: null, violation: false };
  }
  // DEF-236: `options.pacingWaitBeforeClose` は、最後の読み込み（READ の URL）の指定。DEF-340: 候補の画面の後には同じ画面の中の READ が続くので、見せたまま待たない。
  const visit = await operations.readTargetCandidates(pageUrl, { ...options, pacingWaitBeforeClose: false });
  if (visit.violation) {
    return { evidence: decidedEvidence(readCheck, 'TARGET_PAGE_UNREADABLE'), sessionLostUrl: null, sessionLostDetail: null, violation: true };
  }
  if (visit.kind === 'SESSION_LOST') {
    return {
      evidence: decidedEvidence(readCheck, 'SESSION_LOST'), sessionLostUrl: visit.url, sessionLostDetail: visit.detail, violation: false, sessionLoss: visit.sessionLoss,
    };
  }
  const candidatePage = candidatePageOf(visit);
  const { targetIdentityDigest } = readCheck.definition;
  const confirmation: ReadCandidateConfirmation = candidatePage === null
    ? { kind: 'UNREADABLE' }
    : confirmReadTargetOnPage(candidatePage, targetIdentityDigest);
  return operations.visitAndRead(readCheck, confirmation, options, rowSelection);
}

/**
 * RB-11: 本物の READ の確かめの段の操作（factory の上の読み込みの部品）。READ の確かめの段の口と書き込みの段の口（照合の READ）が、この 1 か所を使う。
 */
export const readCheckOperationsOf = (factory: BrowserContextFactory, pacer: NavigationPacer): Omit<ReadCheckSession, keyof StageSession> => ({
  readTargetCandidates: (pageUrl, options) => readTargetCandidates(factory, pacer, pageUrl, options),
  visitAndRead: (readCheck, confirmation, options, rowSelection) => executeReadCheck(factory, pacer, readCheck, confirmation, options, rowSelection),
  visitAndReadPage: (readCheck, options) => executePageReadCheck(factory, pacer, readCheck, options),
  visitAndReadRecordPage: (readCheck, recordId, options, rowSelection) => verifyRecordPageReadCheck(factory, pacer, readCheck, recordId, options, rowSelection),
  runScriptSearch: (combo, options) => runScriptSearch(factory, pacer, combo, options),
});

/** RB-11: 本物の READ の確かめの段の口（今までの `runPreflight` と factory の上の読み込みの部品）。 */
const PLAYWRIGHT_READ_CHECK_PORTS: ReadCheckPorts = playwrightStagePortsOf<ReadCheckStageSession>((factory, pacer) => ({
  ...readCheckOperationsOf(factory, pacer),
  // PERF-07 の R5: 持ち越した 2 系列を入れる口と、切れた系列の口（操作のさがしと共通の口）。
  ...authSeriesOperationsOf(factory),
  ...stageLaneLimitOperationOf(factory),
}));

/** RCA-7: GET のフォームの組の、内部の定義（ID は人の定義と重ならない形 `#search-<順>`。期待は照らさない仮の 1 件。結果は状態の番号だけで判定する）。 */
const formSearchReadCheckOf = (combo: Extract<WorkerStartSearchCheck, { readonly kind: 'FORM' }>, index: number): WorkerStartReadCheck => Object.freeze({
  readCheckId: `#search-${String(index)}`,
  readCheckRevision: 1,
  targetPage: combo.page,
  definition: Object.freeze({
    targetIdentityDigest: combo.targetIdentityDigest,
    // REV-RCA fix round 2: 文字の欄を変える組は、その欄に、組ごとに作る目印（半角か全角）を入れる（値は成果物に残さない）。
    parameters: combo.change.kind === 'TEXT'
      ? Object.freeze({ ...combo.parameters, [combo.change.field]: searchCheckTextOf(combo.change.text) })
      : combo.parameters,
    expectations: Object.freeze([Object.freeze({ kind: ROW_COUNT_AT_LEAST_EXPECTATION_KIND, count: 0 })]),
  }),
});

/**
 * RCA-7（検索の確かめの設計書 2.3）・REV-RCA の M-6: 定義（人の定義と、GET のフォームの組の内部の定義）の結果を記録するたびに、進み具合（確かめた数 N / 全部 M）を
 * 送る結果の表。確かめた（`EXECUTED`）結果だけを数える（止まったときに残りを確かめなかった印で埋めても、数を一気に跳ばさない）。点検・操作さがしの数は使わない。
 */
class ProgressChecks extends Map<string, ReadCheckEvidence> {
  readonly #onRecorded: (finished: number) => void;
  #finished = 0;

  constructor(onRecorded: (finished: number) => void) {
    super();
    this.#onRecorded = onRecorded;
  }

  override set(key: string, value: ReadCheckEvidence): this {
    const added = !this.has(key);
    super.set(key, value);
    if (added && value.state === 'EXECUTED') {
      this.#finished += 1;
      this.#onRecorded(this.#finished);
    }
    return this;
  }
}

/** 確かめる（ファイルの先頭の 2〜4）。 */
async function check(
  request: ReadCheckRunRequest,
  outputDirectory: string,
  observer: ReadCheckRunObserver,
  jobAuditStage: JobAuditStage,
  onSafetyViolation: (violation: JobSafetyViolation) => void,
  /** RCA-7: 検索の確かめの GET のフォームの組の内部の定義の ID（REV-RCA の M-1: 検索だけ開けないときに、フォームの画面を 1 回読む）。 */
  searchReadIds: ReadonlySet<string> = new Set(),
  /** REV-RCA の M-6: 進み具合の分母 M（人の定義と、始める前に除いた組を除く組の数。0 なら進み具合を送らない）。 */
  progressTotal = 0,
  /** RCA-7: スクリプトの組（`START` の順の位置つき。REV-RCA の I-4: 戻された組が先頭）と、その結果を書く表。 */
  scriptCombos: readonly ScriptComboEntry[] = [],
  scriptEvidence: Map<number, SearchCheckEvidence> = new Map(),
  /** REV-RCA の I-4: ログインし直す前のジョブで戻された組の鍵（なければ null）。その組でまた戻されたときだけ、2 回目の戻し。 */
  bouncedSearchCheckKey: string | null = null,
  /** REV-RCA の M-1: 確かめ直しの後も検索だけ開けなかった、GET のフォームの組の内部の定義の ID（ここに書く）。 */
  notOpenedSearchReads: Set<string> = new Set(),
): Promise<CheckResult> {
  const { config, authentication, stopSignal, now } = request;
  const loadMeter = progressTotal > 0 && observer.onProgress !== undefined
    ? createLoadMeter({ allowedOrigins: config.site.allowedOrigins, now })
    : undefined;
  /** 進み具合を送る（送れなくても確かめを止めない）。`startedAtMs` は、下でログインの後に決める。 */
  let reportProgress: (finished: number) => void = () => undefined;
  /** 確かめた数（定義と GET のフォームの組と、スクリプトの組）。 */
  let readFinished = 0;
  let scriptFinished = 0;
  const checks: Map<string, ReadCheckEvidence> = new ProgressChecks((finished) => {
    readFinished = finished;
    reportProgress(readFinished + scriptFinished);
  });
  const markRest = (reason: Exclude<ReadCheckEndReason, 'COMPLETED'>): void => {
    for (const readCheck of request.readChecks) {
      if (!checks.has(readCheck.readCheckId)) {
        checks.set(readCheck.readCheckId, notExecutedEvidence(readCheck, reason));
      }
    }
  };
  // DEF-100 fix: pacer は PREFLIGHT の前に作り、factory にも渡す（Guard が main frame の文書の要求を送った時刻を記録する）。
  const sleep = request.sleep ?? wait;
  // FM2R の C-1: 上げた最小の間隔を覚える（まとめて実行の持ち越しの形を、どの段でも同じにする）。
  // PERF-09 G5: 前の段で上げた間隔（持ち越しから作った外の pacer のときだけ）を始めの値にする。
  const intervalTracking = intervalTrackingNavigationPacer(
    request.navigationPacer ?? createNavigationPacer({ minIntervalMs: config.crawl.minNavigationIntervalMs, now, sleep }),
    config.crawl.minNavigationIntervalMs,
    request.navigationPacer === undefined ? undefined : request.stageCarry?.carriedMinIntervalMs,
  );
  const intervalPacer = intervalTracking.pacer;
  const navigationCarry = (): Parameters<typeof recordRunStageCarry>[3] => ({ pacer: intervalPacer, minIntervalMs: intervalTracking.minIntervalMs(), now });
  // T35R2-fix（T35R2 の C-1）: 監査の段の口があれば、Run と同じ部品で作った上限の部品も渡す。T37a: 作った状態（呼ぶ側が作る）で 1 つの定義ごとに上限と
  // 鍵の消失を確かめる。
  const { factoryOptions, state: auditStage } = jobAuditStage;
  // DEF-141: 監査の段の口があれば、承認したサービスの Origin への要求の 1 分あたりの上限で、次の読み込みの前に待つ（Run Coordinator と共用する部品。
  // 待つたびに知らせる）。口がなければ、今の pacer のまま。
  const pacer = serviceRequestPacedNavigationPacer(intervalPacer, auditStage, sleep, (notice) => observer.onNotice?.(notice));
  // RB-11: Run の前の確認と 1 画面の読み込みは、段の口に頼む（省略は本物）。
  const ports = request.readCheckPorts ?? PLAYWRIGHT_READ_CHECK_PORTS;
  const session = await ports.open({
    config,
    launchBrowser: request.launchBrowser,
    browserLease: request.browserLease,
    createSafetyLedger: () => new SafetyLedger(),
    outputDirectory,
    // AS-b: 監査の段の送信の扱いが `PASS_EXCEPT_DELETE` のときだけ、口を渡す（承認したサービスの Origin はプロファイルのもの）。
    contextFactoryOptions: {
      ...factoryOptions, ...auditSendOptionsOf(config, request.authentication.approvedTestOrigins), navigationPacer: pacer,
      // RCA-7: 検索の確かめの進み具合の、サイトに送った要求の実績（操作さがしと同じ部品）。
      ...(loadMeter === undefined ? {} : { loadMeter }),
      // RCA-7 の Blocker の判断: スクリプトの組があるときだけ、操作さがしと同じ押す口にする（凍結・守り 2〜8・押す時点の確かめ・削除の判定は操作さがしと同じ）。
      // 組がなければ、今の押さない口（`freezeOnlyForReading`）のまま。
      ...(scriptCombos.length === 0 ? {} : { submissionProbeRun: true as const }),
      // RB-2: 差し込まれた観察の窓の一式（閉じる前の待ち）を factory にも渡す（なければ本番の値。Run Coordinator と同じ）。
      ...(request.observationWindows === undefined ? {} : { observationWindows: request.observationWindows }),
    },
  }, pacer);
  if (session === null) {
    // FM2d: factory がないので、状態は持ち越さない。
    recordRunStageCarry(request.stageCarry, null, auditStage, navigationCarry());
    markRest('PREFLIGHT_FAILED');
    return { endReason: 'PREFLIGHT_FAILED', checks };
  }
  try {
    const options: ReadCheckPageVisitOptions = {
      config,
      allowedQueryParameters: new Set(config.crawl.allowedQueryParameters),
      authentication,
      auditStage,
      // DEF-144: 画面の Context に違反があれば、その中身を受ける（成果物と IPC の要約に残す）。
      onSafetyViolation,
      // TS-c: 落ち着きの待ちの指定（テストだけが渡す。省略は本番の指定）。
      settlePolicy: request.settlePolicy,
      // L4: 進みの見張りの反応なしの長さ（テストだけが渡す）。
      progressQuietLimitMs: request.progressQuietLimitMs,
      // DEF-233（設計書 2.3）: 承認したサービスの Origin の 401 で描けなかった画面は、セッションの切れにする（READ の確かめのジョブだけ。書き込みのジョブの照合の
      // READ は渡さない）。
      serviceUnauthorizedSessionLoss: true,
      // RCA-7: スクリプトの組の押下の後の最短の観察（テストだけが渡す）。
      submissionProbeQuietWaitMs: observationWindowsOrProduction(request.observationWindows).afterPress.probeQuietWaitMs,
    };
    const startedAtMs = now();
    // RCA-7（検索の確かめの設計書 2.3）: 進み具合は、確かめた組 N / 全部の組 M（ログインの後・最初の組の前に 0 / M、組を終えるたびに N / M）。経過は、この実行の
    // 始めから。送れなくても確かめを止めない。
    reportProgress = (finished: number): void => {
      if (observer.onProgress === undefined || loadMeter === undefined) {
        return;
      }
      try {
        const paced = pacer.snapshot();
        const returned: unknown = observer.onProgress(Object.freeze({
          pagesFinished: finished,
          pagesDiscovered: progressTotal,
          elapsedMs: Math.max(0, now() - startedAtMs),
          navigationCount: paced.navigationCount,
          pacingWaitMs: paced.totalWaitMs,
          requests: loadMeter.snapshot(),
          recentPerMinute: loadMeter.recentPerMinute(),
        }));
        if (returned instanceof Promise) {
          returned.catch(() => undefined);
        }
      } catch {
        // 表示の失敗で、確かめを止めない。
      }
    };
    reportProgress(0);
    // DEF-136: サイトの不調の確かめ直し（読み取りの監査の最初の待ちだけ待って 1 回。通ったら読み込みの間隔を 2 倍。知らせの URL は伏せ字を通す）。
    const siteRecheck = createJobSiteRecheck({
      delayMs: request.siteUnavailableRecheckDelayMs ?? JOB_SITE_UNAVAILABLE_RECHECK_DELAY_MS,
      stopSignal,
      pacer,
      configuredMinIntervalMs: config.crawl.minNavigationIntervalMs,
      onNotice: (notice) => observer.onNotice?.(notice.kind === 'SITE_UNAVAILABLE_RECHECK' ? { ...notice, url: redactUrlSecrets(notice.url) } : notice),
    });
    /** DEF-136: 確かめ直しの結果が止めるものなら、その理由（待つ間の止める印は `STOPPED`、不調が続けば `SITE_UNAVAILABLE`）。止めなければ null。 */
    const siteStopOf = (kind: JobSiteVisit<unknown>['kind']): Extract<ReadCheckEndReason, 'STOPPED' | 'SITE_UNAVAILABLE'> | null =>
      (kind === 'DONE' ? null : kind);
    /**
     * 止まる理由（止める要求・時間の上限の順）。止まらなければ null。LZ-3c: 承認したサービスの Origin への要求の上限の確かめ（前の T37a の `limitReason`）は、
     * L11 から届かないので捨てた（終わり方 `SERVICE_REQUEST_LIMIT_REACHED` は前の記録のために残る）。
     */
    const stopReason = (): Extract<ReadCheckEndReason, 'STOPPED' | 'MAX_RUNTIME_REACHED'> | null => {
      if (stopSignal.aborted) {
        return 'STOPPED';
      }
      // L14 の後の段: Run の時間の上限は、利用者が指定したときだけ確かめる。
      const { maxRuntimeMs } = config.crawl;
      return maxRuntimeMs !== undefined && now() - startedAtMs >= maxRuntimeMs ? 'MAX_RUNTIME_REACHED' : null;
    };
    /**
     * DEF-236（設計書 `2026-11-09-beaksight-visible-pacing-wait-design.md` 3.2）・DEF-340: 画面を見せたまま次の読み込みの間隔を待つのは、次の読み込みが別の画面の
     * ときだけ（作業の最後の読み込みで、次の作業が別の画面）。同じ画面の中の読み込みの前と、ジョブの最後の読み込みの後は、待たずに閉じる（`pacingWaitBeforeClose`）。
     */
    const optionsForLoad = (base: ReadCheckPageVisitOptions, waits: boolean): ReadCheckPageVisitOptions =>
      (waits ? base : { ...base, pacingWaitBeforeClose: false });
    // PERF-07 の R3a: 並列度（依存の注入。適格の唯一の判定 `readCheckParallelismOf`。認証付きと時間の上限を指定した Run は 1。R5 の 2 系列の持ち越しはまだない）。
    const parallelismWith = (laneSeriesCarried: boolean): number => readCheckParallelismOf({
      requested: request.readCheckParallelism ?? 1,
      authentication,
      laneSeriesCarried,
      limited: config.crawl.maxRuntimeMs !== undefined,
    });
    // PERF-07 の R5（設計書 6 章）: 2 系列を持ち越し、並べられる Run なら、最初の読み込みの前に系列 1・2 に入れる（入れられなければ 1 系列。PERF-06 L5 と同じ）。
    const { laneSeriesSeed } = request;
    let laneSeriesCarried = false;
    if (laneSeriesSeed !== undefined && parallelismWith(true) >= 2) {
      try {
        session.seedAuthSeries(FIRST_LANE_AUTH_SERIES, laneSeriesSeed.first);
        session.seedAuthSeries(LANE_LOGIN_AUTH_SERIES, laneSeriesSeed.second);
        laneSeriesCarried = true;
      } catch {
        laneSeriesCarried = false;
      }
    }
    // PERF-09 G4: governor があれば、上限は適格の結果と製品の天井の小さい方。
    const parallelism = runLaneLimitOf(parallelismWith(laneSeriesCarried), request.runLaneGovernor);
    // DEF-440: 表示ありの窓は、この段の並びの上限で置く（1 なら作業領域の全部）。
    session.useStageLaneLimit(parallelism);
    /**
     * PERF-07 の R5: 作業のレーンと認証の系列の持ち主（操作のさがしと共通の部品 `DiscoveryLaneSeries`。持ち越した段はレーン 0 が系列 1、レーン 1 が系列 2。片方が切れたら
     * 生き残りの系列で 1 つずつ。持ち越していない段は系列 0）。
     */
    const laneSeries = new DiscoveryLaneSeries({ seed: undefined, seeded: false, parallel: parallelism >= 2, carried: laneSeriesCarried });
    /**
     * PERF-07 の R3b（PERF-06 D6 と同じ形）: 止めの制御の共通の部品。P≥2 で、ある作業がサイトの不調・違反・セッションの切れを見つけたら、Run で 1 つの pacer を止め
     * （`halt`）、印の間は新しく取らない。止めた pacer に断られた作業と、止めの中できっかけの後に不調を見つけた作業は、その位置から取り直す（捨てた作業の列）。
     * 確かめ直しはきっかけの作業だけ（`recheckWork`。ほかと重ねず `siteRecheck` で 1 回）。P=1 は止めも包みもなし（今のまま）。
     */
    const workHalt = new PageWorkHalt<ReadCheckWorkItem>(parallelism, pacer);
    /** PERF-07 の R3a: 作業の中の読み込みに使う、そのレーンに結んだ pacer の元（P≥2 は、止めた pacer に断られたレーンを覚える包み）。 */
    const trackingPacer = workHalt.trackingPacer(pacer);
    // DEF-340: 作業の画面（候補の画面・定義の画面・組の画面の URL）が、レーンの前の読み込みの画面と同じなら、間隔を待たない（READ の URL も、その画面の中）。
    const screenPacerOf = createScreenNavigationPacers(trackingPacer);
    /** PERF-07 の R3b: 1 つの作業の実行の中身（読み込みの指定、作業の中で確かめ直すか、レーン、決まった結果と違反の中身）。 */
    interface WorkRun {
      /** DEF-340: 作業の最後の読み込みの後に、見せたまま待つか（次の作業が別の画面のとき）。 */
      readonly waitsAfter: boolean;
      readonly options: ReadCheckPageVisitOptions;
      readonly rechecks: boolean;
      readonly lane: number;
      readonly steps: ReadCheckWorkStep[];
      readonly violations: JobSafetyViolation[];
    }
    const resultOf = (run: WorkRun, end: ReadCheckWorkEnd | null, stop: ReadCheckWorkResult['stop'] = null): ReadCheckWorkResult =>
      ({ steps: run.steps, end, stop, violations: run.violations });
    /**
     * PERF-07 の R3b: 作業の中の 1 回の読み込み。作業の中で確かめ直す（P=1 と、ほかと重ねない確かめ直しの作業）なら、今どおり `siteRecheck`（`first` があれば、それを
     * 1 回目にする）。P≥2 のほかの作業は確かめ直さず、不調なら止めて返す（止める印が来ていれば止める）。止めた pacer に断られたら `REFUSED`。
     */
    const visitInWork = async <T>(
      run: WorkRun, url: string, first: T | null, load: () => Promise<T>, unavailableOf: (value: T) => boolean,
    ): Promise<ReadCheckWorkVisit<T>> => {
      // DEF-340: 不調（検索の読み取りの 429・503 などを含む）を見つけたら、この後の読み込みは Run 全体の間隔（確かめ直しから）。
      const isUnavailable = (value: T): boolean => {
        const unavailable = unavailableOf(value);
        if (unavailable) noteSiteUnavailable(pacer);
        return unavailable;
      };
      try {
        if (run.rechecks) {
          let preloaded = first;
          const visited = await siteRecheck.visit(url, () => {
            if (preloaded === null) return load();
            const value = preloaded;
            preloaded = null;
            return Promise.resolve(value);
          }, isUnavailable);
          return workHalt.rejected(run.lane) ? { kind: 'REFUSED' } : visited;
        }
        const value = await load();
        if (workHalt.rejected(run.lane)) {
          return { kind: 'REFUSED' };
        }
        if (!isUnavailable(value)) {
          return { kind: 'DONE', value };
        }
        if (stopSignal.aborted) {
          return { kind: 'STOPPED', value };
        }
        workHalt.halt();
        return { kind: 'HALTED', value };
      } catch (error) {
        if (workHalt.isHaltRefusal(error, run.lane)) {
          return { kind: 'REFUSED' };
        }
        throw error;
      }
    };
    /** PERF-07 の R3b: 止めで途中まで進んだ作業の続き（止めた・断られた読み込みの位置）。 */
    const stopOf = <T>(visited: Extract<ReadCheckWorkVisit<T>, { readonly kind: 'HALTED' | 'REFUSED' }>, resumeOf: (first: T | null) => ReadCheckResume)
      : NonNullable<ReadCheckWorkResult['stop']> =>
      ({ halted: visited.kind === 'HALTED', resume: resumeOf(visited.kind === 'HALTED' ? visited.value : null) });
    // RCA-6（検索の確かめの設計書 2.2）: DEF-235 の型の定義を段で番号を埋めて読む所は外した（親が型の定義を送らない。届いた型の定義は、今の画面の path の
    // 読み方で URL を組み立てられず、読まずに止まる）。
    /**
     * RCA-7（検索の確かめの設計書 2.2）: スクリプトの組 1 つ。組の画面を新しく開いて凍結し、記録した押下をたどり直して、決まった値で動かす。止まるなら、その結果
     * （なければ null）。REV-RCA の M-1: きっかけの読み取りが不調（429・502〜504・応答なし）なら 1 回だけ確かめ直し、まだ不調でも画面が開けていれば、検索だけ
     * 開けない誤り（`NOT_OPENED`）。画面も開けなければ止める。REV-RCA の I-4: 戻された組でまた戻されたときだけ、2 回目の戻し（誤り）。PERF-07 の R2: 作業の実行
     * （共有の状態には書かず、結果を返す。止める要求と時間の上限は、取り出しの口が作業の前に確かめる）。
     */
    const runScriptWork = async (
      { index, combo }: ScriptComboEntry, run: WorkRun, resume: Extract<ReadCheckResume, { readonly kind: 'SCRIPT' }> | null,
    ): Promise<ReadCheckWorkResult> => {
      const pageUrl = pageUrlOf(combo.page);
      const base = searchCheckEvidenceBaseOf(combo);
      const ended = (end: ReadCheckWorkEnd | null): ReadCheckWorkResult => resultOf(run, end);
      const recordScript = (evidence: SearchCheckEvidence): ReadCheckWorkResult => {
        run.steps.push({ kind: 'SCRIPT', index, evidence });
        return ended(null);
      };
      const verdictOf = (observation: Partial<SearchCheckObservation>): SearchCheckEvidence => Object.freeze({
        ...base,
        state: 'EXECUTED' as const,
        ...searchCheckVerdictOf({
          kind: 'SCRIPT', documentStatus: null, reads: [], unsentHiddenFields: false, emptyValue: combo.text === 'EMPTY', blockedByBeakSight: false, loginBouncedAgain: false,
          searchNotOpened: false, stateNotRebuilt: false, auditStageDetail: null, ...observation,
        }),
        httpStatus: null,
        reads: Object.freeze([...(observation.reads ?? [])]),
      });
      if (session.runScriptSearch === undefined) {
        return recordScript(verdictOf({ stateNotRebuilt: true }));
      }
      const runScript = session.runScriptSearch;
      const rechecked = await visitInWork(run, pageUrl, resume?.first ?? null, () => runScript(combo, optionsForLoad(run.options, run.waitsAfter)), scriptVisitUnavailable);
      if (rechecked.kind === 'HALTED' || rechecked.kind === 'REFUSED') {
        return resultOf(run, null, stopOf(rechecked, (first) => ({ kind: 'SCRIPT', first })));
      }
      const visit = rechecked.value;
      if (rechecked.kind === 'SITE_UNAVAILABLE' && visit.kind === 'VISITED' && !visit.violation && !visit.value.siteUnavailable) {
        return recordScript(verdictOf({ searchNotOpened: true }));
      }
      const siteStop = siteStopOf(rechecked.kind);
      if (siteStop !== null) {
        return ended({ endReason: siteStop });
      }
      if (visit.violation) {
        return ended({ endReason: 'SAFETY_VIOLATION' });
      }
      if (visit.kind === 'SESSION_LOST') {
        // 戻された組でまた切れたら、2 回目の戻し（誤り）。ほかは確かめなかった（ログインし直した後に、この組を最初にやり直す）。
        const bouncedAgain = combo.key === bouncedSearchCheckKey;
        if (bouncedAgain) {
          recordScript(verdictOf({ loginBouncedAgain: true }));
        }
        return ended({
          endReason: 'AUTH_SESSION_LOST',
          sessionLost: {
            url: visit.url, detail: visit.detail, sessionLoss: visit.sessionLoss, scriptIndex: index,
            resume: { kind: 'SCRIPT', first: null }, lostSteps: bouncedAgain ? 1 : 0,
          },
        });
      }
      if (visit.kind !== 'VISITED') {
        return recordScript(verdictOf({ stateNotRebuilt: true }));
      }
      const { outcome } = visit.value;
      const auditStageDetail = visit.auditStageObservation === null ? null : readCheckAuditStageDetailOf(visit.auditStageObservation);
      return recordScript(outcome.kind === 'RAN'
        ? verdictOf({ reads: outcome.reads.map((fact) => searchReadRecordOf(fact, { pagePath: combo.page.path, markers: [] })), auditStageDetail })
        : verdictOf(outcome.kind === 'BLOCKED' ? { blockedByBeakSight: true } : { stateNotRebuilt: true }));
    };
    /**
     * PERF-07 の R2: 定義のまとまり 1 つ（作業の実行。共有の状態には書かず、結果を返す）。T37d: 画面の path の定義は、1 定義あたり読み込み 1 回。候補の定義は、対象の
     * 画面の候補を 1 回だけ読み、定義ごとに候補を確かめ直して READ の URL を読む（作業の中で直列）。
     */
    const runGroupWork = async (group: PageGroup, run: WorkRun, resume: ReadCheckResume | null): Promise<ReadCheckWorkResult> => {
      const ended = (end: ReadCheckWorkEnd | null): ReadCheckWorkResult => resultOf(run, end);
      const record = (readCheckId: string, evidence: ReadCheckEvidence, searchNotOpened = false): void => {
        run.steps.push({ kind: 'CHECK', readCheckId, evidence, searchNotOpened });
      };
      const { options: workOptions, waitsAfter } = run;
      /**
       * 読んだ定義の結果を残し、止まるべき事象（違反・セッションの切れ）があれば、その終わり方（なければ null）。`at` は、その読み込みの位置（PERF-07 の R5: 切れた系列の
       * 作業を、生き残りの系列で読み直す位置）。
       */
      const recordExecuted = (readCheckId: string, executed: CheckedReadCheck<ReadCheckEvidence>, at: ReadCheckResume): ReadCheckWorkEnd | null => {
        record(readCheckId, executed.evidence);
        if (executed.violation) {
          return { endReason: 'SAFETY_VIOLATION' };
        }
        if (executed.sessionLostUrl !== null) {
          return {
            endReason: 'AUTH_SESSION_LOST',
            sessionLost: {
              url: executed.sessionLostUrl, detail: executed.sessionLostDetail, sessionLoss: executed.sessionLoss ?? null, resume: at, lostSteps: 1,
            },
          };
        }
        return null;
      };
      if (group.kind === 'PAGE') {
        // T37d: 画面の path の定義は、1 定義あたり読み込み 1 回（候補の画面の読み込みはしない）。DEF-136: 不調なら 1 回だけ確かめ直す。
        const { targetPage } = group.readCheck;
        const rechecked = await visitInWork(run, targetPage === null ? '' : pageUrlOf(targetPage), resume?.kind === 'PAGE' ? resume.first : null,
          () => session.visitAndReadPage(group.readCheck, optionsForLoad(workOptions, waitsAfter)), checkedUnavailable);
        if (rechecked.kind === 'HALTED' || rechecked.kind === 'REFUSED') {
          return resultOf(run, null, stopOf(rechecked, (first) => ({ kind: 'PAGE', first })));
        }
        const siteStop = siteStopOf(rechecked.kind);
        if (siteStop !== null) {
          return ended({ endReason: siteStop });
        }
        return ended(recordExecuted(group.readCheck.readCheckId, rechecked.value, { kind: 'PAGE', first: null }));
      }
      if (group.page === null) {
        for (const readCheck of group.readChecks) {
          record(readCheck.readCheckId, decidedEvidence(readCheck, 'TARGET_PAGE_UNKNOWN'));
        }
        return ended(null);
      }
      const pageUrl = pageUrlOf(group.page);
      if (!isReadUrlAllowed(pageUrl, config, authentication)) {
        for (const readCheck of group.readChecks) {
          record(readCheck.readCheckId, decidedEvidence(readCheck, 'REQUEST_POLICY'));
        }
        return ended(null);
      }
      // 対象の画面の候補を、新しい Context で 1 回だけ読む（凍結をかけるので、READ の URL は別の Context で読む）。DEF-136: 不調なら 1 回だけ確かめ直す。
      // PERF-07 の R3b: READ の URL の読み込みから取り直す作業は、前に読んだ候補を使う（候補の画面を読み直さない）。
      let candidatePage: ReadCandidatePage | null;
      const startIndex = resume?.kind === 'READ' ? resume.index : 0;
      if (resume?.kind === 'READ') {
        candidatePage = resume.candidatePage;
      } else {
        const candidateRechecked = await visitInWork(run, pageUrl, resume?.kind === 'CANDIDATES' ? resume.first : null,
          () => session.readTargetCandidates(pageUrl, optionsForLoad(workOptions, false)), candidateVisitUnavailable);
        if (candidateRechecked.kind === 'HALTED' || candidateRechecked.kind === 'REFUSED') {
          return resultOf(run, null, stopOf(candidateRechecked, (first) => ({ kind: 'CANDIDATES', first })));
        }
        const candidateSiteStop = siteStopOf(candidateRechecked.kind);
        if (candidateSiteStop !== null) {
          return ended({ endReason: candidateSiteStop });
        }
        const candidateVisit = candidateRechecked.value;
        if (candidateVisit.violation) {
          return ended({ endReason: 'SAFETY_VIOLATION' });
        }
        if (candidateVisit.kind === 'SESSION_LOST') {
          return ended({
            endReason: 'AUTH_SESSION_LOST',
            sessionLost: {
              url: candidateVisit.url, detail: candidateVisit.detail, sessionLoss: candidateVisit.sessionLoss, resume: { kind: 'CANDIDATES', first: null }, lostSteps: 0,
            },
          });
        }
        candidatePage = candidatePageOf(candidateVisit);
      }
      for (const [index, readCheck] of group.readChecks.entries()) {
        if (index < startIndex) continue;
        // 同じ画面の 2 つ目からの定義の前にも、止める要求と時間の上限を確かめる（今の定義を終えてから止まる。取り直した作業の最初の定義の前は、取り出しの口が確かめた）。
        const stoppedBetween = index === startIndex ? null : stopReason();
        if (stoppedBetween !== null) {
          return ended({ endReason: stoppedBetween });
        }
        // 候補の定義のまとまり（画面の path の定義は、上で 1 つずつ確かめた）。
        const confirmation: ReadCandidateConfirmation = candidatePage === null
          ? { kind: 'UNREADABLE' }
          : confirmReadTargetOnPage(candidatePage, readCheck.definition.targetIdentityDigest ?? '');
        // DEF-136: READ の URL の読み込みが不調なら、1 回だけ確かめ直す（知らせの URL は対象の画面）。
        const readOptions = optionsForLoad(workOptions, waitsAfter && index === group.readChecks.length - 1);
        const rechecked = await visitInWork(run, pageUrl, resume?.kind === 'READ' && index === resume.index ? resume.first : null,
          () => session.visitAndRead(readCheck, confirmation, readOptions), checkedUnavailable);
        if (rechecked.kind === 'HALTED' || rechecked.kind === 'REFUSED') {
          return resultOf(run, null, stopOf(rechecked, (first) => ({ kind: 'READ', index, candidatePage, first })));
        }
        const siteStop = siteStopOf(rechecked.kind);
        if (siteStop === 'SITE_UNAVAILABLE' && searchReadIds.has(readCheck.readCheckId)) {
          // REV-RCA の M-1（検索の確かめの設計書 2.2）: GET のフォームの組の検索が、確かめ直しの後も不調なら、フォームの画面を 1 回読む。画面は開けて検索だけ開けなければ
          // 誤り（`NOT_OPENED`）にして続ける。画面も開けなければ、今どおり止める（作業の中で確かめ直すときだけ起きる。ほかと重ねない）。
          const formPage = await session.readTargetCandidates(pageUrl, optionsForLoad(workOptions, false));
          if (formPage.violation) {
            return ended({ endReason: 'SAFETY_VIOLATION' });
          }
          if (formPage.kind === 'VISITED' && !candidateVisitUnavailable(formPage) && formPage.value.candidates !== null) {
            record(readCheck.readCheckId, rechecked.value.evidence, true);
            continue;
          }
        }
        if (siteStop !== null) {
          return ended({ endReason: siteStop });
        }
        const end = recordExecuted(readCheck.readCheckId, rechecked.value, { kind: 'READ', index, candidatePage, first: null });
        if (end !== null) {
          return ended(end);
        }
      }
      return ended(null);
    };
    /**
     * PERF-07 の R2（設計書 5 章）: 作業の一覧（論理の順）。REV-RCA の I-4: 戻された組がスクリプトの組なら、ほかと重ねない最初の作業にする（フォームの組なら、呼ぶ側が
     * 定義の先頭に置いた）。次に定義のまとまり（`START` の順に、最初に出た画面の順）、最後にスクリプトの組（RCA-7: GET のフォームの組の後に、組ごとに）。
     */
    const bouncedScript = scriptCombos.find(({ combo }) => combo.key === bouncedSearchCheckKey);
    const groups = groupByPage(request.readChecks);
    const works: readonly ReadCheckWork[] = [
      ...(bouncedScript === undefined ? [] : [{ kind: 'SCRIPT' as const, exclusive: true, ...bouncedScript }]),
      ...groups.map((group) => ({ kind: 'GROUP' as const, group })),
      ...scriptCombos.filter((entry) => entry !== bouncedScript).map((entry) => ({ kind: 'SCRIPT' as const, exclusive: false, ...entry })),
    ];
    /** PERF-07 の R2: 終わり方と、セッションの切れの詳しい理由・証拠・スクリプトの組の位置（確定の口だけが書く）。 */
    let endReason: ReadCheckEndReason = 'COMPLETED';
    const sessionLostEnd: { value: NonNullable<ReadCheckWorkEnd['sessionLost']> | null } = { value: null };
    let nextWork = 0;
    let nextOrder = 0;
    /** PERF-07 の R3b: きっかけの作業の確かめ直し（次に、ほかと重ねずに取る）。 */
    let recheckWork: ReadCheckWorkItem | null = null;
    /**
     * PERF-07 の R2: 取り出し（止める理由の確かめと次の作業の取り出しを、await を挟まずに続けて行う）。止まった後と、今は取れないときは `undefined`。R3b: 次に取るのは、
     * 確かめ直し → 捨てた作業 → 作業の一覧の順（捨てた作業が残る間は一覧から取らない）。
     */
    const claimWork = (): PageWorkClaim<ReadCheckWorkItem> | undefined => {
      // PERF-07 の R3b: ほかと重ねない作業の中と、止めの中で片付いていない作業がある間は取らない（片付いたら印を外す）。
      if (!workHalt.admitsClaim() || endReason !== 'COMPLETED') {
        return undefined;
      }
      const listed = works[nextWork];
      if (recheckWork === null && !workHalt.hasDropped && listed === undefined) {
        return undefined;
      }
      // 確かめ直しと、REV-RCA の I-4 の先に流す組は、ほかと重ねない（ほかの作業が終わるまで取らない）。
      const exclusive = recheckWork !== null || (!workHalt.hasDropped && listed?.kind === 'SCRIPT' && listed.exclusive);
      // PERF-07 の R5: 持ち越した系列が 1 つだけになった後も、ほかと重ねない（生き残りの系列で 1 つずつ）。
      if ((exclusive || laneSeries.exclusive) && workHalt.worksInFlight > 0) {
        return undefined;
      }
      // 止める要求と時間の上限は、作業の前に確かめる（今の作業を終えてから止まる）。
      const stopped = stopReason();
      if (stopped !== null) {
        endReason = stopped;
        return undefined;
      }
      let item: ReadCheckWorkItem | undefined;
      if (recheckWork !== null) {
        item = recheckWork;
        recheckWork = null;
      } else if (workHalt.hasDropped) {
        item = workHalt.takeDropped();
      } else if (listed !== undefined) {
        item = { work: listed, resume: null, recheck: false };
        nextWork += 1;
      }
      if (item === undefined) {
        return undefined;
      }
      nextOrder += 1;
      workHalt.claimed(exclusive);
      return { pageId: createPageId(nextOrder), revisit: null, item };
    };
    /**
     * PERF-07 の R2: 実行（作業の中だけで直列にするもの。共有の状態には書かない）。R3a: P≥2 はレーンと作業の帰属で読み、見せたまま待たない。DEF-340: P=1 も、作業の
     * 画面に結んだ pacer で読む。止め・切れの後に取り直した作業（`resume`）の最初の読み込みは、画面の移りとして間隔を空ける。
     */
    const runWork = async ({ item }: ScheduledPageWork<ReadCheckWorkItem>, lane: number): Promise<PageWorkRunOutcome<ReadCheckWorkResult>> => {
      const parallel = parallelism >= 2;
      const screen = screenOfWork(item.work);
      const lanePacer = screenPacerOf(parallel ? lane : undefined, item.resume === null ? screen : item);
      const next = works[nextWork];
      // PERF-07 の R5: この作業の認証の系列（持ち越した段は系列 1・2、ほかは系列 0）。
      const authSeries = laneSeries.seriesOf(lane);
      workHalt.startLane(lane);
      const violations: JobSafetyViolation[] = [];
      const run: WorkRun = {
        options: {
          ...options,
          // PERF-07 の R3b: 違反の中身は作業ごとに集め、確定の口が論理の順に Run へ知らせる。
          onSafetyViolation: (violation) => { violations.push(violation); },
          lanePacer,
          ...(parallel ? { laneAttribution: Object.freeze({ lane, authSeries }) } : {}),
        },
        waitsAfter: !parallel && next !== undefined && screenOfWork(next) !== screen,
        rechecks: !parallel || item.recheck,
        lane,
        steps: [],
        violations,
      };
      const { work, resume } = item;
      try {
        const result = work.kind === 'SCRIPT'
          ? await runScriptWork(work, run, resume?.kind === 'SCRIPT' ? resume : null)
          : await runGroupWork(work.group, run, resume);
        // PERF-07 の R5（PERF-06 L5・L6 と同じ）: 持ち越した系列の切れは、factory でも切れた系列にする。生き残りの系列があれば、切れの結果を捨てて止めず知らせず、その位置から
        // 生き残りの系列で読み直す（halt と DEF-200 は、生き残りも切れたときだけ）。
        const lost = result.end?.sessionLost;
        if (lost !== undefined && laneSeriesCarried) {
          session.markAuthSeriesLost(authSeries);
          if (laneSeries.answered(authSeries, true) === 'SURVIVED') {
            return {
              kind: 'FINISHED',
              result: { ...result, steps: result.steps.slice(0, result.steps.length - lost.lostSteps), end: null, stop: { halted: false, resume: lost.resume } },
            };
          }
        }
        // PERF-07 の R3b: 違反・セッションの切れを見つけたら、すぐに止める（ほかのレーンの次の読み込みを送らない）。
        if (result.end?.endReason === 'SAFETY_VIOLATION' || result.end?.endReason === 'AUTH_SESSION_LOST') {
          workHalt.halt();
        }
        return { kind: 'FINISHED', result };
      } catch (error) {
        // PERF-07 の R3b: 位置の分からない断りで終わった作業は、決まった結果を捨てて最初から取り直す（ほかの例外は今どおり投げる）。
        if (!workHalt.isHaltRefusal(error, lane)) {
          throw error;
        }
        return {
          kind: 'FINISHED',
          result: { steps: [], end: null, violations: [], stop: { halted: false, resume: resume ?? (work.kind === 'SCRIPT' ? { kind: 'SCRIPT', first: null } : { kind: 'CANDIDATES', first: null }) } },
        };
      } finally {
        // PERF-07 の R3a: レーンの作業の終わりに、そのレーンの許可・予約を必ず決着させる。
        lanePacer.releaseNavigationPermit();
      }
    };
    /**
     * PERF-07 の R2（設計書 5 章の単一の owner）: 確定（論理の順に 1 件ずつ）。`checks`・`scriptEvidence`・`notOpenedSearchReads`・進み具合・終わり方・セッションの切れの
     * 知らせ・違反の中身は、ここだけが書く。違反・セッションの切れ・不調で止まった後に確定を待っていた作業は、確定せずに捨てる（残りは確かめなかった印）。違反を持つ作業は
     * 止めの後でも確定する（止める理由は違反が先。違反の中身は論理の順で最初）。
     */
    const commitWork = async ({ item }: ScheduledPageWork<ReadCheckWorkItem>, result: ReadCheckWorkResult): Promise<PageWorkCommitOutcome> => {
      workHalt.settled();
      const violated = result.end?.endReason === 'SAFETY_VIOLATION';
      if (haltingReadCheckEnd(endReason) && !violated) {
        return 'DROPPED';
      }
      for (const violation of result.violations) {
        onSafetyViolation(violation);
      }
      for (const step of result.steps) {
        if (step.kind === 'SCRIPT') {
          scriptEvidence.set(step.index, step.evidence);
          scriptFinished += 1;
          reportProgress(readFinished + scriptFinished);
          continue;
        }
        if (step.searchNotOpened) {
          notOpenedSearchReads.add(step.readCheckId);
        }
        checks.set(step.readCheckId, step.evidence);
      }
      // PERF-07 の R3b: 止めで途中まで進んだ作業は、決まった結果を確定し、続きを取り直す。止めの中で最初に確定した不調の作業だけを、確かめ直しにする（ほかと重ねない）。
      // 止めた pacer に断られた作業と、きっかけの後に不調を見つけた作業は、続きの位置から読み込み直す（捨てた作業の列）。
      const { end, stop } = result;
      if (stop !== null) {
        if (stop.halted && !workHalt.laterTrigger()) {
          workHalt.commitTrigger();
          recheckWork = { work: item.work, resume: stop.resume, recheck: true };
        } else {
          workHalt.drop({ work: item.work, resume: { ...stop.resume, first: null }, recheck: false });
        }
        return 'COMMITTED';
      }
      if (end !== null) {
        if (end.endReason === 'SAFETY_VIOLATION') {
          // 止める理由は違反が先（後から確定した違反は、セッションの切れ・不調・利用者の停止・上限を替える。中身は最初に確定した違反）。
          endReason = 'SAFETY_VIOLATION';
          sessionLostEnd.value = null;
          return 'COMMITTED';
        }
        if (end.sessionLost !== undefined) {
          observer.onSessionLost(redactUrlSecrets(end.sessionLost.url), end.sessionLost.sessionLoss);
          sessionLostEnd.value = end.sessionLost;
        }
        endReason = end.endReason;
      }
      return 'COMMITTED';
    };
    await schedulePageWorks<ReadCheckWorkItem, ReadCheckWorkResult>(
      { claim: claimWork, run: runWork, commit: commitWork },
      // PERF-09 G5: READ の段には測りの記録がないので、枠の変化（`LANE_CAP`）は書かない。
      laneSchedulerOptionsOf(parallelism, request.runLaneGovernor, { decelerated: intervalTracking.slowed, debugTiming: DEBUG_TIMING_OFF, stopSignal }),
    );
    if (endReason === 'COMPLETED') {
      return { endReason, checks };
    }
    markRest(endReason);
    const lost = sessionLostEnd.value;
    return {
      endReason,
      checks,
      ...(lost === null ? {} : {
        endReasonDetail: lost.detail, sessionLoss: lost.sessionLoss, ...(lost.scriptIndex === undefined ? {} : { sessionLostScriptIndex: lost.scriptIndex }),
      }),
    };
  } finally {
    await session.close();
    // FM2d: Browser を閉じた（RB-5: lease に返した）後に、factory の最新の状態と窓を持ち越しの口へ渡す（メモリの中だけ）。
    recordRunStageCarry(request.stageCarry, session.carry, auditStage, navigationCarry());
  }
}

/**
 * READ の確かめのジョブを実行する（流れはファイルの先頭）。Run の外の失敗（成果物を書けない `ArtifactWriteError`、予期しない例外）は、そのまま
 * reject する（ワーカーの流れが `classifyCliFailure` で `FAILED` にする）。
 */
export async function executeReadCheckRun(request: ReadCheckRunRequest, observer: ReadCheckRunObserver): Promise<ReadCheckRunOutcome> {
  const outputDirectory = resolve(request.config.output.directory);
  const writer = new ArtifactWriter({ urlSecretRedaction: true });
  const run = await startWorkerRun(outputDirectory, request.config.target.id, request.clock);
  if (run.kind !== 'STARTED') {
    return run;
  }
  const { runId, runDirectory, startedAt } = run;
  try {
    // 知らせの口の例外でも、監査中の印を離す（finally の `endWorkerRun`）。
    observer.onRunStarted({ runId, runDirectory });
    // T37a: 監査の段の状態は、ここで作って確かめの流れに渡す（ブラウザを閉じた後に、成果物に数を書くため）。登録した読み取りの手続きの呼び出しを通す。
    // FM2d: まとめて実行の段なら、前の段の 1 分の窓から始める。
    const jobAuditStage = jobContextFactoryOptions(request.authentication, request.now, 'REGISTERED', request.stageCarry?.serviceRequestWindowMs ?? []);
    // DEF-144: 止まるきっかけの違反の中身（最初の 1 件）。
    const violations: { first: JobSafetyViolation | null } = { first: null };
    // RCA-7（検索の確かめの設計書 2.2）: GET のフォームの組は、定義の READ と同じ手順（候補の確かめ・URL の組み立て・要求の判定・読み込み・DEF-136 の確かめ直し）で
    // 読む（新しい送り方を作らない）。組ごとに内部の定義を作り、人の定義の後に並べる（組の数が進み具合の分母）。
    const searchChecks = request.searchChecks ?? [];
    // REV-RCA の M-6: 読んでよい URL でない画面の組は、始める前に除く（守りが止めた組として残し、進み具合の分母 M に入れない）。
    const allowed = searchChecks.map((combo) => isReadUrlAllowed(pageUrlOf(combo.page), request.config, request.authentication));
    const formReads = searchChecks.map((combo, index) => (combo.kind === 'FORM' && allowed[index] === true ? formSearchReadCheckOf(combo, index) : null));
    // REV-RCA の I-4: ログインし直す前に戻された組を、最初に確かめる（フォームの組は定義の先頭へ、スクリプトの組は `check` が最初に動かす）。
    const bouncedKey = request.bouncedSearchCheckKey ?? null;
    const bouncedIndex = bouncedKey === null ? -1 : searchChecks.findIndex(({ key }) => key === bouncedKey);
    const bouncedFormRead = formReads[bouncedIndex] ?? null;
    // RCA-7: スクリプトの組（押下・入力）は、GET のフォームの組の後に、組ごとに画面を開いて動かす。
    const scriptCombos = searchChecks.flatMap((combo, index) => (combo.kind === 'SCRIPT' && allowed[index] === true ? [{ index, combo }] : []));
    const scriptEvidence = new Map<number, SearchCheckEvidence>();
    const notOpenedSearchReads = new Set<string>();
    const otherFormReads = formReads.flatMap((read) => (read === null || read === bouncedFormRead ? [] : [read]));
    const checked = await check(
      { ...request, readChecks: [...(bouncedFormRead === null ? [] : [bouncedFormRead]), ...request.readChecks, ...otherFormReads] },
      outputDirectory,
      observer,
      jobAuditStage,
      (violation) => {
        violations.first ??= violation;
      },
      new Set(formReads.flatMap((read) => (read === null ? [] : [read.readCheckId]))),
      request.readChecks.length + allowed.filter((entry) => entry).length,
      scriptCombos,
      scriptEvidence,
      bouncedKey,
      notOpenedSearchReads,
    );
    // DEF-143: ここから成果物を組み立てて書く段。入る前に 1 回だけ知らせる。
    observer.onFinalizing?.();
    const checks =request.readChecks.flatMap(({ readCheckId }) => {
      const evidence = checked.checks.get(readCheckId);
      return evidence === undefined ? [] : [evidence];
    });
    // RCA-7: 組の結果（`START` の順）。REV-RCA の I-4: 戻された組でまたログインが切れたら、2 回目の戻し（誤り）。
    const searchEvidence = searchChecks.map((combo, index): SearchCheckEvidence => {
      if (allowed[index] !== true) {
        return Object.freeze({
          ...searchCheckEvidenceBaseOf(combo), state: 'EXECUTED', result: SEARCH_CHECK_DETAIL_RESULTS.BLOCKED_BY_BEAKSIGHT, detail: 'BLOCKED_BY_BEAKSIGHT',
          httpStatus: null, reads: [],
        });
      }
      const read = formReads[index];
      const evidence = read === null || read === undefined ? undefined : checked.checks.get(read.readCheckId);
      if (combo.kind === 'FORM' && read !== null && read !== undefined && evidence !== undefined) {
        return formSearchCheckEvidenceOf(combo, evidence, combo.key === bouncedKey, notOpenedSearchReads.has(read.readCheckId));
      }
      const script = scriptEvidence.get(index);
      if (script !== undefined) {
        return script;
      }
      // 止まった後に残った組は、確かめなかった（理由はジョブの終わり方）。最後まで行ったのに結果のない組（内部の定義が結果を持たない）は、動かせなかった。
      return checked.endReason === 'COMPLETED'
        ? Object.freeze({ ...searchCheckEvidenceBaseOf(combo), state: 'EXECUTED', result: 'UNDETERMINED', detail: 'STATE_NOT_REBUILT', httpStatus: null, reads: [] })
        : Object.freeze({ ...searchCheckEvidenceBaseOf(combo), state: 'NOT_EXECUTED', reason: checked.endReason });
    });
    const base = { endReason: checked.endReason, checks, searchChecks: searchEvidence };
    // REV-RCA の I-4: セッションが切れたときに確かめていた組の鍵（フォームの組は、その内部の定義が切れの結果を持つ。スクリプトの組は、その位置）。
    const sessionLostSearchCheckKey = checked.endReason !== 'AUTH_SESSION_LOST'
      ? undefined
      : checked.sessionLostScriptIndex !== undefined
        ? searchChecks[checked.sessionLostScriptIndex]?.key
        : searchChecks.find((_combo, index) => {
          const read = formReads[index];
          const evidence = read === null || read === undefined ? undefined : checked.checks.get(read.readCheckId);
          return evidence?.state === 'EXECUTED' && evidence.detail === 'SESSION_LOST';
        })?.key;
    const { state } = jobAuditStage;
    const document: ReadEvidenceDocument = {
      schemaVersion: READ_EVIDENCE_ARTIFACT_SCHEMA_VERSION,
      jobId: request.jobId,
      runId,
      startedAt: formatCompactUtcTimestamp(startedAt, READ_CHECK_TIME_SUBJECT),
      finishedAt: formatCompactUtcTimestamp(request.clock(), READ_CHECK_TIME_SUBJECT),
      runStatus: readEvidenceRunStatusOf(base),
      ...base,
      ...(sessionLostSearchCheckKey === undefined ? {} : { sessionLostSearchCheckKey }),
      ...(checked.endReasonDetail === undefined || checked.endReasonDetail === null ? {} : { endReasonDetail: checked.endReasonDetail }),
      ...(state === null ? {} : { authentication: runAuthenticationSummaryOf(state) }),
      // DEF-138: セッションの切れで止まったときの証拠（組み立てられたときだけ）。
      ...(checked.sessionLoss === undefined || checked.sessionLoss === null ? {} : { sessionLoss: checked.sessionLoss }),
      // AS-b: 実効の監査の段の送信の扱い（どの扱いで確かめた結果か）。
      auditSendPolicy: auditSendPolicyOf(request.config),
      // DEF-144: 違反で止まったときだけ、違反の中身（種類・段・画面の path。値を持たない）。
      ...(checked.endReason === 'SAFETY_VIOLATION' && violations.first !== null ? { safetyViolation: violations.first } : {}),
    };
    await writer.writeReadEvidence(runDirectory, document);
    return {
      kind: 'RAN',
      runId,
      runDirectory,
      runStatus: document.runStatus,
      exitCode: EXIT_CODES[document.runStatus],
      summary: readEvidenceSummaryOf(document),
      endReason: document.endReason,
    };
  } finally {
    // 保存の状態は書かない（再開の対象にしない）。出力先のロックを離す。
    await endWorkerRun(run);
  }
}
