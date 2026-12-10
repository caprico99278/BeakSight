// DEF-379（設計書 `doc/design/2026-12-01-beaksight-def-379-trail-verification-design.md`）: 本物の factory・Guard・Page Auditor・Run Coordinator で、押し直しの照合を見る。
// - 独立の部品と、時間で出る帯・番号の変わる帯のある画面: 再現しない押し直しが 0（今までの照合と、読み込み・証拠を比べる）。
// - 次の読み込みから振る舞いが変わる画面: 別の状態の同じ名前の候補を、開いた状態の中の候補として押さない。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { oncePerKey } from '../helpers/once-per-key.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { PRODUCTION_OBSERVATION_WINDOWS, type ObservationWindows } from '../../src/core/observation-windows.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 真なら、押した後の事実を渡さない（今までの照合だけ）。 */
const earlier = vi.hoisted(() => ({ only: false }));
vi.mock('../../src/interaction/isolated-auditor.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/isolated-auditor.js')>();
  return {
    ...actual,
    auditInteraction: ({ trailFacts, ...input }: Parameters<typeof actual.auditInteraction>[0]) =>
      actual.auditInteraction({ ...input, ...(earlier.only || trailFacts === undefined ? {} : { trailFacts }) }),
  };
});

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 50;
const shell = (body: string, script: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>部品</title></head>'
  + `<body><main><h1>部品</h1>${body}</main><script>document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;${script}});</script></body></html>`;
const times = (count: number, of: (index: number) => string): string => Array.from({ length: count }, (_, index) => of(index + 1)).join('');
const dialogOf = (heading: string, label: string): string => `<div role="dialog" aria-modal="true" aria-label="${label}" style="position:fixed;inset:0;background:#fff"><h2>${heading}</h2><button type="button">中の操作</button></div>`;

/** 選ぶ項目・同じ名前の開閉・小窓のボタン。 */
const PARTS = shell(
  `<div role="tablist" aria-label="項目">${times(2, (index) => `<button type="button" role="tab" class="item" aria-selected="false">項目 ${String(index)}</button>`)}</div><div id="panel"></div>`
  + times(2, (index) => `<p>本文 ${String(index)}</p><button type="button" class="more" data-name="操作 ${String(index)}">続きを読む</button><div></div>`)
  + '<details><summary>詳しく</summary><button type="button">詳しくの操作</button></details>'
  + '<button type="button" class="flip">切り替え</button><div id="flip"></div>'
  + '<button type="button" class="open">拡大</button><div id="dialogs"></div>',
  `if(b.matches(".item")){for(const other of document.querySelectorAll(".item"))other.setAttribute("aria-selected",String(other===b));
    document.getElementById("panel").innerHTML='<h2>区画</h2><button type="button">'+b.textContent+' の操作</button>';}
  else if(b.matches(".more")){const on=b.textContent==="続きを読む";b.textContent=on?"閉じる":"続きを読む";b.nextElementSibling.innerHTML=on?'<button type="button">'+b.dataset.name+'</button>':'';}
  else if(b.matches(".flip")){b.classList.toggle("opened");document.getElementById("flip").innerHTML='<button type="button">切り替えの操作</button>';}
  else if(b.matches(".open")){document.getElementById("dialogs").innerHTML='${dialogOf('拡大の窓', '小窓')}';}`,
);
/** 同じ部品を、区画（section）で囲んだもの。 */
const REGIONS = PARTS.replace('<main><h1>部品</h1>', '<main><h1>部品</h1><section>').replace('</main>', '</section></main>');
/** 読み込みごとに番号の変わる帯（先頭。番号はサーバの読み込みの数）と、読み込みの後に時間で出る帯（末尾）。 */
const withBands = (page: string, load: number): string => page
  .replace('<main>', `<div><button type="button">お知らせ ${String(load)}</button></div><main>`)
  .replace('</body>', '<script>setTimeout(()=>{const band=document.createElement("div");band.innerHTML=\'<p>帯</p><input type="checkbox" aria-label="帯の欄" name="band">\';document.body.prepend(band);},900);</script></body>');

/** 次の読み込みから振る舞いが変わる画面（1 回目の押下は `opens`、後の読み込みの押下は `later`。どちらも同じ名前の「中の操作」が現れる）。 */
const CHANGING: Readonly<Record<string, { readonly opens: string; readonly later: string; readonly why: string }>> = {
  '/closed': { opens: 'b.setAttribute("aria-expanded","true");show();', later: 'show();', why: 'FACTS_DIFFER ariaExpanded' },
  '/window': { opens: `out.innerHTML='${dialogOf('編集', '')}';`, later: `out.innerHTML='${dialogOf('通知', '')}';`, why: 'WINDOWS_DIFFER' },
  '/rebuilt': {
    opens: 'b.setAttribute("aria-expanded","true");show();', later: 'b.setAttribute("aria-expanded","true");b.replaceWith(b.cloneNode(true));show();', why: 'PRESSED_ELEMENT_LOST',
  },
  '/moved': { opens: 'b.setAttribute("aria-expanded","true");show();', later: 'b.setAttribute("aria-expanded","true");history.pushState(null,"","/moved/other");show();', why: 'LOCATION_DIFFERS' },
};
// 画面全体の照合では再現しないように番号の変わるボタンを置き、区画は同じにして、押下ごとの照合だけで落とす。
const changingPage = (path: string, load: number, pressed: boolean): string => shell(
  `<button type="button">お知らせ ${String(load)}</button><button type="button" id="o" aria-expanded="false">開く</button><section id="out"></section>`,
  `if(b.id!=="o")return;fetch("/pressed?of=${path.slice(1)}");const out=document.getElementById("out");const show=()=>{out.innerHTML='<h2>中</h2><button type="button">中の操作</button>';};`
  + `${(pressed ? CHANGING[path]?.later : CHANGING[path]?.opens) ?? ''}`);

/** REV-379 の画面（`kept` は、後の読み込みでも同じ状態で、今までの照合で確かめられるもの）。 */
const INNER = '<button type="button">中の操作</button>';
const put = (html: string): string => `out.innerHTML=${JSON.stringify(html)};`;
const modalOf = (inner: string, attributes = ''): string => `<div role="dialog" aria-modal="true" ${attributes} style="position:fixed;inset:0;background:#fff">${inner}${INNER}</div>`;
const EXPAND = 'b.setAttribute("aria-expanded","true");';
const EDIT = `<h2>編集</h2>${INNER}`;
const OTHER = `<h3>通知</h3><h4>別</h4><input name="zzz" aria-label="q">${INNER}<button type="button">別の操作</button>`;
const REVIEW: Readonly<Record<string, { readonly pre?: (later: boolean) => string; readonly opens: string; readonly later: string; readonly kept?: true }>> = {
  '/panel': { opens: EXPAND + put(EDIT), later: EXPAND + put(OTHER) },
  '/query': { opens: `${EXPAND}history.pushState(null,"","?view=edit");${put(EDIT)}`, later: `${EXPAND}history.pushState(null,"","?view=list");${put(OTHER)}` },
  '/modal-noheading': { opens: put(modalOf('<div>編集</div>')), later: put(modalOf('<div>通知</div><input name="zzz" aria-label="q"><button type="button">別の操作</button>')) },
  '/labelledby': { opens: put(modalOf('<div id="w">編集</div>', 'aria-labelledby="w"')), later: put(modalOf('<div id="w">通知</div><input name="zzz" aria-label="q">', 'aria-labelledby="w"')) },
  '/hoverclass': { pre: () => 'o.addEventListener("mouseenter",()=>o.classList.add("lit"));', opens: `b.classList.add("open");${put(EDIT)}`, later: put(OTHER) },
  '/toast': {
    pre: (later) => (later ? '' : 'setTimeout(()=>{const d=document.createElement("div");d.setAttribute("role","dialog");d.textContent="知らせ";document.body.append(d);},10);'),
    opens: EXPAND + put(EDIT), later: EXPAND + put(EDIT), kept: true,
  },
  '/randheading': { opens: put(modalOf('<h2>今日の一言 春</h2>')), later: put(modalOf('<h2>今日の一言 秋</h2>')), kept: true },
};
const reviewPage = (path: string, pressed: boolean): string => {
  const { pre, opens, later } = REVIEW[path] ?? { opens: '', later: '' };
  return '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>部品</title></head><body><main><h1>部品</h1>'
    + `<button type="button" id="o">開く</button><div id="out"></div></main><script>const o=document.getElementById("o"),out=document.getElementById("out");${pre?.(pressed) ?? ''}`
    + 'document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;if(b.textContent==="中の操作"){fetch("/pressed?inner");return;}'
    + `if(b.id!=="o")return;fetch("/pressed?of=${path.slice(1)}");${pressed ? later : opens}});</script></body></html>`;
};

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    const pressed = requests.some((other) => other.url === `/pressed?of=${url.slice(1)}`);
    const body = url === '/parts' ? PARTS
      : url === '/bands' ? withBands(PARTS, requests.length)
      : url === '/regions' ? REGIONS
      : url === '/region-bands' ? withBands(REGIONS, requests.length)
        : CHANGING[url] !== undefined ? changingPage(url, requests.length, pressed) : REVIEW[url] !== undefined ? reviewPage(url, pressed) : null;
    response.writeHead(body === null && !url.startsWith('/pressed') ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? '');
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-trail-verification-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

/**
 * T05: 時間で出る帯（読み込みの 900ms 後）の画面は、帯が押し直しの落ち着きの中に入る長さで作ってある（押した後の落ち着きが本番の静まり 500ms のとき）。
 * この画面だけ、落ち着きの待ちを本番の値にする（ほかの短い窓はそのまま）。
 */
const BAND_WINDOWS: ObservationWindows = Object.freeze({ ...TEST_SHORT_AUDIT_OBSERVATION_WINDOWS, pageSettle: PRODUCTION_OBSERVATION_WINDOWS.pageSettle });

async function runOf(path: string, { parallelism = 1, name = 'now' }: { readonly parallelism?: number; readonly name?: 'now' | 'earlier' } = {}) {
  requests = [];
  earlier.only = name === 'earlier';
  const config = createTestConfig(server.origin, path, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, accessibility: false, interactions: true },
    output: { directory: join(workDirectory, `${name}-${path.slice(1)}-${String(parallelism)}`) },
  });
  const result = await new RunCoordinator({
    observationWindows: path === '/bands' || path === '/region-bands' ? BAND_WINDOWS : TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config, launchBrowser: launcher.launcher, createSafetyLedger: () => new SafetyLedger(), clock: SYSTEM_CLOCK, 
    outputDirectory: config.output.directory, pageWorkParallelism: parallelism,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  expect(result.run.safety.invariantViolationCount).toBe(0);
  const interactions = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : [])));
  const nested = interactions.filter(({ pressTrail }) => pressTrail !== undefined);
  const lost = nested.filter(({ reason }) => reason === 'TRAIL_NOT_REPRODUCED').map(({ reasonDetail }) => reasonDetail);
  const documents = requests.filter(({ url }) => url === path).length;
  console.info(`[DEF-379] ${name} ${path} P${String(parallelism)}: documents ${String(documents)}, nested ${String(nested.length)}, lost ${JSON.stringify(lost)}\n  `
    + nested.map(({ pressTrail, evidence, reason }) => `${String(pressTrail?.length)} ${evidence.before?.accessibleName ?? ''} ${reason}`).join('\n  '));
  const changing = nested.filter(({ evidence }) => evidence.before?.accessibleName.startsWith('お知らせ') === true).map(({ candidateId }) => candidateId);
  return { documents, nested, lost, changing, meaning: runMeaningOf({ result, pages }) };
}

