// PERF-08 の 8-M（設計書 `doc/design/2026-11-26-beaksight-perf-08-stage-pipeline-design.md` 3 章）: 本物のジョブの管理とワーカーの段の連鎖（点検 → 操作のさがし →
// READ。`tests/helpers/lane-login-chain.ts`）を、点検と操作のさがしを P=2（依存の注入。READ も同じ値）で 1 回流し、段の間の空きと段の終わりの尻尾を数える手動の
// 入口。普通のテストの組には入れない（`.perf.ts`）。製品のコードは変えない。
//
// 流し方（ブラウザは同時に 1 本）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/stage-pipeline-gap.perf.ts
// - 時刻: 親とワーカーのメッセージを送った時刻、サイトに届いた要求の時刻、DTIME の `atMs`（起点は Run の始めに入切の口を呼んだ時刻）をそろえて ms で比べる。
// - 結果は出力のフォルダの `stage-pipeline-gap.json`（数えた値）と、点検・操作のさがしの `debug-timing.jsonl` の写し。端末のメモリの使用が 70% を超えていたら流さない。
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEBUG_TIMING_FILE_NAME } from '../../src/core/debug-timing.js';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { runLaneLoginChain } from '../helpers/lane-login-chain.js';
import { LANE_LOGIN_PATHS, startLaneLoginSite } from '../helpers/lane-login-site.js';

const MEMORY_LIMIT_RATIO = 0.7;
const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const PARALLELISM = 2;
/** 画面の文書の path（ログイン・入口・`/p/` の画面）。 */
const DOCUMENT_PATHS: ReadonlySet<string> = new Set([LANE_LOGIN_PATHS.login, LANE_LOGIN_PATHS.home, ...LANE_LOGIN_PATHS.pages]);

const memoryRatio = (): number => 1 - freemem() / totalmem();

interface TimingLine {
  readonly point: string;
  readonly atMs: number;
  readonly lane?: number;
  readonly counts?: Readonly<Record<string, number>>;
}

const readTiming = async (directory: string | null): Promise<{ readonly text: string; readonly lines: readonly TimingLine[] }> => {
  if (directory === null || !existsSync(join(directory, DEBUG_TIMING_FILE_NAME))) return { text: '', lines: [] };
  const text = await readFile(join(directory, DEBUG_TIMING_FILE_NAME), 'utf8');
  return { text, lines: text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as TimingLine) };
};

/** 段の作業の終わり（絶対の ms）と、レーンごとの最後の作業の終わり（点検は実行を終えた時刻、操作のさがしは画面の終わり）。 */
const laneEndsOf = (lines: readonly TimingLine[], anchor: number, point: 'PAGE_WORK' | 'DISCOVERY_PAGE'): {
  readonly lastCommit: number | null; readonly firstLine: number | null; readonly laneLastFinished: Record<string, number>;
} => {
  const rows = lines.filter((line) => line.point === point);
  const laneLastFinished: Record<string, number> = {};
  for (const row of rows) {
    const finished = anchor + row.atMs - (point === 'PAGE_WORK' ? (row.counts?.['commitWaitMs'] ?? 0) : 0);
    const lane = String(row.lane ?? 0);
    laneLastFinished[lane] = Math.max(laneLastFinished[lane] ?? 0, finished);
  }
  return {
    lastCommit: rows.length === 0 ? null : anchor + Math.max(...rows.map(({ atMs }) => atMs)),
    firstLine: lines.length === 0 ? null : anchor + Math.min(...lines.map(({ atMs }) => atMs)),
    laneLastFinished,
  };
};

describe('PERF-08 8-M: the manual measurement of the gaps between the chained stages', () => {
  it('runs the chain once at P=2 and counts the gaps and the tails', async () => {
    if (OUTPUT === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT is required');
    await mkdir(OUTPUT, { recursive: true });
    if (memoryRatio() > MEMORY_LIMIT_RATIO) {
      await writeFile(join(OUTPUT, 'stage-pipeline-gap.json'), `${JSON.stringify({ stopped: 'MEMORY', memoryRatio: memoryRatio() })}\n`, 'utf8');
      return;
    }
    // サイトの記録の時刻の起点（`startLaneLoginSite` は最初の await の前に起点を取る）。
    const siteOrigin = Date.now();
    const site = await startLaneLoginSite({ policy: 'multi', variant: 'cookie-sid' });
    const work = await mkdtemp(join(tmpdir(), 'beaksight-stage-gap-perf-'));
    const messages: { readonly from: string; readonly type: string; readonly at: number }[] = [];
    const anchors: { audit: number[]; discovery: number[] } = { audit: [], discovery: [] };
    let maxMemory = memoryRatio();
    const watch = setInterval(() => { maxMemory = Math.max(maxMemory, memoryRatio()); }, 1_000);
    try {
      const startedAt = Date.now();
      const run = await runLaneLoginChain({
        site, workDirectory: work, launch: () => launchHeadlessChromium(), laneLogin: true, parallelism: PARALLELISM, auditParallelism: PARALLELISM,
        debugTimingSwitches: {
          audit: async () => { anchors.audit.push(Date.now()); return true; },
          discovery: async () => { anchors.discovery.push(Date.now()); return true; },
        },
        onMessage: (from, type, at) => { messages.push({ from, type, at }); },
      });
      const endedAt = Date.now();
      const audit = await readTiming(run.auditRunDirectory);
      const discovery = await readTiming(run.discoveryRunDirectory);
      await writeFile(join(OUTPUT, 'audit-debug-timing.jsonl'), audit.text, 'utf8');
      await writeFile(join(OUTPUT, 'discovery-debug-timing.jsonl'), discovery.text, 'utf8');
      const documents = site.arrivals
        .filter(({ origin, method, path }) => origin === 'app' && method === 'GET' && DOCUMENT_PATHS.has(path))
        .map(({ at, path }) => ({ at: siteOrigin + at, path }));
      const finishes = messages.filter(({ from, type }) => from === 'worker' && type === 'FINISHED').map(({ at }) => at);
      const firstDocumentAfter = (at: number): { readonly at: number; readonly path: string } | null => documents.find((row) => row.at > at) ?? null;
      const auditEnds = laneEndsOf(audit.lines, anchors.audit[0] ?? Number.NaN, 'PAGE_WORK');
      const discoveryEnds = laneEndsOf(discovery.lines, anchors.discovery[0] ?? Number.NaN, 'DISCOVERY_PAGE');
      const summary = {
        startedAt, endedAt, totalMs: endedAt - startedAt, maxMemoryRatio: maxMemory,
        chain: { state: run.chain?.state ?? null, stopReason: run.chain?.stopReason ?? null }, jobStates: run.jobStates,
        auditExecutions: run.auditExecutions, readCheckSeriesCarried: run.readCheckSeriesCarried,
        anchors, finishes,
        messages: messages.map(({ from, type, at }) => ({ from, type, atMs: at - startedAt })),
        documents: documents.map(({ at, path }) => ({ atMs: at - startedAt, path })),
        audit: { ...auditEnds, firstDocument: firstDocumentAfter(startedAt) },
        discovery: { ...discoveryEnds, firstDocument: finishes[0] === undefined ? null : firstDocumentAfter(finishes[0]) },
        readCheck: { firstDocument: finishes[1] === undefined ? null : firstDocumentAfter(finishes[1]) },
      };
      await writeFile(join(OUTPUT, 'stage-pipeline-gap.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
      expect(run.chain?.state).toBe('FINISHED');
    } finally {
      clearInterval(watch);
      await site.close();
      await rm(work, { recursive: true, force: true });
    }
  });
});
