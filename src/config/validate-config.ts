import { AUDIT_SEND_POLICIES, isAuditSendPolicyName } from '../core/audit-send-policy.js';
import { crawlSamplingProblemsOf, type CrawlSamplingProblemCode } from '../core/crawl-sampling.js';
import { MAX_TIMER_DELAY_MS } from '../core/deadline.js';
import { isNonNegativeSafeInteger, isPositiveSafeInteger, isRecord, isStringArray } from '../core/guards.js';
import {
  LOOPBACK_HOSTNAMES,
  canonicalizeAllowedOrigins,
  hasUrlCredentials,
  isHttpProtocol,
  isLoopbackUrl,
  normalizeUrl,
} from '../core/normalize-url.js';
import type { AuditConfig, ConfigValidationResult, Viewport } from './types.js';

type UnknownRecord = Record<string, unknown>;

const unknownKeys = (value: UnknownRecord, keys: readonly string[]): readonly string[] => Object.keys(value).filter((key) => !keys.includes(key));

const hasExactKeys = (value: UnknownRecord, keys: readonly string[]): boolean => unknownKeys(value, keys).length === 0 && keys.every((key) => Object.hasOwn(value, key));

/** `value` から `keys` の項目を除いた写し（任意の項目を、決まった項目の確かめから外すため）。 */
const withoutKeys = (value: UnknownRecord, keys: readonly string[]): UnknownRecord =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

