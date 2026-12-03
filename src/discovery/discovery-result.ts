// 発見のジョブの成果物 `discovery.json` の形と、組み立てとまとめの純粋な部品（Task 27 の設計書 4.2、4.4、4.6 と、変更履歴の
// 「T27b・T27c の報告と T27d の前の判断」「Blocker: T27d」の行。T27d）。
// - 成果物の形（`DiscoveryDocument`）の SSOT。JSON Schema（`schemas/discovery.schema.json`）の enum と上限は、ここの一覧と定数に一致する
//   （`tests/unit/discovery-result.test.ts`、`tests/unit/schema-enum-consistency.test.ts`）。候補の形は `candidate.schema.json` を参照する
//   （書き写さない）。
// - 書くのはワーカー（`src/worker/discovery-run.ts`）が ArtifactWriter で、読むのはジョブの管理（`src/control/job/audit-job-manager.ts`）。
//   どちらも、ここの関数で、読んだ画面・件数の要約・Run Status・候補のまとめを求める（意味の owner を 1 つにする）。
// - 候補のまとめ（`mergeDiscoveryCandidates`）: 同じジョブの中で、同じ識別の digest の候補が中身（規則の digest・分類・理由のコード・状態の欄の
//   印）まで同じなら 1 件にし、違えば 1 件にまとめて `DISPLAY_ONLY`・`DUPLICATE_IDENTITY_CONFLICT` にする（READ の対象にしない）。まとめる場所は、
//   索引に渡す前のここだけ。
// - 純粋な定義と関数だけのファイル。Playwright、ブラウザ、`node:fs`、`src/control/`、監査エンジン、発見のブラウザの部品を import しない
//   （`tests/architecture/discovery-boundary.test.ts` の (x)）。そのため、画面の記録の形（`DiscoveryReadPageRecord`）はここに置き、発見の入口
//   （`discover-page.ts`。ブラウザの部品）は、この型を返す（型は 1 つ。PRE42-CC 組 5b。CC-070 (a)。Gate `run-lock-session-ownership` の (g)）。
// - T37a（Task 37 の設計書 3.1）: 監査の段の口のあるジョブの記録。終わり方 `SERVICE_REQUEST_LIMIT_REACHED`、鍵の消失の詳しい理由
//   （`endReasonDetail`。閉じた一覧 `JOB_END_REASON_DETAILS`）、監査の段の数（任意の `authentication`。`run.json` と同じ形）、サービスの読み取りが
//   届かなかった画面の印（`SERVICE_READ_REFUSED`。読み切れなかった画面に数える）。READ の確かめの成果物（`read-check-evaluation.ts`）も、詳しい理由の
//   一覧と数の比べ方をここから使う。成果物の版を 1.1 に上げた。
import type { AuditSendPolicyName } from '../core/audit-send-policy.js';
import {
  SESSION_LOST_DETAILS, type DiscoveredPagesSplit, type JobSafetyViolation, type RunAuthenticationSummary, type RunStatus,
} from '../core/contracts.js';
import type { DiscoveryPageTimeBreakdown } from './page-time-breakdown.js';
import type { SessionLossEvidence } from '../core/evidence-types.js';
import { deriveRunStatus } from '../core/status.js';
import { isSecretLikeText } from '../core/secret-like-text.js';
import { compareCodeUnits, normalizeWhitespace } from '../core/text.js';
import type { DiscoverySearchTriggerRecord } from './search-read-contracts.js';
import {
  CANDIDATE_REASON_CLASSIFICATIONS,
  INCOMPLETE_REASONS,
  type CandidateLocation,
  type CandidateReasonCode,
  type DiscoveryCandidate,
  type IncompleteReason,
} from './candidate-contracts.js';
import {
  EXTERNAL_SCHEME_PROBE_REASON as EXTERNAL_SCHEME_REASON,
  PRESS_LIMIT_PROBE_REASON as PRESS_LIMIT_REASON,
  hasSubmissionProbePriorityWord,
  submissionProbeWriteOf,
} from './submission-probe-contracts.js';

/** 成果物の版（書き手が書く版）。T37a: 1.1（終わり方・詳しい理由・監査の段の数・画面の理由を足した）。 */
export const DISCOVERY_ARTIFACT_SCHEMA_VERSION = 'discovery-schema/1.1';

/**
 * 読み手が受ける版（スキーマの `schemaVersion` の enum。T37a fix round 1）。LG-4（テストの組の設計書 3.7.3）: 前の版（1.0）は捨て、今の版だけを受ける
 * （前の版の成果物は、スキーマに合わないので、画面の候補の詳細・READ の確かめの対象の画面・シナリオの候補の探しで読めないものとして扱う）。
 * 版を上げるときは、前の版をここに残すかを決める（最後が書き手の版 `DISCOVERY_ARTIFACT_SCHEMA_VERSION`）。
 */
export const DISCOVERY_ARTIFACT_READABLE_SCHEMA_VERSIONS = Object.freeze([DISCOVERY_ARTIFACT_SCHEMA_VERSION] as const);
export type DiscoveryArtifactSchemaVersion = (typeof DISCOVERY_ARTIFACT_READABLE_SCHEMA_VERSIONS)[number];

/**
 * ジョブの終わり方の詳しい理由（T37a。閉じた一覧。発見と READ の確かめの成果物の任意の項目 `endReasonDetail`）。
 * - `session-key`: ログインの状態の鍵がなくなったことで、セッションの切れとみなした（終わり方は `AUTH_SESSION_LOST`。値の owner は
 *   `src/core/contracts.ts` の `SESSION_KEY_LOST_DETAIL`。Run の理由の `detail` と同じ値）。セッションの切れの path による切れは、この項目を持たない。
 * - `SERVICE_UNAUTHORIZED`（DEF-233）: 承認したサービスの Origin から 401 を受け、その画面が描けなかったことで、セッションの切れとみなした（終わり方は
 *   `AUTH_SESSION_LOST`。値の owner は `src/core/contracts.ts` の `SERVICE_UNAUTHORIZED_DETAIL`）。
 * 一覧はセッションの切れの詳しい理由の一覧（`SESSION_LOST_DETAILS`）そのもの。
 */
export const JOB_END_REASON_DETAILS = SESSION_LOST_DETAILS;
export type JobEndReasonDetail = (typeof JOB_END_REASON_DETAILS)[number];

