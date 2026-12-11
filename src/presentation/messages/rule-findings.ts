/**
 * Rule が組む Finding の文（`src/audit/*-rules.ts` が使う。HTML の報告・CLI・ChatGPT 用のバンドルは、Finding の文として、そのまま出す）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';

/**
 * BN-c（設計書 `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.3）: レスポンシブの幅の確認から作った layout の指摘の文（Rule の文の頭に、確かめた幅を
 * 付ける）。`widthText` は書式（`formatPixels`）にかけた幅。文を組むのは layout の Rule（`src/audit/layout-rules.ts`）で、幅の読み込みと指摘を結び付ける判定
 * （`src/report/beaksight-block-relation.ts`）も、この関数で頭の文を作って照らす（文の形を 1 か所にする）。
 */
export const stressWidthFindingMessageText = (widthText: string, message: string): string => `レスポンシブの幅 ${widthText} の確認で、${message}`;

/**
 * DEF-210（設計書 `2026-11-06-beaksight-notification-overlay-design.md` 3.6）: 通知の枠を閉じた（隠した）ビューポートの知らせの文（Rule
 * `NOTIFICATION_HANDLED_BEFORE_AUDIT` の Finding の文。HTML レポート・CLI・ChatGPT 用バンドルは、Finding の文として、そのまま出す）。値・URL・枠の文言を入れない。
 */
export const NOTIFICATION_OVERLAY_TEXT = deepFreeze({
  /** 知らせの Rule の短い説明。 */
  handledPlain: '点検の前に、ページの通知の枠を閉じたか、隠しました。',
  /** 閉じた枠だけがあった。 */
  dismissed: '通知の枠を閉じて点検しました。',
  /** 隠した枠だけがあった。 */
  hidden: '通知の枠を隠して点検しました。',
  /** 閉じた枠と隠した枠の両方があった。 */
  dismissedAndHidden: '通知の枠を閉じて（隠して）点検しました。',
  /**
   * RVP-3（設計書 `2026-11-24-beaksight-review-pending-evidence-design.md` 2.4）: 閉じられない枠の指摘の文に足す、隠した所（主の読み込み・幅の走査の幅）の文。
   * 所は、読み込んだ順（主の読み込みが先、幅の順）。
   */
  hiddenAt: (places: readonly string[]): string => `点検のために、${places.join('と、')}で、その枠を隠しました。`,
  /** RVP-3: 主の読み込みの所の名前。 */
  primaryPlace: '最初に開いた画面',
  /** RVP-3: 幅の走査の幅の所の名前（幅は書いた形の値）。 */
  stressWidthPlace: (widthText: string): string => `幅 ${widthText} の確認`,
} as const);

/**
 * AUD-4d: フォーカスまで隠す要素の Rule（`FOCUSED_CONTROL_HIDDEN`）の文。`plain` は報告の本文のやさしい文、`message` は Rule の文（記録の段とバンドル）、`reasons` は
 * 隠れたままの理由（`src/audit/focus-check.ts` の `FOCUS_CHECK_HIDDEN_OUTCOMES`）ごとの文。
 */
