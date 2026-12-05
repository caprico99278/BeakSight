import type { EvidenceRecord, IncompleteReason, PageAuditOutcome, PageId, RunRetryRecord } from '../../core/contracts.js';
import type { NormalizedHttpUrlEvidence, SessionLossEvidence } from '../../core/evidence-types.js';
import type { RunPageSummary } from '../../audit/run-page-summary.js';
import type { RunPageStore } from '../../core/run-page-store.js';
import type { RunLoadMeter } from '../../crawl/load-meter.js';
import type { NavigationPacer } from '../../crawl/navigation-pacer.js';
import type { SafetyLedger } from '../../safety/safety-ledger.js';
import type { AuditStageRunState } from '../audit-stage-run.js';
import type { CrawlFrontier } from '../crawl-frontier.js';
import type { IdAllocator } from '../id-allocator.js';
import type { PageAuditor } from '../page-auditor.js';
import type { RunSafetyTotals } from '../run-aggregation.js';
import type { HeldSavedInteraction } from '../run-audit-memory.js';
import type { SiteMetadataResult } from '../site-metadata.js';
import { restoredRunCheckpointProgress, type RunCheckpoint } from '../run-checkpoint.js';
import type { RestoredRunPages, RevisitCandidate } from './restored-run-pages.js';
import type { RunPacing } from './run-pacing.js';

// A-02: Run Coordinator の 1 回の `run()` の途中の状態と、巡回が使う値の形（Run Coordinator と、巡回の部品（`run-crawl/`）が共有する）。

/** Run Coordinator が使う、1ページを監査するもの（`PageAuditor` の入口）。テストでは偽のものを渡せる。 */
export type RunPageAuditor = Pick<PageAuditor, 'audit'>;

/** robots.txt と sitemap.xml の取得の結果のうち、Run Coordinator が使うもの（再開のときは、保存の Evidence から作り直す）。 */
export type RunSiteMetadata = Pick<SiteMetadataResult, 'records' | 'sitemap'>;

/**
 * 1つの URL の監査の結果（`#auditWithRetry`）。最終の試行のページの結果と、その試行のサイトの不調の印（不調を検知しなければ `null`。
 * サイトが応答しないときに Run を止める設計書 3.2、3.3）。
 */
export type RunPageAudit = Pick<
  PageAuditOutcome,
  'result' | 'siteUnavailableDetail' | 'authSessionLostDetail' | 'authSessionLoss'
>;

