/**
 * DLALL（設計書 `doc/design/2026-11-24-beaksight-job-artifacts-download-all-design.md` 3 章）: 作業の画面の「できたファイル」の「まとめてダウンロードする」。
 * DLALL-2（設計変更履歴 2026-12-04）: サイトの画面の、前回の点検のまとめファイルのリンクの一覧の上の同じボタン。
 * ボタンは `react-dom/server` の `renderToStaticMarkup` で、押したときの処理はリンクを押す口を差し込んで確かめる（ビルドとブラウザは使わない）。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LOCAL_UI_AUDIT_TEXT } from '../../../src/presentation/messages.js';
import { DownloadAllArtifacts } from '../src/components/DownloadAllArtifacts';
import { SummaryBundleDownloads } from '../src/components/SummaryBundleDownloads';
import { clickDownloadLinksInOrder } from '../src/display/download-all';

describe('DLALL: the button to download all the files of the list', () => {
  it('is shown for two files or more, and not for one', () => {
    expect(renderToStaticMarkup(createElement(DownloadAllArtifacts, { hrefs: ['/a', '/b'] }))).toContain(LOCAL_UI_AUDIT_TEXT.job.downloadAll);
    expect(renderToStaticMarkup(createElement(DownloadAllArtifacts, { hrefs: ['/a'] }))).toBe('');
  });

  it('is shown above the bundle links of the site screen for two bundles or more, and not for one (DLALL-2)', () => {
    const two = renderToStaticMarkup(createElement(SummaryBundleDownloads, { bundles: [
      { href: '/a', part: { partNumber: 1, partCount: 2 } },
      { href: '/b', part: { partNumber: 2, partCount: 2 } },
    ] }));
    expect(two.indexOf(LOCAL_UI_AUDIT_TEXT.job.downloadAll)).toBeGreaterThan(-1);
    expect(two.indexOf(LOCAL_UI_AUDIT_TEXT.job.downloadAll)).toBeLessThan(two.indexOf('href="/a"'));
    const one = renderToStaticMarkup(createElement(SummaryBundleDownloads, { bundles: [{ href: '/a' }] }));
    expect(one).not.toContain(LOCAL_UI_AUDIT_TEXT.job.downloadAll);
    expect(one).toContain(LOCAL_UI_AUDIT_TEXT.job.downloadBundle);
  });

  it('clicks the link of every href once, in the order of the list', () => {
    const clicked: string[] = [];
    clickDownloadLinksInOrder(['/a', '/b', '/c'], (href) => clicked.push(href));
    expect(clicked).toEqual(['/a', '/b', '/c']);
  });
});
