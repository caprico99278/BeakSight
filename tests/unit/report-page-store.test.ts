// MEM-4（DEF-266。設計書 `2026-11-13-beaksight-run-memory-scaling-design.md` 3 章の MEM-4）: 表示用モデルと HTML のレポートは、ページの置き場所（store）を
// 渡しても、配列を渡したときと同じ値・同じバイト列になる。store のページの本体は、組み立ての間に 1 回だけ戻す。HTML は、節かページ 1 つ分ずつ書く。
// MEM-3d: Run の終わりの書き出し（writeRun から）も、store をそのまま受け取り、配列と同じバイト列を書く。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAuditRunOutputs } from '../../src/orchestration/audit-run.js';
import { pageArtifactRelativePath, RUN_ARTIFACT_FILE_NAMES, runArtifactDirectory } from '../../src/core/artifact-layout.js';
import type { AuditRunResult, PageAuditResult } from '../../src/core/contracts.js';
import { createPageId } from '../../src/core/ids.js';
import { createRunPageStore, runPagesArrayOf, ZLIB_RUN_PAGE_CODEC, type RunPages } from '../../src/core/run-page-store.js';
import { isRecordedRequestUrlRedactionMaterial, recordedRequestUrlRedactionMaterialOf } from '../../src/safety/redact.js';
import { ArtifactWriter, type CheckpointFileOperations } from '../../src/report/artifact-writer.js';
import { renderHtmlReport } from '../../src/report/html-report.js';
import { buildPublishedReportViewModel, createPublishedReportViewModelAssembly, type PublishedReportViewModelAssembly } from '../../src/report/view-model.js';
import {
  auditRun,
  beaksightBlockAuditRun,
  collectedInPartsAuditRun,
  edgeCaseAuditRun,
  finding,
  fixtureUrl,
  idOf,
  network,
  networkFailure,
  page,
  PAGE_1,
  PAGE_2,
  PAGE_3,
} from '../helpers/audit-run-fixture.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** 見本の Run（ページ・Evidence・Finding の形の違うもの）。 */
const SAMPLE_RUNS = Object.freeze({ auditRun, edgeCaseAuditRun, beaksightBlockAuditRun, collectedInPartsAuditRun });

/** 全画面の画像だけがない、とする確かめ（欠けの扱いも比べる）。 */
const exists = async (path: string): Promise<boolean> => !path.endsWith('full-page.png');

/** 同じ Run のページを、戻した回数を数える置き場所に入れたもの。 */
async function storedRunOf(result: AuditRunResult): Promise<{ readonly stored: AuditRunResult<RunPages>; readonly decodes: () => number }> {
  let decodes = 0;
  const store = createRunPageStore<null>({
    codec: {
      encode: ZLIB_RUN_PAGE_CODEC.encode,
      decode: async (bytes) => {
        decodes += 1;
        return ZLIB_RUN_PAGE_CODEC.decode(bytes);
      },
    },
  });
  for (const page of result.pages) {
    await store.add(page, null);
  }
  return { stored: { ...result, pages: store }, decodes: () => decodes };
}

describe('MEM-4: the view model and the HTML report from the page store', () => {
  it.each(Object.entries(SAMPLE_RUNS))('gives the same view model and report.html from the store as from the array (%s)', async (_name, sample) => {
    const result = sample();
    const { stored } = await storedRunOf(result);

    const fromArray = await buildPublishedReportViewModel(result, exists, { plannedWriteScreenCount: 1 });
    const fromStore = await buildPublishedReportViewModel(stored, exists, { plannedWriteScreenCount: 1 });

    expect(JSON.stringify(fromStore)).toBe(JSON.stringify(fromArray));
    expect(renderHtmlReport(fromStore)).toBe(renderHtmlReport(fromArray));
  });

  it('gives back each page body once while building the view model from the store', async () => {
    const result = edgeCaseAuditRun();
    const { stored, decodes } = await storedRunOf(result);

    await buildPublishedReportViewModel(stored, exists);

    expect(decodes()).toBe(result.pages.length);
  });

  it('writes report.html in writes of one section or one page at most, with the same bytes', async () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'beaksight-report-page-store-'));
    directories.push(outputDirectory);
    const reportWrites: string[] = [];
    const fileOperations: CheckpointFileOperations = {
      mkdir,
      rename,
      rm,
      open: async (path, flags) => {
        const handle = await open(path, flags);
        return {
          writeFile: async (data, options) => {
            if (basename(path).includes(RUN_ARTIFACT_FILE_NAMES.report)) {
              reportWrites.push(data);
            }
            await handle.writeFile(data, options);
          },
          sync: async () => handle.sync(),
          close: async () => handle.close(),
        };
      },
    };
    const result = edgeCaseAuditRun();

    const outputs = await writeAuditRunOutputs(result, outputDirectory, new ArtifactWriter({ fileOperations }));

    const written = readFileSync(join(runArtifactDirectory(outputDirectory, outputs.runId), RUN_ARTIFACT_FILE_NAMES.report), 'utf8');
    expect(reportWrites.join('')).toBe(written);
    // 節（`<h2>`）とページ・小さな節（`<h3>`）を、1 回の書き込みに 2 つ入れない。
    expect(reportWrites.length).toBeGreaterThan(result.pages.length);
    for (const data of reportWrites) {
      expect((data.match(/<h2 /gu) ?? []).length).toBeLessThanOrEqual(1);
      expect((data.match(/<h3 /gu) ?? []).length).toBeLessThanOrEqual(1);
    }
  });
});

