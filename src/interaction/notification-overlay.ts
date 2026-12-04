// 通知の枠の見分け方（設計書 `doc/design/2026-11-06-beaksight-notification-overlay-design.md` 3.1。NO-1）。
// - ページの中では、通知の枠の候補（3.1 の 1）と、その中の押せる要素と、描く面の事実を読むだけにする（`readNotificationFramesInPage`。isolated world で
//   動かす。ページに何も書かない）。見分け（3.1 の 2〜4、入れ子のいちばん内側）は、Node の側の純粋な関数（`classifyNotificationFrames`）が決める。
// - 閉じるボタンの語は、発見の分類の語の閉じた一覧（`src/discovery/classification-words.ts` の `NOTIFICATION_CLOSE_WORDS`・`NOTIFICATION_CLOSE_SYMBOLS`）
//   だけを使う。サイトの文言は持たない。
// - 枠の識別の digest（`notificationFrameDigestOf`）は、枠と祖先の目印の形と、閉じるボタンの名前から作り、画面の path と値は入れない。
// - この段では枠を閉じない（見分けて返すだけ。閉じるのは NO-2）。
// - 置き場所: 見分けた結果は、見るだけの点検と操作さがしの両方で、閉じるボタンを押す前の読み取りに使う（押す部品と同じ層）。ページを読む部品は、
//   操作さがしの押す部品（`src/interaction/submission-probe.ts`）と同じく、isolated world の読み取りの部品（`src/discovery/isolated-read.ts`）だけで読む。
import type { Page } from 'playwright';
import {
  composeInPage, DISCOVERY_CANDIDATE_ELEMENT_CRITERIA, FRONT_WINDOW_MIN_VIEWPORT_RATIO, type PressableButtonFacts, type PressableButtonFactsCriteria, type StandardReaders,
} from '../browser/in-page-readers.js';
import { deadlineWithinTimeoutAtMs } from '../core/deadline.js';
import { DISCOVERY_SETTLE_POLICY, waitForDiscoverySettled, type DiscoverySettlePolicy, type QuietSource } from '../discovery/settle.js';
import { SYSTEM_CLOCK, type Clock } from '../core/clock.js';
import { isRecord } from '../core/guards.js';
import { PRODUCTION_OBSERVATION_WINDOWS, observationWindowsOrProduction, type ObservationWindows } from '../core/observation-windows.js';
import type {
  NotificationFrameEvidence,
  NotificationFrameHiddenAt,
  NotificationFrameHiddenReason,
  NotificationFrameStatus,
  NotificationOverlayEvidence,
} from '../core/evidence-types.js';
import { elementPathSelectorOf } from '../browser/element-path-engine.js';
import { createSha256Fingerprint } from '../core/ids.js';
import { paintsOwnSurfaceOf, type OwnSurfaceFacts } from '../core/own-surface.js';
import { foldNfkcCase } from '../core/text.js';
import { VISIBILITY_CHECK_OPTIONS } from '../core/visibility.js';
import { fieldNameWordsOf, isAsciiWord } from '../discovery/classify.js';
import {
  destructiveActionFactsFrom,
  destructiveActionFactsOfNames,
  isDestructiveAction,
  isFrameClosingCancel,
  type DestructiveActionFacts,
} from '../discovery/destructive-action.js';
import {
  NOTIFICATION_CLOSE_DESTRUCTIVE_OBJECT_WORDS,
  NOTIFICATION_CLOSE_HONORIFIC_PREFIXES,
  NOTIFICATION_CLOSE_OBJECT_PARTICLES,
  NOTIFICATION_CLOSE_OBJECT_WORDS,
  NOTIFICATION_CLOSE_SYMBOLS,
  NOTIFICATION_CLOSE_WORDS,
} from '../discovery/classification-words.js';
import { beginNotificationPress, notificationPressNavigationsOf, pointsToExternalScheme } from '../safety/passive-request-guard.js';
import type { NotificationPressMode } from '../safety/request-policy.js';
import { isPageInAuditScope } from '../orchestration/audit-scope-watch.js';
import type { InteractionCandidate } from '../safety/interaction-policy.js';
import { INTERACTION_CANDIDATE_READ_TIMEOUT_MS, INTERACTION_CANDIDATE_SELECTOR, readInteractionCandidateRows } from './discover-candidates.js';
import { candidatePlacesOf, openedRegionShapesOf, openWindowShapeOf, type CandidateRegions, type OpenedRegionFacts, type OpenWindowFacts } from './trail-replay.js';
import {
  readElementInIsolatedWorld,
  readElementsInIsolatedWorld,
  readInIsolatedWorld,
  withSignaledElements,
  type InPageElementsResult,
  type IsolatedElementReference,
} from '../discovery/isolated-read.js';

/** 通知の枠の見分けの閾値と、読み取りの上限（設計書 3.1）。 */
export const NOTIFICATION_OVERLAY_LIMITS = Object.freeze({
  /**
   * 3.1 の 4: 描く面がビューポートに占める面積の割合の閾値（この値を含む）。超える枠は全面のモーダル（`TOO_LARGE`）と見分ける。NO-2 fix round 1（設計書 3.1 の 4 の
   * 改訂）: 全面のモーダルも閉じるボタンを押す。閾値は、閉じるボタンのない枠を閉じられない枠に数えるかの判断だけに使う。
   */
  maxViewportAreaRatio: 0.6,
  /** 1 ページで読む枠の候補の最大数（文書の順。超えた分は読まず、その事実を返す）。 */
  maxCandidates: 30,
  /** 枠の候補 1 つあたり、読む押せる要素の最大数（文書の順）。 */
  maxButtonsPerCandidate: 10,
  /** 走査する要素の最大数（超えたら走査を止め、その事実を返す）。 */
  maxScannedElements: 50_000,
  // DEF-260（LZ-3b）: 押せる要素の名前と枠の名前は、ページの中で切らずに全部を読む（前は `maxNameLength` 64 で切り、64 文字目より後ろの削除の語を
  // 見逃しえた）。digest に入れる名前だけを `NOTIFICATION_FRAME_DIGEST_NAME_LENGTH` で切る。
  /** 押せる要素から枠の候補までの、描く面を調べる祖先の最大数（枠の候補を含む）。 */
  maxSurfaceChainDepth: 16,
  /** 自分の文字があるかを調べる、子のノードの最大数（超えたら、文字があるものとして扱う）。 */
  maxOwnTextNodeScan: 256,
});

/** 枠の識別の digest の形の名前。 */
export const NOTIFICATION_FRAME_DIGEST_FORMAT = 'beaksight-notification-frame-identity/1';

/**
 * DEF-260: 枠の識別の digest に入れる、閉じるボタンの名前の長さ（UTF-16 のコード単位）。前にページの中で名前を切っていた長さ（64）と同じにして、
 * digest を変えない。判定（閉じる語・削除の語）には、切らない全部の名前を使う。
 */
export const NOTIFICATION_FRAME_DIGEST_NAME_LENGTH = 64;

/** 3.1 の 1: 固定の位置の値。 */
const FRAME_POSITIONS = Object.freeze(['fixed', 'sticky'] as const);
/** 3.1 の 1: 位置によらず枠の候補にする要素の selector（表示中のダイアログと popover）。 */
const FRAME_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const FRAME_POPOVER_SELECTOR = ':popover-open';
/** DEF-379: 見えていれば窓とする要素（ダイアログと popover）。 */
const OPEN_WINDOW_SELECTOR = `${FRAME_DIALOG_SELECTOR}, ${FRAME_POPOVER_SELECTOR}`;
/** DEF-379: 候補を囲む区画とする要素（設計書 4 章。窓と、区分の要素・role）。 */
const OPENED_REGION_SELECTOR = [
  OPEN_WINDOW_SELECTOR, 'form', 'fieldset', 'section', 'article', 'li',
  ...['region', 'group', 'radiogroup', 'tabpanel'].map((role) => `[role~="${role}" i]`),
].join(', ');
/**
 * 3.1 の 2: 枠の候補にしない、ヘッダ・ナビ・フッタの landmark（要素の名前と role）。NO-2（ARIA の決まり。HTML-AAM）: 明示の `role` がある要素は、その
 * `role` だけで決める。`header`・`footer` は、区分の要素（`SECTIONING_SCOPE_SELECTOR`）の中にないときだけ landmark（`banner`・`contentinfo`）にする
 * （`section` の中の `header` は、ヘッダの landmark ではない）。`nav` は、いつも landmark。
 */
const EXCLUDED_LANDMARK_NAMES = Object.freeze(['header', 'nav', 'footer'] as const);
const EXCLUDED_LANDMARK_ROLES = Object.freeze(['banner', 'navigation', 'contentinfo'] as const);
/** 区分の中では landmark にならない要素の名前（ARIA の決まり）。 */
export const SCOPED_LANDMARK_NAMES = Object.freeze(['header', 'footer'] as const);
/** `header`・`footer` を landmark にしない、区分の要素と role（ARIA の決まり）。 */
export const SECTIONING_SCOPE_SELECTOR = [
  'article', 'aside', 'main', 'nav', 'section',
  '[role="article"]', '[role="complementary"]', '[role="main"]', '[role="navigation"]', '[role="region"]',
].join(', ');
/** NO-2: 見えていても、利用者から隠された要素（自分か祖先）。枠の候補にしない。 */
const CONCEALED_SELECTOR = '[inert], [aria-hidden="true"]';
/** 識別に使う、祖先の目印（要素の名前と role）。操作さがしの共通の枠の目印（`submission-probe.ts` の `LAYOUT_LANDMARK_INPUT`）と同じ形（`name[role]`）で読む。 */
const IDENTITY_LANDMARK_NAMES = Object.freeze(['nav', 'aside', 'header', 'footer', 'main', 'dialog', 'form'] as const);
const IDENTITY_LANDMARK_ROLES = Object.freeze(['navigation', 'banner', 'complementary', 'contentinfo', 'main', 'dialog', 'alertdialog'] as const);
/** 3.1 の 3: 押せる要素。 */
const PRESSABLE_SELECTOR = 'button, [role="button"], a';
/** fix round 3（設計書 3.2.2 の 6）: ネットワークへ送らない form の method（`<form method="dialog">`）。 */
const DIALOG_FORM_METHOD = 'dialog';
/**
 * FRET（2026-11-25）: 閉じるボタンの判定（`isCloseButton`）に渡す事実の読み方の基準と、押せる要素の selector（窓を開くボタンの確かめの、窓の中の閉じるボタンの
 * 選び方と共有する）。NO-2 の form の送信ボタン（閉じるボタンにしない）は、FRET の fix round 3（2026-11-26）から、属性の selector でなく IDL の `type` と `form`
 * で見分ける（`DISCOVERY_CANDIDATE_ELEMENT_CRITERIA` の基準。`<button type="x">` も送信ボタン）。
 */
export const CLOSE_BUTTON_FACTS_CRITERIA: PressableButtonFactsCriteria = Object.freeze({
  candidateCriteria: DISCOVERY_CANDIDATE_ELEMENT_CRITERIA, dialogFormMethod: DIALOG_FORM_METHOD,
});
export const CLOSE_BUTTON_PRESSABLE_SELECTOR = PRESSABLE_SELECTOR;
/** fix round 2: 枠の中の最初の見出し（枠そのものの名前の 1 つ）。 */
const FRAME_HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
/** DEF-204 と同じ扱い: 要素そのものが中身を描く種類の selector（画像・埋め込み・入力の欄）。 */
const REPLACED_CONTENT_SELECTOR = 'img, svg, [role="img"], iframe, video, embed, object, canvas, input, select, textarea';

// ---------------------------------------------------------------------------------------------------------------
// ページの中の読み取り
// ---------------------------------------------------------------------------------------------------------------

/** ページの中の読み取りの入力（ページの中では import できないので、すべて入力で渡す）。 */
interface NotificationFrameReadInput {
  readonly limits: typeof NOTIFICATION_OVERLAY_LIMITS;
  readonly positions: readonly string[];
  readonly dialogSelector: string;
  readonly popoverSelector: string;
  readonly excludedNames: readonly string[];
  readonly excludedRoles: readonly string[];
  readonly scopedNames: readonly string[];
  readonly sectioningScopeSelector: string;
  readonly concealedSelector: string;
  readonly identityNames: readonly string[];
  readonly identityRoles: readonly string[];
  readonly pressableSelector: string;
  readonly candidateCriteria: PressableButtonFactsCriteria['candidateCriteria'];
  readonly replacedContentSelector: string;
  readonly headingSelector: string;
  readonly dialogFormMethod: string;
  readonly visibilityOptions: typeof VISIBILITY_CHECK_OPTIONS;
  /** RVP-3: 前面の窓（`R.frontWindows`）とみなす面積の割合の下限（値は部品の側の 1 か所）。 */
  readonly frontWindowRatio: number;
}

