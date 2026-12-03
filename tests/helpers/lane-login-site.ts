// PERF-06 の L7（設計書 `doc/design/2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 3 章・5 章）: レーンごとに別にログインする操作のさがしを確かめる、
// スクリプトで送るログインのサイトの fixture（テストの補助。設計の調べの実験のサイトを写し、スクリプトで送るログインと別の Origin のサービスにした）。
// - 2 つの Origin（127.0.0.1 の別のポート）: アプリ（画面と `/app.js`）とサービス（token の送信 `POST /auth/v1/token?grant_type=…` と `GET /api/items`）。
//   Cookie はポートを分けないので、サービスが付けた Cookie はアプリの画面の要求にも乗る。
// - ログインの方針（`policy`）: `single` は 1 人 1 セッション（新しいログインで、前の系列をすべて失効）、`multi` は複数のセッションを許す。
// - 型（`variant`）:
//   - `cookie-sid`: HttpOnly の Cookie の sid。画面の要求ごとにアプリが確かめ、無効ならログインの画面へ 302。サービスの読み取りは Cookie で確かめ、無効なら 401。
//   - `ls-rotate`: ローカル ストレージに access と refresh。`/p/` の画面を開くたびに refresh で鍵を回す（使い終えた鍵が来たら、その系列を失効）。
//     サービスの読み取りは Bearer で、失効した系列の access は 401（`accessOnlyExpiry` なら期限だけで確かめ、失効は次の refresh で初めて効く）。
//   - `cookie-rotate`: refresh は HttpOnly の Cookie（1 回で回す）。access はメモリの中だけ（読み込みのたびに refresh）。
//   どの型も、ログインの成功でローカル ストレージの鍵（`LANE_LOGIN_STORAGE_KEY`）を書き、セッションの切れでは鍵を消してログインの画面へ移る。
// - `failLoginAfter`: その回数のログインの後は、ログインの送信を資格情報の誤り（400）にする（2 本目のログインの失敗の場面）。
// - PERF-AUTH T9: 型 `ls-locks`（`ls-rotate` の refresh を Web Locks で 1 つずつにし、鍵を lock の中で読み直す）、`refreshDelayMs`（refresh の応答の遅れ）、
//   `scenes`（帰属・押下・違反の画面。`LANE_LOGIN_SCENE_PATHS`）、届いた要求の `end`（返し終えた時刻）。
// - 記録: 届いた要求（どちらの Origin か、method、path、query、事前確認か）、ログイン・失効・鍵の回しの数、系列の状態。資格情報と発行した鍵は `secretValues()`
//   だけで返す（目印の検査に使う。テストは値を出力しない）。
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { wait } from '../../src/core/deadline.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from './loopback-server.js';

export const LANE_LOGIN_POLICIES = Object.freeze(['single', 'multi'] as const);
export type LaneLoginPolicy = (typeof LANE_LOGIN_POLICIES)[number];
export const LANE_LOGIN_VARIANTS = Object.freeze(['cookie-sid', 'ls-rotate', 'cookie-rotate'] as const);
/** PERF-AUTH T9: 鍵を回す 3 型（素朴なローカル ストレージ・素朴な Cookie・Web Locks で refresh を 1 つずつにする型）。 */
export const LANE_LOGIN_ROTATION_VARIANTS = Object.freeze(['ls-rotate', 'cookie-rotate', 'ls-locks'] as const);
export type LaneLoginVariant = (typeof LANE_LOGIN_VARIANTS)[number] | 'ls-locks';

