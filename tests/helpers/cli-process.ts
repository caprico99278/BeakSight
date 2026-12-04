/**
 * 一時的なビルドの CLI（RB-4 fix: `<一時ビルド>/dist/cli/main.js` の `runCli` を、テストだけの入口 `test-cli-entry.ts` で）を、別のプロセスで動かす補助
 * （T19a。`tests/integration/cli.test.ts` が使う）。
 *
 * - プロセスの起動と、標準出力・標準エラーの受け取り、上限の時間を過ぎたときの停止。
 * - E-13: 動いている CLI の標準出力を待つことと、止めの合図（1 回目の Ctrl+C と同じ）を送ること（`startCliProcess`）。
 * - 上限の時間の中で終わったことの確かめ、スタックトレースの行の形、出力先の根の下にある Run のディレクトリの取り出し。
 * 検証の内容（期待値）は、各テストに置く。
 */
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { TemporaryBuild } from './temporary-build.js';
import { CLI_INTERRUPT_MESSAGE, installTestCliEntry } from './test-cli-entry.js';

/** CLI のプロセスが終わるまでの上限（これを過ぎたら、プロセスを止めてテストを失敗にする）。 */
export const CLI_PROCESS_LIMIT_MS = 120_000;

/** スタックトレースの行（`    at ...`）。CLI の出力に、これが出てはならない。 */
export const STACK_TRACE_LINE = /^\s+at\s/mu;

/** CLI のプロセスの結果。 */
export interface CliProcessResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  /** 起動から終了までの時間（ms）。 */
  readonly elapsedMs: number;
  /** `CLI_PROCESS_LIMIT_MS` を過ぎたので、プロセスを止めたか。 */
  readonly killedByLimit: boolean;
}

/** 動いている CLI のプロセス。 */
export interface RunningCliProcess {
  readonly result: Promise<CliProcessResult>;
  /** 標準出力が `test` に当たるまで待つ（当たる前にプロセスが終われば、失敗にする）。 */
  stdoutMatching(test: (stdout: string) => boolean): Promise<void>;
  /**
   * 止めの合図（1 回目の SIGINT）を送る。Windows の Node は、ほかのプロセスへ SIGINT を送れないので、どの OS でも、テストだけの入口へ IPC で送り、
   * 入口が自分に同じ合図を起こす（`test-cli-entry.ts`）。
   */
  interrupt(): void;
}

/**
 * 一時的なビルドの CLI を、非同期で起動する（fixture のサーバが同じプロセスで応答するので、`spawnSync` は使えない）。
 * 作業のディレクトリは `cwd`。`CLI_PROCESS_LIMIT_MS` を過ぎても終わらない場合は、プロセスを止める。
 */
export function startCliProcess(build: TemporaryBuild, cwd: string, arguments_: readonly string[]): RunningCliProcess {
  const startedAt = Date.now();
  // RB-4 fix（M-1）: テストだけの入口（`test-cli-entry.ts`。Browser の起動にテストだけの外へ出ない引数を足す）で動かす。
  const child = spawn(process.execPath, [installTestCliEntry(build), ...arguments_], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const { stdout: output, stderr: errors } = child;
  if (output === null || errors === null) {
    throw new Error('the CLI process has no output pipes');
  }
  let stdout = '';
  let stderr = '';
  let killedByLimit = false;
  let closed = false;
  const exitedEarly = (): Error => new Error(`the CLI exited before the expected output: ${stdout}${stderr}`);
  const watchers = new Set<{ readonly test: (stdout: string) => boolean; readonly resolve: () => void; readonly reject: (error: Error) => void }>();
  output.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
    for (const watcher of watchers) {
      if (watcher.test(stdout)) {
        watchers.delete(watcher);
        watcher.resolve();
      }
    }
  });
  errors.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const timer = setTimeout(() => {
    killedByLimit = true;
    child.kill();
  }, CLI_PROCESS_LIMIT_MS);
  const result = new Promise<CliProcessResult>((resolvePromise, rejectPromise) => {
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      closed = true;
      for (const watcher of watchers) {
        watcher.reject(exitedEarly());
      }
      watchers.clear();
      resolvePromise({ status, signal, stdout, stderr, elapsedMs: Date.now() - startedAt, killedByLimit });
    });
  });
  return {
    result,
    stdoutMatching: (test) => {
      if (test(stdout)) {
        return Promise.resolve();
      }
      return closed ? Promise.reject(exitedEarly()) : new Promise((resolve, reject) => {
        watchers.add({ test, resolve, reject });
      });
    },
    interrupt: () => {
      child.send(CLI_INTERRUPT_MESSAGE);
    },
  };
}

/** 一時的なビルドの CLI を起動し、終わるまで待つ（`startCliProcess`）。 */
export const runCliProcess = (build: TemporaryBuild, cwd: string, arguments_: readonly string[]): Promise<CliProcessResult> =>
  startCliProcess(build, cwd, arguments_).result;

/** プロセスが `CLI_PROCESS_LIMIT_MS` の中で、シグナルで止められずに終わった。 */
export function expectFinishedInTime(result: CliProcessResult): void {
  expect(result.killedByLimit, `the CLI did not exit within ${CLI_PROCESS_LIMIT_MS} ms`).toBe(false);
  expect(result.signal).toBeNull();
  expect(result.elapsedMs).toBeLessThan(CLI_PROCESS_LIMIT_MS);
}

/** 出力先の根の下にある、ただ1つの Run のディレクトリ。 */
export async function onlyRunDirectory(outputDirectory: string): Promise<string> {
  const entries = await readdir(outputDirectory, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  expect(directories).toHaveLength(1);
  return join(outputDirectory, directories[0]?.name ?? '');
}
