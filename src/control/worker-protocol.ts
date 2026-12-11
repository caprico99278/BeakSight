// 画面のサーバ（親）と監査のワーカー（子）の IPC の契約の唯一の owner（Task 24 の設計書 4.3、5 章。T24d）。
// - 版つき（`WORKER_PROTOCOL_VERSION`）。親 → 子: `START`、`STOP`。子 → 親: `READY`、`RUN_STARTED`、`PROGRESS`、`NOTICE`、`AUTH_STATE`、
//   `HEARTBEAT`、`RUN_FINALIZING`（DEF-143。「Run の終わり」の段に入る知らせ）、`FINISHED`、`FAILED`。
// - 認証つきの監査（Task 25 の設計書 4.4。T25d）: `START` の省略できる `authentication` に、親が開始の直前に検証した認証の設定の文書（秘密を
//   含まない）と、プロファイルの `approvedTestOrigins` と、その 2 つの SHA-256（`workerAuthenticationDigestOf`）を入れる。子 → 親の
//   `AUTH_STATE` は、ログインの段とセッションの状態の知らせ（値と秘密を含まない。`SESSION_LOST` だけ、止まったページの URL を持つ）。
// - 自動ログイン（Task 26 の設計書 3 章、4.4、4.5。T26d-2）: `START` に、ジョブの種類（`jobKind`。`AUDIT`・`LOGIN_CHECK`）と、自動ログインの
//   ときだけ `authentication.automatedLogin`（資格情報の改訂の番号と、資格情報のフォルダを決める根の絶対パス。どちらも秘密でない）を足した。
//   資格情報の値・暗号文・ユーザー名は `START` に入れない（スキーマの `additionalProperties: false` で拒む。復号はワーカーだけ）。SHA-256
//   （`workerAuthenticationDigestOf`）は、ジョブの種類と `automatedLogin` も含める。`AUTH_STATE` は、自動ログインの段の結果（閉じた一覧の結果、
//   送信したか、`Retry-After` の期限、フォームの確かめの理由のコード）を `automatedLogin` で持てる（値・誤りの文・URL は持てない）。
// - 発見のジョブ（Task 27 の設計書 4.6。T27d）: `DISCOVERY` の `START` は、認証つき（`authentication`）だけ。`FINISHED` は、候補を載せず、
//   `discovery.json` の場所（`outcome.runDirectory`）と、Run を実行した結果だけの件数の要約（`discovery`）を持てる。
// - READ の確かめのジョブ（Task 27 の設計書 4.5、4.6。T27e）: `READ_CHECK` の `START` は、認証つき（`authentication`）で、定義の一覧（`readChecks`。
//   1 件以上（L4: 上限なし）。定義の ID・版・対象の候補の画面・定義の中身。ワーカーは管理データを読まないので、親が入れる）を必ず持つ。
//   ほかの種類は持たない。秘密に見える名前の送る値は、契約で拒む（保存の拒否と同じ判定 `isSecretUrlQueryParameterName`。fail-closed）。`FINISHED` は、
//   結果を載せず、`read-evidence.json` の場所（`outcome.runDirectory`）と、Run を実行した結果だけの件数の要約（`readCheck`）を持てる。
// - 書き込みのジョブ（Task 30 の設計書 3 章の「送る直前の確かめ直し」「予約の締め」、4 章の「IPC」。T30e。版を `/2` に上げた）: `WRITE_CREATE` の
//   `START` は、認証つき（ログインを使う方式）で、書き込みの指定（`write`。シナリオの id と版、許可の id、承認した候補の要求の形、書き込みの画面、
//   候補の 2 つの digest、候補の欄の名前と型と状態、送る値（生成した値）、検証の指定、照合の READ（生成した値を結び付けた後の定義））を必ず持つ。
//   ほかの種類は持てない。資格情報・Cookie・CSRF のトークン・hidden の値は持たない（スキーマで項目を置かない）。子 → 親の
//   `WRITE_RECHECK_REQUEST`（送る直前の確かめ直しの依頼。1 つのジョブで 1 回）と、親 → 子の `WRITE_RECHECK_RESULT`（許すか、拒む理由）、子 → 親の
//   `WRITE_SUBMISSION`（送信の報告。1 回）を足した。ワーカーは、親の結果を待ってから送る（L12b: 待つ期限なし）。
//   T40a（Task 40 の設計書 3.2）: `WRITE_CREATE` の書き込みの指定に、送り方 API の形（`WorkerStartApiWrite`。`transport: 'API'`）を足した（版は
//   変えない。form の書き込みの指定は今のまま）。照合の READ の `{id}` の型の画面の READ は、API の書き込みの指定だけで受ける。
//   W-FIX（設計書 `2026-11-14-beaksight-slim-and-simplify-design.md` 5.4）: 親は、書き込みの種類の `START` を送らない（単独の開始を外した）。ワーカーも
//   受けない（`JOB_KIND_NOT_SUPPORTED`）。この形の確かめは、書き込みの段の `NEXT_STAGE` を `START` の形にした写し（`nextStageWriteStartOf`）に使うので残す
//   （通信の形は変わらないので、版は変えない）。
// - 入口の確かめのジョブ（Task 43 の設計書 4.3。T43c）: `ENTRY_CHECK` の `START` は、認証の指定を持たない。`FINISHED` は、読んだ事実と案を載せず、
//   `entry-check.json` の場所（`outcome.runDirectory`）と、Run を実行した結果だけの件数の要約（`entryCheck`）を持てる。
// - まとめて実行（FM2d）: `START` は 1 回のまま、`chain`（段の並び。閉じた一覧 `WORKER_CHAIN_STAGE_SEQUENCES`。認証つきだけ）を持てる。親 → 子の `NEXT_STAGE`
//   （次の段のジョブの ID と種類、READ の確かめなら定義の一覧）と `CHAIN_END`。`FINISHED` は未完了の理由のコード（`incompleteReasonCodes`。コードだけ）を持てる。
//   ログインの状態は通信に載せない（ワーカーのメモリの中だけで段の間に渡す）。
// - 値の一覧（メッセージの種類、理由など）は、ここに `as const` の凍結した配列として 1 回だけ置き、型はその配列から導く。JSON Schema
//   （`schemas/control/worker-message.schema.json`）の enum・const・上限は、この一覧と定数に一致することをテストで固定する
//   （`tests/unit/worker-protocol.test.ts`、`tests/unit/schema-enum-consistency.test.ts`）。
// - 検証の関数（`validateParentToWorkerMessage`、`validateWorkerToParentMessage`）は、受けた値の写しを取り（`structuredClone`。Proxy・関数・
//   Symbol などの写せない値は拒否）、写しの形をスキーマで確かめ、スキーマで書けない規則（ターゲット JSON のパス、Run のディレクトリの
//   相対パス、Run の ID、項目どうしの組み合わせ、文字列の文字と UTF-16 の長さ）を確かめてから、深く凍結した写しを返す。親も子もこれを使う。
//   形の違う値は、すべて拒否する（fail-closed）。受けた側は、その相手を信用しない（親は子を止める。子は止まる）。
// - 写しの一覧: `src/control/` は、`src/cli/`（Playwright を読み込む）と `src/orchestration/` を実行時に読み込めない（Gate
//   `control-boundary.test.ts` の (b)、`local-ui-boundary.test.ts` の (g)）。そのため、結果の種類（`AUDIT_RUN_OUTCOME_KINDS`）、再開の判断
//   （`AUDIT_RUN_RESUME_DECISION_KINDS`）、監査の外の失敗の種類（`CLI_FAILURE_KINDS`）、知らせの種類（`RunNotice`）は、ここに写しを置く。
//   元の一覧との一致は、テスト（`tests/unit/worker-protocol.test.ts`）と、ワーカーの対応表の型（`src/worker/`）で確かめる。
// Node 専用。Playwright と監査エンジン（`src/browser/`、`src/safety/`、`src/orchestration/`）を import しない。
import { isAbsolute } from 'node:path';
import { apiArrayElementPathOf, pathShapeEndsWithRecordId } from '../core/api-request-shape.js';
import { isPortableRelativeArtifactPath } from '../core/artifact-layout.js';
import type { AuditSendPolicyName } from '../core/audit-send-policy.js';
import {
  INCOMPLETE_REASON_CODES,
  RUN_STATUSES,
  type IncompleteReasonCode,
  type JobSafetyViolation,
  type RunAuthenticationSummary,
  type RunId,
  type RunProgressReport,
  type RunStatus,
} from '../core/contracts.js';
import type { SessionLossEvidence } from '../core/evidence-types.js';
import { isRunId, isSha256Fingerprint, sha256HexOfBytes, sha256HexOfText } from '../core/ids.js';
import { errorCodeOf } from '../core/errors.js';
import { deepFreeze } from '../core/immutable.js';
import { jsonPointerOf } from '../core/json-pointer.js';
import { apiKeyFieldValueTypeOf, isJsonValueConvertible } from '../core/json-value.js';
import { MINUTE_MS } from '../core/time-units.js';
import { isSecretUrlQueryParameterName } from '../core/secret-query-names.js';
import { hasValueLikePathSegment } from '../core/url-path-redaction.js';
import { sortedKeysJsonOf } from '../core/sorted-keys-json.js';
import { hasControlOrLineSeparator, hasLoneSurrogate, replaceControlOrLineSeparators, replaceLoneSurrogates } from '../core/text.js';
import { isCompactUtcTimestamp } from '../core/utc-timestamp.js';
import { canonicalHttpOriginOf, isOriginInAllowedOrigins } from '../core/normalize-url.js';
import { isMethodOverrideFieldName, type CandidateField, type CandidateFieldType, type CandidateLocation } from '../discovery/candidate-contracts.js';
import { isApiRowKeyNameUsable, readParametersHaveDestructiveWord } from '../discovery/classify.js';
import { SEARCH_CHECK_TEXT_VALUES, type SearchCheckCombo } from '../discovery/search-check-plan.js';
import { PATH_TEMPLATE_ID_SEGMENT, concretePathOfTemplate } from '../discovery/fingerprint.js';
import {
  readListPagePathOf,
  readListPagePathOfEditTemplate,
  hasGeneratedValueExpectation,
  isReadCheckPageTemplatePath,
  isSendableField,
  type ReadCheckDefinition,
} from '../discovery/read-check-contracts.js';
import {
  isLoginObservedQueryName,
  isLoginObservedQueryValue,
  isLoginObservedStorageKeyShape,
  isLoginObservedSuccessSelector,
  type LoginObservedStorageKeyShape,
  type LoginObservedQuery,
  type LoginObservedSuccessSelector,
} from '../discovery/login-observation.js';
import {
  ACTION_BLOCK_REASONS,
  SUBMISSION_STATES,
  type ActionBlockReason,
  type ApprovalSummaryFacts,
  type SubmissionState,
} from './actions/action-contracts.js';
import type {
  FormRecordIdSpec,
  ScenarioApiSpec,
  ScenarioRecordIdSpec,
  ScenarioRequestShape,
  ScenarioResultJudgement,
} from './approval/scenario-contracts.js';
import { API_SCENARIO_TRANSPORT } from '../core/scenario-transport.js';
// CC-106（PRE42-CC の組 2）: UPDATE のシナリオの種類（T32d。承認の要約の種類と、書き込みの指定の UPDATE の指定の有無を照らす）。シナリオの契約は
// IPC の契約を読む（ID の形）ので、循環しないように core の owner から読む。
import { UPDATE_SCENARIO_KIND } from '../core/scenario-kind.js';
// PRE42-CC 組 UI-K（N4-8f）: ジョブの種類の一覧と名前つきの定数の定義（画面のブラウザ側も読む純粋なファイル）。ここは公開し直す。
import {
  WORKER_AUDIT_JOB_KIND,
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_ENTRY_CHECK_JOB_KIND,
  WORKER_JOB_KINDS,
  WORKER_LOGIN_CHECK_JOB_KIND,
  WORKER_READ_CHECK_JOB_KIND,
  WORKER_WRITE_CREATE_JOB_KIND,
  WORKER_WRITE_UPDATE_JOB_KIND,
  type WorkerJobKind,
} from '../core/audit-job-values.js';
// PRE42-CC 組 UI-K2（CC-113）: 認証の状態の一覧の定義（画面のブラウザ側も読む純粋なファイル）。ここは公開し直す。
import { WORKER_AUTH_STATES, WORKER_AWAITING_LOGIN_STATE, type WorkerAuthState } from '../core/worker-auth-states.js';
import type { AuthSetup } from './auth/auth-setup-contracts.js';
import { isLoopbackOrigin } from './profile-policy.js';
import {
  LOGIN_STATE_NAME_OUTCOMES,
  MAX_LOGIN_STATE_NAME_DOMAIN_LENGTH,
  MAX_LOGIN_STATE_NAME_PATH_LENGTH,
  type LoginStateNameRecord,
} from './auth/authenticated-state.js';
import type { SeedRecord } from './data-rules/scenario-data.js';
import {
  AUTOMATED_LOGIN_FAILURE_RESULTS,
  AUTOMATED_LOGIN_RATE_LIMITED_RESULT,
  AUTOMATED_LOGIN_SUBMISSION_SENT,
  AUTOMATED_LOGIN_SUCCEEDED,
  type AutomatedLoginResult,
  type AutomatedLoginSubmission,
} from './auth/automated-login-results.js';
import { MIN_PROFILE_REVISION } from './contracts.js';
import { validateControlDocument } from './control-schema-validator.js';
import { ENTRY_CHECK_END_REASONS, ENTRY_CHECK_FIELDS, isAcceptedEntrySelector, type EntryCheckField, type EntryCheckSummary } from './entry-check.js';
import { isAcceptedTargetConfigPath } from './profile-policy.js';

// ---------------------------------------------------------------------------------------------------------------
// 値の一覧と上限
// ---------------------------------------------------------------------------------------------------------------

/**
 * IPC のメッセージの版。スキーマの `$defs/protocol` の const と一致する。OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3）で 3 に上げた
 * （ログインの直後の登録 `loginRegistration`、値の受け取りのメタデータ、ログインの終わりを判定できるかの印、登録の往復のメッセージを足したため）。
 * OP-H（撮影 UI-W4 の 3）で 6 に上げた（`START` の `chain` に、チェックした画面の数 `writeScreenCount` を足したため）。
 * OP-L（L2）で 7 に上げた（`CREDENTIAL_SAVED` に、書けなかった理由のコード `failureCode` を足したため）。
 * WSO で 9 に上げた（段の並びに「チェックした画面だけ」の点検の段 1 つを足し、`START` の `chain` に読む画面 `checkedScreenPages` を足したため）。
 * RCA-5・RCA-6（検索の確かめの設計書 2.5）で 10 に上げた（READ の確かめの段の `START`・`NEXT_STAGE`・`RELOGIN_STAGE` に検索の確かめの組 `searchChecks` を足し、
 * 定義の一覧を空にできるようにし、DEF-235 の番号 `recordIds` を外し、件数の要約に組の数と誤りの数を足したため）。
 * PERF-06 L6 で 11 に上げた（L4 の `NEXT_STAGE.laneLogin` と L3 の子 → 親の `LANE_CHECKED` を足したため。設計者の判断で L5・L6 の後に 1 回だけ）。
 * SWAP-2 B2（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 7 章）で 12 に上げた（親 → 子の `HANDOVER`、`START.resumeRunId`、`FINISHED.handedOver` を足したため）。
 * RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D2）で 13 に上げた（`START.chain.finishedAuditRunDirectory` を足し、そのときは並びの後の段から
 * 始められるようにしたため）。
 * RS2（同じ設計書の D4）で 14 に上げた（`START.chain.discoveryResume` を足し、止まった操作さがしの Run の続きから始められるようにしたため）。
 */
export const WORKER_PROTOCOL_VERSION = 'beaksight-worker-message/14';

/**
 * OP-1: ログインの段の後に、ワーカーが親の登録の返事（`CREDENTIAL_SAVE_ALLOWED`・`LOGIN_REGISTERED`・`LOGIN_REGISTRATION_SKIPPED`）を待つ上限（ms。1 分）。
 * 過ぎたら、今の設定のまま点検を続ける（受け取った値は捨てる）。
 */
export const WORKER_LOGIN_REGISTRATION_TIMEOUT_MS = 60_000;

/** 親（画面のサーバ）から子（ワーカー）へのメッセージの種類。 */
// ML-a（設計書 `2026-10-19-beaksight-manual-login-pass-through-design.md` 2.2）: `LOGIN_CONFIRMED`（利用者が「ログインを終えた」を押した）。
// FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の次の段（`NEXT_STAGE`）と、次の段を始めない（`CHAIN_END`）。
// OP-1: ログインの直後の登録の往復（値の保存の許し、登録した新しい設定、登録を飛ばした）。
export const PARENT_TO_WORKER_MESSAGE_TYPES = Object.freeze([
  'START', 'STOP', 'WRITE_RECHECK_RESULT', 'LOGIN_CONFIRMED', 'NEXT_STAGE', 'CHAIN_END',
  'CREDENTIAL_SAVE_ALLOWED', 'LOGIN_REGISTERED', 'LOGIN_REGISTRATION_SKIPPED',
  // DEF-200: ログインの切れの後に、自動ログインでログインし直して、同じ段を新しいジョブで続ける（`RELOGIN_STAGE`）。
  'RELOGIN_STAGE',
  // SWAP-2 B2: 点検の段を画面の区切りで止め、新しい版のワーカーに引き継ぐ（`HANDOVER`）。
  'HANDOVER',
] as const);

/** 子（ワーカー）から親（画面のサーバ）へのメッセージの種類。 */
export const WORKER_TO_PARENT_MESSAGE_TYPES = Object.freeze([
  'READY',
  'RUN_STARTED',
  'PROGRESS',
  'NOTICE',
  'AUTH_STATE',
  'HEARTBEAT',
  // DEF-143: 「Run の終わり」の段（集計・成果物の書き出し・止めたときの片付け）に入る知らせ。親は、その段の間だけ途絶えの上限を延ばす。
  'RUN_FINALIZING',
  'FINISHED',
  'FAILED',
  // T30e: 書き込みのジョブの、送る直前の確かめ直しの依頼と、送信の報告。
  'WRITE_RECHECK_REQUEST',
  'WRITE_SUBMISSION',
  // OP-1: 受け取った資格情報を保存したか（値を持たない）。
  'CREDENTIAL_SAVED',
  // PERF-06 L3: 2 本目のログインのあった操作のさがしの段で、1 本目の系列の最初の作業が無事だったか（自動ログインを止めるかの判断に使う）。
  'LANE_CHECKED',
] as const);

/** メッセージの種類のすべて（親 → 子、子 → 親の順。スキーマの最上位の `oneOf` の順）。 */
export const WORKER_MESSAGE_TYPES = Object.freeze([...PARENT_TO_WORKER_MESSAGE_TYPES, ...WORKER_TO_PARENT_MESSAGE_TYPES] as const);
export type WorkerMessageType = (typeof WORKER_MESSAGE_TYPES)[number];

/** 再開の判断の種類（`AUDIT_RUN_RESUME_DECISION_KINDS`、`src/orchestration/audit-run.ts` の写し）。 */
export const WORKER_RESUME_DECISION_KINDS = Object.freeze(['NEW_RUN', 'RESUME', 'FINALIZE_ONLY'] as const);
export type WorkerResumeDecisionKind = (typeof WORKER_RESUME_DECISION_KINDS)[number];

/** 実行中の知らせの種類（`RunNotice`、`src/orchestration/run-coordinator.ts` の写し）。スキーマの `notice` の分岐の const の順。 */
export const WORKER_NOTICE_KINDS = Object.freeze(['SITE_UNAVAILABLE_RECHECK', 'SITE_UNAVAILABLE_SLOWDOWN', 'SERVICE_REQUEST_PACING_WAIT'] as const);
export type WorkerNoticeKind = (typeof WORKER_NOTICE_KINDS)[number];

/**
 * ジョブの種類（Task 26 の設計書 4.5。T26c で `src/control/job/job-records.ts` に作り、T26d-2 で、ワーカーからも読めるここへ移した。
 * `AUDIT_JOB_KINDS` は、この一覧そのもの）。
 * - `AUDIT`: 監査（公開の監査、手動のログインの後の監査、自動ログインの後の監査）。
 * - `LOGIN_CHECK`: ログインの検証（自動ログインの段だけを行い、結果を送って終わった。Q55 で始める口とワーカーの対応を外した。前に作った行を読むために
 *   一覧に残す。受けたワーカーは `JOB_KIND_NOT_SUPPORTED` で拒む）。
 * - `DISCOVERY`: 操作の候補の発見（Task 27 の設計書 3 章、4.6。T27c で足した。ワーカーの対応は T27d）。
 * - `READ_CHECK`: READ の確かめ（Task 27 の設計書 3 章、4.5、4.6。T27c で足した。ワーカーの対応は T27e）。
 * - `WRITE_CREATE`: 承認された CREATE の書き込み（Task 30 の設計書 3 章の「記録」。T30d で足した。始める口・IPC の中身・ワーカーの対応は
 *   T30e・T30f。それまでは、ワーカーが `JOB_KIND_NOT_SUPPORTED` で拒む）。
 * - `WRITE_UPDATE`: 承認された UPDATE の書き込み（Task 31 の設計書 3 章の「記録」。T31e で足した。始める口・IPC の中身・ワーカーの対応は
 *   T31f・T31g。それまでは、ワーカーが `JOB_KIND_NOT_SUPPORTED` で拒む）。
 * - `ENTRY_CHECK`: 入口の確かめ（Task 43 の設計書 4.3。T43c）。ログインの状態を持たない読み取りだけの Context で開始の URL を 1 回読み、ログインの
 *   画面の案を作る。`START` は認証の指定を持たない。
 * 値は後ろに足すだけにする（管理データの公開済みの版の CHECK は、公開した時点の写しで固定している。`migrations.ts`）。ワーカーがまだ対応して
 * いない種類の `START` は、ワーカーが `FAILED`（`JOB_KIND_NOT_SUPPORTED`）で拒む（監査として扱わない。T27c）。
 * PRE42-CC 組 UI-K（N4-8f）: 一覧と名前つきの定数（`WORKER_*_JOB_KIND`。監査、ログインの検証、発見、READ の確かめ、登録と更新の書き込み、入口の
 * 確かめ）の定義は、画面のブラウザ側からも読める純粋なファイル `src/core/audit-job-values.ts` に移し、ここは同じ名前で公開し直す（定義は 1 か所）。
 */
export {
  WORKER_AUDIT_JOB_KIND,
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_ENTRY_CHECK_JOB_KIND,
  WORKER_JOB_KINDS,
  WORKER_LOGIN_CHECK_JOB_KIND,
  WORKER_READ_CHECK_JOB_KIND,
  WORKER_WRITE_CREATE_JOB_KIND,
  WORKER_WRITE_UPDATE_JOB_KIND,
  type WorkerJobKind,
};

/**
 * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の段の種類（閉じた一覧）。
 */
export const WORKER_CHAIN_STAGE_KINDS = Object.freeze(['AUDIT', 'DISCOVERY', 'READ_CHECK'] as const satisfies readonly WorkerJobKind[]);
export type WorkerChainStageKind = (typeof WORKER_CHAIN_STAGE_KINDS)[number];

/**
 * FM2d: まとめて実行の段の並び（閉じた一覧）。監査 → 発見 → READ の確かめ（`TEST_AUTH_PASSIVE` と、MI-5 から `TEST_APPROVED_WRITE` も）。MI-C（MI-5 の
 * 発見事項）: 書き込みのモードの前の並び（発見 → READ の確かめ）は、どのモードも使わなくなったので、契約から外した（その並びの `START` は拒む）。
 * モードとの対応は、ジョブの管理の決まり（`src/control/job/stage-chain-policy.ts`）が持つ。
 */
export const WORKER_CHAIN_STAGE_SEQUENCES = Object.freeze([
  Object.freeze(['AUDIT', 'DISCOVERY', 'READ_CHECK'] as const),
  // WSO: 「チェックした画面だけ」の点検（点検の段 1 つ。その後に書き込みの段。`writeStages` と読む画面 `checkedScreenPages` と必ず一緒）。
  Object.freeze(['AUDIT'] as const),
] as const);
export type WorkerChainStageSequence = (typeof WORKER_CHAIN_STAGE_SEQUENCES)[number];

/** FM2d: `FINISHED` の未完了の理由のコード（core の `INCOMPLETE_REASON_CODES` そのもの。スキーマの enum との対応のため、この名前でも公開する）。 */
export const WORKER_INCOMPLETE_REASON_CODES = INCOMPLETE_REASON_CODES;

/**
 * OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.2 の案 C）: まとめて実行の最後に足す、書き込みの段の種類（閉じた一覧）。`START` の `chain` に
 * 書き込みの段の印（`writeStages`）があるときだけ、読み取りの段の後に、親が `NEXT_STAGE` で指す（チェックした画面ごとに、登録 →（あれば）更新）。
 */
export const WORKER_CHAIN_WRITE_STAGE_JOB_KINDS = Object.freeze(['WRITE_CREATE', 'WRITE_UPDATE'] as const satisfies readonly WorkerJobKind[]);
export type WorkerChainWriteStageJobKind = (typeof WORKER_CHAIN_WRITE_STAGE_JOB_KINDS)[number];

/** FM2d: 次の段になれる種類（最初の段にだけなる監査を除く）。OP-2: 書き込みの段も足した。 */
export const WORKER_NEXT_STAGE_JOB_KINDS = Object.freeze(['DISCOVERY', 'READ_CHECK', ...WORKER_CHAIN_WRITE_STAGE_JOB_KINDS] as const);
export type WorkerNextStageJobKind = (typeof WORKER_NEXT_STAGE_JOB_KINDS)[number];

