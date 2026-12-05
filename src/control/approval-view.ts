// シナリオの承認の、画面（`apps/local-ui/`）に要る型と閉じた一覧と読み出し・書き込みの口を、`src/control/approval/` から公開し直す 1 か所
// （Task 28 の設計書 4.6。T28e）。手本は `src/control/discovery-view.ts`。
// - 画面のコードは `src/control/approval/` を直接 import しない（`tests/architecture/local-ui-boundary.test.ts` の (j)）。画面は、ここから型と値を
//   読む（書き写さない）。意味の owner は、それぞれの `src/control/approval/` のファイルのまま（ここは名前を公開し直すだけで、判断を持たない）。
// - 公開しないもの（`tests/architecture/approval-ssot.test.ts` の (d)）: 承認の期限の 1 日の長さ（期限の計算は `approval-validity.ts` だけが使う。
//   T28a の Gate (b)）、実行の許可の発行・消費・確かめ直しと予約の状態の変更（ジョブの管理が書き込みの段の前と書き込みのジョブの中で使う）、入力の
//   規則の参照を付ける口（Task 29）。
// - T30g（Task 30 の設計書 3 章、T30g の Blocker の判断（案 A））で実行の許可の発行（`issueExecutionGrant`）を公開したが、SPEC-4 で書き込みの開始の
//   画面を外したので、公開しない名前に戻した（Gate `approval-ssot` の (d)）。検証の指定の未指定の項目の判定（`missingVerificationItemsOf`）は、
//   画面の入力と表示のために公開する。
// - Q32b（F-04）: 公開し直すのは、画面のコードと `src/` のほかの所が実際にここから取り込む名前だけ。使う所のなくなった名前は消す。
// - 値（関数と閉じた一覧）は、画面のサーバ（`apps/local-ui/src/server/`）だけが読む。ブラウザ側の画面のコードは、ここから型だけを import する
//   （値はサーバの Server Function が返す。ここから読み込む部品は Node の部品を使う）。

export {
  SCENARIO_KINDS,
  SIDE_EFFECT_CONFIRMATIONS,
  WRITE_AUDIT_MODE,
  // CC-106（FM2b）: シナリオの種類の値の名前つきの定数（画面のサーバに `'CREATE' satisfies ScenarioKind` を書き写さない）。
  CREATE_SCENARIO_KIND,
  UPDATE_SCENARIO_KIND,
  // FM2R の Minor 13: 下書きの状態の名前つきの定数。
  DRAFT_SCENARIO_STATE,
  // T40R-fix-B（M-2）: 送り方の値の名前つきの定数（画面のサーバが使う）。
  API_SCENARIO_TRANSPORT,
  FORM_SCENARIO_TRANSPORT,
  // T31h-1: UPDATE の指定の path の型の、レコードの ID の区切りの印（画面に `'{id}'` を書き写さない）。
  RECORD_ID_PLACEHOLDER,
  // T38c: 送り方（API のシナリオの要求の型の要約を出す）。
  scenarioTransportOf,
  // DEF-147: API のシナリオの公開の状態にあたる鍵（承認の画面と作成の画面の注意の印）。
  scenarioApiPublicationStateKeysOf,
  // OP-2: 更新のシナリオの台帳（チェックの保存が、画面の登録と更新を結ぶ）。
  updateLedgerScenarioIdOf,
} from './approval/scenario-contracts.js';
export type {
  ApprovalReceiptKind,
  InputRuleReference,
  ReadCheckReference,
  RevocationReason,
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
  ScenarioVerification,
  ScenarioVerificationItem,
  // PL-6a: 検証の指定の ID の取り方。
  ScenarioVerificationRecordId,
  VerificationExpectation,
  // T38c: API のシナリオの指定（承認の画面の型の要約）。
  ScenarioApiSpec,
  ScenarioTransport,
} from './approval/scenario-contracts.js';

export {
  missingVerificationItemsOf,
  // T40a-fix: 送り方ごとの、検証の指定で求める項目（画面の表示も同じ一覧に従う）。
  requiredVerificationItemsOf,
  validateScenarioDraft,
} from './approval/scenario-policy.js';
export type { ScenarioDraftContext, ScenarioDraftRejectionReason } from './approval/scenario-policy.js';

