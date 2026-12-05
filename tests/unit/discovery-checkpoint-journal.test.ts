// Q54a（C-12。中断した Run の再開の設計書 4.3.3 と同じ形）: 操作さがしの状態の保存を、変わった分だけ journal に足す形にしたことの単体テスト。
// 保存して読み直した値が、全体を書いた保存と同じこと・前の版（全体を書いた 2.0）を読めること・書きかけの journal の扱いを確かめる。ブラウザを使わない。
import { appendFileSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH, DISCOVERY_CHECKPOINT_RELATIVE_PATH, artifactFilePath } from '../../src/core/artifact-layout.js';
import type { RunId } from '../../src/core/contracts.js';
import { createSha256Fingerprint } from '../../src/core/ids.js';
import { CoverageQueue } from '../../src/discovery/coverage-queue.js';
import type { DiscoveryPageEntry } from '../../src/discovery/discovery-result.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { ArtifactWriter } from '../../src/report/artifact-writer.js';
import { createDiscoveryCheckpointSaver, type DiscoveryCheckpointDocument, type DiscoveryCrawlCheckpoint } from '../../src/worker/discovery-run.js';

const ORIGIN = 'http://127.0.0.1:4173';
const SECRET = 'tokenvalue0123456789';
const IDENTITY = Object.freeze({
  runId: 'RUN-20261205010000' as RunId, jobId: 'job-1', authenticationSha256: 'a'.repeat(64), targetConfigSha256: 'b'.repeat(64), startedAt: '20261205010000',
});

let root = '';
let runDirectory = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'beaksight-discovery-journal-'));
  runDirectory = join(root, IDENTITY.runId);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 合成の操作さがし（画面を 1 つずつ読み、状態の保存の値を作る。`persist` と同じ形）。 */
const crawlOf = () => {
  const queue = new CoverageQueue();
  const readPages: DiscoveryPageEntry[] = [];
  const unreadReasons: DiscoveryCrawlCheckpoint['unreadReasons'][number][] = [];
  const excluded: string[] = [];
  let pages = 0;
  queue.enqueue({ kind: 'LINK', url: `${ORIGIN}/`, frame: null, openedRegion: null });
  return {
    queue,
    /** 1 画面を読む（新しいリンク 2 つ。秘密に見える query の値を持つ画面と除外を混ぜる）。読めなければ偽。 */
    read: (): boolean => {
      const item = queue.next();
      if (item === undefined) return false;
      pages += 1;
      queue.completeRead(item.stateId, {
        structureKey: createSha256Fingerprint(`structure-${pages}`),
        edges: [`/p${pages}a`, `/p${pages}b?token=${SECRET}`].map((path) => ({ kind: 'LINK' as const, url: `${ORIGIN}${path}`, frame: null, openedRegion: null })),
      });
      readPages.push({
        url: `${item.redactedUrl}`, state: 'READ', record: { location: { origin: ORIGIN, path: new URL(item.redactedUrl).pathname }, incompleteReasons: [], candidates: [] },
        blockedRequests: 0,
      });
      excluded.push(`${ORIGIN}/logout?token=${SECRET}&n=${pages}`);
      if (pages === 2) unreadReasons.push({ stateId: item.stateId, reason: 'NAVIGATION_FAILED' });
      return true;
    },
    state: (): DiscoveryCrawlCheckpoint => ({
      coverage: queue.snapshot(),
      allocator: new IdAllocator().snapshot(),
      readPages: [...readPages],
      unreadReasons: [...unreadReasons],
      excluded: [...excluded],
      uncountedStateIds: [],
      crawledPages: pages,
    }),
  };
};

/** 全体を書いた前の版（2.0）の保存を書いて読み直した値（比べる基準。伏せ字も同じ書き手を通す）。 */
const wholeReadBack = async (state: DiscoveryCrawlCheckpoint): Promise<unknown> => {
  const directory = join(root, 'whole', IDENTITY.runId);
  const writer = new ArtifactWriter({ urlSecretRedaction: true });
  await writer.writeDiscoveryCheckpoint(directory, { schemaVersion: 'discovery-checkpoint-schema/2.0', ...IDENTITY, ...state });
  return writer.readDiscoveryCheckpoint(directory);
};

const withoutVersionAndJournal = (value: unknown): unknown => {
  const { schemaVersion: _version, journal: _journal, ...rest } = value as DiscoveryCheckpointDocument;
  return rest;
};