/** サービスの読み取りが届かなかった画面の理由（T37a。`INCOMPLETE_REASONS` の 1 つ）。 */
export const SERVICE_READ_REFUSED_REASON = 'SERVICE_READ_REFUSED' satisfies IncompleteReason;

/** fix round 4（通知の枠の設計書 3.2.3 の 3）: 閉じる押下か隠しの押す期間に、移動かポップアップを止めた画面の理由（`INCOMPLETE_REASONS` の 1 つ）。 */
export const NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON = 'NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED' satisfies IncompleteReason;

/** DEF-129: ページが始めた main frame の読み込みを上限で止めた画面の理由（`INCOMPLETE_REASONS` の 1 つ）。 */
export const PAGE_NAVIGATION_LIMIT_REASON = 'INCOMPLETE_PAGE_NAVIGATION_LIMIT' satisfies IncompleteReason;

/** DEF-130-fix: ページが出す文書でない要求を上限で止めた画面の理由（`INCOMPLETE_REASONS` の 1 つ）。 */
export const PAGE_SUBRESOURCE_LIMIT_REASON = 'INCOMPLETE_PAGE_SUBRESOURCE_LIMIT' satisfies IncompleteReason;

/**
 * DEF-129: Guard が上限で止めた読み込みの事実（`src/safety/passive-request-guard.ts` の `PageLoadFacts` の一部）から、画面の不完全の
 * 理由（発見と、READ の確かめの候補の読み取りが共有する唯一の写し方）。SPEC-1: 文書でない要求の上限（DEF-130-fix）は L10 で撤廃したので、理由は
 * 前の記録にだけある（`PAGE_SUBRESOURCE_LIMIT_REASON`）。
 */
export const pageLoadIncompleteReasonsOf = (facts: { readonly limitReached: boolean }): readonly IncompleteReason[] =>
  Object.freeze(facts.limitReached ? [PAGE_NAVIGATION_LIMIT_REASON] : []);

/** 同じ識別の digest で中身の違う候補を 1 件にまとめたときの理由のコード（分類は `DISPLAY_ONLY`）。 */
export const DUPLICATE_IDENTITY_CONFLICT_REASON = 'DUPLICATE_IDENTITY_CONFLICT' satisfies CandidateReasonCode;

/**
 * 巡回の終わり方（閉じた一覧）。
 * - `COMPLETED`: 待ち行列が空になった（読める画面をすべて読んだ）。
 * - `MAX_PAGES_REACHED`: 読んだ画面の数が `crawl.maxPages` に達した（残りは読まない）。
 * - `MAX_RUNTIME_REACHED`: 実行の時間が `crawl.maxRuntimeMs` に達した。
 * - `STOPPED`: 止める要求を受けた（今の画面を終えてから止まった）。
 * - `AUTH_SESSION_LOST`: セッションの切れを見つけた（Task 25 の `AUTH_SESSION_LOST`。発見のジョブは再開しない）。T37a: ログインの状態の鍵が
 *   なくなった切れは、詳しい理由 `endReasonDetail` に `session-key` を持つ。
 * - `SERVICE_REQUEST_LIMIT_REACHED`（T37a）: 承認したサービスの Origin への要求の上限に届いた（残りの画面は読まない。Run Status は `PARTIAL`）。
 * - `SITE_UNAVAILABLE`（DEF-136）: サイトの不調（読み取りの監査と同じ判定）が、1 回の確かめ直しの後も続いた（残りの画面は読まない。Run Status は
 *   `PARTIAL`。サイトが戻ってから始め直す）。
 * - `SAFETY_VIOLATION`: Safety Ledger に不変条件の違反が記録された（Run Status は `ABORTED_BY_SAFETY`）。
 * - `PREFLIGHT_FAILED`: Run の前の確認（PREFLIGHT）が失敗し、画面を 1 つも読まなかった。
 */
export const DISCOVERY_END_REASONS = Object.freeze([
  'COMPLETED',
  'MAX_PAGES_REACHED',
  'MAX_RUNTIME_REACHED',
  'STOPPED',
  'AUTH_SESSION_LOST',
  'SERVICE_REQUEST_LIMIT_REACHED',
  'SITE_UNAVAILABLE',
  'SAFETY_VIOLATION',
  'PREFLIGHT_FAILED',
] as const);
export type DiscoveryEndReason = (typeof DISCOVERY_END_REASONS)[number];

/**
 * 読まなかった画面の理由（閉じた一覧）。
 * - `EXCLUDED`: 認証の設定の読まないパス・読む範囲の外・既定の危険な語、またはセッションの切れの path（ログインの画面）に当たるリンク。
 * - `MAX_DEPTH_REACHED`: 深さが `crawl.maxDepth` を超えた。
 * - `NAVIGATION_FAILED`: 読み込みが失敗した（Context と page を作れなかった場合を含む）。
 * - `HTTP_ERROR_STATUS`（DEF-136）: 画面の文書の応答が 4xx・5xx（サイトの不調の 4 つの状態を除く）だった。候補もリンクも拾わない。
 * - ほかは、巡回の終わり方（`DISCOVERY_END_REASONS` の同じ名前）で、残った画面を読まなかった。DEF-136: `SITE_UNAVAILABLE` は、不調で捨てた画面にも付く。
 * - `SAME_TEMPLATE_PAGE_READ`（DEF-208-4。設計書 `2026-11-05-beaksight-discovery-coverage-design.md` 3.8 の F）: 同じ型（`pageTemplatePathOf`）の画面を、操作さがしで
 *   すでに読んだ（同じ型は最初の 1 つだけ読む。設定どおり読まなかった）。
 * - `REBUILD_FAILED`（COV-2c fix round 5。SREV-COV 4 回目の I-2）: 続きから始めた後、押下から生まれた画面に行くための前の画面（伏せた URL の祖先）を、押下を
 *   押し直して作り直せなかった（凍結の外では読まないので、読まなかった）。
 * - `NO_PRESSABLE_ELEMENTS`（SKIP-1。設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.1）: 点検の段の証拠で、Desktop と Mobile の両方に押す物が
 *   ないと分かった画面（判定は `src/core/audit-stage-links.ts` の 1 か所）。読み込まない（設定どおり読まなかった）。
 */
