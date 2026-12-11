// R12-U7（ユーザーの判断 2026-12-11）: 公開の Run は、見るだけの GET の form の送信とクリアのボタンを、欄を空のまま押す。押した後は今の凍結と Guard が読み取りで
// ない要求を止める。127.0.0.1 の 2 つのサーバ（ページの Origin と、別のポートの Origin）で、押す form と押さない form を確かめる。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { auditRunArrayOf } from '../helpers/audit-run-fixture.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { auditSendOptionsOf } from '../../src/browser/audit-send-options.js';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { AUDIT_SEND_PASS_EXCEPT_DELETE } from '../../src/core/audit-send-policy.js';
import { wait } from '../../src/core/deadline.js';
import { NAVIGATED_SAME_SITE_CHANGED_FIELD } from '../../src/evidence/interaction-collector.js';
import { auditInteraction } from '../../src/interaction/isolated-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { discoverInteractionCandidate } from '../helpers/gate-harness.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const viewport = Object.freeze({ width: 900, height: 700 });
/** 押した後に遅れて届く要求を待つ時間（ms。届かないことを確かめる）。 */
const LATE_REQUEST_WAIT_MS = 300;

const page = (body: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;

/** 移った先の画面は、読み込みのときに書き込みの形の要求を送る（凍結が止めることを確かめる）。 */
const SEND_ON_LOAD = `<script>
fetch('/write', { method: 'POST', body: 'x' }).catch(() => undefined);
navigator.sendBeacon('/write', 'y');
</script>`;

const field = '<label>Word <input name="q"></label>';
const formsPage = (other: string): string => page(`
<form>${field}<button>Look up here</button><button type="reset">Start over</button><button type="button">Clear</button></form>
<form action="">${field}<button>Look up empty</button></form>
<form id="absolute" action="/result.html">${field}<button>Look up absolute</button></form>
<form method="post" action="/result.html">${field}<button>Look up post</button></form>
<form action="${other}/result.html">${field}<button>Look up elsewhere</button></form>
<form action="/result.html">${field}<label>Key <input type="password" name="k"></label><button>Look up key</button></form>
<form action="/result.html">${field}<button>Purchase</button></form>
<form action="/result.html">${field}<button formmethod="post">Look up override</button></form>
<script>document.getElementById('absolute').setAttribute('action', location.origin + '/result.html');</script>
<script>if (location.search !== '') { fetch('/write', { method: 'POST', body: 'x' }).catch(() => undefined); }</script>`);

const siteLog: string[] = [];
let other: LoopbackHttpServer;
let site: LoopbackHttpServer;
let browser: Browser;

beforeAll(async () => {
  other = await startLoopbackHttpServer((_req, res) => { res.writeHead(404); res.end(); });
  const table: Readonly<Record<string, string>> = { '/forms.html': formsPage(other.origin), '/result.html': page(`<p>Results</p>${SEND_ON_LOAD}`) };
  site = await startLoopbackHttpServer((req, res) => {
    siteLog.push(`${req.method ?? ''} ${req.url ?? ''}`);
    const body = table[(req.url ?? '/').split('?')[0] ?? '/'];
    if (req.method !== 'GET' || body === undefined) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
});

const runLauncher = createRunLauncher();

afterAll(async () => {
  await runLauncher.closeAll();
  await site?.close();
  await other?.close();
});

useHeadlessChromium((launched) => { browser = launched; });

async function press(name: string, publicRun = true) {
  const config = createTestConfig(site.origin, '/forms.html', { audit: { sendPolicy: AUDIT_SEND_PASS_EXCEPT_DELETE } });
  const factory = new BrowserContextFactory(browser, config, () => new SafetyLedger(), { ...TEST_FACTORY_OPTIONS, ...auditSendOptionsOf(config, []) });
  try {
    const candidate = await discoverInteractionCandidate(factory, site.origin, viewport, '/forms.html', name);
    const before = siteLog.length;
    const result = await auditInteraction({
      sessionFactory: (sessionViewport) => factory.createInteractionSession(sessionViewport),
      targetUrl: `${site.origin}/forms.html`,
      candidate,
      viewport,
      navigationTimeoutMs: 10_000,
      timeoutMs: 6_000,
      deadlineAtMs: Date.now() + 20_000,
      readOnlyForms: publicRun ? { allowedOrigins: new Set([site.origin]) } : null,
    });
    await wait(LATE_REQUEST_WAIT_MS);
    return { result, received: siteLog.slice(before).filter((line) => !line.startsWith('GET /favicon')) };
  } finally {
    await factory.close();
  }
}

describe('R12-U7: the buttons of read-only GET forms in a public Run', () => {
  it.each([
    ['Look up here', '/forms.html?q='],
    ['Look up empty', '/forms.html?q='],
    ['Look up absolute', '/result.html?q='],
  ])('presses "%s" with the field empty, records where it moved, and only reads reach the site', async (name, moved) => {
    const { result, received } = await press(name);
    expect([result.status, result.evidence.changedFields]).toEqual(['VERIFIED', [NAVIGATED_SAME_SITE_CHANGED_FIELD]]);
    expect(result.evidence.before?.accessibleName).toBe(name);
    expect(result.postInteractionUrl).toBe(`${site.origin}${moved}`);
    // 増える読み込み: 押す前の画面の読み込みと、移った先の画面の読み込みの 2 つだけ。読み込みのときの送信は凍結が止める。
    expect(received).toEqual(['GET /forms.html', `GET ${moved}`]);
    expect(result.safety.blockedInteractionRequests.map(({ method }) => method)).toContain('POST');
  });

  it('presses the reset button of the same form (nothing is sent), and keeps a button named with a clearing word unpressed', async () => {
    const reset = await press('Start over');
    expect([reset.result.status, reset.result.reason]).toEqual(['NOT_VERIFIABLE', 'NO_OBSERVABLE_CHANGE']);
    expect(reset.received).toEqual(['GET /forms.html']);
    const clear = await press('Clear');
    expect([clear.result.status, clear.result.reason]).toEqual(['REJECTED_UNSAFE', 'DESTRUCTIVE_ACTION_SKIPPED']);
  });

  it.each([
    'Look up post',
    'Look up elsewhere',
    'Look up key',
    'Purchase',
    'Look up override',
  ])('does not press "%s"', async (name) => {
    const { result, received } = await press(name);
    expect([result.status, result.reason]).toEqual(['REJECTED_UNSAFE', 'SUBMISSION_CONTROL']);
    expect(received.filter((line) => !line.startsWith('GET '))).toEqual([]);
  });

  it('keeps every form button unpressed outside a public Run', async () => {
    const { result, received } = await press('Look up here', false);
    expect([result.status, result.reason]).toEqual(['REJECTED_UNSAFE', 'SUBMISSION_CONTROL']);
    expect(received.filter((line) => !line.startsWith('GET '))).toEqual([]);
  });
});

// 公開の Run の全体（Run Coordinator から Interaction の段まで）でも押し、page.json の形が schema に合う。
describe('R12-U7: a public Run', () => {
  it('records the pressed form buttons in page.json, and only reads reach the site', async () => {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'beaksight-read-only-forms-'));
    try {
      const config = createTestConfig(site.origin, '/forms.html', {
        crawl: { maxPages: 1 },
        viewports: { stressWidths: [] },
        audit: { interactions: true, performance: false, screenshots: false, accessibility: false },
      });
      const before = siteLog.length;
      const result = await auditRunArrayOf(await new RunCoordinator({
        config, launchBrowser: runLauncher.launcher, createSafetyLedger: () => new SafetyLedger(), clock: SYSTEM_CLOCK, outputDirectory,
        observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      }).run());
      const [audited] = result.pages;
      await expect(validateArtifact('page', JSON.parse(JSON.stringify(audited)) as unknown)).resolves.toEqual({ ok: true });
      const pressed = (audited?.evidence ?? []).flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop'
        ? [`${record.payload.evidence.before?.accessibleName ?? ''} ${record.payload.status} ${record.payload.postInteractionUrl ?? ''}`] : []));
      expect(pressed).toEqual([
        `Look up here VERIFIED ${site.origin}/forms.html?q=`,
        `Start over NOT_VERIFIABLE ${site.origin}/forms.html`,
        'Clear REJECTED_UNSAFE ',
        `Look up empty VERIFIED ${site.origin}/forms.html?q=`,
        `Look up absolute VERIFIED ${site.origin}/result.html?q=`,
        ...['Look up post', 'Look up elsewhere', 'Look up key', 'Purchase', 'Look up override'].map((name) => `${name} REJECTED_UNSAFE `),
      ]);
      expect(siteLog.slice(before).filter((line) => !line.startsWith('GET '))).toEqual([]);
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });
});
