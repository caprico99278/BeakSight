import {
  CRAWL_URL_STATES,
  PAGE_REFERENCE_DEPTHS,
  type PageReferenceDepth,
  isIncompleteReasonCode,
  isIncompleteReasonDetail,
  type CrawlUrlState,
  type IncompleteReason,
  type IncompleteReasonCode,
  type PageAuditStatus,
  type PageId,
} from '../core/contracts.js';
import type { NormalizedHttpUrlEvidence } from '../core/evidence-types.js';
import { isNonNegativeSafeInteger } from '../core/guards.js';
import { createSha256Fingerprint, isPageId, isSha256Fingerprint } from '../core/ids.js';
import type { CrawlEnqueueOptions } from '../crawl/crawl-queue.js';
import { normalizeUrl } from '../core/normalize-url.js';
import { checkpointJournalTableLines, type CheckpointJournalLine } from '../core/checkpoint-journal.js';
import { samplingPlaceOf } from '../core/crawl-sampling.js';
import { COVERAGE_QUEUE_JOURNAL_TABLES, CoverageQueue, type CoverageQueueSnapshot } from '../discovery/coverage-queue.js';
import { stateLocationKeyOf } from '../discovery/state-keys.js';
import type { IdAllocator } from './id-allocator.js';
import type { PageWorkId } from './page-work.js';
import { SITE_UNAVAILABLE_SKIP_REASON } from './site-availability.js';

/** 1つの URL の記録（発見の順に並ぶ）。 */
export interface CrawlUrlEntry {
  readonly url: NormalizedHttpUrlEvidence;
  /** 開始の URL を0とし、リンクをたどるたびに1増える深さ。 */
  readonly depth: number;
  /** 発見したときに採番したページの ID。 */
  readonly pageId: PageId;
  readonly state: CrawlUrlState;
  /** `SKIPPED` にした理由。`SKIPPED` でなければ `null`。 */
  readonly skipReason: IncompleteReason | null;
}

/** `discover` の結果。`KNOWN` は、すでに発見していた URL（何もしない）。 */
export type CrawlDiscovery = 'QUEUED' | 'SKIPPED' | 'KNOWN';

/**
 * 巡回の記録の状態（`snapshot` の結果）。発見の順の URL ごとの記録で、JSON にできる凍結した値。
 * COV-4: 待ち行列の書き出し（`CoverageQueue.snapshot`）も持つ。前の版の保存にはない（`restore` が記録から読み替える）。
 */
export interface CrawlFrontierSnapshot {
  readonly entries: readonly CrawlUrlEntry[];
  readonly coverage?: CoverageQueueSnapshot;
  /** COV-4 の区切り 3: 監査した開いた状態の構造の鍵（受け付けた順）。前の版の保存にはない（空の集合として読む）。 */
  readonly openedStructureKeys?: readonly string[];
  /** COV-4 の区切り 3（入れ子の開いた状態）: 開いた状態の中で押した組（受け付けた順）。前の版の保存にはない（空として読む）。 */
  readonly openedPresses?: readonly OpenedPressKey[];
  /** DUP: 同じ作りの 1 回目と、点検を終えた画面の中身の表（受け付けた順）。前の版の保存にはない（空として読む）。 */
  readonly pageReferences?: readonly PageReferenceRecord[];
  /** 似た画面を見本だけ読む: 見本で代表した行き先（見つけた順）。見本だけ読む場所のある Run だけが持つ。 */
  readonly representedBySample?: readonly RepresentedPage[];
}

/**
 * 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 見本で代表した行き先（読まない画面。ページの記録と ID は作らない）と、
 * 当たった場所。
 */
export interface RepresentedPage {
  readonly path: string;
  readonly url: NormalizedHttpUrlEvidence;
}

/**
 * DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md` 2 章）: 点検を終えた画面の、作りの鍵と中身の要約。`FULL` はしっかり点検した画面（作りの鍵の
 * 最初の `FULL` が 1 回目）、`LIGHT` は軽い点検の画面（中身が同じ画面を省く相手にだけなる）。
 */
export interface PageReferenceRecord {
  readonly templateKey: string;
  readonly pageId: PageId;
  readonly depth: PageReferenceDepth;
  readonly contentDigest: string | null;
  /**
   * DEF-403（設計書 `2026-12-02-beaksight-def-403-same-family-pages-design.md`）: 家族の鍵（`FULL` の画面の、家族の最初のものが FAMILY の 1 件目。前の版の
   * 保存と、作れなかった画面にはない）。
   */
  readonly familyKey?: string;
}

const isPageReferenceRecord = (value: unknown): value is PageReferenceRecord => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { templateKey, pageId, depth, contentDigest, familyKey } = value as Record<string, unknown>;
  return typeof templateKey === 'string' && isSha256Fingerprint(templateKey) && typeof pageId === 'string' && isPageId(pageId)
    && (PAGE_REFERENCE_DEPTHS as readonly unknown[]).includes(depth) && (contentDigest === null || (typeof contentDigest === 'string' && isSha256Fingerprint(contentDigest)))
    && (familyKey === undefined || (typeof familyKey === 'string' && isSha256Fingerprint(familyKey)));
};

/**
 * COV-4 の区切り 3: 開いた状態の中で押す組（その状態の構造の鍵、候補の ID、文書の中の順番）。REV-338 の I-1: 同じ組かは、構造の鍵の代わりに入れ子を広げる鍵
 * `expandKey`（`openedExpansionOf`）で見る（構造の鍵は、組の持ち主を見るためだけに使う。前の版の記録にはない）。
 */
export interface OpenedPressKey {
  readonly structureKey: string;
  readonly expandKey?: string;
  readonly candidateId: string;
  readonly ordinal: number;
}

/** 押す組が同じかを見る文（唯一の形）。 */
export const openedPressKeyText = (key: OpenedPressKey): string => JSON.stringify([key.expandKey ?? key.structureKey, key.candidateId, key.ordinal]);

/** PERF-03 の S7: 予約の持ち主（作業の取った順。作り直しでも変わらない）。形の違う作業は `RangeError`。 */
const reservationOrderOf = (work: PageWorkId): number => {
  if (work === null || typeof work !== 'object' || !isNonNegativeSafeInteger(work.order)) {
    throw new RangeError('opened state reservation needs a page work ID');
  }
  return work.order;
};

/** 予約の表（鍵から、作業の取った順ごとの値）に足す・外す（外した予約があれば真）。 */
const reserve = <T>(reservations: Map<string, Map<number, T>>, key: string, order: number, value: T): void => {
  reservations.set(key, (reservations.get(key) ?? new Map<number, T>()).set(order, value));
};
const unreserve = <T>(reservations: Map<string, Map<number, T>>, key: string, order: number): boolean => {
  const owners = reservations.get(key);
  if (owners?.delete(order) !== true) {
    return false;
  }
  if (owners.size === 0) {
    reservations.delete(key);
  }
  return true;
};

const isOpenedPressKey =(value: unknown): value is OpenedPressKey => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { structureKey, expandKey, candidateId, ordinal } = value as Record<string, unknown>;
  return typeof structureKey === 'string' && isSha256Fingerprint(structureKey) && (expandKey === undefined || isSha256Fingerprint(expandKey)) &&typeof candidateId === 'string' && candidateId.length > 0
    && isNonNegativeSafeInteger(ordinal);
};

