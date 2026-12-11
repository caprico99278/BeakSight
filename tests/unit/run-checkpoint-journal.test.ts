// Q41（中断した Run の再開の設計書 4.3.3）: 巡回の記録を、足すだけの journal（`checkpoint/frontier.jsonl`）に置く保存。
// - journal の行を順に読み直すと、丸ごとの保存と同じ巡回の記録になる（表の置き換え・消し・足し直し・並びの入れ替え）。
// - `state.json` が指す長さより後の行（書きかけ・前の保存の後に足した行）は、読むときは使わず、再開の後の最初の保存の前に切り落とす。
// - 指す長さまでの中身の SHA-256 が合わなければ、その保存は使わず、`state.prev.json` に戻る。
// - 前の版（1.0。巡回の記録を `state.json` に丸ごと持つ）の保存から再開でき、次の保存から journal に置く。
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { artifactFilePath, checkpointArtifactRelativePath, runArtifactDirectory } from '../../src/core/artifact-layout.js';
import { checkpointJournalTableLines, replayCheckpointJournal, type CheckpointJournalLine } from '../../src/core/checkpoint-journal.js';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import { createPageId, createSha256Fingerprint } from '../../src/core/ids.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { CrawlFrontier, crawlFrontierJournalLines, type CrawlFrontierSnapshot, type CrawlPageEdge } from '../../src/orchestration/crawl-frontier.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import {
  createRunCheckpoint,
  PREVIOUS_RUN_CHECKPOINT_SCHEMA_VERSION,
  storedRunCheckpoint,
  type RunCheckpoint,
} from '../../src/orchestration/run-checkpoint.js';
import { RunCheckpointSession } from '../../src/orchestration/run-checkpoint-session.js';
import { ArtifactWriter } from '../../src/report/artifact-writer.js';
import { FIXTURE_RUN_ID } from '../helpers/audit-run-fixture.js';
import { sampleRunCheckpoint } from '../helpers/run-checkpoint-samples.js';

const ORIGIN = 'https://example.com';
const url = (path: string): NormalizedHttpUrlEvidence => {
  const normalized = normalizeUrl(`${ORIGIN}${path}`, `${ORIGIN}/`, new Set());
  if (!normalized.ok) {
    throw new Error(`test fixture must be a normalized URL: ${path}`);
  }
  return normalized.url;
};
const link = (path: string): CrawlPageEdge => ({ kind: 'LINK', url: url(path) });
const structure = (name: string): string => createSha256Fingerprint(name);
const throughJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 次の URL を取り出し、監査を終え、出た辺を渡す（Run Coordinator の手順と同じ）。 */
const auditNext = (frontier: CrawlFrontier, structureKey: string, edges: readonly CrawlPageEdge[]): void => {
  const entry = frontier.next();
  if (entry === undefined) {
    throw new Error('the queue ran out');
  }
  frontier.markAuditing(entry.url);
  frontier.markFinished(entry.url, 'AUDITED');
  frontier.completePage(entry.url, { structureKey, edges });
};

/** 巡回の記録の変化の台本（1 つの保存ごとに 1 つ）。開いた状態の記録と同じ作りの表も変える。 */
const FRONTIER_STEPS: readonly ((frontier: CrawlFrontier) => void)[] = [
  (frontier) => frontier.discover(url('/'), 0),
  (frontier) => auditNext(frontier, structure('top'), [link('/a'), link('/b'), link('/c')]),
  (frontier) => {
    auditNext(frontier, structure('list'), [link('/d'), link('/')]);
    frontier.acceptOpenedStructure(structure('opened-1'));
    frontier.acceptOpenedPress({ structureKey: structure('opened-1'), candidateId: 'CAND-1', ordinal: 0 });
    frontier.acceptPageReference({ templateKey: structure('template'), pageId: createPageId(1), depth: 'FULL', contentDigest: null });
  },
  (frontier) => {
    const entry = frontier.next();
    if (entry === undefined) {
      throw new Error('the queue ran out');
    }
    frontier.markAuditing(entry.url);
    frontier.markSkipped(entry.url, { code: 'NAVIGATION_FAILED', detail: null });
    frontier.completePage(entry.url, { structureKey: structure('unread'), edges: [] });
    // 同じ画面の ID の表の値は、その位置のまま置き換わる。
    frontier.acceptPageReference({ templateKey: structure('template'), pageId: createPageId(1), depth: 'LIGHT', contentDigest: structure('content') });
  },
  (frontier) => auditNext(frontier, structure('detail'), [link('/e')]),
];

