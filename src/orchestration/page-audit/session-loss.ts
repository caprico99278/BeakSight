/**
 * Q37c（A-01）: 1 つのビューポートのセッションの切れ（T25c・DF-3・DEF-138）。読み込んだ page の一覧、最初に検知した段階と証拠の材料、決めた時機の確かめ、
 * 証拠の組み立てを 1 つに持つ。Passive の読み込みと幅の走査が同じ値を使う。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { IncompleteReason, ViewportProfile } from '../../core/contracts.js';
import type { NormalizedHttpUrlEvidence, SessionLossEvidence } from '../../core/evidence-types.js';
import {
  authSessionLostReason,
  sessionLossEvidenceOf,
  sessionLossStageDetailOf,
  sessionLostUrlAt,
  type SessionLossCheckPoint,
  type SessionLossNavigationObserver,
  type SessionLossNavigationRecord,
} from '../authenticated-run.js';
import type { SiteUnavailabilityStage } from '../site-availability.js';
import type { AuditView } from './audit-ports.js';

/** セッションの切れの確かめの規則（Run の間は変わらない。Page Auditor が 1 つ作る）。 */
export interface SessionLossRules {
  /** 認証つきの Run のセッションの切れの path の前方一致（T25c）。公開監査では `null`（確かめない）。 */
  readonly pathPrefix: string | null;
  /** fix round 4・5: 許可 Origin（押す期間に止めた許可 Origin への移動も見る）。 */
  readonly allowedOrigins: readonly string[];
  /** DEF-138: 承認したサービスの Origin（証拠の Origin の区別だけ）。 */
  readonly serviceOrigins: readonly string[];
}

/** DF-3: このビューポートで読み込んだ page（Passive と、幅の走査の各幅）。決めた時機に、セッションの切れを確かめ直すために、読み込んだ順に持つ。 */
export interface SessionLossLoad {
  readonly stage: Extract<SiteUnavailabilityStage, 'passive' | 'stress-layout'>;
  readonly view: AuditView;
  /** DEF-138: 経路の記録（認証つきの Run だけ）。ビューポートの Context を閉じる前に外す。 */
  readonly route: SessionLossNavigationObserver | null;
}

/** DEF-138: セッションの切れを判定した読み込みの、証拠の材料（値は持たない。page と Context は閉じた後に読む）。 */
interface SessionLossSource {
  readonly view: AuditView;
  readonly navigation: SessionLossNavigationRecord | null;
}

/**
 * 1 つのビューポートのセッションの切れ。最初に検知した 1 つだけを持ち、検知したら理由 `AUTH_SESSION_LOST` を `reasons` に加える。
 * DF-3: `stage` は場所の印の段階の部分（`sessionLossStageDetailOf`。読み込みの直後は `passive`・`stress-layout`、後の時機は `passive:settled` など）。
 */
export class ViewportSessionLoss {
  readonly #rules: SessionLossRules;
  readonly #reasons: IncompleteReason[];
  readonly #loads: SessionLossLoad[] = [];
  #stage: string | null = null;
  #source: SessionLossSource | null = null;

  constructor(rules: SessionLossRules, reasons: IncompleteReason[]) {
    this.#rules = rules;
    this.#reasons = reasons;
  }

  /** 検知した段階（検知しなければ `null`）。 */
  get stage(): string | null {
    return this.#stage;
  }

  /** このビューポートで読み込んだ page（読み込んだ順）。 */
  get loads(): readonly SessionLossLoad[] {
    return this.#loads;
  }

  /**
   * `view` の読み込みを一覧に加える（読み込みの前に呼ぶ）。DEF-138: 認証つきの Run では、main frame の文書の要求の経路を、セッションの切れの確かめまで記録する
   * （要求を足さない。証拠だけに使う）。
   */
  track(stage: SessionLossLoad['stage'], view: AuditView): SessionLossLoad {
    const load: SessionLossLoad = { stage, view, route: this.#rules.pathPrefix === null ? null : view.observeSessionLossNavigation() };
    this.#loads.push(load);
    return load;
  }

  /** DEF-138・DF-3: 経路の記録を外す（閉じる前。BeakSight がページを離れる移動を記録しない）。 */
  disposeRoutes(): void {
    for (const load of this.#loads) {
      load.route?.dispose();
    }
  }

  /**
   * 認証つきの Run で、決めた時機（`point`。`SESSION_LOSS_CHECK_POINTS`）に、読み込んだ page（`loads`。読み込んだ順。省略は全部）のどれかで、セッションが
   * 切れたかを確かめる（T25c。Task 25 の設計書 4.3。DF-3 で時機を増やした）。公開監査と、このビューポートで記録した後は、確かめずに `null`。
   * - main frame の最後の URL（`page.url()`）の path が、セッションの切れの path の前方一致に当たる。
   * - または、その Context の Guard が、監査の段の除外で止めた main frame の移動の先（Safety Ledger の `blockedAuditExclusions` の、
   *   `mainFrameNavigation` が真の記録の URL）の path が当たる（ログインの画面が読む範囲の外で、Guard がリダイレクトを止めた場合）。
   * 判定は、ワーカーの 1 画面の読み込みと同じ部品（`authenticated-run.ts` の `sessionLostUrlAt`。CCX-6）。
   * 当たれば、最初に当たった読み込みを記録し（証拠の経路はその時点の記録）、理由 `AUTH_SESSION_LOST` を加え、当たった読み込みの段階を返す。URL や値は記録しない。
   */
  detect(point: SessionLossCheckPoint, loads: readonly SessionLossLoad[] = this.#loads): SessionLossLoad['stage'] | null {
    const prefix = this.#rules.pathPrefix;
    if (prefix === null || this.#stage !== null) {
      return null;
    }
    for (const load of loads) {
      // fix round 4・5（通知の枠の設計書 3.2.3 の 1、3.2.4 の 2）: 許可 Origin を渡し、押す期間に止めた許可 Origin への移動も見る。
      if (sessionLostUrlAt(point, load.view, load.view.ledger(), prefix, this.#rules.allowedOrigins) !== null) {
        const stage = sessionLossStageDetailOf(load.stage, point);
        this.#stage = stage;
        this.#source = { view: load.view, navigation: load.route?.snapshot() ?? null };
        this.#reasons.push(authSessionLostReason(stage));
        return load.stage;
      }
    }
    return null;
  }

  /**
   * DEF-138: セッションの切れの証拠（設計書 2.1）を、判定と同じ owner の部品（`sessionLossEvidenceOf`）で組み立てる。検知しなかったビューポートは `null`。
   * Context を閉じた後に呼ぶ（Ledger と状態の名前は、閉じた後でも factory から読める）。サイトへの要求を出さない。
   */
  evidenceOf(url: NormalizedHttpUrlEvidence, profile: ViewportProfile): SessionLossEvidence | null {
    const prefix = this.#rules.pathPrefix;
    const stage = this.#stage;
    const source = this.#source;
    if (prefix === null || stage === null || source === null) {
      return null;
    }
    try {
      return sessionLossEvidenceOf({
        stage: `${profile}:${stage}`,
        requestedUrl: url,
        page: source.view,
        ledger: source.view.ledger(),
        sessionLostPathPrefix: prefix,
        navigation: source.navigation,
        stateNames: source.view.authenticatedStateNames(),
        allowedOrigins: this.#rules.allowedOrigins,
        serviceOrigins: this.#rules.serviceOrigins,
      });
    } catch {
      // 証拠を組み立てられなくても、セッションの切れで止めること（判定）は変えない。
      return null;
    }
  }
}
