// OP-1（設計書 `doc/design/2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D3。DEF-181）: 手動のログインの段で、ログインが済んだことを判定する部品の
// 境目。ブラウザを使わない（`hasLeftLoginPage` は、パスワードの欄を読む前に決まる場面だけ）。
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import type { AuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import { hasLeftLoginPage, hasNewStateNames, hasSuccessCondition, stateNameKeysOf, successPathPrefixOf } from '../../src/worker/login-end-detection.js';
import { automatedFormLoginSetupOf } from '../helpers/auth-setup-samples.js';

const ORIGIN = 'http://127.0.0.1:4500';
/** ログインの画面は `/admin/login`。セッションの切れの path は、指定がなければログインの画面の path。 */
const SETUP = automatedFormLoginSetupOf('op1-profile', ORIGIN);
const withSessionLost = (pathPrefix: string): AuthSetup => ({ ...SETUP, sessionLostCondition: { pathPrefix } });

const stateOf = (cookies: readonly [domain: string, name: string, value: string][], storage: readonly [name: string, value: string][] = []): AuthenticatedState => ({
  cookies: cookies.map(([domain, name, value]) => ({ domain, name, value, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' })),
  origins: [{ origin: ORIGIN, localStorage: storage.map(([name, value]) => ({ name, value })) }],
});

describe('OP-1: the success path prefix observed after the manual login', () => {
  it('takes the shortest prefix that the login page and the session lost path do not start with', () => {
    expect(successPathPrefixOf(`${ORIGIN}/admin/dashboard/today`, SETUP)).toBe('/admin/dashboard');
    expect(successPathPrefixOf(`${ORIGIN}/home`, SETUP)).toBe('/home');
  });

  it('ignores the trailing slash and the empty segments', () => {
    expect(successPathPrefixOf(`${ORIGIN}/admin//dashboard/`, SETUP)).toBe('/admin/dashboard');
  });

  it('has no prefix on the login page, on a path that the login path is a string prefix of, and on the top', () => {
    expect(successPathPrefixOf(`${ORIGIN}/admin/login`, SETUP)).toBeNull();
    expect(successPathPrefixOf(`${ORIGIN}/admin/login2`, SETUP)).toBeNull();
    expect(successPathPrefixOf(`${ORIGIN}/`, SETUP)).toBeNull();
  });

  it('has no prefix under the session lost path', () => {
    const setup = withSessionLost('/admin/expired');
    expect(successPathPrefixOf(`${ORIGIN}/admin/expired/notice`, setup)).toBeNull();
    expect(successPathPrefixOf(`${ORIGIN}/admin/menu`, setup)).toBe('/admin/menu');
  });

  it('has no prefix for a broken URL or a broken login page URL', () => {
    expect(successPathPrefixOf('not a url', SETUP)).toBeNull();
    expect(successPathPrefixOf(`${ORIGIN}/home`, { ...SETUP, loginStartUrl: 'not a url' })).toBeNull();
  });

  it('has no prefix when the first prefix outside the login looks like a value', () => {
    expect(successPathPrefixOf(`${ORIGIN}/admin/9f86d081884c7d659a2feaa0c55ad015/edit`, SETUP)).toBeNull();
  });
});

describe('OP-1: the success condition and the new state names', () => {
  it('needs a non-empty path prefix or a selector', () => {
    expect(hasSuccessCondition({ ...SETUP, successCondition: { pathPrefix: '', selector: null } })).toBe(false);
    expect(hasSuccessCondition({ ...SETUP, successCondition: { pathPrefix: '', selector: '#menu' } })).toBe(true);
    expect(hasSuccessCondition({ ...SETUP, successCondition: { pathPrefix: '/admin/dashboard', selector: null } })).toBe(true);
  });

  it('counts a name as new by its kind, place and name, never by its value', () => {
    const baseline = stateNameKeysOf(stateOf([['127.0.0.1', 'sid', 'before']], [['theme', 'dark']]));
    expect(hasNewStateNames(baseline, stateNameKeysOf(stateOf([['127.0.0.1', 'sid', 'after']], [['theme', 'light']])))).toBe(false);
    expect(hasNewStateNames(baseline, stateNameKeysOf(stateOf([['127.0.0.1', 'sid', 'before'], ['127.0.0.1', 'auth', 'x']], [['theme', 'dark']])))).toBe(true);
    expect(hasNewStateNames(baseline, stateNameKeysOf(stateOf([['localhost', 'sid', 'before']], [['theme', 'dark']])))).toBe(true);
    // Cookie とローカル ストレージの同じ名前は、別の名前。
    expect(hasNewStateNames(baseline, stateNameKeysOf(stateOf([['127.0.0.1', 'sid', 'before']], [['theme', 'dark'], ['sid', 'x']])))).toBe(true);
  });

  it('has no names without a state', () => {
    expect(stateNameKeysOf(null).size).toBe(0);
    expect(hasNewStateNames(new Set(), stateNameKeysOf(null))).toBe(false);
  });
});

describe('OP-1: leaving the login page (decided before reading the password field)', () => {
  const pageAt = (url: string, closed = false): Page => ({ isClosed: () => closed, url: () => url }) as unknown as Page;

  it('has not left a closed page, a page outside the approved origins, or a page under the session lost path', async () => {
    expect(await hasLeftLoginPage(pageAt(`${ORIGIN}/home`, true), SETUP, [ORIGIN])).toBe(false);
    expect(await hasLeftLoginPage(pageAt('http://127.0.0.1:4501/home'), SETUP, [ORIGIN])).toBe(false);
    expect(await hasLeftLoginPage(pageAt(`${ORIGIN}/admin/login/next`), SETUP, [ORIGIN])).toBe(false);
    expect(await hasLeftLoginPage(pageAt('about:blank'), SETUP, [ORIGIN])).toBe(false);
  });
});
