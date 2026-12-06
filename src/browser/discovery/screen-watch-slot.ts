// L6/L3-1: 操作さがしの 1 画面の見張りの、page ごとの口の置き場（Q62 で `screen-watch.ts` から分けた）。ブラウザの部品
// （`tests/architecture/discovery-boundary.test.ts` の `BROWSER_DISCOVERY_FILES`）。
// - 口を置き外しするのは、`screen-watch.ts` の `watchDiscoveryScreen` だけ。CDP の session の部品（`cdp-session.ts`）は、ここで口を読む
//   （見張りを付ける側の `screen-watch.ts` を読むと、見張りが付ける画面の変化の見回り → isolated world の読み取り → CDP の session → 見張り、の
//   ファイルの輪になる）。
// - ページの画面の変化の見回り（`page-progress-signals.ts` の isolated world の読み取り）は、BeakSight の段の中身の進みではない。見回りの読み取りは
//   `pageChangePollerReads` の中で動かし、CDP の命令の印（`cdp-session.ts`）を付けない（付けると、見回りが続くだけで画面を終えず、押す 1 手が返らない
//   ときに待ち続ける）。
// - 鍵は page（Playwright の型を読まないので、`object` で受ける）。
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProgressSignals } from '../../core/progress-watch.js';

/** page ごとの、1 画面の見張りの口（見張りが画面を終えた後も、終えた口を残す。`screen-watch.ts`）。 */
export const screenWatches = new WeakMap<object, ProgressSignals>();

/** 画面の変化の見回りの読み取り（この中で始めた非同期の処理は、BeakSight の段の進みに数えない）。 */
export const pageChangePollerReads = new AsyncLocalStorage<true>();

/**
 * CDP の命令の印を付ける、この page の見張りの口（見張りの外か、画面の変化の見回りの読み取りの中なら `undefined`）。`cdp-session.ts` だけが使う。
 */
export const screenWatchForBrowserResponses = (page: object): ProgressSignals | undefined =>
  pageChangePollerReads.getStore() === true ? undefined : screenWatches.get(page);

/** この page の 1 画面の見張りが、画面を終えたか（見張りの外なら偽）。 */
export const screenWatchEnded = (page: object): boolean => screenWatches.get(page)?.signal.aborted === true;
