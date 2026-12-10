/**
 * DEF-396: 表示ありのブラウザで、BeakSight が開く窓を、その作業の並び（レーン）で決まる位置に置く（Chromium のずらし置きで窓が右下へずれていかないように）。
 * - 作業領域（画面のタスクバーなどを除いた所）を 4 つに分け、レーン 0（並び 1）は左上、1 は右上、2 は左下、3 は右下（4 以上は 4 で割った余り）。並びのない作業は
 *   レーン 0。窓の大きさは区画に合わせる（監査の表示の大きさ（viewport）は Playwright のエミュレーションで決まり、窓の大きさに依らない）。
 * - DEF-440: 区画に分けるのは、いま動いている段の並びの上限（governor が今下げている枠ではない）が 2 以上のときだけ。上限が 1（段の外を含む）なら、同時に開く窓は 1 つ
 *   なので、作業領域の全部に置く。
 * - 作業領域は、表示ありの起動のときに 1 回、CDP（`Emulation.getScreenInfos`。ページの JS を動かさない）で読み、Browser ごとに覚える（`rememberHeadedWorkArea`）。
 *   表示なしの起動は覚えないので、何もしない。読めなければ覚えない（置かない＝今のまま）。
 * - 置くのは CDP（`Browser.getWindowForTarget`・`Browser.setWindowBounds`）だけ。失敗はすべて封じ込める（Guard・凍結・要求・Ledger に関わらない）。
 * Playwright を import しない（形だけの型。RB-1 の Architecture Gate）。
 */

/** 作業領域（画面の座標。DIP）。 */
export interface HeadedWorkArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** 窓の位置と大きさ（`Browser.setWindowBounds` の `bounds`）。 */
export type HeadedWindowBounds = HeadedWorkArea;

/** CDP の session の、ここで使う形（Playwright の `CDPSession`）。 */
export interface WindowCdpSession {
  send(method: 'Emulation.getScreenInfos'): Promise<unknown>;
  send(method: 'Browser.getWindowForTarget'): Promise<{ readonly windowId: number }>;
  send(method: 'Browser.setWindowBounds', params: { readonly windowId: number; readonly bounds: HeadedWindowBounds }): Promise<unknown>;
  detach(): Promise<void>;
}

/** 区画の数（横 2・縦 2。並びの上限 `RUN_LANE_CEILING` と同じ 4）。 */
const QUADRANT_COLUMNS = 2;
const QUADRANT_ROWS = 2;

const workAreas = new WeakMap<object, HeadedWorkArea>();

/** 表示ありの Browser の作業領域を覚える（起動の部品 `launchChromiumWith` だけが呼ぶ）。 */
export function rememberHeadedWorkArea(browser: object, area: HeadedWorkArea): void {
  workAreas.set(browser, Object.freeze({ ...area }));
}

/** 覚えた作業領域（表示なし・読めなかった Browser は `undefined`）。 */
export function headedWorkAreaOf(browser: object): HeadedWorkArea | undefined {
  return workAreas.get(browser);
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * `Emulation.getScreenInfos` の答えから、主の画面（`isPrimary`。なければ最初の画面）の作業領域を取り出す。形が違う・大きさが正でなければ `null`。
 */
function workAreaOfScreenInfos(answer: unknown): HeadedWorkArea | null {
  const screens = (answer as { readonly screenInfos?: unknown } | null | undefined)?.screenInfos;
  if (!Array.isArray(screens) || screens.length === 0) {
    return null;
  }
  const screen = (screens.find((entry) => (entry as { readonly isPrimary?: unknown } | null)?.isPrimary === true) ?? screens[0]) as
    | { readonly availLeft?: unknown; readonly availTop?: unknown; readonly availWidth?: unknown; readonly availHeight?: unknown }
    | null;
  const left = screen?.availLeft;
  const top = screen?.availTop;
  const width = screen?.availWidth;
  const height = screen?.availHeight;
  if (!isFiniteNumber(left) || !isFiniteNumber(top) || !isFiniteNumber(width) || !isFiniteNumber(height) || width <= 0 || height <= 0) {
    return null;
  }
  return Object.freeze({ left, top, width, height });
}

/** CDP で作業領域を読む（失敗・形の違いは `null`）。 */
export async function readHeadedWorkArea(session: Pick<WindowCdpSession, 'send'>): Promise<HeadedWorkArea | null> {
  try {
    return workAreaOfScreenInfos(await session.send('Emulation.getScreenInfos'));
  } catch {
    return null;
  }
}

/**
 * レーン `lane`（0 以上の整数。ほかは 0）の窓の置き場所。段の並びの上限 `laneLimit` が 2 以上なら区画（並び 1 は左上、2 は右上、3 は左下、4 は右下）、ほかは作業領域の全部。
 */
export function laneWindowBounds(area: HeadedWorkArea, lane: number, laneLimit: number): HeadedWindowBounds {
  if (!(laneLimit >= 2)) {
    return Object.freeze({ left: Math.round(area.left), top: Math.round(area.top), width: Math.floor(area.width), height: Math.floor(area.height) });
  }
  const quadrant = Number.isSafeInteger(lane) && lane >= 0 ? lane % (QUADRANT_COLUMNS * QUADRANT_ROWS) : 0;
  const width = Math.floor(area.width / QUADRANT_COLUMNS);
  const height = Math.floor(area.height / QUADRANT_ROWS);
  return Object.freeze({
    left: Math.round(area.left) + (quadrant % QUADRANT_COLUMNS) * width,
    top: Math.round(area.top) + Math.floor(quadrant / QUADRANT_COLUMNS) * height,
    width,
    height,
  });
}

/**
 * 開いた窓（`openSession` が CDP の session を作るページの窓）を、レーン `lane` と段の並びの上限 `laneLimit` で決まる場所（`laneWindowBounds`）に置く。失敗はすべて封じ込める（返す Promise は拒まない）。
 * session は終わりに切る。
 */
export async function placeLaneWindow(
  openSession: () => Promise<WindowCdpSession>,
  area: HeadedWorkArea,
  lane: number,
  laneLimit: number,
): Promise<void> {
  let session: WindowCdpSession;
  try {
    session = await openSession();
  } catch {
    return;
  }
  try {
    const { windowId } = await session.send('Browser.getWindowForTarget');
    await session.send('Browser.setWindowBounds', { windowId, bounds: laneWindowBounds(area, lane, laneLimit) });
  } catch {
    // 置けなければ何もしない（今のまま）。
  } finally {
    await session.detach().catch(() => undefined);
  }
}
