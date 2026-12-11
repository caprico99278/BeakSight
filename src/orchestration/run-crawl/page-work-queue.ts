import type { PageId } from '../../core/contracts.js';
import type { CrawlUrlEntry } from '../crawl-frontier.js';
import { revisitOrderOf } from '../resume-revisit.js';
import type { RevisitCandidate } from './restored-run-pages.js';

/** 次に監査する記録と、それが読み直しなら、その候補（ほかは `null`）。`reclaimed` は、捨てた作業の取り直し（PERF-03 の S11。記録は `AUDITING` のまま）。 */
export interface NextPageWork {
  readonly entry: CrawlUrlEntry;
  readonly revisiting: RevisitCandidate | null;
  readonly reclaimed: boolean;
}

/** 読み直しの列の 1 件。 */
interface RevisitWork {
  readonly entry: CrawlUrlEntry;
  readonly candidate: RevisitCandidate;
}

/**
 * A-02: 巡回の待ち行列より先に取る作業の持ち主。取る順は、確かめ直し・読み直し・捨てた作業の取り直し・待ち行列。
 * - 段階的に確かめ直す（サイトが応答しないときに Run を止める設計書 3.5.2、3.6.2）。不調で捨てたページを、待った後にもう 1 回監査するときは、待ち行列を通さずに、
 *   その記録を次に監査する。URL ごとの確かめ直しの回数は、1 つの実行の中で同じ URL につき `SITE_UNAVAILABLE_RECHECK_DELAYS_MS` の数（4 回）までにするために持つ
 *   （最後の確かめ直しの試行でまた不調なら、今までどおり止める）。
 * - EV-5（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 2 章・3.5）: 時間切れで止まった Run を続けるときは、終えたページのうち、一部だけ終わったページと
 *   確かめを待つ指摘のあるページ（`revisitOrderOf` の順。前の回までに読み直しを終えたページは除く）を、まだ見ていないページより先に読み直す。読み直しは今のページの
 *   読み込みと同じ流れ（移動の間隔の守りの中）で、確かめを待つ指摘が減らなくなったら終える（`readAgainAfterRevisit`）。
 */
export class PageWorkQueue {
  readonly #revisits: RevisitWork[];
  #recheckEntry: CrawlUrlEntry | null = null;
  readonly #recheckedUrls = new Map<string, number>();

  /**
   * `entries` は巡回の記録の今の記録、`revisits` は保存から戻した読み直す候補（URL を鍵に）。`revisitsPages` が偽（時間切れの後の再開でない）なら、読み直さない。
   */
  constructor(input: {
    readonly revisitsPages: boolean;
    readonly entries: readonly CrawlUrlEntry[];
    readonly revisits: ReadonlyMap<string, RevisitCandidate>;
    readonly revisited: (pageId: PageId) => boolean;
  }) {
    this.#revisits = input.revisitsPages
      ? [...revisitOrderOf(input.entries
        .filter(({ state, pageId }) => (state === 'AUDITED' || state === 'FAILED') && !input.revisited(pageId))
        .flatMap((entry) => {
          const candidate = input.revisits.get(entry.url);
          return candidate === undefined ? [] : [{ entry, candidate, fact: candidate.fact }];
        }))]
      : [];
  }

  /** 次の作業（待ち行列の取り出しは `takeDropped` と `takeQueued` が行う）。 */
  next(takeDropped: () => CrawlUrlEntry | undefined, takeQueued: () => CrawlUrlEntry | undefined): NextPageWork | undefined {
    const recheck = this.#recheckEntry;
    if (recheck === null) {
      const queued = this.#revisits.shift();
      if (queued !== undefined) {
        return { entry: queued.entry, revisiting: queued.candidate, reclaimed: false };
      }
      const dropped = takeDropped();
      if (dropped !== undefined) {
        return { entry: dropped, revisiting: null, reclaimed: true };
      }
      const entry = takeQueued();
      return entry === undefined ? undefined : { entry, revisiting: null, reclaimed: false };
    }
    this.#recheckEntry = null;
    return { entry: recheck, revisiting: null, reclaimed: false };
  }

  /** 確かめ直しか読み直しが残っているか（それらは、ほかの作業と重ねない。設計書 1 章の「直列に戻すもの」）。 */
  get hasSerialWork(): boolean {
    return this.#recheckEntry !== null || this.#revisits.length > 0;
  }

  /** DEF-330 の I-1: まだ列に残る読み直しの画面か。 */
  rereadPending(pageId: PageId): boolean {
    return this.#revisits.some(({ entry }) => entry.pageId === pageId);
  }

  /** 列にある読み直しの画面の URL と ID（再開の後の覚えの作り直しで、読み直す画面の記録を使わない）。 */
  rereadPages(): { readonly urls: ReadonlySet<string>; readonly pageIds: ReadonlySet<PageId> } {
    return {
      urls: new Set(this.#revisits.map(({ entry }) => entry.url)),
      pageIds: new Set(this.#revisits.map(({ entry }) => entry.pageId)),
    };
  }

  /** この記録を、この実行で何回確かめ直したか（0 なら 1 回目の試行）。 */
  recheckCountOf(url: string): number {
    return this.#recheckedUrls.get(url) ?? 0;
  }

  /** 待った後の確かめ直しで、同じ記録（同じ `pageId`）を次に監査する。 */
  recheck(entry: CrawlUrlEntry, count: number): void {
    this.#recheckedUrls.set(entry.url, count);
    this.#recheckEntry = entry;
  }

  /** EV-5: もう 1 回読み直す（列の先に戻す）。 */
  readAgain(entry: CrawlUrlEntry, candidate: RevisitCandidate): void {
    this.#revisits.unshift({ entry, candidate });
  }
}
