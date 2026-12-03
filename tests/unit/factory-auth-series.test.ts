// PERF-06 L1（設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 1 章・4 章の L1）: factory の認証の系列（`ContextWorkAttribution.authSeries`）。
// 偽の Browser（Context ごとに Guard の harness）で、系列をまたいで状態を受け継がない・鍵の消失は系列と作業に帰属する・同じ系列に 2 つ目を作ると拒む・
// 次の段へ渡す状態は切れていない系列のうち最後に応答を受けた系列のもの、を確かめる。凍結の Context の作業の帰属（Ledger と 401）も確かめる。
// PERF-06 L2: 監査の段の数（Guard が止めて数えた数）と鍵の消失が、作業ごとに分かれ、Run の数は今のまま。
import type { Browser, BrowserContext, Page, Route } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { BrowserContextFactory, type AuthenticatedStorageState } from '../../src/browser/context-factory.js';
import { WorkContextFactory } from '../../src/browser/work-context-factory.js';
import {
  SESSION_KEY_LOST_DETAIL,
  auditStageFactoryOptions,
  auditStageReadCountsOf,
  createAuditStageRunState,
  discoveryParallelismOf,
  readCheckParallelismOf,
  serviceUnauthorizedCountOf,
  sessionKeyLostDetailOf,
} from '../../src/orchestration/audit-stage-run.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { fakeFrame, fakePlaywrightRequest } from '../helpers/fake-playwright-request.js';
import { createGuardHarness, createHarnessPage } from '../helpers/passive-guard-harness.js';
import { createTestConfig } from '../helpers/test-config.js';

vi.mock('../../src/safety/egress-proxy.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/safety/egress-proxy.js')>(),
  startEgressProxy: async () => ({
    server: 'http://127.0.0.1:9', port: 9, state: 'OPEN', admitTunnelDestinationOf: () => undefined, freeze: () => undefined, close: async () => undefined,
  }),
}));
vi.mock('../../src/browser/element-path-engine.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/browser/element-path-engine.js')>(),
  ensureElementPathEngine: async () => undefined,
}));

const ORIGIN = 'https://example.test';
const SERVICE_ORIGIN = 'https://api.example.test';
const VIEWPORT = { width: 1280, height: 800 };
const KEY = 'session';

