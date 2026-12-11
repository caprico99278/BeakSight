// 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2・3 章の 2・3・4・7）: 巡回の記録（`CrawlFrontier`）が、指定した場所の下で
// 最初に入った 1 件だけを見本として読み、ほかは「見本で代表した行き先」として記録する。ブラウザを使わない。
import { describe, expect, it } from 'vitest';
import { replayCheckpointJournal } from '../../src/core/checkpoint-journal.js';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { createSha256Fingerprint } from '../../src/core/ids.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { CrawlFrontier, crawlFrontierJournalLines, type CrawlPageEdge } from '../../src/orchestration/crawl-frontier.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { restoreRunCheckpointCrawl, type RunCheckpoint } from '../../src/orchestration/run-checkpoint.js';
import { createTestConfig } from '../helpers/test-config.js';

const ORIGIN = 'https://example.com';
const PATHS = ['/articles/'] as const;
const STRUCTURE = createSha256Fingerprint('structure');

const url = (path: string): NormalizedHttpUrlEvidence => {
  const normalized = normalizeUrl(`${ORIGIN}${path}`, `${ORIGIN}/`, new Set());
  if (!normalized.ok) {
    throw new Error(`test fixture must be a normalized URL: ${path}`);
  }
  return normalized.url;
};
const links = (...paths: readonly string[]): CrawlPageEdge[] => paths.map((path) => ({ kind: 'LINK', url: url(path) }));
const pathOf = (value: string): string => value.slice(ORIGIN.length);

/** 入口を読み、その辺を入れた frontier（入口は読み終えた）。 */
const startedFrontier = (edges: readonly CrawlPageEdge[], paths: readonly string[] = PATHS): CrawlFrontier => {
  const frontier = new CrawlFrontier(undefined, new IdAllocator(), paths);
  frontier.discover(url('/'), 0);
  const start = frontier.next();
  if (start === undefined) {
    throw new Error('the start URL must be queued');
  }
  frontier.markAuditing(start.url);
  frontier.markFinished(start.url, 'AUDITED');
  frontier.completePage(start.url, { structureKey: STRUCTURE, edges });
  return frontier;
};

/** 待ち行列を読み切る（`failing` の画面は監査を終えられない。`edgesOf` の辺を出す）。読んだ順の path を返す。 */
const readAll = (
  frontier: CrawlFrontier,
  edgesOf: (path: string) => readonly CrawlPageEdge[] = () => [],
  failing: ReadonlySet<string> = new Set(),
): string[] => {
  const read: string[] = [];
  for (let entry = frontier.next(); entry !== undefined; entry = frontier.next()) {
    const path = pathOf(entry.url);
    read.push(path);
    frontier.markAuditing(entry.url);
    frontier.markFinished(entry.url, failing.has(path) ? 'FAILED' : 'AUDITED');
    frontier.completePage(entry.url, { structureKey: STRUCTURE, edges: edgesOf(path) });
  }
  return read;
};

const represented = (frontier: CrawlFrontier): string[] => frontier.pagesRepresentedBySample().map((page) => `${page.path} ${pathOf(page.url)}`);

