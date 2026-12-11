// R12-U5: page の schema の性能の記録の任意の欄（TTFB・FCP の内訳、Navigation Timing の区間の時刻、CLS の移動、スクロールの前の CLS、測った条件）。
// 新しい記録が通り、前の版の記録（欄なし）もそのまま読める。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSchemaValidatorRegistry } from '../../src/core/schema-validator.js';

const SCHEMA_ROOT = join(process.cwd(), 'schemas');

const schemaFilesUnder = (directory: string): string[] => readdirSync(directory).flatMap((name) => {
  const path = join(directory, name);
  return statSync(path).isDirectory() ? schemaFilesUnder(path) : name.endsWith('.json') ? [path] : [];
});

const validate = (() => {
  const schemas = schemaFilesUnder(SCHEMA_ROOT).map((path) => JSON.parse(readFileSync(path, 'utf8')) as object);
  const id = 'urn:beaksight:test:r12-u5:performanceEvidence';
  return createSchemaValidatorRegistry([...schemas, { $id: id, $ref: 'urn:beaksight:schema:page:1.0#/$defs/performanceEvidence' }]).validatorFor(id);
})();

const vital = (value: number, attribution: object | null) => ({ status: 'OBSERVED', value, id: 'v', navigationType: 'navigate', attribution });
const navigation = {
  url: 'http://127.0.0.1/', navigationType: 'navigate', startTime: 0, duration: 100, responseStart: 30, responseEnd: 40,
  domContentLoadedEventStart: 50, domContentLoadedEventEnd: 51, loadEventStart: 90, loadEventEnd: 91, transferSize: 1, encodedBodySize: 1, decodedBodySize: 1,
  serverTiming: [],
};
const OLD = {
  status: 'COMPLETE', reason: 'COLLECTED',
  webVitals: { CLS: vital(0.3, { largestShiftTarget: '#a' }), FCP: vital(10, null), INP: vital(1, null), LCP: vital(20, { target: '#a' }), TTFB: vital(5, null) },
  navigationTiming: navigation, resources: [], resourceSummaries: null, resourceCoverage: null, serverTiming: [], telemetryHeaders: [], telemetryCandidates: [],
  truncation: null,
};
const rect = (y: number) => ({ x: 0, y, width: 100, height: 20 });
const cls = vital(0.3, {
  largestShiftTarget: '#a',
  shifts: [{ startTime: 300, value: 0.3, hadRecentInput: false, sourceCount: 1, sources: [{ previousRect: rect(0), currentRect: rect(300) }] }],
});
const NEW = {
  ...OLD,
  webVitals: {
    ...OLD.webVitals,
    CLS: cls,
    FCP: vital(10, { timeToFirstByte: 5, firstByteToFCP: 5, loadState: 'complete' }),
    LCP: vital(20, { target: '#a', elementTag: 'h1', elementSize: 2000, renderTime: 20, resourceTransferSize: 0, resourceDeliveryType: '' }),
    TTFB: vital(5, { waitingDuration: 0, cacheDuration: 0, dnsDuration: 1, connectionDuration: 1, requestDuration: 3 }),
  },
  navigationTiming: { ...navigation, fetchStart: 1, redirectStart: 0, redirectEnd: 0, domainLookupStart: 1, domainLookupEnd: 2, connectStart: 2, connectEnd: 3,
    secureConnectionStart: 0, requestStart: 4 },
  clsBeforeScroll: cls,
  scrollPositionBeforeScroll: { x: 0, y: 0 },
  measurementConditions: { cacheState: 'EMPTY_CACHE_FIRST_LOAD', measurementCount: 1 },
};

describe('page schema: the performance breakdown (R12-U5)', () => {
  it('accepts the records of the earlier versions and the new records', () => {
    expect(validate(OLD).ok).toBe(true);
    expect(validate(NEW).ok).toBe(true);
  });

  it('rejects a measurement condition other than the single load with an empty cache', () => {
    expect(validate({ ...NEW, measurementConditions: { cacheState: 'EMPTY_CACHE_FIRST_LOAD', measurementCount: 2 } }).ok).toBe(false);
  });
});