const NOTIFICATION_FRAME_READ_INPUT: NotificationFrameReadInput = Object.freeze({
  limits: NOTIFICATION_OVERLAY_LIMITS,
  positions: FRAME_POSITIONS,
  dialogSelector: FRAME_DIALOG_SELECTOR,
  popoverSelector: FRAME_POPOVER_SELECTOR,
  excludedNames: EXCLUDED_LANDMARK_NAMES,
  excludedRoles: EXCLUDED_LANDMARK_ROLES,
  scopedNames: SCOPED_LANDMARK_NAMES,
  sectioningScopeSelector: SECTIONING_SCOPE_SELECTOR,
  concealedSelector: CONCEALED_SELECTOR,
  identityNames: IDENTITY_LANDMARK_NAMES,
  identityRoles: IDENTITY_LANDMARK_ROLES,
  pressableSelector: PRESSABLE_SELECTOR,
  candidateCriteria: DISCOVERY_CANDIDATE_ELEMENT_CRITERIA,
  headingSelector: FRAME_HEADING_SELECTOR,
  dialogFormMethod: DIALOG_FORM_METHOD,
  replacedContentSelector: REPLACED_CONTENT_SELECTOR,
  visibilityOptions: VISIBILITY_CHECK_OPTIONS,
  frontWindowRatio: FRONT_WINDOW_MIN_VIEWPORT_RATIO,
});

/** ビューポートの座標の矩形（読んだ値）。 */
export interface NotificationRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** 描く面を調べた要素（枠の候補と、その中の押せる要素の祖先）。 */
export interface NotificationSurfaceRead {
  readonly rect: NotificationRect;
  readonly surface: OwnSurfaceFacts;
}

/** 読んだ枠の候補（3.1 の 1 に当たる、見えている要素）。 */
export interface NotificationCandidateRead {
  /** 要素の名前と role の形（`name[role]`）。 */
  readonly shape: string;
  /** `position` の計算値。 */
  readonly position: string;
  /** `role="dialog"`・`role="alertdialog"`・`aria-modal="true"`・`<dialog open>` か。 */
  readonly dialog: boolean;
  /** 表示中の popover か。 */
  readonly popover: boolean;
  /** 自分か祖先が、ヘッダ・ナビ・フッタの landmark か（3.1 の 2）。 */
  readonly inExcludedLandmark: boolean;
  /** 祖先の目印（内から外の順。`name[role]`）。 */
  readonly landmarks: readonly string[];
  /** いちばん近い祖先の枠の候補の番号（ないときは -1）。 */
  readonly parent: number;
  /** 自分の描く面（`surfaces` の番号）。 */
  readonly surface: number;
  /** 参照を返す要素の番号（読み取りの要素の並びの中の位置）。 */
  readonly element: number;
  /**
   * fix round 2（設計書 3.2.1 の 5）: 枠そのものの名前（`aria-label`・`aria-labelledby` の要素の文字・枠の中の最初の見出しの文字。空白をまとめ、長さでは切らない。DEF-260）。
   * この項目より前の読み取りの値にはない（ないときは名前なし）。
   */
  readonly names?: readonly string[];
  /**
   * AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.1）: 見えているモーダルの小窓（判定の 1 か所 `R.openModalDialogs`）か、その中の要素か、
   * その暗転の要素か。この項目より前の読み取りの値にはない（ないときはモーダルでない）。
   */
  readonly modal?: boolean;
  /** RVP-3: 前面の窓（判定の 1 か所 `R.frontWindows`）そのものか。この項目より前の読み取りの値にはない（ないときは前面の窓でない）。 */
  readonly frontWindow?: boolean;
}

/** 読んだ押せる要素（いちばん近い祖先の枠の候補に属する）。 */
export interface NotificationButtonRead {
  /** 属する枠の候補の番号。 */
  readonly candidate: number;
  /** 見える文字・`aria-label`・`title`（空白をまとめ、長さでは切らない。DEF-260。ないときは空）。 */
  readonly text: string;
  readonly ariaLabel: string;
  readonly title: string;
  /** AUD-2（5.1）: 中の画像の `alt`（空白でつなぎ、空白をまとめる。ないときは空）。この項目より前の読み取りの値にはない。 */
  readonly imageAlt?: string;
  /** 押せない（`:disabled` か `aria-disabled="true"`）か。 */
  readonly disabled: boolean;
  /**
   * NO-2: form の送信ボタン（押すと form を送る）か。閉じるボタンにしない（閉じる押下で form を送らない）。この項目より前の読み取りの値にはない（ないときは false）。
   */
  readonly formSubmitter?: boolean;
  /**
   * fix round 2（設計書 3.2.1 の 5）: リンク（`a`）の、移りうる先の事実。`href` は書かれたままの値（ないときは null）。`download` の属性があるか、`target` の値。
   * `formAction` は `formaction` の書かれたままの値（ないときは null）。この項目より前の読み取りの値にはない。
   */
  readonly link?: {
    readonly isAnchor: boolean;
    readonly href: string | null;
    readonly download: boolean;
    readonly target: string;
    readonly formAction: string | null;
  };
  /**
   * SD-1（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.2）: 操作の前の判定の事実（`R.destructiveActionFactsOf`）。この項目より前の読み取りの値には
   * ない（ないときは名前だけで判定する）。
   */
  readonly destructive?: DestructiveActionFacts;
  /** 枠の候補から、この要素の親までの、描く面を調べた要素（`surfaces` の番号。外から内の順。先頭は枠の候補）。 */
  readonly chain: readonly number[];
  /** 自分の矩形。 */
  readonly rect: NotificationRect;
  /** 参照を返す要素の番号。 */
  readonly element: number;
}

/** ページの中の読み取りの結果。 */
export interface NotificationFramesRead {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly candidates: readonly NotificationCandidateRead[];
  readonly buttons: readonly NotificationButtonRead[];
  readonly surfaces: readonly NotificationSurfaceRead[];
  /** 上限で止めたか（走査する要素、枠の候補、押せる要素のどれか）。 */
  readonly truncated: boolean;
  /** fix round 2: 画面の URL（リンクの先を解く基準。外部スキームの判定に使う）。この項目より前の読み取りの値にはない。 */
  readonly baseUrl?: string;
}

/**
 * ページの中で、通知の枠の候補と、その中の押せる要素と、描く面の事実を読む（標準の getter とメソッドで読み、ページに何も書かない）。
 * 要素の並びは、枠の候補（読んだ順）の後に、押せる要素（読んだ順）を置く。
 */
const readNotificationFramesInPage = composeInPage((R: StandardReaders, input: NotificationFrameReadInput): InPageElementsResult => {
  const { standardGetter } = R;
  const { limits } = input;
  const parentOf = standardGetter<Element | null>(Node.prototype, 'parentElement');
  const localNameOf = standardGetter<string>(Element.prototype, 'localName');
  const nodeListLengthOf = standardGetter<number>(NodeList.prototype, 'length');
  const innerTextOf = standardGetter<string>(HTMLElement.prototype, 'innerText');
  const clientWidthOf = standardGetter<number>(Element.prototype, 'clientWidth');
  const clientHeightOf = standardGetter<number>(Element.prototype, 'clientHeight');
  const documentElement = standardGetter<Element>(Document.prototype, 'documentElement')(document);
  const attributeOf = (element: Element, name: string): string => {
    const value: unknown = Element.prototype.getAttribute.call(element, name);
    return typeof value === 'string' ? value : '';
  };
  const matchesOf = (element: Element, selector: string): boolean => {
    try {
      return Element.prototype.matches.call(element, selector);
    } catch {
      return false;
    }
  };
  const roleOf = (element: Element): string => attributeOf(element, 'role').trim().toLowerCase();
  const rectOf = (element: Element): { left: number; top: number; width: number; height: number } => {
    const rect = Element.prototype.getBoundingClientRect.call(element);
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };
  const visible = (element: Element): boolean => {
    if (!Element.prototype.checkVisibility.call(element, input.visibilityOptions)) return false;
    const rect = rectOf(element);
    return rect.width > 0 && rect.height > 0;
  };
  // DEF-260: 空白をまとめるだけで、長さでは切らない（digest 用の切り方は Node の側の `notificationFrameDigestOf`）。
  const squeezed = (value: string): string => value.replace(/\s+/gu, ' ').trim();
  const surfaces: { rect: { left: number; top: number; width: number; height: number }; surface: OwnSurfaceFacts }[] = [];
  const surfaceIndexes = new Map<Element, number>();
  const surfaceOf = (element: Element): number => {
    const known = surfaceIndexes.get(element);
    if (known !== undefined) return known;
    const style = window.getComputedStyle(element);
    surfaces.push({
      rect: rectOf(element),
      // CC-129: 描く面の事実は部品（`R.ownSurfaceFactsOf`）で読む。置き換えの要素かは、この読み取りが selector で足す。
      surface: { ...R.ownSurfaceFactsOf(element, style, limits.maxOwnTextNodeScan), replacedContent: matchesOf(element, input.replacedContentSelector) },
    });
    surfaceIndexes.set(element, surfaces.length - 1);
    return surfaces.length - 1;
  };

  let truncated = false;
  const candidateElements: Element[] = [];
  const candidateIndexes = new Map<Element, number>();
  const candidates: {
    shape: string; position: string; dialog: boolean; popover: boolean; inExcludedLandmark: boolean; landmarks: string[];
    parent: number; surface: number; element: number; names: string[]; modal: boolean; frontWindow: boolean;
  }[] = [];
  // AUD-2: モーダルの小窓と暗転の要素（判定は部品の 1 か所）。小窓の中の要素も、モーダルの側にする。
  const modalDialogs = R.openModalDialogs();
  // RVP-3: 前面の窓（判定は部品の 1 か所）。
  const frontWindows = R.frontWindows(input.frontWindowRatio);
  const isModalSide = (element: Element): boolean => modalDialogs.some(({ dialog, backdrop }) =>
    element === backdrop || element === dialog || Node.prototype.contains.call(dialog, element));
  // fix round 2: 枠そのものの名前（`aria-label`・`aria-labelledby` の要素の文字・枠の中の最初の見出しの文字）。
  const namesOf = (element: Element): string[] => {
    const names: string[] = [];
    const label = squeezed(attributeOf(element, 'aria-label'));
    if (label !== '') names.push(label);
    for (const id of attributeOf(element, 'aria-labelledby').split(/\s+/u).filter((value) => value !== '').slice(0, 4)) {
      const labelled = Document.prototype.getElementById.call(document, id);
      const labelledText = labelled instanceof HTMLElement ? squeezed(innerTextOf(labelled)) : '';
      if (labelledText !== '') names.push(labelledText);
    }
    const heading = Element.prototype.querySelector.call(element, input.headingSelector);
    const headingText = heading instanceof HTMLElement ? squeezed(innerTextOf(heading)) : '';
    if (headingText !== '') names.push(headingText);
    return names;
  };
  const all = Document.prototype.querySelectorAll.call(document, '*');
  const total = nodeListLengthOf(all);
  if (total > limits.maxScannedElements) truncated = true;
  for (let index = 0; index < Math.min(total, limits.maxScannedElements); index += 1) {
    const element = NodeList.prototype.item.call(all, index) as Element | null;
    if (element === null) continue;
    const position = window.getComputedStyle(element).position;
    const dialog = matchesOf(element, input.dialogSelector);
    const popover = matchesOf(element, input.popoverSelector);
    if (!input.positions.includes(position) && !dialog && !popover) continue;
    if (!visible(element)) continue;
    // NO-2: 見えていても、利用者から隠された枠（自分か祖先が `inert`・`aria-hidden="true"`）は、候補にしない。
    if (Element.prototype.closest.call(element, input.concealedSelector) !== null) continue;
    if (candidates.length >= limits.maxCandidates) {
      truncated = true;
      break;
    }
    const name = localNameOf(element);
    const role = roleOf(element);
    // ヘッダ・ナビ・フッタの landmark か（ARIA の決まり。明示の role を先に見て、header・footer は区分の中では landmark にしない）。
    // CC-128: 判定は部品（`R.isLayoutLandmark`）。祖先のたどり方は、この読み取りが持つ。
    const isExcludedLandmark = (node: Element): boolean =>
      R.isLayoutLandmark(node, input.excludedNames, input.excludedRoles, input.scopedNames, input.sectioningScopeSelector);
    let inExcludedLandmark = isExcludedLandmark(element);
    const landmarks: string[] = [];
    let parent = -1;
    for (let node = parentOf(element); node !== null && node !== documentElement; node = parentOf(node)) {
      const nodeName = localNameOf(node);
      const nodeRole = roleOf(node);
      if (isExcludedLandmark(node)) inExcludedLandmark = true;
      if (input.identityNames.includes(nodeName) || input.identityRoles.includes(nodeRole)) landmarks.push(nodeName + '[' + nodeRole + ']');
      if (parent === -1) parent = candidateIndexes.get(node) ?? -1;
    }
    candidateIndexes.set(element, candidates.length);
    candidateElements.push(element);
    candidates.push({
      shape: name + '[' + role + ']', position, dialog, popover, inExcludedLandmark, landmarks, parent,
      surface: surfaceOf(element), element: candidateElements.length - 1, names: namesOf(element), modal: isModalSide(element),
      frontWindow: frontWindows.includes(element),
    });
  }

  const buttonElements: Element[] = [];
  const buttons: (PressableButtonFacts & {
    candidate: number; chain: number[]; rect: { left: number; top: number; width: number; height: number }; element: number;
  })[] = [];
  const perCandidate = new Map<number, number>();
  const pressables = Document.prototype.querySelectorAll.call(document, input.pressableSelector);
  const pressableCount = nodeListLengthOf(pressables);
  for (let index = 0; index < pressableCount && candidates.length > 0; index += 1) {
    const element = NodeList.prototype.item.call(pressables, index) as Element | null;
    if (element === null) continue;
    // いちばん近い祖先の枠の候補と、そこまでの祖先（外から内の順にする）。
    const ancestors: Element[] = [];
    let candidate = -1;
    for (let node = parentOf(element); node !== null && node !== documentElement; node = parentOf(node)) {
      const found = candidateIndexes.get(node);
      if (found !== undefined) {
        candidate = found;
        break;
      }
      ancestors.push(node);
    }
    if (candidate === -1 || !visible(element)) continue;
    const used = perCandidate.get(candidate) ?? 0;
    if (used >= limits.maxButtonsPerCandidate) {
      truncated = true;
      continue;
    }
    perCandidate.set(candidate, used + 1);
    const candidateSurface = candidates[candidate]?.surface ?? -1;
    const chain = [candidateSurface];
    const inner = ancestors.reverse().slice(0, Math.max(0, limits.maxSurfaceChainDepth - 1));
    for (const node of inner) chain.push(surfaceOf(node));
    buttonElements.push(element);
    // FRET（2026-11-25）: 閉じるボタンの判定に渡す事実の読み方は、部品（`R.pressableButtonFactsOf`）の 1 か所（窓を開くボタンの確かめと共有する）。
    // fix round 3・5・7 の、`<form method="dialog">` の中のボタンを送信ボタンにしない決まりも、部品の側にある。
    buttons.push({
      ...R.pressableButtonFactsOf(element, input), candidate, chain, rect: rectOf(element), element: candidateElements.length + buttonElements.length - 1,
    });
  }
  return {
    value: {
      viewport: { width: clientWidthOf(documentElement), height: clientHeightOf(documentElement) },
      candidates, buttons, surfaces, truncated, baseUrl: R.documentProperty<string>('URL'),
    },
    elements: [...candidateElements, ...buttonElements],
  };
});

