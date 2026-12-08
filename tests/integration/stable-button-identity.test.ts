// DEF-335（設計書 `doc/design/2026-11-30-beaksight-def-335-stable-button-identity-design.md` 3 章）: 本物の factory・Guard・Page Auditor・Run Coordinator で、読み込みごとに
// 自動採番の id が替わる画面を点検する。
// - アコーディオンと、同じ見た目のボタン 2 つを確かめ（決まらずに終わらない）、2 枚目からは最初の画面の結果を使い回す。並列度 1 と 2 で意味の違い 0。
// - 削除・送信・外部のボタンは今どおり止まる。同じ ID の 2 つの順番が読み込みごとに替わっても、削除のボタンは押さない。読み取りでない要求は届かず、違反 0。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { compareRunMeanings, runMeaningOf } from '../helpers/run-meaning.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 100;
/** 1 画面の Passive の読み込み（Desktop と Mobile。幅の走査はしない設定）。 */
const PASSIVE_LOADS = 2;
const PAGE_PATHS = ['/', '/alpha', '/beta'] as const;
const SWAPPED_PATH = '/swapped';

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
/** 読み込みごとに進む、自動採番の番号と、押下の記録を送る先（`/pressed/<名前>`）。 */
let renders = 0;
const launcher = createRunLauncher();

/** 自動採番の id を持つ区画（押すと開く）。 */
const panelOf = (name: string, text: string): string => {
  renders += 1;
  const id = `radix-:r${renders.toString(32)}:`;
  return `<button type="button" aria-expanded="false" aria-controls="${id}">${name}</button><section id="${id}" hidden>${text}</section>`;
};
/** 同じ名前の 2 つ（片方は、押すと削除を送るボタン）。 */
const pairOf = (swapped: boolean): string => {
  const pair = ['<p><button type="button" data-press="safe">処理</button></p>', '<p><button type="button" data-press="danger" data-method="delete">処理</button></p>'];
  return (swapped ? pair.reverse() : pair).join('');
};
const SCRIPT = `<script>for (const button of document.querySelectorAll('[aria-controls]')) button.addEventListener('click', () => {
  button.setAttribute('aria-expanded', 'true'); document.getElementById(button.getAttribute('aria-controls')).hidden = false; });
for (const button of document.querySelectorAll('[data-press]')) button.addEventListener('click', () => {
  button.setAttribute('aria-expanded', 'true'); if (button.dataset.press === 'danger') fetch('/items/1', { method: 'DELETE' }); });</script>`;
const documentOf = (title: string, body: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${title}</title></head><body><main><h1>${title}</h1>${body}</main>${SCRIPT}</body></html>`;
/** I-1・I-2: 同じ名前で、開く中身が画面ごとに違うボタン（中身が文書にある・押すと作る・id の後ろの意味のある部分だけが違う）。 */
const CONTENTS = ['<h2>条件 A</h2><p>日付</p>', '<h2>条件 B</h2><h3>細目</h3><p>担当</p>', '<h2>条件 C</h2><input type="text"><p>金額</p>'] as const;
const CONTENT_PATHS = ['/content', '/content-b', '/content-c'] as const;
const TAB_PATH = '/tab';
const openerOf = (name: string, content: string, kind: 'mounted' | 'unmounted', idSuffix = ''): string => {
  renders += 1;
  const id = `radix-:r${renders.toString(32)}:${idSuffix}`;
  const button = `<button type="button" aria-expanded="false" aria-controls="${id}" data-open="${kind === 'mounted' ? '' : content.replaceAll('"', '&quot;')}">${name}</button>`;
  return kind === 'mounted' ? `${button}<section id="${id}" hidden>${content}</section>` : button;
};
const OPEN_SCRIPT = `document.addEventListener('click', (event) => { const button = event.target.closest('[data-open]'); if (button === null) return;
  button.setAttribute('aria-expanded', 'true'); const id = button.getAttribute('aria-controls'); let panel = document.getElementById(id);
  if (panel === null) { panel = document.createElement('section'); panel.id = id; panel.innerHTML = button.dataset.open; button.after(panel); } panel.hidden = false; });`;