/** OP-2: 次の段が書き込みの段か。 */
export const isWorkerChainWriteStageJobKind = (kind: string): kind is WorkerChainWriteStageJobKind =>
  (WORKER_CHAIN_WRITE_STAGE_JOB_KINDS as readonly string[]).includes(kind);

/** SWAP-2 B2: 引き継ぎの印（`FINISHED.handedOver`）が要る理由のコード（契約の確かめとワーカーが使う）。 */
export const HANDED_OVER_REASON_CODE = 'RUN_INTERRUPTED' satisfies IncompleteReasonCode;

/**
 * FM2d: まとめて実行のワーカーが、途中の段の `FINISHED` を送ってから、親の `NEXT_STAGE` か `CHAIN_END` を待つ上限（ms）。過ぎたら、次の段を始めずに、
 * その段の終了コードで終える。親の判定は、成果物の読み直しと管理データの読み書きだけなので、この時間より十分に短い。
 */
export const WORKER_NEXT_STAGE_TIMEOUT_MS = 60_000;

/** 入口の確かめの件数の要約の終わり方（`src/control/entry-check.ts` の一覧そのもの。スキーマの enum との対応のため、この名前でも公開する）。 */
export const WORKER_ENTRY_CHECK_END_REASONS = ENTRY_CHECK_END_REASONS;

/** 書き込みの指定（`write`）を持つジョブの種類（T31f。CREATE と UPDATE。凍結）。 */
export const WORKER_WRITE_JOB_KINDS = Object.freeze([WORKER_WRITE_CREATE_JOB_KIND, WORKER_WRITE_UPDATE_JOB_KIND] as const);
export type WorkerWriteJobKind = (typeof WORKER_WRITE_JOB_KINDS)[number];

/** 書き込みの指定を持つジョブの種類か（T31f）。 */
export const isWorkerWriteJobKind = (jobKind: string): jobKind is WorkerWriteJobKind => (WORKER_WRITE_JOB_KINDS as readonly string[]).includes(jobKind);

/**
 * 送る直前の確かめ直しを、親が拒む理由（T30e。閉じた一覧）。
 * - `GRANT_INVALID`: 実行の許可の確かめ直し（`assertGrantStillValid`）が通らない（撤回、期限切れの承認、事実の変化など）。
 * - `FACTS_UNAVAILABLE`: 承認を縛る管理データの外の事実（`approvalExternalFactsOf`）を求められない。
 * - `RECHECK_REPEATED`: 1 つのジョブで 2 回目の依頼（1 回だけ）。
 * 拒むときは、親は `STOP` も送る。
 */
export const WORKER_WRITE_RECHECK_REJECTION_REASONS = Object.freeze(['GRANT_INVALID', 'FACTS_UNAVAILABLE', 'RECHECK_REPEATED'] as const);
export type WorkerWriteRecheckRejectionReason = (typeof WORKER_WRITE_RECHECK_REJECTION_REASONS)[number];

/** 送信の状態（`WRITE_SUBMISSION`。`src/control/actions/action-contracts.ts` の `SUBMISSION_STATES` そのもの。スキーマの enum との対応のため、この名前でも公開する）。 */
export const WORKER_WRITE_SUBMISSION_STATES = SUBMISSION_STATES;

/** 送らずに止めた理由（`WRITE_SUBMISSION`。`ACTION_BLOCK_REASONS` そのもの）。 */
export const WORKER_WRITE_BLOCK_REASONS = ACTION_BLOCK_REASONS;

// L12b（S17）: ワーカーが送る直前の確かめ直しの結果を待つ上限（前は 10 秒）は撤廃した（定数は LZ-1 で消した）。

// L13（N28）・L4（COV-7）: 書き込みの指定の送る値の数・候補の欄の数と、`START` の定義の一覧の件数の上限は撤廃した（スキーマの上限も外した。定数は
// LZ-1 で消した）。

/**
 * ワーカーがまだ対応していない種類の `START` を拒む理由（T27c。Task 27 の設計書の変更履歴「Blocker: T27c」の行の (2)）。設定を読まず、
 * ログインも監査もせずに、`FAILED` で送って終える（fail-closed）。
 */
export const WORKER_JOB_KIND_NOT_SUPPORTED_REASON = 'JOB_KIND_NOT_SUPPORTED';

/**
 * フォームの確かめが通らない理由のコード（入力の部品 `src/browser/login-form-submitter.ts` の `LOGIN_FORM_INVALID_REASONS` の写し。
 * `src/control/` は `src/browser/` を読み込めない（Gate `control-boundary.test.ts` の (b)）。元の一覧との一致は
 * `tests/unit/worker-protocol-automated-login.test.ts` と、ワーカーの対応の型（`src/worker/audit-worker-session.ts`）で確かめる）。秘密でない。
 */
export const WORKER_LOGIN_FORM_INVALID_REASONS = Object.freeze([
  'SELECTOR_NOT_UNIQUE',
  'USERNAME_FIELD_INVALID',
  'PASSWORD_FIELD_INVALID',
  'SUBMIT_BUTTON_INVALID',
  'NOT_SAME_FORM',
  'METHOD_NOT_POST',
  'ACTION_NOT_ALLOWED',
  'FORM_TARGET_NOT_SELF',
  'FORM_UNREADABLE',
] as const);
export type WorkerLoginFormInvalidReason = (typeof WORKER_LOGIN_FORM_INVALID_REASONS)[number];

/** フォームの確かめの理由のコードを持つ結果（管理データの版 4 の `auto_login_attempts` の CHECK も使う）。 */
export const WORKER_LOGIN_FORM_INVALID_RESULT = 'LOGIN_FORM_INVALID' satisfies AutomatedLoginResult;

/** 資格情報の改訂の番号の最小値（資格情報のファイルの `credentialRevision` は 1 から。プロファイルの改訂と同じ値）。 */
const MIN_WORKER_CREDENTIAL_REVISION = MIN_PROFILE_REVISION;

/**
 * 認証の状態の知らせ（`AUTH_STATE`）の値（Task 25 の設計書 4.4。T25d）。値と秘密を含まない。
 * - `AWAITING_LOGIN`: ログイン用の Browser でログインの画面を開いた。人がログインするのを待っている。
 * - `AUTHENTICATED`: 成功の条件に当たった。認証済みの状態をメモリに取り出し、ログイン用の Browser を閉じた。
 * - `AUTH_SETUP_REQUIRED`: ログインの段を続けられない（ログイン用の Context が閉じた、Guard の準備の前の移動など。設定を見直す）。
 * - `UNSUPPORTED_AUTH_STATE`: 成功の条件に当たったが、許可 Origin の Cookie も localStorage もなかった（別の Origin や sessionStorage に頼る認証）。
 * - `SESSION_LOST`: 監査の段で、セッションが切れた（Run は `AUTH_SESSION_LOST` で止まる）。止まったページの URL を持つ。
 * - `LOGIN_TIMEOUT`: 名前つきの時間の中に、成功の条件に当たらなかった。
 * - `LOGIN_ATTEMPTS_EXCEEDED`: 送信先への POST が、回数の上限で止められた。
 * - `AUTOMATED_LOGIN_FAILED`（T26d-2）: 自動ログインの段が成功以外で終わった（止める要求で終わった場合を含む）。結果は `automatedLogin`。
 * PRE42-CC 組 UI-K2（CC-113）: 一覧の定義は、画面のブラウザ側からも読める純粋なファイル `src/core/worker-auth-states.ts` に移し、ここは同じ名前で
 * 公開し直す（定義は 1 か所）。
 */
export { WORKER_AUTH_STATES, WORKER_AWAITING_LOGIN_STATE, type WorkerAuthState };

/** 自動ログインの段が成功以外で終わった状態（T26d-2。`automatedLogin` の結果が必ずあり、`SUCCEEDED` でない）。 */
export const WORKER_AUTOMATED_LOGIN_FAILED_STATE = 'AUTOMATED_LOGIN_FAILED' satisfies WorkerAuthState;

/**
 * 自動ログインの結果（`automatedLogin`）を持てる状態（T26d-2）。`AUTHENTICATED` と `UNSUPPORTED_AUTH_STATE` は、成功（`SUCCEEDED`）の結果だけ
 * （`UNSUPPORTED_AUTH_STATE` は、ログインは成功したが、許可 Origin の状態がなかった）。手動のログインでは、どの状態も結果を持たない。
 */
const AUTH_STATES_WITH_AUTOMATED_LOGIN: ReadonlySet<WorkerAuthState> = new Set([
  'AUTHENTICATED',
  'UNSUPPORTED_AUTH_STATE',
  WORKER_AUTOMATED_LOGIN_FAILED_STATE,
]);

/** ログインの段で、監査を始めずに終わる状態（`FAILED` の理由にも、同じ値を使う）。 */
export const WORKER_LOGIN_FAILURE_STATES = Object.freeze([
  'AUTH_SETUP_REQUIRED',
  'UNSUPPORTED_AUTH_STATE',
  'LOGIN_TIMEOUT',
  'LOGIN_ATTEMPTS_EXCEEDED',
] as const satisfies readonly WorkerAuthState[]);
export type WorkerLoginFailureState = (typeof WORKER_LOGIN_FAILURE_STATES)[number];

/** 止まったページの URL を持つ状態（ほかの状態は `sessionLostUrl` が `null`）。 */
export const WORKER_SESSION_LOST_STATE = 'SESSION_LOST' satisfies WorkerAuthState;

/**
 * スクリプトで送るログインの段で止めた、読み取りでない要求の理由（T34c。Task 34 の設計書 3.5。閉じた一覧）。`AUTH_STATE` の `scriptLogin` の
 * `blockedByReason` の鍵。値と順は、要求の判定の `SCRIPT_LOGIN_BLOCK_REASONS`（`src/safety/request-policy.ts`）と同じ（`src/control/` は
 * `src/safety/` を読み込めないので、ここにも置く。一致は `tests/unit/script-login-boundary-consistency.test.ts` で確かめる）。
 */
export const WORKER_SCRIPT_LOGIN_BLOCK_REASONS = Object.freeze([
  'TOKEN_REQUEST_OVER_LIMIT',
  'TOKEN_REQUEST_NOT_SCRIPT',
  'TOKEN_REQUEST_QUERY_MISMATCH',
  'SIDE_REQUEST_OVER_LIMIT',
  'SIDE_REQUEST_NOT_SCRIPT',
  'UNREGISTERED_NON_READ',
  // T36c（Task 36 の設計書 3.3。設計者の判断 1）: 自動ログインで、資格情報を含む要求を止めた数（`WORKER_LOGIN_CREDENTIAL_BLOCK_REASON`）。
  'LOGIN_CREDENTIAL_IN_REQUEST',
] as const);
export type WorkerScriptLoginBlockReason = (typeof WORKER_SCRIPT_LOGIN_BLOCK_REASONS)[number];

/**
 * 自動ログインで、承認した token の送信のほかの要求の URL か本文に資格情報が含まれていたので、Guard が止めた理由（T36c。Guard の側の
 * `LOGIN_CREDENTIAL_BLOCK_REASON` と同じ。一致は `script-login-boundary-consistency.test.ts`）。数（`blockedByReason`）だけを持ち、止めた一覧の行には
 * 載せない（path に値が入りうるため）。T36R-fix（T36R の M-3）: 動いている IPC では、この鍵も必須（スキーマの `required`）。LG-3: 管理データの
 * T36c の前の行（この鍵がない）を 0 として読む読み替えは捨てた（ジョブの記録の読む口 `src/control/job/job-store.ts` でも必須）。
 */
export const WORKER_LOGIN_CREDENTIAL_BLOCK_REASON = 'LOGIN_CREDENTIAL_IN_REQUEST' satisfies WorkerScriptLoginBlockReason;

/**
 * スクリプトで送るログインの段の結果の数（T34c。`AUTH_STATE` の任意の項目 `scriptLogin`。URL・本文・値を持たない）。
 * - `tokenRequestsAllowed`: 通した token の送信の数。
 * - `sideRequestsAllowed`: 通したログインに伴う送信の数（認証の設定の `loginSideRequests` の順に、項目ごと）。
 * - `serviceOriginReads`: 通した、承認したサービスの Origin への読み取りの数。
 * - `blockedByReason`: 止めた読み取りでない要求の数（理由ごと）。
 */
export interface WorkerScriptLoginCounts {
  readonly tokenRequestsAllowed: number;
  readonly sideRequestsAllowed: readonly number[];
  readonly serviceOriginReads: number;
  readonly blockedByReason: Readonly<Record<WorkerScriptLoginBlockReason, number>>;
}

/**
 * 止める印（`STOP`）で終わった手動のログインの段が、数と一覧を付けて送る状態（T34R-fix-a。T34R の I-1）。止めたときの新しい状態は足さず、最後の
 * 状態（ログインを待っていた `AWAITING_LOGIN`）に付けて送る（管理データの `last_auth_state` の閉じた一覧と版を変えない）。親は、止める要求を
 * 送ったジョブのときだけ受ける（`audit-job-manager.ts`）。
 */
export const WORKER_STOPPED_LOGIN_STAGE_STATE = WORKER_AWAITING_LOGIN_STATE;

/**
 * スクリプトで送るログインの段の結果の数（`scriptLogin`）を持てる状態（T34c）: ログインの段の結果（成功と、ログインの段の失敗）。T34R-fix-a: 止める印で
 * 終わったログインの段（`WORKER_STOPPED_LOGIN_STAGE_STATE`）も。
 */
const AUTH_STATES_WITH_SCRIPT_LOGIN: ReadonlySet<WorkerAuthState> = new Set([
  'AUTHENTICATED',
  ...WORKER_LOGIN_FAILURE_STATES,
  WORKER_STOPPED_LOGIN_STAGE_STATE,
]);

/**
 * 数（`scriptLogin`）と止めた一覧（`blockedRequests`）を持てるか（T36c で、スクリプトで送る自動ログインの結果を足した）。手動のログインの段の結果
 * （自動ログインの結果なし）は `AUTH_STATES_WITH_SCRIPT_LOGIN` の状態。自動ログインの段の結果（自動ログインの結果あり）は、自動ログインの結果を持てる
 * 状態（`AUTH_STATES_WITH_AUTOMATED_LOGIN`）。
 */
const mayCarryLoginStageCounts = (state: WorkerAuthState, automatedLogin: WorkerAutomatedLoginReport | undefined): boolean =>
  (automatedLogin === undefined ? AUTH_STATES_WITH_SCRIPT_LOGIN : AUTH_STATES_WITH_AUTOMATED_LOGIN).has(state);

/**
 * ログインの段で止めた読み取りでない要求の理由（T34e。Task 34 の設計書 3.5 と 8 章の T34e の行。閉じた一覧）: スクリプトで送るログインの詳しい理由
 * （`WORKER_SCRIPT_LOGIN_BLOCK_REASONS`）と、フォームの送信のログインの段の `NON_READ_METHOD`。値と順は、Guard の側の
 * `LOGIN_STAGE_BLOCKED_REQUEST_REASONS`（`src/safety/login-stage-blocked-requests.ts`）と同じ（一致は `script-login-boundary-consistency.test.ts`）。
 * T36R-fix（T36R の M-2）: 資格情報を含む要求の理由（`WORKER_LOGIN_CREDENTIAL_BLOCK_REASON`）は数だけで、行の理由には入れない。
 */
export type WorkerLoginStageBlockReason =
  | Exclude<WorkerScriptLoginBlockReason, typeof WORKER_LOGIN_CREDENTIAL_BLOCK_REASON>
  | 'NON_READ_METHOD'
  | WorkerLoginStageSendRuleRowReason;

/**
 * DEF-194（設計書 `2026-11-04-beaksight-login-session-design.md` 3.3）: 行だけの理由（数の鍵 `WORKER_SCRIPT_LOGIN_BLOCK_REASONS` には足さない。保存済みのジョブの数の
 * 形を変えないため）。自動ログインの段で、サイトが自動で送る通信として通した行と、その通し方の決まり（削除・危険な語）で止めた行。どちらも登録の対象ではない。
 * 値と順は、Guard の側の `LOGIN_STAGE_SEND_RULE_ROW_REASONS`（`src/safety/login-stage-blocked-requests.ts`）と同じ（一致は `script-login-boundary-consistency.test.ts`）。
 */
export const WORKER_LOGIN_STAGE_SEND_RULE_ROW_REASONS = Object.freeze(['AUTOMATED_LOGIN_PASSED', 'AUTOMATED_LOGIN_RULE_BLOCKED'] as const);
export type WorkerLoginStageSendRuleRowReason = (typeof WORKER_LOGIN_STAGE_SEND_RULE_ROW_REASONS)[number];
const isWorkerLoginStageBlockReason = <Reason extends WorkerScriptLoginBlockReason | 'NON_READ_METHOD'>(
  reason: Reason,
): reason is Exclude<Reason, typeof WORKER_LOGIN_CREDENTIAL_BLOCK_REASON> => reason !== WORKER_LOGIN_CREDENTIAL_BLOCK_REASON;
export const WORKER_LOGIN_STAGE_BLOCK_REASONS: readonly WorkerLoginStageBlockReason[] = Object.freeze([
  ...WORKER_SCRIPT_LOGIN_BLOCK_REASONS.filter(isWorkerLoginStageBlockReason),
  'NON_READ_METHOD' as const,
  // DEF-194: 行だけの理由。
  ...WORKER_LOGIN_STAGE_SEND_RULE_ROW_REASONS,
]);

/**
 * 要求の種類（T34e。閉じた一覧）。値と順は、要求の判定の `REQUEST_RESOURCE_TYPES`（`src/safety/request-policy.ts`）と同じ（一致は
 * `script-login-boundary-consistency.test.ts`）。
 */
export const WORKER_REQUEST_RESOURCE_TYPES = Object.freeze([
  'document',
  'stylesheet',
  'image',
  'media',
  'font',
  'script',
  'texttrack',
  'xhr',
  'fetch',
  'prefetch',
  'eventsource',
  'websocket',
  'manifest',
  'signedexchange',
  'ping',
  'cspviolationreport',
  'preflight',
  'fedcm',
  'other',
] as const);
export type WorkerRequestResourceType = (typeof WORKER_REQUEST_RESOURCE_TYPES)[number];

// LZ-3a: ログインの段で止めた要求の一覧の行の数の上限（前は `MAX_WORKER_LOGIN_STAGE_BLOCKED_REQUESTS` 8）は撤廃した（スキーマにも maxItems を置かない）。

// URL-LEN: 一覧の Origin と path の長さの上限（前は 2,048・1,024）は撤廃した（スキーマにも `maxLength` を置かない）。

/** ログインの段で止めた読み取りでない要求の一覧の 1 行（T34e。Origin と path と種類と理由と回数だけ。query・本文・値を持たない）。 */
export interface WorkerLoginStageBlockedRequest {
  /** HTTP(S) の Origin の正規の直列化。 */
  readonly origin: string;
  /**
   * `/` で始まる path（query・fragment なし）。値に見える区切りは、伏せた区切り（`src/core/url-path-redaction.ts` の `REDACTED_PATH_SEGMENT`）にしてある
   * （T34e fix round 1。送信先の path は伏せない）。
   */
  readonly path: string;
  readonly resourceType: WorkerRequestResourceType;
  readonly reason: WorkerLoginStageBlockReason;
  /** 止めた回数（1 以上）。 */
  readonly count: number;
  /**
   * T43d（Task 43 の設計書 4.4）: query の名前の一覧（値なし）と、閉じた一覧の名前（`grant_type`）の決まった形の値（任意。query のない行は持たない）。
   * 形と判定の owner は `src/discovery/login-observation.ts`（Guard の側も同じ部品で作る）。
   */
  readonly query?: WorkerLoginObservedQuery;
  /**
   * ML-a-fix（設計書 `2026-10-19-beaksight-manual-login-pass-through-design.md` 6 章の ML-R の行の I-1）: この行を最初に見たのが、ログインの段の最初の token の
   * 送信より前だった（`true` だけ。値を持たない）。手動のログインの段で通した一覧（`passedRequests`）の行だけが持つ。自動の登録が、ログインに伴う送信を見分ける。
   */
  readonly beforeToken?: true;
}

/** T43d: 止めた要求の行の query の記録（`LoginObservedQuery` と同じ形）。 */
export type WorkerLoginObservedQuery = LoginObservedQuery;

/** ログインの段で止めた読み取りでない要求の一覧（T34e。`AUTH_STATE` の任意の項目 `blockedRequests`）と、一覧に入れなかった数。 */
export interface WorkerLoginStageBlockedRequests {
  readonly requests: readonly WorkerLoginStageBlockedRequest[];
  readonly unlisted: number;
}

/**
 * T43d（Task 43 の設計書 4.4）: ログインの段で観察したこと（`AUTH_STATE` の任意の項目 `loginObservation`。止めた一覧と同じ状態だけが持てる。どれかの
 * 項目を持つ）。値・要素の文字・鍵の名前の全体を持たない。
 * - `storageKeys`: ログインの画面の Origin のローカル ストレージの、ログインの段の始めになく終わりにある鍵の名前の、接頭辞と接尾辞の案（T43R-fix の C-1 (a)。
 *   間の部分は持たない。値は読まない）。
 * - `successSelector`: ログインの後の画面の、ログアウトの要素の、ログアウトの語を含む属性から作った CSS の案（T43R-fix の C-1 (b)）。
 * - `credentialDiscarded`: 自動ログインで、入れた資格情報（ユーザー名かパスワード）を含んだので捨てた案の数（T43R-fix の C-1 (c)。1 以上のときだけ）。
 * - `loginFields`: FM2e（手を減らす段 2 の設計書 3A.4）: 手動のログインの段の始めに検出した、ログインの 3 つの欄（ユーザー名・パスワード・送信）の CSS の
 *   案（`WorkerLoginFieldProposals`）。手動のログインの成功（`AUTHENTICATED`。自動ログインの結果なし）だけが持てる。欄の値は持たない。
 */
export interface WorkerLoginObservation {
  readonly storageKeys?: WorkerLoginObservedStorageKeys;
  readonly successSelector?: LoginObservedSuccessSelector;
  readonly credentialDiscarded?: number;
  readonly loginFields?: WorkerLoginFieldProposals;
  /**
   * OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D3）: 手動のログインの成功の画面の path の、ログインの画面の path とセッションの切れの path に
   * 当たらないいちばん短い区切りまでの前方（`/admin` の形。値に見える区切りと、`/` だけは持たない）。成功の条件の画面の path を観察から決めるため（ログインの直後の登録が、空の成功の条件を埋める）。手動のログインの成功だけが持てる。
   */
  readonly successPathPrefix?: string;
}

// LZ-2: 成功の画面の path の案の長さの上限（前は `MAX_WORKER_SUCCESS_PATH_PREFIX_LENGTH` 256）は撤廃した。

/**
 * FM2e: ログインの 3 つの欄の CSS の案（各欄の見える候補がちょうど 1 つのときだけ、その一意な CSS。ほかは `null`。どれかは案がある）。検出は入口の確かめと
 * 同じ部品（`src/worker/entry-check-page.ts` の `readLoginFormFields`）。CSS は認証の設定として受ける形（`isAcceptedEntrySelector`）で、互いに違う。
 * 親は画面の案にだけ使い、認証の設定には保存しない（ジョブの行のログインの段のまとめに残る）。
 */
export type WorkerLoginFieldProposals = Readonly<Record<EntryCheckField, string | null>>;

/**
 * DEF-139（設計書 `2026-10-20-beaksight-login-state-carryover-design.md` 2.1）: ログインの後のブラウザの状態の名前の記録（`AUTH_STATE` の任意の項目
 * `loginStateNames`。止めた一覧と同じ状態だけが持てる）。形と組み立ての owner は `src/control/auth/authenticated-state.ts`（`authenticatedStateNameRecordOf`）。
 * 値・中身・名前の全体を持たない。
 */
export type WorkerLoginStateNames = LoginStateNameRecord;

/** DEF-139: 状態の名前の記録の結果の値の一覧（スキーマの enum。owner の `LOGIN_STATE_NAME_OUTCOMES` そのもの）。 */
export const WORKER_LOGIN_STATE_NAME_OUTCOMES = LOGIN_STATE_NAME_OUTCOMES;

/** T43d・T43R-fix の C-1 (a): 成功の鍵の名前の案（Origin と、接頭辞と接尾辞の組（並べてある）と、案にしなかった新しい名前の数）。 */
export interface WorkerLoginObservedStorageKeys {
  readonly origin: string;
  readonly shapes: readonly LoginObservedStorageKeyShape[];
  readonly omitted: number;
}

/** 監査の中核の結果の種類（`AUDIT_RUN_OUTCOME_KINDS`、`src/orchestration/audit-run.ts` の写し）。 */
export const WORKER_OUTCOME_KINDS = Object.freeze([
  'RAN',
  'RUN_ACTIVE',
  'VERSION_MISMATCH',
  'RUN_DIRECTORY_UNAVAILABLE',
  'RESUME_UNAVAILABLE',
] as const);
export type WorkerOutcomeKind = (typeof WORKER_OUTCOME_KINDS)[number];

/** 結果の Run Status の一覧（core の `RUN_STATUSES` そのもの。スキーマの enum との対応のために、この名前でも公開する）。 */
export const WORKER_RUN_STATUSES = RUN_STATUSES;

