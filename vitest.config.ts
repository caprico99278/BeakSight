import { configDefaults, defineConfig, type TestProjectInlineConfiguration } from 'vitest/config';
import {
  CLI_CHROMIUM_TEST_FILES,
  CLI_PROJECT_NAME,
  HEAVY_PROJECT_NAME,
  HEAVY_TEST_FILES,
  INTEGRATION_PROJECT_INCLUDE,
  INTEGRATION_PROJECT_NAME,
  UNIT_ISOLATED_PROJECT_NAME,
  UNIT_ISOLATED_TEST_FILES,
  UNIT_PROJECT_INCLUDE,
  UNIT_PROJECT_NAME,
} from './tests/suites.js';
import { SlowLongFirstSequencer } from './tests/helpers/slow-long-first-sequencer.js';
import { CLI_CHROMIUM_RUN_ENVIRONMENT, isCliProjectSelected } from './tests/helpers/test-run-environment.js';
import { maxLimitMsOf, TEST_TIME_LIMITS } from './tests/helpers/test-time-limits.js';

/**
 * RB-0: 場面ごとの時間の見張り（設計書 `doc/design/2026-11-15-beaksight-test-rebuild-design.md` 2 章 8）。上限は `tests/test-time-limits.json` の
 * 1 か所。`testTimeout` は表の最大の上限から導き、見張りがファイルごとに狭める（ここに秒を書かない）。
 */
const TEST_TIME_LIMIT_SETUP = './tests/helpers/test-time-limit-setup.ts';

/**
 * 結合（integration と heavy の project）の並列の数（TS-a。設計書 `2026-10-24-beaksight-test-suite-tiers-design.md` 3.1）。
 * 単体の系（unit と unit-isolated の project）は、結合より先に、`UNIT_MAX_WORKERS` の並列の数で流す（`sequence.groupOrder`）。単体の時間の検査と、ブラウザを使う結合が
 * CPU を取り合わないようにするため。値は仮の 6（混雑に強い側）: 2026-10-24 の測りは、8 並列の 1 回（並行の作業の混雑の下でルートの全部が 2,454 秒）と、
 * 組み直しの前の 15 並列の 1 回（1,830 秒）だけで、決めきれなかった。最後の全体の検証（承認の後の 1 回）で時間を測って見直す。
 */
const INTEGRATION_MAX_WORKERS = 6;

/**
 * T04: 単体の系（unit と unit-isolated の project）の並列の数。unit はファイルの間でモジュールを共有し、ワーカーごとのメモリが増えるので、既定（コアの数 − 1）
 * より絞る。2026-12-09 の測り（16 コア・32 GB、別の作業と同じ端末、交互 3 回ずつ）: メモリの山は既定で 81〜82%、10 で 75〜78%、8 で 72〜76%、
 * 6 で 72〜74%（決まりの 75% を超えなかったのは 6 だけ）。
 */
const UNIT_MAX_WORKERS = 6;

/**
 * TEST-TIME-A: 結合の project の `globalSetup`。1 回の vitest で一時ビルドを 1 回だけ作り、テストへ渡す（`useSharedTemporaryBuild`）。
 * 単体の系の project には付けない（単体の系を流すだけのときに、ビルドしない）。
 */
const SHARED_TEMPORARY_BUILD_SETUP = './tests/helpers/shared-temporary-build-setup.ts';

/** 組の順（小さい方から流す）。 */
const UNIT_GROUP_ORDER = 0;
const INTEGRATION_GROUP_ORDER = 1;

/**
 * T04: CLI の回（`CLI_CHROMIUM_TEST_FILES` を CLI の Chromium で）を、結合と同じ組・同じ pool（並列の数も同じ）で流す project。`test:full` の
 * ルートの回だけが足す（`isCliProjectSelected`）。前は、ルートの回の後に別の回として流していた。ファイルは既定の Chromium の project でも 1 回流れる。
 */
export const CLI_PROJECT = {
  extends: true,
  test: {
    name: CLI_PROJECT_NAME,
    include: [...CLI_CHROMIUM_TEST_FILES],
    env: { ...CLI_CHROMIUM_RUN_ENVIRONMENT },
    globalSetup: [SHARED_TEMPORARY_BUILD_SETUP],
    maxWorkers: INTEGRATION_MAX_WORKERS,
    sequence: { groupOrder: INTEGRATION_GROUP_ORDER },
  },
} satisfies TestProjectInlineConfiguration;

export default defineConfig({
  test: {
    testTimeout: maxLimitMsOf(TEST_TIME_LIMITS),
    hookTimeout: 30_000,
    setupFiles: [TEST_TIME_LIMIT_SETUP],
    restoreMocks: true,
    // T03: 結合の回で、長いファイル（`SLOW_LONG_TEST_FILES`）を先に始める（記録のない写しでも、回の終わりに長いファイルが残らない）。
    sequence: { sequencer: SlowLongFirstSequencer },
    // 組の一覧は `tests/suites.ts` にだけ書く（ここにファイルの名前を書かない）。
    projects: [
      // T04: 単体の系は、続けて流すファイルの間でモジュールを共有する（ファイルごとにプロセスを作り直す時間を省く）。共有できないファイル
      // （`UNIT_ISOLATED_TEST_FILES`）だけ、同じ組・同じ並列の数の別の project で、ファイルごとに別のプロセスで流す。
      {
        extends: true,
        test: {
          name: UNIT_PROJECT_NAME,
          include: [...UNIT_PROJECT_INCLUDE],
          exclude: [...configDefaults.exclude, ...UNIT_ISOLATED_TEST_FILES],
          isolate: false,
          maxWorkers: UNIT_MAX_WORKERS,
          sequence: { groupOrder: UNIT_GROUP_ORDER },
        },
      },
      {
        extends: true,
        test: {
          name: UNIT_ISOLATED_PROJECT_NAME,
          include: [...UNIT_ISOLATED_TEST_FILES],
          maxWorkers: UNIT_MAX_WORKERS,
          sequence: { groupOrder: UNIT_GROUP_ORDER },
        },
      },
      {
        extends: true,
        test: {
          name: INTEGRATION_PROJECT_NAME,
          include: [...INTEGRATION_PROJECT_INCLUDE],
          exclude: [...configDefaults.exclude, ...HEAVY_TEST_FILES],
          globalSetup: [SHARED_TEMPORARY_BUILD_SETUP],
          maxWorkers: INTEGRATION_MAX_WORKERS,
          sequence: { groupOrder: INTEGRATION_GROUP_ORDER },
        },
      },
      {
        extends: true,
        test: {
          name: HEAVY_PROJECT_NAME,
          include: [...HEAVY_TEST_FILES],
          globalSetup: [SHARED_TEMPORARY_BUILD_SETUP],
          maxWorkers: INTEGRATION_MAX_WORKERS,
          sequence: { groupOrder: INTEGRATION_GROUP_ORDER },
        },
      },
      ...(isCliProjectSelected() ? [CLI_PROJECT] : []),
    ],
  },
});