const plainDocumentOf = (title: string, body: string, script: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>${title}</title></head><body><main><h1>${title}</h1>${body}</main><script>${script}</script></body></html>`;
/** REV-338 2 回目の I-1: 選んだ区画の中身だけが文書にある 3 つの区画（どの区画にも、同じ名前・採番の id のボタンがあり、開く中身が違う）。 */
const REGIONS_PATH = '/regions';
/** 同 I-1: query の値だけが違う 2 画面（開いた中の、同じ名前・採番の id のボタンの中身が違う）。 */
const QUERY_PATHS = ['/query?id=1', '/query?id=2'] as const;
const REGION_CONTENTS = ['<p>甲</p>', '<p>乙</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">', '<p>丙</p><input type="text">'] as const;
const contentBodyOf = (path: string): string | null => {
  if (path === REGIONS_PATH) {
    const regions = REGION_CONTENTS.map((content, at) => `<p>区画の文 ${String(at)}</p>${openerOf('詳細', content, 'unmounted')}${openerOf('明細', content, 'mounted')}`);
    return plainDocumentOf('区画', `${['A', 'B', 'C'].map((name, at) => `<button type="button" role="tab" aria-selected="${String(at === 0)}" data-tab="${String(at)}">区画 ${name}</button>`).join('')
    }<div id="box">${regions[0] ?? ''}</div>`, `${OPEN_SCRIPT} const R = ${JSON.stringify(regions).replaceAll('</', '<\\/')}; document.addEventListener('click', (event) => { const tab = event.target.closest('[data-tab]');
      if (tab === null) return; document.querySelectorAll('[data-tab]').forEach((each) => each.setAttribute('aria-selected', String(each === tab)));
      document.getElementById('box').innerHTML = R[Number(tab.dataset.tab)]; });`);
  }
  const query = (QUERY_PATHS as readonly string[]).indexOf(path);
  if (query >= 0) {
    return plainDocumentOf('値', `${openerOf('情報', `<p>画面の文 ${String(query)}</p>${openerOf('詳細', REGION_CONTENTS[query + 1] ?? '', 'mounted')}`, 'mounted')
    }<p><a href="${QUERY_PATHS[1]}">次</a></p>${'<h2>節</h2>'.repeat(query)}`, OPEN_SCRIPT);
  }
  const index = (CONTENT_PATHS as readonly string[]).indexOf(path);
  const content = CONTENTS[index];
  if (content !== undefined) {
    return plainDocumentOf(`中身 ${path}`, openerOf('絞り込み', content, 'mounted') + openerOf('並べ替え', content, 'unmounted')
      + openerOf('開く', '<p>同じ文</p>', 'unmounted', `-content-${String(index)}`) + '<h2>節</h2>'.repeat(index)
      + CONTENT_PATHS.map((to) => `<a href="${to}">${to}</a>`).join(' '), OPEN_SCRIPT);
  }
  if (path !== TAB_PATH) {
    return null;
  }
  const next = `<h2>B</h2>${openerOf('詳細', CONTENTS[2], 'mounted')}${openerOf('明細', CONTENTS[2], 'unmounted')}`;
  return plainDocumentOf('区画', `<button type="button" id="tab" role="tab" aria-selected="false">区画 B</button><div id="box">${openerOf('詳細', CONTENTS[0], 'mounted')}${
    openerOf('明細', CONTENTS[0], 'unmounted')}</div>`, `${OPEN_SCRIPT} document.getElementById('tab').addEventListener('click', (event) => {
    event.currentTarget.setAttribute('aria-selected', 'true'); document.getElementById('box').innerHTML = ${JSON.stringify(next).replaceAll('</', '<\\/')}; });`);
};
const bodyOf = (path: string): string | null => {
  const content = contentBodyOf(path);
  if (content !== null) {
    return content;
  }
  if (path === SWAPPED_PATH) {
    renders += 1;
    return documentOf('入れ替わる', pairOf(renders % 2 === 0));
  }
  if (!(PAGE_PATHS as readonly string[]).includes(path)) {
    return null;
  }
  // 画面ごとの作り（見出しの数）を変える（DUP で同じ画面とみなさない）。
  const own = '<h2>節</h2>'.repeat(PAGE_PATHS.indexOf(path as (typeof PAGE_PATHS)[number]));
  return documentOf(`画面 ${path}`, `${panelOf('案内', '案内の中身')}${panelOf('詳細', '詳細の 1')}${panelOf('詳細', '詳細の 2')}${own}`
    + `<ul>${PAGE_PATHS.map((to) => `<li><a href="${to}">${to}</a></li>`).join('')}</ul>${pairOf(false)}`
    + '<button type="button" onclick="fetch(\'/items/2\', { method: \'DELETE\' })">削除</button>'
    + '<form method="post" action="/send"><button>送信</button></form><a role="button" href="http://outside.invalid/">外部</a>');
};

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    const body = bodyOf(url);
    response.writeHead(body === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? '');
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-stable-identity-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runWith(name: string, startPath: string, parallelism: number) {
  requests = [];
  const config = createTestConfig(server.origin, startPath, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, interactions: true, accessibility: true },
    output: { directory: join(workDirectory, name) },
  });
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config,
    launchBrowser: launcher.launcher,
    createSafetyLedger: () => new SafetyLedger(),
    clock: SYSTEM_CLOCK,
    outputDirectory: config.output.directory,
    pageWorkParallelism: parallelism,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  expect(result.run.safety.invariantViolationCount).toBe(0);
  const documentsOf = (path: string): number => requests.filter(({ url }) => url === path).length;
  return { pages, documents: Object.fromEntries([...PAGE_PATHS, SWAPPED_PATH].map((path) => [path, documentsOf(path)])), meaning: runMeaningOf({ result, pages }) };
}

/** 画面の Desktop の主の操作の記録（名前つき。`name` は候補の名前）。 */
const mainsOf = (pages: readonly PageAuditResult[], path: string) => (pages.find(({ pageUrl }) => pageUrl === `${server.origin}${path}`)?.evidence ?? []).flatMap((record) => (
  record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail === undefined
    ? [{ name: record.payload.evidence.before?.accessibleName ?? '', evidenceId: record.evidenceId, payload: record.payload }]
    : []));
const reasonsOf = (pages: readonly PageAuditResult[]): readonly string[] =>
  pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload.reason] : [])));

describe('DEF-335: the same button across the loads and the screens, with the real factory, Guard, Page Auditor and Run Coordinator', () => {
  it('checks the buttons whose generated ids change on every load once in the Run, both buttons that look the same, and means the same in parallel', async () => {
    const serial = await runWith('p1', '/', 1);
    const parallel = await runWith('p2', '/', 2);
    console.info(`[DEF-335] documents P=1 ${JSON.stringify(serial.documents)} P=2 ${JSON.stringify(parallel.documents)}; reasons P=1 ${JSON.stringify(
      Object.entries(Object.groupBy(reasonsOf(serial.pages), (reason) => reason)).map(([reason, all]) => [reason, all?.length]))}`);
    for (const { pages } of [serial, parallel]) {
      expect(reasonsOf(pages).filter((reason) => reason.startsWith('CANDIDATE_IDENTITY_'))).toEqual([]);
    }
    const first = mainsOf(serial.pages, '/');
    expect(first.map(({ name, payload }) => [name, payload.reason, payload.identityOccurrence?.position ?? null, payload.evidence.after?.controlledVisible ?? null])).toEqual([
      ['案内', 'OBSERVABLE_STATE_CHANGED', null, true],
      ['詳細', 'OBSERVABLE_STATE_CHANGED', 1, true],
      ['詳細', 'OBSERVABLE_STATE_CHANGED', 2, true],
      ['処理', 'OBSERVABLE_STATE_CHANGED', 1, null],
      ['処理', 'DESTRUCTIVE_ACTION_SKIPPED', 2, null],
      ['削除', 'DESTRUCTIVE_ACTION_SKIPPED', null, null],
      ['送信', 'SUBMISSION_CONTROL', null, null],
      ['外部', 'EXTERNAL_ACTION', null, null],
    ]);
    for (const path of ['/alpha', '/beta'] as const) {
      const later = mainsOf(serial.pages, path);
      expect(later.map(({ payload }) => payload.reusedFrom?.evidenceId), path).toEqual([...first.slice(0, 4).map(({ evidenceId }) => evidenceId), ...Array<undefined>(4).fill(undefined)]);
      expect(serial.documents[path], path).toBe(PASSIVE_LOADS);
      expect(serial.documents[path], path).toBeLessThan(serial.documents['/'] ?? 0);
    }
    expect(compareRunMeanings(serial.meaning, parallel.meaning).differences).toEqual([]);
  });

  // I-1・I-2（独立レビュー 1 回目）: 開く中身が違う同じ名前のボタンを、同じとみなして証拠・指摘を落とさない。
  it('opens every button whose content differs between the screens, and keeps the findings of each content', async () => {
    const { pages } = await runWith('content', CONTENT_PATHS[0], 1);
    for (const path of CONTENT_PATHS) {
      expect(mainsOf(pages, path).map(({ name, payload }) => [name, payload.status, payload.reusedFrom]), path).toEqual([
        ['絞り込み', 'VERIFIED', undefined], ['並べ替え', 'VERIFIED', undefined], ['開く', 'VERIFIED', undefined],
      ]);
    }
    const last = pages.find(({ pageUrl }) => pageUrl === `${server.origin}${CONTENT_PATHS[2]}`);
    const opened = mainsOf(pages, CONTENT_PATHS[2]).map(({ payload }) => payload.openedState?.stateId);
    const findingOf = (stateId: string | undefined): boolean => last?.findings.some(({ ruleId, evidenceRefs }) => ruleId.startsWith('A11Y_')
      && evidenceRefs.some((id) => last.evidence.some((record) => record.evidenceId === id && record.capture?.stateId === stateId))) ?? false;
    expect(opened.map(findingOf)).toEqual([true, true, false]);
    // 中身の分からないボタンも、読み込んだときからあったものは、開いた先で繰り返さない（押した自分だけをもう一度見る）。
    for (const record of pages.flatMap(({ evidence }) => evidence)) {
      if (record.type === 'interaction' && record.payload.pressTrail !== undefined) {
        expect(record.payload.candidateId).toBe(record.payload.pressTrail.at(-1)?.candidateId);
      }
    }
  });

  it('opens the buttons that a press brings in, even when they look like the buttons of the first screen', async () => {
    const { pages } = await runWith('tab', TAB_PATH, 1);
    const nested = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail?.length === 1
      ? [`${record.payload.evidence.before?.accessibleName ?? ''} ${record.payload.status} ${String(record.payload.openedState !== undefined)}`] : [])));
    expect(nested).toEqual(expect.arrayContaining(['詳細 VERIFIED true', '明細 VERIFIED true']));
    expect(pages[0]?.findings.filter(({ ruleId }) => ruleId.startsWith('A11Y_')).length).toBeGreaterThan(0);
  });

  // REV-338 2 回目の I-1: 2 つ目以降の区画と、query の値だけが違う 2 つ目の画面の中の、同じ見た目のボタンも押す。
  it('opens the same looking buttons of every region, and of the screens that differ only in a query value', async () => {
    const { pages: [regions] } = await runWith('regions', REGIONS_PATH, 1);
    const nameOf = new Map((regions?.evidence ?? []).flatMap((record) => (record.type === 'interaction' ? [[record.payload.candidateId, record.payload.evidence.before?.accessibleName ?? ''] as const] : [])));
    const openedIn = (regions?.evidence ?? []).flatMap((record) => (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail?.length === 1 && record.payload.status === 'VERIFIED'
      ? [`${nameOf.get(record.payload.pressTrail[0]?.candidateId ?? '') ?? ''}>${nameOf.get(record.payload.candidateId) ?? ''}`] : []));
    expect(openedIn).toEqual(expect.arrayContaining(['区画 B>詳細', '区画 B>明細', '区画 C>詳細', '区画 C>明細']));
    expect(regions?.findings.map(({ ruleId }) => ruleId)).toEqual(expect.arrayContaining(['A11Y_IMAGE_ALT', 'A11Y_LABEL']));
    const { pages } = await runWith('query', QUERY_PATHS[0], 1);
    for (const path of QUERY_PATHS) {
      const nested = (pages.find(({ pageUrl }) => pageUrl === `${server.origin}${path}`)?.evidence ?? []).flatMap((record) => (
        record.type === 'interaction' && record.payload.pressTrail?.length === 1 ? [`${record.payload.evidence.before?.accessibleName ?? ''} ${record.payload.status}`] : []));
      expect(nested, path).toContain('詳細 VERIFIED');
    }
    expect(pages.find(({ pageUrl }) => pageUrl === `${server.origin}${QUERY_PATHS[1]}`)?.findings.map(({ ruleId }) => ruleId)).toContain('A11Y_LABEL');
  });

  it('never presses the delete button even when the two buttons of the same ID swap their places between the loads', async () => {
    const { pages } = await runWith('swapped', SWAPPED_PATH, 1);
    const checks = mainsOf(pages, SWAPPED_PATH);
    expect(checks.map(({ payload }) => payload.identityOccurrence)).toEqual([{ position: 1, count: 2 }, { position: 2, count: 2 }]);
    // 押した候補は、押す直前に読んだ削除でないボタンだけ（順番が替わって削除のボタンに当たれば、押す直前の判定で止まる）。
    expect(checks.filter(({ payload }) => payload.reason === 'DESTRUCTIVE_ACTION_SKIPPED').length).toBeGreaterThan(0);
    for (const { payload } of checks) {
      expect(payload.evidence.before?.destructiveAction).toBe(payload.reason === 'DESTRUCTIVE_ACTION_SKIPPED');
    }
  });
});