/** アプリの画面の path。 */
export const LANE_LOGIN_PATHS = Object.freeze({ login: '/login', home: '/home', script: '/app.js', pages: ['/p/a', '/p/b', '/p/c'] } as const);
/** サービスの path。 */
export const LANE_LOGIN_SERVICE_PATHS = Object.freeze({ token: '/auth/v1/token', items: '/api/items' } as const);
/** token の送信の必須の query。 */
export const LANE_LOGIN_GRANTS = Object.freeze({ password: 'password', refresh: 'refresh_token' } as const);
/** 成功のローカル ストレージの鍵（名前の前と後ろ。`successStorageKey` の形）。 */
export const LANE_LOGIN_STORAGE_KEY = Object.freeze({ prefix: 'fixture', suffix: '-auth-token' } as const);
const STORAGE_ITEM = `${LANE_LOGIN_STORAGE_KEY.prefix}${LANE_LOGIN_STORAGE_KEY.suffix}`;
/** ログインの欄のセレクタ。 */
export const LANE_LOGIN_FIELDS = Object.freeze({ username: '#user', password: '#pass', submit: '#go' } as const);
/** 成功の確かめの要素（画面の読み取りが済んだ印）。 */
export const LANE_LOGIN_SUCCESS_SELECTOR = '#state[data-state="loaded"]';
/** access の有効期限（ms。期限で切れない長さ。鍵は `/p/` の画面の refresh で回す）。 */
const ACCESS_LIFETIME_MS = 10 * 60 * 1_000;

export interface LaneLoginSiteOptions {
  readonly policy: LaneLoginPolicy;
  readonly variant: LaneLoginVariant;
  /** access を期限だけで確かめる（失効は次の refresh で初めて効く）。 */
  readonly accessOnlyExpiry?: boolean;
  /** この回数のログインの後は、ログインの送信を 400 にする（省略は失敗させない）。 */
  readonly failLoginAfter?: number;
  /** PERF-AUTH T9: refresh の応答をこの長さだけ遅らせる（ms。飛んでいる間に次の文書の要求が届くかを見る）。 */
  readonly refreshDelayMs?: number;
  /** DEF-340: `/p/` の画面に、選択肢で段が出るフォーム（画面ごとに作りが違う）を足す（操作さがしが同じ画面を読み込み直す。送信はアプリへの POST）。 */
  readonly stagedForms?: boolean;
  /** PERF-AUTH T9: 帰属と押下の画面（`ATTRIBUTION`）か、違反の画面（`VIOLATION`）を足す（`LANE_LOGIN_SCENE_PATHS`）。 */
  readonly scenes?: 'ATTRIBUTION' | 'VIOLATION';
}

/**
 * PERF-AUTH T9: 足す画面（`scenes`）。どれもサービスの `GET /api/items?from=<印>` か `POST /api/beacon?from=<印>` で、どこから送ったかを印にする。
 * - `frame`: 同じ Origin の子の frame が読む。`worker`: 専用の Worker が読む。`shared`: SharedWorker が読む。`beacon`: pagehide で beacon を送る。
 * - `poster`: 0.1 秒ごとに `POST /api/beacon?from=poster`（押下の期間に、別のタブの読み取りでない要求が止まるか）。
 * - `notice`: 通知の枠（閉じるボタン。押すと `window.open` のポップアップ）。
 * - `popup`: 読み込みの後に `window.open`（押下でないポップアップ＝違反）。
 */
export const LANE_LOGIN_SCENE_PATHS = Object.freeze({
  frame: '/p/frame', frameChild: '/frame-child', worker: '/p/worker', workerScript: '/worker.js', shared: '/p/shared', sharedScript: '/shared.js',
  beacon: '/p/beacon', poster: '/p/poster', notice: '/p/notice', popup: '/p/popup', popupTarget: '/popup-target', serviceBeacon: '/api/beacon',
  servicePoster: '/api/poster',
} as const);
const SCENE_PAGES: Readonly<Record<'ATTRIBUTION' | 'VIOLATION', readonly string[]>> = Object.freeze({
  ATTRIBUTION: [
    LANE_LOGIN_SCENE_PATHS.frame, LANE_LOGIN_SCENE_PATHS.worker, LANE_LOGIN_SCENE_PATHS.shared, LANE_LOGIN_SCENE_PATHS.beacon,
    LANE_LOGIN_SCENE_PATHS.poster, LANE_LOGIN_SCENE_PATHS.notice,
  ],
  VIOLATION: [LANE_LOGIN_SCENE_PATHS.popup],
});

