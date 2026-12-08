import type { BrowserContextFactory } from '../../browser/context-factory.js';
import { WorkContextFactory } from '../../browser/work-context-factory.js';
import type { AuditConfig } from '../../config/types.js';
import { classifyUrl } from '../../core/admission-policy.js';
import type { Clock } from '../../core/clock.js';
import type {
  EvidenceRecord,
  IncompleteReason,
  IncompleteReasonCode,
  PageAuditResult,
  RunRetryRecord,
} from '../../core/contracts.js';
import { watchEventLoopDelay, type DebugTimingLog } from '../../core/debug-timing.js';
import type { LinkDiscoveryEvidence, NormalizedHttpUrlEvidence, SessionLossEvidence } from '../../core/evidence-types.js';
import { isLaneNavigationPacer, navigationPacerForLane, NavigationPacerHaltedError, type NavigationPacer } from '../../crawl/navigation-pacer.js';
import { samplesByTemplate } from '../../core/crawl-sampling.js';
import type { SafetyLedger } from '../../safety/safety-ledger.js';
import { auditPageOutcomeOf, linkRecordEdgesOf } from '../audit-page-structure.js';
import { serviceUnauthorizedSessionLostDetailFor, sessionKeyLostDetailOf } from '../audit-stage-run.js';
import { AUTH_SESSION_LOST_SKIP_REASON, authSessionLostReason } from '../authenticated-run.js';
import type { CrawlFrontier, CrawlPageEdge, CrawlUrlEntry } from '../crawl-frontier.js';
import {
  SAFETY_VIOLATION_ABORT_REASON,
  acceptsAsSamenessReference,
  pageReferenceRecordOf,
  samenessDecisionHolds,
  templateSampleAmong,
  violationAbortedSamenessResultOf,
} from '../page-audit-plan.js';
import type { PageAuditorDependencies } from '../page-auditor.js';
import type { PageWorkId } from '../page-work.js';
import { PageWorkHalt } from '../page-work-halt.js';
import type { PageWorkClaim, PageWorkCommitOutcome, PageWorkRunOutcome, ScheduledPageWork } from '../page-work-scheduler.js';
import { PageWorkTimes } from '../page-work-times.js';
import { keepsRevisit, pageRevisitFactOf, readAgainAfterRevisit } from '../resume-revisit.js';
import { RunAuditMemory } from '../run-audit-memory.js';
import { createRunCheckpointPage } from '../run-checkpoint.js';
import type { RunCheckpointSession } from '../run-checkpoint-session.js';
import { SITE_UNAVAILABLE_RECHECK_DELAYS_MS, SITE_UNAVAILABLE_SKIP_REASON, slowedNavigationIntervalMs } from '../site-availability.js';
import type { TabOwnerStage } from '../tab-owner-stage.js';
import type { CrawlCheckpointRecord } from './crawl-checkpoint-record.js';
import { PageWorkLanes } from './page-work-lanes.js';
import { PageWorkQueue, type NextPageWork } from './page-work-queue.js';
import { PageWorkSamenessBoard, type PageWorkSameness } from './page-work-sameness.js';
import { storeRunPage, type RevisitCandidate } from './restored-run-pages.js';
import { foldSettledSafetyLedgers, type RunPageAudit, type RunPageAuditor, type RunProgress } from './run-progress.js';

// A-02: 点検の段（巡回のページの作業）の持ち主。PERF-02 の S8（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章・5 章）: 1 ページの輪を、
// 取得（claim）・実行・確定に分け、スケジューラ（`schedulePageWorks`）で動かす。取得と確定はこの輪の 1 つの owner で、確定は取った順（論理の順）。並列度の既定は 1。
// 状態（止める理由・終えたページの数・止めのきっかけ・減速・待ち行列より先の作業・DUP の口・レーン）は、このクラスの中だけで変わる。Run Coordinator の値
// （違反の確かめ・保存の頼み・知らせ・進み具合・1 ページの監査）は、口（`CrawlPageWorksPort`）で受ける。

/** クロールの上限の理由のコード（Run の理由に並べる順）。 */
export const CRAWL_LIMIT_REASON_CODES = Object.freeze([
  'MAX_PAGES_REACHED',
  'MAX_DEPTH_REACHED',
  'MAX_RUNTIME_REACHED',
] as const satisfies readonly IncompleteReasonCode[]);
export type CrawlLimitReasonCode = (typeof CRAWL_LIMIT_REASON_CODES)[number];

/** 再開のための保存を書けなかったため、監査しなかった URL の理由（中断した Run の再開の設計書 4.3）。 */
export const CHECKPOINT_WRITE_FAILED_SKIP_REASON: IncompleteReason = Object.freeze({ code: 'CHECKPOINT_WRITE_FAILED', detail: null });

/**
 * 止める印を受けたため、監査しなかった URL の理由（中断した Run の再開の設計書 4.6.1。R4b2）。SKIPPED のページにこの理由があれば、
 * Run の理由にも、同じ値を1件だけ加える（`#finalize`）。
 */
export const RUN_INTERRUPTED_SKIP_REASON: IncompleteReason = Object.freeze({ code: 'RUN_INTERRUPTED', detail: null });

/**
 * DEF-410（測りの記録の語）: 並べた点検の確定のときの照らしの条件（`DUP_DECISION` は DUP の決め、`INTERACTION_REUSE` は `interactionReuseHolds`、
 * `OPENED_REFUSALS` は `openedRefusalsHold`）。成り立たなかった物を `PAGE_WORK` の行に書く。
 */
const SAMENESS_CHECK_CONDITIONS = Object.freeze(['DUP_DECISION', 'INTERACTION_REUSE', 'OPENED_REFUSALS'] as const);
type SamenessCheckCondition = (typeof SAMENESS_CHECK_CONDITIONS)[number];

/** PERF-02 の S8: 点検の段の 1 つの作業の記録（取得で決め、実行と確定で読む）。 */
export interface PageWorkItem {
  readonly entry: CrawlUrlEntry;
  /** EV-5 の読み直しなら、その候補（ほかは `null`）。 */
  readonly revisiting: RevisitCandidate | null;
  /** この記録を、この実行で確かめ直した回数（0 なら 1 回目の試行）。 */
  readonly recheckCount: number;
  readonly rechecking: boolean;
  /** EV-5: 読み直しの前の結果の再試行の記録（読み直しを捨てるときに戻す）。 */
  readonly earlierRetries: readonly RunRetryRecord[];
  /** PERF-03 の S10: この作業の DUP の口の状態。 */
  readonly sameness: PageWorkSameness;
}

/**
 * PERF-02 の S8: 1 つの作業の実行の結果。PERF-03 の S6: その作業の Ledger（発行の順）と 401 の数は、作業の帰属（`WorkContextFactory`）から読む（Run 全体の
 * 登録の位置や数の差で読まない。ほかのレーンの作業の分が混ざらない）。
 */
export interface PageWorkRun {
  /** PERF-03 の S11: `null` は、止めた pacer に許可を断られて監査が例外で終わった作業（確定せずに捨てる）。 */
  readonly audit: RunPageAudit | null;
  /** PERF-03 の S11: この作業の間に、止めた pacer に読み込みの許可を断られたか（断られた作業は捨てる）。 */
  readonly haltRejected: boolean;
  readonly ledgers: readonly SafetyLedger[];
  readonly unauthorizedResponses: number;
  /** PERF-03 の S10: 実行したレーンと、実行を終えた時刻（ms。DTIME の `PAGE_WORK` の確定を待った ms）。 */
  readonly lane: number;
  readonly finishedAtMs: number;
  /** Q14: この作業の実行の間の event loop の遅れ（DTIME の `PAGE_WORK` の `counts` に足す。測りの記録が切なら `undefined`）。 */
  readonly eventLoopDelay: Readonly<Record<string, number>> | undefined;
}

/** 進み具合の事実のうち、点検の段が持つもの（`#reportProgress` が組み立てる。サイトへの負荷の制御の設計書 4.8）。 */
export interface PageWorkProgressFacts {
  readonly pagesFinished: number;
  readonly pagesDiscovered: number;
  readonly startedAtMs: number;
  readonly pageWorkTimes: Pick<PageWorkTimes<PageWorkItem>, 'snapshot'>;
}

/** 点検の段が出す知らせ（Run Coordinator の `RunNotice` の一部。形の説明は `RunNotice`）。 */
export type PageWorkNotice =
  | {
    readonly kind: 'SITE_UNAVAILABLE_SLOWDOWN';
    /** 新しい最小の間隔（ms）。 */
    readonly minIntervalMs: number;
  }
  | {
    readonly kind: 'AUTH_SESSION_LOST';
    /**
     * 捨てたページの URL（巡回の記録の、正規化した URL）。認証つきの Run の知らせなので、`#notify` が、URL の秘密の伏せ字
     * （`redactUrlSecrets`。userinfo と秘密に見える query の値。T25f）にかけてから渡す。
     */
    readonly url: string;
    /** DEF-138: セッションの切れの証拠（組み立てられたときだけ。値を持たない）。ワーカーが IPC の `AUTH_STATE` に載せる。 */
    readonly sessionLoss?: SessionLossEvidence;
  };

/** レーンの Page Auditor に渡す、点検の段の口（Run Coordinator が、ほかの依存と合わせて Page Auditor を作る）。 */
export type PageWorkLaneAuditorParts = Required<Pick<
  PageAuditorDependencies,
  | 'workContextFactory'
  | 'navigationPacer'
  | 'safetyViolationRecorded'
  | 'safetyViolationDetected'
  | 'acceptOpenedStructure'
  | 'releaseOpenedStructure'
  | 'acceptOpenedPress'
  | 'auditMemory'
>> & Pick<PageAuditorDependencies, 'tabContextOwner' | 'pageSameness' | 'desktopLinksRecorded'>;

