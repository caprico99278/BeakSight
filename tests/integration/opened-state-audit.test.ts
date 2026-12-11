// COV-4 の区切り 3（網羅の設計書 3.2 の 6。設計者の判断 2026-11-10）の結合のテスト（既定の Chromium。サーバは 127.0.0.1 だけ）。
// - 見るだけの点検の操作で開いた状態（タブ）に、読み込み直さずに DOM・axe・layout・画像を当て、タブの中の問題（名前のないボタン）が指摘になる。指摘は、その状態の
//   記録（段 `opened-state`、状態 ID `…:state-1`）と、その状態の画像（`…/desktop/state-1/viewport.png`）を参照する。
// - 同じ作りの 2 つ目のタブは、監査しない（`SAME_STRUCTURE_SEEN`）。
// - 開く前の画面と同じ指摘は、除いて数える。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { AuditRunResult } from '../../src/core/contracts.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { findingImageRegionIndexOf } from '../../src/core/finding-image-regions.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { testContextsOf, useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestNavigationPacer } from '../helpers/navigation-pacer.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';


// 2 つのタブ（同じ作り）。どちらも開くと、名前のないボタンのある区画が出る。
const PAGE = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>tabs</title></head><body><main><h1>タブ</h1>'
  + '<div role="tablist"><button id="t1" role="tab" type="button" aria-selected="false" aria-controls="p1">一つ目</button>'
  + '<button id="t2" role="tab" type="button" aria-selected="false" aria-controls="p2">二つ目</button></div>'
  + '<section id="p1" role="tabpanel" hidden><h2>一つ目の中身</h2><button type="button"></button></section>'
  + '<section id="p2" role="tabpanel" hidden><h2>二つ目の中身</h2><button type="button"></button></section>'
  + '</main><script>'
  + "for (const [tab, panel] of [['t1', 'p1'], ['t2', 'p2']]) { document.getElementById(tab).addEventListener('click', () => {"
  + " document.getElementById(tab).setAttribute('aria-selected', 'true'); document.getElementById(panel).hidden = false; }); }"
  + '</script></body></html>';

let browser: Browser;
let server: LoopbackHttpServer | undefined;
const directories: string[] = [];

useHeadlessChromium((launched) => {
  browser = launched;
});

afterEach(async () => {
  const leftover = testContextsOf(browser);
  for (const context of leftover) {
    await context.close();
  }
  await server?.close();
  server = undefined;
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
  expect(leftover, 'Contexts left in the browser after the test').toHaveLength(0);
});