/** 1回の `run()` の途中の状態。 */
export interface RunProgress {
  readonly reasons: IncompleteReason[];
  readonly retries: RunRetryRecord[];
  /**
   * 保存した Safety Ledger の snapshot（再開した Run だけ。新しい Run では空。中断した Run の再開の設計書 4.1、4.2）。前の回までの、ページの外の
   * Ledger の snapshot（状態の保存のもの）と、終わったページの Ledger の snapshot（ページの保存のもの。終わった順）を、この順に並べたもの。
   * Ledger は作り直さず、この実行の Ledger（`safetyLedgers`）とは別に持つ。違反の確かめ（`#safetyViolationRecorded`）と、Run の Safety の
   * 集計（`#finalize`）は、この snapshot を、この実行の Ledger より前のものとして扱う（Ledger を作った順と同じ）。
   * MEM-3c（DEF-266。D7）: snapshot そのものは持たず、この順に足し込んだもの（`RunSafetyTotals`）と、違反を持つ snapshot があったかだけを持つ。
   * Q54b（C-13）: この実行の Ledger のうち、もう記録が増えず、違反を持たないものも、ここに足し込む（`foldSettledSafetyLedgers`）。
   */
  readonly savedSafety: RunSafetyTotals;
  /**
   * この Run（この実行）で作ったすべての Safety Ledger の登録（作った順。設計書 5.6.5、R15 の I2）。注入された `createSafetyLedger` を包んだ
   * factory が、作るたびに加える。PREFLIGHT、環境の事実、metadata の取得、各ページ（Passive、Interaction、幅の走査）、再試行の前の
   * 試行の Ledger のすべてである。Page Auditor が例外を投げた場合も、その試行の Ledger は、ここにある。
   * Run の Safety の集計（違反、記録の切り詰め、遮断の件数）は、Browser を閉じた後に、保存した snapshot と、ここの snapshot からだけ行う。
   * Q54b（C-13）: 足し込んだ Ledger（`foldSettledSafetyLedgers`）は、ここから外す（残りの順は作った順のまま）。
   */
  readonly safetyLedgers: SafetyLedger[];
  /**
   * 違反を検出したか（Task 19 の前の整理の設計書 4.5。C18f）。一度真になったら、戻さない（Ledger の違反は減らないため）。
   * `#detectSafetyViolation` だけが変える（監査を始める前の確かめと、各保存の前（robots.txt と sitemap.xml の取得の後の保存と、各ページの
   * 保存）。中断した Run の再開の設計書 4.2。サイトの不調の印のあるページの後の確かめ（ページを捨てるかを決める前。サイトが応答しないときに
   * Run を止める設計書 3.2））。
   */
  safetyViolationDetected: boolean;
  /**
   * 違反を検出したため、監査を始めなかったものがあるか（ページ、ビューポート、幅の走査の幅、Interaction の候補）。
   * 真なら、Run の理由に `SAFETY_VIOLATION_ABORT` を1件だけ加える。違反の確かめが真を返すと、呼び出し側は必ず監査を始めないので、
   * `#safetyViolationRecorded` が真を返したときに真にする。
   */
  stoppedBySafetyViolation: boolean;
  /**
   * この Run の、ページの読み込みの間隔を守る部品（サイトへの負荷の制御の設計書 4.1）。Run の初めに1つだけ作り、robots.txt と
   * sitemap.xml の取得と、Page Auditor に、同じものを渡す。
   */
  readonly navigationPacer: NavigationPacer;
  /** PERF-09 G5: この Run（と、外の pacer を使うなら前の段）で間隔を設定より上げたか（`intervalTrackingNavigationPacer` の `slowed`。governor の減速）。 */
  readonly navigationSlowed: () => boolean;
  /**
   * PERF-03 fix round 1（I-1）: 捨てた作業（記録は `AUDITING` のまま。再開で読み直す）のうち、この実行で取り直さずに終えた URL の、直列なら付く SKIPPED の理由
   * （新しいページを始めない理由か、違反の後の理由）。Run の終わりに結果を作るときだけ読む（保存の記録は `AUDITING` のまま）。
   */
  readonly unreclaimedWorkReasons: Map<string, IncompleteReason>;
  /**
   * この Run の、監査対象のサイトに送った要求の実績を数える部品（サイトへの負荷の制御の設計書 4.5）。Run の初めに1つだけ作り、
   * PREFLIGHT に `contextFactoryOptions` で渡す（PREFLIGHT が、Run のすべての Context を作る factory に渡す）。
   */
  readonly loadMeter: RunLoadMeter;
  /**
   * T35c（Task 35 の設計書 3.4〜3.7）: スクリプトで送るログインの監査の Run の、この実行の監査の段の部品と数（上限の部品、記録、401 の数、鍵の消失の印）。
   * 監査の段の口のない Run では `null`。上限に届いたら次のページを始めず、鍵がなくなったらセッションの切れにする。
   */
  readonly auditStage: AuditStageRunState | null;
  /**
   * 監査した URL の、ページの置き場所（`pages`）の中の添字。MEM-3b（DEF-266）: 最終の試行の結果は生で持たず、終えたときに `pages` に入れる（`#storePage`）。
   */
  readonly results: Map<string, number>;
  /**
   * MEM-3b: 監査したページの置き場所（終えた順）。本体は、再試行の前の試行の Evidence を先頭に加えた形（出力の形。開始の URL のページの metadata の Evidence は、
   * Run の終わりに加える）を圧縮して持つ。要約（`RunPageSummary`）は、評価の形（最終の試行の Evidence だけ）から作る。
   */
  readonly pages: RunPageStore<RunPageSummary>;
  /**
   * 再試行している URL の、再試行の前の試行の Evidence（最終のページの `evidence` に残す。設計書 5.6.4、R15 の Minor-6）。MEM-3b: ページを `pages` に入れるときに、
   * 本体に加えて消す。
   */
  readonly retryEvidence: Map<string, readonly EvidenceRecord[]>;
  /** EV-5: 保存から戻した、読み直す候補のページ（再開した Run だけ。URL を鍵に）。 */
  readonly revisits: ReadonlyMap<string, RevisitCandidate>;
  /** DEF-328: 保存から戻した、使い回せる Interaction の記録（再開した Run だけ。候補の鍵ごとに 1 つ）。 */
  readonly interactionReuses: ReadonlyMap<string, HeldSavedInteraction>;
  /** DEF-330: 保存から戻した、開いた状態の構造の鍵を監査した画面（再開した Run だけ）。 */
  readonly openedStructureOwners: ReadonlyMap<string, ReadonlySet<PageId>>;
  /**
   * 実行時間の上限を超えたか（設計書 5.6.3）。ページとページの間でだけ確かめるので、最後のページで超え、監査していない URL が
   * 残らない場合も、事実として `crawlLimits.maxRuntimeReached` に記録する（その場合は、Run の理由は付けない。R15 の Minor-4）。
   */
  maxRuntimeExceeded: boolean;
  /**
   * この実行で最初に検知したサイトの不調の詳細（ページの結果の `siteUnavailableDetail`。サイトが応答しないときに Run を止める設計書 3.2、
   * 3.2.1）。検知していなければ `null`。`#crawl` だけが、不調のページを捨てるときと、前の実行のきっかけのページを普通の結果として保存する
   * ときと、robots.txt と sitemap.xml の取得で不調を検知したとき（詳細は `site-metadata:<判定の詳細>`。設計書 3.1）に、入れる（そのページや
   * 取得までに違反も検出していた場合は入れない。今のとおり違反で止めるため。違反の優先）。
   * `null` でなければ、次のページを始めず（止める理由の確かめ）、`#finalize` が Run の理由 `SITE_UNAVAILABLE`（`detail` はこの値）を1件
   * 加える。保存しない（この実行だけの値。再開した実行で不調を検知しなければ、Run の理由は残らない）。
   */
  siteUnavailableDetail: string | null;
  /**
   * 認証つきの Run で、この実行で最初に検知したセッションの切れの場所（`<ビューポート>:<段階>`。T25c）。検知していなければ `null`。`#crawl` だけが、
   * セッションの切れのページを捨てるときに入れる（そのページに違反もあれば入れない。違反の優先）。`null` でなければ、次のページを始めない。
   * 保存しない（この実行だけの値。再開のときは、もう一度ログインする（T25d））。
   */
  authSessionLostDetail: string | null;
  /**
   * DEF-138: そのときのセッションの切れの証拠（Page Auditor が組み立てたもの。path の切れだけ。鍵の消失と、組み立てられなかったときは `null`）。
   * `run.json` の `authentication.sessionLoss` に書く。保存しない（この実行だけの値）。
   */
  authSessionLoss: SessionLossEvidence | null;
  unhandledFailures: number;
  executionComplete: boolean;
  preflightFailed: boolean;
  guardEnabled: boolean;
  frontier: CrawlFrontier | null;
  allocator: IdAllocator | null;
  startUrl: NormalizedHttpUrlEvidence | null;
  metadata: RunSiteMetadata | null;
}

