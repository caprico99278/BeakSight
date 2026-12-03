// PERF-06 の D2（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 4 章）: 操作のさがしの Run で 1 つの共有の覚え（単一の owner）。
// - 押した組（押す部品の `pressRegistry` の `acceptPress`・`hasPressed`。ISKIP の最初の入力の確かめ・COV-3 の選択肢の段・PSKIP の場所の鍵・CALDAY の組も、この口を
//   通る）と、共通の枠のボタンの押した識別（`sharedLayout` の `pressed`・`onPressed`。SLK-1・CALDAY の代表で済んだ枠のボタン）を、作業の順（`order`）で同期に
//   予約し（`claim`。判定と記録を await を挟まずに続けて行う）、確定（`confirm`）、捨てたら外す（`release`）。形は `RunAuditMemory` と同じ（共通の部品 `WorkClaims`）。
// - 予約した組は、確定の前でもどの作業からも「押した」と見える（2 つの作業が同じ組を押さない）。
// - 書き出し: 押した組は確定したときに待ち行列（`CoverageQueue` の `acceptPress`）へ取った順で入れる（`snapshot().pressed` は確定した組だけ）。共通の枠の識別は
//   `confirmedSharedLayoutDigests` が確定した物だけを返す。捨てた作業の押下は書き出さない（再開で押し直す）。
// - D3（設計書 3 章・4 章）: 取り出しの条件（`canTake`・`begin`。終わりは `confirm`・`release`）、凍結の外で読み込んだ根（`claimUnfrozenLoad`。取り出しのときに同期で
//   予約）、この実行で入れた目印の値（`addMarkerValues`・`markerValues`。押す部品が知らせた時点で同期に登録。確定を待たない）。
//   - (a) 最初に取った作業が確定するまで、ほかを取らない（共通の枠のボタン SLK-1 を直列と同じく最初の画面で押す）。
//   - (b) data を除いた path（`dataFreePathKeyOf`）が同じ状態を、実行中に 2 本取らない（PSKIP・ISKIP・CALDAY の代表を直列と同じ最初の画面にする）。
//   どちらも数の上限ではなく、構造の事実で決まる。P=1 では、取るときに実行中の作業がないので、いつも取れる（今の順のまま）。
// 純粋な部品（`tests/architecture/discovery-boundary.test.ts`）。
import { WorkClaims, type ClaimingWork } from '../core/work-claims.js';
import { coveragePressKeyText, type CoveragePressKey } from './coverage-queue.js';
import { dataFreePathKeyOf } from './submission-probe-contracts.js';

/** D3: 取り出しの条件の、data を除いた path の鍵の入力の形の印（版つき）。 */
export const DISCOVERY_TAKE_PATH_FORMAT = 'beaksight-discovery-take-path/1';

/** D3: 取り出しの条件で見る状態（伏せる前の URL）。 */
export interface DiscoveryTakeItem {
  readonly url: string;
}

/** D3: 状態の、data を除いた path の鍵（URL が読めなければ `null`。条件 (b) に数えない）。 */
const takePathKeyOf = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return dataFreePathKeyOf(DISCOVERY_TAKE_PATH_FORMAT, { origin: parsed.origin, path: parsed.pathname });
};

/** 確定した押した組の置き場（`CoverageQueue`）。 */
export interface ConfirmedPressStore {
  readonly hasPressed: (key: CoveragePressKey) => boolean;
  readonly acceptPress: (key: CoveragePressKey) => boolean;
}

/** 1 つの作業の、押す部品の `pressRegistry` の口。 */
export interface DiscoveryPressRegistry {
  readonly hasPressed: (key: CoveragePressKey) => boolean;
  readonly acceptPress: (key: CoveragePressKey) => boolean;
}

/** 1 つの作業の、押す部品の `sharedLayout` の口（`pressed` は、どの作業が予約した識別も含む、生きた集合）。 */
export interface DiscoverySharedLayout {
  readonly pressed: ReadonlySet<string>;
  readonly onPressed: (digest: string) => void;
}

/** 操作のさがしの Run で 1 つの共有の覚え（ファイルの先頭の説明）。 */
export class DiscoveryRunMemory {
  readonly #store: ConfirmedPressStore;
  readonly #presses = new WorkClaims('discovery run memory');
  /** 予約した押した組の鍵の中身（確定のときに置き場へ入れる）。 */
  readonly #pressKeys = new Map<string, CoveragePressKey>();
  readonly #layouts = new WorkClaims('discovery run memory');
  /** 予約した（確定を含む）共通の枠の識別（押す部品に渡す生きた集合）。 */
  readonly #layoutSeen = new Set<string>();
  /** D3: 実行中の作業の順から、その状態の data を除いた path の鍵。 */
  readonly #running = new Map<number, string | null>();
  /** D3: 最初に取った作業の順（取る前は `null`）と、それが確定したか。 */
  #firstOrder: number | null = null;
  #firstConfirmed = false;
  /** D3: 凍結の外で読み込んだ（読み込みを予約した）根の URL（メモリの中だけ）。 */
  readonly #unfrozenLoads = new Set<string>();
  /** D3: この実行で入れた目印の値（メモリの中だけ。checkpoint に書かない）。 */
  readonly #markerValues = new Set<string>();