export const DISCOVERY_UNREAD_REASONS = Object.freeze([
  'EXCLUDED',
  'MAX_DEPTH_REACHED',
  'NAVIGATION_FAILED',
  'HTTP_ERROR_STATUS',
  'MAX_PAGES_REACHED',
  'MAX_RUNTIME_REACHED',
  'STOPPED',
  'AUTH_SESSION_LOST',
  'SERVICE_REQUEST_LIMIT_REACHED',
  'SITE_UNAVAILABLE',
  'SAFETY_VIOLATION',
  'PREFLIGHT_FAILED',
  'SAME_TEMPLATE_PAGE_READ',
  'REBUILD_FAILED',
  'NO_PRESSABLE_ELEMENTS',
] as const);
export type DiscoveryUnreadReason = (typeof DISCOVERY_UNREAD_REASONS)[number];

/** 画面の状態（読んだ・読まなかった）。 */
export const DISCOVERY_PAGE_STATES = Object.freeze(['READ', 'NOT_READ'] as const);
export type DiscoveryPageState = (typeof DISCOVERY_PAGE_STATES)[number];

// LZ-3a: 索引の更新に渡す、読んだ画面の path の数の上限（前は `MAX_DISCOVERY_READ_PAGE_PATHS` 10,000）は撤廃した（管理データの版 21 で CHECK も外した）。

/**
 * 候補が消えたと言えない画面の、読み切れなかった理由（落ち着きの時間切れ、凍結の条件、読み取りの失敗、上限）。この理由のある画面は、読んだ画面の
 * path に入れない。枠の中（iframe・closed な shadow root）は読まない決まり（設計書 4.2）なので、`INCOMPLETE_FRAME_OR_CLOSED_SHADOW` は入れない。
 * T37a: サービスの読み取りが届かなかった画面（`SERVICE_READ_REFUSED`。上限で断った要求か 401。画面がデータを描けなかったかもしれない）も入れる
 * （入れないと、索引が候補を誤って `MISSING` にする）。
 */
const UNRELIABLE_INCOMPLETE_REASONS: ReadonlySet<IncompleteReason> = new Set<IncompleteReason>([
  'INCOMPLETE_SETTLE_TIMEOUT',
  'INCOMPLETE_FREEZE_UNAVAILABLE',
  'INCOMPLETE_READ_FAILED',
  'INCOMPLETE_LIMIT_REACHED',
  // DEF-129: ページが始めた main frame の読み込みを上限で止めた画面（落ち着かず、読んだ内容が途中のものかもしれない）。
  PAGE_NAVIGATION_LIMIT_REASON,
  // DEF-130-fix: ページが出す文書でない要求を上限で止めた画面（画面がデータを描き切れなかったかもしれない）。
  PAGE_SUBRESOURCE_LIMIT_REASON,
  SERVICE_READ_REFUSED_REASON,
  // fix round 4: 閉じる押下の押す期間に移動を止めた画面（誤りの画面を読んだおそれがある）。
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON,
]);

/** Run Status を `COMPLETE` のままにする、読まなかった理由（設定どおりに読まなかった）。 */
const EXPECTED_UNREAD_REASONS: ReadonlySet<DiscoveryUnreadReason> = new Set<DiscoveryUnreadReason>(['EXCLUDED', 'SAME_TEMPLATE_PAGE_READ', 'NO_PRESSABLE_ELEMENTS']);

/** 1 画面分の記録（発見の入口 `src/discovery/discover-page.ts` の `discoverPageCandidates` が返す形。CC-070 (a)）。 */
export interface DiscoveryReadPageRecord {
  /** 画面の Origin と path（読んだ時点の page の URL。http(s) でなければ null）。 */
  readonly location: CandidateLocation | null;
  /** 読み切れなかった理由（重複なし、`INCOMPLETE_REASONS` の順。読み切れたら空）。 */
  readonly incompleteReasons: readonly IncompleteReason[];
  /** 候補（probe の順: form（送信ボタンごと）、form の外のボタン）。 */
  readonly candidates: readonly DiscoveryCandidate[];
  /**
   * OP-2 の修正の 1 回目（判断 2）: 画面の名前（見出し h1 と題 title。`discoveryScreenNameOf` の形）。サイトの画面の一覧の行の名前に使う（判定には使わない）。
   * 読めた画面だけが持つ。前の書き手の成果物にはない（任意の項目。版は変えない）。
   */
  readonly screenName?: DiscoveryScreenName;
  /**
   * COV-3（網羅の設計書 3.2 の 1・3.3）: 操作さがしが選択肢を 1 つずつ選んだ欄（select・radio の組）ごとの記録（選んだ順。読み込み直した段の分を足す）。
   * 選択肢がない画面と、前の書き手の成果物にはない（任意の項目。版は変えない）。
   */
  readonly optionChoices?: readonly DiscoveryOptionChoiceRecord[];
  /**
   * RCA-1（検索の確かめの設計書 2.1）: 押下・選択肢の選択・打つだけの欄への入力のうち、データの読み取りを起こしたきっかけと、その読み取りの形と状態（起きた順。
   * 契約は `search-read-contracts.ts`）。ない画面と、前の書き手の成果物にはない（任意の項目。版は変えない）。
   */
  readonly searchTriggers?: readonly DiscoverySearchTriggerRecord[];
}

/** COV-3: 選択肢を選んだ欄の種類（select か、名前の同じ radio の組）。 */
export const DISCOVERY_OPTION_FIELD_KINDS = Object.freeze(['SELECT', 'RADIO'] as const);
export type DiscoveryOptionFieldKind = (typeof DISCOVERY_OPTION_FIELD_KINDS)[number];

/**
 * COV-3: 選択肢を選んだ欄の 1 つの記録（値と表示の文字は持たない）。
 * - `stage`: 選んだ状態の段の番号（1 から。押す部品の段の番号と同じ数え方）。
 * - `field`: 欄の見分け（種類、`name`（なければ null）、同じ種類と `name` の欄の中の文書の順の番号）。
 * - `optionCount`: 欄の選択肢の数。`chosenCount`: 選んだ選択肢の数（選べない選択肢は選ばない）。
 * - `unchangedCount`: 選んでも、画面の構造の鍵が変わらなかった選択肢の数。
 * - `changed`: 構造の鍵が変わった選択肢（選択肢の順番、値と表示の文字の digest、新しい段にしたか。まだ見ていない構造の鍵の段だけを新しい段にする）。
 */