/**
 * `FAILED` の理由の閉じた一覧。
 * - `CONFIG_ERROR`、`ARTIFACT_WRITE_FAILED`、`UNEXPECTED_FAILURE`: 監査の外の失敗の種類（`CLI_FAILURE_KINDS`、`src/orchestration/run-failure.ts` の写し。
 *   `classifyCliFailure` で分ける）。
 * - `PROTOCOL_VIOLATION`: 形の違うメッセージを受けた、順の違うメッセージを受けた（2 回目の `START` など）、または自分が形の違うメッセージを
 *   作った。
 * - `START_TIMEOUT`: 名前つきの時間（`WORKER_START_TIMEOUT_MS`）の中に `START` が来なかった。
 * - `CONFIG_CHANGED`: 読んだターゲット JSON の SHA-256 が、`START` の `targetConfigSha256`（親が開始の直前の検証で読んだもの）と違ったので、
 *   監査を始めなかった（T24h-1 の M3。設定の読み直しの TOCTOU）。
 * - `AUTH_SETUP_CHANGED`: `START` の認証の設定の文書と `approvedTestOrigins` から求めた SHA-256 が、`START` の値と違ったので、ログインも
 *   監査も始めなかった（T25d。M3 と同じ考え）。
 * - `AUTH_SETUP_REQUIRED`・`UNSUPPORTED_AUTH_STATE`・`LOGIN_TIMEOUT`・`LOGIN_ATTEMPTS_EXCEEDED`: ログインの段で終わった
 *   （`WORKER_LOGIN_FAILURE_STATES`。同じ値の `AUTH_STATE` を先に送る）。
 * - 自動ログインの成功以外の結果（`AUTOMATED_LOGIN_FAILURE_RESULTS`。T26d-2）: 自動ログインの段で終わった（同じ結果の `AUTH_STATE`
 *   （`AUTOMATED_LOGIN_FAILED`）を先に送る）。
 * - `JOB_KIND_NOT_SUPPORTED`（`WORKER_JOB_KIND_NOT_SUPPORTED_REASON`。T27c）: ワーカーがまだ対応していない種類の `START` を受けたので、設定を
 *   読まず、ログインも監査もしなかった。
 */
export const WORKER_FAILURE_REASONS = Object.freeze([
  'CONFIG_ERROR',
  'ARTIFACT_WRITE_FAILED',
  'UNEXPECTED_FAILURE',
  'PROTOCOL_VIOLATION',
  'START_TIMEOUT',
  'CONFIG_CHANGED',
  'AUTH_SETUP_CHANGED',
  ...WORKER_LOGIN_FAILURE_STATES,
  ...AUTOMATED_LOGIN_FAILURE_RESULTS,
  WORKER_JOB_KIND_NOT_SUPPORTED_REASON,
] as const);
export type WorkerFailureReason = (typeof WORKER_FAILURE_REASONS)[number];

/** ジョブの ID の形（小文字の英数字とハイフン、先頭は英数字、全体で 1〜64 文字）。スキーマの pattern と一致する。 */
export const WORKER_JOB_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/** ターゲット JSON の SHA-256 の形（小文字の 16 進の 64 文字）。スキーマの pattern と一致する（T24h-1 の M3）。 */
export const TARGET_CONFIG_SHA256_PATTERN = /^[0-9a-f]{64}$/u;

/**
 * ターゲット JSON の内容の SHA-256（`TARGET_CONFIG_SHA256_PATTERN` の形）。親とワーカーが、同じこの関数で求める（T24h-1 の M3）。
 * SHA-256 の計算は、core の owner（`src/core/ids.ts` の `sha256HexOfBytes`）に任せる（CC-059。CCX-11）。
 */
export const targetConfigDigestOf = (bytes: Uint8Array): string => sha256HexOfBytes(bytes);

/** 認証の設定の SHA-256 の形（ターゲット JSON の SHA-256 と同じ。小文字の 16 進の 64 文字）。スキーマの pattern と一致する（T25d）。 */
export const WORKER_AUTHENTICATION_SHA256_PATTERN = TARGET_CONFIG_SHA256_PATTERN;

// LZ-3a: `START` の `approvedTestOrigins` の件数の上限（前は `MAX_WORKER_APPROVED_TEST_ORIGINS` 100）は撤廃した（スキーマにも maxItems を置かない）。

// L11: `START` の `approvedServiceOrigins` の件数の上限（前は 4。プロファイルの上限と同じ）は撤廃した（定数は LZ-1 で消した）。

// 鍵を並べた JSON（同じ内容の文書から、同じ JSON の文字列を作る）は、`src/core/sorted-keys-json.ts` の `sortedKeysJsonOf` に移した（CC-078。CCX-12）。

/**
 * `START` の SHA-256 に含める、認証の設定の外の項目（T26d-2）: ジョブの種類と、自動ログインの指定（手動のログインでは `null`）。
 */
export interface WorkerAuthenticationBinding {
  readonly jobKind: WorkerJobKind;
  readonly automatedLogin: WorkerStartAutomatedLogin | null;
  /**
   * プロファイルの承認したサービスの Origin（T34c。`START` の `authentication.approvedServiceOrigins`）。1 つ以上あるときだけ SHA-256 に入れる
   * （省略と空は入れない。版 2 の設定と、サービスの Origin のないプロファイルの値は変わらない）。
   */
  readonly approvedServiceOrigins?: readonly string[] | undefined;
}

/**
 * 認証の設定の文書と `approvedTestOrigins` と、ジョブの種類と自動ログインの指定（T26d-2）の SHA-256（`WORKER_AUTHENTICATION_SHA256_PATTERN`
 * の形。T25d）。鍵を並べ替えた JSON の UTF-8 から求める。親（開始の直前に検証した値）とワーカー（`START` で受けた値）が、同じこの関数で求めて
 * 比べる。NL-2: ログインなしの `authentication`（`setup` が null）は、`setup` を null として同じ形で求める（どの認証の設定の値とも違う値になる）。
 */
export const workerAuthenticationDigestOf = (
  setup: AuthSetup | null,
  approvedTestOrigins: readonly string[],
  binding: WorkerAuthenticationBinding,
): string =>
  sha256HexOfText(sortedKeysJsonOf({
    setup,
    approvedTestOrigins,
    jobKind: binding.jobKind,
    automatedLogin: binding.automatedLogin,
    ...(binding.approvedServiceOrigins === undefined || binding.approvedServiceOrigins.length === 0
      ? {}
      : { approvedServiceOrigins: binding.approvedServiceOrigins }),
  }));

/** `START` の `profileName` の最大長（UTF-16 のコード単位。PRE42-BN）。スキーマの maxLength と一致する。 */
export const MAX_WORKER_PROFILE_NAME_LENGTH = 256;

/** メッセージの中のパス（ターゲット JSON の相対パス、出力先の中の Run のディレクトリの相対パス）の最大長。スキーマの maxLength と一致する。 */
export const MAX_WORKER_MESSAGE_PATH_LENGTH = 1_024;


// URL-LEN: 知らせの URL（読み直しの URL・セッションが切れた URL・始めた画面の URL）の長さの上限（前は 2,048）は撤廃した（切り詰めない）。

/** 終了コードの最大（プロセスの終了コードとして渡せる最大）。スキーマの maximum と一致する。 */
export const MAX_WORKER_EXIT_CODE = 255;

/** ワーカーが `READY` を送ってから、`START` を待つ時間（ms）。過ぎたら、ワーカーは `FAILED`（`START_TIMEOUT`）を送って終わる。 */
export const WORKER_START_TIMEOUT_MS = 10_000;

/**
 * ワーカーが生きている合図（`HEARTBEAT`）を送る間隔（ms）。親の見張りの時間（Task 24 の設計書 4.4。T24e）は、この間隔より十分に長くする。
 */
export const WORKER_HEARTBEAT_INTERVAL_MS = 2_000;

/**
 * DEF-143（設計書 `2026-10-20-beaksight-worker-heartbeat-heavy-steps-design.md` 4 章の判断）: ワーカーが「Run の終わり」の段の知らせ（`RUN_FINALIZING`）を
 * 送った後の、`HEARTBEAT` が来ない時間の上限（ms。15 分）。その段（集計・成果物の書き出し・止めたときの片付け）は、大きな Run では main thread を長く
 * 占め、その間は合図を送れない（実テスト環境の 139 ページ・168 MB で 20 秒を超えた）。過ぎたら、今と同じく止めて `INTERRUPTED`（`WORKER_UNRESPONSIVE`）。
 * ワーカーの process の終わりは、この上限によらず、すぐ見つける。
 * Q57（D-08）: 親を失ったワーカーも、親が切れた時から、終わりの段を含めてこの上限を過ぎたら、自分で終わる（`audit-worker-session.ts`）。親とワーカーが
 * 同じ上限を使うので、定義を IPC の契約に置く（ワーカーはジョブの管理 `src/control/job/` を参照しない）。
 */
export const AUDIT_JOB_FINALIZING_HEARTBEAT_TIMEOUT_MS = 15 * MINUTE_MS;

// ---------------------------------------------------------------------------------------------------------------
// メッセージの型
// ---------------------------------------------------------------------------------------------------------------

interface WorkerMessageBase<Type extends WorkerMessageType> {
  readonly protocol: typeof WORKER_PROTOCOL_VERSION;
  readonly type: Type;
}

/** 監査を始める（親 → 子）。 */
export interface WorkerStartMessage extends WorkerMessageBase<'START'> {
  /** `WORKER_JOB_ID_PATTERN` の形。 */
  readonly jobId: string;
  /** ジョブの種類（T26d-2。既定の値はない）。 */
  readonly jobKind: WorkerJobKind;
  /** ターゲット JSON のリポジトリの root からの相対パス（`isAcceptedTargetConfigPath` を通るもの）。 */
  readonly targetConfigPath: string;
  /** 新しく始める（CLI の `--new` に当たる）。 */
  readonly startNew: boolean;
  /**
   * 親が開始の直前の検証で読んだターゲット JSON の SHA-256（`targetConfigDigestOf`。小文字の 16 進の 64 文字）。ワーカーは、読んだファイルの
   * SHA-256 がこれと違えば、監査を始めずに `FAILED`（`CONFIG_CHANGED`）を送る（T24h-1 の M3）。
   */
  readonly targetConfigSha256: string;
  /**
   * 認証の設定を使うプロファイル（`TEST_AUTH_PASSIVE`。T28b から、発見・READ の確かめ・ログインの確かめでは `TEST_APPROVED_WRITE` も）のときだけ。
   * 省略は公開の監査（T25d）。
   */
  readonly authentication?: WorkerStartAuthentication;
  /**
   * READ の確かめの定義の一覧（`READ_CHECK` のときだけ、必ず持つ。L4: 件数の上限なし。T27e）。RCA-6: 空でもよい（検索の確かめの組 `searchChecks` と合わせて
   * 1 件以上）。
   */
  readonly readChecks?: readonly WorkerStartReadCheck[];
  /** RCA-6: 検索の確かめの組（`READ_CHECK` のときだけ持てる。省略は 0 件）。 */
  readonly searchChecks?: readonly WorkerStartSearchCheck[];
  /**
   * 書き込みの指定（`WRITE_CREATE` と、T31f から `WRITE_UPDATE` のときだけ、必ず持つ。T30e）。T40a: 送り方 API の登録の書き込みの指定
   * （`WorkerStartApiWrite`。`WRITE_CREATE` だけ）も受ける。
   */
  readonly write?: WorkerStartWrite | WorkerStartApiWrite;
  /**
   * FM-2（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 2.2）: ジョブのブラウザを表示（headed）で起動するか（親が、ジョブの開始のときにプロファイルの
   * 表示の設定を読んで入れる）。監査・発見・READ の確かめ・書き込みのジョブ（`WORKER_JOB_KINDS_WITH_JOB_BROWSER`）だけが持てる。省略は表示しない。
   */
  readonly showJobBrowser?: boolean;
  /**
   * AS-b（設計書 `2026-10-19-beaksight-audit-send-policy-design.md` 2.1）: 監査の段の送信の扱い（親が、ジョブの開始のときにプロファイルの設定を読んで入れる）。
   * 監査・発見・READ の確かめのジョブと、OP-N から書き込みのジョブ（`WORKER_JOB_KINDS_ACCEPTING_AUDIT_SEND_POLICY`）だけが持てる。ワーカーは、実効の設定の上書き
   * （`audit.sendPolicy`）として当てる。
   * 省略は読み取りだけ（ワーカーはターゲット JSON の値によらず `READ_ONLY` で読む）。
   */
  readonly auditSendPolicy?: AuditSendPolicyName;
  /**
   * PRE42-BN（2026-10-24 のユーザーの判断）: プロファイルの名前（親が、ジョブの開始のときに入れる。1〜`MAX_WORKER_PROFILE_NAME_LENGTH` 文字）。ChatGPT 用
   * バンドルのファイル名だけに使う（名前の部分は `src/core/artifact-layout.ts` の `bundleFileNameLabelOf` が作る。成果物の中身には入れない）。監査のジョブ
   * （`WORKER_AUDIT_JOB_KIND`）だけが持てる。省略は名前の部分のない名前。
   */
  readonly profileName?: string;
  /**
   * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の段の並び（`WORKER_CHAIN_STAGE_SEQUENCES` のどれか。最初の段は
   * `jobKind`）。認証つきの `START` だけ。ワーカーは、ログイン 1 回の後に、途中の段の `FINISHED` の後で親の `NEXT_STAGE`・`CHAIN_END` を待つ。省略は今のまま
   * （1 つのジョブで終える）。
   */
  readonly chain?: WorkerStartChain;
  /**
   * DEF-180（OP-DEF 修正の 1 回目。版 5）: 同じサイト（ターゲット設定の許可 Origin のどれか）を読んだ前のワーカーが終わった時刻（エポックからの ms。0 以上の安全な
   * 整数。ただの数で、秘密ではない）。親がメモリに持ち、あるときだけ入れる。ワーカーは、最初の読み込みの前に、この時刻を前の読み込みとして pacer
   * （`createNavigationPacer` の `initial`）に渡し、読み込みの間隔（`crawl.minNavigationIntervalMs`）を空ける。省略は待たない。
   */
  readonly previousNavigationAtMs?: number;
  /**
   * SWAP-2 B2（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 続ける Run の ID（監査のジョブの `startNew: false` だけが持てる。連鎖の有無を問わない）。
   * その Run の続きでなければ、ワーカーは新しい Run を始めず、保存も変えずに終える（`RESUME_UNAVAILABLE`。版が違えば `VERSION_MISMATCH`）。省略は今のまま。
   */
  readonly resumeRunId?: RunId;
}

/** FM2d: まとめて実行の段の並び（`START` の `chain`）。 */
export interface WorkerStartChain {
  readonly stages: WorkerChainStageSequence;
  /**
   * OP-2（設計書 4.1.2 の案 C）: 読み取りの段の後に、書き込みの段（`WORKER_CHAIN_WRITE_STAGE_JOB_KINDS`）を続けられる（真だけ。省略は今のまま）。親が、チェックした
   * 画面があるときだけ入れる。ワーカーは、読み取りの段の後に、書き込みの段の `NEXT_STAGE` か `CHAIN_END` を待つ。
   */
  readonly writeStages?: true;
  /**
   * OP-H（撮影 UI-W4 の 3。設計者の判断（案 (a)））: この点検で、読み取りの段の後に登録・更新を試す、チェックした画面の数（1 以上の整数。画面の名前や path は
   * 持たない）。`writeStages` と必ず一緒（片方だけは受けない）。ワーカーは、監査の段の報告のまとめに「この後に登録・更新する」1 行を出すために、監査の中核の指定
   * （`AuditRunOptions.plannedWriteScreenCount`）へ写す。
   */
  readonly writeScreenCount?: number;
  /**
   * WSO: 「チェックした画面だけ」の点検で、点検の段が読む画面（Origin と path。query は持たない。1 件以上）。点検の段 1 つの並び（`['AUDIT']`）と書き込みの段の
   * 印と必ず一緒（ほかの並びは持てない）。ワーカーは、この画面だけを読み、リンク先へ広げない（読まないパス・危険な語・許可 Origin の外は、今どおり読まない）。
   */
  readonly checkedScreenPages?: readonly CandidateLocation[];
  /**
   * RS1（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D2）: 止まった連なりを、最後まで終えた点検の段を飛ばして続けるときの、その点検の段の
   * Run のディレクトリ（出力先からの相対。区切りは `/`）。あるときだけ、ジョブの種類は並びの後の段（`stages` の 2 番目から）で、ワーカーはその段から始め、
   * 直前の点検の段の Run として次の操作さがしに渡す。省略は今のまま（最初の段から）。
   */
  readonly finishedAuditRunDirectory?: string;
  /**
   * RS2（同じ設計書 2 章の D4）: 止まった操作さがしの段を、その Run の続きから始めるときの、その Run のディレクトリ（出力先からの相対。区切りは `/`）と、保存を
   * 書いてよい前のジョブ（同じ連なりの操作さがしのジョブ）。ジョブの種類が操作さがしのときだけ。ワーカーは `checkpoint.resume` で渡し、保存が使えなければ
   * 新しい Run を始める。
   */
  readonly discoveryResume?: { readonly runDirectory: string; readonly previousJobIds: readonly string[] };
}

/**
 * AS-b: 監査の段の送信の扱いを持てるジョブの種類（Passive Context で監査の段の読み込みをする種類。書き込みの段とログインの段には口を渡さないので、書き込み・
 * ログインの確かめ・入口の確かめは持たない）。
 */
export const WORKER_JOB_KINDS_WITH_AUDIT_SEND_POLICY: readonly WorkerJobKind[] = Object.freeze([
  'AUDIT',
  'DISCOVERY',
  'READ_CHECK',
] satisfies WorkerJobKind[]);

/**
 * OP-N（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.7 の N2）: `START` に監査の段の送信の扱い（`auditSendPolicy`）を持てるジョブの種類。結果に送信の扱いの
 * 要約を持つ種類（`WORKER_JOB_KINDS_WITH_AUDIT_SEND_POLICY`）に、書き込みのジョブを足したもの（書き込みの段の Context にも、監査の段と同じ送信の扱いを渡す）。
 * ログインの確かめと入口の確かめは持たない（ログインの段には口を渡さない）。項目を足すだけで形は変えないので、版は上げない（古いワーカーは書き込みのジョブの項目を
 * 拒む。fail-closed）。
 */
export const WORKER_JOB_KINDS_ACCEPTING_AUDIT_SEND_POLICY: readonly WorkerJobKind[] = Object.freeze([
  ...WORKER_JOB_KINDS_WITH_AUDIT_SEND_POLICY,
  'WRITE_CREATE',
  'WRITE_UPDATE',
] satisfies WorkerJobKind[]);

/** FM-2: ジョブのブラウザの表示の設定を持てるジョブの種類（Run の Browser を起動する種類。ログインの確かめと入口の確かめは持たない）。 */
export const WORKER_JOB_KINDS_WITH_JOB_BROWSER: readonly WorkerJobKind[] = Object.freeze([
  'AUDIT',
  'DISCOVERY',
  'READ_CHECK',
  'WRITE_CREATE',
  'WRITE_UPDATE',
] satisfies WorkerJobKind[]);

/** 書き込みの指定の候補の欄 1 件（名前・型・状態だけ。値と選択肢は持たない。T30e）。 */
export type WorkerStartWriteField = Pick<CandidateField, 'name' | 'readonly' | 'hidden' | 'disabled'> & { readonly type: CandidateFieldType };

/**
 * 書き込みの指定（`START` の `write`。T30e）。親が、実行の許可を消費し、値を生成して送る前の記録を書いてから入れる（ワーカーは管理データを読まない）。
 * - `scenarioId`・`scenarioRevision`・`grantId`: シナリオと版と、消費した許可。
 * - `profileId`・`seedRecord`（T30f。設計書 11 章の Blocker 1 の案 A）: プロファイルと、生成の seed の記録（親が送る前の記録に書いたものと同じ値。
 *   秘密を含まない）。ワーカーは管理データを読まないので、`action-run.json` に書くために受ける。seed の入力のプロファイル・シナリオ・版・許可は、
 *   この指定の値と同じ（契約で確かめる）。
 * - `request`: 承認した候補の要求の形（form の method、`_method` の上書き、Origin、path、enctype。enctype は urlencoded か multipart だけ）。
 * - `formPage`: 書き込みの画面（候補を見た画面の Origin と path）。`candidate`: 承認に縛った候補の識別と規則の digest（画面の確かめに使う）。
 * - `candidateFields`: 承認した候補の欄（名前・型・readonly・hidden・disabled。照合の名前の一覧を作るのに使う。値は持たない）。
 * - `values`: 送る欄の生成した値（欄の名前 → 値。null は、その欄を選ばない・送らない）。送れる欄だけ（hidden・readonly・disabled・password・
 *   file・`_method` でない）。
 * - `verification`: 結果の判定のしかたの印（PL-6a。構造の判定 `FORM_STRUCTURE`。人が入れた成否の条件を置き換えた）と、登録の ID の取り方（ID の型の
 *   一覧。PL-5 の 9 の (4): 決められなかったときは null）。
 * - `readVerification`: 照合の READ（READ の定義の id と版、対象の画面、生成した値を結び付けた送る値と、生成した値で作った期待）。
 * - `update`（T31f。Task 31 の設計書 4 章の「IPC」）: UPDATE の指定。`WRITE_UPDATE` で必ず持ち、ほかの種類では持てない。UPDATE では、`formPage` の
 *   path と `request` の path は、親がシナリオの path の型に対象の ID を入れた具体的な path（ワーカーは型を扱わない）。`values` は変える欄の新しい
 *   値だけ（照合の READ に結び付ける値も新しい値）。保つ欄の値と前の値は持たない（ワーカーが画面から読む）。
 * - `approvalFacts`（T32d。Task 32 の設計書 4.1 の「承認の要約の受け渡し」）: 書き込みの報告の承認の要約の事実（`ApprovalSummaryFacts`）。親が
 *   実行の許可を消費した直後に読んだ開始の時点の値（`approvalSummaryFactsOf`）。ワーカーは照らさずに `approval-summary.json` に書き写す（承認の
 *   判断は親のまま）。秘密を持たない。形は成果物のスキーマの `$defs/facts`（`$ref`）。契約は、プロファイル・シナリオ・版・許可・種類が、この
 *   書き込みの指定と同じことを確かめる。
 */
export interface WorkerStartWrite {
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly grantId: string;
  readonly profileId: string;
  readonly seedRecord: SeedRecord;
  readonly request: ScenarioRequestShape;
  readonly formPage: CandidateLocation;
  readonly candidate: { readonly identityDigest: string; readonly ruleDigest: string };
  readonly candidateFields: readonly WorkerStartWriteField[];
  readonly values: Readonly<Record<string, string | null>>;
  readonly verification: {
    readonly resultJudgement: ScenarioResultJudgement;
    /** PL-5 の 9 の (4)（設計書 8.1）: 決められなかった ID の取り方は null（ワーカーは ID を取らない。結果は ID なしの `PARTIAL`）。 */
    readonly recordId: FormRecordIdSpec | null;
  };
  readonly readVerification: WorkerStartReadCheck;
  /** T31f: UPDATE の指定（`WRITE_UPDATE` だけ）。 */
  readonly update?: WorkerStartWriteUpdate;
  /** T32d: 書き込みの報告の承認の要約の事実（開始の時点。ワーカーは書き写すだけ）。 */
  readonly approvalFacts: ApprovalSummaryFacts;
}

/**
 * T40a: 送り方 API の書き込みの指定の印（`WorkerStartApiWrite.transport`。form の書き込みの指定は、この項目を持たない）。T40R-fix-B: 送り方の値の唯一の
 * 定数（core の `API_SCENARIO_TRANSPORT`。シナリオの契約が公開し直す）の、公開の名前を保つ別名。
 */
export const WORKER_API_WRITE_TRANSPORT = API_SCENARIO_TRANSPORT;

/**
 * 送り方 API の登録の書き込みの指定（`START` の `write`。T40a。Task 40 の設計書 3.2）。親が、実行の許可を消費し、値を生成して送る前の記録を書いて
 * から入れる（form の書き込みの指定と同じ）。`WRITE_CREATE` だけ（API の更新は Task 41 まで持てない）。
 * - `scenarioId`・`scenarioRevision`・`grantId`・`profileId`・`seedRecord`・`approvalFacts`・`verification`: form の書き込みの指定と同じ。
 * - `formPage`: 書き込みの画面（probe の候補を見た画面の Origin と path。型の印を含まない）。`candidate`: 承認に縛った候補の識別と規則の digest。
 * - `submitterIdentityDigest`: 押す送信の要素の候補の識別の digest（登録の画面の path で求めたもの。登録では `candidate.identityDigest` と同じ）。
 * - `api`: 承認した API の指定（シナリオの API の指定の形のまま。Guard の照合に要る要求の型・鍵と JSON の型・ページが決める鍵・許すヘッダの名前と、
 *   鍵と欄の対応（欄の識別）、登録の ID の取り方（応答の本文の鍵。null は検証の指定の取り方））。値を持たない。
 * - `values`: 欄に対応する鍵（`api.keyFields`）ごとの生成した値（null は欄に入れない）。鍵の集まりは `api.keyFields` の鍵とちょうど同じで、値は鍵の
 *   JSON の型に変えられる（`jsonValueOf`）。ページが決める鍵の値は持たない（ワーカーが送られた要求から読む）。
 * - `readVerification`: 照合の READ（候補の READ は生成した値を結び付けた送る値、`{id}` の型の画面の READ は送る値なしで、対象の画面は書き込みの画面と
 *   同じ Origin の型の path。`{id}` に入れるのはワーカーが取った登録の ID）。
 */
export interface WorkerStartApiWrite {
  readonly transport: typeof WORKER_API_WRITE_TRANSPORT;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly grantId: string;
  readonly profileId: string;
  readonly seedRecord: SeedRecord;
  readonly formPage: CandidateLocation;
  readonly candidate: { readonly identityDigest: string; readonly ruleDigest: string };
  readonly submitterIdentityDigest: string;
  readonly api: ScenarioApiSpec;
  readonly values: Readonly<Record<string, string | null>>;
  /**
   * T40a-fix（Task 40 の設計書 7 章の「T40a の報告（API の検証の指定）」）: 成否の条件と入力の誤りの条件は使わない（いつも null）。ID の取り方は
   * 検証の指定の `recordId`（保存の後の画面の URL・要素）で、API の `recordId`（応答の本文の鍵）があれば null でもよい（2 つとも null は契約で拒む）。
   */
  readonly verification: {
    /** PL-6a: API の書き込みは結果の判定のしかたの印を持たない（応答の状態で決める）。 */
    readonly resultJudgement: null;
    readonly recordId: ScenarioRecordIdSpec | null;
  };
  readonly readVerification: WorkerStartReadCheck;
  readonly approvalFacts: ApprovalSummaryFacts;
  /**
   * T41b（Task 41 の設計書 3.2、8 章の設計者の判断 (2)）: API の更新の指定（`WRITE_UPDATE` で必ず持ち、ほかの種類では持てない）。対象のレコードの ID
   * だけ（親が実行の許可から写す）。保つ鍵とページが決める鍵の値は持たない（ワーカーが画面から読む）。
   */
  readonly update?: WorkerStartApiWriteUpdate;
}

