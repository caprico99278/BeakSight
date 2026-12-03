/**
 * 動いている版を、今の版（`builds/current.json`）へ入れ替えてよいかの判定（SWAP-2 束 A。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md`
 * 7 章）の唯一の owner。純粋な関数（読み出しは `src/core/build-versions.ts` の `readCurrentBuild`・`readSwapDigest`）。
 */
import type { CurrentBuild } from '../../core/build-versions.js';

/** 判定の材料。読めなかった所は `null`。 */
export interface VersionSwapFacts {
  /** 動いている版。 */
  readonly running: { readonly buildId: string; readonly digest: string | null } | null;
  /** 今の版（入れ替えの候補）。 */
  readonly candidate: (CurrentBuild & { readonly digest: string | null }) | null;
  /** 動いている操作画面の版の digest。 */
  readonly localUiDigest: string | null;
}

/**
 * 判定。
 * - `SAME`: 動いている版が今の版。
 * - `SWAP`: 入れ替えてよい。
 * - `NOT_MARKED`: 動いている版からの「入れ替えてよい」の印がない（印の欄のない前の形を含む）。
 * - `DIGEST_DIFFERS`: 3 つの digest（動いている版・候補・操作画面）が同じでない。
 * - `UNKNOWN`: 版か digest を読めない。
 */
export type VersionSwapDecision = 'SAME' | 'SWAP' | 'NOT_MARKED' | 'DIGEST_DIFFERS' | 'UNKNOWN';

/** 入れ替えてよいか（`SWAP` のほかは、入れ替えない）。 */
export const decideVersionSwap = ({ running, candidate, localUiDigest }: VersionSwapFacts): VersionSwapDecision => {
  if (running === null || candidate === null) {
    return 'UNKNOWN';
  }
  if (candidate.buildId === running.buildId) {
    return 'SAME';
  }
  if (candidate.swappableFrom?.includes(running.buildId) !== true) {
    return 'NOT_MARKED';
  }
  if (running.digest === null || candidate.digest === null || localUiDigest === null) {
    return 'UNKNOWN';
  }
  return running.digest === candidate.digest && candidate.digest === localUiDigest ? 'SWAP' : 'DIGEST_DIFFERS';
};
