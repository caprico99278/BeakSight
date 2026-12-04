// DEF-376（設計書 `doc/design/2026-12-01-beaksight-def-376-tall-full-page-image-design.md`）: 縦に長いページの全体の画像の分け方と、置き場所。
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fullPagePartRelativePath, pageArtifactRelativePath, screenshotRelativePath } from '../../src/core/artifact-layout.js';
import type { PageId } from '../../src/core/contracts.js';
import { FULL_PAGE_MAX_DEVICE_PX, fullPagePiecesOf } from '../../src/core/full-page-pieces.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { isPageArtifactReferencePath } from '../../src/report/artifact-references.js';
import { createChatGptBundle } from '../../src/report/chatgpt-bundle.js';
import { renderHtmlReport } from '../../src/report/html-report.js';
import { buildReportViewModel } from '../../src/report/view-model.js';
import { edgeCaseAuditRun, screenshot } from '../helpers/audit-run-fixture.js';

const PAGE = 'PAGE-000001' as PageId;

describe('DEF-376: the pieces of a full-page image', () => {
  it.each([
    [FULL_PAGE_MAX_DEVICE_PX, 1],
    [FULL_PAGE_MAX_DEVICE_PX / 2, 2],
    [Math.floor(FULL_PAGE_MAX_DEVICE_PX / 3), 3],
    // 表示ありの Chromium の `devicePixelRatio` の端数: px に丸めて境目の内なら、分けない。
    [FULL_PAGE_MAX_DEVICE_PX, 1.0000001],
    [0, 1],
  ])('keeps one image at the limit (height %d, ratio %d)', (height, ratio) => {
    expect(fullPagePiecesOf(height, ratio)).toEqual([{ y: 0, height }]);
  });

  it.each([
    [FULL_PAGE_MAX_DEVICE_PX + 1, 1],
    [40_000, 1],
    [8_193, 2],
    [20_000, 2],
    [5_462, 3],
    [20_000, 3],
    [20_000, 1.5],
    [20_000, 2.0000001],
  ])('covers the document once, without a piece over the limit (height %d, ratio %d)', (height, ratio) => {
    const pieces = fullPagePiecesOf(height, ratio);
    expect(pieces.length).toBeGreaterThan(1);
    let end = 0;
    for (const piece of pieces) {
      expect(piece.y).toBe(end);
      expect(Number.isInteger(piece.y)).toBe(true);
      expect(Math.round(piece.height * ratio)).toBeLessThanOrEqual(FULL_PAGE_MAX_DEVICE_PX);
      end = piece.y + piece.height;
    }
    expect(end).toBe(height);
  });

  it('keeps one image when the ratio is not a usable number', () => {
    for (const ratio of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, FULL_PAGE_MAX_DEVICE_PX * 2]) {
      expect(fullPagePiecesOf(20_000, ratio)).toEqual([{ y: 0, height: 20_000 }]);
    }
  });
});