describe('COV-4 part 3: the opened states are audited without reloading', () => {
  it('reports the problem inside an opened tab against the state and its screenshot, and audits the same structure once', async () => {
    server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    });
    const { origin } = server;
    const config = createTestConfig(origin, '/', {
      viewports: { stressWidths: [] },
      audit: { performance: false, accessibility: true, screenshots: true, interactions: true },
    });
    const allocator = new IdAllocator();
    const root = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-'));
    directories.push(root);
    const auditor = new PageAuditor({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      contextFactory: new BrowserContextFactory(browser, config, () => new SafetyLedger(), TEST_FACTORY_OPTIONS),
      config,
      allocator,
      clock: SYSTEM_CLOCK,
      screenshotRootDirectory: root,
      navigationPacer: createTestNavigationPacer(config),
      safetyViolationRecorded: () => false,
    });
    const normalized = normalizeUrl(`${origin}/`, `${origin}/`, new Set());
    if (!normalized.ok) {
      throw new Error('fixture URL must normalize');
    }
    const outcome = await auditor.audit(normalized.url, allocator.allocatePageId());
    await expect(validateArtifact('page', JSON.parse(JSON.stringify(outcome.result)) as unknown)).resolves.toEqual({ ok: true });

    // 最初の画面から押した候補の開いた状態（入れ子の状態は除く）。
    const opened = outcome.result.evidence.flatMap((record) =>
      (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail === undefined && record.payload.openedState !== undefined
        ? [record.payload.openedState] : []));
    expect(opened.map(({ status }) => status)).toEqual(['AUDITED', 'SAME_STRUCTURE_SEEN']);
    // 開いたタブから、もう一つのタブを押した入れ子の状態も、同じ作りなので監査しない。
    const nestedOpened = outcome.result.evidence.flatMap((record) =>
      (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail !== undefined && record.payload.openedState !== undefined
        ? [record.payload.openedState] : []));
    expect(nestedOpened.every(({ status }) => status === 'SAME_STRUCTURE_SEEN')).toBe(true);
    const stateId = opened[0]?.stateId ?? '';
    expect(stateId.endsWith(':state-1')).toBe(true);

    // その状態の記録（段 opened-state）と、その状態の画像。
    const stateRecords = outcome.result.evidence.filter((record) => record.capture?.stateId === stateId);
    // その状態の記録は、段 opened-state（DOM・layout・axe・画像）と、その状態の確かめ直し（recheck）・フォーカスの確かめ（focus-check）。
    expect(new Set(stateRecords.map((record) => record.capture?.phase))).toEqual(new Set(['opened-state', 'recheck', 'focus-check']));
    expect(outcome.result.evidence.some((record) => record.type === 'interaction' && record.payload.openedState?.recheck?.status === 'RECHECKED')).toBe(true);
    const shot = stateRecords.find((record) => record.type === 'screenshot' && record.capture?.phase === 'opened-state');
    expect(shot?.type === 'screenshot' ? shot.payload.relativePath : '').toMatch(/\/desktop\/state-1\/viewport\.png$/u);

    // タブの中の名前のないボタンの指摘は、その状態の記録と画像を参照する。
    const stateIds = new Set(stateRecords.map(({ evidenceId }) => evidenceId));
    const inState = outcome.result.findings.filter((finding) => finding.evidenceRefs.some((id) => stateIds.has(id)));
    expect(inState.length).toBeGreaterThan(0);
    const region = findingImageRegionIndexOf({ pages: [outcome.result] } as unknown as AuditRunResult)(inState[0]!);
    expect(region).toMatchObject({ screenshotEvidenceId: shot?.evidenceId });
  });

  // DEF-375（設計書 `doc/design/2026-12-01-beaksight-def-375-opened-state-image-position-design.md`）: 縦に長い画面の下の方で開いた物が、必ず画像に写る。
  it('keeps the position of the press through the opened state, and leaves every part changed by the press in an image', async () => {
    const svg = (color: string): string => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="${color}"/></svg>`)}`;
    const opener = (id: string, name: string): string => `<button type="button" id="${id}" aria-expanded="false">${name}</button>`;
    const long = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>long</title><style>body{margin:0}</style></head><body><main>'
      + '<h1>先頭</h1><p id="far"></p><div style="height:3000px"></div>'
      + `${opener('b1', '続きを読む')}<section id="p1" hidden style="height:1700px"><h2>長い中身</h2><img alt="" src="${svg('red')}" width="120" height="60"><img alt="" src="${svg('blue')}" width="120" height="60" style="margin-left:-60px"></section>`
      + `<div style="height:500px"></div>${opener('b2', '小窓')}<div id="p2" role="dialog" aria-modal="true" aria-label="小窓" hidden style="position:fixed;left:300px;top:200px;width:400px;height:300px;background:#ffd">`
      + '<h3>小窓の中</h3><p id="cut" style="width:60px;height:20px;overflow:hidden;white-space:nowrap">長い文字が切れてしまう文字です長い文字</p>'
      // REV-375 の I-1: 小窓の中のスクロール。
      + '<div id="in" style="height:100px;overflow:auto"><div style="height:250px">小窓の中の続き</div></div></div>'
      + `<div style="height:500px"></div>${opener('b3', '離れた所')}<div style="height:500px"></div>`
      // I-2: 画面の右の外に置いた固定の引き出し（中身は引き出しより長い）。
      + `${opener('b5', '引き出し')}<div id="p5" style="position:fixed;right:0;top:0;width:300px;height:100vh;overflow:auto;background:#fff;transform:translateX(100%)"><div style="height:1500px"><h5 id="h5" hidden>引き出しの中</h5></div></div><div style="height:500px"></div>`
      // I-3: 文書を動かすと閉じる開閉（離れた所も変わる）。
      + `${opener('b6', '動かすと閉じる')}<div id="p6" hidden><h6>閉じる中身</h6><div id="in6" style="height:60px;overflow:auto"><div style="height:150px">閉じる中の続き</div></div><p id="cut6" style="width:60px;height:20px;overflow:hidden;white-space:nowrap">動かすと閉じる中の長い文字です長い文字</p><input type="text" id="hid" aria-label="隠れた部品" style="position:absolute;left:-9999px"></div><div style="height:900px"></div>`
      + `<div id="box" style="height:300px;overflow:auto"><div style="height:1500px"></div>${opener('b4', '領域の中')}<div id="p4" hidden style="height:250px"><h4>領域の中身</h4></div></div><div style="height:900px"></div></main><script>`
      + "for (const [b, act] of [['b1', () => { p1.hidden = false; }], ['b2', () => { p2.hidden = false; }], ['b3', () => { far.innerHTML = '<span>離れた結果</span>'; }],"
      + " ['b5', () => { p5.style.transform = 'none'; h5.hidden = false; }], ['b6', () => { p6.hidden = false; far.innerHTML = '<span>離れた結果の 2</span>'; const y = scrollY;"
      + " addEventListener('scroll', () => { if (Math.abs(scrollY - y) > 5) p6.hidden = true; }); }],"
      + " ['b4', () => { p4.hidden = false; }]]) { const e = document.getElementById(b); e.addEventListener('click', () => { e.setAttribute('aria-expanded', 'true'); act(); }); }"
      + '</script></body></html>';
    server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(long);
    });
    const { origin } = server;
    const config = createTestConfig(origin, '/', {
      viewports: { stressWidths: [] },
      audit: { performance: false, accessibility: false, screenshots: true, interactions: true },
    });
    const allocator = new IdAllocator();
    const root = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-position-'));
    directories.push(root);
    const auditor = new PageAuditor({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      contextFactory: new BrowserContextFactory(browser, config, () => new SafetyLedger(), TEST_FACTORY_OPTIONS),
      config,
      allocator,
      clock: SYSTEM_CLOCK,
      screenshotRootDirectory: root,
      navigationPacer: createTestNavigationPacer(config),
      safetyViolationRecorded: () => false,
    });
    const normalized = normalizeUrl(`${origin}/`, `${origin}/`, new Set());
    if (!normalized.ok) {
      throw new Error('fixture URL must normalize');
    }
    const { result, safety } = await auditor.audit(normalized.url, allocator.allocatePageId());
    await expect(validateArtifact('page', JSON.parse(JSON.stringify(result)) as unknown)).resolves.toEqual({ ok: true });
    expect(safety.invariantViolationCount).toBe(0);

    // 6 つの押下のどれも、1 回目と確かめ直しの layout・画像が、同じ（先頭でない）位置のまま。
    let height = 0;
    const states = new Map<string, { readonly positions: number[]; readonly shown: string[]; readonly paths: string[] }>();
    for (const record of result.evidence) {
      const stateId = record.capture?.stateId ?? '';
      if (record.viewport !== 'desktop' || !stateId.includes(':state-')) continue;
      const state = states.get(stateId) ?? { positions: [], shown: [], paths: [] };
      states.set(stateId, state);
      if (record.type === 'layout') {
        state.positions.push(record.payload.primary.layout?.scrollPosition.scrollY ?? Number.NaN);
        height = record.payload.primary.layout?.document.viewportHeight ?? height;
      }
      if (record.type !== 'screenshot' || record.capture?.phase === 'focus-check') continue;
      state.paths.push(record.payload.relativePath.replace(/^.*\/state-\d+\//u, ''));
      if (record.payload.reveal === undefined) {
        state.positions.push(record.payload.scrollPosition.scrollY);
        // 状態の画像に全部入る対象（状態の印の矩形）。
        state.shown.push(...(record.payload.stateMark?.targetRects ?? []).flatMap(({ selector, rect }) => (rect !== null && rect.top >= 0 && rect.bottom <= height && rect.height > 0 ? [selector] : [])));
      } else {
        for (const { purpose, selectors: [selector = ''], inclusion, segment } of record.payload.reveal.targets) {
          if (purpose === 'OPENED_STATE' && inclusion === 'INSIDE') state.shown.push(segment === undefined ? selector : `${selector} ${String(segment.index + 1)}/${String(segment.count)}`);
        }
      }
    }
    expect(states.size).toBe(6);
    for (const { positions } of states.values()) {
      expect(positions.length).toBe(4);
      expect(new Set(positions).size).toBe(1);
      expect(positions[0]).toBeGreaterThan(1000);
    }
    const shown = [...states.values()].flatMap((state) => state.shown);
    expect(shown).toEqual(expect.arrayContaining(['#b1', '#p1 1/2', '#p1 2/2', '#b2', '#p2', '#in 2/3', '#in 3/3', '#b3', '#far', '#p5 2/2', '#b6', '#p6', '#in6 2/3', '#in6 3/3', '#b4', '#p4']));
    // 2 回目の I-1: 動かすと閉じる物の中身も、離れた所（`#far`）も、全部が画像に残った（残せなかった部分がない）。
    expect(result.evidence.flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.openedState?.status === 'AUDITED'
      ? [record.payload.openedState.changedParts] : []))).toEqual(Array.from({ length: 6 }, () => undefined));
    expect([...states.values()].flatMap(({ paths }) => paths)).toContain('reveal-1/viewport.png');
    // I-3: 変わった部分まで動かすのは確かめ直しの後なので、動かすと閉じる物の中の指摘も、確かめ直しで消えない。
    const rechecks = result.evidence.flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' ? record.payload.openedState?.recheck?.findings ?? [] : []));
    expect(rechecks.filter(({ ruleId }) => ruleId === 'TEXT_CLIPPING').map(({ state }) => state)).toEqual(['PERSISTENT', 'PERSISTENT']);
    // 2 回目の I-2: フォーカスの確かめも、動かす前なので、閉じる物の中の部品の指摘が残る。
    expect(result.findings.some(({ ruleId, viewport, groupingKeys }) => ruleId === 'FOCUSED_CONTROL_HIDDEN' && viewport === 'desktop' && JSON.stringify(groupingKeys).includes('#hid'))).toBe(true);

    // 指摘の印が画像と合い、保留にならない（開いた所の重なりと、固定の小窓の中の見切れ）。
    const regionOf = findingImageRegionIndexOf({ pages: [result] } as unknown as AuditRunResult);
    for (const ruleId of ['ELEMENT_OVERLAP', 'TEXT_CLIPPING']) {
      const finding = result.findings.find((candidate) => candidate.ruleId === ruleId && candidate.viewport === 'desktop');
      expect(finding, ruleId).toBeDefined();
      expect(regionOf(finding!), ruleId).toMatchObject({ targetInImage: 'INSIDE', holdReason: null });
    }
  });

  // DEF-331 の I-3: 主の画面では覆いの下で押せず（結果が決まらない）、開いた先で押せるボタンは、状態が変わらなくても開いた先で押す。
  it('presses in the opened state a button that was covered on the main screen, and reports the problem it opens', async () => {
    const covered = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>covered</title></head><body><main><h1>覆い</h1>'
      + '<button type="button" id="cl" style="position:fixed;top:0;left:0;z-index:20" aria-expanded="false">案内を畳む</button>'
      + '<div id="ov" style="position:fixed;inset:0;background:#fff;z-index:10"></div>'
      + '<button type="button" id="d" style="margin-top:100px" aria-expanded="false" aria-controls="dp">詳細</button>'
      + '<section id="dp" hidden><h2>詳細の中身</h2><button type="button" class="y"></button></section></main><script>'
      + "const c = document.getElementById('cl'); const d = document.getElementById('d');"
      + "c.addEventListener('click', () => { c.setAttribute('aria-expanded', 'true'); document.getElementById('ov').remove(); });"
      + "d.addEventListener('click', () => { d.setAttribute('aria-expanded', 'true'); document.getElementById('dp').hidden = false; });"
      + '</script></body></html>';
    server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(covered);
    });
    const { origin } = server;
    const config = createTestConfig(origin, '/', {
      viewports: { stressWidths: [] },
      audit: { performance: false, accessibility: true, screenshots: false, interactions: true },
    });
    const allocator = new IdAllocator();
    const root = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-covered-'));
    directories.push(root);
    const auditor = new PageAuditor({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      contextFactory: new BrowserContextFactory(browser, config, () => new SafetyLedger(), TEST_FACTORY_OPTIONS),
      config,
      allocator,
      clock: SYSTEM_CLOCK,
      screenshotRootDirectory: root,
      navigationPacer: createTestNavigationPacer(config),
      safetyViolationRecorded: () => false,
    });
    const normalized = normalizeUrl(`${origin}/`, `${origin}/`, new Set());
    if (!normalized.ok) {
      throw new Error('fixture URL must normalize');
    }
    const outcome = await auditor.audit(normalized.url, allocator.allocatePageId());
    const interactions = outcome.result.evidence.flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' ? [record.payload] : []));
    const mainUndecided = interactions.find((payload) => payload.pressTrail === undefined && payload.status === 'NOT_VERIFIABLE');
    expect(mainUndecided?.reason).toBe('TARGET_COVERED_BY_OTHER');
    expect(interactions.some((payload) => payload.pressTrail?.length === 1 && payload.candidateId === mainUndecided?.candidateId && payload.openedState?.status === 'AUDITED')).toBe(true);
    expect(JSON.stringify(outcome.result.findings)).toContain('.y');
  });

  // 入れ子の開いた状態（設計者の判断 2026-11-10）: タブの中の「もっと」を押すと、ラベルのない入力欄のある区画が出る。タブを押し直してから「もっと」を押し、その
  // 状態も監査する。同じ構造に戻る押下では止まる（深さ・回数の上限は置かない）。
  it('presses the trail again to reach a nested opened state, audits it, and ends when no new structure appears', async () => {
    const nestedPage = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>nested</title></head><body><main><h1>入れ子</h1>'
      + '<button id="t1" role="tab" type="button" aria-selected="false" aria-controls="p1">一つ目</button>'
      + '<section id="p1" role="tabpanel" hidden><h2>一つ目の中身</h2><button id="more" type="button" aria-expanded="false" aria-controls="m1">もっと</button>'
      + '<div id="m1" hidden><input type="text" name="q"></div></section>'
      + '</main><script>'
      + "document.getElementById('t1').addEventListener('click', () => { document.getElementById('t1').setAttribute('aria-selected', 'true');"
      + " document.getElementById('p1').hidden = false; });"
      + "document.getElementById('more').addEventListener('click', () => { document.getElementById('more').setAttribute('aria-expanded', 'true');"
      + " document.getElementById('m1').hidden = false; });"
      + '</script></body></html>';
    server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(nestedPage);
    });
    const { origin } = server;
    const config = createTestConfig(origin, '/', {
      viewports: { stressWidths: [] },
      audit: { performance: false, accessibility: true, screenshots: true, interactions: true },
    });
    const allocator = new IdAllocator();
    const root = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-nested-'));
    directories.push(root);
    const auditor = new PageAuditor({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      contextFactory: new BrowserContextFactory(browser, config, () => new SafetyLedger(), TEST_FACTORY_OPTIONS),
      config,
      allocator,
      clock: SYSTEM_CLOCK,
      screenshotRootDirectory: root,
      navigationPacer: createTestNavigationPacer(config),
      safetyViolationRecorded: () => false,
    });
    const normalized = normalizeUrl(`${origin}/`, `${origin}/`, new Set());
    if (!normalized.ok) {
      throw new Error('fixture URL must normalize');
    }
    const outcome = await auditor.audit(normalized.url, allocator.allocatePageId());
    await expect(validateArtifact('page', JSON.parse(JSON.stringify(outcome.result)) as unknown)).resolves.toEqual({ ok: true });

    const interactions = outcome.result.evidence.flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' ? [record.payload] : []));
    const nested = interactions.find((payload) => (payload.pressTrail?.length ?? 0) === 1 && payload.openedState?.status === 'AUDITED');
    expect(nested).toBeDefined();
    // 入れ子の状態の指摘（ラベルのない入力欄）は、その状態の記録を参照する。
    const nestedIds = new Set(outcome.result.evidence.filter((record) => record.capture?.stateId === nested?.openedState?.stateId).map(({ evidenceId }) => evidenceId));
    expect(outcome.result.findings.some((finding) => finding.evidenceRefs.some((id) => nestedIds.has(id)))).toBe(true);
    // サイトの読み込み（隔離した session の読み込み。候補 1 つにつき 1 回）の数を、報告のために残す。
    console.info(`COV-4 nested: desktop interaction loads = ${String(interactions.length)}, nested = ${String(interactions.filter((payload) => payload.pressTrail !== undefined).length)}`);
  });
});
