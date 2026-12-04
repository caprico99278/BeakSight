// シナリオの承認の、画面（`apps/local-ui/`）に要る型と閉じた一覧と読み出し・書き込みの口を、`src/control/approval/` から公開し直す 1 か所
// （Task 28 の設計書 4.6。T28e）。手本は `src/control/discovery-view.ts`。
// - 画面のコードは `src/control/approval/` を直接 import しない（`tests/architecture/local-ui-boundary.test.ts` の (j)）。画面は、ここから型と値を
//   読む（書き写さない）。意味の owner は、それぞれの `src/control/approval/` のファイルのまま（ここは名前を公開し直すだけで、判断を持たない）。
// - 公開しないもの（`tests/architecture/approval-ssot.test.ts` の (d)）: 承認の期限の 1 日の長さ（期限の計算は `approval-validity.ts` だけが使う。
//   T28a の Gate (b)）、実行の許可の発行・消費・確かめ直しと予約の状態の変更（ジョブの管理が書き込みの段の前と書き込みのジョブの中で使う）、入力の
//   規則の参照を付ける口（Task 29）。
// - T30g（Task 30 の設計書 3 章、T30g の Blocker の判断（案 A））で実行の許可の発行（`issueExecutionGrant`）を公開したが、SPEC-4 で書き込みの開始の
//   画面を外したので、公開しない名前に戻した（Gate `approval-ssot` の (d)）。検証の指定の閉じた一覧と未指定の項目の判定
//   （`missingVerificationItemsOf`）は、画面の入力と表示のために公開する。
// - 値（関数と閉じた一覧）は、画面のサーバ（`apps/local-ui/src/server/`）だけが読む。ブラウザ側の画面のコードは、ここから型だけを import する
//   （値はサーバの Server Function が返す。ここから読み込む部品は Node の部品を使う）。

export {
  APPROVAL_RECEIPT_KINDS,
  APPROVAL_TTL_DAYS,
  DEFAULT_MAX_CREATES_PER_RUN,
  DEFAULT_MAX_CUMULATIVE_CREATES,
  MIN_APPROVAL_TTL_DAYS,
  MIN_SCENARIO_LIMIT,
  REVOCATION_REASONS,
  SCENARIO_KINDS,
  SCENARIO_STATES,
  SIDE_EFFECT_CONFIRMATIONS,
  WRITE_AUDIT_MODE,
  // CC-106（FM2b）: シナリオの種類の値の名前つきの定数（画面のサーバに `'CREATE' satisfies ScenarioKind` を書き写さない）。
  CREATE_SCENARIO_KIND,
  UPDATE_SCENARIO_KIND,
  // FM2R の Minor 13: 下書きの状態の名前つきの定数。
  DRAFT_SCENARIO_STATE,
  // T30g: 検証の指定の入力と表示（連続の上限の表示は LZ-3c で捨てた）。
  RECORD_ID_SOURCES,
  SCENARIO_VERIFICATION_ITEMS,
  // T40R-fix-B（M-2）: 送り方の値の名前つきの定数（画面のサーバが使う）。
  API_SCENARIO_TRANSPORT,
  FORM_SCENARIO_TRANSPORT,
  VERIFICATION_EXPECTATION_KINDS,
  // T31h-1: UPDATE の指定の path の型の、レコードの ID の区切りの印（画面に `'{id}'` を書き写さない）。
  RECORD_ID_PLACEHOLDER,
  // T38c: 送り方（API のシナリオの要求の型の要約を出す）。
  scenarioTransportOf,
  // T38f: API のシナリオの作成の画面（欄に対応する鍵と欄の識別。T38R-fix の I-1: 索引の鍵と欄の digest と同じ部品）。
  scenarioApiKeyFieldsOfProbe,
  // DEF-147: API のシナリオの公開の状態にあたる鍵（承認の画面と作成の画面の注意の印）。
  scenarioApiPublicationStateKeysOf,
  // OP-2: 更新のシナリオの台帳（チェックの保存が、画面の登録と更新を結ぶ）。
  updateLedgerScenarioIdOf,
} from './approval/scenario-contracts.js';
export type {
  ApprovalBoundFacts,
  ApprovalReceipt,
  ApprovalReceiptKind,
  ApprovalReceiptRecord,
  InputRuleReference,
  ReadCheckReference,
  RevocationReason,
  RevocationReceipt,
  ScenarioKind,
  ScenarioLimits,
  ScenarioRequestShape,
  ScenarioRevision,
  ScenarioState,
  SideEffectConfirmation,
  SideEffectConfirmations,
  // T30g: 検証の指定。
  RecordIdSource,
  ScenarioReadVerification,
  ScenarioRecordIdSpec,
  ScenarioVerification,
  ScenarioVerificationItem,
  // PL-6a: form の登録の ID の取り方と、検証の指定の ID の取り方。
  FormRecordIdSpec,
  ScenarioVerificationRecordId,
  VerificationBinding,
  VerificationExpectation,
  VerificationExpectationKind,
  // T38c: API のシナリオの指定（承認の画面の型の要約）。
  ScenarioApiSpec,
  ScenarioTransport,
  // T38f: 欄の識別。
  ScenarioApiFieldIdentity,
} from './approval/scenario-contracts.js';

