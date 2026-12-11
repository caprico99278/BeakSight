// DEF-387: どこに置き直しても画面に見える面積がないと事実で言えるボタンは、押せるようになるのを待たずに `TARGET_OUTSIDE_VIEWPORT` で終える。少しでも見える・
// 動いている・動作中の CSS アニメーションの中にあるものは、今までどおり待って押す。
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { watchProgress } from '../../src/core/progress-watch.js';
import { discoverInteractionCandidates } from '../../src/interaction/discover-candidates.js';
import { auditInteraction, interactionPressStepOf, readCoveredCandidates, type InteractionAuditResult } from '../../src/interaction/isolated-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const viewport = Object.freeze({ width: 1280, height: 720 });
/** 見張りの反応なしの長さ（テストの値。早く終えられなければ、この長さの後に `STAGE_UNRESPONSIVE`・`STAGE_NEVER_QUIET` になる）。 */
const QUIET_LIMIT_MS = 3_000;
const OPEN_ENDED_MS = 2_147_483_647;

const button = (style: string): string =>
  `<button id="x" type="button" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')" style="${style}">target</button>`;
const SLIDES = (style: string, inner: string): string => `<div style="overflow:hidden;width:100vw"><div style="display:flex;${style}">${inner}</div></div>`;
const slide = (inner: string): string => `<div style="flex:0 0 100vw">${inner}</div>`;

/** どこに置き直しても見えない形。 */
const OUTSIDE: Readonly<Record<string, string>> = {
  'absolute, off the left': button('position:absolute;left:-9999px;top:200px'),
  'absolute, above the document': button('position:absolute;top:-300px;left:20px'),
  'fixed, above the screen': button('position:fixed;top:-100px;left:20px;height:40px'),
  'a closed drawer on the left': `<nav style="position:fixed;left:0;top:0;width:300px;height:100vh;transform:translateX(-100%)">${button('')}</nav>`,
  'a closed drawer on the right': `<nav style="position:fixed;right:0;top:0;width:300px;height:100vh;transform:translateX(100%)">${button('')}</nav>`,
  'a closed sheet below the screen': `<nav style="position:fixed;left:0;top:100vh;width:100%">${button('')}</nav>`,
  'the previous slide': SLIDES('transform:translateX(-100vw)', slide(button('')) + slide('now')),
  'visually hidden (1px, half outside)': button('position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0'),
  'a finished drawer animation that left it outside':
    `<style>#n{animation:s .1s both}@keyframes s{to{transform:translateX(-100%)}}</style><nav id="n" style="position:fixed;left:0;top:0;width:300px;height:100vh">${button('')}</nav>`,
  'on a page that keeps changing': `${button('position:absolute;left:-9999px;top:200px')}<p id="c"></p><script>setInterval(()=>{c.textContent=Date.now()},500)</script>`,
  'off the left of a smooth page': `<style>html{scroll-behavior:smooth}</style>${button('position:fixed;left:-9999px;top:200px')}`,
};
/** 押せる形（早く終えない守り）。 */
const REACHED: Readonly<Record<string, string>> = {
  'in the page': button(''),
  'off the right, reached by scrolling': `<div style="position:absolute;left:3000px;top:100px">${button('')}</div>`,
  'the next slide': SLIDES('', slide('now') + slide(button(''))),
  'off the right and low in a smooth page': `<style>html{scroll-behavior:smooth}</style><div style="position:absolute;left:3000px;top:2500px">${button('')}</div>`,
  '30% showing': button('position:absolute;left:-210px;width:300px;top:100px'),
  'a drawer that comes in by a delayed CSS animation':
    `<style>#n{animation:s .3s 1s both}@keyframes s{from{transform:translateX(-100%)}to{transform:none}}</style><nav id="n" style="position:fixed;left:0;top:0;width:300px;height:100vh">${button('')}</nav>`,
  'moving in frame by frame':
    `${button('position:fixed;left:-3000px;top:200px')}<script>let l=-3000;const step=()=>{l=Math.min(100,l+40);x.style.left=l+'px';if(l<100)requestAnimationFrame(step)};requestAnimationFrame(step)</script>`,
};
const CALLS_PER_SCROLL = `${button('position:absolute;left:-9999px;top:2500px')}<script>addEventListener('scroll',()=>fetch('/scrolled'))</script>`;
// hover の少し後に画面の外へ出る（hover は終わり、押す前に外れている）。
const LEAVES_ON_HOVER = `${button('position:absolute;left:20px;top:200px')}<script>x.addEventListener('mousemove',()=>requestAnimationFrame(()=>{x.style.left='-9999px'}))</script>`;
const PAGES: Readonly<Record<string, string>> = { ...OUTSIDE, ...REACHED, 'calls per scroll': CALLS_PER_SCROLL, 'leaves on hover': LEAVES_ON_HOVER };

