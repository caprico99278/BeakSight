// ソースの ZIP（`tools/archive_beaksight.ps1`）に入れるファイルを、1 行に 1 つ（リポジトリの root からの `/` 区切りのパス）出す。
// 一覧の owner は `build-inputs.ts` の `sourceArchivePathsOf`（組み立ての入力から作る）。読めないファイルがあれば、何も出さずに 1 で終わる。
import './resolve-ts-sources.mjs';
import { fileURLToPath } from 'node:url';

const { sourceArchivePathsOf } = await import('./build-inputs.ts');
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\/]$/u, '');
try {
  process.stdout.write(sourceArchivePathsOf(root).map((path) => `${path}\n`).join(''));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