export {
  SCENARIO_DRAFT_REJECTION_REASONS,
  // T31R-fix-1 の I-2: 画面の型の選択肢が、台帳の登録の ID の取り方に結び付かない組を外すため（下書きの確かめと同じ判定）。
  isUpdatePathBoundToLedger,
  missingVerificationItemsOf,
  // T40a-fix: 送り方ごとの、検証の指定で求める項目（画面の表示も同じ一覧に従う）。
  requiredVerificationItemsOf,
  unconfirmedSideEffectsOf,
  // MI-6: 4 項目をすべて確かめた副作用の確認（承認のダイアログが入れる値。画面は、承認のときの前提の例に使う）。
  CONFIRMED_SIDE_EFFECTS,
  validateScenarioDraft,
  // T41e-2: その型から API のシナリオを作れない理由（候補の一覧の入口で示す。下書きの確かめと同じ判定）。
  apiScenarioShapeRejectionOf,
  // T41e-3: probe の型の要求の送り先（API の更新の台帳の選択肢を絞る確かめの事実）と、台帳の結び付きの唯一の判定。
  apiRequestTargetOfProbe,
  apiUpdateLedgerBindingRejectionOf,
} from './approval/scenario-policy.js';
export type { ScenarioDraftContext, ScenarioDraftError, ScenarioDraftInput, ScenarioDraftRejectionReason } from './approval/scenario-policy.js';

// FM2a（手を減らす段 2 の設計書 3A.2 の「共通化」）: API のシナリオの下書きの入力と案（作成の画面と自動の下書きが共用する純粋な部品）と、選べるかの
// 確かめの下書きの共用の値（副作用の確認はすべて偽、確かめのためだけの台帳の参照と画面の型、更新の指定の入力で直せる理由、ID の区切りの判定）。
export {
  DRAFT_PROBE_LEDGER_SCENARIO_ID,
  DRAFT_PROBE_PATH_TEMPLATE,
  SCENARIO_UPDATE_INPUT_REASONS,
  UNCONFIRMED_SIDE_EFFECTS,
  apiScenarioFormOf,
  // OP-2: 規則 F で決めた更新の下書きを、自動の下書きが組み立てる。
  apiScenarioDraftInputOf,
  isUsableRecordIdSegment,
  // LU-13 fix round 1（D3）: サイトの画面の一覧が、名前のない開き手だけの更新の画面を見分ける。
  isUnnamedOpenerUpdateOf,
} from './approval/api-scenario-draft.js';
export type {
  ApiScenarioExistingScenario,
  ApiScenarioFormProposal,
  ApiScenarioKeyFieldProposal,
  ApiScenarioLedgerOption,
  ApiScenarioPageKeyProposal,
} from './approval/api-scenario-draft.js';

// FM2b（手を減らす段 2 の設計書 3A.2。案 2）: シナリオの下書きをボタン 1 回で作る決まり（作る順、`recordId.key` の推し、台帳の結び付けの判定、照合の READ の
// 推し、既にあるものの判定、表示のときの推測の項目の求め直し）と、案の出どころの印の根拠と出どころ。
export {
  AUTO_DRAFT_BLOCKERS,
  AUTO_DRAFT_EXPECTATION_OUTCOMES,
  AUTO_DRAFT_INFERRED_ITEMS,
  AUTO_DRAFT_READ_CHECK_OUTCOMES,
  apiAutoDraftPlanOf,
  apiUpdateDraftPresetOf,
  autoDraftBlockerOf,
  autoDraftExpectationStepOf,
  autoDraftInferredItemsOf,
  autoDraftReadCheckChoiceOf,
  autoDraftReadVerificationOf,
  isAutoDraftListPageChoice,
  isSameTableApiUpdateOf,
  sameTableEditPageTemplatesOf,
  autoDraftScenarioIdOf,
} from './approval/api-scenario-autodraft.js';
export type {
  AutoDraftBlocker,
  AutoDraftCreatePlan,
  AutoDraftExpectationOutcome,
  AutoDraftReadCheckChoice,
  AutoDraftInferredItem,
  AutoDraftInferredItemKind,
  AutoDraftPlan,
  AutoDraftReadCheckFact,
  AutoDraftReadCheckOutcome,
  AutoDraftScenarioFact,
  AutoDraftUpdatePlan,
  AutoDraftUpdatePreset,
  AutoDraftUpdateResultStatus,
} from './approval/api-scenario-autodraft.js';
export type { DraftValue, DraftValueGround, DraftValueOrigin } from './approval/draft-value-origin.js';