/** COV-4: 読んだページから出た辺（見るだけの点検の区切り 1 は、リンクと同じ Origin の frame）。 */
export interface CrawlPageEdge {
  /** COV-4 の区切り 3: 操作で文書が替わらずに URL が変わった辺（`SPA_ROUTE`・`QUERY_CHANGE`）も入る。 */
  readonly kind: 'LINK' | 'FRAME' | 'SPA_ROUTE' | 'QUERY_CHANGE';
  readonly url: NormalizedHttpUrlEvidence;
}

/** COV-4: 読んだページの事実（`completePage` の入力）。 */
export interface CrawlPageOutcome {
  /** 構造の鍵（`stateStructureKeyOf` の digest。読めなかったページは `UNREAD_PAGE_STRUCTURE_KEY`）。 */
  readonly structureKey: string;
  readonly edges: readonly CrawlPageEdge[];
}

/** COV-4: 読めなかった（監査を終えられなかった・飛ばした）ページの構造の鍵。 */
export const UNREAD_PAGE_STRUCTURE_KEY = createSha256Fingerprint('beaksight-audit-unread-page/1');

/**
 * 保存から読んだ1つの URL の記録（`CrawlFrontier.restore` の入力）。JSON から読んだ値なので、型の印のない文字列で受け取り、
 * `restore` が確かめてから印を付ける。`CrawlUrlEntry` はこの形にそのまま当てはまる。
 */
export interface StoredCrawlUrlEntry {
  readonly url: string;
  readonly depth: number;
  readonly pageId: string;
  readonly state: string;
  readonly skipReason: { readonly code: string; readonly detail: string | null } | null;
}

/** 保存から読んだ巡回の記録（`CrawlFrontier.restore` の入力）。`CrawlFrontierSnapshot` はこの形にそのまま当てはまる。 */
export interface StoredCrawlFrontierSnapshot {
  readonly entries: readonly StoredCrawlUrlEntry[];
  /** COV-4: 待ち行列の書き出し（JSON から読んだ値。`CoverageQueue.restore` が確かめる）。前の版の保存にはない。 */
  readonly coverage?: unknown;
  /** COV-4 の区切り 3: 監査した開いた状態の構造の鍵（JSON から読んだ値。digest でない値は `RangeError`）。前の版の保存にはない。 */
  readonly openedStructureKeys?: unknown;
  /** COV-4 の区切り 3: 開いた状態の中で押した組（JSON から読んだ値。形の違う値は `RangeError`）。前の版の保存にはない。 */
  readonly openedPresses?: unknown;
  /** DUP: 同じ作りの 1 回目と、点検を終えた画面の中身の表（JSON から読んだ値。形の違う値は `RangeError`）。前の版の保存にはない。 */
  readonly pageReferences?: unknown;
  /** 似た画面を見本だけ読む: 見本で代表した行き先（JSON から読んだ値。形の違う値は `RangeError`）。見本だけ読む場所のない Run の保存にはない。 */
  readonly representedBySample?: unknown;
}

/** `CrawlFrontier.restore` の設定。`maxDepth` と `allowedQueryParameters` は、Run の設定から取る。 */
export interface CrawlFrontierRestoreOptions {
  /** L14: 深さの上限（`undefined` は上限なし。利用者が指定したときだけ）。 */
  readonly maxDepth: number | undefined;
  /** 作り直した後の `discover` で、新しい URL のページの ID を採番する採番器。 */
  readonly allocator: IdAllocator;
  /** URL の正規化で残す query の引数の名前（`config.crawl.allowedQueryParameters`）。記録の URL が正規形かを確かめるのに使う。 */
  readonly allowedQueryParameters: ReadonlySet<string>;
  /** この理由のコードの `SKIPPED` を、`QUEUED` に戻す（待ち行列に戻す）。 */
  readonly requeueSkipReasonCodes: ReadonlySet<IncompleteReasonCode>;
  /** 見本だけ読む場所（`samplingPathsOf(config.crawl)`。省略は空）。 */
  readonly samplingPaths?: readonly string[];
}

/** 深さの上限を超えた URL の理由（設計書 5.6.3）。 */
const MAX_DEPTH_REACHED_REASON: IncompleteReason = Object.freeze({ code: 'MAX_DEPTH_REACHED', detail: null });

interface MutableEntry {
  readonly url: NormalizedHttpUrlEvidence;
  readonly depth: number;
  readonly pageId: PageId;
  state: CrawlUrlState;
  skipReason: IncompleteReason | null;
  /** COV-4: 待ち行列の状態の ID（場所の鍵。`stateIdOfUrl`）。 */
  readonly stateId: string;
  /**
   * Q41: `snapshot` の記録の覚え（状態と理由が変わらない間は同じ凍結した値を渡す。写しと、保存の変わった分の見分けを軽くする）と、覚えたときの理由
   * （同じ値かを見る）。
   */
  stored: CrawlUrlEntry | null;
  storedReason: IncompleteReason | null;
}

/**
 * COV-4: URL の待ち行列の状態の ID（場所の鍵。最上位の文書・開いた枠なし）。frame の文書も、そのページの URL を直に読むので、同じ URL のページと同じ状態に
 * する（同じ文書を 2 回読まない）。正規化した URL は、秘密に見える名前の query を持たない（`normalizeUrl`）。場所の鍵にできない URL は、呼び出し側の誤り。
 */
const stateIdOfUrl = (url: NormalizedHttpUrlEvidence): string => {
  const location = stateLocationKeyOf({ url, frame: null, openedRegion: null });
  if (!location.ok) {
    throw new Error(`crawl URL has no state location key (${location.reason})`);
  }
  return location.key;
};

const isCrawlUrlState = (value: unknown): value is CrawlUrlState =>
  typeof value === 'string' && (CRAWL_URL_STATES as readonly string[]).includes(value);

/** Q41: 巡回の記録の写しの表（場所と鍵）。待ち行列の書き出しの表は、その持ち主（`COVERAGE_QUEUE_JOURNAL_TABLES`）が決める。 */
const FRONTIER_JOURNAL_TABLES = Object.freeze([
  { at: ['entries'], keyOf: (value: unknown): string => (value as CrawlUrlEntry).url },
  ...COVERAGE_QUEUE_JOURNAL_TABLES.map(({ name, keyOf }) => ({ at: ['coverage', name], keyOf })),
  { at: ['openedStructureKeys'], keyOf: (value: unknown): string => value as string },
  { at: ['openedPresses'], keyOf: (value: unknown): string => openedPressKeyText(value as OpenedPressKey) },
  { at: ['pageReferences'], keyOf: (value: unknown): string => (value as PageReferenceRecord).pageId },
  { at: ['representedBySample'], keyOf: (value: unknown): string => (value as RepresentedPage).url },
] as const satisfies readonly { readonly at: readonly string[]; readonly keyOf: (value: unknown, index: number) => string }[]);

/** 写しの `at` の場所の値（ない欄は `undefined`）。 */
const valueAt = (snapshot: CrawlFrontierSnapshot, at: readonly string[]): unknown =>
  at.reduce<unknown>((node, part) => (typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part] : undefined), snapshot);

/** 写しの、表を空にした形（journal の始まりの行の値）。 */
const emptyFrontierOf = (snapshot: CrawlFrontierSnapshot): CrawlFrontierSnapshot => ({
  entries: [],
  ...(snapshot.coverage === undefined ? {} : { coverage: { format: snapshot.coverage.format, states: [], pending: [], pressed: [], closedChains: [] } }),
  ...(snapshot.openedStructureKeys === undefined ? {} : { openedStructureKeys: [] }),
  ...(snapshot.openedPresses === undefined ? {} : { openedPresses: [] }),
  ...(snapshot.pageReferences === undefined ? {} : { pageReferences: [] }),
  ...(snapshot.representedBySample === undefined ? {} : { representedBySample: [] }),
});

