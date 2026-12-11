// レイアウトの読み取りの、重なりと固定の物（A-07 で `collectLayoutReader` から分けた）。固定要素と見出しの重なり、主要要素どうしの重なり、固定要素
// そのものの事実を、走査で集めた候補から作る。ページの中で走る（`composeInPage` の部品として組み込む）ので、この関数の外にあるものを参照しない
// （型だけは参照してよい）。

import type { StandardReaders } from '../../browser/in-page-readers.js';
import type { FixedElementPosition, OverlapSidePlacementEvidence } from '../../core/evidence-types.js';
import type { OwnSurfaceFacts } from '../../core/own-surface.js';
import type { LayoutEvaluationArgument, LayoutListWindow } from '../layout-collector.js';
import type { LayoutDom } from './dom.js';
import type { LayoutHitTest } from './hit-test.js';
import type {
  ObservedElement,
  RawElementOverlapEvidence,
  RawFixedElementEvidence,
  RawFixedHeadingOverlapEvidence,
  RawLayoutElementEvidence,
} from './raw-layout.js';

/** 走査で集めた、重なりと固定の物の候補（文書の順）。 */
export interface LayoutOverlapCandidates {
  readonly headings: readonly ObservedElement[];
  readonly fixedCandidates: readonly ObservedElement[];
  readonly primaryElements: readonly ObservedElement[];
}

/**
 * 重なりと固定の物を読む。COV-6: 重なりの走査は、比べる組の数で打ち切らない（ユーザーの判断で上限を撤廃した）。すべての組を比べ、見つけた重なりに番号を振り、
 * この回は続きの位置（`cursor`）の番号から `partSize` 件だけを返す（受け渡しの大きさを抑える分け方だけ）。期限を過ぎたら、組の走査を止める。
 */
