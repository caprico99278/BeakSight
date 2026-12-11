import type { AuditConfig } from '../../src/config/types.js';
import { wait } from '../../src/core/deadline.js';
import {
  beforeNavigationOf, createNavigationPacer, wrapNavigationPacer, type LaneNavigationPacer, type NavigationLoadKind, type NavigationPacer,
} from '../../src/crawl/navigation-pacer.js';

/**
 * 設定から、本番と同じ形の、ページの読み込みの間隔を守る部品を作る（L2、L2-fix-round-1。サイトへの負荷の制御の設計書 4.1）。
 * 間隔は設定の `crawl.minNavigationIntervalMs`（`createTestConfig` では 0）、時刻は実際の時刻（`Date.now()`）、待ちは
 * `src/core/deadline.ts` の `wait` である。本番では Run Coordinator が Run の初めに1つ作って渡す。Run Coordinator を通さずに
 * Page Auditor などを動かすテストで、その代わりに使う（同じ式をテストのファイルごとに書かない）。
 */
export function createTestNavigationPacer(config: AuditConfig): NavigationPacer {
  return createNavigationPacer({ minIntervalMs: config.crawl.minNavigationIntervalMs, now: () => Date.now(), sleep: wait });
}

/** DEF-340: 許可を受けた 1 回の読み込み（レーンを渡さない呼び出しは `lane` が `undefined`）。 */
export interface RecordedLoad {
  readonly lane: number | undefined;
  readonly load: NavigationLoadKind | undefined;
  readonly startedAtMs: number;
  readonly waitedMs: number;
}

/** DEF-340: レーンの口を保ったまま、許可を受けた読み込み（レーン・種類・時刻・待った時間）を記録する pacer。 */
export function recordingLoadsPacer(inner: LaneNavigationPacer, now: () => number = () => Date.now()): {
  readonly pacer: LaneNavigationPacer; readonly loads: readonly RecordedLoad[];
} {
  const loads: RecordedLoad[] = [];
  const pacer = wrapNavigationPacer(inner, {
    beforeNavigation: async (lane, load) => {
      const waitedMs = await beforeNavigationOf(inner, lane, load);
      loads.push({ lane, load, startedAtMs: now(), waitedMs });
      return waitedMs;
    },
  });
  return { pacer, loads };
}

/** DEF-340: 間隔 0 の、読み込みの記録だけの pacer（偽の段の口の単体が、種類の並びを確かめる）。 */
export const recordingLoadsWithoutWaiting = (): ReturnType<typeof recordingLoadsPacer> =>
  recordingLoadsPacer(createNavigationPacer({ minIntervalMs: 0, now: () => 0, sleep: async () => undefined }));

/** DEF-340: 設定の間隔と実際の時刻・待ちで動く、読み込みを記録する pacer（結合）。 */
export const recordingLoadsWithInterval = (minIntervalMs: number): ReturnType<typeof recordingLoadsPacer> =>
  recordingLoadsPacer(createNavigationPacer({ minIntervalMs, now: () => Date.now(), sleep: wait }));

/**
 * DEF-340: 間隔の決まりを破る読み込み（レーンごと）: 種類のない読み込み、待った画面の中の読み込み、そのレーンの前の画面の最初の読み込み（種類のない
 * 読み込みを含む）の開始から間隔より早い次の画面。P13: 画面の中の読み込みは、レーンの起点を残さない。P03: robots.txt・sitemap.xml も残さない。
 */
export const loadsBreakingTheScreenInterval = (loads: readonly RecordedLoad[], minIntervalMs: number): readonly RecordedLoad[] => {
  const lastScreen = new Map<number, number>();
  return loads.filter(({ lane, load, startedAtMs, waitedMs }) => {
    if (load === 'WITHIN_SCREEN') return waitedMs > 0;
    if (load === 'SITE_FILE') return false;
    const previous = lastScreen.get(lane ?? 0);
    lastScreen.set(lane ?? 0, startedAtMs);
    return load === undefined || (previous !== undefined && startedAtMs - previous < minIntervalMs);
  });
};

/** DEF-340: 1 分（窓）の読み込みの最大。 */
export const mostInOneMinute = (timesMs: readonly number[]): number =>
  Math.max(0, ...timesMs.map((startMs) => timesMs.filter((at) => at >= startMs && at < startMs + 60_000).length));

/**
 * 待たない、ページの読み込みの間隔の待ち（RL-fix。RL の Minor-5。CC-038）。幅の走査や metadata の取得の間隔の待ちは省略できないので、
 * 間隔を確かめないテストは、待たないことを、この関数で明示して渡す。待った時間（ms）として 0 を返す。
 */
export const NO_PACING_WAIT = async (): Promise<number> => 0;

/**
 * T44 P1-5: 待たない、幅の走査の読み込みの後の落ち着きの待ち（`StressLayoutOptions.settleBeforeLayout`）。省略できないので、待ちを確かめないテストは、
 * 待たないことを、この関数で明示して渡す。
 */
export const NO_SETTLING_WAIT = async (): Promise<void> => undefined;

/**
 * `pacer` の読み込みの開始の待ち（`beforeNavigation`）だけを `beforeNavigation` に差し替え、ほかの操作（記録の写し、間隔の引き上げ、
 * 送った時刻の記録）は `pacer` にそのまま渡す pacer（DEF-100 fix。テストが開始の時刻や呼び出しの順を記録するための包み）。送った時刻の記録は、
 * `pacer` に渡す前に `onDocumentRequestSent` を呼ぶ（テストが送った時刻を記録するため）。
 * 送った時刻の記録（`recordDocumentRequestSent`）を渡し忘れると、届く間隔の保証がテストの中だけ外れるので、包みはこの関数で作る。
 */
export function forwardingNavigationPacer(
  pacer: NavigationPacer,
  beforeNavigation: NavigationPacer['beforeNavigation'],
  onDocumentRequestSent: () => void = () => undefined,
): NavigationPacer {
  return {
    beforeNavigation,
    // DEF-236: 見せたままの待ちは、`pacer` にそのまま渡す。
    waitUntilNextNavigationDue: (lane, load) => pacer.waitUntilNextNavigationDue(lane, load),
    snapshot: () => pacer.snapshot(),
    raiseMinimumInterval: (minIntervalMs) => pacer.raiseMinimumInterval(minIntervalMs),
    // 受け口を先に呼ぶ（受け口が読む時刻は、pacer が記録する時刻以下になる）。
    recordDocumentRequestSent: () => {
      onDocumentRequestSent();
      pacer.recordDocumentRequestSent();
    },
  };
}
