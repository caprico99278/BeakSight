import { measurementTagOf } from '../core/measurement-services.js';
import { REDACTED } from '../core/redaction.js';
import { asHttpSchemeUrl, redactServiceOriginUrl, redactUrlQueryValues } from '../core/url-redaction.js';
import { canonicalizeAllowedOrigins, redactUrlCredentials } from '../crawl/normalize-url.js';
import { isSecretLikeHeaderName, isSecretUrlQueryParameterName } from '../core/secret-query-names.js';
import { hasCanonicalAllowedOrigin } from './request-policy.js';

/**
 * header の値のうち、名前が秘密に見えるものを `REDACTED` にした写し（名前は書かれたまま残す。入力は変えない）。CCX-4: 名前の語の一覧と
 * 比べ方（header の部分一致の方針）の owner は `src/core/secret-query-names.ts` の `isSecretLikeHeaderName`。
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, isSecretLikeHeaderName(name) ? REDACTED : value]));
}

// ---------------------------------------------------------------------------------------------------------------
// 認証つきの Run の URL の伏せ字（Task 25 の設計書 `2026-10-10-beaksight-task-25-manual-login-session-design.md` 4.6。T25f）
// - 認証つきの Run の成果物（Run のディレクトリのファイル）と知らせ（`RunNotice`）に書く URL の、秘密に見える query の値を `REDACTED` にする。
//   userinfo は、URL の owner の `redactUrlCredentials` と同じ規則で伏せる（ここで新しく判定しない）。
// - 公開監査では使わない（呼び出し側が、認証つきの Run のときだけ通す。公開監査の出力は変えない）。
// - 巡回の判定（同じページかどうか、重複の除去）には使わない（伏せ字の前の URL で判定する。伏せ字で別のページが同じに見えないように）。
// ---------------------------------------------------------------------------------------------------------------

// T27c: 値を伏せる query の名前の一覧と判定の owner は `src/core/secret-query-names.ts`（`src/control/` からも使うため）。ここは今の名前のまま
// 公開し直す（振る舞いは変えない）。
export { isSecretUrlQueryParameterName } from '../core/secret-query-names.js';

/** query の始まり（伏せる対象になりうる URL の候補の印）。 */
const QUERY_START = '?';

/**
 * URL（絶対でも相対でもよい。成果物に書く形のまま）の秘密を伏せる。
 * 1. userinfo は、`redactUrlCredentials` で伏せる（今の規則と同じ）。
 * 2. query の組のうち、名前が値を伏せる名前（`isSecretUrlQueryParameterName`）の組の値を伏せる（組の扱いの owner は `src/core/url-redaction.ts` の
 *    `redactUrlQueryValues`。T35c で移した）。ほかの部分（path、値を伏せない組、区切り）は、書かれたまま残す。
 * 3. fragment（`#` から後）は触らない。`#` が `?` より前にあれば、query はない。
 * 同じ値を 2 回通しても変わらない。
 */
export function redactUrlSecrets(url: string): string {
  return redactUrlQueryValues(redactUrlCredentials(url), isSecretUrlQueryParameterName);
}

/**
 * URL の伏せ方の指定（T35c。Task 35 の設計書 3.6）。`serviceOrigins` は、承認したサービスの Origin（スクリプトで送るログインの監査の Run だけ）。その
 * Origin の URL は、秘密に見える名前の値に加えて、query のすべての値と path の値に見える区切りを伏せる（`redactServiceOriginUrl`）。
 */
export interface UrlSecretRedactionOptions {
  readonly serviceOrigins?: readonly string[] | undefined;
}

