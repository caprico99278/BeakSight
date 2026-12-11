import type {
  EvidenceId,
  EvidenceRecordFor,
  FindingCategory,
  Severity,
} from '../core/contracts.js';
import type {
  DuplicateIdEvidence,
  FormFieldEvidence,
  NetworkEvidence,
  NetworkRequestEvidence,
  NetworkResponseEvidence,
} from '../core/evidence-types.js';
import { isGuardBlockedPageError } from '../core/guard-page-exceptions.js';
import type { FindingFingerprintIdentityField } from '../core/ids.js';
import { compareCodeUnits, normalizeWhitespace } from '../core/text.js';
import { normalizeUrl } from '../core/normalize-url.js';
import { DUPLICATE_ELEMENT_ID_TEXT, listText } from '../presentation/messages.js';
import { findingClassKeyOf, linkTargetKeyOf, pagePlaceKeysOf } from './finding-grouping-keys.js';
import { classifiedHttpErrorsOf, errorDisplayOfRecords } from './http-error-classes.js';
import type { AuditRule, FindingDraft, PageRuleInput, RulePlainMessageOwner } from './rule.js';
import {
  CLIENT_ERROR_HTTP_STATUS_RANGE,
  SERVER_ERROR_HTTP_STATUS_RANGE,
  SUCCESS_HTTP_STATUS_RANGE,
  distinctSorted,
  evidenceOfType,
  isHttpStatusInRange,
  isMainFrameNavigation,
  type HttpStatusRange,
} from './rule-helpers.js';

// ---------------------------------------------------------------------------------------------------------------
// 判定に使う定数（設計書 Task 12・13 の 5.1）
// ---------------------------------------------------------------------------------------------------------------

// HTTP のステータスの範囲は、`rule-helpers.ts` の定数を使う（Cross-page rule と共有する）。`EMPTY_HTTP_RESPONSE` の対象は 2xx。
/** 本文が空とみなす、観測した本文のバイト数。 */
const EMPTY_BODY_BYTES = 0;
/** 読み込みに失敗したとみなす、`complete` な画像の `naturalWidth`。 */
const FAILED_IMAGE_NATURAL_WIDTH = 0;
/** Playwright の `Request.resourceType()` のうち、script・stylesheet・画像を表す値。 */
const SCRIPT_RESOURCE_TYPE = 'script';
const STYLESHEET_RESOURCE_TYPE = 'stylesheet';
const IMAGE_RESOURCE_TYPE = 'image';
/**
 * canonical の href の正規化に渡す、残す query のパラメータ（Rule の入力には設定がないため、空にする）。
 * query を残すかどうかは、正規化できるかどうかに影響しない（残さない方が URL は短くなる）。
 */
const CANONICAL_ALLOWED_QUERY_PARAMETERS: ReadonlySet<string> = Object.freeze(new Set<string>());

/** この版の判定。判定を変えたら、その Rule の版を上げる。 */
const INITIAL_RULE_VERSION = 1;

// ---------------------------------------------------------------------------------------------------------------
// Rule の組み立て
// ---------------------------------------------------------------------------------------------------------------

/** Rule が見つけた1件の事実（下書きのうち、Rule ごとに変わる部分）。 */
interface Detection {
  readonly message: string;
  readonly evidenceRefs: readonly EvidenceId[];
  readonly identityFields: readonly FindingFingerprintIdentityField[];
  /** RVP-5: fingerprint に入れない鍵（確信度を下げる区分の鍵など）。省略は、なし。 */
  readonly linkKeys?: readonly FindingFingerprintIdentityField[];
}

interface TechnicalRuleSpec extends RulePlainMessageOwner {
  readonly ruleId: string;
  readonly category: FindingCategory;
  readonly severity: Severity;
  readonly detect: (input: PageRuleInput) => readonly Detection[];
}

