/**
 * Q51a（DEF-427）: `ArtifactWriter.writeRun` の 2 回目のページの処理（戻す → 伏せる → 確かめる → 文字列にする → 伏せたページを圧縮する）を、worker_threads
 * （`page-artifact-worker.ts`）に分ける、メインのスレッドの側。ファイルは書かない（書くのは `ArtifactWriter`。ARCH08）。
 * - 本数は `pageArtifactWorkerCountOf`（上限・CPU の数・空いたメモリ・ページの数・仕事の大きさのうち、いちばん小さいもの）。worker は writeRun ごとに起こし、
 *   終わったら（失敗しても）止める。ajv の組み立ては worker ごとに 1 回（`validateArtifact` が worker の中で覚える）。
 * - 結果は、ページの順に 1 つずつ渡す（前のページを渡し終えてから、次のページを渡す）。途中のページの処理が失敗したら、その前のページまでを渡し終えた後に、その
 *   例外を投げる（後のページは渡さない）。
 * - 先に処理してよいのは、渡し終えていないページのうち、本数の 2 倍まで（持つ結果の数を区切る）。
 */
import { availableParallelism, freemem } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { FindingId, PageId } from '../core/contracts.js';
import type { PageArtifactContext, PreparedPageArtifact } from './artifact-writer.js';

/**
 * worker の数の上限（Q50 の試作と Q51a の測り: 10 MB 前後のページ 20 枚で、4 本で頭打ち。8 本は 4 本より遅い。メインのスレッドの書き込みと、圧縮の
 * threadpool も同じ CPU を使う）。
 */
export const PAGE_ARTIFACT_WORKER_LIMIT = 4;

/**
 * worker 1 本に見込むメモリ（Q51a の測り: 10 MB 前後のページ 20 枚を 1 本で順に処理して、worker のヒープの最大は used 207 MiB・total 330 MiB。これに
 * page.json のバイト列と圧縮の領域が加わる。もっと大きいページの余裕を見て、約 3 倍）。
 */
export const PAGE_ARTIFACT_WORKER_MEMORY_BYTES = 1024 * 1024 * 1024;

/**
 * worker 1 本に見込む仕事の最小（置き場所の圧縮した本体のバイト数）。Q51a の測り: このスレッドだけの 2 回目は、圧縮した本体 1 MB あたり約 0.9 秒（10 MB 前後の
 * ページ 20 枚、17.3 MB で 15.5 秒）、worker の起動（部品の読み込みと ajv の組み立て）は 0.8〜1.0 秒。起動と同じだけの仕事がない worker は、速くしない。
 */
export const PAGE_ARTIFACT_STORED_BYTES_PER_WORKER = 1_000_000;

/** 1 つの worker に、同時に渡しておくページの数の上限に掛ける数（処理を待たせないため、本数の 2 倍まで先に渡す）。 */
const PAGES_AHEAD_PER_WORKER = 2;

/**
 * worker の数（上限・CPU の数・空いたメモリで持てる数・ページの数・圧縮した本体の大きさで見合う数のうち、いちばん小さいもの）。2 未満なら、呼び出し側は
 * worker を使わない（このスレッドで処理する）。
 */
export const pageArtifactWorkerCountOf = (
  pageCount: number,
  storedBytes: number,
  cpuCount: number = availableParallelism(),
  freeMemoryBytes: number = freemem(),
): number => Math.min(
  PAGE_ARTIFACT_WORKER_LIMIT,
  cpuCount,
  Math.floor(freeMemoryBytes / PAGE_ARTIFACT_WORKER_MEMORY_BYTES),
  pageCount,
  Math.floor(storedBytes / PAGE_ARTIFACT_STORED_BYTES_PER_WORKER),
);

/** worker から受け取る 1 ページの書く中身（伏せたページは持たず、その圧縮した本体を持つ）。 */
export interface PageArtifactFromWorker extends WrittenPageArtifact {
  /** 伏せたページを、置き場所の既定の書式（`ZLIB_RUN_PAGE_CODEC`）で圧縮したもの。 */
  readonly body: Uint8Array;
}

/** `ArtifactWriter` が 1 ページのファイルを書くのに使う値。 */
export interface WrittenPageArtifact extends Omit<PreparedPageArtifact, 'page'> {
  readonly pageId: PageId;
  readonly findingIds: readonly FindingId[];
}

/** worker の返事（`page-artifact-worker.ts` が送る）。 */
export type PageArtifactWorkerReply =
  | ({ readonly ok: true } & PageArtifactFromWorker)
  | { readonly ok: false; readonly error: unknown };