/** 点検の段が使う、Run Coordinator の値と手続き（どれも Run の `progress` に結び付けたもの）。 */
export interface CrawlPageWorksPort {
  readonly clock: Clock;
  readonly debugTimingLog: DebugTimingLog;
  /** SWAP-2 B1: 引き継ぎの口（ない Run は `undefined`）。 */
  readonly handover: { requested(): boolean; taken(): void } | undefined;
  /** 認証つきの Run で、自動でログインし直すか（DEF-233 の 401 の判定）。 */
  readonly automatedRelogin: boolean;
  stopRequested(): boolean;
  /** Run の初めからの Ledger の違反の確かめ（`#safetyViolationRecorded(progress)`。止めたことを記録する）。 */
  safetyViolationRecorded(): boolean;
  /** Run の初めからの Ledger の違反の確かめ（`#detectSafetyViolation(progress)`。止めたことは記録しない）。 */
  detectSafetyViolation(): boolean;
  detectSafetyViolationIn(ledgers: readonly SafetyLedger[]): boolean;
  safetyViolationRecordedIn(ledgers: readonly SafetyLedger[]): boolean;
  /** 保存を頼む（失敗なら Run の理由を加えて偽）。 */
  requestCheckpoint(save: () => Promise<void>): Promise<boolean>;
  /** 状態を保存する（結果は `CrawlCheckpointRecord` に記録する）。 */
  saveState(): Promise<void>;
  notify(notice: PageWorkNotice): void;
  reportProgress(facts: PageWorkProgressFacts, currentPageUrl?: string): void;
  waitBeforeRecheck(url: NormalizedHttpUrlEvidence, delayMs: number, attempt: number, runtimeLimitReached: () => boolean): Promise<boolean>;
  /** 1 ページの監査（再試行を含む `#auditWithRetry`）。 */
  auditWithRetry(
    auditor: RunPageAuditor,
    entry: CrawlUrlEntry,
    nextPageFollows: (evidence: readonly EvidenceRecord[]) => boolean,
    revisit: number | null,
    /** P23: レーンを結果より先に空ける口（Page Auditor の `PageAuditAttempt.releaseLane`）。省略は空けない。 */
    releaseLane?: () => void,
  ): Promise<RunPageAudit>;
  /**
   * DEF-236: このページの Evidence の Desktop の Link に、これから監査する URL（巡回の記録にない、深さの上限の中の、読める URL）があるか（待ち行列が空のとき）。
   */
  linksToNewPage(entry: CrawlUrlEntry, evidence: readonly EvidenceRecord[], knownUrls: ReadonlySet<string>): boolean;
  /** 点検の範囲の中の URL か（WSO）。 */
  inPageScope(url: string): boolean;
  createLaneAuditor(parts: PageWorkLaneAuditorParts): RunPageAuditor;
}

/**
 * PERF-AUTH T8: 段の持ち主（`TabOwnerStage`）のうち、点検の段が使うもの（持ち主のタブの口の型は、Page Auditor の口の型で受ける。Playwright の型を
 * この部品に持ち込まない）。
 */
export type PageWorkTabStage = Pick<TabOwnerStage<never, never>, 'pacer' | 'ensureOpen' | 'close' | 'readSessionKey'> & {
  readonly owner: NonNullable<PageAuditorDependencies['tabContextOwner']>;
};

/** `CrawlPageWorks` を作る値。 */
export interface CrawlPageWorksInput {
  readonly config: AuditConfig;
  readonly factory: BrowserContextFactory;
  readonly progress: RunProgress;
  readonly frontier: CrawlFrontier;
  readonly record: CrawlCheckpointRecord;
  /** 保存のセッション（なければ `null`。保存しない）。 */
  readonly checkpointSession: Pick<RunCheckpointSession, 'savePage'> | null;
  /** 再開の入力の、終わったページの数（新しい Run では 0）。 */
  readonly finishedBefore: number;
  /** 残す結果に付ける、この実行の番号（`executions` の添字。SWAP-3）。 */
  readonly executionIndex: number;
  /** 前の実行で止まるきっかけになったページの URL（サイトが応答しないときに Run を止める設計書 3.2.1）。 */
  readonly previousTriggerUrls: ReadonlySet<string>;
  /** EV-5: 時間切れの後の再開か（終えたページを先に読み直す）。 */
  readonly revisitsPages: boolean;
  /** 再開した Run か（開いた状態の構造の鍵の持ち主を保存から作り直す）。 */
  readonly resumed: boolean;
  /** この実行の、pacer の最小の間隔の始めの値（DEF-338 の M-6）。 */
  readonly startingMinIntervalMs: number;
  readonly startedAtMs: number;
  readonly parallelism: number;
  /** PERF-AUTH T8: 段の持ち主（認証つきの P≥2 だけ。ほかは `null`）。 */
  readonly tabStage: PageWorkTabStage | null;
  /** WSO: 「チェックした画面だけ」の点検か（DUP の口を渡さない）。 */
  readonly pageScoped: boolean;
  readonly excludedCrawlCandidate: (url: string) => boolean;
  readonly port: CrawlPageWorksPort;
}

/** L14 の後の段（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6.1）: Run の時間の上限は、利用者が指定したときだけ確かめる。 */
export function runtimeLimitReached(config: AuditConfig, startedAtMs: number, now: () => number): boolean {
  const { maxRuntimeMs } = config.crawl;
  return maxRuntimeMs !== undefined && now() - startedAtMs >= maxRuntimeMs;
}

/**
 * PERF-03 の S7（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: 作業の覚え（`RunAuditMemory`）と開いた状態の予約（`CrawlFrontier`）を
 * 決着させる。
 * - 確定（結果を残す作業）は、Run に残る Evidence（I-3: Interaction の記録を残す範囲）を渡す。読み直しなら、置き換える前の Interaction の記録も外す。
 * - `DISCARD`（DEF-330: 不調・切れ・捨てる読み直し）は、FRET・通知の鍵だけを今の直列と同じく確定し、Interaction の記録と開いた状態の予約を外す。
 * - `RELEASE`（DUP の作り直し・捨てる作業）は、どれも外す。
 * 外した構造を「見た」とした、ほかの作業の Interaction の記録も外す（DEF-330）。
 */
const settlePageWorkReservations = (
  owners: { readonly memory: RunAuditMemory; readonly frontier: Pick<CrawlFrontier, 'confirmOpenedReservations' | 'releaseOpenedReservations' | 'holdsOpenedStructure'> },
  work: PageWorkId,
  settlement: { readonly keptEvidence: readonly EvidenceRecord[] } | 'DISCARD' | 'RELEASE',
): void => {
  if (settlement === 'RELEASE') {
    owners.memory.release(work);
  } else if (settlement === 'DISCARD') {
    owners.memory.confirm(work, () => false);
  } else {
    // DEF-330: 記録した時点より前に外された構造を「見た」とした記録も残さない。
    const kept = new Set(settlement.keptEvidence.flatMap((record) => (
      record.type === 'interaction' && record.payload.openedState?.status === 'SAME_STRUCTURE_SEEN'
        && !owners.frontier.holdsOpenedStructure(record.payload.openedState.structureKey) ? [] : [record.evidenceId])));
    owners.memory.confirm(work, (evidenceId) => kept.has(evidenceId));
    if (work.revisit !== null) {
      owners.memory.forgetEarlierInteractionsOfPage(work);
    }
    owners.memory.forgetSeenStructures(owners.frontier.confirmOpenedReservations(work));
    return;
  }
  owners.memory.forgetSeenStructures(owners.frontier.releaseOpenedReservations(work));
};

/**
 * P25（入口の画面の先入れ）: 入口の画面（この実行の始めの作業）の Desktop の Link の辺を、確定の前に待ち行列に入れた状態。
 * - `OPEN`: 入口の画面を確定していない。`KEPT`: 入口の画面の結果を残した。`DROPPED`: 入口の画面を確定せずに捨てた（ほかの作業の止めで。取り直す）。
 *   `WITHDRAWN`: 入口の画面を SKIPPED にしたので、先入れを取り消した（先入れした URL の記録はない）。
 */
interface EarlyEntry {
  readonly work: PageWorkId;
  readonly item: PageWorkItem;
  readonly wake: () => void;
  /** 先入れで作った URL の記録の URL。 */
  readonly children: Set<string>;
  /**
   * 先入れの間（入口の画面の確定の前）に始めた、その URL の作業。確定の前の扱いを決めるのは、この作業だけ（取り消した後や、取り直しで始めた同じ URL の作業は、
   * 今どおり確定する）。
   */
  readonly childItems: Set<PageWorkItem>;
  state: 'OPEN' | 'KEPT' | 'DROPPED' | 'WITHDRAWN';
  /** 先入れをしたか（1 回だけ）。 */
  added: boolean;
  /** 入口の画面の作業が Run を止めたか（halt。違反・不調・セッションの切れ）。 */
  halted: boolean;
}

/**
 * 点検の段の持ち主（A-02 で Run Coordinator の `#crawl` から分けた）。取得（`claim`）・実行（`run`）・確定（`commit`）をスケジューラに渡す。
 * 並列度が 2 以上で、ある作業がサイトの不調・違反・セッションの切れを見つけたら（どのレーンでも）、Run の印を立てて Run で 1 つの pacer を止める（PERF-03 の S11。
 * 設計書 6 章。`PageWorkHalt`）。
 */
export class CrawlPageWorks {
  readonly #config: AuditConfig;
  readonly #factory: BrowserContextFactory;
  readonly #progress: RunProgress;
  readonly #frontier: CrawlFrontier;
  readonly #record: CrawlCheckpointRecord;
  readonly #checkpointSession: Pick<RunCheckpointSession, 'savePage'> | null;
  readonly #executionIndex: number;
  readonly #previousTriggerUrls: ReadonlySet<string>;
  readonly #startedAtMs: number;
  readonly #parallelism: number;
  readonly #tabStage: PageWorkTabStage | null;
  readonly #pageScoped: boolean;
  readonly #excludedCrawlCandidate: (url: string) => boolean;
  readonly #port: CrawlPageWorksPort;
  /**
   * PERF-03 の S7: Page Auditor はレーンごとに 1 つ。FRET の押した鍵と通知の枠の digest は、Run で 1 つの共有の覚えを全レーンに注入し、開いた状態の構造の鍵と押す組は、
   * 巡回の記録に作業ごとの予約として受け付ける（どちらも確定の口で確定し、DUP の作り直しで外す）。DEF-330 の I-1: 「見た」構造の証拠を持つ画面と、まだ列に残る
   * 読み直しの画面を、覚えが聞く。
   */
  readonly #auditMemory: RunAuditMemory;
  readonly #sameness: PageWorkSamenessBoard;
  /**
   * PERF-03 の S11（設計書 6 章）: 止めた pacer に許可を断られた作業と、同じ止めの中で 2 つ目に不調を見つけた作業は、確定せずに捨てる（`AUDITING` のまま取った順に
   * 残し、確かめ直しで通った後に待ち行列より先に取り直す）。確かめ直しはきっかけの作業だけ。印は、止めの中のすべての作業が確定するか捨てられた後の取得で外す。
   * PERF-06 の D7: 止めの制御は操作のさがしと共通の部品（`PageWorkHalt`）。
   */
  readonly #halt: PageWorkHalt<CrawlUrlEntry>;
  /** レーンの Page Auditor に渡す pacer（並列度が 2 以上なら、止めた pacer に許可を断られたレーンを覚える包み。P=1 は Run で 1 つの pacer そのもの）。 */
  readonly #haltTrackingPacer: NavigationPacer;
  readonly #lanes: PageWorkLanes<RunPageAuditor>;
  /** PERF-AUTH T8（設計書 2 章・4 章）: 段の持ち主で読む段の止め（違反・切れ・不調）で、最初に止めた作業（ほかの確定していない作業はすべて捨てる）。 */
  #haltTrigger: PageWorkItem | null = null;
  /** 新しいページを始めない理由。決まった後の URL は、すべてこの理由の SKIPPED にする。 */
  #stopReason: IncompleteReason | null = null;
  /** 監査を終えたページの数（進み具合の事実。サイトへの負荷の制御の設計書 4.8）。再開のときは、再開の前に終わったページを含める。 */
  #pagesFinished: number;
  /** SWAP-2 B1: この実行で 1 ページ以上終えたかを見る、この実行の始めの数。 */
  readonly #finishedBeforeExecution: number;
  /** DEF-332: この実行の、画面の作業の時間（進み具合の事実）。 */
  readonly #times: PageWorkTimes<PageWorkItem>;
  readonly #queue: PageWorkQueue;
  /**
   * この実行の、pacer の今の最小の間隔（設計書 3.6.2。確かめ直しで通るたびに、`SITE_UNAVAILABLE_SLOWDOWN_FACTOR` 倍にする。上限は設定の
   * `SITE_UNAVAILABLE_SLOWDOWN_MAX_FACTOR` 倍）。この実行の間だけで、保存しない。間隔の意味の owner は pacer のまま（ここは倍率の規則だけを持つ）。
   */
  #slowedMinIntervalMs: number;
  /** 再開した Run か（P25: 入口の画面の先入れをしない）。 */
  readonly #resumed: boolean;
  /** P25: この実行の始めの作業を実行したか（先入れの対象を決めたか）。 */
  #earlyDecided = false;
  /** P25: 入口の画面の先入れ（この実行の始めの作業が対象のときだけ）。 */
  #early: EarlyEntry | null = null;