/** Run のディレクトリの、全部のファイル（相対パス → バイト列）。 */
async function filesOf(directory: string): Promise<ReadonlyMap<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files.set(relative(directory, path).replaceAll('\\', '/'), await readFile(path));
    }
  }
  return files;
}

// MEM-3d（DEF-266）: Run の終わりの書き出し（writeRun・表示用モデル・HTML・バンドル）は、Run Coordinator の置き場所をそのまま受け取る。
describe('MEM-3d: writing the Run from the page store', () => {
  it.each(Object.entries(SAMPLE_RUNS))('writes the same bytes in every file of the Run directory from the store as from the array (%s)', async (_name, sample) => {
    const result = sample();
    const { stored } = await storedRunOf(result);
    const fromArray = mkdtempSync(join(tmpdir(), 'beaksight-mem3d-array-'));
    const fromStore = mkdtempSync(join(tmpdir(), 'beaksight-mem3d-store-'));
    directories.push(fromArray, fromStore);

    await writeAuditRunOutputs(result, fromArray);
    await writeAuditRunOutputs(stored, fromStore);

    const expected = await filesOf(fromArray);
    const actual = await filesOf(fromStore);
    expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, bytes] of expected) {
      expect(actual.get(path)?.equals(bytes), path).toBe(true);
    }
  });

  it('gives back each page body at most twice while writing the Run, and returns the redacted pages in a store', async () => {
    const result = edgeCaseAuditRun();
    const { stored, decodes } = await storedRunOf(result);
    const outputDirectory = mkdtempSync(join(tmpdir(), 'beaksight-mem3d-decodes-'));
    directories.push(outputDirectory);

    const written = await new ArtifactWriter().writeRun(stored, { outputDirectory });

    expect(decodes()).toBeLessThanOrEqual(result.pages.length * 2);
    const fromArray = await new ArtifactWriter().writeRun(result, { outputDirectory: mkdtempSync(join(tmpdir(), 'beaksight-mem3d-decodes-')) });
    expect(Array.isArray(written.result.pages)).toBe(false);
    expect(await runPagesArrayOf(written.result.pages)).toEqual(fromArray.result.pages);
  });
});

