import type { Page, Route } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  announceOwnMainFrameNavigation,
  announcePageLeave,
  awaitPassiveRequestGuardReady,
  beginNotificationPress,
  type GuardAuditStage,
  type GuardTabBinding,
  installPassiveRequestGuard,
  openGuardTab,
  passiveRequestGuardStageOf,
  scrollKeyPressGuardOf,
} from '../../src/safety/passive-request-guard.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { fakeFrame, fakePlaywrightRequest } from '../helpers/fake-playwright-request.js';
import { createGuardHarness, createHarnessPage, type GuardHarness, readyHarnessPage } from '../helpers/passive-guard-harness.js';
import {
  contextPressEffectOf,
  IDLE_TAB_PRESS_STATE,
  popupPressEffectOf,
  releaseHoldBy,
  type TabPressState,
  updateTabPress,
} from '../../src/safety/guard-tab-state.js';

// PERF-AUTH T1（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 2 章・6 章）: タブの押下と hold の和と持ち主の判定。
const held: TabPressState = { ...IDLE_TAB_PRESS_STATE, dialogPressHold: true };
const keyPressed: TabPressState = { ...IDLE_TAB_PRESS_STATE, scrollKeyPress: true };

describe('guard tab press state', () => {
  it('applies the union of every tab, taking the stricter mark', () => {
    expect(contextPressEffectOf([]).scrollKeyPress).toBeNull();
    expect(contextPressEffectOf([keyPressed, IDLE_TAB_PRESS_STATE]).scrollKeyPress).toBe(true);
    expect(contextPressEffectOf([keyPressed, held]).scrollKeyPress).toBe('DIALOG_PRESS');
    const audit = { ...IDLE_TAB_PRESS_STATE, notificationPress: 'AUDIT' } as const;
    const discovery = { ...IDLE_TAB_PRESS_STATE, notificationPress: 'DISCOVERY' } as const;
    expect(contextPressEffectOf([audit, discovery]).notificationPress).toBe('DISCOVERY');
  });

  it('lets only the owner tab release its own hold', () => {
    const table = updateTabPress(new Map<string, TabPressState>(), 'A', () => held);
    const byB = releaseHoldBy(table, 'B');
    expect(byB.released).toBe(false);
    expect(contextPressEffectOf(byB.table.values()).scrollKeyPress).toBe('DIALOG_PRESS');
    const byA = releaseHoldBy(byB.table, 'A');
    expect(byA.released).toBe(true);
    expect(contextPressEffectOf(byA.table.values()).scrollKeyPress).toBeNull();
    expect(byA.table.size).toBe(0);
  });

  it('follows the union for a popup whose opener is unknown, and the opener tab otherwise', () => {
    const table = updateTabPress(new Map<string, TabPressState>(), 'A', () => keyPressed);
    expect(popupPressEffectOf(table, null).scrollKeyPress).toBe(true);
    expect(popupPressEffectOf(table, 'B').scrollKeyPress).toBeNull();
    expect(popupPressEffectOf(table, 'A').scrollKeyPress).toBe(true);
  });
});

// PERF-AUTH T2: Guard の hold の持ち主はタブ。同じ Context の別のタブ自身の読み込みでは外れない。
describe('passive request guard tab press owner', () => {
  const ORIGIN = 'https://example.test';
  /** 押した後の止めの続き（DIALOG_PRESS）だけが止める、読み取りの要求（危険な語の URL）を route に送り、止めたか（abort したか）を返す。 */
  const routeAborted = async (harness: GuardHarness, page: Page): Promise<boolean> => {
    let aborted = false;
    const request = fakePlaywrightRequest({ method: 'GET', url: `${ORIGIN}/api/logout`, navigation: false, frame: fakeFrame(page) });
    await harness.httpHandler?.({
      request: () => request,
      abort: async () => {
        aborted = true;
      },
      fallback: async () => undefined,
      continue: async () => undefined,
    } as unknown as Route);
    return aborted;
  };

  it('keeps the hold of tab A when tab B starts its own load, and releases it on A own load', async () => {
    const harness = createGuardHarness();
    await installPassiveRequestGuard(harness.context, new SafetyLedger(), new Set([ORIGIN]));
    const pageA = await readyHarnessPage(harness);
    const pageB = await readyHarnessPage(harness);
    const pressA = scrollKeyPressGuardOf(pageA);
    expect(pressA.begin()).toBe(true);
    pressA.holdPressStop();
    pressA.end();
    announceOwnMainFrameNavigation(pageB);
    expect(await routeAborted(harness, pageB)).toBe(true);
    announceOwnMainFrameNavigation(pageA);
    expect(await routeAborted(harness, pageB)).toBe(false);
  });
});

