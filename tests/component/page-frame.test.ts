// 型の印の骨組み（`readPageFrame`。設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3、受け入れ条件 13a）: `<main>` の中は骨組みを見ず、欄の形の
// 集まりだけを残す。中身の段の数・並び・class・入れ物の深さが違う同じ型の記事は同じ骨組みになり、`<main>` の中に欄が増えると別の骨組みになる。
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

const frameOf = async (main: string, footer = 'footer'): Promise<string | null> => {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><html><body><header class="site-header"><nav><a href="/">入口</a></nav></header>'
      + `<main class="site-main">${main}</main><footer class="site-footer">${footer}</footer></body></html>`);
    return await readPageFrame(page);
  } finally {
    await page.close();
  }
};
const articleOf = (segments: readonly string[]): string => `<article class="post"><h1>記事</h1>${segments.join('')}</article>`;

describe('readPageFrame', () => {
  it('gives the same frame to articles of one template whatever the number and order of their segments', async () => {
    const few = await frameOf(articleOf([TEXT, FIGURE, TEXT]));
    const many = await frameOf(articleOf([FIGURE, TEXT, TEXT, TEXT, FIGURE, TEXT]));
    expect(few).not.toBeNull();
    expect(many).toBe(few);
    expect(await frameOf(articleOf([TEXT, FIGURE, TEXT, FIELD]))).not.toBe(few);
  });

  it('does not read the frame inside main: other segment classes and container depths give the same frame', async () => {
    const plain = await frameOf('<article class="post"><div class="segment mt-4 px-2"><p>本文</p></div></article>');
    const nested = await frameOf('<div class="stack gap-4"><article class="post entry"><section class="segment text-lg leading-7">'
      + '<div><p>本文</p><p>続き</p></div></section><aside class="note">注</aside></article></div>');
    expect(plain).not.toBeNull();
    expect(nested).toBe(plain);
  });

  it('keeps the same frame when a short article leaves a footer element with the most paragraphs', async () => {
    const footer = '<div class="footer-links"><p>案内</p><p>問い合わせ</p></div>';
    const long = await frameOf(articleOf(['<p>1</p>', '<p>2</p>', '<p>3</p>', '<p>4</p>']), footer);
    const short = await frameOf(articleOf(['<p>1</p>']), footer);
    expect(short).toBe(long);
  });
});
