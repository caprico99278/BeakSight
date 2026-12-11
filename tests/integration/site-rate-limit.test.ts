// R12-U1: サイトの 429 を、読み込みの間隔の持ち主（pacer）に知らせる（`BrowserContextFactory` の 1 か所の見張り）。
// - サイトの JS が送る背景の通信と、BeakSight が自分で読み込む画面の 429 で、Run 全体の間隔に切り替わり、次の読み込みは `Retry-After` を待つ。
// - 許可していない Origin（埋め込みの別のサイト）の 429 では切り替わらない。
// 相手は 127.0.0.1 の 2 つのサーバ。待ちは偽の時計（`sleep` が時刻を進める）で、本当には待たない。
import type { Browser } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { createNavigationPacer, type LaneNavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { launchTestDefaultChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const RETRY_AFTER_SECONDS = 120;
const VIEWPORT = Object.freeze({ width: 800, height: 600 });

/** 429 を返す口（`Retry-After` つき）。 */
const LIMITED_PATH = '/api/poll';

describe('R12-U1: the factory tells the pacer about the 429 responses of the site', () => {
  let browser: Browser;
  let other: LoopbackHttpServer;
  let site: LoopbackHttpServer;
  const factories: BrowserContextFactory[] = [];

  beforeAll(async () => {
    browser = await launchTestDefaultChromium();
    const limited = (response: Parameters<Parameters<typeof startLoopbackHttpServer>[0]>[1]): void => {
      response.writeHead(429, { 'retry-after': String(RETRY_AFTER_SECONDS), 'access-control-allow-origin': '*', 'content-type': 'text/plain' }).end('limited');
    };
    other = await startLoopbackHttpServer((request, response) => {
      if (request.url === LIMITED_PATH) {
        limited(response);
        return;
      }
      response.writeHead(404).end();
    });
    site = await startLoopbackHttpServer((request, response) => {
      if (request.url === LIMITED_PATH || request.url === '/limited-page') {
        limited(response);
        return;
      }
      const target = request.url === '/embedded' ? `${other.origin}${LIMITED_PATH}` : LIMITED_PATH;
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>t</title><script>fetch(${JSON.stringify(target)})</script>`);
    });
  });

  afterEach(async () => {
    await Promise.all(factories.splice(0).map((factory) => factory.close()));
  });

  afterAll(async () => {
    await Promise.all([site?.close(), other?.close()]);
    await browser?.close();
  });

  /** 偽の時計の pacer（`sleep` は時刻を進める）と、それを持つ factory で `path` を読み、`responseOrigin` の 429 を受けるまで待つ。 */
  const loadAndReceive429 = async (path: string, responseOrigin: string): Promise<{ readonly pacer: LaneNavigationPacer; readonly sleeps: number[] }> => {
    let nowMs = 1_000_000;
    const sleeps: number[] = [];
    const pacer = createNavigationPacer({
      minIntervalMs: 0,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
    });
    const factory = new BrowserContextFactory(browser, createTestConfig(site.origin), () => new SafetyLedger(), {
      ...TEST_FACTORY_OPTIONS,
      navigationPacer: pacer,
    });
    factories.push(factory);
    const context = await factory.createPassiveContext(VIEWPORT);
    const page = await factory.createPassivePage(context);
    const received = page.waitForResponse((response) => response.status() === 429 && response.url().startsWith(responseOrigin));
    await page.goto(`${site.origin}${path}`).catch(() => undefined);
    await received;
    await factory.closePassiveContext(context);
    return { pacer, sleeps };
  };

  it('switches to the run-wide interval and waits for Retry-After on a background request of the site', async () => {
    const { pacer, sleeps } = await loadAndReceive429('/', site.origin);

    expect(pacer.usesRunWideInterval()).toBe(true);
    await expect(pacer.beforeNavigation()).resolves.toBe(RETRY_AFTER_SECONDS * 1_000);
    expect(sleeps).toEqual([RETRY_AFTER_SECONDS * 1_000]);
  });

  it('does the same on a page that BeakSight loads itself', async () => {
    const { pacer } = await loadAndReceive429('/limited-page', site.origin);

    expect(pacer.usesRunWideInterval()).toBe(true);
    await expect(pacer.beforeNavigation()).resolves.toBe(RETRY_AFTER_SECONDS * 1_000);
  });

  it('does not switch on a 429 of an origin that is not allowed (an embedded other site)', async () => {
    const { pacer, sleeps } = await loadAndReceive429('/embedded', other.origin);

    expect(pacer.usesRunWideInterval()).toBe(false);
    await expect(pacer.beforeNavigation()).resolves.toBe(0);
    expect(sleeps).toEqual([]);
  });
});
