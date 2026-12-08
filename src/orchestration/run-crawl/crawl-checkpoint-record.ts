import type { AuditConfig } from '../../config/types.js';
import type { IncompleteReason, PageId } from '../../core/contracts.js';
import type { SafetyLedger, SafetyLedgerSnapshot } from '../../safety/safety-ledger.js';
import { auditStageCountsOf } from '../audit-stage-run.js';
import type { CrawlFrontier } from '../crawl-frontier.js';
import { IdAllocator } from '../id-allocator.js';
import {
  runCheckpointContent,
  type RunCheckpoint,
  type RunCheckpointContent,
  type RunCheckpointCrawlRecord,
  type RunCheckpointIdentity,
  type RunCheckpointLoad,
} from '../run-checkpoint.js';
import type { RunProgress } from './run-progress.js';

/**
 * A-02: 巡回の、状態の保存に書く値の持ち主（中断した Run の再開の設計書 4.1、4.3）。監査を始めたページの数、終わったページの ID、読み直しを終えたページの ID、
 * ページの中で作った Ledger、保存の失敗、最後に書けた保存を持つ。保存に 1 回失敗したら、それより後は保存しない（新しいページも始めない）。
 * 再開のときは、監査を始めたページの数、終わったページの ID、ページの外の Ledger の snapshot を、保存した分から続ける（次の保存で、前の回の分が消えないようにする）。
 * ページの中で作った Ledger の snapshot は、そのページの保存に入れ、状態の保存には、ページの外で作った Ledger の snapshot だけを入れる。
 */
export class CrawlCheckpointRecord {
  #pagesStarted: number;
  /**
   * Q11 の候補 5: 数えた新しいページの作業のうち、まだ確定も捨てもしていないものの URL。並列の Run では、保存の時点でほかのレーンの作業が
   * `AUDITING` のまま残る。再開はそれを `QUEUED` に戻し、取り直すときにもう一度数えるので、保存する数からは外す（実行中の上限の判定には数える）。
   * 捨てた作業は数から外してあり、例外で止めた作業は `EXECUTION_INCOMPLETE` の SKIPPED（再開で戻らない）なので、どちらも保存の数から引かない。
   */
  readonly #unsettledStartedUrls = new Set<string>();
  /**
   * Q11 の候補 11: この実行が結果を捨てた robots.txt・sitemap.xml の取得の、Evidence の連番（取得の前と後）。捨てなければ `null`。再開した実行は
   * 取得し直すので、保存に書く採番器の Evidence の連番だけを取得の前に戻し、中断しなかった Run と同じ番号から採番させる（`doc/spec/resume.md` の
   * 「中断しなかった場合と同じ」）。使っている採番器は戻さない（`id-allocator.ts` の決まり。巡回の記録も同じ採番器を持つ）。
   */
  #discardedSiteMetadataEvidence: { readonly before: number; readonly after: number } | null = null;
  #failed = false;
  /** 最後に書けた状態の保存（設計書 4.3.2。この実行で書けた値。書けていなければ、再開の入力の保存）。 */
  #lastWritten: RunCheckpoint | null;
  /** 終わったページの ID（終わった順）。 */
  readonly #completedPageIds: PageId[];
  /** EV-5: 時間切れの後の再開で読み直しを終えたページ（前の回までの分から続ける。後の再開では読み直さない）。 */
  readonly #revisitedPageIds: PageId[];
  readonly #savedOutsidePageSnapshots: readonly SafetyLedgerSnapshot[];
  /** この実行のページの中の Ledger（ページの外の Ledger と区別する）。Q54b（C-13）: 足し込んで登録から外した Ledger を持ち続けない。 */
  readonly #pageLedgers = new WeakSet<SafetyLedger>();

  constructor(saved: RunCheckpoint | null) {
    this.#pagesStarted = saved?.progress.pagesStarted ?? 0;
    this.#lastWritten = saved;
    this.#completedPageIds = [...(saved?.completedPageIds ?? [])];
    this.#revisitedPageIds = [...(saved?.revisitedPageIds ?? [])];
    this.#savedOutsidePageSnapshots = saved?.safetyLedgerSnapshots ?? [];
  }

