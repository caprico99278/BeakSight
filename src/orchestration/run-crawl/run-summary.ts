import { runPageSummaryWithLeadingEvidence, type RunPageSummary } from '../../audit/run-page-summary.js';
import type { AuditConfig } from '../../config/types.js';
import type { RunPageScopeRecord } from '../../core/audit-page-scope.js';
import type {
  CrawlLimitState,
  IncompleteReason,
  IncompleteReasonCode,
  PageIncompleteReasonCount,
  RunAuthenticationRecord,
  RunEnvironment,
  RunExecution,
  RunId,
  RunLoad,
  RunPageSamenessCounts,
  RunPagesRepresentedBySample,
  RunTemplateSample,
  RunSafetySummary,
  RunStatus,
  RunSummary,
  ViewportPageCounts,
} from '../../core/contracts.js';
import type { SessionLossEvidence } from '../../core/evidence-types.js';
import type { RunPageStore } from '../../core/run-page-store.js';
import {
  hasServiceRequestLimitRefusal,
  runAuthenticationSummaryOf,
  SERVICE_REQUEST_LIMIT_SKIP_REASON,
  type AuditStageRunState,
} from '../audit-stage-run.js';
import { AUTH_SESSION_LOST_SKIP_REASON } from '../authenticated-run.js';
import { SAFETY_VIOLATION_ABORT_REASON, templateSampleAmong } from '../page-audit-plan.js';
import {
  countPagesByIncompleteReason,
  countPagesBySameness,
  countViewportPages,
  type InteractionOutcomeCounts,
} from '../run-aggregation.js';
import type { RepresentedPage } from '../crawl-frontier.js';
import type { RunCheckpointExecution } from '../run-checkpoint.js';
import { skippedPageResult } from '../skipped-page.js';
import { CRAWL_LIMIT_REASON_CODES, RUN_INTERRUPTED_SKIP_REASON, siteUnavailableReason, type CrawlLimitReasonCode } from './crawl-page-works.js';
import { storeRunPage, withLeadingEvidence } from './restored-run-pages.js';
import type { RunProgress } from './run-progress.js';

/** 予期しない例外で監査を終えられなかった URL の理由。 */
export const EXECUTION_INCOMPLETE_REASON: IncompleteReason = Object.freeze({ code: 'EXECUTION_INCOMPLETE', detail: null });

/**
 * A-02: Run の出力のページ（Run Coordinator の `#finalize` の初め）。監査しなかった URL にも結果を作り、発見の順に並べる。metadata の Evidence は、
 * 開始の URL のページに置く。Cross-page rule と件数の入力は、最終の試行の Evidence だけ（設計書 5.6.4。要約が持つ）。`pages`（出力）は、それに再試行の前の
 * 試行の Evidence を加えたものである。Evidence は、metadata、再試行の前の試行、最終の試行の順に並べる。
 * MEM-3b（DEF-266）: ページの本体は置き場所（`progress.pages`）に圧縮したまま、発見の順に並べ直す（`ordered`。圧縮し直さない）。監査しなかった URL の結果は、
 * ここで作って入れる（再試行が例外で終わった URL は、再試行の前の試行の Evidence も加える）。開始の URL のページだけを戻し、metadata の Evidence を加えて
 * 入れ替える。Run の Finding、Cross-page rule、件数は、評価の形から作った要約（`RunPageSummary`）だけから作る。
 */
export async function orderedRunPages(progress: RunProgress): Promise<RunPageStore<RunPageSummary>> {
  const order: number[] = [];
  let startPosition = -1;
  for (const entry of progress.frontier?.entries() ?? []) {
    if (!progress.results.has(entry.url)) {
      // PERF-03 fix round 1（I-1）: 取り直さずに終えた捨てた作業（記録は `AUDITING`）は、直列と同じ理由にする。
      const reason = entry.skipReason ?? progress.unreclaimedWorkReasons.get(entry.url) ?? EXECUTION_INCOMPLETE_REASON;
      const skipped = skippedPageResult(entry.url, entry.pageId, reason);
      await storeRunPage(progress, entry.url, skipped, progress.retryEvidence.get(entry.url) ?? []);
    }
    if (entry.url === progress.startUrl) {
      startPosition = order.length;
    }
    order.push(progress.results.get(entry.url) ?? -1);
  }
  const pages = progress.pages.ordered(order);
  if (startPosition >= 0 && progress.metadata !== null && progress.metadata.records.length > 0) {
    const metadataRecords = progress.metadata.records;
    const startSummary = pages.summaries()[startPosition];
    if (startSummary !== undefined) {
      await pages.replace(
        startPosition,
        withLeadingEvidence(await pages.decode(startPosition), metadataRecords),
        runPageSummaryWithLeadingEvidence(startSummary, metadataRecords),
      );
    }
  }
  return pages;
}

