// DEF-338（設計書 `doc/design/2026-11-30-beaksight-def-338-interval-between-pages-design.md` 2 章の 4・4 章）: 並列度 4 の点検で、1 つのレーンが 429・503 を受けたら、
// 全部のレーンを止め（確かめ直しの待ちの間は何も送らない）、確かめ直しからは、画面の中の読み込みも含めて Run 全体で間隔を空け、通った後は延ばした間隔を空ける。
// 本物の factory・Guard・Page Auditor・Run Coordinator と、127.0.0.1 のサーバの記録（受けた時刻）で確かめる。確かめ直しの前の待ち（60 秒）だけ短くする。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { wait } from '../../src/core/deadline.js';
import { RunCoordinator, type RunNotice } from '../../src/orchestration/run-coordinator.js';
import { SITE_UNAVAILABLE_RECHECK_DELAYS_MS } from '../../src/orchestration/site-availability.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from '../helpers/loopback-server.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

/** ページの読み込みの最小の間隔（ms。画面の中の読み込みの間にかかる時間より長くし、待ちが効くようにする）。 */
const INTERVAL_MS = 2_000;
const PARALLELISM = 4;
/** 確かめ直しの前の待ちの代わり（ms）。 */
const RECHECK_WAIT_MS = 1_500;
const PAGES = ['/p1', '/p2', '/p3'] as const;
/** 最初の読み込みに 503、確かめ直しの 1 回目に 429 を返す画面（並んで読む画面の 1 つ）。 */
const FAILING_PAGE = '/p2';
const FAILURES: readonly number[] = [503, 429];

const html = (title: string, body: string): string =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

describe('DEF-338: a 503 and then a 429 in one of the lanes', () => {
  const launcher = createRunLauncher();
  let workDirectory = '';

  beforeAll(async () => {
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-parallel-unavailable-'));
  });

  afterAll(async () => {
    const leftovers = await launcher.closeAll();
    await rm(workDirectory, { recursive: true, force: true });
    expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
  });

  it('stops every lane, and then keeps the interval of the whole Run, also within the screens', async () => {
    const received: { readonly pathname: string; readonly method: string; readonly atMs: number }[] = [];
    const failures = [...FAILURES];
    const server: LoopbackHttpServer = await startLoopbackHttpServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      received.push({ pathname, method: request.method ?? '', atMs: Date.now() });
      const failure = pathname === FAILING_PAGE ? failures.shift() : undefined;
      const known = pathname === '/' || (PAGES as readonly string[]).includes(pathname);
      response.statusCode = failure ?? (known ? 200 : 404);
      response.setHeader('content-type', 'text/html; charset=utf-8');
      // 画面ごとに文と作りを変える（同じ作りの画面の軽い点検にしない）。
      response.end(failure !== undefined ? '' : pathname === '/'
        ? html('入口', PAGES.map((path) => `<p><a href="${path}">画面 ${path}</a></p>`).join(''))
        : html(`画面 ${pathname}`, '<section><p>本文</p></section>'.repeat(Number(pathname.slice(2)) || 1)));
    });
    try {
      const documents = () => received.filter(({ pathname }) => pathname === '/' || (PAGES as readonly string[]).includes(pathname));
      const quiet: { readonly before: number; readonly after: number; readonly endedAtMs: number }[] = [];
      const notices: RunNotice[] = [];
      const noticedAtMs: number[] = [];
      const result = await new RunCoordinator({
        observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
        config: createTestConfig(server.origin, '/', {
          crawl: { minNavigationIntervalMs: INTERVAL_MS },
          viewports: { stressWidths: [320] },
          audit: { performance: false, accessibility: false, screenshots: false, interactions: false },
        }),
        launchBrowser: launcher.launcher,
        createSafetyLedger: () => new SafetyLedger(),
        clock: SYSTEM_CLOCK,
        outputDirectory: join(workDirectory, 'run'),
        pageWorkParallelism: PARALLELISM,
        onNotice: (notice) => {
          notices.push(notice);
          noticedAtMs.push(Date.now());
        },
        sleep: async (ms) => {
          if (!SITE_UNAVAILABLE_RECHECK_DELAYS_MS.includes(ms)) {
            await wait(ms);
            return;
          }
          const before = received.length;
          await wait(RECHECK_WAIT_MS);
          quiet.push({ before, after: received.length, endedAtMs: Date.now() });
        },
      }).run();

      expect(result.run.runStatus).toBe('COMPLETE');
      expect(result.run.safety.invariantViolationCount).toBe(0);
      expect(received.filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
      expect(notices.map(({ kind }) => kind)).toEqual(['SITE_UNAVAILABLE_RECHECK', 'SITE_UNAVAILABLE_RECHECK', 'SITE_UNAVAILABLE_SLOWDOWN']);
      // 止め: 確かめ直しの待ちの間は、どのレーンも何も送らない。
      expect(quiet).toHaveLength(FAILURES.length);
      expect(quiet.map(({ before, after }) => after - before)).toEqual([0, 0]);

      const recheckStartedAtMs = quiet[0]?.endedAtMs ?? Number.NaN;
      const slowedAtMs = noticedAtMs[2] ??Number.NaN;
      const gapsAfter = (fromMs: number, toMs = Number.POSITIVE_INFINITY): readonly number[] => {
        const times = documents().map(({ atMs }) => atMs).filter((atMs) => atMs >= fromMs && atMs < toMs);
        return times.slice(1).map((atMs, index) => atMs - (times[index] ?? Number.NaN));
      };
      // 不調の前は、レーンどうしも画面の中も待たない（間隔より短い所がある）。
      expect(Math.min(...gapsAfter(0, recheckStartedAtMs))).toBeLessThan(INTERVAL_MS);
      // 確かめ直しの画面の中（Desktop・幅・Mobile）も、設定の間隔を空ける。
      const recheckGaps = gapsAfter(recheckStartedAtMs, slowedAtMs);
      expect(recheckGaps.length).toBeGreaterThanOrEqual(2);
      expect(recheckGaps.filter((gapMs) => gapMs < INTERVAL_MS)).toEqual([]);
      // 通った後は、どのレーンのどの読み込みも、延ばした間隔を空ける。
      const slowedGaps = gapsAfter(slowedAtMs);
      expect(slowedGaps.length).toBeGreaterThan(2);
      expect(slowedGaps.filter((gapMs) => gapMs < INTERVAL_MS * 2)).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
