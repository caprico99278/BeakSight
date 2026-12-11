/**
 * Run の結果のまとめの文（CLI・HTML の報告・ChatGPT 用のバンドル・画面が共に使う。数え方・証拠の足り方・監査の送信の扱い・計測の印）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import type { AuditSendPolicyName } from '../../core/audit-send-policy.js';
import { deepFreeze } from '../../core/immutable.js';
import { listText } from './common.js';

/** EV-5: 証拠の足り方の数の、利用者向けの短い言葉（HTML の件数の小節と CLI の結果の行。コードは出さない）。 */
export const EVIDENCE_SUFFICIENCY_TEXT = deepFreeze({
  heldLabel: '確かめを待つ問題',
  reasons: {
    TARGET_NOT_IN_IMAGE: '画像に写っていない',
    PAGE_NOT_READY: '画面の準備が終わっていない',
    NOT_OPERATED: '撮れなかった',
    EVIDENCE_MISMATCH: '記録と画像がずれた',
    PAGE_READINESS_UNKNOWN: '画面の準備ができたかが分からない',
  },
  imageLabel: '問題の場所が写った画像',
  uncollectedLabel: 'まだ見ていない画面',
  uncollectedViewports: 'デスクトップとモバイルの表示で数えると',
  /** S-12: 読み込めなかった画面（まだ見ていない画面とは分ける。0 なら出さない）。 */
  failedLabel: '読み込めなかった画面',
  /** S-12: 点検のための操作の記録（問題の数に入れない。0 なら出さない）。 */
  operationRecordLabel: '通知を閉じるなどの操作の記録',
} as const);

/** EV-5: 表示用モデルの証拠の足り方の数（`EvidenceSufficiencyView` と同じ形）。 */
export interface EvidenceSufficiencyCounts {
  readonly heldFindingCount: number;
  readonly heldByReason: Readonly<Record<keyof typeof EVIDENCE_SUFFICIENCY_TEXT.reasons, number>>;
  readonly targetImageJudgedCount: number;
  readonly targetInImageCount: number;
  readonly uncollectedPageCount: number;
  readonly uncollectedViewportCount: number;
  readonly failedPageCount: number;
}

/**
 * EV-5: 証拠の足り方の 2 行（確かめを待つ問題と、場所が写った画像の数。まだ見ていない画面の数）。HTML と CLI が同じ言葉で出す。`count` は件数の書式。理由は 0 件のものを
 * 出さない。S-12: 読み込めなかった画面の数と、点検のための操作の記録の数（表示用モデルの `operationRecordCount`）の行を、0 でないときだけ足す。
 */
export const evidenceSufficiencyEntries = (
  counts: EvidenceSufficiencyCounts,
  count: (value: number) => string,
  operationRecordCount: number,
): readonly { readonly label: string; readonly value: string }[] => {
  const text = EVIDENCE_SUFFICIENCY_TEXT;
  const reasons = (Object.keys(text.reasons) as (keyof typeof text.reasons)[])
    .filter((reason) => counts.heldByReason[reason] > 0)
    .map((reason) => `${text.reasons[reason]} ${count(counts.heldByReason[reason])}`);
  const image = `${text.imageLabel} ${count(counts.targetImageJudgedCount)}のうち ${count(counts.targetInImageCount)}`;
  return [
    { label: text.heldLabel, value: countWithDetailsText(count(counts.heldFindingCount), [...reasons, image]) },
    { label: text.uncollectedLabel, value: `${count(counts.uncollectedPageCount)}（${text.uncollectedViewports} ${count(counts.uncollectedViewportCount)}）` },
    ...(counts.failedPageCount > 0 ? [{ label: text.failedLabel, value: count(counts.failedPageCount) }] : []),
    ...(operationRecordCount > 0 ? [{ label: text.operationRecordLabel, value: count(operationRecordCount) }] : []),
  ];
};

// ---------------------------------------------------------------------------------------------------------------
// Run の要約（HTML レポートと CLI。C17a）
// ---------------------------------------------------------------------------------------------------------------

/**
 * Run の要約の文言（C17a）。HTML レポートの要約の節と、CLI の結果の行（`validate-config` と `run` の開始の行を含む）の、両方で使う。
 * HTML レポートだけで使う要約の文言は、`HTML_REPORT_TEXT.summary` に置く。CLI だけで使う文言は、`CLI_TEXT` に置く。
 */
