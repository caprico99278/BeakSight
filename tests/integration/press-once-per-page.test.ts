// DEF-390（設計書 `doc/design/2026-12-02-beaksight-def-390-press-once-per-page-design.md`）: 本物の factory・Guard・Page Auditor・Run Coordinator で、押すたびに部品を
// 作り直す画面を点検し、同じボタン・同じ事実・同じ場所を 1 ページに 1 回だけ確かめること・覆われた物を開き直さないことを見る。
// - 今までの判定（このページの決まった確かめを見ず、覆いも 1 段目で読まない）の Run と、読み込み・開いた状態・指摘を比べる。読み取りでない要求は届かず、違反 0。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { createAuditRunSafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { oncePerKey } from '../helpers/once-per-key.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 真なら、今までの判定だけ。 */
const earlier = vi.hoisted(() => ({ only: false }));
vi.mock('../../src/interaction/notification-overlay.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/notification-overlay.js')>();
  return { ...actual, readCandidatePlaces: async (...args: Parameters<typeof actual.readCandidatePlaces>) => (earlier.only ? null : actual.readCandidatePlaces(...args)) };
});
vi.mock('../../src/interaction/isolated-auditor.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/isolated-auditor.js')>();
  return { ...actual, readCoveredCandidates: async (...args: Parameters<typeof actual.readCoveredCandidates>) => (earlier.only ? [] : actual.readCoveredCandidates(...args)) };
});

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 50;
const BROKEN_IMAGE = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
// 押すたびに、押した物のない部品（`.part`）をすべて作り直す（React の付け替えの形）。
const shell = (body: string, script: string, tail = ''): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>部品</title></head>'
  + `<body><main><h1>部品</h1>${body}</main><script>document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;${script}`
  + `document.querySelectorAll(".part").forEach((part)=>{if(!part.contains(b))part.replaceWith(part.cloneNode(true));});});${tail}</script></body></html>`;
const times = (count: number, of: (index: number) => string): string => Array.from({ length: count }, (_, index) => of(index + 1)).join('');
const part = (inner: string): string => `<div class="part">${inner}</div>`;
const button = (name: string, attributes = ''): string => `<button type="button" ${attributes}>${name}</button>`;
const dialogOf = (label: string, inner: string): string => `<div role="dialog" aria-modal="true" aria-label="${label}" style="position:fixed;inset:0;background:#fff">${inner}</div>`;
const put = (html: string): string => `document.getElementById("out").innerHTML=${JSON.stringify(html)};`;
const OUT = '<div id="out"></div>';
/** `#k` の小窓を開くボタンと、その処理。 */
const opens = (id: string, html: string): string => `if(b.id===${JSON.stringify(id)}){${put(html)}}`;

/** 選ぶと名前が変わる項目 2 つ。 */
const TABS = times(2, (index) => part(button(`項目 ${'甲乙'[index - 1] ?? ''}`, `class="item" data-n="項目 ${'甲乙'[index - 1] ?? ''}"`)));
const SELECT = 'if(b.matches(".item")){document.querySelectorAll(".item").forEach((other)=>{other.textContent=other.dataset.n+(other===b?" 選択中":"");});}';
/** 画面の外のフォーカスできる要素（候補でない。開いた状態の監査のフォーカスの確かめだけがフォーカスを当てる）。 */
const SKIP = '<div id="skip" tabindex="0" style="position:absolute;left:-9999px;top:0">本文へ</div>';
/**
 * REV-390 の I-1: 「開く」を押した後、開いた状態の監査の途中の事象で 1 回だけ出る全面の覆い（ボタンなし。乙の先にだけ、画像のない alt）。時刻でなく事象で出すので、
 * 押した直後の覆いの読みでは届き、監査の最後の読みでは覆われている、が決まった順で起きる。`focusin` は監査の途中（フォーカスの確かめが当てたとき）、`focusout` は
 * 監査の後（フォーカスの確かめが戻したとき。最後の覆いの読みの前）。
 */
const coverOn = (event: 'focusin' | 'focusout'): string => shell(`${part(button('開く', 'id="o"'))}${OUT}${SKIP}`,
  `if(b.id==="o"){window.opened=true;b.setAttribute("aria-expanded","true");${put(`<h2>中</h2>${button('中甲', 'class="i" data-n="甲"')}${button('中乙', 'class="i" data-n="乙"')}<div id="deep"></div>`)}}`
  + `if(b.matches(".i")){b.setAttribute("aria-expanded","true");document.getElementById("deep").innerHTML="<h3>"+b.dataset.n+"の先</h3>"+(b.dataset.n==="乙"?${JSON.stringify(BROKEN_IMAGE)}:"");}`,
  `document.addEventListener(${JSON.stringify(event)},({target})=>{if(!window.opened||target.id!=="skip"||document.getElementById("cover"))return;`
  + 'const cover=document.createElement("div");cover.id="cover";cover.style.cssText="position:fixed;inset:0;z-index:99;background:#fff";cover.textContent="お知らせ";document.body.append(cover);});');
