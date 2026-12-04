// Q51a（DEF-427）: writeRun の 2 回目のページの処理を worker に分けても、書く中身（page.json・visible-text.txt のバイト列、スキーマの誤り）と、置き場所に戻す
// 伏せたページは、このスレッドで処理したものと同じ。途中のページの処理が失敗したら、その前のページまでを渡してから、その失敗を伝える。
import { describe, expect, it } from 'vitest';
import type { AuditRunResult, PageAuditResult } from '../../src/core/contracts.js';
import { ZLIB_RUN_PAGE_CODEC } from '../../src/core/run-page-store.js';
import { preparePageArtifact, type PageArtifactContext } from '../../src/report/artifact-writer.js';
import { forEachPageArtifactInWorkers, pageArtifactWorkerCountOf, type PageArtifactFromWorker } from '../../src/report/page-artifact-workers.js';
import { createRecordedRequestUrlRedactionTableBuilder } from '../../src/safety/redact.js';
import {
  PAGE_3,
  auditRun,
  collectedInPartsAuditRun,
  dom,
  network,
  networkFailure,
  page,
} from '../helpers/audit-run-fixture.js';

/** 伏せ字が効くページ（URL の query の秘密・記録した要求の URL・CRLF の可視テキスト）を足した Run。 */
const runWithSecrets = (): AuditRunResult => {
  const base = collectedInPartsAuditRun();
  const secretPage = page(PAGE_3, '/account?token=tok-7f3a91&page=2', 'AUDITED', [
    dom(31, PAGE_3, 'desktop', 'line one\r\nsee /api/items?sid=sid-90d1e7\rend'),
    network(32, PAGE_3, 'desktop', [networkFailure('http://127.0.0.1:4173/api/items?sid=sid-90d1e7', 'fetch', 'net::ERR_FAILED')]),
  ]);
  return { ...base, pages: [...base.pages, ...auditRun().pages.slice(1), secretPage] };
};

const contextOf = (result: AuditRunResult): PageArtifactContext => {
  const builder = createRecordedRequestUrlRedactionTableBuilder();
  builder.add({ ...result, pages: [] });
  for (const value of result.pages) {
    builder.add(value);
  }
  return { table: builder.table(), urlSecretRedaction: true, serviceOrigins: [], retries: result.run.retries };
};

const encodedPagesOf = async (pages: readonly PageAuditResult[]): Promise<readonly Uint8Array[]> =>
  Promise.all(pages.map(async (value) => ZLIB_RUN_PAGE_CODEC.encode(value)));

describe('Q51a: the page artifacts made in workers', () => {
  it('are the same bytes, errors, and redacted pages as the ones made in this thread, in the page order', async () => {
    const result = runWithSecrets();
    const context = contextOf(result);
    const bodies = await encodedPagesOf(result.pages);
    const received: { readonly index: number; readonly prepared: PageArtifactFromWorker }[] = [];

    await forEachPageArtifactInWorkers({ length: bodies.length, encoded: (index) => bodies[index] as Uint8Array }, context, 2, async (prepared, index) => {
      received.push({ index, prepared });
    });

    expect(received.map(({ index }) => index)).toEqual(result.pages.map((_value, index) => index));
    for (const [index, input] of result.pages.entries()) {
      const expected = await preparePageArtifact(input, context);
      const { prepared } = received[index] as (typeof received)[number];
      expect(Buffer.from(prepared.pageJson).equals(Buffer.from(expected.pageJson))).toBe(true);
      expect(prepared.visibleText === null ? null : Buffer.from(prepared.visibleText).toString('utf8'))
        .toBe(expected.visibleText === null ? null : Buffer.from(expected.visibleText).toString('utf8'));
      expect([prepared.pageId, prepared.findingIds, prepared.errors])
        .toEqual([expected.page.pageId, expected.page.findings.map(({ findingId }) => findingId), expected.errors]);
      expect(await ZLIB_RUN_PAGE_CODEC.decode(prepared.body)).toEqual(expected.page);
    }
    // 伏せ字が効いている（秘密の値は書く中身に残らない）。
    const written = received.map(({ prepared }) => Buffer.from(prepared.pageJson).toString('utf8')).join('');
    expect(written).not.toMatch(/tok-7f3a91|sid-90d1e7/u);
  });

  it('passes the pages before a failed page, then rejects with its failure without passing the later pages', async () => {
    const result = runWithSecrets();
    const bodies = await encodedPagesOf(result.pages);
    const broken = Uint8Array.from([1, 2, 3]);
    const passed: number[] = [];

    const outcome = forEachPageArtifactInWorkers(
      { length: bodies.length, encoded: (index) => (index === 1 ? broken : bodies[index] as Uint8Array) },
      contextOf(result),
      2,
      async (_prepared, index) => {
        passed.push(index);
      },
    );

    await expect(outcome).rejects.toThrow();
    expect(passed).toEqual([0]);
  });

  it('uses no workers for a small run (the work of each worker would not pay for its start)', () => {
    expect(pageArtifactWorkerCountOf(200, 300_000, 16, 16 * 1024 ** 3)).toBeLessThan(2);
    expect(pageArtifactWorkerCountOf(20, 17_300_000, 16, 16 * 1024 ** 3)).toBe(4);
  });
});