// PL-6b（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8 章、8.1）: フォームの形の自動の下書き、API の形と共通の決まり、書き換えの検証の指定の台帳からの写し。
export { FORM_AUTO_DRAFT_GAPS, FORM_UNUSABLE_SCREEN_REASONS, formRecordIdOf, formRecordIdFromUpdateOf, formTextFieldNamesOf, formAnswerReadChoiceOf, formAnswerReadVerificationOf, formAutoDraftPlanOf, formCandidateRejectionOf, formScenarioProbeDraftOf, formUpdateDraftPresetOf } from './approval/form-scenario-autodraft.js';
export type { FormAutoDraftCreatePlan, FormAutoDraftGap, FormAutoDraftPlan, FormAutoDraftUpdatePlan, FormAutoDraftUpdatePreset } from './approval/form-scenario-autodraft.js';
export {
  autoDraftRecordIdTemplatesOf,
  autoDraftScreenMayNotifyOf,
  formAutoDraftRowsOf,
  isAutoDraftRecordIdSegment,
  // OP-F（M-3）: 行の「知らせを送ることがある」の 1 行と、更新の知らせをチェックが確かめたかの判定（1 か所）。
  updateNotifyConfirmedByCheckOf,
  writeScreenMayNotifyOf,
  // DEF-358: 一覧の行の鍵（1 か所）。
  writeScreenRowKeyOf,
} from './approval/autodraft-shared.js';
export type { AutoDraftDefinitionFact, FormAutoDraftRow } from './approval/autodraft-shared.js';
export { UPDATE_VERIFICATION_COPY_UNAVAILABLE_REASONS, updateVerificationCopyOf } from './approval/update-verification-copy.js';
export type { UpdateVerificationCopy, UpdateVerificationCopyUnavailableReason } from './approval/update-verification-copy.js';

// DEF-356・DEF-357: 最後の発見で確かめられなかっただけの承認は、取り消さない（一覧の行と、まとめて実行の始めの守りが使う）。
export { APPROVAL_INVALIDITY_REASONS, isApprovalOnlyNotSeen } from './approval/approval-validity.js';
export type { ApprovalInvalidityReason, ApprovalValidity } from './approval/approval-validity.js';

export { APPROVAL_DIGEST_ITEMS, approvalDigestDifferencesOf } from './approval/approval-digest.js';
export type {
  ApprovalDigestDifference,
  ApprovalDigestFacts,
  ApprovalDigestItem,
  ApprovalDigestSubject,
  ApprovalDigestValue,
} from './approval/approval-digest.js';

export {
  COUNTED_WRITE_RESERVATION_STATES,
  EXECUTION_GRANT_REJECTION_REASONS,
  usedCumulativeWrites,
} from './approval/execution-grant.js';
export type { ExecutionGrantRejectionReason } from './approval/execution-grant.js';

export {
  SCENARIO_STORE_REJECTION_REASONS,
  approveScenario,
  createScenarioUnlessSameCandidate,
  listScenarios,
  readApprovalReceipts,
  readScenario,
  readScenarioApprovalStatus,
  readUpdateVerificationRejection,
  readUpdateVerificationRejections,
  scenarioApprovalStatusReader,
  // T38f: 下書きの確かめの文脈（作成の画面が、保存と同じ文脈で選べる項目と候補の誤りを求める）。
  readScenarioDraftContext,
  readScenarioRevisions,
  // T31e: UPDATE の更新の予定のレコードの ID（読むだけ。開始の画面に出し、発行の予定の ID に渡す）。
  readPlannedUpdateTarget,
  // T41e-2: API の UPDATE の台帳の結び付きの誤り（開始の画面。発行の確かめ直しと同じ部品）。
  readApiUpdateLedgerBindingRejection,
  readUsedCumulativeWrites,
  // PL-6b: 照合の専用の印で参照される READ の定義（フォームの形の自動の下書きが、同じ照合の専用の定義を使い回すかの判定に使う）。
  readVerificationOnlyReadCheckIds,
  readWriteReservations,
  revokeScenarioApproval,
  updateScenario,
} from './approval/scenario-store.js';
export type {
  ApprovalExternalFacts,
  ExecutionGrantResult,
  ExecutionGrantView,
  ScenarioApprovalStatus,
  ScenarioRevisionView,
  ScenarioStoreRejectionReason,
  ScenarioStoreResult,
  ScenarioView,
  WriteReservationView,
} from './approval/scenario-store.js';
// OP-2 の修正の 3 回目: 更新の自動の下書きとチェックの範囲の承認（画面のサーバとジョブの管理が共有する 1 か所）。
export {
  apiUpdateAutoDraftOf,
  approveForCheck,
  attachInferredRules,
  autoDraftReadCheckFactsOf,
  autoDraftScenarioFactsOf,
  draftUpdateForCreate,
  formUpdateAutoDraftOf,
  humanRulesAttachedOf,
  replaceHumanRules,
  approveUpdateForChain,
  updateForCreateStateReader,
  updatesToRedraftOf,
} from './approval/update-autodraft.js';
// LU-7 fix round 3: 一覧の行の更新の、台帳の登録の毎回違う欄（開始の画面が、許可の発行と同じ唯一の判定に渡す。LU-8 で公開した読み出し）。
export { readLedgerUniqueEachRunFieldNames } from './approval/scenario-facts.js';
export type { AutoDraftClock, InferredRulesAttachment, UpdateAutoDraftFacts, UpdateAutoDraftOutcome, UpdateForCreateState } from './approval/update-autodraft.js';
