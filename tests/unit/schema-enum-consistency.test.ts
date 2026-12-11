// スキーマ（`schemas/*.schema.json`）の enum と、`src/core/` の `as const` の凍結した配列が一致することを、
// 1か所でまとめて確かめる（F12）。値の一覧の owner は core の配列で、TypeScript の型はその配列から導く。
// スキーマの enum を増やしたら、下の対応表に、その JSON Pointer と core の配列の名前を加える。
// 対応表にない enum がスキーマにあれば、このテストが失敗する。
// 速さの要件（設計書 UI追補 第6章 6.2 と同じ考え方）: スキーマのファイルの一覧の取得と読み込みは `beforeAll` で1回だけ行い、
// 各検査で共有する。ファイル全体を1秒以内に終える。
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as actionContracts from '../../src/control/actions/action-contracts.js';
import { SAFE_RECORD_ID_PATTERN } from '../../src/core/record-id-path-pattern.js';
import * as scenarioContracts from '../../src/control/approval/scenario-contracts.js';
import * as authSetupContracts from '../../src/control/auth/auth-setup-contracts.js';
import * as automatedLoginResults from '../../src/control/auth/automated-login-results.js';
import * as controlContracts from '../../src/control/contracts.js';
import * as credentialStore from '../../src/control/credentials/credential-store.js';
import * as dataRuleContracts from '../../src/control/data-rules/rule-contracts.js';
import * as entryCheck from '../../src/control/entry-check.js';
import * as workerProtocol from '../../src/control/worker-protocol.js';
import * as contracts from '../../src/core/contracts.js';
import * as evidenceTypes from '../../src/core/evidence-types.js';
import * as safetyRecordDispositions from '../../src/core/safety-violation-dispositions.js';
import { createEvidenceId } from '../../src/core/ids.js';
import * as apiRequestShape from '../../src/core/api-request-shape.js';
import { AUDIT_SEND_POLICIES } from '../../src/core/audit-send-policy.js';
import { AUDIT_PAGE_SCOPE_KINDS } from '../../src/core/audit-page-scope.js';
import { CRAWL_SAMPLING_MODES } from '../../src/core/crawl-sampling.js';
import { JSON_SCALAR_VALUE_TYPES } from '../../src/core/json-value.js';
import * as apiShapeClassification from '../../src/discovery/api-shape-classification.js';
import * as discoveryCandidateContracts from '../../src/discovery/candidate-contracts.js';
import * as submissionProbeContracts from '../../src/discovery/submission-probe-contracts.js';
import * as discoveryClassificationWords from '../../src/discovery/classification-words.js';
import * as loginObservation from '../../src/discovery/login-observation.js';
import * as discoveryResult from '../../src/discovery/discovery-result.js';
import * as coverageQueue from '../../src/discovery/coverage-queue.js';
import * as searchReadContracts from '../../src/discovery/search-read-contracts.js';
import * as searchCheckTextValues from '../../src/discovery/search-check-text-values.js';
import * as readCheckContracts from '../../src/discovery/read-check-contracts.js';
import * as readCheckEvaluation from '../../src/discovery/read-check-evaluation.js';
import { SUBMISSION_STAGE_BLOCK_REASONS } from '../../src/safety/request-policy.js';
import { WRITE_STAGE_PAYLOAD_BLOCK_REASONS } from '../../src/safety/api-write-payload-policy.js';
import { WRITE_STAGE_REQUEST_DESTINATIONS, WRITE_STAGE_REQUEST_TIMINGS } from '../../src/safety/write-stage-unexpected-requests.js';

type SchemaName =
  | 'action-evidence'
  | 'action-run'
  | 'approval-summary'
  | 'audit'
  | 'checkpoint'
  | 'checkpoint-page'
  | 'discovery'
  | 'discovery-checkpoint'
  | 'entry-check'
  | 'finding'
  | 'page'
  | 'read-evidence'
  | 'report-summary'
  | 'run';

interface EnumMapping {
  readonly schema: SchemaName;
  /** enum の配列そのものを指す JSON Pointer（RFC 6901）。 */
  readonly pointer: string;
  /** `src/core/contracts.ts` か `src/core/evidence-types.ts` が公開する、値の一覧の配列の名前。 */
  readonly coreArray: string;
  /** スキーマの enum が、配列の値の後に `null` を加えたものか。 */
  readonly nullable: boolean;
}

const mapping = (schema: SchemaName, pointer: string, coreArray: string, nullable = false): EnumMapping =>
  Object.freeze({ schema, pointer, coreArray, nullable });

const NULLABLE = true;

