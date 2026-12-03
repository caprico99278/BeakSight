// PERF-AUTH T6（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 3 章・6 章）: 飛んでいるサイトの token の更新が 0 になるまで、
// 許可の後の BeakSight 自身の文書の要求を送らない。偽の時計（間隔 0）と偽の Context の事象で確かめる。
import { describe, expect, it } from 'vitest';
import { createNavigationPacer, NavigationPacerHaltedError, withTokenRefreshGate } from '../../src/crawl/navigation-pacer.js';
import { TokenRefreshGate, type TokenRefreshGateSource } from '../../src/crawl/token-refresh-gate.js';

const TOKEN_ORIGIN = 'https://api.example.test';
const SCRIPT_LOGIN = { origin: TOKEN_ORIGIN, path: '/token', requiredQuery: [{ name: 'grant', value: 'password' }] };
const REFRESH = { method: () => 'POST', url: () => `${TOKEN_ORIGIN}/token?grant=refresh` };
const READ = { method: () => 'GET', url: () => `${TOKEN_ORIGIN}/data` };

type Listener = (request?: unknown) => void;

/** 偽の Context（`on` で付けた listener に、テストが事象を送る）。 */
const fakeSource = (): TokenRefreshGateSource & { emit(event: string, request?: unknown): void } => {
  const listeners = new Map<string, Listener[]>();
  return {
    on(event: string, listener: Listener): void {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    emit(event: string, request?: unknown): void {
      for (const listener of listeners.get(event) ?? []) listener(request);
    },
  } as TokenRefreshGateSource & { emit(event: string, request?: unknown): void };
};

const setup = (): { source: ReturnType<typeof fakeSource>; pacer: ReturnType<typeof withTokenRefreshGate> } => {
  const source = fakeSource();
  const gate = new TokenRefreshGate(SCRIPT_LOGIN);
  gate.attach(source);
  const pacer = withTokenRefreshGate(createNavigationPacer({ minIntervalMs: 0, now: () => 1_000, sleep: async () => undefined }), gate);
  return { source, pacer };
};

const isSettled = async (promise: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  return settled;
};

describe('TokenRefreshGate (PERF-AUTH T6)', () => {
  it('holds the permit while a refresh is in flight and lets it go when the refresh finishes', async () => {
    const { source, pacer } = setup();
    source.emit('request', READ);
    source.emit('request', REFRESH);
    const permit = pacer.beforeNavigation(1);
    expect(await isSettled(permit)).toBe(false);
    source.emit('requestfinished', REFRESH);
    expect(await permit).toBe(0);
  });

  it('lets the permit go when a refresh fails and when the Context closes', async () => {
    const { source, pacer } = setup();
    const second = { ...REFRESH };
    source.emit('request', REFRESH);
    source.emit('request', second);
    const permit = pacer.beforeNavigation(1);
    source.emit('requestfailed', REFRESH);
    expect(await isSettled(permit)).toBe(false);
    source.emit('close');
    await permit;
  });

  it('rejects the waiting permit with NavigationPacerHaltedError on halt', async () => {
    const { source, pacer } = setup();
    source.emit('request', REFRESH);
    const permit = pacer.beforeNavigation(1);
    await isSettled(permit);
    pacer.halt();
    await expect(permit).rejects.toBeInstanceOf(NavigationPacerHaltedError);
  });
});