// ---------------------------------------------------------------------------------------------------------------
// Node の側の見分け（純粋）
// ---------------------------------------------------------------------------------------------------------------

/** 名前の終わりの、文字と数字でない部分（句読点・記号・空白）。 */
const TRAILING_NON_WORD = /[^\p{L}\p{N}]+$/u;
/** 英語の語の区切り（文字・数字・ハイフンのほか）。ハイフンでつないだ語（`close-up`）は、1 つの複合の語として扱う。 */
const ASCII_SEGMENT_SEPARATOR = /[^\p{L}\p{N}-]+/u;

/**
 * 押せる要素の名前（1 つ）が、閉じる語か閉じる記号に当たるか（設計書 3.1 の 3）。
 * - 名前が、空白を除いて閉じる記号（`NOTIFICATION_CLOSE_SYMBOLS`）だけからなるとき。
 * - 英語の語は、語の境界で比べる（区切りで分けた語を、欄の名前の語の分け方 `fieldNameWordsOf` でさらに分けた語か、その語に `s` を付けた形と一致する）。
 *   NO-2: ハイフンでつないだ複合の語（`Close-up`・`close-knit`）の中の語は、当てない（閉じるの意味でないことが多い。`close-dialog` のような書き方も
 *   当たらなくなるのは、受け入れる）。
 * - 日本語の語は、名前の終わり（句読点・記号・空白を除いた終わり）にあるときだけ当てる（NO-2。日本語は語の境界がないので、「〈名詞〉を閉じる」に当て、
 *   「閉じる前に保存」「閉じたタブを開く」「〜を最小化」には当てない）。
 * 比べる前に、Unicode の正規化と大文字小文字の畳み込み（`foldNfkcCase`）をかける。
 */
export const isNotificationCloseName = (name: string, frameNames: readonly string[] = []): boolean => {
  const object = closeObjectOf(name);
  return object !== null && (object === '' || isCloseObject(object, frameNames));
};

/**
 * 名前が閉じる語の形（閉じる記号だけ、閉じる語だけ、「〈目的語〉を閉じる」、「Close 〈目的語〉」）なら、その目的語（目的語がなければ空の文字列）。閉じる語の形で
 * なければ null（fix round 3。目的語を見分けて、壊す操作の目的語の名前を閉じるボタンにしないためにも使う）。
 */
const closeObjectOf = (name: string): string | null => {
  const folded = foldNfkcCase(name).trim();
  if (folded.length === 0) return null;
  const compact = [...folded.replace(/\s+/gu, '')];
  if (compact.length > 0 && compact.every((character) => (NOTIFICATION_CLOSE_SYMBOLS as readonly string[]).includes(character))) {
    return '';
  }
  const ending = folded.replace(TRAILING_NON_WORD, '');
  // 日本語の閉じる語: 名前が閉じる語だけか、「〈目的語〉を閉じる」（fix round 2。設計書 3.2.1 の 5）。
  for (const word of NOTIFICATION_CLOSE_WORDS.filter((candidate) => !isAsciiWord(candidate))) {
    if (ending === word) return '';
    if (ending.endsWith(word)) return withoutObjectParticle(ending.slice(0, -word.length));
  }
  // 英語の閉じる語: 名前が閉じる語だけか、「Close 〈目的語〉」。ハイフンでつないだ複合の語は、語として扱わない。
  // camelCase の境を残すため、大文字小文字を畳む前の形で分ける（語は `fieldNameWordsOf` が畳む）。
  const segments = name.trim().replace(TRAILING_NON_WORD, '').split(ASCII_SEGMENT_SEPARATOR).filter((segment) => segment.length > 0);
  const [first, ...restSegments] = segments;
  const rest = restSegments.map(foldNfkcCase);
  if (first === undefined || first.includes('-')) return null;
  const firstWords = fieldNameWordsOf(first);
  const [head, ...camelRest] = firstWords;
  if (head === undefined || !NOTIFICATION_CLOSE_WORDS.filter(isAsciiWord).includes(head as never)) return null;
  const objectWords = [...camelRest, ...rest].filter((word, index) => !(index === 0 && ENGLISH_OBJECT_ARTICLES.has(word)));
  return objectWords.join(' ');
};

/** fix round 3（設計書 3.2.2 の 3）: 名前が「〈壊す操作の目的語〉を閉じる」「Close 〈壊す操作の目的語〉」の形か（閉じる記号の見える文字があっても、押さない）。 */
const closesDestructiveObject = (name: string): boolean => {
  const object = closeObjectOf(name);
  return object !== null && object !== '' && isDestructiveCloseObject(comparableName(object));
};

/** 日本語の「〈目的語〉を閉じる」の、目的語の後の空白と助詞（`NOTIFICATION_CLOSE_OBJECT_PARTICLES`）を除く。 */
const withoutObjectParticle = (value: string): string => {
  let current = value.trimEnd();
  for (const particle of NOTIFICATION_CLOSE_OBJECT_PARTICLES) {
    if (current.endsWith(particle)) current = current.slice(0, -particle.length).trimEnd();
  }
  return current;
};
/** 英語の「Close the 〈目的語〉」の、目的語の前の冠詞（除いて比べる）。 */
const ENGLISH_OBJECT_ARTICLES: ReadonlySet<string> = new Set(['the', 'this']);

/** 名前の比べる形（畳み込み、空白をつめる）。 */
const comparableName = (value: string): string => foldNfkcCase(value).replace(/\s+/gu, ' ').trim();

/**
 * fix round 2（設計書 3.2.1 の 5）: 閉じる語の目的語が、汎用の目的語の閉じた一覧（`NOTIFICATION_CLOSE_OBJECT_WORDS`。日本語は語そのものか、丁寧の接頭語を除いた形。
 * 英語は語か複数形）か、枠そのものの名前と一致するか。
 */
const isCloseObject = (object: string, frameNames: readonly string[]): boolean => {
  const value = comparableName(object);
  if (value === '') return false;
  const plain = NOTIFICATION_CLOSE_HONORIFIC_PREFIXES.reduce((current, prefix) => (current.startsWith(prefix) && current.length > prefix.length
    && (NOTIFICATION_CLOSE_OBJECT_WORDS as readonly string[]).includes(current.slice(prefix.length)) ? current.slice(prefix.length) : current), value);
  const generic = (NOTIFICATION_CLOSE_OBJECT_WORDS as readonly string[]).some((word) => (isAsciiWord(word)
    ? plain === word || plain === `${word}s`
    : plain === word));
  // fix round 3（設計書 3.2.2 の 3）: 枠の名前と一致する目的語は、壊す操作の目的語（`NOTIFICATION_CLOSE_DESTRUCTIVE_OBJECT_WORDS`）に当たらないときだけ当てる。
  return generic || (!isDestructiveCloseObject(value) && frameNames.some((frameName) => comparableName(frameName) === value));
};

/** fix round 3（設計書 3.2.2 の 3）: 目的語が、壊す操作の目的語の閉じた一覧に当たるか（英語は語か複数形、日本語は部分一致）。 */
const isDestructiveCloseObject = (object: string): boolean => {
  const words = new Set(fieldNameWordsOf(object));
  return NOTIFICATION_CLOSE_DESTRUCTIVE_OBJECT_WORDS.some((word) => (isAsciiWord(word)
    ? words.has(word) || words.has(`${word}s`)
    : object.includes(word)));
};

/** fix round 3（設計書 3.2.2 の 3）: 押せる要素の見える文字が、ない（アイコンだけ）か、閉じる記号だけか。 */
const hasNoVisibleWords = (text: string): boolean => {
  const compact = [...foldNfkcCase(text).replace(/\s+/gu, '')];
  return compact.every((character) => (NOTIFICATION_CLOSE_SYMBOLS as readonly string[]).includes(character));
};

/**
 * 押せる要素が閉じるボタンか（見える文字・`aria-label`・`title` のどれかが閉じる語に当たる）。NO-2: form の送信ボタンは、閉じるボタンにしない（閉じる押下で、
 * 送信をしない）。SD-1（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.2・2.3）: 削除に関する操作（操作の前の判定 `isDestructiveAction`。
 * 名前の削除の語・行の ×・削除の確かめの枠の中など）は閉じるボタンにしない。枠を閉じる「キャンセル」（`isFrameClosingCancel`）は閉じるボタンにする。事実のない
 * 前の読み取りは、名前だけで判定する。FRET（2026-11-25）: 窓を開くボタンの確かめの、窓の中の閉じるボタンも、この 1 か所で選ぶ。
 */