/** スキーマの enum と、core の配列の対応表。 */
const ENUM_MAPPINGS: readonly EnumMapping[] = Object.freeze([
  // finding.schema.json
  mapping('finding', '/properties/category/enum', 'FINDING_CATEGORIES'),
  mapping('finding', '/properties/severity/enum', 'SEVERITIES'),
  mapping('finding', '/properties/viewport/enum', 'VIEWPORT_PROFILES', NULLABLE),
  // AUD-9a: 読める Finding の版（1.1 で groupingKeys を足した）。
  mapping('finding', '/properties/schemaVersion/enum', 'FINDING_SCHEMA_VERSIONS'),
  // run.schema.json
  mapping('run', '/properties/runStatus/enum', 'RUN_STATUSES'),
  mapping('run', '/$defs/incompleteReason/properties/code/enum', 'INCOMPLETE_REASON_CODES'),
  // R15a（Task 14〜17 の設計書 5.6.4、5.6.5）: 再試行の記録の、最初の試行のナビゲーションの結果の種類。
  mapping('run', '/properties/retries/items/properties/navigationOutcome/enum', 'NAVIGATION_OUTCOME_KINDS'),
  // R4b2（中断した Run の再開の設計書 4.8）: run.json の実行の記録の終わり方（実行を終えた記録だけなので、null なし）。
  mapping('run', '/properties/executions/items/properties/endReason/enum', 'RUN_EXECUTION_END_REASONS'),
  // DEF-138: セッションの切れの証拠（`authentication.sessionLoss`。発見・READ の確かめの成果物と IPC も同じ定義を参照する）。
  mapping('run', '/$defs/sessionLossOriginKind/enum', 'SESSION_LOSS_ORIGIN_KINDS'),
  mapping('run', '/$defs/sessionLoss/properties/landedBy/enum', 'SESSION_LOSS_LANDED_BY'),
  mapping('run', '/$defs/sessionLoss/properties/blockedRequests/items/properties/reason/enum', 'SESSION_LOSS_BLOCKED_REQUEST_REASONS'),
  mapping('run', '/$defs/sessionLoss/properties/storageKeyChange/anyOf/0/items/properties/storage/enum', 'SESSION_LOSS_STORAGE_KINDS'),
  mapping('run', '/$defs/sessionLoss/properties/storageKeyChange/anyOf/0/items/properties/change/enum', 'SESSION_LOSS_KEY_CHANGES'),
  // AS-b: 監査の段の送信の扱い（実効の設定の `audit.sendPolicy`。任意の項目）。
  mapping('run', '/properties/effectiveConfig/properties/audit/properties/sendPolicy/enum', 'AUDIT_SEND_POLICIES'),
  // DEF-144: 発見と READ の確かめのジョブの違反の中身の段（`discovery.json`・`read-evidence.json`・IPC も同じ定義を参照する）。
  mapping('run', '/$defs/jobSafetyViolation/properties/stage/enum', 'JOB_SAFETY_VIOLATION_STAGES'),
  // WSO: 点検の範囲（「チェックした画面だけ」。保存は run.json の定義を参照する）。
  mapping('run', '/properties/pageScope/properties/kind/enum', 'AUDIT_PAGE_SCOPE_KINDS'),
  // S1a: 似た画面の読み方（実効の設定の `crawl.sampling.mode`。任意の項目）。
  mapping('run', '/properties/effectiveConfig/properties/crawl/properties/sampling/properties/mode/enum', 'CRAWL_SAMPLING_MODES'),
  // DEF-417・Q12（B-08）: 後片付けの不調のコード（page の記録と、run.json の安全の要約のコードごとの数）。
  mapping('page', '/$defs/ownerCleanupAnomalies/properties/events/items/properties/code/enum', 'INTERNAL_TROUBLE_CODES'),
  mapping('run', '/properties/safety/properties/ownerCleanupAnomaliesByCode/propertyNames/enum', 'INTERNAL_TROUBLE_CODES'),
  // checkpoint.schema.json（R2。中断した Run の再開の設計書 4.1、4.2）: 保存の状態、実行の終わり方（実行の途中は null）、
  // 巡回の記録の状態。checkpoint-page.schema.json は、page.schema.json の定義を参照するだけで、enum を持たない。
  mapping('checkpoint', '/properties/state/enum', 'RUN_CHECKPOINT_STATES'),
  mapping('checkpoint', '/$defs/execution/properties/endReason/enum', 'RUN_EXECUTION_END_REASONS', NULLABLE),
  mapping('checkpoint', '/$defs/frontierEntry/properties/state/enum', 'CRAWL_URL_STATES'),
  // DUP: 同じ作りの表に入れた、点検を終えたページの深さと、軽い点検・点検を省いたページの記録の深さ。
  mapping('checkpoint', '/$defs/frontier/properties/pageReferences/items/properties/depth/enum', 'PAGE_REFERENCE_DEPTHS'),
  // Q41（設計書 4.3.3）: 読める版の一覧（1.0 は巡回の記録を丸ごと持ち、2.0 は journal に置ける）。
  mapping('checkpoint', '/properties/schemaVersion/enum', 'RUN_CHECKPOINT_READABLE_SCHEMA_VERSIONS'),
  mapping('page', '/properties/sameness/properties/depth/enum', 'PAGE_SAMENESS_DEPTHS'),
  // page.schema.json: ページとビューポート
  // BN-a（設計書 `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.1 の 5）: 読める page.json の版と、止めた事象の時点。
  mapping('page', '/properties/schemaVersion/enum', 'PAGE_READABLE_SCHEMA_VERSIONS'),
  mapping('page', '/$defs/blockedEventPhase/enum', 'BLOCKED_EVENT_PHASES'),
  mapping('page', '/properties/status/enum', 'PAGE_AUDIT_STATUSES'),
  mapping('page', '/$defs/viewportAuditResult/properties/status/enum', 'PAGE_AUDIT_STATUSES'),
  // P14a（Task 14〜17 の設計書 4.3.0）: ナビゲーションの結果の種類。スキップしたビューポートでは null。
  mapping('page', '/$defs/viewportAuditResult/properties/navigationOutcome/enum', 'NAVIGATION_OUTCOME_KINDS', NULLABLE),
  // page.schema.json: Evidence の記録
  mapping('page', '/$defs/evidence/properties/type/enum', 'EVIDENCE_TYPES'),
  mapping('page', '/$defs/evidence/properties/viewport/enum', 'VIEWPORT_PROFILES', NULLABLE),
  // page.schema.json: Console
  mapping('page', '/$defs/consoleEvidence/properties/consoleMessages/items/properties/type/enum', 'CONSOLE_MESSAGE_TYPES'),
  // page.schema.json: Link
  mapping('page', '/$defs/urlRejectionReason/enum', 'URL_REJECTION_REASONS'),
  // R12-U6: 要素のページの中の置き場所（リンク・重複する id・見出しの順の要素）。
  mapping('page', '/$defs/pagePlace/enum', 'PAGE_PLACES'),
  // page.schema.json: DOM
  mapping('page', '/$defs/domEvidence/properties/visibleText/properties/source/enum', 'VISIBLE_TEXT_SOURCES'),
  mapping(
    'page',
    '/$defs/domEvidence/properties/visibleText/properties/regions/items/properties/kind/enum',
    'SEMANTIC_REGION_KINDS',
  ),
  mapping(
    'page',
    '/$defs/domEvidence/properties/forms/items/properties/submitControls/items/properties/type/enum',
    'SUBMIT_CONTROL_TYPES',
  ),
  // page.schema.json: Layout
  mapping('page', '/$defs/layoutElement/properties/kind/enum', 'LAYOUT_ELEMENT_KINDS'),
  mapping('page', '/$defs/layoutEvidence/properties/boxesOutsideViewport/items/properties/kind/enum', 'LAYOUT_ELEMENT_KINDS'),
  mapping(
    'page',
    '/$defs/layoutEvidence/properties/boxesOutsideViewport/items/properties/horizontalClipAncestor/enum',
    'HORIZONTAL_CLIP_ANCESTOR_KINDS',
  ),
  mapping(
    'page',
    '/$defs/layoutEvidence/properties/document/properties/viewportHorizontalClip/enum',
    'HORIZONTAL_CLIP_ANCESTOR_KINDS',
  ),
  mapping(
    'page',
    '/$defs/layoutEvidence/properties/fixedHeadingOverlaps/items/properties/overlayPosition/enum',
    'FIXED_ELEMENT_POSITIONS',
  ),
  mapping('page', '/$defs/layoutEvidence/properties/fixedElements/items/properties/kind/enum', 'LAYOUT_ELEMENT_KINDS'),
  mapping(
    'page',
    '/$defs/layoutEvidence/properties/fixedElements/items/properties/position/enum',
    'FIXED_ELEMENT_POSITIONS',
  ),
  // AUD-4a: 意図した省略の形の区分。
  mapping(
    'page',
    '/$defs/layoutEvidence/properties/clippedText/items/properties/intendedClipping/anyOf/1/enum',
    'INTENDED_CLIPPING_KINDS',
  ),
  // AUD-4b: AX を読めなかった理由。AUD-4d: フォーカスの確かめの状態。
  mapping('page', '/$defs/accessibilityRule/properties/nodes/items/properties/nameContext/oneOf/1/properties/reason/enum', 'ACCESSIBILITY_AX_UNREADABLE_REASONS'),
  mapping('page', '/$defs/focusCheckEvidence/properties/status/enum', 'FOCUS_CHECK_STATUSES'),
  // EV-1: フォーカスの確かめの操作の方法。
  mapping('page', '/$defs/focusCheckEvidence/properties/items/items/properties/operation/enum', 'FOCUS_CHECK_OPERATIONS'),
  // AUD-3: フォーカスの確かめの項目の種別。
  mapping('page', '/$defs/focusCheckEvidence/properties/items/items/properties/kind/enum', 'FOCUS_CHECK_ITEM_KINDS'),
  // AUDR2: 通常の Tab の確かめの結果。
  mapping('page', '/$defs/focusCheckEvidence/properties/sequentialTabOutcome/enum', 'FOCUS_SEQUENTIAL_TAB_OUTCOMES'),
  // DEF-403: フォーカスの確かめを 1 件目に任せた印。
  mapping('page', '/$defs/focusCheckEvidence/properties/tabCheck/enum', 'FOCUS_TAB_CHECKS'),
  // EV-2: 対象まで動かして撮った画像の測り直しの記録（使う所・位置・画像に入ったか）。
  mapping('page', '/$defs/revealCapture/properties/targets/items/properties/purpose/enum', 'REVEAL_PURPOSES'),
  mapping('page', '/$defs/revealCapture/properties/targets/items/properties/position/enum', 'REVEAL_POSITIONS'),
  mapping('page', '/$defs/revealCapture/properties/targets/items/properties/inclusion/enum', 'TARGET_IMAGE_INCLUSIONS'),
  // EV-4: 横にスクロールする領域のキーボードの実操作の結果。
  mapping('page', '/$defs/focusCheckEvidence/properties/scrollableRegions/items/properties/outcome/enum', 'SCROLLABLE_REGION_KEYBOARD_OUTCOMES'),
  // DEF-310（FRET）: 窓を開くボタンの確かめの状態・項目の結果・閉じ方・閉じた後のフォーカス。
  mapping('page', '/$defs/focusCheckEvidence/properties/dialogFocus/properties/status/enum', 'DIALOG_FOCUS_STATUSES'),
  mapping('page', '/$defs/focusCheckEvidence/properties/dialogFocus/properties/items/items/properties/outcome/enum', 'DIALOG_FOCUS_ITEM_OUTCOMES'),
  mapping('page', '/$defs/focusCheckEvidence/properties/dialogFocus/properties/items/items/properties/closedBy/enum', 'DIALOG_FOCUS_CLOSINGS', NULLABLE),
  mapping('page', '/$defs/focusCheckEvidence/properties/dialogFocus/properties/items/items/properties/focusAfterClose/enum', 'DIALOG_FOCUS_RETURNS', NULLABLE),
  // DEF-310（RVP-5）: `aria-labelledby` の参照先の見え方。
  mapping('page', '/$defs/accessibilityRule/properties/nodes/items/properties/labelledBy/properties/visibility/enum', 'ACCESSIBILITY_LABELLED_BY_VISIBILITIES'),
  // AUD-7: 誤りの応答の本文の要旨（形・値の型・要旨なしの理由）と、画面の誤りの表示の手がかりの所。
  mapping('page', '/$defs/responseErrorContext/properties/bodySummary/oneOf/0/properties/format/enum', 'RESPONSE_BODY_SUMMARY_FORMATS'),
  mapping('page', '/$defs/responseErrorContext/properties/bodySummary/oneOf/0/properties/fields/items/properties/valueType/enum', 'RESPONSE_SUMMARY_VALUE_TYPES'),
  mapping('page', '/$defs/responseErrorContext/properties/bodySummary/oneOf/1/properties/reason/enum', 'RESPONSE_BODY_SUMMARY_NONE_REASONS'),
  mapping('page', '/$defs/errorDisplay/oneOf/0/properties/matches/items/properties/source/enum', 'ERROR_DISPLAY_SOURCES'),
  // COV-4 の区切り 3: 操作で開いた状態の監査の結果。
  mapping('page', '/$defs/interactionEvidence/properties/openedState/properties/status/enum', 'OPENED_STATE_STATUSES'),
  // DEF-375: 押下で変わった部分を読めなかったときの、残した対象。
  mapping('page', '/$defs/interactionEvidence/properties/openedState/properties/changedParts/enum', 'OPENED_STATE_CHANGED_PARTS'),
  // AUD-3d の続き: axe の要素の矩形を読めなかった理由。
  mapping('page', '/$defs/accessibilityRule/properties/nodes/items/properties/region/oneOf/1/properties/reason/enum', 'ACCESSIBILITY_TARGET_REGION_REASONS'),
  // AUD-3b: 固定要素の重なりの hit-test の事実。
  mapping('page', '/$defs/overlapHitLayer/properties/relation/enum', 'OVERLAP_HIT_RELATIONS'),
  mapping('page', '/$defs/overlapHitTest/properties/target/enum', 'OVERLAP_HIT_TARGETS'),
  mapping('page', '/$defs/overlapHitTest/properties/points/items/properties/topRelation/enum', 'OVERLAP_HIT_RELATIONS', NULLABLE),
  mapping('page', '/$defs/layoutCollectionResult/oneOf/1/properties/reason/enum', 'LAYOUT_INCOMPLETE_REASONS'),
  mapping('page', '/$defs/stressLayoutEvidence/oneOf/1/properties/reason/enum', 'LAYOUT_INCOMPLETE_REASONS'),
  mapping('page', '/$defs/stressLayoutEvidence/oneOf/2/properties/stage/enum', 'STRESS_LAYOUT_FAILURE_STAGES'),
  mapping('page', '/$defs/stressLayoutEvidence/oneOf/2/properties/reason/enum', 'STRESS_LAYOUT_FAILURE_REASONS'),
  // DEF-210（通知の枠の設計書 3.6）: 通知の枠の事実。
  // AUD-2a: 集めた段（`PAGE_AUDIT_STAGES`）と、安定の判定の記録の状態・見張りが終えた理由。
  mapping('page', '/$defs/evidenceCapture/properties/phase/enum', 'PAGE_AUDIT_STAGES'),
  mapping('page', '/$defs/viewportAuditResult/properties/settling/properties/status/enum', 'VIEWPORT_SETTLING_STATUSES'),
  mapping('page', '/$defs/viewportAuditResult/properties/settling/properties/watchEnd/enum', 'VIEWPORT_SETTLING_WATCH_ENDS', true),
  // AUD-2d: 確かめ直しの状態・理由・印。
  mapping('page', '/$defs/viewportAuditResult/properties/recheck/properties/status/enum', 'VIEWPORT_RECHECK_STATUSES'),
  mapping('page', '/$defs/viewportAuditResult/properties/recheck/properties/reason/enum', 'RECHECK_SKIP_REASONS', true),
  mapping('page', '/$defs/viewportAuditResult/properties/recheck/properties/findings/items/properties/state/enum', 'RECHECK_STATES'),
  mapping('page', '/$defs/viewportAuditResult/properties/recheck/properties/headings/items/properties/state/enum', 'RECHECK_STATES'),
  // AUD-2b: 読み込みの段。
  mapping('page', '/$defs/viewportAuditResult/properties/settling/properties/loadPhases/items/properties/phase/enum', 'PAGE_LOAD_PHASES'),
  mapping('page', '/$defs/notificationOverlayEvidence/properties/readStatus/enum', 'NOTIFICATION_OVERLAY_READ_STATUSES'),
  mapping('page', '/$defs/notificationOverlayEvidence/properties/frames/items/properties/status/enum', 'NOTIFICATION_FRAME_STATUSES'),
  mapping('page', '/$defs/notificationOverlayEvidence/properties/frames/items/properties/hiddenReason/enum', 'NOTIFICATION_FRAME_HIDDEN_REASONS', true),
  // page.schema.json: Color
  mapping(
    'page',
    '/$defs/colorEvidence/properties/textSamples/items/properties/background/oneOf/1/properties/reason/enum',
    'COLOR_UNAVAILABLE_REASONS',
  ),
  mapping(
    'page',
    '/$defs/colorEvidence/properties/textSamples/items/properties/contrast/oneOf/1/properties/reason/enum',
    'COLOR_UNAVAILABLE_REASONS',
  ),
  // page.schema.json: Performance
  mapping('page', '/$defs/inpAttribution/properties/interactionType/enum', 'INP_INTERACTION_TYPES'),
  ...(['CLS', 'FCP', 'INP', 'LCP', 'TTFB'] as const).flatMap((metric) => [
    mapping(
      'page',
      `/$defs/webVitals/properties/${metric}/oneOf/0/properties/navigationType/anyOf/1/enum`,
      'WEB_VITAL_NAVIGATION_TYPES',
    ),
    mapping('page', `/$defs/webVitals/properties/${metric}/oneOf/1/properties/status/enum`, 'UNOBSERVED_WEB_VITAL_STATUSES'),
  ]),
  mapping('page', '/$defs/serverTiming/properties/source/enum', 'SERVER_TIMING_SOURCES'),
  ...(['0', '1'] as const).flatMap((branch) => [
    mapping('page', `/$defs/resourceTiming/oneOf/${branch}/properties/category/anyOf/1/enum`, 'RESOURCE_CATEGORIES'),
    mapping('page', `/$defs/resourceTiming/oneOf/${branch}/properties/categoryBasis/enum`, 'RESOURCE_CATEGORY_BASES'),
    mapping(
      'page',
      `/$defs/performanceEvidence/oneOf/${branch}/properties/telemetryHeaders/items/oneOf/0/properties/direction/enum`,
      'TELEMETRY_HEADER_DIRECTIONS',
    ),
    mapping(
      'page',
      `/$defs/performanceEvidence/oneOf/${branch}/properties/telemetryHeaders/items/oneOf/1/properties/direction/enum`,
      'TELEMETRY_HEADER_DIRECTIONS',
    ),
    mapping(
      'page',
      `/$defs/performanceEvidence/oneOf/${branch}/properties/telemetryCandidates/items/properties/matchingBasis/items/enum`,
      'TELEMETRY_MATCHING_BASES',
    ),
  ]),
  mapping('page', '/$defs/performanceEvidence/oneOf/1/properties/reason/enum', 'PERFORMANCE_INCOMPLETE_REASONS'),
  // page.schema.json: Accessibility
  mapping('page', '/$defs/accessibilityRule/properties/impact/enum', 'ACCESSIBILITY_IMPACTS', NULLABLE),
  mapping('page', '/$defs/accessibilityRule/properties/nodes/items/properties/impact/enum', 'ACCESSIBILITY_IMPACTS', NULLABLE),
  mapping('page', '/$defs/accessibilityEvidence/oneOf/1/properties/reason/enum', 'ACCESSIBILITY_INCOMPLETE_REASONS'),
  // AUD-8: 支援技術に無効の数えの外し方と、確かめの組・結果。
  mapping(
    'page',
    '/$defs/accessibilityRule/properties/nodes/items/properties/countExclusion/enum',
    'ACCESSIBILITY_COUNT_EXCLUSIONS',
    NULLABLE,
  ),
  // AUD-6（S-10）: axe が切り詰めた抜粋の種類。
  mapping('page', '/$defs/accessibilityRule/properties/nodes/items/properties/truncationKind/enum', 'ACCESSIBILITY_TRUNCATION_KINDS'),
  mapping('page', '/$defs/accessibilityCheck/properties/group/enum', 'ACCESSIBILITY_CHECK_GROUPS'),
  mapping('page', '/$defs/accessibilityCheck/properties/result/enum', 'ACCESSIBILITY_CHECK_RESULTS'),
  mapping('page', '/$defs/accessibilityDisabledPlace/enum', 'ACCESSIBILITY_DISABLED_PLACES', NULLABLE),
  mapping(
    'page',
    '/$defs/accessibilityDisabledFacts/oneOf/1/properties/status/enum',
    'ACCESSIBILITY_DISABLED_FACTS_UNREAD_STATUSES',
  ),
  // page.schema.json: Interaction
  mapping('page', '/$defs/interactionCandidate/properties/hrefKind/enum', 'INTERACTION_HREF_KINDS'),
  mapping('page', '/$defs/interactionChange/properties/identityStatus/enum', 'INTERACTION_IDENTITY_STATUSES'),
  mapping('page', '/$defs/interactionEvidence/properties/status/enum', 'INTERACTION_STATUSES'),
  mapping('page', '/$defs/interactionEvidence/properties/work/properties/status/enum', 'INTERACTION_STATUSES'),
  // I15a（Task 14〜17 の設計書 5.4.1）: NOT_VERIFIABLE の区分。NOT_VERIFIABLE 以外の状態では null。
  mapping('page', '/$defs/interactionEvidence/properties/notVerifiableKind/enum', 'INTERACTION_NOT_VERIFIABLE_KINDS', NULLABLE),
  // C18n（Task 19 の前の整理の設計書 5.1）: Interaction の理由のコード（Evidence と work の reason）と、status ごとのコード、
  // lifecycle の理由のコード。理由がない lifecycle では null。
  mapping('page', '/$defs/interactionReasonCode/enum', 'INTERACTION_REASON_CODES'),
  mapping('page', '/$defs/interactionStatusReason/allOf/0/then/properties/reason/enum', 'INTERACTION_VERIFIED_REASON_CODES'),
  mapping('page', '/$defs/interactionStatusReason/allOf/1/then/properties/reason/enum', 'INTERACTION_REJECTION_REASONS'),
  mapping(
    'page',
    '/$defs/interactionStatusReason/allOf/2/then/properties/reason/enum',
    'INTERACTION_BLOCKED_BY_SAFETY_REASON_CODES',
  ),
  mapping(
    'page',
    '/$defs/interactionStatusReason/allOf/3/then/properties/reason/enum',
    'INTERACTION_NOT_VERIFIABLE_REASON_CODES',
  ),
  mapping(
    'page',
    '/$defs/interactionStatusReason/allOf/4/then/properties/reason/enum',
    'INTERACTION_EXECUTION_FAILED_REASON_CODES',
  ),
  mapping(
    'page',
    '/$defs/interactionEvidence/properties/lifecycle/properties/reason/enum',
    'INTERACTION_LIFECYCLE_REASON_CODES',
    NULLABLE,
  ),
  // page.schema.json: Screenshot
  mapping('page', '/$defs/screenshotEvidence/properties/viewport/enum', 'VIEWPORT_PROFILES'),
  mapping('page', '/$defs/screenshotEvidence/properties/captureType/enum', 'SCREENSHOT_CAPTURE_TYPES'),
  // page.schema.json: Scroll
  mapping('page', '/$defs/scrollObservation/properties/scrollTarget/enum', 'SCROLL_TARGETS', NULLABLE),
  mapping('page', '/$defs/scrollRestoration/oneOf/1/properties/reason/enum', 'SCROLL_RESTORATION_FAILURE_REASONS'),
  mapping('page', '/$defs/scrollEvidence/oneOf/1/properties/reason/enum', 'SCROLL_INCOMPLETE_REASONS'),
  // L9: COMPLETE の理由（伸び続ける画面の止め方を含む）と、内側の領域 1 つを止めた理由。
  mapping('page', '/$defs/scrollEvidence/oneOf/0/properties/reason/enum', 'SCROLL_COMPLETE_REASONS'),
  mapping('page', '/$defs/innerScrollContainer/properties/stopReason/enum', 'INNER_SCROLL_STOP_REASONS'),
  // page.schema.json: Metadata（R15a。Task 14〜17 の設計書 5.6.2）
  mapping('page', '/$defs/metadataEvidence/properties/kind/enum', 'SITE_METADATA_KINDS'),
  mapping('page', '/$defs/metadataEvidence/properties/outcome/enum', 'SITE_METADATA_OUTCOMES'),
  // page.schema.json: Safety（T12d0）
  mapping('page', '/$defs/safetyEventsEvidence/properties/scope/enum', 'SAFETY_EVIDENCE_SCOPES'),
  mapping('page', '/$defs/blockedRequestEvent/properties/reason/enum', 'BLOCKED_REQUEST_REASONS'),
  mapping('page', '/$defs/blockedNavigationEvent/properties/reason/enum', 'BLOCKED_NAVIGATION_REASONS'),
  mapping('page', '/$defs/blockedWebSocketEvent/properties/reason/enum', 'BLOCKED_WEBSOCKET_REASONS'),
  // T25b round 1（Task 25 の設計書 4.2）: 監査の段の除外で遮断した要求の理由（この記録の中だけの一覧）。
  mapping('page', '/$defs/blockedAuditExclusionEvent/properties/reason/enum', 'BLOCKED_AUDIT_EXCLUSION_REASONS'),
  // CC-014（P14a）
  mapping('page', '/$defs/blockedExternalActionEvent/properties/reason/enum', 'BLOCKED_EXTERNAL_ACTION_REASONS'),
  mapping('page', '/$defs/excludedInteractionCandidateEvent/properties/reason/enum', 'INTERACTION_REJECTION_REASONS'),
  // DEF-039・DEF-040 の設計書 2.1.3: リクエストは出口の中継の理由を含む閉じた一覧、ナビゲーションは凍結の理由だけ。
  mapping('page', '/$defs/blockedInteractionRequestEvent/properties/reason/enum', 'BLOCKED_INTERACTION_REQUEST_REASONS'),
  mapping('page', '/$defs/blockedInteractionNavigationEvent/properties/reason/enum', 'INTERACTION_FROZEN_REASONS'),
  mapping('page', '/$defs/blockedPopupEvent/properties/reason/enum', 'BLOCKED_POPUP_REASONS'),
  mapping('page', '/$defs/blockedDownloadEvent/properties/reason/enum', 'BLOCKED_DOWNLOAD_REASONS'),
  // DEF-040（NP3）: 凍結の後の WebSocket は、Worker の中のもの（`WORKER_CONNECT_POLICY`）を含む閉じた一覧。
  mapping('page', '/$defs/blockedInteractionWebSocketEvent/properties/reason/enum', 'BLOCKED_INTERACTION_WEBSOCKET_REASONS'),
  // C18a（DEF-012）: 外部スキームへの移動の試み。
  mapping('page', '/$defs/externalSchemeNavigationEvent/properties/frame/enum', 'EXTERNAL_SCHEME_NAVIGATION_FRAMES'),
  mapping('page', '/$defs/externalSchemeNavigationEvent/properties/phase/enum', 'EXTERNAL_SCHEME_NAVIGATION_PHASES'),
  mapping('page', '/$defs/externalSchemeNavigationEvent/properties/reason/enum', 'EXTERNAL_SCHEME_NAVIGATION_REASONS'),
  // T27d（Task 27 の設計書の変更履歴「Blocker: T27d」の行）: 発見の成果物 discovery.json。値の一覧は `src/discovery/discovery-result.ts`。
  // 画面の状態は分岐の const で表し、候補は `control/candidate.schema.json` を参照する（候補の enum は下の Control の対応表）。
  mapping('discovery', '/properties/runStatus/enum', 'RUN_STATUSES'),
  mapping('discovery', '/properties/endReason/enum', 'DISCOVERY_END_REASONS'),
  mapping('discovery', '/$defs/page/oneOf/1/properties/reason/enum', 'DISCOVERY_UNREAD_REASONS'),
  // T37a（Task 37 の設計書 3.1）: 終わり方の詳しい理由（READ の確かめの成果物は、この enum を `$ref` で使う）。
  mapping('discovery', '/properties/endReasonDetail/enum', 'JOB_END_REASON_DETAILS'),
  // PERF-06 L6: 操作のさがしのレーンの判断（任意の項目。値の一覧は `src/discovery/discovery-result.ts`）。
  mapping('discovery', '/properties/discoveryLanes/properties/decision/enum', 'DISCOVERY_LANES_DECISIONS'),
  // T37a fix round 1: 読み手が受ける版（LG-4: 今の版だけ）。
  mapping('discovery', '/properties/schemaVersion/enum', 'DISCOVERY_ARTIFACT_READABLE_SCHEMA_VERSIONS'),
  // COV-3（網羅の設計書 3.3）: 選択肢を選んだ欄の種類（値の一覧は `src/discovery/discovery-result.ts`）。
  mapping('discovery', '/$defs/optionChoice/properties/field/properties/kind/enum', 'DISCOVERY_OPTION_FIELD_KINDS'),
  // RCA-1（検索の確かめの設計書 2.1）: 読み取りを起こしたきっかけと読み取りの形（値の一覧は `src/discovery/search-read-contracts.ts`）。
  mapping('discovery', '/$defs/searchTrigger/properties/trigger/properties/kind/enum', 'SEARCH_TRIGGER_KINDS'),
  mapping('discovery', '/$defs/searchTrigger/properties/reads/items/properties/method/enum', 'SEARCH_READ_METHODS'),
  mapping('discovery', '/$defs/searchTrigger/properties/reads/items/properties/resourceType/enum', 'SEARCH_READ_RESOURCE_TYPES'),
  // COV-2: 操作さがしの checkpoint の再帰の待ち行列の書き出し（値の一覧は `src/discovery/coverage-queue.ts`）。
  // Q54a（C-12）: 操作さがしの状態の保存の読める版（全体を持つ 2.0 と、journal に置く 3.0）。
  mapping('discovery-checkpoint', '/properties/schemaVersion/enum', 'DISCOVERY_CHECKPOINT_READABLE_SCHEMA_VERSIONS'),
  mapping('discovery-checkpoint', '/$defs/edgeKind/enum', 'COVERAGE_EDGE_KINDS'),
  mapping('discovery-checkpoint', '/$defs/state/properties/status/enum', 'COVERAGE_STATE_STATUSES'),
  mapping('discovery-checkpoint', '/properties/coverage/properties/closedChains/items/properties/reason/enum', 'COVERAGE_CHAIN_CLOSE_REASONS'),
  mapping('read-evidence', '/properties/schemaVersion/enum', 'READ_EVIDENCE_ARTIFACT_READABLE_SCHEMA_VERSIONS'),
  // T27e（Task 27 の設計書 4.5）: READ の確かめの成果物 read-evidence.json。値の一覧は `src/discovery/read-check-evaluation.ts`（結果の一覧は
  // `src/discovery/read-check-contracts.ts`）。期待は `control/read-check-definition.schema.json` を参照する（enum を持たない）。
  mapping('read-evidence', '/properties/runStatus/enum', 'RUN_STATUSES'),
  mapping('read-evidence', '/properties/endReason/enum', 'READ_CHECK_END_REASONS'),
  mapping('read-evidence', '/$defs/expectationResult/enum', 'READ_EXPECTATION_RESULTS'),
  mapping('read-evidence', '/$defs/undeterminedReason/anyOf/0/enum', 'READ_EXPECTATION_UNDETERMINED_REASONS'),
  mapping('read-evidence', '/$defs/executed/properties/result/enum', 'READ_CHECK_RESULTS'),
  mapping('read-evidence', '/$defs/executed/properties/detail/enum', 'READ_CHECK_DETAILS'),
  mapping('read-evidence', '/$defs/notExecuted/properties/reason/enum', 'READ_CHECK_NOT_EXECUTED_REASONS'),
  // RCA-5（検索の確かめの設計書 2.5）: 検索の確かめの組（値の一覧は `src/discovery/read-check-evaluation.ts` と `search-check-text-values.ts`）。
  mapping('read-evidence', '/$defs/searchCheck/properties/trigger/enum', 'SEARCH_CHECK_TRIGGERS'),
  mapping('read-evidence', '/$defs/searchCheck/properties/how/oneOf/1/properties/text/enum', 'SEARCH_CHECK_TEXT_VALUES'),
  mapping('read-evidence', '/$defs/searchCheck/properties/state/enum', 'READ_CHECK_EVIDENCE_STATES'),
  mapping('read-evidence', '/$defs/searchCheck/oneOf/0/properties/result/enum', 'SEARCH_CHECK_RESULTS'),
  mapping('read-evidence', '/$defs/searchCheck/oneOf/0/properties/detail/enum', 'SEARCH_CHECK_DETAILS'),
  // T37d（Task 37 の設計書 3.5）: 版 1.2 の定義の対象の種類。
  mapping('read-evidence', '/$defs/targetKind/enum', 'READ_CHECK_TARGET_KINDS'),
  mapping('read-evidence', '/$defs/structure/properties/region/enum', 'READ_PAGE_REGIONS'),
  mapping('read-evidence', '/$defs/rowCountEvidence/properties/rowSource/anyOf/0/enum', 'READ_ROW_SOURCES'),
  // T30a（Task 30 の設計書 3 章の「記録」）: 書き込みのジョブの記録 action-run.json。値の一覧は `src/control/actions/action-contracts.ts`（照合の READ の
  // 結果は `src/discovery/read-check-contracts.ts`）。送らずに止めた記録の分岐の const は `tests/unit/action-run-schema.test.ts` で確かめる。
  mapping('action-run', '/properties/submission/enum', 'SUBMISSION_STATES'),
  mapping('action-run', '/properties/blockReason/enum', 'ACTION_BLOCK_REASONS', NULLABLE),
  mapping('action-run', '/properties/responseJudgement/enum', 'RESPONSE_JUDGEMENTS', NULLABLE),
  mapping('action-run', '/properties/reservationState/enum', 'SETTLED_RESERVATION_STATES'),
  mapping('action-run', '/properties/result/enum', 'ACTION_RESULTS'),
  mapping('action-run', '/properties/reason/enum', 'ACTION_OUTCOME_REASONS'),
  mapping('action-run', '/$defs/readVerification/properties/result/enum', 'READ_CHECK_RESULTS'),
  // T31f: UPDATE の証拠の欄の役割（`update.updateEvidence`）。
  mapping('action-run', '/$defs/updateEvidenceField/properties/role/enum', 'UPDATE_EVIDENCE_FIELD_ROLES'),
  // T40c（Task 40 の設計書 3.4）: 記録と報告の版 1.1。読み手が受ける版（1.0 と 1.1）と、送り方（シナリオの契約の一覧）。
  mapping('action-run', '/properties/schemaVersion/enum', 'ACTION_RUN_READABLE_SCHEMA_VERSIONS'),
  mapping('action-run', '/$defs/transport/enum', 'SCENARIO_TRANSPORTS'),
  // T44e（Task 44 の設計書 P2-4）: 送らずに止めた具体的な理由（任意の項目）。
  mapping('action-run', '/properties/precheckDetail/enum', 'PRECHECK_FAILURE_DETAILS'),
  // PL-6a: 版 1.2 の記録の結果の判定のしかたの印（シナリオの契約の一覧）。
  mapping('action-run', '/properties/resultJudgement/anyOf/0/enum', 'SCENARIO_RESULT_JUDGEMENTS'),
  mapping('action-evidence', '/properties/schemaVersion/enum', 'ACTION_EVIDENCE_READABLE_SCHEMA_VERSIONS'),
  // OP-L（L1）: 送る前の確かめで候補が合わなかったときの、どこが違ったかの理由。
  mapping('action-evidence', '/$defs/candidateMismatch/properties/reason/enum', 'PRECHECK_CANDIDATE_MISMATCH_REASONS'),
  // OP-O（O1）: 書き込みの段の、確かめ・入力・押す操作の失敗の記録（段・理由・欄の属性・値の変わり方の区分）。
  mapping('action-evidence', '/$defs/inputFailure/properties/stage/enum', 'WRITE_INPUT_FAILURE_STAGES'),
  mapping('action-evidence', '/$defs/inputFailure/properties/reason/enum', 'WRITE_INPUT_FAILURE_REASONS'),
  mapping('action-evidence', '/$defs/inputFailure/properties/fieldAttributes/anyOf/0/items/enum', 'WRITE_INPUT_FIELD_ATTRIBUTES'),
  mapping('action-evidence', '/$defs/inputFailure/properties/valueChange/anyOf/0/enum', 'WRITE_INPUT_VALUE_CHANGES'),
  // T32c（Task 32 の設計書 4.1）: 書き込みの報告。ほかの値の一覧は `action-run`・`read-evidence`・`control/scenario` を `$ref` で使うので、ここに
  // 来るのは新しい enum だけ。Guard の要約の理由の鍵は、Guard の閉じた一覧（`src/safety/request-policy.ts`、`src/safety/write-payload-policy.ts`。
  // `src/control/` は読み込めないので契約に書き写さない）と一致する。人が決めたこと・自動で行うことは `src/control/actions/action-contracts.ts`。
  mapping('action-evidence', '/$defs/guardSummary/properties/blockedByReason/propertyNames/enum', 'SUBMISSION_STAGE_BLOCK_REASONS'),
  // T39a: 送る中身の照合の理由の鍵は、form の照合と API の照合の理由を重ねずに合わせた一覧（`src/safety/api-write-payload-policy.ts`）。
  mapping('action-evidence', '/$defs/guardSummary/properties/blockedByPayloadReason/propertyNames/enum', 'WRITE_STAGE_PAYLOAD_BLOCK_REASONS'),
  // OP-M: 止めた、承認した送信のほかの要求の一覧の、送り先の区分と時点（owner は Guard の一覧の部品）と、本文の種類（owner は型の作り手）。
  mapping('action-evidence', '/$defs/unexpectedRequests/items/properties/destination/enum', 'WRITE_STAGE_REQUEST_DESTINATIONS'),
  mapping('action-evidence', '/$defs/unexpectedRequests/items/properties/timing/enum', 'WRITE_STAGE_REQUEST_TIMINGS'),
  mapping('action-evidence', '/$defs/unexpectedRequests/items/properties/bodyKind/enum', 'API_REQUEST_BODY_KINDS'),
  // T32d: 事実の形は `$defs/facts` に 1 回だけ置き（IPC の `START` も `$ref` で使う）、種類ごとの一覧の決まりは `$defs/kindLists`。
  mapping('approval-summary', '/$defs/facts/properties/humanDecisions/items/enum', 'HUMAN_DECISIONS'),
  mapping('approval-summary', '/$defs/facts/properties/automatedActions/items/enum', 'AUTOMATED_ACTIONS'),
  mapping('approval-summary', '/$defs/kindLists/then/properties/humanDecisions/items/not/enum', 'UPDATE_ONLY_HUMAN_DECISIONS'),
  mapping('approval-summary', '/$defs/kindLists/then/properties/automatedActions/items/not/enum', 'UPDATE_ONLY_AUTOMATED_ACTIONS'),
  // T43c（Task 43 の設計書 4.3）: 入口の確かめの成果物 entry-check.json。値の一覧は `src/control/entry-check.ts`（送り方は認証の設定の一覧そのもの）。
  mapping('entry-check', '/properties/runStatus/enum', 'RUN_STATUSES'),
  mapping('entry-check', '/properties/endReason/enum', 'ENTRY_CHECK_END_REASONS'),
  mapping('entry-check', '/$defs/form/properties/placement/enum', 'ENTRY_CHECK_FORM_PLACEMENTS', NULLABLE),
  mapping('entry-check', '/$defs/form/properties/method/enum', 'ENTRY_CHECK_FORM_METHODS', NULLABLE),
  mapping('entry-check', '/$defs/proposal/properties/loginTransport/enum', 'ENTRY_CHECK_LOGIN_TRANSPORTS', NULLABLE),
  // PL-R（plain UI の設計書 14 章）: 監査の報告の小さなまとめ report-summary.json（Run Status の一覧は core）。
  mapping('report-summary', '/properties/runStatus/enum', 'RUN_STATUSES'),
]);

