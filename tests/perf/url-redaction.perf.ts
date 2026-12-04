// Q01（総合監査 C-01・C-03）: URL の秘密の伏せ字（`redactUrlSecretsInText`・`redactUrlSecretsInValue`）と、記録した要求の URL を値で照らす段
// （`redactRecordedRequestUrlsInValue`）の CPU の時間を、変更の前と後で同じ合成データで測る手動の入口。普通のテストの組には入れない（`.perf.ts`）。
//
// 流し方（ブラウザは使わない。1 本ずつ流す）:
//   BEAKSIGHT_PERF_OUTPUT=<リポジトリの外のフォルダ> BEAKSIGHT_PERF_LABEL=<before か after> npx vitest run --config tests/perf/vitest.perf.config.ts tests/perf/url-redaction.perf.ts
// - 各場合を `REPEATS` 回流し、CPU の時間（`startCpuStopwatch`。今の thread だけ）の中央値・最小・最大と、出力の SHA-256 を
//   `url-redaction-<label>.json` に書く。前と後の SHA-256 が同じなら、出力は 1 バイトも変わらない。
// - 入力の文と URL は、一般の語（`example.test`、`127.0.0.1`、ダミーの語）だけで作る。
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { redactRecordedRequestUrlsInValue, redactUrlSecretsInText, redactUrlSecretsInValue } from '../../src/safety/redact.js';
import { startCpuStopwatch } from '../architecture/source-scan.js';

const OUTPUT = process.env.BEAKSIGHT_PERF_OUTPUT;
const LABEL = process.env.BEAKSIGHT_PERF_LABEL;
const REPEATS = 7;
const SERVICE_ORIGINS = Object.freeze(['https://login.example.test']);
const LOCAL = 'http://127.0.0.1:4000';
/** 語の多い文の大きさ（文字）と、URL の多い文の URL の数、値の木の文字列の数（巡回の記録に近い形）。 */
const WORD_TEXT_LENGTH = 1_000_000;
const URL_TEXT_COUNT = 20_000;
const TREE_STRING_COUNT = 12_600;
/** 合成のページの、要求の数と、可視テキストの段落の数と、HTML の断片の数と、照らさない巡回の URL の数。 */
const PAGE_REQUESTS = 300;
const PAGE_PARAGRAPHS = 9_000;
const PAGE_SNIPPETS = 1_500;
const KEPT_URL_COUNT = 21_000;
/** 1 回の測りで伏せるページの数（Windows の CPU の時間の刻み 約 15.6 ms より十分に長くするため。ページごとに伏せるのは保存のページと同じ）。 */
const PAGES_PER_SAMPLE = 10;

const WORDS = Object.freeze(['ダミーの語', 'テキスト', 'お知らせ', '一覧', '製品', 'word', 'item', 'sample', '2026-12-04', '12:30', 'a:b', '（例）', '見る']);

const wordAt = (index: number): string => WORDS[index % WORDS.length] ?? 'word';

/** 語の多い 1MB の文（200 語に 1 つ、ほかの Origin の URL、1,000 語に 1 つ、サービスの Origin の URL）。 */
const wordText = (): string => {
  const parts: string[] = [];
  let length = 0;
  for (let index = 0; length < WORD_TEXT_LENGTH; index += 1) {
    const part = index % 1_000 === 999
      ? `${SERVICE_ORIGINS[0] ?? ''}/cb?page=${String(index)}`
      : index % 200 === 199 ? `${LOCAL}/list?page=${String(index)}` : wordAt(index * 7);
    parts.push(part);
    length += part.length + 1;
  }
  return parts.join(' ');
};

/** URL の多い文（サービスの Origin、ほかの Origin、前置きの後の URL、query の中の URL を順に並べる）。 */
const urlText = (): string => Array.from({ length: URL_TEXT_COUNT }, (_unused, index) => {
  switch (index % 4) {
    case 0: return `${SERVICE_ORIGINS[0] ?? ''}/rest/v1/items?id=${String(index)}`;
    case 1: return `${LOCAL}/api/item/${String(index)}?page=${String(index)}`;
    case 2: return `url=${LOCAL}/r?next=${SERVICE_ORIGINS[0] ?? ''}/x?t=${String(index)}`;
    default: return `(${LOCAL}/p/${String(index)})`;
  }
}).join(' ');

/** 巡回の記録に近い値の木（短い文字列が多い）。 */
const stringTree = () => ({
  pages: Array.from({ length: TREE_STRING_COUNT / 6 }, (_unused, page) => ({
    url: `${LOCAL}/p/${String(page)}`,
    title: `${wordAt(page)} ${String(page)}`,
    texts: [wordAt(page + 1), `${wordAt(page + 2)} ${wordAt(page + 3)}`, `${LOCAL}/p/${String(page)}?page=2`, wordAt(page + 4)],
  })),
});