export const FOCUSED_CONTROL_HIDDEN_TEXT = deepFreeze({
  plain: 'キーボードで移ったときにも、画面に出てこない部品があります。キーボードだけで使う人が、押せないことがあります。',
  message: (selector: string, reason: string): string => `画面の外に置いた要素 ${selector} に、フォーカスを当てても${reason}。`,
  reasons: {
    OUTSIDE_VIEWPORT: '画面の中に出てきません',
    NOT_VISIBLE: '見えるようになりません',
    NOT_HITTABLE: 'ほかの要素の下にあり、押せません',
  },
  /** AUD-3（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 6.2 の 2）: 項目の種別が循環の守り（`GUARD`）の指摘の文に足す文。 */
  guardNote: 'キーボードの移動を小窓の中で回すために置く、見えない守りの部品の可能性があります。',
  /** AUD-3（6.2 の 5）: 画面の先頭から Tab のキーで移ると、届いて見える項目の指摘の文に足す文。 */
  tabShownNote: '画面の先頭から Tab のキーで移ったときは、画面に出てきます。',
  /** AUD-3（6.2 の 5）: 画面の先頭から Tab のキーで移っても届かない項目の指摘の文に足す文。 */
  tabUnreachedNote: '画面の先頭から Tab のキーで移っても、この部品には届きません。',
  /**
   * RVP-1（設計書 `2026-11-24-beaksight-review-pending-evidence-design.md` 2.2）: 通常の Tab の確かめのない項目の、ほかの要素の下にあった指摘の文（「押せません」と
   * 言い切らず、直の focus の事実だけ）。
   */
  directNotHittableMessage: (selector: string): string => `画面の外に置いた要素 ${selector} に、直にフォーカスを当てたとき、ほかの要素の下にありました。`,
  /** RVP-1: 通常の Tab の確かめのない項目の指摘の文に足す文。 */
  tabUncheckedNote: '画面の先頭から Tab のキーで移ったときは、確かめていません。',
  /** RVP-1: 前面の窓を開いたまま、Tab で背後の要素へ移った項目の指摘の文に足す文。 */
  frontWindowTabNote: '前面の窓を開いたまま、Tab で背後の要素へ移ります。',
} as const);

/**
 * FRET（設計書 `2026-11-24-beaksight-dialog-focus-return-design.md` 1.4）: 窓を開くボタンを押して窓を閉じた後のフォーカスの戻り先の 3 つの Rule の文。`plain` は
 * 報告の本文のやさしい文、`*Message` は Rule の文（記録の段とバンドル）。
 */
export const DIALOG_FOCUS_TEXT = deepFreeze({
  notReturnedPlain: '開いた窓を閉じた後、キーボードの位置が、窓を開いたボタンに戻らない所があります。キーボードだけで使う人が、どこにいるか分からなくなります。',
  notMovedPlain: '窓を開いても、キーボードの位置が窓の中へ移らない所があります。キーボードだけで使う人が、窓を使えないことがあります。',
  notClosablePlain: 'キーボードでは閉じられない窓があります。キーボードだけで使う人が、窓から出られないことがあります。',
  /** 閉じた後のフォーカスが、ボタンに戻らなかった（`destination` は行き先の文）。 */
  notReturnedMessage: (selector: string, destination: string): string =>
    `ボタン ${selector} で開いた窓を Esc などで閉じた後、フォーカスがボタンに戻らず、${destination}。`,
  /** 行き先が、ほかの要素。 */
  otherDestination: (selector: string): string => `${selector} へ移ります`,
  /** 行き先が、ページの全体（body）。 */
  bodyDestination: 'ページの全体（body）に落ちます',
  notMovedMessage: (selector: string): string => `ボタン ${selector} で窓を開いても、フォーカスが窓の中へ移りません。`,
  notClosableMessage: (selector: string): string => `ボタン ${selector} で開いた窓は、Esc でも、窓の中の閉じるボタンでも閉じられません。`,
  /** Esc では閉じず、窓の中の閉じるボタンで閉じた窓の指摘の文に足す文。 */
  closeButtonOnlyNote: 'この窓は Esc では閉じず、窓の中の閉じるボタンで閉じました。',
} as const);

/**
 * EV-1（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.1）: 色差の指摘（`COLOR_CONTRAST_VIOLATION`）の文に足す、色から計算した比と基準の文。比は
 * 切り捨てて書いた値（`formatRatioFloor`）、基準は axe の基準の値（`4.5:1` の `:1` を除いた形）。
 */
export const CONTRAST_RATIO_TEXT = deepFreeze({
  message: (ratio: string, criterion: string): string => `文字と背景のコントラスト比は ${ratio}（基準 ${criterion}）で、基準に届いていません。`,
} as const);

/**
 * AUD-3c: 固定の要素の重なりの区分（`src/audit/fixed-overlap-classes.ts` の `FIXED_OVERLAP_CLASSES`）ごとの、指摘の文言の後に足すやさしい文。区分のコードは文に
 * 出さない。Finding にしない区分（幾何だけ・モーダル・スクロールで見える）の文は、Finding の文言には使わない（区分の一覧と同じ鍵を持つための行）。
 */