const PAGES: Readonly<Record<string, string>> = {
  '/cover-in-audit': coverOn('focusin'),
  '/cover-after-audit': coverOn('focusout'),
  // 名前の同じ開閉 3。
  '/toggles': shell(times(3, (index) => part(`<p>本文</p>${button('続きを読む', `class="more" data-name="操作 ${'甲乙丙'[index - 1] ?? ''}"`)}<div></div>`)),
    'if(b.matches(".more")){const on=b.textContent==="続きを読む";b.textContent=on?"閉じる":"続きを読む";b.classList.toggle("opened",on);b.nextElementSibling.innerHTML=on?"<button type=button>"+b.dataset.name+"</button>":"";}'),
  // どの押下の後にも出る下の帯（小窓を開くボタンつき）と、読み込みの後すぐに出る帯（DEF-401: 押し直しの速さと競わない。時間で出る帯の確かめは trail-verification の `/bands`）。
  '/band': shell(TABS + OUT,
    `${SELECT}${opens('tel', dialogOf('電話', `<h2>電話</h2>${BROKEN_IMAGE}${button('かける')}`))}`
    + `if(!document.getElementById("bar")){const bar=document.createElement("div");bar.id="bar";bar.innerHTML=${JSON.stringify(button('電話', 'id="tel"'))};document.body.append(bar);}`,
    'setTimeout(()=>{const late=document.createElement("div");late.innerHTML="<button type=button>知らせ</button>";document.body.append(late);},0);'),
  // 別の中身の小窓（同じ名前の「中の操作」。乙の先にだけ、画像のない alt）。同じ小窓を開くボタン 2 つ（項目を選ぶと 3 つ）。
  '/windows': shell(TABS + part(button('窓甲', 'id="wa"')) + part(button('窓乙', 'id="wb"')) + times(2, () => part(button('拡大', 'class="zoom"'))) + OUT,
    `${SELECT}if(b.matches(".item")){${put(button('拡大', 'class="zoom"'))}}${opens('wa', dialogOf('窓', `<h2>甲の窓</h2>${button('中の操作', 'class="in" data-w="甲"')}<div id="deep"></div>`))}`
    + `${opens('wb', dialogOf('窓', `<h2>乙の窓</h2>${button('中の操作', 'class="in" data-w="乙"')}${button('乙だけの操作')}<div id="deep"></div>`))}`
    + `if(b.matches(".zoom")){${put(dialogOf('拡大', `<h2>拡大の窓</h2>${button('大きな操作')}`))}}`
    + `if(b.matches(".in")){b.setAttribute("aria-expanded","true");document.getElementById("deep").innerHTML="<h3>"+b.dataset.w+"の先</h3>"+(b.dataset.w==="乙"?${JSON.stringify(BROKEN_IMAGE)}:"");}`),
  // 同じ「次へ」で段の進む小窓（3 段目にだけ、画像のない alt）。
  '/steps': shell(part(button('始める', 'id="st"')) + OUT,
    `if(b.id==="st"){window.n=1;${put(dialogOf('申込', `<h2>段 一</h2><div id="step">${button('段一の操作')}</div>${button('次へ', 'id="nx"')}`))}}`
    + `if(b.id==="nx"&&window.n<3){window.n+=1;b.classList.toggle("on");const w="一二三"[window.n-1];document.querySelector("[role=dialog] h2").textContent="段 "+w;`
    + `document.getElementById("step").innerHTML="<button type=button>段"+w+"の操作</button>"+(window.n===3?${JSON.stringify(BROKEN_IMAGE)}:"");}`),
  // いつも覆われている物 2 つと、「開ける」を押すと届く物 1 つ。
  '/covered': shell(TABS + times(2, (index) => `<div style="position:relative;height:40px">${button(`隠れ ${'甲乙'[index - 1] ?? ''}`)}<div style="position:absolute;inset:0"></div></div>`)
    + `<div style="position:relative;height:40px">${button('奥の操作', 'id="deep"')}<div id="lid" style="position:absolute;inset:0"></div></div>${button('開ける', 'id="lift"')}${OUT}`,
  `${SELECT}if(b.id==="lift"){b.textContent="開けた";document.getElementById("lid").style.display="none";}${opens('deep', `<h2>奥</h2>${BROKEN_IMAGE}`)}if(b.id==="deep"){b.setAttribute("aria-expanded","true");}`),
};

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
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-press-once-per-page-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runOf(path: string, { parallelism = 1, name = 'now' }: { readonly parallelism?: number; readonly name?: 'now' | 'earlier' } = {}) {
  requests = [];
  earlier.only = name === 'earlier';
  const config = createTestConfig(server.origin, path, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, accessibility: true, interactions: true },
    output: { directory: join(workDirectory, `${name}-${path.slice(1)}-${String(parallelism)}`) },
  });
  const startedAt = performance.now();
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    // DEF-434: 製品の点検の Run と同じ帳簿（内部の不調は違反に数えず記録して続け、止める種類のコードは違反のまま）。
    config, launchBrowser: launcher.launcher, createSafetyLedger: createAuditRunSafetyLedger, clock: SYSTEM_CLOCK, 
    outputDirectory: config.output.directory, pageWorkParallelism: parallelism,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  // DEF-434: 落ちたときに違反の中身（コード・文・要求の method・Origin・path）が失敗の文に出るよう、数と一緒に比べる。
  const { invariantViolationCount, invariantViolations } = result.run.safety;
  expect({ invariantViolationCount, invariantViolations }).toEqual({ invariantViolationCount: 0, invariantViolations: [] });
  const interactions = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : [])));
  const lines = interactions.map(({ pressTrail, evidence, reason, openedState, observedIn }) =>
    `${String(pressTrail?.length ?? 0)} ${evidence.before?.accessibleName ?? ''} ${reason} ${openedState?.status ?? ''}${observedIn === undefined ? '' : 'READ'}`.trimEnd());
  const structures = [...new Set(interactions.flatMap(({ openedState }) => (openedState?.status === 'AUDITED' ? [openedState.structureKey] : [])))];
  const documents = requests.filter(({ url }) => url === path).length;
  console.info(`[DEF-390] ${name} ${path} P${String(parallelism)}: documents ${String(documents)}, ${String(Math.round((performance.now() - startedAt) / 1_000))} s, `
    + `opened ${String(structures.length)}\n  ${lines.join('\n  ')}`);
  return {
    documents,
    lines,
    structures,
    findings: [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId, groupingKeys }) => `${ruleId} ${JSON.stringify(groupingKeys ?? [])}`)))].sort(),
    meaning: runMeaningOf({ result, pages }),
  };
}