/** T41b: API の更新の指定（`WorkerStartApiWrite.update`）。`targetRecordId` は登録の ID として使える形（Schema は form の UPDATE の指定と同じ定義を参照）。 */
export interface WorkerStartApiWriteUpdate {
  readonly targetRecordId: string;
  /**
   * T41R2-fix-B で作った空でない鍵の名前の一覧を、T41R3-fix-B（Task 41 の設計書 8 章の「T41R3」の C-3、ユーザーの判断「API の更新だけ台帳と比べる」）で
   * 置き換えた: 保つ鍵ごとの、台帳（登録と照合済みの更新で送った値）で最後に分かっている値（空を含む。値は BeakSight が作ったテストの値で、`values` と同じ
   * 扱い）。鍵は `api.keptKeys` の一部で重なりなし（L13: 件数の上限は撤廃した。L12b: 値の長さの上限は撤廃した）。ワーカーは、画面の
   * 値がこれと同じでなければ、値が入る前か BeakSight の外で変わったとみなす。
   */
  readonly knownKeptValues: readonly { readonly key: string; readonly value: string }[];
  /**
   * LU-8（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.5 の最後の段）: 一覧の行の更新の行の選び方（`api.ledger.listRow` のある更新で必ず持ち、ほかでは
   * 持てない）。開き手の識別の digest と行を選ぶ欄の名前は `api.ledger.listRow` にある（写し直さない）。
   */
  readonly listRow?: WorkerStartApiWriteListRow;
  /**
   * DEF-198（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.9 の 3）: ほかの filter（`api.otherFilterNames`）ごとの照らす値（同じ点検で BeakSight が
   * 登録した行の、同じ名前のページが決めた値。親が登録の成果物の確かめた文書から取り、メモリの中だけで持って入れる。記録やログに出さない）。`api.otherFilterNames`
   * のある更新で必ず持ち（名前の集合がちょうど同じ）、ほかでは持てない。値は空でない string か number。
   */
  readonly otherFilterValues?: readonly WorkerStartApiWriteFilterValue[];
  /**
   * DEF-203（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.10 の 1）: 台帳の登録の値と照らす鍵（`api.ledgerPageKeys`）ごとの値（同じ点検で
   * BeakSight が登録した行の、同じ名前のページが決めた値。JSON の型のまま。`otherFilterValues` と同じ出所で、親がメモリの中だけで持って入れる。記録やログに
   * 出さない）。`api.ledgerPageKeys` のある更新で必ず持ち（名前の集合がちょうど同じ）、ほかでは持てない。
   */
  readonly ledgerKeyValues?: readonly WorkerStartApiWriteLedgerKeyValue[];
}

/** DEF-198: ほかの filter 1 つの照らす値（`WorkerStartApiWriteUpdate.otherFilterValues`）。 */
export interface WorkerStartApiWriteFilterValue {
  readonly key: string;
  readonly value: string | number;
}

/** DEF-203: 台帳の登録の値と照らす鍵 1 つの値（`WorkerStartApiWriteUpdate.ledgerKeyValues`。JSON の scalar）。 */
export interface WorkerStartApiWriteLedgerKeyValue {
  readonly key: string;
  readonly value: string | number | boolean | null;
}

/**
 * LU-8: 一覧の行の更新の、親が入れる行の選び方（`WorkerStartApiWriteUpdate.listRow`）。
 * - `rowKeyValue`: 行を選ぶ欄（`api.ledger.listRow.rowKeyField`）の、台帳で最後に分かっている値（BeakSight が作ったテストの値で、`values` と同じ扱い。IPC の
 *   メッセージにだけ入れ、記録やログに出さない）。空でない（スキーマで確かめる。L12b: 長さの上限は撤廃した）。
 * - `deferredPriorValues`: 前の値を後から入れる印（Guard の期待の `deferredPriorValues` と同じ形。`src/control/` は `src/safety/` を読み込めないので、形をここにも
 *   置く）。`keptKeys` は承認した API の指定の保つ鍵の名前（`api.keptKeys` の順のまま）。値は持たない。
 */
export interface WorkerStartApiWriteListRow {
  readonly rowKeyValue: string;
  readonly deferredPriorValues: { readonly keptKeys: readonly string[] };
}

/** T40a: 書き込みの指定が、送り方 API のものか（form の書き込みの指定は `transport` を持たない）。 */
export const isWorkerStartApiWrite = (write: WorkerStartWrite | WorkerStartApiWrite): write is WorkerStartApiWrite =>
  'transport' in write && write.transport === WORKER_API_WRITE_TRANSPORT;

/**
 * 書き込みの指定の UPDATE の指定（`START` の `write.update`。T31f。Task 31 の設計書 4 章の「IPC」）。値を持たない。
 * - `targetRecordId`: 更新の対象のレコードの ID（親が実行の許可（`ExecutionGrantView.targetRecordId`）から写す。登録の ID として使える形。スキーマで
 *   確かめる）。`formPage` の path と `request` の path は、この ID を 1 つの区切りとして含み、型の印（`{id}`）を含まない。
 * - `templatedIdentityDigest`: 承認したシナリオの、候補の型にした識別の digest（ワーカーが、具体的な画面の候補と照らす）。
 * - `changedFieldNames`: 変える欄（シナリオの送る欄。`values` の名前と同じ集まり。1 件以上）。`keptFieldNames`: 保つ欄（シナリオの UPDATE の指定。
 *   変える欄と重ならない、候補の欄。`_method` でない）。名前だけで、値は持たない。
 */
export interface WorkerStartWriteUpdate {
  readonly targetRecordId: string;
  readonly templatedIdentityDigest: string;
  readonly changedFieldNames: readonly string[];
  readonly keptFieldNames: readonly string[];
  /**
   * LU-12b（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.5。ユーザーの判断 2026-11-03）: 保つ欄ごとの、台帳で最後に分かっている値（API の形の
   * `WorkerStartApiWriteUpdate.knownKeptValues` と同じ形と扱い。鍵は欄の名前）。`listRow` のときだけ必ず持ち、ほかでは持てない。名前は保つ欄の一部で重ならない。
   */
  readonly knownKeptValues?: readonly { readonly key: string; readonly value: string }[];
  /** LU-12b: フォームの一覧の行の更新（形 B）の行の選び方（承認した UPDATE の指定に `listRow` があるときだけ）。 */
  readonly listRow?: WorkerStartWriteListRow;
}

/**
 * LU-12b（設計書 5.5 の最後の段）: フォームの一覧の行の更新の、親が入れる行の選び方（`WorkerStartWriteUpdate.listRow`）。
 * - `listPagePath`: 一覧の画面の path（承認した `update.listRow.listPagePath`。書き込みの画面の path と同じ。番号を持たない）。
 * - `openerIdentityDigest`: 行の中の開き手の識別の digest（承認した `update.listRow.openerIdentityDigest`）。
 * - `rowKeyValue`: 行を選ぶ欄の、台帳で最後に分かっている値（API の形の `WorkerStartApiWriteListRow.rowKeyValue` と同じ扱い。記録やログに出さない）。
 */
export interface WorkerStartWriteListRow {
  readonly listPagePath: string;
  readonly openerIdentityDigest: string;
  readonly rowKeyValue: string;
}

/**
 * READ の確かめの定義 1 件（`START` の `readChecks`。T27e）。秘密に見える名前の送る値を持たない（契約で拒む）。
 * - `readCheckId`・`readCheckRevision`: 管理データの定義の ID と、開始のときの版（結果の記録で、今の版と照らす）。
 * - `targetPage`: 対象の候補の画面（Origin と path）。親が、候補を最後に見た発見の成果物から決める。決められなければ `null`（ワーカーは読まずに
 *   `READ_CANDIDATE_DRIFTED` にする）。
 * - `definition`: 定義の中身（対象の識別の digest、送る値、期待）。
 * RCA-6: DEF-235 の番号（`recordIds`）は外した（段で型の定義を読まない）。
 */
export interface WorkerStartReadCheck {
  readonly readCheckId: string;
  readonly readCheckRevision: number;
  readonly targetPage: CandidateLocation | null;
  readonly definition: ReadCheckDefinition;
}

/**
 * RCA-6（検索の確かめの設計書 2.2）: 検索の確かめの組 1 つ（`START`・`NEXT_STAGE`・`RELOGIN_STAGE` の `searchChecks`）。親が、最新の操作さがしの記録から
 * 始める前に作る（`search-check-plan.ts` の `searchCheckPlanOf`）。組の数が進み具合の分母。
 */
export type WorkerStartSearchCheck = SearchCheckCombo;

/**
 * 認証つきの監査の指定（`START` の `authentication`。T25d）。秘密を含まない。
 * - `setup`: 親が開始の直前に `validateAuthSetup` で検証した認証の設定の文書。
 * - `approvedTestOrigins`: プロファイルの許可 Origin（状態を絞る Origin。認証の設定の Origin は、すべてここに含まれる）。
 * - `authenticationSha256`: `workerAuthenticationDigestOf(setup, approvedTestOrigins, { jobKind, automatedLogin })`。ワーカーは、受けた値から
 *   求め直して比べる。
 * - `automatedLogin`（T26d-2）: 自動ログインの設定（`setup.automatedLogin` が null でない）のときだけ持つ。
 * - `approvedServiceOrigins`（T34a。任意。ないときは空と同じ）: プロファイルの承認したサービスの Origin。版 3 の設定のスクリプトの送信先の Origin は
 *   すべてここに含まれ、ログインに伴う送信の Origin は、ここか `approvedTestOrigins` に含まれる。`approvedTestOrigins` と重ならない。
 *   T34c: 1 つ以上あるときだけ `authenticationSha256` に入れる（`WorkerAuthenticationBinding`。版 2 の値と、ないプロファイルの値は変わらない）。
 * - NL-2（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.2 の 1）: ログインのないテスト用のサイト（環境 `TEST` × 認証の方式 `NONE`）は、
 *   `setup` が null の形（ログインなし）。`approvedTestOrigins`・`approvedServiceOrigins`・`authenticationSha256` は同じ意味で持つ。ログインの規則
 *   （`loginStartUrl` の Origin など）は当てない。`automatedLogin`・`loginRegistration` は持てない（ワーカーはログインの段を呼ばない）。
 */
export interface WorkerStartAuthentication {
  readonly setup: AuthSetup | null;
  readonly approvedTestOrigins: readonly string[];
  readonly approvedServiceOrigins?: readonly string[];
  readonly authenticationSha256: string;
  readonly automatedLogin?: WorkerStartAutomatedLogin;
  /**
   * OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 1）: 手動のログインの成功の直後に、親の登録の返事を待つ（まとめて実行の手動のログインだけ。
   * `automatedLogin` と一緒には持てない）。`authenticationSha256` には入れない。
   */
  readonly loginRegistration?: WorkerStartLoginRegistration;
}

/**
 * OP-1: ログインの直後の登録の指定。`credentialRoot` は、受け取りを許すときだけ資格情報のフォルダを決める根の絶対パス（親が、資格情報のファイルがなく、
 * 自動ログインに切り替えられるプロファイルのときだけ入れる）。許さないときは `null`（ワーカーは値を受け取らない）。
 */
export interface WorkerStartLoginRegistration {
  readonly credentialRoot: string | null;
}

/**
 * OP-1: 受け取った資格情報を書いてよい（親 → 子）。親が登録と自動ログインへの切り替えを組み立て、検証を通した後に 1 回だけ送る。`loginOrigin` は資格情報を
 * 結びつけるログインの Origin（正規の直列化）。値を持たない。
 */
export interface WorkerCredentialSaveAllowedMessage extends WorkerMessageBase<'CREDENTIAL_SAVE_ALLOWED'> {
  readonly loginOrigin: string;
}

/**
 * OP-1: ログインの直後の登録を保存した（親 → 子）。新しい認証の設定と承認したサービスの Origin と、その SHA-256（`workerAuthenticationDigestOf` を、ワーカーの
 * `START` のジョブの種類と許可 Origin と、自動ログインの指定なしで求めたもの）。ワーカーは、求め直して比べてから、この後の段に使う。
 */
export interface WorkerLoginRegisteredMessage extends WorkerMessageBase<'LOGIN_REGISTERED'> {
  readonly setup: AuthSetup;
  readonly approvedServiceOrigins: readonly string[];
  readonly authenticationSha256: string;
}

/** OP-1: ログインの直後の登録をしなかった（親 → 子。項目なし）。ワーカーは今の設定のまま進む（受け取った値は捨てる）。 */
export type WorkerLoginRegistrationSkippedMessage = WorkerMessageBase<'LOGIN_REGISTRATION_SKIPPED'>;

/**
 * OP-L（L2）: ワーカーが受け取った資格情報を書けなかった理由のコード（閉じた一覧。値を持たない）。資格情報のファイルの部品の誤りのコード
 * （`CREDENTIAL_STORE_ERROR_CODES`）と、暗号化の部品の誤りのコード（`CREDENTIAL_PROTECTION_ERROR_CODES`）を、そのまま運ぶ。
 * この一覧は画面のコードにも読まれるので、Node 専用の 2 つの部品を実行時に読み込まずに、ここに書き写す（owner の一覧との一致は
 * `tests/unit/worker-protocol-login-registration.test.ts`）。ほかに次の 2 つ。
 * - `CREDENTIAL_SAVE_UNAVAILABLE`: 書く口がない。
 * - `CREDENTIAL_SAVE_FAILED`: 上のどれでもない失敗（誤りの文は使わない。値を含みうる）。
 */
export const WORKER_CREDENTIAL_SAVE_FAILURE_CODES = Object.freeze([
  'CREDENTIAL_PROFILE_ID_INVALID',
  'CREDENTIAL_ORIGIN_INVALID',
  'CREDENTIAL_VALUE_EMPTY',
  'CREDENTIAL_VALUE_TOO_LONG',
  'CREDENTIAL_VALUE_TOO_SHORT',
  'CREDENTIAL_VALUE_MALFORMED',
  'CREDENTIAL_CHANGE_EMPTY',
  'CREDENTIAL_ALREADY_EXISTS',
  'CREDENTIAL_MISSING',
  'CREDENTIAL_STALE',
  'CREDENTIAL_FILE_INVALID',
  'CREDENTIAL_READ_FAILED',
  'CREDENTIAL_PLATFORM_UNSUPPORTED',
  'CREDENTIAL_STORAGE_UNSAFE',
  'CREDENTIAL_REPLACE_FAILED',
  'CREDENTIAL_DELETE_FAILED',
  'PROTECTION_UNAVAILABLE',
  'PROTECTION_FAILED',
  'PROTECTION_TIMEOUT',
  'PROTECTION_INPUT_INVALID',
  'CREDENTIAL_SAVE_UNAVAILABLE',
  'CREDENTIAL_SAVE_FAILED',
] as const);
export type WorkerCredentialSaveFailureCode = (typeof WORKER_CREDENTIAL_SAVE_FAILURE_CODES)[number];
/** 上のどれでもない失敗のコード。 */
export const WORKER_CREDENTIAL_SAVE_FAILED = 'CREDENTIAL_SAVE_FAILED' satisfies WorkerCredentialSaveFailureCode;
/** 書く口がないときのコード。 */
export const WORKER_CREDENTIAL_SAVE_UNAVAILABLE = 'CREDENTIAL_SAVE_UNAVAILABLE' satisfies WorkerCredentialSaveFailureCode;

/** 書けなかった理由の閉じた一覧の値か。 */
export const isWorkerCredentialSaveFailureCode = (value: unknown): value is WorkerCredentialSaveFailureCode =>
  (WORKER_CREDENTIAL_SAVE_FAILURE_CODES as readonly unknown[]).includes(value);

/** 誤りの `code` が、書けなかった理由の閉じた一覧の値なら、その値（ほかは `CREDENTIAL_SAVE_FAILED`）。誤りの文は読まない。 */
export const workerCredentialSaveFailureCodeOf = (error: unknown): WorkerCredentialSaveFailureCode => {
  const code = errorCodeOf(error);
  return isWorkerCredentialSaveFailureCode(code) ? code : WORKER_CREDENTIAL_SAVE_FAILED;
};

/**
 * OP-1: 受け取った資格情報を書いたか（子 → 親）。書いたときだけ資格情報の改訂の番号。値を持たない。OP-L（L2）: 書けなかったときだけ、その理由のコード
 * （`failureCode`。閉じた一覧）。
 */
export interface WorkerCredentialSavedMessage extends WorkerMessageBase<'CREDENTIAL_SAVED'> {
  readonly saved: boolean;
  readonly credentialRevision: number | null;
  readonly failureCode: WorkerCredentialSaveFailureCode | null;
}

/** OP-1: 値の受け取りのメタデータ（`AUTH_STATE` の `credentialCapture`。手動のログインの成功だけ）。値を持たない。 */
export interface WorkerCredentialCapture {
  readonly captured: boolean;
  /** 値を運んだ、観察した送り先（受け取ったときだけ）。 */
  readonly carriedBy: { readonly origin: string; readonly path: string } | null;
}

/**
 * 自動ログインの指定（`START` の `authentication.automatedLogin`。T26d-2）。秘密を含まない。
 * - `credentialRevision`: 親が開始の前の確かめで読んだ、資格情報のファイルの改訂の番号（ワーカーは、読んだファイルの番号と比べる）。
 * - `credentialRoot`: 資格情報のフォルダを決める根の絶対パス（`resolveCredentialDirectory` に渡す根。親が決める。管理データの場所と同じ扱い）。
 */
export interface WorkerStartAutomatedLogin {
  readonly credentialRevision: number;
  readonly credentialRoot: string;
}

/** 止める（親 → 子）。`force` が偽なら CLI の Ctrl+C の 1 回目、真なら 2 回目と同じ止め方。 */
export interface WorkerStopMessage extends WorkerMessageBase<'STOP'> {
  readonly force: boolean;
}

/** 送る直前の確かめ直しの結果（親 → 子。T30e）。許すときは `reason` が null、拒むときは理由。 */
export interface WorkerWriteRecheckResultMessage extends WorkerMessageBase<'WRITE_RECHECK_RESULT'> {
  readonly allowed: boolean;
  readonly reason: WorkerWriteRecheckRejectionReason | null;
}

/**
 * ML-a: 利用者が、手動のログインの画面でログインを終えた（親 → 子。項目なし）。親は、手動のログインのジョブがログインを待っている（`AWAITING_LOGIN`）ときに
 * 1 回だけ送る。ワーカーは、手動のログインの段の中なら、成功の条件に当たらなくても成功として進む（ほかのときは何もしない）。
 */
export type WorkerLoginConfirmedMessage = WorkerMessageBase<'LOGIN_CONFIRMED'>;

/**
 * FM2d: まとめて実行の次の段を始める（親 → 子）。親が、前の段のジョブの行を締め、次の段のジョブの行を作ってから送る。ワーカーは、途中の段の `FINISHED` の後に
 * 1 回だけ受ける（ほかのときは契約の違反）。`jobKind` は `START` の `chain` の次の段と同じ。READ の確かめなら定義の一覧（`START` の `readChecks` と同じ形。
 * 親が、発見の段の索引を記録した後に決める）を必ず持つ。
 */
export interface WorkerNextStageMessage extends WorkerMessageBase<'NEXT_STAGE'> {
  readonly jobId: string;
  readonly jobKind: WorkerNextStageJobKind;
  readonly readChecks?: readonly WorkerStartReadCheck[];
  /** RCA-6: 検索の確かめの組（READ の確かめの段だけ持てる。省略は 0 件）。 */
  readonly searchChecks?: readonly WorkerStartSearchCheck[];
  /**
   * OP-2（設計書 4.1.2 の案 C）: 書き込みの段の書き込みの指定（`START` の `write` と同じ形。書き込みの段だけ必ず持つ）。親が、段の前ごとに許可を発行し、
   * 消費し、値を作り、送る前の記録を書いてから載せる。ワーカーは、`START` の確かめ（承認したサービスの Origin を含む）と同じ確かめをしてから使う。
   */
  readonly write?: WorkerStartWrite | WorkerStartApiWrite;
  /**
   * PERF-06 L4（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 2 章）: 操作のさがしの段で、2 本目のログインを 1 回送ってよい印（操作のさがしの段だけ。
   * 真だけ）。親は、自動ログインの上限の判定と開始の前の確かめを通し、試しの記録つきの行を作ったときだけ付ける。省略は 2 本目なし（P=1）。
   */
  readonly laneLogin?: true;
  /**
   * PERF-07 の R5（設計書 `2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 6 章）: READ の確かめの段で、前の操作のさがしの段が持ち越した 2 系列の状態を
   * 使ってよい印（READ の確かめの段だけ。真だけ。値は持たない）。親は、2 本目のログインの印を付けた操作のさがしの段の次だけに付ける。ワーカーは、操作のさがしの段が
   * 判断 `P2` で 2 系列とも切れずに持ち越したときだけ使う（新しいログインはしない）。省略は 1 系列（P=1）。
   */
  readonly laneSeries?: true;
}

/** FM2d: まとめて実行の次の段を始めない（親 → 子。項目なし）。ワーカーは、終えた段の終了コードで終える。 */
export type WorkerChainEndMessage = WorkerMessageBase<'CHAIN_END'>;

/**
 * DEF-200（設計書 `2026-11-04-beaksight-login-session-design.md` 3.4）: ログインし直す段の種類（閉じた一覧）。見るだけの点検（監査。checkpoint の続きから）・操作さがし
 * （checkpoint の続きから）・READ の確かめ（段を最初からやり直す）。書き込みの段はログインし直さない。
 */
export const WORKER_RELOGIN_STAGE_JOB_KINDS = Object.freeze(['AUDIT', 'DISCOVERY', 'READ_CHECK'] as const satisfies readonly WorkerJobKind[]);
export type WorkerReloginStageJobKind = (typeof WORKER_RELOGIN_STAGE_JOB_KINDS)[number];

/**
 * DEF-200: ログインし直す段を待つ上限（ms）。セッションの切れで終えた段の `FINISHED` の後に、ワーカーは親の `RELOGIN_STAGE`・`NEXT_STAGE`・`CHAIN_END` を待つ。親は、
 * 自動ログインどうしの最小の間隔（5 分）の中なら、間隔が明けるまで待ってから送るので、その間隔より長く待つ（待つ間は、ワーカーは何もせず、ブラウザもない）。
 */
export const WORKER_RELOGIN_STAGE_TIMEOUT_MS = 7 * MINUTE_MS;

/**
 * DEF-200: ログインの切れの後に、自動ログインでログインし直して、同じ段を新しいジョブで続ける（親 → 子）。親が、前の段のジョブの行を締め、上限の確かめ（自動ログインの
 * 上限）を通った新しいジョブの行（試し始めた記録つき）を作ってから送る。ワーカーは、セッションの切れで終えた段（`WORKER_RELOGIN_STAGE_JOB_KINDS`）の `FINISHED` の後に
 * だけ受ける。ワーカーは、`START` の自動ログインの指定で、新しいログインの状態からログインし直し（切れる前の状態を混ぜない）、同じ種類の段を、監査と操作さがしは
 * 続きから（`startNew: false`）、READ の確かめは最初から行う。`count` は、その段のログインし直しの回数（1 から 2。実行の記録に残す）。
 */
export interface WorkerReloginStageMessage extends WorkerMessageBase<'RELOGIN_STAGE'> {
  readonly jobId: string;
  readonly jobKind: WorkerReloginStageJobKind;
  readonly count: number;
  readonly readChecks?: readonly WorkerStartReadCheck[];
  /** RCA-6: 検索の確かめの組（READ の確かめの段だけ持てる。省略は 0 件。親が、前のジョブで確かめた組を除いた残り）。 */
  readonly searchChecks?: readonly WorkerStartSearchCheck[];
  /**
   * REV-RCA の I-4: 前のジョブでログインの画面へ戻された組の鍵（READ の確かめの段だけ。`searchChecks` のどれかの鍵。人の定義で戻されたときは省略）。ワーカーは、
   * その組を最初に確かめ、その組でまた戻されたときだけ 2 回目の戻し（誤り）にする。
   */
  readonly bouncedSearchCheckKey?: string;
}

/**
 * SWAP-2 B2（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 点検の段を画面の区切りで止め、新しい版のワーカーに引き継ぐ（親 → 子。`STOP` と別）。
 * ワーカーは、今の点検の段のジョブの ID が同じときだけ受け、違えば黙って無視する（段の終わりとの行き違い）。`START` の前は契約の違反。受けても、引き継いでよい
 * 区切り（`RunHandoverPort`）が来なければ、今のまま進む。
 */
export interface WorkerHandoverMessage extends WorkerMessageBase<'HANDOVER'> {
  readonly jobId: string;
}

export type ParentToWorkerMessage =
  | WorkerStartMessage
  | WorkerStopMessage
  | WorkerWriteRecheckResultMessage
  | WorkerLoginConfirmedMessage
  | WorkerNextStageMessage
  | WorkerChainEndMessage
  | WorkerHandoverMessage
  | WorkerReloginStageMessage
  | WorkerCredentialSaveAllowedMessage
  | WorkerLoginRegisteredMessage
  | WorkerLoginRegistrationSkippedMessage;

