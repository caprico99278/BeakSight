// C-06（開いた状態の確かめ直しで、変わっていないときの集め直しを省く案）の判断の証拠の結合のテスト（既定の Chromium。サーバは 127.0.0.1 だけ）。
// - 開いた状態で、1 回目の axe が終わった後に CSS だけ（CSSOM の規則の追加と Web Animations。DOM の属性・中身は変えない）で色・位置・表示が変わると、
//   その状態の確かめ直しで、後から出た問題が `LATE` になり、本体の Finding にも入る（確かめ直しの Evidence を参照する）。
// - 同じ変化の前と後で、DOM の Evidence（記録する形）・欄の値の digest・文書のスクロール位置は同じ。つまり「DOM の digest と画面の位置が同じなら
//   集め直しを省く」条件では、この 3 つの `LATE` を落とす。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserContextFactory } from '../../src/browser/context-factory.js';
import type { Viewport } from '../../src/config/types.js';
import type { PageAuditOutcome } from '../../src/core/contracts.js';
import { createPageId } from '../../src/core/ids.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import { collectDomEvidence, recordedDomEvidenceOf } from '../../src/evidence/dom-collector.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { testContextsOf, useHeadlessChromium } from '../helpers/chromium.js';
import { withGuardedPassivePage } from '../helpers/gate-harness.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createTestNavigationPacer } from '../helpers/navigation-pacer.js';
import { createTestConfig, TEST_FACTORY_OPTIONS } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const VIEWPORT: Viewport = Object.freeze({ width: 1280, height: 800 });

/** 変化を起こす、ページの中の関数の名前（変化の前後の DOM を比べるテストも、同じ関数を呼ぶ）。 */
const CHANGE_FUNCTION_NAME = 'applyStyleChange';

interface CssOnlyScene {
  readonly name: string;
  /** 初めの規則（`<style id="late">` の中身）。 */
  readonly style: string;
  /** 開くと見える区画の中身。 */
  readonly panel: string;
  /** CSS だけを変える処理（ページの中の文）。 */
  readonly change: string;
  /** 変化で後から出る問題の Rule。 */
  readonly ruleId: string;
  /** その指摘が参照する、確かめ直しの Evidence の種類。 */
  readonly evidenceType: 'accessibility' | 'layout';
  /** 変化が起きたことを読む値（ページの中で読む）。 */
  readonly probe: (page: Page) => Promise<string | number>;
}

const insertRule = (rule: string): string => `const sheet = document.getElementById('late').sheet; sheet.insertRule(${JSON.stringify(rule)}, sheet.cssRules.length);`;

const SCENES: readonly CssOnlyScene[] = Object.freeze([
  {
    // 色: 文字の色を、後ろの色との差が足りない色にする（axe の色差）。
    name: 'color',
    style: '#tone { color: #111; background: #fff; }',
    panel: '<p id="tone">色だけが変わる文字です。</p>',
    change: insertRule('#tone { color: #f2f2f2; }'),
    ruleId: 'COLOR_CONTRAST_VIOLATION',
    evidenceType: 'accessibility',
    probe: (page) => page.locator('#tone').evaluate((element) => getComputedStyle(element).color),
  },
  {
    // 位置: 画面の外に置いた固定の覆いを、Web Animations で内容を覆う位置へ動かす（主の layout の覆い）。
    name: 'position',
    style: '#drift { position: fixed; top: 0; left: 0; width: 100%; height: 70vh; background: #eee; z-index: 10; transform: translateY(-100vh); }',
    panel: '<div id="drift"></div>',
    change: "document.getElementById('drift').animate([{ transform: 'translateY(0)' }], { duration: 0, fill: 'forwards' });",
    ruleId: 'FIXED_ELEMENT_OCCLUSION',
    evidenceType: 'layout',
    probe: (page) => page.locator('#drift').evaluate((element) => element.getBoundingClientRect().top),
  },
  {
    // 表示: 規則で隠していた名前のないボタンを、規則の追加で見せる（axe のボタンの名前）。
    name: 'display',
    style: '#ghost { display: none; }',
    panel: '<button type="button" id="ghost"></button>',
    change: insertRule('#ghost { display: inline-block; }'),
    ruleId: 'A11Y_BUTTON_NAME',
    evidenceType: 'accessibility',
    probe: (page) => page.locator('#ghost').evaluate((element) => getComputedStyle(element).display),
  },
]);

/**
 * 開くボタンと、開くと見える区画。変化は、区画を開いた後の 1 回目の axe が終わった時に 1 回だけ起こす（`window.axe` に入る axe の `run` を包む。
 * 確かめ直しで axe が入り直すと、包みは外れる）。開く前の画面の axe では起こさない。
 */