export interface DiscoveryOptionChoiceRecord {
  readonly stage: number;
  readonly field: { readonly kind: DiscoveryOptionFieldKind; readonly name: string | null; readonly ordinal: number };
  readonly optionCount: number;
  readonly chosenCount: number;
  readonly unchangedCount: number;
  readonly changed: readonly { readonly optionIndex: number; readonly optionDigest: string; readonly newStage: boolean }[];
}

/** OP-2 の修正の 1 回目（判断 2）: 画面の名前の長さの上限（文字の数）。 */
export const MAX_DISCOVERY_SCREEN_NAME_LENGTH = 60;

/** 画面の名前（見出しと題。取れない・空・秘密に見えるときは null）。 */
export interface DiscoveryScreenName {
  readonly heading: string | null;
  readonly title: string | null;
}

/** 名前 1 つの形: 文字だけ。空白をまとめ、上限で切る（コードポイントの数）。空か、秘密に見える文（`isSecretLikeText`）なら null。 */
const screenNameTextOf = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const text = [...normalizeWhitespace(value)].slice(0, MAX_DISCOVERY_SCREEN_NAME_LENGTH).join('').trim();
  return text.length === 0 || isSecretLikeText(value) || isSecretLikeText(text) ? null : text;
};

/** 読んだ見出しと題から、記録する画面の名前を作る（凍結）。 */
export const discoveryScreenNameOf = (heading: unknown, title: unknown): DiscoveryScreenName =>
  Object.freeze({ heading: screenNameTextOf(heading), title: screenNameTextOf(title) });

/** 一覧の行の名前: 発見の文書で、その path を読んだ画面の見出し → 題（どちらもなければ・読んだ画面がなければ null）。 */
export const discoveryPageScreenNameOf = (document: DiscoveryDocument | null, pagePath: string): string | null => {
  const page = document?.pages.find((entry) => entry.state === 'READ' && entry.record.location?.path === pagePath);
  if (page === undefined || page.state !== 'READ') {
    return null;
  }
  return page.record.screenName?.heading ?? page.record.screenName?.title ?? null;
};

/**
 * DEF-208-1: 操作さがしの凍結の後に Guard が通した読み取りの数。
 * - `passed`: 通した読み取り（文書でない要求と子の frame の文書）の数。
 * - `carryingMarker`: そのうち、押下の観察の間に、欄に入れた値（目印）を URL に運んだものの数（設計者の判断 (a)）。
 */
export interface DiscoveryFrozenReadCounts {
  readonly passed: number;
  readonly carryingMarker: number;
  /**
   * DEF-233（設計書 `2026-11-09-beaksight-discovery-token-refresh-design.md` 2.1 の 3）: 同じ Context で、凍結の後に Guard が通したサイトの token の更新の数（読み取りの
   * 数 `passed` には入れない。値と URL は持たない）。今の書き手は必ず書く。前の書き手の成果物にはない。
   */
  readonly tokenRefreshes?: number;
}

/** 成果物の画面 1 件（巡回の URL は、ArtifactWriter が書くときに伏せ字を通す）。 */
export type DiscoveryPageEntry =
  | {
    readonly url: string;
    readonly state: Extract<DiscoveryPageState, 'READ'>;
    readonly record: DiscoveryReadPageRecord;
    /** その画面の Context で、Guard が止めて記録した要求の数（ページ自身が出した送信。発見の操作とは別に数える）。 */
    readonly blockedRequests: number;
    /**
     * DEF-129・T37R2-fix・DEF-130-fix: その画面の Context で、Guard が通した main frame の文書・子の frame の文書・文書でない要求の数。SPEC-1 で書くのを
     * やめた（どの表示も読まなかった）。前の書き手の成果物を読むために型だけ残す。
     */
    readonly documentRequests?: number;
    readonly childFrameDocumentRequests?: number;
    readonly subresourceRequests?: number;
    /**
     * DEF-208-1（設計書 `2026-11-05-beaksight-discovery-coverage-design.md` 3.1）: 同じ Context で、操作さがしの凍結の後に Guard が通した読み取りの数（値と URL は
     * 持たない）。今の書き手は必ず書く。前の書き手の成果物にはない。
     */
    readonly frozenReadRequests?: DiscoveryFrozenReadCounts;
    /**
     * DEF-144（設計書 `2026-10-20-beaksight-probe-external-scheme-design.md` 2.2）: probe の押下で外部スキームへの移動の違反が起きた画面の、違反の中身（起きた順。
     * 読み込み直しの前と後で 2 件まで）。発見は止めずに続けた。なければ持たない。
     */
    readonly safetyViolations?: readonly JobSafetyViolation[];
    /** DEF-144: 残りの候補を押すために、この画面を読み込み直した（1 画面 1 回まで）。読み込み直していなければ持たない。 */
    readonly reloadedForProbe?: true;
    /** DTIME: この画面の時間の内訳（ms と回数。設計者が成果物から数える。画面には出さない。DBG-1: 測りの記録が入のときだけ書く。前の書き手の成果物にはない）。 */
    readonly timeBreakdown?: DiscoveryPageTimeBreakdown;
  }
  | {
    readonly url: string;
    readonly state: Extract<DiscoveryPageState, 'NOT_READ'>;
    readonly reason: DiscoveryUnreadReason;
  };