/** T03: 同じ画面の今の P=1 の Run は 1 回だけ流し、その画面の場面と 2 本のレーンの比べで使い回す（同じ設定。読み込みの数で変わるのは /bands と /region-bands だけ）。 */
const serialOf = oncePerKey((path: '/regions') => runOf(path));

describe('DEF-379: the opened state of a screen with parts that appear in time', () => {
  it('reproduces every trail, also the ones that change only a class or a details element', async () => {
    const before = await runOf('/region-bands', { name: 'earlier' });
    const now = await runOf('/region-bands');
    expect(before.lost.length).toBeGreaterThan(0);
    // 再現しないのは、読み込みごとに名前の番号が変わる物そのもの（同じ物と見分けられない）だけ。
    expect(now.nested.filter(({ reason }) => reason === 'TRAIL_NOT_REPRODUCED').map(({ candidateId }) => candidateId).filter((id) => !now.changing.includes(id))).toEqual([]);
    expect([...new Set(now.lost)]).toEqual(['TARGET_MISSING']);
    // 帯のない画面と同じ候補を、開いた状態の中で確かめ終える。
    const plain = await serialOf('/regions');
    const checkedOf = (run: typeof now) => run.nested.filter(({ evidence }) => evidence.before?.accessibleName.startsWith('お知らせ') !== true)
      .map(({ pressTrail, evidence, reason }) => `${String(pressTrail?.length)} ${evidence.before?.accessibleName ?? ''} ${reason}`).sort();
    expect(plain.lost).toEqual([]);
    expect(checkedOf(now)).toEqual(expect.arrayContaining(checkedOf(plain)));
  });

  it('checks in the window only, when the parts have no region around them (the whole screen differs)', async () => {
    const { nested } = await runOf('/bands');
    expect(nested.filter(({ reason }) => reason !== 'TRAIL_NOT_REPRODUCED' && reason !== 'NOT_VISIBLE').map(({ evidence }) => evidence.before?.accessibleName)).toEqual(['中の操作']);
  });

  it('records the same with two lanes', async () => {
    const serial = await serialOf('/regions');
    const parallel = await runOf('/regions', { parallelism: 2 });
    expect(compareRunMeanings(serial.meaning, parallel.meaning).differences).toEqual([]);
    expect(parallel.documents).toBe(serial.documents);
  });
});

