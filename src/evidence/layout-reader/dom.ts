// レイアウトの読み取りの、DOM の読み方と共通の幾何（A-07 で `collectLayoutReader` から分けた）。ページの中で走る（`composeInPage` の部品として
// 組み込む）ので、この関数の外にあるものを参照しない（型だけは参照してよい）。

import type { StandardReaders } from '../../browser/in-page-readers.js';
import type { LayoutElementKind, RectangleEvidence, VisibilityEvidence } from '../../core/evidence-types.js';
import type { LayoutEvaluationArgument } from '../layout-collector.js';

/** ページの中の、DOM の読み方と共通の幾何（`layoutDomReader` が作る）。 */
export type LayoutDom = ReturnType<typeof layoutDomReader>;

/**
 * DOM の読み方（標準の getter とメソッド）、文書の根とビューポート、selector・矩形・見え方・種類の読み方、ビューポートとの交わりを作る。
 * DOM clobbering（DEF-072・DEF-073）: form の中の名前つきの入力の欄は form の、名前つきの img・form などは `document` の、同じ名前の
 * プロパティとメソッドを隠す（`<input name="matches">`、`<img name="body">` など）。form になりうる要素（文書のすべての要素と、その祖先・子孫・
 * 兄弟）と `document` の標準のプロパティとメソッドは、標準の prototype の getter とメソッドで読む（`src/evidence/dom-collector.ts` の
 * `collectDomEvidence` と同じ読み方。getter は部品の `standardGetter`。`src/browser/in-page-readers.ts`。CC-068）。
 * html・body は、名前つきの子でプロパティが隠れないので、そのまま読む。
 */
