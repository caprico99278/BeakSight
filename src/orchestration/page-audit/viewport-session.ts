/**
 * Q37e（A-01）: 1 つのビューポートで開いた Passive の資源（page・Context を閉じる口・crash の受け手・collector・点検の範囲の見張り）と、その閉じ方。
 * 閉じる順（設計書 4.5.2 の 6・DEF-138・DEF-236・REV-SD の I-1）は `close` の 1 か所に固定する。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { CollectorHandle } from '../../evidence/collector-handle.js';
import type { NetworkCollectorHandle } from '../../evidence/network-collector.js';
import type { EvidencePayloadByType, IncompleteReason } from '../../core/contracts.js';
import type { AuditScopeWatch } from '../../safety/audit-scope-watch.js';
import type { PassiveSessionCloseFailure } from '../passive-session-close.js';
import type { AuditPassiveClose, AuditPassiveLoad, AuditPassiveOpening, AuditView } from './audit-ports.js';
import { closeFailureReasons, SESSION_FAILURE_LABELS, sessionFailureReason, sessionOpenDeadlineReason } from './session-failure-reasons.js';

/** 閉じる途中で、資源の外の持ち主に任せる手順（順は `ViewportSession.close` が決める）。 */
export interface ViewportSessionCloseSteps {
  /** DEF-138・DF-3: セッションの切れの経路の記録を外す（BeakSight がページを離れる移動を記録しない）。 */
  readonly disposeRoutes: () => void;
  /** DEF-236: 開いた page があるときだけ呼ぶ。待つかどうかは持ち主が決める（collector を外した後、閉じる前）。 */
  readonly waitWithPageShown: (view: AuditView) => Promise<void>;
  /** P02: Context を閉じ終える前に、同じ画面の次のセッションを始めてよくなったときに呼ばれうる（閉じる口の `onReleased`）。 */
  readonly released?: (() => void) | undefined;
}

/** RB-10: 開いた Passive の page と、Context を閉じる口と、取り付けた見張り・collector。開いた順に足し、`close` で決まった順に外す。 */
export class ViewportSession {
  #view: AuditView | undefined;
  #closePassive: AuditPassiveClose | null = null;
  #stopCrashWatch: (() => void) | null = null;
  #network: NetworkCollectorHandle | undefined;
  #console: CollectorHandle<EvidencePayloadByType['console']> | undefined;
  /** REV-SD の I-1: Passive の page の main frame の見張り（読み込みの前に付け、閉じる前に外す）。 */
  #scopeWatch: AuditScopeWatch | null = null;

  /** 開いた page（開けなかったビューポートでは `undefined`）。閉じた後も、Guard の事実を読むために返す。 */
  get view(): AuditView | undefined {
    return this.#view;
  }

  /** 開いた Context（page と閉じる口）を持つ。 */
  opened(view: AuditView, close: AuditPassiveClose): void {
    this.#view = view;
    this.#closePassive = close;
  }

  /** 開けなかった Context の閉じる口だけを持つ（Guard がまだ閉じていなければ、`close` で閉じる）。 */
  openFailed(close: AuditPassiveClose): void {
    this.#closePassive = close;
  }

  /**
   * Q37f: 1. Passive Context と page を開いた結果（`openPassive`）を持ち、読み込む page を返す。開けなければ、ビューポートの失敗の理由を返す。
   * - `FAILED`: 今の失敗の扱い。Context は、Guard がまだ閉じていなければ、`close` で閉じる。
   * - `DEADLINE_EXCEEDED`: 作成の期限切れは、ビューポートの失敗とする。Context は部品が閉じた（遅れて届く Context も、部品が閉じる）ので、`close` で閉じ直さない。
   *   部品が閉じる処理の失敗（期限切れを含む）は、閉じる処理の失敗として記録する。
   */
  adopt(opening: AuditPassiveOpening): { readonly load: AuditPassiveLoad } | { readonly load: null; readonly reasons: readonly IncompleteReason[] } {
    switch (opening.status) {
      case 'OPENED':
        this.opened(opening.load.view, opening.close);
        return { load: opening.load };
      case 'FAILED':
        this.openFailed(opening.close);
        return { load: null, reasons: [sessionFailureReason(SESSION_FAILURE_LABELS.open, opening.error)] };
      case 'DEADLINE_EXCEEDED':
        return { load: null, reasons: [sessionOpenDeadlineReason(), ...closeFailureReasons(opening.closeFailures)] };
    }
  }

  watchScope(scope: AuditScopeWatch): void {
    this.#scopeWatch = scope;
  }

  watchCrash(stop: () => void): void {
    this.#stopCrashWatch = stop;
  }

  attachNetwork(handle: NetworkCollectorHandle): void {
    this.#network = handle;
  }

  attachConsole(handle: CollectorHandle<EvidencePayloadByType['console']>): void {
    this.#console = handle;
  }

  /** REV-SD の I-1: 読み込んだ画面が点検の範囲の外へ移った URL（見張りがない・移っていなければ `null`）。 */
  outsideUrl(): string | null {
    return this.#scopeWatch?.outsideUrl() ?? null;
  }

  /**
   * 6. page と Context を閉じる。順は、collector を外す → crash の見張りを外す → 経路の記録を外す → 見せたままの待ち → 点検の範囲の見張りを外す
   * （外す前に今の URL を見直す。閉じる前に BeakSight が離れる移動は見ない）→ Context を閉じる。閉じる処理の失敗を返す。
   */
  async close(steps: ViewportSessionCloseSteps): Promise<readonly PassiveSessionCloseFailure[]> {
    this.#network?.detach();
    this.#console?.detach();
    this.#stopCrashWatch?.();
    steps.disposeRoutes();
    const shownView = this.#view;
    if (shownView !== undefined) {
      await steps.waitWithPageShown(shownView);
    }
    this.#scopeWatch?.outsideUrl();
    this.#scopeWatch?.dispose();
    return this.#closePassive === null ? [] : this.#closePassive(steps.released);
  }
}
