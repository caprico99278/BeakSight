/**
 * RB-4 fix（REV-RB4 の M-1）: ビルドした CLI を、テストだけの外へ出ない引数を付けた Chromium で動かす、テストだけの入口（`tests/integration/cli.test.ts` が
 * `cli-process.ts` を通して使う）。
 * - 一時のビルドの root に置き、ビルドした `dist/cli/main.js` の `runCli` に、`dist/cli/run-command.js` の本番の依存を、Browser の起動だけ替えて渡す
 *   （起動は `TEST_CLI_CHROMIUM_LAUNCH_SOURCE`。本番の起動の部品に、テストだけの引数を足したもの）。返った終了コードで `process.exit` する。
 * - 製品の入口（`dist/cli/index.js`）は写さない。出力の誤りの扱いは、`output-stream.ts` の単体が守る。製品に口は作らない。
 * - E-13: 止めの合図は、製品の入口と同じく `dist/orchestration/interrupt.js` の受け手で受け、止める印を `runCli` に渡す。Windows の Node は、ほかのプロセスへ
 *   SIGINT を送れない（`kill` はプロセスを強制で終える）ので、テストの補助（`cli-process.ts` の `interrupt`）は IPC で `CLI_INTERRUPT_MESSAGE` を送り、
 *   入口が自分に SIGINT の合図を起こす（受け手から先は、本物の Ctrl+C と同じ道）。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_CLI_CHROMIUM_LAUNCH_SOURCE } from './test-chromium-args.js';
import type { TemporaryBuild } from './temporary-build.js';

/** テストの補助が IPC で送る、止めの合図（1 回目の SIGINT と同じ）。 */
export const CLI_INTERRUPT_MESSAGE = 'SIGINT';

/** 一時のビルドの root の中の、入口のファイルの名前。 */
const TEST_CLI_ENTRY_FILE = 'test-cli-entry.mjs';

/** 入口の本文（ESM。一時のビルドの root に置き、`./dist/` を読む）。 */
export const TEST_CLI_ENTRY_SOURCE = String.raw`
import { chromiumLaunchOptions, launchChromiumWith } from './dist/browser/chromium-launch.js';
import { createInterruptHandler, registerInterruptHandlers } from './dist/orchestration/interrupt.js';
import { runCli } from './dist/cli/main.js';
import { streamOutput } from './dist/core/output-stream.js';
import { PRODUCTION_RUN_DEPENDENCIES } from './dist/cli/run-command.js';
const run = { ...PRODUCTION_RUN_DEPENDENCIES, launchBrowser: () => ${TEST_CLI_CHROMIUM_LAUNCH_SOURCE} };
const stderr = streamOutput(process.stderr);
const interruption = new AbortController();
registerInterruptHandlers(process, createInterruptHandler({ controller: interruption, stderr, exit: (code) => process.exit(code) }));
process.on('message', (message) => {
  if (message === ${JSON.stringify(CLI_INTERRUPT_MESSAGE)}) {
    process.emit('SIGINT', 'SIGINT');
  }
});
const code = await runCli(process.argv.slice(2), { stdout: streamOutput(process.stdout), stderr }, { run, stopSignal: interruption.signal });
process.exit(code);
`;

/** 一時のビルドの root に入口を書き、その path を返す（同じ本文で上書きする）。 */
export const installTestCliEntry = (build: TemporaryBuild): string => {
  const path = join(build.rootDirectory, TEST_CLI_ENTRY_FILE);
  writeFileSync(path, TEST_CLI_ENTRY_SOURCE, 'utf8');
  return path;
};