export const isCloseButton = (
  button: Pick<NotificationButtonRead, 'text' | 'ariaLabel' | 'title' | 'imageAlt' | 'formSubmitter' | 'link' | 'destructive'>,
  frameNames: readonly string[] = [],
  baseUrl = '',
): boolean => {
  // AUD-2（5.1）: 名前が中の画像の alt だけのアイコンのボタンも見る（語の一覧と境目の決まりは今のまま）。
  const names = [button.text, button.ariaLabel, button.title, button.imageAlt ?? ''];
  const facts = button.destructive ?? destructiveActionFactsOfNames(names);
  return button.formSubmitter !== true && !movesWhenPressed(button.link, baseUrl)
    // fix round 3（設計書 3.2.2 の 3）: 枠の名前を目的語として当てるのは、見える文字がない（アイコンか閉じる記号だけの）ボタンだけ。
    && (names.some((name) => isNotificationCloseName(name, hasNoVisibleWords(button.text) ? frameNames : [])) || isFrameClosingCancel(facts))
    && !names.some(closesDestructiveObject)
    && !isDestructiveAction(facts);
};

/**
 * fix round 2（設計書 3.2.1 の 5）: 押すと文書が移りうる要素か（閉じるボタンにしない）。リンク（`a`）は、`href` がない・空・`#` で始まるもののほか（文書の移動、
 * 外部スキーム、資格情報つきの URL）と、`download` の属性があるもの、`target` が `_self` 以外のもの。どの要素も、移りうる先（`href`・`formaction`）が外部
 * スキーム（`pointsToExternalScheme`）を指すもの。事実のない前の読み取りは、移らないものとして扱う。
 */
const movesWhenPressed = (link: NotificationButtonRead['link'], baseUrl: string): boolean => {
  if (link === undefined) return false;
  const targets = [link.href, link.formAction].filter((value): value is string => value !== null);
  if (baseUrl !== '' && pointsToExternalScheme(targets, baseUrl)) return true;
  if (!link.isAnchor) return false;
  const href = (link.href ?? '').trim();
  const stays = href === '' || href.startsWith(HASH_ONLY_PREFIX);
  return !stays || link.download || (link.target !== '' && link.target !== SAME_BROWSING_CONTEXT_TARGET);
};

/** リンクの `href` の、文書を移らない始まり（`#` だけか、`#` で始まる）。 */
const HASH_ONLY_PREFIX = '#';
/** 同じ画面で開く `target` の値。 */
const SAME_BROWSING_CONTEXT_TARGET = '_self';

/** 枠の識別の事実（値と画面の path を持たない）。 */
export interface NotificationFrameIdentityFacts {
  /** 枠の要素の形（`name[role]`）と、位置・ダイアログ・popover の印。 */
  readonly shape: string;
  readonly position: string;
  readonly dialog: boolean;
  readonly popover: boolean;
  /** 祖先の目印（内から外の順。`name[role]`）。 */
  readonly landmarks: readonly string[];
  /** 閉じるボタンの名前（見える文字・`aria-label`・`title`。畳み込んだ形）。閉じるボタンがないときは null。 */
  readonly closeButtonNames: readonly string[] | null;
}

/** 枠の識別の digest（純粋。設計書 3.3）。祖先の目印の形と、閉じるボタンの名前から作り、画面の path と値は入れない。 */
export const notificationFrameDigestOf = (facts: NotificationFrameIdentityFacts): string =>
  createSha256Fingerprint(JSON.stringify([
    NOTIFICATION_FRAME_DIGEST_FORMAT,
    facts.shape,
    facts.position,
    facts.dialog,
    facts.popover,
    facts.landmarks,
    // DEF-260: 前にページの中で切っていた長さで切ってから畳み込む（前の digest と同じ値にする）。
    facts.closeButtonNames === null
      ? null
      : facts.closeButtonNames.map((name) => foldNfkcCase(name.slice(0, NOTIFICATION_FRAME_DIGEST_NAME_LENGTH)).replace(/\s+/gu, ' ').trim()),
  ]));

/** 見分けた枠の状態の閉じた一覧（定義は Evidence の型 `src/core/evidence-types.ts` の `NOTIFICATION_FRAME_STATUSES`）。 */
export { NOTIFICATION_FRAME_STATUSES, type NotificationFrameStatus } from '../core/evidence-types.js';

/** 見分けから外した理由（3.1 の 2 と、入れ子の外側。RVP-3: 自分の閉じるボタンの見つからない、モーダルでない前面の窓）。 */
export const NOTIFICATION_FRAME_EXCLUSIONS = Object.freeze(['IN_LAYOUT_LANDMARK', 'CONTAINS_FRAME', 'FRONT_WINDOW'] as const);
export type NotificationFrameExclusion = (typeof NOTIFICATION_FRAME_EXCLUSIONS)[number];

/** 見分けた枠。 */
export interface NotificationFrame {
  /** 枠の候補の番号（読み取りの `candidates` の位置）。 */
  readonly candidate: number;
  readonly status: NotificationFrameStatus;
  /** 押す閉じるボタンの番号（読み取りの `buttons` の位置。押せる閉じるボタンがないときは null）。 */
  readonly closeButton: number | null;
  /**
   * 描く面がビューポートに占める面積の割合。閉じるボタンがあるときは、枠の候補からボタンまでの祖先のうち、いちばん外の描く面のある要素（ないときは
   * ボタン）の矩形で計る（透明な入れ物の中の小さな枠は、小さな枠の面積になる）。閉じるボタンがないときは、枠の候補が描く面を持てば、その矩形で
   * 計り、持たなければ null。
   */
  readonly surfaceAreaRatio: number | null;
  readonly digest: string;
  /** AUD-2（5.1）: モーダルの小窓（その中の要素と暗転の要素を含む）か。モーダルの枠は隠さず、開いたまま点検する。 */
  readonly modal: boolean;
}

/** 見分けの結果。 */
export interface NotificationFrameClassification {
  readonly frames: readonly NotificationFrame[];
  readonly excluded: readonly { readonly candidate: number; readonly reason: NotificationFrameExclusion }[];
  /** 読み取りを上限で止めたか。 */
  readonly truncated: boolean;
}

/** 矩形が、ビューポートに占める面積の割合。 */
const viewportAreaRatioOf = (rect: NotificationRect, viewport: NotificationFramesRead['viewport']): number => {
  const area = viewport.width * viewport.height;
  if (!(area > 0)) return 0;
  const width = Math.max(0, Math.min(rect.left + rect.width, viewport.width) - Math.max(rect.left, 0));
  const height = Math.max(0, Math.min(rect.top + rect.height, viewport.height) - Math.max(rect.top, 0));
  return (width * height) / area;
};

/** 閉じるボタンの描く面の矩形（枠の候補から外の順に見て、最初の描く面のある要素。ないときはボタン）。 */
const closeSurfaceRectOf = (read: NotificationFramesRead, button: NotificationButtonRead): NotificationRect => {
  for (const index of button.chain) {
    const surface = read.surfaces[index];
    if (surface !== undefined && paintsOwnSurfaceOf(surface.surface)) return surface.rect;
  }
  return button.rect;
};

/**
 * 読んだ候補から、通知の枠を見分ける（純粋。設計書 3.1 の 2〜4）。
 * - 自分か祖先がヘッダ・ナビ・フッタの landmark の候補は外す（`IN_LAYOUT_LANDMARK`）。
 * - 閉じるボタン（`isNotificationCloseName`）を自分の中に持つ（いちばん近い祖先の枠の候補が自分である）候補を、枠とする。入れ子の場合は、閉じるボタンを
 *   持ついちばん内側を枠とし、その祖先の候補は外す（`CONTAINS_FRAME`）。
 * - 押す閉じるボタンは、押せる閉じるボタンのうち文書の順で最初のもの。
 */
export const classifyNotificationFrames = (read: NotificationFramesRead): NotificationFrameClassification => {
  const excluded: { candidate: number; reason: NotificationFrameExclusion }[] = [];
  const closeButtonsOf = new Map<number, number[]>();
  for (const [index, button] of read.buttons.entries()) {
    if (!isCloseButton(button, read.candidates[button.candidate]?.names ?? [], read.baseUrl ?? '')) continue;
    const list = closeButtonsOf.get(button.candidate) ?? [];
    list.push(index);
    closeButtonsOf.set(button.candidate, list);
  }
  // 閉じるボタンを持つ候補の祖先（入れ子の外側）。
  const containers = new Set<number>();
  for (const candidate of closeButtonsOf.keys()) {
    if (read.candidates[candidate]?.inExcludedLandmark === true) continue;
    for (let parent = read.candidates[candidate]?.parent ?? -1; parent >= 0; parent = read.candidates[parent]?.parent ?? -1) {
      containers.add(parent);
    }
  }
  const frames: NotificationFrame[] = [];
  for (const [index, candidate] of read.candidates.entries()) {
    if (candidate.inExcludedLandmark) {
      excluded.push({ candidate: index, reason: 'IN_LAYOUT_LANDMARK' });
      continue;
    }
    if (containers.has(index)) {
      excluded.push({ candidate: index, reason: 'CONTAINS_FRAME' });
      continue;
    }
    const closeButtons = closeButtonsOf.get(index) ?? [];
    // RVP-3: 自分の閉じるボタンが見つからない前面の窓（閉じるボタンを、上に止まる見出しの帯などの別の候補に置いた形）は、閉じるボタンのない通知の枠と
    // 見ない（候補から外す）。モーダルの小窓は、今どおり開いたまま点検する枠として残す。
    if (candidate.frontWindow === true && candidate.modal !== true && closeButtons.length === 0) {
      excluded.push({ candidate: index, reason: 'FRONT_WINDOW' });
      continue;
    }
    const pressable = closeButtons.find((button) => read.buttons[button]?.disabled === false);
    const named = pressable ?? closeButtons[0];
    const namedButton = named === undefined ? undefined : read.buttons[named];
    const ownSurface = read.surfaces[candidate.surface];
    const surfaceAreaRatio = namedButton !== undefined
      ? viewportAreaRatioOf(closeSurfaceRectOf(read, namedButton), read.viewport)
      : (ownSurface !== undefined && paintsOwnSurfaceOf(ownSurface.surface) ? viewportAreaRatioOf(ownSurface.rect, read.viewport) : null);
    let status: NotificationFrameStatus;
    if (namedButton === undefined) {
      status = 'NO_CLOSE_BUTTON';
    } else if (pressable === undefined) {
      status = 'CLOSE_BUTTON_DISABLED';
    } else if (surfaceAreaRatio !== null && surfaceAreaRatio > NOTIFICATION_OVERLAY_LIMITS.maxViewportAreaRatio) {
      status = 'TOO_LARGE';
    } else {
      status = 'DISMISSIBLE';
    }
    frames.push({
      candidate: index,
      status,
      closeButton: status === 'DISMISSIBLE' || status === 'TOO_LARGE' ? (pressable ?? null) : null,
      surfaceAreaRatio,
      modal: candidate.modal === true,
      digest: notificationFrameDigestOf({
        shape: candidate.shape,
        position: candidate.position,
        dialog: candidate.dialog,
        popover: candidate.popover,
        landmarks: candidate.landmarks,
        closeButtonNames: namedButton === undefined ? null : [namedButton.text, namedButton.ariaLabel, namedButton.title],
      }),
    });
  }
  return { frames, excluded, truncated: read.truncated };
};

// ---------------------------------------------------------------------------------------------------------------
// 読み取りの入口
// ---------------------------------------------------------------------------------------------------------------

/** 読んだ値の形を確かめる（形が違えば null。読めなかったものとして扱う）。 */
const notificationFramesReadOf = (value: unknown): NotificationFramesRead | null => {
  if (!isRecord(value) || !isRecord(value['viewport']) || !Array.isArray(value['candidates']) || !Array.isArray(value['buttons'])
    || !Array.isArray(value['surfaces']) || typeof value['truncated'] !== 'boolean') {
    return null;
  }
  const { width, height } = value['viewport'];
  if (typeof width !== 'number' || typeof height !== 'number') return null;
  const candidates = value['candidates'] as unknown[];
  const buttons = value['buttons'] as unknown[];
  const surfaces = value['surfaces'] as unknown[];
  const validIndex = (index: unknown, length: number): boolean => Number.isSafeInteger(index) && (index as number) >= 0 && (index as number) < length;
  if (!surfaces.every((surface) => isRecord(surface) && isRecord(surface['rect']) && isRecord(surface['surface']))) return null;
  if (!candidates.every((candidate) => isRecord(candidate) && typeof candidate['shape'] === 'string'
    && typeof candidate['position'] === 'string' && typeof candidate['inExcludedLandmark'] === 'boolean'
    && Array.isArray(candidate['landmarks']) && Number.isSafeInteger(candidate['parent'])
    && validIndex(candidate['surface'], surfaces.length))) {
    return null;
  }
  if (!buttons.every((button) => isRecord(button) && validIndex(button['candidate'], candidates.length)
    && typeof button['text'] === 'string' && typeof button['ariaLabel'] === 'string' && typeof button['title'] === 'string'
    && typeof button['disabled'] === 'boolean' && Array.isArray(button['chain'])
    && (button['chain'] as unknown[]).every((index) => validIndex(index, surfaces.length)) && isRecord(button['rect'])
    // SD-1: 操作の前の判定の事実は、あれば形を確かめる（読めない形は読めなかったものとして扱う）。
    && (button['destructive'] === undefined || destructiveActionFactsFrom(button['destructive']) !== null))) {
    return null;
  }
  return value as unknown as NotificationFramesRead;
};