// PERF-AUTH T3・T4（設計書 2 章・6 章）: 自分のタブの帰属（Ledger・役割・押下の数）と、タブを作るときの相互排除と page の一致。
describe('passive request guard own tabs', () => {
  const ORIGIN = 'https://example.test';
  const SERVICE_ORIGIN = 'https://api.example.test';
  const AUDIT_STAGE: GuardAuditStage = {
    approvedServiceOrigins: [SERVICE_ORIGIN],
    auditReadRequests: [],
    scriptLogin: { origin: SERVICE_ORIGIN, path: '/token', requiredQuery: [] },
    readRequestsAllowed: true,
    serviceRequestBudget: { tryConsume: () => true },
  };
  const UNKNOWN_FRAME = { parentFrame: () => null, page: () => { throw new Error('no page in the test'); } };
  const routeRequest = async (harness: GuardHarness, frame: unknown, method: string, url: string): Promise<boolean> => {
    let aborted = false;
    const request = fakePlaywrightRequest({ method, url, navigation: false, frame });
    await harness.httpHandler?.({
      request: () => request,
      abort: async () => {
        aborted = true;
      },
      fallback: async () => undefined,
      continue: async () => undefined,
    } as unknown as Route);
    return aborted;
  };
  const blockedCount = (ledger: SafetyLedger): number => ledger.snapshot().blockedRequests.length;
  const setup = async (): Promise<{ harness: GuardHarness; contextLedger: SafetyLedger }> => {
    const harness = createGuardHarness();
    const contextLedger = new SafetyLedger();
    await installPassiveRequestGuard(harness.context, contextLedger, new Set([ORIGIN]), { auditStage: AUDIT_STAGE });
    return { harness, contextLedger };
  };
  const openTab = async (harness: GuardHarness, binding: GuardTabBinding): Promise<Page> => {
    const page = await openGuardTab(harness.context, binding, async () => createHarnessPage(harness));
    await awaitPassiveRequestGuardReady(page);
    return page;
  };

  it('records each tab request in its own Ledger, the unknown ones in the Context Ledger, and applies each tab role', async () => {
    const { harness, contextLedger } = await setup();
    const ledgerA = new SafetyLedger();
    const ledgerB = new SafetyLedger();
    const pageA = await openTab(harness, { ledger: ledgerA, readRequestsAllowed: true });
    const pageB = await openTab(harness, { ledger: ledgerB, readRequestsAllowed: false });
    expect(await routeRequest(harness, fakeFrame(pageB), 'POST', `${ORIGIN}/form`)).toBe(true);
    expect([blockedCount(ledgerA), blockedCount(ledgerB), blockedCount(contextLedger)]).toStrictEqual([0, 1, 0]);
    expect(await routeRequest(harness, UNKNOWN_FRAME, 'POST', `${ORIGIN}/form`)).toBe(true);
    expect([blockedCount(ledgerA), blockedCount(ledgerB), blockedCount(contextLedger)]).toStrictEqual([0, 1, 1]);
    // 役割: B（REVISIT）と、どのタブか分からない要求は、サービスの Origin へ送らない。A（PRIMARY）は送る。
    expect(await routeRequest(harness, fakeFrame(pageA), 'GET', `${SERVICE_ORIGIN}/data`)).toBe(false);
    expect(await routeRequest(harness, fakeFrame(pageB), 'GET', `${SERVICE_ORIGIN}/data`)).toBe(true);
    expect(await routeRequest(harness, UNKNOWN_FRAME, 'GET', `${SERVICE_ORIGIN}/data`)).toBe(true);
  });

  it('counts the press blocks for the pressing tab only', async () => {
    const { harness } = await setup();
    const pageA = await openTab(harness, { ledger: new SafetyLedger(), readRequestsAllowed: true });
    const pageB = await openTab(harness, { ledger: new SafetyLedger(), readRequestsAllowed: true });
    const pressA = scrollKeyPressGuardOf(pageA);
    expect(pressA.begin()).toBe(true);
    pressA.pressPeriod(true);
    expect(await routeRequest(harness, fakeFrame(pageB), 'GET', `${ORIGIN}/api/logout`)).toBe(true);
    expect([pressA.blocked(), scrollKeyPressGuardOf(pageB).blocked()]).toStrictEqual([0, 0]);
    expect(await routeRequest(harness, fakeFrame(pageA), 'GET', `${ORIGIN}/api/logout`)).toBe(true);
    expect([pressA.blocked(), scrollKeyPressGuardOf(pageB).blocked()]).toStrictEqual([1, 0]);
  });

  it('opens a tab only after every press and hold ends, and refuses new presses while opening', async () => {
    const { harness } = await setup();
    const pageA = await openTab(harness, { ledger: new SafetyLedger(), readRequestsAllowed: true });
    const pressA = scrollKeyPressGuardOf(pageA);
    expect(pressA.begin()).toBe(true);
    pressA.holdPressStop();
    pressA.end();
    let created = false;
    let pressDuringCreate: boolean | undefined;
    const opening = openGuardTab(harness.context, { ledger: new SafetyLedger(), readRequestsAllowed: true }, async () => {
      created = true;
      pressDuringCreate = scrollKeyPressGuardOf(pageA).begin();
      return createHarnessPage(harness);
    });
    await flushMicrotasks();
    expect(created).toBe(false);
    announceOwnMainFrameNavigation(pageA);
    await opening;
    expect([created, pressDuringCreate]).toStrictEqual([true, false]);
  });

  // DEF-319: 通知の押下の期間のまま離れた（about:blank へ移った）タブ・閉じたタブの行は外れ、ほかのタブの作成が待ち続けない。
  it.each(['leave', 'close'] as const)('releases the presses of a tab that pressed a notification and then %s', async (how) => {
    const { harness } = await setup();
    const navigated: ((frame: unknown) => void)[] = [];
    const pageA = await openGuardTab(harness.context, { ledger: new SafetyLedger(), readRequestsAllowed: true }, async () => createHarnessPage(harness, {
      onEvent: (event, handler) => { if (event === 'framenavigated') navigated.push(handler); },
    }));
    await awaitPassiveRequestGuardReady(pageA);
    expect(beginNotificationPress(pageA, 'AUDIT')).toBe(true);
    let created = false;
    const opening = openGuardTab(harness.context, { ledger: new SafetyLedger(), readRequestsAllowed: true }, async () => {
      created = true;
      return createHarnessPage(harness);
    });
    await flushMicrotasks();
    expect(created).toBe(false);
    if (how === 'leave') {
      announcePageLeave(pageA);
      // 離れる移動（about:blank）が確定する前は、和で止めたまま。
      await flushMicrotasks();
      expect(created).toBe(false);
      for (const handler of navigated) handler(pageA.mainFrame());
    } else {
      await pageA.close();
    }
    await opening;
    expect(created).toBe(true);
  });

  it('invalidates the Context when the created page is not the page the Guard claimed', async () => {
    const { harness, contextLedger } = await setup();
    await expect(openGuardTab(harness.context, { ledger: new SafetyLedger(), readRequestsAllowed: true }, async () => {
      createHarnessPage(harness);
      return createHarnessPage(harness);
    })).rejects.toThrow();
    expect(passiveRequestGuardStageOf(createHarnessPage(harness))).not.toBe('PASSIVE_ACTIVE');
    expect(contextLedger.snapshot().invariantViolations.length).toBeGreaterThan(0);
  });

  it('applies the opener tab press to a popup whose opener is known', async () => {
    const { harness } = await setup();
    const pageA = await openTab(harness, { ledger: new SafetyLedger(), readRequestsAllowed: true });
    const pageB = await openTab(harness, { ledger: new SafetyLedger(), readRequestsAllowed: true });
    expect(scrollKeyPressGuardOf(pageA).begin()).toBe(true);
    const fromB = createHarnessPage(harness, { opener: pageB });
    const fromA = createHarnessPage(harness, { opener: pageA });
    await flushMicrotasks();
    expect([fromB.isClosed(), fromA.isClosed()]).toStrictEqual([false, true]);
    expect([scrollKeyPressGuardOf(pageA).blocked(), scrollKeyPressGuardOf(pageB).blocked()]).toStrictEqual([1, 0]);
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}
