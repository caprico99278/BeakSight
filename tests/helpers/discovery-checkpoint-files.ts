import { existsSync, readFileSync } from 'node:fs';
import { DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH, DISCOVERY_CHECKPOINT_RELATIVE_PATH, artifactFilePath } from '../../src/core/artifact-layout.js';
import { ArtifactWriter } from '../../src/report/artifact-writer.js';
import type { DiscoveryCheckpointDocument } from '../../src/worker/discovery-run.js';

/**
 * Q54a（C-12）: 操作さがしの状態の保存のファイルの文（状態の保存と journal をつないだもの。伏せ字や秘密の値がないことを確かめる）。状態の保存がなければ `null`。
 */
export function discoveryCheckpointTextOf(runDirectory: string): string | null {
  const statePath = artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH);
  if (!existsSync(statePath)) return null;
  const journalPath = artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH);
  return [readFileSync(statePath, 'utf8'), ...(existsSync(journalPath) ? [readFileSync(journalPath, 'utf8')] : [])].join('\n');
}

/** Q54a: 操作さがしの状態の保存を、続きと同じ読む口（`readDiscoveryCheckpoint`。journal を読み直した全体）で読む。読めなければ投げる。 */
export async function readDiscoveryCheckpointDocument(runDirectory: string): Promise<DiscoveryCheckpointDocument> {
  const document = await new ArtifactWriter().readDiscoveryCheckpoint(runDirectory);
  if (document === null) throw new Error('the discovery checkpoint cannot be read');
  return document as DiscoveryCheckpointDocument;
}
