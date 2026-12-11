// 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.1・2.2）: 設定のファイルの `crawl.sampling` の確かめと、当たる画面の判定。
// 確かめの誤りは、行ごとのコード（`crawlSamplingProblemsOf`。画面の欄が使う）と、設定のファイルの誤りの文（`validateConfig`）の両方に出る。
import { describe, expect, it } from 'vitest';
import { validateConfig } from '../../src/config/validate-config.js';
import { crawlSamplingProblemsOf, samplingPlaceOf } from '../../src/core/crawl-sampling.js';
import { createTestConfig } from '../helpers/test-config.js';

const ORIGIN = 'http://127.0.0.1:8080';
const configWith = (sampling: unknown): unknown => {
  const config = createTestConfig(ORIGIN, '/');
  return { ...config, crawl: { ...config.crawl, sampling } };
};

describe('crawl.sampling of the configuration file', () => {
  it('accepts no setting, ALL, and PATHS with paths that start and end with a slash', () => {
    expect(validateConfig(createTestConfig(ORIGIN, '/')).ok).toBe(true);
    expect(validateConfig(configWith({ mode: 'ALL', paths: [] })).ok).toBe(true);
    expect(validateConfig(configWith({ mode: 'PATHS', paths: ['/articles/', '/news/2024/'] })).ok).toBe(true);
    expect(validateConfig(configWith({ mode: 'TEMPLATE' })).ok).toBe(true);
  });

  it('refuses TEMPLATE with paths (S3: TEMPLATE has only the mode)', () => {
    expect(crawlSamplingProblemsOf({ mode: 'TEMPLATE', paths: [] })).toEqual([{ code: 'SAMPLING_SHAPE', index: null }]);
    expect(validateConfig(configWith({ mode: 'TEMPLATE', paths: ['/articles/'] })).ok).toBe(false);
  });

  it('refuses an unknown mode, no rows, the whole site, a path that is not a place, and overlapping places, row by row', () => {
    expect(crawlSamplingProblemsOf({ mode: 'SOME', paths: [] })).toEqual([{ code: 'SAMPLING_MODE_UNSUPPORTED', index: null }]);
    expect(crawlSamplingProblemsOf({ mode: 'PATHS', paths: [] })).toEqual([{ code: 'SAMPLING_PATHS_EMPTY', index: null }]);
    expect(crawlSamplingProblemsOf({ mode: 'PATHS', paths: ['/', 'https://example.com/articles/', '/articles', '/a/../b/', '/news/', '/news/'] })).toEqual([
      { code: 'SAMPLING_PATH_WHOLE_SITE', index: 0 },
      { code: 'SAMPLING_PATH_FORM', index: 1 },
      { code: 'SAMPLING_PATH_FORM', index: 2 },
      { code: 'SAMPLING_PATH_FORM', index: 3 },
      { code: 'SAMPLING_PATH_OVERLAP', index: 5 },
    ]);
    expect(crawlSamplingProblemsOf({ mode: 'PATHS', paths: ['/news/', '/news/2024/'] })).toEqual([{ code: 'SAMPLING_PATH_OVERLAP', index: 1 }]);
    const refused = validateConfig(configWith({ mode: 'PATHS', paths: ['/'] }));
    expect(refused.ok).toBe(false);
    expect(validateConfig(configWith({ mode: 'PATHS' })).ok).toBe(false);
  });

  it('matches the pages deeper than the place, not the place itself or its query list', () => {
    const paths = ['/articles/'];
    expect(samplingPlaceOf(`${ORIGIN}/articles/a`, paths)).toBe('/articles/');
    expect(samplingPlaceOf(`${ORIGIN}/articles/2024/a?x=1`, paths)).toBe('/articles/');
    expect(samplingPlaceOf(`${ORIGIN}/articles/`, paths)).toBeNull();
    expect(samplingPlaceOf(`${ORIGIN}/articles/?page=2`, paths)).toBeNull();
    expect(samplingPlaceOf(`${ORIGIN}/articles?page=2`, paths)).toBeNull();
    expect(samplingPlaceOf(`${ORIGIN}/news/a`, paths)).toBeNull();
  });
});