  /** `store` は確定した押した組の置き場（読み戻した組を含む）、`savedSharedLayoutDigests` は前の実行で確定した共通の枠の識別。 */
  constructor(store: ConfirmedPressStore, savedSharedLayoutDigests: readonly string[] = []) {
    this.#store = store;
    for (const digest of savedSharedLayoutDigests) {
      this.#layouts.addConfirmed(digest);
      this.#layoutSeen.add(digest);
    }
  }

  /** その組を、どれかの作業がもう押したか（確定・予約を問わない）。 */
  hasPressed(key: CoveragePressKey): boolean {
    return this.#store.hasPressed(key) || this.#presses.has(coveragePressKeyText(key));
  }

  /** まだ誰も押していない組なら `work` の組として予約して真、押していれば偽。digest でない値は `RangeError`（置き場の確かめ）。 */
  acceptPress(key: CoveragePressKey, work: ClaimingWork): boolean {
    if (this.#store.hasPressed(key)) {
      return false;
    }
    const text = coveragePressKeyText(key);
    if (!this.#presses.claim(text, work)) {
      return false;
    }
    this.#pressKeys.set(text, Object.freeze({ structureKey: key.structureKey, candidateIdentityDigest: key.candidateIdentityDigest, ordinal: key.ordinal }));
    return true;
  }

  /** まだ誰も押していない共通の枠の識別なら `work` の識別として予約する（押した後の知らせ。予約済みなら何もしない）。 */
  claimSharedLayout(digest: string, work: ClaimingWork): void {
    if (this.#layouts.claim(digest, work)) {
      this.#layoutSeen.add(digest);
    }
  }

  /** D3: 今その状態を取れるか（条件 (a)・(b)。ファイルの先頭の説明）。 */
  canTake(item: DiscoveryTakeItem): boolean {
    if (this.#running.size === 0) {
      return true;
    }
    if (!this.#firstConfirmed) {
      return false;
    }
    const key = takePathKeyOf(item.url);
    return key === null || ![...this.#running.values()].includes(key);
  }

  /** D3: `work` がその状態を取った（取ったときに同期で呼ぶ。終わりは `confirm`・`release`）。 */
  begin(work: ClaimingWork, item: DiscoveryTakeItem): void {
    const order = work.order;
    this.#firstOrder ??= order;
    this.#running.set(order, takePathKeyOf(item.url));
  }

  /** D3: 根の URL を凍結の外で初めて読み込むなら予約して真（取り出しのときに同期で呼ぶ）。前に読み込んだ・予約した根なら偽。 */
  claimUnfrozenLoad(rootUrl: string): boolean {
    if (this.#unfrozenLoads.has(rootUrl)) {
      return false;
    }
    this.#unfrozenLoads.add(rootUrl);
    return true;
  }

  /** D3: 押下で入れた目印の値を、確定を待たずに Run へ登録する。 */
  addMarkerValues(values: readonly string[]): void {
    for (const value of values) {
      if (value.length > 0) this.#markerValues.add(value);
    }
  }

  /** D3: この実行で入れた目印の値（凍結の外で読み込む入口の守り `unfrozenLoadRefusalOf` に渡す）。 */
  markerValues(): readonly string[] {
    return Object.freeze([...this.#markerValues]);
  }

  /** `work` の予約を確定する（押した組を置き場へ取った順で入れる）。 */
  confirm(work: ClaimingWork): void {
    this.#end(work);
    if (work.order === this.#firstOrder) this.#firstConfirmed = true;
    for (const text of this.#presses.confirm(work)) {
      const key = this.#pressKeys.get(text);
      this.#pressKeys.delete(text);
      if (key !== undefined) {
        this.#store.acceptPress(key);
      }
    }
    this.#layouts.confirm(work);
  }

  /** `work` の確定していない予約を外す（捨てた作業。後の作業が押せる）。 */
  release(work: ClaimingWork): void {
    this.#end(work);
    for (const text of this.#presses.release(work)) {
      this.#pressKeys.delete(text);
    }
    for (const digest of this.#layouts.release(work)) {
      this.#layoutSeen.delete(digest);
    }
  }

  /** 書き出す共通の枠の識別（確定した物だけ。取った順）。 */
  confirmedSharedLayoutDigests(): readonly string[] {
    return this.#layouts.confirmedKeys();
  }

  /** `work` の押す部品の `pressRegistry` の口。 */
  pressRegistryOf(work: ClaimingWork): DiscoveryPressRegistry {
    return Object.freeze({
      hasPressed: (key: CoveragePressKey): boolean => this.hasPressed(key),
      acceptPress: (key: CoveragePressKey): boolean => this.acceptPress(key, work),
    });
  }

  /** D3: `work` を実行中から外す。 */
  #end(work: ClaimingWork): void {
    this.#running.delete(work.order);
  }

  /** `work` の押す部品の `sharedLayout` の口。 */
  sharedLayoutOf(work: ClaimingWork): DiscoverySharedLayout {
    return Object.freeze({ pressed: this.#layoutSeen, onPressed: (digest: string): void => this.claimSharedLayout(digest, work) });
  }
}
