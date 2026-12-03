import type { PageId } from '../core/contracts.js';
import { isNonNegativeSafeInteger, isPositiveSafeInteger } from '../core/guards.js';
import { isPageId } from '../core/ids.js';

/**
 * PERF-02 の S1（設計書 `doc/design/2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章）: 点検の段のページの作業（desktop と mobile の組を 1 つ）の
 * 型と遷移。型と純粋な関数だけで、状態を持たない（作業の並べ方はスケジューラ `page-work-scheduler.ts`、待ち行列は今の `CrawlFrontier`）。
 */

/**
 * 作業の状態の閉じた一覧。`WAITING`（取った・作り直しを待つ）、`RUNNING`（実行中）、`AWAITING_COMMIT`（結果を持って確定を待つ）、終端の `COMMITTED`（確定した）・
 * `DROPPED`（捨てた）。
 */
export const PAGE_WORK_STATES = Object.freeze(['WAITING', 'RUNNING', 'AWAITING_COMMIT', 'COMMITTED', 'DROPPED'] as const);
export type PageWorkState = (typeof PAGE_WORK_STATES)[number];

/** 1 つの作業の試行の上限（設計者の判断 2026-11-25: DUP の作り直しは 1 ページに 1 回まで）。 */
export const MAX_PAGE_WORK_PASS = 2;

/** 作業の識別（URL・秘密を入れない）。 */
export interface PageWorkId {
  readonly pageId: PageId;
  /** 取った順（論理の順。0 から）。確定はこの順に行う。 */
  readonly order: number;
  /** 何回目の試行か（1 から。作り直しで 1 増える。上限 `MAX_PAGE_WORK_PASS`）。 */
  readonly pass: number;
  /** EV-5 の読み直しの番号（`revisitIndex` と同じ。1 から）。読み直しでなければ `null`。 */
  readonly revisit: number | null;
}

/** 作業（識別と状態）。凍結した値で、遷移は新しい値を返す。 */
export interface PageWork {
  readonly id: PageWorkId;
  readonly state: PageWorkState;
}

/**
 * 許す遷移（設計書 1 章）。`AWAITING_COMMIT → WAITING` は、確定のときの照らしが違った作業の作り直し。`AWAITING_COMMIT → DROPPED` は、照らしが違い、Run が止まる
 * ので作り直せない作業を確定せずに捨てる（S10 の設計者の判断 2026-11-25）。
 */
const ALLOWED_TRANSITIONS: Readonly<Record<PageWorkState, readonly PageWorkState[]>> = Object.freeze({
  WAITING: ['RUNNING'],
  RUNNING: ['AWAITING_COMMIT', 'DROPPED'],
  AWAITING_COMMIT: ['COMMITTED', 'WAITING', 'DROPPED'],
  COMMITTED: [],
  DROPPED: [],
});

/** 取ったばかりの作業（`WAITING`、1 回目の試行）。形の違う値は `RangeError`。 */
export const createPageWork = (input: { readonly pageId: PageId; readonly order: number; readonly revisit: number | null }): PageWork => {
  const { pageId, order, revisit } = input;
  if (!isPageId(pageId)) {
    throw new RangeError('page work needs a page ID');
  }
  if (!isNonNegativeSafeInteger(order)) {
    throw new RangeError('page work order must be a non-negative safe integer');
  }
  if (revisit !== null && !isPositiveSafeInteger(revisit)) {
    throw new RangeError('page work revisit number must be a positive safe integer or null');
  }
  return Object.freeze({ id: Object.freeze({ pageId, order, pass: 1, revisit }), state: 'WAITING' });
};

/**
 * 作業を `to` に移す。許さない遷移と、試行の上限を超える作り直しは、呼び出し側の誤りとして `Error` を投げる。作り直し（`AWAITING_COMMIT → WAITING`）は試行を 1 増やす。
 */
export const transitionPageWork = (work: PageWork, to: PageWorkState): PageWork => {
  if (!ALLOWED_TRANSITIONS[work.state].includes(to)) {
    throw new Error(`invalid page work state transition: ${work.state} -> ${to}`);
  }
  if (work.state === 'AWAITING_COMMIT' && to === 'WAITING') {
    if (work.id.pass >= MAX_PAGE_WORK_PASS) {
      throw new Error(`page work cannot be redone more than ${MAX_PAGE_WORK_PASS - 1} time(s)`);
    }
    return Object.freeze({ id: Object.freeze({ ...work.id, pass: work.id.pass + 1 }), state: to });
  }
  return Object.freeze({ id: work.id, state: to });
};