// FM2a（手を減らす段 2 の設計書 3A.2 の「共通化」）: API のシナリオの下書きの案（作成の画面と自動の下書きが共用する純粋な部品）。
export {
  apiScenarioFormOf,
  // LU-13 fix round 1（D3）: サイトの画面の一覧が、名前のない開き手だけの更新の画面を見分ける。
  isUnnamedOpenerUpdateOf,
} from './approval/api-scenario-draft.js';
export type { ApiScenarioLedgerOption } from './approval/api-scenario-draft.js';

// FM2b（手を減らす段 2 の設計書 3A.2。案 2）: シナリオの下書きをボタン 1 回で作る決まり（作る順、`recordId.key` の推し、台帳の結び付けの判定、照合の READ の
// 推し、既にあるものの判定、表示のときの推測の項目の求め直し）と、案の出どころの印の根拠と出どころ。
export {
  apiAutoDraftPlanOf,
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
  AutoDraftReadCheckFact,
  AutoDraftReadCheckOutcome,
  AutoDraftScenarioFact,
  AutoDraftUpdatePlan,
  AutoDraftUpdateResultStatus,
} from './approval/api-scenario-autodraft.js';
export type { DraftValue, DraftValueGround, DraftValueOrigin } from './approval/draft-value-origin.js';

// PL-6b（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8 章、8.1）: フォームの形の自動の下書き、API の形と共通の決まり、書き換えの検証の指定の台帳からの写し。
export { formRecordIdFromUpdateOf, formAnswerReadChoiceOf, formAnswerReadVerificationOf, formAutoDraftPlanOf } from './approval/form-scenario-autodraft.js';
export type { FormAutoDraftCreatePlan, FormAutoDraftGap, FormAutoDraftUpdatePlan } from './approval/form-scenario-autodraft.js';
export {
  // OP-F（M-3）: 行の「知らせを送ることがある」の 1 行と、更新の知らせをチェックが確かめたかの判定（1 か所）。
  updateNotifyConfirmedByCheckOf,
  writeScreenMayNotifyOf,
  // DEF-358: 一覧の行の鍵（1 か所）。
  writeScreenRowKeyOf,
} from './approval/autodraft-shared.js';
export type { UpdateVerificationCopyUnavailableReason } from './approval/update-verification-copy.js';

// DEF-356・DEF-357: 最後の発見で確かめられなかっただけの承認は、取り消さない（一覧の行と、まとめて実行の始めの守りが使う）。
export { isApprovalOnlyNotSeen } from './approval/approval-validity.js';
export type { ApprovalInvalidityReason, ApprovalValidity } from './approval/approval-validity.js';

export type { ApprovalDigestItem } from './approval/approval-digest.js';

export {
  createScenarioUnlessSameCandidate,
  listScenarios,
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
  readUsedCumulativeWrites,
  // PL-6b: 照合の専用の印で参照される READ の定義（フォームの形の自動の下書きが、同じ照合の専用の定義を使い回すかの判定に使う）。
  readVerificationOnlyReadCheckIds,
  revokeScenarioApproval,
  updateScenario,
} from './approval/scenario-store.js';
export type {
  ApprovalExternalFacts,
  ScenarioApprovalStatus,
  ScenarioStoreRejectionReason,
  ScenarioView,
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
export type { UpdateAutoDraftFacts, UpdateAutoDraftOutcome } from './approval/update-autodraft.js';
// Q19b（D-02）: 一覧の行のもとと行のチェックの状態、一覧でチェックした行が持つ承認（画面のサーバとジョブの管理が共有する 1 か所）。
export {
  VERIFICATION_SPEC_MISSING_ROW_REASON,
  boundUpdatesOf,
  checkedApprovalsOf,
  verificationMissingOf,
  writeScreenBasesOf,
  writeScreenRowsOf,
} from './approval/write-screen-listing.js';
export type { ApprovalStanding, CheckedApprovals, WriteScreenBasis, WriteScreenRowFacts, WriteScreenRowState } from './approval/write-screen-listing.js';