/** 文の中の、URL の候補（空白、引用符、`<`、`>`、backtick を含まない連なり）。 */
const URL_CANDIDATE = /[^\s"'<>`]+/gu;
/** URL の候補のうち、伏せる対象になりうるもの（query か userinfo の印を持つ）。 */
const USERINFO_MARK = '@';
/**
 * 絶対形の URL の scheme と区切り（`http://`・`https://`・`ws://`・`wss://`）の正規表現の本文。T44R2 の M-9: この正規表現の唯一の定義（`src/safety/` の
 * 文の中の URL を探す部品が、`absoluteUrlPattern` で組み立てて使う）。
 */
const ABSOLUTE_URL_SCHEME_SOURCE = String.raw`(?:https?|wss?):\/\/`;

/**
 * 絶対形の URL の scheme と区切りに、続きの文字の正規表現の本文（`continuation`。省略は続きなし）を足した、大文字と小文字を区別しない全体の正規表現
 * （`g`・`i`・`u`）を作る（T44R2 の M-9）。呼ぶたびに新しい正規表現を返す（`lastIndex` を共有しない）。
 */
export const absoluteUrlPattern = (continuation = ''): RegExp => new RegExp(`${ABSOLUTE_URL_SCHEME_SOURCE}${continuation}`, 'giu');

/**
 * 候補の中の、絶対形の URL の始まり（`http://`・`https://`・`ws://`・`wss://`。大文字と小文字を区別しない）。T35R-fix（T35R の I-1）: 前置き（`url=`・
 * `(`・`[`・`{url:`・`x,` など）の後や、ほかの URL の query の中に入った URL も、ここから Origin を判定する。
 */
const ABSOLUTE_URL_START = absoluteUrlPattern();

/**
 * 候補を、絶対形の URL の始まりごとに区切る（最初の区切りは、始まりの前の前置き。空のこともある）。区切りをつなぐと、もとの候補になる。
 */
const splitAtAbsoluteUrlStarts = (candidate: string): readonly string[] => {
  const starts = [...candidate.matchAll(ABSOLUTE_URL_START)].map(({ index }) => index).filter((index) => index > 0);
  const bounds = [0, ...starts, candidate.length];
  return bounds.slice(0, -1).map((start, position) => candidate.slice(start, bounds[position + 1]));
};

/** URL の scheme の終わりの印（基準の URL なしの解析は、これがなければ必ず失敗する）。 */
const SCHEME_END = ':';

/**
 * 区切りが、承認したサービスの Origin の URL か（WebSocket の URL は http(s) に読み替えて、Origin の照合の owner `hasCanonicalAllowedOrigin` で比べる。
 * `serviceOrigins` は正規化済み）。Q01（総合監査 C-01）: `:` を含まない区切りは、URL の解析が必ず失敗するので解析しない（`http:host` のような `//` の
 * ない形は `:` を含むので、今どおり解析する）。
 */
const isServiceOriginUrl = (part: string, serviceOrigins: ReadonlySet<string>): boolean =>
  part.includes(SCHEME_END) && hasCanonicalAllowedOrigin(asHttpSchemeUrl(part), serviceOrigins);

/**
 * 候補の中の、承認したサービスの Origin の URL を伏せる（T35R2-fix。T35R2 の I-1）。始まりごとに区切ったうち、最初のサービスの Origin の URL から
 * 候補の終わりまで（その URL の query の値に入った別の絶対形の URL を含む）を、1 つの URL として `redactServiceOriginUrl` で伏せる。その前の部分
 * （前置きと、ほかの Origin の URL）は変えない（その中に、サービスの Origin の URL の始まりはない）。
 */
const redactServiceOriginUrlsInCandidate = (candidate: string, serviceOrigins: ReadonlySet<string>): string => {
  const parts = splitAtAbsoluteUrlStarts(candidate);
  const first = parts.findIndex((part) => isServiceOriginUrl(part, serviceOrigins));
  return first < 0 ? candidate : `${parts.slice(0, first).join('')}${redactServiceOriginUrl(parts.slice(first).join(''))}`;
};

/**
 * 文（誤りの文、console の文、可視テキストなど、URL を含みうる任意の文字列）の中の URL の候補ごとに、`redactUrlSecrets` を通す。候補は、
 * 空白・引用符・`<`・`>`・backtick で区切った連なりのうち、`?` か `@` を含むもの。ほかの文字は変えない。T35c: 承認したサービスの Origin の URL は、
 * 先に `redactServiceOriginUrl` を通す（`?` を含まなくても）。T35R-fix（T35R の I-1・M-2）: 候補の中の絶対形の URL の始まりごとに区切って、区切りごとに
 * Origin を判定する（前置きの後の URL、ほかの URL の query の中の URL、サービスのホストへの WebSocket の URL も伏せる）。T35R2-fix（T35R2 の I-1）:
 * サービスの Origin の URL は、区切る前の全体（query の値に入った別の URL を含む）を伏せる（`redactServiceOriginUrlsInCandidate`）。
 */
export function redactUrlSecretsInText(text: string, options: UrlSecretRedactionOptions = {}): string {
  return redactUrlSecretsInTextBy(text, canonicalServiceOriginsOf(options));
}

/** Q01（総合監査 C-01）: 承認したサービスの Origin の一覧の正規化（伏せ字の呼び出しごとに 1 回。値の木の文字列ごとには行わない）。 */
const canonicalServiceOriginsOf = (options: UrlSecretRedactionOptions): ReadonlySet<string> => canonicalizeAllowedOrigins(options.serviceOrigins ?? []);

/** `redactUrlSecretsInText` の本体（`serviceOrigins` は正規化済み）。 */
const redactUrlSecretsInTextBy = (text: string, serviceOrigins: ReadonlySet<string>): string =>
  text.replace(URL_CANDIDATE, (candidate) => {
    const serviceRedacted = serviceOrigins.size === 0 ? candidate : redactServiceOriginUrlsInCandidate(candidate, serviceOrigins);
    return serviceRedacted.includes(QUERY_START) || serviceRedacted.includes(USERINFO_MARK) ? redactUrlSecrets(serviceRedacted) : serviceRedacted;
  });

// ---------------------------------------------------------------------------------------------------------------
// 記録した要求の URL の伏せ字（T44g。Task 44 の設計書 P4-1 と、設計の変更の履歴の「T44g の Blocker」の行。案 2）
// - 成果物に書く前に（判定の後に）、記録した要求の URL の、query のすべての値・値に見える path の区切り・fragment の値・userinfo を伏せる。規則は、承認した
//   サービスの Origin の URL と同じ `redactServiceOriginUrl` に、userinfo の `redactUrlCredentials` を加えたもの（この 1 か所）。名前は残す。
// - 当てるのは、値の木の中の、要求の URL の一覧の名前（`RECORDED_REQUEST_URL_LIST_NAMES`）の配列の項目の `url` だけ（network の Evidence の要求・応答・失敗、
//   resource timing、Safety の止めた記録。`blockedAuditExclusions` は、その `events`）。ページの URL・リンク・Finding の本文などは変えない（限界は
//   `doc/spec/output.md`・`safety.md`）。判定（リダイレクトの連鎖、Finding の identity）は、伏せる前の値で行う（呼び出し側は書き手だけ）。
// - セッションの切れの URL（`sessionLostUrl`）にも、同じ規則の `redactRecordedRequestUrl` を当てる（ワーカー）。
// ---------------------------------------------------------------------------------------------------------------

/**
 * 値の木の中で、項目の `url` を記録した要求の URL として伏せる配列の名前（閉じた一覧）。network の Evidence（`requests`・`responses`・`failures`）、
 * performance の Evidence の resource timing（`resources`）、Safety の Evidence と Safety Ledger の snapshot の止めた記録（`blocked*`）。
 */
export const RECORDED_REQUEST_URL_LIST_NAMES = Object.freeze([
  'requests',
  'responses',
  'failures',
  'resources',
  'blockedRequests',
  'blockedNavigations',
  'blockedWebSockets',
  'blockedExternalActions',
  'blockedInteractionRequests',
  'blockedInteractionNavigations',
  'blockedPopups',
  'blockedDownloads',
  'blockedInteractionWebSockets',
  // T44R の C-1: performance の server timing、計測の header と候補（どれも、記録した要求の URL を `url` に持つ）。
  'serverTiming',
  'telemetryHeaders',
  'telemetryCandidates',
] as const);

/**
 * 止めた記録のうち、`events` に項目を持つ記録の名前（その `events` の項目の `url` を伏せる）。監査の段の除外の記録（`BlockedAuditExclusionsRecord`）と、BN-a の
 * 閉じる途中に止めた要求の記録（`BlockedClosingRequestsRecord`）。
 */
// DEF-298: frame の判定の失敗の記録（`frameClassificationFailures`。止めた移動の先の URL）も、同じ形の `events` を持つので加えた。
const BLOCKED_EVENT_RECORD_NAMES: ReadonlySet<string> = new Set(['blockedAuditExclusions', 'blockedClosingRequests', 'frameClassificationFailures']);
const BLOCKED_AUDIT_EXCLUSION_EVENTS_NAME = 'events';
const RECORDED_REQUEST_URL_LISTS: ReadonlySet<string> = new Set(RECORDED_REQUEST_URL_LIST_NAMES);
/**
 * DEF-298: 同じ口のくり返しをまとめた記録の一覧（network の Evidence の `repeatedReads`）と、項目の中の代表の要求（`first`・`slowest`）の欄の名前。代表の
 * `url` は、記録した要求の URL と同じ部品（`redactRecordedField`）で伏せ、伏せる前と後の組を値で照らす表に入れる。
 */
const REPEATED_READS_NAME = 'repeatedReads';
const REPEATED_READ_SAMPLE_FIELDS: readonly string[] = Object.freeze(['first', 'slowest']);
/**
 * 設計者の判断（DEF-298 の続き）: performance の Evidence の LCP の値（`webVitals.LCP` と `lcpBeforeScroll`）の欄の名前と、その帰属（`attribution`）の資源の
 * `url`。署名つきの配信の URL になりうるので、network に同じ URL がなくても、記録した要求の URL と同じ部品で伏せる。
 */
const LCP_VALUE_NAMES: ReadonlySet<string> = new Set(['LCP', 'lcpBeforeScroll']);
const ATTRIBUTION_FIELD = 'attribution';

/**
 * 記録した要求の URL の、query のすべての値・値に見える path の区切り・fragment の値・userinfo を伏せる（名前は残す。同じ値を 2 回通しても変わらない）。
 * BS-1（設計書 `2026-11-19-beaksight-measurement-tag-inventory-design.md` 6 章）: 狭い例外を 1 つだけ置く。URL が計測サービスの閉じた一覧の行（ホスト・path・
 * 識別子の欄の名前・識別子の形。owner は `src/core/measurement-services.ts` の `measurementTagOf`）に全部合うときだけ、その識別子の組（同じ名前・同じ値）を
 * 伏せずに残す。userinfo のある URL には効かせない。ほかの query の値・path・fragment は今どおり伏せる。承認したサービスの Origin の URL は、書き手の
 * 次の段（`redactUrlSecretsInValue` の `serviceOrigins`。例外を持たない `redactServiceOriginUrl`）で全部伏せる。
 */
export function redactRecordedRequestUrl(url: string): string {
  const withoutCredentials = redactUrlCredentials(url);
  const tag = withoutCredentials === url ? measurementTagOf(url) : null;
  const queryName = tag?.queryName ?? null;
  return redactServiceOriginUrl(
    withoutCredentials,
    tag === null || queryName === null ? null : (name, value) => name === queryName && value === tag.tagId,
  );
}

/**
 * T44R の C-1（Task 44 の設計書の履歴の「T44R …と設計者の判断」の行。(a)）: 記録した要求の URL の一覧のほかに、同じ値を持つ項目の名前で伏せる欄。
 * - 画像の記録（DOM の Evidence の `images`）の `src`（相対のこともある）と `resolvedUrl`。
 * - console の記録（`consoleMessages`）の項目の `location.url`。
 * - ページの誤りの記録（`pageErrors`）の項目の `stack`（文の中の絶対形の URL ごとに伏せる）。
 * - header の値の一覧（`values`）の `location`・`content-location`・`refresh`（大文字と小文字を問わない。`refresh` の `url=` の後も、query の値を伏せる）。
 */
const IMAGE_URL_LIST_NAME = 'images';
const IMAGE_URL_FIELDS: readonly string[] = Object.freeze(['src', 'resolvedUrl']);
const CONSOLE_MESSAGES_NAME = 'consoleMessages';
const CONSOLE_LOCATION_NAME = 'location';
const PAGE_ERRORS_NAME = 'pageErrors';
const PAGE_ERROR_STACK_NAME = 'stack';
const HEADER_VALUES_NAME = 'values';
const URL_HEADER_NAMES: ReadonlySet<string> = new Set(['location', 'content-location', 'refresh']);
const URL_FIELD = 'url';
/** 文の中の絶対形の URL（`http(s)`・`ws(s)`。空白、引用符、`<`、`>`、backtick、`)` で終わる）。 */
const ABSOLUTE_URL_IN_TEXT = absoluteUrlPattern(String.raw`[^\s"'<>` + '`' + String.raw`)]+`);
/** (b) で照らす、path と query の形の最小の長さ（短すぎる形で、ふつうの文を伏せない）。 */
const MIN_MATCHED_URL_FORM_LENGTH = 4;

/** 文の中の絶対形の URL ごとに `redactRecordedRequestUrl` を当てる（置き換えは関数で行い、置き換えの文字列の特別な記法を使わない）。 */
const redactAbsoluteUrlsInText = (text: string): string => text.replace(ABSOLUTE_URL_IN_TEXT, (url) => redactRecordedRequestUrl(url));

/**
 * 伏せる前と後の値の組を覚える段（(b) で、同じ値を持つほかの文字列を伏せるため）。T44R3 の I-1: 照らさない値は、ページの identity に限る
 * （`pageIdentities` と `loadedDocuments`）。
 */
interface RecordedUrlRedactions {
  /** 照らす値（伏せる前 → 伏せた後）。 */
  readonly pairs: Map<string, string>;
  /** 照らす値のうち、止めた記録（`blocked*`・監査の段の除外）の項目の、伏せる前の値（`pageIdentities` に等しいものだけを除く）。 */
  readonly blocked: Set<string>;
  /** ページの URL（値の木の中の `pageUrl`・`finalUrl`）と、呼び出し側が渡す巡回の URL（`keptUrls`）。 */
  readonly pageIdentities: Set<string>;
  /** 許して読み込んだ main frame の文書の要求（応答のあるもの）と、そのリダイレクトの連鎖の要求の URL。 */
  readonly loadedDocuments: Set<string>;
}

/** ページの identity の欄の名前（値の木のどこでも、文字列なら照らさない値）。 */
const PAGE_IDENTITY_FIELDS: ReadonlySet<string> = new Set(['pageUrl', 'finalUrl', 'requestedUrl', 'startUrl']);
/** network の Evidence の、要求と応答の一覧の名前と、要求の ID・リダイレクトの連鎖の欄の名前（`NetworkRequestEvidence`・`NetworkResponseEvidence`）。 */
const NETWORK_REQUESTS_NAME = 'requests';
const NETWORK_RESPONSES_NAME = 'responses';
const REQUEST_ID_FIELD = 'requestId';
const REDIRECT_CHAIN_FIELD = 'redirectChainRequestIds';
/** 止めた記録の一覧の名前の印（`blockedRequests` など。監査の段の除外の `blockedAuditExclusions.events` も止めた記録）。 */
const BLOCKED_LIST_PREFIX = 'blocked';

/** 欄の値を伏せ、伏せる前と後が違えば、組を覚える（`blocked` が真なら、止めた記録の値として覚える）。 */
const redactRecordedField = (value: string, redactions: RecordedUrlRedactions, blocked = false): string => {
  const redacted = redactRecordedRequestUrl(value);
  if (redacted !== value) {
    redactions.pairs.set(value, redacted);
    if (blocked) {
      redactions.blocked.add(value);
    }
  }
  return redacted;
};

/** 記録した要求の一覧の項目（`url` の欄）を伏せる（`blocked` が真なら、止めた記録の項目）。 */
const redactRequestUrlItem = (item: unknown, redactions: RecordedUrlRedactions, blocked = false): unknown => {
  const walked = redactStructurally(item, redactions);
  if (!isPlainObject(walked) || typeof walked[URL_FIELD] !== 'string') {
    return walked;
  }
  return { ...walked, [URL_FIELD]: redactRecordedField(walked[URL_FIELD], redactions, blocked) };
};

/** 項目の文字列の欄の値（文字列でなければ `null`）。 */
const stringFieldOf = (item: unknown, field: string): string | null => {
  const value = isPlainObject(item) ? item[field] : undefined;
  return typeof value === 'string' ? value : null;
};

/**
 * T44R3 の I-1: network の Evidence（要求と応答の一覧を持つ値）から、許して読み込んだ main frame の文書の要求（応答のあるもの）と、そのリダイレクトの連鎖の
 * 要求の URL を覚える（伏せる前の値）。応答のない main frame の文書の要求（止めた POST の form の送信など）は覚えない（照らす）。
 */
const rememberLoadedDocuments = (value: Record<string, unknown>, redactions: RecordedUrlRedactions): void => {
  const requests = value[NETWORK_REQUESTS_NAME];
  const responses = value[NETWORK_RESPONSES_NAME];
  if (!Array.isArray(requests) || !Array.isArray(responses)) {
    return;
  }
  const responded = new Set(responses.map((response: unknown) => stringFieldOf(response, REQUEST_ID_FIELD)));
  const urlsById = new Map(requests.map((request: unknown) => [stringFieldOf(request, REQUEST_ID_FIELD), stringFieldOf(request, URL_FIELD)] as const));
  for (const request of requests) {
    const id = stringFieldOf(request, REQUEST_ID_FIELD);
    const url = stringFieldOf(request, URL_FIELD);
    if (!isPlainObject(request) || id === null || url === null || request['isNavigationRequest'] !== true || request['isMainFrame'] !== true || !responded.has(id)) {
      continue;
    }
    redactions.loadedDocuments.add(url);
    const chain = request[REDIRECT_CHAIN_FIELD];
    for (const chainId of Array.isArray(chain) ? chain : []) {
      const chained = typeof chainId === 'string' ? urlsById.get(chainId) : undefined;
      if (typeof chained === 'string') {
        redactions.loadedDocuments.add(chained);
      }
    }
  }
};

/** 項目の名前の欄（`fields`）の文字列を伏せる（画像の記録）。 */
const redactNamedFields = (item: unknown, fields: readonly string[], redactions: RecordedUrlRedactions): unknown => {
  const walked = redactStructurally(item, redactions);
  if (!isPlainObject(walked)) {
    return walked;
  }
  const copy: Record<string, unknown> = { ...walked };
  for (const field of fields) {
    const value = copy[field];
    if (typeof value === 'string') {
      copy[field] = redactRecordedField(value, redactions);
    }
  }
  return copy;
};

/** (a) の段: 項目の名前で伏せる（値の木の写し）。 */
const redactStructurally = (value: unknown, redactions: RecordedUrlRedactions): unknown => {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redactStructurally(item, redactions));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  rememberLoadedDocuments(value, redactions);
  return Object.fromEntries(Object.entries(value).map(([name, item]) => {
    if (PAGE_IDENTITY_FIELDS.has(name) && typeof item === 'string') {
      redactions.pageIdentities.add(item);
      return [name, item];
    }
    if (RECORDED_REQUEST_URL_LISTS.has(name) && Array.isArray(item)) {
      const blocked = name.startsWith(BLOCKED_LIST_PREFIX);
      return [name, item.map((entry: unknown) => redactRequestUrlItem(entry, redactions, blocked))];
    }
    if (BLOCKED_EVENT_RECORD_NAMES.has(name) && isPlainObject(item) && Array.isArray(item[BLOCKED_AUDIT_EXCLUSION_EVENTS_NAME])) {
      const walked = redactStructurally(item, redactions) as Record<string, unknown>;
      const events = (item[BLOCKED_AUDIT_EXCLUSION_EVENTS_NAME] as unknown[]).map((entry) => redactRequestUrlItem(entry, redactions, true));
      return [name, { ...walked, [BLOCKED_AUDIT_EXCLUSION_EVENTS_NAME]: events }];
    }
    if (name === REPEATED_READS_NAME && Array.isArray(item)) {
      return [name, item.map((entry: unknown) => {
        const walked = redactStructurally(entry, redactions);
        if (!isPlainObject(walked)) {
          return walked;
        }
        const copy: Record<string, unknown> = { ...walked };
        for (const field of REPEATED_READ_SAMPLE_FIELDS.filter((sample) => isPlainObject(walked[sample]))) {
          copy[field] = redactNamedFields(walked[field], [URL_FIELD], redactions);
        }
        return copy;
      })];
    }
    if (LCP_VALUE_NAMES.has(name) && isPlainObject(item) && isPlainObject(item[ATTRIBUTION_FIELD])) {
      const walked = redactStructurally(item, redactions) as Record<string, unknown>;
      return [name, { ...walked, [ATTRIBUTION_FIELD]: redactNamedFields(walked[ATTRIBUTION_FIELD], [URL_FIELD], redactions) }];
    }
    if (name === IMAGE_URL_LIST_NAME && Array.isArray(item)) {
      return [name, item.map((entry: unknown) => redactNamedFields(entry, IMAGE_URL_FIELDS, redactions))];
    }
    if (name === CONSOLE_MESSAGES_NAME && Array.isArray(item)) {
      return [name, item.map((entry: unknown) => {
        const walked = redactStructurally(entry, redactions);
        if (!isPlainObject(walked) || !isPlainObject(walked[CONSOLE_LOCATION_NAME])) {
          return walked;
        }
        return { ...walked, [CONSOLE_LOCATION_NAME]: redactNamedFields(walked[CONSOLE_LOCATION_NAME], [URL_FIELD], redactions) };
      })];
    }
    if (name === PAGE_ERRORS_NAME && Array.isArray(item)) {
      return [name, item.map((entry: unknown) => {
        const walked = redactStructurally(entry, redactions);
        const stack = isPlainObject(walked) ? walked[PAGE_ERROR_STACK_NAME] : undefined;
        return typeof stack === 'string' ? { ...(walked as Record<string, unknown>), [PAGE_ERROR_STACK_NAME]: redactAbsoluteUrlsInText(stack) } : walked;
      })];
    }
    if (name === HEADER_VALUES_NAME && isPlainObject(item)) {
      return [name, Object.fromEntries(Object.entries(item).map(([header, headerValue]) => [
        header,
        typeof headerValue === 'string' && URL_HEADER_NAMES.has(header.toLowerCase()) ? redactRecordedRequestUrl(headerValue) : redactStructurally(headerValue, redactions),
      ]))];
    }
    return [name, redactStructurally(item, redactions)];
  }));
};

