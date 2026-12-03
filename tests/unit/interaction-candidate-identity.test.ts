// DEF-335（設計書 `doc/design/2026-11-30-beaksight-def-335-stable-button-identity-design.md`）: 同じボタンを、画面と読み込みをまたいで見分ける。ブラウザを使わない。
// - 描画の順で替わる id（`aria-controls`・行き先の中）だけが違う 2 回の読み込みで、候補の ID が同じ。ふつうの id は違えば違う。
// - 同じ ID の候補には、その中の順番と数を付け、同じ数のときだけ同じ順番の候補と対応させる。
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createSha256Fingerprint } from '../../src/core/ids.js';
import { collectDisconnectedInteractionEvidence } from '../../src/evidence/interaction-collector.js';
import { discoverInteractionCandidates, matchInteractionCandidate } from '../../src/interaction/discover-candidates.js';
import { passiveRejectedInteractionResult } from '../../src/interaction/isolated-auditor.js';
import { classifyInteractionCandidate, type InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { adaptFakePage } from '../helpers/interaction-candidate-reads.js';

/** ページの中の読み取りが返す候補 1 つ（`discover-candidates.ts` の `RawInteractionCandidate` の形）。 */
const raw = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  tagName: 'button', role: null, accessibleName: '詳細', normalizedText: '詳細', ariaExpanded: 'false', ariaControls: null, ariaSelected: null,
  controlledVisible: null, controlledHidden: null, formAssociated: false, formMethod: null, formAction: null, rawHref: null,
  documentUrl: 'http://127.0.0.1/', documentOrigin: 'http://127.0.0.1', download: false, type: 'button', disabled: false, visible: true,
  destructiveFacts: {
    names: ['詳細'], methods: [], htmxDelete: false, urls: [], baseUrl: 'http://127.0.0.1/', chosenTexts: [], inRow: false, frame: null, confirmText: null,
  },
  boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
  ...overrides,
});

/** `controlledText`（文）は、ページの中の読み取りと同じく、1 回の発見の文の表（REV-338 の M-1）に入れ、候補には番号を持たせる。 */
const discover = async (...raws: readonly Record<string, unknown>[]): Promise<readonly InteractionCandidate[]> => {
  const controlledTexts: unknown[] = [];
  const candidates = raws.map(({ controlledText, ...candidate }, ordinal) => ({
    ordinal, ...candidate, controlledText: typeof controlledText === 'string' ? controlledTexts.push(controlledText) - 1 : null,
  }));
  return (await discoverInteractionCandidates(adaptFakePage({
    evaluate: async () => ({ candidates, completeness: 'COMPLETE', domWorkUsed: 1, controlledTexts }),
  } as unknown as Page))).candidates;
};
const idOf = async (overrides: Record<string, unknown>): Promise<string> => (await discover(raw(overrides)))[0]?.candidateId ?? '';

describe('DEF-335: the candidate ID does not depend on the ids given by the render order', () => {
  it('gives the same ID to two loads that differ only in the generated id, and keeps the read value', async () => {
    const [first] = await discover(raw({ ariaControls: 'radix-:r1:' }));
    expect(first?.ariaControls).toBe('radix-:r1:');
    for (const ariaControls of ['radix-:r7:', 'radix-«r3»', 'radix-_r_15_', 'radix-_R_lt7hja_']) {
      expect(await idOf({ ariaControls }), ariaControls).toBe(first?.candidateId);
    }
    expect(await idOf({ ariaControls: ':r1a:' })).toBe(await idOf({ ariaControls: '«r3»' }));
    // I-2: 接頭が毎回変わる部品の形は、接頭も印に含める。
    expect(await idOf({ ariaControls: 'react-aria4821-:r1:' })).toBe(await idOf({ ariaControls: 'react-aria97-:r5:' }));
    expect(await idOf({ ariaControls: 'radix-:r1:-content-billing' })).toBe(await idOf({ ariaControls: 'radix-:r8:-content-billing' }));
    expect(await idOf({ ariaControls: 'menu :r1:' })).toBe(await idOf({ ariaControls: 'menu :r9:' }));
    expect(await idOf({ rawHref: '#radix-:r1:' })).toBe(await idOf({ rawHref: '#radix-:r2:' }));
    expect(await idOf({ rawHref: '#«r1»' })).toBe(await idOf({ rawHref: '#«r2»' }));
  });

  it('keeps the IDs apart for ordinary ids, names and destinations', async () => {
    const values = [
      { ariaControls: null }, { ariaControls: 'panel-1' }, { ariaControls: 'panel-2' }, { ariaControls: 'form:r1:name' }, { ariaControls: 'form:r2:name' },
      // I-2: 前後の意味のある部分は残す。
      { ariaControls: 'radix-:r1:-content-billing' }, { ariaControls: 'radix-:r1:-content-team' }, { ariaControls: 'menu-:r1:' },
      { ariaControls: ':r1:' }, { ariaControls: 'menu :r1:' }, { ariaControls: ':r1:', accessibleName: '別' },
      { rawHref: '/a#:r1:' }, { rawHref: '/b#:r1:' }, { rawHref: '#one' }, { rawHref: '#two' },
    ];
    expect(new Set(await Promise.all(values.map((value) => idOf(value)))).size).toBe(values.length);
  });
});