/**
 * Q41（中断した Run の再開の設計書 4.3.3）: 前に保存した写し（`previous`。`null` は journal の始まり）から、今の写し（`next`）にする journal の行
 * （`src/core/checkpoint-journal.ts` の形）。表ごとに、前と今の同じ値（`snapshot` が使い回す凍結した記録）を `===` で飛ばすので、費用は表の長さの比べと、
 * そのページで変わった分の行だけになる。前の写しと欄の形（待ち行列の書き出しの版、欄のあるなし）が違えば、始まりの行から書く。読み直すと
 * （`replayCheckpointJournal`）、`next` と同じ値になる。
 */
export function crawlFrontierJournalLines(previous: CrawlFrontierSnapshot | null, next: CrawlFrontierSnapshot): CheckpointJournalLine[] {
  const empty = emptyFrontierOf(next);
  const sameShape = previous !== null && JSON.stringify(emptyFrontierOf(previous)) === JSON.stringify(empty);
  const lines: CheckpointJournalLine[] = sameShape ? [] : [{ at: [], value: empty }];
  for (const { at, keyOf } of FRONTIER_JOURNAL_TABLES) {
    const after = valueAt(next, at);
    if (Array.isArray(after)) {
      const before = sameShape ? valueAt(previous, at) : [];
      lines.push(...checkpointJournalTableLines(at, before as readonly unknown[], after as readonly unknown[], keyOf));
    }
  }
  return lines;
}

/** Q41: `snapshot` の 1 つの記録（凍結した値。状態と理由が変わるまで同じ値を使い回す。理由は写す）。 */
const storedEntryOf = (entry: MutableEntry): CrawlUrlEntry => {
  if (entry.stored !== null && entry.stored.state === entry.state && entry.storedReason === entry.skipReason) {
    return entry.stored;
  }
  const { url, depth, pageId, state, skipReason } = entry;
  entry.stored = Object.freeze({
    url, depth, pageId, state, skipReason: skipReason === null ? null : Object.freeze({ code: skipReason.code, detail: skipReason.detail }),
  });
  entry.storedReason = skipReason;
  return entry.stored;
};

/** 深さの上限による `SKIPPED` か（`discover` は、この URL を待ち行列に入れない）。 */
const isSkippedByDepthLimit = (entry: MutableEntry): boolean =>
  entry.state === 'SKIPPED' && entry.skipReason?.code === MAX_DEPTH_REACHED_REASON.code;

/**
 * 保存から読んだ1つの記録を確かめて、作り直した記録にする（`CrawlFrontier.restore`。中断した Run の再開の設計書 4.2）。
 * - URL は、正規化の owner の `normalizeUrl` で正規化し直し、前と後が同じものだけを受け付ける。型の印は `normalizeUrl` の結果のものを使う。
 *   受け付けない URL は、認証情報を含むことがあるので、エラーの文に入れない。
 * - `AUDITING` と、理由のコードが `requeueSkipReasonCodes` にある `SKIPPED` は、`QUEUED`（理由は `null`）に戻す。
 * - 深さが `maxDepth` を超えるのは、深さの上限による `SKIPPED` だけである（`discover` と同じ）。
 * 不正な記録は `RangeError` を投げる。
 */
const restoreEntry = (stored: StoredCrawlUrlEntry, index: number, options: CrawlFrontierRestoreOptions): MutableEntry => {
  const invalid = (problem: string): RangeError => new RangeError(`crawl frontier snapshot entry ${index}: ${problem}`);
  const normalized = typeof stored.url === 'string' ? normalizeUrl(stored.url, stored.url, options.allowedQueryParameters) : undefined;
  if (normalized === undefined || !normalized.ok || normalized.url !== stored.url) {
    throw invalid('URL is not in the normalized form');
  }
  const { pageId, depth, state, skipReason } = stored;
  if (!isPageId(pageId)) {
    throw invalid('page ID is not in the page ID format');
  }
  if (!isNonNegativeSafeInteger(depth)) {
    throw invalid('depth must be a non-negative safe integer');
  }
  if (!isCrawlUrlState(state)) {
    throw invalid(`unsupported crawl URL state: ${String(state)}`);
  }
  if (state === 'DISCOVERED') {
    throw invalid('DISCOVERED is a transient state and is never stored');
  }
  let reason: IncompleteReason | null = null;
  if (state === 'SKIPPED') {
    if (skipReason === null || typeof skipReason !== 'object') {
      throw invalid('SKIPPED needs a skip reason');
    }
    if (!isIncompleteReasonCode(skipReason.code)) {
      throw invalid(`unsupported skip reason code: ${String(skipReason.code)}`);
    }
    if (!isIncompleteReasonDetail(skipReason.detail)) {
      throw invalid('skip reason detail must be a string or null');
    }
    reason = Object.freeze({ code: skipReason.code, detail: skipReason.detail });
  } else if (skipReason !== null) {
    throw invalid(`only SKIPPED has a skip reason (state ${state})`);
  }
  const requeued = state === 'AUDITING' || (reason !== null && options.requeueSkipReasonCodes.has(reason.code));
  const entry: MutableEntry = {
    url: normalized.url,
    depth,
    pageId,
    state: requeued ? 'QUEUED' : state,
    skipReason: requeued ? null : reason,
    stateId: stateIdOfUrl(normalized.url),
    stored: null,
    storedReason: null,
  };
  if (options.maxDepth !== undefined && depth > options.maxDepth && !isSkippedByDepthLimit(entry)) {
    throw invalid(`depth ${depth} exceeds the max depth ${options.maxDepth} without ${MAX_DEPTH_REACHED_REASON.code}`);
  }
  return entry;
};

/**
 * Run の BFS の URL の状態、深さ、ページの ID を持つ（Task 14〜17 の設計書 5.6.3）。
 * - FIFO と重複の排除は `CrawlQueue` が受け持つ。状態と深さは、ここが URL ごとに持つ。
 * - ページの ID は、URL を初めて発見したときに、Run の採番器で採番する（発見の順と ID が一致し、決定論的になる）。
 * - 深さが `maxDepth` を超える URL は、キューに入れずに `SKIPPED`（理由 `MAX_DEPTH_REACHED`）にする。
 * - 状態の遷移は、`QUEUED` → `AUDITING` → `AUDITED`・`FAILED` と、まだ終えていない URL の `SKIPPED` と、サイトの不調で捨てた URL
 *   （`detail` のある `SITE_UNAVAILABLE` の `SKIPPED`）を確かめ直す（最大 4 回）ための `SKIPPED` → `AUDITING`（`requeueForRecheck`）だけを
 *   受け付ける。それ以外の遷移は、呼び出し側の誤りとして `Error` を投げる。
 * - 中断した Run の再開のために、記録を `snapshot` で取り出し、`CrawlFrontier.restore` で新しい frontier に作り直せる。
 */
