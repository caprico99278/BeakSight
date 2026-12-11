// DEF-374（設計書 `doc/design/2026-12-01-beaksight-def-374-expand-only-what-press-changed-design.md` 4 章）: 本物の factory・Guard・Page Auditor・Run Coordinator で、
// 独立の部品（選ぶ項目・同じ名前の開閉・同じ名前の小窓のボタン・遅れて出る帯）の 1 画面を点検し、押下が変えなかった物を押し直さないことを見る。
// - 今までの判定（要素を見分けない。`unchangedCandidatesOf` を空にする）の Run と、読み込みの数・開いた状態の構造・指摘を比べる。読み取りでない要求は届かず、違反 0。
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

/** 真なら、押下が変えなかった候補を見分けない（今までの判定だけ）。 */
const earlier = vi.hoisted(() => ({ only: false }));
vi.mock('../../src/interaction/discover-candidates.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/discover-candidates.js')>();
  return {
    ...actual,
    unchangedCandidatesOf: (...args: Parameters<typeof actual.unchangedCandidatesOf>) => (earlier.only ? [] : actual.unchangedCandidatesOf(...args)),
  };
});

// DEF-390: 今までの判定の Run は、このページの決まった確かめも見ない（候補の場所を読まない）。
vi.mock('../../src/interaction/notification-overlay.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/interaction/notification-overlay.js')>();
  return { ...actual, readCandidatePlaces: async (...args: Parameters<typeof actual.readCandidatePlaces>) => (earlier.only ? null : actual.readCandidatePlaces(...args)) };
});

/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 100;
const ITEMS = 2;
const DISCLOSURES = 2;
const DIALOGS = 2;
const times = (count: number, of: (index: number) => string): string => Array.from({ length: count }, (_, index) => of(index + 1)).join('');
const BODY = `<div role="tablist" aria-label="項目">${times(ITEMS, (index) => `<button type="button" role="tab" class="item" aria-selected="false">項目 ${String(index)}</button>`)}</div>`
  + '<div id="panel"></div>'
  + times(DISCLOSURES, (index) => `<p>本文 ${String(index)}</p><button type="button" class="more" data-name="操作 ${String(index)}">続きを読む</button><div></div>`)
  + times(DIALOGS, () => '<button type="button" class="open">拡大</button>') + '<div id="dialogs"></div>';
// 項目を選ぶと、同じ名前の開閉と、項目ごとのボタンのある区画を作る。開閉は、開くと名前が変わり、中にボタンを作る。小窓は、開くたびに作る。
const SCRIPT = `<script>
document.addEventListener("click", ({ target }) => {
  const button = target.closest("button"); if (button === null) return;
  if (button.matches(".item")) {
    for (const other of document.querySelectorAll(".item")) other.setAttribute("aria-selected", String(other === button));
    document.getElementById("panel").innerHTML = '<h2>区画</h2><button type="button" class="more" data-name="区画の操作">続きを読む</button><div></div><button type="button">' + button.textContent + ' の操作</button>';
  } else if (button.matches(".more")) {
    const opened = button.textContent === "続きを読む"; button.textContent = opened ? "閉じる" : "続きを読む"; button.classList.toggle("opened", opened);
    button.nextElementSibling.innerHTML = opened ? '<button type="button">' + button.dataset.name + '</button>' : '';
  } else if (button.matches(".open")) {
    document.getElementById("dialogs").innerHTML = '<div role="dialog" aria-modal="true" aria-label="小窓" style="position:fixed;inset:0;background:#fff"><button type="button" class="x"></button>'
      + '<button type="button" class="close">小窓を閉じる</button></div>';
  } else if (button.matches(".close")) document.getElementById("dialogs").innerHTML = "";
});
BAND
</script>`;
/** 読み込みの後に時間で出る帯。 */
const BAND = 'setTimeout(() => { const band = document.createElement("button"); band.type = "button"; band.textContent = "帯"; document.body.append(band); }, 1_500);';
const pageOf = (band: boolean): string => '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>部品</title></head>'
  + `<body><main><h1>部品</h1>${BODY}</main>${SCRIPT.replace('BAND', band ? BAND : '')}</body></html>`;

