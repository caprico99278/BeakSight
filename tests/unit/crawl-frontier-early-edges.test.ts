// P25: 入口の画面の先入れ（`CrawlFrontier.addEarlyEdges`）。確定の前に Desktop の Link の辺を入れても、後の `completePage` を合わせた結果（記録・ページの ID・
// 待ち行列の順・終わりのない続きの閉じ方）は、確定のときにまとめて入れた場合と同じ。取り消し（`withdrawEarlyEdges`）は、先入れの前の写しと採番に戻す。
// ブラウザを使わない。
import { describe, expect, it } from 'vitest';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { createSha256Fingerprint } from '../../src/core/ids.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { CrawlFrontier, type CrawlPageEdge } from '../../src/orchestration/crawl-frontier.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';

const ORIGIN = 'https://example.com';

const url = (path: string): NormalizedHttpUrlEvidence => {
  const normalized = normalizeUrl(`${ORIGIN}${path}`, `${ORIGIN}/`, new Set());
  if (!normalized.ok) {
    throw new Error(`test fixture must be a normalized URL: ${path}`);
  }
  return normalized.url;
};
const link = (path: string): CrawlPageEdge => ({ kind: 'LINK', url: url(path) });
const STRUCTURE = createSha256Fingerprint('structure');

/** 入口（`/list?page=1`）の Desktop の辺（続きの `/list?page=2` を含む）と、確定のときに足す Mobile の辺。 */
const DESKTOP = [link('/a'), link('/list?page=2'), link('/b')];
const ENTRY_EDGES = [...DESKTOP, link('/a'), link('/mobile-only')];

/** 入口を読み、残りを読み切る（続きは新しい構造も場所も出さない）。読んだ順の URL とページの ID と、終えた後の写しを返す。 */
const crawl = (early: 'NONE' | 'KEEP' | 'WITHDRAW'): { readonly read: readonly string[]; readonly snapshot: unknown } => {
  const frontier = new CrawlFrontier(undefined, new IdAllocator());
  frontier.discover(url('/list?page=1'), 0);
  const start = frontier.next();
  if (start === undefined) {
    throw new Error('the start URL must be queued');
  }
  frontier.markAuditing(start.url);
  const before = JSON.stringify(frontier.snapshot());
  if (early !== 'NONE') {
    frontier.addEarlyEdges(start.url, DESKTOP);
  }
  if (early === 'WITHDRAW') {
    // 先に始めた画面があっても、取り消すと先入れの前の写しに戻り、空いたページの ID を次の記録が使う。
    expect(frontier.next()?.url).toBe(url('/a'));
    expect(frontier.withdrawEarlyEdges()).toEqual([url('/a'), url('/list?page=2'), url('/b')]);
    expect(JSON.stringify(frontier.snapshot())).toBe(before);
    expect(frontier.reservedPageIdCount).toBe(DESKTOP.length);
  }
  frontier.markFinished(start.url, 'AUDITED');
  frontier.completePage(start.url, { structureKey: STRUCTURE, edges: ENTRY_EDGES });
  const read: string[] = [];
  for (let entry = frontier.next(); entry !== undefined; entry = frontier.next()) {
    read.push(`${entry.pageId} ${entry.url}`);
    frontier.markAuditing(entry.url);
    frontier.markFinished(entry.url, 'AUDITED');
    frontier.completePage(entry.url, { structureKey: STRUCTURE, edges: entry.url === url('/list?page=2') ? [link('/list?page=3')] : [] });
  }
  expect(frontier.reservedPageIdCount).toBe(0);
  return { read, snapshot: frontier.snapshot() };
};

describe('P25: early edges of the entry page', () => {
  it('reads the same pages in the same order with the same page IDs and chain closings as adding all edges at the commit', () => {
    const late = crawl('NONE');
    expect(late.read).toHaveLength(4);
    expect(crawl('KEEP')).toEqual(late);
  });

  it('withdraws the early edges back to the snapshot before them, and gives the freed page IDs to the next records', () => {
    expect(crawl('WITHDRAW')).toEqual(crawl('NONE'));
  });
});