/** 再開の判断（`RESUME` のときだけ、保存の、監査を終えたページの数を持つ）。 */
export type WorkerResumeDecision =
  | { readonly kind: Exclude<WorkerResumeDecisionKind, 'RESUME'>; readonly completedPages: null }
  | { readonly kind: Extract<WorkerResumeDecisionKind, 'RESUME'>; readonly completedPages: number };

/** 実行中の知らせ（`RunNotice` と同じ項目）。 */
export type WorkerRunNotice =
  | {
    readonly kind: Extract<WorkerNoticeKind, 'SITE_UNAVAILABLE_RECHECK'>;
    readonly url: string;
    readonly delayMs: number;
    readonly attempt: number;
    readonly maxAttempts: number;
  }
  | { readonly kind: Extract<WorkerNoticeKind, 'SITE_UNAVAILABLE_SLOWDOWN'>; readonly minIntervalMs: number }
  /** DEF-141: 承認したサービスの Origin への要求の 1 分あたりの上限で、次の読み込みの前に待つ（待つ時間と、Run の全体の回数と合計）。 */
  | {
    readonly kind: Extract<WorkerNoticeKind, 'SERVICE_REQUEST_PACING_WAIT'>;
    readonly waitMs: number;
    readonly waitCount: number;
    readonly totalWaitMs: number;
  };

/**
 * 監査の中核の結果の、画面に要る項目だけ（例外の `cause`、要約、知らせ、警告は送らない）。
 * - `runId`: その Run の ID（`RUN_ACTIVE` では `null`。SPEC-2: 出力先のロックには Run の ID がない。`null` は `RUN_ACTIVE` だけ）。
 * - `runDirectory`: 出力先の中の Run のディレクトリの相対パス（区切りは `/`）。`RUN_ACTIVE` だけ `null`。
 * - `runStatus`: `RAN` と `RUN_DIRECTORY_UNAVAILABLE` だけ値を持ち、ほかは `null`。
 */
export interface WorkerRunOutcome {
  readonly kind: WorkerOutcomeKind;
  readonly exitCode: number;
  readonly runId: RunId | null;
  readonly runDirectory: string | null;
  readonly runStatus: RunStatus | null;
}

export type WorkerReadyMessage = WorkerMessageBase<'READY'>;

/** 保存のセッションが始まった Run（子 → 親）。 */
export interface WorkerRunStartedMessage extends WorkerMessageBase<'RUN_STARTED'> {
  readonly runId: RunId;
  /** 出力先の中の Run のディレクトリの相対パス（区切りは `/`。`isPortableRelativeArtifactPath` を通るもの）。 */
  readonly runDirectory: string;
  readonly resumeDecision: WorkerResumeDecision;
}

export interface WorkerProgressMessage extends WorkerMessageBase<'PROGRESS'> {
  readonly report: RunProgressReport;
}

export interface WorkerNoticeMessage extends WorkerMessageBase<'NOTICE'> {
  readonly notice: WorkerRunNotice;
}

/**
 * 認証の状態の知らせ（子 → 親。T25d）。`sessionLostUrl` は `SESSION_LOST` のときだけ値を持ち（止まったページの URL。Ledger の URL と同じ
 * 伏せ字の後の値。URL-LEN: 切り詰めない）、ほかの状態は `null`。
 * `automatedLogin`（T26d-2）は、自動ログインの段の結果（`AUTOMATED_LOGIN_FAILED` では必ず持つ。`AUTHENTICATED`・`UNSUPPORTED_AUTH_STATE` では、
 * 自動ログインのときだけ成功の結果を持つ）。
 */
export interface WorkerAuthStateMessage extends WorkerMessageBase<'AUTH_STATE'> {
  readonly state: WorkerAuthState;
  readonly sessionLostUrl: string | null;
  readonly automatedLogin?: WorkerAutomatedLoginReport;
  /**
   * T34c: スクリプトで送るログインの段の結果の数（`WorkerScriptLoginCounts`）。手動のログインの段の結果（`AUTHENTICATED` とログインの段の失敗。
   * T34R-fix-a: 止める印で終わったときの `WORKER_STOPPED_LOGIN_STAGE_STATE`）だけが持てる。自動ログインの結果（`automatedLogin`）と一緒には持てない。
   */
  readonly scriptLogin?: WorkerScriptLoginCounts;
  /**
   * T34e: ログインの段で止めた読み取りでない要求の一覧（`WorkerLoginStageBlockedRequests`）。`scriptLogin` と同じ状態だけが持てる（ログインの送り方に
   * よらない）。止めた要求があったときだけ送る（一覧も数も空の値は持たない）。
   */
  readonly blockedRequests?: WorkerLoginStageBlockedRequests;
  /** T43d: ログインの段で観察したこと（`WorkerLoginObservation`）。`blockedRequests` と同じ状態だけが持てる。観察したことがあったときだけ送る。 */
  readonly loginObservation?: WorkerLoginObservation;
  /**
   * ML-a: 手動のログインの段で通した読み取りでない要求の一覧（止めた一覧と同じ形と規則。理由は、通さなければ止めた理由）。`blockedRequests` と同じ状態だけが
   * 持てる。通した要求があったときだけ送る。値（本文、query の値、ヘッダの値）を持たない。
   */
  readonly passedRequests?: WorkerLoginStageBlockedRequests;
  /**
   * DEF-138（設計書 `2026-10-19-beaksight-session-loss-evidence-design.md` 2.2）: セッションの切れの証拠（`SESSION_LOST` だけが持てる。組み立てられた
   * ときだけ送る）。形は `run.json` の `authentication.sessionLoss` と同じ。値（token、Cookie の値、query の値）を持たない。
   */
  readonly sessionLoss?: SessionLossEvidence;
  /**
   * DEF-139（設計書 `2026-10-20-beaksight-login-state-carryover-design.md` 2.1）: ログインの後のブラウザの状態の名前の記録（`WorkerLoginStateNames`）。
   * `blockedRequests` と同じ状態だけが持てる。ログインの段の終わりに状態を読んだときだけ送る。値を持たない。
   */
  readonly loginStateNames?: WorkerLoginStateNames;
  /**
   * OP-1（D3）: BeakSight がログインの終わりを自分で判定できるか（`AWAITING_LOGIN` だけが持てる）。真なら、画面は「ログインを終えた」を出さない。
   */
  readonly loginEndDetection?: boolean;
  /** OP-1（D2）: 値の受け取りのメタデータ（手動のログインの成功だけが持てる。値を持たない）。 */
  readonly credentialCapture?: WorkerCredentialCapture;
}

/**
 * 自動ログインの段の結果（T26d-2。値・誤りの文・URL を持たない）。
 * - `result`: 閉じた一覧の結果（`SUCCEEDED` は送信 `YES` だけ）。
 * - `submitted`: ログインの POST を送ったか（`YES`・`NO`・`UNKNOWN`）。
 * - `retryAfterUntil`: `RATE_LIMITED` のときだけ、次に試してよい時刻（UTC の 14 桁）。ほかは `null`。
 * - `formInvalidReason`: `LOGIN_FORM_INVALID` のときだけ、フォームの確かめの理由のコード。ほかは `null`。
 * - `responseAfterSubmission`（DEF-099 fix round 1。省略できる）: ログインの POST を送った後に、main frame の文書の応答があったか。送信 `YES` の
 *   ときだけ持てる。成功は応答のあった回だけなので `false` を持てない。`false`（応答がない。接続の断など。Chromium がログインの POST を自動で送り
 *   直しうる）の回は、親が試しを 2 回と数える。
 */
export interface WorkerAutomatedLoginReport {
  readonly result: AutomatedLoginResult;
  readonly submitted: AutomatedLoginSubmission;
  readonly retryAfterUntil: string | null;
  readonly formInvalidReason: WorkerLoginFormInvalidReason | null;
  readonly responseAfterSubmission?: boolean;
}

export type WorkerHeartbeatMessage = WorkerMessageBase<'HEARTBEAT'>;

/**
 * DEF-143（設計書 `2026-10-20-beaksight-worker-heartbeat-heavy-steps-design.md` 4 章の判断）: ワーカーが「Run の終わり」の段（集計・成果物の書き出し・
 * 止めたときの片付け）に入る知らせ。その段は main thread を長く占めることがあり、その間は `HEARTBEAT` を送れない。親は、この知らせの後、途絶えの上限を
 * 名前つきの長い時間にする。値を持たない。
 */
export type WorkerRunFinalizingMessage = WorkerMessageBase<'RUN_FINALIZING'>;

export interface WorkerFinishedMessage extends WorkerMessageBase<'FINISHED'> {
  readonly outcome: WorkerRunOutcome;
  /**
   * 発見のジョブ（`DISCOVERY`）の件数の要約（T27d。Task 27 の設計書の変更履歴「T27b・T27c の報告と T27d の前の判断」の (3)）。候補は載せない
   * （候補は Run のディレクトリの `discovery.json`。場所は `outcome.runDirectory`）。Run を実行した結果（`RAN`）だけが持てる。ほかのジョブは
   * 持たない（どのジョブが持つかは、ジョブの管理が確かめる）。
   */
  readonly discovery?: WorkerDiscoverySummary;
  /**
   * READ の確かめのジョブ（`READ_CHECK`）の件数の要約（T27e）。結果は載せない（結果は Run のディレクトリの `read-evidence.json`）。Run を実行した
   * 結果（`RAN`）だけが持てる。`discovery` と同時には持てない。
   */
  readonly readCheck?: WorkerReadCheckSummary;
  /**
   * 入口の確かめのジョブ（`ENTRY_CHECK`）の件数の要約（T43c）。読んだ事実と案は載せない（Run のディレクトリの `entry-check.json`）。Run を実行した
   * 結果（`RAN`）だけが持てる。`discovery`・`readCheck` と同時には持てない。
   */
  readonly entryCheck?: WorkerEntryCheckSummary;
  /**
   * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の段の、未完了の理由のコード（コードだけ。詳細・URL を持たない。重なり
   * なし）。まとめて実行のワーカーが、Run を実行した段の `FINISHED` に載せる。親は、次の段へ進むかの判定（`stage-chain-policy.ts`）に使う。
   */
  readonly incompleteReasonCodes?: readonly IncompleteReasonCode[];
  /**
   * SWAP-2 B2: 引き継ぎのために画面の区切りで止めた（真だけ）。`RAN` で、理由のコードに `RUN_INTERRUPTED` があるときだけ（連鎖でない点検も、この印のあるときは
   * `incompleteReasonCodes` を一緒に持つ）。ワーカーは、次の段を待たずに終える。
   */
  readonly handedOver?: true;
}

/** 入口の確かめのジョブの件数の要約（`src/control/entry-check.ts` の `EntryCheckSummary` そのもの。T43c）。URL・セレクタ・値を持たない。 */
export type WorkerEntryCheckSummary = EntryCheckSummary;

/** READ の確かめのジョブの件数の要約（`src/discovery/read-check-evaluation.ts` の `ReadEvidenceSummary` と同じ形。T27e）。 */
export interface WorkerReadCheckSummary {
  /** 定義の数。 */
  readonly checks: number;
  /** 確かめた定義の数。 */
  readonly executed: number;
  /** RCA-5: 検索の確かめの組の数と、そのうち誤りの数。 */
  readonly searchChecks: number;
  readonly searchCheckErrors: number;
  /** 監査の段の数（T37a。成果物 `read-evidence.json` の `authentication` と同じ値。監査の段の口のあるジョブだけ。数だけ）。 */
  readonly authentication?: WorkerAuditStageSummary;
  /** DEF-144: 違反で止まったときの違反の中身（成果物 `read-evidence.json` の `safetyViolation` と同じ値。値を持たない）。 */
  readonly safetyViolation?: JobSafetyViolation;
}

/** 発見のジョブの件数の要約（`src/discovery/discovery-result.ts` の `DiscoverySummary` と同じ形。T27d）。値・URL を持たない。 */
export interface WorkerDiscoverySummary {
  readonly pagesRead: number;
  readonly pagesNotRead: number;
  readonly candidates: number;
  /** 監査の段の数（T37a。成果物 `discovery.json` の `authentication` と同じ値。監査の段の口のあるジョブだけ。数だけ）。 */
  readonly authentication?: WorkerAuditStageSummary;
  /**
   * DEF-144: 違反で止まったときの違反の中身（成果物 `discovery.json` の `safetyViolation` と同じ値。種類・文・結びつく要求の method と Origin と path・段・
   * 画面の path・押した候補。値を持たない）。
   */
  readonly safetyViolation?: JobSafetyViolation;
}

/**
 * 発見と READ の確かめのジョブの、監査の段の数（T37a。Task 37 の設計書 3.1。`run.json` の `authentication` と同じ形 `RunAuthenticationSummary`。
 * スキーマは `run.schema.json` の形を参照する）。数だけで、URL・値を持たない。
 */
export type WorkerAuditStageSummary = RunAuthenticationSummary;

export interface WorkerFailedMessage extends WorkerMessageBase<'FAILED'> {
  readonly reason: WorkerFailureReason;
  /** 利用者に見せない英語の短い詳細（`toWorkerFailureDetail` で作る）。 */
  readonly detail: string;
}

/** 送る直前の確かめ直しの依頼（子 → 親。T30e。1 つのジョブで 1 回）。 */
export type WorkerWriteRecheckRequestMessage = WorkerMessageBase<'WRITE_RECHECK_REQUEST'>;

/** 送信の報告（子 → 親。T30e。1 回）。`NOT_SENT` だけが止めた理由を持つ。 */
export interface WorkerWriteSubmissionMessage extends WorkerMessageBase<'WRITE_SUBMISSION'> {
  readonly submission: SubmissionState;
  readonly blockReason: ActionBlockReason | null;
}

/**
 * PERF-06 L3（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 8 章の 1）: `laneLogin` の印のあった操作のさがしの段で、1 本目の系列の最初の作業を
 * 今の切れの検知で確かめた結果（無事なら真）。`RUN_STARTED` の後に 1 回だけ。親は、2 本目のログインが送ったのに成功しなかったとき、自動ログインを止めるかを
 * これで決める（真なら止めない。偽・届かないまま段が終わる・確かめの前の切れなら止める）。値を持たない。
 */
export interface WorkerLaneCheckedMessage extends WorkerMessageBase<'LANE_CHECKED'> {
  readonly firstLaneAlive: boolean;
}

export type WorkerToParentMessage =
  | WorkerReadyMessage
  | WorkerRunStartedMessage
  | WorkerProgressMessage
  | WorkerNoticeMessage
  | WorkerAuthStateMessage
  | WorkerHeartbeatMessage
  | WorkerRunFinalizingMessage
  | WorkerFinishedMessage
  | WorkerFailedMessage
  | WorkerWriteRecheckRequestMessage
  | WorkerWriteSubmissionMessage
  | WorkerCredentialSavedMessage
  | WorkerLaneCheckedMessage;

/** 検証の結果。受けるときは深く凍結した写し、拒むときは英語の技術的な誤りの一覧（1 件以上）。 */
export type WorkerMessageValidation<Message> =
  | { readonly ok: true; readonly message: Message }
  | { readonly ok: false; readonly errors: readonly string[] };

// ---------------------------------------------------------------------------------------------------------------
// 検証
// ---------------------------------------------------------------------------------------------------------------

// 詳細と URL に書けない文字: 制御文字（Unicode の一般カテゴリ Cc）と、行・段落の区切り（一般カテゴリ Zl、Zp。U+2028、U+2029）。
// 判定と置き換えは `src/core/text.ts` の `hasControlOrLineSeparator`、`replaceControlOrLineSeparators`（CCX-3）。
/** 書けない文字の置き換え（空白）。 */
const FORBIDDEN_TEXT_REPLACEMENT = ' ';

/** `runStatus` を持つ結果の種類（ほかの種類は `null`）。 */
const OUTCOME_KINDS_WITH_RUN_STATUS: ReadonlySet<WorkerOutcomeKind> = new Set(['RAN', 'RUN_DIRECTORY_UNAVAILABLE']);
/** `runDirectory` を持たない結果の種類（ほかの種類は相対パスを持つ）。 */
const OUTCOME_KINDS_WITHOUT_RUN_DIRECTORY: ReadonlySet<WorkerOutcomeKind> = new Set(['RUN_ACTIVE']);
/** `runId` が `null` でよい結果の種類（ほかの種類は Run の ID を持つ）。 */
const OUTCOME_KINDS_WITH_OPTIONAL_RUN_ID: ReadonlySet<WorkerOutcomeKind> = new Set(['RUN_ACTIVE']);
/** 監査を終えたページの数を持つ再開の判断。 */
const RESUME_DECISION_WITH_COMPLETED_PAGES: WorkerResumeDecisionKind = 'RESUME';
/** 発見の件数の要約を持てる結果の種類（T27d。Run を実行した結果だけ）。READ の確かめの件数の要約（T27e）も同じ。 */
const OUTCOME_KIND_WITH_DISCOVERY_SUMMARY: WorkerOutcomeKind = 'RAN';

const PARENT_TYPES: ReadonlySet<string> = new Set(PARENT_TO_WORKER_MESSAGE_TYPES);
const WORKER_TYPES: ReadonlySet<string> = new Set(WORKER_TO_PARENT_MESSAGE_TYPES);

/** 詳細や URL として使える文字列か: 制御文字・行と段落の区切りを含まず、対になっていないサロゲートを含まず、UTF-16 で `maxLength` 以下。 */
/**
 * 一覧の path として書ける値か（`/` で始まり、query・fragment・制御文字なし。URL-LEN: 長さの上限（前は 1,024）はない）。T34e fix round 1: 伏せるべき値に
 * 見える区切りが残っていない（Guard の側が伏せたのと同じ判定 `hasValueLikePathSegment`。`src/core/url-path-redaction.ts` の 1 か所）。
 */
const isBlockedRequestPath = (path: string): boolean =>
  path.startsWith('/')
  && !path.includes('?')
  && !path.includes('#')
  && isCleanCharacters(path)
  && !hasValueLikePathSegment(path);

/**
 * ログインの段で止めた要求の一覧の、スキーマで書けない規則の誤り（T34e）: 止めた要求があること、Origin が正規の直列化であること、path が `/` で
 * 始まり query・fragment・制御文字と値に見える区切りを持たないこと（`isBlockedRequestPath`）、同じ Origin・path・種類・理由の行を重ねないこと。
 * 誤りの文に値を入れない。
 */
const blockedRequestsErrors = (blocked: WorkerLoginStageBlockedRequests, pointer = '/blockedRequests'): readonly string[] => {
  // ML-a: 手動のログインの段で通した要求の一覧（`passedRequests`）も、同じ規則で確かめる（`pointer` は誤りの文の位置）。
  const errors: string[] = [];
  if (blocked.requests.length === 0 && blocked.unlisted === 0) {
    errors.push(`${pointer} must have a request`);
  }
  const seen = new Set<string>();
  blocked.requests.forEach(({ origin, path, resourceType, reason, query }, index) => {
    if (canonicalHttpOriginOf(origin) !== origin) {
      errors.push(`${pointer}/requests/${index}/origin must be the canonical serialization of an http(s) origin`);
    }
    if (!isBlockedRequestPath(path)) {
      errors.push(`${pointer}/requests/${index}/path must be a path without a query, a fragment or a value-like segment`);
    }
    if (query !== undefined && !isObservedQuery(query)) {
      errors.push(`${pointer}/requests/${index}/query must have the recorded names and only the closed list values among them`);
    }
    // T43d: 閉じた一覧の名前の値が違う行は、重ならない（Guard の側も値ごとに行を分ける）。
    const key = JSON.stringify([origin, path, resourceType, reason, query?.values ?? []]);
    if (seen.has(key)) {
      errors.push(`${pointer}/requests/${index} must not repeat another request`);
    }
    seen.add(key);
  });
  return errors;
};

/**
 * T43d: 止めた要求の行の query の記録として書ける値か（名前は 1 つ以上で重ならず、どれも記録の名前の形（`isLoginObservedQueryName`）。値は閉じた一覧の
 * 名前ごとに 1 つまでで、名前の一覧にあり、残してよい値（`isLoginObservedQueryValue`））。
 */
const isObservedQuery = ({ names, values }: WorkerLoginObservedQuery): boolean => {
  const valueNames = values.map(({ name }) => name);
  return names.length > 0
    && new Set(names).size === names.length
    && names.every(isLoginObservedQueryName)
    && new Set(valueNames).size === valueNames.length
    && values.every(({ name, value }) => names.includes(name) && isLoginObservedQueryValue(name, value));
};

/** T43d: 観察の誤り（スキーマで書けない規則）。誤りの文に値を入れない。 */
/** OP-1: 成功の画面の path の案の形（`/` で始まり、空でない区切りが 1 つ以上。値に見える区切りを含まない。制御文字を含まない）。 */
export const isSuccessPathPrefix = (value: string): boolean =>
  value.startsWith('/') && value.slice(1).split('/').every((segment) => segment.length > 0) && isCleanCharacters(value)
  && !hasValueLikePathSegment(value);

const loginObservationErrors = ({ storageKeys, successSelector, credentialDiscarded, loginFields, successPathPrefix }: WorkerLoginObservation): readonly string[] => {
  const errors: string[] = [];
  if (storageKeys === undefined && successSelector === undefined && credentialDiscarded === undefined && loginFields === undefined
    && successPathPrefix === undefined) {
    errors.push('/loginObservation must have the storage key shapes, the success selector, the discarded count or the login fields');
  }
  if (loginFields !== undefined) {
    // FM2e: 欄の CSS の案は、認証の設定として受ける形だけ。案のない欄は `null`。どれかは案があり、案どうしは違う。
    const selectors = ENTRY_CHECK_FIELDS.map((field) => loginFields[field]).filter((selector): selector is string => selector !== null);
    if (selectors.length === 0 || new Set(selectors).size !== selectors.length
      || !selectors.every((selector) => isCleanCharacters(selector) && isAcceptedEntrySelector(selector))) {
      errors.push('/loginObservation/loginFields must be different CSS selectors that the auth setup accepts, with at least one field');
    }
  }
  if (storageKeys !== undefined) {
    const { origin: keyOrigin } = storageKeys;
    if (canonicalHttpOriginOf(keyOrigin) !== keyOrigin) {
      errors.push('/loginObservation/storageKeys/origin must be the canonical serialization of an http(s) origin');
    }
    // T43R-fix の C-1 (a): 接頭辞と接尾辞の組だけ（名前の全体は持たない）。重ならない。
    const { shapes } = storageKeys;
    const keys = shapes.map(({ prefix, suffix }) => JSON.stringify([prefix, suffix]));
    if (shapes.length === 0 || new Set(keys).size !== keys.length || !shapes.every(isLoginObservedStorageKeyShape)) {
      errors.push('/loginObservation/storageKeys/shapes must be the prefixes and the suffixes of the key names without a repeated pair');
    }
  }
  if (successSelector !== undefined) {
    // T43R-fix の C-1 (b): ログアウトの語を含む属性から作った CSS の形だけ。
    const { selector } = successSelector;
    if (!isCleanCharacters(selector) || !isAcceptedEntrySelector(selector) || !isLoginObservedSuccessSelector(selector)) {
      errors.push('/loginObservation/successSelector/selector must be a CSS of a logout attribute that the auth setup accepts');
    }
  }
  return errors;
};

/** 書ける文字だけか（対になっていないサロゲートと、制御文字・行と段落の区切りを含まない）。URL-LEN: URL と URL の path は、長さを問わずこれで確かめる。 */
const isCleanCharacters = (value: string): boolean => !hasLoneSurrogate(value) && !hasControlOrLineSeparator(value);

const isCleanText = (value: string, maxLength: number): boolean => value.length <= maxLength && isCleanCharacters(value);

/** DEF-139: 名前の形として書ける値か（`null` か、ログインの段の観察と同じ決まりの組）。 */
const isLoginStateNameShape = (shape: LoginStateNameRecord['localStorage']['rows'][number]['shape']): boolean =>
  shape === null || isLoginObservedStorageKeyShape(shape);

/** DEF-139: 状態の名前の記録の誤り（スキーマで書けない規則）。誤りの文に値を入れない。 */
const loginStateNamesErrors = ({ cookies, localStorage, indexedDB }: WorkerLoginStateNames): readonly string[] => {
  const errors: string[] = [];
  cookies.rows.forEach(({ domain, path, shape }, index) => {
    if (!isCleanText(domain, MAX_LOGIN_STATE_NAME_DOMAIN_LENGTH) || !isCleanText(path, MAX_LOGIN_STATE_NAME_PATH_LENGTH) || hasValueLikePathSegment(path)
      || !isLoginStateNameShape(shape)) {
      errors.push(`/loginStateNames/cookies/rows/${index} must have a clean domain, a path without value-like segments and a name shape`);
    }
  });
  for (const [name, list] of [['localStorage', localStorage], ['indexedDB', indexedDB]] as const) {
    list.rows.forEach(({ origin, shape }, index) => {
      if (canonicalHttpOriginOf(origin) !== origin || !isLoginStateNameShape(shape)) {
        errors.push(`/loginStateNames/${name}/rows/${index} must have a canonical origin and a name shape`);
      }
    });
  }
  return errors;
};

/** DEF-138: 証拠の path の表記の query の始まり。 */
const SESSION_LOSS_PATH_QUERY_START = '?';

/**
 * DEF-138: 証拠の path の表記として受けるか（`/` で始まり、fragment を持たず、書ける文字だけ。URL-LEN: 長さの上限（前は 2,048）はない。`?` の前の path に
 * 値に見える区切りがなく、`?` の後は名前だけ（`=` を持たない。値に見える名前は伏せてある））。
 */
