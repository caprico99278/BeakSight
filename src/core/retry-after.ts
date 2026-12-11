// 429 の応答の `Retry-After` の値の読み方の唯一の部品（R12-U1。前は自動ログインの `src/control/auth/automated-login-timing.ts` の中にあった）。
// - 自動ログイン（`automated-login-timing.ts`）は、読めない値・負の値・上限を超える値を自分の上限（24 時間）とみなす。
// - 読み込みの間隔の持ち主（`src/crawl/navigation-pacer.ts` の `holdForRetryAfter`）は、読めない値と負の値を無視する。
// 純粋な関数だけ。
import { SECOND_MS } from './time-units.js';

/** 秒の数の形（RFC 9110 の delay-seconds。符号・小数点なし）。 */
const DELAY_SECONDS_PATTERN = /^[0-9]+$/u;

/** HTTP の日付の形（RFC 9110 の IMF-fixdate だけを受ける。古い形は読めない値にする）。 */
const IMF_FIXDATE_PATTERN = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/u;

/**
 * `Retry-After` の値（ヘッダがなければ `null`）から、`nowMs` から数えた待つ時間（ms）を返す。秒の数か HTTP の日付（IMF-fixdate）を読む。
 * 読めない値（ヘッダがない・形が違う・ありえない日付・安全な整数を超える秒の数）は `null`。過去の日付は負の値。
 */
export const retryAfterDelayMsOf = (value: string | null, nowMs: number): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (DELAY_SECONDS_PATTERN.test(trimmed)) {
    const delayMs = Number(trimmed) * SECOND_MS;
    return Number.isSafeInteger(delayMs) ? delayMs : null;
  }
  if (IMF_FIXDATE_PATTERN.test(trimmed)) {
    const dateMs = Date.parse(trimmed);
    // ありえない日付（2 月 31 日など）は、`Date.parse` が繰り越すので、書き戻して同じ文字列かで確かめる。
    return Number.isNaN(dateMs) || new Date(dateMs).toUTCString() !== trimmed ? null : dateMs - nowMs;
  }
  return null;
};
