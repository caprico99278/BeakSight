/**
 * 開始の画面に出す、開始できない理由の確かめ（`src/server/audit-start-check.ts`。Task 24 の設計書 4.8、Task 25 の設計書 4.5。T25e）。
 * - 判断の順が、ジョブの管理の開始の直前の確かめ（`startAuditJob`）と同じであること（取り消し → モード → 認証の方式 → 認証の設定がない →
 *   古い → パス → 読めない → プロファイルの検証 → 認証の設定の検証）。
 * - 保存の後に今の決まりで通らなくなった認証の設定（`AUTH_SETUP_INVALID`）の誤りを、コードと項目で返すこと（画面のテストでは、管理データを
 *   直接書き換えられないため（Gate (g)）、ここで確かめる）。
 * 例の値は、匿名の値（`example.invalid`）だけを使う。管理データもファイルも、子の process もブラウザも使わない。
 */
import { describe, expect, it } from 'vitest';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../../../tests/helpers/auth-setup-samples.js';
import {AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS, type AuthSetup } from '../../../src/control/auth/auth-setup-contracts.js';
import { validateAuthSetup } from '../../../src/control/auth/auth-setup-policy.js';
import { SITE_PROFILE_SCHEMA_VERSION, type SiteProfile } from '../../../src/control/contracts.js';
import { validateSiteProfile, type ProfileValidationContext } from '../../../src/control/profile-policy.js';
import type { CredentialMetadata } from '../../../src/control/credentials/credential-store.js';
import { decideAutoLoginStart } from '../../../src/control/job/auto-login-limits.js';
import type { StoredAuthSetup } from '../../../src/control/store/auth-setup-store.js';
import { createTestConfig } from '../../../tests/helpers/test-config.js';
import { sampleAction, sampleField, sampleForm } from '../../../tests/unit/discovery-candidate-samples.js';
import { classifyCandidate } from '../../../src/discovery/classify.js';
import type { DiscoveryDocument } from '../../../src/discovery/discovery-result.js';
import { computeCandidateDigests } from '../../../src/discovery/fingerprint.js';
import { searchCheckPlanOf } from '../../../src/discovery/search-check-plan.js';
import { auditStartCheckOf, startRejectionViewOf, type AuditStartCheckInput, type AutoLoginStartInputs } from '../src/server/audit-start-check';

const TEST_ORIGIN = 'https://app.example.invalid';
const OUTSIDE_ORIGIN = 'https://outside.example.invalid';
const REVISION = 4;
const UPDATED_AT = '20261010000000';

const context: ProfileValidationContext = {
  targetConfig: { ...createTestConfig(TEST_ORIGIN), site: { startUrl: `${TEST_ORIGIN}/`, allowedOrigins: [TEST_ORIGIN] } },
};

const publicProfile = {
  schemaVersion: SITE_PROFILE_SCHEMA_VERSION,
  profileId: 'example-public-start',
  revision: REVISION,
  targetConfigPath: 'config/targets/example-start.json',
  environment: 'PUBLIC',
  mode: 'PUBLIC_PASSIVE',
  auth: 'NONE',
  approvedTestOrigins: [],
  environmentEvidenceRef: null,
} satisfies SiteProfile;

const authProfile = {
  ...publicProfile,
  profileId: 'example-auth-start',
  environment: 'TEST',
  mode: 'TEST_AUTH_PASSIVE',
  auth: 'MANUAL_SESSION',
  approvedTestOrigins: [TEST_ORIGIN],
  environmentEvidenceRef: 'evidence/example-auth-start/isolation-check-1',
} satisfies SiteProfile;

const setup = {
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: authProfile.profileId,
  profileRevision: REVISION,
  loginStartUrl: `${TEST_ORIGIN}/login`,
  loginPostEndpoints: [{ origin: TEST_ORIGIN, path: '/login' }],
  successCondition: { pathPrefix: '/admin', selector: null },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin'],
  maxLoginAttempts: 2,
  allowedIdpOrigins: [],
  automatedLogin: null,
} satisfies AuthSetup;