/** URL の、authority の後の path と query（と fragment）の形（`/a?x=1`。query か fragment がなければ `null`）。 */
const pathAndQueryOf = (url: string): string | null => {
  const authorityStart = url.indexOf('://');
  const pathStart = authorityStart < 0 ? -1 : url.indexOf('/', authorityStart + '://'.length);
  const suffix = pathStart < 0 ? null : url.slice(pathStart);
  return suffix !== null && (suffix.includes('?') || suffix.includes('#')) ? suffix : null;
};

/** T44R2 の I-3: HTML の文字の参照の形（`&` → `&amp;`。アクセシビリティの HTML の断片などに入る形）。 */
const HTML_AMPERSAND = '&';
const HTML_AMPERSAND_REFERENCE = '&amp;';
const htmlEscapedFormOf = (text: string): string => text.split(HTML_AMPERSAND).join(HTML_AMPERSAND_REFERENCE);

/** URL の値と、その path と query の形と、それぞれの HTML の文字の参照の形を、集まりに加える。 */
const addIdentityForms = (excluded: Set<string>, urls: Iterable<string>): void => {
  for (const url of urls) {
    for (const form of [url, pathAndQueryOf(url)]) {
      if (form !== null) {
        excluded.add(form);
        excluded.add(htmlEscapedFormOf(form));
      }
    }
  }
};