  constructor(input: CrawlPageWorksInput) {
    this.#config = input.config;
    this.#factory = input.factory;
    this.#progress = input.progress;
    this.#frontier = input.frontier;
    this.#record = input.record;
    this.#checkpointSession = input.checkpointSession;
    this.#executionIndex = input.executionIndex;
    this.#previousTriggerUrls = input.previousTriggerUrls;
    this.#startedAtMs = input.startedAtMs;
    this.#parallelism = input.parallelism;
    this.#tabStage = input.tabStage;
    this.#pageScoped = input.pageScoped;
    this.#excludedCrawlCandidate = input.excludedCrawlCandidate;
    this.#port = input.port;
    this.#resumed = input.resumed;
    const frontier = input.frontier;
    // 設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3: 同じ型の画面は 1 件だけ詳しく点検する Run は、型の印の見本を、記録したページから決める（再開でも
    // ページの記録から作り直す）。
    const progress = input.progress;
    this.#sameness = new PageWorkSamenessBoard(
      () => frontier.pageReferences(),
      samplesByTemplate(input.config.crawl) ? (mark) => templateSampleAmong(progress.pages.summaries(), mark) : null,
    );
    this.#auditMemory = new RunAuditMemory({
      ownersOf: (structureKey) => frontier.openedStructureOwners(structureKey),
      rereadPending: (pageId) => this.#queue.rereadPending(pageId),
    });
    const stagePacer = input.tabStage?.pacer ?? input.progress.navigationPacer;
    this.#halt = new PageWorkHalt<CrawlUrlEntry>(input.parallelism, stagePacer);
    this.#haltTrackingPacer = this.#halt.trackingPacer(stagePacer);
    this.#lanes = new PageWorkLanes((lane) => input.port.createLaneAuditor(this.#laneAuditorParts(lane)));
    this.#pagesFinished = input.finishedBefore;
    this.#times = new PageWorkTimes<PageWorkItem>(() => input.port.clock.now());
    this.#slowedMinIntervalMs = input.startingMinIntervalMs;
    this.#queue = new PageWorkQueue({
      revisitsPages: input.revisitsPages,
      entries: frontier.entries(),
      revisits: input.progress.revisits,
      revisited: (pageId) => input.record.hasRevisited(pageId),
    });
    // DEF-328: 再開の後も、確かめた候補の結果を使う（保存済みの確定した画面の記録から覚えを作り直す。この後に読み直す画面の記録は使わない）。
    // DEF-330: 開いた状態の鍵の持ち主も、保存済みの画面の記録から作り直す（読み直す画面が持ち主の「見た」構造の記録は使わない）。
    const reread = this.#queue.rereadPages();
    if (input.resumed) {
      frontier.adoptOpenedStructureOwners(input.progress.openedStructureOwners);
    }
    this.#auditMemory.adoptSavedInteractions(
      input.progress.interactionReuses,
      reread.urls,
      (structureKey) => [...frontier.openedStructureOwners(structureKey)].some((owner) => !reread.pageIds.has(owner)),
    );
    this.#finishedBeforeExecution = this.#pagesFinished;
  }

  /** PERF-AUTH T8（設計書 1 章）: 段の持ち主を開く（開いていれば何もしない）。持ち主のない段は `null`（待たない）。 */
  openTabStage(): Promise<void> | null {
    return this.#tabStage === null ? null : this.#tabStage.ensureOpen();
  }

  /**
   * DEF-320: 持ち主を閉じる。違反で Guard が持ち主の Context を無効にした後は、閉じる処理が無効化の誤りで断られる（Context は Guard が閉じた）ので、その誤りでは
   * 巡回を止めない（違反の止めの道に乗せる）。違反のないときの誤りは今どおり投げる。
   */
  async closeTabStage(): Promise<void> {
    try {
      await this.#tabStage?.close();
    } catch (error) {
      if (!this.#port.detectSafetyViolationIn(this.#progress.safetyLedgers)) {
        throw error;
      }
    }
  }

  runtimeLimitReached(): boolean {
    return runtimeLimitReached(this.#config, this.#startedAtMs, () => this.#port.clock.now());
  }

  #pageLimitReached(): boolean {
    const { maxPages } = this.#config.crawl;
    return maxPages !== undefined && this.#record.pagesStarted >= maxPages;
  }

  #progressFacts(): PageWorkProgressFacts {
    return { pagesFinished: this.#pagesFinished, pagesDiscovered: this.#frontier.discoveredCount, startedAtMs: this.#startedAtMs, pageWorkTimes: this.#times };
  }

  /** レーンの Page Auditor に渡す、点検の段の口（そのレーンの今の作業に結び付く）。 */
  #laneAuditorParts(lane: number): PageWorkLaneAuditorParts {
    const frontier = this.#frontier;
    return {
      // PERF-03 の S6: このレーンの今の作業の帰属（Context の作成と pacer のレーン）。
      workContextFactory: () => this.#lanes.factoryOf(lane),
      // metadata の取得と同じ、Run で1つの pacer（サイトへの負荷の制御の設計書 4.1）。PERF-03 の S11: 断られたレーンを覚える包み。
      navigationPacer: this.#haltTrackingPacer,
      // PERF-AUTH T8: 認証つきの P≥2 は、段の持ち主のタブで読む（Context を作らない）。
      ...(this.#tabStage === null ? {} : { tabContextOwner: this.#tabStage.owner }),
      // ページの中（次のビューポート、幅の走査の次の幅、Interaction の次の候補の前）の確かめ。今のページで作った Ledger を調べる
      // （それより前の Ledger は、ページを始める前に調べた）。PERF-03 の S6: このレーンの作業の帰属の Ledger。
      safetyViolationRecorded: () => this.#port.safetyViolationRecordedIn(this.#lanes.factoryOf(lane).safetyLedgers()),
      // DEF-236 の修正: 次の読み込みの前に見せたまま待つかを決める確かめ。同じ Ledger を調べるが、止めたことは記録しない。
      safetyViolationDetected: () => this.#port.detectSafetyViolationIn(this.#lanes.factoryOf(lane).safetyLedgers()),
      // COV-4 の区切り 3: 開いた状態の構造の鍵を、Run の巡回の記録（checkpoint に残る）で 1 回だけ受け付ける（PERF-03 の S7: このレーンの作業の予約）。
      acceptOpenedStructure: (structureKey) => frontier.acceptOpenedStructure(structureKey, this.#lanes.workOf(lane)),
      // M-3: 記録を残さずに終わった確かめの鍵を外す（その構造を「見た」とした記録も使い回さない）。
      releaseOpenedStructure: (structureKey) => {
        if (frontier.releaseOpenedStructure(structureKey, this.#lanes.workOf(lane))) {
          this.#auditMemory.forgetSeenStructures(new Set([structureKey]));
        }
      },
      // COV-4 の区切り 3（入れ子の開いた状態）: 開いた状態の中で押した組も、巡回の記録（checkpoint に残る）で 1 回だけ受け付ける（同じく予約）。
      acceptOpenedPress: (press) => frontier.acceptOpenedPress(press, this.#lanes.workOf(lane)),
      // PERF-03 の S7: Run で 1 つの共有の覚えの、このレーンの口。
      // DEF-327: 止めの中では、前の作業の確かめを待たない（M-3: 利用者の停止では、今の画面を最後まで行うので待ち続ける）。
      auditMemory: this.#auditMemory.claimsFor(() => this.#lanes.workOf(lane), () => this.#halt.halted),
      // DUP: レーンの Page Auditor に渡す DUP の口（そのレーンの今の作業の状態に聞く。WSO では渡さない）。
      ...(this.#pageScoped ? {} : { pageSameness: this.#sameness.port(lane) }),
      // P25: 入口の画面の Desktop の Link の記録の知らせ（このレーンの今の作業が入口の画面のときだけ、辺を先に入れる）。
      desktopLinksRecorded: (links) => this.#addEarlyEdges(lane, links),
    };
  }

  /**
   * 新しいページを始めない今の理由（違反と引き継ぎを除く）。次のページを始める前に、毎回、保存の失敗（中断した Run の再開の設計書 4.3）、サイトの不調
   * （この実行で不調を検知した。サイトが応答しないときに Run を止める設計書 3.2）、セッションの切れ、ページ数（EV-5: 読み直しは数えない）、実行時間、止める印
   * （中断した Run の再開の設計書 4.6.1）の順に確かめる（同時に当てはまる場合は、前のものの理由にする）。
   */
  #currentStopReason(newPage: boolean): IncompleteReason | null {
    if (this.#record.failed) {
      return CHECKPOINT_WRITE_FAILED_SKIP_REASON;
    }
    if (this.#progress.siteUnavailableDetail !== null) {
      return SITE_UNAVAILABLE_SKIP_REASON;
    }
    if (this.#progress.authSessionLostDetail !== null) {
      return AUTH_SESSION_LOST_SKIP_REASON;
      // LZ-3c: 承認したサービスの Origin への要求の上限で次のページを始めない分岐（前の T35c）は、L11 から届かない（上限がない）ので捨てた。
    }
    if (newPage && this.#pageLimitReached()) {
      return crawlLimitReason('MAX_PAGES_REACHED');
    }
    if (this.runtimeLimitReached()) {
      return crawlLimitReason('MAX_RUNTIME_REACHED');
    }
    return this.#port.stopRequested() ? RUN_INTERRUPTED_SKIP_REASON : null;
  }

  /**
   * SWAP-2 B1: 引き継ぎを受けてよい画面の区切りか（実行中の作業の有無は見ない）。1 つでも欠ければ、求められていても今のまま進む。
   * pacer の止め（halt）の中では呼ばない（取得の口が先に返す）。捨てた作業の取り直しも、不調の片付けの続きなので先に終える。
   */
  #acceptsHandover(): boolean {
    return this.#port.handover?.requested() === true
      && this.#checkpointSession !== null
      && this.#pagesFinished > this.#finishedBeforeExecution
      && this.#stopReason === null
      && this.#currentStopReason(true) === null
      && !this.#queue.hasSerialWork
      && !this.#halt.hasDropped
      && !this.#progress.navigationSlowed()
      && this.#frontier.entries().some(({ state }) => state === 'QUEUED')
      && !this.#port.detectSafetyViolation();
  }

  /** 取得: 始めない理由の確かめ・待ち行列の取り出し・`AUDITING` への印を、await を挟まずに続けて行う。始めない記録は、ここで SKIPPED にして次を取る。 */
  claim(): PageWorkClaim<PageWorkItem> | undefined {
    if (this.#halt.worksInFlight > 0 && this.#queue.hasSerialWork) {
      return undefined;
    }
    // PERF-03 の S11: 止めの中の作業がすべて確定するか捨てられたら、印を外す（この後は、きっかけの作業の確定が決めた確かめ直しか、止める理由の SKIPPED）。
    if (!this.#halt.admitsClaim()) {
      return undefined;
    }
    this.#haltTrigger = null;
    // SWAP-2 B1: 引き継ぎを受けてよければ、新しく取らずに実行中の作業を確定させてから見直し（その間に条件が崩れれば今のまま進む）、0 なら今の中断の道で終える。
    if (this.#acceptsHandover()) {
      if (this.#halt.worksInFlight > 0) {
        return undefined;
      }
      this.#stopReason = RUN_INTERRUPTED_SKIP_REASON;
      this.#port.handover?.taken();
    }
    for (let next = this.#nextEntry(); next !== undefined; next = this.#nextEntry()) {
      const claimed = this.#claimEntry(next);
      if (claimed !== undefined) {
        this.#halt.claimed(claimed.item.revisiting !== null || claimed.item.rechecking);
        return claimed;
      }
    }
    return undefined;
  }

  #nextEntry(): NextPageWork | undefined {
    return this.#queue.next(() => this.#halt.takeDropped(), () => this.#frontier.next());
  }

  /** 取り出した記録を始めるか決め、始めるなら印を付けて作業にする（始めないなら `undefined`）。 */
  #claimEntry(next: NextPageWork): PageWorkClaim<PageWorkItem> | undefined {
    // EV-5: 読み直すページ（終えたページ）は、止める理由があれば、記録を変えずに飛ばす（前の結果のまま）。ページ数の上限は、新しいページの数なので見ない。
    // PERF-03 の S11: 捨てた作業の取り直しも、止める理由があれば記録を変えない（`AUDITING` のまま。再開で読み直す。S10 の捨て方と同じ）。
    const { entry, revisiting, reclaimed } = next;
    const progress = this.#progress;
    // この記録を、この実行で何回確かめ直したか（0 なら 1 回目の試行）。1 回以上なら、待った後の確かめ直し（`requeueForRecheck` で
    // `AUDITING` に戻してある）。
    const recheckCount = this.#queue.recheckCountOf(entry.url);
    const rechecking = recheckCount > 0;
    // 違反を検出した後は、新しいページを始めない（Task 19 の前の整理の設計書 4.5）。ページを始める前に、Run の間に作ったすべての
    // Ledger を調べる。違反の後の URL は、保存の失敗と上限より先に、理由 `SAFETY_VIOLATION_ABORT` の SKIPPED にする。
    // fix round 1（I-1）: 取り直さない捨てた作業は、記録を `AUDITING` のまま（再開で読み直す）にし、結果の理由だけを直列と同じにする。
    const skipEntry = (reason: IncompleteReason): undefined => {
      if (reclaimed) {
        progress.unreclaimedWorkReasons.set(entry.url, reason);
      } else if (revisiting === null) {
        this.#frontier.markSkipped(entry.url, reason);
      }
      return undefined;
    };
    if (this.#stopReason === null && this.#port.safetyViolationRecorded()) {
      return skipEntry(SAFETY_VIOLATION_ABORT_REASON);
    }
    // ページについては、止める印をここでだけ確かめる（今のページは、再試行を含めて最後まで行う。robots.txt と sitemap.xml は取得の段で確かめる）。
    this.#stopReason ??= this.#currentStopReason(revisiting === null);
    if (this.#stopReason !== null) {
      return skipEntry(this.#stopReason);
    }
    // EV-5: 読み直しは、新しいページとして数えない（ページ数の上限と進み具合）。前の結果の再試行の記録は、読み直しを残すときに消す（捨てるときは戻す）。
    const earlierRetries = revisiting === null ? [] : progress.retries.filter(({ url }) => url === entry.url);
    if (revisiting === null) {
      this.#record.startPage(entry.url);
    } else {
      removeRetryRecordsOf(progress.retries, entry.url);
    }
    // DUP: 読み直しは前の深さのまま（軽い点検は軽い点検のまま）。PERF-03 の S10: 口の状態は作業ごとに作り、取った順に並べる。
    // 設計書 2.3: 開始の URL（深さ 0）は、型の見本で代表しない。
    const sameness = this.#sameness.claim(revisiting?.previousDepth ?? null, entry.depth > 0);
    // 確かめ直しの記録は、捨てたときに `AUDITING` に戻してある（`requeueForRecheck`）。
    if (revisiting !== null) {
      this.#frontier.reopenForRevisit(entry.url);
      this.#port.reportProgress(this.#progressFacts(), entry.url);
    } else if (!rechecking) {
      // PERF-03 の S11: 捨てた作業の取り直しは、`AUDITING` のまま。
      if (!reclaimed) {
        this.#frontier.markAuditing(entry.url);
      }
      // L0: 始めたページの URL を知らせる（止まったページが、最後の進み具合の記録に残る）。
      this.#port.reportProgress(this.#progressFacts(), entry.url);
    }
    const item: PageWorkItem = { entry, revisiting, recheckCount, rechecking, earlierRetries, sameness };
    // P25: 先入れで入った URL を、入口の画面の確定の前に始めた。
    if (this.#early?.state === 'OPEN' && this.#early.children.has(entry.url)) {
      this.#early.childItems.add(item);
    }
    return { pageId: entry.pageId, revisit: revisiting?.revisitIndex ?? null, item };
  }

  /**
   * 実行: 1 ページの監査（再試行を含む `#auditWithRetry` まで）。共有の状態には書かない（確定で書く）。
   * P23: 並列（P≥2）で段の持ち主のない段は、最後のビューポートの page が離れたら、閉じる前の待ちの間にレーンを空ける（`releaseLane`）。その後は、このレーンの
   * 許可と halt の覚えを読まない（次の作業の物になる）。この作業の止めの判断と結果は、今どおり閉じ終えた後の監査の結果で行う。
   */
  async run({ id, item }: ScheduledPageWork<PageWorkItem>, lane: number, releaseLane: () => void, wake: () => void = () => undefined): Promise<PageWorkRunOutcome<PageWorkRun>> {
    const progress = this.#progress;
    const tabStage = this.#tabStage;
    // P25: この実行の始めの作業（入口の画面）だけ、Desktop の Link を記録した時点で辺を待ち行列に入れ、ほかのレーンを始める（`#addEarlyEdges`）。
    if (!this.#earlyDecided) {
      this.#earlyDecided = true;
      if (this.#parallelism >= 2 && tabStage === null && item.revisiting === null && !item.rechecking && !this.#resumed && this.#finishedBeforeExecution === 0) {
        this.#early = { work: id, item, wake, children: new Set(), childItems: new Set(), state: 'OPEN', added: false, halted: false };
      }
    }
    const lanePacer = navigationPacerForLane(progress.navigationPacer, () => lane);
    // P23: レーンを空けたときの、このレーンの halt の断りの覚え（空けた後は読み込まないので、変わらない）。空けていなければ `null`。
    let rejectedAtRelease: boolean | null = null;
    const releaseLaneEarly = this.#parallelism >= 2 && tabStage === null
      ? (): void => {
        if (rejectedAtRelease === null) {
          rejectedAtRelease = this.#halt.rejected(lane);
          lanePacer.releaseNavigationPermit();
          releaseLane();
        }
      }
      : undefined;
    // DEF-332: 画面の作業の時間（読み直しは、残りの画面ではない）。
    this.#times.start(item, item.revisiting === null);
    // PERF-03 の S10: このレーンの DUP の口が聞く作業の状態（作り直しの試行は、決めを戻してから始める）。
    this.#sameness.startLane(lane, item.sameness);
    // PERF-03 の S6・S7: この作業の帰属（このレーンの Page Auditor が作る Context の Ledger・401・送った時刻のレーン）と、覚え・予約に使う作業。
    const workFactory = new WorkContextFactory(this.#factory, lane);
    this.#lanes.start(lane, id, workFactory);
    this.#halt.startLane(lane);
    // Q14（監査 C-04）: この作業の実行の間の event loop の遅れ（測りの記録が切なら何もしない）。
    const loopDelay = watchEventLoopDelay(this.#port.debugTimingLog);
    try {
      // PERF-AUTH T8: halt で閉じた後に段が続く（不調の確かめ直し）なら、持ち主を開き直す（段の始めに開いていれば何もしない）。
      if (tabStage !== null) {
        await tabStage.ensureOpen();
      }
      // SLIM（設計書 `2026-11-25-beaksight-discovery-input-check-slim-design.md` 2.3 (a)）: 測りの記録を 1 ページごとに書き出す（前のページの行。最後のページの行は
      // Run の終わりの `flush`。切なら何もしない）。
      await this.#port.debugTimingLog.flush();
      let audit: RunPageAudit | null;
      try {
        audit = await this.#auditPageWork(this.#lanes.auditorOf(lane), item, releaseLaneEarly);
      } catch (error) {
        // PERF-03 の S11: 止めた pacer に許可を断られて監査が例外で終わった作業は、結果なしで返す（確定の口が捨てる）。ほかの例外は今どおり投げる。
        if (!(rejectedAtRelease === null ? this.#halt.isHaltRefusal(error, lane) : error instanceof NavigationPacerHaltedError || rejectedAtRelease)) {
          throw error;
        }
        audit = null;
      }
      const ledgers = workFactory.safetyLedgers();
      // DEF-320: 段の持ち主で読む段は、どの作業の Ledger にもない違反（持ち主の Context の Ledger。どのタブで起きたか分からない要求）も、見つけた作業が止める
      // （その作業が止めの中で最初に止めた作業になり、ほかの確定していない作業は確定せずに捨てる）。どのタブか分かる違反は、そのタブの作業の Ledger にある。
      // REV-PARALLEL の I-2: 見るのは、どの作業にも帰属しない Ledger だけ（ほかの作業のタブの Ledger の違反は、その作業が自分の違反として止める）。
      const ownerContextViolated = (): boolean => tabStage !== null
        && progress.safetyLedgers.some((ledger) => ledger.snapshot().invariantViolationCount > 0 && !this.#lanes.ownsLedger(ledger));
      // PERF-03 の S11（設計書 6 章）: この作業がサイトの不調・違反・セッションの切れを見つけたら、すぐに Run の印を立てて pacer を止める（ほかのレーンの
      // 次の読み込みを送らない）。
      // DEF-338（設計書 2 章の 4）: 不調（429・503 などの応答を含む）を見つけたら、この実行の残り（確かめ直しから）は、画面の中も含めて Run 全体で間隔を空ける。
      if (audit !== null && audit.siteUnavailableDetail !== null && isLaneNavigationPacer(progress.navigationPacer)) {
        progress.navigationPacer.useRunWideInterval();
      }
      // PERF-AUTH T8（設計書 2 章・4 章）: 段の持ち主で読む段は、止めると持ち主を閉じる（Context ごと全タブを止める）。止めていなければ、作業の終わりに持ち主の
      // Context の状態を読み、鍵の消失を早く見つける（サイトへの要求は出さない。消えていれば止める。切れの判定は確定の口の `sessionKeyLostDetailOf`）。
      if (
        audit !== null && (
          audit.siteUnavailableDetail !== null
          || (audit.authSessionLostDetail ?? null) !== null
          || ledgers.some((ledger) => ledger.snapshot().invariantViolationCount > 0)
          || ownerContextViolated()
        )
      ) {
        const closing = this.#haltWork(item);
        if (closing !== null) {
          await closing;
        }
      } else if (audit !== null && tabStage !== null && !this.#halt.halted && await tabStage.readSessionKey() === 'LOST') {
        await this.#haltWork(item);
      }
      // DEF-233: このページの間に受けた、承認したサービスの Origin からの 401 の数（PERF-03 の S6: 作業の帰属の数）。
      return {
        kind: 'FINISHED',
        result: {
          audit,
          haltRejected: audit === null || (rejectedAtRelease ?? this.#halt.rejected(lane)),
          ledgers,
          unauthorizedResponses: workFactory.serviceUnauthorizedResponseCount(),
          lane,
          finishedAtMs: this.#port.clock.now(),
          eventLoopDelay: loopDelay.end(),
        },
      };
    } finally {
      // Q14: 例外で終わった作業も、ヒストグラムを止める（正常の終わりでは止めてあり、何もしない）。
      loopDelay.end();
      // DEF-327: この作業の確かめの印を残さない（例外・断りでも、待つ後の作業を必ず起こす）。
      this.#auditMemory.endInteractionChecks(id);
      // PERF-03 の S6（設計書 4 章の (d)）: レーンの作業の終わりに、そのレーンの許可・予約を必ず決着させる（持ったまま終わるレーンを作らない）。P23: 空けたレーンは、
      // 空けたときに決着させた（今は次の作業の物）。
      if (rejectedAtRelease === null) {
        lanePacer.releaseNavigationPermit();
      }
      this.#times.stop(item);
      this.#lanes.finish(workFactory);
    }
  }

  /**
   * P25: 入口の画面の Desktop の Link を記録した時点で、その辺を待ち行列に入れ、ほかのレーンを始める（スケジューラを起こす）。辺の選び方と絞り込みは、確定の
   * ときと同じ（`linkRecordEdgesOf`・`#crawlEdgesOf`）。このレーンの今の作業が入口の画面でないとき・先入れ済み・止めの中・新しい画面を始めない理由があるときは
   * 何もしない。待ち行列の順・ページの ID は、確定のときに入れた場合と同じ（入口の画面より先に確定する作業はなく、Desktop の Link の辺は辺の並びの先頭）。
   */
  #addEarlyEdges(lane: number, links: LinkDiscoveryEvidence): void {
    const early = this.#early;
    if (early === null || early.state !== 'OPEN' || early.added || this.#halt.halted || this.#stopReason !== null) {
      return;
    }
    const work = this.#lanes.workOf(lane);
    if (work.order !== early.work.order || work.pass !== early.work.pass) {
      return;
    }
    early.added = true;
    const added = this.#frontier.addEarlyEdges(early.item.entry.url, this.#crawlEdgesOf(linkRecordEdgesOf(links)));
    for (const { url } of added) {
      early.children.add(url);
    }
    if (added.length > 0) {
      early.wake();
    }
  }

  /**
   * P25: 入口の画面を SKIPPED にする確定（不調・セッションの切れ）の前に、先入れを取り消す（先入れした URL の記録と待ち行列を先入れの前に戻し、空いたページの ID は
   * 次の記録が使う。保存に書く採番器も戻す）。先に始めた画面は、確定のときに捨てる。状態の保存より前に呼ぶ。入口の画面でなければ何もしない。
   */
  #withdrawEarlyFor(item: PageWorkItem): void {
    const early = this.#early;
    if (early?.item !== item || early.state !== 'OPEN') {
      return;
    }
    early.state = 'WITHDRAWN';
    this.#frontier.withdrawEarlyEdges();
  }

  /**
   * P25: 先入れの間に始めた画面の、確定の前の扱い。捨てたら `'DROPPED'`、今どおり確定の口へ進めるなら `null`。
   * - 入口の画面を SKIPPED にして先入れを取り消した: 確定せず、取り直さない（その URL の記録はない。入口の画面を読み直した確定で、また入る）。
   * - 入口の画面が結果を残して Run を止めた（違反・前の実行のきっかけの不調）: この作業の Ledger に違反がなければ捨てて取り直す（止める理由の SKIPPED になる。
   *   今と同じ）。違反があれば、今どおり確定して違反の証拠を残す。
   * - ほか（入口の画面の結果を残した・入口の画面をほかの作業の止めで捨てて取り直す）: 今どおり（止めの中の作業の決まりで、確定するか捨てる。この作業が止めの
   *   きっかけなら、今どおり確かめ直す）。
   */
  #earlyChildOutcome(id: PageWorkId, item: PageWorkItem, workViolated: boolean): 'DROPPED' | null {
    const early = this.#early;
    if (early === null || !early.childItems.has(item)) {
      return null;
    }
    if (early.state === 'WITHDRAWN') {
      this.#releaseAttempt(id, item);
      this.#sameness.drop(item.sameness);
      this.#halt.settled();
      this.#record.withdrawStartedPage(item.entry.url);
      return 'DROPPED';
    }
    return early.state === 'KEPT' && early.halted && !workViolated ? this.#dropWork(id, item) : null;
  }

  /** P25: 確定の口が待ち行列に入れる辺の絞り込み（確定と先入れの 1 か所。許可 Origin の中の移れる URL・除く候補でない・点検の範囲の中）。 */
  #crawlEdgesOf(edges: readonly CrawlPageEdge[]): CrawlPageEdge[] {
    // COV-4 の区切り 3: 操作の後の URL の辺（SPA の経路・query の変化）も、受け入れの判定の唯一の入口（`classifyUrl`）で許可 Origin の中のものだけにする。
    const admission = { allowedOrigins: new Set(this.#config.site.allowedOrigins) };
    // WSO: 「チェックした画面だけ」の点検は、範囲の画面への辺だけを入れる（ほかの画面へ広げない）。
    return edges.filter(({ url }) => classifyUrl(new URL(url), admission).kind === 'INTERNAL_NAVIGABLE'
      && !this.#excludedCrawlCandidate(url) && this.#port.inPageScope(url));
  }

  /** 持ち主のない段は今どおり同期で止める（閉じる約束は持ち主のある段だけ）。 */
  #haltWork(item: PageWorkItem): Promise<void> | null {
    if (!this.#halt.halted) {
      this.#haltTrigger = item;
    }
    // P25: 入口の画面が止めた（先に始めた画面は、確定しない）。
    if (this.#early?.item === item) {
      this.#early.halted = true;
    }
    this.#halt.halt();
    // DEF-327: 前の作業の確かめを待つ作業を起こす。
    this.#auditMemory.wakeWaiters();
    return this.#tabStage === null ? null : this.closeTabStage();
  }

  /** 1 ページの監査（再試行を含む `#auditWithRetry`）。 */
  #auditPageWork(auditor: RunPageAuditor, item: PageWorkItem, releaseLane: (() => void) | undefined): Promise<RunPageAudit> {
    const { entry, revisiting } = item;
    return this.#port.auditWithRetry(
      auditor,
      entry,
      (evidence) => this.#nextPageFollows(entry, evidence),
      // EV-5: 読み直しの画像は、前の結果の画像と別の場所（読み直しの番号のディレクトリ）に置く。
      revisiting?.revisitIndex ?? null,
      releaseLane,
    );
  }

  /**
   * DEF-236（設計書 `2026-11-09-beaksight-visible-pacing-wait-design.md` 3.1 の 4）: このページの後に次のページを読み込むか（最後のビューポートを閉じる前に、
   * 前の画面を見せたまま待つかを決める）。次のページを始める前の確かめ（取得の口）と同じ理由で始めないなら偽。待ち行列か、このページの Link に、
   * これから監査する URL があれば真。PERF-03 の S6（設計書 0 章）: 並列度が 2 以上なら偽（次の作業は、ほかのレーンが自分で待つ）。
   */
  #nextPageFollows(entry: CrawlUrlEntry, evidence: readonly EvidenceRecord[]): boolean {
    const progress = this.#progress;
    if (
      this.#parallelism >= 2
      || this.#record.failed
      || progress.siteUnavailableDetail !== null
      || progress.authSessionLostDetail !== null
      || this.#pageLimitReached()
      || this.runtimeLimitReached()
      || this.#port.stopRequested()
    ) {
      return false;
    }
    const known = this.#frontier.entries();
    if (known.some(({ state }) => state === 'QUEUED')) {
      return true;
    }
    return this.#port.linksToNewPage(entry, evidence, new Set<string>(known.map(({ url }) => url)));
  }

  /**
   * PERF-03 の S10（設計書 2 章。fix round 1 の設計者の判断）: 確定のときの照らしの条件のうち、成り立たない物（判定はここだけ。並列度 1 では照らさないので空）。
   * DEF-325（DEF-317 の設計書 5 章）: 見込みで使い回した前の作業の Interaction の記録が、その作業の作り直し・捨てで Run の記録でなくなったときも、照らしが違う
   * として同じ道（作り直し・捨てる）に乗せる。
   */
  #failedSamenessConditionsOf(id: PageWorkId, item: PageWorkItem): readonly SamenessCheckCondition[] {
    if (this.#parallelism < 2) {
      return [];
    }
    const { decision } = item.sameness;
    const holds: Readonly<Record<SamenessCheckCondition, () => boolean>> = {
      DUP_DECISION: () => decision === null || samenessDecisionHolds(decision, this.#sameness.answersFor(item.sameness)),
      INTERACTION_REUSE: () => this.#auditMemory.interactionReuseHolds(id),
      // I-2: 前の作業の予約を見て受け付けなかった構造・組が、その作業の作り直し・捨てで Run の記録でなくなったときも同じ。
      OPENED_REFUSALS: () => this.#frontier.openedRefusalsHold(id),
    };
    return SAMENESS_CHECK_CONDITIONS.filter((condition) => !holds[condition]());
  }

  /**
   * PERF-03 の S10: 確定のときの照らし。並列度が 2 以上（P=1 では見込みは起きない）で、本物の表で決め直した答えが作業の決めと違うとき:
   * - この試行に違反があれば `KEEP`（違反の証拠と指摘を残すため確定し、`violationAbortedSamenessResultOf` で PARTIAL にする。設計者の判断の案 B）。
   * - Run が止まる（この試行の不調・セッションの切れか、新しいページを始めない理由: 保存の失敗・不調・セッションの切れ・時間の上限・止める印）なら `DROP`
   *   （確定せずに捨てる。それらの後に読み込みを足さず、失敗・未確定のページを参照する決めも残さない）。
   * - ほかは `REDO`（作り直し。作り直しの試行は先頭の作業で見込みがないので必ず合う。1 ページ 1 回の上限は `transitionPageWork` が守る）。
   * PERF-03 の S11: この試行の不調は、照らしによらず `HOLDS`（結果は捨てて、きっかけのページとして確かめ直す道に乗せる。前の実行のきっかけのページ（設計書 3.2.1）
   * は結果を残すので、今どおり `DROP`）。
   */
  #samenessCheckOf(id: PageWorkId, item: PageWorkItem, audit: RunPageAudit, ledgers: readonly SafetyLedger[]): 'HOLDS' | 'KEEP' | 'DROP' | 'REDO' {
    if (this.#failedSamenessConditionsOf(id, item).length === 0) {
      return 'HOLDS';
    }
    if (this.#port.detectSafetyViolationIn(ledgers)) {
      return 'KEEP';
    }
    if (audit.siteUnavailableDetail !== null && item.revisiting === null && !this.#previousTriggerUrls.has(item.entry.url)) {
      return 'HOLDS';
    }
    // PERF-03 の S11: pacer を止めている間も作り直さない（読み込みは断られる。捨てて、印を外した後に取り直す）。
    const progress = this.#progress;
    const runStops = this.#halt.halted
      || audit.siteUnavailableDetail !== null
      || (audit.authSessionLostDetail ?? null) !== null
      || this.#record.failed
      || progress.siteUnavailableDetail !== null
      || progress.authSessionLostDetail !== null
      || this.runtimeLimitReached()
      || this.#port.stopRequested();
    return runStops ? 'DROP' : 'REDO';
  }

  /** DEF-332: 確定（Q14: 確定の時間を測る）。結果を残さない確定・捨てた作業は、読んでいる途中の画面から外す（作り直しは残す）。 */
  async commit(work: ScheduledPageWork<PageWorkItem>, run: PageWorkRun): Promise<PageWorkCommitOutcome> {
    // Q14（監査 C-04）: ページの作業の確定の時間（ページと状態の保存を含む）。
    const outcome = await this.#port.debugTimingLog.measure(
      'PAGE_COMMIT',
      () => ({ pageId: work.id.pageId, lane: run.lane, counts: { pass: work.id.pass } }),
      () => this.#commitPageWork(work, run),
    );
    if (outcome !== 'RETRY') {
      this.#times.discard(work.item);
    }
    return outcome;
  }

  /**
   * PERF-03 の S10: DUP の照らしの作り直し・捨てる道の、試行の結果を書かない片付け（覚えと予約を外し、frontier は `AUDITING` のまま。この試行の Ledger はページの
   * Ledger に入れないので、ページの外の Ledger として残る。この試行の再試行の記録と、その前の試行の Evidence は捨てる。結果がないので `evidenceIds` の行き先が
   * なくなるため）。
   */
  #releaseAttempt(id: PageWorkId, item: PageWorkItem): void {
    settlePageWorkReservations({ memory: this.#auditMemory, frontier: this.#frontier }, id, 'RELEASE');
    removeRetryRecordsOf(this.#progress.retries, item.entry.url);
    this.#progress.retryEvidence.delete(item.entry.url);
    item.sameness.decision = null;
  }

  /**
   * 捨てる（設計書 6 章: 止まった作業は frontier の順のまま（`AUDITING`）残し、確かめ直しで通った後か再開で読み直す）。監査を始めたページの数からも外す
   * （読み直しで二重に数えない）。
   */
  #dropWork(id: PageWorkId, item: PageWorkItem): 'DROPPED' {
    // P25: 入口の画面を捨てた（ほかの作業の止めで。取り直す。先に始めた画面は、止めの中の作業の決まりのとおり）。
    if (this.#early?.item === item && this.#early.state === 'OPEN') {
      this.#early.state = 'DROPPED';
    }
    this.#releaseAttempt(id, item);
    this.#sameness.drop(item.sameness);
    this.#halt.settled();
    this.#record.withdrawStartedPage(item.entry.url);
    this.#halt.drop(item.entry);
    return 'DROPPED';
  }

  /**
   * PERF-03 の S7: この作業の覚えと開いた状態の予約の決着（どの確定の道も、この続きの同期の中で、状態の保存より前に 1 回だけ呼ぶ）。
   * I-3: 残す Interaction の記録は、Run に残る Evidence（この結果と、再試行の前の試行）のものだけ。DEF-330: 結果を捨てる道は `DISCARD`。
   */
  #settleWork(id: PageWorkId, item: PageWorkItem, audit: RunPageAudit, settlement: 'KEEP' | 'DISCARD'): void {
    settlePageWorkReservations({ memory: this.#auditMemory, frontier: this.#frontier }, id, settlement === 'DISCARD'
      ? 'DISCARD'
      : { keptEvidence: [...audit.result.evidence, ...this.#progress.retryEvidence.get(item.entry.url) ?? []] });
  }

  /** 保存のセッションがあり、保存に失敗していないか（保存を頼んでよいか）。 */
  #writing(): boolean {
    return this.#checkpointSession !== null && !this.#record.failed;
  }

  /**
   * EV-5: 読み直しを捨てる（前の結果のまま終えた記録に戻し、前の再試行の記録を戻して、状態を保存する）。前の結果・画像・ページの保存（Ledger の snapshot を
   * 含む）は変えない。この読み直しの Ledger はページの Ledger に入れないので、ページの外の Ledger として保存と Run の集計に入る。
   */
  async #dropRevisit(id: PageWorkId, item: PageWorkItem, audit: RunPageAudit, candidate: RevisitCandidate): Promise<void> {
    const { entry, earlierRetries } = item;
    this.#settleWork(id, item, audit, 'DISCARD');
    this.#frontier.markFinished(entry.url, candidate.status);
    removeRetryRecordsOf(this.#progress.retries, entry.url);
    this.#progress.retries.push(...earlierRetries);
    this.#progress.retryEvidence.delete(entry.url);
    if (this.#writing()) {
      await this.#port.saveState();
    }
  }

  /** 確定: 論理の順に 1 件ずつ、今の確定と保存の順（設計書 5 章）で、共有の状態に書く。 */
  async #commitPageWork({ id, item }: ScheduledPageWork<PageWorkItem>, run: PageWorkRun): Promise<PageWorkCommitOutcome> {
    const progress = this.#progress;
    const port = this.#port;
    this.#recordCommitTiming(id, item, run);
    // PERF-03 の S11（設計書 6 章）: 止めた pacer に許可を断られた作業と、同じ止めの中できっかけの作業の後に不調を見つけた作業（確かめ直しはきっかけだけ。AT-06）は、
    // 確定せずに捨てる。この作業の Ledger に違反があれば、今どおり確定して違反の証拠を残す（結果のない作業は残せないので捨てる）。
    const { audit } = run;
    const workViolated = run.ledgers.some((ledger) => ledger.snapshot().invariantViolationCount > 0);
    // P25: 入口の画面を SKIPPED にしたか、入口の画面が Run を止めたなら、先入れの間に始めた画面は確定しない。
    const earlyChild = this.#earlyChildOutcome(id, item, workViolated);
    if (earlyChild !== null) {
      return earlyChild;
    }
    // PERF-AUTH T8（設計書 2 章・4 章）: 段の持ち主で読む段の止めの中は、最初に止めた作業と違反のある作業のほかは、すべて確定せずに捨てる（持ち主の Context を
    // 閉じたので、ほかの作業の結果は途中で切れている）。
    const droppedByTabHalt = this.#tabStage !== null && this.#halt.halted && this.#haltTrigger !== item;
    if (
      audit === null
      || (!workViolated && (run.haltRejected || droppedByTabHalt || (audit.siteUnavailableDetail !== null && this.#halt.laterTrigger())))
    ) {
      return this.#dropWork(id, item);
    }
    if (audit.siteUnavailableDetail !== null) {
      this.#halt.commitTrigger();
    }
    // PERF-03 の S10（設計書 2 章・5 章）: DUP の照らし（予約の確定より前）。先行はすべて確定済みなので、本物の表で決め直す。違えば、作り直すか、確定せずに捨てる。
    const samenessCheck = this.#samenessCheckOf(id, item, audit, run.ledgers);
    if (samenessCheck === 'REDO') {
      this.#releaseAttempt(id, item);
      return 'RETRY';
    }
    if (samenessCheck === 'DROP') {
      // この試行の不調・セッションの切れは、Run の印に残す（次のページを始めない）。
      progress.siteUnavailableDetail ??= audit.siteUnavailableDetail;
      progress.authSessionLostDetail ??= audit.authSessionLostDetail ?? null;
      return this.#dropWork(id, item);
    }
    // fix round 1（M-1）: この作業の決めは、表への受け付け（`acceptPageReference`）の後まで見込みに残す（確定の途中の await のすき間で、後の作業の見込みから
    // 先行の決めが消え、不要な作り直しを起こさないため）。表に入れない道（下の早い戻り）は、その道の初めに外す。
    this.#halt.settled();
    const { revisiting, rechecking } = item;
    // PERF-03 の S6: この作業の Ledger と 401 の数は、作業の帰属から読む（P=1 では、今までの登録の位置と数の差と同じ値）。
    const { result: auditedResult, siteUnavailableDetail, authSessionLostDetail: pathSessionLostDetail } = audit;
    const { ledgers: workLedgers, unauthorizedResponses } = run;
    // PERF-03 の S10（設計者の判断の案 B）: 違反があり照らしが違う試行は、証拠と指摘を残すため確定し、違反で止めた未完了（PARTIAL）にする（1 回目とも認めない）。
    // SWAP-3: 残す結果に、作った実行の番号（この実行の、`executions` の添字）を付ける（付けるのはここだけ。捨てた試行・読み直しは残らない）。
    const result: PageAuditResult = Object.freeze({
      ...(samenessCheck === 'KEEP' ? violationAbortedSamenessResultOf(auditedResult) : auditedResult),
      executionIndex: this.#executionIndex,
    });
    // T35c（Task 35 の設計書 3.5）: ログインの状態の鍵がなくなった（factory が状態を読み直したときに見た）なら、そのページでセッションが切れたと
    // みなす（今の `AUTH_SESSION_LOST` の流れ。場所は `SESSION_KEY_LOST_DETAIL` で、path の切れと区別する）。T37a: 判定は、発見と READ の確かめの
    // ジョブと共有する 1 か所（`sessionKeyLostDetailOf`）。
    // DEF-233（設計書 `2026-11-09-beaksight-discovery-token-refresh-design.md` 2.3）: このページの間に承認したサービスの Origin から 401 を受けたら、
    // セッションが切れたとみなす（場所は `SERVICE_UNAUTHORIZED`。判定は操作さがし・READ の確かめと共有する 1 か所。監査では 401 そのものを描けなかった印とする）。
    const authSessionLostDetail = pathSessionLostDetail
      ?? sessionKeyLostDetailOf(progress.auditStage)
      ?? serviceUnauthorizedSessionLostDetailFor(progress.auditStage, unauthorizedResponses, true, port.automatedRelogin);
    // T25c: 認証つきの Run で、セッションの切れを検知した（Task 25 の設計書 4.3）。そのページの Ledger に違反がなければ、ページを捨てる
    // （ログインの画面を管理画面として監査しない。結果、ページの保存、Link、進み具合には入れない。監査を始めたページの数からも外す）。巡回の
    // 記録で、理由 `AUTH_SESSION_LOST`（`detail` は当たった場所）の SKIPPED にし（再開のときに待ち行列に戻す）、この実行の印を残して、
    // 次のページを始めない。そのページの Ledger はページの Ledger に入れないので、ページの外の Ledger として、保存と Run の集計に入る。
    // 違反があれば、今のとおり普通の結果として保存し、違反で止める（違反の優先）。サイトの不調より先に確かめる。
    if (
      authSessionLostDetail !== undefined
      && authSessionLostDetail !== null
      && !port.detectSafetyViolationIn(workLedgers)
    ) {
      await this.#dropForSessionLoss(id, item, audit, authSessionLostDetail);
      return 'COMMITTED';
    }
    // サイトの不調の印（サイトが応答しないときに Run を止める設計書 3.2、3.2.1）。まず、そのページの Ledger の違反を確かめる。違反が
    // あれば、ページを捨てずに、今のとおり普通の結果として保存し、違反で止める（違反の Evidence をページに残すため。違反の優先）。
    // 違反がなければ、この実行の不調の詳細を残し（次のページを始めない）、前の実行のきっかけのページでなければ、ページを捨てる。前の実行の
    // きっかけのページなら、捨てずに、普通の結果として保存する（同じページで止まり続けないため。設計書 3.2.1）。
    if (
      siteUnavailableDetail !== null
      && !port.detectSafetyViolationIn(workLedgers)
      && await this.#dropForSiteUnavailable(id, item, audit, siteUnavailableDetail)
    ) {
      return 'COMMITTED';
    }
    // REV-EV5 の I-1: 読み直しが時間切れで途中になり、前の結果より見たビューポートが少ないなら、読み直しを捨てて前の結果を残す（`keepsRevisit`）。違反があれば、
    // 今のとおり普通の結果として残す（違反の Evidence をページに残すため。違反の優先）。読み直しを終えたページには入れない（次の時間切れの再開で読み直す）。
    if (
      revisiting !== null
      && !keepsRevisit(revisiting.fact, pageRevisitFactOf(result))
      && !port.detectSafetyViolationIn(workLedgers)
    ) {
      this.#sameness.leave(item.sameness);
      await this.#dropRevisit(id, item, audit, revisiting);
      return 'COMMITTED';
    }
    // 確かめ直しで通った（その試行に不調の印がない）ので、減速して続ける（設計書 3.6.2。何回目の確かめ直しで通ったかによらず 1 回）。
    if (rechecking && siteUnavailableDetail === null) {
      this.#slowDownAfterRecheckPassed();
    }
    // ここから先は結果を残す（I-3・DEF-330: 読み直しが置き換える、この画面の前の Interaction の記録と開いた状態の鍵も外す）。
    this.#settleWork(id, item, audit, 'KEEP');
    await this.#keepResult(item, result, workLedgers, run.lane);
    return 'COMMITTED';
  }

  /** PERF-03 の S10・DEF-410: 確定の口の測りの記録（`#commitPageWork` の初め。記録が入のときだけ求める）。 */
  #recordCommitTiming(id: PageWorkId, item: PageWorkItem, run: PageWorkRun): void {
    // PERF-03 の S10（設計書 7 章）: 作業の試行と、確定を待った ms（作り直しは `pass` が 2 の行で数える）。
    // DEF-410: 確定のときの照らしで成り立たなかった条件（`redoBy`）と、外れた使い回しの数（記録が入のときだけ求める。動きは変えない）。
    this.#port.debugTimingLog.record(() => {
      const failed = this.#failedSamenessConditionsOf(id, item);
      return {
        point: 'PAGE_WORK',
        pageId: id.pageId,
        lane: run.lane,
        counts: {
          pass: id.pass, commitWaitMs: Math.max(0, this.#port.clock.now() - run.finishedAtMs),
          ...(failed.includes('INTERACTION_REUSE') ? { reuseBroken: this.#auditMemory.brokenInteractionReuses(id) } : {}),
          ...run.eventLoopDelay,
        },
        ...(failed.length === 0 ? {} : { labels: { redoBy: failed.join(':') } }),
      };
    });
  }

  /**
   * T25c: 認証つきの Run で、セッションの切れを検知したページを捨てる（`#commitPageWork`。そのページの Ledger に違反がないときだけ呼ぶ）。巡回の記録で、
   * 理由 `AUTH_SESSION_LOST` の SKIPPED にし（読み直しなら前の結果のまま終えた記録に戻す）、この実行の印を残して、状態を保存する。
   */
  async #dropForSessionLoss(id: PageWorkId, item: PageWorkItem, audit: RunPageAudit, authSessionLostDetail: string): Promise<void> {
    const progress = this.#progress;
    const frontier = this.#frontier;
    const { entry, revisiting, earlierRetries } = item;
    const { authSessionLostDetail: pathSessionLostDetail, authSessionLoss } = audit;
    this.#withdrawEarlyFor(item);
    this.#sameness.leave(item.sameness);
    this.#settleWork(id, item, audit, 'DISCARD');
    progress.authSessionLostDetail ??= authSessionLostDetail;
    // DEF-138: path の切れの証拠（Page Auditor が組み立てたもの）を、この実行の記録に残す（最初の 1 件。鍵の消失は証拠を持たない）。
    const sessionLoss = pathSessionLostDetail === undefined || pathSessionLostDetail === null ? null : authSessionLoss ?? null;
    progress.authSessionLoss ??= sessionLoss;
    // EV-5: 読み直しなら、読み直しを捨て、前の結果のまま終えた記録に戻す。
    if (revisiting === null) {
      this.#record.withdrawStartedPage(entry.url);
      frontier.markSkipped(entry.url, authSessionLostReason(authSessionLostDetail));
    } else {
      frontier.markFinished(entry.url, revisiting.status);
    }
    // T25d: 止まったページを、観測の口に知らせる（URL の伏せ字は `#notify` が 1 か所で通す。T25f）。DEF-138: 証拠も渡す。
    this.#port.notify(Object.freeze({ kind: 'AUTH_SESSION_LOST', url: entry.url, ...(sessionLoss === null ? {} : { sessionLoss }) }));
    removeRetryRecordsOf(progress.retries, entry.url);
    progress.retries.push(...earlierRetries);
    progress.retryEvidence.delete(entry.url);
    if (this.#writing()) {
      await this.#port.saveState();
    }
  }

  /**
   * サイトの不調の印のあるページ（`#commitPageWork`。そのページの Ledger に違反がないときだけ呼ぶ）。この実行の不調の詳細を残し、読み直しなら読み直しを捨て、
   * 前の実行のきっかけのページでなければページを捨てて、段階的に確かめ直す（設計書 3.2、3.2.1、3.5.2、3.6.2）。捨てたら真。前の実行のきっかけのページは
   * 捨てず、偽を返す（普通の結果として保存する。同じページで止まり続けないため）。
   */
  async #dropForSiteUnavailable(id: PageWorkId, item: PageWorkItem, audit: RunPageAudit, siteUnavailableDetail: string): Promise<boolean> {
    const progress = this.#progress;
    const { entry, revisiting, recheckCount } = item;
    progress.siteUnavailableDetail ??= siteUnavailableDetail;
    // EV-5: 読み直しなら、読み直しを捨て、前の結果のまま終えた記録に戻す（確かめ直しはしない。次のページは始めない）。
    if (revisiting !== null) {
      this.#sameness.leave(item.sameness);
      await this.#dropRevisit(id, item, audit, revisiting);
      return true;
    }
    if (!this.#previousTriggerUrls.has(entry.url)) {
      this.#withdrawEarlyFor(item);
      this.#sameness.leave(item.sameness);
      this.#settleWork(id, item, audit, 'DISCARD');
      // サイトの不調のページを捨てる。巡回の記録で、理由 `SITE_UNAVAILABLE`（`detail` は不調の詳細。止まるきっかけのページの印）の SKIPPED にする
      // （再開のときに、待ち行列に戻す）。結果、ページの保存、終わったページの ID、Link、進み具合には入れない。監査を始めたページの数
      // からも外す（再開で監査し直すときに、二重に数えないため）。そのページの Ledger はページの Ledger に入れないので、ページの外の
      // Ledger の snapshot として、状態の保存と Run の Safety の集計に入る。そのページの再試行の記録と、再試行の前の試行の Evidence は
      // 消す（ページの結果がないので、記録の `evidenceIds` の行き先がなくなるため）。
      this.#record.withdrawStartedPage(entry.url);
      this.#frontier.markSkipped(entry.url, siteUnavailableReason(siteUnavailableDetail));
      removeRetryRecordsOf(progress.retries, entry.url);
      progress.retryEvidence.delete(entry.url);
      // 捨てた後に、状態を保存する（理由と `detail` のある SKIPPED を、この後に途中で止まった場合（確かめ直しのために待っている間を
      // 含む）にも残すため）。
      if (this.#writing()) {
        await this.#port.saveState();
      }
      // 段階的に確かめ直す（設計書 3.5.2、3.6.2）。この実行でこのページを確かめ直した回数が上限（待ちの段階の数）に達しておらず、状態を
      // 保存できていれば（保存に失敗した後は、新しいページを始めないので、待たず、確かめ直さない）、知らせてから次の段階の待ちで待ち、
      // 待った後に止める印がなく、実行時間の上限にも達していなければ、この実行の不調の詳細を消し（このページを始める前は `null`
      // だった。確定の口の `??=` で入れた値）、巡回の記録をこのページの `AUDITING` に戻して、同じ記録（同じ `pageId`）を次に監査する。
      // 待っている間は、サイトへ何も送らない。上限に達していれば、今までどおり止める（無限には繰り返さない）。
      const nextDelayMs = SITE_UNAVAILABLE_RECHECK_DELAYS_MS[recheckCount];
      if (
        nextDelayMs !== undefined
        && !this.#record.failed
        && await this.#port.waitBeforeRecheck(entry.url, nextDelayMs, recheckCount + 1, () => this.runtimeLimitReached())
      ) {
        this.#queue.recheck(entry, recheckCount + 1);
        progress.siteUnavailableDetail = null;
        this.#frontier.requeueForRecheck(entry.url);
      }
      return true;
    }
    return false;
  }

  /** 確かめ直しで通った後の減速（DEF-136: 倍率と上限の規則は、ジョブと共有する部品 `slowedNavigationIntervalMs`）。 */
  #slowDownAfterRecheckPassed(): void {
    const raisedMs = slowedNavigationIntervalMs(this.#slowedMinIntervalMs, this.#config.crawl.minNavigationIntervalMs);
    // すでに上限（設定の間隔が 0 なら 0）なら、上げず、知らせも出さない。
    if (raisedMs <= this.#slowedMinIntervalMs) {
      return;
    }
    this.#slowedMinIntervalMs = raisedMs;
    this.#progress.navigationPacer.raiseMinimumInterval(raisedMs);
    this.#port.notify(Object.freeze({ kind: 'SITE_UNAVAILABLE_SLOWDOWN', minIntervalMs: raisedMs }));
  }

  /** 結果を残す確定（ページの置き場所・巡回の記録・同じ作りの表・ページの保存と状態の保存・読み直しの続き・進み具合）。 */
  async #keepResult(item: PageWorkItem, result: PageAuditResult, workLedgers: readonly SafetyLedger[], lane: number): Promise<void> {
    const progress = this.#progress;
    const frontier = this.#frontier;
    const { entry, revisiting } = item;
    // MEM-3b: ページの結果は、ここで置き場所に入れる（再試行の前の試行の Evidence は、本体に加えて消す。保存には、下で同じ値を渡す）。
    const pageRetryEvidence = progress.retryEvidence.get(entry.url) ?? [];
    await storeRunPage(progress, entry.url, result, pageRetryEvidence);
    frontier.markFinished(entry.url, result.status);
    this.#record.settleStartedPage(entry.url);
    // DUP（設計書 2 章）: 点検を終えた画面を、同じ作りの表に入れる（しっかり点検した 1 回目と、中身が同じ画面を省く相手）。途中で止まった画面は入れない
    // （次の同じ作りの画面をしっかり点検する）。省いた画面（SAME）は入れない。表は、下の状態の保存で checkpoint に残る。
    const decided = item.sameness.decision;
    const reference = decided === null ? null : pageReferenceRecordOf(decided);
    if (reference !== null && acceptsAsSamenessReference(result)) {
      frontier.acceptPageReference({ ...reference, pageId: entry.pageId });
    }
    this.#sameness.leave(item.sameness);
    // Link は、Desktop の `link` の Evidence から取り、`INTERNAL_NAVIGABLE` のものだけをキューに入れる（ARCH03）。
    // T25c: 認証つきの Run では、監査の段の除外に当たる URL と、セッションの切れの path の URL を入れない（Task 25 の設計書 4.2、4.7）。
    // SD-1: 公開監査でも、削除の語の URL とリンクを入れない。
    // COV-4（網羅の設計書 3.2）: 読んだページの構造の鍵と辺（リンクと同じ Origin の frame）を、待ち行列（`CoverageQueue`）に渡す。待ち行列が、まだ見ていない
    // 場所を入れ、終わりのない続きを閉じる。
    const outcome = auditPageOutcomeOf(result);
    // P25: 入口の画面の結果を残す（先入れした辺は、ここで見た状態になる）。
    if (this.#early?.item === item) {
      this.#early.state = 'KEPT';
    }
    frontier.completePage(entry.url, { structureKey: outcome.structureKey, edges: this.#crawlEdgesOf(outcome.edges) });
    // そのページの保存（先）と、状態の保存（後）。状態の `completedPageIds` には、そのページを含める（設計書 4.3）。そのページの
    // すべての Context は、Page Auditor の中で閉じている（そのページの Ledger は、Context を閉じた後のもの）。
    const session = this.#checkpointSession;
    if (session !== null && !this.#record.failed) {
      // 保存の前に、そのページの Ledger を調べ、保存の「違反の検出」のフラグに、そのページの違反を含める（ページの中の最後の確かめの
      // 後に記録された違反も含む。中断した Run の再開の設計書 4.2）。ここでは監査を止めないので、止めたことは記録しない（残りの URL は、
      // 次のページを始める前の確かめで止める）。
      this.#port.detectSafetyViolationIn(workLedgers);
      this.#record.addPageLedgers(workLedgers);
      // EV-5: 読み直したページは、終わったページの ID にすでにある。ページの保存には、前の読み込みの Ledger の snapshot も残す。
      if (revisiting === null) {
        this.#record.completePage(entry.pageId);
      }
      const earlierSnapshots = revisiting?.safetyLedgerSnapshots ?? [];
      // Q14（監査 C-04）: ページの保存の時間（伏せ字を含む値を作るところから。失敗の扱いは `#requestCheckpoint` のまま）。
      this.#record.recordWrite(await this.#port.requestCheckpoint(() => this.#port.debugTimingLog.measure(
        'CHECKPOINT_SAVE',
        () => ({ part: 'PAGE', pageId: entry.pageId, lane }),
        async () => session.savePage(createRunCheckpointPage({
          result,
          retryEvidence: pageRetryEvidence,
          safetyLedgerSnapshots: [...earlierSnapshots, ...workLedgers.map((ledger) => ledger.snapshot())],
        }), { keptUrls: crawlKnownUrlsOf(frontier, progress.pages.summaries()) }),
      )));
      // Q54b（C-13）: ページの保存に入れた Ledger のうち、Context を閉じ終えてもう記録が増えないものは、Run の終わりまで持たずに足し込む（閉じきれずに手放した
      // Context の Ledger は、閉じ終えていないので残し、後に届いた記録も Run の終わりの集計に入れる）。
      foldSettledSafetyLedgers(progress, workLedgers, (ledger) => this.#factory.safetyLedgerSettled(ledger));
    }
    // EV-5: 読み直した後の事実で、もう 1 回読み直すかを決める（確かめを待つ指摘が減ったときだけ。列の先に戻す）。読み直さず、一部だけで終わったのでもなければ、
    // 読み直しを終えたページとして残す（後の再開では読み直さない）。
    if (revisiting !== null) {
      const after = pageRevisitFactOf(result);
      if (readAgainAfterRevisit(revisiting.fact, after)) {
        this.#queue.readAgain(entry, {
          fact: after,
          status: result.status,
          safetyLedgerSnapshots: [...revisiting.safetyLedgerSnapshots, ...workLedgers.map((ledger) => ledger.snapshot())],
          // 採った読み直しの画像を上書きしないよう、次の番号に置く。
          revisitIndex: revisiting.revisitIndex + 1,
          previousDepth: revisiting.previousDepth,
        });
      } else if (!after.cutByRunTimeLimit && !this.#record.hasRevisited(entry.pageId)) {
        this.#record.finishRevisit(entry.pageId);
      }
    }
    if (this.#writing()) {
      await this.#port.saveState();
    }
    if (revisiting === null) {
      this.#pagesFinished += 1;
    }
    this.#times.finish(item);
    this.#port.reportProgress(this.#progressFacts());
  }
}