export function layoutOverlapsReader(
  R: StandardReaders,
  dom: LayoutDom,
  hit: LayoutHitTest,
  list: LayoutListWindow,
  deadlinePassed: () => boolean,
  { headings, fixedCandidates, primaryElements }: LayoutOverlapCandidates,
  { thresholds, cursor, partSize }: Pick<LayoutEvaluationArgument, 'thresholds' | 'cursor' | 'partSize'>,
) {
  const { parentElementOf, containsOf, selectorFor, kindOf, intersectsViewport, intersectionOf } = dom;
  const { hitTestOf, scrollContainerFieldOf, lineOverlapOf } = hit;
  const { wants, inPart } = list;
  const related = (first: Element, second: Element): boolean => (
    first === second || containsOf(first, second) || containsOf(second, first)
  );

  const fixedHeadingOverlaps: RawFixedHeadingOverlapEvidence[] = [];
  let fixedHeadingOverlapCount = 0;
  if (wants('fixedHeadingOverlaps')) {
    fixedHeadingScan:
    for (const overlay of fixedCandidates) {
      for (const heading of headings) {
        if (deadlinePassed()) {
          break fixedHeadingScan;
        }
        if (
          related(overlay.element, heading.element)
          || !intersectsViewport(overlay.rect)
          || !intersectsViewport(heading.rect)
        ) {
          continue;
        }
        const intersection = intersectionOf(overlay.rect, heading.rect);
        if (intersection === null) {
          continue;
        }
        const index = fixedHeadingOverlapCount;
        fixedHeadingOverlapCount += 1;
        if (!inPart('fixedHeadingOverlaps', index)) {
          continue;
        }
        const overlaySelector = selectorFor(overlay.element);
        const headingSelector = selectorFor(heading.element);
        fixedHeadingOverlaps.push({
          overlaySelector: overlaySelector.selector,
          headingSelector: headingSelector.selector,
          overlayRect: overlay.rect,
          headingRect: heading.rect,
          overlayVisibility: overlay.visibility,
          headingVisibility: heading.visibility,
          overlayPosition: overlay.style.position as FixedElementPosition,
          overlayZIndex: overlay.style.zIndex,
          overlayOverflowX: overlay.style.overflowX,
          overlayOverflowY: overlay.style.overflowY,
          headingPosition: heading.style.position,
          headingZIndex: heading.style.zIndex,
          headingOverflowX: heading.style.overflowX,
          headingOverflowY: heading.style.overflowY,
          intersection,
          truncated: overlaySelector.truncated || headingSelector.truncated,
          hitTest: hitTestOf(overlay.element, heading.element, intersection),
          ...scrollContainerFieldOf(heading.element),
        });
      }
    }
  }

  const elementFacts = (
    observed: ObservedElement,
    selector: string,
  ): RawLayoutElementEvidence => ({
    selector,
    kind: observed.kind,
    rect: observed.rect,
    visibility: observed.visibility,
    position: observed.style.position,
    zIndex: observed.style.zIndex,
    overflowX: observed.style.overflowX,
    overflowY: observed.style.overflowY,
    fixedOrStickyAncestor: observed.fixedOrStickyAncestor,
  });
  // AUD-5（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 8.1）: 重なりの組の片方の置き方（読むだけ）。位置指定の要素は、自分から
  // もう片方と共通の祖先の手前までで探す。押せる祖先は、主要要素の種類の selector のボタンかリンク（自分を除く）。
  const isPositionedContainer = (style: CSSStyleDeclaration): boolean =>
    ['absolute', 'fixed', 'sticky'].includes(style.position) || (style.position === 'relative' && style.zIndex !== 'auto');
  const sidePlacementOf = (element: Element, other: Element): { side: OverlapSidePlacementEvidence; truncated: boolean } => {
    const otherChain = new Set<Element>();
    for (let current: Element | null = other; current !== null; current = parentElementOf(current)) {
      otherChain.add(current);
    }
    let positionedInSharedContainer = false;
    for (let current: Element | null = element; current !== null && !otherChain.has(current); current = parentElementOf(current)) {
      positionedInSharedContainer ||= isPositionedContainer(window.getComputedStyle(current));
    }
    for (let current = parentElementOf(element); current !== null; current = parentElementOf(current)) {
      const kind = kindOf(current);
      if (kind === 'button' || kind === 'link') {
        const { selector, truncated } = selectorFor(current);
        return { side: { positionedInSharedContainer, controlAncestorSelector: selector }, truncated };
      }
    }
    return { side: { positionedInSharedContainer, controlAncestorSelector: null }, truncated: false };
  };

  const elementOverlaps: RawElementOverlapEvidence[] = [];
  let elementOverlapCount = 0;
  const recordOverlap = (first: ObservedElement, second: ObservedElement): void => {
    if (related(first.element, second.element)) {
      return;
    }
    const intersection = intersectionOf(first.rect, second.rect);
    if (intersection === null) {
      return;
    }
    const index = elementOverlapCount;
    elementOverlapCount += 1;
    if (!inPart('elementOverlaps', index)) {
      return;
    }
    const [earlier, later] = first.order < second.order ? [first, second] : [second, first];
    const earlierSelector = selectorFor(earlier.element);
    const laterSelector = selectorFor(later.element);
    // AUD-3b: 片方だけが固定要素の組は、固定要素を覆う側として hit-test を読む。
    const fixedSide = first.fixed === second.fixed ? null : first.fixed ? first : second;
    const otherSide = fixedSide === first ? second : first;
    // AUD-5: どちらも固定要素でない組だけ、片方ごとの置き方を読む。
    const placement = fixedSide === null
      ? [sidePlacementOf(earlier.element, later.element), sidePlacementOf(later.element, earlier.element)] as const
      : null;
    elementOverlaps.push({
      first: elementFacts(earlier, earlierSelector.selector),
      second: elementFacts(later, laterSelector.selector),
      intersection,
      truncated: earlierSelector.truncated || laterSelector.truncated || (placement?.some(({ truncated }) => truncated) ?? false),
      ...(fixedSide === null
        ? {
          lineOverlap: lineOverlapOf(first.element, second.element),
          ...(placement === null ? {} : { placement: { first: placement[0].side, second: placement[1].side } }),
        }
        : { hitTest: hitTestOf(fixedSide.element, otherSide.element, intersection), ...scrollContainerFieldOf(otherSide.element) }),
    });
  };

  if (wants('elementOverlaps')) {
    // 固定要素を含む組を先に調べる。どちらもビューポートと交わる組に限る。
    const primaryInViewport = primaryElements.filter((observed) => intersectsViewport(observed.rect));
    const fixedPrimaryInViewport = primaryInViewport.filter((observed) => observed.fixed);
    let pairsStopped = false;
    fixedPairScan:
    for (const overlay of fixedPrimaryInViewport) {
      for (const other of primaryInViewport) {
        if (other.fixed && other.order <= overlay.order) {
          continue;
        }
        if (deadlinePassed()) {
          pairsStopped = true;
          break fixedPairScan;
        }
        recordOverlap(overlay, other);
      }
    }

    // 固定要素でない主要要素どうしは、上端の順に並べ、縦に重なる組だけを比べる。
    const staticPrimary = primaryElements
      .filter((observed) => !observed.fixed)
      .sort((first, second) => first.rect.top - second.rect.top || first.order - second.order);
    if (!pairsStopped) {
      staticPairScan:
      for (const [index, current] of staticPrimary.entries()) {
        for (let next = index + 1; next < staticPrimary.length; next += 1) {
          const candidate = staticPrimary[next];
          if (candidate === undefined || candidate.rect.top >= current.rect.bottom) {
            break;
          }
          if (deadlinePassed()) {
            break staticPairScan;
          }
          recordOverlap(current, candidate);
        }
      }
    }
  }

  // DEF-204（設計書 `2026-11-06-beaksight-notification-overlay-design.md` 3.5）: 固定要素そのものが描く面の事実（判定は Node の側の
  // `paintsOwnSurfaceOf`）。読む項目は `OwnSurfaceFacts`（`src/core/own-surface.ts`）。種類（画像など）は Node の側で足す。
  // CC-129: 読み方は部品（`R.ownSurfaceFactsOf`）。計算値は、走査で取った要素の `style` から読む。
  const surfaceOf = (element: Element, style: CSSStyleDeclaration): Omit<OwnSurfaceFacts, 'replacedContent'> =>
    R.ownSurfaceFactsOf(element, style, thresholds.maxOwnTextNodeScan);
  const fixedPrimary = wants('fixedElements') ? primaryElements.filter((observed) => observed.fixed) : [];
  const fixedStart = cursor.fixedElements ?? 0;
  const fixedElements: RawFixedElementEvidence[] = fixedPrimary
    .slice(fixedStart, fixedStart + partSize)
    .map((observed) => {
      const { selector, truncated } = selectorFor(observed.element);
      return {
        ...elementFacts(observed, selector),
        truncated,
        surface: { ...surfaceOf(observed.element, observed.style), replacedContent: false },
        pointerEvents: observed.style.pointerEvents,
        // AUD-3b: 要素の面（ビューポートの中の部分）の上の点で、下にある内容を描画と押下で妨げるかの事実。
        hitTest: hitTestOf(observed.element, null, observed.rect),
      };
    });
  return {
    fixedHeadingOverlaps, fixedHeadingOverlapCount, elementOverlaps, elementOverlapCount, fixedElements, fixedElementCount: fixedPrimary.length,
  };
}