const coreExports: Readonly<Record<string, unknown>> = Object.freeze({
  ...contracts,
  ...evidenceTypes,
  ...safetyRecordDispositions,
  ...discoveryResult,
  ...coverageQueue,
  ...searchReadContracts,
  ...searchCheckTextValues,
  ...readCheckContracts,
  ...readCheckEvaluation,
  ...actionContracts,
  // T43c: 入口の確かめの成果物の値の一覧（owner は `src/control/entry-check.ts`）。
  ...entryCheck,
  // T32c: Guard の要約の理由の鍵（owner は `src/safety/`。名前を指定して足し、ほかの名前を混ぜない）。
  SUBMISSION_STAGE_BLOCK_REASONS,
  WRITE_STAGE_PAYLOAD_BLOCK_REASONS,
  // OP-M: 書き込みの段の止めた要求の一覧の区分と時点（owner は `src/safety/write-stage-unexpected-requests.ts`）と、本文の種類（owner は型の作り手）。
  WRITE_STAGE_REQUEST_DESTINATIONS,
  WRITE_STAGE_REQUEST_TIMINGS,
  API_REQUEST_BODY_KINDS: apiRequestShape.API_REQUEST_BODY_KINDS,
  // T40c: 記録の送り方（owner はシナリオの契約 `src/control/approval/scenario-contracts.ts`。名前を指定して足す）。
  SCENARIO_TRANSPORTS: scenarioContracts.SCENARIO_TRANSPORTS,
  // PL-6a: 記録の結果の判定のしかたの印（owner はシナリオの契約。名前を指定して足す）。
  SCENARIO_RESULT_JUDGEMENTS: scenarioContracts.SCENARIO_RESULT_JUDGEMENTS,
  // AS-b: 監査の段の送信の扱い（owner は `src/core/audit-send-policy.ts`。名前を指定して足す）。
  AUDIT_SEND_POLICIES,
  // WSO: 点検の範囲（owner は `src/core/audit-page-scope.ts`。名前を指定して足す）。
  AUDIT_PAGE_SCOPE_KINDS,
  // S1a: 似た画面の読み方（owner は `src/core/crawl-sampling.ts`。名前を指定して足す）。
  CRAWL_SAMPLING_MODES,
});

