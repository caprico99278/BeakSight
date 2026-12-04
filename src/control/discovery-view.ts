// 操作の候補の発見と READ の確かめの、画面（`apps/local-ui/`）に要る型と閉じた一覧と純粋な部品を、`src/discovery/` から公開し直す 1 か所
// （Task 27 の設計書 4.7。T27f）。
// - 画面のコードは `src/discovery/` を直接 import できない（`tests/architecture/local-ui-boundary.test.ts` の (f)）。画面は、ここから型と値を
//   読む（書き写さない）。意味の owner は、それぞれの `src/discovery/` のファイルのまま（ここは名前を公開し直すだけで、判断を持たない）。
// - 公開するのは、純粋な契約（候補の契約、READ の確かめの契約、成果物 `discovery.json`・`read-evidence.json` の形）と、成果物を読む純粋な関数
//   だけ。ブラウザの部品（probe、listener、落ち着きの待ち、READ の実行）は公開しない。
// - Q32b（F-04）: 公開し直すのは、画面のコードと `src/` のほかの所が実際にここから取り込む名前だけ。使う所のなくなった名前は消す。
// - ブラウザ側の画面のコードは、ここから型だけを import する（値はサーバの Server Function が返す）。

export { FIELD_CONSTRAINT_NAMES } from '../discovery/candidate-contracts.js';
export type {
  CandidateClassification,
  CandidateField,
  CandidateFieldTag,
  CandidateFieldType,
  CandidateKind,
  CandidateReasonCode,
  DiscoveryCandidate,
  FieldConstraintName,
  FormEnctype,
  FormMethod,
  IncompleteReason,
  ListenerKind,
  MethodOverride,
} from '../discovery/candidate-contracts.js';

export {
  // OP-2 の修正の 1 回目（判断 2）: 一覧の行の名前（読んだ画面の見出し → 題）。
  discoveryPageScreenNameOf,
  discoverySummaryOf,
} from '../discovery/discovery-result.js';
export type {
  DiscoveryDocument,
  DiscoveryEndReason,
  // DEF-144: 外部スキームで押さなかった候補の数と、読み込み直した画面の数（ジョブの画面が出す）。
  DiscoveryExternalSchemeProbes,
  DiscoveryUnreadReason,
} from '../discovery/discovery-result.js';

export {
  READ_CHECK_EXPECTATION_KINDS,
  isSendableReadCheckParameter,
  // T37d（Task 37 の設計書 3.5）: 定義の対象の種類（URL-LEN: 画面の path の上限は撤廃した）。
  READ_CHECK_TARGET_KINDS,
  readCheckTargetKindOf,
} from '../discovery/read-check-contracts.js';
export type {
  ReadCheckDefinition,
  ReadCheckExpectation,
  ReadCheckExpectationKind,
  ReadCheckResult,
  ReadCheckTargetKind,
} from '../discovery/read-check-contracts.js';

export type {
  ReadCheckDetail,
  ReadCheckEndReason,
  ReadEvidenceDocument,
  ReadExpectationEvidence,
  ReadExpectationResult,
  ReadExpectationUndeterminedReason,
  ReadRowSource,
} from '../discovery/read-check-evaluation.js';

// RCA-8（検索の確かめの設計書 2.4）: 検索の確かめの結果の見せ方の材料（ためした数と、開けなかった検索の一覧）。
export { searchCheckOutcomeOf } from '../discovery/search-check-results.js';
export type { SearchCheckErrorItem, SearchCheckOutcome } from '../discovery/search-check-results.js';

// T37c（Task 37 の設計書 3.4、3.6）: 送らずに観察する probe の結果の契約（結果と理由と、結果の形）。
export type {
  SubmissionProbeReason,
  SubmissionProbeRecord,
  SubmissionProbeResult,
} from '../discovery/submission-probe-contracts.js';