/** A-02: Run の理由と上限への到達（`runEndReasonsOf`）。 */
export interface RunEndReasons {
  /** SKIPPED のページの理由のコードの集まり（実行の終わり方と、保存の終わり方の判定の入力。設計書 4.3.2、4.8）。 */
  readonly skipReasonCodes: ReadonlySet<IncompleteReasonCode>;
  readonly crawlLimits: CrawlLimitState;
  /** クロールの上限の理由が 1 件でもあるか（Run Status の入力の `crawlLimitReached`）。 */
  readonly crawlLimitReached: boolean;
  /** Run の理由（上限、止める印、サイトの不調、セッションの切れ、要求の上限、違反の後に、`progress.reasons`）。 */
  readonly reasons: readonly IncompleteReason[];
}

/**
 * A-02: Run の理由（`run.json` の `incompleteReasons` と Run Status の入力）を、SKIPPED のページとこの実行の事実から作る。`progress.reasons` は、
 * 呼んだ時点の値を写す（Cross-page rule とスキーマの確かめの理由を加えた後に呼ぶ）。
 */
export function runEndReasonsOf(summaries: readonly RunPageSummary[], progress: RunProgress): RunEndReasons {
  // 上限への到達（設計書 5.6.3）。
  const skipCodes = new Set(summaries.flatMap((page) => (page.status === 'SKIPPED' ? page.incompleteReasons.map(({ code }) => code) : [])));
  const reached = (code: CrawlLimitReasonCode): boolean => skipCodes.has(code);
  const crawlLimits: CrawlLimitState = {
    maxPagesReached: reached('MAX_PAGES_REACHED'),
    maxDepthReached: reached('MAX_DEPTH_REACHED'),
    maxRuntimeReached: reached('MAX_RUNTIME_REACHED') || progress.maxRuntimeExceeded,
  };
  const limitReasons = CRAWL_LIMIT_REASON_CODES
    .filter(reached)
    .map((code): IncompleteReason => Object.freeze({ code, detail: null }));
  // 止める印を受けたため、監査しなかった URL があれば、Run の理由に1件だけ残す（中断した Run の再開の設計書 4.6.1。上限の理由と同じく、
  // SKIPPED のページから導く。再開で URL を待ち行列に戻すと、理由も消える）。クロールの上限ではないので、`crawlLimitReached` には含めない。
  // Run Status は、SKIPPED のページから `deriveRunStatus` が `PARTIAL` と導く（この理由では決めない）。
  const interruptedReasons = skipCodes.has(RUN_INTERRUPTED_SKIP_REASON.code) ? [RUN_INTERRUPTED_SKIP_REASON] : [];
  // この実行でサイトの不調を検知したら、Run の理由に1件だけ残す（サイトが応答しないときに Run を止める設計書 3.2。`detail` は、最初に
  // 検知した不調の詳細）。この実行の事実（`progress.siteUnavailableDetail`）から最後の処理で作り、保存の理由（`progress.reasons`）には
  // 入れない（再開した実行で不調を検知しなければ、残らない）。Run Status は、SKIPPED のページなどから `deriveRunStatus` が導く（この理由
  // では決めない）。
  const siteUnavailableReasons = progress.siteUnavailableDetail === null ? [] : [siteUnavailableReason(progress.siteUnavailableDetail)];
  // 認証つきの Run で、セッションの切れのため監査しなかった URL があれば、Run の理由に1件だけ残す（T25c。`detail` は `null`。止める印と同じく、
  // SKIPPED のページから導く。再開で URL を待ち行列に戻すと、理由も消える）。Run Status は、SKIPPED のページから `deriveRunStatus` が導く。
  const authSessionLostReasons = skipCodes.has(AUTH_SESSION_LOST_SKIP_REASON.code) ? [AUTH_SESSION_LOST_SKIP_REASON] : [];
  // T35c（Task 35 の設計書 3.4）: 承認したサービスの Origin への要求の上限のため監査しなかった URL があれば、Run の理由に 1 件だけ残す（`detail` は
  // `null`。止める印と同じく、SKIPPED のページから導く）。T35R-fix（T35R の I-2）: 上限で止めた要求が Run の全体で 1 つでもあれば（残りのページが
  // なくても、前の実行の分でも）、同じ理由を 1 件だけ残す（Run Status は、理由から `deriveRunStatus` が PARTIAL と導く）。
  const serviceRequestLimitReached = skipCodes.has(SERVICE_REQUEST_LIMIT_SKIP_REASON.code)
    || (progress.auditStage !== null && hasServiceRequestLimitRefusal(progress.auditStage));
  const serviceRequestLimitReasons = serviceRequestLimitReached ? [SERVICE_REQUEST_LIMIT_SKIP_REASON] : [];
  // 違反を検出したため、監査を始めなかったものがあれば、止めたことを Run の理由に1件だけ残す（Task 19 の前の整理の設計書 4.5）。
  // Run Status は、違反の件数から `deriveRunStatus` が `ABORTED_BY_SAFETY` と導く（この理由では決めない）。
  const safetyAbortReasons = progress.stoppedBySafetyViolation ? [SAFETY_VIOLATION_ABORT_REASON] : [];
  return {
    skipReasonCodes: skipCodes,
    crawlLimits,
    crawlLimitReached: limitReasons.length > 0,
    reasons: [
      ...limitReasons,
      ...interruptedReasons,
      ...siteUnavailableReasons,
      ...authSessionLostReasons,
      ...serviceRequestLimitReasons,
      ...safetyAbortReasons,
      ...progress.reasons,
    ],
  };
}

