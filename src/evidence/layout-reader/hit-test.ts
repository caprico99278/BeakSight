// レイアウトの読み取りの、重なりの hit-test の事実（A-07 で `collectLayoutReader` から分けた）。点ごとの要素の層、モーダルと前面の窓、覆われる側の
// スクロールの祖先、行ごとの矩形の重なり。ページの中で走る（`composeInPage` の部品として組み込む）ので、この関数の外にあるものを参照しない
// （型だけは参照してよい）。

import type { StandardReaders } from '../../browser/in-page-readers.js';
import type { LineOverlapEvidence, RectangleEvidence, ScrollContainerEvidence } from '../../core/evidence-types.js';
import type { LayoutEvaluationArgument } from '../layout-collector.js';
import type { LayoutDom } from './dom.js';
import type { RawOverlapHitLayer, RawOverlapHitTest } from './raw-layout.js';

/**
 * AUD-3b（整理の文書 `2026-11-09-beaksight-audit-precision-triage.md` の AUD-3b・3c）: 固定要素の重なりの hit-test の事実。ページの中を読むだけ（要求も
 * 読み込みも足さない）。区分は Node の側（`src/audit/fixed-overlap-classes.ts`）が決める。
 */
export function layoutHitTestReader(R: StandardReaders, dom: LayoutDom, { thresholds }: Pick<LayoutEvaluationArgument, 'thresholds'>) {
  const { standardGetter } = R;
  const {
    parentElementOf, tagNameOf, scrollHeightOf, clientHeightOf, getAttributeOf, matchesOf, containsOf, clientRectsOf, actualViewport, selectorFor,
    rectFor,
  } = dom;
  const elementsFromPointOf = (x: number, y: number): Element[] => Document.prototype.elementsFromPoint.call(document, x, y);
  /** 要素と祖先の `opacity` の積。 */
  const effectiveOpacityOf = (element: Element): number => {
    let opacity = 1;
    for (let current: Element | null = element; current !== null; current = parentElementOf(current)) {
      const value = Number.parseFloat(window.getComputedStyle(current).opacity);
      if (Number.isFinite(value)) {
        opacity *= value;
      }
    }
    return opacity;
  };
  /** 点の要素と、覆う要素・覆われる要素との関係（覆われる要素の側を先に見る）。 */
  const hitRelationOf = (element: Element, overlay: Element, covered: Element | null): RawOverlapHitLayer['relation'] => {
    if (covered !== null && element === covered) {
      return 'COVERED';
    }
    if (covered !== null && containsOf(covered, element)) {
      return 'COVERED_DESCENDANT';
    }
    if (element === overlay) {
      return 'OVERLAY';
    }
    return containsOf(overlay, element) ? 'OVERLAY_DESCENDANT' : 'OTHER';
  };
  const hitLayerOf = (element: Element, relation: RawOverlapHitLayer['relation']): RawOverlapHitLayer => {
    const style = window.getComputedStyle(element);
    return {
      selector: selectorFor(element).selector,
      relation,
      position: style.position,
      zIndex: style.zIndex,
      pointerEvents: style.pointerEvents,
      effectiveOpacity: effectiveOpacityOf(element),
      visibility: style.visibility,
      backgroundColor: style.backgroundColor,
      hasBackgroundImage: style.backgroundImage.trim().toLowerCase() !== 'none',
      surface: R.ownSurfaceFactsOf(element, style, thresholds.maxOwnTextNodeScan),
      replaced: matchesOf(element, thresholds.replacedContentSelector),
    };
  };
  /** 交わり（ビューポートの中の部分）の中心と、内側に寄せた四隅（EV-2: 点の作り方は部品 `R.hitPointsOf` の 1 か所）。 */
  const hitPointsOf = (area: RectangleEvidence): (readonly [number, number])[] =>
    R.hitPointsOf(area, actualViewport.width, actualViewport.height, thresholds.hitTestPointInsetPx);
  // AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.1）: 見えているモーダルの小窓と暗転の要素（判定は部品の 1 か所。初めて要るときに 1 回読む）。
  let modalDialogs: { readonly dialog: Element; readonly backdrop: Element | null }[] | null = null;
  let frontWindows: Element[] | null = null;
  /**
   * 覆う要素か祖先が、開いたモーダル（`dialog` の showModal・`aria-modal="true"`）か。AUD-2: 覆う要素が、見えているモーダルの小窓か、その中か、その暗転の要素なら
   * `openModal`。覆われる要素が、その小窓の中にあれば `coveredInside`（小窓の中が塞がる形）。
   */
  const modalOf = (overlay: Element, covered: Element | null): RawOverlapHitTest['modal'] => {
    modalDialogs ??= R.openModalDialogs();
    const owner = modalDialogs.find(({ dialog, backdrop }) => overlay === backdrop || overlay === dialog || containsOf(dialog, overlay));
    // RVP-2: モーダルの小窓でないときは、前面の窓（判定は部品の 1 か所。初めて要るときに 1 回読む）か、その中の要素かを見る。
    frontWindows ??= R.frontWindows(thresholds.frontWindowMinViewportRatio);
    const front = owner === undefined ? frontWindows.find((candidate) => overlay === candidate || containsOf(candidate, overlay)) : undefined;
    const inside = owner?.dialog ?? front;
    const coveredInside = inside !== undefined && covered !== null && (covered === inside || containsOf(inside, covered));
    return {
      ...ancestorModalOf(overlay),
      ...(owner === undefined ? {} : { openModal: true as const }),
      ...(coveredInside ? { coveredInside: true as const } : {}),
      ...(front === undefined ? {} : { frontWindow: true as const }),
    };
  };
  /** 覆う要素か祖先が、開いたモーダル（`dialog` の showModal・`aria-modal="true"`）か。 */
  const ancestorModalOf = (overlay: Element): { dialogModal: boolean; ariaModal: boolean } => {
    let dialogModal = false;
    let ariaModal = false;
    for (let current: Element | null = overlay; current !== null; current = parentElementOf(current)) {
      if (tagNameOf(current) === 'DIALOG') {
        try {
          dialogModal ||= matchesOf(current, ':modal');
        } catch {
          // `:modal` を読めないブラウザでは、モーダルでないものとして扱う（覆いとして数える側）。
        }
      }
      ariaModal ||= getAttributeOf(current, 'aria-modal') === 'true';
    }
    return { dialogModal, ariaModal };
  };
  /**
   * 覆う要素（`overlay`）の hit-test。覆われる要素（`covered`）があれば、点ごとに、最前面から覆われる要素（かその子孫）の手前までの要素を読む。
   * なければ（固定要素だけ）、最前面から、覆う要素の層でも祖先でもない最初の要素（下にある内容）の手前までを読む。覆う要素の祖先は読まない。
   */
  const hitTestOf = (overlay: Element, covered: Element | null, area: RectangleEvidence): RawOverlapHitTest => ({
    target: covered === null ? 'BENEATH' : 'COVERED',
    points: hitPointsOf(area).map(([x, y]) => {
      const stack = elementsFromPointOf(x, y);
      const layers: RawOverlapHitLayer[] = [];
      let targetSelector: string | null = null;
      for (const element of stack) {
        const relation = hitRelationOf(element, overlay, covered);
        if (relation === 'COVERED' || relation === 'COVERED_DESCENDANT') {
          targetSelector = selectorFor(covered ?? element).selector;
          break;
        }
        if (relation === 'OTHER' && containsOf(element, overlay)) {
          continue;
        }
        if (covered === null && relation === 'OTHER') {
          targetSelector = selectorFor(element).selector;
          break;
        }
        layers.push(hitLayerOf(element, relation));
      }
      const top = stack[0];
      return {
        x,
        y,
        topRelation: top === undefined ? null : hitRelationOf(top, overlay, covered),
        layers,
        targetFound: targetSelector !== null,
        targetSelector,
      };
    }),
    overlay: hitLayerOf(overlay, 'OVERLAY'),
    modal: modalOf(overlay, covered),
  });

  // EV-1（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.1）: 覆われる側のいちばん近い、縦にスクロールできる祖先（祖先の見つけ方は部品
  // `R.scrollAncestorsOf`）。なければ `undefined`（Evidence に項目を足さない）。
  const scrollContainerFieldOf = (element: Element): { coveredScrollContainer?: ScrollContainerEvidence } => {
    // REV-SD2 の M-1: 縦に動かせる祖先は、`overflow-y` が auto・scroll・overlay のものだけ（横だけ auto で縦が hidden の祖先は、利用者が縦に動かせない）。
    const container = R.scrollAncestorsOf(element).find((node) => ['auto', 'scroll', 'overlay'].includes(window.getComputedStyle(node).overflowY)
      && scrollHeightOf(node) > clientHeightOf(node));
    if (container === undefined) {
      return {};
    }
    return {
      coveredScrollContainer: {
        selector: selectorFor(container).selector,
        rect: rectFor(container),
        scrollTop: standardGetter<number>(Element.prototype, 'scrollTop')(container),
        scrollRangeY: Math.max(0, scrollHeightOf(container) - clientHeightOf(container)),
      },
    };
  };
  // EV-1: どちらも固定要素でない組の、行ごとの矩形（`getClientRects`）の重なりと、ビューポートの中の交わりの中心の点で、両方が hit-test に出るか。
  const lineOverlapOf = (first: Element, second: Element): LineOverlapEvidence => {
    let area = 0;
    let pointCount = 0;
    let bothHitPointCount = 0;
    const isOrInside = (owner: Element, element: Element): boolean => element === owner || containsOf(owner, element);
    for (const firstLine of clientRectsOf(first)) {
      for (const secondLine of clientRectsOf(second)) {
        const left = Math.max(firstLine.left, secondLine.left);
        const right = Math.min(firstLine.right, secondLine.right);
        const top = Math.max(firstLine.top, secondLine.top);
        const bottom = Math.min(firstLine.bottom, secondLine.bottom);
        if (right <= left || bottom <= top) {
          continue;
        }
        area += (right - left) * (bottom - top);
        const x = (left + right) / 2;
        const y = (top + bottom) / 2;
        if (x < 0 || y < 0 || x >= actualViewport.width || y >= actualViewport.height) {
          continue;
        }
        pointCount += 1;
        const stack = elementsFromPointOf(x, y);
        if (stack.some((element) => isOrInside(first, element)) && stack.some((element) => isOrInside(second, element))) {
          bothHitPointCount += 1;
        }
      }
    }
    return { area, pointCount, bothHitPointCount };
  };
  return { hitTestOf, scrollContainerFieldOf, lineOverlapOf };
}

/** ページの中の、重なりの hit-test の読み方（`layoutHitTestReader` が作る）。 */
export type LayoutHitTest = ReturnType<typeof layoutHitTestReader>;
