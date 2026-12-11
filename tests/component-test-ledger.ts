/**
 * SLIM-1: 部品と、その振る舞いを確かめるテストの組の台帳（設計書 `doc/design/2026-11-14-beaksight-slim-and-simplify-design.md` 3 章）。
 * - `node tests/run-suite.mjs related` は、ここに載る部品を変えたとき、import のたどりで選ぶ代わりに、ここの組だけを選ぶ。広く import される部品は、
 *   たどるとほぼ全部のテストが選ばれるため。選んだ組は、`tests/suites.ts` の組（速い組・遅い組）に分けて流す。
 * - N15: テストが子の process やパスの文字列で使う部品（伏せる語の検査・起動の部品）は、import のたどりで選べないので、ここに載せる。
 * - 組には、部品の振る舞い（入力と出力）を網羅する単体と、本番の通り道でその部品を使うことの代表の結合（1〜3 ファイル）を書く。
 * - `component` はリポジトリの根からのパス。`/` で終われば、その下の全部。
 * - 部品とテストのファイルが在ること、部品が重ならないことは、Architecture Gate（`tests/architecture/test-suites.test.ts`）が確かめる。
 * このファイルは何も import しない（`node tests/run-suite.mjs` が型の取り除きでそのまま読む）。
 */

/** 台帳の 1 行（部品と、それを確かめるテストのファイル）。 */
export interface ComponentTests {
  readonly component: string;
  readonly tests: readonly string[];
}

export const COMPONENT_TEST_LEDGER: readonly ComponentTests[] = Object.freeze([
  {
    // URL・ヘッダ・記録の値の伏せ字。
    component: 'src/safety/redact.ts',
    tests: [
      'tests/unit/redact.test.ts',
      'tests/unit/redact-url-secrets.test.ts',
      'tests/unit/redact-url-secrets-equivalence.test.ts',
      'tests/unit/recorded-request-url-redaction.test.ts',
      'tests/unit/service-origin-url-redaction.test.ts',
      'tests/unit/secret-query-names.test.ts',
      'tests/unit/secret-name-policies.test.ts',
      'tests/unit/artifact-writer-url-secrets.test.ts',
      'tests/unit/beaksight-block-marks.test.ts',
      'tests/architecture/secret-name-policies.test.ts',
      // 代表の結合: 公開の監査の成果物、認証つきの Run の記録と通知、画面の目印。
      'tests/integration/public-audit-url-values-all-fields.test.ts',
      'tests/integration/authenticated-url-secrets.test.ts',
      'apps/local-ui/tests/login-secret-markers.test.ts',
    ],
  },
  {
    // Run・Finding・ページの契約の型と、閉じた値の一覧。
    component: 'src/core/contracts.ts',
    tests: [
      'tests/unit/core-contracts.test.ts',
      'tests/unit/schema-enum-consistency.test.ts',
      'tests/unit/finding-schema.test.ts',
      'tests/unit/status.test.ts',
      'tests/architecture/semantic-ownership.test.ts',
      'tests/architecture/incomplete-reason-ownership.test.ts',
      // 代表の結合: 同じ process の Run と、ビルドした本物のワーカーの Run（SLIM-GROUP: 前の CLI の `fixture-full-crawl` をまとめた先）。
      'tests/integration/audit-run.test.ts',
      'tests/integration/control-audit-jobs-worker.test.ts',
    ],
  },
  {
    // 利用者に見せる文言（Q59 で表示面ごとのファイルに分けた。入口の `src/presentation/messages.ts` は公開し直すだけ）。
    component: 'src/presentation/messages/',
    tests: [
      'tests/unit/presentation-messages.test.ts',
      'tests/unit/presentation-format.test.ts',
      'tests/unit/html-report.test.ts',
      'tests/unit/cli.test.ts',
      'tests/unit/local-ui-display.test.ts',
      'tests/unit/control-setup-messages.test.ts',
      'tests/architecture/ui-ssot.test.ts',
      'apps/local-ui/tests/plain-safety-text.test.ts',
      'apps/local-ui/tests/job-stop-dialog-text.test.ts',
      // 代表の結合: ビルドした CLI の出力と、画面の表示。
      'tests/integration/cli.test.ts',
      'apps/local-ui/tests/site-screens-ui.test.ts',
    ],
  },
  {
    // N15: Git に載せない語の検査の共通の部品（フックも import して使う）。
    component: 'tools/secret-terms/scan.mjs',
    tests: [
      'tests/unit/secret-terms-scan-text.test.ts',
      'tests/unit/secret-terms-scan-staged.test.ts',
      'tests/unit/secret-terms-scan-push.test.ts',
      'tests/unit/secret-terms-scan-worktree.test.ts',
      'tests/unit/secret-terms-claude-hook-edit.test.ts',
      'tests/unit/secret-terms-claude-hook-list.test.ts',
      'tests/unit/secret-terms-claude-hook-write.test.ts',
    ],
  },
  {
    // N15: Claude Code の書く前のフック（子の process で動かす）。
    component: '.claude/hooks/block-secret-terms.mjs',
    tests: [
      'tests/unit/secret-terms-claude-hook-edit.test.ts',
      'tests/unit/secret-terms-claude-hook-list.test.ts',
      'tests/unit/secret-terms-claude-hook-write.test.ts',
    ],
  },
  {
    // N15: 起動ファイルの本体。
    component: 'tools/launcher/start.mjs',
    tests: ['tests/unit/root-launcher.test.ts', 'tests/architecture/root-launcher-files.test.ts'],
  },
  {
    // N15: Windows の Node の用意。
    component: 'tools/launcher/bootstrap.ps1',
    tests: ['tests/unit/root-launcher-bootstrap.test.ts', 'tests/architecture/root-launcher-files.test.ts'],
  },
  {
    // N15: macOS・Linux の起動ファイル（Node の用意を含む）。
    component: 'beaksight.sh',
    tests: ['tests/unit/root-launcher-bootstrap.test.ts', 'tests/architecture/root-launcher-files.test.ts'],
  },
  {
    // N15: Windows の起動ファイル。
    component: 'BeakSight.cmd',
    tests: ['tests/architecture/root-launcher-files.test.ts'],
  },
  {
    // Q51a: writeRun の 2 回目のページの処理の worker（`page-artifact-workers.ts` がパスで起こす）。
    component: 'src/report/page-artifact-worker.ts',
    tests: ['tests/unit/page-artifact-workers.test.ts', 'tests/unit/artifact-writer.test.ts'],
  },
]);
