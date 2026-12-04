// Q21（C-10）: axe の注入の本文を、`@axe-core/playwright` の既定（axe-core の `axe.js`）と、同じパッケージの圧縮形（`axe.min.js`。本番の
// `accessibility-collector.ts` が渡すもの）で比べる手動の入口。普通のテストの組には入れない（`.perf.ts`）。
//
// 流し方（ブラウザは同時に 1 本）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/axe-inject-benchmark.perf.ts
// - 同じ fixture（127.0.0.1 の静的なページ。違反と要確認を含む）・同じ page で、既定と圧縮を交互に ROUNDS 回ずつ流す。
// - 測る値: 本文のバイト数、`page.evaluate(本文)` 1 回の所要、legacy の方式の `analyze()` 全体の所要（中央値・最小・最大）、両方式の違反と要確認の
//   (rule id, target) の一覧が全部の回で同じか。結果は出力のフォルダの `axe-inject.json`。
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { AxeBuilder } from '@axe-core/playwright';
import { describe, expect, it } from 'vitest';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer } from '../helpers/loopback-server.js';

const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const ROUNDS = 11;

const PAGE = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>axe inject</title></head><body><main>'
  + '<h1>見出し</h1>'
  + '<button id="wrong" aria-label="button-1">送信</button>'
  + '<button id="low" style="color: #aaa; background: #fff">押せる</button>'
  + '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" id="noalt">'
  + '<input id="nolabel">'
  + '<p style="color:#777;background:linear-gradient(#fff,#eee)">背景が決まらない文字</p>'
  + '<a href="#"></a>'
  + '</main></body></html>';

const requireFromAxeBuilder = createRequire(createRequire(import.meta.url).resolve('@axe-core/playwright'));
const axeCoreMain = requireFromAxeBuilder.resolve('axe-core');
/** `@axe-core/playwright` が既定で注入する本文（`axe-core` の `source`）。 */
const DEFAULT_SOURCE = (requireFromAxeBuilder('axe-core') as { readonly source: string }).source;
const MINIFIED_SOURCE = readFileSync(join(dirname(axeCoreMain), 'axe.min.js'), 'utf8');

type Variant = 'default' | 'minified';
const sourceOf = (variant: Variant): string => (variant === 'default' ? DEFAULT_SOURCE : MINIFIED_SOURCE);

interface AxeList { readonly violations: readonly string[]; readonly incomplete: readonly string[] }

const summaryOf = (values: readonly number[]): { median: number; min: number; max: number; samples: readonly number[] } => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[middle] ?? Number.NaN : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2;
  return { median, min: sorted[0] ?? Number.NaN, max: sorted.at(-1) ?? Number.NaN, samples: values };
};

describe('Q21 C-10: the manual measurement of the axe injection source', () => {
  it('measures the default source and the minified source alternately on the same page', async () => {
    if (OUTPUT === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT is required');
    await mkdir(OUTPUT, { recursive: true });
    const server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    });
    const browser = await launchHeadlessChromium();
    const injectMs: Record<Variant, number[]> = { default: [], minified: [] };
    const analyzeMs: Record<Variant, number[]> = { default: [], minified: [] };
    const lists: Record<Variant, string[]> = { default: [], minified: [] };
    try {
      const page = await browser.newPage();
      const url = `${server.origin}/axe-inject`;
      for (let round = 0; round < ROUNDS; round += 1) {
        // 回ごとに先に流す方式を入れ替える（順の偏りを避ける）。
        const order: readonly Variant[] = round % 2 === 0 ? ['default', 'minified'] : ['minified', 'default'];
        for (const variant of order) {
          await page.goto(url, { waitUntil: 'load' });
          const injectStart = performance.now();
          await page.evaluate(sourceOf(variant));
          injectMs[variant].push(performance.now() - injectStart);

          await page.goto(url, { waitUntil: 'load' });
          const builder = variant === 'default' ? new AxeBuilder({ page }) : new AxeBuilder({ page, axeSource: MINIFIED_SOURCE });
          const analyzeStart = performance.now();
          const results = await builder.setLegacyMode(true).analyze();
          analyzeMs[variant].push(performance.now() - analyzeStart);
          const list: AxeList = {
            violations: results.violations.flatMap((rule) => rule.nodes.map((node) => `${rule.id} ${JSON.stringify(node.target)}`)).sort(),
            incomplete: results.incomplete.flatMap((rule) => rule.nodes.map((node) => `${rule.id} ${JSON.stringify(node.target)}`)).sort(),
          };
          lists[variant].push(JSON.stringify(list));
        }
      }
    } finally {
      await browser.close();
      await server.close();
    }
    const distinctLists = new Set([...lists.default, ...lists.minified]);
    const [onlyList] = distinctLists;
    const result = {
      rounds: ROUNDS,
      axeCoreVersion: (requireFromAxeBuilder('axe-core/package.json') as { readonly version: string }).version,
      sourceBytes: { default: Buffer.byteLength(DEFAULT_SOURCE, 'utf8'), minified: Buffer.byteLength(MINIFIED_SOURCE, 'utf8') },
      injectMs: { default: summaryOf(injectMs.default), minified: summaryOf(injectMs.minified) },
      analyzeMs: { default: summaryOf(analyzeMs.default), minified: summaryOf(analyzeMs.minified) },
      sameAxeResults: distinctLists.size === 1,
      axeResults: onlyList === undefined ? null : JSON.parse(onlyList) as AxeList,
    };
    await writeFile(join(OUTPUT, 'axe-inject.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    expect(result.sameAxeResults).toBe(true);
    expect(result.axeResults?.violations.length).toBeGreaterThan(0);
    expect(result.axeResults?.incomplete.length).toBeGreaterThan(0);
  });
});
