import { isTokenRefreshRequest, type ScriptLoginEndpoint } from '../safety/request-policy.js';
import type { TokenRefreshIdleSource } from './navigation-pacer.js';

/** ゲートが見る要求の形（Playwright の `Request` の一部。Playwright を import しない）。 */
export interface TokenRefreshGateRequest {
  method(): string;
  url(): string;
}

/** ゲートを付ける Context の事象の口（Playwright の `BrowserContext.on` の一部）。 */
export interface TokenRefreshGateSource {
  on(event: 'request' | 'requestfinished' | 'requestfailed', listener: (request: TokenRefreshGateRequest) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

/**
 * PERF-AUTH T6（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 3 章）: 持ち主の Context で飛んでいるサイトの token の更新の数。
 * - 付けた Context の `request` で、`isTokenRefreshRequest`（形の比べ方の owner）に当たる要求を +1、その要求の `requestfinished`・`requestfailed` で −1、Context の
 *   `close` で 0（その Context の要求は全部外す）。数えた要求だけを外す（同じ要求の 2 回目の終わりや、数えていない要求の終わりは何もしない）。
 * - `whenIdle()`: 0 になったら解決（今 0 ならすぐ）。待ちの長さは持たない（上限は L0 の見張り。届かなければ今のサイトの不調の道）。
 * - 限界: 見えるのは登録した token の送信先の形の更新だけ（失効を減らす守りで、なくす守りではない。最後は自動ログインし直し）。
 */
export class TokenRefreshGate implements TokenRefreshIdleSource {
  readonly #policy: Parameters<typeof isTokenRefreshRequest>[1];
  readonly #inFlight = new Map<object, Set<TokenRefreshGateRequest>>();
  readonly #idleWaiters = new Set<() => void>();

  /** `scriptLogin` は監査の段の token の送信先（`AuditStageServiceRequests.scriptLogin`）。 */
  constructor(scriptLogin: ScriptLoginEndpoint) {
    this.#policy = Object.freeze({
      auditStage: Object.freeze({ approvedServiceOrigins: [], auditReadRequests: [], scriptLogin }),
    });
  }

  /** Context の事象を見始める（Context ごとに 1 回。最初の要求より前に付ける）。 */
  attach(source: TokenRefreshGateSource): void {
    const requests = new Set<TokenRefreshGateRequest>();
    this.#inFlight.set(source, requests);
    const end = (request: TokenRefreshGateRequest): void => {
      if (requests.delete(request)) this.#wakeIfIdle();
    };
    source.on('request', (request: TokenRefreshGateRequest): void => {
      try {
        if (isTokenRefreshRequest({ method: request.method(), url: request.url() }, this.#policy)) requests.add(request);
      } catch {
        // 読めない要求は数えない（Guard の判定は変えない）。
      }
    });
    source.on('requestfinished', end);
    source.on('requestfailed', end);
    source.on('close', (): void => {
      requests.clear();
      this.#inFlight.delete(source);
      this.#wakeIfIdle();
    });
  }

  /** 飛んでいる更新の数（付けたすべての Context の和）。 */
  inFlightCount(): number {
    let count = 0;
    for (const requests of this.#inFlight.values()) count += requests.size;
    return count;
  }

  whenIdle(): Promise<void> {
    if (this.inFlightCount() === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.#idleWaiters.add(resolve);
    });
  }

  #wakeIfIdle(): void {
    if (this.inFlightCount() !== 0) return;
    const waiters = [...this.#idleWaiters];
    this.#idleWaiters.clear();
    for (const wake of waiters) wake();
  }
}
