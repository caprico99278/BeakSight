#!/usr/bin/env node
// 実装者の worktree を作る、ただ 1 つの手順。使い方: `node tools/dev/new-agent-worktree.mjs <id>`（本体の作業ツリーで、取り込む先のブランチにいるときに流す）。
// 1. `git worktree add -q .claude/worktrees/<id> -b agent/<id> <今のブランチ>`（本体の作業ツリーの下に作る）。
// 2. その中で、lock どおりの `npm ci`（依存は足さない）。
// 終わりに、node_modules がそろったこと（`dependencies-ready.mjs` の印）を確かめる。もう worktree があれば作らず、node_modules がそろっていなければ
// `npm ci` だけを流す（何回流しても同じ形になる）。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { missingDependencyMarkers } from './dependencies-ready.mjs';

const LABEL = 'new-agent-worktree';
const ID_FORMAT = /^[a-z0-9][a-z0-9-]*$/u;

const fail = (message) => {
  console.error(`[${LABEL}] ${message}`);
  process.exit(1);
};

const git = (args, cwd) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    fail(`git ${args.join(' ')} が失敗しました: ${(result.stderr ?? '').trim()}`);
  }
  return result.stdout.trim();
};

const id = process.argv[2];
if (id === undefined || !ID_FORMAT.test(id)) {
  fail('使い方: node tools/dev/new-agent-worktree.mjs <id>（<id> は英小文字・数字・- だけ。例: r12u9）');
}

// worktree の中で流しても、本体の作業ツリー（Git の共通のフォルダの親）の下に作る。
const mainRoot = dirname(resolve(git(['rev-parse', '--path-format=absolute', '--git-common-dir'], process.cwd())));
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], process.cwd());
if (branch === 'HEAD') {
  fail('今のブランチがありません（detached HEAD）。取り込む先のブランチに移ってから流します。');
}
const worktree = join(mainRoot, '.claude', 'worktrees', id);

if (existsSync(worktree)) {
  console.log(`[${LABEL}] ${worktree} はもうあるので、作らずに node_modules を確かめます。`);
} else {
  git(['worktree', 'add', '-q', `.claude/worktrees/${id}`, '-b', `agent/${id}`, branch], mainRoot);
  console.log(`[${LABEL}] ${worktree} を作りました（ブランチ agent/${id}、元は ${branch}）。`);
}

if (missingDependencyMarkers(worktree).length > 0) {
  console.log(`[${LABEL}] ${worktree} で npm ci を流します。`);
  const install = spawnSync('npm ci --no-audit --no-fund', { cwd: worktree, stdio: 'inherit', shell: true });
  if (install.status !== 0) {
    fail(`npm ci が失敗しました（worktree は残しています）。${worktree} で npm ci を流し直してください。`);
  }
}
const missing = missingDependencyMarkers(worktree);
if (missing.length > 0) {
  fail(`npm ci の後も ${missing.join('・')} がありません。${worktree} で npm ci を流し直してください。`);
}
console.log(`[${LABEL}] 準備ができました: ${worktree}`);