const stored = (overrides: Partial<StoredAuthSetup> = {}): StoredAuthSetup => ({
  setup,
  updatedAt: UPDATED_AT,
  freshness: 'CURRENT',
  profileRevision: REVISION,
  ...overrides,
});

const check = (overrides: Partial<AuditStartCheckInput>) => auditStartCheckOf({
  status: 'ACTIVE',
  profile: authProfile,
  pathAccepted: true,
  context,
  storedSetup: stored(),
  ...overrides,
});

describe('T25e: the start screen check (the same order as the job manager)', () => {
  it('has no blocker for an executable public profile and for an authenticated profile with a CURRENT valid setup', () => {
    expect(check({ profile: publicProfile, storedSetup: null })).toEqual({
      blocker: null, errorCodes: [], authRequired: false, authSetupErrors: [], nextAllowedAt: null,
    });
    expect(check({})).toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    // 公開の監査には、認証の設定を使わない（渡しても見ない）。
    expect(check({ profile: publicProfile, storedSetup: stored({ freshness: 'STALE' }) }).blocker).toBeNull();
  });

  it.each([
    ['PROFILE_RETIRED', { status: 'RETIRED', storedSetup: null, context: undefined }],
    // MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 監査は、どのモードでも始められる（書き込みのモードも）。表にない値だけが
    // モードの理由になる（fail-closed）。書き込みのモードは、認証の設定がなければ `AUTH_SETUP_MISSING`。
    ['MODE_NOT_EXECUTABLE', { profile: { ...authProfile, mode: 'TEST_UNKNOWN_MODE' }, storedSetup: null }],
    ['AUTH_SETUP_MISSING', { profile: { ...authProfile, mode: 'TEST_APPROVED_WRITE' }, storedSetup: null }],
    // T26d-2 round 1: 自動ログインは方式として実行できる（どの OS でも。Windows だけであることは、ジョブの管理の開始の確かめで強制する）。今実行
    // できない方式は、公開の監査の手動のログインなど。
    ['AUTH_STRATEGY_NOT_EXECUTABLE', { profile: { ...publicProfile, auth: 'MANUAL_SESSION' }, storedSetup: null }],
    ['AUTH_SETUP_MISSING', { profile: { ...authProfile, auth: 'AUTOMATED_LOGIN' }, storedSetup: null }],
    ['AUTH_SETUP_MISSING', { storedSetup: null, pathAccepted: false, context: undefined }],
    ['AUTH_SETUP_STALE', { storedSetup: stored({ freshness: 'STALE' }), pathAccepted: false }],
    ['TARGET_PATH_INVALID', { pathAccepted: false, context: undefined }],
    ['TARGET_CONFIG_UNAVAILABLE', { context: undefined }],
  ] as const)('stops at %s first', (blocker, overrides) => {
    expect(check(overrides as Partial<AuditStartCheckInput>)).toMatchObject({ blocker, authSetupErrors: [] });
  });

  it('shows PROFILE_INVALID with the profile error codes before the auth setup check', () => {
    expect(check({ profile: { ...authProfile, approvedTestOrigins: [OUTSIDE_ORIGIN] } })).toEqual({
      blocker: 'PROFILE_INVALID',
      errorCodes: ['PROFILE_TEST_ORIGIN_OUTSIDE_TARGET'],
      authRequired: true,
      authSetupErrors: [],
      nextAllowedAt: null,
    });
  });

  it('shows AUTH_SETUP_INVALID with the errors by field when the stored setup no longer passes validateAuthSetup', () => {
    const ambiguous = stored({ setup: { ...setup, successCondition: { pathPrefix: '/', selector: null } } });
    expect(check({ storedSetup: ambiguous })).toEqual({
      blocker: 'AUTH_SETUP_INVALID',
      errorCodes: [],
      authRequired: true,
      authSetupErrors: [{ code: 'AUTH_SETUP_SUCCESS_CONDITION_AMBIGUOUS', field: 'successPathPrefix', line: null }],
      nextAllowedAt: null,
    });
    const twoErrors = stored({ setup: { ...setup, excludedPaths: ['/admin/logout', 'x'], loginStartUrl: `${OUTSIDE_ORIGIN}/login` } });
    expect(check({ storedSetup: twoErrors }).authSetupErrors).toEqual([
      { code: 'AUTH_SETUP_ORIGIN_NOT_APPROVED', field: 'loginStartUrl', line: null },
      { code: 'AUTH_SETUP_PATH_INVALID', field: 'excludedPaths', line: 2 },
    ]);
  });

  // PAR-c（設計書 `2026-11-17-beaksight-parallel-site-audits-design.md` 3 章）: サイトごとに同時に 1 つの決まりの理由は、ジョブの管理と同じく、ほかの確かめの後に当てる。
  it.each(['SITE_ALREADY_ACTIVE', 'MACHINE_MEMORY_LOW'] as const)('shows %s after the other checks', (concurrencyBlocker) => {
    expect(check({ concurrencyBlocker })).toMatchObject({ blocker: concurrencyBlocker });
    expect(check({ concurrencyBlocker, context: undefined })).toMatchObject({ blocker: 'TARGET_CONFIG_UNAVAILABLE' });
  });
});