/**
 * 1.75MB 程度の合成のページ（記録した要求、日本語の可視テキスト、HTML の断片、Finding）。`slashInTexts` が真なら、可視テキストの段落のすべてに
 * `/` を含む日付を入れる（`/` の多い文）。
 */
const syntheticPage = (slashInTexts: boolean) => ({
  pageUrl: `${LOCAL}/`,
  finalUrl: `${LOCAL}/`,
  evidence: [{ payload: {
    requests: [
      { requestId: 'R0', url: `${LOCAL}/`, isNavigationRequest: true, isMainFrame: true, redirectChainRequestIds: [] },
      ...Array.from({ length: PAGE_REQUESTS }, (_unused, index) => ({
        requestId: `R${String(index + 1)}`, url: `${LOCAL}/api/item/${String(index)}?id=${String(index)}&v=${String(index)}x`,
        isNavigationRequest: false, isMainFrame: false, redirectChainRequestIds: [],
      })),
    ],
    responses: [{ requestId: 'R0', url: `${LOCAL}/`, status: 200 }],
  } }, { payload: {
    texts: Array.from({ length: PAGE_PARAGRAPHS }, (_unused, index) => `${wordAt(index)}の段落 ${String(index)} です。${wordAt(index + 3)}と${wordAt(index + 5)}があります。${slashInTexts ? '2026/12/04 ' : ''}${wordAt(index + 8)}をご覧ください。`),
    snippets: Array.from({ length: PAGE_SNIPPETS }, (_unused, index) => `<a href="/p/${String(index)}">${wordAt(index)}</a> 2026/12/04`),
  } }],
  findings: Array.from({ length: PAGE_REQUESTS }, (_unused, index) => ({ message: `例: GET ${LOCAL}/api/item/${String(index)}?id=${String(index)}&v=${String(index)}x を見る` })),
});

const pages = (slashInTexts: boolean) => Array.from({ length: PAGES_PER_SAMPLE }, () => syntheticPage(slashInTexts));

const keptUrls = (count: number): readonly string[] => Array.from({ length: count }, (_unused, index) => `${LOCAL}/news?id=${String(index)}`);

interface CaseResult {
  readonly name: string;
  readonly repeats: number;
  readonly cpuMs: readonly number[];
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly outputSha256: string;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

/** 入力を毎回作り直し（写しの再利用で速く見えないように）、CPU の時間を `REPEATS` 回測る。出力の SHA-256 は毎回同じであること。 */
const measure = <TInput>(name: string, input: () => TInput, run: (value: TInput) => unknown): CaseResult => {
  const cpuMs: number[] = [];
  const hashes = new Set<string>();
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const value = input();
    const stopwatch = startCpuStopwatch();
    const output = run(value);
    cpuMs.push(stopwatch.elapsedMs());
    hashes.add(createHash('sha256').update(JSON.stringify(output)).digest('hex'));
  }
  expect(hashes.size).toBe(1);
  return { name, repeats: REPEATS, cpuMs, medianMs: median(cpuMs), minMs: Math.min(...cpuMs), maxMs: Math.max(...cpuMs), outputSha256: [...hashes][0] ?? '' };
};

describe('Q01: the manual measurement of the URL secret redaction and the recorded request URL value matching', () => {
  it('measures each case and writes the medians, the ranges and the output hashes', async () => {
    if (OUTPUT === undefined || LABEL === undefined) throw new Error('BEAKSIGHT_PERF_OUTPUT and BEAKSIGHT_PERF_LABEL are required');
    const results = [
      measure('a-word-text-one-origin', wordText, (text) => redactUrlSecretsInText(text, { serviceOrigins: SERVICE_ORIGINS })),
      measure('a-word-text-no-origin', wordText, (text) => redactUrlSecretsInText(text)),
      measure('a-string-tree-one-origin', stringTree, (tree) => redactUrlSecretsInValue(tree, { serviceOrigins: SERVICE_ORIGINS })),
      measure('b-url-text-one-origin', urlText, (text) => redactUrlSecretsInText(text, { serviceOrigins: SERVICE_ORIGINS })),
      measure('c-10-pages-names-only', () => pages(false), (values) => values.map((page) => redactRecordedRequestUrlsInValue(page, { matchValues: false }))),
      measure('c-10-pages-kept-0', () => pages(false), (values) => values.map((page) => redactRecordedRequestUrlsInValue(page))),
      measure('c-10-slash-pages-kept-0', () => pages(true), (values) => values.map((page) => redactRecordedRequestUrlsInValue(page))),
      measure('c-10-pages-kept-21000', () => ({ values: pages(false), kept: keptUrls(KEPT_URL_COUNT) }),
        ({ values, kept }) => values.map((page) => redactRecordedRequestUrlsInValue(page, { keptUrls: kept }))),
    ];
    await mkdir(OUTPUT, { recursive: true });
    await writeFile(join(OUTPUT, `url-redaction-${LABEL}.json`), `${JSON.stringify({ label: LABEL, results }, null, 2)}\n`, 'utf8');
  });
});