const isSessionLossPath = (value: string): boolean => {
  const queryAt = value.indexOf(SESSION_LOSS_PATH_QUERY_START);
  const path = queryAt < 0 ? value : value.slice(0, queryAt);
  const names = queryAt < 0 ? '' : value.slice(queryAt + SESSION_LOSS_PATH_QUERY_START.length);
  return value.startsWith('/') && !value.includes('#') && !names.includes('=') && isCleanCharacters(value)
    && !hasValueLikePathSegment(path);
};

/**
 * DEF-138: セッションの切れの証拠の、スキーマで書けない規則の誤り（形は確かめ済み）。path の表記、段階と method の文字、鍵の名前の案の形（ログインの段の観察と
 * 同じ決まり `isLoginObservedStorageKeyShape`）を確かめる。成果物の書き手とジョブの管理の読み直しも、同じ規則を使う。
 */
const sessionLossErrors = (evidence: SessionLossEvidence, pointer: string): readonly string[] => {
  const errors: string[] = [];
  if (evidence.stage !== null && !isCleanCharacters(evidence.stage)) {
    errors.push(`${pointer}/stage must not contain control characters or lone surrogates`);
  }
  for (const [name, path] of [['requestedPath', evidence.requestedPath], ['landedPath', evidence.landedPath]] as const) {
    if (path !== null && !isSessionLossPath(path)) {
      errors.push(`${pointer}/${name} must be a path with the query names only`);
    }
  }
  evidence.redirectPaths.forEach(({ path }, index) => {
    if (!isSessionLossPath(path)) {
      errors.push(`${pointer}/redirectPaths/${index}/path must be a path with the query names only`);
    }
  });
  evidence.blockedRequests.forEach(({ method, path }, index) => {
    if (!isCleanCharacters(method) || !isSessionLossPath(path) || path.includes(SESSION_LOSS_PATH_QUERY_START)) {
      errors.push(`${pointer}/blockedRequests/${index} must have a clean method and a path without a query`);
    }
  });
  (evidence.storageKeyChange ?? []).forEach(({ shapes }, index) => {
    if (!shapes.every(isLoginObservedStorageKeyShape)) {
      errors.push(`${pointer}/storageKeyChange/${index}/shapes must be the prefixes and the suffixes of general words`);
    }
  });
  return errors;
};

/** 出力先の中の Run のディレクトリの相対パスとして使えるか（`isPortableRelativeArtifactPath` と、最大長）。 */
const isRunDirectoryPath = (value: unknown): value is string =>
  isPortableRelativeArtifactPath(value) && value.length <= MAX_WORKER_MESSAGE_PATH_LENGTH;

/**
 * 写しを取り、スキーマで形を確かめる。写せない値と形の誤りは、誤りの一覧を返す。形が正しければ、写しを返す（以後は写しだけを読む。
 * getter や Proxy の罠を、確かめと使う時とで 2 回呼ばない）。
 */
const shapeOf = (value: unknown): { readonly copy: Record<string, unknown> } | { readonly errors: readonly string[] } => {
  let copy: unknown;
  try {
    copy = structuredClone(value);
  } catch {
    return { errors: ['message must be a plain JSON value'] };
  }
  const shape = validateControlDocument('worker-message', copy);
  if (!shape.ok) {
    return { errors: shape.errors };
  }
  return { copy: copy as Record<string, unknown> };
};

const rejected = <Message>(errors: readonly string[]): WorkerMessageValidation<Message> =>
  Object.freeze({ ok: false, errors: Object.freeze([...errors]) });

const accepted = <Message>(message: Message): WorkerMessageValidation<Message> =>
  Object.freeze({ ok: true, message: deepFreeze(message) });

/** 親 → 子のメッセージの、スキーマで書けない規則の誤り（形は確かめ済み）。 */
const parentRuleErrors = (message: ParentToWorkerMessage): readonly string[] => {
  if (message.type === 'WRITE_RECHECK_RESULT') {
    // T30e: 許すときは理由なし、拒むときは理由つき。
    return message.allowed === (message.reason === null) ? [] : ['/reason must be null exactly when the write is allowed'];
  }
  if (message.type === 'NEXT_STAGE') {
    return nextStageRuleErrors(message);
  }
  if (message.type === 'RELOGIN_STAGE') {
    // DEF-200: ジョブの ID の形と、READ の確かめだけが定義の一覧を持つこと（`NEXT_STAGE` と同じ規則）。
    const errors: string[] = [];
    if (!WORKER_JOB_ID_PATTERN.test(message.jobId)) {
      errors.push(`/jobId must match ${WORKER_JOB_ID_PATTERN.source}`);
    }
    errors.push(...readCheckStageRuleErrors(message.jobKind, message));
    // REV-RCA の I-4: 戻された組の鍵は、渡す組のどれかの鍵。
    if (message.bouncedSearchCheckKey !== undefined && !(message.searchChecks ?? []).some(({ key }) => key === message.bouncedSearchCheckKey)) {
      errors.push('/bouncedSearchCheckKey must be the key of one of /searchChecks');
    }
    return errors;
  }
  // OP-1: 値の保存の許しの Origin は正規の直列化。登録した新しい設定は、SHA-256 の形と、サービスの Origin の規則（`START` と同じ）。
  if (message.type === 'CREDENTIAL_SAVE_ALLOWED') {
    return canonicalHttpOriginOf(message.loginOrigin) === message.loginOrigin
      ? []
      : ['/loginOrigin must be the canonical serialization of an http(s) origin'];
  }
  if (message.type === 'LOGIN_REGISTERED') {
    return loginRegisteredRuleErrors(message);
  }
  if (message.type === 'HANDOVER') {
    return WORKER_JOB_ID_PATTERN.test(message.jobId) ? [] : [`/jobId must match ${WORKER_JOB_ID_PATTERN.source}`];
  }
  if (message.type !== 'START') {
    return [];
  }
  const errors: string[] = [];
  if (!WORKER_JOB_ID_PATTERN.test(message.jobId)) {
    errors.push(`/jobId must match ${WORKER_JOB_ID_PATTERN.source}`);
  }
  if (!isAcceptedTargetConfigPath(message.targetConfigPath)) {
    errors.push('/targetConfigPath must be an accepted target configuration path');
  }
  if (!TARGET_CONFIG_SHA256_PATTERN.test(message.targetConfigSha256)) {
    errors.push(`/targetConfigSha256 must match ${TARGET_CONFIG_SHA256_PATTERN.source}`);
  }
  if (message.authentication !== undefined) {
    errors.push(...authenticationRuleErrors(message.authentication));
  }
  // FM-2: ジョブのブラウザの表示の設定は、Run の Browser を起動するジョブだけが持てる。
  if (message.showJobBrowser !== undefined && !WORKER_JOB_KINDS_WITH_JOB_BROWSER.includes(message.jobKind)) {
    errors.push(`/showJobBrowser is not allowed for ${message.jobKind}`);
  }
  // AS-b: 監査の段の送信の扱いは、監査・発見・READ の確かめのジョブだけが持てる（値の一覧はスキーマが確かめる）。OP-N: 書き込みのジョブも持てる。
  if (message.auditSendPolicy !== undefined && !WORKER_JOB_KINDS_ACCEPTING_AUDIT_SEND_POLICY.includes(message.jobKind)) {
    errors.push(`/auditSendPolicy is not allowed for ${message.jobKind}`);
  }
  // PRE42-BN: プロファイルの名前（バンドルのファイル名だけに使う）は、監査のジョブだけが持てる（長さはスキーマが確かめる）。
  if (message.profileName !== undefined && message.jobKind !== WORKER_AUDIT_JOB_KIND) {
    errors.push(`/profileName is not allowed for ${message.jobKind}`);
  }
  // SWAP-2 B2: 続ける Run の指定は、新しく始めない監査のジョブだけが持てる。
  if (message.resumeRunId !== undefined) {
    if (message.jobKind !== WORKER_AUDIT_JOB_KIND || message.startNew) {
      errors.push(`/resumeRunId is allowed only for ${WORKER_AUDIT_JOB_KIND} without /startNew`);
    }
    if (!isRunId(message.resumeRunId)) {
      errors.push('/resumeRunId must be a run id');
    }
  }
  // OP-1: ログインの直後の登録は、まとめて実行の手動のログインだけ（自動ログインの指定と一緒に持てない）。受け取りの根は絶対パス。
  const loginRegistration = message.authentication?.loginRegistration;
  if (loginRegistration !== undefined) {
    if (message.chain === undefined || message.authentication?.automatedLogin !== undefined) {
      errors.push('/authentication/loginRegistration is allowed only for a chained run with the manual login');
    }
    if (loginRegistration.credentialRoot !== null && !isCredentialRoot(loginRegistration.credentialRoot)) {
      errors.push('/authentication/loginRegistration/credentialRoot must be a clean absolute path');
    }
  }
  // T27d: 発見のジョブは、認証つき（`TEST_AUTH_PASSIVE` と、T28b から `TEST_APPROVED_WRITE` の認証の設定）だけ（Task 27 の設計書 3 章。fail-closed）。
  if (message.jobKind === WORKER_DISCOVERY_JOB_KIND && message.authentication === undefined) {
    errors.push(`/authentication is required for ${WORKER_DISCOVERY_JOB_KIND}`);
  }
  // T43c: 入口の確かめは、ログインの状態を持たない読み取りだけの Context で読むので、認証の指定を持たない（fail-closed）。
  if (message.jobKind === WORKER_ENTRY_CHECK_JOB_KIND && message.authentication !== undefined) {
    errors.push(`/authentication is not allowed for ${WORKER_ENTRY_CHECK_JOB_KIND}`);
  }
  // T27e: READ の確かめのジョブは、認証つきで、定義の一覧を必ず持つ。ほかの種類は、定義の一覧を持たない。RCA-6: 検索の確かめの組も同じ。
  if (message.jobKind === WORKER_READ_CHECK_JOB_KIND && message.authentication === undefined) {
    errors.push(`/authentication is required for ${WORKER_READ_CHECK_JOB_KIND}`);
  }
  errors.push(...readCheckStageRuleErrors(message.jobKind, message));
  // T30e: 書き込みのジョブは、認証つき（ログインを使う方式）で、書き込みの指定を必ず持つ。ほかの種類は、書き込みの指定を持たない。
  // T31f: 更新の書き込みのジョブ（`WRITE_UPDATE`）も同じ。UPDATE の指定（`write.update`）は `WRITE_UPDATE` で必ず持ち、ほかの種類では持てない。
  if (isWorkerWriteJobKind(message.jobKind)) {
    if (message.authentication === undefined) {
      errors.push(`/authentication is required for ${message.jobKind}`);
    }
    if (message.write === undefined) {
      errors.push(`/write is required for ${message.jobKind}`);
    } else if (isWorkerStartApiWrite(message.write)) {
      // T40a: 送り方 API の書き込みの指定。T41b: 更新の書き込みのジョブ（`WRITE_UPDATE`）は API の更新の指定（`write.update`）を必ず持ち、登録は持てない。
      if ((message.jobKind === WORKER_WRITE_UPDATE_JOB_KIND) !== (message.write.update !== undefined)) {
        errors.push(`/write/update is required for ${WORKER_WRITE_UPDATE_JOB_KIND} and allowed only for it`);
      }
    } else if ((message.jobKind === WORKER_WRITE_UPDATE_JOB_KIND) !== (message.write.update !== undefined)) {
      errors.push(`/write/update is required for ${WORKER_WRITE_UPDATE_JOB_KIND} and allowed only for it`);
    }
  } else if (message.write !== undefined) {
    errors.push(`/write is allowed only for ${WORKER_WRITE_JOB_KINDS.join(' and ')}`);
  }
  if (message.write !== undefined) {
    errors.push(...(isWorkerStartApiWrite(message.write)
      ? apiWriteRuleErrors(message.write, {
        approvedServiceOrigins: message.authentication?.approvedServiceOrigins ?? [],
        approvedTestOrigins: message.authentication?.approvedTestOrigins ?? [],
      })
      : writeRuleErrors(message.write)));
  }
  if (message.chain !== undefined) {
    errors.push(...chainRuleErrors(message, message.chain));
  }
  return errors;
};

/** FM2d: 段の並びが、閉じた一覧の並びのどれかと同じか。 */
const isChainStageSequence = (stages: readonly string[]): boolean =>
  WORKER_CHAIN_STAGE_SEQUENCES.some((sequence) => sequence.length === stages.length && sequence.every((kind, index) => stages[index] === kind));

/**
 * OP-2: 書き込みの段の `NEXT_STAGE` を、その段の `START` の形にする（ワーカーが、`START` と同じ確かめ `validateParentToWorkerMessage` で、承認したサービスの
 * Origin を含めて確かめる。まとめて実行の印と READ の定義と続ける Run の指定は外す）。書き込みの段でなければ null。
 */
export const nextStageWriteStartOf = (start: WorkerStartMessage, next: WorkerNextStageMessage): WorkerStartMessage | null => {
  if (!isWorkerChainWriteStageJobKind(next.jobKind) || next.write === undefined) {
    return null;
  }
  const {
    chain: _chain, readChecks: _readChecks, showJobBrowser: _shown, auditSendPolicy: _policy, profileName: _name, resumeRunId: _resumeRunId, ...rest
  } = start;
  const authentication = start.authentication === undefined
    ? undefined
    : (({ loginRegistration: _registration, ...kept }) => kept)(start.authentication);
  return { ...rest, jobId: next.jobId, jobKind: next.jobKind, ...(authentication === undefined ? {} : { authentication }), write: next.write };
};

/** FM2d: `START` の `chain` の、スキーマで書けない規則の誤り（並びの一覧、最初の段の種類、認証つき）。 */
const chainRuleErrors = (message: WorkerStartMessage, chain: WorkerStartChain): readonly string[] => {
  const errors: string[] = [];
  const { stages } = chain;
  if (!isChainStageSequence(stages)) {
    errors.push('/chain/stages must be one of the stage sequences of the chained run');
  } else if (chain.finishedAuditRunDirectory !== undefined) {
    // RS1: 点検を飛ばす続きは、並びの後の段から始める。
    if (!(stages as readonly string[]).slice(1).includes(message.jobKind)) {
      errors.push('/chain/finishedAuditRunDirectory is allowed only when the job kind is a later stage of the sequence');
    }
  } else if (stages[0] !== message.jobKind) {
    errors.push('/chain/stages must start with the job kind');
  }
  if (chain.finishedAuditRunDirectory !== undefined && !isPortableRelativeArtifactPath(chain.finishedAuditRunDirectory)) {
    errors.push('/chain/finishedAuditRunDirectory must be a portable relative path in the output directory');
  }
  // RS2: 操作さがしの Run の続きは、操作さがしの段から始めるときだけ。
  if (chain.discoveryResume !== undefined) {
    if (message.jobKind !== WORKER_DISCOVERY_JOB_KIND) {
      errors.push(`/chain/discoveryResume is allowed only when the job kind is ${WORKER_DISCOVERY_JOB_KIND}`);
    }
    if (!isPortableRelativeArtifactPath(chain.discoveryResume.runDirectory)) {
      errors.push('/chain/discoveryResume/runDirectory must be a portable relative path in the output directory');
    }
  }
  if (message.authentication === undefined) {
    errors.push('/authentication is required for the chained run');
  }
  // OP-H: チェックした画面の数は、書き込みの段の印と必ず一緒（数の形はスキーマが確かめる）。
  if ((chain.writeStages === true) !== (chain.writeScreenCount !== undefined)) {
    errors.push('/chain/writeScreenCount is required with /chain/writeStages and allowed only with it');
  }
  // WSO: 点検の段 1 つの並びは、書き込みの段の印と読む画面と必ず一緒。読む画面は、その並びだけが持てる。
  const auditOnly = stages.length === 1;
  if (auditOnly && (chain.writeStages !== true || chain.checkedScreenPages === undefined)) {
    errors.push('/chain/checkedScreenPages and /chain/writeStages are required with the audit stage only');
  }
  if (!auditOnly && chain.checkedScreenPages !== undefined) {
    errors.push('/chain/checkedScreenPages is allowed only with the audit stage only');
  }
  for (const [index, page] of (chain.checkedScreenPages ?? []).entries()) {
    if (canonicalHttpOriginOf(page.origin) === undefined || !page.path.startsWith('/')) {
      errors.push(`/chain/checkedScreenPages/${String(index)} must be an origin and a path that starts with /`);
    }
  }
  return errors;
};

/**
 * FM2d: `NEXT_STAGE` の、スキーマで書けない規則の誤り（ジョブの ID の形、READ の確かめだけが定義の一覧を持つ、定義の一覧の規則）。OP-2: 書き込みの段だけが
 * 書き込みの指定を持ち（更新の段だけが UPDATE の指定を持つ）、形の規則は `START` と同じ（API の送り先の Origin の確かめは、`START` の承認したサービスの Origin が
 * 要るので、ワーカーが `START` の確かめ（`nextStageWriteStartOf`）で行う）。
 */
const nextStageRuleErrors = (message: WorkerNextStageMessage): readonly string[] => {
  const errors: string[] = [];
  if (!WORKER_JOB_ID_PATTERN.test(message.jobId)) {
    errors.push(`/jobId must match ${WORKER_JOB_ID_PATTERN.source}`);
  }
  if (isWorkerChainWriteStageJobKind(message.jobKind)) {
    if (message.write === undefined) {
      errors.push(`/write is required for ${message.jobKind}`);
    } else {
      if ((message.jobKind === WORKER_WRITE_UPDATE_JOB_KIND) !== (message.write.update !== undefined)) {
        errors.push(`/write/update is required for ${WORKER_WRITE_UPDATE_JOB_KIND} and allowed only for it`);
      }
      if (!isWorkerStartApiWrite(message.write)) {
        errors.push(...writeRuleErrors(message.write));
      }
    }
  } else if (message.write !== undefined) {
    errors.push(`/write is allowed only for ${WORKER_WRITE_JOB_KINDS.join(' and ')}`);
  }
  errors.push(...readCheckStageRuleErrors(message.jobKind, message));
  // PERF-06 L4: 2 本目のログインの印は、操作のさがしの段だけ。
  if (message.laneLogin !== undefined && message.jobKind !== WORKER_DISCOVERY_JOB_KIND) {
    errors.push(`/laneLogin is allowed only for ${WORKER_DISCOVERY_JOB_KIND}`);
  }
  // PERF-07 の R5: 2 系列の持ち越しの印は、READ の確かめの段だけ。
  if (message.laneSeries !== undefined && message.jobKind !== WORKER_READ_CHECK_JOB_KIND) {
    errors.push(`/laneSeries is allowed only for ${WORKER_READ_CHECK_JOB_KIND}`);
  }
  return errors;
};

/** 書き込みで送れる enctype（Task 30 の設計書 3 章の「送る中身の照合」。text/plain は送らない）。 */
const WRITE_ENCTYPES: ReadonlySet<string> = new Set(['application/x-www-form-urlencoded', 'multipart/form-data']);

/** http(s) の Origin の正規の直列化と、`/` から始まる path の場所か。 */
const isCanonicalLocation = ({ origin, path }: CandidateLocation): boolean => canonicalHttpOriginOf(origin) === origin && path.startsWith('/');

/**
 * `START` の書き込みの指定の、スキーマで書けない規則の誤り（T30e）: id と digest の形、enctype、要求の送信先と書き込みの画面の場所、送る値の欄が
 * 候補の送れる欄（送れる欄の判定は `isSendableField`。`_method` は送らない）で、秘密に見える名前でないこと、照合の READ の規則（READ の確かめの
 * 定義の一覧と同じ）。誤りの文に値と名前を入れない（位置だけ）。
 */
/**
 * 書き込みの指定（form と API）に共通の、スキーマで書けない規則の誤り（T40a で `writeRuleErrors` から取り出した）: id と digest の形、seed の記録と
 * 承認の要約がこの書き込みの指定のもの（`update` は UPDATE の指定を持つか）。
 */
const writeBindingRuleErrors = (write: WorkerStartWrite | WorkerStartApiWrite, update: boolean): readonly string[] => {
  const errors: string[] = [];
  if (!WORKER_JOB_ID_PATTERN.test(write.scenarioId) || !WORKER_JOB_ID_PATTERN.test(write.grantId)) {
    errors.push(`/write/scenarioId and /write/grantId must match ${WORKER_JOB_ID_PATTERN.source}`);
  }
  // T30f: seed の記録は、この書き込みの指定のもの（プロファイル・シナリオ・版・許可が同じ）。
  const { seedInput } = write.seedRecord;
  if (
    seedInput.profileId !== write.profileId
    || seedInput.scenarioId !== write.scenarioId
    || seedInput.scenarioRevision !== write.scenarioRevision
    || seedInput.executionGrantId !== write.grantId
  ) {
    errors.push('/write/seedRecord/seedInput must have the profile, the scenario, the revision and the grant of the write specification');
  }
  // T32d: 承認の要約は、この書き込みの指定のもの（プロファイル・シナリオ・版・許可・種類が同じ）。承認の判断はしない（組の一致だけ）。
  const { approvalFacts } = write;
  if (
    approvalFacts.profileId !== write.profileId
    || approvalFacts.scenario.scenarioId !== write.scenarioId
    || approvalFacts.scenario.revision !== write.scenarioRevision
    || approvalFacts.grantAtStart.grantId !== write.grantId
    || (approvalFacts.scenario.kind === UPDATE_SCENARIO_KIND) !== update
  ) {
    errors.push('/write/approvalFacts must have the profile, the scenario, the revision, the grant and the kind of the write specification');
  }
  if (!isSha256Fingerprint(write.candidate.identityDigest) || !isSha256Fingerprint(write.candidate.ruleDigest)) {
    errors.push('/write/candidate must have the digests of a candidate');
  }
  return errors;
};

const writeRuleErrors = (write: WorkerStartWrite): readonly string[] => {
  const errors: string[] = [...writeBindingRuleErrors(write, write.update !== undefined)];
  if (!WRITE_ENCTYPES.has(write.request.enctype)) {
    errors.push('/write/request/enctype must be application/x-www-form-urlencoded or multipart/form-data');
  }
  if (!isCanonicalLocation(write.request) || !isCanonicalLocation(write.formPage)) {
    errors.push('/write/request and /write/formPage must be the canonical origin of an http(s) page and an absolute path');
  }
  Object.keys(write.values).forEach((name, index) => {
    const fields = write.candidateFields.filter((candidateField) => candidateField.name === name);
    // 送れる欄の判定は、候補の契約の判定（`isSendableField`）が見る項目だけを持つ欄で行う（値と選択肢は、判定に使わない）。
    const sendable = fields.length > 0 && fields.every((candidateField) => isSendableField(candidateField as unknown as CandidateField));
    if (!sendable || isMethodOverrideFieldName(name) || isSecretUrlQueryParameterName(name)) {
      errors.push(`/write/values (value ${index}) must be a value of a sendable field of the candidate whose name does not look like a secret`);
    }
  });
  errors.push(...readCheckItemRuleErrors(WRITE_READ_VERIFICATION_POINTER_SEGMENTS, write.readVerification, false));
  // T37d（設計者の判断 5）: 書き込みの照合の READ に、画面の path の定義は使わない（安全側。親も開始の前に拒む）。
  if (write.readVerification.definition.targetPagePath !== undefined) {
    errors.push('/write/readVerification/definition must target a READ candidate (a page path definition is not used for the verification of a write)');
  }
  if (write.update !== undefined) {
    errors.push(...writeUpdateRuleErrors(write, write.update));
  }
  return errors;
};

/** T40a: API の登録の要求の method（API の更新の `PATCH` は Task 41）。 */
const API_CREATE_METHOD = 'POST';

/**
 * 送り方 API の登録の書き込みの指定の、スキーマで書けない規則の誤り（T40a。Task 40 の設計書 3.2、4 章）: 共通の規則（`writeBindingRuleErrors`）、
 * 書き込みの画面の場所（型の印を含まない）、送信の要素の識別の digest（登録では候補の識別の digest）、API の指定（型の digest の形、POST、filter と
 * 台帳なし、Origin が正規の直列化で、認証の指定の承認したサービスの Origin（`approvedServiceOrigins`）にある、鍵が重ならず、ページが決める鍵と重ならない）、
 * 値（鍵の集まりが欄に対応する鍵とちょうど同じ、秘密に見える名前でない、1 つ以上の値、値が鍵の JSON の型に変えられる）、照合の READ（READ の確かめの
 * 定義の一覧と同じ規則。画面の path の定義は `{id}` の型だけで、対象の画面は書き込みの画面と同じ Origin の型の path）。誤りの文に値と名前を入れない。
 * DEF-220（設計書 `2026-11-08-beaksight-same-origin-api-and-spa-routes-design.md` 3.1 の 3）: API の Origin は、承認したサービスの Origin か、承認したテストの
 * Origin（テスト用のサイト自身の API。ログインのある形とない形の両方）。`START` の API の指定は Origin の文字列だけを持つ（区分の番号は親が承認の有効性の判定で
 * 解いた後）ので、2 つの一覧のどちらかにあることを確かめる。2 つの一覧が重ならないことは `serviceOriginRuleErrors` が確かめる。
 */