/** A-02: `run.json` の中身（`runSummaryOf`）。値はすべて、Run Coordinator の `#finalize` が決めたもの。 */
export function runSummaryOf(input: {
  readonly config: AuditConfig;
  readonly runId: RunId;
  readonly toolVersion: string;
  /** Run の開始の時刻（ISO 8601。再開した Run では、最初の実行の開始）。 */
  readonly startedAt: string;
  readonly environment: RunEnvironment;
  readonly runStatus: RunStatus;
  /** この実行の記録（終わりの時刻は `run.json` の `finishedAt`）。 */
  readonly execution: RunExecution;
  /** 前の回までの実行の記録（`run.json` の形。新しい Run では空）。 */
  readonly previousExecutions: readonly RunExecution[];
  readonly progress: RunProgress;
  readonly summaries: readonly RunPageSummary[];
  readonly pageCounts: ViewportPageCounts;
  readonly interactions: InteractionOutcomeCounts;
  readonly runSafety: RunSafetySummary;
  readonly unverifiedInternalLinkCount: number;
  readonly endReasons: RunEndReasons;
  /** WSO: 「チェックした画面だけ」の Run の範囲の部分（範囲がなければ空）。 */
  readonly pageScopePart: { readonly pageScope?: RunPageScopeRecord };
}): RunSummary {
  const { config, progress, summaries, pageCounts, interactions } = input;
  return {
    schemaVersion: 'run-schema/1.0',
    runId: input.runId,
    toolVersion: input.toolVersion,
    target: { id: config.target.id },
    startUrl: config.site.startUrl,
    allowedOrigins: [...config.site.allowedOrigins],
    runStatus: input.runStatus,
    startedAt: input.startedAt,
    finishedAt: input.execution.finishedAt,
    executions: executionsEndingWith(input.previousExecutions, input.execution),
    discoveredPageCount: progress.frontier?.discoveredCount ?? 0,
    auditedPageCount: pageCounts.audited,
    partialPageCount: pageCounts.partial,
    failedPageCount: pageCounts.failed,
    skippedPageCount: pageCounts.skipped,
    viewportPageCounts: countViewportPages(summaries),
    environment: input.environment,
    // 注入した設定そのものを凍結しないよう、写しを記録する。
    effectiveConfig: structuredClone(config),
    // WSO: 「チェックした画面だけ」の Run だけ、範囲を記録する（サイトの全部の画面の `run.json` の形は変えない）。
    ...input.pageScopePart,
    safety: input.runSafety,
    unverifiedInteractionCount: interactions.unverified,
    unverifiedInternalLinkCount: input.unverifiedInternalLinkCount,
    retries: [...progress.retries],
    crawlLimits: input.endReasons.crawlLimits,
    incompleteReasons: input.endReasons.reasons,
    // T44c（Task 44 の設計書 P1-4）: ページの未完了の理由ごとのページ数（理由を持つページがあるときだけ。ほかの Run の `run.json` は変えない）。
    ...pageIncompleteReasonCountsPartOf(summaries),
    // DUP: 軽い点検にしたページと、点検を省いたページの数（どちらかがあるときだけ。ほかの Run の `run.json` は変えない）。
    ...pageSamenessCountsPartOf(summaries),
    // 似た画面を見本だけ読む: 見本で代表した行き先（あるときだけ。ほかの Run の `run.json` は変えない）。
    ...pagesRepresentedBySamplePartOf(progress.frontier?.pagesRepresentedBySample() ?? []),
    // 同じ型の画面は 1 件だけ詳しく点検する: 型ごとの見本と代表した数（`TEMPLATE` の Run で見本があるときだけ。ほかの Run の `run.json` は変えない）。
    ...templateSamplesPartOf(summaries),
    load: runLoad(config, progress),
    // T35c（Task 35 の設計書 3.7）: スクリプトで送るログインの監査の Run だけ、監査の段の数を記録する（ほかの Run の `run.json` は変えない）。
    // DEF-138: この実行がセッションの切れで止まったら、その証拠も記録する（監査の段の数のない Run は、証拠だけ）。
    ...runAuthenticationRecordOf(progress.auditStage, progress.authSessionLoss),
  };
}

