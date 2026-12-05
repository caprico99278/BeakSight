// PreToolUse フック: git commit / git push を含むコマンドの実行を拒否する。
// メインエージェント・サブエージェントの両方に適用される。
// 対象: Bash、PowerShell、Desktop Commander の start_process / interact_with_process。
// 例外: クラウドの環境（環境変数 CLAUDE_CODE_REMOTE が "true"）では止めない（2026-09-25 ユーザー指示）。
//   クラウドのコンテナはセッションの終了で消え、ユーザーがそこでコミットできないため。

import { readFileSync } from 'node:fs';

if (process.env.CLAUDE_CODE_REMOTE === 'true') {
  process.exit(0);
}

const input = JSON.parse(readFileSync(0, 'utf8'));
const toolInput = input.tool_input ?? {};
const command = [toolInput.command, toolInput.input]
  .filter((value) => typeof value === 'string')
  .join('\n');

// 例外（2026-12-03 ユーザー指示）: 品質改善の TAKT 運用に限り、本体のフォルダからの
// `git push origin feature/20260923-01` ちょうどだけを通す（強制・ほかのブランチ・連結は通さない）。
const ALLOWED_PUSH = /^\s*git\s+push\s+origin\s+feature\/20260923-01\s*$/;
const MAIN_REPO = 'c:/develop/github-repo/beaksight';
const cwd = typeof input.cwd === 'string' ? input.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '';
if (ALLOWED_PUSH.test(command) && cwd === MAIN_REPO) {
  process.exit(0);
}

// 例外（2026-12-04 ユーザー指示）: 品質改善の実装者の写し（Agent の worktree）の中でだけ、
// `git commit [-q] -m "..." [-m "..."]` ちょうどだけを通す（--amend・-a・連結・ほかのフォルダは通さない）。
const WORKTREE_ROOT = 'c:/develop/github-repo/beaksight/.claude/worktrees/';
const ALLOWED_COMMIT = /^\s*git\s+commit(?:\s+-q)?(?:\s+-m\s+(?:"[^"\n]*"|'[^'\n]*'))+\s*$/;
if (ALLOWED_COMMIT.test(command) && cwd.startsWith(WORKTREE_ROOT)) {
  process.exit(0);
}

// git（git.exe を含む）の後に、-C <path> や -c <key=value>、--xxx などのオプションが続き、
// その次のサブコマンドが commit または push であるものを検出する。
const GIT_COMMIT_OR_PUSH =
  /(?:^|[^\w-])git(?:\.exe)?(?:\s+(?:-[cC]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+(commit|push)(?=\s|$|[;&|)'"])/im;

const match = command.match(GIT_COMMIT_OR_PUSH);
if (match) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `このリポジトリでは git ${match[1].toLowerCase()} は禁止されています。` +
          'コミットとプッシュはユーザーが自分で行います。変更は作業ツリーに残したまま、ユーザーに報告してください。',
      },
    }),
  );
}
process.exit(0);