const defineRule = (spec: TechnicalRuleSpec): AuditRule => ({
  ruleId: spec.ruleId,
  version: INITIAL_RULE_VERSION,
  category: spec.category,
  severity: spec.severity,
  plainMessage: spec.plainMessage,
  evaluate: (input: PageRuleInput): readonly FindingDraft[] =>
    spec.detect(input).map((detection): FindingDraft => ({
      ruleId: spec.ruleId,
      ruleVersion: INITIAL_RULE_VERSION,
      category: spec.category,
      severity: spec.severity,
      message: detection.message,
      evidenceRefs: detection.evidenceRefs,
      identityFields: detection.identityFields,
      ...(detection.linkKeys === undefined ? {} : { linkKeys: detection.linkKeys }),
    })),
});

/** 同じ対象（キー）の事実を1件にまとめるための入れ物。Evidence の参照と、文言に使う値を集める。 */
class DetectionGroups<TFact> {
  readonly #groups = new Map<string, { evidenceRefs: Set<EvidenceId>; facts: TFact[] }>();

  add(key: string, evidenceRef: EvidenceId, fact: TFact): void {
    let group = this.#groups.get(key);
    if (group === undefined) {
      group = { evidenceRefs: new Set<EvidenceId>(), facts: [] };
      this.#groups.set(key, group);
    }
    group.evidenceRefs.add(evidenceRef);
    group.facts.push(fact);
  }

  /** キーのコード単位の順に、まとめた事実を Detection にする（入力の順序に依存させない）。 */
  toDetections(
    build: (key: string, facts: readonly TFact[]) => Omit<Detection, 'evidenceRefs'>,
  ): readonly Detection[] {
    return [...this.#groups.entries()]
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, group]) => ({ ...build(key, group.facts), evidenceRefs: [...group.evidenceRefs] }));
  }
}

const formatStatus = (response: NetworkResponseEvidence): string =>
  response.statusText.length > 0 ? `${response.status} ${response.statusText}` : String(response.status);

// ---------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------

/**
 * AUD-7: 区分が `EXPECTED_BRANCH`（正常の分岐）の応答（Finding にしない。数と事実は表示用モデルが同じ決め方で数える）。区分の決め方は
 * `http-error-classes.ts` の 1 か所。画面の誤りの表示は、同じ読み込み（ページ・ビューポート）の DOM の記録から読む。
 */
const expectedBranchResponsesOf = (input: PageRuleInput, network: NetworkEvidence): ReadonlySet<NetworkResponseEvidence> =>
  new Set(classifiedHttpErrorsOf(network, errorDisplayOfRecords(input.evidence))
    .filter(({ errorClass }) => errorClass === 'EXPECTED_BRANCH')
    .map(({ response }) => response));

/** メインフレームのナビゲーション応答のうち、ステータスが範囲にあるものを、URL ごとに1件にまとめる。 */
const detectMainFrameStatus = (
  input: PageRuleInput,
  range: HttpStatusRange,
): readonly Detection[] => {
  const groups = new DetectionGroups<string>();
  for (const record of evidenceOfType(input, 'network')) {
    const expected = expectedBranchResponsesOf(input, record.payload);
    for (const response of record.payload.responses) {
      if (isMainFrameNavigation(response) && isHttpStatusInRange(response.status, range) && !expected.has(response)) {
        groups.add(response.url, record.evidenceId, formatStatus(response));
      }
    }
  }
  return groups.toDetections((url, statuses) => ({
    message: `ページのナビゲーションの応答が HTTP ステータス ${listText(distinctSorted(statuses))} でした（URL: ${url}）。`,
    identityFields: [{ name: 'url', value: url }],
    // R12-U4: このページへのリンクの指摘（`BROKEN_INTERNAL_LINK`）と同じ行き先の鍵（行き先はページの URL。応答の URL はリダイレクトの先のことがある）。
    linkKeys: [linkTargetKeyOf(input.pageUrl)],
  }));
};

const HTTP_4XX = defineRule({
  ruleId: 'HTTP_4XX',
  category: 'HTTP',
  severity: 'ERROR',
  plainMessage: 'このページを開くと、ページが見つからないなどの知らせが出て、中身が表示されません。',
  detect: (input) => detectMainFrameStatus(input, CLIENT_ERROR_HTTP_STATUS_RANGE),
});

