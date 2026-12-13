#!/usr/bin/env node
// コミットの前の検査（`npm run check:commit`。Git の pre-commit・pre-merge-commit のフックも流す）。ブラウザを使わない速い検査の全部を順に流す:
// ルートの型、画面の型、単体の系（`tests/unit`・`tests/component`・`tests/architecture`）、画面のテストのうちブラウザもビルドも使わないもの。
// ブラウザの結合・`test:full`・`verify` は流さない。どれかが落ちても残りを流し、終わりに、落ちた検査と直す場所を出して終了コード 1 で終わる。
// 調べるのは作業ツリーの中身（stage した中身だけではない）。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { missingDependencyMarkers } from './dependencies-ready.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LABEL = 'check:commit';

// 依存が無いと、tsc や vitest を読む 5 つのファイルが、わかりにくい形で落ちる。先に 1 文で止める。
if (missingDependencyMarkers(ROOT).length > 0) {
  console.error(`[${LABEL}] node_modules がそろっていません。この作業ツリー（${ROOT}）で npm ci を流してください。`);
  process.exit(1);
}

const UI_TEST_DIRECTORY = 'apps/local-ui/tests';
const UI_CONFIG = 'apps/local-ui/vitest.config.ts';
/** ビルドした画面（`npm run build:ui` の出力）を読む画面のテストの印（`helpers/local-server.ts` の `BUILT_*`）。 */
const READS_BUILT_OUTPUT = /\bBUILT_[A-Z_]+\b/u;

const { SLOW_TEST_FILES } = await import(pathToFileURL(join(ROOT, 'tests/suites.ts')).href);

/** 画面のテストのうち、遅い組（画面のサーバ・Chromium を起こす）に入らず、ビルドした画面も読まないもの。 */
const uiUnitTestFiles = () => readdirSync(join(ROOT, UI_TEST_DIRECTORY), { recursive: true })
  .map((name) => `${UI_TEST_DIRECTORY}/${String(name).replaceAll('\\', '/')}`)
  .filter((path) => path.endsWith('.test.ts') && !SLOW_TEST_FILES.includes(path))
  .filter((path) => !READS_BUILT_OUTPUT.test(readFileSync(join(ROOT, path), 'utf8')))
  .sort();

/**
 * Git がフックに渡す、リポジトリの場所と index を決める変数（`git rev-parse --local-env-vars` の一覧）。フックの中から流れると、子の検査がこれを受け継ぎ、
 * Git を自分で呼ぶテスト（一時のリポジトリを作るもの）が、コミット中のリポジトリと index を見てしまう。子の process には渡さない。
 */
const GIT_LOCAL_ENV_VARS = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY', 'GIT_DIR', 'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
];
const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCAL_ENV_VARS.includes(name.toUpperCase())));

const npmRun = (script) => ({ command: `npm run --silent ${script}`, args: [], shell: true });

const STEPS = [
  { name: 'typecheck', run: npmRun('typecheck'), fix: 'src/・tests/ の型の誤りです。上の tsc の出力の「ファイル(行,列)」を直します。' },
  { name: 'typecheck:ui', run: npmRun('typecheck:ui'), fix: 'apps/local-ui/ の型の誤りです。上の tsc の出力の「ファイル(行,列)」を直します。' },
  {
    name: 'test:fast',
    run: npmRun('test:fast'),
    fix: 'tests/unit・tests/component・tests/architecture のテストです。上の FAIL の行のファイルを見ます。tests/architecture の落ちは、リポジトリ全体の決まり'
      + '（スキーマの enum と対応の表、やさしい文に英字がない、テストのファイルに時間の上限を書かない など）への違反なので、変えた側を決まりに合わせます。',
  },
  {
    name: '画面の単体（ブラウザを使わない画面のテスト）',
    run: {
      command: process.execPath,
      args: [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--config', UI_CONFIG, ...uiUnitTestFiles().map((path) => join(ROOT, path).replaceAll('\\', '/'))],
      shell: false,
    },
    fix: 'apps/local-ui/tests/ のテストです。上の FAIL の行のファイルを見ます。',
  },
];

const results = [];
for (const step of STEPS) {
  console.log(`\n[${LABEL}] ${step.name}`);
  const started = Date.now();
  const child = spawnSync(step.run.command, step.run.args, { cwd: ROOT, env: CHILD_ENV, stdio: 'inherit', shell: step.run.shell });
  results.push({ step, passed: child.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
  if (child.signal !== null) {
    console.error(`[${LABEL}] 中断したので、残りの検査は流していません。`);
    process.exit(130);
  }
}

console.log(`\n[${LABEL}] 結果:`);
for (const { step, passed, seconds } of results) {
  console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${step.name}（${seconds} 秒）`);
}
const failed = results.filter(({ passed }) => !passed);
if (failed.length > 0) {
  console.error(`\n[${LABEL}] 落ちた検査と直す場所:`);
  for (const { step } of failed) {
    console.error(`  - ${step.name}: ${step.fix}`);
  }
  console.error(`[${LABEL}] 直してから、もう一度 npm run check:commit を流します（コミットのフックも同じ検査です）。`);
  process.exit(1);
}