/** 成果物 `discovery.json` の形。日時は UTC の 14 桁。 */
export interface DiscoveryDocument {
  /** 版（書き手は `DISCOVERY_ARTIFACT_SCHEMA_VERSION` を書く）。 */
  readonly schemaVersion: DiscoveryArtifactSchemaVersion;
  readonly jobId: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly runStatus: RunStatus;
  readonly endReason: DiscoveryEndReason;
  /** 設定の `crawl.maxPages`（先に読む画面の数を足した値）。L14 の後の段: 指定がなければ持たない（上限なし）。 */
  readonly maxPages?: number;
  /** 画面（読んだ画面は読んだ順、読まなかった画面はその後に見つけた順）。 */
  readonly pages: readonly DiscoveryPageEntry[];
  /**
   * 前は、読まなかった画面の件数の上限（1,000）を超えて書かなかった件数。COV-2（L7 の N34）で上限を撤廃したので、今の書き手は常に 0。成果物の schema
   * （`discovery.schema.json`）が求める項目で、前の成果物を読むために残す（LZ-1: 版の決まりがないため、消さない）。
   */
  readonly omittedUnreadPages: number;
  /** DSEED2: 連鎖の操作さがしだけが持つ、見つけた画面の分け方（最後の進み具合と同じ数。版は 1.1 のまま）。 */
  readonly pagesDiscoveredSplit?: DiscoveredPagesSplit;
  /**
   * COV-2c の M-1（設計者の判断）: 凍結の中でだけ読む状態の祖先を、最初から凍結した Context で読めず（描けない・作り直せない・お知らせの枠を閉じる押下が止められた）、
   * 凍結の外で読み込む形に戻した回数（1 回以上のときだけ持つ）。
   */
  readonly frozenStartFallbacks?: number;
  /** 終わり方の詳しい理由（T37a。鍵の消失によるセッションの切れのときだけ。ほかは持たない）。 */
  readonly endReasonDetail?: JobEndReasonDetail;
  /** 監査の段の数（T37a。`run.json` の `authentication` と同じ形。認証の指定に監査の段の口があるジョブだけ。数だけで、URL・値を持たない）。 */
  readonly authentication?: RunAuthenticationSummary;
  /** DEF-138: セッションの切れの証拠（終わり方が `AUTH_SESSION_LOST` で、組み立てられたときだけ。`run.json` の `authentication.sessionLoss` と同じ形）。 */
  readonly sessionLoss?: SessionLossEvidence;
  /**
   * AS-b（設計書 `2026-10-19-beaksight-audit-send-policy-design.md` 2.3）: 実効の監査の段の送信の扱い（新しい成果物は必ず持つ。持たない古い成果物は `READ_ONLY` と
   * 読む）。
   */
  readonly auditSendPolicy?: AuditSendPolicyName;
  /** DEF-144: 違反で止まったときの違反の中身（終わり方が `SAFETY_VIOLATION` のときだけ。値を持たない。組み立ては `src/safety/job-safety-violation.ts`）。 */
  readonly safetyViolation?: JobSafetyViolation;
  /**
   * DEF-144（設計書 2.3）: 外部スキームで押さなかった候補の数（probe の理由が `EXTERNAL_SCHEME`）と、読み込み直した画面の数（`externalSchemeProbesOf` で
   * 画面の一覧から求める）。今の書き手は必ず書く。前の書き手の成果物にはない。
   */
  readonly externalSchemeProbes?: DiscoveryExternalSchemeProbes;
  /**
   * T44c（Task 44 の設計書 P1-3）: 押す数の上限で押せなかった、登録・更新の語の候補の数（`pressLimitProbesOf` で画面の一覧から求める）。今の書き手は必ず
   * 書く。前の書き手の成果物にはない。
   */
  readonly pressLimitProbes?: DiscoveryPressLimitProbes;
  /**
   * SFIX-1104（SREV-1104 の M-3）: ログインし直した続きで、伏せた印（`[REDACTED]`）を含む URL を、その形のまま読んだ画面の数（状態の保存の URL は伏せて
   * あるので、秘密の query の値は元に戻らない）。0 のときは持たない（今の文書の形を変えない。前の書き手の成果物にもない）。
   */
  readonly resumedRedactedUrlPages?: number;
  /**
   * PERF-06 L6（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 2 章）: 操作のさがしのレーンの判断（段の始めに 2 本目のログインがあり、判断が出た Run
   * だけ。ほかは持たない）。画面と報告には出さない。
   */
  readonly discoveryLanes?: DiscoveryLanesRecord;
}

/**
 * PERF-06 L6: 操作のさがしのレーンの判断の閉じた一覧（成果物の `discoveryLanes.decision` の値。schema の enum はこの一覧と同じ）。`P2` は 2 本で読んだ、
 * `P1_SINGLE_SESSION` は 1 本目が切れて 2 本目で 1 つずつ、`P1_LANE_LOGIN_FAILED` は 2 本目のログインが成功せず 1 本目で 1 つずつ、`P1_NOT_ELIGIBLE` は並べる
 * 条件に合わず 1 つずつ。
 */
export const DISCOVERY_LANES_DECISIONS = Object.freeze(['P2', 'P1_SINGLE_SESSION', 'P1_LANE_LOGIN_FAILED', 'P1_NOT_ELIGIBLE'] as const);
export type DiscoveryLanesDecision = (typeof DISCOVERY_LANES_DECISIONS)[number];

/** PERF-06 L6: 成果物の `discoveryLanes`（判断だけ。値・URL を持たない）。 */
export interface DiscoveryLanesRecord {
  readonly decision: DiscoveryLanesDecision;
}

/** T44c: 押す数の上限で押せなかった、登録・更新の語の候補の数。 */
export interface DiscoveryPressLimitProbes {
  readonly priorityNotPressed: number;
}

/**
 * T44c: 押す数の上限で押せなかった、登録・更新の語の候補の数（読んだ画面の記録から数える。純粋）。probe の理由が `PRESS_LIMIT_REACHED` で、送信ボタンの
 * 語に登録・更新の語（`hasSubmissionProbePriorityWord`）のある候補を数える（見えない候補は、押す数を数える前に `TARGET_NOT_FOUND` になるので数えない）。
 */
export const pressLimitProbesOf = (pages: readonly DiscoveryPageEntry[]): DiscoveryPressLimitProbes => {
  let priorityNotPressed = 0;
  for (const page of pages) {
    if (page.state !== 'READ') continue;
    priorityNotPressed += page.record.candidates.filter((candidate) => candidate.submissionProbe?.reason === PRESS_LIMIT_REASON
      && hasSubmissionProbePriorityWord(candidate.submitterWords)).length;
  }
  return Object.freeze({ priorityNotPressed });
};

/**
 * DEF-144: 外部スキームで押さなかった候補の数と、読み込み直した画面の数。
 * T44g（Task 44 の設計書 P4-7）: `reloadedPages` は、probe を続けるために 1 回だけ読み込み直した画面の数。外部スキームへの移動の違反（DEF-144）に加えて、
 * probe の段の読み取りの移動の取り消し（DEF-145 の `READ_NAVIGATION_CANCELED`）で読み込み直した画面も数える（どちらも `reloadedForProbe`）。成果物と画面の
 * 互換のため、名前は変えない（`doc/spec/discovery-and-read-check.md`）。
 */
