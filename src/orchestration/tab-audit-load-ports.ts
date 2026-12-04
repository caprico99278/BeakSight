import { ContextConstructionError } from '../browser/context-factory.js';
import type { ResourceDeliveryRole } from '../safety/resource-delivery.js';
import type { OwnedTab, TabOwnerWork } from '../browser/tab-context-owner.js';
import type { Viewport } from '../config/types.js';
import { awaitBeforeDeadline } from '../core/deadline.js';
import type { SafetyLedger } from '../safety/safety-ledger.js';
import type { AuditLoadPorts, AuditPassiveLoad, AuditPassiveOpening, AuditStressSession, AuditStressSessions, AuditView } from './page-audit/audit-ports.js';
import { PassiveContextCloseDeadlineError, type PassiveSessionCloseFailure } from './passive-session-close.js';
import {
  PassiveSessionOpenDeadlineError,
  passiveSessionOpenDeadlineAtMs,
  resolvePassiveSessionDeadlines,
  type ResolvedPassiveSessionDeadlines,
} from './passive-session-open.js';
import type { StressSessionOptions } from './stress-session.js';
import { SYSTEM_CLOCK } from '../core/clock.js';

/** PERF-AUTH T7: タブの page の口に結ぶもの（タブの Ledger・証拠の Ledger の一覧・許可の結びと決着の印）。印はタブの page（Context ではない）。 */
export interface TabAuditViewBinding {
  readonly ledger: SafetyLedger;
  readonly documentLedgers: () => readonly SafetyLedger[];
  readonly navigationPermitSource: object;
}

/**
 * PERF-AUTH T7: タブの page に結ぶ口（本物は `src/browser/playwright/audit-load-ports.ts` の Playwright の口と同じ部品。テストは偽）。口は判定しない。
 * - `passiveLoadOf`: D・M の読み込み（性能の init script はタブに付ける）。
 * - `viewOf`: 幅の走査のタブの page の口。
 * - 幅の走査の collector（SWR の大きさの変更と一番狭い幅の読み直しは今どおり）。
 */
export interface TabAuditPageKit<P> {
  readonly passiveLoadOf: (page: P, tab: TabAuditViewBinding) => AuditPassiveLoad;
  readonly viewOf: (page: P, tab: TabAuditViewBinding) => AuditView;
  readonly collectStressLayout: AuditLoadPorts['collectStressLayout'];
  readonly collectResizedStressLayout: AuditLoadPorts['collectResizedStressLayout'];
}

/** `tabAuditLoadPortsOf` の入力。`owner` は段の持ち主（`TabContextOwner`）、`work` は今の作業の帰属（呼ぶたびに読む）。 */
export interface TabAuditLoadInput<C, P> {
  readonly owner: { openTab(viewport: Viewport, role: ResourceDeliveryRole, work: TabOwnerWork<C, P>): Promise<OwnedTab<P>> };
  readonly work: () => TabOwnerWork<C, P>;
  readonly kit: TabAuditPageKit<P>;
}

type TabOpening<P> =
  | { readonly status: 'OPENED'; readonly tab: OwnedTab<P> }
  | { readonly status: 'FAILED'; readonly error: unknown; readonly ledger: SafetyLedger | null }
  | { readonly status: 'DEADLINE_EXCEEDED' };

const NO_CLOSE_FAILURES: readonly PassiveSessionCloseFailure[] = Object.freeze([]);

/** 期限（今の作成の期限）までにタブを作る。遅れて届いたタブは、持ち主の閉じ方で閉じる（待たない）。 */
async function openTabBeforeDeadline<C, P>(
  input: TabAuditLoadInput<C, P>,
  viewport: Viewport,
  role: ResourceDeliveryRole,
  deadlineAtMs: number,
): Promise<TabOpening<P>> {
  if (SYSTEM_CLOCK.now() >= deadlineAtMs) {
    return { status: 'DEADLINE_EXCEEDED' };
  }
  const opening = (async (): Promise<OwnedTab<P>> => input.owner.openTab(viewport, role, input.work()))();
  const outcome = await awaitBeforeDeadline(opening, deadlineAtMs);
  switch (outcome.status) {
    case 'FULFILLED':
      return { status: 'OPENED', tab: outcome.value };
    case 'REJECTED':
      return { status: 'FAILED', error: outcome.reason, ledger: outcome.reason instanceof ContextConstructionError ? outcome.reason.ledger : null };
    case 'DEADLINE_EXCEEDED':
      opening.then((tab) => tab.close()).catch(() => undefined);
      return { status: 'DEADLINE_EXCEEDED' };
  }
}