// T25e round 1（Blocker 1 の案 A）: ジョブの管理の開始の拒否が `AUTH_SETUP_INVALID` の誤りを持つとき、画面に返す開始の結果の
// `authSetupErrors` が、コードと項目と行で埋まる（英語の詳細は返さない）。ほかの理由では空。
describe('T25e round 1: the start rejection view carries the auth setup errors of AUTH_SETUP_INVALID', () => {
  const profileValidation = validateSiteProfile(authProfile, context);
  if (!profileValidation.ok) {
    throw new Error('the test profile was rejected');
  }
  const invalid = validateAuthSetup(
    { ...setup, successCondition: { pathPrefix: '/', selector: null }, excludedPaths: ['/admin/logout', 'x'] },
    profileValidation.profile,
    context,
  );
  if (invalid.ok) {
    throw new Error('the test setup was accepted');
  }

  it('fills authSetupErrors with the code, the field and the line, without the English detail', () => {
    const view = startRejectionViewOf({ ok: false, reason: 'AUTH_SETUP_INVALID', errors: [], authSetupErrors: invalid.errors });
    expect(view).toEqual({
      reason: 'AUTH_SETUP_INVALID',
      errorCodes: [],
      authSetupErrors: [
        { code: 'AUTH_SETUP_SUCCESS_CONDITION_AMBIGUOUS', field: 'successPathPrefix', line: null },
        { code: 'AUTH_SETUP_PATH_INVALID', field: 'excludedPaths', line: 2 },
      ],
    });
    for (const { detail } of invalid.errors) {
      expect(JSON.stringify(view)).not.toContain(detail);
    }
  });

  it('keeps authSetupErrors empty for the other reasons, and passes the profile error codes through', () => {
    expect(startRejectionViewOf({ ok: false, reason: 'AUTH_SETUP_MISSING', errors: [] }))
      .toEqual({ reason: 'AUTH_SETUP_MISSING', errorCodes: [], authSetupErrors: [] });
    expect(startRejectionViewOf({
      ok: false,
      reason: 'PROFILE_INVALID',
      errors: [{ code: 'PROFILE_TEST_ORIGIN_OUTSIDE_TARGET', detail: 'outside' }],
    })).toEqual({ reason: 'PROFILE_INVALID', errorCodes: ['PROFILE_TEST_ORIGIN_OUTSIDE_TARGET'], authSetupErrors: [] });
  });
});

