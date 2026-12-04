import { isBothChromiumSelected } from './test-run-environment.js';

/**
 * Q31（F-16）: 2 つの Chromium の組の選び方と回の名前（`tests/helpers/chromium.ts` の内側の部品）。Playwright と製品の起動の部品を読まないので、
 * Architecture Gate（`tests/architecture/test-suites.test.ts`）が軽く取り込める。テストと補助は `chromium.ts` から読む（ここを直に import しない。同 Gate）。
 */

/**
 * SLIM-B0: 2 つの Chromium の組（`[テストの既定の Chromium の回, CLI の起動の設定の回]`）のうち、この回で流すもの（唯一の入口）。既定は CLI の起動の設定
 * （本番）の 1 つだけ。両方に広げるのは、`test-run-environment.ts` の `BOTH_CHROMIUM_RUN_ENVIRONMENT` の回（`tests/run-suite.mjs` の `safety`、
 * `related --with-safety`・`--both-chromium`。安全の不具合を直す束、Guard・中継・起動の部品を変えた束、Chromium の版を上げるとき）だけ。
 * ファイルの中で 2 つの Chromium の組を作るテストは、組の一覧（`describe.each` に渡す一覧、子のプロセスの入口に埋める起動の組など）を、ここに通して
 * 受け取る（Architecture Gate `tests/architecture/test-suites.test.ts`）。1 回だけ流す場面は、受け取った一覧の先頭の回で流す。
 */
export function chromiumRunsOf<const L extends readonly [unknown, unknown]>(runs: L): readonly L[number][] {
  return isBothChromiumSelected() ? Object.freeze([runs[0], runs[1]]) : Object.freeze([runs[1]]);
}

/** `BOTH_CHROMIUM_LAUNCHERS`・`DEFAULT_CHROMIUM_LAUNCHERS` の、テストの既定の Chromium の回の名前。 */
export const TEST_DEFAULT_CHROMIUM_RUN_LABEL = 'the default test Chromium';

/** SLIM-B0: `BOTH_CHROMIUM_LAUNCHERS` の、CLI の起動の設定の回の名前（回の Chromium で場面を分けるテストが比べる）。 */
export const CLI_CHROMIUM_RUN_LABEL = 'the CLI launch settings';

/** `BOTH_CHROMIUM_LAUNCHERS` の回の名前（この回で流すもの。並びは `chromium.ts` の起動の組の並び）。 */
export const BOTH_CHROMIUM_RUN_LABELS = chromiumRunsOf([TEST_DEFAULT_CHROMIUM_RUN_LABEL, CLI_CHROMIUM_RUN_LABEL] as const);