/** 見分けた枠と、その要素の参照（NO-2 で、閉じるボタンを押し、閉じられない枠を隠すために使う）。 */
export interface NotificationFrameWithElements extends NotificationFrame {
  readonly frameElement: IsolatedElementReference;
  readonly closeButtonElement: IsolatedElementReference | null;
}

/** ページの通知の枠の読み取りの結果。 */
export type NotificationFramesOutcome =
  | {
    readonly status: 'READ';
    readonly frames: readonly NotificationFrameWithElements[];
    readonly excluded: NotificationFrameClassification['excluded'];
    readonly truncated: boolean;
  }
  | { readonly status: 'FAILED' };

/**
 * ページの通知の枠を読み、見分ける（isolated world で読む。ページに何も書かず、枠を閉じない）。`deadlineAtMs` までに読めなければ `FAILED`。
 * 参照を返す要素は、見分けた枠の要素と、押す閉じるボタンだけにする。
 */
export async function readNotificationFrames(page: Page, deadlineAtMs: number): Promise<NotificationFramesOutcome> {
  // 読んだ値と見分けた結果（`choose` の中で 1 回だけ作り、参照を返した後に使う）。
  const captured: { read: NotificationFramesRead | null; classification: NotificationFrameClassification | null; chosen: number[] } = {
    read: null, classification: null, chosen: [],
  };
  const outcome = await readElementsInIsolatedWorld(page, readNotificationFramesInPage, NOTIFICATION_FRAME_READ_INPUT, deadlineAtMs, {
    choose: (value) => {
      const current = notificationFramesReadOf(value);
      if (current === null) return null;
      const classification = classifyNotificationFrames(current);
      captured.read = current;
      captured.classification = classification;
      const chosen = classification.frames.flatMap((frame) => {
        const frameElement = current.candidates[frame.candidate]?.element;
        const buttonElement = frame.closeButton === null ? undefined : current.buttons[frame.closeButton]?.element;
        return buttonElement === undefined ? [frameElement ?? -1] : [frameElement ?? -1, buttonElement];
      });
      captured.chosen = chosen;
      return chosen.every((index) => index >= 0) ? chosen : null;
    },
  });
  const { read: finalRead, classification: finalClassification, chosen } = captured;
  if (outcome.status !== 'READ' || finalRead === null || finalClassification === null || outcome.elements.length !== chosen.length) {
    return { status: 'FAILED' };
  }
  const references = new Map<number, IsolatedElementReference>();
  for (const [at, index] of chosen.entries()) {
    const reference = outcome.elements[at];
    if (reference !== undefined) references.set(index, reference);
  }
  const frames: NotificationFrameWithElements[] = [];
  for (const frame of finalClassification.frames) {
    const frameElement = references.get(finalRead.candidates[frame.candidate]?.element ?? -1);
    if (frameElement === undefined) return { status: 'FAILED' };
    const buttonIndex = frame.closeButton === null ? undefined : finalRead.buttons[frame.closeButton]?.element;
    const closeButtonElement = buttonIndex === undefined ? null : (references.get(buttonIndex) ?? null);
    frames.push(Object.freeze({ ...frame, frameElement, closeButtonElement }));
  }
  return Object.freeze({
    status: 'READ',
    frames: Object.freeze(frames),
    excluded: finalClassification.excluded,
    truncated: finalClassification.truncated,
  });
}

/** AUD-2（5.3）: 見えているモーダルの小窓の、文書の根からの要素の位置（`/` でつなぐ。判定は部品の 1 か所 `R.openModalDialogs`）。 */
const readOpenModalDialogKeysInPage = composeInPage((R: StandardReaders): string[] =>
  R.openModalDialogs().map(({ dialog }) => (R.elementPathOf(dialog) ?? []).join('/')));

/**
 * AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.3）: 見えているモーダルの小窓の鍵（要素の位置）を読む（isolated world で読むだけ。
 * ページに何も書かず、要求を足さない）。押す前と押した後に読み、押す前になかった小窓が見えるようになったかを比べる。読めなければ null。
 */
export async function readOpenModalDialogKeys(page: Page, deadlineAtMs: number): Promise<readonly string[] | null> {
  const outcome = await readInIsolatedWorld(page, readOpenModalDialogKeysInPage, null, deadlineAtMs);
  if (outcome.status !== 'READ' || !Array.isArray(outcome.value) || !outcome.value.every((key) => typeof key === 'string')) return null;
  return Object.freeze([...(outcome.value as string[])]);
}

/** DEF-379: 見えている窓（モーダルの小窓と、ほかの見えるダイアログ）の、見える見出しと名前。 */
const readOpenWindowsInPage = composeInPage((R: StandardReaders, selector: string): OpenWindowFacts[] => {
  const textOf = R.standardGetter<string | null>(Node.prototype, 'textContent');
  const localNameOf = R.standardGetter<string>(Element.prototype, 'localName');
  const lengthOf = R.standardGetter<number>(NodeList.prototype, 'length');
  const modals = R.openModalDialogs().map(({ dialog }) => dialog);
  const found: OpenWindowFacts[] = [];
  const add = (element: Element, modal: boolean): void => {
    const headings: [number, string][] = [];
    const list = Element.prototype.querySelectorAll.call(element, 'h1, h2, h3, h4, h5, h6');
    for (let index = 0; index < lengthOf(list); index += 1) {
      const heading = NodeList.prototype.item.call(list, index);
      if (heading instanceof Element && R.isVisible(heading)) headings.push([Number(localNameOf(heading).slice(1)), textOf(heading) ?? '']);
    }
    found.push({ modal, headings, label: Element.prototype.getAttribute.call(element, 'aria-label') ?? '' });
  };
  for (const dialog of modals) add(dialog, true);
  const others = Document.prototype.querySelectorAll.call(document, selector);
  for (let index = 0; index < lengthOf(others); index += 1) {
    const element = NodeList.prototype.item.call(others, index);
    if (element instanceof Element && !modals.includes(element) && R.isVisible(element)) add(element, false);
  }
  return found;
});

const isHeadings = (value: unknown): value is OpenWindowFacts['headings'] => Array.isArray(value)
  && value.every((heading: unknown) => Array.isArray(heading) && typeof heading[0] === 'number' && typeof heading[1] === 'string');

const isOpenWindowFacts = (value: unknown): value is OpenWindowFacts => isRecord(value) && typeof value['modal'] === 'boolean' && typeof value['label'] === 'string'
  && isHeadings(value['headings']);

/**
 * DEF-379: 見えている窓の形（`openWindowShapeOf`。文はページの外の digest だけにする）を読む（isolated world で読むだけ。ページに何も書かず、要求を足さない）。
 * 読めなければ null。
 */
export async function readOpenWindowShapes(page: Page, deadlineAtMs: number): Promise<readonly string[] | null> {
  const outcome = await readInIsolatedWorld(page, readOpenWindowsInPage, OPEN_WINDOW_SELECTOR, deadlineAtMs);
  return outcome.status === 'READ' && Array.isArray(outcome.value) && outcome.value.every(isOpenWindowFacts)
    ? Object.freeze(outcome.value.map(openWindowShapeOf)) : null;
}

/**
 * DEF-379: 操作の候補（`selectors[0]` に当たる要素の文書の順）ごとの、囲む区画（いちばん近い、`selectors[1]` に当たるか、id が `controls` にある祖先）の番号と、
 * 区画の事実。
 */
