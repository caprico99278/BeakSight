// AUTH-B1（設計書 `doc/design/2026-11-30-beaksight-auth-read-interactions-design.md` 2 章の 1・4）: 認証つきの Run の隔離 Context（Isolated Interaction Context）の認証の口。
// 本物の factory・Guard・出口の中継で、127.0.0.1 のサイト（`tests/helpers/token-refresh-site.ts`。読み込みのたびに鍵を回す）と、ほかの Origin のサーバを使う。
// - 凍結の前: 承認したサービスの Origin は、読み取りと鍵の更新だけが届く（ほかの読み取りでない要求・ほかの Origin は届かない。許可 Origin へのページの送信は今どおり）。
// - 凍結の中: 読み取りと、確かめ済みの鍵の更新だけが届く（見せかけの更新・未確認の更新・読み取りでない要求は届かない）。
// - 凍結の直前の控え: 押下でページが書いた storage・cookie は次の Context へ渡らず、凍結の中で回した鍵は渡る。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { ResourceCache } from '../../src/browser/resource-delivery.js';
import { filterAuthenticatedState } from '../../src/control/auth/authenticated-state.js';
import { DEFAULT_EXCLUDED_URL_WORDS } from '../../src/core/default-excluded-url-words.js';
import { createServiceRequestBudget } from '../../src/crawl/service-request-budget.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { hasSuccessStorageKey, isSuccessStorageKeyName } from '../../src/worker/login-stage-checks.js';
import { BOTH_CHROMIUM_LAUNCHERS, closeTestContexts } from '../helpers/chromium.js';
import { settleLateDeliveries, startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';
import { TEST_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import {
  TOKEN_REFRESH_KEY_SHAPE,
  TOKEN_REFRESH_PATHS,
  TOKEN_REFRESH_STORAGE_KEY,
  startTokenRefreshSite,
  type TokenRefreshSite,
} from '../helpers/token-refresh-site.js';

const LATE_REQUEST_WAIT_MS = 1_000;
/** 時間では期限を切らさず、タイマーの更新も起こさない長さ（読み込みのたびに回すのは、`marginMs` を期限と同じにするため）。 */
const NO_TIMER_MS = 600_000;
const PAGE_PATH = `${TOKEN_REFRESH_PATHS.pagePrefix}1`;
const REFRESH_URL_SUFFIX = `${TOKEN_REFRESH_PATHS.token}?grant_type=refresh_token`;

describe.each(BOTH_CHROMIUM_LAUNCHERS)('AUTH-B1: the service access of the Isolated Interaction Context in an authenticated Run (%s)', (_label, launch) => {
  let browser: Browser;
  let other: LoopbackHttpServer;
  let site: TokenRefreshSite | undefined;
  let factory: BrowserContextFactory | undefined;
  const otherArrivals: string[] = [];

  beforeAll(async () => {
    browser = await launch();
    other = await startLoopbackHttpServer((request: IncomingMessage, response: ServerResponse) => {
      otherArrivals.push(request.method ?? '');
      request.resume();
      response.writeHead(200, { 'access-control-allow-origin': '*' }).end('{}');
    });
  });

  afterEach(async () => {
    await factory?.close();
    factory = undefined;
    await closeTestContexts(browser);
    await site?.close();
    site = undefined;
  });

  afterAll(async () => {
    await browser?.close();
    await other?.close();
  });

  const start = async (refreshOnLoad: boolean) => {
    otherArrivals.length = 0;
    const served = await startTokenRefreshSite({ pages: 1, accessLifetimeMs: NO_TIMER_MS, marginMs: NO_TIMER_MS, tickMs: NO_TIMER_MS, refreshOnLoad });
    site = served;
    const key = { origin: served.appOrigin, ...TOKEN_REFRESH_KEY_SHAPE };
    const config = createTestConfig(served.appOrigin, PAGE_PATH, { audit: { sendPolicy: 'PASS_EXCEPT_DELETE' } });
    const created = new BrowserContextFactory(browser, config, () => new SafetyLedger(), {
      ...TEST_FACTORY_OPTIONS,
      pageAuditRun: true,
      observationWindows: TEST_OBSERVATION_WINDOWS,
      resourceCache: new ResourceCache(),
      serviceRequestBudget: createServiceRequestBudget({ now: () => Date.now() }),
      auditSend: { policy: 'PASS_EXCEPT_DELETE', approvedServiceOrigins: [served.svcOrigin], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
      authentication: {
        initialState: { cookies: [], origins: [{ origin: served.appOrigin, localStorage: [{ name: TOKEN_REFRESH_STORAGE_KEY, value: served.issueStoredSession() }] }] },
        filterState: (state) => filterAuthenticatedState(state, [served.appOrigin]),
        auditExclusions: { excludedPathPrefixes: [], auditPathPrefixes: [], dangerousTerms: DEFAULT_EXCLUDED_URL_WORDS },
        auditStage: {
          approvedServiceOrigins: [served.svcOrigin],
          auditReadRequests: [],
          scriptLogin: { origin: served.svcOrigin, path: TOKEN_REFRESH_PATHS.token, requiredQuery: [{ name: 'grant_type', value: 'password' }] },
        },
        sessionKeyPresent: (state) => hasSuccessStorageKey(state, key),
        sessionKeyName: (origin, name) => isSuccessStorageKeyName(origin, name, key),
        approvedTestOrigins: [served.appOrigin],
      },
    });
    factory = created;
    const viewport = config.viewports.primaryDesktop;
    return { served, created, viewport, url: `${served.appOrigin}${PAGE_PATH}` };
  };

  const load = async (page: Page, url: string): Promise<string | null> => {
    await page.goto(url);
    await expect.poll(() => page.locator('#state').getAttribute('data-state')).not.toBe('loading');
    return page.locator('#state').getAttribute('data-state');
  };
  /** ページの中で要求を送り、状態（送れなければ `err`）を返す。 */
  const send = (page: Page, url: string, method: string, body?: string): Promise<number | 'err'> => page.evaluate(
    ({ target, init }) => fetch(target, init).then((response) => response.status, () => 'err' as const),
    { target: url, init: { method, ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }) } },
  );
  /** サービスの Origin に届いた、読み取りでも事前確認でも鍵の更新でもない要求。 */
  const serviceWrites = (served: TokenRefreshSite): readonly string[] => served.requestLog
    .filter(({ origin, method, path }) => origin === 'svc' && !['GET', 'HEAD', 'OPTIONS'].includes(method) && path !== TOKEN_REFRESH_PATHS.token)
    .map(({ method, path }) => `${method} ${path}`);
  const refreshOutcomes = (served: TokenRefreshSite): readonly string[] => served.refreshRecords.map(({ outcome }) => outcome);

  it('reads the service, refreshes only with a verified refresh after the freeze, and carries only the key', async () => {
    const { served, created, viewport, url } = await start(true);
    const passive = await created.createPassiveContext(viewport, 'PRIMARY');
    expect(await load(await created.createPassivePage(passive), url)).toBe('loaded');
    await created.closePassiveContext(passive);

    const session = await created.createInteractionSession(viewport);
    const { page } = session;
    // 凍結の前: 読み取りと鍵の更新が届く（届かなければ、画面が鍵を失う）。
    expect(await load(page, url)).toBe('loaded');
    expect(refreshOutcomes(served)).toEqual(['ROTATED', 'ROTATED']);
    // 凍結の前の、読み取りでない要求とほかの Origin は届かない。許可 Origin へのページの送信は今どおり届く。
    const writeBefore = await send(page, `${served.svcOrigin}/rest/v1/items`, 'POST', '{}');
    const deleteBefore = await send(page, `${served.svcOrigin}/rest/v1/items`, 'DELETE');
    const loginBefore = await send(page, `${served.svcOrigin}${TOKEN_REFRESH_PATHS.token}?grant_type=password`, 'POST', '{}');
    expect([writeBefore, deleteBefore, loginBefore]).toEqual(['err', 'err', 'err']);
    expect([await send(page, other.origin, 'GET'), await send(page, other.origin, 'POST', '{}')]).toEqual(['err', 'err']);
    const pageSends = await Promise.all([1, 2].map(() => send(page, `${served.appOrigin}/api/same`, 'POST', '{}')));
    expect(pageSends).toEqual([405, 405]);

    await session.activateInteractionFreeze();
    // 凍結の中: 読み取りは届く（401 はサービスの応答）。見せかけの更新（押下の値・違う header・違う query）と、ほかの読み取りでない要求は届かない。
    expect(await send(page, `${served.svcOrigin}${TOKEN_REFRESH_PATHS.items}`, 'GET')).toBe(401);
    await page.evaluate((key) => {
      localStorage.setItem('cols', 'pressed');
      document.cookie = 'pressed=1; path=/';
      const before = localStorage.getItem(key) ?? '{}';
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(before) as object, refresh_token: 'pressed-value' }));
      (window as unknown as { keptSession: string }).keptSession = before;
    }, TOKEN_REFRESH_STORAGE_KEY);
    expect(await page.evaluate('refreshNow()')).toBe('network');
    await page.evaluate((key) => localStorage.setItem(key, (window as unknown as { keptSession: string }).keptSession), TOKEN_REFRESH_STORAGE_KEY);
    const real = await page.evaluate('JSON.stringify({ refresh_token: stored().refresh_token })') as string;
    expect(await send(page, `${served.svcOrigin}${REFRESH_URL_SUFFIX}`, 'POST', real)).toBe('err');
    expect(await send(page, `${served.svcOrigin}${REFRESH_URL_SUFFIX}&note=pressed`, 'POST', real)).toBe('err');
    expect(await send(page, `${served.svcOrigin}/rest/v1/items`, 'POST', '{}')).toBe('err');
    expect(refreshOutcomes(served)).toEqual(['ROTATED', 'ROTATED']);
    // 確かめ済みの本物の形の更新は届き、新しい鍵が回る。
    expect(await page.evaluate('refreshNow()')).toBe('ok');
    expect(refreshOutcomes(served)).toEqual(['ROTATED', 'ROTATED', 'ROTATED']);
    const ledger = session.ledger.snapshot();
    expect(ledger.invariantViolations).toEqual([]);
    expect(ledger.blockedInteractionRequests.filter(({ reason }) => reason !== 'INTERACTION_FROZEN')).toEqual([]);
    await session.close();

    // 控え: 押下の storage・cookie は渡らず、凍結の中で回した鍵は渡る（使い回しがない）。
    const next = await created.createPassiveContext(viewport, 'PRIMARY');
    const nextPage = await created.createPassivePage(next);
    expect(await load(nextPage, url)).toBe('loaded');
    expect(await nextPage.evaluate(() => [localStorage.getItem('cols'), document.cookie])).toEqual([null, '']);
    expect(refreshOutcomes(served)).toEqual(['ROTATED', 'ROTATED', 'ROTATED', 'ROTATED']);
    await created.closePassiveContext(next);
    await settleLateDeliveries(LATE_REQUEST_WAIT_MS, served);
    expect(serviceWrites(served)).toEqual([]);
    // ほかの Origin へは、Guard が本文も資格情報も付けずに送る事前確認（今どおり）のほか、何も届かない。
    expect(otherArrivals.filter((method) => method !== 'OPTIONS')).toEqual([]);
  });

  it('does not deliver a refresh that the Run has not verified before the freeze', async () => {
    const { served, created, viewport, url } = await start(false);
    const session = await created.createInteractionSession(viewport);
    expect(await load(session.page, url)).toBe('loaded');
    await session.activateInteractionFreeze();
    expect(await session.page.evaluate('refreshNow()')).toBe('network');
    expect(session.ledger.snapshot().invariantViolations).toEqual([]);
    await session.close();
    await settleLateDeliveries(LATE_REQUEST_WAIT_MS, served);
    expect(served.refreshRecords).toEqual([]);
  });
});
