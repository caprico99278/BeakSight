import { isNonNegativeSafeInteger } from './guards.js';

/** 予約する作業（取った順 `order`。PERF-02 の `PageWorkId` はこの形を満たす）。 */
export interface ClaimingWork {
  readonly order: number;
}

/**
 * PERF-03 の S7・PERF-06 の D2: 作業の順で鍵を予約する、Run で 1 つの覚えの共通の部品（`RunAuditMemory` と `DiscoveryRunMemory` が使う）。
 * - `claim` は、判定と記録を await を挟まずに続けて行う（どの作業の鍵でも、取られていれば偽）。
 * - `confirm` は作業の鍵を確定し（後で外さない）、`release` は作業の確定していない鍵を外す（後の作業が取れる）。
 * - 鍵の並びは取った順（確定・外しで並びは変わらない）。
 */
export class WorkClaims {
  /** 鍵から、取った作業の順（確定した鍵は `null`）。 */
  readonly #claims = new Map<string, number | null>();
  readonly #label: string;

  /** `label` は誤りの文の頭（例: `run audit memory`）。 */
  constructor(label: string) {
    this.#label = label;
  }

  /** 鍵が初めてなら `work` の鍵として記録して真、取られていれば偽。空の鍵・形の違う作業は `RangeError`。 */
  claim(key: string, work: ClaimingWork): boolean {
    this.#checkKey(key);
    const order = this.#orderOf(work);
    if (this.#claims.has(key)) {
      return false;
    }
    this.#claims.set(key, order);
    return true;
  }

  /** 確定した鍵として足す（前の実行から引き継いだ鍵。取られていれば何もしない）。 */
  addConfirmed(key: string): void {
    this.#checkKey(key);
    if (!this.#claims.has(key)) {
      this.#claims.set(key, null);
    }
  }

  /** 鍵が取られているか（確定・未確定を問わない）。 */
  has(key: string): boolean {
    return this.#claims.has(key);
  }

  /** `work` の鍵を確定し、確定した鍵を取った順で返す。 */
  confirm(work: ClaimingWork): readonly string[] {
    const order = this.#orderOf(work);
    const confirmed: string[] = [];
    for (const [key, owner] of this.#claims) {
      if (owner === order) {
        this.#claims.set(key, null);
        confirmed.push(key);
      }
    }
    return Object.freeze(confirmed);
  }

  /** `work` の確定していない鍵を外し、外した鍵を返す。 */
  release(work: ClaimingWork): readonly string[] {
    const order = this.#orderOf(work);
    const released: string[] = [];
    for (const [key, owner] of this.#claims) {
      if (owner === order) {
        this.#claims.delete(key);
        released.push(key);
      }
    }
    return Object.freeze(released);
  }

  /** 確定した鍵（取った順）。 */
  confirmedKeys(): readonly string[] {
    return Object.freeze([...this.#claims].flatMap(([key, owner]) => (owner === null ? [key] : [])));
  }

  #checkKey(key: string): void {
    if (typeof key !== 'string' || key.length === 0) {
      throw new RangeError(`${this.#label} key must be a non-empty string`);
    }
  }

  #orderOf(work: ClaimingWork): number {
    if (work === null || typeof work !== 'object' || !isNonNegativeSafeInteger(work.order)) {
      throw new RangeError(`${this.#label} needs a page work ID`);
    }
    return work.order;
  }
}
