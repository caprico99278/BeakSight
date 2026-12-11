// DEF-397 の結合のテスト（既定の Chromium）: 印のない小窓（`aria-modal`・role・`inert` なし、`body` の overflow:hidden）が開いた状態では、画面いっぱいの幕より
// 前面の小窓の中のボタンだけを押す（幕の後ろのボタンを押さない）。よくある作り 2 つ（幕の中に小窓を入れる形・幕と小窓が兄弟で小窓の z が上）と、幕でない下の帯。
// 開き手は押下で事実が変わるので、絞らなければ開いた状態で（幕の後ろのまま）押し直される。仮のサイトは 127.0.0.1 のサーバで、一般の文言だけを使う。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { PageAuditOutcome } from '../../src/core/contracts.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { auditSendOptionsOf } from '../../src/browser/audit-send-options.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { DEFAULT_CHROMIUM_LAUNCHERS, testContextsOf, useSharedRunBrowser } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestNavigationPacer } from '../helpers/navigation-pacer.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const TOGGLE = 'onclick="this.setAttribute(\'aria-expanded\', \'true\')"';
const MAIN = '<main><h1>予定</h1><button type="button" data-open aria-expanded="false">詳しい内容</button>'
  + '<button type="button" data-bg aria-expanded="false">背景の項目</button></main>';
const PANEL_BUTTONS = `<h2>予定の詳しい内容</h2><button type="button" aria-expanded="false" ${TOGGLE}>中の項目</button><button type="button" data-close>閉じる</button>`;
/** 開くと、開き手の `aria-expanded` を変え、`#layer` を見せて文書を動かせなくする。閉じると戻す。 */
const SCRIPT = '<script>const $ = (id) => document.getElementById(id);'
  + "document.addEventListener('click', (event) => { const button = event.target.closest('button'); if (button === null) return;"
  + " if (button.matches('[data-open]')) { button.setAttribute('aria-expanded', 'true'); $('layer').hidden = false; document.body.style.overflow = 'hidden'; }"
  + " else if (button.matches('[data-close]')) { $('layer').hidden = true; document.body.style.overflow = ''; }"
  + " else if (button.matches('[data-bg]')) { button.setAttribute('aria-expanded', 'true'); if (!$('layer').hidden) new Image().src = '/bg-pressed-while-open'; } });"
  + '</script>';
const pageOf = (layer: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>小窓</title></head>'
  + `<body style="margin: 0; min-height: 200vh;">${MAIN}${layer}${SCRIPT}</body></html>`;

const PAGES: Readonly<Record<string, string>> = Object.freeze({
  // Headless UI の形: 全面の入れ物の中に、暗転と、中央に寄せる全面の箱と、小窓。
  '/nested': pageOf('<div id="layer" hidden style="position: fixed; inset: 0; z-index: 10;">'
    + '<div style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5);"></div>'
    + '<div style="position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;">'
    + `<div style="width: 60vw; height: 60vh; background: rgb(255, 255, 255);">${PANEL_BUTTONS}</div></div></div>`),
  // 自作の div の形: 暗転と小窓が兄弟で、小窓の z が上。
  '/sibling': pageOf('<div id="layer" hidden><div style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); z-index: 10;"></div>'
    + `<div style="position: fixed; left: 20vw; top: 20vh; width: 60vw; height: 60vh; background: rgb(255, 255, 255); z-index: 11;">${PANEL_BUTTONS}</div></div>`),
  // 幕でない下の帯（固定で、画面いっぱいでない）。
  '/band': pageOf('<div id="layer" hidden style="position: fixed; left: 0; right: 0; bottom: 0; height: 80px; background: rgb(255, 255, 255); z-index: 10;">'
    + `<button type="button" aria-expanded="false" ${TOGGLE}>中の項目</button><button type="button" data-close>閉じる</button></div>`),
});

const requests: string[] = [];
let server: LoopbackHttpServer;

beforeAll(async () => {
  server = await startLoopbackHttpServer((request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    requests.push(path);
    request.resume();
    const page = PAGES[path];
    response.writeHead(200, { 'content-type': page === undefined ? 'text/plain' : 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(page ?? 'ok');
  });
});

afterAll(async () => {
  await server.close();
});

/** 1 つの画面を押下の点検つきで監査し、Guard の違反の数を返す。 */
async function auditPage(browser: Browser, path: string): Promise<{ readonly outcome: PageAuditOutcome; readonly violations: number }> {
  requests.length = 0;
  const ledgers: SafetyLedger[] = [];
  const config = createTestConfig(server.origin, path, {
    viewports: { stressWidths: [] },
    audit: { performance: false, accessibility: false, screenshots: false, interactions: true, sendPolicy: 'PASS_EXCEPT_DELETE' },
  });
  const navigationPacer = createTestNavigationPacer(config);
  const allocator = new IdAllocator();
  const root = await mkdtemp(join(tmpdir(), 'beaksight-curtain-'));
  try {
    const auditor = new PageAuditor({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      contextFactory: new BrowserContextFactory(browser, config, () => {
        const ledger = new SafetyLedger();
        ledgers.push(ledger);
        return ledger;
      }, { ...TEST_FACTORY_OPTIONS, navigationPacer, ...auditSendOptionsOf(config, []) }),
      config,
      allocator,
      clock: SYSTEM_CLOCK,
      screenshotRootDirectory: root,
      navigationPacer,
      safetyViolationRecorded: () => false,
    });
    const normalized = normalizeUrl(`${server.origin}${path}`, `${server.origin}${path}`, new Set());
    if (!normalized.ok) throw new Error('fixture URL must normalize');
    const outcome = await auditor.audit(normalized.url, allocator.allocatePageId());
    return { outcome, violations: ledgers.reduce((count, ledger) => count + ledger.snapshot().invariantViolations.length, 0) };
  } finally {
    for (const context of testContextsOf(browser)) await context.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}

/** 開く押下で開いた状態の中で押した候補の名前（重なりなし。文書の順）。 */
const pressedInOpenedState = (outcome: PageAuditOutcome): readonly string[] => {
  const interactions = outcome.result.evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : []));
  const opener = interactions.find((payload) => payload.pressTrail === undefined && payload.evidence.before?.accessibleName === '詳しい内容');
  expect([opener?.status, opener?.openedState?.status]).toEqual(['VERIFIED', 'AUDITED']);
  return [...new Set(interactions.filter((payload) => payload.pressTrail?.length === 1 && payload.pressTrail[0]?.candidateId === opener?.candidateId)
    .map((payload) => payload.evidence.before?.accessibleName))].filter((name): name is string => name !== undefined);
};

describe.each(DEFAULT_CHROMIUM_LAUNCHERS)('DEF-397: candidates in the open state of an unmarked modal (%s)', (_name, launch) => {
  const sharedBrowser = useSharedRunBrowser(launch);

  it('presses only the buttons of the window in front of a full-viewport curtain, keeping its close button', async () => {
    for (const path of ['/nested', '/sibling']) {
      const { outcome, violations } = await auditPage(await sharedBrowser(), path);
      expect(pressedInOpenedState(outcome), path).toEqual(['中の項目', '閉じる']);
      expect(requests, path).not.toContain('/bg-pressed-while-open');
      expect(violations, path).toBe(0);
    }
  });

  it('does not take a fixed band that leaves the viewport open as a curtain', async () => {
    const { outcome, violations } = await auditPage(await sharedBrowser(), '/band');
    expect(pressedInOpenedState(outcome)).toContain('詳しい内容');
    expect(violations).toBe(0);
  });
});
