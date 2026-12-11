// DEF-422: 開いた page の覆いの読み（押した直後・最後）を、候補をまとめた 1 回の読みにする。判定は、1 件ずつ読む今の道と同じ。
// - 全面のパネル: まとめた読みの判定・届いた物が、今の道と同じ。
// - scroll に反応して DOM が変わる画面: まとめた読みを捨てて今の道に戻り、今の道と同じ。
// - scroll-behavior:smooth の画面: 毎回同じ結果。
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureElementPathEngine } from '../../src/browser/element-path-engine.js';
import { discoverInteractionCandidates } from '../../src/interaction/discover-candidates.js';
import { readCoveredCandidates, readCoveredCandidatesEach, type CoveredReadOptions, type UnpressableCandidate } from '../../src/interaction/isolated-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';

const viewport = Object.freeze({ width: 1280, height: 720 });
const OPEN_ENDED_MS = 2_147_483_647;
const times = (count: number, of: (index: number) => string): string => Array.from({ length: count }, (_, index) => of(index + 1)).join('');

/** 本文のボタン 5 つ（縦に並び、多くは画面の外）と、押すと開く全面のパネル（中にボタン 3 つ）。左の外のボタン 1 つ。 */
const pageOf = (kind: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>t</title>'
  + `${kind === 'smooth' ? '<style>html{scroll-behavior:smooth}</style>' : ''}</head><body style="margin:0">`
  + '<header style="position:fixed;top:0;left:0;right:0;height:56px;background:#eee;z-index:10"><button type="button" id="menu">メニュー</button></header>'
  + `<main style="padding-top:60px"><h1>本文</h1>${times(5, (index) => `<section style="height:180px"><h2>節 ${String(index)}</h2>`
    + `<button type="button" style="margin-left:${index % 2 === 0 ? '8px' : '40%'}">詳しく ${String(index)}</button></section>`)}`
  + '<button type="button" style="position:absolute;left:-9999px;top:300px">外</button></main>'
  + '<script>document.getElementById("menu").addEventListener("click",()=>{const p=document.createElement("div");p.id="panel";'
  + 'p.style.cssText="position:fixed;inset:0;z-index:20;background:#fff;overflow:auto";'
  + 'p.innerHTML="<h2>案内</h2><button type=button>項目 甲</button><button type=button>項目 乙</button><button type=button>閉じる</button>";document.body.append(p);});'
  // scroll に応じて上に帯が出る（scroll の事象で DOM が変わる）。
  + (kind === 'react' ? 'addEventListener("scroll",()=>{if(!document.getElementById("band")){const b=document.createElement("div");b.id="band";'
    + 'b.style.cssText="position:fixed;left:0;right:0;top:0;height:50vh;background:#ccc;z-index:30";document.body.append(b);}});' : '')
  + '</script></body></html>';

let browser: Browser;
useHeadlessChromium((launched) => { browser = launched; });
let server: LoopbackHttpServer;
beforeAll(async () => {
  await ensureElementPathEngine();
  server = await startLoopbackHttpServer((request, response) => {
    const kind = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('k') ?? 'full';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(pageOf(kind));
  });
});
afterAll(async () => { await server.close(); });

type Read = typeof readCoveredCandidates;
interface Outcome { readonly result: string; readonly fallbacks: number; readonly ms: number }

/** パネルを開いた page で、押す予定の物（覆い）と主の画面で画面の外だった物（外）を、`read` で読む（押した直後か最後か）。 */
const readOn = async (page: Page, kind: string, read: Read, atPress: boolean): Promise<Outcome> => {
  await page.goto(`${server.origin}/?k=${kind}`);
  await page.click('#menu');
  const found = (await discoverInteractionCandidates(page)).candidates;
  const pressed = found.find(({ accessibleName }) => accessibleName === 'メニュー');
  if (pressed === undefined) throw new Error('no pressed');
  const asked = found.filter((candidate) => candidate !== pressed)
    .map((candidate): UnpressableCandidate => ({ candidate, reason: candidate.accessibleName === '外' ? 'TARGET_OUTSIDE_VIEWPORT' : 'TARGET_COVERED_BY_OTHER' }));
  const reached: string[] = [];
  let fallbacks = 0;
  const options: CoveredReadOptions = {
    keepPosition: atPress, ...(atPress ? {} : { appeared: ['#panel'] }), ledger: new SafetyLedger(),
    onReached: ({ candidate }) => { reached.push(candidate.accessibleName); }, onFallback: () => { fallbacks += 1; },
  };
  const startedAt = performance.now();
  const covered = await read(page, asked, pressed, Date.now() + OPEN_ENDED_MS, options);
  const ms = performance.now() - startedAt;
  const lines = covered.map(({ candidate, reason, coverAppeared }) => `${candidate.accessibleName}:${reason}:${String(coverAppeared === true)}`);
  return { result: JSON.stringify({ lines, reached }), fallbacks, ms };
};

const within = async <T>(work: (page: Page) => Promise<T>): Promise<T> => {
  const context = await browser.newContext({ viewport });
  try {
    return await work(await context.newPage());
  } finally {
    await context.close();
  }
};

describe('DEF-422: the covered read in one batch', () => {
  it('reads the same as one by one under a full panel', async () => {
    await within(async (page) => {
      for (const atPress of [true, false]) {
        const each = await readOn(page, 'full', readCoveredCandidatesEach, atPress);
        const batch = await readOn(page, 'full', readCoveredCandidates, atPress);
        console.info(`[DEF-422] full atPress=${String(atPress)}: each ${String(Math.round(each.ms))} ms, batch ${String(Math.round(batch.ms))} ms`);
        expect([batch.result, batch.fallbacks]).toEqual([each.result, 0]);
      }
    });
  });

  it('goes back to one by one where the page changes on scroll, and reads the same', async () => {
    await within(async (page) => {
      const each = await readOn(page, 'react', readCoveredCandidatesEach, false);
      const batch = await readOn(page, 'react', readCoveredCandidates, false);
      expect([batch.result, batch.fallbacks]).toEqual([each.result, 1]);
    });
  });

  it('reads the same every time on a smooth-scrolling page', async () => {
    await within(async (page) => {
      const first = await readOn(page, 'smooth', readCoveredCandidates, false);
      expect(first.fallbacks).toBe(0);
      expect((await readOn(page, 'smooth', readCoveredCandidates, false)).result).toBe(first.result);
      expect((await readOn(page, 'smooth', readCoveredCandidates, false)).result).toBe(first.result);
    });
  });
});