/**
 * (b) で引く表。`tokens` は字句 → 伏せた字句。T44R4 の I-1: `identities` は、ページの identity の形の集まり（`pageIdentities` と `loadedDocuments` の
 * 値と、その path と query の形と、それぞれの HTML の文字の参照の形）。`identityCores` は、その形のうち末尾に外す字（`trailingStartOf`）を持つものの、
 * 外した芯の集まり（外して引く形が、identity の形を書き換えないため。T44R5 の m-1: 芯ごとの一覧は持たない）。Q01（総合監査 C-03）:
 * `everyTokenHasSlash` は、`tokens` の値（替える前の形）がすべて `/` を含むか（真なら、`/` を含まない文字列と字句は照らさずに返す）。
 */
interface MatchTable {
  readonly tokens: ReadonlyMap<string, string>;
  readonly identities: ReadonlySet<string>;
  readonly identityCores: ReadonlySet<string>;
  readonly everyTokenHasSlash: boolean;
}

/**
 * Q01（総合監査 C-03）: 表の値の印。替えるのは、字句・字句の中の ASCII の連なり・その前後の字を外した芯・CSS の `url(…)` の中身（どれも字句の部分の
 * 文字列）が表の値にまるごと等しいときだけなので、表の値がすべてこの字を含むなら、この字を含まない文字列は替わらない。
 */