/** 鍵の cookie の値 `value` の状態（`null` は鍵なし）。 */
const stateWith = (value: string | null): AuthenticatedStorageState => ({
  cookies: value === null ? [] : [{ name: KEY, value, domain: 'example.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
  origins: [],
});

interface FakeContext {
  readonly context: BrowserContext;
  /** この Context の Guard の harness（route の層へ偽の要求を渡す）。 */
  readonly harness: ReturnType<typeof createGuardHarness>;
  /** 作るときに渡された鍵の値（なければ `null`）。 */
  readonly givenKey: string | null;
  /** この Context の状態を読んだときに返す状態。 */
  state: AuthenticatedStorageState;
  /** サイトの応答（`status`）を、この Context の `response` の listener に送る。 */
  respond(status: number, origin?: string): void;
}

const fakeSeriesSite = (options: { readonly probe?: true } = {}) => {
  const contexts: FakeContext[] = [];
  const keyLost: number[] = [];
  // PERF-06 L2: Run の監査の段の数（本物の作り方。上限の部品・監査の段の記録・401 と鍵の消失の知らせ）。
  const auditStage = createAuditStageRunState(() => 0, undefined);
  const runOptions = auditStageFactoryOptions(auditStage);
  const browser = {
    newBrowserCDPSession: async () => ({ on: () => undefined, send: async () => undefined, detach: async () => undefined }),
    newContext: async (contextOptions: { readonly storageState?: { readonly cookies: readonly { readonly name: string; readonly value: string }[] } }) => {
      const harness = createGuardHarness();
      const raw = harness.context as unknown as Record<string, unknown>;
      const originalOn = raw.on as (event: string, handler: (value: unknown) => void) => void;
      const responseListeners: ((response: unknown) => void)[] = [];
      const fake: FakeContext = {
        context: harness.context,
        harness,
        givenKey: contextOptions.storageState?.cookies.find((cookie) => cookie.name === KEY)?.value ?? null,
        state: stateWith(null),
        respond: (status, origin = ORIGIN) => {
          const response = { status: () => status, url: () => `${origin}/data`, request: () => ({}), frame: () => ({ page: () => undefined }) };
          for (const listener of responseListeners) listener(response);
        },
      };
      fake.state = contextOptions.storageState === undefined ? stateWith(null) : stateWith(fake.givenKey);
      Object.assign(raw, {
        on: (event: string, handler: (value: unknown) => void): void => {
          if (event === 'response') responseListeners.push(handler);
          originalOn.call(raw, event, handler);
        },
        newPage: async (): Promise<Page> => {
          const page = createHarnessPage(harness);
          Object.assign(page, { setViewportSize: async () => undefined, goto: async () => null });
          return page;
        },
        storageState: async () => fake.state,
      });
      contexts.push(fake);
      return harness.context;
    },
  } as unknown as Browser;
  const factory = new BrowserContextFactory(browser, createTestConfig(ORIGIN), () => new SafetyLedger(), {
    authentication: {
      initialState: stateWith('initial'),
      filterState: (state) => state,
      auditExclusions: { excludedPathPrefixes: [], auditPathPrefixes: [], dangerousTerms: [] },
      auditStage: { approvedServiceOrigins: [SERVICE_ORIGIN], auditReadRequests: [], scriptLogin: { origin: SERVICE_ORIGIN, path: '/token', requiredQuery: [] } },
      sessionKeyPresent: (state) => state.cookies.some((cookie) => cookie.name === KEY),
    },
    ...runOptions,
    onSessionKeyLost: () => {
      keyLost.push(1);
      runOptions.onSessionKeyLost?.();
    },
    ...(options.probe === true ? { submissionProbeRun: true as const } : {}),
  });
  const fakeOf = (context: BrowserContext): FakeContext => {
    const found = contexts.find((fake) => fake.context === context);
    if (found === undefined) throw new Error('unknown fake context');
    return found;
  };
  return { factory, fakeOf, keyLost, auditStage };
};

/** Context `fake` の page から、承認したサービスの Origin への読み取りでない要求を route の層へ渡す（Guard が止めて数える）。 */
const postToServiceOrigin = async (factory: BrowserContextFactory, fake: FakeContext): Promise<void> => {
  const page = await factory.createPassivePage(fake.context);
  const request = fakePlaywrightRequest({ method: 'POST', url: `${SERVICE_ORIGIN}/rpc/update`, navigation: false, frame: fakeFrame(page) });
  await fake.harness.httpHandler?.({ request: () => request, abort: async () => undefined, fallback: async () => undefined, continue: async () => undefined } as unknown as Route);
};

describe('BrowserContextFactory auth series (PERF-06 L1)', () => {
  it('does not hand the state of series 1 to a Context of series 2', async () => {
    const { factory, fakeOf } = fakeSeriesSite();
    const series1 = new WorkContextFactory(factory, 1, 1);
    const one = await series1.createPassiveContext(VIEWPORT);
    fakeOf(one).respond(200);
    fakeOf(one).state = stateWith('series-1');
    await factory.closePassiveContext(one);
    const two = await new WorkContextFactory(factory, 2, 2).createPassiveContext(VIEWPORT);
    const oneAgain = await new WorkContextFactory(factory, 3, 1).createPassiveContext(VIEWPORT);
    expect([fakeOf(two).givenKey, fakeOf(oneAgain).givenKey]).toStrictEqual(['initial', 'series-1']);
  });

  it('ties a lost session key of series 1 to its own work, not to a work of series 2', async () => {
    const { factory, fakeOf, keyLost } = fakeSeriesSite();
    const work1 = new WorkContextFactory(factory, 1, 1);
    const work2 = new WorkContextFactory(factory, 2, 2);
    const one = await work1.createPassiveContext(VIEWPORT);
    const two = await work2.createPassiveContext(VIEWPORT);
    fakeOf(one).state = stateWith(null);
    await factory.closePassiveContext(one);
    await factory.closePassiveContext(two);
    expect([work1.sessionKeyLostCount(), work2.sessionKeyLostCount(), keyLost.length]).toStrictEqual([1, 0, 1]);
  });

  it('refuses a second live Context in the same series, and keeps the unmarked series 0 as before', async () => {
    const { factory } = fakeSeriesSite();
    const first = await new WorkContextFactory(factory, 1, 1).createPassiveContext(VIEWPORT);
    await expect(new WorkContextFactory(factory, 2, 1).createPassiveContext(VIEWPORT)).rejects.toThrow();
    await expect(new WorkContextFactory(factory, 3, 1).createInteractionSession(VIEWPORT)).rejects.toThrow();
    await new WorkContextFactory(factory, 4, 2).createPassiveContext(VIEWPORT);
    await factory.createPassiveContext(VIEWPORT);
    await factory.createPassiveContext(VIEWPORT);
    await factory.closePassiveContext(first);
    await new WorkContextFactory(factory, 5, 1).createPassiveContext(VIEWPORT);
  });

  it('hands the next stage the state of the series that responded last among the series not lost', async () => {
    const { factory, fakeOf } = fakeSeriesSite();
    const one = await new WorkContextFactory(factory, 1, 1).createPassiveContext(VIEWPORT);
    const two = await new WorkContextFactory(factory, 2, 2).createPassiveContext(VIEWPORT);
    fakeOf(two).respond(200);
    fakeOf(one).respond(200);
    fakeOf(one).state = stateWith('series-1');
    fakeOf(two).state = stateWith('series-2');
    await factory.closePassiveContext(two);
    await factory.closePassiveContext(one);
    expect(factory.latestAuthenticatedState()?.cookies[0]?.value).toBe('series-1');
    const oneLost = await new WorkContextFactory(factory, 3, 1).createPassiveContext(VIEWPORT);
    fakeOf(oneLost).respond(200);
    fakeOf(oneLost).state = stateWith(null);
    await factory.closePassiveContext(oneLost);
    expect(factory.latestAuthenticatedState()?.cookies[0]?.value).toBe('series-2');
  });

  // PERF-06 L3: 2 本目のログインの状態を入れる口（系列 1 以上で、まだ状態のない系列だけ）。
  it('starts a seeded series from the seeded state without handing it to the other series', async () => {
    const { factory, fakeOf } = fakeSeriesSite();
    factory.seedAuthSeries(2, stateWith('lane-login'));
    const two = await new WorkContextFactory(factory, 1, 2).createPassiveContext(VIEWPORT);
    const one = await new WorkContextFactory(factory, 2, 1).createPassiveContext(VIEWPORT);
    expect([fakeOf(two).givenKey, fakeOf(one).givenKey]).toStrictEqual(['lane-login', 'initial']);
    expect(() => factory.seedAuthSeries(2, stateWith('again'))).toThrow();
    expect(() => factory.seedAuthSeries(0, stateWith('unmarked'))).toThrow();
  });

  // PERF-06 L6: path による切れ（鍵は残る）も、操作のさがしが知らせた系列を次の段へ渡す状態の選びから外す。
  it('leaves a series marked lost by the discovery out of the state handed to the next stage', async () => {
    const { factory, fakeOf } = fakeSeriesSite();
    const one = await new WorkContextFactory(factory, 1, 1).createPassiveContext(VIEWPORT);
    const two = await new WorkContextFactory(factory, 2, 2).createPassiveContext(VIEWPORT);
    fakeOf(one).respond(200);
    fakeOf(two).respond(200);
    fakeOf(one).state = stateWith('series-1');
    fakeOf(two).state = stateWith('series-2');
    await factory.closePassiveContext(one);
    await factory.closePassiveContext(two);
    factory.markAuthSeriesLost(2);
    expect(factory.latestAuthenticatedState()?.cookies[0]?.value).toBe('series-1');
  });
});

// REV-PARALLEL の M-1: 認証付きの並列度は、生きている系列の数（系列 1 と 2）で頭打ち。ログインのないサイトの Run は求めた並列度のまま。
describe('parallelism of the authenticated stages (REV-PARALLEL M-1)', () => {
  it('caps the authenticated parallelism at the number of the lane series, and keeps the requested one for a site without the login', () => {
    const authenticated = { sessionLostPathPrefix: '/login' };
    const publicSite = { sessionLostPathPrefix: null };
    expect([
      discoveryParallelismOf({ requested: 3, authentication: authenticated, laneLogin: true, limited: false }),
      readCheckParallelismOf({ requested: 3, authentication: authenticated, laneSeriesCarried: true, limited: false }),
      discoveryParallelismOf({ requested: 3, authentication: publicSite, laneLogin: false, limited: false }),
    ]).toStrictEqual([2, 2, 3]);
  });
});

describe('WorkContextFactory audit stage counts (PERF-06 L2)', () => {
  it('keeps the audit stage counts and the lost session key of two works apart, and keeps the Run counts as before', async () => {
    const { factory, fakeOf, auditStage } = fakeSeriesSite();
    const workA = new WorkContextFactory(factory, 1, 1);
    const workB = new WorkContextFactory(factory, 2, 2);
    const a = await workA.createPassiveContext(VIEWPORT);
    const b = await workB.createPassiveContext(VIEWPORT);
    await postToServiceOrigin(factory, fakeOf(b));
    fakeOf(b).respond(401, SERVICE_ORIGIN);
    fakeOf(b).state = stateWith(null);
    await factory.closePassiveContext(b);
    await factory.closePassiveContext(a);
    const countsOf = (work: WorkContextFactory | null) => ({
      read: auditStageReadCountsOf(auditStage, work),
      unauthorized: serviceUnauthorizedCountOf(auditStage, work),
      keyLost: sessionKeyLostDetailOf(auditStage, work),
    });
    const blocked = { serviceReadRefusals: 1, registeredReadRequestsBlocked: 0, serviceOriginNonReadBlocked: 1, allowedOriginDataRequestsBlocked: 0 };
    expect([countsOf(workA), countsOf(workB), countsOf(null)]).toStrictEqual([
      { read: { serviceReadRefusals: 0, registeredReadRequestsBlocked: 0, serviceOriginNonReadBlocked: 0, allowedOriginDataRequestsBlocked: 0 }, unauthorized: 0, keyLost: null },
      { read: blocked, unauthorized: 1, keyLost: SESSION_KEY_LOST_DETAIL },
      { read: blocked, unauthorized: 1, keyLost: SESSION_KEY_LOST_DETAIL },
    ]);
  });
});

describe('WorkContextFactory frozen observation Context (PERF-06)', () => {
  it('keeps the Ledgers and the 401 responses of two works with frozen Contexts apart', async () => {
    const { factory, fakeOf } = fakeSeriesSite({ probe: true });
    const workA = new WorkContextFactory(factory, 1);
    const workB = new WorkContextFactory(factory, 2);
    const frozenA = await workA.openFrozenObservationContext(VIEWPORT);
    const frozenB = await workB.openFrozenObservationContext(VIEWPORT);
    fakeOf(frozenB.context).respond(401, SERVICE_ORIGIN);
    expect([workA.safetyLedgers(), workB.safetyLedgers()])
      .toStrictEqual([[factory.getSafetyLedger(frozenA.context)], [factory.getSafetyLedger(frozenB.context)]]);
    expect([workA.serviceUnauthorizedResponseCount(), workB.serviceUnauthorizedResponseCount()]).toStrictEqual([0, 1]);
  });
});
