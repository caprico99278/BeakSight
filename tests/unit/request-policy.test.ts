import { describe, expect, it } from 'vitest';
import {
  canonicalPassiveAllowedOrigins,
  classifyPassiveRequest,
  hasAllowedOrigin,
  hasCanonicalAllowedOrigin,
  isOutsideAuditScope,
  isReadMethod,
} from '../../src/safety/request-policy.js';

const allowedOrigins = new Set(['HTTPS://EXAMPLE.TEST:443/path']);

describe('hasAllowedOrigin', () => {
  it('is exported, and compares the URL origin with the canonicalized allowed origins', () => {
    expect(hasAllowedOrigin('https://example.test/catalog', allowedOrigins)).toBe(true);
    expect(hasAllowedOrigin('http://example.test/catalog', allowedOrigins)).toBe(false);
    expect(hasAllowedOrigin('https://external.test/catalog', allowedOrigins)).toBe(false);
  });

  it('returns false for an unparsable URL or invalid allowed-origin entries instead of throwing', () => {
    expect(hasAllowedOrigin('not a URL', allowedOrigins)).toBe(false);
    expect(hasAllowedOrigin('https://example.test/catalog', new Set(['not a URL', 'mailto:help@example.test']))).toBe(false);
  });
});

// Q01（総合監査 C-01）: 正規化済みの許可 Origin の集合で照らす口（多くの URL を同じ一覧で照らす呼び出し側が、一覧を 1 回だけ正規化する）。
describe('hasCanonicalAllowedOrigin', () => {
  const canonicalOrigins = canonicalPassiveAllowedOrigins(allowedOrigins);

  it('gives the same result as hasAllowedOrigin with the canonicalized allowed origins', () => {
    for (const url of ['https://example.test/catalog', 'HTTPS://EXAMPLE.TEST:443/x', 'http://example.test/catalog', 'https://external.test/catalog', 'not a URL']) {
      expect(hasCanonicalAllowedOrigin(url, canonicalOrigins)).toBe(hasAllowedOrigin(url, allowedOrigins));
    }
    expect(hasCanonicalAllowedOrigin('https://example.test/catalog', canonicalOrigins)).toBe(true);
  });

  it('returns false for an unparsable URL instead of throwing', () => {
    expect(hasCanonicalAllowedOrigin('example.test/catalog', canonicalOrigins)).toBe(false);
  });
});

describe('isReadMethod', () => {
  it.each(['GET', 'get', 'GeT', 'HEAD', 'head', 'HeAd'])(
    'allows the case-insensitive read method %s',
    (method) => {
      expect(isReadMethod(method)).toBe(true);
    },
  );

  it.each(['OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT', '', 'UNKNOWN'])(
    'blocks the non-read method %s',
    (method) => {
      expect(isReadMethod(method)).toBe(false);
    },
  );
});

describe('classifyPassiveRequest', () => {
  it('blocks a non-read method before considering navigation authority', () => {
    expect(classifyPassiveRequest({
      kind: 'HTTP',
      method: 'post',
      url: 'https://external.test/submit',
      isNavigationRequest: true,
      isMainFrame: true,
    }, allowedOrigins)).toEqual({
      action: 'BLOCK',
      category: 'REQUEST',
      reason: 'NON_READ_METHOD',
    });
  });

  it('allows GET and HEAD requests to a canonicalized allowed origin', () => {
    for (const method of ['GET', 'HEAD']) {
      expect(classifyPassiveRequest({
        kind: 'HTTP',
        method,
        url: 'https://example.test/catalog',
        isNavigationRequest: true,
        isMainFrame: true,
      }, allowedOrigins)).toEqual({ action: 'ALLOW', delivery: 'INSPECT_REDIRECTS' });
    }
  });

  // SD-2（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.4）: 許可 Origin の外への main frame の移動も止めない（ログインの段のほか）。
  it('allows an external main-frame navigation (outside the login stage) and an external subresource', () => {
    const externalMainFrame = {
      kind: 'HTTP' as const,
      method: 'GET',
      url: 'https://external.test/catalog',
      isNavigationRequest: true,
      isMainFrame: true,
    };

    expect(classifyPassiveRequest(externalMainFrame, allowedOrigins)).toEqual({ action: 'ALLOW', delivery: 'INSPECT_REDIRECTS' });
    expect(classifyPassiveRequest({ ...externalMainFrame, isMainFrame: false }, allowedOrigins)).toEqual({
      action: 'ALLOW',
      delivery: 'DIRECT',
    });
    expect(classifyPassiveRequest({
      ...externalMainFrame,
      isNavigationRequest: false,
      isMainFrame: true,
    }, allowedOrigins)).toEqual({ action: 'ALLOW', delivery: 'DIRECT' });
  });

  it('blocks every passive WebSocket before server connection', () => {
    expect(classifyPassiveRequest({
      kind: 'WEBSOCKET',
      url: 'wss://example.test/socket',
    }, allowedOrigins)).toEqual({
      action: 'BLOCK',
      category: 'WEBSOCKET',
      reason: 'PASSIVE_WEBSOCKET',
    });
  });

  it('does not grant authority from invalid or non-HTTP allowed-origin entries', () => {
    const invalidOrigins = new Set(['not a URL', 'mailto:help@example.test']);

    // SD-2: 範囲の判定（`isOutsideAuditScope`）で、許可 Origin として読まない。
    expect(isOutsideAuditScope('https://example.test/catalog', invalidOrigins, undefined)).toBe(true);
  });
});