const PATH_SEPARATOR = '/';

/** identity の形のうち、末尾に外す字を持つものの、外した芯の集まり（時間は identity の形の全体の長さに比例する）。 */
const identityCoresOf = (identities: ReadonlySet<string>): ReadonlySet<string> => {
  const cores = new Set<string>();
  for (const form of identities) {
    const start = trailingStartOf(form);
    if (start < form.length) {
      cores.add(form.slice(0, start));
    }
  }
  return cores;
};

/**
 * (b) で引く表（`MatchTable`）。T44R2 の I-1・I-2・I-3: 記録した要求の URL と、その path と query の形と、それぞれの HTML の文字の参照の形を入れる。
 * T44R3 の I-1: ページの identity（`pageIdentities` と `loadedDocuments`）の形は入れない（ページの identity を変えない）。止めた記録の値は、
 * `pageIdentities` の形だけを除く（読み込んだ文書の要求に等しくても照らす）。
 */
const matchTableOf = (redactions: RecordedUrlRedactions): MatchTable => {
  const pageExcluded = new Set<string>();
  addIdentityForms(pageExcluded, redactions.pageIdentities);
  const identityExcluded = new Set(pageExcluded);
  addIdentityForms(identityExcluded, redactions.loadedDocuments);
  const tokens = new Map<string, string>();
  const add = (before: string, redacted: string, excluded: ReadonlySet<string>): void => {
    for (const [form, replacement] of [[before, redacted], [htmlEscapedFormOf(before), htmlEscapedFormOf(redacted)]] as const) {
      if (form !== replacement && form.length >= MIN_MATCHED_URL_FORM_LENGTH && !excluded.has(form)) {
        tokens.set(form, replacement);
      }
    }
  };
  for (const [before, redacted] of redactions.pairs) {
    const excluded = redactions.blocked.has(before) ? pageExcluded : identityExcluded;
    add(before, redacted, excluded);
    const suffix = pathAndQueryOf(before);
    if (suffix !== null) {
      add(suffix, redactRecordedRequestUrl(suffix), excluded);
    }
  }
  return {
    tokens,
    identities: identityExcluded,
    identityCores: identityCoresOf(identityExcluded),
    everyTokenHasSlash: [...tokens.keys()].every((form) => form.includes(PATH_SEPARATOR)),
  };
};

/** Q01（総合監査 C-03）: 文字列（か字句）が、表のどの値も部分に持ちえないか（表の値がすべて `/` を含み、文字列が `/` を含まない）。 */
const cannotMatch = (text: string, table: MatchTable): boolean => table.everyTokenHasSlash && !text.includes(PATH_SEPARATOR);

/**
 * 字句の中の、ASCII の印字できる文字の連なり（空白を除く）。記録した要求の URL は、ブラウザが直列化した ASCII の形（非 ASCII は百分率の符号化）なので、
 * 非 ASCII の文字（Finding の文の「）。」など）は、その URL の続きにならない。
 */
