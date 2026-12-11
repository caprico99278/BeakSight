// DEF-403（設計書 `doc/design/2026-12-02-beaksight-def-403-same-family-pages-design.md` の変更履歴）: 家族の鍵に入れる、ページの CSS と script の出どころ。
// 幅による崩れは CSS と script で決まるので、同じ家族にするのは、読み込む外部の stylesheet と script の URL の集合と、インラインの `<style>` の中身が同じ
// ページだけにする。
// - 読み取り（`readStyleSources`。Playwright を使うので `media-query-widths.ts` に置く）: 文書の中の `<link rel="stylesheet">` の href、`<script src>` の
//   src、`<style>` の中身を読むだけ（要求は出さない）。インラインの script は入れない。読めなければ `null`（家族にしない）。
// - 形（`styleSourceItemsOf`。純粋な関数）: URL は Origin と path と query の名前の組（Origin を比べないため、同じ Origin でも Origin を入れる）。path の数字や
//   hash の段はそのまま。インラインの style は中身の digest。どれも重なりを除き、並べた集合にする。
import { createSha256Fingerprint } from '../core/ids.js';
import { compareCodeUnits } from '../core/text.js';

/** 文書から読んだ、CSS と script の出どころ（URL は文書の基準で解決した文字列）。 */
export interface StyleSources {
  readonly stylesheetUrls: readonly string[];
  readonly scriptUrls: readonly string[];
  readonly inlineStyleTexts: readonly string[];
}

/** インラインの style の中身の digest の入力の形の印（版つき）。 */
const INLINE_STYLE_DIGEST_FORMAT = 'beaksight-inline-style/1';

/**
 * URL の形（Origin と path と query の名前の組。解析できなければ元の文字列）。Origin は同じ Origin でも入れる（Origin を比べる判定は URL の受け入れの唯一の
 * 入口に任せる。同じ家族のページは同じ Origin なので、同じ Origin の CSS は path で比べるのと同じになる）。
 */
const urlItemOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return JSON.stringify([parsed.origin, parsed.pathname, [...new Set(parsed.searchParams.keys())].sort(compareCodeUnits)]);
  } catch {
    return url;
  }
};

/** 家族の鍵に入れる、CSS と script の出どころの集合（種類ごとに、重なりを除いて並べる）。 */
export function styleSourceItemsOf(sources: StyleSources): readonly (readonly string[])[] {
  const setOf = (items: readonly string[]): readonly string[] => [...new Set(items)].sort(compareCodeUnits);
  return [
    setOf(sources.stylesheetUrls.map(urlItemOf)),
    setOf(sources.scriptUrls.map(urlItemOf)),
    setOf(sources.inlineStyleTexts.map((text) => createSha256Fingerprint(JSON.stringify([INLINE_STYLE_DIGEST_FORMAT, text])))),
  ];
}