const mappingKey =(schema: string, pointer: string): string => `${schema}.schema.json#${pointer}`;

const escapePointerToken = (token: string): string => token.replaceAll('~', '~0').replaceAll('/', '~1');

function resolvePointer(document: unknown, pointer: string): unknown {
  let current = document;
  for (const token of pointer.split('/').slice(1)) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** スキーマを走査し、`enum` のキーを持つすべての場所の JSON Pointer（enum の配列そのものを指す）を集める。 */
function collectEnumPointers(node: unknown, pointer: string, found: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectEnumPointers(item, `${pointer}/${index}`, found));
    return;
  }
  if (typeof node !== 'object' || node === null) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const childPointer = `${pointer}/${escapePointerToken(key)}`;
    if (key === 'enum') {
      found.push(childPointer);
    } else {
      collectEnumPointers(value, childPointer, found);
    }
  }
}

// スキーマのファイルは、ここで1回だけ読み、各検査で共有する。
const schemas = new Map<string, unknown>();

beforeAll(() => {
  const directory = resolve(process.cwd(), 'schemas');
  for (const fileName of readdirSync(directory)) {
    const match = /^(.+)\.schema\.json$/u.exec(fileName);
    if (match?.[1] !== undefined) {
      schemas.set(match[1], JSON.parse(readFileSync(resolve(directory, fileName), 'utf8')) as unknown);
    }
  }
});

