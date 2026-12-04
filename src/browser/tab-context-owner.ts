import type { Viewport } from '../config/types.js';
import type { SafetyLedger } from '../safety/safety-ledger.js';
import type { ResourceDeliveryRole } from '../safety/resource-delivery.js';

/** 自分のタブの閉じ方の結果（`BrowserContextFactory.closeOwnTab`）。`QUARANTINED` は離れられずに閉じなかった（Guard は付いたまま）。 */
export type OwnTabCloseOutcome = 'CLOSED' | 'QUARANTINED';

/** 持ち主の Context の状態の鍵の読み（`BrowserContextFactory.readTabOwnerSessionKey`）。 */
export type TabOwnerSessionKey = 'PRESENT' | 'LOST' | 'UNREAD';

/**
 * `TabContextOwner` が使う factory の口（`BrowserContextFactory` がそのまま満たす。テストは偽の Context と page で満たす）。Context と page の型は
 * 引数にする（この部品は Playwright を import しない）。
 */
export interface TabOwnerFactoryPort<C, P> {
  createTabOwnerContext(viewport: Viewport): Promise<C>;
  closePassiveContext(context: C): Promise<void>;
  closeOwnTab(page: P): Promise<OwnTabCloseOutcome>;
  readTabOwnerSessionKey(context: C): Promise<TabOwnerSessionKey>;
}

/** 1 つの作業の帰属の口（`WorkContextFactory` がそのまま満たす。タブの Ledger・401・レーンをその作業に結ぶ）。 */
export interface TabOwnerWork<C, P> {
  openOwnTab(context: C, viewport: Viewport, role: ResourceDeliveryRole): Promise<{ readonly page: P; readonly ledger: SafetyLedger }>;
}

/** 作業に渡すタブ。`close()` は 1 回だけ閉じる（2 回目からは同じ結果）。 */
export interface OwnedTab<P> {
  readonly page: P;
  readonly ledger: SafetyLedger;
  close(): Promise<OwnTabCloseOutcome>;
}

/** `TabContextOwner.open` の入力。 */
export interface TabContextOwnerOptions<C, P> {
  readonly factory: TabOwnerFactoryPort<C, P>;
  /** 持ち主の Context を作るときの viewport（タブはそれぞれの viewport にする）。 */
  readonly viewport: Viewport;
  /** 並べる数 P（1 以上の安全な整数）。離れられずに残したタブがこれを超えたら、Context ごと閉じて作り直す。 */
  readonly parallelism: number;
  /** 持ち主の Context を作るたびに呼ぶ（作り直しを含む。`TokenRefreshGate.attach` など）。 */
  readonly onContextOpened?: ((context: C) => void) | undefined;
}

/**
 * PERF-AUTH T5（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章・4 章）: 認証つきの Run の点検の段（P≥2）の、1 つの認証の Context の持ち主。
 * - `open`: 段の始めに、ログインの状態から Guard 付きの Context を 1 つ作る（`createTabOwnerContext`）。`close`: 段の終わりか halt で、今の `closePassiveContext`
 *   （全タブを離れてから閉じる）で閉じる。閉じた後の口は投げる。
 * - `openTab(viewport, role, work)`: 作業 `work` の帰属で自分のタブを 1 つ作る（Guard の `openGuardTab`）。返したタブの `close()` は factory の閉じ方
 *   （離れる → 待つ → about:blank の page を閉じる）。離れられずに残したタブ（隔離）が P を超えたら、開いているタブがすべて閉じるのを事象で待ち（新しいタブは
 *   待たせる）、Context ごと今の道で閉じて作り直す（DEF-038）。
 * - `readSessionKey()`: 作業ごとの終わりに、Context の状態を読んで鍵の消失を早く見つける（サイトへ要求を出さない。タブを作っている間とは重ねない）。
 * DEF-191（ほかの Context を作らない）は factory が守る。待ちに秒の値は使わない（すべて事象）。
 */
export class TabContextOwner<C, P> {
  readonly #factory: TabOwnerFactoryPort<C, P>;
  readonly #viewport: Viewport;
  readonly #parallelism: number;
  readonly #onContextOpened: ((context: C) => void) | undefined;
  #context: C | null = null;
  /** 作り始めてから、閉じるか隔離するまでのタブの数。 */
  #openTabs = 0;
  /** 作っている途中のタブの数。 */
  #opening = 0;
  #reading = false;
  #quarantined = 0;
  #recycling: Promise<void> | null = null;
  #failure: { readonly error: unknown } | null = null;
  #closing: Promise<void> | null = null;
  readonly #waiters = new Set<() => void>();