export const RUN_SUMMARY_TEXT = deepFreeze({
  runStatus: 'Run の状態',
  target: '対象',
  startUrl: '開始の URL',
  coverageHeading: 'ページの網羅',
  coverage: {
    discovered: '発見したページ',
    audited: '監査したページ',
    partial: '一部未完了のページ',
    failed: '失敗したページ',
    skipped: 'スキップしたページ',
  },
  reasonsHeading: '未完了の理由',
  /**
   * L14（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6.1）: 利用者が上限・期限を指定していない（上限なし）ときの値。HTML・CLI・画面で共通
   * （`specifiedLimitText`）。
   */
  limitNotSpecified: '指定なし',
  /** サイトへの負荷の記録（`RunSummary.load`。サイトへの負荷の制御の設計書 3.1 の7、4.5）の、HTML の小節の見出しと CLI の行の名前。 */
  loadHeading: 'サイトへの負荷',
  /** 許可 Origin への要求（`load.requests.allowedOrigins`）。HTML の小節の項目と、CLI の負荷の行の項目。 */
  allowedOriginRequests: '許可 Origin への要求',
  /**
   * BeakSight の版（`RunSummary.toolVersion`）と Playwright の版（`environment.playwrightVersion`）の項目の名前（CCX-29。CC-039）。HTML の要約の
   * 節と実行の環境の小節の項目と、CLI の「版が違うので再開できない」の知らせの項目（`versionDifferenceText`）。
   */
  toolVersion: 'BeakSight の版',
  playwrightVersion: 'Playwright',
} as const);

/** ページの網羅の項目（`RUN_SUMMARY_TEXT.coverage` の鍵）。 */
export type PageCoverageItem = keyof typeof RUN_SUMMARY_TEXT.coverage;

/**
 * T44R2 の M-8: ページの網羅の項目の並び（HTML レポートの要約、CLI の結果の行、ChatGPT 用のバンドルの README の、どれもこの順）。並びはここの 1 か所だけに書く。
 */
export const PAGE_COVERAGE_ITEMS = Object.freeze(['discovered', 'audited', 'partial', 'failed', 'skipped'] as const) satisfies readonly PageCoverageItem[];

/** 1分あたりの最大（`RunLoadOriginRequests.peakPerMinute`）の短い名前。 */
const PEAK_PER_MINUTE_LABEL = '1分あたり最大';

/** 直近の1分の件数（`RunLoadRecentPerMinute`。サイトへの負荷の制御の設計書 4.8）の短い名前。 */
const RECENT_MINUTE_LABEL = '直近1分';

/** L14: 利用者が指定した上限・期限の値の書式。指定していなければ「指定なし」（`RUN_SUMMARY_TEXT.limitNotSpecified`）。HTML・CLI・画面で共通。 */
export const specifiedLimitText = (value: number | undefined, format: (value: number) => string): string =>
  (value === undefined ? RUN_SUMMARY_TEXT.limitNotSpecified : format(value));

/**
 * 件数に、補足の項目を括弧で添える（例: `12件（発見したページ 85件、上限 50件）`）。項目は、一覧の区切り（`listText`）で並べる。
 */
export const countWithDetailsText = (countText: string, details: readonly string[]): string => `${countText}（${listText(details)}）`;

/**
 * 要求の件数に、1分あたりの最大を添える（例: `3,400件（1分あたり最大 210件）`。サイトへの負荷の制御の設計書 4.5）。
 * 件数と最大の書式は、`formatCount` のもの。組み立ては、`src/presentation/format.ts` の `formatRequestsWithPeak` だけが行う（L7）。
 */
export const countWithPeakPerMinuteText = (countText: string, peakText: string): string =>
  countWithDetailsText(countText, [`${PEAK_PER_MINUTE_LABEL} ${peakText}`]);

/**
 * 要求の件数に、直近の1分の件数と、1分あたりの最大を添える（例: `1,930件（直近1分 38件、1分あたり最大 61件）`。設計書 4.8）。
 * 実行中の進み具合の行で使う。組み立ては、`formatRequestsWithPeak` だけが行う。
 */
export const countWithRecentAndPeakPerMinuteText = (countText: string, recentText: string, peakText: string): string =>
  countWithDetailsText(countText, [`${RECENT_MINUTE_LABEL} ${recentText}`, `${PEAK_PER_MINUTE_LABEL} ${peakText}`]);

/**
 * AS-b（設計書 `2026-10-19-beaksight-audit-send-policy-design.md` 2.3）: 監査の段の送信の扱いの文言（報告の HTML・CLI と、ジョブの画面が共用する）。扱いのラベルと
 * 説明は表示カタログ（`AUDIT_SEND_POLICY_CATALOG`）。目立つ形で出すかは表示用モデル（`summary.auditSend.prominent`）と画面が、カタログの `prominent` で決める。
 * - `passedNotice`: 通した数（`formatCount` の結果。例: `3件`）を添えた知らせ。
 */