const validateHttpUrl = (value: string): URL | undefined => {
  try {
    const url = new URL(value);
    return isHttpProtocol(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
};

/**
 * 正の整数だけを受け付ける crawl の設定値。件数・深さと、時間（ms）。
 * 時間は、Page Auditor が期限の計算に使い、`auditInteraction` などが正の整数を要求するので、正の整数に限る
 * （Task 14〜17 の設計書 4.5.7）。`schemas/run.schema.json` の `effectiveConfig.crawl` も、正の整数の規則は同じにする（LZ-3a: ページの上限の上限はない）。
 * 0 を許す `minNavigationIntervalMs` は、この一覧に入れず、`validateNavigationInterval` で確かめる。
 * L14（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6.1）: どれも利用者が指定したときだけ持つ（ないときは上限・期限なし）。
 * N13: タイマーの期限になる項目（`timerDelayCrawlKeys`）だけは、Node.js の setTimeout の上限（`MAX_TIMER_DELAY_MS`）以下に限る。
 * この上限は、ここ（検証）にだけあり、`schemas/run.schema.json` にはない（検証を通った設定だけが run に書かれる）。
 */
const optionalCrawlIntegerKeys = [
  'maxPages',
  'maxRuntimeMs',
  'maxDepth',
  'navigationTimeoutMs',
  'overallPageTimeoutMs',
  'resourceSettlingTimeoutMs',
  'interactionTimeoutMs',
  'maxInteractionsPerPage',
] as const;

/**
 * N13: そのままタイマーの期限（Playwright の `timeout` など）になる crawl の時間の項目。上限を超えると、すぐ時間切れになる。
 * `maxRuntimeMs` などはタイマーへ直接渡らない（`Math.min` で丸めるか、`awaitBeforeDeadline` が分けて待つ）ので、ここに入れない。
 */
const timerDelayCrawlKeys: readonly string[] = ['navigationTimeoutMs', 'interactionTimeoutMs'];

/** 似た画面の読み方（`crawl.sampling`）の誤りのコードごとの、設定のファイルの誤りの文（行の番号は後ろに付ける）。 */
const SAMPLING_PROBLEM_ERRORS: Readonly<Record<CrawlSamplingProblemCode, string>> = Object.freeze({
  SAMPLING_SHAPE: 'crawl.sampling must be an object with only mode and paths (a string array), or only mode when crawl.sampling.mode is TEMPLATE',
  SAMPLING_MODE_UNSUPPORTED: 'crawl.sampling.mode must be ALL, PATHS or TEMPLATE',
  SAMPLING_PATHS_EMPTY: 'crawl.sampling.paths must have one path or more when crawl.sampling.mode is PATHS',
  SAMPLING_PATH_FORM: 'must be a normalized path that starts and ends with "/" (no URL, query, or fragment)',
  SAMPLING_PATH_WHOLE_SITE: 'must not be "/" (the whole site)',
  SAMPLING_PATH_OVERLAP: 'must not be the same place as, or inside or around, an earlier path',
});

const timerDelayLimitError = (key: string): string =>
  `crawl.${key} must be at most ${MAX_TIMER_DELAY_MS} ms (the longest delay a Node.js timer accepts)`;

/**
 * 許可 Origin にループバックでないものがある場合の、`crawl.minNavigationIntervalMs` の下限（ms）。
 * 設定の誤りで、監査対象のサイトに短時間に大量の読み込みをしないようにする（サイトへの負荷の制御の設計書 3.2、4.2）。
 */
const MIN_NAVIGATION_INTERVAL_MS = 1_000;

/**
 * IANA の time zone の名前の書き方（例: `Asia/Tokyo`、`UTC`、`GMT`、`Etc/GMT+9`、`America/Port-au-Prince`）。
 * `/` で区切った各部分は、大文字の英字か数字で始まり、英数字・`_`・`-`・`+` を含んでよい。
 * `asia/tokyo` のような小文字で始まる名前と、`+09:00`・`-0530` のようなオフセットの形は、この書き方に当たらない。
 */
const IANA_TIME_ZONE_NAME_PATTERN = /^[A-Z0-9][A-Za-z0-9_+-]*(?:\/[A-Z0-9][A-Za-z0-9_+-]*)*$/u;

/** `Intl.Locale` が「言語なし」（`und`）を表す言語の部分。 */
const UNDETERMINED_LANGUAGE = 'und';

/**
 * Chromium（Playwright の `timezoneId`）が受け付ける time zone か（R''2 の I-1）。
 * Node の `Intl.DateTimeFormat` は、オフセットの形（`+09:00`）や小文字で始まる名前（`asia/tokyo`）も受け付けるが、
 * Chromium は拒否する。そのため、IANA の名前の書き方であり、かつ `Intl.DateTimeFormat` が受け付けるものを受け付ける。
 * `Intl` が解決した名前との一致は求めない。`Asia/Kolkata`（→ `Asia/Calcutta`）、`Etc/UTC`・`GMT`（→ `UTC`）、
 * `US/Pacific`（→ `America/Los_Angeles`）のように、ICU が別の表記に解決する正式な名前も Chromium は受け付けるため（F13b）。
 * ただし、解決した名前と大文字・小文字だけが違う名前（`ASIA/TOKYO`、`Asia/TOKYO`）は書き方の誤りであり、
 * Chromium も `Invalid timezone ID` で拒否するので、拒否する（F13c）。
 */
const isAcceptedTimeZone = (timeZone: string): boolean => {
  if (!IANA_TIME_ZONE_NAME_PATTERN.test(timeZone)) {
    return false;
  }
  let resolvedTimeZone: string;
  try {
    resolvedTimeZone = new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
  const differsOnlyInLetterCase = resolvedTimeZone !== timeZone && resolvedTimeZone.toLowerCase() === timeZone.toLowerCase();
  return !differsOnlyInLetterCase;
};

/**
 * Chromium（Playwright の `locale`）が受け付ける locale か（R''2 の I-1）。
 * 正規の形（`Intl.getCanonicalLocales` の結果と一致する）で、言語の部分があり、それが `und` ではないものだけを受け付ける。
 * Chromium は `und`・`und-JP` を拒否する。
 */
const isAcceptedLocale = (locale: string): boolean => {
  try {
    if (Intl.getCanonicalLocales(locale)[0] !== locale) {
      return false;
    }
    const language: string | undefined = new Intl.Locale(locale).language;
    return language !== undefined && language.length > 0 && language !== UNDETERMINED_LANGUAGE;
  } catch {
    return false;
  }
};

/**
 * `allowedQueryParameters` は、クロールで開始URLを正規化するときと同じ値を使う。
 * 設定の値が文字列の配列でない場合（別のエラーとして報告する）は、引数をすべて除いて判定する。
 */
const validateSite = (site: UnknownRecord, allowedQueryParameters: ReadonlySet<string>, errors: string[]): void => {
  const rawStartUrl = typeof site.startUrl === 'string' ? site.startUrl : undefined;
  const startUrl = rawStartUrl === undefined ? undefined : validateHttpUrl(rawStartUrl);
  if (rawStartUrl === undefined || startUrl === undefined) {
    errors.push('site.startUrl must be an HTTP(S) URL');
  } else if (hasUrlCredentials(startUrl)) {
    errors.push('site.startUrl must not contain credentials');
  } else {
    // 実行時と同じ正規化で受け入れられない開始URL は、設定のエラーにする（R'2 の m5。L14: 長さでは拒まない）。
    const normalized = normalizeUrl(rawStartUrl, rawStartUrl, allowedQueryParameters);
    if (!normalized.ok) {
      errors.push(`site.startUrl is rejected by URL normalization: ${normalized.reason}`);
    }
  }

  if (!isStringArray(site.allowedOrigins) || site.allowedOrigins.length === 0) {
    errors.push('site.allowedOrigins must be a non-empty string array');
    return;
  }
  const origins = site.allowedOrigins.map(validateHttpUrl);
  if (origins.some((origin) => origin === undefined)) {
    errors.push('site.allowedOrigins must contain only HTTP(S) URLs');
    return;
  }
  if (origins.some((origin) => origin !== undefined && hasUrlCredentials(origin))) {
    errors.push('site.allowedOrigins must not contain credentials');
    return;
  }
  if (startUrl !== undefined && !canonicalizeAllowedOrigins(site.allowedOrigins).has(startUrl.origin)) {
    errors.push('site.startUrl origin must be included in site.allowedOrigins');
  }
};

// SPEC-1: ページの期限（`crawl.overallPageTimeoutMs`）と Interaction の候補1つの予算を比べる検査は撤廃した（L1 でページの期限を撤廃したため）。
// 前の設定のファイルを読めるよう、項目は正の整数の検査（`optionalCrawlIntegerKeys`）にだけ残す。

/**
 * ページの読み込みの最小の間隔（`crawl.minNavigationIntervalMs`）の下限（ms）。許可 Origin（`site.allowedOrigins`）に、読めた Origin で
 * ループバックでないものが1つでもあれば `MIN_NAVIGATION_INTERVAL_MS`、なければ 0（サイトへの負荷の制御の設計書 3.2、4.2）。
 * 許可 Origin そのものの誤り（文字列の配列でない、HTTP(S) の URL でない）は、`validateSite` が報告するので、ここでは、読めた Origin だけで判定する。
 * T44d（Task 44 の設計書 P2-1）: 画面から間隔を変える部品も、この下限を使う（下限の決まりを写さない）。
 */
export const navigationIntervalFloorMsOf = (site: unknown): number => {
  if (!isRecord(site) || !isStringArray(site.allowedOrigins)) {
    return 0;
  }
  const allowedUrls = site.allowedOrigins.map(validateHttpUrl);
  return allowedUrls.some((url) => url !== undefined && !isLoopbackUrl(url)) ? MIN_NAVIGATION_INTERVAL_MS : 0;
};

/**
 * ページの読み込みの最小の間隔（`crawl.minNavigationIntervalMs`）を確かめる（サイトへの負荷の制御の設計書 3.2、4.2）。
 * 0 以上の整数でなければならない。下限（`navigationIntervalFloorMsOf`）より短くてはならない。
 * N13: setTimeout の上限（`MAX_TIMER_DELAY_MS`）を超えてはならない（超えると待ちが 1ms に縮み、間隔が守られない）。
 */
const validateNavigationInterval = (crawl: UnknownRecord, site: unknown, errors: string[]): void => {
  const { minNavigationIntervalMs } = crawl;
  if (!isNonNegativeSafeInteger(minNavigationIntervalMs)) {
    errors.push('crawl.minNavigationIntervalMs must be a non-negative integer');
    return;
  }
  if (minNavigationIntervalMs > MAX_TIMER_DELAY_MS) {
    errors.push(timerDelayLimitError('minNavigationIntervalMs'));
    return;
  }
  if (minNavigationIntervalMs < navigationIntervalFloorMsOf(site)) {
    errors.push(
      `crawl.minNavigationIntervalMs must be at least ${MIN_NAVIGATION_INTERVAL_MS} ms when site.allowedOrigins `
        + `includes an origin that is not a loopback address (${[...LOOPBACK_HOSTNAMES].join(', ')})`,
    );
  }
};

const validateViewport = (value: unknown, name: string, errors: string[]): value is Viewport => {
  if (!isRecord(value) || !hasExactKeys(value, ['width', 'height'])) {
    errors.push(`${name} must be an object with width and height`);
    return false;
  }
  if (!isPositiveSafeInteger(value.width) || !isPositiveSafeInteger(value.height)) {
    errors.push(`${name} width and height must be positive integers`);
    return false;
  }
  return true;
};

export const validateConfig = (input: unknown): ConfigValidationResult => {
  const errors: string[] = [];
  const sectionKeys = ['target', 'site', 'crawl', 'browser', 'viewports', 'audit', 'output'];
  if (!isRecord(input)) {
    return { ok: false, errors: ['configuration must be an object with only supported sections'] };
  }
  const unsupportedSectionKeys = unknownKeys(input, sectionKeys);
  if (unsupportedSectionKeys.length > 0) {
    return { ok: false, errors: unsupportedSectionKeys.map((key) => `unknown configuration key: ${key}`) };
  }
  const missingSectionKeys = sectionKeys.filter((key) => !Object.hasOwn(input, key));
  if (missingSectionKeys.length > 0) {
    return { ok: false, errors: missingSectionKeys.map((key) => `missing configuration section: ${key}`) };
  }

  const { target, site, crawl, browser, viewports, audit, output } = input;
  if (!isRecord(target) || !hasExactKeys(target, ['id'])) {
    errors.push('target must be an object with only id');
  } else if (typeof target.id !== 'string' || target.id.length === 0) {
    errors.push('target.id must be a non-empty string');
  }

  if (!isRecord(site) || !hasExactKeys(site, ['startUrl', 'allowedOrigins'])) {
    errors.push('site must be an object with startUrl and allowedOrigins');
  } else {
    const allowedQueryParameters = isRecord(crawl) && isStringArray(crawl.allowedQueryParameters)
      ? new Set(crawl.allowedQueryParameters)
      : new Set<string>();
    validateSite(site, allowedQueryParameters, errors);
  }

  const crawlKeys = ['minNavigationIntervalMs', 'allowedQueryParameters'];
  if (!isRecord(crawl) || !hasExactKeys(withoutKeys(crawl, [...optionalCrawlIntegerKeys, 'sampling']), crawlKeys)) {
    errors.push('crawl must be an object with only supported settings');
  } else {
    for (const key of optionalCrawlIntegerKeys) {
      if (!Object.hasOwn(crawl, key)) {
        continue;
      }
      const value = crawl[key];
      if (!isPositiveSafeInteger(value)) {
        errors.push(`crawl.${key} must be a positive integer`);
      } else if (timerDelayCrawlKeys.includes(key) && value > MAX_TIMER_DELAY_MS) {
        errors.push(timerDelayLimitError(key));
      }
    }
    // LZ-3a: ページの上限の上限（前は `MAX_CRAWL_MAX_PAGES` 100,000）は撤廃した。利用者が指定した正の整数をそのまま受ける。
    // SPEC-5: `crawl.interactionTimeoutMs` の下限（前は、安定と持続の窓の和の 1,000ms を超えること）は、窓をやめたので撤廃した（正の整数なら受ける）。
    // L10（設計書 `2026-11-09-beaksight-remove-limits-design.md` 4。INV-LIMITS の N3・N4）: 候補の数の上限（前は 100）と比べる確かめは撤廃した（利用者の指定は、
    // 1 以上の整数なら受ける）。
    validateNavigationInterval(crawl, site, errors);
    if (!isStringArray(crawl.allowedQueryParameters)) {
      errors.push('crawl.allowedQueryParameters must be a string array');
    }
    // 似た画面の読み方（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 任意の項目。確かめは owner（`crawlSamplingProblemsOf`）の 1 か所。
    if (Object.hasOwn(crawl, 'sampling')) {
      for (const { code, index } of crawlSamplingProblemsOf(crawl.sampling)) {
        errors.push(index === null ? SAMPLING_PROBLEM_ERRORS[code] : `crawl.sampling.paths[${index}] ${SAMPLING_PROBLEM_ERRORS[code]}`);
      }
    }
  }

  if (!isRecord(browser) || !hasExactKeys(browser, ['headed', 'locale', 'timezone'])) {
    errors.push('browser must be an object with headed, locale, and timezone');
  } else if (typeof browser.headed !== 'boolean' || typeof browser.locale !== 'string' || typeof browser.timezone !== 'string') {
    errors.push('browser settings have invalid types');
  } else {
    // ブラウザの Context に渡す前に、Chromium が受け付ける値かを確かめる（R'2 の m5、R''2 の I-1）。
    if (!isAcceptedLocale(browser.locale)) {
      errors.push('browser.locale must be a canonical BCP 47 locale with a language (not "und")');
    }
    if (!isAcceptedTimeZone(browser.timezone)) {
      errors.push(
        'browser.timezone must be an IANA time zone name whose parts start with an uppercase letter or digit (not an offset), spelled with its canonical letter case',
      );
    }
  }

  if (!isRecord(viewports) || !hasExactKeys(viewports, ['primaryDesktop', 'primaryMobile', 'stressWidths'])) {
    errors.push('viewports must be an object with only supported settings');
  } else {
    validateViewport(viewports.primaryDesktop, 'viewports.primaryDesktop', errors);
    validateViewport(viewports.primaryMobile, 'viewports.primaryMobile', errors);
    if (!Array.isArray(viewports.stressWidths) || !viewports.stressWidths.every(isPositiveSafeInteger)) {
      errors.push('viewports.stressWidths must be an array of positive integers');
    }
  }

  // AS-b: `sendPolicy`（監査の段の送信の扱い）は任意の項目（項目のない値は `READ_ONLY` と読む。設定を読んだ値は既定を合わせて必ず持つ）。値は一覧の値だけ。
  const auditFlagKeys = ['performance', 'accessibility', 'interactions', 'screenshots'];
  if (!isRecord(audit) || unknownKeys(audit, [...auditFlagKeys, 'sendPolicy']).length > 0 || !auditFlagKeys.every((key) => Object.hasOwn(audit, key))) {
    errors.push('audit must be an object with only supported settings');
  } else {
    if (auditFlagKeys.some((key) => typeof audit[key] !== 'boolean')) {
      errors.push('audit settings must be booleans');
    }
    if (Object.hasOwn(audit, 'sendPolicy') && !isAuditSendPolicyName(audit.sendPolicy)) {
      errors.push(`audit.sendPolicy must be one of ${AUDIT_SEND_POLICIES.join(', ')}`);
    }
  }

  if (!isRecord(output) || !hasExactKeys(output, ['directory']) || typeof output.directory !== 'string' || output.directory.length === 0) {
    errors.push('output.directory must be a non-empty string');
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as AuditConfig }
    : { ok: false, errors };
};