const ASCII_RUN = /[\x21-\x7e]+/gu;
/** T44R3 の M-1: 連なりの先頭から外す字（CSS の `url(` か `(`。どちらか 1 つ）。 */
const LEADING_BRACKET = /^(?:url\(|\()/u;
/** T44R3 の M-1: 連なりの末尾から外す字（閉じ括弧・`,`・`.`）。その前の、stack の行と列（`:\d+(:\d+)?`）も外す。 */
const TRAILING_PUNCTUATION: ReadonlySet<string> = new Set([')', ']', '}', ',', '.']);
const POSITION_SEPARATOR = ':';
const MAX_POSITION_PARTS = 2;
/** T44R3 の M-1: 連なりの中の CSS の `url(…)`（中身に括弧を含まないもの。中身を引く）。 */
const CSS_URL_FUNCTION_MARK = 'url(';
const CSS_URL_FUNCTION = /url\(([^()]*)\)/gu;

const isAsciiDigit = (character: string | undefined): boolean => character !== undefined && character >= '0' && character <= '9';

/** 連なりの末尾の、外す部分の始まり（閉じ括弧・`,`・`.` の連なりと、その前の `:\d+` を 2 つまで。時間は外す部分の長さに比例する）。 */
const trailingStartOf = (run: string): number => {
  let end = run.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(run.charAt(end - 1))) {
    end -= 1;
  }
  for (let part = 0; part < MAX_POSITION_PARTS; part += 1) {
    let digits = end;
    while (digits > 0 && isAsciiDigit(run[digits - 1])) {
      digits -= 1;
    }
    if (digits === end || digits === 0 || run[digits - 1] !== POSITION_SEPARATOR) {
      break;
    }
    end = digits - 1;
  }
  return end;
};

/**
 * T44R5 の m-1: 外した末尾の、外す字の連なりの中で見る区切りの数の上限（引く回数を定数にし、時間を字句の長さに比例させる）。外す字（閉じ括弧・`,`・`.`）は
 * 1 字ずつが外す単位なので、連なりの始まりから 1 字ごとの位置を、この数まで区切りにする。
 */
const MAX_PUNCTUATION_BOUNDARIES = 3;

/**
 * T44R5 の m-1・m-2: 外した末尾（`(:\d+){0,2}` と、外す字の連なり）の区切りの位置（先頭、`:` の位置、外す字の連なりの始まりと、そこから 1 字ごとの
 * 位置（`MAX_PUNCTUATION_BOUNDARIES` まで）、末尾）。比べるのは、この区切りまでの前の部分だけ（行と列の数字は、字の単位では比べない）。
 */
const tailBoundariesOf = (tail: string): readonly number[] => {
  const boundaries: number[] = [];
  let position = 0;
  while (position < tail.length && tail[position] === POSITION_SEPARATOR) {
    boundaries.push(position);
    position += 1;
    while (position < tail.length && isAsciiDigit(tail[position])) {
      position += 1;
    }
  }
  boundaries.push(position);
  const lastPunctuationBoundary = Math.min(tail.length - 1, position + MAX_PUNCTUATION_BOUNDARIES);
  for (let index = position + 1; index <= lastPunctuationBoundary; index += 1) {
    boundaries.push(index);
  }
  boundaries.push(tail.length);
  return boundaries;
};

/**
 * T44R4 の I-1: 先頭を外した連なり（`rest`）が、ページの identity の形か、外す途中で identity の形になるか（例: ページの URL `…?id=1.` の文の
 * `(…?id=1.)`）。真なら、外して引く形で替えない。T44R5 の m-1・m-2: 芯が identity の形の芯なら、外した末尾を区切り（`tailBoundariesOf`）ごとに切り、
 * `identities.has(芯 + 切った末尾)` で引く（一覧をたどらない。引く回数は定数）。
 */
const isIdentityForm = (rest: string, core: string, tail: string, table: MatchTable): boolean =>
  table.identities.has(rest)
  || (table.identityCores.has(core) && tailBoundariesOf(tail).some((boundary) => table.identities.has(`${core}${tail.slice(0, boundary)}`)));

/**
 * ASCII の連なりを引く（T44R3 の M-1）。まるごと等しければ伏せた形（表は identity の形を持たない）。T44R4 の I-1: 連なりか、先頭を外した形が、ページの
 * identity の形（か、外す途中で identity の形になるもの）なら、替えずに返す。ほかは、先頭の `url(`・`(` と末尾の閉じ括弧・`,`・`.`・行と列を外した形が
 * 等しければ、外した字を残して替える。ほかは、連なりの中の CSS の `url(…)` の中身を引く。どれでもなければ連なりのまま（接頭辞の誤一致を増やさないよう、
 * 外すのはこれらの字だけ）。
 */
const replacedRunOf = (run: string, table: MatchTable): string => {
  const exact = table.tokens.get(run);
  if (exact !== undefined) {
    return exact;
  }
  const lead = LEADING_BRACKET.exec(run)?.[0] ?? '';
  const rest = run.slice(lead.length);
  const trailStart = trailingStartOf(rest);
  const core = rest.slice(0, trailStart);
  if (table.identities.has(run) || isIdentityForm(rest, core, rest.slice(trailStart), table)) {
    return run;
  }
  if (lead !== '' || trailStart < rest.length) {
    const replacement = table.tokens.get(core);
    if (replacement !== undefined) {
      return `${lead}${replacement}${rest.slice(trailStart)}`;
    }
  }
  if (!run.includes(CSS_URL_FUNCTION_MARK)) {
    return run;
  }
  return run.replace(CSS_URL_FUNCTION, (whole: string, inner: string) => {
    const replacement = table.tokens.get(inner);
    return replacement === undefined ? whole : `${CSS_URL_FUNCTION_MARK}${replacement})`;
  });
};

/** 字句がまるごと表の値に等しければ伏せた字句。ほかは、字句の中の ASCII の連なりごとに引く（`replacedRunOf`。等しくなければ字句のまま）。 */
const replacedTokenOf = (token: string, table: MatchTable): string =>
  (cannotMatch(token, table) ? token : table.tokens.get(token) ?? token.replace(ASCII_RUN, (run) => replacedRunOf(run, table)));

/**
 * (b) の段: 文字列を URL の候補の区切り（`URL_CANDIDATE`）で字句に分け、字句（か、字句の中の ASCII の連なり、その前後の字を外した形）がまるごと表
 * （`table.tokens`）の値に等しいときだけ、伏せた字句に替える（部分一致にしない。ASCII の文字が続く prefix は替えない。ページの identity の形は、外して
 * 引く形で替えない。表は Map で引くので、時間は値の木の全体の長さに比例する。置き換えは関数で行う。値の木の写し）。
 */
const replaceMatchedValues = (value: unknown, table: MatchTable): unknown => {
  if (typeof value === 'string') {
    return cannotMatch(value, table) ? value : value.replace(URL_CANDIDATE, (token) => replacedTokenOf(token, table));
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => replaceMatchedValues(item, table));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, replaceMatchedValues(item, table)]));
  }
  return value;
};