export function layoutDomReader(
  R: StandardReaders,
  { thresholds, kindSelectors, fixedPositions }: Pick<LayoutEvaluationArgument, 'thresholds' | 'kindSelectors' | 'fixedPositions'>,
) {
  const { standardGetter } = R;
  const parentElementOf = standardGetter<HTMLElement | null>(Node.prototype, 'parentElement');
  const childrenOf = standardGetter<HTMLCollection>(Element.prototype, 'children');
  const tagNameOf = standardGetter<string>(Element.prototype, 'tagName');
  const idOf = standardGetter<string>(Element.prototype, 'id');
  const clientLeftOf = standardGetter<number>(Element.prototype, 'clientLeft');
  const clientTopOf = standardGetter<number>(Element.prototype, 'clientTop');
  const clientWidthOf = standardGetter<number>(Element.prototype, 'clientWidth');
  const clientHeightOf = standardGetter<number>(Element.prototype, 'clientHeight');
  const scrollWidthOf = standardGetter<number>(Element.prototype, 'scrollWidth');
  const scrollHeightOf = standardGetter<number>(Element.prototype, 'scrollHeight');
  const hiddenOf = standardGetter<boolean | string>(HTMLElement.prototype, 'hidden');
  const innerTextOf = standardGetter<string>(HTMLElement.prototype, 'innerText');
  const getAttributeOf = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
  const matchesOf = (element: Element, selectors: string): boolean => Element.prototype.matches.call(element, selectors);
  const containsOf = (node: Node, other: Node): boolean => Node.prototype.contains.call(node, other);
  const checkVisibilityOf = (element: Element, options: CheckVisibilityOptions): boolean => (
    Element.prototype.checkVisibility.call(element, options)
  );
  const boundingClientRectOf = (element: Element): DOMRect => Element.prototype.getBoundingClientRect.call(element);
  const clientRectsOf = (element: Element): DOMRectList => Element.prototype.getClientRects.call(element);
  const documentElement = standardGetter<HTMLElement>(Document.prototype, 'documentElement')(document);
  const documentBody = standardGetter<HTMLElement | null>(Document.prototype, 'body')(document);
  const scrollingElement = standardGetter<Element | null>(Document.prototype, 'scrollingElement')(document);
  const createTreeWalker = (root: Node, whatToShow: number): TreeWalker => (
    Document.prototype.createTreeWalker.call(document, root, whatToShow)
  );
  const createRange = (): Range => Document.prototype.createRange.call(document);

  const actualViewport = { width: window.innerWidth, height: window.innerHeight };
  // 文書のスクロール位置（`ScrollPosition` の定義）。`scrollingElement` ではない body のスクロール量を含める。
  const scrollingRoot = scrollingElement ?? documentElement;
  const separateScrollBody = documentBody !== null && documentBody !== scrollingRoot ? documentBody : null;
  const scrollPosition = {
    scrollX: window.scrollX + (separateScrollBody?.scrollLeft ?? 0),
    scrollY: window.scrollY + (separateScrollBody?.scrollTop ?? 0),
  };
  const normalize = (value: string): string => value.replace(/\s+/gu, ' ').trim();
  // 同じ親の子の `nth-of-type` の番号を、親ごとに1回だけ数えて覚える。
  const nthOfTypeIndexes = new Map<Element, number>();
  const nthOfType = (element: Element): number => {
    const known = nthOfTypeIndexes.get(element);
    if (known !== undefined) {
      return known;
    }
    const parent = parentElementOf(element);
    if (parent === null) {
      return 1;
    }
    const counts = new Map<string, number>();
    for (const child of childrenOf(parent)) {
      const childTagName = tagNameOf(child);
      const next = (counts.get(childTagName) ?? 0) + 1;
      counts.set(childTagName, next);
      nthOfTypeIndexes.set(child, next);
    }
    return nthOfTypeIndexes.get(element) ?? 1;
  };
  const selectorFor = (element: Element): { selector: string; truncated: boolean } => {
    let selector: string;
    const id = idOf(element);
    if (id.length > 0) {
      selector = `#${CSS.escape(id)}`;
    } else {
      const segments: string[] = [];
      let current: Element | null = element;
      while (
        current !== null
        && current !== documentElement
        && segments.length < thresholds.maxSelectorDepth
      ) {
        segments.unshift(`${tagNameOf(current).toLowerCase()}:nth-of-type(${nthOfType(current)})`);
        current = parentElementOf(current);
      }
      selector = segments.join(' > ');
    }
    // LZ-2: セレクタの長さの上限（前は `MAX_SELECTOR_LENGTH`）は置かない。切り詰めない。
    return { selector, truncated: false };
  };
  const rectFor = (element: Element): RectangleEvidence => {
    const rect = boundingClientRectOf(element);
    return {
      x: rect.x,
      y: rect.y,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  };
  // 可視判定は checkVisibility だけで行う（設計書 foundation-corrections 5.5）。
  // 大きさが0であること（rect）と aria-hidden は、可視判定に含めず、別の項目として記録する。
  const visibilityFor = (
    element: Element,
    style: CSSStyleDeclaration,
    visible: boolean,
    clippedToZeroArea: boolean,
  ): VisibilityEvidence => ({
    visible,
    display: style.display,
    visibility: style.visibility,
    opacity: Number.parseFloat(style.opacity),
    hiddenAttribute: element instanceof HTMLElement ? hiddenOf(element) !== false : false,
    ariaHidden: getAttributeOf(element, 'aria-hidden') === 'true',
    clientRectCount: clientRectsOf(element).length,
    clippedToZeroArea,
  });
  const kindOf = (element: Element): LayoutElementKind => {
    for (const [kind, selector] of kindSelectors) {
      if (matchesOf(element, selector)) {
        return kind;
      }
    }
    return 'other';
  };
  const isFixedOrSticky = (position: string): boolean => (fixedPositions as readonly string[]).includes(position);
  const intersectsViewport = (rect: RectangleEvidence): boolean => (
    Math.min(rect.right, actualViewport.width) - Math.max(rect.left, 0)
      > thresholds.minViewportIntersectionDimensionPx
    && Math.min(rect.bottom, actualViewport.height) - Math.max(rect.top, 0)
      > thresholds.minViewportIntersectionDimensionPx
  );
  const intersectionOf = (
    first: RectangleEvidence,
    second: RectangleEvidence,
  ): (RectangleEvidence & { area: number }) | null => {
    const left = Math.max(first.left, second.left);
    const top = Math.max(first.top, second.top);
    const right = Math.min(first.right, second.right);
    const bottom = Math.min(first.bottom, second.bottom);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    const area = width * height;
    return area >= thresholds.minOcclusionAreaPx2
      ? { x: left, y: top, top, right, bottom, left, width, height, area }
      : null;
  };
  const hasText = (value: string | null): boolean => value !== null && /\S/u.test(value);
  return {
    parentElementOf, tagNameOf, idOf, clientLeftOf, clientTopOf, clientWidthOf, clientHeightOf, scrollWidthOf, scrollHeightOf, innerTextOf,
    getAttributeOf, matchesOf, containsOf, checkVisibilityOf, boundingClientRectOf, clientRectsOf, documentElement, documentBody, createTreeWalker,
    createRange, actualViewport, scrollPosition, normalize, selectorFor, rectFor, visibilityFor, kindOf, isFixedOrSticky, intersectsViewport,
    intersectionOf, hasText,
  };
}