export const FIXED_OVERLAP_TEXT = deepFreeze({
  RENDER_AND_POINTER: '部品が下の内容を隠していて、そこを押すこともできません。',
  POINTER_ONLY: '部品は透明で内容は見えますが、そこを押しても下の内容に届きません。',
  RENDER_ONLY: '部品が下の内容を隠しています（押すことはできます）。',
  GEOMETRY_ONLY: '部品の枠が重なっているだけで、内容は見えていて、押すこともできます。',
  MODAL: '開いた確認の画面（モーダル）が、ほかの内容の上にあります。',
  SCROLL_REVEALABLE: 'ページを動かせば、隠れた内容を見ることができます。',
} as const);

/** AUD-5（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 8.1）: 画像の上に意図して置いた押せる部品の候補の、重なりの指摘の文に足す文。 */
export const ELEMENT_OVERLAP_TEXT = deepFreeze({
  intendedPlacementNote: '画像の上に、編集などのボタンを重ねて置いた、意図した配置の候補です。',
} as const);

/** AUD-5（8.2）: 同じ作りの画面どうしで題名が同じ指摘の文に足す文。 */
export const DUPLICATE_PAGE_TITLE_TEXT = deepFreeze({
  sameTemplateNote: '同じ作りの画面で、中のデータだけが違うページの可能性があります。',
} as const);

/**
 * AUD-8（4-3）: 見た目だけ無効な色差の要素の、指摘の文に足す事実。AUD-6（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 9.2。S-09）:
 * `cursor: not-allowed` だけの要素は、見た目の指定の事実の記録にする（実際に押せないかは確かめていない）。
 */
export const DISABLED_STATE_TEXT = deepFreeze({
  notExposedNote: 'この要素は見た目は無効（押せない形）ですが、無効の状態を支援技術に伝えていません（disabled・aria-disabled・inert がありません）。',
  cursorOnlyNote: 'この要素には、押せない形を示す見た目の指定があります（実際に押せないかは確かめていません）。',
  /**
   * RVP-4（設計書 `2026-11-24-beaksight-review-pending-evidence-design.md` 2.5）: 名前の規則の対象が無効（`disabled`・`aria-disabled="true"`。AX の無効の状態）の
   * ときに足す文（有効の状態は作らない）。
   */
  nameRuleDisabledNote: '無効の状態で見つけました（有効の状態は確かめていません）。',
} as const);

/** RVP-5（設計書 `2026-11-24-beaksight-review-pending-evidence-design.md` 2.6）: 同じ id の指摘（`DUPLICATE_ELEMENT_ID`）の文に足す文。 */
export const DUPLICATE_ELEMENT_ID_TEXT = deepFreeze({
  /** その id を参照する要素が、ページの中に 1 つもないときに足す。 */
  unreferencedNote: 'この id を参照する要素（ラベル・説明・ページの中のリンクなど）は、ページの中にありません。',
} as const);

/** AUD-6（9.4。S-11）: 性能の指摘の文に足す、1 回の測りの文（測り直しはしない）。 */
export const PERFORMANCE_SINGLE_MEASUREMENT_TEXT = deepFreeze({
  note: '1 回の測りです（測り直していないので、たまたまの遅れのこともあります）。',
} as const);

/** EV-2: 押下を捕まえる区分でも「押せません」と言えない覆い（見出しなど読む対象・測り直しで確かめられない組）の文。 */
export const FIXED_OVERLAP_READ_TARGET_TEXT = deepFreeze({
  RENDER_AND_POINTER: '部品が下の内容を隠しています。',
  POINTER_ONLY: '部品は透明で、下の内容は見えています。',
} as const);

/** EV-2: 動かして測り直した覆いの区分（`FIXED_OCCLUSION_REVEAL_OUTCOMES`）ごとの文。 */
export const FIXED_OCCLUSION_REVEAL_TEXT = deepFreeze({
  HIDDEN_AT_END: 'ページを最後まで動かしても、隠れたままです。',
  SCROLL_AVOIDABLE: 'ページを動かせば、隠れた内容を見ることができます。',
  INITIAL_ONLY: '初めの位置でだけ隠れ、ページを動かすと部品は消えます。',
} as const);
