// 入力の規則の、画面（`apps/local-ui/`）に要る型と閉じた一覧と判定・生成・読み出し・保存の口を、`src/control/data-rules/` から公開し直す 1 か所
// （Task 29 の設計書 4.4。T29e）。手本は `src/control/approval-view.ts`。
// - 画面のコードは `src/control/data-rules/` を直接 import しない（`tests/architecture/local-ui-boundary.test.ts` の (k)）。意味の owner は、それぞれの
//   `src/control/data-rules/` のファイルのまま（ここは名前を公開し直すだけで、判断を持たない。`tests/architecture/data-rules-boundary.test.ts` の (f)）。
// - 値（関数と閉じた一覧）は、画面のサーバ（`apps/local-ui/src/server/`）だけが読む。ブラウザ側の画面のコードは、ここから型だけを import する。
// - Q32b（F-04）: 公開し直すのは、画面のコードと `src/` のほかの所が実際にここから取り込む名前だけ。使う所のなくなった名前は消す。

export { RULE_SET_SCHEMA_VERSION } from './data-rules/rule-contracts.js';
export type {
  FieldRelationKind,
  FieldRuleProblem,
  FieldRuleStatus,
  GenerationMethod,
  RuleOrigin,
  RuleSetContent,
  RuleSetRevision,
  RuleSource,
  SemanticKind,
} from './data-rules/rule-contracts.js';

export type { ExternalDeliveryKind } from './data-rules/external-delivery-words.js';

// MI-6: 承認の前の画面が、副作用の確認を「承認のときに確認する」前提で判定するための前提の値（判定の owner は field-evaluation.ts）。
export { PRE_APPROVAL_EVALUATION_PREMISE, evaluateRuleSet } from './data-rules/field-evaluation.js';
export type { RuleSetEvaluation } from './data-rules/field-evaluation.js';

// FM2b（手を減らす段 2 の設計書 3A.2）: 照合の READ の期待の欄を、実行のたびに値が変わる欄から推す（許可の発行と同じ値の作り方と判定）。
export { planRuleSet } from './data-rules/field-evaluation.js';
export { uniqueEachRunFieldNamesOf, varyingFieldNamesOf } from './data-rules/varying-values.js';

// FM2c（手動の操作を減らす設計書 3A.3）: 推した規則を保存できる規則の集まりの中身にする部品（下書きの自動の作成（FM2b）と画面が使う）。
export { defaultRangeFieldNamesOf } from './data-rules/rule-set-inference.js';

export { readLatestRuleSet, defaultRuleSetIdOf } from './data-rules/rule-store.js';
export type { RuleSetStoreRejectionReason } from './data-rules/rule-store.js';
