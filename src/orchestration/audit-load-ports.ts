/**
 * RB-10: 本物の監査の読み込みの口（`AuditLoadPorts`。口の型と、それを使う段の流れは `src/orchestration/page-auditor.ts`）。Playwright の page を結ぶ
 * adapter。Q26b: 監査の部品（evidence・interaction・orchestration）を組み立てるので、orchestration に置く（Gate `directory-layers`）。Playwright の
 * import は Gate `playwright-import-allowlist` の一覧の 1 件（Page Auditor から持ち主を付け替えた）。
 */
import type { BrowserContext, Page } from 'playwright';
import { ContextConstructionError, type BrowserContextFactory } from '../browser/context-factory.js';
import { controlledScroll } from '../browser/controlled-scroll.js';
import { pageFailureReason } from '../browser/page-failure.js';
import { attachPageProgressSignals } from '../browser/page-progress-signals.js';
import { waitForPageSettled } from '../browser/page-settling.js';
import type { TabContextOwner } from '../browser/tab-context-owner.js';
import type { WorkContextFactory } from '../browser/work-context-factory.js';
import type { Viewport } from '../config/types.js';
import type { EvidenceCaptureScrollPosition, EvidenceId } from '../core/contracts.js';
import type { FocusCheckEvidence } from '../core/evidence-types.js';
import { isRecord } from '../core/guards.js';
import { ConsoleCollector } from '../evidence/console-collector.js';
import { checkSequentialTab, type SequentialTabOptions } from '../evidence/focus-check-collector.js';
import type { PassiveStressSessionFactory, StressLayoutOptions } from '../evidence/layout-collector.js';
import { readMediaQueryConditionTexts, readPageFrame, readStyleSources } from '../evidence/media-query-widths.js';
import { DataActivityCollector, NetworkCollector } from '../evidence/network-collector.js';
import { captureAsIs, checkScrollableRegions, revealAndCapture, type ScrollableRegionCheckOptions, type ScrollableRegionTarget } from '../evidence/reveal-and-capture.js';
import { checkDialogFocus, type DialogFocusCheckOptions } from '../interaction/dialog-focus-check.js';
import { INTERACTION_CANDIDATE_SELECTOR } from '../interaction/discover-candidates.js';
import {
  auditInteraction,
  InteractionOwnerCleanupError,
  readCoveredCandidates,
  readSameCoverCandidates,
  type OpenedPressFacts,
} from '../interaction/isolated-auditor.js';
import { readCandidatePlaces, readModalCandidateOrdinals } from '../interaction/notification-overlay.js';
import { observeSessionLossNavigation } from './authenticated-run.js';
import { watchAuditScope, type AuditScopeJudge } from '../safety/audit-scope-watch.js';
import type {
  AuditInteractionOutcome,
  AuditLoadPorts,
  AuditPassiveLoad,
  AuditPassiveOpening,
  AuditStressLayoutOptions,
  AuditStressSession,
  AuditStressSessions,
  AuditView,
  CaptureLocation,
  PageAuditCollectors,
} from './page-audit/audit-ports.js';
import { navigatePage } from './page-navigation.js';
import { closePassivePageAndContext } from './passive-session-close.js';
import {
  openPassiveSessionBeforeDeadline,
  releaseLatePassiveContextFailure,
  workAttributedContextFactoryOf,
  type ResolvedPassiveSessionDeadlines,
} from './passive-session-open.js';
import { createStressSessionFactory, type StressSessionOptions } from './stress-session.js';
import { auditDocumentLeftCause } from './stress-width-end.js';
import { tabAuditLoadPortsOf, type TabAuditViewBinding } from './tab-audit-load-ports.js';
import { waitWithPageShown, type PacingWaitOptions } from './visible-pacing-wait.js';
import {
  notificationPressNavigationsOf,
  notificationPressNavigationTargetsOf,
  pageEventPhaseOf,
  pageLoadFactsOf,
  scrollKeyPressGuardOf,
} from '../safety/passive-request-guard.js';
import type { SafetyLedger } from '../safety/safety-ledger.js';

/** PERF-AUTH T7: page の口に結ぶ Ledger・証拠の Ledger の一覧・許可の印（Context 版は page の Context、タブ版はタブ）。 */
interface PlaywrightViewBinding {
  readonly ledger: () => SafetyLedger;
  readonly documentLedgers: () => readonly SafetyLedger[];
  readonly navigationPermitSource: () => object;
}

/**
 * RB-10: 本物の監査の読み込みの口（Playwright の page を結ぶ）。PERF-03 の S6: Context の作成は、今の作業の帰属 `work` で行う（省略は今と同じ）。
 * PERF-AUTH T7: 段の持ち主 `tabOwner` を渡すと、タブ版の口（`tabAuditLoadPortsOf`。Context を作らずにタブで読む）。page の口の部品は両方で共通。
 */
