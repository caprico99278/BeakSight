// T26d-2（Task 26 の設計書 4.3、変更履歴の「Blocker: T26d-2」の行）: 今実行できる認証の方式の owner（`src/control/execution-policy.ts`）は、
// プラットフォームを問わない純粋な判定で、認証つきの読み取りの監査（`TEST_AUTH_PASSIVE`）に自動ログイン（`AUTOMATED_LOGIN`）を足す。このファイルは
// ブラウザでも読み込まれるので、`process` を使わない（Windows だけであることは、ジョブの管理の開始の確かめで強制する。
// `control-audit-jobs-auto-login.test.ts` の「Windows でない」の場面）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUDIT_MODES, AUTH_STRATEGIES } from '../../src/control/contracts.js';
import { PROFILE_OPERATION_POLICY, isProfileOperationAllowed } from '../../src/control/execution-policy.js';
import { scanSource } from '../architecture/source-scan.js';

const POLICY_PATH = resolve(process.cwd(), 'src', 'control', 'execution-policy.ts');
/** Q32b（F-05）: 今実行できる方式は、表の `AUDIT` の行と、本番の判定（`isProfileOperationAllowed` の `AUDIT`）で確かめる。 */
const isExecutableAuthStrategy = (mode: unknown, auth: unknown): boolean => isProfileOperationAllowed('AUDIT', mode, auth);

describe('executable auth strategies of the automated login (T26d-2)', () => {
  // MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 書き込みのモードの監査も、手動のログインと自動ログインで始められる。
  it('accepts AUTOMATED_LOGIN of the authenticated passive audit and of the write mode (MI-5) as a strategy, on any platform', () => {
    const accepted = AUDIT_MODES.flatMap((mode) =>
      AUTH_STRATEGIES.filter((auth) => isExecutableAuthStrategy(mode, auth)).map((auth) => `${mode}/${auth}`));
    // NL-1（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.1 の 3）: テストの 2 つのモードは、ログインしない方式（`NONE`）も受ける
    // （保存は loopback の Origin だけ。`profile-policy.ts`）。
    expect(accepted).toEqual([
      'PUBLIC_PASSIVE/NONE',
      'TEST_AUTH_PASSIVE/NONE',
      'TEST_AUTH_PASSIVE/MANUAL_SESSION',
      'TEST_AUTH_PASSIVE/AUTOMATED_LOGIN',
      'TEST_APPROVED_WRITE/NONE',
      'TEST_APPROVED_WRITE/MANUAL_SESSION',
      'TEST_APPROVED_WRITE/AUTOMATED_LOGIN',
    ]);
    expect(PROFILE_OPERATION_POLICY.AUDIT).toEqual({
      PUBLIC_PASSIVE: ['NONE'],
      TEST_AUTH_PASSIVE: ['MANUAL_SESSION', 'AUTOMATED_LOGIN', 'NONE'],
      TEST_APPROVED_WRITE: ['MANUAL_SESSION', 'AUTOMATED_LOGIN', 'NONE'],
    });
    expect(Object.isFrozen(PROFILE_OPERATION_POLICY.AUDIT)).toBe(true);
  });

  it('never accepts the automated login of the public mode, or values that are not strategies', () => {
    for (const [mode, auth] of [
      ['TEST_APPROVED_WRITE', 'automated_login'],
      ['PUBLIC_PASSIVE', 'AUTOMATED_LOGIN'],
      ['TEST_AUTH_PASSIVE', 'automated_login'],
      ['TEST_AUTH_PASSIVE', null],
      ['constructor', 'AUTOMATED_LOGIN'],
    ]) {
      expect(isExecutableAuthStrategy(mode, auth), `${String(mode)}/${String(auth)}`).toBe(false);
    }
  });

  it('does not refer to process (the file is loaded in the browser too)', () => {
    const source = scanSource(readFileSync(POLICY_PATH, 'utf8'));
    expect(source.bare).not.toMatch(/\bprocess\b/u);
    // 検出の自己検査。
    expect(scanSource('const p = process.platform;').bare).toMatch(/\bprocess\b/u);
  });
});