const HTTP_5XX = defineRule({
  ruleId: 'HTTP_5XX',
  category: 'HTTP',
  severity: 'ERROR',
  plainMessage: 'このページを開くと、サイトの側の不具合で、中身が表示されません。',
  detect: (input) => detectMainFrameStatus(input, SERVER_ERROR_HTTP_STATUS_RANGE),
});

/**
 * メインフレームのナビゲーションのリダイレクトの連鎖を、連鎖の最初のリクエストごとに、最も長く観測したものにまとめる。
 * 連鎖は、リダイレクトの前のリクエスト（`redirectChainRequestIds`）と、そのリクエスト自身の、URL の並び。
 * 上限で記録しなかったリクエストは、並びに含められない。
 */
const mainFrameRedirectChains = (network: NetworkEvidence): readonly (readonly NetworkRequestEvidence[])[] => {
  const requestsById = new Map(network.requests.map((request) => [request.requestId, request]));
  const longestByRoot = new Map<string, readonly NetworkRequestEvidence[]>();
  for (const request of network.requests) {
    if (!isMainFrameNavigation(request)) {
      continue;
    }
    const chainIds = [...request.redirectChainRequestIds, request.requestId];
    const chain = chainIds
      .map((requestId) => requestsById.get(requestId))
      .filter((entry): entry is NetworkRequestEvidence => entry !== undefined);
    const root = chainIds[0] ?? request.requestId;
    const known = longestByRoot.get(root);
    if (known === undefined || chain.length > known.length) {
      longestByRoot.set(root, chain);
    }
  }
  return [...longestByRoot.values()];
};

/** 連鎖の中で最初に再び現れた URL。切り詰めた URL は、別の URL と取り違えるおそれがあるので比べない。 */
const firstRepeatedUrl = (chain: readonly NetworkRequestEvidence[]): string | null => {
  const seen = new Set<string>();
  for (const request of chain) {
    if (request.truncated) {
      continue;
    }
    if (seen.has(request.url)) {
      return request.url;
    }
    seen.add(request.url);
  }
  return null;
};

const REDIRECT_LOOP = defineRule({
  ruleId: 'REDIRECT_LOOP',
  category: 'HTTP',
  severity: 'ERROR',
  plainMessage: 'このページを開くと、別のページへの移動がぐるぐる繰り返され、いつまでも表示されません。',
  detect: (input) => {
    const groups = new DetectionGroups<Readonly<{ firstUrl: string; length: number }>>();
    for (const record of evidenceOfType(input, 'network')) {
      for (const chain of mainFrameRedirectChains(record.payload)) {
        const repeatedUrl = firstRepeatedUrl(chain);
        const firstUrl = chain[0]?.url;
        if (repeatedUrl !== null && firstUrl !== undefined) {
          groups.add(repeatedUrl, record.evidenceId, { firstUrl, length: chain.length });
        }
      }
    }
    return groups.toDetections((repeatedUrl, facts) => ({
      message: `ページのナビゲーションのリダイレクトの連鎖に、同じ URL が再び現れました（URL: ${repeatedUrl}、`
        + `連鎖の最初の URL: ${listText(distinctSorted(facts.map((fact) => fact.firstUrl)))}、`
        + `観測した連鎖のリクエスト数: ${listText(distinctSorted(facts.map((fact) => String(fact.length))))}）。`,
      identityFields: [{ name: 'url', value: repeatedUrl }],
    }));
  },
});

const EMPTY_HTTP_RESPONSE = defineRule({
  ruleId: 'EMPTY_HTTP_RESPONSE',
  category: 'HTTP',
  severity: 'ERROR',
  plainMessage: 'このページを開いても、中身が空のまま届き、何も表示されません。',
  detect: (input) => {
    const groups = new DetectionGroups<string>();
    for (const record of evidenceOfType(input, 'network')) {
      for (const response of record.payload.responses) {
        if (
          isMainFrameNavigation(response)
          && isHttpStatusInRange(response.status, SUCCESS_HTTP_STATUS_RANGE)
          && response.transferSize.status === 'OBSERVED'
          && response.transferSize.bodyBytes === EMPTY_BODY_BYTES
        ) {
          groups.add(response.url, record.evidenceId, formatStatus(response));
        }
      }
    }
    return groups.toDetections((url, statuses) => ({
      message: `ページのナビゲーションの応答が HTTP ステータス ${listText(distinctSorted(statuses))} で、`
        + `本文の大きさが ${EMPTY_BODY_BYTES} バイトと観測されました（URL: ${url}）。`,
      identityFields: [{ name: 'url', value: url }],
    }));
  },
});

