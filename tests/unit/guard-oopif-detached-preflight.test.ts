// DEF-028（設計書 `doc/design/2026-11-26-beaksight-def-028-detached-frame-preflight-design.md` 4 章の単体）: 別のプロセスの iframe（OOPIF）の CORS の
// 事前確認を Guard が満たす命令が、その OOPIF の target が外れた（Guard が `Target.detachedFromTarget` を受けた）ために失敗した場合の扱い。偽の CDP の
// session（`passive-guard-harness.ts`）だけで確かめる（ブラウザを起こさない。本物の Chromium の場面は `tests/integration/guard-oopif-detached-preflight.test.ts`）。
import { describe, expect, it } from 'vitest';
import { installPassiveRequestGuard, type PassiveRequestGuardOptions } from '../../src/safety/passive-request-guard.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { closedLoopbackOrigin, LOOPBACK_HOST } from '../helpers/loopback-server.js';
import { createGuardHarness, readyHarnessPage, type GuardHarness } from '../helpers/passive-guard-harness.js';

const ORIGIN = 'https://example.test';
const OOPIF_SESSION_ID = 'oopif-session-1';
/** 親の session の `Target.sendMessageToTarget` が、もうない session に送ったときの Playwright の文言（`DETACHED_OOPIF_TARGET_FAILURE_TEXTS` の 1 つ）。 */
const NO_SESSION_FAILURE = 'cdpSession.send: Protocol error (Target.sendMessageToTarget): No session with given id';

/** OOPIF の session に送られた命令（`Target.sendMessageToTarget` の中身）。 */
interface OopifCommand {
  readonly id: number;
  readonly method: string;
}

/**
 * 偽の OOPIF を 1 つ付けた Guard。OOPIF の session への命令は、`held` に入る method のほかは成功の応答を返す。`held` の命令は応答を返さず、
 * `heldCommands` に残す（その間に target を外すか、失敗を返す）。
 */
async function guardWithOopif(options: {
  readonly guardOptions?: PassiveRequestGuardOptions;
  readonly held: readonly string[];
  /** 真なら、`held` の命令を、親の session の送る命令の失敗（target が外れた文言）にする（Guard は外れた事象を受けない）。 */
  readonly rejectHeldWithNoSession?: boolean;
}): Promise<{ readonly harness: GuardHarness; readonly ledger: SafetyLedger; readonly heldCommands: OopifCommand[] }> {
  const heldCommands: OopifCommand[] = [];
  let emit: GuardHarness['emitCdp'] = () => undefined;
  const harness = createGuardHarness({
    cdpSendOverride: (method, params) => {
      if (method !== 'Target.sendMessageToTarget') return undefined;
      const { message } = params as { readonly message: string };
      const command = JSON.parse(message) as OopifCommand;
      if (options.held.includes(command.method)) {
        heldCommands.push(command);
        return options.rejectHeldWithNoSession === true ? Promise.reject(new Error(NO_SESSION_FAILURE)) : Promise.resolve({});
      }
      queueMicrotask(() => emit('Target.receivedMessageFromTarget', {
        sessionId: OOPIF_SESSION_ID,
        message: JSON.stringify({ id: command.id, result: {} }),
      }));
      return Promise.resolve({});
    },
  });
  emit = (event, value) => harness.emitCdp(event, value);
  const ledger = new SafetyLedger();
  await installPassiveRequestGuard(harness.context, ledger, new Set([ORIGIN]), options.guardOptions ?? {});
  await readyHarnessPage(harness);
  harness.emitCdp('Target.attachedToTarget', { sessionId: OOPIF_SESSION_ID, targetInfo: { type: 'iframe' }, waitingForDebugger: true });
  await expect.poll(() => oopifMethodsOf(harness)).toContain('Runtime.runIfWaitingForDebugger');
  return { harness, ledger, heldCommands };
}

/** OOPIF の session に送られた命令の method の一覧。 */
const oopifMethodsOf = (harness: GuardHarness): readonly string[] => harness.cdpCommandLog
  .filter((entry) => entry.method === 'Target.sendMessageToTarget')
  .map((entry) => (JSON.parse((entry.params as { readonly message: string }).message) as OopifCommand).method);

/** OOPIF の session の、Request の段階の一時停止の事象を送る。 */
function emitOopifPaused(harness: GuardHarness, request: { readonly method: string; readonly url: string; readonly headers?: Record<string, string> }): void {
  harness.emitCdp('Target.receivedMessageFromTarget', {
    sessionId: OOPIF_SESSION_ID,
    message: JSON.stringify({
      method: 'Fetch.requestPaused',
      params: {
        requestId: 'paused-1',
        networkId: 'network-1',
        frameId: 'child-frame',
        resourceType: request.method === 'OPTIONS' ? 'Preflight' : 'Fetch',
        request: { headers: {}, ...request },
      },
    }),
  });
}