  /** 監査を始めたページの数（実行中の上限の判定に使う。確定していない作業も数える）。 */
  get pagesStarted(): number {
    return this.#pagesStarted;
  }

  startPage(url: string): void {
    this.#pagesStarted += 1;
    this.#unsettledStartedUrls.add(url);
  }

  /** 捨てたページを、監査を始めたページの数から外す（再開で監査し直すときに、二重に数えないため）。 */
  withdrawStartedPage(url: string): void {
    this.#pagesStarted -= 1;
    this.#unsettledStartedUrls.delete(url);
  }

  /** 結果を残したページ（保存する数に入れる）。 */
  settleStartedPage(url: string): void {
    this.#unsettledStartedUrls.delete(url);
  }

  discardSiteMetadataEvidence(before: number, after: number): void {
    this.#discardedSiteMetadataEvidence = { before, after };
  }

  /** この実行で、保存（ページの保存か状態の保存）に失敗したか。 */
  get failed(): boolean {
    return this.#failed;
  }

  /** 保存を頼んだ結果（失敗の後は、呼び出し側が保存を頼まない）。 */
  recordWrite(ok: boolean): void {
    this.#failed = !ok;
  }

  get lastWritten(): RunCheckpoint | null {
    return this.#lastWritten;
  }

  wroteState(state: RunCheckpoint): void {
    this.#lastWritten = state;
  }

  /** 保存したページの中で作った Ledger（状態の保存のページの外の Ledger に入れない）。 */
  addPageLedgers(ledgers: readonly SafetyLedger[]): void {
    for (const ledger of ledgers) {
      this.#pageLedgers.add(ledger);
    }
  }

  completePage(pageId: PageId): void {
    this.#completedPageIds.push(pageId);
  }

  hasRevisited(pageId: PageId): boolean {
    return this.#revisitedPageIds.includes(pageId);
  }

  finishRevisit(pageId: PageId): void {
    this.#revisitedPageIds.push(pageId);
  }

  /** 状態の保存に書く、巡回の値（この時点の値）。`safetyLedgers` は、この実行で作ったすべての Ledger（作った順）。 */
  crawlRecord(frontier: CrawlFrontier, allocator: IdAllocator, safetyLedgers: readonly SafetyLedger[]): RunCheckpointCrawlRecord {
    return {
      frontier,
      allocator: this.#allocatorToSave(allocator, frontier.reservedPageIdCount),
      // Q41: 確定していない作業の URL だけを見る（保存のたびに、巡回の記録の全部を写さない）。
      pagesStarted: this.#pagesStarted - [...this.#unsettledStartedUrls].filter((url) => frontier.stateOf(url) === 'AUDITING').length,
      outsidePageSnapshots: outsidePageLedgerSnapshots(this.#savedOutsidePageSnapshots, safetyLedgers, this.#pageLedgers),
      completedPageIds: this.#completedPageIds,
      revisitedPageIds: this.#revisitedPageIds,
    };
  }

  /**
   * 保存に書く採番器（使っている採番器は戻さない）。P25: 先入れの取り消しで空いたページの ID（いつも最後に振った ID。`reservedPageIds` 個）は、振っていない
   * ことにする（再開した実行が、中断しなかった Run と同じ ID を振る）。
   */
  #allocatorToSave(allocator: IdAllocator, reservedPageIds: number): IdAllocator {
    const discarded = this.#discardedSiteMetadataEvidence;
    if (discarded === null && reservedPageIds === 0) {
      return allocator;
    }
    const current = allocator.snapshot();
    // 捨てた取得の後に Evidence を採番していれば、戻すと番号が重なる（取得を捨てた実行は、新しいページを始めないので起きない）。
    if (discarded !== null && current.nextEvidenceSequence !== discarded.after) {
      throw new Error('an Evidence ID was allocated after the discarded site metadata');
    }
    return IdAllocator.restore({
      ...current,
      nextPageSequence: current.nextPageSequence - reservedPageIds,
      nextEvidenceSequence: discarded?.before ?? current.nextEvidenceSequence,
    });
  }
}

