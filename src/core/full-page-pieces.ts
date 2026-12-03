/**
 * DEF-376（設計書 `doc/design/2026-12-01-beaksight-def-376-tall-full-page-image-design.md`）: 縦に長いページの全体の画像の、分け方の 1 か所（純粋な関数）。
 */
import { isPositiveFiniteNumber } from './guards.js';

/**
 * 1 枚の全体の画像の縦の、端末の画素の数の上限。Chromium（`channel: 'chromium'`）は、これを超えると、超えた所に画面の上の方をくり返して写す（1 台の端末の実測。
 * 既定の headless shell は超えても写るが、起動の種類で出力が変わらないよう、同じ決まりにする）。枚数の上限ではない。
 */
export const FULL_PAGE_MAX_DEVICE_PX = 16_384;

/** 分けた 1 枚の、文書の中の位置と高さ（CSS の px）。 */
export interface FullPagePieceBox {
  readonly y: number;
  readonly height: number;
}

/**
 * 高さ `documentHeight`（CSS の px）の文書の、全体の画像の分け方（上から下へ、重ならず、欠けない）。端末の画素の高さ（px に丸める。表示ありの Chromium の
 * `devicePixelRatio` は端数を持つ）が上限の内なら、分けない 1 枚。`devicePixelRatio` が使えない値なら、分けない。
 */
export function fullPagePiecesOf(documentHeight: number, devicePixelRatio: number): readonly FullPagePieceBox[] {
  const whole = Object.freeze([Object.freeze({ y: 0, height: documentHeight })]);
  if (!isPositiveFiniteNumber(devicePixelRatio) || Math.round(documentHeight * devicePixelRatio) <= FULL_PAGE_MAX_DEVICE_PX) {
    return whole;
  }
  const step = Math.floor(FULL_PAGE_MAX_DEVICE_PX / devicePixelRatio);
  if (step < 1) {
    return whole;
  }
  const pieces: FullPagePieceBox[] = [];
  for (let y = 0; y < documentHeight; y += step) {
    pieces.push(Object.freeze({ y, height: Math.min(step, documentHeight - y) }));
  }
  return Object.freeze(pieces);
}
