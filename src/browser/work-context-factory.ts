import type { Viewport } from '../config/types.js';
import { saturatingIncrement } from '../core/saturating-count.js';
import { AuditStageMonitor, type AuditStageMonitorSnapshot } from '../safety/passive-request-guard.js';
import type { SafetyLedger } from '../safety/safety-ledger.js';
import { UNMARKED_AUTH_SERIES, type BrowserContextFactory, type ContextWorkAttribution, type InteractionGuardedSession, type PassiveContextOptions } from './context-factory.js';
import type { ResourceDeliveryRole } from '../safety/resource-delivery.js';

/** 包んだ factory が作る Context（Playwright を import しない。RB-1 の Architecture Gate）。 */
type FactoryContext = Awaited<ReturnType<BrowserContextFactory['createPassiveContext']>>;
/** PERF-AUTH T5: 持ち主の Context（`BrowserContextFactory.createTabOwnerContext`）と、自分のタブ（page と Ledger）。 */
type OwnTabContext = Parameters<BrowserContextFactory['openOwnTab']>[0];
type OwnTab = Awaited<ReturnType<BrowserContextFactory['openOwnTab']>>;
/** PERF-06: 最初から凍結した Context と page（`BrowserContextFactory.openFrozenObservationContext`）。 */
type FrozenObservation = Awaited<ReturnType<BrowserContextFactory['openFrozenObservationContext']>>;

/**
 * PERF-03 S5（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: 1 つのページの作業の、factory の薄い包み。
 * 包みの中で作った Context の Ledger・承認したサービスの Origin からの 401 の数・main frame の文書の送信（pacer のレーン `lane`）を、この作業に帰属させる。
 * Context の作成・Guard・Run 全体の Ledger の配列・401 の全体の数・違反の監視は、包んだ factory のまま（足すだけ）。page を作る・閉じるなどの
 * ほかの口は、包んだ factory をそのまま使う。
 * PERF-06 L1（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 1 章）: 認証の系列 `authSeries`（省略は系列 0 で今と同じ）を帰属に載せ、包みの中の
 * Context の鍵の消失の数もこの作業に帰属させる。
 * PERF-06 L2（同 4 章の L2）: 包みの中の Context の Guard が数えた監査の段の数も、この作業の記録（`auditStageSnapshot`）に足す（Run の記録は今のまま）。
 */
export class WorkContextFactory {
  readonly #factory: BrowserContextFactory;
  readonly #ledgers: SafetyLedger[] = [];
  #serviceUnauthorizedResponses = 0;
  #sessionKeysLost = 0;
  readonly #auditStageMonitor = new AuditStageMonitor();
  readonly #attribution: ContextWorkAttribution;
  /** この作業のレーン（スケジューラの実行の枠の番号。0 以上の安全な整数）。 */
  readonly lane: number;
  /** PERF-06 L1: この作業の認証の系列（0 以上の安全な整数。0 は印のない Context と同じ）。 */
  readonly authSeries: number;

  /** `lane`・`authSeries` が 0 以上の安全な整数でなければ `RangeError`。 */
  constructor(factory: BrowserContextFactory, lane: number, authSeries: number = UNMARKED_AUTH_SERIES) {
    if (!Number.isSafeInteger(lane) || lane < 0) {
      throw new RangeError('WorkContextFactory lane must be a non-negative safe integer');
    }
    if (!Number.isSafeInteger(authSeries) || authSeries < 0) {
      throw new RangeError('WorkContextFactory auth series must be a non-negative safe integer');
    }
    this.#factory = factory;
    this.lane = lane;
    this.authSeries = authSeries;
    this.#attribution = Object.freeze({
      lane,
      authSeries,
      onLedgerIssued: (ledger: SafetyLedger): void => {
        this.#ledgers.push(ledger);
      },
      onServiceUnauthorizedResponse: (): void => {
        this.#serviceUnauthorizedResponses = saturatingIncrement(this.#serviceUnauthorizedResponses);
      },
      onSessionKeyLost: (): void => {
        this.#sessionKeysLost = saturatingIncrement(this.#sessionKeysLost);
      },
      auditStageMonitor: this.#auditStageMonitor,
    });
  }

  /** `BrowserContextFactory.createPassiveContext` を、この作業の帰属で呼ぶ。 */
  createPassiveContext(viewport: Viewport, role?: ResourceDeliveryRole, options?: PassiveContextOptions): Promise<FactoryContext> {
    return this.#factory.attributeToWork(this.#attribution, () => this.#factory.createPassiveContext(viewport, role, options));
  }

  /** `BrowserContextFactory.createInteractionSession` を、この作業の帰属で呼ぶ。 */
  createInteractionSession(viewport: Viewport): Promise<InteractionGuardedSession> {
    return this.#factory.attributeToWork(this.#attribution, () => this.#factory.createInteractionSession(viewport));
  }

  /**
   * PERF-06（設計書 `2026-11-26-beaksight-perf-06-discovery-parallel-design.md` の設計変更履歴の D4〜D6 の (4)）: `BrowserContextFactory.openFrozenObservationContext`
   * （最初から凍結した Context）を、この作業の帰属で呼ぶ（Ledger・401・main frame の文書の送信のレーン・認証の系列が、この作業のもの）。
   */
  openFrozenObservationContext(viewport: Viewport): Promise<FrozenObservation> {
    return this.#factory.attributeToWork(this.#attribution, () => this.#factory.openFrozenObservationContext(viewport));
  }

  /**
   * PERF-AUTH T5: `BrowserContextFactory.openOwnTab`（持ち主の Context に自分のタブを 1 つ作る）を、この作業の帰属で呼ぶ（タブの Ledger・そのタブの 401・
   * main frame の文書の送信のレーンが、この作業のもの）。呼ぶのは `TabContextOwner` だけ。
   */
  openOwnTab(context: OwnTabContext, viewport: Viewport, role: ResourceDeliveryRole): Promise<OwnTab> {
    return this.#factory.attributeToWork(this.#attribution, () => this.#factory.openOwnTab(context, viewport, role));
  }

  /** この作業で発行した Ledger（発行の順。Context の作成に失敗したものも含む）の写し。 */
  safetyLedgers(): readonly SafetyLedger[] {
    return Object.freeze([...this.#ledgers]);
  }

  /** この作業の Context が受けた、承認したサービスの Origin からの 401 の数。 */
  serviceUnauthorizedResponseCount(): number {
    return this.#serviceUnauthorizedResponses;
  }

  /** PERF-06 L1: この作業の Context の状態を読み直したときに、ログインの状態の鍵がなくなっていた数。 */
  sessionKeyLostCount(): number {
    return this.#sessionKeysLost;
  }

  /** PERF-06 L2: この作業の Context の Guard が数えた監査の段の数（Run の監査の段の記録がない factory では、いつも 0）。 */
  auditStageSnapshot(): AuditStageMonitorSnapshot {
    return this.#auditStageMonitor.snapshot();
  }
}
