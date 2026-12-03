import type { ResourceDeliveryRole } from '../browser/resource-delivery.js';
import {
  TabContextOwner,
  type OwnedTab,
  type TabContextOwnerOptions,
  type TabOwnerFactoryPort,
  type TabOwnerSessionKey,
  type TabOwnerWork,
} from '../browser/tab-context-owner.js';
import type { Viewport } from '../config/types.js';
import { withTokenRefreshGate, type LaneNavigationPacer } from '../crawl/navigation-pacer.js';
import { TokenRefreshGate, type TokenRefreshGateSource } from '../crawl/token-refresh-gate.js';
import type { ScriptLoginEndpoint } from '../safety/request-policy.js';

/** 段が使う持ち主の口（`TabContextOwner` がそのまま満たす。テストは偽の持ち主で満たす）。 */
export interface StageTabOwner<C, P> {
  openTab(viewport: Viewport, role: ResourceDeliveryRole, work: TabOwnerWork<C, P>): Promise<OwnedTab<P>>;
  readSessionKey(): Promise<TabOwnerSessionKey>;
  close(): Promise<void>;
}

/** 持ち主を作る口（本番は `TabContextOwner.open`）。 */
export type OpenStageTabOwner<C, P> = (options: TabContextOwnerOptions<C, P>) => Promise<StageTabOwner<C, P>>;

/** 本番の持ち主の作り方。 */
export const openTabContextOwner = <C, P>(options: TabContextOwnerOptions<C, P>): Promise<StageTabOwner<C, P>> => TabContextOwner.open(options);

/** `TabOwnerStage` の入力。 */
export interface TabOwnerStageOptions<C extends TokenRefreshGateSource, P> {
  readonly factory: TabOwnerFactoryPort<C, P>;
  /** 持ち主の Context を作るときの viewport。 */
  readonly viewport: Viewport;
  readonly parallelism: number;
  /** 監査の段の token の送信先（refresh のゲートが見る形）。 */
  readonly scriptLogin: ScriptLoginEndpoint;
  /** Run で 1 つの pacer（レーンの口を持つもの）。 */
  readonly pacer: LaneNavigationPacer;
  readonly open: OpenStageTabOwner<C, P>;
}

/**
 * PERF-AUTH T8（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章・3 章・4 章）: 認証つきの P≥2 の点検の段の持ち主の命。
 * - `pacer`: Run の pacer を refresh のゲートで包んだもの（`withTokenRefreshGate`）。止めの制御（`PageWorkHalt`）の halt はこの包みを通す。
 * - `ensureOpen`: 持ち主がなければ開く（段の始めと、halt で閉じた後に段が続くとき。持ち主の Context を作るたびにゲートを付ける）。
 * - `owner`: Page Auditor に渡す口（今の持ち主のタブを開く。閉じた後は投げる）。
 * - `readSessionKey`: 作業ごとの終わりに鍵の消失を見る（持ち主がない・読む間に閉じたときは `UNREAD`）。
 * - `close`: halt と段の終わりに閉じる（持ち主がなければ何もしない）。
 * 新しい秒の値を持たない。
 */
export class TabOwnerStage<C extends TokenRefreshGateSource, P> {
  readonly pacer: LaneNavigationPacer;
  readonly owner: Pick<StageTabOwner<C, P>, 'openTab'>;
  readonly #options: TabOwnerStageOptions<C, P>;
  readonly #gate: TokenRefreshGate;
  #current: StageTabOwner<C, P> | null = null;
  #opening: Promise<void> | null = null;
  /** 閉じた回数（開いている途中に閉じたら、開いた持ち主をすぐ閉じる）。 */
  #closings = 0;

  constructor(options: TabOwnerStageOptions<C, P>) {
    this.#options = options;
    this.#gate = new TokenRefreshGate(options.scriptLogin);
    this.pacer = withTokenRefreshGate(options.pacer, this.#gate);
    this.owner = Object.freeze({
      openTab: (viewport: Viewport, role: ResourceDeliveryRole, work: TabOwnerWork<C, P>): Promise<OwnedTab<P>> => {
        const current = this.#current;
        return current === null ? Promise.reject(new Error('The tab owner of the stage is closed')) : current.openTab(viewport, role, work);
      },
    });
  }

  ensureOpen(): Promise<void> {
    if (this.#current !== null) {
      return Promise.resolve();
    }
    this.#opening ??= this.#open().finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }

  async readSessionKey(): Promise<TabOwnerSessionKey> {
    const current = this.#current;
    if (current === null) {
      return 'UNREAD';
    }
    try {
      return await current.readSessionKey();
    } catch (error) {
      // ほかのレーンの halt で閉じた持ち主は読めない（切れの判定はそのレーンの作業が持つ）。
      if (this.#current !== current) {
        return 'UNREAD';
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.#closings += 1;
    const current = this.#current;
    this.#current = null;
    await current?.close();
  }

  async #open(): Promise<void> {
    const closings = this.#closings;
    const { factory, viewport, parallelism, open } = this.#options;
    const opened = await open({ factory, viewport, parallelism, onContextOpened: (context: C) => this.#gate.attach(context) });
    if (closings !== this.#closings) {
      await opened.close();
      return;
    }
    this.#current = opened;
  }
}