describe('Q41: the frontier journal lines (design 4.3.3)', () => {
  it('replays a table to the next array after replacing, removing, adding back and reordering keyed values', () => {
    const at = ['items'];
    const keyOf = (value: { readonly key: string }): string => value.key;
    const a = { key: 'a', n: 1 };
    const b = { key: 'b', n: 1 };
    const c = { key: 'c', n: 1 };
    const tables = [[a, b, c], [a, { key: 'b', n: 2 }, c], [a, c], [a, c, b], [c, { key: 'd', n: 1 }], []];
    const lines: CheckpointJournalLine[] = [{ at: [], value: { items: [] } }];
    let previous: readonly { readonly key: string }[] | null = null;
    for (const next of tables) {
      lines.push(...checkpointJournalTableLines(at, previous, next, keyOf));
      expect(replayCheckpointJournal(throughJson(lines))).toEqual({ items: next });
      previous = next;
    }
  });

  it('replays the lines of every save of a crawl to the same frontier as a full save', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const lines: CheckpointJournalLine[] = [];
    let previous: CrawlFrontierSnapshot | null = null;
    for (const step of FRONTIER_STEPS) {
      step(frontier);
      const next = frontier.snapshot();
      const added = crawlFrontierJournalLines(previous, next);
      lines.push(...added);
      expect(replayCheckpointJournal(throughJson(lines))).toEqual(throughJson(next));
      previous = next;
    }
    // 1 つの保存の行は、変わった分だけ（全体を置き直す行は最初の保存だけ）。
    expect(crawlFrontierJournalLines(previous, frontier.snapshot())).toEqual([]);
  });
});