/** 前の回までの実行の記録 `earlier` の後に、この実行の記録 `last` を加えた、1件以上の一覧（中断した Run の再開の設計書 4.8）。 */
export function executionsEndingWith<TExecution>(earlier: readonly TExecution[], last: TExecution): readonly [TExecution, ...TExecution[]] {
  const [first, ...rest] = earlier;
  return first === undefined ? [last] : [first, ...rest, last];
}

/**
 * 前の回までの実行の記録（保存の、閉じた記録）を、`run.json` の実行の記録の形にする（環境を除く。中断した Run の再開の設計書 4.8）。
 * 終わり方か終わりの時刻が `null` の記録（閉じていない記録）は、`TypeError` を投げる（保存の整合の確かめ `checkRunCheckpointConsistency`
 * で防いでいるので、起きない）。
 */
export function runExecutionRecord(execution: RunCheckpointExecution): RunExecution {
  const { startedAt, finishedAt, endReason, automaticRelogin, buildId } = execution;
  if (finishedAt === null || endReason === null) {
    throw new TypeError('an earlier execution of the checkpoint is not closed: its finishedAt or endReason is null');
  }
  // DEF-200: ログインし直して自動で始めた実行の印は、前の回の記録にも残す（あるときだけ）。
  return Object.freeze({
    startedAt,
    finishedAt,
    endReason,
    ...(automaticRelogin === undefined ? {} : { automaticRelogin }),
    ...(buildId === undefined ? {} : { buildId }),
  });
}

/** T44c: `run.json` の `pageIncompleteReasonCounts`（理由を持つページがなければ項目を持たない）。 */
function pageIncompleteReasonCountsPartOf(
  pages: readonly RunPageSummary[],
): { readonly pageIncompleteReasonCounts?: readonly PageIncompleteReasonCount[] } {
  const counts = countPagesByIncompleteReason(pages);
  return counts.length === 0 ? {} : { pageIncompleteReasonCounts: counts };
}

/**
 * 同じ型の画面は 1 件だけ詳しく点検する（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3）: `run.json` の `templateSamples`。型の印ごとの見本
 * （`templateSampleAmong`）と、代表したページが指す見本を、記録した順に並べ、見本ごとに代表したページを数える。見本がなければ項目を持たない。
 */
