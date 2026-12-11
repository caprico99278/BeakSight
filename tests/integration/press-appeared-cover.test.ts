// DEF-421: 押下で現れたパネルの下に隠れた本文のボタンを、1 つずつ開き直して押しに行かないこと。本物の factory・Guard・Page Auditor・Run Coordinator で見る。
// - 全面のパネル: 押した直後には画面の外で分からなかった本文のボタンも、最後の読みでパネル（押下で現れた部分）に覆われていれば、開き直さずに記録する。
// - 覆いが本文の板（押下と関係のない覆い）の画面: 今までどおり開き直して押す。
// - 読み取りでない要求は届かず、違反 0。指摘は、今までの判定（覆いが押下で現れたかを読まない）と同じ。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** 真なら、今までの判定（覆いが押下で現れたかを読まない）。 */
const earlier = vi.hoisted(() => ({ only: false }));
// DEF-422: 覆いの出どころはまとめた読みの中で読むので、今までの判定は、押下で現れた部分を渡さない読みで作る。
vi.mock('../../src/interaction/isolated-auditor.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/isolated-auditor.js')>();
  return {
    ...actual,
    readCoveredCandidates: async (...[page, asked, pressed, deadlineAtMs, options]: Parameters<typeof actual.readCoveredCandidates>) =>
      actual.readCoveredCandidates(page, asked, pressed, deadlineAtMs, earlier.only ? { ...options, appeared: null } : options),
  };
});

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 50;
const times = (count: number, of: (index: number) => string): string => Array.from({ length: count }, (_, index) => of(index + 1)).join('');
/** 本文のボタン（板に覆われ、主の画面でも決まらない）。縦に長く並べ、押した直後には画面の外の物を作る。 */
const BODY = times(8, (index) => `<section style="height:320px"><h2>節 ${String(index)}</h2><div style="position:relative;display:inline-block">`
  + `<button type="button">詳しく ${String(index)}</button><div style="position:absolute;inset:0"></div></div></section>`);
/** 「メニュー」を押すと、`style` のパネル（中に開閉 2 つ）を足す画面。 */
const page = (style: string): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>パネル</title></head>'
  + '<body style="margin:0"><header style="position:fixed;top:0;left:0;right:0;height:56px;background:#eee;z-index:10">'
  + '<button type="button" id="menu" aria-expanded="false">メニュー</button></header>'
  + `<main style="padding-top:60px"><h1>本文</h1>${BODY}</main>`
  + '<script>document.addEventListener("click",({target})=>{const b=target.closest("button");if(!b)return;'
  + `if(b.id==="menu"&&!document.getElementById("panel")){b.setAttribute("aria-expanded","true");const p=document.createElement("div");p.id="panel";p.style.cssText=${JSON.stringify(style)};`
  + 'p.innerHTML="<h2>案内</h2><button type=button class=sub aria-expanded=false>項目 甲</button><button type=button class=sub aria-expanded=false>項目 乙</button><div id=deep></div>";'
  + 'document.body.append(p);}'
  + 'if(b.matches(".sub")){b.setAttribute("aria-expanded","true");document.getElementById("deep").innerHTML="<h3>"+b.textContent+"の中</h3>";}'
  + '});</script></body></html>';
const PAGES: Readonly<Record<string, string>> = {
  // 全面のパネル（モーダルの印なし）。
  '/full': page('position:fixed;inset:0;z-index:20;background:#fff;overflow:auto'),
  // 右から 8 割のパネル。本文のボタン（左）は、パネルでなく板に覆われる。
  '/board': page('position:fixed;top:0;bottom:0;right:0;width:80%;z-index:20;background:#fff'),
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
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-press-appeared-cover-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runOf(path: string, name: 'now' | 'earlier' = 'now') {
  requests = [];
  earlier.only = name === 'earlier';
  const config = createTestConfig(server.origin, path, {
    crawl: { minNavigationIntervalMs: INTERVAL_MS },
    viewports: { stressWidths: [] },
    audit: { performance: false, screenshots: false, accessibility: true, interactions: true },
    output: { directory: join(workDirectory, `${name}-${path.slice(1)}`) },
  });
  const result = await new RunCoordinator({
    observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
    config, launchBrowser: launcher.launcher, createSafetyLedger: () => new SafetyLedger(), clock: SYSTEM_CLOCK, 
    outputDirectory: config.output.directory, pageWorkParallelism: 1,
  }).run();
  const pages: PageAuditResult[] = [];
  for (let index = 0; index < result.pages.length; index += 1) {
    pages.push(await result.pages.decode(index));
  }
  expect(requests.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
  expect(result.run.safety.invariantViolationCount).toBe(0);
  const lines = pages.flatMap(({ evidence }) => evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : [])))
    .map(({ pressTrail, evidence, reason, observedIn }) => `${String(pressTrail?.length ?? 0)} ${evidence.before?.accessibleName ?? ''} ${reason}${observedIn === undefined ? '' : ' READ'}`);
  const documents = requests.filter(({ url }) => url === path).length;
  console.info(`[DEF-421] ${name} ${path}: documents ${String(documents)}\n  ${lines.join('\n  ')}`);
  return {
    documents,
    // パネルを開いた後の、覆われた本文のボタン（開き直して押した物と、開き直さずに記録した物）。
    reopened: lines.filter((line) => /^[1-9]\d* 詳しく \d+ TARGET_COVERED_BY_OTHER$/u.test(line)),
    read: lines.filter((line) => /^[1-9]\d* 詳しく \d+ TARGET_COVERED_BY_OTHER READ$/u.test(line)),
    findings: [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId, groupingKeys }) => `${ruleId} ${JSON.stringify(groupingKeys ?? [])}`)))].sort(),
  };
}

describe('DEF-421: the body buttons under a panel the press brought up', () => {
  it('records them without a load under a full panel', async () => {
    const before = await runOf('/full', 'earlier');
    const now = await runOf('/full');
    expect(before.reopened.length).toBeGreaterThan(0);
    expect(now.reopened).toEqual([]);
    expect(now.read).toHaveLength(before.read.length + before.reopened.length);
    expect(now.documents).toBe(before.documents - before.reopened.length);
    expect(now.findings).toEqual(before.findings);
  });

  it('presses them as before when a board in the body covers them', async () => {
    const now = await runOf('/board');
    expect(now.reopened.length).toBeGreaterThan(0);
  });
});
