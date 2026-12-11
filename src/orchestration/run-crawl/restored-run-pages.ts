import { runPageSummaryOf, type RunPageSummary } from '../../audit/run-page-summary.js';
import { revisitIndexOfScreenshotPath } from '../../core/artifact-layout.js';
import type { EvidenceRecord, PageAuditResult, PageAuditStatus, PageId } from '../../core/contracts.js';
import { isRecord } from '../../core/guards.js';
import { createRunPageStore, type RunPageStore } from '../../core/run-page-store.js';
import { recordedRequestUrlRedactionMaterialOf } from '../../safety/redact.js';
import type { SafetyLedgerSnapshot } from '../../safety/safety-ledger.js';
import type { PageAuditDepthDecision } from '../page-audit-plan.js';
import { needsRevisit, pageRevisitFactOf, type PageRevisitFact } from '../resume-revisit.js';
import { holdSavedInteractions, savedInteractionReusesOf, type HeldSavedInteraction } from '../run-audit-memory.js';
import { RunSafetyTotals } from '../run-aggregation.js';
import type { RunCheckpointPage } from '../run-checkpoint.js';

// A-02: 再開の入力の、終わったページの置き場所（MEM-3c）と、Run の途中のページの置き場所への入れ方（MEM-3b）。Run Coordinator の `run()` と `#crawl`、
// `#finalize` が使う。

/** 印（`RestoredRunPages` を配列や、ほかの値と見分ける）。 */
const RESTORED_RUN_PAGES_KIND = 'RESTORED_RUN_PAGES';

/**
 * Q51b（DEF-427）: Run のページの置き場所の作り方（新しい Run と再開で同じ）。ページを入れるたび（ページの確定・再開の保存を読むとき・metadata の Evidence や
 * 再試行の前の Evidence を加えたとき・SKIPPED の結果・読み直しや確かめ直しの入れ替え）に、入れた本体から伏せ字の表の材料を作って持つ（Run の終わりの
 * `ArtifactWriter.writeRun` が、全ページを戻さずに表を作るため）。
 */
const RUN_PAGE_STORE_OPTIONS = Object.freeze({ annotate: recordedRequestUrlRedactionMaterialOf });

/**
 * EV-5（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.5）: 保存から戻した、読み直す候補のページ。読み直しの前の事実（`resume-revisit.ts`）、前の結果の状態
 * （読み直しを捨てたときに戻す）、ページの保存の Safety Ledger の snapshot（読み直した後のページの保存にも残す。前の読み込みの記録を、後の再開で落とさないため）。
 */
export interface RevisitCandidate {
  readonly fact: PageRevisitFact;
  readonly status: PageAuditStatus;
  readonly safetyLedgerSnapshots: readonly SafetyLedgerSnapshot[];
  /**
   * 設計者の判断（2026-11-16）: この読み直しの画像を置く番号（`pages/<pageId>/revisit-<番号>/`）。前の結果が指す画像の読み直しの番号より 1 大きい（前の結果の画像を
   * 上書きしない。捨てた・途中で終わった読み直しの画像は、どの結果も指さないので、同じ番号で上書きしてよい）。
   */
  readonly revisitIndex: number;
  /** DUP（設計書 2 章の再開）: 前の結果の点検の深さ（読み直しも同じ深さで点検する。軽い点検の読み直しは軽い点検のまま）。 */
  readonly previousDepth: PageAuditDepthDecision;
}

/**
 * MEM-3c（DEF-266）: 再開の入力の、終わったページ（保存を読みながら、1 ページずつ置き場所に入れたもの）。新しい Run では空。
 * - `results`・`pages`: Run の途中と同じ（`storeRunPage`。要約と、再試行の前の試行の Evidence を加えた本体を圧縮したもの）。
 * - `safety`: ページの保存の Safety Ledger の snapshot を、終わった順に足し込んだもの（D7。snapshot そのものは持たない）。
 */
export interface RestoredRunPages {
  readonly kind: typeof RESTORED_RUN_PAGES_KIND;
  readonly results: Map<string, number>;
  readonly pages: RunPageStore<RunPageSummary>;
  readonly safety: RunSafetyTotals;
  /** EV-5: 読み直す候補のページ（URL を鍵に。`needsRevisit` のページだけ）。 */
  readonly revisits: Map<string, RevisitCandidate>;
  /** DEF-328: 使い回せる Interaction の記録（候補の鍵ごとに 1 つ）。 */
  readonly interactionReuses: Map<string, HeldSavedInteraction>;
  /** DEF-330: 開いた状態の構造の鍵を監査した画面（I-2: 2 つ以上ありうる）。 */
  readonly openedStructureOwners: Map<string, Set<PageId>>;
}

/** MEM-3b: Run の途中のページの置き場所（監査した URL の添字・ページ・再試行の前の試行の Evidence）。 */
export interface RunPagesInProgress {
  readonly results: Map<string, number>;
  readonly pages: RunPageStore<RunPageSummary>;
  readonly retryEvidence: Map<string, readonly EvidenceRecord[]>;
}

/** DUP: 結果の点検の深さ（記録がなければ、しっかり点検した）。 */
const depthOfResult = (result: Pick<PageAuditResult, 'sameness'>): PageAuditDepthDecision =>
  (result.sameness === undefined ? { depth: 'FULL', sameAs: null } : { depth: result.sameness.depth, sameAs: result.sameness.sameAs });

