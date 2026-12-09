// DEF-374 の 5・6 章（REV-374 の I-1・I-2）: 本物の factory・Guard・Page Auditor・Run Coordinator で、2 回押して初めて届く物・選んでから進む先・送った頁の先が
// 失われないことを見る（画面はレビューの fixture）。画像のない `alt` と読み込めない画像は、その先の状態だけにある（どの状態で出たかも見る）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 選んで操作する小窓の、選択肢と操作。 */
const CHOICES = '甲乙丙';
const OPERATIONS = '子丑';
const BROKEN_IMAGE = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
const shell = (body: string, script: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>x</title></head>'
  + `<body><main><h1>x</h1>${body}</main><script>document.addEventListener("click",({target})=>{const b=target.closest("button"); if(!b)return; ${script}});</script></body></html>`;
const windowOf = (label: string, body: string): string => `<div role="dialog" aria-modal="true" aria-label="${label}" style="position:fixed;inset:0;background:#fff">${body}</div>`;
const OPENER = (name: string): string => `<button type="button" id="f">${name}</button><div id="dl"></div>`;
/** 頁を送ると、同じ「詳細」のまま行の文だけが替わる。 */
const DETAIL = (image: string): string => `b.setAttribute("aria-expanded","true");const p=window.p||1;const i=[...document.querySelectorAll(".d")].indexOf(b);const n="甲乙丙丁"[(p-1)*2+i];`
  + `document.getElementById("x").innerHTML='<h3>品の詳細 '+n+'</h3>'+${image}+'<button type="button">品の操作 '+n+'</button>';`;
const ROWS = '<p class="r">品 1</p><button type="button" class="d">詳細</button><p class="r">品 2</p><button type="button" class="d">詳細</button><div id="x"></div><button type="button" id="nx">次の頁</button>';

const CHOICE_BUTTONS = '<button type="button" class="c" data-n="条件甲">条件甲</button><button type="button" class="c" data-n="条件乙">条件乙</button>';
const APPLY = '<button type="button" id="ap">この条件で見る</button><div id="fr"></div>';
/** 選んでから「この条件で見る」と、選んだ物の結果が出る小窓（2 回目のレビュー）。 */
const filterOf = (inner: string, chosen = '', background = ''): string => `${shell(OPENER('絞り込み') + background, `if(b.id==="f"){window.c="";document.getElementById("dl").innerHTML='${windowOf('絞り込み', `<h2>条件</h2>${inner}`)}';}
    else if(b.matches(".c")){window.c=b.dataset.n;b.textContent=window.c+"（選択中）";${chosen}}
    else if(b.id==="ap"){b.setAttribute("aria-expanded","true");document.getElementById("fr").innerHTML='<h2>結果 '+(window.c||"全部")+'</h2>'+(window.c?'${BROKEN_IMAGE}':'')+'<button type="button">結果の操作 '+window.c+'</button>';}`)}`;
/** 開閉の中に、押すと名前の変わる札が 1 つずつ現れる小窓（2 回目のレビューの /drawerN）。 */
const drawerOf = (count: number): string => shell(OPENER('絞り込み'), `if(b.id==="f"){document.getElementById("dl").innerHTML='${windowOf('絞り込み',
  `<h2>絞り込み</h2>${[...'甲乙丙丁'].slice(0, count).map((name) => `<div><button type="button" class="h" aria-expanded="false">区分${name}</button><div class="p"></div></div>`).join('')}`)}';}
    else if(b.matches(".h")){const o=b.getAttribute("aria-expanded")==="true";b.setAttribute("aria-expanded",String(!o));b.nextElementSibling.innerHTML=o?"":'<button type="button" class="k">札'+b.textContent+'</button>';}
    else if(b.matches(".k")){b.textContent=b.textContent.endsWith("（選択中）")?b.textContent.replace("（選択中）",""):b.textContent+"（選択中）";}`);

const PAGES: Readonly<Record<string, string>> = {
  '/radiogroup': filterOf(`<div role="radiogroup" aria-label="条件の組">${CHOICE_BUTTONS}</div>${APPLY}`),
  '/clearchip': filterOf(`${CHOICE_BUTTONS}${APPLY}<p id="chips"></p>`, `document.getElementById("chips").innerHTML='<button type="button" class="x">選んだ条件を外す</button>';`),
  '/ticker': filterOf(CHOICE_BUTTONS + APPLY, '', '<div id="cr"></div><script>setInterval(()=>{document.getElementById("cr").innerHTML="<button type=button>お知らせ</button>"},300)</script>'),
  '/drawer2': drawerOf(2),
  '/accordion': shell('<button type="button" id="o">外を開く</button><div id="op" style="height:0;overflow:hidden"><button type="button" id="i">内を開く</button>'
    + '<div id="ip" style="height:0;overflow:hidden"><button type="button" id="b">奥の操作</button></div></div><div id="out"></div>',
  `if(b.id==="o"){document.getElementById("op").style.height="auto"; b.textContent="外を閉じる";} else if(b.id==="i"){document.getElementById("ip").style.height="auto"; b.textContent="内を閉じる";}
    else if(b.id==="b"){b.setAttribute("aria-expanded","true");document.getElementById("out").innerHTML='<h2>証拠</h2>${BROKEN_IMAGE}<button type="button">証拠の操作</button>';}`),
  '/filter': shell(OPENER('絞り込み'), `if(b.id==="f"){window.c="";document.getElementById("dl").innerHTML='${windowOf('絞り込み',
    '<h2>条件</h2><button type="button" class="c">条件甲</button><button type="button" class="c">条件乙</button><button type="button" id="ap">この条件で見る</button><div id="fr"></div>')}';}
    else if(b.matches(".c")){window.c=b.textContent;b.textContent=window.c+"（選択中）";}
    else if(b.id==="ap"){b.setAttribute("aria-expanded","true");document.getElementById("fr").innerHTML='<h2>結果 '+(window.c||"全部")+'</h2>'+(window.c?'${BROKEN_IMAGE}':'')+'<button type="button">結果の操作 '+window.c+'</button>';}`),
  '/pager': shell(OPENER('一覧'), `if(b.id==="f"){window.p=1;document.getElementById("dl").innerHTML='${windowOf('一覧', `<h2>頁甲</h2>${ROWS}`)}';}
    else if(b.id==="nx"){window.p=2;b.textContent="終わり";document.querySelector("#dl h2").textContent="頁乙";document.querySelectorAll(".r").forEach((r,i)=>{r.textContent="品 "+(3+i)});}
    else if(b.matches(".d")){${DETAIL(`(p===2?'${BROKEN_IMAGE}':'')`)}}`),
  '/rows': shell(`<h2 id="h">頁甲</h2>${ROWS}`, `if(b.id==="nx"){window.p=2;b.textContent="終わり";document.getElementById("h").textContent="頁乙";document.querySelectorAll(".d")[1].remove();
    document.querySelectorAll(".r")[1].remove();document.querySelector(".r").textContent="品 3";} else if(b.matches(".d")){${DETAIL("''")}}`),
  '/wizard': shell(OPENER('申し込みの窓'), `if(b.id==="f"){window.c="";document.getElementById("dl").innerHTML='${windowOf('窓',
    '<h2>選ぶ</h2><button type="button" class="c">型甲</button><button type="button" class="c">型乙</button><button type="button" id="nx">次へ進む</button><div id="st"></div>')}';}
    else if(b.matches(".c")){window.c=b.textContent;b.textContent=window.c+" 選択";}
    else if(b.id==="nx"){b.setAttribute("aria-expanded","true");document.getElementById("st").innerHTML=window.c===""?'<h2>選んでください</h2>':'<h2>段 '+window.c+'</h2><button type="button">段の操作 '+window.c+'</button>';}`),
  '/grid': shell(OPENER('選ぶ窓'), `if(b.id==="f"){document.getElementById("dl").innerHTML='${windowOf('選ぶ窓',
    `<h2>選ぶ</h2>${[...CHOICES].map((name) => `<button type="button" class="c">型${name}</button>`).join('')}${[...OPERATIONS].map((name, at) => `<button type="button" class="p${String(at)}">操作${name}</button>`).join('')}<div id="st"></div>`)}';}
    else if(b.matches(".c")){b.textContent=b.textContent.replace(/ 選択$/,"")+(b.textContent.endsWith(" 選択")?"":" 選択");}
    else if(b.closest("[role=dialog]")&&!b.closest("#st")){const on=[...document.querySelectorAll(".c")].filter((c)=>c.textContent.endsWith(" 選択")).map((c)=>c.textContent[1]).join("");
      document.getElementById("st").innerHTML='<button type="button">先'+b.textContent+on+'</button>';b.setAttribute("aria-expanded","true");}`),
};
/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 50;

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    response.writeHead(PAGES[url] === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGES[url] ?? '');
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-review-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runOf(path: string, parallelism = 1) {
  requests = [];
  const config = createTestConfig(server.origin, path, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, accessibility: true, interactions: true },
    output: { directory: join(workDirectory, `${path.slice(1)}-${String(parallelism)}`) },
  });
  const startedAt = performance.now();
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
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
  const lines = interactions.map(({ pressTrail, evidence, reason, openedState }) =>
    `${String(pressTrail?.length ?? 0)} ${evidence.before?.accessibleName ?? ''} ${reason} ${openedState?.status ?? ''}`.trimEnd());
  const documents = requests.filter(({ url }) => url === path).length;
  const audited = lines.filter((line) => line.endsWith(' AUDITED')).length;
  console.info(`[DEF-374] ${path} P${String(parallelism)}: documents ${String(documents)}, ${String(Math.round((performance.now() - startedAt) / 1_000))} s, opened ${String(audited)}\n  ${lines.join('\n  ')}`);
  return {
    documents,
    lines,
    /** 画像のない `alt` が出た状態の ID（開いた状態の番号つき）。 */
    imageStates: [...new Set(pages.flatMap(({ evidence }) => evidence.flatMap((record) => (
      record.type === 'accessibility' && record.capture?.phase === 'opened-state' && JSON.stringify(record.payload).includes('image-alt') ? [record.capture.stateId] : []))))].length,
    findings: [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId }) => ruleId)))].sort(),
    meaning: runMeaningOf({ result, pages }),
  };
}

