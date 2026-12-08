/**
 * 似た画面の読み方（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.1・2.2）の唯一の owner。
 * - 設定の形（`crawl.sampling`）と、その確かめ（`crawlSamplingProblemsOf`。行ごとの誤りのコード。設定のファイルの確かめと画面の欄が使う）。
 * - 画面が見本の場所の下か（`samplingPlaceOf`）。巡回の記録（`CrawlFrontier`）だけが、これで見本と外す画面を決める。リンクの確かめと報告は、決めた結果
 *   （`RunSummary.pagesRepresentedBySample`）を使い、判定し直さない。
 */
import { isRecord, isStringArray } from './guards.js';

/** 読み方の閉じた一覧（`ALL` は全部読む。`PATHS` は指定した場所の下は 1 件だけ読む。`TEMPLATE` は同じ型の画面は 1 件だけ詳しく点検する（設計書 2.3））。 */
export const CRAWL_SAMPLING_MODES = Object.freeze(['ALL', 'PATHS', 'TEMPLATE'] as const);
export type CrawlSamplingMode = (typeof CRAWL_SAMPLING_MODES)[number];

/**
 * 設定のファイルの `crawl.sampling`（書いていなければ `ALL`）。`paths` は `/` で始まり `/` で終わる path（`PATHS` のときだけ使う）。`TEMPLATE` は `paths` を
 * 持たない（設計書 2.3）。
 */
export type CrawlSamplingSetting =
  | { readonly mode: 'ALL' | 'PATHS'; readonly paths: readonly string[] }
  | { readonly mode: 'TEMPLATE' };

/** 確かめの誤りのコードの閉じた一覧。 */
export const CRAWL_SAMPLING_PROBLEM_CODES = Object.freeze([
  /** `{ mode, paths }` の形でない（`paths` が文字列の配列でないを含む）か、`TEMPLATE` なのに `paths` がある。 */
  'SAMPLING_SHAPE',
  /** 一覧にない読み方。 */
  'SAMPLING_MODE_UNSUPPORTED',
  /** `PATHS` で行が 0。 */
  'SAMPLING_PATHS_EMPTY',
  /** `/` で始まり `/` で終わる正規の path でない（URL・query・`..` を含む）。 */
  'SAMPLING_PATH_FORM',
  /** `/` だけ（サイト全体）。 */
  'SAMPLING_PATH_WHOLE_SITE',
  /** 前の行と同じ場所か、前の行の場所の下か上（重なり）。 */
  'SAMPLING_PATH_OVERLAP',
] as const);
export type CrawlSamplingProblemCode = (typeof CRAWL_SAMPLING_PROBLEM_CODES)[number];

/** 確かめの誤り（`index` は誤りの行。設定の全体の誤りは `null`）。 */
export interface CrawlSamplingProblem {
  readonly code: CrawlSamplingProblemCode;
  readonly index: number | null;
}

const PATH_BASE = 'http://path.invalid';

/**
 * `/` で始まり `/` で終わり、URL の path として正規の形か（query・fragment・`..`・`//` の始まりを持たない）。`//` や `/\` で始まる値は host として読まれ、
 * path が変わるので、path の一致で外れる。
 */
const isPlacePath = (path: string): boolean => {
  if (!path.startsWith('/') || !path.endsWith('/') || path.includes('?') || path.includes('#')) {
    return false;
  }
  try {
    return new URL(path, PATH_BASE).pathname === path;
  } catch {
    return false;
  }
};

/** 設定の値 `value`（`crawl.sampling`）の確かめの誤り（誤りがなければ空）。`ALL` の `paths` は形だけを見る（使わない）。 */
export const crawlSamplingProblemsOf = (value: unknown): readonly CrawlSamplingProblem[] => {
  if (isRecord(value) && value.mode === 'TEMPLATE') {
    // 設計書 2.3: `TEMPLATE` は `{ "mode": "TEMPLATE" }` だけ（場所は使わないので、書いてあれば誤り）。
    return Object.keys(value).length === 1 ? [] : [{ code: 'SAMPLING_SHAPE', index: null }];
  }
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'mode' && key !== 'paths') || !isStringArray(value.paths)) {
    return [{ code: 'SAMPLING_SHAPE', index: null }];
  }
  if (value.mode === 'ALL') {
    return [];
  }
  if (value.mode !== 'PATHS') {
    return [{ code: 'SAMPLING_MODE_UNSUPPORTED', index: null }];
  }
  if (value.paths.length === 0) {
    return [{ code: 'SAMPLING_PATHS_EMPTY', index: null }];
  }
  const problems: CrawlSamplingProblem[] = [];
  const places: string[] = [];
  value.paths.forEach((path, index) => {
    if (path === '/') {
      problems.push({ code: 'SAMPLING_PATH_WHOLE_SITE', index });
    } else if (!isPlacePath(path)) {
      problems.push({ code: 'SAMPLING_PATH_FORM', index });
    } else if (places.some((place) => place.startsWith(path) || path.startsWith(place))) {
      problems.push({ code: 'SAMPLING_PATH_OVERLAP', index });
    } else {
      places.push(path);
    }
  });
  return problems;
};

/** 見本だけ読む場所（`PATHS` の `paths`。設定がないか `ALL`・`TEMPLATE` なら空）。設定は確かめ済みの値。 */
export const samplingPathsOf = (crawl: { readonly sampling?: CrawlSamplingSetting }): readonly string[] =>
  crawl.sampling?.mode === 'PATHS' ? crawl.sampling.paths : [];

/** 同じ型の画面は 1 件だけ詳しく点検するか（設計書 2.3。`TEMPLATE`）。設定は確かめ済みの値。 */
export const samplesByTemplate = (crawl: { readonly sampling?: CrawlSamplingSetting }): boolean => crawl.sampling?.mode === 'TEMPLATE';

/**
 * 画面の URL（正規化した URL）が当たる場所（`paths` のうち、URL の path がその場所で始まり、場所より深いもの）。場所そのもの（`/articles/`）と、query だけが違う
 * 一覧（`/articles?page=2`・`/articles/?page=2`）は当たらない。当たらなければ `null`。
 */
export const samplingPlaceOf = (url: string, paths: readonly string[]): string | null => {
  if (paths.length === 0) {
    return null;
  }
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  return paths.find((place) => pathname.length > place.length && pathname.startsWith(place)) ?? null;
};