export const AUDIT_SEND_TEXT = deepFreeze({
  label: '送信の扱い',
  passedNotice: (countText: string): string => `この点検では、サイトの通信は止めませんでした（${countText}）`,
  /** AS-c: 通した数の内訳（ほかの Origin への送信の数と、WebSocket の接続の数。`formatCount` の結果）。 */
  passedDetail: (otherOriginCountText: string, webSocketCountText: string): string =>
    `うち、ほかのサイトへの送信 ${otherOriginCountText}。ほかに、つないだままやりとりする接続 ${webSocketCountText}`,
  passedOtherOrigins: 'ほかのサイトへ通した送信',
  passedWebSockets: '通した WebSocket の接続',
  /**
   * AS-c fix round 1（C-1・C-2）: Guard の判定を通らずに開いた WebSocket の接続（ページのスクリプトが模擬を迂回した接続、Worker の中の接続）と、危険な語の
   * 接続の知らせ（`formatCount` の結果）。止められない接続で、ブラウザが開いた事実から数えた。
   */
  webSocketCaution: (outsideGuardCountText: string, dangerousCountText: string): string =>
    `つないだままやりとりする接続のうち、BeakSight の見張りを通らずに開いたもの ${outsideGuardCountText}、危険な語を含むもの ${dangerousCountText}（止められない接続です。ブラウザが開いた接続から数えました）`,
  passedWebSocketsOutsideGuard: 'Guard の判定を通らずに開いた WebSocket の接続',
  passedDangerousWebSockets: '危険な語を含む WebSocket の接続',
  passedCount: '通した送信',
  methodsCaption: '通した送信の件数（method ごと）',
  methodColumns: ['method', '件数'],
} as const);

// ---------------------------------------------------------------------------------------------------------------
// BS-1: 計測タグの一覧（設計書 `2026-11-19-beaksight-measurement-tag-inventory-design.md` 2.3・2.4）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 計測タグの一覧の文言の唯一の置き場所（HTML の節・CLI の 1 行・バンドルの README）。読み込みを観測した事実だけを書き、送信が届いたか・数えられたかを
 * 確かめたとは書かない。種類と分け方の名前は表示カタログ（`MEASUREMENT_SERVICE_CATALOG`・`MEASUREMENT_SERVICE_GROUP_CATALOG`）。
 */
export const MEASUREMENT_TAG_TEXT = deepFreeze({
  heading: '計測のタグ（読み込みを観測したもの）',
  /** いつも付ける文。 */
  factNote: '読み込みを観測した事実です。設置した人・設定の中身・成果の計上（重なり・漏れ）は確かめていません。',
  columns: ['種類', '識別子', 'ページの数', 'デスクトップ', 'モバイル'],
  observed: '観測した',
  notObserved: '観測していない',
  /** 構成の要約（引数は「分け方の名前 数」を並べた文）。 */
  groupSummary: (items: string): string => `種類ごとの数: ${items}`,
  /** 点検が最後まで届かなかったこと（引数は書式にかけた数）。 */
  incompleteNote: (failedPages: string, uncollectedPages: string, runReasons: string): string =>
    `読み込めなかったページ ${failedPages}、まだ見ていないページ ${uncollectedPages}、点検が最後まで終わらなかった理由 ${runReasons} があります。それらのページの読み込みは、この一覧に入っていません。`,
  /** 監査の送信の扱いごとの限界。 */
  auditSendNote: {
    READ_ONLY: 'この点検では、ページが出す書き込みの送信を BeakSight が止めました。計測の送信が送り先に届いたかは分かりません。',
    PASS_EXCEPT_DELETE: 'この点検では、ページが出す送信を、削除のほかは止めずに通しました。送り先で受け付けられたか・数えられたかは分かりません。',
  } satisfies Record<AuditSendPolicyName, string>,
  /** 計測サービスへの、BeakSight が止めた要求の数（引数は書式にかけた数）。 */
  blockedNote: (count: string): string => `計測のサービスへの要求のうち、BeakSight が止めたもの: ${count}`,
  cliLabel: '計測のタグ',
  /** CLI の値（引数は書式にかけた行の数）。 */
  cliValue: (count: string): string => `${count} 種類（読み込みを観測。詳しくはレポート）`,
} as const);
