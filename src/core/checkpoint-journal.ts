import { isRecord } from './guards.js';

// 足すだけの journal（`checkpoint/frontier.jsonl`）の行の形と、その読み直し（中断した Run の再開の設計書 4.3.3。Q41。この形の owner）。純粋な関数。
// - 中身（どの値をどの表に置くか）は知らない。JSON の値の木の、決まった場所の「順序つきの表」（鍵ごとに 1 つの値。初めての鍵は後ろに足し、ある鍵は
//   その位置のまま置き換え、消した鍵をもう一度置くと後ろに足す。JavaScript の `Map` と同じ）を、変わった分の行で書き表す。
// - 1 行は次のどれか。
//   - `{ at, value }`: `at`（オブジェクトの鍵の並び。空は全体）の場所に値を置く。値の中の空の配列は、後の行で表にできる。
//   - `{ at, key, value }`: `at` の表に、鍵 `key` の値を置く。
//   - `{ at, key, remove: true }`: `at` の表から、鍵 `key` を消す。
// - 行を作る側（何が変わったかを決める側）は、巡回の記録の持ち主（`src/orchestration/crawl-frontier.ts`）。読み直すのは `ArtifactWriter`（行の中身を知らない）。

/** journal の 1 行（このファイルの先頭の説明）。 */
export type CheckpointJournalLine =
  | { readonly at: readonly string[]; readonly value: unknown }
  | { readonly at: readonly string[]; readonly key: string; readonly value: unknown }
  | { readonly at: readonly string[]; readonly key: string; readonly remove: true };

/** journal のどこまでが 1 つの保存に入るか（先頭からのバイト数と、そこまでの中身の SHA-256。`sha256:<16進64桁>`）。 */
export interface CheckpointJournalPosition {
  readonly length: number;
  readonly sha256: string;
}

/**
 * 前の配列（`previous`。`null` は空の表を置き直す）から次の配列（`next`）にする、表 `at` の行（このファイルの先頭の説明）。`keyOf` は値の鍵（位置も渡す）。
 * 前と次を先頭から 1 回ずつたどり、同じ値（`===`）は飛ばし、同じ鍵で違う値は置き換え、次にない前の値は消し、残りの次の値を後ろに足す（費用は配列の長さの
 * 比べだけで、行の数は変わった分だけ。並びが入れ替わったときも、消して足し直すので、読み直すと `next` と同じ並びになる）。
 */
export function checkpointJournalTableLines<T>(
  at: readonly string[],
  previous: readonly T[] | null,
  next: readonly T[],
  keyOf: (value: T, index: number) => string,
): CheckpointJournalLine[] {
  const lines: CheckpointJournalLine[] = previous === null ? [{ at, value: [] }] : [];
  const before = previous ?? [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < next.length) {
    const left = before[i] as T;
    const right = next[j] as T;
    if (left === right) {
      i += 1;
      j += 1;
      continue;
    }
    const key = keyOf(left, i);
    if (key === keyOf(right, j)) {
      lines.push({ at, key, value: right });
      i += 1;
      j += 1;
      continue;
    }
    lines.push({ at, key, remove: true });
    i += 1;
  }
  for (; i < before.length; i += 1) {
    lines.push({ at, key: keyOf(before[i] as T, i), remove: true });
  }
  for (; j < next.length; j += 1) {
    const value = next[j] as T;
    lines.push({ at, key: keyOf(value, j), value });
  }
  return lines;
}

/** 読み直しの途中の表（場所の文と、場所と、鍵ごとの値）。 */
interface ReplayTable {
  readonly at: readonly string[];
  readonly values: Map<string, unknown>;
}

const isPath = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((part) => typeof part === 'string');

const pathText = (at: readonly string[]): string => JSON.stringify(at);

const startsWith = (path: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= path.length && prefix.every((part, index) => path[index] === part);

/**
 * 読んだ行（JSON から読んだ値。読む順）から、値の木を作り直す（このファイルの先頭の説明）。表は、値の配列（表の並び）にする。行の形が違う・場所がない・
 * 表でない場所に鍵の行がある、などは `Error`（行の中身を文に入れない）。最初の行は全体（`at` が空）を置く行でなければならない。
 */
export function replayCheckpointJournal(lines: readonly unknown[]): unknown {
  const fail = (index: number, problem: string): Error => new Error(`frontier journal line ${String(index + 1)} ${problem}`);
  let root: unknown;
  const tables = new Map<string, ReplayTable>();
  const parentOf = (at: readonly string[], index: number): Record<string, unknown> => {
    let node: unknown = root;
    for (const part of at.slice(0, -1)) {
      node = isRecord(node) ? node[part] : undefined;
    }
    if (!isRecord(node) || Array.isArray(node)) {
      throw fail(index, 'points at a place that does not exist');
    }
    return node;
  };
  lines.forEach((line, index) => {
    if (!isRecord(line) || !isPath(line.at)) {
      throw fail(index, 'has the wrong shape');
    }
    const { at } = line;
    if (index === 0 && (at.length > 0 || 'key' in line)) {
      throw fail(index, 'does not start the whole value');
    }
    if (!('key' in line)) {
      if (!('value' in line)) {
        throw fail(index, 'has no value');
      }
      for (const [text, table] of tables) {
        if (startsWith(table.at, at)) {
          tables.delete(text);
        }
      }
      if (at.length === 0) {
        root = line.value;
      } else {
        parentOf(at, index)[at[at.length - 1] as string] = line.value;
      }
      return;
    }
    const { key } = line;
    if (typeof key !== 'string' || at.length === 0 || (line.remove !== true && !('value' in line))) {
      throw fail(index, 'has the wrong shape');
    }
    const text = pathText(at);
    let table = tables.get(text);
    if (table === undefined) {
      const current = parentOf(at, index)[at[at.length - 1] as string];
      if (!Array.isArray(current) || current.length > 0) {
        throw fail(index, 'points at a place that is not a table');
      }
      table = { at, values: new Map() };
      tables.set(text, table);
    }
    if (line.remove === true) {
      table.values.delete(key);
    } else {
      table.values.set(key, line.value);
    }
  });
  if (lines.length === 0) {
    throw new Error('frontier journal has no lines');
  }
  for (const { at, values } of tables.values()) {
    parentOf(at, -1)[at[at.length - 1] as string] = [...values.values()];
  }
  return root;
}