  private constructor(options: TabContextOwnerOptions<C, P>) {
    if (!Number.isSafeInteger(options.parallelism) || options.parallelism < 1) {
      throw new RangeError('TabContextOwner parallelism must be a positive safe integer');
    }
    this.#factory = options.factory;
    this.#viewport = options.viewport;
    this.#parallelism = options.parallelism;
    this.#onContextOpened = options.onContextOpened;
  }

  /** 持ち主を作り、Context を 1 つ作る（作れなければ、その例外のまま投げる）。 */
  static async open<C, P>(options: TabContextOwnerOptions<C, P>): Promise<TabContextOwner<C, P>> {
    const owner = new TabContextOwner(options);
    await owner.#openContext();
    return owner;
  }

  /** 今の持ち主の Context（閉じた後と作り直しの途中は `null`）。 */
  get context(): C | null {
    return this.#context;
  }

  async openTab(viewport: Viewport, role: ResourceDeliveryRole, work: TabOwnerWork<C, P>): Promise<OwnedTab<P>> {
    await this.#waitUntil(() => this.#recycling === null && !this.#reading);
    const context = this.#requireContext();
    this.#openTabs += 1;
    this.#opening += 1;
    let tab: { readonly page: P; readonly ledger: SafetyLedger };
    try {
      tab = await work.openOwnTab(context, viewport, role);
    } catch (error) {
      this.#openTabs -= 1;
      throw error;
    } finally {
      this.#opening -= 1;
      this.#wake();
    }
    let closing: Promise<OwnTabCloseOutcome> | undefined;
    return Object.freeze({
      page: tab.page,
      ledger: tab.ledger,
      close: (): Promise<OwnTabCloseOutcome> => {
        closing ??= this.#closeTab(context, tab.page);
        return closing;
      },
    });
  }

  /** 作業ごとの終わりに、持ち主の Context の状態の鍵を読む（タブを作っている間・作り直しの間は、終わるのを事象で待つ）。 */
  async readSessionKey(): Promise<TabOwnerSessionKey> {
    await this.#waitUntil(() => this.#opening === 0 && !this.#reading && this.#recycling === null);
    const context = this.#requireContext();
    this.#reading = true;
    try {
      return await this.#factory.readTabOwnerSessionKey(context);
    } finally {
      this.#reading = false;
      this.#wake();
    }
  }

  /** 段の終わりか halt: Context を今の道で閉じる（何度呼んでも同じ約束を返す）。待っている口は投げる。 */
  close(): Promise<void> {
    this.#closing ??= (async (): Promise<void> => {
      this.#wake();
      await this.#recycling;
      const context = this.#context;
      this.#context = null;
      if (context !== null) {
        await this.#factory.closePassiveContext(context);
      }
    })();
    return this.#closing;
  }

  async #closeTab(context: C, page: P): Promise<OwnTabCloseOutcome> {
    try {
      // Context を閉じた後（halt）のタブは、Context と一緒に閉じた。
      if (this.#context !== context) return 'CLOSED';
      const outcome = await this.#factory.closeOwnTab(page);
      if (outcome === 'QUARANTINED') {
        this.#quarantined += 1;
        if (this.#quarantined > this.#parallelism && this.#recycling === null && this.#closing === null) {
          this.#startRecycle();
        }
      }
      return outcome;
    } finally {
      this.#openTabs -= 1;
      this.#wake();
    }
  }

  /** 隔離が P を超えた: 開いているタブがすべて閉じるのを待ち、Context ごと今の道で閉じて作り直す。失敗は、この後の口が投げる。 */
  #startRecycle(): void {
    this.#recycling = (async (): Promise<void> => {
      while (this.#openTabs > 0 && this.#closing === null) {
        await this.#changed();
      }
      const old = this.#context;
      if (this.#closing !== null || old === null) return;
      this.#context = null;
      await this.#factory.closePassiveContext(old);
      this.#quarantined = 0;
      if (this.#closing !== null) return;
      await this.#openContext();
    })().catch((error: unknown) => {
      this.#failure = { error };
    }).finally(() => {
      this.#recycling = null;
      this.#wake();
    });
  }

  async #openContext(): Promise<void> {
    const context = await this.#factory.createTabOwnerContext(this.#viewport);
    this.#context = context;
    this.#onContextOpened?.(context);
  }

  #requireContext(): C {
    this.#throwIfUnusable();
    const context = this.#context;
    if (context === null) throw new Error('TabContextOwner has no open Context');
    return context;
  }

  #throwIfUnusable(): void {
    if (this.#closing !== null) throw new Error('TabContextOwner is closed');
    if (this.#failure !== null) throw this.#failure.error;
  }

  async #waitUntil(ready: () => boolean): Promise<void> {
    for (;;) {
      this.#throwIfUnusable();
      if (ready()) return;
      await this.#changed();
    }
  }

  #changed(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.#waiters.add(resolve);
    });
  }

  #wake(): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const wake of waiters) wake();
  }
}
