// PERF-AUTH T5（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章・6 章）: 1 つの認証の Context の中のタブの持ち主と factory の口。
// 偽の Browser・Context・page（Guard の harness）で、離れられないタブを閉じない・作業の帰属（Ledger と 401）が混ざらない・持ち主の Context の間は
// ほかの Context を作らない、を確かめる。
import type { Browser, Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { TabContextOwner, type OwnTabCloseOutcome, type TabOwnerFactoryPort } from '../../src/browser/tab-context-owner.js';
import { WorkContextFactory } from '../../src/browser/work-context-factory.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { createGuardHarness, createHarnessPage, type GuardHarness } from '../helpers/passive-guard-harness.js';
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

interface FakeTabSite {
  readonly factory: BrowserContextFactory;
  readonly harness: GuardHarness;
  /** Context の `response` の listener に偽の応答を送る。 */
  respond(page: Page, status: number): void;
  /** 次に作る page の about:blank への移動を失敗させる。 */
  failNextLeave(): void;
}

/** 偽の Browser（newContext が Guard の harness の Context を返す）の上の、認証つきの factory。 */
const fakeTabSite = (): FakeTabSite => {
  const harness = createGuardHarness();
  const responseListeners: ((response: unknown) => void)[] = [];
  let failLeave = false;
  const raw = harness.context as unknown as Record<string, unknown>;
  const originalOn = raw.on as (event: string, handler: (value: unknown) => void) => void;
  Object.assign(raw, {
    on: (event: string, handler: (value: unknown) => void): void => {
      if (event === 'response') responseListeners.push(handler);
      originalOn.call(raw, event, handler);
    },
    newPage: async (): Promise<Page> => {
      const leaveFails = failLeave;
      failLeave = false;
      let url = 'about:blank';
      const page = createHarnessPage(harness);
      Object.assign(page, {
        url: () => url,
        setViewportSize: async () => undefined,
        goto: async (target: string) => {
          if (leaveFails) throw new Error('navigation timed out');
          url = target;
          return null;
        },
      });
      return page;
    },
  });
  const browser = {
    newBrowserCDPSession: async () => ({ on: () => undefined, send: async () => undefined, detach: async () => undefined }),
    newContext: async () => harness.context,
  } as unknown as Browser;
  const factory = new BrowserContextFactory(browser, createTestConfig(ORIGIN), () => new SafetyLedger(), {
    authentication: {
      initialState: { cookies: [], origins: [] },
      filterState: (state) => state,
      auditExclusions: { excludedPathPrefixes: [], auditPathPrefixes: [], dangerousTerms: [] },
      auditStage: { approvedServiceOrigins: [SERVICE_ORIGIN], auditReadRequests: [], scriptLogin: { origin: SERVICE_ORIGIN, path: '/token', requiredQuery: [] } },
    },
    serviceRequestBudget: { tryConsume: () => true },
    onServiceUnauthorizedResponse: () => undefined,
  });
  return {
    factory,
    harness,
    respond: (page, status) => {
      const response = { status: () => status, url: () => `${SERVICE_ORIGIN}/data`, frame: () => ({ page: () => page }), request: () => ({}) };
      for (const listener of responseListeners) listener(response);
    },
    failNextLeave: () => {
      failLeave = true;
    },
  };
};

describe('BrowserContextFactory own tabs (PERF-AUTH T5)', () => {
  it('ties each tab Ledger and 401 to its own work, apart from the Context Ledger', async () => {
    const { factory, respond } = fakeTabSite();
    const context = await factory.createTabOwnerContext(VIEWPORT);
    const workA = new WorkContextFactory(factory, 0);
    const workB = new WorkContextFactory(factory, 1);
    const tabA = await workA.openOwnTab(context, VIEWPORT, 'PRIMARY');
    const tabB = await workB.openOwnTab(context, VIEWPORT, 'REVISIT');
    respond(tabB.page, 401);
    expect([workA.safetyLedgers(), workB.safetyLedgers()]).toStrictEqual([[tabA.ledger], [tabB.ledger]]);
    expect(factory.getSafetyLedger(context)).not.toBe(tabA.ledger);
    expect([workA.serviceUnauthorizedResponseCount(), workB.serviceUnauthorizedResponseCount()]).toStrictEqual([0, 1]);
  });

  it('closes a tab only after it left to about:blank, and keeps a tab that cannot leave', async () => {
    const { factory, failNextLeave } = fakeTabSite();
    const context = await factory.createTabOwnerContext(VIEWPORT);
    const work = new WorkContextFactory(factory, 0);
    const left = await work.openOwnTab(context, VIEWPORT, 'PRIMARY');
    failNextLeave();
    const stuck = await work.openOwnTab(context, VIEWPORT, 'PRIMARY');
    expect(await factory.closeOwnTab(left.page)).toBe('CLOSED');
    expect(await factory.closeOwnTab(stuck.page)).toBe('QUARANTINED');
    expect([left.page.isClosed(), stuck.page.isClosed()]).toStrictEqual([true, false]);
  });

  it('refuses another Context, an Interaction session and a non-tab page while the tab owner Context is open', async () => {
    const { factory } = fakeTabSite();
    const context = await factory.createTabOwnerContext(VIEWPORT);
    await expect(factory.createPassiveContext(VIEWPORT)).rejects.toThrow();
    await expect(factory.createInteractionSession(VIEWPORT)).rejects.toThrow();
    await expect(factory.createPassivePage(context)).rejects.toThrow();
    await expect(factory.createTabOwnerContext(VIEWPORT)).rejects.toThrow();
  });
});

describe('TabContextOwner (PERF-AUTH T5)', () => {
  it('closes and recreates the Context once the kept tabs exceed P, after the open tabs close', async () => {
    const closedContexts: string[] = [];
    const outcomes = new Map<string, OwnTabCloseOutcome>([['A', 'QUARANTINED'], ['B', 'QUARANTINED'], ['C', 'CLOSED']]);
    let created = 0;
    const factory: TabOwnerFactoryPort<string, string> = {
      createTabOwnerContext: async () => `context-${created += 1}`,
      closePassiveContext: async (context) => {
        closedContexts.push(context);
      },
      closeOwnTab: async (page) => outcomes.get(page) ?? 'CLOSED',
      readTabOwnerSessionKey: async () => 'PRESENT',
    };
    const owner = await TabContextOwner.open({ factory, viewport: VIEWPORT, parallelism: 1 });
    const openedIn = new Map<string, string>();
    const workOf = (page: string) => ({
      openOwnTab: async (context: string) => {
        openedIn.set(page, context);
        return { page, ledger: new SafetyLedger() };
      },
    });
    const [tabA, tabB, tabC] = await Promise.all(['A', 'B', 'C'].map(async (page) => owner.openTab(VIEWPORT, 'PRIMARY', workOf(page))));
    await tabA?.close();
    await tabB?.close();
    const opening = owner.openTab(VIEWPORT, 'PRIMARY', workOf('D'));
    await Promise.resolve();
    expect(closedContexts).toStrictEqual([]);
    await tabC?.close();
    await opening;
    expect(closedContexts).toStrictEqual(['context-1']);
    expect(openedIn.get('D')).toBe('context-2');
    await owner.close();
    expect(closedContexts).toStrictEqual(['context-1', 'context-2']);
  });
});
