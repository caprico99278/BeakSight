// L2（設計書 `2026-11-09-beaksight-remove-limits-design.md` 5 の 1、INV-LIMITS の表 A の T5）: 撮影の期限（Playwright の既定の 30 秒）を撤廃し、
// 進みの見張りで待つことの確かめ（偽のページと偽の時計）。実際の Chromium での撮影は `tests/integration/screenshot-collector.test.ts`。
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPageId } from '../../src/core/ids.js';
import { ScreenshotPiecesFailedError, ScreenshotWatchEndedError, captureScreenshots, type ScreenshotCapturePaths } from '../../src/evidence/screenshot-collector.js';

const PATHS: ScreenshotCapturePaths = Object.freeze({
  pageId: createPageId(7),
  viewport: 'desktop',
  viewportCapture: { outputPath: 'C:/fixture-out/viewport.png', relativeArtifactPath: 'screenshots/PAGE-000007/desktop/viewport.png' },
  fullPageCapture: { outputPath: 'C:/fixture-out/full.png', relativeArtifactPath: 'screenshots/PAGE-000007/desktop/full.png' },
});

interface ScreenshotCall {
  readonly fullPage: boolean;
  readonly timeout: unknown;
}

/** 偽のページ。スクロール（`evaluate`）は先頭の位置を返し、撮影（`screenshot`）は `shoot` に任せる。進みの見張りの受け口を持つ（事象は出さない）。 */
function fakePage(shoot: (call: ScreenshotCall) => Promise<Buffer>): { readonly page: Page; readonly calls: ScreenshotCall[] } {
  const calls: ScreenshotCall[] = [];
  const page = {
    evaluate: async () => ({ scrollX: 0, scrollY: 0 }),
    screenshot: (options: { readonly fullPage?: boolean; readonly timeout?: unknown }) => {
      const call = { fullPage: options.fullPage === true, timeout: options.timeout };
      calls.push(call);
      return shoot(call);
    },
    on: () => undefined,
    off: () => undefined,
    isClosed: () => false,
  } as unknown as Page;
  return { page, calls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('captureScreenshots (L2: no deadline, progress watch)', () => {
  it('does not apply the Playwright default timeout to either capture', async () => {
    const { page, calls } = fakePage(async () => Buffer.alloc(0));

    const evidence = await captureScreenshots(page, PATHS);

    expect(evidence.map((item) => item.captureType)).toEqual(['VIEWPORT', 'FULL_PAGE']);
    expect(calls).toEqual([{ fullPage: false, timeout: 0 }, { fullPage: true, timeout: 0 }]);
  });

  it('waits for a full-page capture that takes longer than the former 30 seconds', async () => {
    vi.useFakeTimers();
    const { page } = fakePage(({ fullPage }) => new Promise((resolve) => {
      setTimeout(() => resolve(Buffer.alloc(0)), fullPage ? 120_000 : 0);
    }));

    let settled = false;
    const pending = captureScreenshots(page, PATHS).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(pending).resolves.toHaveLength(2);
  });

  it('ends only after the quiet limit when the full-page capture never returns, keeping the viewport capture', async () => {
    vi.useFakeTimers();
    const quietLimitMs = 5_000;
    const { page } = fakePage(({ fullPage }) => (fullPage ? new Promise(() => undefined) : Promise.resolve(Buffer.alloc(0))));

    let settled = false;
    const pending = captureScreenshots(page, PATHS, { watch: { quietLimitMs } }).finally(() => {
      settled = true;
    });
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(quietLimitMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const error = await pending.then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(ScreenshotWatchEndedError);
    expect((error as ScreenshotWatchEndedError).end).toBe('STAGE_UNRESPONSIVE');
    expect((error as ScreenshotWatchEndedError).captured.map((item) => item.captureType)).toEqual(['VIEWPORT']);
  });
});

// DEF-376（設計書 `2026-12-01-beaksight-def-376-tall-full-page-image-design.md` 1 章）: 縦に長いページの全体の画像を、複数枚に分ける。
describe('captureScreenshots (DEF-376: a tall full page in pieces)', () => {
  interface PieceCall { readonly path: string | undefined; readonly clip: unknown }
  /** 高さ `heights`（読むたびに 1 つずつ。最後の値は残り全部）のページ。撮影は `shoot` に任せる。 */
  function tallPage(heights: readonly number[], shoot: (call: PieceCall) => Promise<Buffer>): { readonly page: Page; readonly calls: PieceCall[] } {
    const calls: PieceCall[] = [];
    const left = [...heights];
    const sizeOf = (height: number | undefined): unknown => {
      if (Number.isNaN(height)) throw new Error('the height could not be read');
      return { width: 1440, height, devicePixelRatio: 1 };
    };
    const page = {
      evaluate: async (_read: unknown, argument?: unknown) => (argument !== undefined ? { scrollX: 0, scrollY: 0 } : sizeOf(left.length > 1 ? left.shift() : left[0])),
      screenshot: (options: { readonly path?: string; readonly clip?: unknown }) => {
        const call = { path: options.path, clip: options.clip };
        calls.push(call);
        return shoot(call);
      },
      on: () => undefined,
      off: () => undefined,
      isClosed: () => false,
    } as unknown as Page;
    return { page, calls };
  }
  const image = async (): Promise<Buffer> => Buffer.alloc(0);

  it('takes one image without a clip at the limit, and records no piece', async () => {
    const { page, calls } = tallPage([16_384], image);
    const [shot] = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(calls.map(({ clip }) => clip)).toEqual([undefined]);
    expect(shot).not.toHaveProperty('piece');
  });

  it('takes one clipped image per piece and records where each of them is', async () => {
    const { page, calls } = tallPage([40_000], image);
    const shots = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(calls.map(({ clip }) => clip)).toEqual([
      { x: 0, y: 0, width: 1440, height: 16_384 },
      { x: 0, y: 16_384, width: 1440, height: 16_384 },
      { x: 0, y: 32_768, width: 1440, height: 7_232 },
    ]);
    expect(shots.map(({ captureType, relativePath, piece }) => ({ captureType, relativePath, piece }))).toEqual([
      { captureType: 'FULL_PAGE', relativePath: 'screenshots/PAGE-000007/desktop/full.png', piece: { index: 0, count: 3, y: 0, height: 16_384, documentHeight: 40_000 } },
      { captureType: 'FULL_PAGE', relativePath: 'screenshots/PAGE-000007/desktop/part-2/full.png', piece: { index: 1, count: 3, y: 16_384, height: 16_384, documentHeight: 40_000 } },
      { captureType: 'FULL_PAGE', relativePath: 'screenshots/PAGE-000007/desktop/part-3/full.png', piece: { index: 2, count: 3, y: 32_768, height: 7_232, documentHeight: 40_000 } },
    ]);
  });

  it('records the height after the capture when the document grew, without following it', async () => {
    const { page, calls } = tallPage([20_000, 60_000], image);
    const shots = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(calls).toHaveLength(2);
    expect(shots.map(({ piece }) => piece)).toEqual([
      { index: 0, count: 2, y: 0, height: 16_384, documentHeight: 20_000, documentHeightAfter: 60_000 },
      { index: 1, count: 2, y: 16_384, height: 3_616, documentHeight: 20_000, documentHeightAfter: 60_000 },
    ]);
  });

  // REV-375 の M-6: 撮る間だけ変わって元へ戻った高さも残す（境目がずれたかもしれない）。
  it('records a height that differed only between the pieces', async () => {
    const { page } = tallPage([40_000, 40_500, 40_000], image);
    const shots = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(shots.map(({ piece }) => piece?.documentHeightAfter)).toEqual([40_500, 40_500, 40_500]);
  });

  // REV-375 の M-8: 高さの読みの失敗（偽のページでは NaN）で、撮影を失敗にしない。
  it.each<readonly [string, readonly number[], readonly unknown[]]>([
    ['before the capture', [Number.NaN], [undefined]],
    ['between the pieces', [20_000, Number.NaN], [{ x: 0, y: 0, width: 1440, height: 16_384 }, { x: 0, y: 16_384, width: 1440, height: 3_616 }]],
  ])('goes on when the height cannot be read %s', async (_name, heights, clips) => {
    const { page, calls } = tallPage(heights, image);
    await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(calls.map(({ clip }) => clip)).toEqual(clips);
  });

  // REV-375 の M-7: 見放した撮影が後で返っても、次の枚を撮り始めない。
  it('takes no further piece after the watch ended', async () => {
    vi.useFakeTimers();
    const quietLimitMs = 5_000;
    let release: (value: Buffer) => void = () => undefined;
    const { page, calls } = tallPage([40_000], () => (calls.length === 2 ? new Promise((resolve) => { release = resolve; }) : image()));
    const pending = captureScreenshots(page, PATHS, { parts: 'FULL_PAGE', watch: { quietLimitMs } }).then(() => null, (reason: unknown) => reason);
    await vi.advanceTimersByTimeAsync(quietLimitMs);
    expect(await pending).toBeInstanceOf(ScreenshotWatchEndedError);
    release(Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it('does not take the pieces that are gone when the document shrank, and records the height', async () => {
    const { page, calls } = tallPage([40_000, 20_000], image);
    const shots = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' });
    expect(calls.map(({ clip }) => (clip as { height: number }).height)).toEqual([16_384, 3_616]);
    expect(shots.map(({ piece }) => [piece?.index, piece?.count, piece?.height, piece?.documentHeightAfter])).toEqual([[0, 3, 16_384, 20_000], [1, 3, 3_616, 20_000]]);
  });

  it('keeps the pieces taken before a failure', async () => {
    const { page, calls } = tallPage([40_000], async () => {
      if (calls.length === 2) throw new Error('the second piece failed');
      return Buffer.alloc(0);
    });
    const error = await captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' }).then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(ScreenshotPiecesFailedError);
    expect((error as ScreenshotPiecesFailedError).captured.map(({ piece }) => piece?.index)).toEqual([0]);
    expect(String((error as ScreenshotPiecesFailedError).cause)).toContain('the second piece failed');
  });

  it('throws the failure of the first piece as before', async () => {
    const { page } = tallPage([40_000], async () => Promise.reject(new Error('the first piece failed')));
    await expect(captureScreenshots(page, PATHS, { parts: 'FULL_PAGE' })).rejects.toThrow('the first piece failed');
  });

  it('keeps the pieces taken before the watch ended', async () => {
    vi.useFakeTimers();
    const quietLimitMs = 5_000;
    const { page, calls } = tallPage([40_000], () => (calls.length === 2 ? new Promise(() => undefined) : image()));
    const pending = captureScreenshots(page, PATHS, { parts: 'FULL_PAGE', watch: { quietLimitMs } }).then(() => null, (reason: unknown) => reason);
    await vi.advanceTimersByTimeAsync(quietLimitMs);
    const error = await pending;
    expect(error).toBeInstanceOf(ScreenshotWatchEndedError);
    expect((error as ScreenshotWatchEndedError).captured.map(({ piece }) => [piece?.index, piece?.count])).toEqual([[0, 3]]);
  });
});