let server: LoopbackHttpServer;
let workDirectory: string;
let requests: { readonly method: string; readonly url: string }[] = [];
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startLoopbackHttpServer((request, response) => {
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url });
    response.writeHead(url === '/' || url === '/band' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(pageOf(url === '/band'));
  });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-opened-state-expansion-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function runWith(name: string, path: '/' | '/band', parallelism = 1) {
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
  return {
    documents: requests.filter(({ url }) => url === path).length,
    seconds: Math.round((performance.now() - startedAt) / 1_000),
    structures: [...new Set(interactions.flatMap(({ openedState }) => (openedState?.status === 'AUDITED' ? [openedState.structureKey] : [])))].sort(),
    trails: interactions.filter(({ openedState }) => openedState?.status === 'AUDITED').map(({ pressTrail, evidence }) =>
      `${'押した並び '.repeat(pressTrail?.length ?? 0)}${evidence.before?.accessibleName ?? ''}`),
    reasons: Object.fromEntries([...new Set(interactions.map(({ reason }) => reason))].map((reason) => [reason, interactions.filter((other) => other.reason === reason).length])),
    nested: interactions.filter(({ pressTrail }) => pressTrail !== undefined).map(({ pressTrail, evidence }) => `${String(pressTrail?.length)} ${evidence.before?.accessibleName ?? ''}`),
    lost: interactions.filter(({ reason }) => reason === 'TRAIL_NOT_REPRODUCED').map(({ evidence, reasonDetail }) => `${evidence.before?.accessibleName ?? ''} ${reasonDetail ?? ''}`),
    findings: [...new Set(pages.flatMap(({ findings }) => findings.map(({ ruleId, groupingKeys }) => `${ruleId} ${JSON.stringify(groupingKeys ?? [])}`)))].sort(),
    meaning: runMeaningOf({ result, pages }),
  };
}

/** T03: 今の P=1 の Run（`/`）は 1 回だけ流し、前との比べと 2 本のレーンの比べで使い回す（同じ設定。サーバの切り替え `earlier.only` は Run の始めに決まる）。 */
const serialOf = oncePerKey((path: '/') => runWith('now', path));

describe('DEF-374: one page of independent components with the real factory, Guard, Page Auditor and Run Coordinator', () => {
  it('presses in the opened states only what the press changed, and loses no finding', async () => {
    const before = await runWith('earlier', '/');
    const now = await serialOf('/');
    for (const [name, run] of [['before', before], ['now', now]] as const) {
      console.info(`[DEF-374] ${name}: documents ${String(run.documents)}, ${String(run.seconds)} s, opened ${String(run.structures.length)} ${JSON.stringify(run.trails)}, `
        + `reasons ${JSON.stringify(run.reasons)}, findings ${String(run.findings.length)}`);
    }
    expect(now.documents).toBeLessThan(before.documents);
    // 開いた先で押すのは、押下で現れた・変わった物と、押したボタン自身だけ。DEF-390: 続きを読むは、主の画面で決まった 2 つより多い 3 つ目を、1 つ目の項目の先で 1 回だけ
    // 確かめる（2 つ目の項目の先の 3 つ目は、同じボタン・同じ事実・同じ場所の 3 つが決まっているので省く）。
    expect(now.nested.filter((line) => line.endsWith('続きを読む'))).toEqual(['1 続きを読む']);
    expect(now.nested.filter((line) => line.endsWith('拡大'))).toEqual([]);
    expect(now.findings).toEqual(before.findings);
    // 失う開いた状態は、組み合わせだけが違う状態（2 段目から先）だけ。1 段目の開いた状態はすべて残る。
    const firstOf = (trails: readonly string[]) => trails.filter((trail) => !trail.startsWith('押した並び'));
    expect(firstOf(now.trails)).toEqual(firstOf(before.trails));
    expect(now.structures.filter((structure) => !before.structures.includes(structure))).toEqual([]);
  });

  it('presses the same with two lanes', async () => {
    const serial = await serialOf('/');
    const parallel = await runWith('now', '/', 2);
    expect(compareRunMeanings(serial.meaning, parallel.meaning).differences).toEqual([]);
    expect(parallel.documents).toBe(serial.documents);
  });

  it('presses nothing the press did not change, also with a band that appears in time', async () => {
    const now = await runWith('now', '/band');
    console.info(`[DEF-374] band now: documents ${String(now.documents)}, ${String(now.seconds)} s, opened ${String(now.structures.length)}, reasons ${JSON.stringify(now.reasons)}`
      + ` nested ${JSON.stringify(now.nested)}`);
    expect(now.nested.filter((line) => line.endsWith('拡大'))).toEqual([]);
    // DEF-379: 遅れて出る帯があっても、小窓の中の候補は確かめられる（囲む区画のない候補は、画面全体の照合だけなので、確かめられないことがある）。
    console.info(`[DEF-379] band lost ${JSON.stringify(now.lost)}`);
    expect(now.lost.filter((line) => line.startsWith('小窓を閉じる') || line.startsWith(' '))).toEqual([]);
  });
});