export function playwrightAuditLoadPortsOf(
  factory: BrowserContextFactory,
  work: (() => WorkContextFactory) | undefined,
  collectors: PageAuditCollectors,
  tabOwner?: Pick<TabContextOwner<BrowserContext, Page>, 'openTab'>,
): AuditLoadPorts {
  // PERF-03 の S6: Context の作成だけを今の作業の帰属で行う（共通の部品 `workAttributedContextFactoryOf`）。
  const creating = workAttributedContextFactoryOf(factory, work);
  const pages = new WeakMap<AuditView, Page>();
  const viewOf = (page: Page, binding: PlaywrightViewBinding): AuditView => {
    const { documentLedgers } = binding;
    const bind = <R extends unknown[], O>(work: (target: Page, ...rest: R) => O) => (...rest: R): O => work(page, ...rest);
    const view: AuditView = Object.freeze({
      url: () => page.url(),
      isClosed: () => page.isClosed(),
      viewportWidth: () => page.viewportSize()?.width ?? null,
      failureReason: () => pageFailureReason(page),
      onCrash: (listener: () => void) => {
        page.on('crash', listener);
        return () => {
          page.off('crash', listener);
        };
      },
      captureLocation: () => captureLocationOf(page),
      attachProgressSignals: bind(attachPageProgressSignals),
      waitForSettled: bind(waitForPageSettled),
      controlledScroll: bind(controlledScroll),
      readMediaQueryConditionTexts: bind(readMediaQueryConditionTexts),
      readStyleSources: bind(readStyleSources),
      readPageFrame: bind(readPageFrame),
      attachDataActivity: bind(DataActivityCollector.attach),
      collectDomEvidence: bind(collectors.collectDomEvidence),
      collectLayoutEvidence: bind(collectors.collectLayoutEvidence),
      collectAccessibilityEvidence: bind(collectors.collectAccessibilityEvidence),
      collectPerformance: bind(collectors.performance.collect.bind(collectors.performance)),
      readLcpBeforeScroll: bind(collectors.performance.readLcpBeforeScroll.bind(collectors.performance)),
      captureScreenshots: bind(collectors.captureScreenshots),
      captureViewportScreenshot: bind(collectors.captureViewportScreenshot),
      collectFocusChecks: bind(collectors.collectFocusChecks),
      revealAndCapture: bind(revealAndCapture),
      captureAsIs: bind(captureAsIs<EvidenceId>),
      // REV-EV4 の C-1（a）: キーを押す期間の main frame の移動とポップアップは、この page の Guard が止める。
      checkScrollableRegions: (targets: readonly ScrollableRegionTarget[], options: ScrollableRegionCheckOptions) =>
        checkScrollableRegions(page, targets, { ...options, keyPressGuard: scrollKeyPressGuardOf(page) }),
      // AUD-3: 通常の Tab の確かめのキーの押下の期間も、同じ Guard の口で、ページが始めた画面の移動とポップアップを止める。
      checkSequentialTab: (evidence: FocusCheckEvidence, options: SequentialTabOptions) =>
        checkSequentialTab(page, evidence, { ...options, keyPressGuard: scrollKeyPressGuardOf(page) }),
      // FRET: 窓を開くボタンの確かめのキーの押下の期間も、同じ Guard の口で、ページが始めた画面の移動とポップアップを止める。押す期間（2026-11-25）は、
      // 同じ口の `pressPeriod` で、読み取りでない要求も止める。
      checkDialogFocus: (options: Omit<DialogFocusCheckOptions, 'keyPressGuard'>) =>
        checkDialogFocus(page, { ...options, keyPressGuard: scrollKeyPressGuardOf(page) }),
      discoverLinks: bind(collectors.discoverLinks),
      discoverInteractionCandidates: bind(collectors.discoverInteractionCandidates),
      dismissNotificationFrames: bind(collectors.dismissNotificationFrames),
      readModalCandidateOrdinals: (deadlineAtMs: number, changed?: readonly string[] | null) =>
        readModalCandidateOrdinals(page, INTERACTION_CANDIDATE_SELECTOR, deadlineAtMs, changed ?? null),
      readCoveredCandidates: bind(readCoveredCandidates),
      readSameCoverCandidates: bind(readSameCoverCandidates),
      readCandidatePlaces: bind(readCandidatePlaces),
      loadFacts: () => pageLoadFactsOf(page),
      pressNavigations: () => notificationPressNavigationsOf(page),
      pressNavigationTargets: () => notificationPressNavigationTargetsOf(page),
      documentLeftCause: (navigated: boolean) => auditDocumentLeftCause(page, documentLedgers().map((ledger) => ledger.snapshot()), navigated),
      watchAuditScope: (isOutside: AuditScopeJudge | undefined, requestedUrl: string) => watchAuditScope(page, isOutside, requestedUrl),
      ledger: binding.ledger,
      // 状態の名前を持たない factory（テストの差し替えなど）は、名前の違いを読めない（`null`）。
      authenticatedStateNames: () => (typeof factory.authenticatedStateNamesOf === 'function' ? factory.authenticatedStateNamesOf(page.context()) : null),
      observeSessionLossNavigation: () => observeSessionLossNavigation(page),
      waitWithPageShown: (options: Omit<PacingWaitOptions, 'page'>) => waitWithPageShown({ ...options, page }),
      navigationPermitSource: binding.navigationPermitSource,
    });
    pages.set(view, page);
    return view;
  };
  // Context 版の page の口（Ledger と許可の印は page の Context）。
  const contextViewOf = (page: Page, documentLedgers: () => readonly SafetyLedger[]): AuditView => viewOf(page, {
    ledger: () => factory.getSafetyLedger(page.context()),
    documentLedgers,
    navigationPermitSource: () => page.context(),
  });
  // Passive の読み込み（性能の init script は `performanceTarget` に付ける。Context 版は Context、タブ版はタブ）。
  const passiveLoadOf = (page: Page, view: AuditView, performanceTarget: BrowserContext | Page): AuditPassiveLoad => Object.freeze({
    view,
    installPerformance: () => collectors.performance.installBeforeNavigation(performanceTarget),
    navigate: (url: string, options: Parameters<typeof navigatePage>[2]) => navigatePage(page, url, options),
    attachNetwork: (approvedServiceOrigins: readonly string[]) => NetworkCollector.attach(page, { phaseOf: () => pageEventPhaseOf(page), approvedServiceOrigins }),
    attachConsole: () => ConsoleCollector.attach(page),
  });
  const pageOf = (view: AuditView): Page => {
    const page = pages.get(view);
    if (page === undefined) {
      throw new TypeError('the page view was not opened by the Playwright audit load ports');
    }
    return page;
  };
  // 幅の走査の collector の入力（口の session を page に、口の page の受け口を page の受け口に結ぶ。2 つの幅の走査の共通）。
  const stressCollectorInputOf = (
    createSession: AuditStressSessions['createSession'],
    options: AuditStressLayoutOptions,
  ): { readonly pageFactory: PassiveStressSessionFactory; readonly options: StressLayoutOptions } => {
    const views = new Map<Page, AuditView>();
    const viewOfPage = (page: Page): AuditView => {
      const view = views.get(page);
      if (view === undefined) {
        throw new TypeError('the stress page was not opened by the audit load ports');
      }
      return view;
    };
    const { afterLayout } = options;
    return {
      pageFactory: async (viewport) => {
        const session = await createSession(viewport);
        const page = pageOf(session.view);
        views.set(page, session.view);
        return { page, close: () => session.close() };
      },
      options: {
        deadlineAtMs: options.deadlineAtMs,
        beforeNavigation: options.beforeNavigation,
        afterNavigation: options.afterNavigation,
        settleBeforeLayout: (page, deadlineAtMs) => options.settleBeforeLayout(viewOfPage(page), deadlineAtMs),
        afterLayout: afterLayout === undefined ? undefined : (page, width, layout) => afterLayout(viewOfPage(page), width, layout),
      },
    };
  };
  const collectStressLayoutOf: AuditLoadPorts['collectStressLayout'] = (createSession, url, widths, options) => {
    const bound = stressCollectorInputOf(createSession, options);
    return collectors.collectStressLayout(bound.pageFactory, url, widths, bound.options);
  };
  const collectResizedStressLayoutOf: AuditLoadPorts['collectResizedStressLayout'] = (createSession, url, widths, options) => {
    const bound = stressCollectorInputOf(createSession, options);
    return collectors.collectResizedStressLayout(bound.pageFactory, url, widths, { ...bound.options, aroundWidth: options.aroundWidth });
  };
  if (tabOwner !== undefined) {
    // PERF-AUTH T7: タブの page の口（Ledger はタブの Ledger、許可の印はタブ、性能の init script はタブに付ける）。作業の帰属がなければ factory のまま。
    const tabViewOf = (page: Page, tab: TabAuditViewBinding): AuditView => viewOf(page, {
      ledger: () => tab.ledger,
      documentLedgers: tab.documentLedgers,
      navigationPermitSource: () => tab.navigationPermitSource,
    });
    return tabAuditLoadPortsOf<BrowserContext, Page>({
      owner: tabOwner,
      work: () => work?.() ?? factory,
      kit: Object.freeze({
        passiveLoadOf: (page: Page, tab: TabAuditViewBinding) => passiveLoadOf(page, tabViewOf(page, tab), page),
        viewOf: tabViewOf,
        collectStressLayout: collectStressLayoutOf,
        collectResizedStressLayout: collectResizedStressLayoutOf,
      }),
    });
  }
  return Object.freeze<AuditLoadPorts>({
    openPassive: async (viewport: Viewport, deadlineAtMs: number, deadlines: ResolvedPassiveSessionDeadlines): Promise<AuditPassiveOpening> => {
      // T44b（設計者の判断の (1)）: ページの監査の読み込み（Desktop と Mobile）の印。閉じる前にページを離れて待つのは、この読み込みだけ。
      const opened = await openPassiveSessionBeforeDeadline(creating, viewport, deadlineAtMs, { ...deadlines, pageAuditLoad: true });
      const closeOf = (context: BrowserContext | undefined) => (onReleased?: () => void) => closePassivePageAndContext(factory, context, deadlines, onReleased);
      switch (opened.status) {
        case 'OPENED': {
          const { page, context, ledger } = opened;
          return {
            status: 'OPENED',
            ledger,
            close: closeOf(context),
            load: passiveLoadOf(page, contextViewOf(page, () => [ledger]), context),
          };
        }
        case 'FAILED':
          return { status: 'FAILED', ledger: opened.ledger, error: opened.error, close: closeOf(opened.context) };
        case 'DEADLINE_EXCEEDED':
          return { status: 'DEADLINE_EXCEEDED', ledger: opened.ledger, closeFailures: opened.closeFailures };
      }
    },
    stressSessions: (options: StressSessionOptions): AuditStressSessions => {
      const sessions = createStressSessionFactory(creating, options);
      return Object.freeze({
        ledgers: () => sessions.ledgers(),
        createSession: async (viewport: Viewport): Promise<AuditStressSession> => {
          const session = await sessions.createSession(viewport);
          return Object.freeze({ view: contextViewOf(session.page, () => sessions.ledgers()), close: (onReleased?: () => void) => session.close(onReleased) });
        },
      });
    },
    collectStressLayout: collectStressLayoutOf,
    collectResizedStressLayout: collectResizedStressLayoutOf,
    auditInteraction: async (input, deadlines, cleanupDeadlineAtMs): Promise<AuditInteractionOutcome> => {
      const { afterVerified, verifyTrail, ...rest } = input;
      const openedView = (page: Page): AuditView => contextViewOf(page, () => []);
      try {
        return {
          kind: 'AUDITED',
          result: await auditInteraction({
            ...rest,
            sessionFactory: (viewport) => creating.createInteractionSession(viewport),
            // 作成の期限を過ぎた後に届いた `ContextConstructionError` の Context は、Passive と同じ部品で閉じる（設計書 4.2）。
            releaseLateSessionFailure: (error) => releaseLatePassiveContextFailure(factory, error, deadlines),
            ...(afterVerified === undefined ? {} : { afterVerified: (page: Page, facts: OpenedPressFacts) => afterVerified(openedView(page), facts) }),
            ...(verifyTrail === undefined ? {} : { verifyTrail: (page: Page) => verifyTrail(openedView(page)) }),
          }),
        };
      } catch (error) {
        if (error instanceof InteractionOwnerCleanupError) {
          await error.abandoned.retryClose(cleanupDeadlineAtMs());
          return { kind: 'CLEANUP_FAILED', safety: error.safety, abandoned: error.abandoned };
        }
        if (error instanceof ContextConstructionError) {
          // Guard が Context を閉じた場合も、エラーが持つ Ledger を含める（R14r の Important-1）。閉じていなければ閉じる。
          const closeFailures = await closePassivePageAndContext(factory, error.context, deadlines);
          return { kind: 'CONSTRUCTION_FAILED', error, closeFailures, safety: error.ledger.snapshot() };
        }
        throw error;
      }
    },
  });
}

/**
 * AUD-2a: 段を終えたときの URL と位置を読む（読むだけ。ページの通信は出さない）。読めなければ、その値を `null` にする（例外を投げない）。
 */
async function captureLocationOf(page: Page): Promise<CaptureLocation> {
  let url: string | null;
  try {
    url = page.url();
  } catch {
    url = null;
  }
  let scrollPosition: EvidenceCaptureScrollPosition | null;
  try {
    const read: unknown = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    scrollPosition = isRecord(read) && typeof read.x === 'number' && typeof read.y === 'number' ? Object.freeze({ x: read.x, y: read.y }) : null;
  } catch {
    scrollPosition = null;
  }
  return Object.freeze({ url, scrollPosition });
}
