// 型の印の骨組み（`readPageFrame`。設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3、受け入れ条件 13a）: 中身の段の数と並びと、段の中の部品の
// 有無が違う同じ型の記事は同じ骨組みになり、種類の違う段（欄のある段）を持つ記事は別の骨組みになる。
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { readPageFrame } from '../../src/evidence/media-query-widths.js';
import { useHeadlessChromium } from '../helpers/chromium.js';

let browser: Browser;

useHeadlessChromium((launched) => {
  browser = launched;
});

const TEXT = '<div class="segment-text"><p>本文</p></div>';
const FIGURE = '<div class="segment-figure"><p>図の説明</p><div class="figure"><span>図</span></div></div>';
const FIELD = '<div class="segment-form"><input type="text" name="q"></div>';

const frameOf = async (segments: readonly string[]): Promise<string | null> => {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><html><body><header class="site-header"><nav><a href="/">入口</a></nav></header>'
      + `<main class="site-main"><article class="post"><h1>記事</h1>${segments.join('')}</article></main>`
      + '<footer class="site-footer">footer</footer></body></html>');
    return await readPageFrame(page);
  } finally {
    await page.close();
  }
};

describe('readPageFrame', () => {
  it('gives the same frame to articles of one template whatever the number and order of their segments', async () => {
    const few = await frameOf([TEXT, FIGURE, TEXT]);
    const many = await frameOf([FIGURE, TEXT, TEXT, TEXT, FIGURE, TEXT]);
    expect(few).not.toBeNull();
    expect(many).toBe(few);
    expect(await frameOf([TEXT, FIGURE, TEXT, FIELD])).not.toBe(few);
  });
});