/** 設計者の判断（2026-11-16）: 次の読み直しの番号（その結果の画像が指す読み直しの番号のいちばん大きいものより 1 大きい。読み直しの画像がなければ 1）。 */
const nextRevisitIndexOf = (result: PageAuditResult): number =>
  Math.max(0, ...result.evidence.flatMap((record) => {
    const index = record.type === 'screenshot' ? revisitIndexOfScreenshotPath(record.payload.relativePath) : null;
    return index === null ? [] : [index];
  })) + 1;

/** DEF-330: 開いた状態の証拠がこの記録にある構造の鍵（「見た」構造として監査しなかったものは除く）。 */
const auditedOpenedStructureKeysOf = (evidence: readonly EvidenceRecord[]): readonly string[] =>
  evidence.flatMap((record) => (record.type === 'interaction' && record.payload.openedState !== undefined && record.payload.openedState.status !== 'SAME_STRUCTURE_SEEN'
    ? [record.payload.openedState.structureKey]
    : []));

/** 値が、復元したページの置き場所か（印 `RESTORED_RUN_PAGES_KIND` の持ち主はこのファイル）。 */
export const isRestoredRunPages = (value: unknown): value is RestoredRunPages => isRecord(value) && value.kind === RESTORED_RUN_PAGES_KIND;

/**
 * MEM-3c（DEF-266）: 保存のページを 1 つずつ置き場所に入れる口（`ArtifactWriter.readCheckpointCollected` に渡す）。ページの保存の値は、入れたら捨てる。
 */
export function restoredRunPagesCollector(): {
  begin(): { add(page: RunCheckpointPage): Promise<void>; finish(): RestoredRunPages };
} {
  return {
    begin: () => {
      const restored: RestoredRunPages = {
        kind: RESTORED_RUN_PAGES_KIND,
        results: new Map(),
        pages: createRunPageStore<RunPageSummary>(RUN_PAGE_STORE_OPTIONS),
        safety: new RunSafetyTotals(),
        revisits: new Map(),
        interactionReuses: new Map(),
        openedStructureOwners: new Map(),
      };
      const retryEvidence = new Map<string, readonly EvidenceRecord[]>();
      return {
        add: async ({ url, result, retryEvidence: earlier, safetyLedgerSnapshots }) => {
          await storeRunPage({ results: restored.results, pages: restored.pages, retryEvidence }, url, result, earlier);
          for (const snapshot of safetyLedgerSnapshots) {
            restored.safety.add(snapshot);
          }
          // EV-5: 読み直す候補のページだけ、事実と Ledger の snapshot を持つ（読み直すかは、再開の実行が決める）。
          const fact = pageRevisitFactOf(result);
          if (needsRevisit(fact)) {
            restored.revisits.set(url, {
              fact,
              status: result.status,
              safetyLedgerSnapshots,
              revisitIndex: nextRevisitIndexOf(withLeadingEvidence(result, earlier)),
              previousDepth: depthOfResult(result),
            });
          }
          holdSavedInteractions(
            restored.interactionReuses, url, savedInteractionReusesOf({ result, safetyLedgerSnapshots }), (pageUrl) => restored.revisits.has(pageUrl),
          );
          for (const structureKey of auditedOpenedStructureKeysOf([...earlier, ...result.evidence])) {
            restored.openedStructureOwners.set(structureKey, (restored.openedStructureOwners.get(structureKey) ?? new Set<PageId>()).add(result.pageId));
          }
        },
        finish: () => restored,
      };
    },
  };
}

/** 再開の入力の終わったページ（ページの保存の配列（テスト）なら、置き場所に入れる）。新しい Run（入力なし）では、空の置き場所。 */
export async function restoredRunPagesOf(pages: readonly RunCheckpointPage[] | RestoredRunPages | undefined): Promise<RestoredRunPages> {
  if (pages !== undefined && !Array.isArray(pages)) {
    return pages as RestoredRunPages;
  }
  const collection = restoredRunPagesCollector().begin();
  for (const page of (pages ?? []) as readonly RunCheckpointPage[]) {
    await collection.add(page);
  }
  return collection.finish();
}

/**
 * MEM-3b（DEF-266）: 監査した URL の最終の試行の結果（`result`。評価の形）を、ページの置き場所に入れる。要約は評価の形から作り、本体は再試行の前の試行の Evidence
 * （`retryEvidence`）を先頭に加えた形で圧縮する。同じ URL の結果がすでにあれば、入れ替える（添字は変えない）。再試行の前の試行の Evidence は消す。
 */
export async function storeRunPage(
  progress: RunPagesInProgress,
  url: string,
  result: PageAuditResult,
  retryEvidence: readonly EvidenceRecord[],
): Promise<void> {
  const body = withLeadingEvidence(result, retryEvidence);
  const summary = runPageSummaryOf(result);
  const index = progress.results.get(url);
  if (index === undefined) {
    await progress.pages.add(body, summary);
    progress.results.set(url, progress.pages.length - 1);
  } else {
    await progress.pages.replace(index, body, summary);
  }
  progress.retryEvidence.delete(url);
}

/**
 * ページの結果の Evidence の先頭に、`records` を加える（metadata の Evidence は設計書 5.6.2、再試行の前の試行の Evidence は 5.6.4）。
 * 加えるものがなければ、結果をそのまま返す。
 */
export function withLeadingEvidence(result: PageAuditResult, records: readonly EvidenceRecord[]): PageAuditResult {
  return records.length === 0 ? result : { ...result, evidence: [...records, ...result.evidence] };
}
