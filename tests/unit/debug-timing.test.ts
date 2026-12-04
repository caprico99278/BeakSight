// DBG-1（設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.2）: 測りのための記録の共通部品（`src/core/debug-timing.ts`）。
// - 切: ファイルを作らず、時計も呼ばず、記録の関数は何もしない（測る処理の値はそのまま返す）。
// - 入: Run のフォルダの 1 つのファイルに、まとめて書く（flush のたびに足す）。画面の印は ID の形だけを書き、URL の query の値などは書かない。
// - 入切は設定ファイル（`local/debug-settings.json`。テストでは場所を渡す）の 1 か所。ない・壊れた・`true` でないときは切。
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEBUG_TIMING_FILE_NAME, DEBUG_TIMING_OFF, createDebugTimingLog, debugTimingSwitchOf, measureRunFinish, measuredRunFinishChunks, watchEventLoopDelay,
} from '../../src/core/debug-timing.js';

describe('DBG-1: the debug timing log', () => {
  let directory = '';

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'beaksight-debug-timing-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('does nothing when off: no file, no clock, and the measured work keeps its value', async () => {
    const log = createDebugTimingLog({ enabled: false, directory, now: () => { throw new Error('the clock is read while off'); } });
    expect(await log.measure('PRESS', () => ({ stateId: 'sha256:aa' }), async () => 7)).toBe(7);
    log.record(() => ({ point: 'DISCOVERY_PAGE', stateId: 'sha256:aa' }));
    await log.flush();
    expect(await readdir(directory)).toEqual([]);
  });

  it('writes the lines to one file at each flush when on, without the value of a query', async () => {
    let nowMs = 0;
    const log = createDebugTimingLog({ enabled: true, directory, now: () => nowMs });
    await log.measure('PRESS', () => ({ stateId: 'sha256:aa' }), async () => { nowMs += 30; });
    log.record(() => ({ point: 'REREAD', stateId: '/list?token=secret-value', ms: 5 }));
    expect(await readdir(directory)).toEqual([]);
    await log.flush();
    log.record(() => ({ point: 'DISCOVERY_PAGE', pageId: 'PAGE-000001', counts: { loads: 2 } }));
    await log.flush();
    const text = await readFile(join(directory, DEBUG_TIMING_FILE_NAME), 'utf8');
    expect(text).not.toContain('secret-value');
    expect(text.trim().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([
      { point: 'PRESS', stateId: 'sha256:aa', ms: 30, atMs: 30 },
      { point: 'REREAD', ms: 5, atMs: 30 },
      { point: 'DISCOVERY_PAGE', pageId: 'PAGE-000001', counts: { loads: 2 }, atMs: 30 },
    ]);
  });

  it('PERF-03 S3: writes atMs from the start and the lane, and keeps the order of overlapping flushes', async () => {
    let nowMs = 1_000;
    const writes: string[] = [];
    const pending: (() => void)[] = [];
    // 1 回目の書き込みは、2 回目より遅く終わる（並べなければ順が逆になる）。
    const append = (_path: string, text: string): Promise<void> => new Promise<void>((resolve) => {
      const done = (): void => { writes.push(text); resolve(); };
      if (pending.length === 0 && writes.length === 0) pending.push(done); else done();
    });
    const log = createDebugTimingLog({ enabled: true, directory, now: () => nowMs, append });
    nowMs = 1_250;
    log.record(() => ({ point: 'PAGE_WORK', pageId: 'PAGE-000001', lane: 1, counts: { pass: 1, commitWaitMs: 40 } }));
    const first = log.flush();
    log.record(() => ({ point: 'PRESS', lane: -1 }));
    const second = log.flush();
    await new Promise<void>((resolve) => setImmediate(resolve));
    pending.shift()?.();
    await Promise.all([first, second]);
    expect(writes.map((text) => JSON.parse(text) as unknown)).toEqual([
      { point: 'PAGE_WORK', pageId: 'PAGE-000001', counts: { pass: 1, commitWaitMs: 40 }, atMs: 250, lane: 1 },
      { point: 'PRESS', atMs: 250 },
    ]);
  });

  it('DEF-389: writes the labels of a press, and drops a label that is not a code or a digest', async () => {
    const writes: string[] = [];
    const log = createDebugTimingLog({ enabled: true, directory, now: () => 0, append: async (_path, text) => { writes.push(text); } });
    log.record(() => ({
      point: 'AUDIT_PRESS', labels: { why: 'CHANGED_FACTS:accessibleName', result: '/list?token=secret-value', 'a name': 'x' }, pageKey: { decided: 'FACTS', place: 'ROW x=1' },
    }));
    await log.flush();
    expect(JSON.parse(writes.join(''))).toEqual({ point: 'AUDIT_PRESS', labels: { why: 'CHANGED_FACTS:accessibleName' }, pageKey: { decided: 'FACTS' }, atMs: 0 });
  });

  it('DEF-393: writes the phases of a press, and drops a phase that is not a code or a number', async () => {
    const writes: string[] = [];
    const log = createDebugTimingLog({ enabled: true, directory, now: () => 0, append: async (_path, text) => { writes.push(text); } });
    log.record(() => ({
      point: 'AUDIT_PRESS', ms: 12, phases: { LOAD: 10, OTHER: 2, '/list?token=secret-value': 1, SETTLE: Number.NaN } as never,
      // DEF-409: 読み込みの完了の待ちの要求の数えも、同じく数と符号の鍵だけ。
      loadWait: { 'SAME:SCRIPT': 3, 'https://site/a.js': 1 },
    }));
    await log.flush();
    expect(JSON.parse(writes.join(''))).toEqual({ point: 'AUDIT_PRESS', ms: 12, phases: { LOAD: 10, OTHER: 2 }, loadWait: { 'SAME:SCRIPT': 3 }, atMs: 0 });
  });

  it('is on only when the settings file says debugTiming is true (no file, broken JSON and false are off)', async () => {
    const settings = join(directory, 'debug-settings.json');
    expect(await debugTimingSwitchOf(settings)).toBe(false);
    await writeFile(settings, JSON.stringify({ debugTiming: true }), 'utf8');
    expect(await debugTimingSwitchOf(settings)).toBe(true);
    await writeFile(settings, '{ "debugTiming": tru', 'utf8');
    expect(await debugTimingSwitchOf(settings)).toBe(false);
    await writeFile(settings, JSON.stringify({ debugTiming: false }), 'utf8');
    expect(await debugTimingSwitchOf(settings)).toBe(false);
  });

  it('Q45: measures a finish stage of chunks from the first chunk asked for to the end of reading, and passes the chunks unchanged', async () => {
    let nowMs = 0;
    const log = createDebugTimingLog({ enabled: true, directory, now: () => nowMs });
    async function* parts(): AsyncGenerator<string> {
      nowMs += 10;
      yield 'a';
      nowMs += 20;
      yield 'b';
    }
    const chunks = measuredRunFinishChunks(log, 'BUNDLE_PARTS', parts());
    nowMs = 100;
    const read: string[] = [];
    for await (const chunk of chunks) {
      read.push(chunk);
      nowMs += 5;
    }
    await measureRunFinish(log, 'WRITE_RUN', async () => { nowMs += 7; }, () => ({ pages: 3 }));
    await log.flush();
    const text = await readFile(join(directory, DEBUG_TIMING_FILE_NAME), 'utf8');
    expect(read).toEqual(['a', 'b']);
    expect(text.trim().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([
      { point: 'RUN_FINISH', part: 'BUNDLE_PARTS', ms: 40, atMs: 140 },
      { point: 'RUN_FINISH', part: 'WRITE_RUN', ms: 7, counts: { pages: 3 }, atMs: 147 },
    ]);
    expect(measuredRunFinishChunks(DEBUG_TIMING_OFF, 'REPORT_HTML', read)).toBe(read);
  });
});

