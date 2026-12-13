// 作業ツリーに、lock どおりの依存（`npm ci` の結果）がそろっているかを確かめる（Node の標準だけ。依存がなくても読める）。
// `check-commit.mjs`（コミットの前の検査）と `new-agent-worktree.mjs`（実装者の worktree を作る）が使う。
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** そろっていれば必ずある印（tsc の本体と、`npm ci` が最後に書く lock の写し）。 */
const DEPENDENCY_MARKERS = Object.freeze(['node_modules/typescript/bin/tsc', 'node_modules/.package-lock.json']);

/** `root` に無い印の一覧（空なら、そろっている）。 */
export const missingDependencyMarkers = (root) => DEPENDENCY_MARKERS.filter((marker) => !existsSync(join(root, marker)));