/**
 * A-02: この実行の初めの `RunProgress`（Run Coordinator の `#execute`）。再開のときは、理由、再試行の記録、違反のフラグ、未処理の失敗の件数、保存した
 * Safety Ledger の snapshot、終わったページの結果と再試行の前の Evidence を、保存から作り直す（`restoredRunCheckpointProgress`・`restoredRunPagesOf`）。
 * PREFLIGHT の失敗と Guard の有無は、この実行の PREFLIGHT で決める。巡回の値（`crawl`）は、Run Coordinator の `restoredCrawlProgress` が作る
 * （PREFLIGHT の前に、PREFLIGHT の結果によらず。設計書 4.10 の DEF-022。新しい Run では `null` の値で、`#crawl` が作る）。呼ぶ順は前の形のまま
 * （保存の進みの作り直しの後に、巡回の値）。
 */
export function initialRunProgress(input: {
  readonly checkpoint: RunCheckpoint | undefined;
  readonly restoredPages: RestoredRunPages;
  readonly pacing: RunPacing;
  readonly crawl: () => Pick<RunProgress, 'frontier' | 'allocator' | 'startUrl' | 'metadata'>;
}): RunProgress {
  const { restoredPages, pacing } = input;
  return {
    ...restoredRunCheckpointProgress(input.checkpoint, restoredPages.safety),
    results: restoredPages.results,
    pages: restoredPages.pages,
    retryEvidence: new Map(),
    revisits: restoredPages.revisits,
    interactionReuses: restoredPages.interactionReuses,
    openedStructureOwners: restoredPages.openedStructureOwners,
    safetyLedgers: [],
    navigationPacer: pacing.navigationPacer,
    navigationSlowed: pacing.intervalTracking.slowed,
    unreclaimedWorkReasons: new Map(),
    loadMeter: pacing.loadMeter,
    auditStage: pacing.auditStage,
    maxRuntimeExceeded: false,
    siteUnavailableDetail: null,
    authSessionLostDetail: null,
    authSessionLoss: null,
    executionComplete: false,
    preflightFailed: false,
    guardEnabled: false,
    ...input.crawl(),
  };
}

/**
 * Q54b（C-13）: `ledgers` のうち、もう記録が増えず（`settled`）、違反を持たない Ledger の snapshot を、`savedSafety` に足し込み、登録（`safetyLedgers`）から外す。
 * Run の終わりの Safety の要約は変わらない: 足した後に記録は増えないので、snapshot は Browser を閉じた後のものと同じで、要約のうち順に依る値（違反の一覧）は、
 * 違反を持たない Ledger からは足されない。違反の検出も変わらない（外した Ledger は違反を持たず、もう持たない）。
 */
export function foldSettledSafetyLedgers(
  progress: Pick<RunProgress, 'savedSafety' | 'safetyLedgers'>,
  ledgers: readonly SafetyLedger[],
  settled: (ledger: SafetyLedger) => boolean,
): void {
  const folded = new Set(ledgers.filter((ledger) => ledger.invariantViolationCount === 0 && settled(ledger)));
  if (folded.size === 0) {
    return;
  }
  // 登録にある Ledger だけを足す（登録の外の Ledger を、要約に足さない）。
  const registered = progress.safetyLedgers;
  let kept = 0;
  for (const ledger of registered) {
    if (folded.has(ledger)) {
      progress.savedSafety.add(ledger.snapshot());
    } else {
      registered[kept] = ledger;
      kept += 1;
    }
  }
  registered.length = kept;
}