/** 事前確認（本番の要求は `method`）。 */
const preflightOf = (method: string): { readonly method: string; readonly url: string; readonly headers: Record<string, string> } => ({
  method: 'OPTIONS',
  url: `${ORIGIN}/api/item`,
  headers: { Origin: 'https://child.test', 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'x-a' },
});

/** 中継は接続を受けない 127.0.0.1 の port（事前確認の送り手は送れずに終わる）。 */
const passExceptDeleteOptions = async (): Promise<PassiveRequestGuardOptions> => ({
  auditSend: { policy: 'PASS_EXCEPT_DELETE', approvedServiceOrigins: [], dangerousTerms: [] },
  auditSendPreflight: { proxy: { host: LOOPBACK_HOST, port: Number(new URL(await closedLoopbackOrigin()).port) }, acceptLanguage: null },
});

const detach = (harness: GuardHarness): void => harness.emitCdp('Target.detachedFromTarget', { sessionId: OOPIF_SESSION_ID });

describe('DEF-028: a Guard command on an OOPIF whose target detached while the command was pending', () => {
  it.each([
    ['PASS_EXCEPT_DELETE, the preflight the Guard forwards (a PUT it passes)', 'PUT', true],
    ['READ_ONLY, the preflight the Guard fulfills (a GET it passes)', 'GET', false],
  ] as const)('%s: the failed fulfill after the detach is recorded, not a violation, and the Context stays open', async (_label, method, passExceptDelete) => {
    const { harness, ledger, heldCommands } = await guardWithOopif({
      held: ['Fetch.fulfillRequest'],
      ...(passExceptDelete ? { guardOptions: await passExceptDeleteOptions() } : {}),
    });

    emitOopifPaused(harness, preflightOf(method));
    await expect.poll(() => heldCommands.map((command) => command.method)).toEqual(['Fetch.fulfillRequest']);
    detach(harness);

    await expect.poll(() => ledger.snapshot().detachedTargetContinues?.count ?? 0).toBe(1);
    expect(ledger.snapshot().invariantViolations).toEqual([]);
    expect(harness.closeCount).toBe(0);
    // 本番の要求は、届いたかもしれない、通した要求として残す（PASS_EXCEPT_DELETE の通した要求の記録。READ_ONLY は読み取りなので記録の欄がない）。
    expect(ledger.snapshot().passedAuditSendRequests?.requests.filter((request) => request.method === method) ?? [])
      .toEqual(passExceptDelete ? [expect.objectContaining({ method, path: '/api/item' })] : []);
  });

  it('READ_ONLY: the failed fulfill of the preflight of a PUT (a request the Guard does not pass) after the detach is still a violation', async () => {
    const { harness, ledger, heldCommands } = await guardWithOopif({ held: ['Fetch.fulfillRequest'] });

    emitOopifPaused(harness, preflightOf('PUT'));
    await expect.poll(() => heldCommands.length).toBe(1);
    detach(harness);

    await expect.poll(() => ledger.snapshot().invariantViolations.map(({ code }) => code)).toEqual(['CDP_PREFLIGHT_FULFILL_FAILED']);
    expect(ledger.snapshot().detachedTargetContinues).toBeUndefined();
  });

  it('PASS_EXCEPT_DELETE: a failed fulfill with the detached-target text, but without the detach event, is still a violation', async () => {
    const { harness, ledger, heldCommands } = await guardWithOopif({
      held: ['Fetch.fulfillRequest'],
      rejectHeldWithNoSession: true,
      guardOptions: await passExceptDeleteOptions(),
    });

    emitOopifPaused(harness, preflightOf('PUT'));

    await expect.poll(() => ledger.snapshot().invariantViolations.map(({ code }) => code)).toEqual(['CDP_PREFLIGHT_FULFILL_FAILED']);
    expect(heldCommands.length).toBe(1);
    expect(ledger.snapshot().detachedTargetContinues).toBeUndefined();
  });

  it('READ_ONLY: a failed block (Fetch.failRequest of a PUT) after the detach is still a violation', async () => {
    const { harness, ledger, heldCommands } = await guardWithOopif({ held: ['Fetch.failRequest'] });

    emitOopifPaused(harness, { method: 'PUT', url: `${ORIGIN}/api/item` });
    await expect.poll(() => heldCommands.map((command) => command.method)).toEqual(['Fetch.failRequest']);
    detach(harness);

    await expect.poll(() => ledger.snapshot().invariantViolations.map(({ code }) => code)).toEqual(['CDP_FAIL_REQUEST_FAILED']);
    expect(ledger.snapshot().detachedTargetContinues).toBeUndefined();
  });
});
