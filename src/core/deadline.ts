import { isPositiveSafeInteger } from './guards.js';

/**
 * 絶対時刻の期限までに操作が終わったかを、例外を投げずに表す結果。
 * 期限切れのときは、元の操作の値や拒否理由を持たない。
 */
export type DeadlineOutcome<T> =
  | Readonly<{ status: 'FULFILLED'; value: T }>
  | Readonly<{ status: 'REJECTED'; reason: unknown }>
  | Readonly<{ status: 'DEADLINE_EXCEEDED' }>;

// Node.js の setTimeout が受け付ける最大の遅延。これを超えると 1ms に丸められる。
// N13: 設定の検証（`validate-config.ts`）も、タイマーの待ちや期限になる ms の値の上限に使う。
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

const DEADLINE_EXCEEDED: DeadlineOutcome<never> = Object.freeze({ status: 'DEADLINE_EXCEEDED' });

type SettledOutcome<T> = Exclude<DeadlineOutcome<T>, { readonly status: 'DEADLINE_EXCEEDED' }>;

/**
 * `operation` を、絶対時刻 `deadlineAtMs`（`Date.now()` の値）まで待つ。
 *
 * - 期限の前に完了すれば `FULFILLED`、拒否されれば `REJECTED` を返す。例外は投げない。
 * - 呼び出し時点で期限を過ぎている場合と、完了を確かめた時点で期限を過ぎている場合は `DEADLINE_EXCEEDED` を返す。
 * - 期限が有限の数でない場合は、期限を過ぎたものとして扱う（fail-closed）。
 * - LZ-3b: 期限が `undefined` なら期限を置かない（タイマーを置かずに、操作の終わりを待つ）。期限なしを大きな数（番兵）で表さないための口。
 * - `operation` には必ず rejection handler を付けるので、期限切れの後に拒否されても unhandledRejection にならない。
 * - 期限のタイマーは、結果が決まった時点で解除する。
 */
export async function awaitBeforeDeadline<T>(
  operation: PromiseLike<T>,
  deadlineAtMs: number | undefined,
): Promise<DeadlineOutcome<T>> {
  const settled = Promise.resolve(operation).then<SettledOutcome<T>, SettledOutcome<T>>(
    (value) => Object.freeze({ status: 'FULFILLED', value }),
    (reason: unknown) => Object.freeze({ status: 'REJECTED', reason }),
  );
  if (deadlineAtMs === undefined) {
    return settled;
  }
  if (!Number.isFinite(deadlineAtMs) || deadlineAtMs - Date.now() <= 0) {
    return DEADLINE_EXCEEDED;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadlineReached = new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
    const arm = (): void => {
      const remainingMs = deadlineAtMs - Date.now();
      const clamped = remainingMs > MAX_TIMER_DELAY_MS;
      timer = setTimeout(() => {
        if (clamped && Date.now() < deadlineAtMs) {
          arm();
          return;
        }
        resolve(DEADLINE_EXCEEDED);
      }, clamped ? MAX_TIMER_DELAY_MS : remainingMs);
    };
    arm();
  });

  try {
    const result = await Promise.race([settled, deadlineReached]);
    if (result === DEADLINE_EXCEEDED || Date.now() >= deadlineAtMs) {
      return DEADLINE_EXCEEDED;
    }
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * 注入された待つ時間の上限（ms）を検証して返す。`value` が `undefined` なら `defaultMs`（`limits.ts` の定数など）を返す。
 * 正の安全な整数でなければ `RangeError` を投げる。期限を注入できる部品（Context、page、Browser を閉じる処理と、作成の期限など）が
 * 共通に使う（期限の値の検証は、ここだけで行う。P18e）。`defaultMs` は検証しない（呼び出し側が定義元の定数を渡す）。
 */
export function resolveTimeoutMs(value: number | undefined, defaultMs: number): number {
  if (value === undefined) {
    return defaultMs;
  }
  if (!isPositiveSafeInteger(value)) {
    throw new RangeError('A timeout must be a positive safe integer of milliseconds');
  }
  return value;
}

/**
 * 期限 `deadlineAtMs`（`Date.now()` の絶対時刻。`undefined` なら期限なし）と、今から `timeoutMs` 後の、早い方の時刻を返す（CCX-7b。CC-047）。
 * 呼び出し元のより長い期限の中で、ある処理（session の作成、観察の開始など）を長く待たないための期限に使う。この計算は、ここだけで行う。
 * - 今の時刻は `Date.now()` を 1 回だけ読む。
 * - 値は検証しない（呼び出し元が、期限と `timeoutMs` を検証する）。期限が有限でなければ、`Math.min` のとおりになる。
 */
export function deadlineWithinTimeoutAtMs(deadlineAtMs: number | undefined, timeoutMs: number): number {
  const timeoutAtMs = Date.now() + timeoutMs;
  return deadlineAtMs === undefined ? timeoutAtMs : Math.min(deadlineAtMs, timeoutAtMs);
}

/**
 * `delayMs` ミリ秒の後に解決する。
 * N13: `MAX_TIMER_DELAY_MS` を超える有限の遅延は、Node.js が 1ms に丸めるので、上限ずつに分けて待ち直す（減速で上げた
 * 読み込みの間隔が、上限を超えても早く終わらないように）。それ以外の値は、`setTimeout` を 1 回だけ置く（今までどおり）。
 */
export function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    const arm = (remainingMs: number): void => {
      if (Number.isFinite(remainingMs) && remainingMs > MAX_TIMER_DELAY_MS) {
        setTimeout(() => arm(remainingMs - MAX_TIMER_DELAY_MS), MAX_TIMER_DELAY_MS);
        return;
      }
      setTimeout(resolve, remainingMs);
    };
    arm(delayMs);
  });
}

/** `delayMs` ミリ秒の後か、打ち切りの印（`cancel`）が付いた時に解決する（打ち切ったらタイマーを残さない）。 */
export function waitUnlessCancelled(delayMs: number, cancel: AbortSignal): Promise<void> {
  if (cancel.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onCancel = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      cancel.removeEventListener('abort', onCancel);
      resolve();
    }, delayMs);
    cancel.addEventListener('abort', onCancel, { once: true });
  });
}

/** マクロタスクを1回譲る。先に予約された遅延0のタイマーが実行されてから解決する。 */
export async function yieldMacrotask(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
