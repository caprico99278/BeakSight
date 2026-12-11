// レイアウトの読み取りの、切り取りと overflow（A-07 で `collectLayoutReader` から分けた）。要素自身の `clip`・`clip-path`、祖先の overflow による
// 切り取り、ビューポートの横方向の切り取り、大きさ 0 の操作要素の描画された子孫。ページの中で走る（`composeInPage` の部品として組み込む）ので、
// この関数の外にあるものを参照しない（型だけは参照してよい）。

import type { StandardReaders } from '../../browser/in-page-readers.js';
import type { HorizontalClipAncestorKind, RectangleEvidence } from '../../core/evidence-types.js';
import type { LayoutEvaluationArgument } from '../layout-collector.js';
import type { LayoutDom } from './dom.js';

/** 切り取りと overflow の読み方を作る。`deadlinePassed` は、呼び出し側の走査の期限（過ぎたら子孫の走査を止める）。 */
export function layoutClipReader(
  R: StandardReaders,
  dom: LayoutDom,
  deadlinePassed: () => boolean,
  { thresholds, visibilityOptions, horizontalClipByOverflow }: Pick<LayoutEvaluationArgument, 'thresholds' | 'visibilityOptions' | 'horizontalClipByOverflow'>,
) {
  const {
    clientLeftOf, clientTopOf, clientWidthOf, clientHeightOf, checkVisibilityOf, boundingClientRectOf, documentElement,
    documentBody, createTreeWalker, scrollPosition,
  } = dom;
  // DEF-205: 要素自身の `clip`・`clip-path` で、描く面が 0 になるか（`VisibilityEvidence.clippedToZeroArea`）。読めない書き方は偽（今までどおり数える）。
  // 長さは px と %（% は箱の幅・高さに対する割合）だけを読む。
  const lengthPx = (token: string, reference: number): number | null => {
    const match = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)(px|%)$/u.exec(token);
    if (match === null) {
      return token === '0' ? 0 : null;
    }
    const value = Number.parseFloat(match[1] ?? '');
    return match[2] === '%' ? (value * reference) / 100 : value;
  };
  const functionArguments = (value: string, name: string): string | null => {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed.startsWith(`${name}(`)) {
      return null;
    }
    const close = trimmed.indexOf(')');
    return close < 0 ? null : trimmed.slice(name.length + 1, close);
  };
  const ownClipLeavesNoArea = (element: Element, style: CSSStyleDeclaration): boolean => {
    const clip = style.clip.trim().toLowerCase();
    const clipPath = style.clipPath.trim().toLowerCase();
    const clipApplies = clip !== '' && clip !== 'auto' && (style.position === 'absolute' || style.position === 'fixed');
    if (!clipApplies && (clipPath === '' || clipPath === 'none')) {
      return false;
    }
    const box = boundingClientRectOf(element);
    if (clipApplies) {
      // `rect(上, 右, 下, 左)`。`auto` は、上と左は 0、右は幅、下は高さ。
      const parts = (functionArguments(clip, 'rect') ?? '').split(/[\s,]+/u).filter((part) => part.length > 0);
      if (parts.length === 4) {
        const edge = (index: number, auto: number): number | null => {
          const part = parts[index] ?? '';
          return part === 'auto' ? auto : lengthPx(part, 0);
        };
        const [top, right, bottom, left] = [edge(0, 0), edge(1, box.width), edge(2, box.height), edge(3, 0)];
        if (top !== null && right !== null && bottom !== null && left !== null && (right - left <= 0 || bottom - top <= 0)) {
          return true;
        }
      }
    }
    const inset = functionArguments(clipPath, 'inset');
    if (inset !== null) {
      const parts = (inset.split(' round ')[0] ?? '').split(/\s+/u).filter((part) => part.length > 0);
      if (parts.length < 1 || parts.length > 4) {
        return false;
      }
      // 1〜4 個の値を、上・右・下・左に広げる（CSS の margin と同じ）。
      const [a, b = a, c = a, d = b] = parts as [string, string?, string?, string?];
      const top = lengthPx(a, box.height);
      const right = lengthPx(b ?? '', box.width);
      const bottom = lengthPx(c ?? '', box.height);
      const left = lengthPx(d ?? '', box.width);
      return top !== null && right !== null && bottom !== null && left !== null
        && (top + bottom >= box.height || left + right >= box.width);
    }
    // 半径は、値が 0 のときだけ面が 0（% の基準を 1 にして、0 でない % を 0 にしない）。
    const circle = functionArguments(clipPath, 'circle');
    if (circle !== null) {
      const radius = (circle.split(' at ')[0] ?? '').trim();
      return radius !== '' && lengthPx(radius, 1) === 0;
    }
    const ellipse = functionArguments(clipPath, 'ellipse');
    if (ellipse !== null) {
      const radii = (ellipse.split(' at ')[0] ?? '').trim().split(/\s+/u).filter((part) => part.length > 0);
      return radii.length === 2 && radii.some((radius) => lengthPx(radius, 1) === 0);
    }
    return false;
  };

  // 祖先の overflow による切り取り（R4 の M3、RT12 の I1）。切り取りうる祖先の決まりは、部品 `R.clippingAncestorsOf` の 1 か所（TII: 対象まで動かして撮る
  // 部品と共有する。段数では打ち切らない）。
  const horizontalClipOf = (overflow: string): Exclude<HorizontalClipAncestorKind, 'NONE'> | undefined => (
    Object.hasOwn(horizontalClipByOverflow, overflow)
      ? horizontalClipByOverflow[overflow as keyof typeof horizontalClipByOverflow]
      : undefined
  );
  const clippingOverflows = new Set<string>(Object.keys(horizontalClipByOverflow));
  const clippingAncestorsOf = R.clippingAncestorsOf;
  // 重なりの候補を集めるときに、祖先で切り取った後に見える部分が残るかを確かめる（R4 の M3）。
  const hasVisibleAreaAfterAncestorClip = (element: Element, style: CSSStyleDeclaration, rect: RectangleEvidence): boolean => {
    let { left, top, right, bottom } = rect;
    const remains = (): boolean => (
      right - left > thresholds.maxZeroSizeDimensionPx && bottom - top > thresholds.maxZeroSizeDimensionPx
    );
    for (const [ancestor, ancestorStyle] of clippingAncestorsOf(element, style)) {
      const box = boundingClientRectOf(ancestor);
      const boxLeft = box.left + clientLeftOf(ancestor);
      const boxTop = box.top + clientTopOf(ancestor);
      if (clippingOverflows.has(ancestorStyle.overflowX)) {
        left = Math.max(left, boxLeft);
        right = Math.min(right, boxLeft + clientWidthOf(ancestor));
      }
      if (clippingOverflows.has(ancestorStyle.overflowY)) {
        top = Math.max(top, boxTop);
        bottom = Math.min(bottom, boxTop + clientHeightOf(ancestor));
      }
      if (!remains()) {
        return false;
      }
    }
    return remains();
  };
  // ビューポートの横方向の overflow（設計書 5.1.2、RT12c）。CSS Overflow の仕様に従い、html の `overflow` が両方向とも
  // `visible` なら body の値が、そうでなければ html の値が、ビューポートに伝わる。`visible` は `NONE` にする。
  const rootStyle = window.getComputedStyle(documentElement);
  const bodyStyle = documentBody instanceof HTMLBodyElement ? window.getComputedStyle(documentBody) : null;
  const bodyPropagatesToViewport = bodyStyle !== null
    && rootStyle.overflowX === 'visible'
    && rootStyle.overflowY === 'visible';
  const viewportHorizontalClip: HorizontalClipAncestorKind = horizontalClipOf(
    (bodyPropagatesToViewport ? bodyStyle : rootStyle).overflowX,
  ) ?? 'NONE';
  // 祖先としての html・body の横方向の切り取り。ビューポートが切り取るか、ビューポートに伝わらない body の
  // `overflow-x` が `hidden`・`clip` なら、はみ出した部分は切り取られる。
  // `auto`・`scroll` は、ビューポートのスクロールと同じなので、切り取りに数えない（文書の横のはみ出しとして扱う）。
  const documentRootHorizontalClip: HorizontalClipAncestorKind = viewportHorizontalClip === 'CLIPPED'
    || (bodyStyle !== null && !bodyPropagatesToViewport && horizontalClipOf(bodyStyle.overflowX) === 'CLIPPED')
    ? 'CLIPPED'
    : 'NONE';
  // 横方向に最も近い、overflow-x が visible 以外の祖先の種類（設計書 5.1.2）。
  const horizontalClipAncestorOf = (element: Element, style: CSSStyleDeclaration): HorizontalClipAncestorKind => {
    if (style.position === 'fixed') {
      return 'NONE';
    }
    for (const [, ancestorStyle] of clippingAncestorsOf(element, style)) {
      const kind = horizontalClipOf(ancestorStyle.overflowX);
      if (kind !== undefined) {
        return kind;
      }
      if (ancestorStyle.position === 'fixed') {
        return 'NONE';
      }
    }
    return documentRootHorizontalClip;
  };
  // 子孫に、可視で大きさのある要素があるか（設計書 5.1.2、RT12 の I3）。幅か高さが 1 px 以下の子孫（visually hidden）は数えない（RT12r の N5）。
  // 文書の左か上の外に丸ごと置かれた子孫（文書の座標で、右端か下端が 0 以下のもの。`left:-9999px` など）も数えない（RT12r2 の M2）。
  // ただし、候補自身が文書の外にある場合は、そうした子孫も数える（RT12r3 の m1）。`translate3d` で文書の外へ動かした
  // カルーセルのスライドの中のリンクを、誤って報告しないためである。候補が文書の外にあるとは、文書の座標で、
  // 「左端が負で、かつ右端が 0 以下」か「上端が負で、かつ下端が 0 以下」であることをいう（設計書 5.1.2）。
  // 幅か高さが 0 の候補が文書の端（0）にある場合は、文書の中とみなす。
  const renderedDescendantOf = (
    element: Element,
    style: CSSStyleDeclaration,
    rect: RectangleEvidence,
  ): { readonly rendered: boolean } => {
    // 大きさが0の方向を、要素自身が overflow で切り取るなら、子孫は見えない。
    if (
      (clippingOverflows.has(style.overflowX) && rect.width <= thresholds.maxZeroSizeDimensionPx)
      || (clippingOverflows.has(style.overflowY) && rect.height <= thresholds.maxZeroSizeDimensionPx)
    ) {
      return { rendered: false };
    }
    const candidateOutsideDocument = (
      rect.left + scrollPosition.scrollX < 0 && rect.right + scrollPosition.scrollX <= 0
    ) || (
      rect.top + scrollPosition.scrollY < 0 && rect.bottom + scrollPosition.scrollY <= 0
    );
    const walker = createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
    // COV-6: 子孫の数で打ち切らない（打ち切ると、描画された子孫のある操作要素を、大きさ0として誤って報告する）。期限を過ぎたら、この回の走査ごと止める。
    for (let node = walker.nextNode(); node !== null && !deadlinePassed(); node = walker.nextNode()) {
      const descendant = node as Element;
      if (!checkVisibilityOf(descendant, visibilityOptions)) {
        continue;
      }
      const box = boundingClientRectOf(descendant);
      if (
        box.width > thresholds.maxUnrenderedDescendantDimensionPx
        && box.height > thresholds.maxUnrenderedDescendantDimensionPx
        && (
          candidateOutsideDocument
          || (box.right + scrollPosition.scrollX > 0 && box.bottom + scrollPosition.scrollY > 0)
        )
      ) {
        return { rendered: true };
      }
    }
    return { rendered: false };
  };
  return {
    ownClipLeavesNoArea, clippingOverflows, hasVisibleAreaAfterAncestorClip, viewportHorizontalClip, horizontalClipAncestorOf,
    renderedDescendantOf,
  };
}

/** ページの中の読み方（`layoutClipReader` が作る）。 */
export type LayoutClip = ReturnType<typeof layoutClipReader>;