// ---------------------------------------------------------------------------------------------------------------
// LINK
// ---------------------------------------------------------------------------------------------------------------

/**
 * 受け入れなかったリンクを、内部とみなすか。ページの URL を基準に解析でき、Origin がページと異なるものは、外部とみなす。
 * 解析できないもの（Origin が分からないもの）は、外部と確かめられないので、内部とみなす。
 */
const isRejectedLinkInternal = (rawUrl: string, pageUrl: string): boolean => {
  try {
    return new URL(rawUrl, pageUrl).origin === new URL(pageUrl).origin;
  } catch {
    return true;
  }
};

const INVALID_INTERNAL_URL = defineRule({
  ruleId: 'INVALID_INTERNAL_URL',
  category: 'LINK',
  severity: 'WARN',
  plainMessage: '行き先の書き方が正しくないリンクがあります。押しても、目当てのページへ移れないことがあります。',
  detect: (input) => {
    const groups = new DetectionGroups<string>();
    for (const record of evidenceOfType(input, 'link')) {
      for (const link of record.payload.links) {
        const { admission } = link;
        if (admission.kind === 'REJECTED_INVALID' && isRejectedLinkInternal(admission.rawUrl, input.pageUrl)) {
          groups.add(admission.rawUrl, record.evidenceId, admission.reason);
        }
      }
    }
    return groups.toDetections((rawUrl, reasons) => ({
      message: `リンクの href を正規化できないため、内部リンクとして扱えません（href: ${rawUrl}、理由: ${listText(distinctSorted(reasons))}）。`,
      identityFields: [{ name: 'href', value: rawUrl }],
    }));
  },
});

// ---------------------------------------------------------------------------------------------------------------
// RESOURCE
// ---------------------------------------------------------------------------------------------------------------

/** メインフレームのナビゲーション以外の応答（サブリソースと iframe の文書）のうち、ステータスが範囲にあるもの。 */
const detectResourceStatus = (
  input: PageRuleInput,
  range: HttpStatusRange,
): readonly Detection[] => {
  const groups = new DetectionGroups<Readonly<{ status: string; resourceType: string | null }>>();
  for (const record of evidenceOfType(input, 'network')) {
    const resourceTypes = new Map(
      record.payload.requests.map((request) => [request.requestId, request.resourceType]),
    );
    const expected = expectedBranchResponsesOf(input, record.payload);
    for (const response of record.payload.responses) {
      if (!isMainFrameNavigation(response) && isHttpStatusInRange(response.status, range) && !expected.has(response)) {
        groups.add(response.url, record.evidenceId, {
          status: formatStatus(response),
          resourceType: resourceTypes.get(response.requestId) ?? null,
        });
      }
    }
  }
  return groups.toDetections((url, facts) => {
    const resourceTypes = facts.flatMap((fact) => (fact.resourceType === null ? [] : [fact.resourceType]));
    const typeText = resourceTypes.length === 0 ? '' : `、種類: ${listText(distinctSorted(resourceTypes))}`;
    return {
      message: `資源の応答が HTTP ステータス ${listText(distinctSorted(facts.map((fact) => fact.status)))} でした（URL: ${url}${typeText}）。`,
      identityFields: [{ name: 'url', value: url }],
    };
  });
};

const RESOURCE_4XX = defineRule({
  ruleId: 'RESOURCE_4XX',
  category: 'RESOURCE',
  severity: 'ERROR',
  plainMessage: 'ページの中で使う部品（画像や見た目の設定など）の一部が見つかりません。ページが正しく表示されないことがあります。',
  detect: (input) => detectResourceStatus(input, CLIENT_ERROR_HTTP_STATUS_RANGE),
});

