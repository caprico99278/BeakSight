// DEF-318（設計書 `doc/design/2026-11-26-beaksight-def-318-interaction-freeze-reads-design.md` 3 章）: 押した後の凍結の窓で、サイト自身の別の Origin への読み取りを
// 止めない。127.0.0.1 の 2 つのサーバ（ページの Origin A と、別のポートの API の Origin B。B は承認したサービスの Origin でない公開の監査の形）で、調査の実験の 7 場面と、
// 読み取りでない要求・削除の場面と、押下と関係のない定期の POST の場面を流す。ログアウトの GET と、読み取りでない要求・削除は B に届かない。
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import { AUDIT_SEND_PASS_EXCEPT_DELETE } from '../../src/core/audit-send-policy.js';
import { NAVIGATED_SAME_SITE_CHANGED_FIELD, POPUP_SAME_SITE_CHANGED_FIELD } from '../../src/evidence/interaction-collector.js';
import { auditInteraction } from '../../src/interaction/isolated-auditor.js';
import { auditSendOptionsOf } from '../../src/orchestration/audit-send-options.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium, withoutBrowserFaviconRequestLines } from '../helpers/chromium.js';
import { discoverInteractionCandidate } from '../helpers/gate-harness.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';

const viewport = Object.freeze({ width: 900, height: 700 });

