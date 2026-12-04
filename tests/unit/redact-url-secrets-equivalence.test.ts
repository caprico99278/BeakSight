// Q01（総合監査 C-01）: 承認したサービスの Origin を持つ Run の、文と値の木の URL の秘密の伏せ字（`src/safety/redact.ts` の `redactUrlSecretsInText`・
// `redactUrlSecretsInValue`）を速くしても、出力が変わらないことを確かめる。
// - 比べる相手は、速くする前の `redactUrlSecretsInText` の写し（この下の `referenceRedactUrlSecretsInText`）。公開の部品だけで組む（Origin の照合は
//   `hasAllowedOrigin`、伏せ方は `redactServiceOriginUrl`・`redactUrlSecrets`）。期待の文字列を、新しい実装の出力から写さない。
// - 文は、`:` を含まない語、`//` のない `http:` の形、WebSocket の形、前置きの後の URL、ほかの URL の query の中の URL、ほかの Origin の URL を組み合わせる。
// 例の値は、匿名の値（`example.test`、`example.invalid`、`127.0.0.1`、ダミーの語）だけを使う。
import { describe, expect, it } from 'vitest';
import { REDACTED } from '../../src/core/redaction.js';
import { asHttpSchemeUrl, redactServiceOriginUrl } from '../../src/core/url-redaction.js';
import { canonicalizeAllowedOrigins } from '../../src/crawl/normalize-url.js';
import { absoluteUrlPattern, redactUrlSecrets, redactUrlSecretsInText, redactUrlSecretsInValue } from '../../src/safety/redact.js';
import { hasAllowedOrigin } from '../../src/safety/request-policy.js';

const LOGIN_ORIGIN = 'https://login.example.test';
const LOCAL_ORIGIN = 'http://127.0.0.1:4000';

/** 速くする前の `redactUrlSecretsInText` の写し（文の中の候補ごとに、区切りごとに Origin を照らす）。 */
const referenceRedactUrlSecretsInText = (text: string, serviceOriginEntries: readonly string[] | undefined): string => {
  const serviceOrigins = canonicalizeAllowedOrigins(serviceOriginEntries ?? []);
  const splitAtAbsoluteUrlStarts = (candidate: string): readonly string[] => {
    const starts = [...candidate.matchAll(absoluteUrlPattern())].map(({ index }) => index).filter((index) => index > 0);
    const bounds = [0, ...starts, candidate.length];
    return bounds.slice(0, -1).map((start, position) => candidate.slice(start, bounds[position + 1]));
  };
  const redactServiceOriginUrlsInCandidate = (candidate: string): string => {
    const parts = splitAtAbsoluteUrlStarts(candidate);
    const first = parts.findIndex((part) => hasAllowedOrigin(asHttpSchemeUrl(part), serviceOrigins));
    return first < 0 ? candidate : `${parts.slice(0, first).join('')}${redactServiceOriginUrl(parts.slice(first).join(''))}`;
  };
  return text.replace(/[^\s"'<>`]+/gu, (candidate) => {
    const serviceRedacted = serviceOrigins.size === 0 ? candidate : redactServiceOriginUrlsInCandidate(candidate);
    return serviceRedacted.includes('?') || serviceRedacted.includes('@') ? redactUrlSecrets(serviceRedacted) : serviceRedacted;
  });
};

/** 速くする前の `redactUrlSecretsInValue` の写し（値の木のすべての文字列に、写しの `referenceRedactUrlSecretsInText` を通す）。 */
const referenceRedactUrlSecretsInValue = (value: unknown, serviceOriginEntries: readonly string[] | undefined): unknown => {
  if (typeof value === 'string') {
    return referenceRedactUrlSecretsInText(value, serviceOriginEntries);
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => referenceRedactUrlSecretsInValue(item, serviceOriginEntries));
  }
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, referenceRedactUrlSecretsInValue(item, serviceOriginEntries)]));
  }
  return value;
};

/** 文を組む断片（`:` のない語、`:` だけの語、`//` のない形、WebSocket の形、前置きの後と query の中の URL、ほかの Origin の URL）。 */
const FRAGMENTS: readonly string[] = Object.freeze([
  'ダミーの語',
  'word',
  'a:b',
  'note:',
  '::',
  '12:30',
  'prefix-without-colon?x=1',
  'a@b',
  'mailto:member1@example.invalid',
  'javascript:void(0)',
  'data:,x?y=1',
  'urn:x:y?z=1',
  'localhost:4000/a?t=1',
  '127.0.0.1:4000/a?t=1',
  'login.example.test/cb?code=abc',
  `${LOGIN_ORIGIN}/cb?code=abc&state=s1`,
  `url=${LOGIN_ORIGIN}/cb?page=2`,
  `(${LOGIN_ORIGIN}/x?t=1)`,
  `x,${LOGIN_ORIGIN}/p/member1@example.invalid`,
  `${LOGIN_ORIGIN}#frag=1`,
  `HTTPS://LOGIN.EXAMPLE.TEST:443/a?t=1`,
  'https:login.example.test/a?t=1',
  'http:127.0.0.1:4000/a?t=1',
  'HTTP:127.0.0.1:4000/a?t=1',
  'http:/127.0.0.1:4000/a?t=1',
  'ws:127.0.0.1:4000/s?k=2',
  'WS://127.0.0.1:4000/s?k=2',
  'wss://login.example.test/s?k=2',
  `${LOCAL_ORIGIN}/r?next=${LOGIN_ORIGIN}/x?t=1`,
  `${LOCAL_ORIGIN}/a/AbCdEfGhIjKlMnOpQrStUv12?q=1`,
  'https://login.example.test.other.test/a?q=1',
  'https://user:pw@login.example.test/a?q=1',
  'https://other.example.test/a?token=abc&page=2',
  'http://[::1]:4000/x?y=1',
]);
/** 断片の間に置く字（空白、なし、改行、引用符、非 ASCII の読点）。 */
const SEPARATORS: readonly string[] = Object.freeze([' ', '', '\n', '"', '、']);

