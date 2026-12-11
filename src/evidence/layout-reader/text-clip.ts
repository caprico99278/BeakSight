// レイアウトの読み取りの、見切れの候補の文字の読み方（A-07 で `collectLayoutReader` から分けた）。表示の値、箱で切られる行、閉じた折りたたみ、
// 行の高さと見える行の数。ページの中で走る（`composeInPage` の部品として組み込む）ので、この関数の外にあるものを参照しない（型だけは参照してよい）。

import type { StandardReaders } from '../../browser/in-page-readers.js';
import type { RectangleEvidence } from '../../core/evidence-types.js';
import type { LayoutEvaluationArgument } from '../layout-collector.js';
import type { LayoutDom } from './dom.js';

/**
 * 見切れの候補の文字の読み方を作る。`deadlinePassed` は、呼び出し側の走査の期限（過ぎたらテキストのノードの走査を止める）。`wantsClippedText` が
 * 偽（見切れの一覧を読み終えた）なら、閉じた折りたたみの id を集めない。
 */
export function layoutTextClipReader(
  R: StandardReaders,
  dom: LayoutDom,
  deadlinePassed: () => boolean,
  wantsClippedText: boolean,
  { thresholds, visibilityOptions }: Pick<LayoutEvaluationArgument, 'thresholds' | 'visibilityOptions'>,
) {
  const { standardGetter } = R;
  const {
    parentElementOf, idOf, clientLeftOf, clientTopOf, clientWidthOf, clientHeightOf, innerTextOf, getAttributeOf, checkVisibilityOf,
    boundingClientRectOf, documentElement, createTreeWalker, createRange, hasText,
  } = dom;
  /**
   * EV-4: 見切れの候補の表示の値。閉じた選択の部品（`multiple` でなく `size` が 1 以下の `select`）は、選んだ選択肢の文字（innerText は全部の選択肢を
   * つなげた文字になるため）。ほかは innerText。
   */
  const displayedTextOf = (element: HTMLElement): string => {
    if (element instanceof HTMLSelectElement && !standardGetter<boolean>(HTMLSelectElement.prototype, 'multiple')(element)
      && standardGetter<number>(HTMLSelectElement.prototype, 'size')(element) <= 1) {
      const [selected] = Array.from(standardGetter<HTMLCollectionOf<HTMLOptionElement>>(HTMLSelectElement.prototype, 'selectedOptions')(element));
      return selected === undefined ? '' : standardGetter<string>(HTMLOptionElement.prototype, 'label')(selected);
    }
    return innerTextOf(element);
  };
  // 子孫のテキストが、要素の箱（padding box）で切り取られているか（設計書 5.1.2、RT12 の I2、RT12r の N1）。
  // 縦方向: 行の矩形はフォントの内容領域の高さを持ち、行の高さと一致しないので、箱の外に出た量が行の高さの一定の割合を超える行だけを数える。
  // 横方向: このずれがないので、箱の外に出た量が、文字の少しの張り出しとして許す固定の値を超える行を数える（RT12d の発見事項2）。
  // どちらの方向も、箱の片側ずつに出た量を比べ、両側の量を合計しない（RT12r2 の I1）。
  // 見えない要素（`VISIBILITY_CHECK_OPTIONS` の `checkVisibility` が偽の要素）の中のテキストは、判定に使わない（RT12r2 の M1）。
  // S-06: 文字とこの箱の間にスクロールできる祖先があれば、文字の行ではなく、その祖先（いちばん外側）の箱で判定する。祖先の箱が箱に収まれば、内側のスクロールで
  // 見えるので数えない。はみ出せば、その祖先を「内側のスクロール領域の端が箱で切れる」領域として返す（`cutScrollRegions`）。
  const textLineClipOf = (
    element: HTMLElement,
    rect: RectangleEvidence,
    widthClipped: boolean,
    heightClipped: boolean,
  ): { readonly clipped: boolean; readonly cutScrollRegions: readonly Element[] } => {
    const left = rect.left + clientLeftOf(element);
    const top = rect.top + clientTopOf(element);
    const right = left + clientWidthOf(element);
    const bottom = top + clientHeightOf(element);
    const epsilon = thresholds.geometryEpsilonPx;
    const minOutsideRatio = thresholds.clippedTextLineMinOutsideRatio;
    const maxIgnoredHorizontalOverflow = thresholds.clippedTextLineMaxIgnoredHorizontalOverflowPx;
    /** 行の [start, end) が、箱の [boxStart, boxEnd) の始まりの側か終わりの側の外に、limit を超えて出ているか（片側ずつ比べる）。 */
    const sticksOutBeyond = (start: number, end: number, boxStart: number, boxEnd: number, limit: number): boolean => (
      boxStart - start > limit || end - boxEnd > limit
    );
    // 要素から箱までの間（箱は含まない）の、いちばん外側のスクロールできる祖先（なければ null）。祖先ごとに 1 回だけ調べる。
    const outermostScrollers = new Map<Element, Element | null>([[element, null]]);
    const outermostScrollerOf = (node: Element | null): Element | null => {
      if (node === null) {
        return null;
      }
      const known = outermostScrollers.get(node);
      if (known !== undefined) {
        return known;
      }
      const outer = outermostScrollerOf(parentElementOf(node));
      const found = outer ?? (R.isScrollableBox(node) ? node : null);
      outermostScrollers.set(node, found);
      return found;
    };
    // スクロールできる祖先ごとの判定（箱からはみ出すか）。はみ出す祖先は、見つけた順に `cutScrollRegions` に入れる。
    const scrollerVerdicts = new Map<Element, boolean>();
    const cutScrollRegions: Element[] = [];
    const scrollerSticksOut = (scroller: Element): boolean => {
      const known = scrollerVerdicts.get(scroller);
      if (known !== undefined) {
        return known;
      }
      const box = boundingClientRectOf(scroller);
      const overlapsHorizontally = Math.min(box.right, right) - Math.max(box.left, left) > epsilon;
      const sticksOut = overlapsHorizontally && (
        (heightClipped && sticksOutBeyond(box.top, box.bottom, top, bottom, epsilon))
        || (widthClipped && sticksOutBeyond(box.left, box.right, left, right, maxIgnoredHorizontalOverflow))
      );
      scrollerVerdicts.set(scroller, sticksOut);
      if (sticksOut) {
        cutScrollRegions.push(scroller);
      }
      return sticksOut;
    };
    const walker = createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = createRange();
    // 箱の中に見える行があったか。箱の上か下に丸ごと出た行があったか（見える行が見つかるまで、判定を保留する）。
    let visibleLineFound = false;
    let lineWhollyAboveOrBelow = false;
    let clipped = false;
    // COV-6: テキストのノードの数で打ち切らない（打ち切ると、見切れを見落とす）。期限を過ぎたら、この回の走査ごと止める（`PARTIAL`）。
    for (let node = walker.nextNode(); node !== null && !deadlinePassed(); node = walker.nextNode()) {
      const textParent = parentElementOf(node);
      if (!hasText(node.nodeValue) || (textParent !== null && !checkVisibilityOf(textParent, visibilityOptions))) {
        continue;
      }
      const scroller = outermostScrollerOf(textParent);
      if (scroller !== null) {
        scrollerSticksOut(scroller);
        continue;
      }
      // 箱の文字切れが決まった後は、はみ出すスクロールの領域だけを探し続ける（取りこぼさない）。
      if (clipped) {
        continue;
      }
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        const overlapsHorizontally = Math.min(line.right, right) - Math.max(line.left, left) > epsilon;
        const overlapsVertically = Math.min(line.bottom, bottom) - Math.max(line.top, top) > epsilon;
        if (overlapsHorizontally && overlapsVertically) {
          if (
            (widthClipped && sticksOutBeyond(line.left, line.right, left, right, maxIgnoredHorizontalOverflow))
            || (heightClipped
              && sticksOutBeyond(line.top, line.bottom, top, bottom, (line.bottom - line.top) * minOutsideRatio))
          ) {
            clipped = true;
            break;
          }
          visibleLineFound = true;
        } else if (heightClipped && overlapsHorizontally && !overlapsVertically) {
          lineWhollyAboveOrBelow = true;
        }
        if (visibleLineFound && lineWhollyAboveOrBelow) {
          clipped = true;
          break;
        }
      }
    }
    return { clipped, cutScrollRegions };
  };

  // AUD-4a: 閉じた折りたたみ。`aria-expanded="false"` の操作要素の `aria-controls` が指す id（空白で区切る）を、1回だけ集める。
  const collapsedControlledIds = new Set<string>();
  if (wantsClippedText) {
    for (const control of Element.prototype.querySelectorAll.call(documentElement, '[aria-expanded="false"][aria-controls]')) {
      for (const id of (getAttributeOf(control, 'aria-controls') ?? '').split(/\s+/u)) {
        if (id.length > 0) {
          collapsedControlledIds.add(id);
        }
      }
    }
  }
  /** AUD-4a: 要素か祖先の id を、閉じた折りたたみの操作要素が指すか。 */
  const collapsedByControlOf = (element: Element): boolean => {
    if (collapsedControlledIds.size === 0) {
      return false;
    }
    for (let current: Element | null = element; current !== null && current !== documentElement; current = parentElementOf(current)) {
      const id = idOf(current);
      if (id.length > 0 && collapsedControlledIds.has(id)) {
        return true;
      }
    }
    return false;
  };
  /**
   * AUD-4a: 行の高さ（px）。`line-height` の計算値が px ならその値。`normal` などは、箱の中の最初のテキストの行の矩形の高さ
   * （`normal` の行の箱はフォントの内容領域の高さになる）。テキストのノードは、最初の文字のあるノードまで見る。求められなければ null。
   */
  const lineHeightOf = (element: HTMLElement, style: CSSStyleDeclaration): number | null => {
    const declared = /^(\d*\.?\d+)px$/u.exec(style.lineHeight);
    if (declared !== null) {
      return Number.parseFloat(declared[1] ?? '');
    }
    const walker = createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = createRange();
    for (let node = walker.nextNode(); node !== null && !deadlinePassed(); node = walker.nextNode()) {
      if (!hasText(node.nodeValue)) {
        continue;
      }
      range.selectNodeContents(node);
      const [firstLine] = range.getClientRects();
      if (firstLine !== undefined && firstLine.height > 0) {
        return firstLine.height;
      }
    }
    return null;
  };
  /** AUD-4a: 箱の中に見える行の数（内容の高さ ÷ 行の高さ。端数を残す）。 */
  const visibleLineCountOf = (element: HTMLElement, style: CSSStyleDeclaration, lineHeightPx: number | null): number | null => {
    if (lineHeightPx === null || lineHeightPx <= 0) {
      return null;
    }
    const contentHeight = clientHeightOf(element)
      - (Number.parseFloat(style.paddingTop) || 0)
      - (Number.parseFloat(style.paddingBottom) || 0);
    return Math.max(0, contentHeight) / lineHeightPx;
  };
  return { displayedTextOf, textLineClipOf, collapsedByControlOf, lineHeightOf, visibleLineCountOf };
}

/** ページの中の読み方（`layoutTextClipReader` が作る）。 */
export type LayoutTextClip = ReturnType<typeof layoutTextClipReader>;