describe('Q41: the frontier journal with the real ArtifactWriter (design 4.3.3)', () => {
  let root: string | null = null;
  afterEach(async () => {
    if (root !== null) {
      await rm(root, { recursive: true, force: true });
      root = null;
    }
  });

  /** 台本の各段の後の、状態の保存の値（巡回の記録だけが変わる）。 */
  const checkpointsOfSteps = (): RunCheckpoint[] => {
    const { schemaVersion: _version, frontierJournal: _journal, ...base } = sampleRunCheckpoint();
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    return FRONTIER_STEPS.map((step) => {
      step(frontier);
      return createRunCheckpoint({ ...base, frontier: frontier.snapshot() });
    });
  };
  const runDirectoryInWork = async (): Promise<string> => {
    root = await mkdtemp(join(tmpdir(), 'beaksight-q41-'));
    return runArtifactDirectory(root, FIXTURE_RUN_ID);
  };
  const journalFile = (runDirectory: string): string => artifactFilePath(runDirectory, checkpointArtifactRelativePath('frontierJournal'));
  const readState = async (runDirectory: string) => new ArtifactWriter().readCheckpointState<RunCheckpoint>(runDirectory, () => ({ ok: true }));
  /** 新しい Run のセッションで、`checkpoints` を順に保存する。 */
  const saveAll = async (runDirectory: string, checkpoints: readonly RunCheckpoint[]): Promise<void> => {
    const session = new RunCheckpointSession({ store: new ArtifactWriter() });
    await session.start(runDirectory, { mode: 'NEW_RUN' });
    for (const checkpoint of checkpoints) {
      await session.saveState(checkpoint);
    }
    await session.abandon();
  };
  /** 読んだ保存から再開したセッションで、`checkpoint` を保存する。 */
  const resumeAndSave = async (runDirectory: string, read: RunCheckpoint, checkpoint: RunCheckpoint): Promise<void> => {
    const session = new RunCheckpointSession({ store: new ArtifactWriter() });
    await session.start(runDirectory, {
      mode: 'RESUME', completedPageIds: read.completedPageIds, frontier: read.frontier, frontierJournal: read.frontierJournal ?? null,
    });
    await session.saveState(checkpoint);
    await session.abandon();
  };

  it('ignores the lines after the length that state.json points at, and cuts them off before the first save after a resume', async () => {
    const runDirectory = await runDirectoryInWork();
    const checkpoints = checkpointsOfSteps();
    await saveAll(runDirectory, checkpoints.slice(0, 3));
    // 後の行は、次の保存が足す行より長くする（上書きだけでは消えない）。
    const extraLines = '{"at":["entries"],"key":"left over","value":{}}\n'.repeat(2_000);
    await writeFile(journalFile(runDirectory), extraLines, { flag: 'a' });

    const read = await readState(runDirectory);
    expect(read).toMatchObject({ ok: true, source: 'state', failures: [] });
    if (!read.ok) {
      return;
    }
    expect(read.state.frontier).toEqual(throughJson(checkpoints[2]?.frontier));

    await resumeAndSave(runDirectory, read.state, checkpoints[3] as RunCheckpoint);
    const resumed = await readState(runDirectory);
    expect(resumed).toMatchObject({ ok: true, source: 'state', state: { frontier: throughJson(checkpoints[3]?.frontier) } });
    const journal = await readFile(journalFile(runDirectory));
    expect(journal.byteLength).toBe(resumed.ok ? resumed.state.frontierJournal?.length : -1);
    expect(journal.toString('utf8')).not.toContain('left over');
  });

  it('falls back to state.prev.json when the journal up to the length that state.json points at does not match its SHA-256', async () => {
    const runDirectory = await runDirectoryInWork();
    const checkpoints = checkpointsOfSteps();
    await saveAll(runDirectory, checkpoints.slice(0, 3));
    const previous = JSON.parse(await readFile(artifactFilePath(runDirectory, checkpointArtifactRelativePath('previousState')), 'utf8')) as RunCheckpoint;
    const journal = await readFile(journalFile(runDirectory));
    // 前の保存が指す長さより後（最後の保存が足した行）の 1 バイトを、同じ長さのまま変える。
    const changedAt = (previous.frontierJournal?.length ?? 0) + 2;
    journal[changedAt] = (journal[changedAt] ?? 0) ^ 1;
    await writeFile(journalFile(runDirectory), journal);

    const read = await readState(runDirectory);

    expect(read).toMatchObject({
      ok: true,
      source: 'prev',
      state: { frontier: throughJson(checkpoints[1]?.frontier) },
      failures: [{ source: 'state', path: 'checkpoint/frontier.jsonl', reason: 'does not match the digest the state points at' }],
    });
  });

  it('resumes from a save of the previous version (1.0, the whole frontier in state.json), and keeps the frontier in the journal from the next save', async () => {
    const runDirectory = await runDirectoryInWork();
    const checkpoints = checkpointsOfSteps();
    await new ArtifactWriter().writeCheckpointState(runDirectory, {
      ...storedRunCheckpoint(checkpoints[2] as RunCheckpoint, null),
      schemaVersion: PREVIOUS_RUN_CHECKPOINT_SCHEMA_VERSION,
    });
    const read = await readState(runDirectory);
    expect(read).toMatchObject({ ok: true, source: 'state', state: { schemaVersion: PREVIOUS_RUN_CHECKPOINT_SCHEMA_VERSION } });
    if (!read.ok) {
      return;
    }
    expect(read.state.frontierJournal).toBeUndefined();

    await resumeAndSave(runDirectory, read.state, checkpoints[3] as RunCheckpoint);

    const resumed = await readState(runDirectory);
    expect(resumed).toMatchObject({ ok: true, source: 'state', state: { frontier: throughJson(checkpoints[3]?.frontier) } });
    const stored = JSON.parse(await readFile(artifactFilePath(runDirectory, checkpointArtifactRelativePath('state')), 'utf8')) as Record<string, unknown>;
    expect(stored).not.toHaveProperty('frontier');
    expect(stored.frontierJournal).toEqual({ length: (await readFile(journalFile(runDirectory))).byteLength, sha256: expect.any(String) });
  });
});