const RESOURCE_5XX = defineRule({
  ruleId: 'RESOURCE_5XX',
  category: 'RESOURCE',
  severity: 'ERROR',
  plainMessage: 'ページの中で使う部品の一部が、サイトの側の不具合で届きません。ページが正しく表示されないことがあります。',
  detect: (input) => detectResourceStatus(input, SERVER_ERROR_HTTP_STATUS_RANGE),
});

/** 読み込みの失敗（requestfailed）のうち、指定した種類の資源のものを、URL ごとに1件にまとめる。 */
const detectLoadFailures = (input: PageRuleInput, resourceType: string, label: string): readonly Detection[] => {
  const groups = new DetectionGroups<string>();
  for (const record of evidenceOfType(input, 'network')) {
    for (const failure of record.payload.failures) {
      if (failure.resourceType === resourceType) {
        groups.add(failure.url, record.evidenceId, failure.errorText);
      }
    }
  }
  return groups.toDetections((url, errorTexts) => ({
    message: `${label} の読み込みに失敗しました（URL: ${url}、エラー: ${listText(distinctSorted(errorTexts))}）。`,
    identityFields: [{ name: 'url', value: url }],
  }));
};

const SCRIPT_LOAD_FAILED = defineRule({
  ruleId: 'SCRIPT_LOAD_FAILED',
  category: 'RESOURCE',
  severity: 'ERROR',
  plainMessage: 'ページの動きを作るプログラムを読み込めませんでした。ボタンなどが動かないことがあります。',
  detect: (input) => detectLoadFailures(input, SCRIPT_RESOURCE_TYPE, 'script'),
});

const STYLESHEET_LOAD_FAILED = defineRule({
  ruleId: 'STYLESHEET_LOAD_FAILED',
  category: 'RESOURCE',
  severity: 'ERROR',
  plainMessage: 'ページの見た目を整える設定を読み込めませんでした。文字や配置がくずれて見えることがあります。',
  detect: (input) => detectLoadFailures(input, STYLESHEET_RESOURCE_TYPE, 'stylesheet'),
});

const IMAGE_LOAD_FAILED = defineRule({
  ruleId: 'IMAGE_LOAD_FAILED',
  category: 'RESOURCE',
  severity: 'ERROR',
  plainMessage: '読み込めない画像があります。見る人には、その画像が表示されません。',
  detect: (input) => {
    const groups = new DetectionGroups<string>();
    for (const record of evidenceOfType(input, 'network')) {
      for (const failure of record.payload.failures) {
        if (failure.resourceType === IMAGE_RESOURCE_TYPE) {
          groups.add(failure.url, record.evidenceId, `読み込みの失敗: ${failure.errorText}`);
        }
      }
    }
    for (const record of evidenceOfType(input, 'dom')) {
      for (const image of record.payload.images) {
        if (image.resolvedUrl !== null && image.complete && image.naturalWidth === FAILED_IMAGE_NATURAL_WIDTH) {
          groups.add(
            image.resolvedUrl,
            record.evidenceId,
            `complete: true、naturalWidth: ${image.naturalWidth}、naturalHeight: ${image.naturalHeight}`,
          );
        }
      }
    }
    return groups.toDetections((url, facts) => ({
      message: `画像の読み込みに失敗しました（URL: ${url}、観測: ${listText(distinctSorted(facts))}）。`,
      identityFields: [{ name: 'url', value: url }],
    }));
  },
});

// ---------------------------------------------------------------------------------------------------------------
// JAVASCRIPT
// ---------------------------------------------------------------------------------------------------------------

/**
 * 捕捉されない例外（pageerror）を、同じ message・source・stack のものを1つにまとめる。
 * pageerror の Evidence は source を別に持たず、stack が source（URL と行・列）を含むので、name・message・stack で比べる。
 * T44R2 の I-4: Guard の守りが起こした例外（Service Worker の登録の拒否、WebRTC の構築子の例外。`isGuardBlockedPageError`）は、サイトの欠陥では
 * ないので、Finding にしない（Evidence には残る）。
 */
