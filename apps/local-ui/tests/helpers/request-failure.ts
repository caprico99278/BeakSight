/**
 * 画面の操作の Server Function の呼び出しが例外で終わったときに、画面が失敗を 1 行で見せることを確かめる補助（D-03。共通の読み方
 * `settleServerFunction` の `REQUEST_FAILED`）。
 * - 失敗の 1 行: `data-testid` は操作ごと、`data-reason="REQUEST_FAILED"`、文はカタログの `LOCAL_UI_TEXT.requestFailed`。
 * - 失敗の起こし方（テストだけの操作。`page.route` の処理）:
 *   - 通信の誤り: 要求を止める（`route.abort('failed')`）。
 *   - 入力の検証の誤り（本物の画面のサーバが 400 を返す）: 画面が送る本文を、スキーマに合わない値に差し替える。
 *   - CSRF の誤り（本物の画面のサーバが 403 を返す）: 同じ要求を、CSRF の確かめで拒まれる header の組（`server-guards.test.ts` の `cross-site`）で
 *     送り直し、本物の応答をページへ返す。
 *   作った応答（`route.fulfill` に書いた 400・403）は使わない（本物のサーバの拒否で確かめる）。
 * わざと起こした読み込みの誤りは、Chromium が console に `Failed to load resource: ` で出す。テストは、その記録だけを `takeConsoleErrors` で外す。
 */
import type { Locator, Page, Route } from 'playwright';
import { expect } from 'vitest';
import { LOCAL_UI_TEXT } from '../../../../src/presentation/messages.js';
import { encodeServerFunctionPayload } from './server-functions.ts';

/** 要求が届かなかった結果の印（`data-reason`）。 */
export const REQUEST_FAILED_REASON = 'REQUEST_FAILED';

/** わざと止めた・拒ませた要求で、Chromium が console に出す誤り（テストがわざと起こしたもの）。 */
export const LOAD_FAILURE_PATTERN = /^Failed to load resource: /u;

/** HTTP の状態（本物の画面のサーバの拒否）。 */
export const REQUEST_FAILURE_STATUS = Object.freeze({ BAD_REQUEST: 400, FORBIDDEN: 403 });

/** 操作ごとの失敗の 1 行（`data-testid` と `data-reason="REQUEST_FAILED"`）。 */
export const requestFailedLineOf = (scope: Page | Locator, testId: string): Locator =>
  scope.locator(`[data-testid="${testId}"][data-reason="${REQUEST_FAILED_REASON}"]`);

/** 失敗の 1 行が出て、文がカタログの文であることを確かめる。 */
export const expectRequestFailedLine = async (scope: Page | Locator, testId: string, timeoutMs: number, name: string): Promise<void> => {
  const line = requestFailedLineOf(scope, testId);
  await line.waitFor({ timeout: timeoutMs });
  expect(await line.count(), name).toBe(1);
  expect(await line.textContent(), name).toBe(LOCAL_UI_TEXT.requestFailed);
};

/** テストだけの操作: 要求を通信の誤りで終える（Server Function の呼び出しが例外を投げる）。 */
export const abortRequest = (route: Route): Promise<void> => route.abort('failed');

/** テストだけの操作: 画面が送る本文を、スキーマに合わない値（`data`）に差し替える（本物の画面のサーバが 400 を返す）。 */
export const continueWithInvalidInput = (data: unknown) => (route: Route): Promise<void> =>
  route.continue({ postData: encodeServerFunctionPayload(data) });

/**
 * テストだけの操作: 同じ要求を、CSRF の確かめで拒まれる header の組（別のサイトから）でテストの側から画面のサーバへ送り、本物の画面のサーバの応答（403）を
 * そのままページへ返す。Chromium は `Sec-Fetch-Site` をブラウザが付けるので、`route.continue` の header では差し替わらない（確かめた: 200 のまま
 * 届いた）。そのため、送るのは `route.fetch`（Cookie はページの context と同じ）で、返すのは受け取った応答だけ（応答を作らない）。
 */
export const continueAsCrossSite = async (route: Route): Promise<void> => {
  const request = route.request();
  const response = await route.fetch({ headers: { ...request.headers(), 'sec-fetch-site': 'cross-site', origin: new URL(request.url()).origin } });
  await route.fulfill({ response });
};

/** 画面が送った要求への本物の応答の状態を待つ（`isRequest` は `page.route` と同じ判定）。押す前に呼び、押した後に待つ。 */
export const responseStatusOf = (page: Page, isRequest: (url: URL) => boolean, timeoutMs: number): Promise<number> =>
  page.waitForResponse((response) => isRequest(new URL(response.url())), { timeout: timeoutMs }).then((response) => response.status());