export class CrawlFrontier {
  /** 待ち行列。`CrawlFrontier.restore` が、作り直した待ち行列に置き換えるときだけ代入し直す。 */
  #queue = new CoverageQueue();
  readonly #entries = new Map<string, MutableEntry>();
  /** COV-4: 待ち行列の状態の ID から、URL の記録。 */
  readonly #entriesByStateId = new Map<string, MutableEntry>();
  /** COV-4: `next` で渡し、まだ `completePage` を受けていない状態の ID。 */
  readonly #reading = new Set<string>();
  /**
   * COV-4 の区切り 3: 監査した開いた状態の構造の鍵（受け付けた順）と、その持ち主の画面（DEF-330: その画面の読み直しでは受け付け直す。I-2: 2 つ以上ありうる。
   * 分からなければ空。`snapshot` には書かず、再開では保存済みの画面の記録から作り直す。組の持ち主は、その構造の持ち主）。
   */
  readonly #openedStructureKeys = new Map<string, Set<PageId>>();
  /** COV-4 の区切り 3: 開いた状態の中で押した組（受け付けた順）。 */
  readonly #openedPresses = new Map<string, OpenedPressKey>();
  /**
   * PERF-03 の S7（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: 作業が予約した、確定していない開いた状態の構造の鍵と押す組
   * （鍵・組の文から、作業の取った順ごとの値）。後の作業には渡さないが（I-2: 前の作業は、後の作業の予約があっても受け付けられる）、`snapshot` には書かない
   * （確定で上の 2 つに移し、作り直しで外す）。
   */
  readonly #reservedStructureKeys = new Map<string, Map<number, PageId>>();
  readonly #reservedPresses = new Map<string, Map<number, OpenedPressKey>>();
  /** I-2: 作業（取った順）ごとの、前の作業の確定していない予約を見て受け付けなかった構造の鍵と組の文（`openedRefusalsHold` が照らす。決着で消す）。 */
  readonly #openedRefusals = new Map<number, { readonly structures: Set<string>; readonly presses: Set<string> }>();
  /** DUP: 同じ作りの 1 回目と、点検を終えた画面の中身の表（ページの ID ごとに 1 件。受け付けた順）。 */
  readonly #pageReferences = new Map<PageId, PageReferenceRecord>();
  /**
   * P25: 先入れした辺（読んでいる途中のページの URL・入れた状態の ID・作った記録・見本で代表した行き先の URL）。取り消すか、そのページの `completePage` で
   * 外す。
   */
  #early: {
    readonly url: string;
    readonly stateIds: readonly string[];
    readonly entries: readonly MutableEntry[];
    readonly represented: readonly string[];
  } | null = null;
  /** 見本だけ読む場所（空は全部読む）。 */
  readonly #samplingPaths: readonly string[];
  /** 場所ごとの、その下の記録（見本。前の見本が監査を終えられなければ 2 つ以上）。 */
  readonly #samplesByPlace = new Map<string, MutableEntry[]>();
  /** 見本で代表した行き先（URL ごと。見つけた順）。 */
  readonly #representedBySample = new Map<string, RepresentedPage>();
  /**
   * P25: 先入れを取り消して空いたページの ID（振った順）。次に作る記録が先に使う（先入れなしと同じ ID にする）。使っている採番器は戻さない（`id-allocator.ts`
   * の決まり）。空いた ID はいつも最後に振った ID なので、保存に書く採番器だけを、その数だけ戻す（`reservedPageIdCount`）。
   */
  readonly #reservedPageIds: PageId[] = [];
  /** L14: 深さの上限。`undefined` は上限なし（利用者が指定したときだけ効く）。 */
  readonly #maxDepth: number | undefined;
  readonly #allocator: IdAllocator;

  /** `samplingPaths` は見本だけ読む場所（`samplingPathsOf(config.crawl)`。省略は空で、全部読む）。 */
  constructor(maxDepth: number | undefined, allocator: IdAllocator, samplingPaths: readonly string[] = []) {
    if (maxDepth !== undefined && !isNonNegativeSafeInteger(maxDepth)) {
      throw new RangeError('crawl max depth must be a non-negative safe integer');
    }
    this.#maxDepth = maxDepth;
    this.#allocator = allocator;
    this.#samplingPaths = Object.freeze([...samplingPaths]);
  }

  /**
   * `snapshot` で取り出した記録（保存から読んだ値）から、新しい frontier を作る（中断した Run の再開の設計書 4.2）。
   * - 記録は、発見の順のまま作り直す。`AUDITING` と、理由のコードが `requeueSkipReasonCodes` にある `SKIPPED` は、`QUEUED` に戻す。
   * - 待ち行列は、`QUEUED` の記録を発見の順に並べたものにする。今の作りでは、待ち行列の順は発見の順の `QUEUED` と一致する
   *   （`discover` が発見の順に入れ、`next` が先頭から出すため）。受け付けたことのある URL は、深さの上限による `SKIPPED` を除く、
   *   すべての記録の URL にする（`discover` は、深さを超えた URL を待ち行列に入れない）。
   * - その後の `discover` は、`allocator` で新しい URL のページの ID を採番し、`maxDepth` で深さを確かめる。
   * 不正な記録（`restoreEntry`）は `RangeError`、同じ URL と同じページの ID が2回ある場合は `Error` を投げる。
   */
  static restore(snapshot: StoredCrawlFrontierSnapshot, options: CrawlFrontierRestoreOptions): CrawlFrontier {
    const frontier = new CrawlFrontier(options.maxDepth, options.allocator, options.samplingPaths);
    const pageIds = new Set<PageId>();
    snapshot.entries.forEach((stored, index) => {
      const entry = restoreEntry(stored, index, options);
      if (frontier.#entries.has(entry.url)) {
        throw new Error(`crawl frontier snapshot lists a URL twice: ${entry.url}`);
      }
      if (pageIds.has(entry.pageId)) {
        throw new Error(`crawl frontier snapshot lists a page ID twice: ${entry.pageId}`);
      }
      pageIds.add(entry.pageId);
      frontier.#entries.set(entry.url, entry);
    });
    const entries = [...frontier.#entries.values()];
    for (const entry of entries) {
      frontier.#entriesByStateId.set(entry.stateId, entry);
      frontier.#addSample(entry);
    }
    // 似た画面を見本だけ読む（設計書 2.2 の再開）: 見本の決まりは記録から作り直し（`#addSample`）、代表した行き先は保存から読む（前に外した画面は戻さない）。
    const represented: unknown = snapshot.representedBySample ?? [];
    if (!Array.isArray(represented)) {
      throw new RangeError('crawl frontier snapshot has represented pages that are not a list');
    }
    for (const page of represented as readonly unknown[]) {
      const { path, url } = (typeof page === 'object' && page !== null ? page : {}) as Record<string, unknown>;
      const normalized = typeof url === 'string' ? normalizeUrl(url, url, options.allowedQueryParameters) : undefined;
      if (normalized === undefined || !normalized.ok || normalized.url !== url || typeof path !== 'string'
        || samplingPlaceOf(normalized.url, frontier.#samplingPaths) !== path || frontier.#entries.has(normalized.url)) {
        throw new RangeError('crawl frontier snapshot has a represented page that is not a page under a sampling place');
      }
      frontier.#representedBySample.set(normalized.url, Object.freeze({ path, url: normalized.url }));
    }
    // COV-4 の区切り 3（設計者の判断 2026-11-10）: 監査した開いた状態の構造の鍵。前の版の保存（欄がない）は、空の集合として読む。
    const openedKeys: unknown = snapshot.openedStructureKeys ?? [];
    if (!Array.isArray(openedKeys) || !openedKeys.every((key) => typeof key === 'string' && isSha256Fingerprint(key))) {
      throw new RangeError('crawl frontier snapshot has opened structure keys that are not fingerprint digests');
    }
    for (const key of openedKeys as readonly string[]) {
      frontier.#openedStructureKeys.set(key, new Set());
    }
    const presses: unknown = snapshot.openedPresses ?? [];
    if (!Array.isArray(presses) || !presses.every(isOpenedPressKey)) {
      throw new RangeError('crawl frontier snapshot has opened presses that are not pressed pairs');
    }
    for (const press of presses as readonly OpenedPressKey[]) {
      frontier.#openedPresses.set(openedPressKeyText(press), Object.freeze({ ...press }));
    }
    // DUP: 同じ作りの 1 回目と、点検を終えた画面の中身の表。前の版の保存（欄がない）は、空として読む。
    const references: unknown = snapshot.pageReferences ?? [];
    if (!Array.isArray(references) || !references.every(isPageReferenceRecord)) {
      throw new RangeError('crawl frontier snapshot has page references that are not page reference records');
    }
    for (const reference of references as readonly PageReferenceRecord[]) {
      frontier.acceptPageReference(reference);
    }
    if (snapshot.coverage !== undefined) {
      // COV-4: 今の版の保存。待ち行列は書き出しから作り直す（取り出して読み終えていない状態は、`next` がもう一度渡す。記録が終えていれば飛ばす）。
      frontier.#queue = CoverageQueue.restore(snapshot.coverage);
      return frontier;
    }
    // COV-4（設計者の判断 2026-11-10）: 前の版の保存（待ち行列の書き出しがない）は、記録から読み替える。終えた記録（AUDITED・FAILED・SKIPPED）は読み終えた
    // 状態にし（その後に同じ URL が辺に出ても、入れない）、QUEUED（監査の途中だった AUDITING と、戻す理由の SKIPPED を含む）を発見の順に入口にする。
    // 深さの上限による SKIPPED は、今までどおり待ち行列に入れない（`discover` と同じ）。
    const queue = new CoverageQueue();
    for (const entry of entries) {
      if (entry.state !== 'QUEUED' && !isSkippedByDepthLimit(entry)) {
        queue.enqueue({ kind: 'LINK', url: entry.url, frame: null, openedRegion: null }, { depth: entry.depth });
      }
    }
    for (let item = queue.next(); item !== undefined; item = queue.next()) {
      queue.completeRead(item.stateId, { structureKey: UNREAD_PAGE_STRUCTURE_KEY, edges: [] });
    }
    for (const entry of entries) {
      if (entry.state === 'QUEUED') {
        queue.enqueue({ kind: 'LINK', url: entry.url, frame: null, openedRegion: null }, { depth: entry.depth });
      }
    }
    frontier.#queue = queue;
    return frontier;
  }

  /** すべての URL の記録（発見の順。`entries` と同じ形）と、COV-4 の待ち行列の書き出し。深く凍結した、JSON にできる値。frontier は変えない。 */
  snapshot(): CrawlFrontierSnapshot {
    // Q41: 記録・押した組・画面の表は、凍結した同じ値を使い回す（変わらない記録は、前の写しと同じ値。保存の変わった分を、同じ値かで見分ける）。項目はどれも
    // 凍結した値なので、配列と全体を凍結すれば深く凍結した値になる（項目をたどり直さない）。
    return Object.freeze({
      entries: Object.freeze(Array.from(this.#entries.values(), storedEntryOf)),
      coverage: this.#queue.snapshot(),
      openedStructureKeys: Object.freeze([...this.#openedStructureKeys.keys()]),
      openedPresses: Object.freeze([...this.#openedPresses.values()]),
      pageReferences: Object.freeze([...this.#pageReferences.values()]),
      ...(this.#samplingPaths.length === 0 ? {} : { representedBySample: Object.freeze([...this.#representedBySample.values()]) }),
    });
  }

  /** 似た画面を見本だけ読む: 見本で代表した行き先（見つけた順。凍結した値）。 */
  pagesRepresentedBySample(): readonly RepresentedPage[] {
    return Object.freeze([...this.#representedBySample.values()]);
  }

  /** Q41: その URL の今の状態（発見していなければ `undefined`）。 */
  stateOf(url: string): CrawlUrlState | undefined {
    return this.#entries.get(url)?.state;
  }

  /**
   * DUP: 点検を終えた画面を、同じ作りの表に受け付ける（同じページの ID は、後のもの（読み直し）で、受け付けた順のまま置き換える）。表は `snapshot` に残り、
   * 再開でも引き継ぐ。形の違う値は `RangeError`。
   */
  acceptPageReference(reference: PageReferenceRecord): void {
    if (!isPageReferenceRecord(reference)) {
      throw new RangeError('page reference must have a fingerprint template key, a page ID, a depth and a content digest or null');
    }
    this.#pageReferences.set(reference.pageId, Object.freeze({ ...reference }));
  }

  /** DUP: 同じ作りの表（受け付けた順）。表に聞く判定は `page-audit-plan.ts` の `samenessAnswersAmong`（PERF-03 の S10 の見込みの表と 1 か所）。 */
  pageReferences(): readonly PageReferenceRecord[] {
    return [...this.#pageReferences.values()];
  }

  /**
   * COV-4 の区切り 3（入れ子の開いた状態。設計者の判断 2026-11-10）: 開いた状態の中で押す組を受け付ける。Run の全体で初めての組なら記録して真（押す）、見た組
   * なら偽。押した組は `snapshot` に残る（再開の後も押し直さない）。形の違う値は `RangeError`。
   * PERF-03 の S7: `work` を渡すと、その作業の予約にする（I-2: 論理の順で後の作業には偽。`snapshot` には `confirmOpenedReservations` の後に残る）。
   */
  acceptOpenedPress(press: OpenedPressKey, work?: PageWorkId): boolean {
    if (!isOpenedPressKey(press)) {
      throw new RangeError('opened press must have a fingerprint structure key, a candidate ID and a non-negative ordinal');
    }
    const order = work === undefined ? null : reservationOrderOf(work);
    const text = openedPressKeyText(press);
    // 読み直しで受け付け直せるかは、前に受け付けたときの構造の持ち主で見る（読み直しでは文が変わって、別の構造の鍵になりうる）。
    const known = this.#openedPresses.get(text);
    if ((known !== undefined && !this.#rereadsOpened(known.structureKey, work))
      || this.#reservedEarlier(this.#reservedPresses.get(text), order, () => this.#refusalsOf(order).presses.add(text))) {
      return false;
    }
    const accepted = Object.freeze({
      structureKey: press.structureKey, ...(press.expandKey === undefined ? {} : { expandKey: press.expandKey }), candidateId: press.candidateId, ordinal: press.ordinal,
    });
    if (order === null) {
      this.#openedPresses.set(text, accepted);
    } else {
      reserve(this.#reservedPresses, text, order, accepted);
    }
    return true;
  }

  /**
   * I-2（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` の変更履歴）: 作業 `order` から見て、自分か前の作業の予約があるか（後の作業の
   * 予約だけなら偽）。前の作業の予約なら `refused` を呼ぶ。作業のない呼び出し（`null`）は、どの予約でも真。
   */
  #reservedEarlier(reserved: ReadonlyMap<number, unknown> | undefined, order: number | null, refused: () => void): boolean {
    if (reserved === undefined) {
      return false;
    }
    if (order === null || reserved.has(order)) {
      return true;
    }
    const earlier = [...reserved.keys()].some((owner) => owner < order);
    if (earlier) {
      refused();
    }
    return earlier;
  }

  #refusalsOf(order: number | null): { readonly structures: Set<string>; readonly presses: Set<string> } {
    const refusals = (order === null ? undefined : this.#openedRefusals.get(order)) ?? { structures: new Set<string>(), presses: new Set<string>() };
    if (order !== null) {
      this.#openedRefusals.set(order, refusals);
    }
    return refusals;
  }

  /**
   * I-2: 確定のときの照らし。`work` が、前の作業の予約を見て受け付けなかった構造と組が、どれも確定したか。前の作業が作り直し・捨てで外していれば偽（その証拠は残って
   * いないので、`work` も作り直して受け付け直す。DEF-325 の照らしと同じ）。
   */
  openedRefusalsHold(work: PageWorkId): boolean {
    const refusals = this.#openedRefusals.get(reservationOrderOf(work));
    return refusals === undefined
      || ([...refusals.structures].every((key) => this.#openedStructureKeys.has(key)) && [...refusals.presses].every((text) => this.#openedPresses.has(text)));
  }

  /**
   * COV-4 の区切り 3（設計者の判断 2026-11-10）: 開いた状態の構造の鍵を受け付ける。Run の全体で初めての鍵なら記録して真（その状態を監査する）、見た鍵なら偽。
   * 見た鍵は `snapshot` に残り、再開の後も同じ状態を 2 回監査しない。digest でない値は `RangeError`。
   * PERF-03 の S7: `work` を渡すと、その作業の予約にする（I-2: 論理の順で後の作業には偽。`snapshot` には `confirmOpenedReservations` の後に残る）。
   */
  acceptOpenedStructure(structureKey: string, work?: PageWorkId): boolean {
    if (!isSha256Fingerprint(structureKey)) {
      throw new RangeError('opened structure key must be a fingerprint digest');
    }
    const order = work === undefined ? null : reservationOrderOf(work);
    if ((this.#openedStructureKeys.has(structureKey) && !this.#rereadsOpened(structureKey, work))
      || this.#reservedEarlier(this.#reservedStructureKeys.get(structureKey), order, () => this.#refusalsOf(order).structures.add(structureKey))) {
      return false;
    }
    if (order === null || work === undefined) {
      this.#openedStructureKeys.set(structureKey, new Set());
    } else {
      reserve(this.#reservedStructureKeys, structureKey, order, work.pageId);
    }
    return true;
  }

  /**
   * M-3: `work` が受け付けた構造の鍵の予約だけを外す（その開いた状態の確かめが、記録を残さずに終わった）。ほかにその鍵を持つ作業も確定もなければ真（`releaseOpenedReservations`
   * の返す鍵と同じ扱い）。
   */
  releaseOpenedStructure(structureKey: string, work: PageWorkId): boolean {
    return unreserve(this.#reservedStructureKeys, structureKey, reservationOrderOf(work)) && !this.holdsOpenedStructure(structureKey);
  }

  /** DEF-330: `work` が、確定した構造の鍵の持ち主の画面の読み直し（EV-5）か（読み直しだけが、自分の画面の鍵と組を受け付け直す）。 */
  #rereadsOpened(structureKey: string, work: PageWorkId | undefined): boolean {
    return work !== undefined && work.revisit !== null && this.#openedStructureKeys.get(structureKey)?.has(work.pageId) === true;
  }

  /**
   * PERF-03 の S7: 作業の予約（開いた状態の構造の鍵と押す組）を確定する（予約した順に `snapshot` に残る）。結果を残す作業だけが呼ぶ（DEF-330: 捨てる作業は
   * `releaseOpenedReservations`）。DEF-330: 前の結果を置き換えた読み直しなら、その画面の鍵と組のうち受け付け直さなかったもの（証拠が置き換わって残っていない）は
   * 外す（後の画面が受け付けられる）。外した構造の鍵を返す。
   */
  confirmOpenedReservations(work: PageWorkId): ReadonlySet<string> {
    const order = reservationOrderOf(work);
    const dropped = new Set<string>();
    this.#openedRefusals.delete(order);
    if (work.revisit !== null) {
      // ほかにも持ち主の画面がある鍵とその組は、その画面の証拠が残るので外さない。
      for (const [text, press] of this.#openedPresses) {
        const owners = this.#openedStructureKeys.get(press.structureKey);
        if (owners?.size === 1 && owners.has(work.pageId) && this.#reservedPresses.get(text)?.has(order) !== true) {
          this.#openedPresses.delete(text);
        }
      }
      for (const [key, owners] of this.#openedStructureKeys) {
        if (this.#reservedStructureKeys.get(key)?.has(order) !== true && owners.delete(work.pageId) && owners.size === 0) {
          this.#openedStructureKeys.delete(key);
          dropped.add(key);
        }
      }
    }
    for (const [key, reserved] of [...this.#reservedStructureKeys]) {
      const pageId = reserved.get(order);
      if (pageId !== undefined && unreserve(this.#reservedStructureKeys, key, order)) {
        this.#openedStructureKeys.set(key, (this.#openedStructureKeys.get(key) ?? new Set<PageId>()).add(pageId));
      }
    }
    for (const [text, reserved] of [...this.#reservedPresses]) {
      const press = reserved.get(order);
      if (press !== undefined && unreserve(this.#reservedPresses, text, order)) {
        this.#openedPresses.set(text, press);
      }
    }
    return dropped;
  }

  /**
   * PERF-03 の S7: 作業の確定していない予約を外す（作り直し・結果を捨てる作業。後の作業が受け付けられる。確定した鍵と組は失わない）。外した構造の鍵のうち、確定した
   * 鍵でも、ほかの作業の予約でもないものを返す（DEF-330: その構造を「見た」とした結果は使い回さない）。
   */
  releaseOpenedReservations(work: PageWorkId): ReadonlySet<string> {
    const order = reservationOrderOf(work);
    const released = new Set<string>();
    this.#openedRefusals.delete(order);
    for (const key of [...this.#reservedStructureKeys.keys()]) {
      if (this.releaseOpenedStructure(key, work)) {
        released.add(key);
      }
    }
    for (const text of [...this.#reservedPresses.keys()]) {
      unreserve(this.#reservedPresses, text, order);
    }
    return released;
  }

  /**
   * DEF-330: 再開の初めに、確定した構造の鍵の持ち主を、保存済みの画面の記録（`owners`。鍵から、その構造を監査した画面）から作り直す。どの画面の記録にもない鍵
   * （前の版が捨てた試行の分など。証拠が Run に残っていない）とその組は外し、受け付け直せるようにする。
   */
  adoptOpenedStructureOwners(owners: ReadonlyMap<string, ReadonlySet<PageId>>): void {
    for (const key of this.#openedStructureKeys.keys()) {
      const pages = owners.get(key);
      if (pages === undefined) {
        this.#openedStructureKeys.delete(key);
      } else {
        this.#openedStructureKeys.set(key, new Set(pages));
      }
    }
    for (const [text, { structureKey }] of this.#openedPresses) {
      if (!this.#openedStructureKeys.has(structureKey)) {
        this.#openedPresses.delete(text);
      }
    }
  }

  /** DEF-330: 構造の鍵が受け付けられているか（確定・予約を問わない）。 */
  holdsOpenedStructure(structureKey: string): boolean {
    return this.#openedStructureKeys.has(structureKey) || this.#reservedStructureKeys.has(structureKey);
  }

  /** DEF-330: 確定した構造の鍵の持ち主の画面（鍵がないか、持ち主が分からなければ空）。 */
  openedStructureOwners(structureKey: string): ReadonlySet<PageId> {
    return this.#openedStructureKeys.get(structureKey) ?? new Set();
  }

  /** 発見した URL の数（開始の URL を含む。設計書 5.6.5 の `discoveredPageCount`）。 */
  get discoveredCount(): number {
    return this.#entries.size;
  }

  /**
   * URL を深さ `depth` で発見する。初めての URL なら、ページの ID を採番し、深さが上限以内ならキューに入れる（`QUEUED`）。
   * 上限を超えるなら `SKIPPED`（`MAX_DEPTH_REACHED`）にする。すでに発見していた URL は、何もしない（`KNOWN`）。
   * BFS では、先に発見した深さが最も浅いので、後から浅い深さで発見し直すことはない。
   * OP-I（I2）: `options.preferred` の URL は、待ち行列で印のない URL より先に読む（操作さがしの段だけが渡す。点検の段の Run Coordinator は渡さず、今までどおり
   * BFS の順）。ページの ID・深さの上限・重複の排除は変えない。印のある URL は、深さの浅い印のない URL より先に読むことがある。
   */
  discover(url: NormalizedHttpUrlEvidence, depth: number, options: CrawlEnqueueOptions = {}): CrawlDiscovery {
    if (!isNonNegativeSafeInteger(depth)) {
      throw new RangeError('crawl depth must be a non-negative safe integer');
    }
    if (this.#entries.has(url)) {
      return 'KNOWN';
    }
    const entry = this.#addEntry(url, depth);
    if (entry.state === 'SKIPPED') {
      return 'SKIPPED';
    }
    const result = this.#queue.enqueue({ kind: 'LINK', url, frame: null, openedRegion: null }, { depth, preferred: options.preferred === true });
    if (result.status !== 'QUEUED') {
      throw new Error(`crawl queue rejected a newly discovered URL (${result.status})`);
    }
    entry.state = 'QUEUED';
    return 'QUEUED';
  }

  /**
   * COV-4（網羅の設計書 3.2）: 読んだページの事実（構造の鍵と出た辺）を待ち行列に渡す。待ち行列が、まだ見ていない場所の辺を入れ、終わりのない続きを閉じる。
   * 新しく入った URL の記録（ページの ID は見つけた順に採番。深さは記録だけで、利用者が上限を指定したときだけ、超えた URL を `SKIPPED`）を返す。
   * 監査を終えた（`markFinished`）・飛ばした URL に、1 回だけ呼ぶ。2 回目（確かめ直しの後など）は、辺を見つけた元のない入口として入れる（続きは閉じない）。
   */
  completePage(url: NormalizedHttpUrlEvidence, outcome: CrawlPageOutcome): readonly CrawlUrlEntry[] {
    const entry = this.#entry(url);
    if (this.#early?.url === url) {
      this.#early = null;
    }
    const edges = outcome.edges.filter((edge) => edge.url !== url);
    const queued = new Set<string>();
    if (this.#reading.delete(entry.stateId)) {
      const result = this.#queue.completeRead(entry.stateId, {
        structureKey: outcome.structureKey,
        edges: edges.map((edge) => ({ kind: edge.kind, url: edge.url, frame: null, openedRegion: null })),
      });
      for (const stateId of result.queuedStateIds) {
        queued.add(stateId);
      }
    } else {
      for (const edge of edges) {
        const result = this.#queue.enqueue({ kind: edge.kind, url: edge.url, frame: null, openedRegion: null }, { depth: entry.depth + 1 });
        if (result.status === 'QUEUED') {
          queued.add(result.stateId);
        }
      }
    }
    return this.#addQueuedEdges(edges, queued, entry.depth + 1).created.map((created) => this.#snapshot(created));
  }

  /**
   * P25: 読んでいる途中のページ（`next` で渡し、まだ `completePage` を受けていない、鎖の始まりの URL）の移動の辺を、確定の前に入れる。記録の作り方・ページの ID の
   * 振り方・辺の順は `completePage` と同じ（後の `completePage` では、同じ辺は見た状態になり、記録を作り直さない）。新しく入った URL の記録を返す。
   * 取り消せるのは、最後に先入れしたページの分だけ（`withdrawEarlyEdges`）。
   */
  addEarlyEdges(url: NormalizedHttpUrlEvidence, outcomeEdges: CrawlPageOutcome['edges']): readonly CrawlUrlEntry[] {
    const entry = this.#entry(url);
    if (!this.#reading.has(entry.stateId) || this.#early !== null) {
      throw new Error('crawl early edges need a page being read, once');
    }
    const edges = outcomeEdges.filter((edge) => edge.url !== url);
    const stateIds = this.#queue.addEarlyEdges(entry.stateId, edges.map((edge) => ({ kind: edge.kind, url: edge.url, frame: null, openedRegion: null })));
    const { created, represented } = this.#addQueuedEdges(edges, new Set(stateIds), entry.depth + 1);
    this.#early = { url, stateIds, entries: created, represented };
    return created.map((added) => this.#snapshot(added));
  }

  /**
   * 待ち行列に入った（場所の鍵がまだなかった）辺だけに、記録を作る（辺の順。閉じた続きの辺は入らないので、記録も作らない。`completePage` と先入れの 1 か所）。
   * 似た画面を見本だけ読む（設計書 2.2）: 見本だけ読む場所の下の画面は、その場所に生きている見本（待っている・読んでいる・読み終えた記録）があれば記録を
   * 作らず、見本で代表した行き先にする。見本の決まりは、待ち行列に入れる時に決める（レーンの数に左右されない）。待ち行列の場所の鍵には入れたままにし
   * （終わりのない続きの閉じ方を全部読むときと同じにする）、`next` が記録のない状態として読まずに飛ばす。
   */
  #addQueuedEdges(edges: readonly CrawlPageEdge[], queued: ReadonlySet<string>, depth: number): { readonly created: MutableEntry[]; readonly represented: string[] } {
    const created: MutableEntry[] = [];
    const represented: string[] = [];
    for (const edge of edges) {
      if (!queued.has(stateIdOfUrl(edge.url)) || this.#entries.has(edge.url) || this.#representedBySample.has(edge.url)) {
        continue;
      }
      const place = samplingPlaceOf(edge.url, this.#samplingPaths);
      if (place !== null && this.#hasLiveSample(place)) {
        this.#representedBySample.set(edge.url, Object.freeze({ path: place, url: edge.url }));
        represented.push(edge.url);
        continue;
      }
      const entry = this.#addEntry(edge.url, depth);
      if (entry.state !== 'SKIPPED') {
        entry.state = 'QUEUED';
      }
      created.push(entry);
    }
    return { created, represented };
  }

  /** 場所に、生きている見本（監査を終えられなかった・飛ばした記録でないもの）があるか。 */
  #hasLiveSample(place: string): boolean {
    return (this.#samplesByPlace.get(place) ?? []).some((entry) => entry.state !== 'FAILED' && entry.state !== 'SKIPPED');
  }

  /** 見本だけ読む場所の下の記録を、その場所の見本にする（記録を作るときと、作り直すとき）。 */
  #addSample(entry: MutableEntry): void {
    const place = samplingPlaceOf(entry.url, this.#samplingPaths);
    if (place !== null) {
      this.#samplesByPlace.set(place, [...(this.#samplesByPlace.get(place) ?? []), entry]);
    }
  }

  /**
   * P25: 先入れした辺を取り消す（入れる前と同じ記録・待ち行列に戻す。先入れした URL の記録は、状態によらず消す）。先入れがなければ何もしない。消した記録の
   * ページの ID は、次に作る記録が振った順に使う（先入れの後、確定の前に、ほかの URL の記録は作らないので、空いた ID はいつも最後に振った ID）。
   */
  withdrawEarlyEdges(): readonly string[] {
    const early = this.#early;
    if (early === null) {
      return [];
    }
    this.#reservedPageIds.unshift(...early.entries.map(({ pageId }) => pageId));
    this.#queue.withdrawEarlyStates(early.stateIds);
    for (const created of early.entries) {
      this.#entries.delete(created.url);
      this.#entriesByStateId.delete(created.stateId);
      this.#reading.delete(created.stateId);
      for (const [place, samples] of this.#samplesByPlace) {
        this.#samplesByPlace.set(place, samples.filter((sample) => sample !== created));
      }
    }
    // 似た画面を見本だけ読む: 先入れで代表した行き先も戻す（見本の決まりも先入れの前に戻る）。
    for (const url of early.represented) {
      this.#representedBySample.delete(url);
    }
    this.#early = null;
    return early.entries.map(({ url }) => url);
  }

  /** P25: 先入れの取り消しで空き、まだ使っていないページの ID の数（保存に書く採番器の次のページの連番を、この数だけ戻す）。 */
  get reservedPageIdCount(): number {
    return this.#reservedPageIds.length;
  }

  /**
   * 次に監査する URL（待ち行列の順）。なければ `undefined`。状態は変えない（`QUEUED` のまま）。COV-4: 待ち行列から渡された状態のうち、記録がもう終えている
   * もの（深さの上限で飛ばした URL・再開の前に終えた URL）は、読み終えたことにして次へ進む。
   */
  next(): CrawlUrlEntry | undefined {
    for (let item = this.#queue.next(); item !== undefined; item = this.#queue.next()) {
      const entry = this.#entriesByStateId.get(item.stateId);
      if (entry !== undefined && entry.state === 'QUEUED' && !item.rebuild) {
        this.#reading.add(entry.stateId);
        return this.#snapshot(entry);
      }
      this.#queue.completeRead(item.stateId, { structureKey: UNREAD_PAGE_STRUCTURE_KEY, edges: [] });
    }
    return undefined;
  }

  markAuditing(url: NormalizedHttpUrlEvidence): void {
    this.#transition(url, ['QUEUED'], 'AUDITING');
  }

  /**
   * サイトの不調で捨てた URL（理由のコードが `SITE_UNAVAILABLE` で、`detail` のある `SKIPPED`。止まるきっかけのページの印）を、同じ実行の
   * 中で確かめ直す（1 ページにつき最大 4 回。回数は Run Coordinator が数える）ために、`AUDITING` に戻す（理由は `null` にする。サイトが
   * 応答しないときに Run を止める設計書 3.5.2、3.6.2）。
   * 待ち行列は通さない（次に監査するのは、呼び出し側が持っている、その URL の記録である）。`snapshot` と `restore` の形は変えない。
   * ほかの状態と理由（始めなかった URL の、`detail` のない `SITE_UNAVAILABLE` を含む）からは戻さず、呼び出し側の誤りとして `Error` を投げる。
   */
  requeueForRecheck(url: NormalizedHttpUrlEvidence): void {
    const entry = this.#entry(url);
    const reason = entry.skipReason;
    if (entry.state !== 'SKIPPED' || reason?.code !== SITE_UNAVAILABLE_SKIP_REASON.code || reason.detail === null) {
      throw new Error(
        `invalid crawl URL state transition: ${entry.state}${reason === null ? '' : ` (${reason.code})`} -> AUDITING for a recheck`,
      );
    }
    this.#transition(url, ['SKIPPED'], 'AUDITING').skipReason = null;
  }

  /**
   * EV-5: 再開の前に終えた URL（`AUDITED`・`FAILED`）を、読み直すために `AUDITING` に戻す（再開の列の先に置く画面。`src/orchestration/resume-revisit.ts`）。
   * 待ち行列は通さない（次に監査するのは、呼び出し側が持っている、その URL の記録である）。`snapshot` と `restore` の形は変えない。
   */
  reopenForRevisit(url: NormalizedHttpUrlEvidence): void {
    this.#transition(url, ['AUDITED', 'FAILED'], 'AUDITING');
  }

  /** 監査を終えた。ページの状態が `FAILED` なら `FAILED`、それ以外（`AUDITED`、`PARTIAL`、`SKIPPED`）は `AUDITED` にする。 */
  markFinished(url: NormalizedHttpUrlEvidence, pageStatus: PageAuditStatus): void {
    this.#transition(url, ['AUDITING'], pageStatus === 'FAILED' ? 'FAILED' : 'AUDITED');
  }

  /** まだ終えていない URL（`QUEUED` か `AUDITING`）を、`reason` で `SKIPPED` にする。 */
  markSkipped(url: NormalizedHttpUrlEvidence, reason: IncompleteReason): void {
    this.#transition(url, ['QUEUED', 'AUDITING'], 'SKIPPED').skipReason = reason;
  }

  /** キューに残っている URL を、発見の順に取り出す（残りをすべて `SKIPPED` にするため）。 */
  drain(): CrawlUrlEntry[] {
    const drained: CrawlUrlEntry[] = [];
    for (let entry = this.next(); entry !== undefined; entry = this.next()) {
      drained.push(entry);
    }
    return drained;
  }

  /** すべての URL の記録（発見の順）。 */
  entries(): CrawlUrlEntry[] {
    return [...this.#entries.values()].map((entry) => this.#snapshot(entry));
  }

  #entry(url: string): MutableEntry {
    const entry = this.#entries.get(url);
    if (entry === undefined) {
      throw new Error(`crawl URL was not discovered: ${url}`);
    }
    return entry;
  }

  #transition(url: string, from: readonly CrawlUrlState[], to: CrawlUrlState): MutableEntry {
    const entry = this.#entry(url);
    if (!from.includes(entry.state)) {
      throw new Error(`invalid crawl URL state transition: ${entry.state} -> ${to}`);
    }
    entry.state = to;
    return entry;
  }

  #snapshot(entry: MutableEntry): CrawlUrlEntry {
    const { url, depth, pageId, state, skipReason } = entry;
    return Object.freeze({ url, depth, pageId, state, skipReason });
  }

  /** 初めての URL の記録を作る（ページの ID を採番する。深さが利用者の上限を超えるなら `SKIPPED`、ほかは `DISCOVERED`）。 */
  #addEntry(url: NormalizedHttpUrlEvidence, depth: number): MutableEntry {
    const entry: MutableEntry = {
      url, depth, pageId: this.#reservedPageIds.shift() ?? this.#allocator.allocatePageId(), state: 'DISCOVERED', skipReason: null, stateId: stateIdOfUrl(url), stored: null, storedReason: null,
    };
    this.#entries.set(url, entry);
    this.#entriesByStateId.set(entry.stateId, entry);
    this.#addSample(entry);
    if (this.#maxDepth !== undefined && depth > this.#maxDepth) {
      entry.state = 'SKIPPED';
      entry.skipReason = MAX_DEPTH_REACHED_REASON;
    }
    return entry;
  }
}