/**
 * 状態の保存に入れる、ページの外の Safety Ledger の snapshot（中断した Run の再開の設計書 4.1）。保存した分（再開した Run の、前の回までの
 * ページの外の Ledger の snapshot）に続けて、この実行の Ledger のうち、ページの中で作ったもの（`pageLedgers`）を除いたものの snapshot を、
 * 作った順に並べる。
 */
function outsidePageLedgerSnapshots(
  saved: readonly SafetyLedgerSnapshot[],
  ledgers: readonly SafetyLedger[],
  pageLedgers: Pick<ReadonlySet<SafetyLedger>, 'has'>,
): SafetyLedgerSnapshot[] {
  return [...saved, ...ledgers.filter((ledger) => !pageLedgers.has(ledger)).map((ledger) => ledger.snapshot())];
}

/**
 * A-02: この時点の Run の値から、状態の保存の中身を写す（`runCheckpointContent`。負荷の記録は、写す時点で `runCheckpointLoadOf` で読む）。
 * 途中の状態の保存、巡回の終わりの中身、巡回を始めなかった実行の中身の 3 か所が使う。
 */
export function crawlCheckpointContent(
  config: AuditConfig,
  identity: RunCheckpointIdentity,
  progress: RunProgress,
  crawl: RunCheckpointCrawlRecord | null,
): RunCheckpointContent {
  return runCheckpointContent({ config, identity, progress, load: () => runCheckpointLoadOf(progress), crawl });
}

/**
 * 保存の負荷の記録（設計書 4.9）。pacer と meter の記録と、スクリプトで送るログインの監査の Run だけの項目（T35c。承認したサービスの Origin の区分と
 * 監査の段の数。ほかの Run は持たない）。
 */
function runCheckpointLoadOf(progress: RunProgress): RunCheckpointLoad {
  const serviceOriginRequests = progress.loadMeter.serviceOriginRequests();
  return {
    pacer: progress.navigationPacer.snapshot(),
    meter: progress.loadMeter.snapshot(),
    ...(serviceOriginRequests === null ? {} : { approvedServiceOrigins: serviceOriginRequests }),
    ...(progress.auditStage === null ? {} : { auditStageCounts: auditStageCountsOf(progress.auditStage) }),
  };
}

/**
 * 再開した実行で PREFLIGHT に失敗したため、監査しなかった URL の理由（中断した Run の再開の設計書 4.10 の DEF-022。R7b）。Run の理由の
 * `PREFLIGHT_FAILED`（この実行の PREFLIGHT の失敗。`detail` は失敗した項目。PREFLIGHT が作る）は、今のとおり1件で、この理由からは加えない。
 */
const PREFLIGHT_FAILED_SKIP_REASON: IncompleteReason = Object.freeze({ code: 'PREFLIGHT_FAILED', detail: null });

/**
 * A-02: 巡回を始めなかった実行（PREFLIGHT の失敗など）の、巡回の記録。新しい Run（保存なし）では `null`。
 * 再開した実行（PREFLIGHT に失敗した）では、PREFLIGHT の前に保存から作り直した巡回の記録の、残りの URL（待ち行列のもの。保存の時点で待ち行列に戻した
 * ものを含む）を、理由 `PREFLIGHT_FAILED` の SKIPPED にしたもの（設計書 4.10 の DEF-022）。前の回までに終わったページの結果は、そのまま出力に入る。
 */
export function preflightFailedCrawlRecord(saved: RunCheckpoint | undefined, progress: RunProgress): RunCheckpointCrawlRecord | null {
  if (saved === undefined || progress.frontier === null || progress.allocator === null) {
    return null;
  }
  const restoredCrawl: RunCheckpointCrawlRecord = {
    frontier: progress.frontier,
    allocator: progress.allocator,
    pagesStarted: saved.progress.pagesStarted,
    outsidePageSnapshots: outsidePageLedgerSnapshots(saved.safetyLedgerSnapshots, progress.safetyLedgers, new Set()),
    completedPageIds: saved.completedPageIds,
    revisitedPageIds: saved.revisitedPageIds ?? [],
  };
  for (const entry of restoredCrawl.frontier.drain()) {
    restoredCrawl.frontier.markSkipped(entry.url, PREFLIGHT_FAILED_SKIP_REASON);
  }
  return restoredCrawl;
}
