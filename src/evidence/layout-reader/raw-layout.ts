// レイアウトの読み取り（`src/evidence/layout-collector.ts` の `collectLayoutReader`）が、ページの中で作り、Node の側へ返す事実の型（A-07 で分けた）。
// Node の側は、`layout-collector.ts` の検証（`freeze*`）でこの形を記録の形にする。

import type { OwnSurfaceFacts } from '../../core/own-surface.js';
import type {
  ClippedTextEvidence,
  FixedHeadingOverlapEvidence,
  KeyActionElementEvidence,
  LayoutElementEvidence,
  LayoutElementKind,
  LineOverlapEvidence,
  OutsideViewportEvidence,
  OverlapHitLayerEvidence,
  OverlapHitPointEvidence,
  OverlapHitTestEvidence,
  OverlapPlacementEvidence,
  RectangleEvidence,
  ScrollContainerEvidence,
  VisibilityEvidence,
} from '../../core/evidence-types.js';

export type RawLayoutElementEvidence = Omit<LayoutElementEvidence, 'area'>;

/** AUD-3b: ブラウザが返す hit-test の点の要素の事実（描く面があるかは、Node の側で `paintsOwnSurfaceOf` が決める）。 */
export interface RawOverlapHitLayer extends Omit<OverlapHitLayerEvidence, 'paintsOwnSurface'> {
  readonly surface: Omit<OwnSurfaceFacts, 'replacedContent'>;
  /** 要素そのものが中身を描く種類（画像・埋め込み・入力の欄など）か。 */
  readonly replaced: boolean;
}

export interface RawOverlapHitPoint extends Omit<OverlapHitPointEvidence, 'layers'> {
  readonly layers: readonly RawOverlapHitLayer[];
}

/** AUD-3b: ブラウザが返す hit-test の事実。 */
export interface RawOverlapHitTest extends Omit<OverlapHitTestEvidence, 'points' | 'overlay'> {
  readonly points: readonly RawOverlapHitPoint[];
  readonly overlay: RawOverlapHitLayer;
}

export interface RawElementOverlapEvidence {
  readonly first: RawLayoutElementEvidence;
  readonly second: RawLayoutElementEvidence;
  readonly intersection: RectangleEvidence & { readonly area: number };
  readonly truncated: boolean;
  readonly hitTest?: RawOverlapHitTest;
  readonly coveredScrollContainer?: ScrollContainerEvidence;
  readonly lineOverlap?: LineOverlapEvidence;
  readonly placement?: OverlapPlacementEvidence;
}

export type RawFixedHeadingOverlapEvidence = Omit<FixedHeadingOverlapEvidence, 'hitTest'> & { readonly hitTest?: RawOverlapHitTest };

export interface RawFixedElementEvidence extends RawLayoutElementEvidence {
  readonly truncated: boolean;
  /** DEF-204: 描く面の判定に読む事実（判定は `src/core/own-surface.ts` の `paintsOwnSurfaceOf`）。 */
  readonly surface: OwnSurfaceFacts;
  readonly pointerEvents: string;
  readonly hitTest?: RawOverlapHitTest;
}

/**
 * BS-2: ブラウザが返す押せる要素の事実（行き先は絶対の URL のまま。Node の側で scheme とホストだけにし、主要な行動の候補だけを残し、文字の電話番号と
 * メールアドレスを伏せる）。
 */
export type RawKeyActionElement = Omit<KeyActionElementEvidence, 'hrefScheme' | 'hrefHost'> & { readonly href: string | null };

/** AUD-4a: ブラウザが返す見切れの候補（区分と行数の省略の数は Node の側で導く）。 */
export type RawClippedTextEvidence = Omit<ClippedTextEvidence, 'lineClampCount' | 'intendedClipping'>;

/** ページの中の走査で見た、重なりと固定の物の候補の要素（ページの中だけで使う）。 */
export interface ObservedElement {
  readonly element: Element;
  readonly order: number;
  readonly rect: RectangleEvidence;
  readonly style: CSSStyleDeclaration;
  readonly visibility: VisibilityEvidence;
  readonly kind: LayoutElementKind;
  readonly fixed: boolean;
  readonly fixedOrStickyAncestor: boolean;
}

/** この回に返すはみ出しの候補と、その要素（一覧の中の祖先の番号を、最後に求めるため。ページの中だけで使う）。 */
export interface OutsideCandidate {
  readonly element: Element;
  readonly evidence: Omit<OutsideViewportEvidence, 'nearestListedAncestorIndex'>;
}
