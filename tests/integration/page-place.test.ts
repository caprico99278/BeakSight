// R12-U6 の結合のテスト（既定の Chromium。サーバは 127.0.0.1 だけ）。リンク・重複する id・見出しの順の要素に、祖先の landmark（要素の名前と role）から決めた
// ページの中の置き場所を記録する。見出しが置き場所をまたぐときは `crossesLandmark: true`。サイトへの要求は増やさない（今ある読み取りの中で読む）。
import type { Browser, Page } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { discoverLinks } from '../../src/browser/discover-links.js';
import type { Viewport } from '../../src/config/types.js';
import { createPageId } from '../../src/core/ids.js';
import { collectAccessibilityEvidence } from '../../src/evidence/accessibility-collector.js';
import { collectDomEvidence } from '../../src/evidence/dom-collector.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { testContextsOf, useHeadlessChromium } from '../helpers/chromium.js';
import { withGuardedPassivePage } from '../helpers/gate-harness.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const VIEWPORT: Viewport = Object.freeze({ width: 1280, height: 800 });

// ヘッダー（要素）・メニュー（role）・本文（要素。中の区分の header はヘッダーにしない）・フッター（role）。見出しは h2（ヘッダー）→ h4（本文。またぐ）→
// h6（本文。またがない）の順で、axe の見出しの順の違反は h4 と h6。
const PAGE = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>置き場所</title></head><body>'
  + '<header><h2>サイトの名前</h2><a href="/top">ヘッダーのリンク</a><span id="dup">一</span></header>'
  + '<div role="navigation"><a href="/menu">メニューのリンク</a></div>'
  + '<main><h4 id="h4">本文の見出し</h4><a href="/body">本文のリンク</a><span id="dup">二</span>'
  + '<section><header><a href="/part">区分の見出しのリンク</a></header></section><h6 id="h6">本文の小見出し</h6></main>'
  + '<div role="contentinfo"><a href="/bottom">フッターのリンク</a><span id="dup">三</span></div>'
  + '</body></html>';

let browser: Browser;
let server: LoopbackHttpServer | undefined;

useHeadlessChromium((launched) => {
  browser = launched;
});

afterEach(async () => {
  const leftover = testContextsOf(browser);
  for (const context of leftover) {
    await context.close();
  }
  await server?.close();
  server = undefined;
  expect(leftover, 'Contexts left in the browser after the test').toHaveLength(0);
});

const onPage = async <T>(run: (page: Page, origin: string) => Promise<T>): Promise<T> => {
  server = await startLoopbackHttpServer((request, response) => {
    if (request.url !== '/') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  });
  const { origin } = server;
  const factory = new BrowserContextFactory(browser, createTestConfig(origin, '/'), () => new SafetyLedger(), TEST_FACTORY_OPTIONS);
  return withGuardedPassivePage(factory, VIEWPORT, async (page) => {
    await page.goto(`${origin}/`, { waitUntil: 'load' });
    return run(page, origin);
  });
};

describe('R12-U6: the places of the elements in the page', () => {
  it('records the places of the links, the duplicate ids and the headings out of order, from the landmark elements and roles', async () => {
    const { links, dom, accessibility } = await onPage(async (page, origin) => ({
      links: await discoverLinks(page, createPageId(1), { allowedOrigins: new Set([origin]), allowedQueryParameters: new Set() }),
      dom: await collectDomEvidence(page, createPageId(1)),
      accessibility: await collectAccessibilityEvidence(page),
    }));
    expect(links.links.map(({ rawHref, place }) => [rawHref, place])).toEqual([
      ['/top', 'HEADER'], ['/menu', 'NAV'], ['/body', 'MAIN'], ['/part', 'MAIN'], ['/bottom', 'FOOTER'],
    ]);
    expect(dom.duplicateIds.map(({ id, places }) => [id, places])).toEqual([['dup', ['HEADER', 'MAIN', 'FOOTER']]]);
    const headingOrder = accessibility.violations.find(({ ruleId }) => ruleId === 'heading-order');
    expect(headingOrder?.nodes.map(({ targetSelectors, headingPlace }) => [targetSelectors, headingPlace])).toEqual([
      [['#h4'], { place: 'MAIN', previousPlace: 'HEADER', crossesLandmark: true }],
      [['#h6'], { place: 'MAIN', previousPlace: 'MAIN', crossesLandmark: false }],
    ]);
  });
});