const pageOf = ({ style, panel, change }: CssOnlyScene): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,">'
  + `<title>css only</title><style id="late">${style}</style></head><body><main><h1>見出し</h1><p>本文です。本文です。本文です。</p>`
  + '<button type="button" id="open" aria-expanded="false" aria-controls="panel">詳細</button>'
  + `<section id="panel" hidden><h2>詳細の中身</h2>${panel}</section></main><script>`
  + "const open = document.getElementById('open'); const panel = document.getElementById('panel');"
  + "open.addEventListener('click', () => { open.setAttribute('aria-expanded', 'true'); panel.hidden = false; });"
  + `window.${CHANGE_FUNCTION_NAME} = () => { ${change} };`
  + 'let installed; let changed = false;'
  + "Object.defineProperty(window, 'axe', { configurable: true, set(value) { installed = value; }, get() {"
  + "  if (installed !== undefined && typeof installed.run === 'function' && installed.run.changesStyleAfter !== true) {"
  + '    const run = installed.run;'
  + `    const wrapped = function (...args) { return run.apply(this, args).then((results) => { if (!panel.hidden && !changed) { changed = true; window.${CHANGE_FUNCTION_NAME}(); } return results; }); };`
  + '    wrapped.changesStyleAfter = true; installed.run = wrapped; }'
  + '  return installed; } });'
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

const serve = async (scene: CssOnlyScene): Promise<string> => {
  const body = pageOf(scene);
  server = await startLoopbackHttpServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  });
  return server.origin;
};

const audit = async (scene: CssOnlyScene): Promise<PageAuditOutcome> => {
  const origin = await serve(scene);
  const config = createTestConfig(origin, '/', {
    viewports: { stressWidths: [] },
    audit: { performance: false, accessibility: true, screenshots: false, interactions: true },
  });
  const allocator = new IdAllocator();
  const root = await mkdtemp(join(tmpdir(), 'beaksight-opened-css-'));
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
  return outcome;
};

describe('C-06: the recheck of an opened state keeps the problems that only CSS brings later', () => {
  it.each(SCENES)('marks the $ruleId finding LATE when only the $name changes by CSS after the first axe run', async (scene) => {
    const { result } = await audit(scene);

    // 最初の画面から押した、開いた状態（Desktop）。
    const opened = result.evidence.flatMap((record) =>
      (record.type === 'interaction' && record.viewport === 'desktop' && record.payload.pressTrail === undefined && record.payload.openedState?.status === 'AUDITED'
        ? [record.payload.openedState] : []));
    expect(opened).toHaveLength(1);
    const [state] = opened;
    expect(state?.recheck?.status).toBe('RECHECKED');
    const marks = (state?.recheck?.findings ?? []).filter(({ ruleId }) => ruleId === scene.ruleId);
    expect(marks.map(({ state: mark }) => mark)).toEqual(['LATE']);

    // `LATE` の指摘は本体の Finding にあり、その状態の確かめ直しの Evidence を参照する。
    const late = result.findings.find(({ fingerprint }) => fingerprint === marks[0]?.fingerprint);
    expect(late?.ruleId).toBe(scene.ruleId);
    const referenced = result.evidence.find(({ evidenceId }) => evidenceId === late?.evidenceRefs[0]);
    expect(referenced).toMatchObject({ type: scene.evidenceType, viewport: 'desktop', capture: { phase: 'recheck', stateId: state?.stateId } });
  });

  it.each(SCENES)('keeps the DOM evidence, the field values digest and the scroll position when only the $name changes', async (scene) => {
    const origin = await serve(scene);
    const factory = new BrowserContextFactory(browser, createTestConfig(origin, '/'), () => new SafetyLedger(), TEST_FACTORY_OPTIONS);
    const serialized = (page: Page): Promise<string> => page.evaluate(() => document.documentElement.outerHTML);
    const { before, after, probed, markup } = await withGuardedPassivePage(factory, VIEWPORT, async (page) => {
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      await page.locator('#open').click();
      const first = await collectDomEvidence(page, createPageId(1));
      const probedBefore = await scene.probe(page);
      const markupBefore = await serialized(page);
      await page.evaluate((name) => { (window as unknown as Record<string, () => void>)[name]!(); }, CHANGE_FUNCTION_NAME);
      const second = await collectDomEvidence(page, createPageId(1));
      return { before: first, after: second, probed: [probedBefore, await scene.probe(page)] as const, markup: [markupBefore, await serialized(page)] as const };
    });

    // CSS は変わった。DOM（属性と中身を含む文書の全体）は変わらない。
    expect(probed[1]).not.toEqual(probed[0]);
    expect(markup[1]).toBe(markup[0]);
    // DOM の Evidence（記録する形。スクロール位置を含む）と、欄の値の digest は同じ。
    expect(recordedDomEvidenceOf(after)).toEqual(recordedDomEvidenceOf(before));
    expect(after.scrollPosition).toEqual(before.scrollPosition);
    expect(after.fieldValuesDigest).toBe(before.fieldValuesDigest);
  });
});
