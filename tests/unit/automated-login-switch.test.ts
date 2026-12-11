// OP-1（設計書 `doc/design/2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 1）: 自動ログインへの切り替えの中身と、対象のプロファイルの判定の境目。
// 管理データを読む確かめ（`credentialTargetRejectionOf`・`writableLoginOriginOf`）は、画面のサーバのテスト（`apps/local-ui/tests/credential-service.test.ts`）が
// 拒否の理由ごとに確かめる。
import { describe, expect, it } from 'vitest';
import { AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS, type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import { automatedLoginSwitchOf, isCredentialEligible, offersAutomatedLoginSwitch } from '../../src/control/auth/automated-login-switch.js';
import { SITE_PROFILE_SCHEMA_VERSION, type SiteProfile } from '../../src/control/contracts.js';
import type { ProfileValidationContext } from '../../src/control/profile-policy.js';
import type { StoredProfile } from '../../src/control/store/profile-store.js';
import { automatedFormLoginSetupOf } from '../helpers/auth-setup-samples.js';
import { createTestConfig } from '../helpers/test-config.js';

const ORIGIN = 'http://127.0.0.1:4500';
const NEXT_REVISION = 2;
const context: ProfileValidationContext = { targetConfig: createTestConfig(ORIGIN) };
const profile: SiteProfile = {
  schemaVersion: SITE_PROFILE_SCHEMA_VERSION, profileId: 'op1-switch', revision: 1, targetConfigPath: 'config/targets/op1.json', environment: 'TEST',
  mode: 'TEST_AUTH_PASSIVE', auth: 'MANUAL_SESSION', approvedTestOrigins: [ORIGIN], environmentEvidenceRef: 'evidence/op1',
};
const automated = automatedFormLoginSetupOf(profile.profileId, ORIGIN);
const manualSetup: AuthSetup = { ...automated, maxLoginAttempts: 1, automatedLogin: null };
const SELECTORS = { usernameSelector: ' #user ', passwordSelector: '#pass\t', submitSelector: '#go' };

const stored = (auth: SiteProfile['auth'], status: StoredProfile['status'] = 'ACTIVE'): StoredProfile => ({ profile: { ...profile, auth }, status, updatedAt: '20261204000000' });

describe('OP-1: the contents of the switch to the automated login', () => {
  it('makes the next revision of the profile and the setup, with the trimmed selectors, the attempt limit and no failure condition', () => {
    const result = automatedLoginSwitchOf(profile, manualSetup, NEXT_REVISION, context, SELECTORS);
    expect(result).toMatchObject({ ok: true, nextProfile: { revision: NEXT_REVISION, auth: 'AUTOMATED_LOGIN' } });
    expect(result.ok && result.nextSetup).toMatchObject({
      profileRevision: NEXT_REVISION,
      maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
      automatedLogin: {
        usernameSelector: '#user', passwordSelector: '#pass', submitSelector: '#go',
        failureConditions: { invalidCredentials: null, accountLocked: null, mfaRequired: null, credentialExpired: null },
      },
    });
  });

  it('keeps the failure conditions that the setup already has', () => {
    const result = automatedLoginSwitchOf(profile, automated, NEXT_REVISION, context, SELECTORS);
    expect(result.ok && result.nextSetup.automatedLogin?.failureConditions).toEqual(automated.automatedLogin?.failureConditions);
  });

  it('rejects a selector that is blank after the trim, and a profile that does not pass its validation', () => {
    expect(automatedLoginSwitchOf(profile, manualSetup, NEXT_REVISION, context, { ...SELECTORS, submitSelector: '  ' })).toMatchObject({ ok: false, reason: 'AUTH_SETUP_INVALID' });
    const outside = { ...profile, approvedTestOrigins: ['http://127.0.0.1:4599'] };
    expect(automatedLoginSwitchOf(outside, manualSetup, NEXT_REVISION, context, SELECTORS)).toEqual({ ok: false, reason: 'PROFILE_INVALID' });
  });
});

describe('OP-1: the profiles that take a credential and the switch', () => {
  it('takes a credential only for the automated login, also by the assumed method', () => {
    expect(isCredentialEligible(stored('AUTOMATED_LOGIN'))).toBe(true);
    expect(isCredentialEligible(stored('MANUAL_SESSION'))).toBe(false);
    expect(isCredentialEligible(stored('MANUAL_SESSION'), 'AUTOMATED_LOGIN')).toBe(true);
    expect(isCredentialEligible(stored('AUTOMATED_LOGIN'), 'MANUAL_SESSION')).toBe(false);
  });

  it('offers the switch only to an active manual login profile', () => {
    expect(offersAutomatedLoginSwitch(stored('MANUAL_SESSION'))).toBe(true);
    expect(offersAutomatedLoginSwitch(stored('MANUAL_SESSION', 'RETIRED'))).toBe(false);
    expect(offersAutomatedLoginSwitch(stored('AUTOMATED_LOGIN'))).toBe(false);
    expect(offersAutomatedLoginSwitch(stored('NONE'))).toBe(false);
  });
});