/** T03: 同じ画面の今の P=1 の Run は 1 回だけ流し、その画面の場面と 2 本のレーンの比べで使い回す（同じサーバ・同じ設定。サーバは状態を持たない）。 */
const serialOf = oncePerKey((path: string) => runOf(path));

describe('DEF-390: a screen whose parts are rebuilt by each press', () => {
  it.each([
    // 開いた物自身の「閉じる」は、開いた状態ごとに確かめる（案 乙: 直前に押した要素は省かない）。
    { path: '/toggles', reached: ['1 操作 甲', '1 操作 乙', '1 操作 丙'], once: ['操作 甲', '操作 乙', '操作 丙'] },
    { path: '/band', reached: ['1 電話', '2 かける'], once: ['電話', 'かける'] },
    { path: '/windows', reached: ['1 中の操作', '1 乙だけの操作', '1 大きな操作'], once: ['大きな操作'] },
    { path: '/steps', reached: ['1 段一の操作', '2 段二の操作', '3 段三の操作'], once: [] },
  ])('checks each button once in a place, and keeps the findings on $path', async ({ path, reached, once }) => {
    const before = await runOf(path, { name: 'earlier' });
    const now = await serialOf(path);
    expect(now.documents).toBeLessThan(before.documents + (once.length === 0 ? 1 : 0));
    expect(now.findings).toEqual(before.findings);
    for (const line of reached) {
      expect(now.lines.some((own) => own.startsWith(`${line} `)), line).toBe(true);
    }
    for (const name of once) {
      expect(now.lines.filter((line) => line.split(' ').slice(1).join(' ').startsWith(`${name} `) && !line.startsWith('0 ')), name).toHaveLength(1);
    }
    // 失う開いた状態は、組み合わせだけが違う状態（新しい構造は増えない）。
    expect(now.structures.filter((structure) => !before.structures.includes(structure))).toEqual([]);  });

  it('records the covered without a load, and checks them where they are reached', async () => {
    const before = await runOf('/covered', { name: 'earlier' });
    const now = await runOf('/covered');
    expect(now.documents).toBeLessThan(before.documents);
    expect(now.findings).toEqual(before.findings);
    expect(now.lines.some((line) => line.startsWith('1 奥の操作 OBSERVABLE_STATE_CHANGED'))).toBe(true);
    const covered = now.lines.filter((line) => /^[1-9] 隠れ /u.test(line));
    expect(covered.length).toBeGreaterThan(0);
    expect(covered.filter((line) => !line.endsWith('TARGET_COVERED_BY_OTHER READ'))).toEqual([]);
  });

  // REV-390 の I-1: 押した後（監査の途中・監査の後）に出た覆いを、押した直後には届いた物について「届かない」と記録しない（開き直して確かめる）。
  it.each(['/cover-in-audit', '/cover-after-audit'])('does not record as covered what a cover appearing after the press hides only at the end of the audit on %s', async (path) => {
    const now = await runOf(path);
    expect(now.lines.filter((line) => /^1 中[甲乙] /u.test(line)).length).toBeGreaterThan(0);
    expect(now.lines.filter((line) => /^1 中[甲乙] TARGET_COVERED_BY_OTHER READ/u.test(line))).toEqual([]);
  });

  it.each(['/toggles', '/band'])('presses the same with two lanes on %s', async (path) => {
    const serial = await serialOf(path);
    const parallel = await runOf(path, { parallelism: 2 });
    expect(compareRunMeanings(serial.meaning, parallel.meaning).differences).toEqual([]);
    expect(parallel.documents).toBe(serial.documents);
  });
});
