// DEF-409: 確かめ 1 回の読み込みの完了の待ち（`AUDIT_PRESS` の段 `LOAD_EVENT`。main frame の文書の応答から load の事象まで）に、何の要求を待っていたかの数え。
// 測りの記録が入のときだけ作る。要求・読み込み・判定は変えない（事象を受け取って数えるだけ）。記録には URL・値を書かない: 要求は種類と、Origin の別
// （`SAME` は読み込んだ文書と同じか許可した Origin、`OUTSIDE` は許可の外。名前は書かない）だけ。
// 数え（`totals` の鍵。どれも数）:
// - `<別>:<種類>`: `LOAD_EVENT` の間に終わった（受け取り終えた・失敗した）要求の件数。`<別>:<種類>:bytes`: その受け取りのバイトの合計（応答の本体。分かった分だけ）。
//   動画のバイトの範囲の要求（206）も、ほかの要求と同じに数える。
// - `failed`: そのうち失敗した件数。
// - `last:<別>:<種類>`: いちばん遅く終わった要求の、文書の応答から終わりまでの ms。`lastTook`: その要求の始めから終わりまでの ms。
// - `pending:<別>:<種類>`: load の事象の直前まで終わっていなかった要求の件数。

/** 要求の種類（Playwright の `resourceType` をまとめた閉じた一覧）。 */
export const LOAD_WAIT_KINDS = Object.freeze(['DOCUMENT', 'SCRIPT', 'STYLESHEET', 'IMAGE', 'MEDIA', 'FONT', 'FETCH_XHR', 'OTHER'] as const);
export type LoadWaitKind = (typeof LOAD_WAIT_KINDS)[number];

const KIND_BY_RESOURCE_TYPE: Readonly<Record<string, LoadWaitKind>> = Object.freeze({
  'document': 'DOCUMENT', 'script': 'SCRIPT', 'stylesheet': 'STYLESHEET', 'image': 'IMAGE', 'media': 'MEDIA', 'font': 'FONT', 'fetch': 'FETCH_XHR', 'xhr': 'FETCH_XHR',
});

/** Playwright の `resourceType` から種類を決める（一覧にない物は `OTHER`）。 */
export const loadWaitKindOf = (resourceType: string): LoadWaitKind => KIND_BY_RESOURCE_TYPE[resourceType] ?? 'OTHER';

/** 数える要求（Playwright の `Request` の、使う口だけ）。 */
export interface LoadWaitRequest {
  url(): string;
  resourceType(): string;
}

interface Started {
  readonly group: string;
  readonly startedAtMs: number;
}

/** DEF-409: 1 回の読み込みの、`LOAD_EVENT` の間の要求の数え。 */
export class LoadWaitRequests {
  readonly #now: () => number;
  readonly #isSame: (url: string) => boolean;
  readonly #open = new Map<LoadWaitRequest, Started>();
  /** `LOAD_EVENT` の間に終わった要求（バイトを足す先）。 */
  readonly #counted = new Map<LoadWaitRequest, string>();
  readonly #totals = new Map<string, number>();
  #documentAtMs: number | null = null;
  #loaded = false;
  #last: { readonly group: string; readonly endMs: number; readonly tookMs: number } | null = null;

  /** `isSame` は、要求の URL が読み込んだ文書と同じか許可した Origin か。 */
  constructor(now: () => number, isSame: (url: string) => boolean) {
    this.#now = now;
    this.#isSame = isSame;
  }

  #count(key: string, value: number): void {
    this.#totals.set(key, (this.#totals.get(key) ?? 0) + value);
  }

  #inLoadEvent(): boolean {
    return this.#documentAtMs !== null && !this.#loaded;
  }

  /** 要求が始まった。 */
  started(request: LoadWaitRequest): void {
    let same = false;
    try {
      same = this.#isSame(request.url());
    } catch {
      same = false;
    }
    this.#open.set(request, { group: `${same ? 'SAME' : 'OUTSIDE'}:${loadWaitKindOf(request.resourceType())}`, startedAtMs: this.#now() });
  }

  /** main frame の文書の応答を受けた（`LOAD_EVENT` の始め。最初の 1 回だけ）。 */
  documentResponded(): void {
    this.#documentAtMs ??= this.#now();
  }

  /** 要求が終わった（受け取り終えた・失敗した）。 */
  ended(request: LoadWaitRequest, failed: boolean): void {
    const started = this.#open.get(request);
    this.#open.delete(request);
    if (started === undefined || !this.#inLoadEvent() || this.#documentAtMs === null) return;
    const nowMs = this.#now();
    this.#counted.set(request, started.group);
    this.#count(started.group, 1);
    if (failed) this.#count('failed', 1);
    const endMs = nowMs - this.#documentAtMs;
    if (this.#last === null || endMs >= this.#last.endMs) {
      this.#last = { group: started.group, endMs, tookMs: nowMs - started.startedAtMs };
    }
  }

  /** `LOAD_EVENT` の間に終わった要求の、受け取りのバイト（分かったときに足す）。 */
  received(request: LoadWaitRequest, bytes: number): void {
    const group = this.#counted.get(request);
    if (group !== undefined && Number.isFinite(bytes) && bytes > 0) this.#count(`${group}:bytes`, bytes);
  }

  /** load の事象が起きた（`LOAD_EVENT` の終わり。終わっていない要求を数える）。 */
  loaded(): void {
    if (!this.#inLoadEvent()) return;
    for (const { group } of this.#open.values()) this.#count(`pending:${group}`, 1);
    this.#loaded = true;
  }

  /** 今までの数え（鍵は先頭の説明のとおり）。 */
  totals(): Readonly<Record<string, number>> {
    const last = this.#last === null ? {} : { [`last:${this.#last.group}`]: this.#last.endMs, lastTook: this.#last.tookMs };
    return { ...Object.fromEntries(this.#totals), ...last };
  }
}