/** タブを閉じる（離れられないタブの隔離は持ち主が扱う。失敗ではない）。待つ上限は今の Context を閉じる上限。 */
async function closeTabBeforeDeadline<P>(tab: OwnedTab<P>, deadlines: ResolvedPassiveSessionDeadlines): Promise<readonly PassiveSessionCloseFailure[]> {
  const outcome = await awaitBeforeDeadline(tab.close(), SYSTEM_CLOCK.now() + deadlines.contextCloseTimeoutMs);
  switch (outcome.status) {
    case 'FULFILLED':
      return NO_CLOSE_FAILURES;
    case 'REJECTED':
      return Object.freeze([{ step: 'context' as const, error: outcome.reason }]);
    case 'DEADLINE_EXCEEDED':
      return Object.freeze([{ step: 'context' as const, error: new PassiveContextCloseDeadlineError() }]);
  }
}

const bindingOf = <P>(tab: OwnedTab<P>, documentLedgers: () => readonly SafetyLedger[]): TabAuditViewBinding => Object.freeze({
  ledger: tab.ledger,
  documentLedgers,
  navigationPermitSource: tab.page as object,
});

/**
 * PERF-AUTH T7（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章・6 章）: タブ版の監査の読み込みの口（`AuditLoadPorts` の 2 つ目の実装）。
 * Context を作らず、段の持ち主（`TabContextOwner`）の 1 つの認証の Context に、読み込みごとに新しいタブを作って閉じる（D → 閉じる → 幅の走査のタブ → 閉じる
 * → M のタブ。順は Page Auditor のまま）。D・M の役割は `PRIMARY`、幅の走査は呼ぶ側の役割（`REVISIT`）。タブの viewport はタブの大きさ（factory が付ける）。
 * 許可の明示の結びの印はタブの page。作成と閉じるの待ちは今の期限（新しい秒の値はない）。Interaction は拒む（DEF-191: 持ち主の Context の間は作らない）。
 */
export function tabAuditLoadPortsOf<C, P>(input: TabAuditLoadInput<C, P>): AuditLoadPorts {
  const { kit } = input;
  return Object.freeze<AuditLoadPorts>({
    openPassive: async (viewport, deadlineAtMs, deadlines): Promise<AuditPassiveOpening> => {
      const opened = await openTabBeforeDeadline(input, viewport, 'PRIMARY', deadlineAtMs);
      switch (opened.status) {
        case 'OPENED': {
          const { tab } = opened;
          return {
            status: 'OPENED',
            ledger: tab.ledger,
            load: kit.passiveLoadOf(tab.page, bindingOf(tab, () => [tab.ledger])),
            close: () => closeTabBeforeDeadline(tab, deadlines),
          };
        }
        case 'FAILED':
          // 作りかけのタブは、持ち主の Context と一緒に閉じる（page を 1 つずつ閉じない。DEF-038）。
          return { status: 'FAILED', ledger: opened.ledger, error: opened.error, close: async () => NO_CLOSE_FAILURES };
        case 'DEADLINE_EXCEEDED':
          return { status: 'DEADLINE_EXCEEDED', ledger: null, closeFailures: NO_CLOSE_FAILURES };
      }
    },
    stressSessions: (options: StressSessionOptions): AuditStressSessions => {
      const deadlines = resolvePassiveSessionDeadlines(options.deadlines);
      const ledgers: SafetyLedger[] = [];
      const documentLedgers = (): readonly SafetyLedger[] => Object.freeze([...ledgers]);
      return Object.freeze({
        ledgers: documentLedgers,
        createSession: async (viewport: Viewport): Promise<AuditStressSession> => {
          const opened = await openTabBeforeDeadline(
            input,
            viewport,
            options.role ?? 'PRIMARY',
            passiveSessionOpenDeadlineAtMs({ timeoutMs: deadlines.sessionOpenTimeoutMs, notAfterMs: options.notAfterMs }),
          );
          switch (opened.status) {
            case 'FAILED':
              if (opened.ledger !== null) ledgers.push(opened.ledger);
              throw opened.error;
            case 'DEADLINE_EXCEEDED':
              throw new PassiveSessionOpenDeadlineError('page');
            case 'OPENED':
              break;
          }
          const { tab } = opened;
          ledgers.push(tab.ledger);
          let closeStarted = false;
          return Object.freeze({
            view: kit.viewOf(tab.page, bindingOf(tab, documentLedgers)),
            close: async (): Promise<void> => {
              if (closeStarted) {
                throw new Error('Stress sweep session was already closed');
              }
              closeStarted = true;
              const [failure] = await closeTabBeforeDeadline(tab, deadlines);
              if (failure !== undefined) {
                throw failure.error;
              }
            },
          });
        },
      });
    },
    collectStressLayout: kit.collectStressLayout,
    collectResizedStressLayout: kit.collectResizedStressLayout,
    auditInteraction: async () => {
      throw new Error('The tab owner Context runs no interaction (DEF-191)');
    },
  });
}
