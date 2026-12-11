// DEF-317（設計書 `doc/design/2026-11-26-beaksight-def-317-interaction-once-per-run-design.md` 3 章）: 本物の factory・Guard・Page Auditor・Run Coordinator で、
// どの画面にもある共通のメニューのボタンを、最初の画面でだけ読み込み直して確かめ、後の画面では最初の記録を参照して使い回す（`fixtures/site/shared-menu/`。3 画面）。
// - 後の画面の文書の要求は、Passive（Desktop・Mobile）と、使い回さなかった候補の読み込みだけ（サーバの記録で数える）。
// - 使い回した記録の Safety の記録はなく、指摘はその記録を参照しない（二重に作らない）。読み取りでない要求は届かず、違反 0。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../fixtures/server.js';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { READ_METHODS } from '../helpers/leak-places.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const INDEX_PATH = '/shared-menu/index.html';
const LATER_PATHS = ['/shared-menu/alpha.html', '/shared-menu/beta.html'] as const;
/** ページの読み込みの最小の間隔（ms。テストの短い値）。 */
const INTERVAL_MS = 100;
/** 1 画面の Passive の読み込み（Desktop と Mobile。幅の走査はしない設定）。 */
const PASSIVE_LOADS = 2;

let server: FixtureServer;
let workDirectory: string;
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startFixtureServer({ siteMetadata: false, recordArrival: true });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-interaction-once-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Run').toBe(0);
});

describe('DEF-317: the shared menu button is checked once in the Run', () => {
  it('loads the shared button only on the first page, and the later pages refer to its record without a second safety record', async () => {
    const config = createTestConfig(server.origin, INDEX_PATH, {
      crawl: { minNavigationIntervalMs: INTERVAL_MS },
      viewports: { stressWidths: [] },
      audit: { performance: false, screenshots: false },
      output: { directory: join(workDirectory, 'run') },
    });
    const result = await new RunCoordinator({
      observationWindows: TEST_SHORT_AUDIT_OBSERVATION_WINDOWS,
      config,
      launchBrowser: launcher.launcher,
      createSafetyLedger: () => new SafetyLedger(),
      clock: SYSTEM_CLOCK,
      outputDirectory: config.output.directory,
    }).run();
    const pages: PageAuditResult[] = [];
    for (let index = 0; index < result.pages.length; index += 1) {
      pages.push(await result.pages.decode(index));
    }
    const counters = server.getCounters();
    expect(counters.post + counters.put + counters.patch + counters.delete + counters.options + counters.other + counters.webSocketUpgrade).toBe(0);
    expect(server.getRequestObservations().filter(({ method }) => !READ_METHODS.has(method))).toEqual([]);
    expect(result.run.safety.invariantViolationCount).toBe(0);

    const pageAt = (pathname: string): PageAuditResult => {
      const page = pages.find(({ pageUrl }) => pageUrl === `${server.origin}${pathname}`);
      if (page === undefined) {
        throw new Error(`${pathname} was not audited`);
      }
      return page;
    };
    const interactionsOf = (page: PageAuditResult) => page.evidence.flatMap((record) => (record.type === 'interaction' ? [record] : []));
    const documentsOf = (pathname: string): number =>
      server.getRequestObservations().filter((observation) => observation.documentRequest === true && observation.pathname === pathname).length;
    /** 読み込み直して確かめた候補の数（使い回した記録と、読み込み直さずに拒んだ記録を除く。この fixture では、読み込み直して拒む候補はない）。 */
    const loadedOf = (page: PageAuditResult): number =>
      interactionsOf(page).filter(({ payload }) => payload.reusedFrom === undefined && payload.status !== 'REJECTED_UNSAFE').length;

    const first = pageAt(INDEX_PATH);
    const menu = interactionsOf(first).find(({ payload }) => payload.status === 'VERIFIED' && payload.pressTrail === undefined);
    expect(menu).toBeDefined();
    for (const pathname of LATER_PATHS) {
      const page = pageAt(pathname);
      const interactions = interactionsOf(page);
      expect(interactions.find(({ payload }) => payload.candidateId === menu?.payload.candidateId && payload.pressTrail === undefined)?.payload.reusedFrom, pathname)
        .toEqual({ pageId: first.pageId, evidenceId: menu?.evidenceId });
      // メニューを開いた状態は最初の画面でだけ確かめる（後の画面に入れ子の候補はない）。
      expect(interactions.filter(({ payload }) => payload.pressTrail !== undefined), pathname).toEqual([]);
      // 文書の要求は、Passive と、使い回さなかった候補の読み込みだけ（最初の画面より少ない）。
      expect(documentsOf(pathname), pathname).toBe(PASSIVE_LOADS + loadedOf(page));
      expect(documentsOf(pathname), pathname).toBeLessThan(documentsOf(INDEX_PATH));
      // 使い回した記録の Safety の記録はなく、指摘はその記録を参照しない。
      const reusedIds = new Set(interactions.filter(({ payload }) => payload.reusedFrom !== undefined).map(({ evidenceId }) => evidenceId));
      expect(reusedIds.size, pathname).toBeGreaterThan(0);
      expect(page.evidence.filter((record) => record.type === 'safety' && record.payload.load.kind === 'INTERACTION').length, pathname)
        .toBe(interactions.length - reusedIds.size);
      expect(page.findings.filter(({ evidenceRefs }) => evidenceRefs.some((ref) => reusedIds.has(ref))), pathname).toEqual([]);
    }
  });
});