/** 断片 1 つずつの文と、断片 2 つを区切りでつないだ文。 */
const corpus = (): readonly string[] => [
  ...FRAGMENTS,
  ...FRAGMENTS.flatMap((left) => FRAGMENTS.flatMap((right) => SEPARATORS.map((separator) => `${left}${separator}${right}`))),
];

/** 承認したサービスの Origin の指定（なし、1 つ、正規化の前の形を含む 2 つ、権限を与えない値だけ）。 */
const SERVICE_ORIGIN_CASES: readonly (readonly [string, readonly string[] | undefined])[] = Object.freeze([
  ['no option', undefined],
  ['no origin', []],
  ['the login origin', [LOGIN_ORIGIN]],
  ['the local origin', [LOCAL_ORIGIN]],
  ['two origins in a non-canonical form', ['HTTPS://LOGIN.EXAMPLE.TEST:443/path', `${LOCAL_ORIGIN}/`]],
  ['only entries without authority', ['not a URL', 'mailto:member1@example.invalid', 'https://u:p@login.example.test']],
]);

describe('redactUrlSecretsInText and redactUrlSecretsInValue give the same output as before the speed-up', () => {
  it.each(SERVICE_ORIGIN_CASES)('gives the same text output as the reference with %s', (_name, serviceOrigins) => {
    const texts = corpus();
    const options = serviceOrigins === undefined ? undefined : { serviceOrigins };
    const mismatches = texts
      .map((text) => ({ text, expected: referenceRedactUrlSecretsInText(text, serviceOrigins), actual: redactUrlSecretsInText(text, options) }))
      .filter(({ expected, actual }) => expected !== actual);
    expect(mismatches).toEqual([]);
  });

  it('exercises the service origin rule in the compared texts (the comparison is not vacuous)', () => {
    const texts = corpus();
    const changedByServiceOrigins = texts.filter((text) => referenceRedactUrlSecretsInText(text, [LOGIN_ORIGIN, LOCAL_ORIGIN]) !== referenceRedactUrlSecretsInText(text, []));
    expect(changedByServiceOrigins).toContain('http:127.0.0.1:4000/a?t=1');
    expect(changedByServiceOrigins).toContain('WS://127.0.0.1:4000/s?k=2');
    expect(changedByServiceOrigins).toContain(`${LOCAL_ORIGIN}/r?next=${LOGIN_ORIGIN}/x?t=1`);
    expect(changedByServiceOrigins).toContain(`url=${LOGIN_ORIGIN}/cb?page=2`);
  });

  it.each(SERVICE_ORIGIN_CASES)('gives the same value tree output as the reference with %s', (_name, serviceOrigins) => {
    const texts = corpus();
    const tree = {
      title: texts[0],
      pages: texts.slice(0, 200).map((text, index) => ({ index, text, nested: { list: [text, index % 2 === 0, null] } })),
      texts: texts.slice(200),
      bytes: new Uint8Array([1, 2, 3]),
    };
    const options = serviceOrigins === undefined ? undefined : { serviceOrigins };
    expect(redactUrlSecretsInValue(tree, options)).toEqual(referenceRedactUrlSecretsInValue(tree, serviceOrigins));
  });
});

describe('the service origin URLs after a prefix, in another URL query, without "//" and of a WebSocket', () => {
  it('redacts a service origin URL after a prefix and in the query of another URL, keeping the rest of the text', () => {
    const text = `見る url=${LOGIN_ORIGIN}/cb?code=abc と ${LOCAL_ORIGIN}/r?next=${LOGIN_ORIGIN}/x?t=1`;
    const expected = `見る url=${LOGIN_ORIGIN}/cb?code=${REDACTED} と ${LOCAL_ORIGIN}/r?next=${LOGIN_ORIGIN}/x?t=${REDACTED}`;
    expect(redactUrlSecretsInValue({ text }, { serviceOrigins: [LOGIN_ORIGIN] })).toEqual({ text: expected });
    expect(referenceRedactUrlSecretsInText(text, [LOGIN_ORIGIN])).toBe(expected);
  });

  it('redacts the http: form without "//" and the upper case WebSocket form of the service origin', () => {
    const text = 'http:127.0.0.1:4000/a?t=1 WS://127.0.0.1:4000/s?k=2';
    const expected = `http:127.0.0.1:4000/a?t=${REDACTED} WS://127.0.0.1:4000/s?k=${REDACTED}`;
    expect(redactUrlSecretsInText(text, { serviceOrigins: [LOCAL_ORIGIN] })).toBe(expected);
    expect(referenceRedactUrlSecretsInText(text, [LOCAL_ORIGIN])).toBe(expected);
  });

  it('does not apply the service origin rule to a word without ":" nor to another origin that starts with the service host', () => {
    const text = `ダミーの語 login.example.test/cb?code=abc https://login.example.test.other.test/a?q=1`;
    const expected = `ダミーの語 login.example.test/cb?code=${REDACTED} https://login.example.test.other.test/a?q=1`;
    expect(redactUrlSecretsInText(text, { serviceOrigins: [LOGIN_ORIGIN] })).toBe(expected);
    expect(redactUrlSecretsInText(text)).toBe(expected);
    expect(referenceRedactUrlSecretsInText(text, [LOGIN_ORIGIN])).toBe(expected);
  });
});