describe('DEF-379: a screen that opens another state in the next load', () => {
  it.each(Object.entries(CHANGING).map(([path, { why }]) => ({ path, why })))('does not press the candidate of another state on $path', async ({ path, why }) => {
    const { nested } = await runOf(path);
    // 番号の変わるボタンと、押したボタン自身のほか（中の操作）。
    const target = nested.filter(({ evidence }) => evidence.before?.accessibleName === '中の操作');
    expect(target.length).toBeGreaterThan(0);
    expect(requests.filter(({ url }) => url === '/pressed?inner')).toEqual([]);
    expect(target.map(({ reason, reasonDetail }) => [reason, reasonDetail?.includes(`press 1/1 ${why}`)])).toEqual(target.map(() => ['TRAIL_NOT_REPRODUCED', true]));
  });
});

describe('REV-379: a screen that opens another part in the next load', () => {
  it.each(Object.entries(REVIEW).map(([path, { kept }]) => ({ path, kept: kept === true })))('presses the candidate of the recorded state only on $path', async ({ path, kept }) => {
    const { nested } = await runOf(path);
    const target = nested.filter(({ evidence }) => evidence.before?.accessibleName === '中の操作');
    expect(target.map(({ reason }) => reason)).toEqual([kept ? 'NO_OBSERVABLE_CHANGE' : 'TRAIL_NOT_REPRODUCED']);
    expect(requests.some(({ url }) => url === '/pressed?inner')).toBe(kept);
  });
});