export interface DiscoveryExternalSchemeProbes {
  readonly notPressed: number;
  readonly reloadedPages: number;
}

/** DEF-144: 外部スキームで押さなかった候補の数と、読み込み直した画面の数（読んだ画面の記録から数える。純粋）。 */
export const externalSchemeProbesOf = (pages: readonly DiscoveryPageEntry[]): DiscoveryExternalSchemeProbes => {
  let notPressed = 0;
  let reloadedPages = 0;
  for (const page of pages) {
    if (page.state !== 'READ') continue;
    if (page.reloadedForProbe === true) reloadedPages += 1;
    notPressed += page.record.candidates.filter((candidate) => candidate.submissionProbe?.reason === EXTERNAL_SCHEME_REASON).length;
  }
  return Object.freeze({ notPressed, reloadedPages });
};

/** 件数の要約（IPC の `FINISHED` で送る値。候補を載せない）。 */
export interface DiscoverySummary {
  readonly pagesRead: number;
  /** 読まなかった画面の件数（書かなかった分を含む）。 */
  readonly pagesNotRead: number;
  /** 読んだ画面の候補の件数（まとめる前）。 */
  readonly candidates: number;
  /** 監査の段の数（T37a。成果物にあるときだけ。成果物と同じ値）。 */
  readonly authentication?: RunAuthenticationSummary;
  /** DEF-144: 違反の中身（成果物にあるときだけ。成果物と同じ値）。 */
  readonly safetyViolation?: JobSafetyViolation;
}

/** DEF-144: 違反の中身を、要約に写す（成果物にあるときだけ。発見と READ の確かめが共有する）。 */
export const safetyViolationSummaryPartOf = (
  document: { readonly safetyViolation?: JobSafetyViolation },
): { readonly safetyViolation?: JobSafetyViolation } =>
  (document.safetyViolation === undefined ? {} : { safetyViolation: document.safetyViolation });

/**
 * 監査の段の数が同じか（T37a。どちらもないか、5 つの項目がすべて同じ）。ジョブの管理が、IPC の要約と成果物を照らし合わせるときに使う（発見と READ の
 * 確かめの両方）。
 */
export const sameJobAuthenticationSummary = (
  left: RunAuthenticationSummary | undefined,
  right: RunAuthenticationSummary | undefined,
): boolean => {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.registeredReadRequestsAllowed === right.registeredReadRequestsAllowed
    && left.tokenRefreshBlocked === right.tokenRefreshBlocked
    && left.otherNonReadBlocked === right.otherNonReadBlocked
    && left.serviceUnauthorizedResponses === right.serviceUnauthorizedResponses
    && left.serviceRequestLimitReached === right.serviceRequestLimitReached
    // T37R-fix-B2: 任意の数も同じ（どちらもないか、同じ数）。
    && left.allowedOriginDataRequestsBlocked === right.allowedOriginDataRequestsBlocked
    // DEF-141: 1 分あたりの上限で待った回数と時間も同じ（どちらもないか、同じ数）。
    && left.serviceRequestPacingWaits === right.serviceRequestPacingWaits
    && left.serviceRequestPacingWaitMs === right.serviceRequestPacingWaitMs;
};

/** 監査の段の数を、要約に写す（成果物にあるときだけ）。 */
export const authenticationSummaryPartOf = (
  document: { readonly authentication?: RunAuthenticationSummary },
): { readonly authentication?: RunAuthenticationSummary } =>
  (document.authentication === undefined ? {} : { authentication: document.authentication });

/** 理由を、重複なく、閉じた一覧（`INCOMPLETE_REASONS`）の順に並べる。 */
const orderedIncompleteReasons = (reasons: readonly IncompleteReason[]): readonly IncompleteReason[] =>
  Object.freeze(INCOMPLETE_REASONS.filter((reason) => reasons.includes(reason)));

/**
 * サービスの読み取りが届かなかった画面の印を付けた記録（T37a。純粋。入力を変えない）。画面と、その画面のどの候補にも `SERVICE_READ_REFUSED` を
 * 足す（発見の入口と同じく、画面の理由を候補にも同じく付ける。識別と規則の digest は変えない）。すでにあれば同じ値。
 */
export const withServiceReadRefused = (record: DiscoveryReadPageRecord): DiscoveryReadPageRecord =>
  withIncompleteReason(record, SERVICE_READ_REFUSED_REASON);

/**
 * 画面を閉じた後に分かった、読み切れなかった理由を足した記録（T37a の `withServiceReadRefused` を DEF-129 で一般にした。純粋。入力を変えない）。画面と、
 * その画面のどの候補にも、理由を閉じた一覧の順に 1 回だけ足す（識別と規則の digest は変えない）。
 */
export const withIncompleteReason = (record: DiscoveryReadPageRecord, reason: IncompleteReason): DiscoveryReadPageRecord => Object.freeze({
  location: record.location,
  incompleteReasons: orderedIncompleteReasons([...record.incompleteReasons, reason]),
  candidates: Object.freeze(record.candidates.map((candidate) => Object.freeze({
    ...candidate,
    incompleteReasons: orderedIncompleteReasons([...candidate.incompleteReasons, reason]),
  }))),
  // OP-K（K1）: 画面の名前は写す（前は落としていた）。
  ...(record.screenName === undefined ? {} : { screenName: record.screenName }),
  // COV-3: 選択肢を選んだ欄の記録も写す。
  ...(record.optionChoices === undefined ? {} : { optionChoices: record.optionChoices }),
  // RCA-1: 読み取りを起こしたきっかけの記録も写す。
  ...(record.searchTriggers === undefined ? {} : { searchTriggers: record.searchTriggers }),
});

/**
 * 読み切れたか（`isDiscoveryPageReadInFull` の結果）に、その画面の Context でサービスの読み取りが届かなかった事実（`withServiceReadRefused` の印に
 * あたる）を重ねた値（T37a。READ の確かめの対象の画面の読み取りが、候補が見つからないときに消えたと言わないために使う。理由が読み切れなかったことに
 * なるかは `UNRELIABLE_INCOMPLETE_REASONS` に任せる）。T37R-fix-B（T37R の M-2）: 2 つ目の引数は、描けなかった画面かの判定
 * （`src/orchestration/audit-stage-run.ts` の `isAuditStageReadObstructed`。発見と共有する 1 か所）の結果。
 */