/**
 * `redactRecordedRequestUrlsInValue` の指定。
 * - `matchValues` が偽なら、(b) の値で照らす段を行わない（再開の保存の状態。巡回の URL の identity を変えない）。
 * - `keptUrls`（T44R3 の M-2）: 値の木の外のページの identity（巡回が知っている URL）。照らさない値に加える（再開の保存のページを書くとき、あとで監査する
 *   ページの URL を、続けて終えた Run と同じく伏せない）。
 */
export interface RecordedRequestUrlRedactionOptions {
  readonly matchValues?: boolean | undefined;
  readonly keptUrls?: readonly string[] | undefined;
}

/**
 * 値の木（JSON の値）の写しを作り、記録した要求の URL を伏せる（入力は変えない）。
 * - (a) 項目の名前で伏せる: 記録した要求の URL の一覧（`RECORDED_REQUEST_URL_LIST_NAMES` の名前の配列と、`blockedAuditExclusions`・`blockedClosingRequests`・
 *   `frameClassificationFailures` の `events`）の項目の `url`、くり返しをまとめた記録（`repeatedReads`）の `first.url`・`slowest.url`（DEF-298）、
 *   performance の LCP の帰属の `url`（`webVitals.LCP`・`lcpBeforeScroll` の `attribution.url`）、
 *   画像の記録の `src`・`resolvedUrl`、console の記録の `location.url`、ページの誤りの `stack` の中の URL、header の値の `location`・`content-location`・`refresh`。
 * - (b) 値で照らす（T44R の C-1）: (a) で伏せた値と、その path と query の形を、木の中のほかの文字列（Finding の本文、ほかの Evidence の欄など）でも、
 *   同じ規則で伏せた値に替える。T44R2 の I-1・I-2・I-3: 字句（URL の候補の区切りで分けたもの）がまるごと等しいときだけ替える（字句の中の、非 ASCII の
 *   字で区切った ASCII の連なりも照らす。HTML の文字の参照の形 `&amp;` も照らす）。T44R3 の M-1: 連なりの先頭の `(`・`url(` と、末尾の閉じ括弧・`,`・
 *   `.`・stack の行と列を外した形と、CSS の `url(…)` の中身も照らす。T44R3 の I-1・M-2: 照らさない値は、ページの identity（`pageUrl`・`finalUrl`、
 *   許して読み込んだ main frame の文書の要求とそのリダイレクトの連鎖、`keptUrls`）に限る。止めた記録の値は、`pageUrl`・`finalUrl`・`keptUrls` に
 *   等しいものだけを除く。T44R4 の I-1: identity の欄に `requestedUrl`・`startUrl` も加え、identity の形（か、外す途中で identity の形になるもの）は、
 *   外して引く形で替えない。形を変えた写し（解いた形・`+`・相対の別の形・値だけ・JSON の `\/`・数値の文字参照・大文字の形）は残る（`doc/spec/output.md`
 *   の限界）。
 * 判定は、この前（伏せる前の値）で終わっている（呼び出し側は書き手だけ）。
 */
export function redactRecordedRequestUrlsInValue<T>(value: T, options: RecordedRequestUrlRedactionOptions = {}): T {
  const redactions = recordedUrlRedactionsOf(options);
  const structural = redactStructurally(value, redactions);
  return (options.matchValues === false ? structural : replaceMatchedValuesByTable(structural, matchTableOf(redactions))) as T;
}

/** 伏せる前と後の値の組を覚える段の、空の入れ物（`keptUrls` を、ページの identity に入れておく）。 */
const recordedUrlRedactionsOf = (options: RecordedRequestUrlRedactionOptions): RecordedUrlRedactions => ({
  pairs: new Map(),
  blocked: new Set(),
  pageIdentities: new Set(options.keptUrls ?? []),
  loadedDocuments: new Set(),
});

/** (b) の段（表が空なら、名前で伏せた写しのまま）。 */
const replaceMatchedValuesByTable = (structural: unknown, table: MatchTable): unknown =>
  (table.tokens.size === 0 ? structural : replaceMatchedValues(structural, table));

/**
 * MEM-1（DEF-266）: 2 つの段に分けた伏せ字の表（`recordedRequestUrlRedactionTableOf` が作る。中身は呼び出し側に見せない）。`null` は、値で照らす段を
 * 行わない（`matchValues` が偽）。
 */
export interface RecordedRequestUrlRedactionTable {
  readonly match: MatchTable | null;
}

/**
 * MEM-1（DEF-266）の 1 回目: 値の木を部分（`parts`。たとえば、ページの一覧を空にした Run と、各ページ）に分けて順に見て、木の全体の照らす表を作る
 * （`redactRecordedRequestUrlsInValue` が木の全体から作る表と同じ中身）。名前で伏せた写しは、部分ごとに捨てる（同時に持つのは 1 つの部分と表だけ）。
 * 部分に分けるときは、木の中の位置が名前で伏せる段に効かない所（名前の一覧にない欄の配列の項目など）で分ける（呼び出し側の責務）。
 */
export function recordedRequestUrlRedactionTableOf(
  parts: Iterable<unknown>,
  options: RecordedRequestUrlRedactionOptions = {},
): RecordedRequestUrlRedactionTable {
  const builder = createRecordedRequestUrlRedactionTableBuilder(options);
  for (const part of parts) {
    builder.add(part);
  }
  return builder.table();
}

/** 材料の印（型だけ）。 */
declare const RECORDED_REQUEST_URL_REDACTION_MATERIAL: unique symbol;

/**
 * Q51b（DEF-427）: 1 つの部分（たとえば 1 ページ）から集めた、表の材料（名前で伏せる段が覚えた値。中身は呼び出し側に見せない）。部分の外の値を見ずに決まるので、
 * 部分を確定したとき（ページの確定）に作っておき、表を作るときに部分の順に足せる（`addMaterial`）。
 */