/** 届いた要求。 */
export interface LaneLoginArrival {
  readonly at: number;
  readonly origin: 'app' | 'service';
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly preflight: boolean;
  /** 応答を返し終えた時刻（返す前は null）。 */
  readonly end: number | null;
}

export interface LaneLoginSite {
  readonly appOrigin: string;
  readonly serviceOrigin: string;
  readonly arrivals: readonly LaneLoginArrival[];
  /** 成功したログインの数。 */
  readonly logins: () => number;
  /** 系列の状態（`ALIVE`・`NEW_LOGIN`・`REUSE`）。 */
  readonly families: () => readonly string[];
  /** 鍵を回した数と、断った refresh の数。 */
  readonly rotations: () => number;
  readonly refusedRefreshes: () => number;
  /** 資格情報と発行した鍵（目印の検査だけに使う）。 */
  readonly secretValues: () => readonly string[];
  readonly credentials: { readonly username: string; readonly password: string };
  /** 方針と型を替え、系列・鍵・記録を空にする（Origin は同じ。続けて比べる Run の間に呼ぶ）。発行した鍵の一覧は残す（目印の検査に使う）。 */
  readonly reset: (options: LaneLoginSiteOptions) => void;
  readonly close: () => Promise<void>;
}

interface Family {
  revoked: boolean;
  revokedBy: string | null;
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

const cookieOf = (request: IncomingMessage, name: string): string => {
  const found = (request.headers.cookie ?? '').split(/;\s*/u).find((part) => part.startsWith(`${name}=`));
  return found === undefined ? '' : found.slice(name.length + 1);
};

/** 2 つの Origin のサイトを立てる。 */
export async function startLaneLoginSite(initial: LaneLoginSiteOptions): Promise<LaneLoginSite> {
  /** 今の方針と型（`reset` で替える。Origin を変えずに比べるため）。 */
  let options = initial;
  const startedAt = Date.now();
  const credentials = Object.freeze({ username: `user${randomBytes(6).toString('hex')}`, password: `pw${randomBytes(12).toString('hex')}` });
  const families = new Map<string, Family>();
  const refreshTokens = new Map<string, { readonly family: string; used: boolean }>();
  const accessTokens = new Map<string, { readonly family: string; readonly expiresAt: number }>();
  const sids = new Map<string, string>();
  const issued: string[] = [];
  const arrivals: LaneLoginArrival[] = [];
  let logins = 0;
  let rotations = 0;
  let refused = 0;
  const newId = (prefix: string): string => {
    const value = `${prefix}${randomBytes(12).toString('hex')}`;
    issued.push(value);
    return value;
  };
  const alive = (family: string | undefined): boolean => family !== undefined && families.get(family)?.revoked === false;
  const newFamily = (): string => {
    if (options.policy === 'single') {
      for (const family of families.values()) {
        if (!family.revoked) Object.assign(family, { revoked: true, revokedBy: 'NEW_LOGIN' });
      }
    }
    const id = newId('f');
    families.set(id, { revoked: false, revokedBy: null });
    logins += 1;
    return id;
  };
  const issue = (family: string): { readonly access_token: string; readonly refresh_token: string } => {
    const refresh = newId('r');
    refreshTokens.set(refresh, { family, used: false });
    const access = newId('a');
    accessTokens.set(access, { family, expiresAt: Date.now() + ACCESS_LIFETIME_MS });
    return { access_token: access, refresh_token: refresh };
  };
  const rotate = (refresh: string): ReturnType<typeof issue> | null => {
    const entry = refreshTokens.get(refresh);
    if (entry === undefined || !alive(entry.family)) {
      refused += 1;
      return null;
    }
    if (entry.used) {
      Object.assign(families.get(entry.family) ?? {}, { revoked: true, revokedBy: 'REUSE' });
      refused += 1;
      return null;
    }
    entry.used = true;
    rotations += 1;
    return issue(entry.family);
  };
  // 2 つのサーバの Origin は、立てた後に決まる（応答の本文と CORS のヘッダが読む）。
  const origins = { app: '', service: '' };
  const record = (origin: LaneLoginArrival['origin'], request: IncomingMessage, url: URL, response: ServerResponse): void => {
    const arrival: { -readonly [K in keyof LaneLoginArrival]: LaneLoginArrival[K] } = {
      at: Date.now() - startedAt, origin, method: request.method ?? '', path: url.pathname, search: url.search,
      preflight: request.method === 'OPTIONS' && request.headers['access-control-request-method'] !== undefined, end: null,
    };
    arrivals.push(arrival);
    response.once('finish', () => { arrival.end = Date.now() - startedAt; });
  };
  const send = (response: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void => {
    response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    response.end(body);
  };

  const appScript = (): string => `'use strict';
const V = ${JSON.stringify(options.variant)};
const SERVICE = ${JSON.stringify(origins.service)};
const KEY = ${JSON.stringify(STORAGE_ITEM)};
const lost = () => { localStorage.removeItem(KEY); location.replace(${JSON.stringify(LANE_LOGIN_PATHS.login)}); };
const mark = (s) => { const e = document.getElementById('state'); if (e !== null) e.dataset.state = s; };
const tokenUrl = (grant) => SERVICE + ${JSON.stringify(LANE_LOGIN_SERVICE_PATHS.token)} + '?grant_type=' + grant;
const go = document.getElementById(${JSON.stringify(LANE_LOGIN_FIELDS.submit.slice(1))});
if (go !== null) {
  go.addEventListener('click', async () => {
    const body = JSON.stringify({ user: document.getElementById('user').value, pass: document.getElementById('pass').value });
    const r = await fetch(tokenUrl(${JSON.stringify(LANE_LOGIN_GRANTS.password)}), { method: 'POST', credentials: 'include', headers: { 'content-type': 'text/plain' }, body }).catch(() => null);
    if (r === null || !r.ok) { document.getElementById('err').hidden = false; return; }
    const s = await r.json();
    localStorage.setItem(KEY, JSON.stringify(V === 'ls-rotate' || V === 'ls-locks' ? s : { signedIn: true }));
    location.replace(${JSON.stringify(LANE_LOGIN_PATHS.home)});
  });
} else {
  const more = document.getElementById('more');
  if (more !== null) more.addEventListener('click', () => { document.getElementById('detail').hidden = false; });
  void (async () => {
    const stored = localStorage.getItem(KEY);
    if (stored === null) { lost(); return; }
    let headers = {};
    const refreshStored = async () => {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (s === null) return null;
      const r = await fetch(tokenUrl(${JSON.stringify(LANE_LOGIN_GRANTS.refresh)}), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ refresh_token: s.refresh_token }) }).catch(() => null);
      if (r === null || !r.ok) return null;
      const next = await r.json();
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    };
    if (V === 'ls-rotate' || V === 'ls-locks') {
      let s = JSON.parse(stored);
      if (location.pathname.startsWith('/p/')) {
        // ls-locks: 同じ Origin のタブどうしで refresh を 1 つずつにし、鍵は lock の中で読み直す（使い終えた鍵を送らない）。
        s = V === 'ls-locks' ? await navigator.locks.request('fixture-refresh', refreshStored) : await refreshStored();
        if (s === null) { lost(); return; }
      }
      headers = { authorization: 'Bearer ' + s.access_token };
    } else if (V === 'cookie-rotate') {
      const r = await fetch(tokenUrl(${JSON.stringify(LANE_LOGIN_GRANTS.refresh)}), { method: 'POST', credentials: 'include', headers: { 'content-type': 'text/plain' }, body: '{}' }).catch(() => null);
      if (r === null || !r.ok) { lost(); return; }
      headers = { authorization: 'Bearer ' + (await r.json()).access_token };
    }
    const r = await fetch(SERVICE + ${JSON.stringify(LANE_LOGIN_SERVICE_PATHS.items)}, { credentials: 'include', headers }).catch(() => null);
    if (r !== null && r.status === 401) { lost(); return; }
    mark(r !== null && r.ok ? 'loaded' : 'error');
  })();
}
`;
  const S = LANE_LOGIN_SCENE_PATHS;
  const marked = (path: string, from: string): string => `${origins.service}${path}?from=${from}`;
  const sceneScript = (path: string): string => {
    const post = (from: string): string => `fetch(${JSON.stringify(marked(S.servicePoster, from))}, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' }).catch(() => null);`;
    switch (path) {
      case S.frame: return '';
      case S.worker: return `new Worker(${JSON.stringify(S.workerScript)});`;
      case S.shared: return `new SharedWorker(${JSON.stringify(S.sharedScript)}).port.start();`;
      case S.beacon: return `addEventListener('pagehide', () => { navigator.sendBeacon(${JSON.stringify(marked(S.serviceBeacon, 'beacon'))}, 'x'); });`;
      case S.poster: return `setInterval(() => { ${post('poster')} }, 100);`;
      case S.notice: return `document.getElementById('notice-close').addEventListener('click', () => { window.open(${JSON.stringify(S.popupTarget)}); document.getElementById('notice').remove(); });`;
      case S.popup: return `addEventListener('load', () => { setInterval(() => { window.open(${JSON.stringify(S.popupTarget)}); }, 100); });`;
      default: return '';
    }
  };
  const sceneMarkup = (path: string): string => {
    if (path === S.frame) return `<iframe src="${S.frameChild}" title="子の画面" width="300" height="80"></iframe>`;
    if (path !== S.notice) return '';
    return '<section id="notice" role="region" aria-labelledby="notice-title" aria-live="polite" style="position: fixed; top: 16px; right: 16px; width: 300px; height: 180px; background: #fdf; border: 1px solid #333;">'
      + '<header><h2 id="notice-title">お知らせ</h2><button type="button" id="notice-close" aria-label="お知らせを閉じる">×</button></header><p>一般のお知らせの文です。</p></section>';
  };
  const sceneLinks = (): readonly string[] => (options.scenes === undefined ? [] : SCENE_PAGES[options.scenes]);
  const stagedForm = (path: string): string => {
    const index = (LANE_LOGIN_PATHS.pages as readonly string[]).indexOf(path);
    if (options.stagedForms !== true || index < 0) return '';
    const extra = Array.from({ length: index }, (_value, number) => `<label>補足 ${String(number)} <input name="extra${String(number)}" type="text"></label>`).join('');
    const send = `fetch('${path}/api/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});`;
    return `<form id="f" onsubmit="return false"><label>種別 <select name="kind" id="kind"><option value="">選んでください</option><option value="person">個人</option>`
      + `<option value="corp">法人</option></select></label>${extra}<button type="button" id="send">送信</button></form><div id="corpHost"></div><script>{`
      + `const kind = document.getElementById('kind'); const host = document.getElementById('corpHost');`
      + `kind.addEventListener('change', () => { if (kind.value !== 'corp') { host.innerHTML = ''; return; }`
      + `host.innerHTML = '<h2>法人の情報</h2><form onsubmit="return false"><label>会社名 <input name="company" type="text"></label>${extra}<button type="button" id="reg">登録</button></form>';`
      + `document.getElementById('reg').addEventListener('click', () => { ${send} }); });`
      + `document.getElementById('send').addEventListener('click', () => { ${send} }); }</script>`;
  };
  const pageOf = (path: string): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${path}</title><link rel="icon" href="data:,">`
    + `<script src="${LANE_LOGIN_PATHS.script}" defer></script></head><body><nav>`
    + [LANE_LOGIN_PATHS.home, ...LANE_LOGIN_PATHS.pages, ...sceneLinks()].map((link) => `<a href="${link}">${link}</a>`).join(' ')
    + `</nav><main><h1>${path}</h1><table><tr><th>番号</th><th>名前</th></tr><tr><td>1</td><td>一</td></tr><tr><td>2</td><td>二</td></tr></table>`
    + '<button type="button" id="more">詳しく見る</button><p id="detail" hidden>詳しい説明</p>'
    + `<p id="state" data-state="loading">読み込み中</p>${sceneMarkup(path)}${stagedForm(path)}</main>`
    + `${sceneLinks().includes(path) ? `<script>${sceneScript(path)}</script>` : ''}</body></html>`;
  const workerScript = (from: string): string => (from === 'shared'
    ? `onconnect = (event) => { event.ports[0].start(); fetch(${JSON.stringify(marked(LANE_LOGIN_SERVICE_PATHS.items, 'shared'))}, { credentials: 'include' }).catch(() => null); };`
    : `fetch(${JSON.stringify(marked(LANE_LOGIN_SERVICE_PATHS.items, from))}, { credentials: 'include' }).catch(() => null);`);
  const frameChild = (): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>子</title></head><body><p>子の画面</p>'
    + `<script>${workerScript('frame')}</script></body></html>`;
  const loginPage = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>ログイン</title><link rel="icon" href="data:,">'
    + `<script src="${LANE_LOGIN_PATHS.script}" defer></script></head><body><main><h1>ログイン</h1>`
    + '<label>ID <input id="user" name="user" autocomplete="username"></label>'
    + '<label>パスワード <input id="pass" name="pass" type="password" autocomplete="current-password"></label>'
    + '<button type="button" id="go">ログイン</button><p id="err" hidden>違います</p></main></body></html>';

  const appHandler = (request: IncomingMessage, response: ServerResponse): void => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      record('app', request, url, response);
      await readBody(request);
      if (request.method !== 'GET') { send(response, 404, 'text/plain', ''); return; }
      if (url.pathname === LANE_LOGIN_PATHS.login) { send(response, 200, 'text/html; charset=utf-8', loginPage); return; }
      if (url.pathname === LANE_LOGIN_PATHS.script) { send(response, 200, 'text/javascript', appScript()); return; }
      if (options.scenes !== undefined) {
        if (url.pathname === S.workerScript || url.pathname === S.sharedScript) {
          send(response, 200, 'text/javascript', workerScript(url.pathname === S.sharedScript ? 'shared' : 'worker'));
          return;
        }
        if (url.pathname === S.frameChild) { send(response, 200, 'text/html; charset=utf-8', frameChild()); return; }
        if (url.pathname === S.popupTarget) { send(response, 200, 'text/html; charset=utf-8', '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>別の窓</title></head><body><p>別の窓</p></body></html>'); return; }
      }
      if (url.pathname === LANE_LOGIN_PATHS.home || (LANE_LOGIN_PATHS.pages as readonly string[]).includes(url.pathname)
        || sceneLinks().includes(url.pathname)) {
        if (options.variant === 'cookie-sid' && !alive(sids.get(cookieOf(request, 'sid')))) {
          send(response, 302, 'text/plain', '', { location: LANE_LOGIN_PATHS.login });
          return;
        }
        send(response, 200, 'text/html; charset=utf-8', pageOf(url.pathname));
        return;
      }
      send(response, 404, 'text/plain', '');
    })();
  };

  const serviceHandler = (request: IncomingMessage, response: ServerResponse): void => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      record('service', request, url, response);
      const text = await readBody(request);
      const cors = {
        'access-control-allow-origin': origins.app, 'access-control-allow-credentials': 'true',
        'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST',
      };
      if (request.method === 'OPTIONS') { send(response, 204, 'text/plain', '', cors); return; }
      if ((url.pathname === LANE_LOGIN_SCENE_PATHS.serviceBeacon || url.pathname === LANE_LOGIN_SCENE_PATHS.servicePoster) && request.method === 'POST') { send(response, 204, 'text/plain', '', cors); return; }
      if (url.pathname === LANE_LOGIN_SERVICE_PATHS.token && request.method === 'POST') {
        let body: Record<string, unknown> = {};
        try { body = JSON.parse(text) as Record<string, unknown>; } catch { body = {}; }
        const grant = url.searchParams.get('grant_type');
        if (grant === LANE_LOGIN_GRANTS.password) {
          const refused = options.failLoginAfter !== undefined && logins >= options.failLoginAfter;
          if (refused || body['user'] !== credentials.username || body['pass'] !== credentials.password) {
            send(response, 400, 'application/json', '{"error":"invalid_grant"}', cors);
            return;
          }
          const family = newFamily();
          const tokens = issue(family);
          if (options.variant === 'cookie-sid') {
            const sid = newId('s');
            sids.set(sid, family);
            send(response, 200, 'application/json', '{}', { ...cors, 'set-cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
          } else if (options.variant === 'cookie-rotate') {
            send(response, 200, 'application/json', '{}', { ...cors, 'set-cookie': `rt=${tokens.refresh_token}; Path=/; HttpOnly; SameSite=Lax` });
          } else {
            send(response, 200, 'application/json', JSON.stringify(tokens), cors);
          }
          return;
        }
        if (grant === LANE_LOGIN_GRANTS.refresh) {
          const rotated = rotate(options.variant === 'cookie-rotate' ? cookieOf(request, 'rt') : String(body['refresh_token'] ?? ''));
          if (options.refreshDelayMs !== undefined) await wait(options.refreshDelayMs);
          if (rotated === null) { send(response, options.variant === 'cookie-rotate' ? 401 : 400, 'application/json', '{}', cors); return; }
          if (options.variant === 'cookie-rotate') {
            send(response, 200, 'application/json', JSON.stringify({ access_token: rotated.access_token }),
              { ...cors, 'set-cookie': `rt=${rotated.refresh_token}; Path=/; HttpOnly; SameSite=Lax` });
          } else {
            send(response, 200, 'application/json', JSON.stringify(rotated), cors);
          }
          return;
        }
        send(response, 400, 'application/json', '{}', cors);
        return;
      }
      if (url.pathname === LANE_LOGIN_SERVICE_PATHS.items && request.method === 'GET') {
        if (options.variant === 'cookie-sid') {
          send(response, alive(sids.get(cookieOf(request, 'sid'))) ? 200 : 401, 'application/json', '[1,2]', cors);
          return;
        }
        const access = accessTokens.get((request.headers.authorization ?? '').replace(/^Bearer /u, ''));
        const valid = access !== undefined && access.expiresAt >= Date.now() && (options.accessOnlyExpiry === true || alive(access.family));
        send(response, valid ? 200 : 401, 'application/json', '[1,2]', cors);
        return;
      }
      send(response, 404, 'text/plain', '', cors);
    })();
  };

  const app: LoopbackHttpServer = await startLoopbackHttpServer(appHandler);
  const service: LoopbackHttpServer = await startLoopbackHttpServer(serviceHandler);
  origins.app = app.origin;
  origins.service = service.origin;
  return {
    appOrigin: app.origin,
    serviceOrigin: service.origin,
    arrivals,
    logins: () => logins,
    families: () => [...families.values()].map((family) => family.revokedBy ?? 'ALIVE'),
    rotations: () => rotations,
    refusedRefreshes: () => refused,
    secretValues: () => [credentials.username, credentials.password, ...issued],
    credentials,
    reset: (next) => {
      options = next;
      for (const table of [families, refreshTokens, accessTokens, sids]) table.clear();
      arrivals.length = 0;
      logins = 0;
      rotations = 0;
      refused = 0;
    },
    close: async () => {
      await app.close();
      await service.close();
    },
  };
}
