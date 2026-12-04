/**
 * Q51a（DEF-427）: `ArtifactWriter.writeRun` の 2 回目のページの処理の worker（起こすのは `page-artifact-workers.ts` だけ）。
 * - `workerData` は 1 ページの処理に要る値（`PageArtifactContext`）。メッセージは、ページの圧縮した本体（`ZLIB_RUN_PAGE_CODEC`）を 1 つずつ受け、戻して
 *   `preparePageArtifact` で処理し、伏せたページを同じ書式で圧縮して、書く中身と一緒に返す（`PageArtifactWorkerReply`）。処理の例外は、返事で返す。
 * - 型の除去でソースを読むとき（テスト）は、ソースの相対の `.js` の指定子を `.ts` に読み替えてから、部品を読む（組み立てた版では、読み替えは起きない）。
 */
import { registerHooks } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import type { PageArtifactContext } from './artifact-writer.js';
import type { PageArtifactWorkerReply } from './page-artifact-workers.js';

if (import.meta.url.endsWith('.ts')) {
  registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if (/^\.{1,2}\//u.test(specifier) && specifier.endsWith('.js')) {
          return next(`${specifier.slice(0, -'.js'.length)}.ts`, context);
        }
        throw error;
      }
    },
  });
}

const { preparePageArtifact } = await import('./artifact-writer.js');
const { ZLIB_RUN_PAGE_CODEC } = await import('../core/run-page-store.js');
const { errorMessageOrString } = await import('../core/errors.js');

const port = parentPort;
if (port === null) {
  throw new Error('the page artifact worker must run in a worker thread');
}
const context = workerData as PageArtifactContext;

/**
 * 送る値を、そのバイト列だけを持つ ArrayBuffer の Uint8Array にする（手放して送るため。`Buffer` は共有の領域の一部のことがあり、手放せない）。
 */
const ownBytes = (bytes: Uint8Array): Uint8Array =>
  !Buffer.isBuffer(bytes) && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes);

const replyOf = async (body: Uint8Array): Promise<Extract<PageArtifactWorkerReply, { readonly ok: true }>> => {
  const { page, pageJson, visibleText, errors } = await preparePageArtifact(await ZLIB_RUN_PAGE_CODEC.decode(body), context);
  return {
    ok: true,
    pageId: page.pageId,
    findingIds: page.findings.map(({ findingId }) => findingId),
    pageJson: ownBytes(pageJson),
    visibleText: visibleText === null ? null : ownBytes(visibleText),
    errors,
    body: ownBytes(await ZLIB_RUN_PAGE_CODEC.encode(page)),
  };
};

const replyWithError = (error: unknown): void => {
  try {
    port.postMessage({ ok: false, error } satisfies PageArtifactWorkerReply);
  } catch {
    // 写せない例外（関数を持つ値など）は、メッセージだけを返す。
    port.postMessage({ ok: false, error: new Error(errorMessageOrString(error)) } satisfies PageArtifactWorkerReply);
  }
};

port.on('message', (body: Uint8Array) => {
  void (async () => {
    try {
      const reply = await replyOf(body);
      const transfer = [reply.pageJson, reply.visibleText, reply.body].flatMap((bytes) => (bytes === null ? [] : [bytes.buffer as ArrayBuffer]));
      port.postMessage(reply, transfer);
    } catch (error) {
      replyWithError(error);
    }
  })();
});