describe('Q54a: the discovery checkpoint keeps only the changes in its journal', () => {
  it('reads back, after several saves, the same checkpoint as the whole one, and keeps no secret value', async () => {
    const crawl = crawlOf();
    const writer = new ArtifactWriter({ urlSecretRedaction: true });
    const save = createDiscoveryCheckpointSaver(writer, runDirectory, IDENTITY, null);
    for (let page = 0; page < 4; page += 1) {
      crawl.read();
      await save(crawl.state());
    }
    const read = await writer.readDiscoveryCheckpoint(runDirectory);
    expect(read).toMatchObject({ schemaVersion: 'discovery-checkpoint-schema/3.0' });
    expect(withoutVersionAndJournal(read)).toEqual(withoutVersionAndJournal(await wholeReadBack(crawl.state())));
    const files = [DISCOVERY_CHECKPOINT_RELATIVE_PATH, DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH].map((path) => readFileSync(artifactFilePath(runDirectory, path), 'utf8'));
    expect(files.join('\n')).not.toContain(SECRET);
  });

  it('continues from a whole checkpoint of the previous version (2.0), and from its own journal after the continuation', async () => {
    const crawl = crawlOf();
    crawl.read();
    const writer = new ArtifactWriter({ urlSecretRedaction: true });
    await writer.writeDiscoveryCheckpoint(runDirectory, { schemaVersion: 'discovery-checkpoint-schema/2.0', ...IDENTITY, ...crawl.state() });
    const previous = await writer.readDiscoveryCheckpoint(runDirectory) as DiscoveryCheckpointDocument;
    expect(withoutVersionAndJournal(previous)).toEqual(withoutVersionAndJournal(await wholeReadBack(crawl.state())));

    // 続き（別の書き手。読んだ保存から始める）: 最初の保存は全部を journal の始まりに書き、その後は足す。
    const resumed = crawlOf();
    for (let page = 0; page < 3; page += 1) resumed.read();
    await createDiscoveryCheckpointSaver(new ArtifactWriter({ urlSecretRedaction: true }), runDirectory, IDENTITY, previous)(resumed.state());
    const continued = await writer.readDiscoveryCheckpoint(runDirectory) as DiscoveryCheckpointDocument;
    expect(withoutVersionAndJournal(continued)).toEqual(withoutVersionAndJournal(await wholeReadBack(resumed.state())));

    resumed.read();
    await createDiscoveryCheckpointSaver(new ArtifactWriter({ urlSecretRedaction: true }), runDirectory, IDENTITY, continued)(resumed.state());
    expect(withoutVersionAndJournal(await writer.readDiscoveryCheckpoint(runDirectory))).toEqual(withoutVersionAndJournal(await wholeReadBack(resumed.state())));
  });

  it('ignores the lines after the length the state points at, and the continuation cuts them off; a broken or short journal is not used', async () => {
    const crawl = crawlOf();
    const writer = new ArtifactWriter({ urlSecretRedaction: true });
    const save = createDiscoveryCheckpointSaver(writer, runDirectory, IDENTITY, null);
    crawl.read();
    await save(crawl.state());
    const savedState = readFileSync(artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH), 'utf8');
    const expected = withoutVersionAndJournal(await wholeReadBack(crawl.state()));
    // 次の保存の journal を足した後、状態の保存を置き換える前に終わった（書きかけの行も残った）。
    crawl.read();
    await save(crawl.state());
    writeFileSync(artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH), savedState, 'utf8');
    const journalPath = artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH);
    appendFileSync(journalPath, '{"at":["readPa', 'utf8');
    const read = await writer.readDiscoveryCheckpoint(runDirectory) as DiscoveryCheckpointDocument;
    expect(withoutVersionAndJournal(read)).toEqual(expected);

    // 続きの最初の保存は、読んだ位置に切り詰めてから足す（余った行は読まれない）。
    const resumed = crawlOf();
    for (let page = 0; page < 3; page += 1) resumed.read();
    await createDiscoveryCheckpointSaver(new ArtifactWriter({ urlSecretRedaction: true }), runDirectory, IDENTITY, read)(resumed.state());
    expect(withoutVersionAndJournal(await writer.readDiscoveryCheckpoint(runDirectory))).toEqual(withoutVersionAndJournal(await wholeReadBack(resumed.state())));

    // 先頭が書き換わった journal（要約が合わない）と、状態の保存の示す長さより短い journal は、使えない保存。
    const journal = readFileSync(journalPath, 'utf8');
    writeFileSync(journalPath, journal.replace('"readPages"', '"readPagez"'), 'utf8');
    expect(await writer.readDiscoveryCheckpoint(runDirectory)).toBeNull();
    writeFileSync(journalPath, journal, 'utf8');
    truncateSync(journalPath, journal.length - 2);
    expect(await writer.readDiscoveryCheckpoint(runDirectory)).toBeNull();
  });
});
