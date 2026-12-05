// D-11（Q34c）: 開始の始められない理由の順は、ジョブの管理と開始の画面が共有する 1 つの関数 `startBlockerOf` が決める（先の理由が優先される）。
import { describe, expect, it } from 'vitest';
import { startBlockerOf } from '../../src/control/job/manager/start-checks.js';

describe('the order of the start blockers (D-11)', () => {
  it('returns the first blocker in the order, and a missing READ check after the auto login check', () => {
    expect(startBlockerOf({
      status: 'ACTIVE',
      operationRejection: null,
      authSetup: { required: true, stored: null },
      pathAccepted: false,
      readCheckCount: 0,
    })).toBe('AUTH_SETUP_MISSING');
    expect(startBlockerOf({
      status: 'ACTIVE',
      operationRejection: null,
      authSetup: { required: true, stored: { freshness: 'CURRENT' } },
      pathAccepted: true,
      targetConfigReadable: true,
      profileValid: true,
      authSetupValid: true,
      autoLoginRejection: 'CREDENTIAL_MISSING',
      readCheckCount: 0,
    })).toBe('CREDENTIAL_MISSING');
  });

  it('stops at the first fact not read yet (the job manager reads while it checks)', () => {
    expect(startBlockerOf({ status: 'ACTIVE', operationRejection: null, readCheckCount: 0 })).toBeNull();
  });
});
