// DEF-375（設計書 `doc/design/2026-12-01-beaksight-def-375-opened-state-image-position-design.md`）: 押下で変わった部分の読み取り（`src/evidence/opened-changes.ts`）と、
// 状態の画像に全部は見えていない対象だけを撮ること（`revealAndCapture` の `OPENED_STATE`）、位置を保って撮ること。既定の Chromium。置いただけの画面（通信なし）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { focusCheckOutcomeOf } from '../../src/audit/focus-check.js';
import { createPageId } from '../../src/core/ids.js';
import type { RevealCaptureEvidence } from '../../src/core/evidence-types.js';
import { collectFocusChecks } from '../../src/evidence/focus-check-collector.js';
import { changedTargetsSince, readShownElements, type PageValueHandle } from '../../src/evidence/opened-changes.js';
import { revealAndCapture, type RevealPage } from '../../src/evidence/reveal-and-capture.js';
import { captureViewportScreenshot } from '../../src/evidence/screenshot-collector.js';
import { useHeadlessChromium } from '../helpers/chromium.js';

let browser: Browser;
useHeadlessChromium((launched) => {
  browser = launched;
});

async function withPage(body: string, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    const page = await context.newPage();
    await page.setContent(`<!doctype html><style>body{margin:0}</style>${body}`);
    await run(page);
  } finally {
    await context.close();
  }
}

/** `#b` を押した（`act` を実行した）後の、変わった部分。 */
async function changedBy(page: Page, act: string): Promise<readonly string[] | null> {
  const before = await shownBefore(page);
  await page.evaluate(act);
  const changes = await changedTargetsSince(page, before);
  expect(changes?.complete).toBe(true);
  return changes?.selectors ?? null;
}

async function shownBefore(page: Page): Promise<PageValueHandle> {
  const pressed = await page.$('#b');
  const before = pressed === null ? null : await readShownElements(page, pressed);
  if (before === null) throw new Error('the fixture must be readable');
  return before;
}

const BUTTON = '<button type="button" id="b">押す</button>';