export const readInFullAfterServiceRefusal = (readInFull: boolean, obstructed: boolean): boolean =>
  readInFullAfterIncompleteReasons(readInFull, obstructed ? [SERVICE_READ_REFUSED_REASON] : []);

/**
 * 読み切れたか（`isDiscoveryPageReadInFull` の結果）に、画面を閉じた後に分かった理由（DEF-129 の `INCOMPLETE_PAGE_NAVIGATION_LIMIT` など）を重ねた値。
 * 理由が読み切れなかったことになるかは `UNRELIABLE_INCOMPLETE_REASONS` に任せる（READ の確かめの対象の画面の読み取りが使う）。
 */
export const readInFullAfterIncompleteReasons = (readInFull: boolean, reasons: readonly IncompleteReason[]): boolean =>
  readInFull && !reasons.some((reason) => UNRELIABLE_INCOMPLETE_REASONS.has(reason));

/** 読んだ画面の記録の一覧。 */
const readRecordsOf = (pages: readonly DiscoveryPageEntry[]): readonly DiscoveryReadPageRecord[] =>
  pages.flatMap((page) => (page.state === 'READ' ? [page.record] : []));

/** 候補の、索引に入る中身（規則の digest・分類・理由のコード・状態の欄の印）が同じか。識別に入る項目は、識別の digest が同じなら同じ。 */
const sameContents = (left: DiscoveryCandidate, right: DiscoveryCandidate): boolean =>
  left.ruleDigest === right.ruleDigest
  && left.classification === right.classification
  && left.reasonCode === right.reasonCode
  && left.hasStateField === right.hasStateField;

/**
 * 同じ識別の候補のまとめ（中身の違う候補が 2 件以上）。並び順に依らない値にするため、規則の digest の最も小さい候補（同じなら、その中で
 * 分類と理由のコードの並びの最も小さい候補）を元にし、分類と理由と状態の欄の印だけを替える。
 */
const conflictOf = (group: readonly DiscoveryCandidate[]): DiscoveryCandidate => {
  const keyOf = (candidate: DiscoveryCandidate): string => `${candidate.ruleDigest} ${candidate.classification} ${candidate.reasonCode}`;
  const [base] = [...group].sort((left, right) => compareCodeUnits(keyOf(left), keyOf(right)));
  if (base === undefined) {
    throw new RangeError('a conflict needs at least one candidate');
  }
  return Object.freeze({
    ...base,
    classification: CANDIDATE_REASON_CLASSIFICATIONS[DUPLICATE_IDENTITY_CONFLICT_REASON],
    reasonCode: DUPLICATE_IDENTITY_CONFLICT_REASON,
    hasStateField: group.some((candidate) => candidate.hasStateField),
  });
};

/** probe の型の鍵（型の digest。型がない・probe がない候補は同じ鍵 null）。 */
const shapeKeyOf = (candidate: DiscoveryCandidate): string | null => candidate.submissionProbe?.shapeDigest ?? null;

/** 書き込みの probe（結果が `API_CREATE`・`API_UPDATE`。`submissionProbeWriteOf`）を持つ候補か。 */
const hasWriteProbe = (candidate: DiscoveryCandidate): boolean =>
  candidate.submissionProbe !== undefined && submissionProbeWriteOf(candidate.submissionProbe.result) !== null;

/**
 * 型の鍵ごとの 1 件（型の鍵の最初に現れた順）。ふつうは最初に現れた候補。T38R2-fix の R2-I-1（Task 38 の設計書 7 章の最後の行）: 同じ型の鍵に、
 * 書き込みの probe の候補と書き込みでない probe の候補（2 つの要求を送った probe の最初の型など）があれば、並びの順に依らず、最初に現れた書き込みでない
 * 候補にする（止める側）。索引の型の digest（書き込みの probe の型だけ）、型で引く口（`candidateOfDiscoveryDocumentByShape`）、画面の API の行は、
 * まとめた後の行を使うので、その型を書き込みに使わない。
 */
const firstOfEachShape = (group: readonly DiscoveryCandidate[]): readonly DiscoveryCandidate[] => {
  const byShape = new Map<string | null, DiscoveryCandidate>();
  for (const candidate of group) {
    const key = shapeKeyOf(candidate);
    const kept = byShape.get(key);
    // `Map` の `set` は、すでにある鍵の位置を変えない（行の並びは型の鍵の最初に現れた順のまま）。
    if (kept === undefined || (hasWriteProbe(kept) && !hasWriteProbe(candidate))) {
      byShape.set(key, candidate);
    }
  }
  return [...byShape.values()];
};

/** 候補に、まとめた中身を当て、probe の結果だけを元の候補のものにする（probe がなければ持たない）。 */
const withMergedContents = (merged: DiscoveryCandidate, row: DiscoveryCandidate): DiscoveryCandidate => {
  const { submissionProbe: _ignored, ...contents } = merged;
  return Object.freeze(row.submissionProbe === undefined ? contents : { ...contents, submissionProbe: row.submissionProbe });
};

/**
 * 同じジョブの候補を、識別の digest ごとに 1 件にまとめる（純粋。入力を変えない）。並びは、最初に現れた順。中身の同じ重複は最初の 1 件、
 * 中身の違う重複は `conflictOf`（`DISPLAY_ONLY`・`DUPLICATE_IDENTITY_CONFLICT`、規則の digest は最小のもの、状態の欄の印はどれかにあれば真）。
 * T37c（Task 37 の設計書 3.4）: 同じ識別の digest で、送らずに観察する probe の型（型の digest）が違えば、型ごとに別の行として残す（同じボタンで型が
 * 違うのは、画面の状態で送り方が変わる印）。行は型ごとに最初に現れた候補で、索引に入る中身（規則の digest・分類・理由のコード・状態の欄の印）は、
 * 識別の digest の全体でまとめた値を、どの行にも同じく当てる（索引は識別の digest で 1 件にまとめ、違う中身を拒むため）。型のない候補（probe の
 * 対象でない、観察しなかった、要求がなかった）は 1 つの鍵として扱う。
 */