// Q14（監査 C-04）: ページの作業ごとの event loop の遅れ（`perf_hooks.monitorEventLoopDelay`）。測りの記録が入のときだけヒストグラムを作り、作業の終わりに止めて、
// p50・p99・最大を ms で `counts` に写す。値は差し込んだ偽のヒストグラムで決める（実時間を待たない）。
describe('Q14: the event loop delay of a page work', () => {
  /** 偽のヒストグラム（値は ns。node の `IntervalHistogram` と同じく `count`・`max` は値、`percentile` は関数）。 */
  const fakeHistogram = (values: { readonly count: number; readonly p50: number; readonly p99: number; readonly max: number }) => ({
    enable: vi.fn(() => true),
    disable: vi.fn(() => true),
    count: values.count,
    max: values.max,
    percentile: vi.fn((percentile: number) => (percentile === 50 ? values.p50 : percentile === 99 ? values.p99 : Number.NaN)),
  });

  it('does not make a histogram when the debug timing is off, and gives no values', () => {
    const monitor = vi.fn(() => { throw new Error('a histogram is made while off'); });
    const watch = watchEventLoopDelay(DEBUG_TIMING_OFF, monitor);
    expect(watch.end()).toBeUndefined();
    expect(monitor).not.toHaveBeenCalled();
  });

  it('enables one histogram for each work without a resolution, and stops it once at the end with the values in ms', () => {
    const log = createDebugTimingLog({ enabled: true, directory: tmpdir(), now: () => 0, append: async () => undefined });
    const histogram = fakeHistogram({ count: 4, p50: 1_500_000, p99: 12_000_000, max: 30_000_000 });
    const monitor = vi.fn(() => histogram);

    const watch = watchEventLoopDelay(log, monitor);

    expect(monitor).toHaveBeenCalledOnce();
    expect(monitor).toHaveBeenCalledWith();
    expect(histogram.enable).toHaveBeenCalledOnce();
    expect(histogram.disable).not.toHaveBeenCalled();
    const values = { loopDelaySamples: 4, loopDelayP50Ms: 1.5, loopDelayP99Ms: 12, loopDelayMaxMs: 30 };
    expect(watch.end()).toEqual(values);
    expect(histogram.disable).toHaveBeenCalledOnce();
    // 例外の道の `finally` でも呼ぶので、2 回目は止め直さず、同じ値を返す。
    expect(watch.end()).toEqual(values);
    expect(histogram.disable).toHaveBeenCalledOnce();

    // 作業ごとに別のヒストグラム（Run で 1 つを使い回さない）。
    watchEventLoopDelay(log, monitor);
    expect(monitor).toHaveBeenCalledTimes(2);
  });

  it('writes only the number of samples when the histogram has no sample (no made-up percentile)', () => {
    const log = createDebugTimingLog({ enabled: true, directory: tmpdir(), now: () => 0, append: async () => undefined });
    // 空のヒストグラムの node の値（p50 は 511ns 程度、max は 0）を真似る。
    const histogram = fakeHistogram({ count: 0, p50: 511, p99: 511, max: 0 });
    const watch = watchEventLoopDelay(log, () => histogram);
    expect(watch.end()).toEqual({ loopDelaySamples: 0 });
    expect(histogram.disable).toHaveBeenCalledOnce();
  });
});