const apiWriteRuleErrors = (write: WorkerStartApiWrite, origins: { readonly approvedServiceOrigins: readonly string[]; readonly approvedTestOrigins: readonly string[] }): readonly string[] => {
  const { update } = write;
  const errors: string[] = [...writeBindingRuleErrors(write, update !== undefined)];
  if (!isCanonicalLocation(write.formPage) || write.formPage.path.includes(PATH_TEMPLATE_ID_SEGMENT)) {
    errors.push('/write/formPage must be the canonical origin of an http(s) page and an absolute path without a template mark');
  }
  if (!isSha256Fingerprint(write.submitterIdentityDigest) || write.submitterIdentityDigest !== write.candidate.identityDigest) {
    errors.push('/write/submitterIdentityDigest must be the identity digest of the candidate on the page of the write');
  }
  const { api } = write;
  if (!isSha256Fingerprint(api.shapeDigest)) {
    errors.push('/write/api/shapeDigest must be the digest of a request shape');
  }
  if (update === undefined && (api.request.method !== API_CREATE_METHOD || api.filterName !== null || api.ledger !== null)) {
    errors.push(`/write/api must be the spec of a CREATE (${API_CREATE_METHOD}, no filter, no ledger)`);
  }
  if (update !== undefined) {
    errors.push(...apiWriteUpdateRuleErrors(write, update));
  }
  const { origin: apiOrigin } = api.request;
  if (canonicalHttpOriginOf(apiOrigin) !== apiOrigin
    || !isOriginInAllowedOrigins([...origins.approvedServiceOrigins, ...origins.approvedTestOrigins], apiOrigin)) {
    errors.push('/write/api/request/origin must be the canonical origin of an approved service origin or an approved test origin of the authentication');
  }
  const keys = api.keyFields.map(({ key }) => key);
  const keySet = new Set(keys);
  const pageKeys = api.pageKeys.map(({ key }) => key);
  if (keys.length === 0 || keySet.size !== keys.length || new Set(pageKeys).size !== pageKeys.length || pageKeys.some((key) => keySet.has(key))) {
    errors.push('/write/api/keyFields must have one or more keys, each once, and no key of the page');
  }
  const valueNames = Object.keys(write.values);
  if (valueNames.length !== keySet.size || valueNames.some((name) => !keySet.has(name) || isSecretUrlQueryParameterName(name))) {
    errors.push('/write/values must have a value for each key of the fields only, and no secret-like name');
  }
  if (valueNames.every((name) => write.values[name] === null)) {
    errors.push('/write/values must have a value to fill');
  }
  // T40a-fix: ID の取り方は、検証の指定か API の指定のどちらかに要る（成否の条件と入力の誤りの条件の null はスキーマで確かめる）。T41b: 更新は、対象の
  // ID を登録の ID にする（取り方は要らない）。
  if (update === undefined && write.verification.recordId === null && api.recordId === null) {
    errors.push('/write/verification/recordId and /write/api/recordId must not both be null (no way to take the record id)');
  }
  // T40R2-fix（使える度合い）: 画面から ID を取る型が書き込みの画面に当たっても拒まない（保存と同じ。取り違えはワーカーの押す前の値との比べと、
  // 実行のたびに変わる値の照合で防ぐ）。
  api.keyFields.forEach(({ key, type }, index) => {
    const value = Object.hasOwn(write.values, key) ? write.values[key] ?? null : null;
    // ARR-2: 欄の一覧の鍵（array）の値は、要素の文字（`apiKeyFieldValueTypeOf`）。
    if (value !== null && !isJsonValueConvertible(value, apiKeyFieldValueTypeOf(type))) {
      errors.push(`/write/values (key ${index}) must be convertible to the JSON type of the key`);
    }
  });
  // ARR-2（設計書 `2026-11-08-beaksight-api-array-keys-design.md` 3.1 の 3、3.3 の 2）: 一覧の鍵は登録だけ。ページが決める一覧の鍵は、承認した要素の形を持ち、
  // ほかの鍵は持たない（照合の期待の確かめと同じ決まり。重ねの守り）。
  const arrayKey = (type: string): boolean => type === 'array';
  if ((update !== undefined && [...api.keyFields, ...(api.keptKeys ?? []), ...api.pageKeys].some(({ type }) => arrayKey(type)))
    || api.pageKeys.some(({ type, elements }) => arrayKey(type) !== (elements !== undefined))) {
    errors.push('/write/api must have an array key only for a CREATE, and the elements exactly for an array key of the page');
  }
  // ARR-4（設計書 `2026-11-09-beaksight-api-array-rows-design.md` 2.3）: 要素の位置の欄は、鍵が道 `key[i]` で、一覧の全体の役のその位置が欄（照合の期待の
  // 確かめと同じ決まり。重ねの守り）。
  // ARR-5: 行の中の鍵の欄は、道 `key[i].name` で、行の役のその鍵が欄。
  const isFieldOfElement = ({ element, positions, rows }: (typeof api.keyFields)[number]): boolean => (element?.name === undefined
    ? rows === undefined && positions?.[element?.index ?? -1] === 'FIELD'
    : positions === undefined && rows?.[element.index]?.some(({ name, role }) => name === element.name && role === 'FIELD') === true
      // ARR-5 fix round 1（SREV-ARR2 の I1）: 行の中の鍵の名前は、承認と同じ唯一の判定で使える名前だけ（重ねの守り）。
      && rows.every((row) => row.every(({ name }) => isApiRowKeyNameUsable(name))));
  if (api.keyFields.some((keyField) => keyField.element !== undefined
    && (!arrayKey(keyField.type) || keyField.key !== apiArrayElementPathOf(keyField.element.key, keyField.element.index, keyField.element.name)
      || !isFieldOfElement(keyField)))) {
    errors.push('/write/api/keyFields must have the path key[i] of its element and a field role at that position for a key of a list position');
  }
  errors.push(...readCheckItemRuleErrors(WRITE_READ_VERIFICATION_POINTER_SEGMENTS, write.readVerification, false));
  const { targetPage, definition } = write.readVerification;
  // OP-R（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.9 の R1。T37d の判断 5 を改めた）: API の登録に限って、書き込みの画面（登録の画面）の 1 つ上の
  // 一覧の画面の path（唯一の判定 `readListPagePathOf`）も受ける（送る値なし。下の生成した値と比べる期待の確かめは同じ）。
  // LU-7 fix round 3（一覧の行の更新の設計書 5.5 の 7、K3）: 一覧の行の更新は、書き込みの画面（一覧の画面。`update.listRow` の有無は下の更新の規則が縛る）も受ける。
  // DEF-351: 別の編集の画面の更新は、台帳の編集の画面の型の一覧の画面（`readListPagePathOfEditTemplate`）も受ける。
  const listPagePath = update === undefined
    ? readListPagePathOf(write.formPage.path)
    : update.listRow !== undefined
      ? write.formPage.path
      : api.ledger === null ? null : readListPagePathOfEditTemplate(api.ledger.formPathTemplate);
  if (definition.targetPagePath !== undefined && (
    !(isReadCheckPageTemplatePath(definition.targetPagePath) || (listPagePath !== null && definition.targetPagePath === listPagePath))
    || targetPage === null || !isOriginInAllowedOrigins([write.formPage.origin], targetPage.origin))) {
    errors.push('/write/readVerification/definition must target a READ candidate or a page path template (or the list page one above the create page, or the list page of an update) on the origin of the page of the write');
  }
  // T40R-fix-B（I-2 (a)）: `{id}` の型の照合の READ は、生成した値と比べる期待を 1 つ以上持つ（保存の確かめと同じ `hasGeneratedValueExpectation`）。
  // T40R2-fix（M-1）: 比べる値は、送る値（生成した値。null を除く）のどれか（書き写した文字ではない）。実行のたびに変わる欄かは、入力の規則を読める
  // 許可の発行で確かめる（IPC は規則を持たない）。
  const generatedValues = new Set(Object.values(write.values).filter((value): value is string => value !== null));
  if (definition.targetPagePath !== undefined && !hasGeneratedValueExpectation(definition.expectations, (expectation) =>
    generatedValues.has(expectation.kind === 'TEXT_CONTAINS' ? expectation.text : expectation.kind === 'DETAIL_FIELD_EQUALS' ? expectation.value : ''))) {
    errors.push('/write/readVerification/definition must have an expectation compared with a generated value (a page path template READ)');
  }
  return errors;
};

/** T41b: API の更新の要求の method。 */
const API_UPDATE_METHOD = 'PATCH';

/**
 * 送り方 API の更新の書き込みの指定の、スキーマで書けない規則の誤り（T41b。Task 41 の設計書 3.2、8 章の設計者の判断 (2)）: API の指定が更新のもの
 * （PATCH、filter の名前と台帳の参照と画面の path を型にした識別の digest と保つ鍵がある）、保つ鍵が変える鍵ともページが決める鍵とも重ならず 1 回ずつ、
 * ページが決める鍵はどれも欄の識別を持つ、変える鍵の値はどれも新しい値（null でない）、書き込みの画面は台帳の画面の path の型に対象の ID を入れた具体的な
 * path。対象の ID の形はスキーマで確かめる（form の UPDATE の指定と同じ定義）。誤りの文に値と名前を入れない。
 */
const apiWriteUpdateRuleErrors = (write: WorkerStartApiWrite, update: WorkerStartApiWriteUpdate): readonly string[] => {
  const errors: string[] = [];
  const { api } = write;
  const { keptKeys, templatedIdentityDigest, ledger } = api;
  const listRow = ledger?.listRow;
  if (listRow === undefined && (api.request.method !== API_UPDATE_METHOD || api.filterName === null || ledger === null || keptKeys === undefined
    || templatedIdentityDigest === undefined || !isSha256Fingerprint(templatedIdentityDigest))) {
    errors.push(`/write/api must be the spec of an UPDATE (${API_UPDATE_METHOD}, a filter, a ledger, the kept keys and the templated identity digest)`);
  }
  // LU-8（設計書 5.5 の最後の段、5.3 の 1）: 一覧の行の更新は、型にした識別の digest を持たず（候補は一覧の画面そのもの）、filter（filter の形）と型の path の
  // 最後の `{id}`（path の形）のちょうど一方を持つ（両方・どちらもないは拒む。判定は型の path の owner の `pathShapeEndsWithRecordId`）。
  if (listRow !== undefined && (api.request.method !== API_UPDATE_METHOD || keptKeys === undefined || templatedIdentityDigest !== undefined
    || (api.filterName !== null) === pathShapeEndsWithRecordId(api.request.pathShape))) {
    errors.push(`/write/api must be the spec of a list row UPDATE (${API_UPDATE_METHOD}, either a filter or {id} at the end of the path, the kept keys and no templated identity digest)`);
  }
  const changed = new Set(api.keyFields.map(({ key }) => key));
  const pageKeys = new Set(api.pageKeys.map(({ key }) => key));
  const kept = (keptKeys ?? []).map(({ key }) => key);
  if (new Set(kept).size !== kept.length || kept.some((key) => changed.has(key) || pageKeys.has(key))) {
    errors.push('/write/api/keptKeys must be keys of the fields, each once, that are not changed and not decided by the page');
  }
  // DEF-198（設計書 5.9 の 4）: ほかの filter があるときの、番号の filter とほかの filter と同じ名前のページが決める鍵は、欄の識別を持たない（照らす値は台帳の
  // ID と、ほかの filter の照らす値）。ほかの鍵は、今どおり欄の識別を持つ。
  const otherFilterNames = api.otherFilterNames ?? [];
  const filterBound = new Set(otherFilterNames.length === 0 || api.filterName === null ? [] : [api.filterName, ...otherFilterNames]);
  // DEF-203（設計書 5.10 の 2）: 台帳の登録の値と照らす鍵も、欄の識別を持たない。ほかの filter のある更新だけが持て、filter の鍵と重ならないページが決める鍵。
  const ledgerPageKeys = api.ledgerPageKeys ?? [];
  const ledgerBound = new Set(ledgerPageKeys);
  if (api.pageKeys.some(({ key, field }) => (field === undefined) !== (filterBound.has(key) || ledgerBound.has(key)))) {
    errors.push('/write/api/pageKeys of an UPDATE must have the field identity (and none for the keys of the filters when the API spec has other filters, nor for the keys to compare with the ledger)');
  }
  if (ledgerPageKeys.length > 0 && (filterBound.size === 0 || ledgerBound.size !== ledgerPageKeys.length
    || ledgerPageKeys.some((key) => filterBound.has(key) || !pageKeys.has(key)))) {
    errors.push('/write/api/ledgerPageKeys must be page keys, each once, other than the keys of the filters of an UPDATE with other filters');
  }
  const ledgerValueKeys = (update.ledgerKeyValues ?? []).map(({ key }) => key);
  if ((update.ledgerKeyValues === undefined) !== (ledgerPageKeys.length === 0) || new Set(ledgerValueKeys).size !== ledgerValueKeys.length
    || ledgerValueKeys.length !== ledgerPageKeys.length || ledgerValueKeys.some((key) => !ledgerBound.has(key))) {
    errors.push('/write/update/ledgerKeyValues must have a value for each key to compare of the API spec only (and none without keys to compare)');
  }
  if (otherFilterNames.length > 0 && (api.filterName === null || listRow !== undefined || new Set(otherFilterNames).size !== otherFilterNames.length
    || otherFilterNames.includes(api.filterName))) {
    errors.push('/write/api/otherFilterNames must be other names than the record id filter of an UPDATE that is not a list row UPDATE, each once');
  }
  const filterValueKeys = (update.otherFilterValues ?? []).map(({ key }) => key);
  if ((update.otherFilterValues === undefined) !== (otherFilterNames.length === 0) || new Set(filterValueKeys).size !== filterValueKeys.length
    || filterValueKeys.length !== otherFilterNames.length || filterValueKeys.some((key) => !otherFilterNames.includes(key))) {
    errors.push('/write/update/otherFilterValues must have a value for each other filter name of the API spec only (and none without other filters)');
  }
  if (Object.values(write.values).some((value) => value === null)) {
    errors.push('/write/values of an UPDATE must have a new value for each changed key');
  }
  if (listRow !== undefined) {
    // LU-8: 一覧の行の更新の書き込みの画面は、一覧の画面の path そのもの（番号を入れた path の一致の代わり。台帳の画面の path も一覧の画面の path）。
    if (ledger === null || ledger.formPathTemplate !== listRow.listPagePath || write.formPage.path !== listRow.listPagePath) {
      errors.push('/write/formPage/path must be the list page path of the list row of the ledger');
    }
  } else if (ledger === null || concretePathOfTemplate(ledger.formPathTemplate, update.targetRecordId) !== write.formPage.path) {
    errors.push('/write/formPage/path must be the form path template of the ledger with the target record id');
  }
  if ((listRow !== undefined) !== (update.listRow !== undefined)) {
    errors.push('/write/update/listRow is required for a list row UPDATE and allowed only for it');
  }
  // T41R3-fix-B: 最後に分かっている保つ鍵の値の鍵は、保つ鍵の一部で 1 回ずつ（件数・値の長さ・形はスキーマで確かめる）。誤りの文に値と名前を入れない。
  const keptSet = new Set(kept);
  const knownKeys = update.knownKeptValues.map(({ key }) => key);
  if (new Set(knownKeys).size !== knownKeys.length || knownKeys.some((key) => !keptSet.has(key))) {
    errors.push('/write/update/knownKeptValues must be kept keys of the API spec, each once');
  }
  // LU-8: 前の値を後から入れる印の鍵は、承認した API の指定の保つ鍵とちょうど同じ並び（鍵を足す・減らす・入れ替えるは拒む。値の形はスキーマで確かめる）。
  const deferred = update.listRow?.deferredPriorValues.keptKeys;
  if (deferred !== undefined && (deferred.length !== kept.length || deferred.some((key, index) => key !== kept[index]))) {
    errors.push('/write/update/listRow/deferredPriorValues must have the kept keys of the API spec, in the same order');
  }
  return errors;
};

/** path の区切り（`/` で分けた並び）。 */
const PATH_SEPARATOR = '/';

/** 型に対象の ID を入れた具体的な path か（T31f。ID を 1 つの区切りとして含み、型の印を含まない）。 */
const isConcretePathOf = (path: string, targetRecordId: string): boolean =>
  !path.includes(PATH_TEMPLATE_ID_SEGMENT) && path.split(PATH_SEPARATOR).includes(targetRecordId);

/**
 * `START` の UPDATE の指定の、スキーマで書けない規則の誤り（T31f）: 型にした識別の digest の形、変える欄が送る値の名前と同じ集まり（重なりなし。
 * 新しい値は送る値。null（送らない）は持てない）、保つ欄が変える欄と重ならない候補の欄で `_method` でないこと、画面の path と送信先の path が型に
 * 対象の ID を入れた具体的な path であること。対象の ID の形（登録の ID として使える形）はスキーマで確かめる。誤りの文に値と名前を入れない。
 */
const writeUpdateRuleErrors = (write: WorkerStartWrite, update: WorkerStartWriteUpdate): readonly string[] => {
  const errors: string[] = [];
  if (!isSha256Fingerprint(update.templatedIdentityDigest)) {
    errors.push('/write/update/templatedIdentityDigest must be the templated identity digest of a candidate');
  }
  const changed = new Set(update.changedFieldNames);
  const valueNames = Object.keys(write.values);
  if (changed.size !== update.changedFieldNames.length || changed.size !== valueNames.length
    || valueNames.some((name) => !changed.has(name) || write.values[name] === null)) {
    errors.push('/write/update/changedFieldNames must be the names of the values, each with a new value to send');
  }
  const candidateNames = new Set(write.candidateFields.map(({ name }) => name));
  if (new Set(update.keptFieldNames).size !== update.keptFieldNames.length
    || update.keptFieldNames.some((name) => changed.has(name) || !candidateNames.has(name) || isMethodOverrideFieldName(name))) {
    errors.push('/write/update/keptFieldNames must be fields of the candidate that are not changed and not the method override field');
  }
  const { listRow, knownKeptValues } = update;
  if (listRow === undefined) {
    if (!isConcretePathOf(write.formPage.path, update.targetRecordId) || !isConcretePathOf(write.request.path, update.targetRecordId)) {
      errors.push('/write/formPage/path and /write/request/path must be the concrete paths of the target record');
    }
    if (knownKeptValues !== undefined) {
      errors.push('/write/update/knownKeptValues is allowed only for a list row UPDATE');
    }
    return errors;
  }
  // LU-12b（設計書 5.5 の最後の段）: フォームの一覧の行の更新は、書き込みの画面が一覧の画面の path そのもの（番号を求めない。型の印もない）、送信先の path の
  // 最後の区切りが対象の ID（送信先の型の最後の `{id}` に台帳の番号を入れた形。LU-11 の型の決まり）。
  if (write.formPage.path !== listRow.listPagePath || listRow.listPagePath.includes(PATH_TEMPLATE_ID_SEGMENT)) {
    errors.push('/write/formPage/path must be the list page path of the list row');
  }
  if (!isConcretePathOf(write.request.path, update.targetRecordId) || write.request.path.split(PATH_SEPARATOR).at(-1) !== update.targetRecordId) {
    errors.push('/write/request/path must end with the target record id');
  }
  // LU-12b: 保つ欄の台帳の値は、保つ欄の一部で 1 回ずつ（値の長さ・形はスキーマで確かめる）。誤りの文に値と名前を入れない。
  const kept = new Set(update.keptFieldNames);
  const knownNames = (knownKeptValues ?? []).map(({ key }) => key);
  if (knownKeptValues === undefined || new Set(knownNames).size !== knownNames.length || knownNames.some((name) => !kept.has(name))) {
    errors.push('/write/update/knownKeptValues must be kept fields of the UPDATE, each once, for a list row UPDATE');
  }
  return errors;
};

/** `START` の定義の一覧（`/readChecks`）の位置の区切りの並び。 */
const READ_CHECKS_POINTER_SEGMENTS: readonly string[] = Object.freeze(['readChecks']);

/** `START` の書き込みの指定の照合の READ（`/write/readVerification`）の位置の区切りの並び。 */
const WRITE_READ_VERIFICATION_POINTER_SEGMENTS: readonly string[] = Object.freeze(['write', 'readVerification']);

/**
 * READ の確かめの定義 1 件の、スキーマで書けない規則の誤り（T27e。CCX-29 で位置を引数にした）: 定義の ID の形と重複、対象の画面の Origin が
 * http(s) の Origin の正規の直列化で path が `/` から始まること、送る値に秘密に見える名前がないこと（fail-closed）。誤りの文に値と名前を入れない
 * （位置だけ）。`at` は定義の位置の区切りの並び（定義の一覧の何番目か、書き込みの指定の照合の READ か）。`duplicate` は、一覧の前の定義と ID が
 * 重なるか。位置の組み立ては `src/core/json-pointer.ts` の `jsonPointerOf` が行う。
 */
const readCheckItemRuleErrors = (
  at: readonly string[],
  { readCheckId, targetPage, definition }: WorkerStartReadCheck,
  duplicate: boolean,
): readonly string[] => {
  const errors: string[] = [];
  const pointerOf = (...segments: readonly string[]): string => jsonPointerOf([...at, ...segments]);
  if (!WORKER_JOB_ID_PATTERN.test(readCheckId)) {
    errors.push(`${pointerOf('readCheckId')} must match ${WORKER_JOB_ID_PATTERN.source}`);
  }
  if (duplicate) {
    errors.push(`${pointerOf('readCheckId')} must be unique`);
  }
  if (targetPage !== null) {
    const { origin, path } = targetPage;
    if (canonicalHttpOriginOf(origin) !== origin || !path.startsWith('/')) {
      errors.push(`${pointerOf('targetPage')} must be the canonical origin of an http(s) page and an absolute path`);
    }
  }
  // T37d（Task 37 の設計書 3.5）: 画面の path の定義の対象の画面は、親がプロファイルの開始の URL の Origin と、その path で必ず入れる。
  if (definition.targetPagePath !== undefined && targetPage?.path !== definition.targetPagePath) {
    errors.push(`${pointerOf('targetPage')} must be the page of the page path of the definition`);
  }
  Object.keys(definition.parameters).forEach((name, parameterIndex) => {
    if (isSecretUrlQueryParameterName(name)) {
      errors.push(`${pointerOf('definition', 'parameters')} (parameter ${parameterIndex}) looks like a secret and is never sent`);
    }
  });
  return errors;
};

/** `START` の定義の一覧の、スキーマで書けない規則の誤り（T27e）。定義ごとの規則は `readCheckItemRuleErrors`、ID の重複は一覧の順で見る。 */
const readCheckRuleErrors = (readChecks: readonly WorkerStartReadCheck[]): readonly string[] => {
  const seen = new Set<string>();
  return readChecks.flatMap((readCheck, index) => {
    const duplicate = seen.has(readCheck.readCheckId);
    seen.add(readCheck.readCheckId);
    return readCheckItemRuleErrors([...READ_CHECKS_POINTER_SEGMENTS, String(index)], readCheck, duplicate);
  });
};

/**
 * RCA-6: 検索の確かめの組の、スキーマで書けない規則の誤り（誤りの文に値と名前を入れない。位置だけ）: 組の鍵が重ならない、画面が http(s) の Origin の正規の直列化と
 * `/` で始まる path、フォームの組の送る値に秘密に見える名前・危険な語がない（親が除いた後の確かめ直し。fail-closed）、スクリプトの組のきっかけは押下か入力。
 */
const searchCheckRuleErrors = (searchChecks: readonly WorkerStartSearchCheck[]): readonly string[] => {
  const seen = new Set<string>();
  return searchChecks.flatMap((combo, index) => {
    const pointerOf = (...segments: readonly string[]): string => jsonPointerOf(['searchChecks', String(index), ...segments]);
    const errors: string[] = [];
    if (seen.has(combo.key)) errors.push(`${pointerOf('key')} must be unique`);
    seen.add(combo.key);
    const { origin, path } = combo.page;
    if (canonicalHttpOriginOf(origin) !== origin || !path.startsWith('/')) {
      errors.push(`${pointerOf('page')} must be the canonical origin of an http(s) page and an absolute path`);
    }
    if (combo.kind === 'FORM') {
      if (Object.keys(combo.parameters).some((name) => isSecretUrlQueryParameterName(name)) || readParametersHaveDestructiveWord(combo.parameters)) {
        errors.push(`${pointerOf('parameters')} must not send a secret-like name or a dangerous word`);
      }
    } else if (combo.trigger.kind !== 'PRESS' && combo.trigger.kind !== 'TYPED') {
      errors.push(`${pointerOf('trigger')} must be a press or an input`);
    } else if (!(SEARCH_CHECK_TEXT_VALUES as readonly string[]).includes(combo.text)) {
      errors.push(`${pointerOf('text')} must be one of the search check text values`);
    }
    return errors;
  });
};

/**
 * RCA-6: READ の確かめの段の定義の一覧と検索の確かめの組の規則（`START`・`NEXT_STAGE`・`RELOGIN_STAGE` で共通）: READ の確かめは定義の一覧を必ず持ち（空でもよい）、
 * 組（省略は 0 件）と合わせて 1 件以上。ほかの種類はどちらも持たない。
 */
const readCheckStageRuleErrors = (
  jobKind: string,
  message: { readonly readChecks?: readonly WorkerStartReadCheck[] | undefined; readonly searchChecks?: readonly WorkerStartSearchCheck[] | undefined },
): readonly string[] => {
  const errors: string[] = [];
  if (jobKind === WORKER_READ_CHECK_JOB_KIND) {
    if (message.readChecks === undefined) {
      errors.push(`/readChecks is required for ${WORKER_READ_CHECK_JOB_KIND}`);
    } else if (message.readChecks.length + (message.searchChecks?.length ?? 0) === 0) {
      errors.push(`/readChecks and /searchChecks must have at least one item for ${WORKER_READ_CHECK_JOB_KIND}`);
    }
  } else {
    if (message.readChecks !== undefined) errors.push(`/readChecks is allowed only for ${WORKER_READ_CHECK_JOB_KIND}`);
    if (message.searchChecks !== undefined) errors.push(`/searchChecks is allowed only for ${WORKER_READ_CHECK_JOB_KIND}`);
  }
  if (message.readChecks !== undefined) errors.push(...readCheckRuleErrors(message.readChecks));
  if (message.searchChecks !== undefined) errors.push(...searchCheckRuleErrors(message.searchChecks));
  return errors;
};

/** 資格情報のフォルダを決める根として受けるか（T26d-2。絶対パスで、パスの最大長以下で、制御文字・対になっていないサロゲートを含まない）。 */
const isCredentialRoot = (value: string): boolean =>
  value.length > 0 && isCleanText(value, MAX_WORKER_MESSAGE_PATH_LENGTH) && isAbsolute(value);

