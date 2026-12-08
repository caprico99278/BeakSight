/**
 * RB-10: 偽の監査の読み込みの口（`AuditLoadPorts`）。ブラウザを使わずに Page Auditor の段の順を確かめる。
 * - 口は判定しない。偽は、決めた答え（集めた記録の形だけの見本）を返し、頼まれた操作を `events` に順に残す（間隔の待ち・開く・閉じる・幅・候補）。
 * - 場面ごとの違い（読み込みの結果・collector の失敗・crash・違反・幅の失敗・候補の結果）は `FakeAuditScript` で差し込む。
 * - 見本の記録の中身は Rule が読まない形の最小（テストは `createRuleEngine` を差し替える）。本物との一致は、ずれの確かめと結合の代表で照らす。
 */
import type { AuditConfig, Viewport } from '../../src/config/types.js';
import type { PageId, ViewportProfile } from '../../src/core/contracts.js';
import type { MainFrameLoadObservation } from '../../src/browser/main-frame-load.js';
import type { PageSettlingResult } from '../../src/browser/page-settling.js';
import type { NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import type { DataRequestActivity, NetworkCollectorHandle } from '../../src/evidence/network-collector.js';
import type { CollectorHandle } from '../../src/evidence/collector-handle.js';
import type { InteractionAuditResult } from '../../src/interaction/isolated-auditor.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import type { PageAuditorDependencies, PageRuleEvaluator } from '../../src/orchestration/page-auditor.js';
import type {
  AuditInteractionInput,
  AuditInteractionOutcome,
  AuditLoadPorts,
  AuditPassiveLoad,
  AuditPassiveOpening,
  AuditResizedStressLayoutOptions,
  AuditStressLayoutOptions,
  AuditStressSession,
  AuditView,
} from '../../src/orchestration/page-audit/audit-ports.js';
import type { PageNavigationResult } from '../../src/orchestration/page-navigation.js';
import type { TabAuditPageKit, TabAuditViewBinding } from '../../src/orchestration/tab-audit-load-ports.js';
import type { ResourceDeliveryRole } from '../../src/safety/resource-delivery.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import type { LayoutEvidence, StressLayoutEvidence } from '../../src/core/evidence-types.js';
import { createTestConfig, type TestConfigOverrides } from './test-config.js';
import { clockOf } from './fake-clock.js';

/** 偽の page の名前（Passive は `desktop`・`mobile`、幅の走査は `stress-<幅>`、開いた状態は `opened`）。 */
export type FakeViewName = ViewportProfile | `stress-${number}` | 'opened';

/** PERF-AUTH T7: 偽のタブ（タブ版の読み込みの口の page。名前は役割と幅から決める）。 */
export interface FakeTabPage {
  readonly name: FakeViewName;
  readonly width: number;
}

/** PERF-AUTH T7: 偽のタブを作る（`PRIMARY` は Passive の `desktop`・`mobile`、ほかは幅の走査の `stress-<幅>`）。 */
export const fakeTabPageOf = (viewport: Viewport, role: ResourceDeliveryRole): FakeTabPage => Object.freeze({
  name: role === 'PRIMARY' ? (viewport.width >= 1024 ? 'desktop' : 'mobile') : `stress-${viewport.width}` as const,
  width: viewport.width,
});

/** 場面ごとの差し込み。省略した所は、どれも成功の答え。 */
export interface FakeAuditScript {
  /** Passive を開く結果（省略は開ける）。 */
  readonly open?: (profile: ViewportProfile) => 'OPENED' | 'FAILED' | 'DEADLINE_EXCEEDED' | 'PAGE_DEADLINE_EXCEEDED';
  /** `open` が `FAILED` のときの失敗と Ledger（Context の構築の失敗など。省略は Ledger なしの失敗）。 */
  readonly openFailure?: (profile: ViewportProfile) => { readonly error: unknown; readonly ledger: SafetyLedger | null };
  /** 幅の走査の collector が投げる失敗（省略は投げない）。 */
  readonly stressLayoutError?: () => unknown;
  /** Passive の読み込みの観測（省略は 200 の OK）。 */
  readonly load?: (profile: ViewportProfile) => MainFrameLoadObservation;
  /** DEF-324: Passive の読み込みで移った先の URL（302 の先など。page の今の URL と最終の URL になる。省略は移らない）。 */
  readonly landedUrl?: (profile: ViewportProfile) => string;
  /** 幅の読み込みの観測（省略は 200 の OK）。 */
  readonly stressLoad?: (width: number) => MainFrameLoadObservation;
  /** page の操作を差し替える（collector の失敗・PARTIAL など）。`emit` で crash を起こせる。`emit.url` は、その page の今の URL。 */
  readonly view?: (name: FakeViewName, emit: { readonly crash: () => void; readonly url: () => string }) => Partial<AuditView>;
  /** Passive の Context（P12: 幅のセッションも）を閉じた失敗（省略は失敗なし）。 */
  readonly closeFailure?: (name: FakeViewName) => Error | null;
  /**
   * P02: Passive の Context（P12: 幅のセッションも）の閉じる前の待ち（省略・`null` は待たない）。渡すと、閉じる口は `onReleased` を呼んで `released:<名前>` を残し、
   * 待ちが終わってから `closed:<名前>` を残して閉じ終える。
   */
  readonly closeSettle?: (name: FakeViewName) => Promise<void> | null;
  /** 幅の page を開いた後（違反を記録するなど）。 */
  readonly afterStressOpen?: (width: number) => void;
  /** SWR: 大きさを変えた幅の page の後（押す期間の移動を数えるなど）。 */
  readonly afterStressResize?: (width: number) => void;
  /** SWR: 幅の layout（`RESIZED` は大きさを変えて測った幅、`LOADED` は読み込んで測った幅。省略は空の layout）。`null` は、その幅の失敗。 */
  readonly stressLayout?: (width: number, mode: 'RESIZED' | 'LOADED') => LayoutEvidence | null;
  /** Interaction の候補 1 つの結果（省略は `VERIFIED`）。 */
  readonly interaction?: (input: AuditInteractionInput) => Promise<AuditInteractionOutcome> | AuditInteractionOutcome;
  /** 見つける Interaction の候補の ID か、候補の事実そのもの（省略は候補なし）。 */
  readonly candidates?: (name: FakeViewName) => readonly (string | InteractionCandidate)[];
}

const OK_LOAD: MainFrameLoadObservation = Object.freeze({ navigationOutcome: 'OK', httpStatus: 200, failureDetail: null });
const NO_DATA_ACTIVITY: DataRequestActivity = Object.freeze({ inFlight: 0, events: 0, endpoints: Object.freeze({ inFlight: [], completed: [] }) });
const SETTLED: PageSettlingResult = Object.freeze({ status: 'SETTLED', reason: 'DOM_AND_HEIGHT_STABLE', observations: Object.freeze([]) });

/** SWR: 指摘になりうる事実のない幅の layout（照らし合わせが読む一覧だけを持つ見本）。 */
export const EMPTY_STRESS_LAYOUT = Object.freeze({
  document: { horizontalOverflowPx: 0 },
  boxesOutsideViewport: [],
  zeroSizeInteractive: [],
  clippedText: [],
  fixedHeadingOverlaps: [],
  elementOverlaps: [],
  fixedElements: [],
}) as unknown as LayoutEvidence;

/** 幅の結果（`null` の layout は、その幅の失敗）。 */
const stressResultOf = (width: number, layout: LayoutEvidence | null): StressLayoutEvidence => sample<StressLayoutEvidence>(layout === null
  ? { width, height: 900, status: 'FAILED', stage: 'COLLECTION', reason: 'EVALUATION_FAILED', message: null, layout: null }
  : { width, height: 900, status: 'COMPLETE', layout });

/** 形だけの見本の記録（Rule は読まない。Evidence の種類ごとの payload として残るだけ）。 */
const sample = <T>(value: object): T => Object.freeze(value) as T;

/** 候補の見本（ID と順番だけ。発見の部品の形）。 */
export const fakeCandidate = (candidateId: string): InteractionCandidate => sample<InteractionCandidate>({ candidateId, ordinal: 0 });

/** 確かめた候補の見本の結果。 */
export const verifiedInteraction = (candidateId: string): InteractionAuditResult => sample<InteractionAuditResult>({
  candidateId, status: 'VERIFIED', reason: 'OBSERVABLE_STATE_CHANGED', reasonDetail: null, notVerifiableKind: null,
  lifecycle: { status: 'CLOSED', reason: null, reasonDetail: null }, safety: new SafetyLedger().snapshot(),
});

const navigationOf = (url: string, observation: MainFrameLoadObservation): PageNavigationResult => sample<PageNavigationResult>({
  navigationOutcome: observation.navigationOutcome,
  httpStatus: observation.navigationOutcome === 'OK' ? observation.httpStatus : null,
  finalUrl: observation.navigationOutcome === 'OK' ? url : null,
  failureDetail: observation.navigationOutcome === 'OK' ? null : `${observation.navigationOutcome}:${observation.failureDetail ?? ''}`,
  loadObservation: observation,
});

/** 偽の監査の読み込みの口と、頼まれた操作の記録。 */
export interface FakeAuditLoad {
  readonly ports: AuditLoadPorts;
  /** 頼まれた操作の順（`open:<名前>`・`close:<名前>`・`navigate:<名前>`・`shown-wait:<名前>`・`interaction:<候補>` など）。 */
  readonly events: string[];
  /** 偽の page の Ledger（違反を記録して Guard の止めを表す）。 */
  readonly ledgers: Map<FakeViewName, SafetyLedger>;
  /** FRET: 偽の page の口の呼び出しと読み込みの順（`<名前>:<口>`。読み込みは `<名前>:navigate`）。 */
  readonly calls: string[];
  /** PERF-AUTH T7: タブ版の読み込みの口に渡す、偽のタブの page の口（Ledger と許可の印は口が結ぶ）。 */
  readonly tabKit: TabAuditPageKit<FakeTabPage>;
}

export function createFakeAuditLoadPorts(script: FakeAuditScript = {}): FakeAuditLoad {
  const events: string[] = [];
  const calls: string[] = [];
  const ledgers = new Map<FakeViewName, SafetyLedger>();
  const viewOf = (name: FakeViewName, width: number | null, url: () => string, tab?: TabAuditViewBinding): AuditView => {
    const ledger = tab?.ledger ?? new SafetyLedger();
    ledgers.set(name, ledger);
    const crashListeners = new Set<() => void>();
    const overrides = script.view?.(name, { crash: () => crashListeners.forEach((listener) => listener()), url }) ?? {};
    const candidates = (script.candidates?.(name) ?? []).map((given) => (typeof given === 'string' ? fakeCandidate(given) : given));
    const view: AuditView = {
      url,
      isClosed: () => false,
      viewportWidth: () => width,
      failureReason: () => 'EVALUATION_FAILED',
      onCrash: (listener) => {
        crashListeners.add(listener);
        return () => crashListeners.delete(listener);
      },
      captureLocation: async () => ({ url: url(), scrollPosition: { x: 0, y: 0 } }),
      attachProgressSignals: () => () => undefined,
      waitForSettled: async () => SETTLED,
      controlledScroll: async () => sample({ status: 'COMPLETE', restoration: { status: 'RESTORED' } }),
      readMediaQueryConditionTexts: async () => [],
      readStyleSources: async () => null,
      readPageFrame: async () => null,
      attachDataActivity: () => sample({ dataRequestActivity: () => NO_DATA_ACTIVITY, detach: () => undefined }),
      collectDomEvidence: async () => sample({ headings: [] }),
      collectLayoutEvidence: async () => sample({ status: 'COMPLETE' }),
      collectAccessibilityEvidence: async () => sample({ status: 'COMPLETE', violations: [] }),
      collectPerformance: async () => sample({ status: 'COMPLETE' }),
      readLcpBeforeScroll: async () => undefined,
      captureScreenshots: async () => [],
      captureViewportScreenshot: async () => sample({ captureType: 'VIEWPORT' }),
      collectFocusChecks: async ({ stressWidth }) => sample({ items: [], ...(stressWidth === null ? {} : { stressWidth }) }),
      revealAndCapture: async () => undefined,
      captureAsIs: async () => null,
      checkScrollableRegions: async () => [],
      checkSequentialTab: async (evidence) => evidence,
      checkDialogFocus: async () => ({ status: 'COMPLETE', pressableCount: 0, alreadyCheckedCount: 0, items: [] }),
      discoverLinks: async () => sample({ links: [] }),
      discoverInteractionCandidates: async () => ({ candidates, completeness: 'COMPLETE', domWorkUsed: 0 }),
      dismissNotificationFrames: async () => sample({ readStatus: 'READ', frames: [], pressCount: 0, navigated: false, truncated: false }),
      readModalCandidateOrdinals: async () => null,
      readCoveredCandidates: async () => [],
      readSameCoverCandidates: async () => [],
      readCandidatePlaces: async () => null,
      loadFacts: () => null,
      pressNavigations: () => 0,
      pressNavigationTargets: () => [],
      documentLeftCause: () => null,
      watchAuditScope: () => ({ outsideUrl: () => null, dispose: () => undefined }),
      ledger: () => ledger,
      authenticatedStateNames: () => null,
      observeSessionLossNavigation: () => ({ snapshot: () => ({ urls: [], omitted: 0 }), dispose: () => undefined }),
      waitWithPageShown: async () => {
        events.push(`shown-wait:${name}`);
        return null;
      },
      navigationPermitSource: () => tab?.navigationPermitSource ?? ledger,
      ...overrides,
    };
    // FRET: 口の呼び出しの順を残す（値と振る舞いは変えない）。
    const logged = Object.fromEntries(Object.entries(view).map(([key, value]) => [key, typeof value === 'function'
      ? (...args: unknown[]): unknown => {
        calls.push(`${name}:${key}`);
        return (value as (...given: unknown[]) => unknown)(...args);
      }
      : value])) as unknown as AuditView;
    return Object.freeze(logged);
  };
  const handleOf = <T>(value: T): CollectorHandle<T> => ({ snapshot: async () => value, detach: () => undefined });
  // Passive の読み込み（Context 版の口とタブ版の口の共通）。
  const passiveLoadOf = (profile: ViewportProfile, width: number, tab?: TabAuditViewBinding): AuditPassiveLoad => {
    let currentUrl = 'about:blank';
    const view = viewOf(profile, width, () => currentUrl, tab);
    return {
      view,
      installPerformance: async () => undefined,
      navigate: async (url) => {
        events.push(`navigate:${profile}`);
        calls.push(`${profile}:navigate`);
        const observation = script.load?.(profile) ?? OK_LOAD;
        currentUrl = script.landedUrl?.(profile) ?? url;
        return navigationOf(currentUrl, observation);
      },
      attachNetwork: () => sample<NetworkCollectorHandle>({
        snapshot: async () => sample({ requests: [] }),
        dataRequestActivity: () => NO_DATA_ACTIVITY,
        detach: () => undefined,
      }),
      attachConsole: () => handleOf(sample({ messages: [] })),
    };
  };
  // P02・P12: 閉じる口（`closeSettle` の待ちと `closeFailure` の失敗。失敗は返す）。
  const closeOf = async (name: FakeViewName, onReleased: (() => void) | undefined): Promise<Error | null> => {
    events.push(`close:${name}`);
    const settle = script.closeSettle?.(name) ?? null;
    if (settle !== null) {
      onReleased?.();
      events.push(`released:${name}`);
      await settle;
      events.push(`closed:${name}`);
    }
    return script.closeFailure?.(name) ?? null;
  };
  const ports: AuditLoadPorts = {
    openPassive: async (viewport: Viewport): Promise<AuditPassiveOpening> => {
      const profile: ViewportProfile = viewport.width >= 1024 ? 'desktop' : 'mobile';
      events.push(`open:${profile}`);
      const close = async (onReleased?: () => void): Promise<readonly { readonly step: 'context'; readonly error: unknown }[]> => {
        const failure = await closeOf(profile, onReleased);
        return failure === null ? [] : [{ step: 'context', error: failure }];
      };
      switch (script.open?.(profile) ?? 'OPENED') {
        case 'FAILED': {
          const failure = script.openFailure?.(profile) ?? { error: new Error('the passive page was not created'), ledger: null };
          return { status: 'FAILED', ...failure, close };
        }
        case 'DEADLINE_EXCEEDED':
          return { status: 'DEADLINE_EXCEEDED', ledger: null, closeFailures: [] };
        case 'PAGE_DEADLINE_EXCEEDED':
          // Context はできたが page が期限までにできなかった（部品が Context を閉じた。Ledger は残る）。
          return { status: 'DEADLINE_EXCEEDED', ledger: new SafetyLedger(), closeFailures: [] };
        case 'OPENED':
          break;
      }
      const load = passiveLoadOf(profile, viewport.width);
      return { status: 'OPENED', ledger: load.view.ledger(), close, load };
    },
    stressSessions: () => {
      const opened: SafetyLedger[] = [];
      return {
        ledgers: () => [...opened],
        createSession: async (viewport): Promise<AuditStressSession> => {
          const name: FakeViewName = `stress-${viewport.width}`;
          events.push(`open:${name}`);
          const view = viewOf(name, viewport.width, () => 'https://site.test/');
          opened.push(view.ledger());
          script.afterStressOpen?.(viewport.width);
          return {
            view,
            close: async (onReleased) => {
              const failure = await closeOf(name, onReleased);
              if (failure !== null) {
                throw failure;
              }
            },
          };
        },
      };
    },
    collectStressLayout: async (createSession, _url, widths, options: AuditStressLayoutOptions): Promise<readonly StressLayoutEvidence[]> => {
      if (script.stressLayoutError !== undefined) {
        throw script.stressLayoutError();
      }
      const results: StressLayoutEvidence[] = [];
      for (const width of widths) {
        await options.beforeNavigation();
        const session = await createSession({ width, height: 900 });
        try {
          options.afterNavigation?.(script.stressLoad?.(width) ?? OK_LOAD);
          await options.settleBeforeLayout(session.view, options.deadlineAtMs);
          const layout = script.stressLayout === undefined ? EMPTY_STRESS_LAYOUT : script.stressLayout(width, 'LOADED');
          results.push(stressResultOf(width, layout));
          if (layout !== null) {
            await options.afterLayout?.(session.view, width, layout);
          }
        } finally {
          await session.close();
        }
      }
      return results;
    },
    // SWR: 1 つの page を最初の幅で読み込み、後の幅は大きさだけを変える（`resize:<page>:<幅>` を残す）。
    collectResizedStressLayout: async (createSession, _url, widths, options: AuditResizedStressLayoutOptions): Promise<readonly StressLayoutEvidence[]> => {
      if (script.stressLayoutError !== undefined) {
        throw script.stressLayoutError();
      }
      const around = options.aroundWidth ?? ((_width: number, work: () => Promise<StressLayoutEvidence>) => work());
      const results: StressLayoutEvidence[] = [];
      let session: AuditStressSession | null = null;
      try {
        for (const [index, width] of widths.entries()) {
          const result = await around(width, async () => {
            if (index === 0) {
              await options.beforeNavigation();
              session = await createSession({ width, height: 900 });
              options.afterNavigation?.(script.stressLoad?.(width) ?? OK_LOAD);
            } else {
              events.push(`resize:stress-${String(widths[0])}:${String(width)}`);
              script.afterStressResize?.(width);
            }
            const view = (session as AuditStressSession | null)?.view;
            if (view === undefined) {
              throw new Error('no resized session');
            }
            await options.settleBeforeLayout(view, options.deadlineAtMs);
            const layout = script.stressLayout === undefined ? EMPTY_STRESS_LAYOUT : script.stressLayout(width, 'RESIZED');
            if (layout !== null) {
              await options.afterLayout?.(view, width, layout);
            }
            return stressResultOf(width, layout);
          });
          results.push(result);
          if (result.status === 'FAILED') {
            break;
          }
        }
      } finally {
        await (session as AuditStressSession | null)?.close();
      }
      return results;
    },
    auditInteraction: async (input): Promise<AuditInteractionOutcome> => {
      events.push(`interaction:${input.candidate.candidateId}`);
      return script.interaction === undefined
        ? { kind: 'AUDITED', result: verifiedInteraction(input.candidate.candidateId) }
        : await script.interaction(input);
    },
  };
  const tabKit: TabAuditPageKit<FakeTabPage> = {
    passiveLoadOf: (page, tab) => passiveLoadOf(page.name === 'desktop' ? 'desktop' : 'mobile', page.width, tab),
    viewOf: (page, tab) => viewOf(page.name, page.width, () => 'https://site.test/', tab),
    collectStressLayout: ports.collectStressLayout,
    collectResizedStressLayout: ports.collectResizedStressLayout,
  };
  return { ports, events, ledgers, calls, tabKit };
}

/** 間隔の待ちを `events` に `pacer` と残す pacer（待たない）。 */
export const recordingPacer = (events: string[]): NavigationPacer => ({
  beforeNavigation: async () => {
    events.push('pacer');
    return 0;
  },
  waitUntilNextNavigationDue: async () => 0,
  snapshot: () => ({ navigationCount: 0, totalWaitMs: 0, lastNavigationStartedAtMs: null }),
  raiseMinimumInterval: () => undefined,
  recordDocumentRequestSent: () => undefined,
});

/** Rule を流さない評価（見本の記録は Rule の入力の形を持たない）。 */
export const NO_RULES: () => PageRuleEvaluator = () => ({
  evaluate: () => ({ findings: [], failures: [], nextFindingSequence: 1 }),
});

/** 偽の口で動かす Page Auditor の依存（時刻は固定、画像は書かない）。 */
export function fakeAuditorDependencies(
  fake: FakeAuditLoad,
  overrides: Partial<PageAuditorDependencies> = {},
  configOverrides: TestConfigOverrides = {},
): PageAuditorDependencies {
  const config: AuditConfig = createTestConfig('https://site.test', '/', configOverrides);
  return {
    auditLoadPorts: fake.ports,
    config,
    allocator: new IdAllocator(),
    clock: clockOf(() => new Date(0), () => 0),
    screenshotRootDirectory: 'unused-screenshots',
    createRuleEngine: NO_RULES,
    safetyViolationRecorded: () => false,
    navigationPacer: recordingPacer(fake.events),
    ...overrides,
  };
}

/** 監査する URL とページの ID（偽の口の場面で共通）。 */
export const FAKE_PAGE: { readonly url: string; readonly pageId: PageId } = Object.freeze({ url: 'https://site.test/', pageId: 'PAGE-000001' as PageId });
