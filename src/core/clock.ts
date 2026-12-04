/**
 * 時計（RB-8。再構築の設計書 2 章 4。RB-2 の判断で、使う段がここに置く）。今の時刻（ms と Date）と、待つ関数の組。
 * - Q18（A-03）: src の唯一の時計。期限・経過の判定は、ここの `Clock` で時刻を読む（`Date.now()` を直に読まない。Gate
 *   `tests/architecture/clock-ownership.test.ts`）。期限の数は、この時計の `now()` と同じ基準（UNIX エポックからの ms）。
 * - 部品は、差し込まれた時計を使い、なければ本物の時計（`SYSTEM_CLOCK`）を使う。差し込めるのはテストだけで、本番の入口は渡さない。
 * - テストの偽の時計（`tests/helpers/fake-browser-port/fake-clock.ts`）は、この形に、時刻を進める口を足したもの。
 * - Q18: 時計は期限の部品（`deadline.ts`）より下に置き、`deadline.ts` を読まない（向きは `deadline.ts` → `clock.ts` だけ）。本物の時計の `sleep` は
 *   `setTimeout` を 1 回置く。使う所（落ち着き・発見の落ち着き・知らせの枠）は、読み取りの間隔と観察の窓の残り（どれも Node のタイマーの上限より短い）
 *   だけを待つ。上限を超える待ちを分けて待つのは `deadline.ts` の `wait`。
 */

export interface Clock {
  now(): number;
  date(): Date;
  sleep(ms: number): Promise<void>;
}

/** 本物の時計。 */
export const SYSTEM_CLOCK: Clock = Object.freeze({
  now: (): number => Date.now(),
  date: (): Date => new Date(),
  sleep: (ms: number): Promise<void> => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }),
});