// I-1（独立レビュー 1 回目）: 同じ ID でも、押して開く中身が違う候補を同じとみなさない。
describe('DEF-335 I-1: the content that a candidate controls', () => {
  it('is kept as a digest outside of the ID, and is unknown for a generated id without the content in the document', async () => {
    const digestOf = async (overrides: Record<string, unknown>) => (await discover(raw(overrides)))[0]?.controlledContentDigest;
    expect(await digestOf({ ariaControls: ':r1:', controlledText: '条件 A' })).toBe(createSha256Fingerprint('条件 A'));
    expect(await digestOf({ ariaControls: 'panel', controlledText: '条件 A' })).toBe(createSha256Fingerprint('条件 A'));
    expect(await digestOf({ ariaControls: 'panel', controlledText: null })).toBeUndefined();
    expect(await digestOf({})).toBeUndefined();
    // 採番の id で、制御先がない・制御先が空（中身を押したときに作る部品）なら、中身が分からない。
    for (const controlledText of [null, '', ' \n ']) {
      expect(await digestOf({ ariaControls: 'radix-:r1:-content', controlledText })).toBeNull();
    }
    expect(await idOf({ ariaControls: ':r1:', controlledText: 'A' })).toBe(await idOf({ ariaControls: ':r2:', controlledText: 'B' }));
    const [first, again] = [(await discover(raw({ ariaControls: ':r1:', controlledText: 'A' })))[0], await discover(raw({ ariaControls: ':r2:', controlledText: 'B' }))];
    if (first === undefined) throw new Error('no candidate');
    expect(matchInteractionCandidate(again, first).status).toBe('FOUND');
  });
});

describe('DEF-335: the candidates of the same ID', () => {
  it('carry their position and count, and a unique candidate carries nothing', async () => {
    const candidates = await discover(raw({ ariaControls: ':r1:' }), raw({ accessibleName: '別' }), raw({ ariaControls: ':r2:' }));
    expect(candidates.map(({ identityOccurrence }) => identityOccurrence)).toEqual([{ position: 1, count: 2 }, undefined, { position: 2, count: 2 }]);
    expect(candidates[0]?.candidateId).toBe(candidates[2]?.candidateId);
  });

  it('match the candidate at the same position only while the count is the same', async () => {
    const [, second] = await discover(raw(), raw());
    const [alone] = await discover(raw());
    if (second === undefined || alone === undefined) throw new Error('no candidate');
    const again = await discover(raw({ accessibleName: '別' }), raw(), raw());
    expect(matchInteractionCandidate(again, second)).toEqual({ status: 'FOUND', candidate: again[2] });
    expect(matchInteractionCandidate(await discover(raw(), raw(), raw()), second)).toEqual({ status: 'AMBIGUOUS' });
    expect(matchInteractionCandidate(await discover(raw()), second)).toEqual({ status: 'AMBIGUOUS' });
    expect(matchInteractionCandidate(again, alone)).toEqual({ status: 'AMBIGUOUS' });
    expect(matchInteractionCandidate([alone], alone)).toEqual({ status: 'FOUND', candidate: alone });
    expect(matchInteractionCandidate([], second)).toEqual({ status: 'MISSING' });
  });

  it('are judged one by one before the press, and refuse a malformed occurrence', async () => {
    const [safe, submit] = await discover(raw(), raw());
    if (safe === undefined || submit === undefined) throw new Error('no candidate');
    expect(classifyInteractionCandidate(safe).action).toBe('ALLOW');
    expect(classifyInteractionCandidate({ ...submit, destructiveAction: true })).toEqual({ action: 'REJECT', reason: 'DESTRUCTIVE_ACTION_SKIPPED' });
    expect(passiveRejectedInteractionResult({ ...submit, destructiveAction: true })?.identityOccurrence).toEqual({ position: 2, count: 2 });
    for (const identityOccurrence of [{ position: 0, count: 2 }, { position: 3, count: 2 }, { position: 1, count: 1 }]) {
      expect(classifyInteractionCandidate({ ...safe, identityOccurrence })).toEqual({ action: 'REJECT', reason: 'MALFORMED_CANDIDATE' });
    }
  });

  it('are not read as replaced when one of them disappears', async () => {
    const [first, second] = await discover(raw(), raw());
    if (first === undefined || second === undefined) throw new Error('no candidate');
    expect(collectDisconnectedInteractionEvidence(first, [second]).identityStatus).toBe('AMBIGUOUS');
    expect(collectDisconnectedInteractionEvidence(first, []).identityStatus).toBe('MISSING');
  });
});