const page = (body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;

/** 押すと API を読み、届いたら aria-expanded を true にして一覧を出す（届かなければ何も変えない）。 */
const loader = (fetchExpr: string): string => page(`<button id="b" type="button" aria-expanded="false" aria-controls="list">Load list</button>
<ul id="list" hidden></ul>
<script>
document.getElementById('b').addEventListener('click', async () => {
  try {
    const r = await ${fetchExpr};
    const rows = await r.json();
    const list = document.getElementById('list');
    list.innerHTML = rows.map((x) => '<li>' + x.name + '</li>').join('');
    list.hidden = false;
    document.getElementById('b').setAttribute('aria-expanded', 'true');
  } catch (e) { /* 何もしない */ }
});
</script>`);

const TOGGLE = `<button id="b" type="button" aria-expanded="false" onclick="this.setAttribute('aria-expanded', this.getAttribute('aria-expanded') === 'true' ? 'false' : 'true')">Toggle</button>`;

const pagesOf = (api: string): Readonly<Record<string, string>> => ({
  '/local.html': page(TOGGLE),
  '/same-origin.html': loader(`fetch('/api/items')`),
  '/cross-simple.html': loader(`fetch('${api}/rest/v1/items?select=name')`),
  '/cross-preflight.html': loader(`fetch('${api}/rest/v1/items?select=name', { headers: { apikey: 'public-anon' } })`),
  '/cross-head.html': loader(`fetch('${api}/rest/v1/items?select=name', { method: 'HEAD' }).then(() => fetch('${api}/rest/v1/items?select=name'))`),
  '/cross-danger.html': loader(`fetch('${api}/auth/logout?then=items')`),
  // 押下と関係のない、サイト自身の別の Origin への定期の読み取り。押すボタンはネットワークを使わない。
  '/poll.html': page(`${TOGGLE}<script>setInterval(() => { fetch('${api}/rest/v1/notices?select=id').catch(() => undefined); }, 400);</script>`),
  // 押下と関係のない、サイト自身の定期の送信（beacon の POST）。凍結で止めるが、結果の止めの印にしない。
  '/beacon.html': page(`${TOGGLE}<script>setInterval(() => { fetch('${api}/rest/v1/rpc/heartbeat', { method: 'POST', body: 'x' }).catch(() => undefined); }, 400);</script>`),
  // 設計書 2.2 章: 同一サイト（許可 Origin）の別の画面への移動は通し、移った時点で観察を終える。危険な語の移動と、許可 Origin の外への移動は今どおり止め、
  // 結果の止めの印に残す。
  '/move-same.html':page(`<button id="b" type="button" onclick="location.href = '/local.html'">Next page</button>`),
  '/move-logout.html': page(`<button id="b" type="button" onclick="location.href = '/logout'">Next page</button>`),
  // 設計書 2.2 章: 同一サイトの新しい窓は、URL を記録して VERIFIED（中身は読み込まずに閉じる）。許可 Origin の外の窓は今どおり止める。
  '/popup-same.html': page(`<button id="b" type="button" onclick="window.open('/local.html?from=popup')">Open window</button>`),
  '/popup-outside.html': page(`<button id="b" type="button" onclick="window.open('${api}/outside.html')">Open window</button>`),
  '/move-outside.html': page(`<button id="b" type="button" onclick="location.href = '${api}/outside.html'">Next page</button>`),
  // 押下が起こす読み取りでない要求と削除（事前確認のない POST、事前確認のある POST と DELETE）。
  '/cross-write.html': loader(`Promise.allSettled([
    fetch('${api}/rest/v1/items', { method: 'POST', body: 'x' }),
    fetch('${api}/rest/v1/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    fetch('${api}/rest/v1/items?id=eq.1', { method: 'DELETE' }),
  ]).then(() => fetch('/api/items'))`),
  // REV-INTERACTION-FREEZE の M-1: 読み取り以外の method の上書きの語を付けた GET（読み取りでないので止める）。
  '/cross-override.html': loader(`Promise.allSettled([
    fetch('${api}/rest/v1/items?o=put', { headers: { 'X-HTTP-Method-Override': 'PUT' } }),
    fetch('${api}/rest/v1/items?o=post', { headers: { 'X-HTTP-Method': 'POST', 'X-Method-Override': 'PATCH' } }),
  ]).then(() => fetch('/api/items'))`),
});

const apiLog: string[] = [];
const siteLog: string[] = [];
let api: LoopbackHttpServer;
let site: LoopbackHttpServer;
let browser: Browser;

beforeAll(async () => {
  api = await startLoopbackHttpServer((req, res) => {
    apiLog.push(`${req.method} ${req.url}`);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'apikey, content-type', 'access-control-allow-methods': 'GET, HEAD, POST, DELETE, OPTIONS' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify([{ name: 'a' }, { name: 'b' }]));
  });
  const table = pagesOf(api.origin);
  site = await startLoopbackHttpServer((req, res) => {
    siteLog.push(`${req.method} ${req.url}`);    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/api/items') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ name: 'same' }])); return; }
    const body = table[path];
    if (body === undefined) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
});

afterAll(async () => {
  await site?.close();
  await api?.close();
});

useHeadlessChromium((launched) => { browser = launched; });

async function auditPath(path: string, name: string) {
  const config = createTestConfig(site.origin, path, { audit: { sendPolicy: AUDIT_SEND_PASS_EXCEPT_DELETE } });
  // 本番の公開の監査と同じく、送信の扱いの口を factory に渡す（承認したサービスの Origin は空）。
  const factory = new BrowserContextFactory(browser, config, () => new SafetyLedger(), { ...TEST_FACTORY_OPTIONS, ...auditSendOptionsOf(config, []) });
  const candidate = await discoverInteractionCandidate(factory, site.origin, viewport, path, name);
  const before = apiLog.length;
  const siteBefore = siteLog.length;
  const result = await auditInteraction({
    sessionFactory: (sessionViewport) => factory.createInteractionSession(sessionViewport),
    targetUrl: `${site.origin}${path}`,
    candidate,
    viewport,
    navigationTimeoutMs: 10_000,
    timeoutMs: 6_000,
    deadlineAtMs: Date.now() + 20_000,
  });
  return { result, received: apiLog.slice(before), siteReceived: siteLog.slice(siteBefore) };
}

const VERIFIED_SCENES = [
  ['/local.html', 'Toggle'],
  ['/same-origin.html', 'Load list'],
  ['/cross-simple.html', 'Load list'],
  ['/cross-preflight.html', 'Load list'],
  ['/cross-head.html', 'Load list'],
  ['/poll.html', 'Toggle'],
] as const;

describe('DEF-318: the reads of the site in the freeze window after the press', () => {
  it.each(VERIFIED_SCENES)('verifies %s from the observed change, and only reads reach the other origin', async (path, name) => {
    const { result, received, siteReceived } = await auditPath(path, name);
    expect([result.status, result.reason]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED']);
    expect(received.filter((line) => !/^(GET|HEAD) /u.test(line))).toEqual([]);
    // REV-INTERACTION-FREEZE の I-1（設計書 2 章の 4）: 凍結の窓で通した読み取りの数を記録に残す。
    // 実機の数（既定の Chromium）: 凍結の窓で通した読み取りは、API の Origin に届いた要求（preflight は届かない）と、ページの Origin に届いた読み込みの後の
    // 読み取り（`/api/items`）の和に一致する。ブラウザ自身の favicon の要求は、届く時機が揺れ、押下の読み取りでないので比べから除く（`withoutBrowserFaviconRequestLines`）。
    const siteReads = withoutBrowserFaviconRequestLines(siteReceived).filter((line) => line !== `GET ${path}`);
    expect(result.frozenReadRequests).toBe(received.length + siteReads.length);
  });

  it('keeps the logout GET from the other origin, and judges the result from the observed change', async () => {
    const { result, received } = await auditPath('/cross-danger.html', 'Load list');
    expect(result.status).toBe('NOT_VERIFIABLE');
    expect(received).toEqual([]);
    expect(result.safety.blockedInteractionRequests.map(({ method, reason }) => `${reason} ${method}`)).toEqual(['INTERACTION_FROZEN GET']);
  });

  it('lets the press move to another page of the same site, verifies it as the move, and records where it moved', async () => {
    const before = siteLog.length;
    const { result } = await auditPath('/move-same.html', 'Next page');
    expect([result.status, result.reason, result.evidence.changedFields]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED', [NAVIGATED_SAME_SITE_CHANGED_FIELD]]);
    expect(result.postInteractionUrl).toBe(`${site.origin}/local.html`);
    expect(result.safety.blockedInteractionNavigations).toEqual([]);
    expect(siteLog.slice(before)).toContain('GET /local.html');
  });

  it('verifies the press that opens a window of the same site, records its URL, and does not load the window', async () => {
    const before = siteLog.length;
    const { result } = await auditPath('/popup-same.html', 'Open window');
    expect([result.status, result.reason, result.evidence.changedFields]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED', [POPUP_SAME_SITE_CHANGED_FIELD]]);
    expect([result.safety.blockedPopups, result.safety.blockedInteractionNavigations]).toEqual([[], []]);
    expect(result.safety.blockedInteractionRequests.map(({ url }) => url)).toContain(`${site.origin}/local.html?from=popup`);
    expect(siteLog.slice(before).filter((line) => line.includes('from='))).toEqual([]);
  });

  it('keeps the window outside the allowed origins, and stays BLOCKED_BY_SAFETY', async () => {
    const { result, received } = await auditPath('/popup-outside.html', 'Open window');
    expect([result.status, result.reason]).toEqual(['BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED']);
    expect(received).toEqual([]);
  });

  it.each(['/move-logout.html', '/move-outside.html'])('keeps the move of %s (a dangerous term, outside the allowed origins), and stays BLOCKED_BY_SAFETY', async (path) => {
    const before = siteLog.length;
    const { result, received } = await auditPath(path, 'Next page');
    expect([result.status, result.reason]).toEqual(['BLOCKED_BY_SAFETY', 'SAFETY_FREEZE_BLOCKED']);
    expect(received).toEqual([]);
    expect(siteLog.slice(before)).not.toContain('GET /logout');
  });

  // 設計書 2 章の 3: 凍結で止めた読み取りでない要求は、止めて記録するが、結果は観察した変化で決める。
  it.each([
    ['/cross-write.html', 'Load list'],
    ['/beacon.html', 'Toggle'],
  ] as const)('keeps the requests that are not reads and the delete of %s from the other origin, and judges the result from the observed change', async (path, name) => {
    const { result, received } = await auditPath(path, name);
    expect([result.status, result.reason]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED']);
    expect(received).toEqual([]);
    expect(result.safety.blockedInteractionRequests.some(({ method, reason }) => reason === 'INTERACTION_FROZEN' && method !== 'GET')).toBe(true);
  });

  it('keeps the GET whose method override is not a read from the other origin', async () => {
    const { result, received } = await auditPath('/cross-override.html', 'Load list');
    expect(result.status).toBe('VERIFIED');
    expect(received).toEqual([]);
  });
});
