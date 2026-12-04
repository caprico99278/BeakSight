/**
 * REC-4: ChatGPT 用バンドル（2.0）の中の指摘を読む補助（テストのファイルではない）。指摘は、場所の一覧（`finding-files.json`）の順に、ページごとの指摘のファイル
 * （`pages/<pageId>/findings.json`）と、ページに属さない指摘のファイル（`run-findings.json`）にある。
 */
import { createHash } from 'node:crypto';
import { isPageArtifactReferencePath } from '../../src/report/artifact-references.js';
import { CHATGPT_BUNDLE_FILE_NAMES } from '../../src/report/chatgpt-bundle.js';

/** 指摘のファイルの中の一覧の名前（本体・外した指摘・初めの表示だけ）。 */
export type BundledFindingList = 'main' | 'excluded' | 'initialOnly';

const decoder = new TextDecoder();

/** 展開したバンドル（1 つの ZIP か、全部の部を合わせたもの）の、指定した一覧の指摘（ファイルの順、ファイルの中の順）。 */
export function bundledFindingsOf<T = unknown>(entries: Readonly<Record<string, Uint8Array>>, list: BundledFindingList = 'main'): readonly T[] {
  const read = (path: string): unknown => {
    const bytes = entries[path];
    if (bytes === undefined) {
      throw new Error(`missing bundle entry ${path}`);
    }
    return JSON.parse(decoder.decode(bytes)) as unknown;
  };
  const files = read(CHATGPT_BUNDLE_FILE_NAMES.findingFiles) as readonly { readonly path: string }[];
  return files.flatMap(({ path }) => (read(path) as Readonly<Record<BundledFindingList, readonly T[]>>)[list]);
}

/**
 * JSON の値の中の、ページの成果物のパスの形の文字列のすべて（欄の名前も位置も見ない。重複なし、現れた順）。サイト由来の値に参照の形の文字列がない Run で、
 * バンドルの JSON の参照の取りこぼしがないことを、本番の確かめ（参照の欄だけを読む）より広く確かめるため。
 */
export function stringsShapedLikePageArtifactReferences(value: unknown): readonly string[] {
  const found = new Set<string>();
  const visit = (current: unknown): void => {
    if (isPageArtifactReferencePath(current)) {
      found.add(current);
    } else if (Array.isArray(current)) {
      for (const item of current) {
        visit(item);
      }
    } else if (current !== null && typeof current === 'object') {
      for (const item of Object.values(current)) {
        visit(item);
      }
    }
  };
  visit(value);
  return [...found];
}

/**
 * Q49: パスごとに違う中身の、指定の大きさのバイト列（パスの sha256 を繰り返す）。バンドルは同じ中身の画像を 1 回だけ入れるので、重なりを見ない見本の画像は、
 * これで中身を分ける。
 */
export function distinctBytesOf(path: string, size: number): Uint8Array {
  const digest = createHash('sha256').update(path).digest();
  return Uint8Array.from({ length: size }, (_, index) => digest[index % digest.length] ?? 0);
}