function templateSamplesPartOf(pages: readonly RunPageSummary[]): { readonly templateSamples?: readonly RunTemplateSample[] } {
  const marks = new Set(pages.flatMap(({ templateMark }) => (templateMark === undefined ? [] : [templateMark])));
  const represented = pages.flatMap(({ sameness }) => (sameness?.depth === 'TEMPLATE_REPRESENTED' ? [sameness.sameAs] : []));
  const sampleIds = new Set([...[...marks].flatMap((mark) => templateSampleAmong(pages, mark) ?? []), ...represented]);
  const samples = pages.filter(({ pageId }) => sampleIds.has(pageId)).map(({ pageId, pageUrl }) => ({
    samplePageId: pageId,
    sampleUrl: pageUrl,
    representedPages: represented.filter((sameAs) => sameAs === pageId).length,
  }));
  return samples.length === 0 ? {} : { templateSamples: samples };
}

/** 見本で代表した行き先を、場所ごとにまとめる（場所は最初に見つけた順、URL は見つけた順）。なければ項目を持たない。 */
function pagesRepresentedBySamplePartOf(
  represented: readonly RepresentedPage[],
): { readonly pagesRepresentedBySample?: readonly RunPagesRepresentedBySample[] } {
  const byPath = new Map<string, string[]>();
  for (const { path, url } of represented) {
    byPath.set(path, [...(byPath.get(path) ?? []), url]);
  }
  return byPath.size === 0 ? {} : { pagesRepresentedBySample: [...byPath].map(([path, urls]) => ({ path, urls })) };
}

/** DUP: `run.json` の `pageSamenessCounts`（軽い点検のページも、省いたページもなければ項目を持たない）。 */
function pageSamenessCountsPartOf(pages: readonly RunPageSummary[]): { readonly pageSamenessCounts?: RunPageSamenessCounts } {
  const counts = countPagesBySameness(pages);
  return counts === null ? {} : { pageSamenessCounts: counts };
}

/**
 * `run.json` の `authentication`（T35c と DEF-138）: 監査の段の数（スクリプトで送るログインの Run）と、セッションの切れの証拠（この実行で止まったとき）。
 * どちらもなければ項目を持たない（公開監査と、止まらなかったフォームの送信のログインの Run の `run.json` は変えない）。
 */
function runAuthenticationRecordOf(
  auditStage: AuditStageRunState | null,
  sessionLoss: SessionLossEvidence | null,
): { readonly authentication?: RunAuthenticationRecord } {
  const loss = sessionLoss === null ? {} : { sessionLoss };
  if (auditStage === null) {
    return sessionLoss === null ? {} : { authentication: { sessionLoss } };
  }
  return { authentication: { ...runAuthenticationSummaryOf(auditStage), ...loss } };
}

/**
 * Run の結果の `load`（サイトへの負荷の制御の設計書 4.5）。`#finalize` が、Browser を閉じた後に呼ぶ（閉じる間に届いた要求の終わりの
 * 事象も含めるため）。設定の値は実効の設定から、読み込みの回数と待った時間の合計は pacer から、要求の実績は meter から取る。
 */
function runLoad(config: AuditConfig, progress: RunProgress): RunLoad {
  const pacer = progress.navigationPacer.snapshot();
  const serviceOriginRequests = progress.loadMeter.serviceOriginRequests();
  return {
    minNavigationIntervalMs: config.crawl.minNavigationIntervalMs,
    // L14: 利用者が指定したときだけ書く（ないときは上限なし）。
    ...(config.crawl.maxInteractionsPerPage === undefined ? {} : { maxInteractionsPerPage: config.crawl.maxInteractionsPerPage }),
    navigationCount: pacer.navigationCount,
    pacingWaitMs: pacer.totalWaitMs,
    requests: progress.loadMeter.snapshot(),
    // T35c（Task 35 の設計書 3.4）: 承認したサービスの Origin の区分（スクリプトで送るログインの監査の Run だけ）。
    ...(serviceOriginRequests === null ? {} : { approvedServiceOrigins: serviceOriginRequests }),
  };
}