/** T03: 同じ画面の P=1 の Run は 1 回だけ流し、その画面の場面と 2 本のレーンの比べで使い回す（同じサーバ・同じ設定。サーバは状態を持たない）。 */
const serialOf = oncePerKey((path: string) => runOf(path));

const VERIFIED = 'OBSERVABLE_STATE_CHANGED AUDITED';
describe('REV-374: the states only a second press reaches', () => {
  it.each([
    { path: '/accordion', reached: [`2 奥の操作 ${VERIFIED}`], images: true },
    { path: '/filter', reached: [`2 この条件で見る ${VERIFIED}`, '3 結果の操作 条件甲 NO_OBSERVABLE_CHANGE', '3 結果の操作 条件乙 NO_OBSERVABLE_CHANGE'], images: true },
    { path: '/pager', reached: [`2 詳細 ${VERIFIED}`, '3 品の操作 丙 NO_OBSERVABLE_CHANGE', '3 品の操作 丁 NO_OBSERVABLE_CHANGE'], images: true },
    { path: '/rows', reached: [`1 詳細 ${VERIFIED}`, '2 品の操作 丙 NO_OBSERVABLE_CHANGE'], images: false },
    { path: '/wizard', reached: [`2 次へ進む ${VERIFIED}`, '3 段の操作 型甲 NO_OBSERVABLE_CHANGE', '3 段の操作 型乙 NO_OBSERVABLE_CHANGE'], images: false },
    ...['/radiogroup', '/clearchip', '/ticker'].map((path) => (
      { path, reached: [`2 この条件で見る ${VERIFIED}`, '3 結果の操作 条件甲 NO_OBSERVABLE_CHANGE', '3 結果の操作 条件乙 NO_OBSERVABLE_CHANGE'], images: true })),
  ])('keeps them on $path',async ({ path, reached, images }) => {
    const run = await serialOf(path);
    expect(run.lines).toEqual(expect.arrayContaining(reached));
    if (images) {
      expect(run.findings).toEqual(expect.arrayContaining(['A11Y_IMAGE_ALT', 'IMAGE_LOAD_FAILED']));
    }
    expect(run.imageStates > 0).toBe(images);
  });

  it('presses the same with two lanes', async () => {
    const serial = await serialOf('/wizard');
    const parallel = await runOf('/wizard', 2);
    expect(compareRunMeanings(serial.meaning, parallel.meaning).differences).toEqual([]);
    expect(parallel.documents).toBe(serial.documents);
  });

  // 本物の測り（2026-12-01、既定の Chromium）は、開閉 2・3・4 で読み込み 20・39・65（直す前は 22・58・146）。増え方は単体の数え上げで固定する。
  it('opens another disclosure after a choice, and its tag, only once in a trail (REV-374 2 I-1)', async () => {
    const { documents, lines } = await runOf('/drawer2');
    expect(lines.filter((line) => line.startsWith('3 区分') && line.endsWith(VERIFIED))).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith('4 札区分') && line.endsWith(VERIFIED)).length).toBeGreaterThan(0);
    expect(documents).toBeLessThan(22);
  });

  // 選択肢 8・操作 3 の本物の測り（2026-12-01、既定の Chromium）は、読み込み 100・開いた状態 36・308 秒。増え方は単体の数え上げで固定する。
  it('presses each operation once after each of the choices', async () => {
    const { lines } = await runOf('/grid');
    expect(lines.filter((line) => line.startsWith('2 操作') && line.endsWith(VERIFIED)).length).toBe(CHOICES.length * OPERATIONS.length);
    expect(lines.filter((line) => line.startsWith('3 先操作')).sort()).toEqual(
      [...OPERATIONS].flatMap((operation) => [...CHOICES].map((choice) => `3 先操作${operation}${choice} NO_OBSERVABLE_CHANGE`)).sort());
  });
});
