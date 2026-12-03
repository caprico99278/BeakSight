/**
 * DEF-375（設計書 `doc/design/2026-12-01-beaksight-def-375-opened-state-image-position-design.md` 2 章の 2）: 押下で変わった部分（開いた状態の画像に必ず写す対象）を
 * 読む部品の 1 か所。
 * - 押す直前（`readShownElements`）と、開いた状態を渡す直前（`changedTargetsSince`）に 1 回ずつ、同じ文書の「見えている要素」と、その要素の直の文・画像の出どころを
 *   読み、同じ要素どうしで比べる。新しく見えた要素と、文か画像が変わった要素のうち、いちばん外側だけを対象にする（押した要素は必ず足す）。REV-375 の I-1: その中の
 *   変わった要素のうち、スクロールの箱（中身を箱の中を動かして撮る。`revealAndCapture`）と、変わっていないスクロールの箱の中のものも対象にする。
 * - 見えている: 表示されていて大きさがあり、内容を切り取る祖先（`overflow` が hidden・clip。高さで畳む開閉など）と文書の左・上・（横に動かせない文書の）右の外に
 *   ないもの。動かせば見える所（スクロールの中、画面の下）は見えているとする。I-2: 固定の要素は、文書を動かしても見えないので、画面の外を見えていないとする。
 *   M-3: 縦も横も 1px までのもの（読み上げ用の領域）は、見えていないとする。M-1: 直の文は、空白だけの文字の数では変わらない。
 * - 読むだけ（ページに印を残さない。文と出どころはページの中の値のまま比べ、外へ出さない）。要求と読み込みを足さない。open な影の木の中は、host を対象にする。
 *   iframe の中・closed の影の木の中・色だけの変化・欄の値とチェック・擬似要素の文・背景の画像・`clip-path` は拾わない。
 * - 例外は投げない。変わった部分を読めなければ、押した要素だけを対象にする（`PRESSED_ONLY`）。それも読めなければ `null`（呼ぶ側は、押した位置の画像だけにする）。
 */
import { composeInPage, type StandardReaders } from '../browser/in-page-readers.js';
import { isRecord } from '../core/guards.js';
import { MAX_SELECTOR_DEPTH } from '../core/limits.js';

/** ページの中の値への参照（Playwright の `JSHandle` がそのまま当てはまる形）。 */
export interface PageValueHandle {
  dispose(): Promise<void>;
}

/** ページの中で読む口（Playwright の page がそのまま当てはまる形。Playwright の import は adapter の所だけなので、ここでは形だけを書く）。 */
export interface OpenedChangePage {
  evaluate<R, Arg>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>;
  evaluateHandle<R, Arg>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<PageValueHandle>;
}

/** 押した要素と、変わった部分。 */
export interface OpenedChanges {
  /** 対象の selector（押した要素が先頭。文書の順。重なりなし）。 */
  readonly selectors: readonly string[];
  /** 変わった部分を読めたか（偽は、押した要素だけ）。 */
  readonly complete: boolean;
  /** 押した要素の selector（`selectors` の先頭。文書になければない）。 */
  readonly pressed?: string | undefined;
}

/** 押す直前に覚えた物（ページの中の値）。`shown` は、読めなければ `null`。 */
interface ShownBefore {
  readonly pressed: Element;
  readonly shown: ReadonlyMap<Element, string> | null;
}

interface ShownArgument {
  /** 押す直前に覚えた物。押す直前の読み取りでは `null`。 */
  readonly before: ShownBefore | null;
  /** 押す直前の読み取りの、押す要素。 */
  readonly pressed: Element | null;
  readonly maxSelectorDepth: number;
}

