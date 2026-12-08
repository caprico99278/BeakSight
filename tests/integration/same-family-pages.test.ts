// DEF-403（設計書 `doc/design/2026-12-02-beaksight-def-403-same-family-pages-design.md` 3 章）: 本物の Page Auditor と Run Coordinator で、同じ親の下の
// 同じ作りに見える 3 画面（`fixtures/site/def403-family/`。最後の段の語と見出しの数だけが違う）を点検する。1 件目は全部の段、2・3 件目は幅の走査と
// フォーカスの確かめを 1 件目に任せ、ボタンの確かめはする。報告の画面ごとの文に、省いた旨が出る。P=1 と P=2 で同じ。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../fixtures/server.js';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { RunCoordinator } from '../../src/orchestration/run-coordinator.js';
import { samenessPageText } from '../../src/presentation/messages.js';
import { buildReportViewModel } from '../../src/report/view-model.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { auditRun } from '../helpers/audit-run-fixture.js';
import { createRunLauncher } from '../helpers/run-harness.js';
import { createTestConfig } from '../helpers/test-config.js';
import { TEST_SHORT_AUDIT_OBSERVATION_WINDOWS } from '../helpers/test-waits.js';
import { SYSTEM_CLOCK } from '../../src/core/clock.js';

const START_PATH = '/def403-family/index.html';
const FAMILY_PATHS = ['/def403-family/pages/alpha.html', '/def403-family/pages/beta.html', '/def403-family/pages/gamma.html'] as const;

let server: FixtureServer;
let workDirectory: string;
const launcher = createRunLauncher();

beforeAll(async () => {
  server = await startFixtureServer({ siteMetadata: false });
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-same-family-'));
});

afterAll(async () => {
  const leftovers = await launcher.closeAll();
  await server?.close();
  if (workDirectory !== undefined) {
    await rm(workDirectory, { recursive: true, force: true });
  }
  expect(leftovers, 'Browsers left connected after the Runs').toBe(0);
});

async function pagesOfRun(parallelism: number): Promise<readonly PageAuditResult[]> {
  const config = createTestConfig(server.origin, START_PATH, {
    viewports: { stressWidths: [320, 768] },
    audit: { performance: false },
    output: { directory: join(workDirectory, `p${String(parallelism)}`) },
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
  return pages;
}

describe('DEF-403: the later pages of the same family leave only the stress sweep and the focus check to the first page', () => {
  for (const parallelism of [1, 2]) {
    it(`checks the buttons of every page and the widths and the focus of the first page only (P=${String(parallelism)})`, async () => {
      const pages = await pagesOfRun(parallelism);
      const pageOf = (path: string): PageAuditResult => {
        const found = pages.find(({ pageUrl }) => pageUrl === `${server.origin}${path}`);
        expect(found, path).toBeDefined();
        return found as PageAuditResult;
      };
      const first = pageOf(FAMILY_PATHS[0]);
      const facts = FAMILY_PATHS.map((path) => {
        const page = pageOf(path);
        const desktop = page.evidence.filter(({ viewport }) => viewport === 'desktop');
        return {
          path,
          depth: page.sameness === undefined ? 'FULL' : `${page.sameness.depth} ${page.sameness.sameAs === first.pageId ? 'first' : page.sameness.sameAs}`,
          stressSweep: desktop.some((record) => record.type === 'layout' && record.payload.stressSweep !== null),
          focus: page.evidence.some(({ type }) => type === 'focus'),
          interaction: desktop.some(({ type }) => type === 'interaction'),
        };
      });
      expect(facts).toEqual([
        { path: FAMILY_PATHS[0], depth: 'FULL', stressSweep: true, focus: true, interaction: true },
        { path: FAMILY_PATHS[1], depth: 'FAMILY first', stressSweep: false, focus: false, interaction: true },
        { path: FAMILY_PATHS[2], depth: 'FAMILY first', stressSweep: false, focus: false, interaction: true },
      ]);
      // 報告の画面ごとの文に、幅とフォーカスの確かめを省いた旨が出る。
      const model = buildReportViewModel(auditRun({ pages: [...pages] }));
      const noteOf = (path: string): string | null => model.pages.find(({ pageId }) => pageId === pageOf(path).pageId)?.samenessNote ?? null;
      expect(noteOf(FAMILY_PATHS[1])).toBe(samenessPageText('FAMILY', first.pageUrl));
      expect(noteOf(FAMILY_PATHS[0])).toBeNull();
    });
  }
});