describe('DEF-376: the pieces in the record, the report and the bundle', () => {
  const base = screenshotRelativePath(PAGE, 'desktop', 'FULL_PAGE', null);
  const run = edgeCaseAuditRun();
  const pieceRecord = (sequence: number, index: number) => {
    const record = screenshot(sequence, PAGE, 'desktop', 'FULL_PAGE');
    return {
      ...record,
      payload: {
        ...record.payload,
        relativePath: fullPagePartRelativePath(base, index + 1),
        piece: { index, count: 2, y: index * 16_384, height: index === 0 ? 16_384 : 3_616, documentHeight: 20_000 },
      },
    };
  };
  const result = {
    ...run,
    pages: run.pages.map((page) => (page.pageId !== PAGE ? page : {
      ...page,
      evidence: [
        ...page.evidence.map((record) => (record.type === 'screenshot' && record.payload.relativePath === base
          ? { ...record, payload: { ...record.payload, piece: pieceRecord(1, 0).payload.piece } } : record)),
        pieceRecord(901, 1),
      ],
    })),
  };

  it('accepts the pieces in page.json, and refuses a piece of one image', async () => {
    const page = result.pages.find(({ pageId }) => pageId === PAGE);
    await expect(validateArtifact('page', JSON.parse(JSON.stringify(page)) as unknown)).resolves.toEqual({ ok: true });
    const text = JSON.stringify(page);
    expect(text).toContain('"count":2');
    await expect(validateArtifact('page', JSON.parse(text.replace('"count":2', '"count":1')) as unknown)).resolves.toMatchObject({ ok: false });
  });

  it('says which piece an image is, only for the pieces', async () => {
    const model = buildReportViewModel(result);
    const shots = model.pages.find(({ pageId }) => pageId === PAGE)?.screenshots ?? [];
    expect(shots.filter((shot) => 'piece' in shot).map(({ relativePath, piece }) => [relativePath, piece?.index, piece?.count]))
      .toEqual([[base, 0, 2], [fullPagePartRelativePath(base, 2), 1, 2]]);
    expect(buildReportViewModel(run).pages.flatMap(({ screenshots }) => screenshots).filter((shot) => 'piece' in shot)).toEqual([]);

    const html = renderHtmlReport(model);
    expect(html).toContain('ページ全体（2 枚中 1 枚目）');
    expect(html).toContain('ページ全体（2 枚中 2 枚目）');
    expect(html).toContain(`href="${fullPagePartRelativePath(base, 2)}"`);

    // page.json は書いた記録（バンドルは、その参照の欄を確かめる）。run.json は中身を見ない。
    const pageJsonOf = new Map(result.pages.map((value) => [pageArtifactRelativePath(value.pageId, 'page'), JSON.stringify(value)]));
    const entries = unzipSync(await createChatGptBundle(model, result, async (path) => (
      // Q49: 画像はパスごとに違う中身（同じ中身の画像は 1 回だけ入るため）。
      new TextEncoder().encode(pageJsonOf.get(path) ?? (path.endsWith('.json') ? '{}' : `x ${path}`)))));
    expect(Object.keys(entries)).toContain(fullPagePartRelativePath(base, 2));
    expect(Object.entries(entries).filter(([name]) => name.endsWith('.json')).map(([, bytes]) => strFromU8(bytes)).join('')).toMatch(/"piece":\s*\{\s*"index":\s*1,/u);
  });
});

describe('DEF-376: the places of the pieces', () => {
  const bases = [
    screenshotRelativePath(PAGE, 'desktop', 'FULL_PAGE', null),
    screenshotRelativePath(PAGE, 'mobile', 'FULL_PAGE', 1),
    screenshotRelativePath(PAGE, 'desktop', 'FULL_PAGE', null, null, false, null, null, null, 2),
  ];

  it('keeps the first piece at the place of the full-page image, and puts the later pieces under part-<n>', () => {
    expect(bases.map((base) => fullPagePartRelativePath(base, 1))).toEqual(bases);
    expect(bases.map((base) => fullPagePartRelativePath(base, 3))).toEqual([
      'pages/PAGE-000001/desktop/part-3/full-page.png',
      'pages/PAGE-000001/retry-1/mobile/part-3/full-page.png',
      'pages/PAGE-000001/revisit-2/desktop/part-3/full-page.png',
    ]);
    for (const part of [0, -1, 1.5, Number.NaN]) {
      expect(() => fullPagePartRelativePath(bases[0] ?? '', part)).toThrow(RangeError);
    }
  });

  it('recognizes the pieces as artifact references, and nothing else under part-<n>', () => {
    for (const base of bases) {
      expect(isPageArtifactReferencePath(fullPagePartRelativePath(base, 2))).toBe(true);
      expect(isPageArtifactReferencePath(fullPagePartRelativePath(base, 12))).toBe(true);
    }
    // DEF-375: 開いた状態の画像と、その状態の確かめ直し・フォーカス・変わった部分の画像。
    for (const [recheck, focus, reveal] of [[false, null, null], [true, null, null], [false, 1, null], [false, null, 2]] as const) {
      expect(isPageArtifactReferencePath(screenshotRelativePath(PAGE, 'desktop', 'VIEWPORT', null, null, recheck, focus, 3, reveal))).toBe(true);
    }
    for (const path of [
      'pages/PAGE-000001/desktop/state-0/viewport.png',
      'pages/PAGE-000001/desktop/state-1/full-page.png',
      'pages/PAGE-000001/desktop/state-1/state-2/viewport.png',
      'pages/PAGE-000001/desktop/part-1/full-page.png',
      'pages/PAGE-000001/desktop/part-0/full-page.png',
      'pages/PAGE-000001/desktop/part-x/full-page.png',
      'pages/PAGE-000001/desktop/part-2/viewport.png',
      'pages/PAGE-000001/desktop/part-2/part-3/full-page.png',
      'pages/PAGE-000001/desktop/stress-600/part-2/full-page.png',
      'pages/PAGE-000001/part-2/full-page.png',
    ]) {
      expect(isPageArtifactReferencePath(path), path).toBe(false);
    }
  });
});