let browser: Browser;
useHeadlessChromium((launched) => { browser = launched; });
let server: LoopbackHttpServer;
let scrollRequests = 0;
beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/scrolled') {
      scrollRequests += 1;
      response.writeHead(204).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(`<!doctype html><link rel="icon" href="data:,"><style>body{margin:0}</style><h1>p</h1>${PAGES[url.searchParams.get('s') ?? ''] ?? ''}<div style="height:3000px">body</div>`);
  });
});
afterAll(async () => { await server.close(); });

const urlOf = (name: string): string => `${server.origin}/?s=${encodeURIComponent(name)}`;
const audit = async (name: string, pressTrail = false): Promise<InteractionAuditResult> => {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(urlOf(name));
  const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
  await context.close();
  if (candidate === undefined) throw new Error('no candidate');
  const factory = new BrowserContextFactory(browser, createTestConfig(server.origin, '/', {}), () => new SafetyLedger(), TEST_FACTORY_OPTIONS);
  scrollRequests = 0;
  let running: Promise<InteractionAuditResult> | undefined;
  await watchProgress((progress) => {
    running = auditInteraction({
      sessionFactory: (size) => factory.createInteractionSession(size), targetUrl: urlOf(name), candidate, viewport,
      navigationTimeoutMs: OPEN_ENDED_MS, timeoutMs: OPEN_ENDED_MS, cleanupTimeoutMs: 6_000, deadlineAtMs: Date.now() + OPEN_ENDED_MS, progress,
      ...(pressTrail ? { pressTrail: [interactionPressStepOf(candidate)] } : {}),
    });
    return running;
  }, { quietLimitMs: QUIET_LIMIT_MS });
  if (running === undefined) throw new Error('not started');
  return running;
};

describe('DEF-387: a target with no visible area in any placement', () => {
  it.each(Object.keys(OUTSIDE))('ends without waiting: %s', async (name) => {
    const result = await audit(name);
    expect([result.status, result.reason, result.notVerifiableKind, result.safety.invariantViolationCount])
      .toEqual(['NOT_VERIFIABLE', 'TARGET_OUTSIDE_VIEWPORT', 'OBSERVED_NO_CHANGE', 0]);
  });

  it.each(Object.keys(REACHED))('is still pressed: %s', async (name) => {
    const result = await audit(name);
    expect([result.status, result.reason]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED']);
  });

  it('makes a page that calls per scroll send only a few requests', async () => {
    const result = await audit('calls per scroll');
    expect(result.reason).toBe('TARGET_OUTSIDE_VIEWPORT');
    // 下準備の置き直し（2 回）と、見える面積の読み取り（2 回）で、置き場所が変わった分だけ。
    expect(scrollRequests).toBeLessThanOrEqual(4);
  });

  it('ends without waiting when the hover put it outside, before the click', async () => {
    const result = await audit('leaves on hover');
    expect([result.status, result.reason]).toEqual(['NOT_VERIFIABLE', 'TARGET_OUTSIDE_VIEWPORT']);
  });

  it('is not pressed again in a trail', async () => {
    const result = await audit('absolute, off the left', true);
    expect(result.reason).toBe('TRAIL_NOT_REPRODUCED');
    expect(result.reasonDetail).toContain('OUTSIDE_VIEWPORT');
  });

  it('is read as still outside in an opened state, and not as covered', async () => {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const stillOf = async (name: string, reason: 'TARGET_OUTSIDE_VIEWPORT' | 'TARGET_COVERED_BY_OTHER'): Promise<number> => {
      await page.goto(urlOf(name));
      const candidate = (await discoverInteractionCandidates(page)).candidates.find(({ accessibleName }) => accessibleName === 'target');
      if (candidate === undefined) throw new Error('no candidate');
      return (await readCoveredCandidates(page, [{ candidate, reason }], candidate, Date.now() + OPEN_ENDED_MS, { ledger: new SafetyLedger() })).length;
    };
    expect(await stillOf('a closed drawer on the left', 'TARGET_OUTSIDE_VIEWPORT')).toBe(1);
    expect(await stillOf('a closed drawer on the left', 'TARGET_COVERED_BY_OTHER')).toBe(0);
    expect(await stillOf('in the page', 'TARGET_OUTSIDE_VIEWPORT')).toBe(0);
    await context.close();
  });
});
