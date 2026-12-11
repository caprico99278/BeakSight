// DEF-100 fix（サイトへの負荷の手順書 `doc/spec/site-load.md` の「ページの読み込みの間隔」）: Guard の、main frame の文書の要求を送った時刻の
// 記録の口（`PassiveRequestGuardOptions.onMainFrameDocumentSent`）と、factory の `navigationPacer` の渡し方を、本物の Guard と Chromium で確かめる。
// - page の main frame の文書の要求ごとに、送った時点（Request の段階で進めた直後）と、応答を受けた時点（Response の段階）に呼ぶ。iframe の文書の
//   要求では呼ばない。最後の呼び出しは、要求がサーバに届いた後である（次の読み込みの間隔の起点が、届いた時刻より前にならない）。
// - PERF-03 fix round 1（C-1a）: 読み込みの確定の口（`onMainFrameLoadSettled`。factory は pacer の `settleNavigationPermit`）は、main frame の最後の応答で
//   1 回だけ呼ぶ（302 の応答と iframe では呼ばない）。fix round 2（N-1）: 送った時点の口（`onMainFrameRequestContinued`。factory は `bindNavigationPermit`）と
//   確定の口は、Context ごとの同じ印で呼ぶ。
// - 口の例外は違反 `GUARD_DOCUMENT_SENT_RECORD_FAILED` に記録し、読み込みは続ける。関数でない口と、記録の関数を持たない pacer は `TypeError`。
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { LaneNavigationPacer, NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { installPassiveRequestGuard } from '../../src/safety/passive-request-guard.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

/** iframe のないページ。 */
const PLAIN_PATH = '/plain';
/** 同じ Origin の iframe（`FRAME_PATH`）を持つページ。 */
const FRAMED_PATH = '/framed';
const FRAME_PATH = '/frame';
/** `PLAIN_PATH` への 302 のリダイレクト。 */
const REDIRECT_PATH = '/redirect';
/** 1 回の文書の要求で口が呼ばれる回数（送った時点と、応答を受けた時点）。 */
const CALLS_PER_DOCUMENT = 2;

let browser: Browser;
useHeadlessChromium((launched) => {
  browser = launched;
});

const servers: LoopbackHttpServer[] = [];
const factories: BrowserContextFactory[] = [];
afterEach(async () => {
  for (const factory of factories.splice(0)) {
    await factory.close();
  }
  for (const server of servers.splice(0)) {
    await server.close();
  }
});

/** 受け取った要求の path と時刻（`Date.now()`）を記録する、テストの中だけのサーバ。 */
async function startSite(): Promise<{ readonly origin: string; readonly received: { readonly pathname: string; readonly atMs: number }[] }> {
  const received: { pathname: string; atMs: number }[] = [];
  const server = await startLoopbackHttpServer((request, response) => {
    const pathname = (request.url ?? '/').split(/[?#]/u, 1)[0] ?? '/';
    received.push({ pathname, atMs: Date.now() });
    if (pathname === REDIRECT_PATH) {
      response.writeHead(302, { location: PLAIN_PATH });
      response.end();
      return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(pathname === FRAMED_PATH ? `<p>framed</p><iframe title="frame" src="${FRAME_PATH}"></iframe>` : '<p>page</p>');
  });
  servers.push(server);
  return { origin: server.origin, received };
}

/** 口が呼ばれた時刻（`Date.now()`）を記録する pacer の記録の口だけを持つ部品。 */
function recordingSentPacer(
  calls: number[],
  settles: number[] = [],
  sources: { binds: unknown[]; settles: unknown[] } = { binds: [], settles: [] },
): Pick<NavigationPacer, 'recordDocumentRequestSent'> & Pick<LaneNavigationPacer, 'settleNavigationPermit' | 'bindNavigationPermit'> {
  return {
    recordDocumentRequestSent: () => {
      calls.push(Date.now());
    },
    // PERF-03 fix round 1（C-1a）: 読み込みの確定の知らせ（リダイレクトの最後の応答）。fix round 2（N-1）: 送った時点で Context の印に結ぶ。
    settleNavigationPermit: (_lane, source) => {
      settles.push(Date.now());
      sources.settles.push(source);
    },
    bindNavigationPermit: (_lane, source) => {
      sources.binds.push(source);
    },
  };
}

function factoryFor(origin: string, navigationPacer: Pick<NavigationPacer, 'recordDocumentRequestSent'>): BrowserContextFactory {
  const config = createTestConfig(origin, '/');
  const factory = new BrowserContextFactory(browser, config, () => new SafetyLedger(), { ...TEST_FACTORY_OPTIONS, navigationPacer });
  factories.push(factory);
  return factory;
}

describe('DEF-100 fix: the Guard records the time a main frame document request was sent and answered', () => {
  it('calls the hook when it sends a main frame document and when its response arrives, and not for an iframe document', async () => {
    const site = await startSite();
    const calls: number[] = [];
    const settles: number[] = [];
    const sources = { binds: [] as unknown[], settles: [] as unknown[] };
    const factory = factoryFor(site.origin, recordingSentPacer(calls, settles, sources));
    const config = createTestConfig(site.origin, '/');
    const context = await factory.createPassiveContext(config.viewports.primaryDesktop);
    const page = await factory.createPassivePage(context);

    await page.goto(`${site.origin}${PLAIN_PATH}`, { waitUntil: 'load' });
    expect(calls).toHaveLength(CALLS_PER_DOCUMENT);
    expect(settles).toHaveLength(1);
    const plainArrival = site.received.find(({ pathname }) => pathname === PLAIN_PATH)?.atMs ?? Number.NaN;
    // 最後の呼び出し（応答を受けた時点）は、要求がサーバに届いた後である。
    expect(calls.at(-1)).toBeGreaterThanOrEqual(plainArrival);

    calls.length = 0;
    settles.length = 0;
    await page.goto(`${site.origin}${FRAMED_PATH}`, { waitUntil: 'load' });
    // iframe の文書の要求もサーバに届くが、口は main frame の文書の要求の分だけ呼ばれる。
    expect(site.received.map(({ pathname }) => pathname)).toContain(FRAME_PATH);
    expect(calls).toHaveLength(CALLS_PER_DOCUMENT);
    expect(settles).toHaveLength(1);

    calls.length = 0;
    settles.length = 0;
    await page.goto(`${site.origin}${REDIRECT_PATH}`, { waitUntil: 'load' });
    // リダイレクトの元の要求（302 の応答を含む）と先の要求の、どちらも送った時点と応答を受けた時点で呼ばれる。最後の呼び出しは、リダイレクトの
    // 先がサーバに届いた後である。
    expect(calls).toHaveLength(2 * CALLS_PER_DOCUMENT);
    const redirectedArrival = site.received.filter(({ pathname }) => pathname === PLAIN_PATH).at(-1)?.atMs ?? Number.NaN;
    expect(calls.at(-1)).toBeGreaterThanOrEqual(redirectedArrival);
    // PERF-03 fix round 1（C-1a）: 読み込みの確定は、302 の応答では知らせず、リダイレクトの先の応答で 1 回だけ知らせる。
    expect(settles).toHaveLength(1);
    expect(settles[0]).toBeGreaterThanOrEqual(redirectedArrival);
    // fix round 2（N-1）: 送るたびに（リダイレクトの各歩も）この Context の印で結び、確定も同じ印で知らせる（ほかの Context の印とは違う）。
    expect(sources.binds.length).toBeGreaterThanOrEqual(2);
    expect(new Set([...sources.binds, ...sources.settles]).size).toBe(1);
    const otherContext = await factory.createPassiveContext(config.viewports.primaryDesktop);
    const otherPage = await factory.createPassivePage(otherContext);
    await otherPage.goto(`${site.origin}${PLAIN_PATH}`, { waitUntil: 'load' });
    expect(sources.settles.at(-1)).not.toBe(sources.settles[0]);
    await factory.closePassiveContext(otherContext);
    expect(factory.getSafetyLedger(context).snapshot().invariantViolations).toEqual([]);
    await factory.closePassiveContext(context);
  });

  it('records GUARD_DOCUMENT_SENT_RECORD_FAILED when the hook throws, and still loads the page', async () => {
    const site = await startSite();
    const factory = factoryFor(site.origin, {
      recordDocumentRequestSent: () => {
        throw new Error('fixture record failure');
      },
    });
    const config = createTestConfig(site.origin, '/');
    const context = await factory.createPassiveContext(config.viewports.primaryDesktop);
    const page = await factory.createPassivePage(context);

    const response = await page.goto(`${site.origin}${PLAIN_PATH}`, { waitUntil: 'load' });

    expect(response?.status()).toBe(200);
    expect(await page.textContent('p')).toBe('page');
    expect(factory.getSafetyLedger(context).snapshot().invariantViolations).toEqual(
      Array.from({ length: CALLS_PER_DOCUMENT }, () => ({ code: 'GUARD_DOCUMENT_SENT_RECORD_FAILED', message: 'fixture record failure' })),
    );
    await factory.closePassiveContext(context);
  });

  it('rejects a hook that is not a function, and a factory pacer without the record function, with TypeError', async () => {
    const site = await startSite();
    const context = await browser.newContext();
    try {
      await expect(installPassiveRequestGuard(context, new SafetyLedger(), new Set([site.origin]), {
        onMainFrameDocumentSent: 'record' as unknown as () => void,
      })).rejects.toThrow(TypeError);
    } finally {
      await context.close();
    }
    expect(() => new BrowserContextFactory(browser, createTestConfig(site.origin, '/'), () => new SafetyLedger(), {
      navigationPacer: {} as unknown as Pick<NavigationPacer, 'recordDocumentRequestSent'>,
    })).toThrow(TypeError);
  });
});