const readCandidateRegionsInPage = composeInPage((R: StandardReaders, input: { candidates: string; region: string; controls: readonly string[] }): {
  regions: OpenedRegionFacts[]; regionOf: number[]; headingOf: number[];
} => {
  const textOf = R.standardGetter<string | null>(Node.prototype, 'textContent');
  const localNameOf = R.standardGetter<string>(Element.prototype, 'localName');
  const lengthOf = R.standardGetter<number>(NodeList.prototype, 'length');
  const parentOf = R.standardGetter<Element | null>(Node.prototype, 'parentElement');
  const attributeOf = (element: Element, name: string): string => Element.prototype.getAttribute.call(element, name) ?? '';
  const within = (region: Element, selector: string): Element[] => {
    const list = Element.prototype.querySelectorAll.call(region, selector);
    const found: Element[] = [];
    for (let index = 0; index < lengthOf(list); index += 1) {
      const item = NodeList.prototype.item.call(list, index);
      if (item instanceof Element) found.push(item);
    }
    return found;
  };
  const list = Document.prototype.querySelectorAll.call(document, input.candidates);
  const candidates: Element[] = [];
  for (let index = 0; index < lengthOf(list); index += 1) {
    const item = NodeList.prototype.item.call(list, index);
    if (item instanceof Element) candidates.push(item);
  }
  const elements: Element[] = [];
  const regions: OpenedRegionFacts[] = [];
  const visibleHeadings: Element[][] = [];
  const regionOf = candidates.map((candidate) => {
    let region = parentOf(candidate);
    while (region !== null && !Element.prototype.matches.call(region, input.region) && !input.controls.includes(attributeOf(region, 'id'))) region = parentOf(region);
    if (region === null) return -1;
    const known = elements.indexOf(region);
    if (known >= 0) return known;
    const owner = region;
    elements.push(owner);
    const ordinals: number[] = [];
    candidates.forEach((other, ordinal) => { if (owner !== other && Node.prototype.contains.call(owner, other)) ordinals.push(ordinal); });
    const headings = within(owner, 'h1, h2, h3, h4, h5, h6').filter((heading) => R.isVisible(heading));
    visibleHeadings.push(headings);
    regions.push({
      headings: headings.map((heading): [number, string] => [Number(localNameOf(heading).slice(1)), textOf(heading) ?? '']),
      fields: within(owner, 'input, select, textarea').map((field): [string, string, string] => [localNameOf(field), attributeOf(field, 'type'), attributeOf(field, 'name')]),
      ordinals,
    });
    return elements.length - 1;
  });
  // DEF-407: 区画の中で候補より前（文書の順。候補を含む見出しも前）の、いちばん近い見える見出しの番号（なければ -1）。
  const headingOf = candidates.map((candidate, ordinal) => (visibleHeadings[regionOf[ordinal] ?? -1] ?? []).reduce(
    (found, heading, index) => ((Node.prototype.compareDocumentPosition.call(heading, candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? index : found),
    -1,
  ));
  return { regions, regionOf, headingOf };
});

const isOpenedRegionFacts = (value: unknown): value is OpenedRegionFacts => isRecord(value)
  && isHeadings(value['headings'])
  && Array.isArray(value['fields']) && value['fields'].every((field: unknown) => Array.isArray(field) && field.length === 3 && field.every((part) => typeof part === 'string'))
  && Array.isArray(value['ordinals']) && value['ordinals'].every((ordinal: unknown) => Number.isSafeInteger(ordinal));

/**
 * DEF-379: 候補（`candidates`。直前に見つけたもの）の鍵から、囲む区画の形（`openedRegionShapesOf`。文はページの外の digest だけにする）を読む（isolated world で読む
 * だけ。要求を足さない）。`controls` は、押した物の `aria-controls` の id。読めない・候補の数が合わないときは null。
 */
export async function readOpenedRegionShapes(
  page: Page,
  selector: string,
  candidates: readonly InteractionCandidate[],
  controls: readonly string[],
  deadlineAtMs: number,
): Promise<ReadonlyMap<string, string> | null> {
  const read = await readCandidateRegions(page, { candidates: selector, region: OPENED_REGION_SELECTOR, controls }, candidates.length, deadlineAtMs);
  return read === null ? null : openedRegionShapesOf(candidates, read.regions, read.regionOf);
}

/** 候補ごとの囲む区画（`input.region` に当たるいちばん近い祖先）を読む。読めない・候補の数が `count` と合わないときは null。 */
async function readCandidateRegions(
  page: Page,
  input: { readonly candidates: string; readonly region: string; readonly controls: readonly string[] },
  count: number,
  deadlineAtMs: number,
): Promise<CandidateRegions | null> {
  const outcome = await readInIsolatedWorld(page, readCandidateRegionsInPage, input, deadlineAtMs);
  const value: unknown = outcome.status === 'READ' ? outcome.value : null;
  if (!isRecord(value) || !Array.isArray(value['regions']) || !value['regions'].every(isOpenedRegionFacts) || !Array.isArray(value['regionOf'])
    || !value['regionOf'].every((index: unknown): index is number => Number.isSafeInteger(index)) || value['regionOf'].length !== count
    || !Array.isArray(value['headingOf']) || !value['headingOf'].every((index: unknown): index is number => Number.isSafeInteger(index))
    || value['headingOf'].length !== count) return null;
  return { regions: value['regions'], regionOf: value['regionOf'], headingOf: value['headingOf'] };
}

/** DEF-390: 見出しのある、いちばん近い区画。 */
const HEADED_REGION_SELECTOR = `:is(${OPENED_REGION_SELECTOR}):has(h1, h2, h3, h4, h5, h6)`;

/**
 * DEF-390（設計書 `doc/design/2026-12-02-beaksight-def-390-press-once-per-page-design.md` 2 章の 1）: 候補（`candidates`。直前に見つけた全部）の鍵から、場所
 * （`candidatePlacesOf`。文はページの外の digest だけにする）を読む（isolated world で読むだけ。要求を足さない）。読めない・候補が変わったときは null。
 */
export async function readCandidatePlaces(
  page: Page,
  candidates: readonly InteractionCandidate[],
  deadlineAtMs: number = SYSTEM_CLOCK.now() + INTERACTION_CANDIDATE_READ_TIMEOUT_MS,
): Promise<ReadonlyMap<string, string> | null> {
  const input = { candidates: INTERACTION_CANDIDATE_SELECTOR, controls: [] };
  const rows = await readInteractionCandidateRows(page, deadlineAtMs);
  if (rows === null || rows.candidates.length !== candidates.length || !rows.candidates.every(({ candidateId }, index) => candidateId === candidates[index]?.candidateId)) return null;
  const windows = await readCandidateRegions(page, { ...input, region: OPEN_WINDOW_SELECTOR }, candidates.length, deadlineAtMs);
  const regions = await readCandidateRegions(page, { ...input, region: HEADED_REGION_SELECTOR }, candidates.length, deadlineAtMs);
  return windows === null || regions === null ? null : candidatePlacesOf(candidates, { rows: rows.rows, landmarks: rows.landmarks, windows, regions });
}

/**
 * REV-AUD2 の I-1: 見えているモーダルの小窓がある画面で、`selector` に当たる要素（文書の順）のうち、小窓の中にあるものの番号。
 * DEF-397: 印のあるモーダルがなく、`changed`（押下で新しく見えた・変わった部分の selector）があれば、画面いっぱいの幕より前面の小窓の中の候補の番号
 * （`readModalCandidateOrdinals` の説明）。どちらでもなければ null。
 */
const readModalCandidateOrdinalsInPage = composeInPage((R: StandardReaders, input: { selector: string; changed: readonly string[] | null }): number[] | null => {
  const list = Document.prototype.querySelectorAll.call(document, input.selector);
  const length = R.standardGetter<number>(NodeList.prototype, 'length')(list);
  const candidates: Element[] = [];
  for (let index = 0; index < length; index += 1) {
    const element = NodeList.prototype.item.call(list, index);
    if (element instanceof Element) candidates.push(element);
  }
  const contains = (outer: Element, inner: Element): boolean => outer === inner || Node.prototype.contains.call(outer, inner);
  const ordinalsOf = (keep: (element: Element) => boolean): number[] => candidates.flatMap((element, index) => (keep(element) ? [index] : []));
  const dialogs = R.openModalDialogs();
  if (dialogs.length > 0) return ordinalsOf((element) => dialogs.some(({ dialog }) => contains(dialog, element)));
  if (input.changed === null) return null;
  // DEF-397: 押下で新しく見えた・変わった部分（押した要素は入れない）。幕と、中央の前面の小窓は、この中の要素でなければならない。
  const changed: Element[] = [];
  for (const selector of input.changed) {
    try {
      const element = Document.prototype.querySelector.call(document, selector);
      if (element !== null) changed.push(element);
    } catch {
      // 引けない形は使わない。
    }
  }
  const appeared = (element: Element): boolean => changed.some((part) => contains(part, element));
  const root = R.documentProperty<Element>('documentElement');
  const width = R.standardGetter<number>(Element.prototype, 'clientWidth')(root);
  const height = R.standardGetter<number>(Element.prototype, 'clientHeight')(root);
  if (!(width > 2 && height > 2)) return null;
  const hitAt = (x: number, y: number): Element | null => Document.prototype.elementFromPoint.call(document, x, y);
  const corners = [hitAt(1, 1), hitAt(width - 2, 1), hitAt(1, height - 2), hitAt(width - 2, height - 2)];
  const center = hitAt(width / 2, height / 2);
  const [firstCorner] = corners;
  if (center === null || firstCorner === undefined || corners.some((hit) => hit === null)) return null;
  const parentOf = R.standardGetter<Element | null>(Node.prototype, 'parentElement');
  // 幕: 四隅の hit-test がどれもその要素かその子孫に当たり、position が fixed か sticky で表示の範囲の全体を覆い、押下で現れた要素（いちばん外側）。
  let curtain: Element | null = null;
  for (let element: Element | null = firstCorner; element !== null; element = parentOf(element)) {
    const owner = element;
    const { position } = window.getComputedStyle(owner);
    const box = Element.prototype.getBoundingClientRect.call(owner);
    if ((position === 'fixed' || position === 'sticky') && box.left <= 0 && box.top <= 0 && box.right >= width && box.bottom >= height
      && appeared(owner) && corners.every((hit) => hit !== null && contains(owner, hit))) curtain = owner;
  }
  // 中央が幕そのもの（前面の小窓がない）なら、前面が分からないので絞らない。
  if (curtain === null || center === curtain) return null;
  const veil = curtain;
  /** 要素を含み、幕を含まない、いちばん外側の祖先（その要素の窓）。要素が幕を含めば null。 */
  const windowOf = (element: Element): Element | null => {
    if (contains(element, veil)) return null;
    let found = element;
    for (let parent = parentOf(found); parent !== null && !contains(parent, veil); parent = parentOf(parent)) found = parent;
    return found;
  };
  // 前面: 幕の子孫と、中央の hit-test が当たった、幕の外の窓（押下で現れたもの）。
  const fronts: Element[] = [veil];
  if (!contains(veil, center)) {
    const centerWindow = windowOf(center);
    if (centerWindow === null || !appeared(centerWindow)) return null;
    fronts.push(centerWindow);
  }
  const inFront = (element: Element): boolean => fronts.some((front) => contains(front, element));
  // 表示の範囲にある候補: 自分に当たる点があれば前面（その窓も前面にする）、どの点も前面（幕か前面の小窓）に当たれば幕の後ろ。ほかの物に当たれば絞らない。
  const behind = new Set<Element>();
  const offscreen: Element[] = [];
  const topWindows: Element[] = [];
  for (const element of candidates) {
    if (inFront(element)) continue;
    const points = R.hitPointsOf(Element.prototype.getBoundingClientRect.call(element), width, height, 1);
    if (points.length === 0) {
      offscreen.push(element);
      continue;
    }
    const hits = points.map(([x, y]) => hitAt(x, y));
    if (hits.some((hit) => hit !== null && contains(element, hit))) {
      const own = windowOf(element);
      if (own !== null) topWindows.push(own);
    } else if (hits.every((hit) => hit !== null && inFront(hit))) {
      behind.add(element);
    }
  }
  fronts.push(...topWindows);
  // 表示の範囲の外の候補: 前面の窓の中になければ幕の後ろ（幕は固定で表示の範囲の全体を覆うので、動かしても前に出ない）。
  for (const element of offscreen) {
    if (!inFront(element)) behind.add(element);
  }
  return ordinalsOf((element) => !behind.has(element));
});

/**
 * REV-AUD2 の I-1（設計書 5.3 の「REV-AUD2 の後の判断」）: 開いた状態がモーダル（判定の 1 か所 `R.openModalDialogs`）のとき、操作の候補（`selector` に当たる要素の
 * 文書の順の番号）のうち、小窓の中のものの番号を読む（isolated world で読むだけ）。
 * DEF-397（ユーザーの判断 2026-12-02）: 印のあるモーダルがなく、`changed`（押下で新しく見えた・変わった部分の selector。押した要素を除く）を渡したときは、画面
 * いっぱいの幕（四隅の hit-test がその要素かその子孫に当たり、position が fixed か sticky で表示の範囲の全体を覆い、押下で現れた要素）があれば、幕の後ろの候補
 * （hit-test が幕か前面の小窓に当たる候補と、表示の範囲の外で前面の窓の中にない候補）を除いた番号を読む。前面の小窓は、幕の子孫・中央の hit-test が当たる幕の外の
 * 窓（押下で現れたもの）・自分に hit-test が当たる候補の窓。モーダルでない・幕がない・中央が幕そのもの・読めなければ null（候補を絞らない）。
 */
export async function readModalCandidateOrdinals(
  page: Page,
  selector: string,
  deadlineAtMs: number,
  changed: readonly string[] | null = null,
): Promise<readonly number[] | null> {
  const outcome = await readInIsolatedWorld(page, readModalCandidateOrdinalsInPage, { selector, changed }, deadlineAtMs);
  if (outcome.status !== 'READ' || !Array.isArray(outcome.value) || !outcome.value.every((ordinal) => Number.isSafeInteger(ordinal))) return null;
  return Object.freeze([...(outcome.value as number[])]);
}

// ---------------------------------------------------------------------------------------------------------------
// 閉じる・隠す（NO-2。設計書 3.2・3.4）
// ---------------------------------------------------------------------------------------------------------------

/** 閉じる押下の決まり（設計書 3.2）。 */
export const NOTIFICATION_DISMISSAL_LIMITS = Object.freeze({
  /** 1 回の読み込み（ページ・ビューポート・幅）で押す閉じるボタンの最大数（枠ごとに 1 回）。操作さがしの押す数とは別に数える。 */
  maxPressesPerPage: 3,
  // RB-9: 押した後に枠（閉じるボタン）が消えるのを待つ最大の時間と、消えたかを確かめる間隔は、観察の窓の一式の `notification`（差し込みは `observationWindows`）。
  /** 1 回の押下（click）の期限（ms）。 */
  pressTimeoutMs: 2_000,
  /** 枠の読み取り・隠す処理の期限（ms）。 */
  readTimeoutMs: 5_000,
});

/** 押下の後、要素がまだ見えるか（isolated world で読む。文書から外れたときと、見えないときは false）。 */
const isStillVisibleInPage = (element: Element, options: CheckVisibilityOptions): boolean => {
  if (!Node.prototype.contains.call(document, element)) return false;
  if (!Element.prototype.checkVisibility.call(element, options)) return false;
  const rect = Element.prototype.getBoundingClientRect.call(element);
  return rect.width > 0 && rect.height > 0;
};

/**
 * 閉じられない枠を CSS で隠す（設計書 3.4。`visibility: hidden` と `pointer-events: none` を、その要素の style に付ける）。AUD-2（5.2）: 隠したら、そのときの
 * 画面の幅と文書のスクロールの位置を返す（隠せなければ null）。
 */
const hideFrameInPage = composeInPage((R: StandardReaders, element: Element): NotificationFrameHiddenAt | null => {
  if (!(element instanceof HTMLElement)) return null;
  const style: unknown = R.standardGetter<CSSStyleDeclaration>(HTMLElement.prototype, 'style')(element);
  if (!(style instanceof CSSStyleDeclaration)) return null;
  CSSStyleDeclaration.prototype.setProperty.call(style, 'visibility', 'hidden', 'important');
  CSSStyleDeclaration.prototype.setProperty.call(style, 'pointer-events', 'none', 'important');
  const root = R.documentProperty<Element>('documentElement');
  return {
    viewportWidth: R.standardGetter<number>(Element.prototype, 'clientWidth')(root),
    // isolated world の window で読む（ページの JS は書き換えられない）。
    scrollX: window.scrollX,
    scrollY: window.scrollY,
  };
});

/** REV-AUD2 の M-2: 今の画面の幅と文書のスクロールの位置（読むだけ。隠すときの値と同じ読み方）。 */
const readViewportPositionInPage = composeInPage((R: StandardReaders): NotificationFrameHiddenAt => ({
  viewportWidth: R.standardGetter<number>(Element.prototype, 'clientWidth')(R.documentProperty<Element>('documentElement')),
  scrollX: window.scrollX,
  scrollY: window.scrollY,
}));

/** 読んだ画面の幅とスクロールの位置（形が違えば null）。 */
const viewportPositionOf = (outcome: { readonly status: 'READ'; readonly value: unknown } | { readonly status: 'FAILED' }): NotificationFrameHiddenAt | null => {
  if (outcome.status !== 'READ' || !isRecord(outcome.value)) return null;
  const { viewportWidth, scrollX, scrollY } = outcome.value;
  return typeof viewportWidth === 'number' && typeof scrollX === 'number' && typeof scrollY === 'number'
    ? Object.freeze({ viewportWidth, scrollX, scrollY })
    : null;
};

/** 閉じる処理の途中の結果を受け取る入れ物（fix round 2。外側の期限で打ち切ったときも、押した数と押した枠を残すため）。 */
export interface NotificationDismissalProgress {
  current: NotificationOverlayEvidence | null;
}

/** 閉じる処理の指定。 */
export interface NotificationDismissalOptions {
  /** 処理の期限（`Date.now()` の絶対時刻）。過ぎたら、残りの枠を押さず、隠さない。 */
  readonly deadlineAtMs: number;
  /**
   * fix round 2（設計書 3.2.1 の 1〜3）・fix round 3（3.2.2 の 1・2）: 押す期間の扱い（Guard に伝える）。どちらも、最初に押すか隠す直前に始める。`AUDIT` は
   * Context を閉じるまで、`DISCOVERY` は凍結（`activateInteractionFreeze`）まで続く。Guard の付いていない page では押さず、隠さない。
   */
  readonly pressMode: NotificationPressMode;
  /**
   * この Run（このビューポートの種類）の見た枠の digest の覚え（設計書 3.3。`firstSeen` を決める）。枠を覚えるときに呼び、初めての digest なら記録して真、
   * 見た digest なら偽を返す（PERF-03 の S7: 判定と記録を 1 つの同期の呼び出しにし、同時に動くほかの点検と共有しても、同じ枠を初めてとするのは 1 回）。
   * 省略すると、どの枠も初めてとして扱う。
   */
  readonly claimSeenDigest?: (digest: string) => boolean;
  /** 閉じる（隠す）前に、押すか隠す枠のうち初めての枠があるときだけ呼ぶ（設計書 3.3。閉じる前の layout を測るため）。 */
  readonly beforeFirstDismissal?: () => Promise<void>;
  /**
   * AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.2）: 最初の枠を隠す直前に 1 回だけ呼ぶ（隠す前の画面の画像を撮るため。読み込みは
   * しない）。隠す枠がなければ呼ばない。失敗しても隠す処理は続ける。
   */
  readonly beforeFirstHide?: () => Promise<void>;
  /** fix round 2（設計書 3.2.1 の 6）: 途中の結果を、押すたびと隠すたびに書く入れ物。 */
  readonly progress?: NotificationDismissalProgress;
  /** RB-9: 観察の窓の一式（テストだけが差し込む。省略は本番の値）。 */
  readonly observationWindows?: ObservationWindows | undefined;
  /**
   * REV-SD の I-1: 押す・隠す直前に、画面がまだ点検の範囲の中かを見る口（偽なら、残りの枠を押さず、隠さない）。省略は見ない。
   */
  readonly inAuditScope?: (() => boolean) | undefined;
}

/**
 * 押す前に決まる、隠す理由（純粋。設計書 3.4）。`CLOSE_BUTTON_DISABLED` と、閉じるボタンがなく描く面が閾値を超える枠。AUD-2（5.1）: 閉じるボタンのないモーダルの
 * 小窓は、背景を塞ぐ普通のモーダルなので、閉じられない枠にしない（隠さず、指摘にもしない）。
 */
export const hiddenReasonBeforePressOf = (
  frame: Pick<NotificationFrame, 'status' | 'surfaceAreaRatio'> & { readonly modal?: boolean },
): NotificationFrameHiddenReason | null => {
  if (frame.status === 'CLOSE_BUTTON_DISABLED') return 'CLOSE_BUTTON_DISABLED';
  if (frame.status === 'NO_CLOSE_BUTTON' && frame.modal !== true && frame.surfaceAreaRatio !== null
    && frame.surfaceAreaRatio > NOTIFICATION_OVERLAY_LIMITS.maxViewportAreaRatio) {
    return 'NO_CLOSE_BUTTON';
  }
  return null;
};

/**
 * 閉じるボタンを押す枠の状態（設計書 3.1 の 4 の改訂。NO-2 fix round 1）: 押せる閉じるボタンのある枠は、全面のモーダル（`TOO_LARGE`）も押す。面積の閾値は、
 * 閉じるボタンのない枠を閉じられない枠に数えるか（`hiddenReasonBeforePressOf`）の判断だけに使う。
 */
const PRESSED_STATUSES: ReadonlySet<NotificationFrameStatus> = new Set<NotificationFrameStatus>(['DISMISSIBLE', 'TOO_LARGE']);
const isPressedStatus = (status: NotificationFrameStatus): boolean => PRESSED_STATUSES.has(status);

/** 読めなかったときの Evidence。 */
const UNREADABLE_OVERLAY: NotificationOverlayEvidence = Object.freeze({
  readStatus: 'FAILED', frames: Object.freeze([]), pressCount: 0, navigated: false, truncated: false,
});

// ---------------------------------------------------------------------------------------------------------------
// RB-9（再構築の設計書 3 章。案 2 章の 7）: 閉じる輪の純粋な手伝い（枠を覚える・押す枠を選ぶ）と、口と時計を差し込める輪（`dismissNotificationFramesWith`）。
// ---------------------------------------------------------------------------------------------------------------

/** 1 つの枠の、閉じる処理の途中の事実（枠の要素の番号 `id` ごと）。 */
interface DismissalFrame {
  readonly id: number;
  readonly digest: string;
  readonly status: NotificationFrameStatus;
  readonly firstSeen: boolean;
  readonly pressed: boolean;
  readonly dismissed: boolean;
  readonly hidden: boolean;
  readonly hiddenReason: NotificationFrameHiddenReason | null;
  readonly modal: boolean;
  readonly hiddenAt: NotificationFrameHiddenAt | null;
  readonly frameElement: IsolatedElementReference;
}

type ReadFrames = Extract<NotificationFramesOutcome, { readonly status: 'READ' }>;

/** 押すか隠す枠か（押す前に決まる）。 */
const isActedFrame = (frame: Pick<NotificationFrame, 'status' | 'surfaceAreaRatio' | 'modal'>): boolean =>
  isPressedStatus(frame.status) || hiddenReasonBeforePressOf(frame) !== null;

/** 読んだ枠を覚える（読み直しで初めて見えた枠は、押すか隠す枠だけを足す。閉じた枠の外側に残った、閉じるボタンのない透明な入れ物などは足さない）。 */
const rememberFrames = (
  known: readonly DismissalFrame[],
  outcome: ReadFrames,
  initial: boolean,
  isFirstSeen: (digest: string) => boolean,
): DismissalFrame[] => {
  const frames = [...known];
  for (const frame of outcome.frames) {
    const id = frame.frameElement.backendNodeId;
    const at = frames.findIndex((known) => known.id === id);
    const known = frames[at];
    if (known !== undefined) {
      frames[at] = Object.freeze({ ...known, frameElement: frame.frameElement });
      continue;
    }
    if (!initial && !isActedFrame(frame)) continue;
    frames.push(Object.freeze({
      id, digest: frame.digest, status: frame.status, firstSeen: isFirstSeen(frame.digest),
      pressed: false, dismissed: false, hidden: false, hiddenReason: hiddenReasonBeforePressOf(frame), modal: frame.modal, hiddenAt: null,
      frameElement: frame.frameElement,
    }));
  }
  return frames;
};

/**
 * 次に押す枠（純粋）。押せる状態で閉じるボタンがあり、覚えた枠のうち、まだ押していない枠。fix round 6: 押せなかった（試した）枠は、もう選ばない（期限まで
 * 押し直さない）。
 */
const nextPressTargetOf = (
  known: readonly DismissalFrame[],
  current: ReadFrames,
  attempted: ReadonlySet<number>,
): Readonly<{ frameId: number; closeButton: IsolatedElementReference }> | null => {
  const target = current.frames.find((frame) => isPressedStatus(frame.status) && frame.closeButtonElement !== null
    && known.find((candidate) => candidate.id === frame.frameElement.backendNodeId)?.pressed !== true
    && !attempted.has(frame.frameElement.backendNodeId));
  const closeButton = target?.closeButtonElement ?? null;
  if (target === undefined || closeButton === null || !known.some((candidate) => candidate.id === target.frameElement.backendNodeId)) return null;
  return { frameId: target.frameElement.backendNodeId, closeButton };
};

/**
 * 閉じる輪が頼むページの操作（RB-9。本物は `notificationDismissalPortOf(page)`、テストは偽の口）。どれも例外を投げない。期限は絶対時刻。
 */
export interface NotificationDismissalPort {
  /** 枠を読み、見分ける（読めなければ `FAILED`）。 */
  readFrames(deadlineAtMs: number): Promise<NotificationFramesOutcome>;
  /** 押す期間を始める（Guard の付いていない page では始められない）。 */
  beginPressPeriod(mode: NotificationPressMode): boolean;
  /** 押す期間に Guard が見た main frame の移動とポップアップの数（同じ文書の中の移動は数えない）。 */
  blockedNavigations(): number;
  /** 閉じるボタンを押す。押せたか。 */
  pressCloseButton(closeButton: IsolatedElementReference, deadlineAtMs: number): Promise<boolean>;
  /** 閉じるボタンが見えなくなったか（読めなければ偽）。 */
  isGone(backendNodeId: number, deadlineAtMs: number): Promise<boolean>;
  /** 枠を CSS で隠す。隠せたら、そのときの画面の幅とスクロールの位置（AUD-2。隠せなければ null）。 */
  hideFrame(backendNodeId: number, deadlineAtMs: number): Promise<NotificationFrameHiddenAt | null>;
  /** REV-AUD2 の M-2: 今の画面の幅とスクロールの位置（隠す前の画像を撮る部品が先頭へ移す前に読む。読めなければ null）。 */
  readViewportPosition(deadlineAtMs: number): Promise<NotificationFrameHiddenAt | null>;
}

/** 本物の口（Playwright の page。押す期間と移動の数は、その Context の Guard に頼む）。 */
export const notificationDismissalPortOf = (page: Page): NotificationDismissalPort => Object.freeze({
  readFrames: async (deadlineAtMs: number) => {
    try {
      return await readNotificationFrames(page, deadlineAtMs);
    } catch {
      return { status: 'FAILED' } as const;
    }
  },
  beginPressPeriod: (mode: NotificationPressMode) => beginNotificationPress(page, mode),
  blockedNavigations: () => notificationPressNavigationsOf(page),
  pressCloseButton: (closeButton: IsolatedElementReference, deadlineAtMs: number) => pressCloseButton(page, closeButton, deadlineAtMs),
  isGone: async (backendNodeId: number, deadlineAtMs: number) => {
    const visible = await readElementInIsolatedWorld(page, backendNodeId, isStillVisibleInPage, VISIBILITY_CHECK_OPTIONS, deadlineAtMs);
    return visible.status === 'READ' && visible.value === false;
  },
  hideFrame: (backendNodeId: number, deadlineAtMs: number) => hideFrame(page, backendNodeId, deadlineAtMs),
  readViewportPosition: async (deadlineAtMs: number) => {
    try {
      return viewportPositionOf(await readInIsolatedWorld(page, readViewportPositionInPage, null, deadlineAtMs));
    } catch {
      return null;
    }
  },
});

/**
 * 通知の枠を見分け、閉じるボタンを押して閉じ、閉じられない枠を CSS で隠す（設計書 3.2・3.2.1・3.4）。例外を投げない。
 * - 押すのは `DISMISSIBLE` と `TOO_LARGE`（閉じるボタンのある全面のモーダル。fix round 1）の枠の閉じるボタンで、枠ごとに 1 回、全部で `maxPressesPerPage` 回まで。
 *   fix round 2（3.2.1 の 6）: 押すたびに枠を読み直し、まだ押していない枠（枠の要素の番号で見分ける）を押す。
 * - 押す期間（押す直前から、消えるのを待つ時間 `dismissWaitMs` の終わりまで）は、Guard に伝える（3.2.1 の 1〜3。`pressMode`）。Guard の付いていない page では押さない。
 *   消えるのを待つ時間の終わりまで、押す期間を続ける（遅れて動く送信と移動も、その間なら押す期間の決まりで扱う。M-2）。
 * - 押した後、待つ時間の後に閉じるボタンが残っていれば `NOT_DISMISSED` として隠す。`CLOSE_BUTTON_DISABLED` の枠と、閉じるボタンがなく描く面がビューポートの閾値を
 *   超える枠は、押さずに隠す。
 * - 押す期間に main frame の移動を試みたら（Guard が数える。見るだけの点検では止めない）、`navigated` を真にし、残りの枠を押さず、隠さない。
 * 値・URL・画面の path は記録しない（枠の識別は digest だけ）。
 */
export function dismissNotificationFrames(page: Page, options: NotificationDismissalOptions): Promise<NotificationOverlayEvidence> {
  // REV-SD の I-1: 口を渡さなければ、その page の範囲の見張り（`watchAuditScope`。操作さがし・READ の確かめの 1 画面）を見る。
  const inAuditScope = options.inAuditScope ?? (() => isPageInAuditScope(page));
  return dismissNotificationFramesWith(notificationDismissalPortOf(page), { ...options, inAuditScope }, SYSTEM_CLOCK);
}

/**
 * 閉じる輪（RB-9。口と時計を差し込める）。途中の結果は `progress` に書き、見た枠の digest を `claimSeenDigest` で覚える。例外を投げない（閉じる前の測りの失敗も、
 * 呼ぶ側が記録する）。
 * - fix round 3（設計書 3.2.2 の 1・2）: 押す期間は、最初に押すか隠す直前に始める。見るだけの点検は Context を閉じるまで、操作さがしは凍結まで続ける（終えない）。
 * - fix round 3（3.2.2 の 4・5）: 移動を試みたかは、押す期間に Guard が見た main frame の移動とポップアップの数で見る（同じ文書の中の移動は数えない）。
 */
export async function dismissNotificationFramesWith(
  port: NotificationDismissalPort,
  options: NotificationDismissalOptions,
  clock: Pick<Clock, 'now' | 'sleep'>,
): Promise<NotificationOverlayEvidence> {
  const { deadlineAtMs } = options;
  const limits = NOTIFICATION_DISMISSAL_LIMITS;
  const windows = observationWindowsOrProduction(options.observationWindows).notification;
  const within = (timeoutMs: number): number => deadlineWithinTimeoutAtMs(deadlineAtMs, timeoutMs, clock);
  const first = await port.readFrames(within(limits.readTimeoutMs));
  if (first.status !== 'READ') {
    return UNREADABLE_OVERLAY;
  }
  // PERF-03 の S7: この呼び出しで初めてとした digest（同じ呼び出しの中では、同じ digest の枠も初めてのまま。前は呼び出しの始めの写しで決めていた）。見たかの
  // 判定と記録は、枠を覚えるときの 1 つの同期の呼び出し（`claimSeenDigest`）。
  const firstSeenHere = new Set<string>();
  const isFirstSeen = (digest: string): boolean => {
    if (firstSeenHere.has(digest)) return true;
    if (options.claimSeenDigest?.(digest) === false) return false;
    firstSeenHere.add(digest);
    return true;
  };
  let frames = rememberFrames([], first, true, isFirstSeen);
  // 閉じる（隠す）前に、押すか隠す枠のうち初めての枠があるときだけ測る（設計書 3.3。閉じる前の layout）。
  if (options.beforeFirstDismissal !== undefined && first.frames.some((frame) => isActedFrame(frame) && firstSeenHere.has(frame.digest))) {
    try {
      await options.beforeFirstDismissal();
    } catch {
      // 閉じる前の測りに失敗しても、閉じる処理は続ける（測りの失敗は呼ぶ側が記録する）。
    }
  }

  let pressCount = 0;
  let truncated = first.truncated;
  let moved = false;
  let pressPeriodStarted = false;
  const attempted = new Set<number>();
  const update = (id: number, change: Partial<DismissalFrame>): void => {
    frames = frames.map((frame) => (frame.id === id ? Object.freeze({ ...frame, ...change }) : frame));
  };
  const evidence = (): NotificationOverlayEvidence => Object.freeze({
    readStatus: 'READ',
    frames: Object.freeze(frames.map(({ digest, status, pressed, dismissed, hidden, hiddenReason, firstSeen, modal, hiddenAt }) =>
      Object.freeze({
        digest, status, pressed, dismissed, hidden, hiddenReason, firstSeen,
        // AUD-2: モーダルの小窓は隠さず、開いたまま点検した印を残す。隠した枠は、そのときの幅とスクロールを残す。
        ...(modal && !dismissed ? { keptOpen: true as const } : {}),
        ...(hidden && hiddenAt !== null ? { hiddenAt: Object.freeze({ ...hiddenAt }) } : {}),
      }))),
    pressCount,
    navigated: moved,
    truncated,
  });
  const publish = (): NotificationOverlayEvidence => {
    const current = evidence();
    if (options.progress !== undefined) options.progress.current = current;
    return current;
  };
  publish();
  const navigationsBefore = port.blockedNavigations();
  const refreshMoved = (): boolean => (moved ||= port.blockedNavigations() > navigationsBefore);
  const startPressPeriod = (): boolean => (pressPeriodStarted ||= port.beginPressPeriod(options.pressMode));
  /** 押した後、閉じるボタンが消えるのを待つ時間の終わりまで見る（消えた後も終わりまで待ち、遅れて動く移動を見分ける）。移動を試みたら、消えなかったとする。 */
  const watchPressed = async (buttonId: number, windowEndsAtMs: number): Promise<boolean> => {
    let gone = false;
    while (!refreshMoved()) {
      gone = await port.isGone(buttonId, Math.max(clock.now() + 1, windowEndsAtMs));
      if (gone || refreshMoved() || clock.now() + windows.dismissPollIntervalMs > windowEndsAtMs) break;
      await clock.sleep(windows.dismissPollIntervalMs);
    }
    if (refreshMoved()) return false;
    await clock.sleep(Math.max(0, windowEndsAtMs - clock.now()));
    return gone;
  };

  let current: NotificationFramesOutcome = first;
  while (pressCount < limits.maxPressesPerPage && !moved && clock.now() < deadlineAtMs && current.status === 'READ') {
    const target = nextPressTargetOf(frames, current, attempted);
    // 押す期間を始めてから押す（Guard がなければ押さない）。REV-SD の I-1: 範囲の外へ移った画面では押さない。
    if (target === null || options.inAuditScope?.() === false || !startPressPeriod()) break;
    const windowEndsAtMs = within(windows.dismissWaitMs);
    const pressed = await port.pressCloseButton(target.closeButton, within(limits.pressTimeoutMs));
    attempted.add(target.frameId);
    let dismissed = false;
    if (pressed) {
      pressCount += 1;
      update(target.frameId, { pressed: true });
      publish();
      dismissed = await watchPressed(target.closeButton.backendNodeId, windowEndsAtMs);
      update(target.frameId, { dismissed });
    }
    // fix round 6: 押せなかった枠と、待つ時間の後も残った枠は、閉じられない枠（`NOT_DISMISSED`）として隠す対象にする（押した数には、押せた枠だけを数える）。
    if (!dismissed && !refreshMoved()) update(target.frameId, { hiddenReason: 'NOT_DISMISSED' });
    publish();
    // 移動を試みたら、残りの枠を押さず、隠さない。
    if (refreshMoved()) break;
    current = await port.readFrames(within(limits.readTimeoutMs));
    if (current.status === 'READ') {
      frames = rememberFrames(frames, current, false, isFirstSeen);
      truncated ||= current.truncated;
    }
    publish();
  }
  // 閉じられない枠を隠す（移動を試みた後は、隠さない）。読み直した後の、同じ要素の参照を使う。隠す処理も、押す期間の中で行う（3.2.2 の 2。始められなければ隠さない）。
  // AUD-2（5.1）: モーダルの小窓は隠さない（開いたまま点検する）。5.2: 最初に隠す直前に 1 回だけ、隠す前の画面を撮る口を呼ぶ。
  if (!refreshMoved()) {
    let captured = false;
    // REV-AUD2 の M-2: 撮影の部品が先頭へ移す前の位置（撮るときだけ読む）。隠したときの記録は、この位置にする。
    let positionBeforeCapture: NotificationFrameHiddenAt | null = null;
    for (const frame of frames) {
      if (frame.hiddenReason === null || frame.modal || clock.now() >= deadlineAtMs || options.inAuditScope?.() === false || !startPressPeriod()) continue;
      if (!captured && options.beforeFirstHide !== undefined) {
        captured = true;
        positionBeforeCapture = await port.readViewportPosition(within(limits.readTimeoutMs));
        try {
          await options.beforeFirstHide();
        } catch {
          // 隠す前の画像を撮れなくても、隠す処理は続ける。
        }
      }
      const hiddenAt = await port.hideFrame(frame.frameElement.backendNodeId, within(limits.readTimeoutMs));
      update(frame.id, { hidden: hiddenAt !== null, hiddenAt: hiddenAt === null ? null : (positionBeforeCapture ?? hiddenAt) });
      publish();
    }
  }
  refreshMoved();
  return publish();
}

/** 閉じるボタンを押す（合図つきの位置の Locator で、確かめた要素だけを押す。押した後の読み込みを待たない）。押せたか。例外を投げない。 */
async function pressCloseButton(page: Page, reference: IsolatedElementReference, deadlineAtMs: number): Promise<boolean> {
  const path = reference.path;
  if (path === null) return false;
  try {
    const outcome = await withSignaledElements(page, [reference.backendNodeId], deadlineAtMs, async ([signal]) => {
      if (signal === undefined) return false;
      await page.locator(elementPathSelectorOf(path, signal)).click({
        timeout: Math.max(1, deadlineAtMs - SYSTEM_CLOCK.now()),
        noWaitAfter: true,
      });
      return true;
    });
    return outcome.status === 'DONE' && outcome.value;
  } catch {
    return false;
  }
}

/** 枠を CSS で隠す。隠せたら、そのときの画面の幅とスクロールの位置（形が違えば、隠せなかったものとして null）。 */
async function hideFrame(page: Page, backendNodeId: number, deadlineAtMs: number): Promise<NotificationFrameHiddenAt | null> {
  return viewportPositionOf(await readElementInIsolatedWorld(page, backendNodeId, hideFrameInPage, null, deadlineAtMs));
}

/** 操作さがしの、通知の枠の処理（落ち着きの待ちと、閉じる・隠す）に使う時間の上限（ms。RB-2: 観察の窓の一式の `notification`）。 */
export const DISCOVERY_NOTIFICATION_BUDGET_MS = PRODUCTION_OBSERVATION_WINDOWS.notification.discoveryBudgetMs;

/**
 * DEF-210（設計書 3.2）: 操作さがしの画面で、発見の読み取り（凍結）の前に、落ち着くのを待ってから（通知の枠の集合が 2 回続けて同じになるまで。発見の落ち着きの
 * 待ちと同じ部品 `waitForDiscoverySettled`）、通知の枠を閉じる（閉じられない枠は隠す）。閉じる押下は、操作さがしの押す数とは別に数える（ここでは数えない）。
 * 押した後のサイトの送信は、その Context の Guard が、今の段の判定で扱う。例外を投げない。
 */
export async function settleAndDismissNotificationFrames(
  page: Page,
  options: { readonly requestCounter: QuietSource; readonly settlePolicy?: DiscoverySettlePolicy | undefined },
): Promise<NotificationOverlayEvidence> {
  const deadlineAtMs = deadlineWithinTimeoutAtMs(undefined, DISCOVERY_NOTIFICATION_BUDGET_MS);
  try {
    await waitForDiscoverySettled(options.requestCounter, async (readDeadlineAtMs) => {
      const outcome = await readNotificationFrames(page, readDeadlineAtMs);
      return outcome.status === 'READ' ? outcome.frames.map((frame) => `${frame.digest}:${frame.status}`) : null;
    }, options.settlePolicy ?? DISCOVERY_SETTLE_POLICY);
  } catch {
    // 落ち着きを待てなくても、閉じる処理は試す（読めなければ何もしない）。
  }
  return dismissNotificationFrames(page, { deadlineAtMs, pressMode: 'DISCOVERY' });
}