// Q51b（DEF-427）: Run Coordinator の置き場所は、ページを入れるたびに伏せ字の表の材料を作って持ち、writeRun は全ページを戻さずに表を作る。ページの入れ替え
// （読み直し・確かめ直し）、SKIPPED のページ、発見の順への並べ直し、開始のページへの Evidence の追加（metadata・再試行の前の試行）を経ても、終わりに全部の
// ページから作る表と同じ表になり、Run のディレクトリのすべてのファイルが同じバイト列になる（伏せ漏れを作らない）。
describe('Q51b: the redaction table from the materials made when the pages were stored', () => {
  /** 記録した要求の URL（query の値が伏せる値）。 */
  const url = (path: string): ReturnType<typeof fixtureUrl> => fixtureUrl(path);
  const LATER_IDENTITY = url('/list?page=2&id=SECRET1');
  const EARLIER_ATTEMPT = url('/earlier?id=SECRET2');
  const THIRD = url('/third-api?id=SECRET3');
  const DROPPED = url('/old?id=SECRET4');
  const FRESH = url('/fresh?id=SECRET5');
  const failureOf = (sequence: number, pageId: PageAuditResult['pageId'], target: string) =>
    network(sequence, pageId, 'desktop', [networkFailure(target, 'xhr', 'net::ERR_FAILED')]);

  /** 置き場所に入れる順と入れ替えを、Run Coordinator と同じ形で行う（終わった順に入れ、読み直しで入れ替え、発見の順に並べ、開始のページに Evidence を加える）。 */
  async function storedLikeTheCoordinator(): Promise<AuditRunResult<RunPages>> {
    const firstEvidence = failureOf(1, PAGE_1, THIRD);
    const message = `要求 ${LATER_IDENTITY} ${EARLIER_ATTEMPT} ${THIRD} ${DROPPED} ${FRESH} を読めませんでした`;
    const firstFinding = finding(1, 'WARN', 'LAYOUT', PAGE_1, [idOf(firstEvidence)], { message });
    const first = page(PAGE_1, '/', 'AUDITED', [firstEvidence], [firstFinding]);
    const secondBefore = page(PAGE_2, '/second.html', 'AUDITED', [failureOf(2, PAGE_2, DROPPED)]);
    const secondAfter = page(PAGE_2, '/list?page=2&id=SECRET1', 'AUDITED', [failureOf(3, PAGE_2, FRESH)]);
    const third = page(PAGE_3, '/third.html', 'AUDITED', [failureOf(4, PAGE_3, THIRD)]);
    const skipped = page(createPageId(4), '/fourth.html', 'SKIPPED');
    const store = createRunPageStore<null>({ annotate: recordedRequestUrlRedactionMaterialOf });
    await store.add(secondBefore, null);
    await store.add(first, null);
    await store.add(third, null);
    // 読み直し（EV-5）・確かめ直しの入れ替え: 前の本体の要求（DROPPED）はなくなり、後のページの identity（LATER_IDENTITY）が加わる。
    await store.replace(0, secondAfter);
    await store.add(skipped, null);
    const ordered = store.ordered([1, 0, 2, 3]);
    // 開始のページに、再試行の前の試行（と metadata）の Evidence を先頭に加える。
    await ordered.replace(0, { ...first, evidence: [failureOf(5, PAGE_1, EARLIER_ATTEMPT), ...first.evidence] });
    const runOnly = finding(9, 'WARN', 'LAYOUT', null, [], { message: `前の試行の要求 ${EARLIER_ATTEMPT}` });
    return { ...auditRun({ findings: [firstFinding, runOnly] }), pages: ordered };
  }

  it('writes the same bytes as the table made from all the pages at the end', async () => {
    const stored = await storedLikeTheCoordinator();
    const pages = stored.pages as Exclude<RunPages, readonly PageAuditResult[]>;
    const fromMaterials = mkdtempSync(join(tmpdir(), 'beaksight-q51b-materials-'));
    const fromAllPages = mkdtempSync(join(tmpdir(), 'beaksight-q51b-all-pages-'));
    directories.push(fromMaterials, fromAllPages);

    expect(Array.from({ length: pages.length }, (_unused, index) => isRecordedRequestUrlRedactionMaterial(pages.annotation(index)))).toEqual([true, true, true, true]);
    const outputs = await writeAuditRunOutputs(stored, fromMaterials);
    await writeAuditRunOutputs({ ...stored, pages: await runPagesArrayOf(pages) }, fromAllPages);

    const expected = await filesOf(fromAllPages);
    const actual = await filesOf(fromMaterials);
    expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, bytes] of expected) {
      expect(actual.get(path)?.equals(bytes), path).toBe(true);
    }
    // 表は空でない: Finding の文の中の、ほかのページ・前の試行・入れ替えた後の要求の値は伏せ、後のページの identity と、入れ替えでなくなった要求は残る。
    const firstPage = JSON.parse(readFileSync(join(runArtifactDirectory(fromMaterials, outputs.runId), pageArtifactRelativePath(PAGE_1, 'page')), 'utf8')) as PageAuditResult;
    expect(firstPage.findings[0]?.message.match(/SECRET[0-9]/gu)).toEqual(['SECRET1', 'SECRET4']);
  });
});

// Q51b（DEF-427）: 表示用モデルのページは、writeRun が伏せたページを書く回で足す。書いた後に置き場所から組み立てたモデルと同じ値になる。
describe('Q51b: the view model assembled while writing the pages', () => {
  it.each(Object.entries(SAMPLE_RUNS))('equals the view model built from the written Run (%s)', async (_name, sample) => {
    const { stored } = await storedRunOf(sample());
    const outputDirectory = mkdtempSync(join(tmpdir(), 'beaksight-q51b-view-model-'));
    directories.push(outputDirectory);
    const assemblies: PublishedReportViewModelAssembly[] = [];

    const written = await new ArtifactWriter().writeRun(stored, {
      outputDirectory,
      pageVisitor: (redacted) => {
        const assembly = createPublishedReportViewModelAssembly(redacted);
        assemblies.push(assembly);
        return assembly.addPage;
      },
    });

    expect(assemblies).toHaveLength(1);
    const assembled = await assemblies[0]?.finish(written.result, exists, { plannedWriteScreenCount: 1 });
    expect(JSON.stringify(assembled)).toBe(JSON.stringify(await buildPublishedReportViewModel(written.result, exists, { plannedWriteScreenCount: 1 })));
  });
});