describe('sample pages: the crawl reads one page under each given place', () => {
  it('reads only the first page under the place, and the place and its query list, and records the rest without page IDs', () => {
    const frontier = startedFrontier(links('/articles/', '/articles/a', '/articles/b', '/articles?page=2', '/articles/c', '/about'));

    expect(readAll(frontier)).toEqual(['/articles/', '/articles/a', '/articles?page=2', '/about']);
    expect(represented(frontier)).toEqual(['/articles/ /articles/b', '/articles/ /articles/c']);
    // 進み具合の分母（DEF-192）は、外した画面を数えない。
    expect(frontier.discoveredCount).toBe(5);
    expect(frontier.entries().map((entry) => pathOf(entry.url))).not.toContain('/articles/b');
  });

  it('reads every page when no place is given (ALL)', () => {
    const frontier = startedFrontier(links('/articles/a', '/articles/b'), []);
    expect(readAll(frontier)).toEqual(['/articles/a', '/articles/b']);
    expect(frontier.pagesRepresentedBySample()).toEqual([]);
    expect(frontier.snapshot()).not.toHaveProperty('representedBySample');
  });

  it('reads the next page found under the place after the sample failed, and never returns the pages left out before', () => {
    const frontier = startedFrontier(links('/articles/a', '/articles/b', '/list'));
    const read = readAll(frontier, (path) => (path === '/list' ? links('/articles/b', '/articles/c', '/articles/d') : []), new Set(['/articles/a']));

    expect(read).toEqual(['/articles/a', '/list', '/articles/c']);
    expect(represented(frontier)).toEqual(['/articles/ /articles/b', '/articles/ /articles/d']);
  });

  it('keeps one sample while it is still waiting or being read (decided when the page enters the queue, not by the lanes)', () => {
    const frontier = startedFrontier(links('/one', '/two'));
    const one = frontier.next();
    const two = frontier.next();
    if (one === undefined || two === undefined) {
      throw new Error('two pages must be queued');
    }
    // 2 つのレーンが同時に読み、どちらも同じ場所の画面を見つける。
    frontier.markAuditing(one.url);
    frontier.markAuditing(two.url);
    frontier.markFinished(one.url, 'AUDITED');
    frontier.completePage(one.url, { structureKey: STRUCTURE, edges: links('/articles/a', '/articles/b') });
    frontier.markFinished(two.url, 'AUDITED');
    frontier.completePage(two.url, { structureKey: STRUCTURE, edges: links('/articles/c') });

    expect(readAll(frontier)).toEqual(['/articles/a']);
    expect(represented(frontier)).toEqual(['/articles/ /articles/b', '/articles/ /articles/c']);
  });

  it('undoes the sample decision with the early edges it withdraws (P25)', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator(), PATHS);
    frontier.discover(url('/'), 0);
    const start = frontier.next();
    if (start === undefined) {
      throw new Error('the start URL must be queued');
    }
    frontier.markAuditing(start.url);
    const before = JSON.stringify(frontier.snapshot());
    frontier.addEarlyEdges(start.url, links('/articles/a', '/articles/b'));
    expect(represented(frontier)).toEqual(['/articles/ /articles/b']);
    frontier.withdrawEarlyEdges();
    expect(JSON.stringify(frontier.snapshot())).toBe(before);

    frontier.markFinished(start.url, 'AUDITED');
    frontier.completePage(start.url, { structureKey: STRUCTURE, edges: links('/articles/b', '/articles/a') });
    expect(readAll(frontier)).toEqual(['/articles/b']);
    expect(represented(frontier)).toEqual(['/articles/ /articles/a']);
  });

  it('does not read again a place whose sample was read before the resume, through the saved journal', () => {
    const frontier = startedFrontier(links('/articles/a', '/articles/b', '/list'));
    const allocator = new IdAllocator();
    // 見本（/articles/a）を読み終え、一覧（/list）の前で止まった。
    const sample = frontier.next();
    if (sample === undefined) {
      throw new Error('the sample must be queued');
    }
    frontier.markAuditing(sample.url);
    frontier.markFinished(sample.url, 'AUDITED');
    frontier.completePage(sample.url, { structureKey: STRUCTURE, edges: [] });
    const saved = JSON.parse(JSON.stringify(replayCheckpointJournal(crawlFrontierJournalLines(null, frontier.snapshot())))) as RunCheckpoint['frontier'];
    const checkpoint = {
      allocator: { ...allocator.snapshot(), nextPageSequence: frontier.discoveredCount + 1 },
      frontier: saved,
      effectiveConfig: createTestConfig(ORIGIN, '/', { crawl: { sampling: { mode: 'PATHS', paths: [...PATHS] } } }) as RunCheckpoint['effectiveConfig'],
    };

    const resumed = restoreRunCheckpointCrawl(checkpoint).frontier;
    expect(readAll(resumed, (path) => (path === '/list' ? links('/articles/b', '/articles/c') : []))).toEqual(['/list']);
    expect(represented(resumed)).toEqual(['/articles/ /articles/b', '/articles/ /articles/c']);
  });
});