describe('F12: schema enums and the core value arrays', () => {
  it('reads every schema that the mapping table refers to', () => {
    expect([...schemas.keys()].sort()).toEqual([
      // DEF-200: 操作さがしの状態の保存（列挙は、ほかのスキーマの参照だけ）。
      'action-evidence', 'action-run', 'approval-summary', 'audit', 'checkpoint', 'checkpoint-journal', 'checkpoint-page', 'discovery', 'discovery-checkpoint', 'discovery-checkpoint-journal', 'entry-check', 'finding', 'page',
      'read-evidence', 'report-summary', 'run',
    ]);
  });

  it('has no duplicate row in the mapping table', () => {
    const keys = ENUM_MAPPINGS.map((row) => mappingKey(row.schema, row.pointer));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(ENUM_MAPPINGS.map((row) => [mappingKey(row.schema, row.pointer), row] as const))(
    'matches %s with the frozen core array',
    (_key, row) => {
      const values = coreExports[row.coreArray];
      expect(Array.isArray(values), `${row.coreArray} is not exported from src/core as an array`).toBe(true);
      expect(Object.isFrozen(values), `${row.coreArray} is not frozen`).toBe(true);
      const expected = row.nullable ? [...(values as readonly unknown[]), null] : values;
      expect(resolvePointer(schemas.get(row.schema), row.pointer)).toEqual(expected);
    },
  );

  it('maps every enum found in the schemas (no enum outside the mapping table)', () => {
    const found: string[] = [];
    for (const [name, schema] of schemas) {
      const pointers: string[] = [];
      collectEnumPointers(schema, '', pointers);
      found.push(...pointers.map((pointer) => mappingKey(name, pointer)));
    }
    const mapped = new Set(ENUM_MAPPINGS.map((row) => mappingKey(row.schema, row.pointer)));

    expect(found.filter((key) => !mapped.has(key))).toEqual([]);
    expect([...mapped].filter((key) => !found.includes(key))).toEqual([]);
  });
});

// T22a（Task 22 の設計書 3.1、7）: Control のスキーマ（`schemas/control/*.schema.json`）の enum と、`src/control/contracts.ts` の
// `as const` の凍結した配列の対応表。成果物のスキーマ（上の対応表）とは、置き場所も値の一覧の owner も別なので、別の表にする。
// Control のスキーマに enum を増やしたら、この表に1行を加える。対応表にない enum があれば、このテストが失敗する。
type ControlSchemaName =
  | 'profile'
  | 'worker-message'
  | 'credential-file'
  | 'candidate'
  | 'scenario'
  | 'approval-receipt'
  // FM2c: 入力の規則の集まりの版 2（LG-3: 版 1 の `data-rule` は捨てた）。
  | 'data-rule-v2'
  // T34a: 認証の設定の版 3。
  | 'auth-setup-v3'
  // AS-b: プロファイルの表示の設定の保存の入力（監査の段の送信の扱い）。
  | 'ui-profile-display-settings'
  // WSO: 点検の開始の入力（点検の範囲）。
  | 'ui-audit-job-start';

interface ControlEnumMapping {
  readonly schema: ControlSchemaName;
  /** enum の配列そのものを指す JSON Pointer（RFC 6901）。 */
  readonly pointer: string;
  /** `src/control/contracts.ts` が公開する、値の一覧の配列の名前。 */
  readonly controlArray: string;
}

const controlMapping = (schema: ControlSchemaName, pointer: string, controlArray: string): ControlEnumMapping =>
  Object.freeze({ schema, pointer, controlArray });

/** Control のスキーマの enum と、`src/control/contracts.ts` の配列の対応表。 */
const CONTROL_ENUM_MAPPINGS: readonly ControlEnumMapping[] = Object.freeze([
  // control/profile.schema.json（Task 22 の設計書 4.1）
  controlMapping('profile', '/properties/environment/enum', 'ENVIRONMENT_KINDS'),
  controlMapping('profile', '/properties/mode/enum', 'AUDIT_MODES'),
  controlMapping('profile', '/properties/auth/enum', 'AUTH_STRATEGIES'),
  // OP-1 の修正の 1 回目: ログインのしかたの希望。
  controlMapping('profile', '/properties/loginPreference/enum', 'LOGIN_PREFERENCES'),
  // control/worker-message.schema.json（Task 24 の設計書 4.3。T24d）。値の一覧は `src/control/worker-protocol.ts`。メッセージの種類と知らせの種類は
  // 分岐の const で表すので、`tests/unit/worker-protocol.test.ts` で確かめる。
  controlMapping('worker-message', '/$defs/runStarted/properties/resumeDecision/properties/kind/enum', 'WORKER_RESUME_DECISION_KINDS'),
  controlMapping('worker-message', '/$defs/outcome/properties/kind/enum', 'WORKER_OUTCOME_KINDS'),
  controlMapping('worker-message', '/$defs/outcome/properties/runStatus/anyOf/0/enum', 'WORKER_RUN_STATUSES'),
  controlMapping('worker-message', '/$defs/failed/properties/reason/enum', 'WORKER_FAILURE_REASONS'),
  // OP-L（L2）: ワーカーが受け取った資格情報を書けなかった理由のコード。
  controlMapping('worker-message', '/$defs/credentialSaveFailureCode/enum', 'WORKER_CREDENTIAL_SAVE_FAILURE_CODES'),
  // T25d: 認証の状態の知らせ（Task 25 の設計書 4.4）。
  controlMapping('worker-message', '/$defs/authState/properties/state/enum', 'WORKER_AUTH_STATES'),
  // T34e: ログインの段で止めた読み取りでない要求の一覧の、要求の種類と理由（Task 34 の設計書 3.5）。
  controlMapping('worker-message', '/$defs/loginStageBlockedRequests/properties/requests/items/properties/resourceType/enum', 'WORKER_REQUEST_RESOURCE_TYPES'),
  controlMapping('worker-message', '/$defs/loginStageBlockedRequests/properties/requests/items/properties/reason/enum', 'WORKER_LOGIN_STAGE_BLOCK_REASONS'),
  // T26d-2: ジョブの種類と、自動ログインの結果（Task 26 の設計書 4.5）。結果と送信の一覧は `src/control/auth/automated-login-results.ts`。
  controlMapping('worker-message', '/$defs/start/properties/jobKind/enum', 'WORKER_JOB_KINDS'),
  controlMapping('worker-message', '/$defs/automatedLoginReport/properties/result/enum', 'AUTOMATED_LOGIN_RESULTS'),
  controlMapping('worker-message', '/$defs/automatedLoginReport/properties/submitted/enum', 'AUTOMATED_LOGIN_SUBMISSIONS'),
  controlMapping('worker-message', '/$defs/automatedLoginReport/properties/formInvalidReason/anyOf/0/enum', 'WORKER_LOGIN_FORM_INVALID_REASONS'),
  // T30e: 書き込みのジョブの、確かめ直しの結果の理由と、送信の報告（送信の状態と止めた理由は `action-contracts.ts` の一覧そのもの）。
  controlMapping('worker-message', '/$defs/writeRecheckResult/properties/reason/anyOf/0/enum', 'WORKER_WRITE_RECHECK_REJECTION_REASONS'),
  controlMapping('worker-message', '/$defs/writeSubmission/properties/submission/enum', 'WORKER_WRITE_SUBMISSION_STATES'),
  controlMapping('worker-message', '/$defs/writeSubmission/properties/blockReason/anyOf/0/enum', 'WORKER_WRITE_BLOCK_REASONS'),
  // T43c: 入口の確かめのジョブの件数の要約の終わり方（`src/control/entry-check.ts` の一覧そのもの）。
  controlMapping('worker-message', '/$defs/entryCheckSummary/properties/endReason/enum', 'WORKER_ENTRY_CHECK_END_REASONS'),
  // T26a: 資格情報のファイル（Task 26 の設計書 4.1、4.2）。値の一覧は `src/control/credentials/credential-store.ts`。
  controlMapping('credential-file', '/properties/lastChangeKind/enum', 'CREDENTIAL_CHANGE_KINDS'),
  // T27a: 発見の候補（Task 27 の設計書 4.1）。値の一覧は `src/discovery/candidate-contracts.ts`。form の外のボタンと form の項目の組み合わせは
  // スキーマの `if`・`then`（`const` と型）で表すので、上限と組み合わせは `tests/unit/discovery-candidate-schema.test.ts` で確かめる。
  controlMapping('candidate', '/properties/kind/enum', 'CANDIDATE_KINDS'),
  controlMapping('candidate', '/properties/formMethod/anyOf/0/enum', 'FORM_METHODS'),
  controlMapping('candidate', '/properties/methodOverride/anyOf/0/enum', 'METHOD_OVERRIDE_VALUES'),
  controlMapping('candidate', '/properties/enctype/anyOf/0/enum', 'FORM_ENCTYPES'),
  controlMapping('candidate', '/properties/classification/enum', 'CANDIDATE_CLASSIFICATIONS'),
  controlMapping('candidate', '/properties/reasonCode/enum', 'CANDIDATE_REASON_CODES'),
  controlMapping('candidate', '/properties/incompleteReasons/items/enum', 'INCOMPLETE_REASONS'),
  controlMapping('candidate', '/$defs/field/properties/tag/enum', 'CANDIDATE_FIELD_TAGS'),
  controlMapping('candidate', '/$defs/field/properties/type/enum', 'CANDIDATE_FIELD_TYPES'),
  controlMapping('candidate', '/$defs/listenerKinds/items/enum', 'LISTENER_KINDS'),
  // T27R-fix-1（DEF-086）: 送信ボタンの語の閉じた一覧。値の一覧は `src/discovery/classification-words.ts`。
  controlMapping('candidate', '/properties/submitterWords/items/enum', 'DISCOVERY_SUBMITTER_WORDS'),
  // T37c（Task 37 の設計書 3.4）: 送らずに観察する probe の結果（任意の項目 `submissionProbe`）。値の一覧は `src/discovery/submission-probe-contracts.ts`
  // （実行できない理由は `src/discovery/api-shape-classification.ts`、型の一覧は `src/core/api-request-shape.ts` の一覧そのもの）。
  controlMapping('candidate', '/$defs/submissionProbe/properties/result/enum', 'SUBMISSION_PROBE_RESULTS'),
  controlMapping('candidate', '/$defs/submissionProbe/properties/reason/anyOf/0/enum', 'SUBMISSION_PROBE_REASONS'),
  // DEF-144: 実行できない理由に、probe だけの理由（`EXTERNAL_SCHEME`）を足した一覧。
  controlMapping('candidate', '/$defs/submissionProbe/allOf/0/then/properties/reason/enum', 'SUBMISSION_PROBE_NOT_EXECUTABLE_REASONS'),
  controlMapping('candidate', '/$defs/submissionProbe/allOf/1/then/properties/reason/enum', 'SUBMISSION_PROBE_NOT_OBSERVED_REASONS'),
  // LU-4: 開き手の語（`src/discovery/classification-words.ts` の一覧そのもの）。
  controlMapping('candidate', '/$defs/submissionProbe/properties/opener/properties/openerWords/items/enum', 'DISCOVERY_OPENER_WORDS'),
  // COV-2c（SREV-COV の I-1）: 押下の鎖を閉じた理由。
  controlMapping('candidate', '/$defs/submissionProbe/properties/chainEnd/enum', 'SUBMISSION_PROBE_CHAIN_ENDS'),
  // DEF-445: 覆われた対象の覆いの種類。
  controlMapping('candidate', '/$defs/submissionProbe/properties/cover/properties/position/enum', 'SUBMISSION_PROBE_COVER_POSITIONS'),
  controlMapping('candidate', '/$defs/submissionProbe/properties/cover/properties/role/enum', 'SUBMISSION_PROBE_COVER_ROLES'),
  controlMapping('candidate', '/$defs/submissionProbe/properties/cover/properties/front/enum', 'SUBMISSION_PROBE_COVER_FRONTS'),
  controlMapping('candidate', '/$defs/submissionProbe/properties/cover/properties/beforeFirstPress/enum', 'SUBMISSION_PROBE_COVER_BEFORE_FIRST_PRESS'),
  controlMapping('candidate', '/$defs/apiRequestShape/properties/filters/items/properties/operator/enum', 'SUBMISSION_PROBE_FILTER_OPERATORS'),
  controlMapping('candidate', '/$defs/apiRequestShape/properties/prefer/items/enum', 'API_PREFER_SHAPES'),
  controlMapping('candidate', '/$defs/apiRequestBody/properties/kind/enum', 'API_REQUEST_BODY_KINDS'),
  controlMapping('candidate', '/$defs/apiRequestBody/properties/keys/items/properties/type/enum', 'API_JSON_VALUE_TYPES'),
  // ARR-1: 一覧の鍵の要素の型の集合。
  controlMapping('candidate', '/$defs/apiRequestBody/properties/keys/items/properties/elements/properties/types/items/enum', 'API_JSON_VALUE_TYPES'),
  // ARR-3: 一覧の位置ごとの情報の、要素の型。
  controlMapping('candidate', '/$defs/apiRequestBody/properties/keys/items/properties/elements/properties/positions/items/properties/type/enum', 'API_JSON_VALUE_TYPES'),
  // ARR-5: object の行の中の鍵の、値の型。
  controlMapping('candidate', '/$defs/apiRequestBody/properties/keys/items/properties/elements/properties/positions/items/properties/keys/items/properties/type/enum', 'API_JSON_VALUE_TYPES'),
  // T28a: シナリオと承認の記録（Task 28 の設計書 4.1）。値の一覧は `src/control/approval/scenario-contracts.ts`（enctype は候補の契約の一覧）。
  // 承認の記録の種類と承認者は分岐の const なので、`tests/unit/approval-schemas.test.ts` で確かめる。
  controlMapping('scenario', '/properties/kind/enum', 'SCENARIO_KINDS'),
  controlMapping('scenario', '/$defs/request/properties/methodOverride/anyOf/0/enum', 'SCENARIO_METHOD_OVERRIDES'),
  controlMapping('scenario', '/$defs/request/properties/enctype/enum', 'FORM_ENCTYPES'),
  // T38b（Task 38 の設計書 3.2）: 送り方と API の指定（値の一覧は `scenario-contracts.ts` と probe の型の契約 `src/core/api-request-shape.ts`）。
  controlMapping('scenario', '/properties/transport/enum', 'SCENARIO_TRANSPORTS'),
  // PL-6a: 検証の指定の結果の判定のしかたの印。
  controlMapping('scenario', '/$defs/verification/properties/resultJudgement/anyOf/0/enum', 'SCENARIO_RESULT_JUDGEMENTS'),
  controlMapping('scenario', '/$defs/apiJsonType/enum', 'API_JSON_VALUE_TYPES'),
  // T38R2-fix（M-2）: 送る鍵の欄の型（`SCENARIO_API_FIELD_JSON_TYPES` の欄の型）。
  controlMapping('scenario', '/$defs/apiFieldType/enum', 'SCENARIO_API_FIELD_TYPES'),
  controlMapping('scenario', '/$defs/apiRequest/properties/method/enum', 'SCENARIO_API_METHODS'),
  controlMapping('scenario', '/$defs/apiRequest/properties/queryNames/items/enum', 'API_SELECTION_QUERY_NAMES'),
  controlMapping('scenario', '/$defs/apiRequest/properties/prefer/items/enum', 'API_PREFER_SHAPES'),
  controlMapping('scenario', '/$defs/api/properties/recordId/anyOf/0/properties/source/enum', 'SCENARIO_API_RECORD_ID_SOURCES'),
  // ARR-2: ページが決める一覧の鍵の、承認した要素の型の集合（scalar の型）。
  controlMapping('scenario', '/$defs/api/properties/pageKeys/items/properties/elements/properties/types/items/enum', 'JSON_SCALAR_VALUE_TYPES'),
  // ARR-3: 欄の一覧の鍵の、位置ごとの役（owner は `src/core/api-request-shape.ts`）。
  controlMapping('scenario', '/$defs/apiKeyField/properties/positions/items/enum', 'API_ARRAY_FIELD_POSITIONS'),
  // ARR-5: object の行の中の鍵の欄の、行ごとの中の鍵の役。
  controlMapping('scenario', '/$defs/apiKeyField/properties/rows/items/items/properties/role/enum', 'API_ARRAY_FIELD_POSITIONS'),
  controlMapping('approval-receipt', '/$defs/revocation/properties/reason/enum', 'REVOCATION_REASONS'),
  // T29a: 入力の規則の集まり（Task 29 の設計書 4.1）。値の一覧は `src/control/data-rules/rule-contracts.ts`。欄どうしの関係の種類は分岐の const
  // なので、`tests/unit/data-rule-contracts.test.ts` で確かめる。
  // FM2c: 版 2 が今の値の一覧（LG-3: 版 1 のスキーマと、その写しの一覧は捨てた）。
  controlMapping('data-rule-v2', '/$defs/fieldRule/properties/semanticKind/enum', 'SEMANTIC_KINDS'),
  controlMapping('data-rule-v2', '/$defs/fieldRule/properties/method/enum', 'GENERATION_METHODS'),
  controlMapping('data-rule-v2', '/$defs/origin/enum', 'RULE_ORIGINS'),
  controlMapping('data-rule-v2', '/$defs/fieldRule/allOf/1/then/properties/method/enum', 'INFERRED_RULE_GENERATION_METHODS'),
  // T34a: 認証の設定の版 3（Task 34 の設計書 3.2）。値の一覧は `src/control/auth/auth-setup-contracts.ts`。
  controlMapping('auth-setup-v3', '/properties/loginTransport/enum', 'LOGIN_TRANSPORTS'),
  controlMapping('auth-setup-v3', '/properties/loginSideRequests/items/properties/method/enum', 'LOGIN_SIDE_REQUEST_METHODS'),
  // T35a: 監査の段の読み取りの手続きの呼び出しの method（`POST` だけ）。
  controlMapping('auth-setup-v3', '/properties/auditReadRequests/items/properties/method/enum', 'AUDIT_READ_REQUEST_METHODS'),
  // T43d（Task 43 の設計書 4.4）: ログインの段の止めた行の query の値を残す名前と、ログインの段の観察（成功の画面のセレクタの案の種類とログアウトの語）。
  // 値の一覧は `src/discovery/login-observation.ts` と `src/discovery/classification-words.ts`。
  controlMapping('worker-message', '/$defs/loginStageBlockedRequests/properties/requests/items/properties/query/properties/values/items/properties/name/enum',
    'LOGIN_OBSERVED_QUERY_VALUE_NAMES'),
  controlMapping('worker-message', '/$defs/loginObservation/properties/successSelector/properties/kind/enum', 'SUCCESS_SELECTOR_CANDIDATE_KINDS'),
  // T43R-fix の C-1 (b): ログアウトの要素だけになったので、語は必ずある（`null` を持たない）。
  controlMapping('worker-message', '/$defs/loginObservation/properties/successSelector/properties/logoutWord/enum', 'DISCOVERY_LOGOUT_WORDS'),
  // DEF-139: ログインの段の状態の名前の記録の結果（値の一覧は `src/control/auth/authenticated-state.ts`。IPC の側の名前で写す）。
  controlMapping('worker-message', '/$defs/loginStateNameOutcome/enum', 'WORKER_LOGIN_STATE_NAME_OUTCOMES'),
  // AS-b: 監査の段の送信の扱い（`START` の項目と、プロファイルの設定の保存の入力）。値の一覧は `src/core/audit-send-policy.ts`。
  controlMapping('worker-message', '/$defs/start/properties/auditSendPolicy/enum', 'AUDIT_SEND_POLICIES'),
  controlMapping('ui-profile-display-settings', '/properties/auditSendPolicy/enum', 'AUDIT_SEND_POLICIES'),
  // WSO: 点検の開始の範囲（値の一覧は `src/core/audit-page-scope.ts`）。
  controlMapping('ui-audit-job-start', '/properties/scope/enum', 'AUDIT_PAGE_SCOPE_KINDS'),
  // FM2d: まとめて実行の段の種類、次の段の種類、段の未完了の理由のコード（値の一覧は `src/control/worker-protocol.ts`。理由のコードは core の一覧の写し名）。
  controlMapping('worker-message', '/$defs/chainStageKind/enum', 'WORKER_CHAIN_STAGE_KINDS'),
  controlMapping('worker-message', '/$defs/nextStage/properties/jobKind/enum', 'WORKER_NEXT_STAGE_JOB_KINDS'),
  // DEF-200: ログインし直す段の種類。
  controlMapping('worker-message', '/$defs/reloginStage/properties/jobKind/enum', 'WORKER_RELOGIN_STAGE_JOB_KINDS'),
  controlMapping('worker-message', '/$defs/finished/properties/incompleteReasonCodes/items/enum', 'WORKER_INCOMPLETE_REASON_CODES'),
  // RCA-6: 検索の確かめの組の文字の値（値の一覧は `src/discovery/search-check-text-values.ts`）。
  controlMapping('worker-message', '/$defs/startSearchCheck/oneOf/1/properties/text/enum', 'SEARCH_CHECK_TEXT_VALUES'),
]);

const controlExports: Readonly<Record<string, unknown>> = Object.freeze({
  ...controlContracts,
  ...searchCheckTextValues,
  ...authSetupContracts,
  ...workerProtocol,
  ...credentialStore,
  ...automatedLoginResults,
  ...discoveryCandidateContracts,
  ...discoveryClassificationWords,
  // T37c: 送らずに観察する probe の結果と型の値の一覧。
  ...submissionProbeContracts,
  ...apiShapeClassification,
  ...apiRequestShape,
  ...scenarioContracts,
  ...dataRuleContracts,
  // T43d: ログインの段の観察の値の一覧。
  ...loginObservation,
  // AS-b: 監査の段の送信の扱い（owner は `src/core/audit-send-policy.ts`。名前を指定して足す）。
  AUDIT_SEND_POLICIES,
  // ARR-2: ページが決める一覧の鍵の要素の型（scalar の型。owner は `src/core/json-value.ts`。名前を指定して足す）。
  JSON_SCALAR_VALUE_TYPES,
  // WSO: 点検の範囲（owner は `src/core/audit-page-scope.ts`。名前を指定して足す）。
  AUDIT_PAGE_SCOPE_KINDS,
});

const controlMappingKey = (schema: string, pointer: string): string => mappingKey(`control/${schema}`, pointer);

// Control のスキーマのファイルも、ここで1回だけ読み、各検査で共有する。
const controlSchemas = new Map<string, unknown>();

beforeAll(() => {
  const directory = resolve(process.cwd(), 'schemas', 'control');
  for (const fileName of readdirSync(directory)) {
    const match = /^(.+)\.schema\.json$/u.exec(fileName);
    if (match?.[1] !== undefined) {
      controlSchemas.set(match[1], JSON.parse(readFileSync(resolve(directory, fileName), 'utf8')) as unknown);
    }
  }
});

describe('T22a: control schema enums and the src/control value arrays', () => {
  it('reads every control schema that the mapping table refers to', () => {
    // T23f: ローカルの管理画面の Server Function の入力のスキーマ（enum を持たない）。
    expect([...controlSchemas.keys()].sort()).toEqual([
      // T28a: 承認の記録（Task 28 の設計書 4.1。enum は上の対応表。分岐の const と上限の一致は `approval-schemas.test.ts`）。
      'approval-receipt',
      // T34a: 認証の設定の版 3（Task 34 の設計書 3.2。enum は上の対応表。上限と名前つきの定数の一致は `control-auth-setup.test.ts`。LG-3b: 版 1 の
      // `auth-setup` と版 2 の `auth-setup-v2` は捨てた）。
      'auth-setup-v3',
      // T27a: 発見の候補（Task 27 の設計書 4.1。enum は上の対応表。上限と名前つきの定数の一致は `discovery-candidate-schema.test.ts`）。
      'candidate',
      // T26a: 資格情報のファイル（Task 26 の設計書 4.1。enum は上の対応表の `lastChangeKind`）。
      'credential-file',
      // T29a・FM2c: 入力の規則の集まりの版 2（手動の操作を減らす設計書 3A.3。enum は上の対応表。上限と分岐の const の一致は
      // `data-rule-contracts.test.ts`。LG-3: 版 1 の `data-rule` は捨てた）。
      'data-rule-v2',
      'profile',
      // T27c: READ の確かめの定義（Task 27 の設計書 4.5。期待の種類は分岐の const。種類と上限の一致は `read-check-contracts.test.ts`）。
      'read-check-definition',
      // T28a: シナリオの版（Task 28 の設計書 4.1。enum は上の対応表。上限と名前つきの定数の一致は `approval-schemas.test.ts`）。
      'scenario',
      // T24f: 画面の監査のジョブの Server Function の入力（Task 24 の設計書 4.8。enum を持たない）。
      'ui-audit-job-key',
      'ui-audit-job-start',
      'ui-audit-job-stop',
      // MI-F3: 画面の監査の開始の画面から、認証の設定の読まないパスだけを替えて保存する Server Function の入力（入力を極限まで減らす設計書 4.3。enum を持たない）。
      'ui-auth-setup-excluded-paths-save',
      // T43d: 画面の認証の設定とプロファイルのまとめて保存の Server Function の入力（Task 43 の設計書 4.4。enum を持たない）。
      'ui-auth-setup-profile-save',
      // T25e: 画面の認証の設定の保存の Server Function の入力（Task 25 の設計書 4.5。enum を持たない）。
      'ui-auth-setup-save',
      // FM2e: 画面の 1 回の操作で自動ログインの設定を終える Server Function の入力（手を減らす段 2 の設計書 3A.4。enum を持たない）。
      'ui-automated-login-setup',
      // T26e: 画面の資格情報の登録・変更・入れ直しと、ログインの検証の開始の Server Function の入力（Task 26 の設計書 4.2、4.6。enum を持たない）。
      'ui-credential-change',
      'ui-credential-register',
      'ui-credential-replace',
      // T27f: 画面の操作の候補の発見と READ の確かめの Server Function の入力（Task 27 の設計書 4.7。enum を持たない）。
      'ui-discovery-start',
      // T43c: 画面の入口の確かめの開始の Server Function の入力（Task 43 の設計書 4.3。enum を持たない）。
      'ui-entry-check-start',
      // FM-1: 画面のログインの段の表の 1 行の「登録する」の Server Function の入力（手動の操作を減らす設計書 2.1。enum を持たない）。
      'ui-login-stage-row-key',
      'ui-login-stage-row-register',
      'ui-profile-create',
      // DN-1: 画面のサイトの画面に出す名前の保存の Server Function の入力（プロファイルの表示名の設計書 2 章。enum を持たない）。
      'ui-profile-display-name',
      // FM-1: 画面のプロファイルの表示の設定の保存の Server Function の入力（手動の操作を減らす設計書 2.2。enum を持たない）。
      'ui-profile-display-settings',
      'ui-profile-key',
      'ui-profile-retire',
      'ui-profile-update',
      'ui-read-check-cancel',
      'ui-read-check-create',
      'ui-read-check-start',
      'ui-read-check-update',
      // FM2b: 画面のシナリオの下書きをボタン 1 回で作る Server Function の入力（手を減らす段 2 の設計書 3A.2。enum を持たない）。
      'ui-scenario-auto-draft',
      // T28e: 画面のシナリオの Server Function の入力（Task 28 の設計書 4.6。enum を持たない）。SPEC-4: 作成・変更・承認・撤回の入力は捨てた。
      'ui-scenario-key',
      'ui-target-config',
      // T44d: 画面のプロファイルの負荷の値（ページの上限・時間の上限・読み込みの間隔）の確かめと保存の Server Function の入力（enum を持たない）。
      'ui-target-crawl-limits',
      // OP-2: 画面の「登録・更新を試せる画面」の一覧のチェックの保存の Server Function の入力（enum を持たない）。
      'ui-write-screen-check',
      // T24d: IPC のメッセージ（Task 24 の設計書 4.3）。
      'worker-message',
    ]);
  });

  it('has no duplicate row in the control mapping table', () => {
    const keys = CONTROL_ENUM_MAPPINGS.map((row) => controlMappingKey(row.schema, row.pointer));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(CONTROL_ENUM_MAPPINGS.map((row) => [controlMappingKey(row.schema, row.pointer), row] as const))(
    'matches %s with the frozen src/control array',
    (_key, row) => {
      const values = controlExports[row.controlArray];
      expect(Array.isArray(values), `${row.controlArray} is not exported from src/control as an array`).toBe(true);
      expect(Object.isFrozen(values), `${row.controlArray} is not frozen`).toBe(true);
      expect(resolvePointer(controlSchemas.get(row.schema), row.pointer)).toEqual(values);
    },
  );

  it('maps every enum found in the control schemas (no enum outside the control mapping table)', () => {
    const found: string[] = [];
    for (const [name, schema] of controlSchemas) {
      const pointers: string[] = [];
      collectEnumPointers(schema, '', pointers);
      found.push(...pointers.map((pointer) => controlMappingKey(name, pointer)));
    }
    const mapped = new Set(CONTROL_ENUM_MAPPINGS.map((row) => controlMappingKey(row.schema, row.pointer)));

    expect(found.filter((key) => !mapped.has(key))).toEqual([]);
    expect([...mapped].filter((key) => !found.includes(key))).toEqual([]);
  });
});

// Evidence の ID の接頭辞の owner は `src/core/ids.ts`（`createEvidenceId`）。スキーマの Evidence の各分岐（`oneOf`）の
// `evidenceId` の pattern は、その種類の接頭辞に限る（R''2 の m2）。接頭辞は、実行時に `createEvidenceId` から読む。
describe('F13 m2: evidenceId prefix of each Evidence branch and src/core/ids.ts', () => {
  const evidenceIdPrefix = (type: contracts.EvidenceType): string => {
    const sample = createEvidenceId(type, 0);
    return sample.slice(0, sample.lastIndexOf('-') + 1);
  };

  it.each([...contracts.EVIDENCE_TYPES])('limits the evidenceId pattern of the %s branch to its createEvidenceId prefix', (type) => {
    const branches = resolvePointer(schemas.get('page'), '/$defs/evidence/oneOf');
    expect(Array.isArray(branches)).toBe(true);
    const matching = (branches as readonly unknown[]).filter((branch) => resolvePointer(branch, '/properties/type/const') === type);
    expect(matching).toHaveLength(1);

    const prefix = evidenceIdPrefix(type);
    expect(prefix).toMatch(/^EV-[A-Z0-9_]+-$/u);
    expect(resolvePointer(matching[0], '/properties/evidenceId/pattern')).toBe(`^${prefix}[0-9]{6,}$`);
  });

  it('gives every Evidence type a different prefix', () => {
    const prefixes = contracts.EVIDENCE_TYPES.map(evidenceIdPrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

// CCX-28（T31f の共通化の候補 3）: 登録の ID として使える形（`src/control/actions/action-outcome.ts` の `SAFE_RECORD_ID_PATTERN`。L12b で長さの
// 上限は撤廃した。`isUsableRecordId` の判定そのもの）と、スキーマの対象のレコードの ID の対応表。成果物のスキーマ（`schemas/`）と
// Control のスキーマ（`schemas/control/`）の両方を見る。同じパターンの項目をスキーマに増やしたら、この表に 1 行を加える。対応表にない項目があれば、
// このテストが失敗する。
interface RecordIdShapeMapping {
  /** `schemas/` からのスキーマのファイルの path。 */
  readonly file: string;
  /** 項目を指す JSON Pointer（RFC 6901）。 */
  readonly pointer: string;
}

const RECORD_ID_SHAPE_MAPPINGS: readonly RecordIdShapeMapping[] = Object.freeze([
  // T31f: 書き込みの記録の UPDATE の対象の ID。
  { file: 'action-run.schema.json', pointer: '/properties/update/properties/targetRecordId' },
  // T31f: `START` の書き込みの指定の、UPDATE の対象の ID。
  { file: 'control/worker-message.schema.json', pointer: '/$defs/startWrite/properties/update/properties/targetRecordId' },
]);

/** スキーマの中の、`pattern` が登録の ID の形のパターンと同じ項目の JSON Pointer を集める。 */
function collectRecordIdShapePointers(node: unknown, pointer: string, found: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectRecordIdShapePointers(item, `${pointer}/${index}`, found));
    return;
  }
  if (typeof node !== 'object' || node === null) {
    return;
  }
  if ((node as Record<string, unknown>)['pattern'] === SAFE_RECORD_ID_PATTERN.source) {
    found.push(pointer);
  }
  for (const [key, value] of Object.entries(node)) {
    collectRecordIdShapePointers(value, `${pointer}/${escapePointerToken(key)}`, found);
  }
}

/** `schemas/` と `schemas/control/` のスキーマ（`schemas/` からの path → 中身）。 */
const readRecordIdShapeSchemas = (): ReadonlyMap<string, unknown> => {
  const files = new Map<string, unknown>();
  for (const directory of ['', 'control']) {
    const base = resolve(process.cwd(), 'schemas', directory);
    for (const fileName of readdirSync(base).filter((name) => name.endsWith('.schema.json'))) {
      files.set(directory === '' ? fileName : `${directory}/${fileName}`, JSON.parse(readFileSync(resolve(base, fileName), 'utf8')) as unknown);
    }
  }
  return files;
};

describe('CCX-28: the record id shape in the schemas and the usable record id', () => {
  it.each(RECORD_ID_SHAPE_MAPPINGS.map((row) => [`${row.file}#${row.pointer}`, row] as const))(
    'matches %s with SAFE_RECORD_ID_PATTERN and no length limit',
    (_key, row) => {
      const node = resolvePointer(readRecordIdShapeSchemas().get(row.file), row.pointer) as Record<string, unknown> | undefined;
      expect(node?.['type']).toBe('string');
      expect(node?.['pattern']).toBe(SAFE_RECORD_ID_PATTERN.source);
      // L12b（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6.2。設計者の判断 2）: 長さの上限（前は `MAX_SAFE_RECORD_ID_LENGTH`）は撤廃した。
      expect(node?.['maxLength']).toBeUndefined();
      expect(node?.['minLength']).toBe(1);
    },
  );

  it('maps every property with the record id pattern in the schemas (no copy outside the mapping table)', () => {
    const found: string[] = [];
    for (const [file, schema] of readRecordIdShapeSchemas()) {
      const pointers: string[] = [];
      collectRecordIdShapePointers(schema, '', pointers);
      found.push(...pointers.map((pointer) => `${file}#${pointer}`));
    }
    expect(found.sort()).toEqual(RECORD_ID_SHAPE_MAPPINGS.map((row) => `${row.file}#${row.pointer}`).sort());
  });
});