/** 圧縮した本体の並び（`RunPageStore` の一部）。 */
export interface EncodedPages {
  readonly length: number;
  encoded(index: number): Uint8Array;
}

/** worker のファイル（組み立てた版は `.js`、型の除去でソースを読むときは `.ts`）。 */
const WORKER_URL = new URL(import.meta.url.endsWith('.ts') ? './page-artifact-worker.ts' : './page-artifact-worker.js', import.meta.url);

interface Task {
  readonly body: Uint8Array;
  readonly resolve: (reply: PageArtifactWorkerReply) => void;
  readonly reject: (error: unknown) => void;
}

/** 決まった本数の worker と、待ちの列。どれかの worker が落ちたら、受けた処理と待ちの処理を、その誤りで失敗させる。 */
class PageArtifactWorkerPool {
  readonly #workers: Worker[] = [];
  readonly #idle: Worker[] = [];
  readonly #running = new Map<Worker, Task>();
  readonly #queue: Task[] = [];
  #failure: { readonly error: unknown } | null = null;

  constructor(count: number, context: PageArtifactContext) {
    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(WORKER_URL, { workerData: context });
      worker.on('message', (reply: PageArtifactWorkerReply) => {
        const task = this.#running.get(worker);
        this.#running.delete(worker);
        this.#idle.push(worker);
        task?.resolve(reply);
        this.#pump();
      });
      worker.on('error', (error) => {
        this.#fail(error);
      });
      worker.on('exit', (code) => {
        this.#fail(new Error(`the page artifact worker stopped with the exit code ${String(code)}`));
      });
      this.#workers.push(worker);
      this.#idle.push(worker);
    }
  }

  run(body: Uint8Array): Promise<PageArtifactWorkerReply> {
    return new Promise((resolve, reject) => {
      if (this.#failure !== null) {
        reject(this.#failure.error);
        return;
      }
      this.#queue.push({ body, resolve, reject });
      this.#pump();
    });
  }

  async close(): Promise<void> {
    this.#failure ??= { error: new Error('the page artifact workers are closed') };
    await Promise.all(this.#workers.map(async (worker) => worker.terminate()));
  }

  #pump(): void {
    while (this.#failure === null && this.#idle.length > 0 && this.#queue.length > 0) {
      const worker = this.#idle.pop() as Worker;
      const task = this.#queue.shift() as Task;
      this.#running.set(worker, task);
      // 本体は写して渡す（置き場所の本体は変えない）。
      worker.postMessage(task.body);
    }
  }

  #fail(error: unknown): void {
    this.#failure ??= { error };
    const tasks = [...this.#running.values(), ...this.#queue];
    this.#running.clear();
    this.#queue.length = 0;
    for (const task of tasks) {
      task.reject(this.#failure.error);
    }
  }
}

/**
 * 圧縮した本体（`pages`）の全部のページを、`workerCount` 本の worker で処理し（`preparePageArtifact` と、伏せたページの圧縮）、結果をページの順に `consume` に
 * 渡す。`consume` と処理の例外は、そのまま伝える（その後のページは渡さない）。終わったら worker を止める。
 */
export async function forEachPageArtifactInWorkers(
  pages: EncodedPages,
  context: PageArtifactContext,
  workerCount: number,
  consume: (prepared: PageArtifactFromWorker, index: number) => Promise<void>,
): Promise<void> {
  const pool = new PageArtifactWorkerPool(workerCount, context);
  try {
    const ahead: Promise<PageArtifactWorkerReply>[] = [];
    let consumed = 0;
    const consumeNext = async (): Promise<void> => {
      const reply = await (ahead.shift() as Promise<PageArtifactWorkerReply>);
      if (!reply.ok) {
        throw reply.error;
      }
      const { ok: _ok, ...prepared } = reply;
      await consume(prepared, consumed);
      consumed += 1;
    };
    for (let index = 0; index < pages.length; index += 1) {
      const reply = pool.run(pages.encoded(index));
      // 渡す順が来る前に失敗しても、未処理の拒否にしない（渡す順が来たときに投げる）。
      reply.catch(() => undefined);
      ahead.push(reply);
      if (ahead.length >= workerCount * PAGES_AHEAD_PER_WORKER) {
        await consumeNext();
      }
    }
    while (ahead.length > 0) {
      await consumeNext();
    }
  } finally {
    await pool.close();
  }
}