const PAGE_ERROR = defineRule({
  ruleId: 'PAGE_ERROR',
  category: 'JAVASCRIPT',
  severity: 'ERROR',
  plainMessage: 'ページのプログラムが、途中で止まりました。ボタンや表示の一部が動かないことがあります。',
  detect: (input) => {
    const groups = new DetectionGroups<Readonly<{ name: string; message: string; stack: string }>>();
    for (const record of evidenceOfType(input, 'console')) {
      for (const pageError of record.payload.pageErrors) {
        if (isGuardBlockedPageError(pageError)) {
          continue;
        }
        const fact = { name: pageError.name, message: pageError.message, stack: pageError.stack ?? '' };
        groups.add(JSON.stringify([fact.name, fact.message, fact.stack]), record.evidenceId, fact);
      }
    }
    return groups.toDetections((_key, facts) => {
      const [fact] = facts;
      const name = fact?.name ?? '';
      const message = fact?.message ?? '';
      const stack = fact?.stack ?? '';
      const title = name.length > 0 ? `${name}: ${message}` : message;
      return {
        message: `捕捉されない例外が発生しました（${title}、発生回数: ${facts.length}）。`,
        identityFields: [
          { name: 'errorName', value: name },
          { name: 'errorMessage', value: message },
          { name: 'stack', value: stack },
        ],
      };
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------------

const isBlank = (value: string): boolean => normalizeWhitespace(value).length === 0;

/** DOM の Evidence ごとに、条件に当たれば1件の事実を作る。 */
const detectPerDom = (
  input: PageRuleInput,
  judge: (dom: EvidenceRecordFor<'dom'>['payload']) => string | null,
): readonly Detection[] =>
  evidenceOfType(input, 'dom').flatMap((record): Detection[] => {
    const message = judge(record.payload);
    return message === null ? [] : [{ message, evidenceRefs: [record.evidenceId], identityFields: [] }];
  });

const MISSING_TITLE = defineRule({
  ruleId: 'MISSING_TITLE',
  category: 'DOM',
  severity: 'WARN',
  plainMessage: 'ページの題名がありません。ブラウザーのタブや検索の結果に、何のページかが出ません。',
  detect: (input) => detectPerDom(input, (dom) => (dom.title === null ? '<title> 要素がありません。' : null)),
});

const EMPTY_TITLE = defineRule({
  ruleId: 'EMPTY_TITLE',
  category: 'DOM',
  severity: 'WARN',
  plainMessage: 'ページの題名が空です。ブラウザーのタブや検索の結果に、何のページかが出ません。',
  detect: (input) => detectPerDom(input, (dom) => (
    dom.title !== null && isBlank(dom.title) ? '<title> 要素の内容が、空か空白だけです。' : null
  )),
});

const MISSING_HTML_LANG = defineRule({
  ruleId: 'MISSING_HTML_LANG',
  category: 'DOM',
  severity: 'WARN',
  plainMessage: 'ページの言語の指定がないため、読み上げのソフトが正しく読めないことがあります。',
  detect: (input) => detectPerDom(input, (dom) => {
    if (dom.lang === null) {
      return '<html> 要素に lang 属性がありません。';
    }
    return isBlank(dom.lang) ? '<html> 要素の lang 属性が、空か空白だけです。' : null;
  }),
});

/** 可視テキストが空で、しかも走査が上限に達していない場合だけ判定する（上限に達していれば、空とは言えない）。 */
const EMPTY_VISIBLE_CONTENT = defineRule({
  ruleId: 'EMPTY_VISIBLE_CONTENT',
  category: 'DOM',
  severity: 'ERROR',
  plainMessage: 'ページに、読める文字が何もありません。見る人には、何もないページに見えることがあります。',
  detect: (input) => detectPerDom(input, (dom) => (
    !dom.visibleText.nodeLimitReached && isBlank(dom.visibleText.text)
      ? 'ページの body に、可視のテキストがありません（テキストの走査は、ノード数の上限に達する前に終わっています）。'
      : null
  )),
});

const DUPLICATE_ELEMENT_ID = defineRule({
  ruleId: 'DUPLICATE_ELEMENT_ID',
  category: 'DOM',
  severity: 'WARN',
  plainMessage: 'ページの中で、部品につける名前が重なっています。読み上げのソフトやページの動きが、ちがう部品を指してしまうことがあります。',
  detect: (input) => {
    const groups = new DetectionGroups<DuplicateIdEvidence>();
    for (const record of evidenceOfType(input, 'dom')) {
      for (const duplicate of record.payload.duplicateIds) {
        groups.add(duplicate.id, record.evidenceId, duplicate);
      }
    }
    return groups.toDetections((id, duplicates) => {
      // RVP-5: その id を参照する要素が、どの記録でも 0 なら、文にその事実を書き、確信度を下げる区分の鍵を付ける（前の版の記録は今どおり）。
      const unreferenced = duplicates.every(({ referenceCount }) => referenceCount === 0);
      // R12-U6: 要素の置き場所の鍵（前の版の記録は置き場所がないので、鍵なし）。
      const linkKeys = [...(unreferenced ? [findingClassKeyOf('UNREFERENCED_ID')] : []), ...pagePlaceKeysOf(duplicates.flatMap(({ places = [] }) => places))];
      return {
        message: `同じ id「${id}」を持つ要素が ${Math.max(...duplicates.map(({ count }) => count))} 個あります。`
          + (unreferenced ? DUPLICATE_ELEMENT_ID_TEXT.unreferencedNote : ''),
        identityFields: [{ name: 'elementId', value: id }],
        ...(linkKeys.length > 0 ? { linkKeys } : {}),
      };
    });
  },
});

/**
 * canonical の href を、URL の正規化（`normalizeUrl`）にかけて、正規化できなければ判定する。相対URLは、ページの URL を基準にする。
 * 長さの上限で切り詰めた canonical は、元の URL と異なり、正規化できるかどうかが分からないので判定しない。
 */
const INVALID_CANONICAL_URL = defineRule({
  ruleId: 'INVALID_CANONICAL_URL',
  category: 'DOM',
  severity: 'WARN',
  plainMessage: 'このページが検索のサイトに伝える、代表のページの書き方が正しくありません。検索の結果に、正しく出ないことがあります。',
  detect: (input) => {
    const groups = new DetectionGroups<string>();
    for (const record of evidenceOfType(input, 'dom')) {
      const { canonicalUrl, truncation } = record.payload;
      if (canonicalUrl === null || truncation.documentFields.canonicalUrl) {
        continue;
      }
      const normalized = normalizeUrl(canonicalUrl, input.pageUrl, CANONICAL_ALLOWED_QUERY_PARAMETERS);
      if (!normalized.ok) {
        groups.add(normalized.rawUrl, record.evidenceId, normalized.reason);
      }
    }
    return groups.toDetections((rawUrl, reasons) => ({
      message: `canonical の href を正規化できません（href: ${rawUrl}、理由: ${listText(distinctSorted(reasons))}）。`,
      identityFields: [{ name: 'canonicalUrl', value: rawUrl }],
    }));
  },
});

// ---------------------------------------------------------------------------------------------------------------
// FORM
// ---------------------------------------------------------------------------------------------------------------

/**
 * action 属性が空の値（空白だけを含む）の form。form は送信しない。form の位置（文書の中の順番）で区別する。
 * R12-U3: 属性のない form は HTML の決まりで正しい書き方（送り先は今の文書の URL）なので作らない。前の版の記録は、属性なしも `''` で書いているので、
 * 空の値として扱う（前と同じ）。
 */
const FORM_WITHOUT_ACTION = defineRule({
  ruleId: 'FORM_WITHOUT_ACTION',
  category: 'FORM',
  severity: 'INFO',
  // AUD-6（S-09）: 事実の記録の文（送れるかは確かめていないので、送れないとは書かない）。
  plainMessage: '入力の欄のまとまりの送り先の指定が空のため、送り先は今の画面になります。'
    + '事実の記録で、送るとどうなるかは確かめていません。',
  detect: (input) => {
    const groups = new DetectionGroups<string>();
    for (const record of evidenceOfType(input, 'dom')) {
      record.payload.forms.forEach((form, formIndex) => {
        if (form.action !== null && isBlank(form.action)) {
          groups.add(String(formIndex), record.evidenceId, form.method);
        }
      });
    }
    return groups.toDetections((formIndex, methods) => ({
      message: `action 属性が空の form があります（文書の中で ${Number(formIndex) + 1} 番目の form、`
        + `method: ${listText(distinctSorted(methods))}）。送り先は今の文書の URL になります（HTML の決まり）。事実の記録で、送信の結果は確かめていません。`,
      identityFields: [{ name: 'formIndex', value: formIndex }],
    }));
  },
});

/** 可視で required の入力欄のうち、label・aria-label・aria-labelledby・title のどれもないもの。 */
const isUnlabeledRequiredControl = (field: FormFieldEvidence): boolean =>
  field.visible
  && field.required
  && field.labels.length === 0
  && !field.hasAriaLabel
  && !field.hasAriaLabelledby
  && !field.hasTitle;

const UNLABELED_REQUIRED_CONTROL = defineRule({
  ruleId: 'UNLABELED_REQUIRED_CONTROL',
  category: 'FORM',
  severity: 'WARN',
  plainMessage: '必ず入れる入力の欄に、何を入れるかの名前がついていません。読み上げのソフトを使う人には、何を入れる欄かが分かりません。',
  detect: (input) => {
    const groups = new DetectionGroups<Readonly<{ location: string; type: string; name: string }>>();
    const addFields = (
      evidenceRef: EvidenceId,
      fields: readonly FormFieldEvidence[],
      location: string,
      describeLocation: string,
    ): void => {
      fields.forEach((field, fieldIndex) => {
        if (isUnlabeledRequiredControl(field)) {
          groups.add(
            JSON.stringify([location, fieldIndex, field.type, field.name]),
            evidenceRef,
            { location: `${describeLocation}の ${fieldIndex + 1} 番目の入力欄`, type: field.type, name: field.name },
          );
        }
      });
    };
    for (const record of evidenceOfType(input, 'dom')) {
      record.payload.forms.forEach((form, formIndex) => {
        addFields(record.evidenceId, form.fields, `form:${formIndex}`, `文書の中で ${formIndex + 1} 番目の form `);
      });
      addFields(record.evidenceId, record.payload.unassociatedFields, 'unassociated', 'form に属さない入力欄');
    }
    return groups.toDetections((key, facts) => {
      const [fact] = facts;
      return {
        message: `必須の入力欄に、label・aria-label・aria-labelledby・title のどれもありません`
          + `（${fact?.location ?? ''}、type: ${fact?.type ?? ''}、name: ${fact?.name ?? ''}）。`,
        identityFields: [{ name: 'field', value: key }],
      };
    });
  },
});

/** HTTP・LINK・RESOURCE・JAVASCRIPT・DOM・FORM の page rule（T12b）の一覧。登録は `RULE_CATALOG`（`./rule-catalog.ts`）がまとめて行う。 */
export const TECHNICAL_RULES: readonly AuditRule[] = Object.freeze([
  HTTP_4XX,
  HTTP_5XX,
  REDIRECT_LOOP,
  EMPTY_HTTP_RESPONSE,
  INVALID_INTERNAL_URL,
  // AUD-4c: http・https 以外の scheme のリンクは、不具合として数えない（Rule を外した。件数と事実はバンドルの `specialSchemeLinks`）。
  RESOURCE_4XX,
  RESOURCE_5XX,
  SCRIPT_LOAD_FAILED,
  STYLESHEET_LOAD_FAILED,
  IMAGE_LOAD_FAILED,
  PAGE_ERROR,
  MISSING_TITLE,
  EMPTY_TITLE,
  MISSING_HTML_LANG,
  EMPTY_VISIBLE_CONTENT,
  DUPLICATE_ELEMENT_ID,
  INVALID_CANONICAL_URL,
  FORM_WITHOUT_ACTION,
  UNLABELED_REQUIRED_CONTROL,
]);
