/**
 * 利用者向けの文言の入口（UI追補設計書 第4章、Task 14〜17 の設計書 6.1.5）。文言そのものは、表示面ごとのファイル `src/presentation/messages/*.ts` が持つ
 * （Q59。監査の A-09）。使う側は、今までどおり、このファイルから import する。
 * - `common.ts`: 表示面をまたぐ部品（観測できなかった値・書式の単位・一覧の書式・画面の区画の名前）。
 * - `rule-findings.ts`: Rule が組む Finding の文。`reasons.ts`: 共通の理由の説明と、次にできること。
 * - `run-summary.ts`: Run の結果のまとめ（CLI・HTML の報告・バンドル・画面が共に使う）。`report.ts`: HTML の報告と書き込みの報告。
 * - `bundle.ts`: ChatGPT 用のバンドル。`cli.ts`: CLI と設定のエラー。`control.ts`: 管理データの準備と保存・サイトの設定・画面の起動。
 * - `local-ui*.ts`: 管理画面（共通・点検の仕事・下調べと読み取りの確かめ・ログイン・書き込み）。
 * - Finding の `message` は Rule が持つ。ここで作り直したり、言い換えたりしない。
 */
export {
  NOT_OBSERVED_TEXT,
  FORMAT_UNIT_TEXT,
  listText,
  truncatedListText,
} from './messages/common.js';
export {
  stressWidthFindingMessageText,
  NOTIFICATION_OVERLAY_TEXT,
  FOCUSED_CONTROL_HIDDEN_TEXT,
  DIALOG_FOCUS_TEXT,
  CONTRAST_RATIO_TEXT,
  FIXED_OVERLAP_TEXT,
  ELEMENT_OVERLAP_TEXT,
  DUPLICATE_PAGE_TITLE_TEXT,
  DISABLED_STATE_TEXT,
  DUPLICATE_ELEMENT_ID_TEXT,
  PERFORMANCE_SINGLE_MEASUREMENT_TEXT,
  FIXED_OVERLAP_READ_TARGET_TEXT,
  FIXED_OCCLUSION_REVEAL_TEXT,
} from './messages/rule-findings.js';
export {
  describeBeakSightBlockRelationReason,
  blockedEventPhaseCountText,
  BEAKSIGHT_BLOCK_RELATION_SUMMARY_TEXT,
  INCOMPLETE_REASON_DESCRIPTIONS,
  BLOCKED_REQUEST_REASON_DESCRIPTIONS,
  describeBlockedRequestReason,
  describeIncompleteReason,
  BEAKSIGHT_INTERNAL_WINDOW_TEXT,
  INCOMPLETE_REASON_NEXT_STEPS,
  nextStepOfIncompleteReason,
  describeIncompleteReasonOf,
  nextStepOfIncompleteReasonOf,
  DESTRUCTIVE_ACTION_SKIPPED_TEXT,
  AI_ACTION_SKIPPED_TEXT,
  INTERACTION_REASON_DESCRIPTIONS,
  describeInteractionReason,
  UNAVAILABLE_INFORMATION_CODES,
  UNAVAILABLE_INFORMATION_TEXT,
} from './messages/reasons.js';
export type { UnavailableInformationCode } from './messages/reasons.js';
export {
  EVIDENCE_SUFFICIENCY_TEXT,
  evidenceSufficiencyEntries,
  RUN_SUMMARY_TEXT,
  PAGE_COVERAGE_ITEMS,
  specifiedLimitText,
  countWithDetailsText,
  countWithPeakPerMinuteText,
  countWithRecentAndPeakPerMinuteText,
  AUDIT_SEND_TEXT,
  MEASUREMENT_TAG_TEXT,
} from './messages/run-summary.js';
export type {
  EvidenceSufficiencyCounts,
  PageCoverageItem,
} from './messages/run-summary.js';
export {
  FINDING_HOLD_REASON_TEXT,
  samenessSummaryText,
  samplingSummaryText,
  templateSummaryText,
  TEMPLATE_SAMPLES_TEXT,
  samenessPageText,
  REPORT_COMPONENT_TEXT,
  ruleVersionText,
  screenshotLinkText,
  screenshotMissingText,
  screenshotStressWidthText,
  screenshotPieceText,
  screenshotOpenedStatePartText,
  findingImageRegionLinkText,
  findingImageRegionPlaceText,
  HTML_REPORT_TEXT,
  severityGroupTotalText,
  userAgentLabelText,
  ordinalText,
  retryAttemptText,
  earlierAttemptRecordText,
  ACTION_REPORT_TEXT,
  KEY_ACTION_TEXT,
  FINDING_UNVERIFIED_NEXT_STEP_TEXT,
  LINK_CHECK_NEXT_STEP_TEXT,
} from './messages/report.js';
export {
  CHATGPT_BUNDLE_GUIDE_TEXT,
} from './messages/bundle.js';
export type {
  BundleGuideFileNames,
} from './messages/bundle.js';
export {
  CONFIG_ERROR_DESCRIPTIONS,
  describeConfigError,
  CLI_COMMAND_DESCRIPTIONS,
  CLI_OPTION_DESCRIPTIONS,
  CLI_TEXT,
  runActiveInOutputDirectoryText,
  unreadableCheckpointText,
  differentConfigRunText,
  versionDifferenceText,
  differentVersionRunText,
  resumingRunText,
  finalizingRunText,
  checkpointStoreFailedText,
  finishedCheckpointCleanupFailedText,
  siteUnavailableStopText,
  siteUnavailableRecheckText,
  siteUnavailableSlowdownText,
  serviceRequestPacingWaitText,
  authSessionLostNoticeText,
  cliFieldText,
  cliCountText,
  progressItemsText,
  labelWithCodeText,
  findingGroupCountsLabelText,
} from './messages/cli.js';
export type {
  ConfigErrorDescriptionKind,
} from './messages/cli.js';
export {
  CONTROL_ENVIRONMENT_FAILURE_DESCRIPTIONS,
  CONTROL_STORE_FAILURE_DESCRIPTIONS,
  PROFILE_SAVE_GUARD_REJECTION_DESCRIPTIONS,
  PROFILE_STORE_REJECTION_DESCRIPTIONS,
  TARGET_SITE_PROBLEM_DESCRIPTIONS,
  TARGET_CONFIG_CREATION_FAILURE_DESCRIPTIONS,
  TARGET_CRAWL_LIMIT_PROBLEM_DESCRIPTIONS,
  TARGET_CRAWL_SAMPLING_PROBLEM_DESCRIPTIONS,
  TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS,
  LOCAL_UI_CRAWL_LIMITS_TEXT,
  SETUP_LOCAL_TEXT,
  LOCAL_UI_GUARD_REJECTION_TEXT,
  LOCAL_UI_CONSOLE_TEXT,
  LOCAL_UI_START_FAILURE_TEXT,
  describeLocalUiStartFailure,
  PROFILE_VALIDATION_ERROR_DESCRIPTIONS,
} from './messages/control.js';
export type {
  ControlReasonText,
  LocalUiStartFailure,
} from './messages/control.js';
export {
  LOCAL_UI_TEXT,
  LOCAL_UI_UNUSABLE_PROFILE_TEXT,
  LOCAL_UI_DISPLAY_SETTINGS_TEXT,
  LOCAL_UI_DISPLAY_NAME_TEXT,
  LOCAL_UI_FRAME_TEXT,
} from './messages/local-ui.js';
export {
  AUDIT_JOB_START_REJECTION_DESCRIPTIONS,
  AUDIT_JOB_STOP_TARGET_NAMES,
  AUDIT_JOB_STOP_DIALOG_BODIES,
  AUDIT_JOB_STOP_REQUESTED_TEXTS,
  AUDIT_JOB_STOP_REJECTION_DESCRIPTIONS,
  AUTHENTICATED_RUN_SECRET_QUERY_PARAMETERS_ACTION,
  AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS,
  LOCAL_UI_JOB_CONSOLE_TEXT,
  LOCAL_UI_JOB_NEXT_STEPS,
  PRECHECK_FAILURE_DETAIL_DESCRIPTIONS,
  LOCAL_UI_JOB_END_TEXT,
  LOCAL_UI_AUDIT_TEXT,
  SEARCH_CHECK_RESULT_TEXT,
  LOCAL_UI_JOB_SUMMARY_TEXT,
  LOCAL_UI_AUDIT_STAGE_TEXT,
  LOCAL_UI_SAFETY_VIOLATION_TEXT,
  LOCAL_UI_EXTERNAL_SCHEME_PROBE_TEXT,
  LOCAL_UI_PAGE_INCOMPLETE_REASON_TEXT,
  JOB_SAFETY_VIOLATION_STAGE_LABELS,
  LOCAL_UI_STAGE_CHAIN_TEXT,
} from './messages/local-ui-jobs.js';
export {
  READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS,
  CANDIDATE_REASON_DESCRIPTIONS,
  DISCOVERY_UNREAD_REASON_LABELS,
  DISCOVERY_INCOMPLETE_REASON_DESCRIPTIONS,
  READ_CHECK_DETAIL_DESCRIPTIONS,
  READ_EXPECTATION_UNDETERMINED_REASON_DESCRIPTIONS,
  READ_ROW_SOURCE_LABELS,
  LOCAL_UI_DISCOVERY_TEXT,
  LOCAL_UI_READ_CHECK_TEXT,
  READ_CHECK_TARGET_KIND_LABELS,
} from './messages/local-ui-discovery.js';
export {
  AUTH_SETUP_VALIDATION_ERROR_DESCRIPTIONS,
  AUTH_SETUP_STORE_REJECTION_DESCRIPTIONS,
  LOCAL_UI_AUTH_TEXT,
  CREDENTIAL_REQUEST_REJECTION_DESCRIPTIONS,
  LOGIN_FORM_INVALID_REASON_DESCRIPTIONS,
  LOCAL_UI_CREDENTIAL_TEXT,
  LOCAL_UI_LOGIN_CHECK_TEXT,
  LOCAL_UI_NEXT_STEP_TEXT,
  LOCAL_UI_SCRIPT_LOGIN_TEXT,
  LOCAL_UI_LOGIN_STAGE_TEXT,
  LOCAL_UI_MANUAL_LOGIN_TEXT,
  LOCAL_UI_LOGIN_OBSERVATION_TEXT,
  LOCAL_UI_AUTOMATED_LOGIN_SETUP_TEXT,
  LOCAL_UI_LOGIN_STAGE_REGISTER_TEXT,
  LOGIN_STAGE_BLOCK_REASON_LABELS,
  LOCAL_UI_SPA_AUDIT_TEXT,
  LOCAL_UI_ENTRY_CHECK_TEXT,
  LOCAL_UI_AUTH_SETUP_PROPOSAL_TEXT,
} from './messages/local-ui-auth.js';
export {
  SCENARIO_DRAFT_REJECTION_DESCRIPTIONS,
  SCENARIO_REQUEST_REJECTION_DESCRIPTIONS,
  LOCAL_UI_SCENARIO_TEXT,
  API_WRITE_INPUT_REASON_DESCRIPTIONS,
  DRAFT_VALUE_TEXT,
  LOCAL_UI_AUTO_DRAFT_TEXT,
  LOCAL_UI_WRITE_TEXT,
  LOCAL_UI_WRITE_REPORT_TEXT,
  LOCAL_UI_LEDGER_TEXT,
  LOCAL_UI_WRITE_STAGE_TEXT,
  LOCAL_UI_WRITE_SCREENS_TEXT,
} from './messages/local-ui-write.js';
