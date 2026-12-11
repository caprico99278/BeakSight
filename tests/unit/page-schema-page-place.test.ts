// R12-U6: page の schema の置き場所の任意の欄（リンクの `place`・重複する id の `places`・見出しの順の要素の `headingPlace`）。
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

const registry = (() => {
  const schemas = schemaFilesUnder(SCHEMA_ROOT).map((path) => JSON.parse(readFileSync(path, 'utf8')) as object);
  const refs = ['linkEvidence', 'accessibilityRule'].map((name) => ({ $id: `urn:beaksight:test:r12-u6:${name}`, $ref: `urn:beaksight:schema:page:1.0#/$defs/${name}` }));
  return createSchemaValidatorRegistry([...schemas, ...refs]);
})();
const validate = (name: string, value: unknown) => registry.validatorFor(`urn:beaksight:test:r12-u6:${name}`)(value).ok;

const LINK = {
  sourcePageId: 'PAGE-000001', anchorText: 'a', ariaLabel: null, title: null, rawHref: '/a',
  normalized: { ok: true, url: 'http://127.0.0.1/a' }, admission: { kind: 'INTERNAL_NAVIGABLE', url: 'http://127.0.0.1/a' }, truncated: false,
};
const node = { impact: 'moderate', targetSelectors: ['h4'], failureSummary: null, htmlSnippet: '<h4>', truncated: false };
const rule = (nodes: readonly object[]) => ({ ruleId: 'heading-order', impact: 'moderate', help: 'h', helpUrl: 'u', tags: [], nodes, omittedNodeCount: 0 });

describe('page schema: the places in the page (R12-U6)', () => {
  it('accepts the records of the earlier versions and the new records', () => {
    expect(validate('linkEvidence', LINK)).toBe(true);
    expect(validate('linkEvidence', { ...LINK, place: 'HEADER' })).toBe(true);
    expect(validate('accessibilityRule', rule([node]))).toBe(true);
    expect(validate('accessibilityRule', rule([{ ...node, headingPlace: { place: 'MAIN', previousPlace: 'HEADER', crossesLandmark: true } }]))).toBe(true);
    expect(validate('accessibilityRule', rule([{ ...node, headingPlace: { place: 'MAIN', previousPlace: null, crossesLandmark: false } }]))).toBe(true);
  });

  it('rejects a place outside the closed list', () => {
    expect(validate('linkEvidence', { ...LINK, place: 'SIDEBAR' })).toBe(false);
  });
});
