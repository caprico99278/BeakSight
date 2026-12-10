// DEF-396: 表示ありの窓を、並び（レーン）ごとに決まった区画に置く部品（`src/browser/headed-window-placement.ts`）。本物の Browser は起動しない。
import { describe, expect, it } from 'vitest';
import {
  laneWindowBounds,
  placeLaneWindow,
  readHeadedWorkArea,
  type WindowCdpSession,
} from '../../src/browser/headed-window-placement.js';

const AREA = Object.freeze({ left: 0, top: 40, width: 1700, height: 960 });

/** 偽の CDP の session（送った命令を記録する）。 */
function fakeSession(answers: { screenInfos?: unknown; fails?: string } = {}): { session: WindowCdpSession; calls: unknown[] } {
  const calls: unknown[] = [];
  const session = {
    send: async (method: string, params?: unknown) => {
      calls.push(params === undefined ? method : [method, params]);
      if (answers.fails === method) throw new Error(`${method} failed`);
      if (method === 'Emulation.getScreenInfos') return answers.screenInfos;
      if (method === 'Browser.getWindowForTarget') return { windowId: 3 };
      return {};
    },
    detach: async () => {
      calls.push('detach');
    },
  } as unknown as WindowCdpSession;
  return { session, calls };
}

describe('DEF-396: each lane has its own quadrant of the work area', () => {
  it('puts lane 1 top left, 2 top right, 3 bottom left, 4 bottom right, sized to the quadrant, and wraps beyond 4', () => {
    expect([0, 1, 2, 3].map((lane) => laneWindowBounds(AREA, lane, 4))).toEqual([
      { left: 0, top: 40, width: 850, height: 480 },
      { left: 850, top: 40, width: 850, height: 480 },
      { left: 0, top: 520, width: 850, height: 480 },
      { left: 850, top: 520, width: 850, height: 480 },
    ]);
    expect(laneWindowBounds(AREA, 5, 4)).toEqual(laneWindowBounds(AREA, 1, 4));
    expect(laneWindowBounds(AREA, 1, 2)).toEqual(laneWindowBounds(AREA, 1, 4));
  });

  it('DEF-440: gives the whole work area to the window of a stage whose lane limit is 1', () => {
    expect(laneWindowBounds(AREA, 0, 1)).toEqual(AREA);
  });

  it('reads the available area of the primary screen, and nothing when the answer has no usable screen', async () => {
    const screens = [
      { availLeft: -1920, availTop: 0, availWidth: 1920, availHeight: 1040, isPrimary: false },
      { availLeft: 0, availTop: 40, availWidth: 1700, availHeight: 960, isPrimary: true },
    ];
    await expect(readHeadedWorkArea(fakeSession({ screenInfos: { screenInfos: screens } }).session)).resolves.toEqual(AREA);
    for (const screenInfos of [undefined, { screenInfos: [] }, { screenInfos: [{ availLeft: 0, availTop: 0, availWidth: 0, availHeight: 900 }] }]) {
      await expect(readHeadedWorkArea(fakeSession({ screenInfos }).session)).resolves.toBeNull();
    }
    await expect(readHeadedWorkArea(fakeSession({ fails: 'Emulation.getScreenInfos' }).session)).resolves.toBeNull();
  });

  it('places the window of the page through CDP and detaches, and swallows every failure', async () => {
    const placed = fakeSession();
    await placeLaneWindow(async () => placed.session, AREA, 1, 4);
    expect(placed.calls).toEqual([
      'Browser.getWindowForTarget',
      ['Browser.setWindowBounds', { windowId: 3, bounds: { left: 850, top: 40, width: 850, height: 480 } }],
      'detach',
    ]);

    const failing = fakeSession({ fails: 'Browser.setWindowBounds' });
    await expect(placeLaneWindow(async () => failing.session, AREA, 0, 4)).resolves.toBeUndefined();
    expect(failing.calls.at(-1)).toBe('detach');
    await expect(placeLaneWindow(async () => Promise.reject(new Error('closed')), AREA, 0, 4)).resolves.toBeUndefined();
  });
});