export const mergeDiscoveryCandidates = (candidates: readonly DiscoveryCandidate[]): readonly DiscoveryCandidate[] => {
  const groups = new Map<string, DiscoveryCandidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.identityDigest);
    if (group === undefined) {
      groups.set(candidate.identityDigest, [candidate]);
    } else {
      group.push(candidate);
    }
  }
  return Object.freeze([...groups.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) {
      throw new RangeError('a candidate group is never empty');
    }
    const rows = firstOfEachShape(group);
    if (group.every((candidate) => sameContents(first, candidate))) {
      return rows;
    }
    const conflict = conflictOf(group);
    return rows.map((row) => withMergedContents(conflict, row));
  }));
};

/** 成果物の、読んだ画面のすべての候補（読んだ順。まとめる前）。 */
export const discoveryCandidatesOf = (document: Pick<DiscoveryDocument, 'pages'>): readonly DiscoveryCandidate[] =>
  Object.freeze(readRecordsOf(document.pages).flatMap((record) => record.candidates));

/**
 * この画面の記録は読み切れたか（候補が見つからなければ、消えたと言える画面か）。画面の場所があり、`UNRELIABLE_INCOMPLETE_REASONS` の理由が
 * ないもの。判定の唯一の owner（CCX-10）: 読んだ画面の path（`discoveryReadPagePaths`）と、READ の確かめの対象の画面の読み取り
 * （`src/discovery/read-executor.ts` の `readCandidatePage`）が、ここを使う（`tests/architecture/read-check-ssot.test.ts`）。
 */
export const isDiscoveryPageReadInFull = (record: DiscoveryReadPageRecord): record is DiscoveryReadPageRecord & { readonly location: CandidateLocation } =>
  record.location !== null && !record.incompleteReasons.some((reason) => UNRELIABLE_INCOMPLETE_REASONS.has(reason));

/**
 * 候補が消えたと言える、読み切れた画面の path（重複なし、UTF-16 のコード単位の順。数の上限はない）。読んだ画面のうち、
 * 読み切れたもの（`isDiscoveryPageReadInFull`）だけ。索引の更新は、ここにある path の候補で今回ないものを `MISSING`、ほかの今回ない候補を
 * `NOT_REVISITED` にする。
 */
export const discoveryReadPagePaths = (document: Pick<DiscoveryDocument, 'pages'>): readonly string[] => {
  const paths = new Set<string>();
  for (const record of readRecordsOf(document.pages)) {
    if (isDiscoveryPageReadInFull(record)) {
      paths.add(record.location.path);
    }
  }
  return Object.freeze([...paths].sort(compareCodeUnits));
};

/** 件数の要約（読んだ画面、読まなかった画面（書かなかった分を含む）、候補（まとめる前））。 */
export const discoverySummaryOf = (
  document: Pick<DiscoveryDocument, 'pages' | 'omittedUnreadPages' | 'authentication' | 'safetyViolation'>,
): DiscoverySummary => {
  const records = readRecordsOf(document.pages);
  return Object.freeze({
    pagesRead: records.length,
    pagesNotRead: document.pages.length - records.length + document.omittedUnreadPages,
    candidates: records.reduce((total, record) => total + record.candidates.length, 0),
    ...authenticationSummaryPartOf(document),
    ...safetyViolationSummaryPartOf(document),
  });
};

/** 巡回の上限による終わり方（Run Status の入力の `crawlLimitReached`）。 */
const CRAWL_LIMIT_END_REASONS: ReadonlySet<DiscoveryEndReason> = new Set<DiscoveryEndReason>(['MAX_PAGES_REACHED', 'MAX_RUNTIME_REACHED']);

/**
 * 発見の Run Status（成果物の `runStatus`。ワーカーの終了コードと、ジョブの行の Run の状態になる）。判定は、Run Status の唯一の owner
 * `deriveRunStatus` に任せ、ここでは発見の事実を、その入力に写すだけにする（GATE-ARCH05）。
 * - 違反（終わり方 `SAFETY_VIOLATION`）→ 違反の件数。PREFLIGHT の失敗 → `preflightFailed`。
 * - 上限（読んだ画面の数、実行の時間、深さ）と、書かなかった読まなかった画面 → `crawlLimitReached`。
 * - 止める要求とセッションの切れ（読み切る前に止まった）→ `executionComplete` が偽。
 * - 読まなかった画面（設定どおりの除外 `EXCLUDED` を除く）→ `skippedRequiredWork`、読み込みの失敗 → `failedRequiredWork`、読み切れなかった
 *   画面 → `incompleteCollectorCount`。
 * 結果: 違反は `ABORTED_BY_SAFETY`、PREFLIGHT の失敗は `FAILED`、すべて読み切れて除外のほかに読まなかった画面がなければ `COMPLETE`、ほかは
 * `PARTIAL`。
 */
export const discoveryRunStatusOf = (
  input: Pick<DiscoveryDocument, 'endReason' | 'pages' | 'omittedUnreadPages'>,
): RunStatus => {
  const records = readRecordsOf(input.pages);
  const unreadReasons = input.pages.flatMap((page) => (page.state === 'NOT_READ' ? [page.reason] : []));
  return deriveRunStatus({
    preflightFailed: input.endReason === 'PREFLIGHT_FAILED',
    safetyInvariantViolations: input.endReason === 'SAFETY_VIOLATION' ? 1 : 0,
    safetyLedgerTruncated: false,
    incompleteReasons: [],
    unhandledFailures: 0,
    crawlLimitReached: CRAWL_LIMIT_END_REASONS.has(input.endReason)
      || unreadReasons.includes('MAX_DEPTH_REACHED')
      || input.omittedUnreadPages > 0,
    requiredArtifactsValid: true,
    executionComplete: input.endReason === 'COMPLETED' || CRAWL_LIMIT_END_REASONS.has(input.endReason),
    skippedRequiredWork: unreadReasons.filter((reason) => !EXPECTED_UNREAD_REASONS.has(reason)).length,
    blockedRequiredWork: 0,
    timedOutRequiredWork: 0,
    notObservedRequiredWork: 0,
    notVerifiedRequiredWork: 0,
    // DEF-136: エラーの状態の画面も、読み込みの失敗と同じく失敗した仕事に数える。
    failedRequiredWork: unreadReasons.filter((reason) => reason === 'NAVIGATION_FAILED' || reason === 'HTTP_ERROR_STATUS').length,
    incompleteCollectorCount: records.filter((record) => record.incompleteReasons.length > 0).length,
  });
};