/** ページの中で、見えている要素と、その直の文・画像の出どころを読む。`before` を渡すと、変わった部分の selector を返す。 */
function shownReader(R: StandardReaders, { before, pressed, maxSelectorDepth }: ShownArgument): ShownBefore | OpenedChanges | null {
  interface Box { left: number; top: number; right: number; bottom: number }
  const root = R.documentProperty<Element>('documentElement');
  const body = R.documentProperty<Element | null>('body');
  const childrenOf = R.standardGetter<HTMLCollection>(Element.prototype, 'children');
  const childNodesOf = R.standardGetter<NodeList>(Node.prototype, 'childNodes');
  const parentOf = R.standardGetter<Element | null>(Node.prototype, 'parentElement');
  const shadows = new Map(R.openRoots().flatMap((openRoot): (readonly [Element, ShadowRoot])[] => (openRoot instanceof ShadowRoot ? [[openRoot.host, openRoot]] : [])));
  const localNameOf = R.standardGetter<string>(Element.prototype, 'localName');
  const clips = (overflow: string): boolean => overflow === 'hidden' || overflow === 'clip';
  /** 固定（fixed）の子の包含ブロックになるか（なるなら、その子は画面でなく、この要素と一緒に動く）。 */
  const holdsFixed = (style: CSSStyleDeclaration): boolean =>
    [style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter].some((value) => value !== 'none' && value !== '')
    || /paint|layout|strict|content/u.test(style.contain) || /transform|translate|rotate|scale|perspective|filter/u.test(style.willChange);
  const shown = new Map<Element, string>();
  /** `flow` は普通の子を、`positioned` は位置を指定した（absolute）子を、`fixed` は固定の子を切り取る範囲（viewport の座標）。 */
  const visit = (element: Element, flow: Box, positioned: Box, fixed: Box): void => {
    const style = window.getComputedStyle(element);
    if (style.display === 'none') return;
    const rect = Element.prototype.getBoundingClientRect.call(element);
    const range = style.position === 'fixed' ? fixed : style.position === 'absolute' ? positioned : flow;
    const width = Math.min(rect.right, range.right) - Math.max(rect.left, range.left);
    const height = Math.min(rect.bottom, range.bottom) - Math.max(rect.top, range.top);
    const reachable = width >= 1 && height >= 1;
    if (reachable && (width > 1 || height > 1) && R.isVisible(element)) {
      const own: string[] = [];
      for (const node of childNodesOf(element)) {
        const text = node instanceof Text ? (node.nodeValue ?? '').trim() : '';
        if (text !== '') own.push(text);
      }
      if (element instanceof HTMLImageElement) own.push(R.standardGetter<string>(HTMLImageElement.prototype, 'currentSrc')(element));
      shown.set(element, own.join('\n'));
    }
    let inner = range;
    if (element !== root && element !== body && style.display !== 'inline' && style.display !== 'contents') {
      // 切り取る向きだけを狭める。スクロールできる向きは、箱が見える所にあれば、箱の中を動かして中身の全部が見える（畳まれた・届かない箱は、切り取るのと同じ）。
      const across = style.overflowX === 'visible' ? 'KEEP' : clips(style.overflowX) || !reachable ? 'CUT' : 'ALL';
      const down = style.overflowY === 'visible' ? 'KEEP' : clips(style.overflowY) || !reachable ? 'CUT' : 'ALL';
      const narrowed = (way: typeof across, start: number, end: number, from: number, to: number): readonly [number, number] =>
        (way === 'KEEP' ? [start, end] : way === 'ALL' ? [-Infinity, Infinity] : [Math.max(start, from), Math.min(end, to)]);
      const [left, right] = narrowed(across, range.left, range.right, rect.left, rect.right);
      const [top, bottom] = narrowed(down, range.top, range.bottom, rect.top, rect.bottom);
      inner = { left, right, top, bottom };
    }
    const holds = holdsFixed(style);
    const innerFixed = holds ? inner : fixed;
    const outer = holds || style.position !== 'static' ? inner : positioned;
    for (const child of childrenOf(element)) visit(child, inner, outer, innerFixed);
    const shadow = shadows.get(element);
    for (const node of shadow === undefined ? [] : childNodesOf(shadow)) {
      if (node instanceof Element) visit(node, inner, outer, innerFixed);
    }
  };
  let complete = before === null || before.shown !== null;
  if (complete) {
    try {
      // 横に動かせない文書（根か body の横が hidden・clip）では、画面の右の外へ置いた物（開く前の引き出しなど）は見えない。
      const fixedWidth = [root, body].some((element) => element !== null && clips(window.getComputedStyle(element).overflowX));
      const reach: Box = { left: -window.scrollX, top: -window.scrollY, right: fixedWidth ? window.innerWidth : Infinity, bottom: Infinity };
      visit(root, reach, reach, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
    } catch {
      // たどれない文書（深すぎるなど）では、押した要素だけにする。
      complete = false;
    }
  }
  if (before === null) return pressed === null ? null : { pressed, shown: complete ? shown : null };

  /** 影の木の中の要素は、文書の中の host。 */
  const inDocument = (element: Element): Element => {
    let current = element;
    for (let owner = Node.prototype.getRootNode.call(current); owner instanceof ShadowRoot; owner = Node.prototype.getRootNode.call(current)) current = owner.host;
    return current;
  };
  const changed = new Set<Element>();
  for (const [element, own] of complete ? shown : []) {
    if (before.shown?.get(element) !== own) changed.add(inDocument(element));
  }
  const scrollBoxes = new Map<Element, boolean>();
  const isScrollBox = (element: Element): boolean => {
    const known = scrollBoxes.get(element);
    if (known !== undefined) return known;
    const box = element !== root && element !== body && R.isScrollableBox(element);
    scrollBoxes.set(element, box);
    return box;
  };
  const targets = [...changed].filter((element) => {
    if (isScrollBox(element)) return true;
    for (let ancestor = parentOf(element); ancestor !== null; ancestor = parentOf(ancestor)) {
      if (changed.has(ancestor)) return false;
      if (isScrollBox(ancestor)) return true;
    }
    return true;
  });
  const connected = R.standardGetter<boolean>(Node.prototype, 'isConnected')(before.pressed) ? [inDocument(before.pressed)] : [];
  /** 引き直せる selector（短い形で引き直せなければ、文書の根からの道。どちらでもなければ `null`）。 */
  const selectorOf = (element: Element): string | null => {
    const path: string[] = [];
    for (let node: Element | null = element; node !== null && node !== root; node = parentOf(node)) {
      const parent = parentOf(node);
      const name = localNameOf(node);
      let index = 0;
      for (const sibling of parent === null ? [] : childrenOf(parent)) {
        if (localNameOf(sibling) === name) index += 1;
        if (sibling === node) break;
      }
      path.unshift(`${CSS.escape(name)}:nth-of-type(${String(index)})`);
    }
    for (const selector of [R.selectorOf(element, maxSelectorDepth), [':root', ...path].join(' > ')]) {
      try {
        if (selector !== '' && Document.prototype.querySelector.call(document, selector) === element) return selector;
      } catch {
        // 引けない形は使わない。
      }
    }
    return null;
  };
  const pressedSelector = connected.map(selectorOf)[0] ?? null;
  return {
    selectors: [...new Set([pressedSelector, ...targets.map(selectorOf)].filter((selector): selector is string => selector !== null))],
    complete,
    ...(pressedSelector === null ? {} : { pressed: pressedSelector }),
  };
}
const shownInPage = composeInPage(shownReader);

/** 押す直前の、押す要素 `pressed` と、見えている要素を覚える（ページの中の値への参照。使い終えたら `dispose` する。読めなければ `null`）。 */
export async function readShownElements(page: OpenedChangePage, pressed: PageValueHandle): Promise<PageValueHandle | null> {
  try {
    return await page.evaluateHandle<unknown, unknown>(shownInPage as (arg: unknown) => unknown, { before: null, pressed, maxSelectorDepth: MAX_SELECTOR_DEPTH });
  } catch {
    return null;
  }
}

/**
 * 押した後に、押した要素と、`before` から変わった部分（いちばん外側と、中のスクロールの箱）の selector を読む。`before` の文書が替わった・読めないときは `null`。
 */
export async function changedTargetsSince(page: OpenedChangePage, before: PageValueHandle): Promise<OpenedChanges | null> {
  try {
    const read: unknown = await page.evaluate<unknown, unknown>(shownInPage as (arg: unknown) => unknown, { before, pressed: null, maxSelectorDepth: MAX_SELECTOR_DEPTH });
    if (!isRecord(read) || typeof read['complete'] !== 'boolean' || !Array.isArray(read['selectors'])) {
      return null;
    }
    const selectors: readonly unknown[] = read['selectors'];
    const pressed = read['pressed'];
    return selectors.every((selector): selector is string => typeof selector === 'string')
      ? Object.freeze({ selectors: Object.freeze([...selectors]), complete: read['complete'], ...(typeof pressed === 'string' ? { pressed } : {}) })
      : null;
  } catch {
    return null;
  }
}
