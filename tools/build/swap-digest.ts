/**
 * 入れ替えの判定の digest（SWAP-2 束 A。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）の、対象のソースと求め方の唯一の owner。
 * 監査の本体と操作画面の版に、同じ対象から求めて置く（`version-store.ts` が、組み立ての前後の 2 回求める）。読む側は `readSwapDigest`。
 */
import { contentHashOf, sourcePathsOf } from './content-hash.js';

/** 対象のソース（リポジトリの root からのパス。フォルダは、その下の全部のファイル）: 保存の schema・Rule・設定の読み方と既定値（REV-SWAP2 の M-2）・ワーカーとの契約・再開の保存・依存。 */
const SWAP_DIGEST_SOURCES: readonly string[] = Object.freeze([
  'schemas',
  'src/audit',
  'src/config',
  'src/control/worker-protocol.ts',
  'src/orchestration/run-checkpoint.ts',
  'package.json',
  'package-lock.json',
]);

/** 今のソースの digest。1 つでも読めなければ・空のフォルダなら `null`（その版は入れ替えない）。組み立ては失敗にしない。 */
export const swapDigestOf = (sourceRoot: string): string | null => {
  try {
    return contentHashOf(sourceRoot, sourcePathsOf(sourceRoot, SWAP_DIGEST_SOURCES));
  } catch {
    return null;
  }
};