describe('DEF-375: the parts changed by a press', () => {
  it.each<readonly [string, string, string, readonly string[]]>([
    ['nothing changed', '<p id="t">x</p>', '0', ['#b']],
    ['a hidden part is shown (only the outermost)', '<section id="p" hidden><h2>a</h2><p>b</p></section>', 'p.hidden = false', ['#b', '#p']],
    ['a text far away is changed', '<p id="t">x</p><p>y</p>', 't.textContent = "z"', ['#b', '#t']],
    ['an element is added', '<div id="t"></div>', 't.innerHTML = "<p id=n>new</p>"', ['#b', '#t']],
    ['a part folded by its height is opened', '<div id="t" style="max-height:0;overflow:hidden"><p>x</p></div>', 't.style.maxHeight = "none"', ['#b', '#t']],
    ['a drawer outside the left of the document is drawn', '<div id="t" style="position:absolute;left:-400px;width:300px">x</div>', 't.style.left = "0"', ['#b', '#t']],
    ['a drawer outside the right of a document that cannot be moved', '<style>html{overflow-x:hidden}</style><div id="t" style="position:absolute;left:900px;width:300px">x</div>', 't.style.left = "0"', ['#b', '#t']],
    ['a menu that its static ancestor does not clip', '<div style="overflow:hidden;height:20px"><div id="t" hidden style="position:absolute;top:100px">x</div></div>', 't.hidden = false', ['#b', '#t']],
    ['a part inside an open shadow tree (its host)', '<div id="t"></div><script>t.attachShadow({ mode: "open" }).innerHTML = "<p hidden>x</p>"</script>', 't.shadowRoot.firstChild.hidden = false', ['#b', '#t']],
    // REV-375 の M-1・M-3・I-1・I-2。
    ['blank text nodes around an added part', '<main id="m"><div style="height:3000px">x</div></main>', 'm.append("\\n", Object.assign(document.createElement("p"), { id: "n", textContent: "new" }), "", "\\n ")', ['#b', '#n']],
    ['a one-pixel area only for a screen reader', '<div style="position:relative"><div id="t" style="position:absolute;width:1px;height:1px;overflow:hidden">x</div></div>', 't.innerHTML = "<p>result</p>"', ['#b']],
    ['a fixed drawer outside the right of the screen', '<div style="height:3000px"></div><div id="t" style="position:fixed;right:0;top:0;width:300px;height:100vh;transform:translateX(100%)">x</div>', 't.style.transform = "none"', ['#b', '#t']],
    ['a fixed drawer above a scrolled screen', '<div style="height:3000px"></div><div id="t" style="position:fixed;left:0;top:0;width:300px;height:300px;transform:translateY(-100%)">x</div><script>scrollTo(0, 500)</script>', 't.style.transform = "none"', ['#b', '#t']],
    ['a sheet below the screen in a fixed ancestor', '<div style="position:fixed;inset:0;pointer-events:none"><div id="t" style="height:300px;transform:translateY(600px)"><p>x</p></div></div>', 't.style.transform = "none"', ['#b', '#t']],
    ['a fixed part of a transformed ancestor (in the document, not in the screen)', '<div style="transform:translateX(0);margin-top:2000px;height:100px"><p id="t" style="position:fixed;top:0">x</p></div>', 't.textContent = "z"', ['#b', '#t']],
    ['a text below the end of an open fixed area', '<div style="position:fixed;left:0;bottom:0;width:300px;height:100px;overflow:auto"><div style="height:900px"></div><p id="t">x</p></div>', 't.textContent = "z"', ['#b', '#t']],
    ['a scrollable window inside an overlay (both)', '<div id="o" hidden style="position:fixed;inset:0"><div id="t" style="height:200px;overflow:auto"><p style="height:900px">x</p></div></div>', 'o.hidden = false', ['#b', '#o', '#t']],
    ['a text inside an unchanged scrollable area of a changed part', '<div id="o">x<div style="height:100px;overflow:auto"><div style="height:900px"></div><p id="t">x</p></div></div>', 'o.firstChild.data = "z"; t.textContent = "z"', ['#b', '#o', '#t']],
    ['a part that disappears is not a target', '<p id="t">x</p>', 't.hidden = true', ['#b']],
    ['the pressed element is gone', '<p id="t">x</p>', 'b.remove(); t.textContent = "z"', ['#t']],
  ])('%s', async (_name, body, act, expected) => {
    await withPage(BUTTON + body, async (page) => {
      expect(await changedBy(page, act)).toEqual(expected);
    });
  });

  it('gives a selector that reaches the same element below the selector depth, and leaves no mark on the page', async () => {
    const deep = (text: string): string => `${'<div>'.repeat(12)}<b>見出し</b><p hidden>${text}</p>${'</div>'.repeat(12)}`;
    await withPage(`${BUTTON}<main>${deep('first')}${deep('second')}</main>`, async (page) => {
      const before = await page.content();
      const selectors = await changedBy(page, 'document.querySelectorAll("main p")[1].hidden = false');
      expect(selectors).toHaveLength(2);
      expect(await page.locator(selectors?.[1] ?? '').textContent()).toBe('second');
      await page.evaluate('document.querySelectorAll("main p")[1].hidden = true');
      expect(await page.content()).toBe(before);
    });
  });

  it('answers null when the document was replaced', async () => {
    await withPage(BUTTON, async (page) => {
      const before = await shownBefore(page);
      await page.goto('about:blank');
      expect(await changedTargetsSince(page, before)).toBeNull();
    });
  });

  it('falls back to the pressed element when the document cannot be walked, and says so', async () => {
    await withPage(`${BUTTON}<div id="t"></div>`, async (page) => {
      await page.evaluate(() => { window.getComputedStyle = () => { throw new Error('not walkable'); }; });
      const before = await shownBefore(page);
      await page.evaluate('t.textContent = "z"');
      expect(await changedTargetsSince(page, before)).toEqual({ selectors: ['#b'], complete: false, pressed: '#b' });
    });
  });
});

