/**
 * Q22（総合監査 E-06）: READ の確かめの定義のフォーム（`ReadCheckForm`）の初めの描画の分かれ道を、`renderToStaticMarkup` で確かめる
 * （ビルドとブラウザは使わない）。値は合成のテストデータ。
 * - 候補を読む: 送れる欄ごとに入力の欄（初めの値つき）。秘密に見える名前の欄は案内を出す。送れる欄がなければ、そう出す。
 * - 画面を読む: 直近の発見の画面の path から選ぶ一覧。選べる画面がなければ、そう出す。
 * - 期待: 種類ごとの入力（行の数・含む文・項目と値）。期待が 2 件以上のときだけ、取り除くボタンを出す。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ReadCheckExpectation } from '../../../src/control/discovery-view.js';
import { READ_CHECK_EXPECTATION_KINDS } from '../../../src/core/read-check-expectation-kinds.js';
import { LOCAL_UI_READ_CHECK_TEXT } from '../../../src/presentation/messages.js';
import { ReadCheckForm, type ReadCheckFormInitial, type ReadCheckFormTarget } from '../src/components/ReadCheckForm';
import type { ReadCheckCandidateView, ReadCheckFieldView } from '../src/server/read-check-functions';

const text = LOCAL_UI_READ_CHECK_TEXT;

/** `renderToStaticMarkup` と同じ、文字の書き換え（カタログの語を HTML の中で探すため）。 */
const escaped = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

const fieldOf = (name: string, secretLike = false): ReadCheckFieldView =>
  ({ name, tag: 'input', type: 'text', options: null, omittedOptionCount: 0, secretLike });

const candidateOf = (fields: readonly ReadCheckFieldView[]): ReadCheckFormTarget => ({
  kind: 'CANDIDATE',
  candidate: {
    identityDigest: 'digest-q22',
    pageOrigin: 'http://127.0.0.1:1',
    pagePath: '/q22',
    actionOrigin: null,
    actionPath: null,
    submitterWords: [],
    fields,
  } satisfies ReadCheckCandidateView,
});

const formOf = (target: ReadCheckFormTarget, initial: ReadCheckFormInitial | null = null): string =>
  renderToStaticMarkup(createElement(ReadCheckForm, {
    target,
    form: { expectationKinds: READ_CHECK_EXPECTATION_KINDS, targetKinds: ['CANDIDATE', 'PAGE'], pageTemplatePlaceholder: 'q22-placeholder' },
    initial,
    onSave: () => Promise.resolve({ ok: false, reason: 'READ_CHECK_DEFINITION_INVALID' } as never),
    onSaved: () => undefined,
    onReload: () => undefined,
  }));

describe('Q22: the read check form for a candidate', () => {
  it('shows an input per sendable field with its first value, and the hint for a secret-like field', () => {
    const html = formOf(candidateOf([fieldOf('keyword'), fieldOf('q22-secret', true)]), { parameters: { keyword: 'q22-value' }, expectations: [] });
    expect(html).toContain('data-testid="read-check-parameters"');
    expect(html).toMatch(/name="parameter-keyword"[^>]*value="q22-value"/u);
    expect(html).toContain('name="parameter-q22-secret"');
    expect(html.split(escaped(text.secretLikeHint))).toHaveLength(2);
    expect(html).not.toContain('data-testid="read-check-page"');
  });

  it('says there is no sendable field', () => {
    expect(formOf(candidateOf([]))).toContain(`<p>${escaped(text.noSendableFields)}</p>`);
  });
});

describe('Q22: the read check form for a page', () => {
  it('offers the discovered page paths, with the initial path chosen', () => {
    const html = formOf({ kind: 'PAGE', pagePaths: ['/q22/a', '/q22/b'], initialPath: '/q22/b' });
    expect(html).toContain('data-testid="read-check-page-path-choice"');
    expect(html).toContain('<option value="/q22/b" selected="">/q22/b</option>');
    expect(html).toMatch(/data-testid="read-check-page-path"[^>]*value="\/q22\/b"/u);
    expect(html).toContain(escaped(text.page.pageTemplateHint('q22-placeholder')));
    expect(html).not.toContain('data-testid="read-check-parameters"');
  });

  it('says there is no page to choose from', () => {
    const html = formOf({ kind: 'PAGE', pagePaths: [], initialPath: '' });
    expect(html).toContain('data-testid="read-check-no-page-paths"');
    expect(html).not.toContain('data-testid="read-check-page-path-choice"');
  });
});

describe('Q22: the expectations of the read check form', () => {
  it('starts with one blank expectation that cannot be removed', () => {
    const html = formOf(candidateOf([]));
    expect(html.match(/data-testid="read-check-expectation"/gu)).toHaveLength(1);
    expect(html).not.toContain(escaped(text.removeExpectation));
  });

  it('shows the inputs of each kind with the saved values, and lets each be removed', () => {
    const expectations: readonly ReadCheckExpectation[] = [
      { kind: 'ROW_COUNT_AT_LEAST', count: 3 },
      { kind: 'TEXT_CONTAINS', text: 'q22-text' },
      { kind: 'DETAIL_FIELD_EQUALS', field: 'q22-field', value: 'q22-expected' },
    ];
    const html = formOf(candidateOf([]), { parameters: {}, expectations });
    expect(html).toMatch(/name="expectation-0-count"[^>]*value="3"/u);
    expect(html).toMatch(/name="expectation-1-text"[^>]*value="q22-text"/u);
    expect(html).toMatch(/name="expectation-2-field"[^>]*value="q22-field"/u);
    expect(html).toMatch(/name="expectation-2-value"[^>]*value="q22-expected"/u);
    expect(html.split(escaped(text.removeExpectation))).toHaveLength(4);
  });
});