export interface RecordedRequestUrlRedactionMaterial {
  readonly [RECORDED_REQUEST_URL_REDACTION_MATERIAL]: true;
}

/** 材料ごとの、覚えた値（この表に入っている値だけが材料）。 */
const MATERIAL_REDACTIONS = new WeakMap<object, RecordedUrlRedactions>();

/** Q51b: 部分の表の材料（`redactStructurally` が部分から覚える値。名前で伏せた写しは捨てる）。入力は変えない。 */
export function recordedRequestUrlRedactionMaterialOf(part: unknown): RecordedRequestUrlRedactionMaterial {
  const redactions = recordedUrlRedactionsOf({});
  redactStructurally(part, redactions);
  const material = Object.freeze({}) as RecordedRequestUrlRedactionMaterial;
  MATERIAL_REDACTIONS.set(material, redactions);
  return material;
}

/** Q51b: 値が、`recordedRequestUrlRedactionMaterialOf` の作った材料か。 */
export const isRecordedRequestUrlRedactionMaterial = (value: unknown): value is RecordedRequestUrlRedactionMaterial =>
  typeof value === 'object' && value !== null && MATERIAL_REDACTIONS.has(value);

/**
 * 材料を、覚えた値の入れ物に足す（覚えた順を保つ。部分を順に足すと、木の全体を 1 つの入れ物で歩いたときと同じ中身になる。伏せた後の値は、伏せる前の値だけで
 * 決まる）。
 */
const addRedactions = (into: RecordedUrlRedactions, material: RecordedRequestUrlRedactionMaterial): void => {
  const redactions = MATERIAL_REDACTIONS.get(material);
  if (redactions === undefined) {
    throw new TypeError('the redaction material must come from recordedRequestUrlRedactionMaterialOf');
  }
  for (const [before, redacted] of redactions.pairs) {
    into.pairs.set(before, redacted);
  }
  for (const [target, source] of [
    [into.blocked, redactions.blocked],
    [into.pageIdentities, redactions.pageIdentities],
    [into.loadedDocuments, redactions.loadedDocuments],
  ] as const) {
    for (const value of source) {
      target.add(value);
    }
  }
};

/**
 * MEM-3d（DEF-266）: `recordedRequestUrlRedactionTableOf` と同じ表を、部分を 1 つずつ足して作るもの（部分を非同期に 1 つずつ取り出す呼び出し側のため）。
 * 足した部分の写しは持たない。`table` は、足し終えた後に 1 回だけ呼ぶ。Q51b: 部分の代わりに、先に作った部分の材料（`addMaterial`）を足してもよい
 * （`add(part)` は `addMaterial(recordedRequestUrlRedactionMaterialOf(part))` と同じ）。
 */
export function createRecordedRequestUrlRedactionTableBuilder(options: RecordedRequestUrlRedactionOptions = {}): {
  readonly add: (part: unknown) => void;
  readonly addMaterial: (material: RecordedRequestUrlRedactionMaterial) => void;
  readonly table: () => RecordedRequestUrlRedactionTable;
} {
  if (options.matchValues === false) {
    return { add: () => undefined, addMaterial: () => undefined, table: () => Object.freeze({ match: null }) };
  }
  const redactions = recordedUrlRedactionsOf(options);
  const addMaterial = (material: RecordedRequestUrlRedactionMaterial): void => {
    addRedactions(redactions, material);
  };
  return {
    add: (part) => {
      addMaterial(recordedRequestUrlRedactionMaterialOf(part));
    },
    addMaterial,
    table: () => Object.freeze({ match: matchTableOf(redactions) }),
  };
}

/**
 * MEM-1（DEF-266）の 2 回目: 部分（`value`）の写しを作り、1 回目の表（`table`）で、記録した要求の URL を伏せる。部分ごとの結果を元の位置に戻すと、木の全体を
 * `redactRecordedRequestUrlsInValue` で伏せた結果と同じ（名前で伏せる段は部分の中だけで決まり、値で照らす段は表だけで決まる）。入力は変えない。
 */
export function redactRecordedRequestUrlsByTable<T>(value: T, table: RecordedRequestUrlRedactionTable): T {
  const structural = redactStructurally(value, recordedUrlRedactionsOf({}));
  return (table.match === null ? structural : replaceMatchedValuesByTable(structural, table.match)) as T;
}

/** JSON の値として扱うオブジェクト（prototype が `Object.prototype` か `null`）か。 */
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * 値の木（JSON の値: 文字列、配列、プレーンなオブジェクト）の写しを作り、すべての文字列に `redactUrlSecretsInText` を通す。オブジェクトの名前
 * （キー）と、文字列でない値（数、真偽、`null`、`undefined`）、プレーンでないオブジェクト（`Uint8Array` など）は、そのまま残す。入力は変えない。
 */
export function redactUrlSecretsInValue<T>(value: T, options: UrlSecretRedactionOptions = {}): T {
  const serviceOrigins = canonicalServiceOriginsOf(options);
  return redactStringsInValue(value, (text) => redactUrlSecretsInTextBy(text, serviceOrigins)) as T;
}

/**
 * Q15（総合監査 C-02）: 同じ文字列の多い値の木をくり返し伏せる呼び出し側（再開の保存の状態。巡回の URL は保存のたびに同じ）のための
 * `redactUrlSecretsInValue`。結果は同じ。文字列ごとの結果を覚えて、次の呼び出しで使い回す。覚えは、直前の呼び出しで見た文字列だけにする（呼ぶたびに
 * 入れ替える）ので、大きさは 1 回の値の木の文字列の数を超えない。
 */
export function createRepeatedUrlSecretRedaction(options: UrlSecretRedactionOptions = {}): <T>(value: T) => T {
  const serviceOrigins = canonicalServiceOriginsOf(options);
  let previous: ReadonlyMap<string, string> = new Map();
  return <T>(value: T): T => {
    const current = new Map<string, string>();
    const redacted = redactStringsInValue(value, (text) => {
      const known = current.get(text) ?? previous.get(text) ?? redactUrlSecretsInTextBy(text, serviceOrigins);
      current.set(text, known);
      return known;
    });
    previous = current;
    return redacted as T;
  };
}

/** 値の木の写しを作り、すべての文字列を `redactText` で替える（Q01（総合監査 C-01）: Origin の正規化は、木をなめる前に呼び出し側で 1 回だけ行う）。 */
const redactStringsInValue = (value: unknown, redactText: (text: string) => string): unknown => {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redactStringsInValue(item, redactText));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactStringsInValue(item, redactText)]));
  }
  return value;
};