describe('DEF-375: the images of the changed parts', () => {
  const opened = (selector: string) => ({ purpose: 'OPENED_STATE' as const, selectors: [selector] });

  it('takes only the parts that are not whole in the image of the state, in parts when they are larger than the screen, and puts the position back', async () => {
    const body = '<div style="height:1500px"></div><div id="near" style="height:50px">a</div><div id="far" style="position:absolute;top:0;height:50px">b</div>'
      + '<div id="large" style="height:1300px">c</div><div id="box" style="height:200px;overflow:auto"><div style="height:900px"></div><div id="inner" style="height:80px">d</div></div>';
    await withPage(BUTTON + body, async (page) => {
      await page.evaluate(() => window.scrollTo(0, 1300));
      const reveals: RevealCaptureEvidence[] = [];
      await revealAndCapture(page, ['#near', '#far', '#large', '#inner'].map(opened), { settleMs: 0, capture: async (reveal) => { reveals.push(reveal); } });
      const targets = reveals.flatMap((reveal) => reveal.targets);
      expect(targets.map(({ selectors: [selector], inclusion, segment }) => [selector, inclusion, segment?.index ?? null])).toEqual([
        ['#far', 'INSIDE', null], ['#large', 'INSIDE', 0], ['#large', 'INSIDE', 1], ['#large', 'INSIDE', 2], ['#inner', 'INSIDE', null],
      ]);
      expect(await page.evaluate(() => [window.scrollY, document.getElementById('box')?.scrollTop])).toEqual([1300, 0]);
    });
  });

  // REV-375 の I-1・M-3: 小窓の中身を終わりまで撮る（初めの部分は状態の画像に全部入っている）。小窓の下に隠れただけの押した物は撮らない。
  it('takes every part of the content of a scrollable window in an overlay, to its end, and puts the window back', async () => {
    const body = '<div id="o" style="position:fixed;inset:0;background:#eee"><div id="d" style="position:absolute;left:50px;top:50px;width:400px;height:300px;overflow:auto;background:#fff"><div style="height:1000px">a</div></div></div>';
    await withPage(BUTTON + body, async (page) => {
      const seen: unknown[] = [];
      await revealAndCapture(page, ['#b', '#o', '#d'].map(opened), { settleMs: 0, pressedSelector: '#b', capture: async ({ targets }) => {
        const scrollTop = await page.evaluate(() => document.getElementById('d')?.scrollTop);
        seen.push(...targets.map(({ selectors: [selector], inclusion, segment }) => [selector, inclusion, segment?.index, segment?.count, scrollTop]));
      } });
      expect(seen).toEqual([['#d', 'INSIDE', 1, 4, 300], ['#d', 'INSIDE', 2, 4, 600], ['#d', 'INSIDE', 3, 4, 700]]);
      expect(await page.evaluate(() => [window.scrollY, document.getElementById('d')?.scrollTop])).toEqual([0, 0]);
    });
  });

  it('takes every part of a scrollable area below the screen, sideways, and from the end it starts at', async () => {
    const body = '<div style="height:2000px"></div><div id="w" style="width:300px;height:100px;overflow:auto"><div style="width:800px;height:50px">a</div></div>'
      + '<div id="r" style="height:200px;overflow:auto;display:flex;flex-direction:column-reverse"><div style="flex:none;height:500px">a</div></div>';
    await withPage(BUTTON + body, async (page) => {
      const seen: unknown[] = [];
      await revealAndCapture(page, ['#w', '#r'].map(opened), { settleMs: 0, capture: async ({ targets }) => {
        seen.push(...targets.map(({ selectors: [selector], inclusion, segment }) => [selector, inclusion, segment?.index, segment?.count]));
      } });
      expect(seen).toEqual(['#w', '#r'].flatMap((selector) => [0, 1, 2].map((index) => [selector, 'INSIDE', index, 3])));
    });
  });

  // REV-375 2 回目の I-1: 文書を動かすと閉じる箱の中身を、文書を動かさずに撮り終えてから、文書を動かす対象を撮る。
  it.each([
    ['a menu under the button', 'position:absolute;left:10px;top:650px', '<p id="c" style="position:absolute;top:3000px">x</p>'],
    ['a sheet at the bottom', 'position:fixed;left:0;right:0;bottom:0', '<p id="c" style="position:absolute;top:3000px">x</p>'],
    ['a window over a backdrop that covers the pressed button', 'position:fixed;left:350px;top:150px;z-index:3', '<div style="position:fixed;inset:0;background:#0008;z-index:2"></div><p id="c" style="position:absolute;top:3000px;z-index:3">x</p>'],
  ])('takes the whole content of %s that closes when the document moves', async (_name, style, rest) => {
    const body = `<div style="position:absolute;top:620px"><button type="button" id="b">押す</button></div><div id="t" style="${style};width:300px;height:300px;overflow:auto"><div style="height:1000px">a</div></div>${rest}<div style="height:4000px"></div>`;
    await withPage(body, async (page) => {
      await page.evaluate(() => new Promise<void>((resolve) => {
        window.scrollTo(0, 500);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.addEventListener('scroll', () => { (document.getElementById('t') as HTMLElement).hidden = true; });
          resolve();
        }));
      }));
      const seen: unknown[] = [];
      let missing = 0;
      await revealAndCapture(page, ['#b', '#t', '#c'].map(opened), { settleMs: 50, pressedSelector: '#b', onOpenedPartMissing: () => { missing += 1; }, capture: async ({ targets }) => {
        const scrollY = await page.evaluate(() => window.scrollY);
        seen.push(...targets.map(({ selectors: [selector], inclusion, segment }) => [selector, inclusion, segment?.index, selector === '#c' || scrollY === 500]));
        return 'taken';
      } });
      expect(seen).toEqual([['#t', 'INSIDE', 1, true], ['#t', 'INSIDE', 2, true], ['#t', 'INSIDE', 3, true], ['#c', 'INSIDE', undefined, true]]);
      expect(missing).toBe(0);
      expect(await page.evaluate(() => window.scrollY)).toBe(500);
    });
  });

  // REV-375 2 回目の M-5: 画像に残せなかった変わった部分があることを知らせる。
  it.each([['#gone', 1], ['#off', 1], ['#t', 0]])('tells that the part %s could not be taken (%d)', async (selector, expected) => {
    await withPage(`${BUTTON}<div id="off" style="position:fixed;left:-900px;top:0;width:100px;height:50px">x</div><div style="height:2000px"></div><p id="t">x</p>`, async (page) => {
      let missing = 0;
      await revealAndCapture(page, [opened(selector)], { settleMs: 0, onOpenedPartMissing: () => { missing += 1; }, capture: async () => 'taken' });
      expect(missing).toBe(expected);
    });
  });

  it('keeps the image of a part that the pointer passes through', async () => {
    await withPage(`${BUTTON}<div style="height:2000px"></div><p id="t" style="pointer-events:none">x</p>`, async (page) => {
      let images = 0;
      await revealAndCapture(page, [opened('#t')], { settleMs: 0, capture: async () => { images += 1; } });
      expect(images).toBe(1);
    });
  });

  // REV-375 の M-2: 枚ごとに残りの全部を測り直さない。
  it('measures only the parts that one image can hold, however many parts changed', async () => {
    const count = 300;
    const body = Array.from({ length: count }, (_row, index) => `<div id="r${String(index)}" style="height:60px">a</div>`).join('');
    await withPage(`${body}<button type="button" id="b">押す</button>`, async (page) => {
      let measured = 0;
      const shown = new Set<string>();
      const counting: RevealPage = { evaluate: (read, argument) => {
        measured += (argument as { readonly targets?: readonly unknown[] }).targets?.length ?? 0;
        return page.evaluate(read as (given: unknown) => never, argument);
      } };
      await revealAndCapture(counting, Array.from({ length: count }, (_row, index) => opened(`#r${String(index)}`)), { settleMs: 0, capture: async ({ targets }) => {
        for (const { selectors: [selector = ''] } of targets) shown.add(selector);
      } });
      // 画面（600px）に初めから全部見えている 10 個のほかは、全部が画像にある。
      expect(shown.size).toBe(count - 10);
      expect(measured).toBeLessThan(count * 4);
    });
  });

  // 動く背景・毎秒変わる文・スライド・時間で出る帯のある画面で、画像が時間で増えない（枚数の上限でなく、変わった物だけを撮る）。
  it('does not take more images as time passes on a page that keeps moving', async () => {
    const moving = '<style>@keyframes m{to{transform:translateX(300px)}}</style><div style="position:absolute;inset:0;z-index:-1;overflow:hidden"><div style="width:100px;height:100px;background:red;animation:m 1s infinite alternate"></div></div>'
      + '<div style="height:1500px"></div><p id="clock">0</p><div style="width:200px;height:100px;overflow:hidden"><div id="slides" style="display:flex;width:600px"><p style="flex:none;width:200px">1</p><p style="flex:none;width:200px">2</p><p style="flex:none;width:200px">3</p></div></div>'
      + '<div id="late" hidden>帯</div><section id="p" hidden>開いた所</section>'
      + '<script>var n=0;var timer=setInterval(()=>{n+=1;clock.textContent=String(n);slides.style.transform="translateX(-"+String(200*(n%3))+"px)";if(n>2)late.hidden=false},20)</script>';
    await withPage(BUTTON + moving, async (page) => {
      const imagesOfPress = async (act: string, ticks: number, stop = ''): Promise<number> => {
        const before = await shownBefore(page);
        const ticked = await page.evaluate('n') as number;
        await page.evaluate(act);
        await page.waitForFunction(`n >= ${String(ticked + ticks)}`);
        await page.evaluate(stop);
        const selectors = (await changedTargetsSince(page, before))?.selectors ?? [];
        expect(selectors).toEqual(expect.arrayContaining(['#b', '#clock', '#p']));
        let images = 0;
        await revealAndCapture(page, selectors.map(opened), { settleMs: 0, capture: async () => { images += 1; } });
        return images;
      };
      // 変わった物は近くにあるので 1 枚（撮る間に動いて見えたスライドがあれば、その 1 枚まで）。押した後に長く待っても、押し直しても増えない。
      expect(await imagesOfPress('p.hidden = false', 4)).toBeLessThanOrEqual(2);
      expect(await imagesOfPress('p.textContent = "z"', 40)).toBeLessThanOrEqual(2);
      expect(await imagesOfPress('p.textContent = "y"', 4, 'clearInterval(timer)')).toBe(1);
    });
  });

  // REV-375 2 回目の I-2（案 A）: 開いた状態のフォーカスの確かめは、押した位置のまま。指定のない呼び方（主の画面・幅の走査）は、今までどおり先頭で確かめる。
  it('checks the focus where the page is in an opened state, and at the top otherwise', async () => {
    const body = '<button type="button" id="above" style="position:absolute;left:0;top:-300px;height:40px">上</button>'
      + '<div id="menu" style="position:absolute;top:800px"><button type="button" id="hid" style="position:absolute;left:-9999px">x</button></div>'
      + '<button type="button" id="skip" style="position:fixed;left:0;top:-100px;height:40px">移る</button><div style="height:4000px"></div>';
    await withPage(body, async (page) => {
      const check = async (keepPosition: boolean) => {
        await page.evaluate(() => new Promise<void>((resolve) => {
          const menu = document.getElementById('menu') as HTMLElement;
          menu.hidden = false;
          menu.style.display = '';
          window.onscroll = null;
          window.scrollTo(0, 500);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            window.onscroll = () => { menu.style.display = 'none'; };
            resolve();
          }));
        }));
        const { items, scrollPosition } = await collectFocusChecks(page, { stressWidth: null, settleIntervalMs: 20, ...(keepPosition ? { keepPosition } : {}) });
        const outcomes = items.map((item) => [item.selector, focusCheckOutcomeOf(item, { width: 800, height: 600 })]);
        return { outcomes, from: scrollPosition.scrollY, to: await page.evaluate(() => window.scrollY) };
      };
      const outside = (selector: string) => [selector, 'OUTSIDE_VIEWPORT'];
      // 画面の外に固定した部品（#skip）と、文書の上の外の部品（#above）は、どちらの位置でも候補。閉じる物の中の部品（#hid）は、押した位置だけ。押した位置では、フォーカスで文書が動く #above を最後に確かめる（先頭で確かめる順は、文書の順のまま）。
      expect(await check(true)).toEqual({ outcomes: [outside('#hid'), outside('#skip'), outside('#above')], from: 500, to: 500 });
      expect(await check(false)).toEqual({ outcomes: [outside('#above'), ['#hid', 'NOT_FOCUSED'], outside('#skip')], from: 0, to: 0 });
    });
  });

  it('takes the image of the state at the position as it is', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'beaksight-opened-changes-'));
    try {
      await withPage(`${BUTTON}<div style="height:3000px"></div>`, async (page) => {
        const shoot = (keepPosition: boolean) => captureViewportScreenshot(
          page, { outputPath: join(directory, 'viewport.png'), relativeArtifactPath: 'shots/viewport.png' },
          { pageId: createPageId(1), viewport: 'desktop', stressWidth: null, markTargets: ['#b'], ...(keepPosition ? { keepPosition } : {}) },
        );
        await page.evaluate(() => window.scrollTo(0, 700));
        const kept = await shoot(true);
        expect([kept.scrollPosition.scrollY, kept.stateMark?.documentScroll.scrollY, kept.reveal]).toEqual([700, 700, undefined]);
        expect(kept.stateMark?.targetRects?.[0]?.rect?.top).toBe(-700);
        // 指定のない呼び方は、今までどおり先頭へ戻す（主の画面・幅の走査）。
        expect((await shoot(false)).scrollPosition.scrollY).toBe(0);
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