// T26e（T26d-2 の発見事項 3）: 自動ログインのプロファイルの開始の画面とログインの確かめの画面は、ジョブの管理と同じ確かめ（資格情報のメタデータ、
// 暗号化が使えるか、上限）を、読むだけで行う（`checkAutoLoginStart`、`decideAutoLoginStart` を使う。値は読まない）。
describe('T26e: the automated login check of the start screen and the login check screen', () => {
  const automatedProfile = { ...authProfile, profileId: 'example-auto-start', auth: 'AUTOMATED_LOGIN' } satisfies SiteProfile;
  const automatedSetup = {
    ...setup,
    profileId: automatedProfile.profileId,
    maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
    automatedLogin: {
      usernameSelector: '#user',
      passwordSelector: '#pass',
      submitSelector: '#go',
      failureConditions: { invalidCredentials: { pathPrefix: '/login-error', selector: null }, accountLocked: null, mfaRequired: null, credentialExpired: null },
    },
  } satisfies AuthSetup;
  const NOW = new Date(Date.UTC(2026, 9, 11, 9, 0, 0));
  const credentialOf = (loginOrigin: string): CredentialMetadata => ({
    profileId: automatedProfile.profileId,
    loginOrigin,
    credentialRevision: 1,
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
    lastChangeKind: 'CREATED',
    protection: 'DPAPI_CURRENT_USER',
  });
  const ready: AutoLoginStartInputs = { credential: credentialOf(TEST_ORIGIN), protection: 'AVAILABLE', limit: { ok: true } };
  const automated = (autoLogin: AutoLoginStartInputs | null, overrides: Partial<AuditStartCheckInput> = {}) => check({
    profile: automatedProfile,
    storedSetup: stored({ setup: automatedSetup }),
    autoLogin,
    ...overrides,
  });

  it('has no blocker when the credential, the encryption and the limits allow the start', () => {
    expect(automated(ready)).toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    expect(automated(ready, { jobKind: 'LOGIN_CHECK' }).blocker).toBeNull();
  });

  it.each([
    ['CREDENTIAL_MISSING', { ...ready, credential: null }],
    ['CREDENTIAL_STALE', { ...ready, credential: credentialOf(OUTSIDE_ORIGIN) }],
    ['CREDENTIAL_PROTECTION_UNAVAILABLE', { ...ready, protection: 'UNAVAILABLE' }],
    ['AUTO_LOGIN_HELD', { ...ready, limit: decideAutoLoginStart({ attempts: [], hold: { reason: 'ACCOUNT_LOCKED', heldAt: UPDATED_AT }, now: NOW }) }],
  ] as const)('stops at %s with the same order as the job manager', (blocker, autoLogin) => {
    expect(automated(autoLogin)).toEqual({ blocker, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
  });

  it('shows AUTO_LOGIN_RATE_LIMITED with the next allowed time (ISO 8601)', () => {
    const limit = decideAutoLoginStart({ attempts: [{ startedAt: '20261011085800', retryAfterUntil: null }], hold: null, now: NOW });
    expect(limit).toMatchObject({ ok: false, reason: 'AUTO_LOGIN_RATE_LIMITED' });
    expect(automated({ ...ready, limit })).toMatchObject({ blocker: 'AUTO_LOGIN_RATE_LIMITED', nextAllowedAt: '2026-10-11T09:03:00Z' });
  });

  // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 2）: 「毎回手でログインする」の自動ログインのプロファイルは、手でログインするので、自動ログインの
  // 開始の前の確かめと上限を当てない（ジョブの管理と同じ判定 `manualLoginEveryTimeApplies`）。ログインの確かめのジョブには、今どおり当てる。
  it('does not apply the automated login checks when the profile logs in by hand every time (OP-1)', () => {
    const limit = decideAutoLoginStart({ attempts: [{ startedAt: '20261011085800', retryAfterUntil: null }], hold: null, now: NOW });
    const manualEveryTime = { ...automatedProfile, loginPreference: 'MANUAL_EVERY_TIME' } satisfies SiteProfile;
    expect(automated({ ...ready, limit }, { profile: manualEveryTime }).blocker).toBeNull();
    expect(automated({ ...ready, credential: null }, { profile: manualEveryTime }).blocker).toBeNull();
    expect(automated({ ...ready, limit }, { profile: manualEveryTime, jobKind: 'LOGIN_CHECK' }).blocker).toBe('AUTO_LOGIN_RATE_LIMITED');
  });

  it('puts the auth setup and the profile checks before the automated login check', () => {
    expect(automated({ ...ready, credential: null }, { storedSetup: null }).blocker).toBe('AUTH_SETUP_MISSING');
    expect(automated({ ...ready, credential: null }, { context: undefined }).blocker).toBe('TARGET_CONFIG_UNAVAILABLE');
  });

  it('rejects a login check of a profile that does not use the automated login (AUTH_STRATEGY_NOT_EXECUTABLE)', () => {
    expect(check({ jobKind: 'LOGIN_CHECK' }).blocker).toBe('AUTH_STRATEGY_NOT_EXECUTABLE');
    expect(check({ jobKind: 'LOGIN_CHECK', profile: publicProfile, storedSetup: null }).blocker).toBe('AUTH_STRATEGY_NOT_EXECUTABLE');
    expect(check({ jobKind: 'LOGIN_CHECK', status: 'RETIRED' }).blocker).toBe('PROFILE_RETIRED');
  });

  it('returns the next allowed time of a job manager rejection as ISO 8601, only for the limit reasons', () => {
    expect(startRejectionViewOf({ ok: false, reason: 'AUTO_LOGIN_RATE_LIMITED', errors: [], nextAllowedAt: '20261011090300' }))
      .toEqual({ reason: 'AUTO_LOGIN_RATE_LIMITED', errorCodes: [], authSetupErrors: [], nextAllowedAt: '2026-10-11T09:03:00Z' });
    expect(startRejectionViewOf({ ok: false, reason: 'AUTO_LOGIN_HELD', errors: [], nextAllowedAt: null }))
      .toEqual({ reason: 'AUTO_LOGIN_HELD', errorCodes: [], authSetupErrors: [], nextAllowedAt: null });
  });
});

// T28b（Task 28 の設計書 2 章のユーザーの判断 1、4.5）: 書き込みのモード（`TEST_APPROVED_WRITE`）のプロファイルでも、ジョブの管理と同じく、発見・
// READ の確かめ・（自動ログインなら）ログインの確かめを始められる（認証の設定が要る）。MI-5（設計書
// `2026-10-26-beaksight-minimal-input-ux-design.md` 3 章の判断 1、4.5）: 認証つきの監査（`AUDIT`）も、認証つきの読み取りの監査と同じ確かめで始められる
// （前は `MODE_NOT_EXECUTABLE`）。
describe('T28b: the start check of a write mode profile', () => {
  const writeProfile = { ...authProfile, mode: 'TEST_APPROVED_WRITE' } satisfies SiteProfile;
  const writeAutomatedProfile = { ...writeProfile, auth: 'AUTOMATED_LOGIN' } satisfies SiteProfile;
  const writeAutomatedSetup = {
    ...setup,
    maxLoginAttempts: AUTOMATED_LOGIN_MAX_LOGIN_ATTEMPTS,
    automatedLogin: {
      usernameSelector: '#user',
      passwordSelector: '#pass',
      submitSelector: '#go',
      failureConditions: { invalidCredentials: { pathPrefix: '/login-error', selector: null }, accountLocked: null, mfaRequired: null, credentialExpired: null },
    },
  } satisfies AuthSetup;
  const ready: AutoLoginStartInputs = {
    credential: {
      profileId: writeProfile.profileId,
      loginOrigin: TEST_ORIGIN,
      credentialRevision: 1,
      createdAt: UPDATED_AT,
      updatedAt: UPDATED_AT,
      lastChangeKind: 'CREATED',
      protection: 'DPAPI_CURRENT_USER',
    },
    protection: 'AVAILABLE',
    limit: { ok: true },
  };

  it('has no blocker for DISCOVERY and READ_CHECK with a CURRENT valid setup, and needs the setup', () => {
    expect(check({ profile: writeProfile, jobKind: 'DISCOVERY' }))
      .toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    expect(check({ profile: writeProfile, jobKind: 'READ_CHECK', readCheckDefinitionCount: 1 }))
      .toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    expect(check({ profile: writeProfile, jobKind: 'DISCOVERY', storedSetup: null }).blocker).toBe('AUTH_SETUP_MISSING');
    expect(check({ profile: writeProfile, jobKind: 'DISCOVERY', storedSetup: stored({ freshness: 'STALE' }) }).blocker).toBe('AUTH_SETUP_STALE');
    expect(check({ profile: writeProfile, jobKind: 'READ_CHECK' }).blocker).toBe('READ_CHECK_DEFINITIONS_MISSING');
  });

  it('has no blocker for the AUDIT of a write mode profile with a CURRENT valid setup, and needs the setup (MI-5)', () => {
    expect(check({ profile: writeProfile })).toEqual({
      blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null,
    });
    expect(check({ profile: writeProfile, jobKind: 'AUDIT', storedSetup: null }).blocker).toBe('AUTH_SETUP_MISSING');
    expect(check({ profile: writeProfile, jobKind: 'AUDIT', storedSetup: stored({ freshness: 'STALE' }) }).blocker).toBe('AUTH_SETUP_STALE');
    // 自動ログインの書き込みのモードも、監査の前に自動ログインの開始の確かめを行う（認証つきの読み取りの監査と同じ）。
    expect(check({ profile: writeAutomatedProfile, jobKind: 'AUDIT', storedSetup: stored({ setup: writeAutomatedSetup }), autoLogin: ready }))
      .toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    expect(check({
      profile: writeAutomatedProfile, jobKind: 'AUDIT', storedSetup: stored({ setup: writeAutomatedSetup }), autoLogin: { ...ready, credential: null },
    }).blocker).toBe('CREDENTIAL_MISSING');
  });

  it('allows the login check of an automated login write mode profile only', () => {
    expect(check({ profile: writeProfile, jobKind: 'LOGIN_CHECK' }).blocker).toBe('AUTH_STRATEGY_NOT_EXECUTABLE');
    expect(check({ profile: writeAutomatedProfile, jobKind: 'LOGIN_CHECK', storedSetup: stored({ setup: writeAutomatedSetup }), autoLogin: ready }))
      .toEqual({ blocker: null, errorCodes: [], authRequired: true, authSetupErrors: [], nextAllowedAt: null });
    expect(check({ profile: writeAutomatedProfile, jobKind: 'LOGIN_CHECK', storedSetup: stored({ setup: writeAutomatedSetup }), autoLogin: { ...ready, credential: null } }).blocker)
      .toBe('CREDENTIAL_MISSING');
  });
});

// D-11（Q34c。ユーザーの判断「画面をジョブの管理に合わせる」）: READ の確かめの「定義がない」は、ジョブの管理と同じく、人の定義と検索の確かめの組を
// 合わせて数え、自動ログインの確かめの後に当てる。
describe('D-11: the READ check blocker of the start screen is the one of the job manager', () => {
  const writeProfile = { ...authProfile, mode: 'TEST_APPROVED_WRITE' } satisfies SiteProfile;
  const searchForm = sampleForm({
    page: { origin: TEST_ORIGIN, path: '/admin/items' }, formMethod: 'GET', action: sampleAction('/admin/items', [], TEST_ORIGIN), submitterText: '検索',
    fields: [sampleField('q', 'search')],
  });
  const searchCandidate = {
    ...searchForm, ...classifyCandidate(searchForm, { allowedOrigins: new Set([TEST_ORIGIN]) }), ...computeCandidateDigests(searchForm),
  };
  const latestDiscovery = {
    pages: [{
      url: `${TEST_ORIGIN}/admin/items`, state: 'READ', blockedRequests: 0,
      record: { location: { origin: TEST_ORIGIN, path: '/admin/items' }, incompleteReasons: [], candidates: [searchCandidate] },
    }],
  } as unknown as DiscoveryDocument;

  it('starts a READ check without a definition when the last discovery has search checks', () => {
    expect(searchCheckPlanOf(latestDiscovery).combos.length).toBeGreaterThan(0);
    expect(check({ profile: writeProfile, jobKind: 'READ_CHECK', readCheckDefinitionCount: 0, latestDiscovery }).blocker).toBeNull();
  });

  it('stops at the missing setup before the missing definitions', () => {
    expect(check({ profile: writeProfile, jobKind: 'READ_CHECK', readCheckDefinitionCount: 0, storedSetup: null }).blocker).toBe('AUTH_SETUP_MISSING');
  });
});