/** URL の Origin（解析できなければ `undefined`）。 */
const originOf = (value: string): string | undefined => {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
};

/**
 * `START` の `authentication` のサービスの Origin の規則の誤り（T34a）: `approvedServiceOrigins` が正規の直列化で `approvedTestOrigins` と
 * 重ならないこと。版 3 の設定では、スクリプトの送信先の Origin が `approvedServiceOrigins` に、ログインに伴う送信の Origin が
 * `approvedTestOrigins` か `approvedServiceOrigins` に、成功のローカル ストレージの鍵の Origin が `approvedTestOrigins` に含まれること。
 * 誤りの文に値を入れない。
 */
const serviceOriginRuleErrors = (
  setup: AuthSetup | null,
  approvedTestOrigins: readonly string[],
  approvedServiceOrigins: readonly string[],
): readonly string[] => {
  const errors: string[] = [];
  approvedServiceOrigins.forEach((origin, index) => {
    if (canonicalHttpOriginOf(origin) !== origin) {
      errors.push(`/authentication/approvedServiceOrigins/${index} must be the canonical serialization of an http(s) origin`);
    } else if (isOriginInAllowedOrigins(approvedTestOrigins, origin)) {
      errors.push(`/authentication/approvedServiceOrigins/${index} must not be in approvedTestOrigins`);
    }
  });
  // NL-2: ログインなし（`setup` が null）は、認証の設定の送信先の規則を当てない（サービスの Origin の形と重なりの規則は、上で当てた）。
  if (setup === null) {
    return errors;
  }
  // PRE42-CC 組 UI-K3（CC-114）: 認証の設定は版 3 だけ（スキーマが確かめる）なので、いつも真だった版の確かめを消した。
  const isIn = (origins: readonly string[], origin: string): boolean => {
    const canonical = canonicalHttpOriginOf(origin);
    return canonical !== undefined && isOriginInAllowedOrigins(origins, canonical);
  };
  if (setup.scriptLogin !== null && !isIn(approvedServiceOrigins, setup.scriptLogin.origin)) {
    errors.push('/authentication/setup/scriptLogin/origin must be in approvedServiceOrigins');
  }
  setup.loginSideRequests.forEach((sideRequest, index) => {
    if (!isIn([...approvedTestOrigins, ...approvedServiceOrigins], sideRequest.origin)) {
      errors.push(`/authentication/setup/loginSideRequests/${index}/origin must be in approvedTestOrigins or approvedServiceOrigins`);
    }
  });
  // T35a（Task 35 の設計書 3.1）: 監査の段の読み取りの手続きの呼び出しの Origin も、承認したテストの Origin かサービスの Origin。
  (setup.auditReadRequests ?? []).forEach((read, index) => {
    if (!isIn([...approvedTestOrigins, ...approvedServiceOrigins], read.origin)) {
      errors.push(`/authentication/setup/auditReadRequests/${index}/origin must be in approvedTestOrigins or approvedServiceOrigins`);
    }
  });
  if (setup.successStorageKey !== null && !isIn(approvedTestOrigins, setup.successStorageKey.origin)) {
    errors.push('/authentication/setup/successStorageKey/origin must be in approvedTestOrigins');
  }
  return errors;
};

/**
 * `START` の `authentication` の、スキーマで書けない規則の誤り（T25d）: SHA-256 の形、`approvedTestOrigins` が HTTP(S) の Origin の正規の
 * 直列化であること、認証の設定のログインの画面と送信先の Origin が `approvedTestOrigins` に含まれること。誤りの文に値を入れない。
 * T34a: サービスの Origin の規則（`serviceOriginRuleErrors`）も確かめる。
 * NL-2: ログインなし（`setup` が null）は、SHA-256 の形・許可 Origin の形・サービスの Origin の規則を同じく当て、ログインの規則は当てない。自動ログインの
 * 指定とログインの直後の登録は持てない。
 */
const authenticationRuleErrors = (authentication: WorkerStartAuthentication): readonly string[] => {
  const errors: string[] = [];
  const { setup, approvedTestOrigins, authenticationSha256 } = authentication;
  if (!WORKER_AUTHENTICATION_SHA256_PATTERN.test(authenticationSha256)) {
    errors.push(`/authentication/authenticationSha256 must match ${WORKER_AUTHENTICATION_SHA256_PATTERN.source}`);
  }
  approvedTestOrigins.forEach((origin, index) => {
    if (canonicalHttpOriginOf(origin) !== origin) {
      errors.push(`/authentication/approvedTestOrigins/${index} must be the canonical serialization of an http(s) origin`);
    }
  });
  if (setup === null) {
    errors.push(...serviceOriginRuleErrors(null, approvedTestOrigins, authentication.approvedServiceOrigins ?? []));
    // NL fix round 1（設計書 6.1 の 2。SREV-NL の M-1）: 多重の守り。ログインなしは、許可 Origin とサービスの Origin がすべて loopback のときだけ（プロファイルの
    // 規則 `PROFILE_NO_LOGIN_REQUIRES_LOOPBACK` と同じ判定 `isLoopbackOrigin`）。
    if (![...approvedTestOrigins, ...(authentication.approvedServiceOrigins ?? [])].every(isLoopbackOrigin)) {
      errors.push('/authentication must have only loopback origins without a login setup');
    }
    if (authentication.automatedLogin !== undefined) {
      errors.push('/authentication/automatedLogin is allowed only with a login setup');
    }
    if (authentication.loginRegistration !== undefined) {
      errors.push('/authentication/loginRegistration is allowed only with a login setup');
    }
    return errors;
  }
  const isApproved = (origin: string | undefined): boolean =>
    origin !== undefined && isOriginInAllowedOrigins(approvedTestOrigins, origin);
  if (!isApproved(originOf(setup.loginStartUrl))) {
    errors.push('/authentication/setup/loginStartUrl must be on an origin in approvedTestOrigins');
  }
  setup.loginPostEndpoints.forEach((endpoint, index) => {
    if (!isApproved(canonicalHttpOriginOf(endpoint.origin))) {
      errors.push(`/authentication/setup/loginPostEndpoints/${index}/origin must be in approvedTestOrigins`);
    }
  });
  errors.push(...serviceOriginRuleErrors(setup, approvedTestOrigins, authentication.approvedServiceOrigins ?? []));
  // T26d-2: 自動ログインの指定は、自動ログインの設定のときだけ、必ず持つ（手動のログインの設定に付けない。自動ログインの設定で欠かさない）。
  const { automatedLogin } = authentication;
  if ((setup.automatedLogin !== null) !== (automatedLogin !== undefined)) {
    errors.push('/authentication/automatedLogin must be present exactly when the setup has the automated login settings');
  }
  if (automatedLogin !== undefined) {
    if (!Number.isSafeInteger(automatedLogin.credentialRevision) || automatedLogin.credentialRevision < MIN_WORKER_CREDENTIAL_REVISION) {
      errors.push('/authentication/automatedLogin/credentialRevision must be a credential revision');
    }
    if (!isCredentialRoot(automatedLogin.credentialRoot)) {
      errors.push('/authentication/automatedLogin/credentialRoot must be a clean absolute path');
    }
  }
  return errors;
};

/**
 * OP-1: `LOGIN_REGISTERED` の、スキーマで書けない規則の誤り: SHA-256 の形と、サービスの Origin が正規の直列化であること（許可 Origin との重なりと、設定の
 * 送信先の Origin がサービスの Origin に含まれることは、ワーカーが `START` の許可 Origin で確かめ直す。`loginRegisteredAuthenticationErrors`）。
 */
const loginRegisteredRuleErrors = (message: WorkerLoginRegisteredMessage): readonly string[] => {
  const errors: string[] = [];
  if (!WORKER_AUTHENTICATION_SHA256_PATTERN.test(message.authenticationSha256)) {
    errors.push(`the digest of the registered authentication must match ${WORKER_AUTHENTICATION_SHA256_PATTERN.source}`);
  }
  message.approvedServiceOrigins.forEach((origin, index) => {
    if (canonicalHttpOriginOf(origin) !== origin) {
      errors.push(`/approvedServiceOrigins/${index} must be the canonical serialization of an http(s) origin`);
    }
  });
  return errors;
};

/**
 * OP-1: ワーカーが、`LOGIN_REGISTERED` の新しい設定を、`START` の許可 Origin と合わせて確かめる（`START` の認証の指定と同じ規則。自動ログインの指定は持たない）。
 * 誤りがなければ空。
 */
export const loginRegisteredAuthenticationErrors = (
  message: WorkerLoginRegisteredMessage,
  approvedTestOrigins: readonly string[],
): readonly string[] =>
  // 自動ログインのセレクタ（切り替えた設定）は、この Run では使わない（ログインは済んでいる）ので、自動ログインの指定の有無の規則からは外して確かめる。
  authenticationRuleErrors({
    setup: { ...message.setup, automatedLogin: null },
    approvedTestOrigins,
    approvedServiceOrigins: message.approvedServiceOrigins,
    authenticationSha256: message.authenticationSha256,
  });

/**
 * `AUTH_STATE` の自動ログインの結果の、スキーマで書けない規則の誤り（T26d-2）: 結果を持てる状態、`AUTOMATED_LOGIN_FAILED` は成功以外の結果を
 * 必ず持つ、ほかの状態は成功の結果だけ、成功は送信 `YES` だけ、`Retry-After` の期限は 429 のときだけ（14 桁）、理由のコードはフォームの
 * 確かめのときだけ。
 */
const automatedLoginReportErrors = (state: WorkerAuthState, report: WorkerAutomatedLoginReport | undefined): readonly string[] => {
  if (report === undefined) {
    return state === WORKER_AUTOMATED_LOGIN_FAILED_STATE ? [`/automatedLogin is required for ${WORKER_AUTOMATED_LOGIN_FAILED_STATE}`] : [];
  }
  const errors: string[] = [];
  const succeeded = report.result === AUTOMATED_LOGIN_SUCCEEDED;
  if (!AUTH_STATES_WITH_AUTOMATED_LOGIN.has(state) || (state === WORKER_AUTOMATED_LOGIN_FAILED_STATE) === succeeded) {
    errors.push(`/automatedLogin/result ${report.result} does not match the state ${state}`);
  }
  if (succeeded && report.submitted !== AUTOMATED_LOGIN_SUBMISSION_SENT) {
    errors.push(`/automatedLogin/submitted must be ${AUTOMATED_LOGIN_SUBMISSION_SENT} for ${AUTOMATED_LOGIN_SUCCEEDED}`);
  }
  if ((report.result === AUTOMATED_LOGIN_RATE_LIMITED_RESULT) !== (report.retryAfterUntil !== null)) {
    errors.push(`/automatedLogin/retryAfterUntil must be a time only for ${AUTOMATED_LOGIN_RATE_LIMITED_RESULT}`);
  }
  if (report.retryAfterUntil !== null && !isCompactUtcTimestamp(report.retryAfterUntil)) {
    errors.push('/automatedLogin/retryAfterUntil must be a compact UTC timestamp');
  }
  if ((report.result === WORKER_LOGIN_FORM_INVALID_RESULT) !== (report.formInvalidReason !== null)) {
    errors.push(`/automatedLogin/formInvalidReason must be a reason code only for ${WORKER_LOGIN_FORM_INVALID_RESULT}`);
  }
  // DEF-099 fix round 1: 応答の印は、送った回だけ。成功は応答のあった回だけ。
  if (report.responseAfterSubmission !== undefined && report.submitted !== AUTOMATED_LOGIN_SUBMISSION_SENT) {
    errors.push(`/automatedLogin/responseAfterSubmission is only for a submission ${AUTOMATED_LOGIN_SUBMISSION_SENT}`);
  }
  if (succeeded && report.responseAfterSubmission === false) {
    errors.push(`/automatedLogin/responseAfterSubmission must not be false for ${AUTOMATED_LOGIN_SUCCEEDED}`);
  }
  return errors;
};

/** 子 → 親のメッセージの、スキーマで書けない規則の誤り（形は確かめ済み）。 */
const workerRuleErrors = (message: WorkerToParentMessage): readonly string[] => {
  switch (message.type) {
    case 'RUN_STARTED': {
      const errors: string[] = [];
      if (!isRunId(message.runId)) {
        errors.push('/runId must be a run id');
      }
      if (!isRunDirectoryPath(message.runDirectory)) {
        errors.push('/runDirectory must be a portable relative path in the output directory');
      }
      const { kind, completedPages } = message.resumeDecision;
      if ((kind === RESUME_DECISION_WITH_COMPLETED_PAGES) !== (completedPages !== null)) {
        errors.push(`/resumeDecision/completedPages must be a count only for ${RESUME_DECISION_WITH_COMPLETED_PAGES}`);
      }
      return errors;
    }
    case 'NOTICE':
      return message.notice.kind === 'SITE_UNAVAILABLE_RECHECK' && !isCleanCharacters(message.notice.url)
        ? ['/notice/url must not contain control characters or lone surrogates']
        : [];
    case 'AUTH_STATE': {
      const { state, sessionLostUrl } = message;
      if ((state === WORKER_SESSION_LOST_STATE) !== (sessionLostUrl !== null)) {
        return [`/sessionLostUrl must be a URL only for ${WORKER_SESSION_LOST_STATE}`];
      }
      if (sessionLostUrl !== null && !isCleanCharacters(sessionLostUrl)) {
        return ['/sessionLostUrl must not contain control characters or lone surrogates'];
      }
      // DEF-138: セッションの切れの証拠は、`SESSION_LOST` だけが持てる。
      if (message.sessionLoss !== undefined) {
        if (state !== WORKER_SESSION_LOST_STATE) {
          return [`/sessionLoss is only for ${WORKER_SESSION_LOST_STATE}`];
        }
        const errors = sessionLossErrors(message.sessionLoss, '/sessionLoss');
        if (errors.length > 0) {
          return errors;
        }
      }
      // T34c: スクリプトで送るログインの段の数は、ログインの段の結果だけが持てる。T36c: 自動ログインの段の結果も持てる（`mayCarryLoginStageCounts`）。
      if (message.scriptLogin !== undefined && !mayCarryLoginStageCounts(state, message.automatedLogin)) {
        return ['/scriptLogin is only for the result of the login stage'];
      }
      // T34e: 止めた要求の一覧も、ログインの段の結果だけが持てる（T36c: 自動ログインの段の結果を含む）。
      if (message.blockedRequests !== undefined) {
        if (!mayCarryLoginStageCounts(state, message.automatedLogin)) {
          return ['/blockedRequests is only for the result of the login stage'];
        }
        const errors = blockedRequestsErrors(message.blockedRequests);
        if (errors.length > 0) {
          return errors;
        }
        // ML-a-fix: 「token の送信より前」の印は、通した一覧の行だけが持つ。
        if (message.blockedRequests.requests.some(({ beforeToken }) => beforeToken !== undefined)) {
          return ['/blockedRequests/requests must not carry beforeToken'];
        }
      }
      // ML-a: 手動のログインの段で通した要求の一覧も、ログインの段の結果だけが持てる（止めた一覧と同じ規則）。
      if (message.passedRequests !== undefined) {
        if (!mayCarryLoginStageCounts(state, message.automatedLogin)) {
          return ['/passedRequests is only for the result of the login stage'];
        }
        const errors = blockedRequestsErrors(message.passedRequests, '/passedRequests');
        if (errors.length > 0) {
          return errors;
        }
        // DEF-194: 自動ログインの段の結果の通した一覧は、自動ログインの段の口が通した行（`AUTOMATED_LOGIN_PASSED`）だけを持つ（token の送信より前の印も持たない）。
        if (message.automatedLogin !== undefined
          && message.passedRequests.requests.some(({ reason, beforeToken }) => reason !== 'AUTOMATED_LOGIN_PASSED' || beforeToken !== undefined)) {
          return ['/passedRequests/requests of an automated login stage must be the rows passed as the site sends'];
        }
      }
      // T43d: ログインの段で観察したことも、ログインの段の結果だけが持てる。
      if (message.loginObservation !== undefined) {
        if (!mayCarryLoginStageCounts(state, message.automatedLogin)) {
          return ['/loginObservation is only for the result of the login stage'];
        }
        const errors = loginObservationErrors(message.loginObservation);
        if (errors.length > 0) {
          return errors;
        }
        // FM2e: ログインの欄の案は、手動のログインの成功だけが持てる（自動ログインの段は検出しない）。
        if (message.loginObservation.loginFields !== undefined && (state !== 'AUTHENTICATED' || message.automatedLogin !== undefined)) {
          return ['/loginObservation/loginFields is only for the success of the manual login stage'];
        }
      }
      // OP-1: ログインの終わりを判定できるかの印は、ログインを待っている知らせだけ。受け取りのメタデータは、手動のログインの成功だけ（送り先は受け取ったときだけ）。
      if (message.loginEndDetection !== undefined && state !== WORKER_AWAITING_LOGIN_STATE) {
        return [`/loginEndDetection is only for ${WORKER_AWAITING_LOGIN_STATE}`];
      }
      if (message.credentialCapture !== undefined) {
        const { captured, carriedBy } = message.credentialCapture;
        if (state !== 'AUTHENTICATED' || message.automatedLogin !== undefined) {
          return ['/credentialCapture is only for the success of the manual login stage'];
        }
        if (captured !== (carriedBy !== null)) {
          return ['/credentialCapture/carriedBy must be present exactly when captured'];
        }
        const { origin: carriedOrigin, path: carriedPath } = carriedBy ?? { origin: '', path: '' };
        if (carriedBy !== null && (canonicalHttpOriginOf(carriedOrigin) !== carriedOrigin || !isBlockedRequestPath(carriedPath))) {
          return ['/credentialCapture/carriedBy must be a canonical origin and a path'];
        }
      }
      const successPathPrefix = message.loginObservation?.successPathPrefix;
      if (successPathPrefix !== undefined) {
        if (state !== 'AUTHENTICATED' || message.automatedLogin !== undefined) {
          return ['/loginObservation/successPathPrefix is only for the success of the manual login stage'];
        }
        if (!isSuccessPathPrefix(successPathPrefix)) {
          return ['/loginObservation/successPathPrefix must be path segments that are not value-like'];
        }
      }
      // DEF-139: 状態の名前の記録も、ログインの段の結果だけが持てる。
      if (message.loginStateNames !== undefined) {
        if (!mayCarryLoginStageCounts(state, message.automatedLogin)) {
          return ['/loginStateNames is only for the result of the login stage'];
        }
        const errors = loginStateNamesErrors(message.loginStateNames);
        if (errors.length > 0) {
          return errors;
        }
      }
      return automatedLoginReportErrors(state, message.automatedLogin);
    }
    case 'FINISHED': {
      const { kind, runId, runDirectory, runStatus } = message.outcome;
      const errors: string[] = [];
      if (runId === null ? !OUTCOME_KINDS_WITH_OPTIONAL_RUN_ID.has(kind) : !isRunId(runId)) {
        errors.push(`/outcome/runId must be a run id for the outcome kind ${kind}`);
      }
      if (OUTCOME_KINDS_WITHOUT_RUN_DIRECTORY.has(kind) ? runDirectory !== null : !isRunDirectoryPath(runDirectory)) {
        errors.push(`/outcome/runDirectory does not match the outcome kind ${kind}`);
      }
      if (OUTCOME_KINDS_WITH_RUN_STATUS.has(kind) === (runStatus === null)) {
        errors.push(`/outcome/runStatus does not match the outcome kind ${kind}`);
      }
      // T27d: 発見の件数の要約は、Run を実行した結果だけ。
      if (message.discovery !== undefined && kind !== OUTCOME_KIND_WITH_DISCOVERY_SUMMARY) {
        errors.push(`/discovery is allowed only for the outcome kind ${OUTCOME_KIND_WITH_DISCOVERY_SUMMARY}`);
      }
      // T27e: READ の確かめの件数の要約も、Run を実行した結果だけ。発見の件数の要約と同時には持たない。確かめた数は定義の数以下。
      if (message.readCheck !== undefined) {
        if (kind !== OUTCOME_KIND_WITH_DISCOVERY_SUMMARY || message.discovery !== undefined) {
          errors.push(`/readCheck is allowed only for the outcome kind ${OUTCOME_KIND_WITH_DISCOVERY_SUMMARY} without /discovery`);
        }
        if (message.readCheck.executed > message.readCheck.checks) {
          errors.push('/readCheck/executed must not be more than /readCheck/checks');
        }
        // RCA-5: 誤りの組の数は、組の数を超えない。
        if (message.readCheck.searchCheckErrors > message.readCheck.searchChecks) {
          errors.push('/readCheck/searchCheckErrors must not be more than /readCheck/searchChecks');
        }
      }
      // T43c: 入口の確かめの件数の要約も、Run を実行した結果だけ。ほかの要約と同時には持たない。案のセレクタの数は欄の数まで。
      if (message.entryCheck !== undefined) {
        if (kind !== OUTCOME_KIND_WITH_DISCOVERY_SUMMARY || message.discovery !== undefined || message.readCheck !== undefined) {
          errors.push(`/entryCheck is allowed only for the outcome kind ${OUTCOME_KIND_WITH_DISCOVERY_SUMMARY} without another summary`);
        }
        if (message.entryCheck.proposedSelectors > ENTRY_CHECK_FIELDS.length) {
          errors.push('/entryCheck/proposedSelectors must not be more than the number of the fields');
        }
      }
      // FM2d: まとめて実行の段の未完了の理由のコードも、Run を実行した結果だけ（重なりはスキーマが拒む）。
      if (message.incompleteReasonCodes !== undefined && kind !== OUTCOME_KIND_WITH_DISCOVERY_SUMMARY) {
        errors.push(`/incompleteReasonCodes is allowed only for the outcome kind ${OUTCOME_KIND_WITH_DISCOVERY_SUMMARY}`);
      }
      // SWAP-2 B2: 引き継ぎの印は、Run を実行した結果で、画面の区切りで止めた理由があるときだけ。
      if (message.handedOver !== undefined
        && (kind !== OUTCOME_KIND_WITH_DISCOVERY_SUMMARY || message.incompleteReasonCodes?.includes(HANDED_OVER_REASON_CODE) !== true)) {
        errors.push(`/handedOver is allowed only for the outcome kind ${OUTCOME_KIND_WITH_DISCOVERY_SUMMARY} with the reason ${HANDED_OVER_REASON_CODE}`);
      }
      return errors;
    }
    case 'FAILED':
      return isCleanCharacters(message.detail)
        ? []
        : ['/detail must not contain control characters, line breaks or lone surrogates'];
    case 'WRITE_SUBMISSION':
      // T30e: `NOT_SENT` だけが止めた理由を持つ。
      return (message.submission === 'NOT_SENT') === (message.blockReason !== null)
        ? []
        : ['/blockReason must be a reason exactly when the submission is NOT_SENT'];
    case 'CREDENTIAL_SAVED':
      // OP-1: 書いたときだけ、資格情報の改訂の番号を持つ。
      // OP-L（L2）: 書けなかったときだけ、閉じた一覧の理由のコードを持つ（一覧の値はスキーマで確かめる）。
      return message.saved === (message.credentialRevision !== null)
        && (message.credentialRevision === null || (Number.isSafeInteger(message.credentialRevision) && message.credentialRevision >= MIN_WORKER_CREDENTIAL_REVISION))
        && message.saved === (message.failureCode === null)
        ? []
        : ['/credentialRevision and /failureCode must be a credential revision exactly when saved, and a failure code exactly when not saved'];
    case 'READY':
    case 'PROGRESS':
    case 'HEARTBEAT':
    case 'RUN_FINALIZING':
    case 'WRITE_RECHECK_REQUEST':
    case 'LANE_CHECKED':
      return [];
  }
};

/**
 * 親 → 子のメッセージ（`START`、`STOP`）を検証する（ワーカーが使う）。子 → 親の種類、形の違う値、受けないターゲット JSON のパス、
 * 写せない値は拒否する。受けるときは、深く凍結した写しを返す。例外を投げない。
 */
export const validateParentToWorkerMessage = (value: unknown): WorkerMessageValidation<ParentToWorkerMessage> => {
  const shape = shapeOf(value);
  if ('errors' in shape) {
    return rejected(shape.errors);
  }
  if (!PARENT_TYPES.has(String(shape.copy.type))) {
    return rejected([`/type ${String(shape.copy.type)} is not a message from the parent`]);
  }
  const message = shape.copy as unknown as ParentToWorkerMessage;
  const errors = parentRuleErrors(message);
  return errors.length > 0 ? rejected(errors) : accepted(message);
};

/**
 * 子 → 親のメッセージを検証する（画面のサーバのジョブの管理と、送る前のワーカーが使う）。親 → 子の種類、形の違う値、受けない Run の
 * ディレクトリ、項目どうしの組み合わせの誤り、写せない値は拒否する。受けるときは、深く凍結した写しを返す。例外を投げない。
 */
export const validateWorkerToParentMessage = (value: unknown): WorkerMessageValidation<WorkerToParentMessage> => {
  const shape = shapeOf(value);
  if ('errors' in shape) {
    return rejected(shape.errors);
  }
  if (!WORKER_TYPES.has(String(shape.copy.type))) {
    return rejected([`/type ${String(shape.copy.type)} is not a message from the worker`]);
  }
  const message = shape.copy as unknown as WorkerToParentMessage;
  const errors = workerRuleErrors(message);
  return errors.length > 0 ? rejected(errors) : accepted(message);
};

/**
 * `FAILED` の詳細を作る: 制御文字と行・段落の区切りを空白にし、対になっていないサロゲートを U+FFFD にする。結果は、`FAILED` の詳細の規則を満たす。
 * LZ-2: 長さの上限（前は `MAX_WORKER_FAILURE_DETAIL_LENGTH` 1,024）は置かない。切り詰めない。
 */
export const toWorkerFailureDetail = (text: string): string =>
  replaceLoneSurrogates(replaceControlOrLineSeparators(text, FORBIDDEN_TEXT_REPLACEMENT));