/** クロールの上限に達した後の URL の理由（`detail` は `null`。設計書 5.6.3）。結果は凍結する。 */
function crawlLimitReason(code: CrawlLimitReasonCode): IncompleteReason {
  return Object.freeze({ code, detail: null });
}

/**
 * サイトの不調を検知した理由（サイトが応答しないときに Run を止める設計書 3.2）。止まるきっかけのページ（捨てたページ）の SKIPPED の理由と、
 * Run の理由に使う（どちらも同じ形）。`detail` は、ページの結果の不調の詳細（`PageAuditOutcome.siteUnavailableDetail`）。コードは、
 * `SITE_UNAVAILABLE_SKIP_REASON`（owner は `site-availability.ts`）のものを使う。結果は凍結する。
 */
export function siteUnavailableReason(detail: string): IncompleteReason {
  return Object.freeze({ code: SITE_UNAVAILABLE_SKIP_REASON.code, detail });
}

/** 再試行の記録の一覧（`RunProgress.retries`）から、`url` の記録を取り除く（一覧そのものを変える。ほかの記録の順は変えない）。 */
function removeRetryRecordsOf(retries: RunRetryRecord[], url: string): void {
  const kept = retries.filter((record) => record.url !== url);
  retries.splice(0, retries.length, ...kept);
}

/**
 * T44R3 の M-2: 巡回が知っている URL（待ち行列のすべての URL と、監査したページの URL・最終の URL）。保存のページを書くとき、書き手が記録した要求の URL を
 * 値で照らす段で照らさない値（あとで監査するページの URL を、続けて終えた Run と同じく伏せない）。
 */
function crawlKnownUrlsOf(frontier: CrawlFrontier, results: readonly Pick<PageAuditResult, 'pageUrl' | 'viewports'>[]): string[] {
  const urls = new Set<string>(frontier.entries().map(({ url }) => url));
  for (const result of results) {
    urls.add(result.pageUrl);
    for (const { finalUrl } of Object.values(result.viewports)) {
      if (finalUrl !== null) {
        urls.add(finalUrl);
      }
    }
  }
  return [...urls];
}
