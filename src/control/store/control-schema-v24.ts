// 管理データの版 24 の文（RS1。設計書 `2026-12-10-beaksight-resume-all-stages-design.md` 2 章の D1。止まった連なりの続き）。凍結。
// - 版 24: ジョブの行（`jobs`）に、連なりの ID の列（`chain_id`）を足す。値は連なりの最初の段のジョブの ID（ジョブの ID と同じ形）。まとめて実行の段の
//   ジョブだけが持ち、単独のジョブと前の版の行は NULL。読み書きの持ち主は `src/control/job/job-store.ts`。
// - 走らせるのは版の管理（`migrations.ts` の `runControlMigrations`）だけ（トランザクションの中で、`user_version` と一緒に）。

/** 版 24 の文（作れる順）。 */
const CONTROL_SCHEMA_V24_STATEMENTS: readonly string[] = Object.freeze([
  `ALTER TABLE jobs ADD COLUMN chain_id TEXT
    CHECK (chain_id IS NULL OR (length(chain_id) > 0 AND chain_id NOT GLOB '*[^a-z0-9-]*'))`,
]);

/** 版 24（版と文。凍結）。 */
export const CONTROL_SCHEMA_V24: { readonly version: number; readonly statements: readonly string[] } = Object.freeze({
  version: 24,
  statements: CONTROL_SCHEMA_V24_STATEMENTS,
});
