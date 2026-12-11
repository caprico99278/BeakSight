/** 組み立ての、ファイルの中身の SHA-256（版の ID、入れ替えの判定の digest、組み立ての入力の digest）の唯一の owner（SWAP-1・SWAP-2）。時刻・置き場所は、ここでは足さない。 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** `root` の下の `folder` の全部のファイル（`root` からの `/` 区切りのパス、名前の順）。 */
export const filePathsUnder = (root: string, folder: string): readonly string[] =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(root, '/').length).replaceAll('\\', '/'))
    .sort();

/** `root` からの、ファイルとフォルダ（その下の全部のファイル）のパス（渡した順）。1 つでも読めなければ・空のフォルダなら投げる。 */
export const sourcePathsOf = (root: string, sources: readonly string[]): readonly string[] => sources.flatMap((source) => {
  if (!statSync(join(root, source)).isDirectory()) {
    return [source];
  }
  const paths = filePathsUnder(root, source);
  if (paths.length === 0) {
    throw new Error(`no source files: ${source}`);
  }
  return paths;
});

/** `root` からのパスのファイルの、パスと中身の SHA-256（渡した順）。`facts` は、ファイルのほかに足す値（渡さなければ何も足さない）。 */
export const contentHashOf = (root: string, paths: readonly string[], facts?: readonly string[]): string => {
  const hash = createHash('sha256');
  if (facts !== undefined) {
    hash.update(`${JSON.stringify(facts)}\n`);
  }
  for (const path of paths) {
    const bytes = readFileSync(join(root, path));
    hash.update(`${JSON.stringify([path, bytes.length])}\n`).update(bytes);
  }
  return hash.digest('hex');
};
