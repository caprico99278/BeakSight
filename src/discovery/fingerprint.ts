// 発見の候補の 2 つの digest（Task 27 の設計書 4.4。T27a）。SHA-256 の作成は `src/core/ids.ts` の `createSha256Fingerprint` に任せる。
// - 識別の digest: 画面の Origin と path、候補の種類、method（form の method と `_method` の上書き）、送信先の Origin と path と query の
//   名前、名前のある入力の欄の `name`・`tag`・`type`、送信ボタンの語（T27R-fix-1。DEF-086。文言そのものではなく、文言が当たった分類の閉じた
//   一覧の語。表の行ごとに文言が違うボタンでも、語の組が同じなら同じ識別になる。版 2）。
// - 入力規則の digest: 名前のある入力の欄ごとの `name`・`tag`・`type` と、必須・readonly・disabled・hidden・制約・選択肢の値と省いた件数。
// - 入れないもの: 入力の値、トークン、label の文言、送信ボタンの文言（候補の契約に項目がない。読むのは契約の項目だけなので、呼び出し側が余分な項目を
//   渡しても入らない）。値があるか（読み込み直しで変わる）、JS の結び付き、enctype、target、不完全の理由も入れない。
// - 並べ方の決め（欄の順と選択肢の順に依らない）: 欄は、欄ごとの JSON の文字列を UTF-16 のコード単位の順（`compareCodeUnits`）に並べる
//   （同じ名前の欄は、その数だけ並べる）。選択肢の値と query の名前と送信ボタンの語も、同じ順に並べる。名前のない欄（送られない）は入れない。
// - 文書の形の印（`*_DIGEST_FORMAT`）を先頭に入れる。並べ方や項目を変えるときは、印の版を上げる。
// - T31b（Task 31 の設計書 3 章の「型にした識別の digest」、11 章の T31b の Blocker の判断（案 D））: 型にした識別の digest。識別の digest の入力の
//   うち、画面の path と送信先の path の、同じ値を持つ区切りの組 1 つを `{id}`（`PATH_TEMPLATE_ID_SEGMENT`）にした形に、enctype を足して求める
//   （別の印 `CANDIDATE_TEMPLATE_IDENTITY_DIGEST_FORMAT`。今の識別の digest（版 2）は変えない）。ID だけが違う 2 つの画面の候補で同じになる。
//   - 組の一覧（`recordIdSegmentPairsOf`）: 値がレコードの ID の形に合う組だけ（判定は呼び出し側が渡す。owner は
//     `src/control/actions/action-outcome.ts` の `usableRecordIdOf`。ここは `src/control/` を import しない）。画面の区切りの位置、送信先の区切りの
//     位置の順に、上限（`MAX_RECORD_ID_SEGMENT_PAIRS`）まで。
//   - 一覧の digest（`templatedIdentityDigestsOf`）: 発見の索引に入れるときに、親が候補の全体から求める（索引の読み書きは版 9。T31e）。digest だけで、
//     欄の名前は持たない（Task 27 の 4.8）。
//   - シナリオの型（`recordIdSegmentPairOfTemplates`、`recordIdOfTemplates`）: 更新の画面の path と送信先の path の型から、組の位置と、候補の具体的な
//     path に戻る ID の値を決める（下書きの確かめ `src/control/approval/scenario-policy.ts` が使う）。
//   - T31i: 対象のレコードの ID と同じ値の区切りの組（ちょうど 1 つ）で求める口（`templatedIdentityDigestForRecordIdOf`。ワーカーの更新の
//     画面の確かめが使う）。
//   - T31h-1: 候補から作れる path の型の組の一覧（`pathTemplateOptionsOf`）。組の列挙は `recordIdSegmentPairsOf` と同じ。画面が、候補の具体的な
//     path から ID の区切りを選んで型を作るための口（ID の形の判定は呼び出し側が渡す）。
// - T41a（Task 41 の設計書 3.1）: form のない候補の、画面の path の最後の ID を `{id}` にした識別の digest（`pagePathTemplatedIdentityDigestOf`。別の印
//   `CANDIDATE_PAGE_TEMPLATE_IDENTITY_DIGEST_FORMAT`）。索引の型にした digest の一覧の列を、印で分けて共用する（管理データの版は 14 のまま）。
// - LU-11（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.4 の 4、D5）: 送信先の path の最後の番号の区切りだけを `{id}` にした識別の digest
//   （`actionPathTemplatedIdentityDigestOf`。別の印 `CANDIDATE_ACTION_TEMPLATE_IDENTITY_DIGEST_FORMAT`）。行の下に広がるフォーム（画面 `/items` → 送信先
//   `/items/N`）の、行ごとのフォームを 1 つにまとめる。`pagePathTemplatedIdentityDigestOf` と対。
// - PL-6a（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1 の 4）: フォームの形の鍵（`formShapeKeyOf`。別の印 `CANDIDATE_FORM_SHAPE_KEY_FORMAT`）。
//   識別の digest の並びから画面の Origin と path を除いた形。書き込みのワーカーが、送った後の画面に同じフォームがもう一度出たかを比べる。今の識別の
//   digest（版 2）は変えない。
// 純粋な関数だけのファイル。Playwright、ブラウザ、`node:fs`、`src/control/`、監査エンジンを import しない
// （`tests/architecture/discovery-boundary.test.ts`）。
import { isRecordIdLikePathSegment, lastRecordIdLikePathSegmentIndexOf } from '../core/api-request-shape.js';
import { createSha256Fingerprint } from '../core/ids.js';
import { PATH_TEMPLATE_ID_SEGMENT } from '../core/record-id-path-pattern.js';
import { compareCodeUnits } from '../core/text.js';
import { isOriginInAllowedOrigins } from '../crawl/normalize-url.js';
import {
  FIELD_CONSTRAINT_NAMES,
  type CandidateDigests,
  type CandidateField,
  type DiscoveredCandidate,
} from './candidate-contracts.js';

/** 識別の digest の入力の形の印（版つき）。 */
export const CANDIDATE_IDENTITY_DIGEST_FORMAT = 'beaksight-candidate-identity/2';

/**
 * 画面の path を型にした識別の digest の入力の形の印（版つき。T41a）。form の型にした識別の digest（`CANDIDATE_TEMPLATE_IDENTITY_DIGEST_FORMAT`）と
 * 印が違うので、索引の同じ一覧の列に入れても、互いに当たらない（印で分けて共用する）。
 */
export const CANDIDATE_PAGE_TEMPLATE_IDENTITY_DIGEST_FORMAT = 'beaksight-candidate-page-template-identity/1';

/**
 * 送信先の path を型にした識別の digest の入力の形の印（版つき。LU-11）。ほかの型にした識別の digest と印が違うので、互いに当たらない。
 */
export const CANDIDATE_ACTION_TEMPLATE_IDENTITY_DIGEST_FORMAT = 'beaksight-candidate-action-template-identity/1';

/** 入力規則の digest の入力の形の印（版つき）。 */
export const CANDIDATE_RULE_DIGEST_FORMAT = 'beaksight-candidate-rules/1';

/** 型にした識別の digest の入力の形の印（版つき。T31b）。 */
export const CANDIDATE_TEMPLATE_IDENTITY_DIGEST_FORMAT = 'beaksight-candidate-template-identity/1';

/** フォームの形の鍵の入力の形の印（版つき。PL-6a）。 */
export const CANDIDATE_FORM_SHAPE_KEY_FORMAT = 'beaksight-candidate-form-shape/1';

/**
 * path の型の中の、レコードの ID の区切りの印（型にちょうど 1 つ。path の 1 つの区切りの全体。T31b）。T40R2-fix: 定義は core の
 * `record-id-path-pattern.ts`（画面のブラウザ側のコードも、ID の型の注意の判定に使うため）。ここは公開し直す。
 */
export { PATH_TEMPLATE_ID_SEGMENT, recordIdOfPathPattern } from '../core/record-id-path-pattern.js';

/** 1 つの候補の、ID の区切りの組の最大の件数（索引の一覧の上限。T31b）。 */
export const MAX_RECORD_ID_SEGMENT_PAIRS = 8;

/** path の区切り。 */
const PATH_SEPARATOR = '/';

/** 画面の path と送信先の path の、ID の区切りの組（`path.split('/')` の位置。先頭の空の区切りが 0）。 */
export interface RecordIdSegmentPair {
  readonly pageSegment: number;
  readonly actionSegment: number;
}

/** 文字列の一覧を、UTF-16 のコード単位の順に並べた写し。 */
const sortedTexts = (texts: readonly string[]): readonly string[] => [...texts].sort(compareCodeUnits);

/** 名前のある欄（送られる欄）だけ。 */
const namedFieldsOf = (candidate: DiscoveredCandidate): readonly CandidateField[] =>
  candidate.fields.filter((field) => field.name.length > 0);

/** 識別の、欄 1 件の形（`[name, tag, type]` の JSON）。 */
const identityFieldOf = (field: CandidateField): string => JSON.stringify([field.name, field.tag, field.type]);

/** 入力規則の、欄 1 件の形（決まった項目の順の JSON。制約は `FIELD_CONSTRAINT_NAMES` の順）。 */
const ruleFieldOf = (field: CandidateField): string => JSON.stringify([
  field.name,
  field.tag,
  field.type,
  field.required,
  field.readonly,
  field.disabled,
  field.hidden,
  FIELD_CONSTRAINT_NAMES.map((name) => field.constraints[name]),
  field.options === null ? null : sortedTexts(field.options),
  field.omittedOptionCount,
]);

/** 識別の digest の入力の並び（画面の path と送信先の path は引数。型にした形と共用。並びを変えるときは、両方の印の版を上げる）。 */
const identityItemsOf = (candidate: DiscoveredCandidate, pagePath: string, actionPath: string | null): readonly unknown[] => {
  const { action } = candidate;
  return [
    candidate.page.origin,
    pagePath,
    candidate.kind,
    candidate.formMethod,
    candidate.methodOverride,
    action === null || actionPath === null ? null : [action.origin, actionPath, sortedTexts(action.queryNames)],
    sortedTexts(namedFieldsOf(candidate).map(identityFieldOf)),
    sortedTexts(candidate.submitterWords),
  ];
};

/** 候補の 2 つの digest を求める（純粋。入力を変えない）。 */
export const computeCandidateDigests = (candidate: DiscoveredCandidate): CandidateDigests => {
  const fields = namedFieldsOf(candidate);
  const identityInput = JSON.stringify([
    CANDIDATE_IDENTITY_DIGEST_FORMAT,
    ...identityItemsOf(candidate, candidate.page.path, candidate.action?.path ?? null),
  ]);
  const ruleInput = JSON.stringify([CANDIDATE_RULE_DIGEST_FORMAT, sortedTexts(fields.map(ruleFieldOf))]);
  return Object.freeze({
    identityDigest: createSha256Fingerprint(identityInput),
    ruleDigest: createSha256Fingerprint(ruleInput),
  });
};

/**
 * PL-6a（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1 の 4）: フォームの形の鍵（純粋）。送った後の画面に、送ったフォームと同じフォームがもう一度
 * 出たか（入力の誤りの再表示か）を、書き込みのワーカーが比べる唯一の鍵。識別の digest の並びのうち、画面の Origin と path を除いたもの（候補の種類、
 * method と `_method` の上書き、送信先の Origin と path と query の名前、名前のある欄の `name`・`tag`・`type`、送信ボタンの語）の SHA-256。画面の path
 * （送った後は送信先や一覧の path に出る）と、欄の値（CSRF の token などの hidden の値、値があるか）を含めない。今の識別の digest（版 2）とは別の印の、
 * 別の鍵（識別の digest は変えない）。
 */
export const formShapeKeyOf = (candidate: DiscoveredCandidate): string => {
  const [, , ...shapeItems] = identityItemsOf(candidate, '', candidate.action?.path ?? null);
  return createSha256Fingerprint(JSON.stringify([CANDIDATE_FORM_SHAPE_KEY_FORMAT, ...shapeItems]));
};

// ---------------------------------------------------------------------------------------------------------------
// 型にした識別の digest（T31b）
// ---------------------------------------------------------------------------------------------------------------

/** path の区切り（先頭の空の区切りを含む）。 */
const segmentsOf = (path: string): readonly string[] => path.split(PATH_SEPARATOR);

/** 区切り 1 つを `value` にした path。 */
const replacedPathOf = (segments: readonly string[], index: number, value: string): string =>
  segments.map((segment, position) => (position === index ? value : segment)).join(PATH_SEPARATOR);

/**
 * DEF-208-4（設計書 `2026-11-05-beaksight-discovery-coverage-design.md` 3.8 の F。DEF-201）: 画面の path の型（純粋）。ID に見える区切り（core の
 * `isRecordIdLikePathSegment`）をすべて `{id}`（`PATH_TEMPLATE_ID_SEGMENT`）にした path。ID に見える区切りがなければ null（型で見分けない画面）。操作さがしが、
 * 同じ型の画面を 1 つだけ読むのに使う。
 */
export const pageTemplatePathOf = (path: string): string | null => {
  const segments = segmentsOf(path);
  if (!segments.some((segment) => isRecordIdLikePathSegment(segment))) {
    return null;
  }
  return segments.map((segment) => (isRecordIdLikePathSegment(segment) ? PATH_TEMPLATE_ID_SEGMENT : segment)).join(PATH_SEPARATOR);
};

// ---------------------------------------------------------------------------------------------------------------
// DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md` 2 章、REV-DUP の I-2・I-3）: 同じ作りの画面の作りの鍵の、データを抜いた path と query。
// `pageTemplatePathOf` のほかの使い手（操作さがし・状態の構造の鍵）の意味は変えない（この 2 つは DUP の作りの鍵だけが使う）。
// ---------------------------------------------------------------------------------------------------------------

/** DUP: 数字を含む、英数字（と `.`・`_`・`-`）の 3 文字以上の区切り（注文の番号 `ORD-00123`・`A0012`、日付 `2026-11-18`・`2026.11.18` など）。 */
const NUMBERED_DATA_SEGMENT = /^(?=.*\d)[A-Za-z0-9._-]{3,}$/u;

/** DUP: 値も鍵に入れる query の値（数字・`/`・`:` を含まない、`MAX_WORD_QUERY_VALUE_LENGTH` 文字までの語。例 `screen=A`・`tab=list`）。 */
const WORD_QUERY_VALUE = /^[^\d/:]+$/u;
/** DUP: 値も鍵に入れる query の値の長さの上限（文字。それより長い値は、データとして捨てる）。 */
const MAX_WORD_QUERY_VALUE_LENGTH = 32;

/** DUP: データに見える path の区切りか（番号・UUID（`isRecordIdLikePathSegment`）、日付、数字を含む英数字の番号）。 */
export const isDataLikePathSegment = (segment: string): boolean => isRecordIdLikePathSegment(segment) || NUMBERED_DATA_SEGMENT.test(segment);

/** DUP: データを抜いた path（データに見える区切りを、すべて `{id}` にする）。 */
export const dataFreePathOf = (path: string): string =>
  segmentsOf(path).map((segment) => (isDataLikePathSegment(segment) ? PATH_TEMPLATE_ID_SEGMENT : segment)).join(PATH_SEPARATOR);

/** AUDR2: URL の、データを抜いた path（`dataFreePathOf`。解析できなければ `null`）。題名の重なりと、主要な行動の共通の枠の判定が使う。 */
export const dataFreePathOfUrl = (url: string): string | null => {
  try {
    return dataFreePathOf(new URL(url).pathname);
  } catch {
    return null;
  }
};

/**
 * DUP: データを抜いた query の項目（名前の集合。値が語（`WORD_QUERY_VALUE`。`http` で始まるものを除く）なら `名前=値`）。番号・日付・URL や path の形の値
 * （戻り先の `returnTo` など）は捨てる。並びは UTF-16 のコード単位の順。
 */
export const dataFreeQueryItemsOf = (params: URLSearchParams): readonly string[] => [...new Set([...params.entries()].map(([name, value]) =>
  (value.length <= MAX_WORD_QUERY_VALUE_LENGTH && WORD_QUERY_VALUE.test(value) && !value.toLowerCase().startsWith('http') ? `${name}=${value}` : name)))]
  .sort(compareCodeUnits);

/** COV-2: 状態の型にした識別の digest の入力の形の印（版つき）。 */
export const CANDIDATE_STATE_TEMPLATE_IDENTITY_DIGEST_FORMAT = 'beaksight-candidate-state-template-identity/1';

/**
 * COV-2（網羅の設計書 `2026-11-09-beaksight-coverage-by-state-design.md` 3.1 の 2、3.3）: 状態の構造の鍵と、操作さがしの押す組の鍵に入れる、候補の型にした
 * 識別の digest（純粋）。識別の digest の並び（`identityItemsOf`）の、画面の path と送信先の path の番号に見える区切りを、すべて `{id}` にした形
 * （`pageTemplatePathOf`。番号に見える区切りがなければ path のまま）と、enctype。番号だけが違う同じ作りの画面の候補で同じになる。識別の digest（書き込みの段・
 * 索引・承認の照合に使う）は変えない。
 */
export const stateTemplateIdentityDigestOf = (candidate: DiscoveredCandidate): string => {
  const pagePath = pageTemplatePathOf(candidate.page.path) ?? candidate.page.path;
  const actionPath = candidate.action === null ? null : pageTemplatePathOf(candidate.action.path) ?? candidate.action.path;
  return createSha256Fingerprint(JSON.stringify([
    CANDIDATE_STATE_TEMPLATE_IDENTITY_DIGEST_FORMAT,
    ...identityItemsOf(candidate, pagePath, actionPath),
    candidate.enctype,
  ]));
};

/**
 * 画面の path と送信先の path の、同じ値を持つ区切りの組（値が `isRecordId` に当たる組だけ。画面の位置、送信先の位置の順。上限
 * `MAX_RECORD_ID_SEGMENT_PAIRS` 件まで。凍結）。送信先がなければ空。
 */
export const recordIdSegmentPairsOf = (
  candidate: DiscoveredCandidate,
  isRecordId: (value: string) => boolean,
): readonly RecordIdSegmentPair[] => {
  if (candidate.action === null) {
    return Object.freeze([]);
  }
  const actionSegments = segmentsOf(candidate.action.path);
  const pairs = segmentsOf(candidate.page.path).flatMap((value, pageSegment) => (isRecordId(value)
    ? actionSegments.flatMap((other, actionSegment) => (other === value ? [Object.freeze({ pageSegment, actionSegment })] : []))
    : []));
  return Object.freeze(pairs.slice(0, MAX_RECORD_ID_SEGMENT_PAIRS));
};

/**
 * 組 1 つの、型にした識別の digest（純粋）。組の位置が path の外、2 つの区切りの値が違う、送信先がないときは null。入力は、識別の digest の並びの
 * 2 つの path の区切りを `{id}` にした形と、enctype。
 */
export const templatedIdentityDigestOf = (candidate: DiscoveredCandidate, pair: RecordIdSegmentPair): string | null => {
  if (candidate.action === null) {
    return null;
  }
  const pageSegments = segmentsOf(candidate.page.path);
  const actionSegments = segmentsOf(candidate.action.path);
  const value = pageSegments[pair.pageSegment];
  if (value === undefined || actionSegments[pair.actionSegment] !== value) {
    return null;
  }
  return createSha256Fingerprint(JSON.stringify([
    CANDIDATE_TEMPLATE_IDENTITY_DIGEST_FORMAT,
    ...identityItemsOf(
      candidate,
      replacedPathOf(pageSegments, pair.pageSegment, PATH_TEMPLATE_ID_SEGMENT),
      replacedPathOf(actionSegments, pair.actionSegment, PATH_TEMPLATE_ID_SEGMENT),
    ),
    candidate.enctype,
  ]));
};

/** 候補の、型にした識別の digest の一覧（組ごと。UTF-16 のコード単位の順、重なりなし。凍結）。索引に入れるときに親が求める。 */
export const templatedIdentityDigestsOf = (candidate: DiscoveredCandidate, isRecordId: (value: string) => boolean): readonly string[] => {
  const digests = recordIdSegmentPairsOf(candidate, isRecordId).flatMap((pair) => {
    const digest = templatedIdentityDigestOf(candidate, pair);
    return digest === null ? [] : [digest];
  });
  return Object.freeze(sortedTexts([...new Set(digests)]));
};

/**
 * T31i（T31g-2 の共通化の候補）: 具体的な画面の候補の、対象のレコードの ID（`recordId`）と同じ値を持つ区切りの組で求めた、型にした識別の digest
 * （純粋）。組がちょうど 1 つのときだけ（0 や 2 つ以上は、どの区切りが ID か決められないので null。空の ID も null）。ワーカーの書き込みの流れが、
 * 更新の画面の確かめで、承認した型にした digest と照らすのに使う（START に path の型を持たせない。T31g-2 の判断）。
 */
export const templatedIdentityDigestForRecordIdOf = (candidate: DiscoveredCandidate, recordId: string): string | null => {
  if (recordId.length === 0) {
    return null;
  }
  const pairs = recordIdSegmentPairsOf(candidate, (value) => value === recordId);
  const [pair] = pairs;
  return pairs.length === 1 && pair !== undefined ? templatedIdentityDigestOf(candidate, pair) : null;
};

/**
 * T41a（Task 41 の設計書 3.1 の「画面の path を型にした識別の digest」）: form のない候補（送信先のない画面のボタン。API の候補）の、画面の path の最後の
 * ID の区切り（core の `lastRecordIdLikePathSegmentIndexOf`。probe の分類が filter の値と比べる ID と同じ決まり）を `{id}` にした識別の digest（純粋）。
 * ID だけが違う 2 つの画面の候補で同じになる。入力は、識別の digest の並びの画面の path を型にした形（送信先は null。DEF-367: 送信先を書かない form は、同じ型の
 * 送信先）。ほかの送信先のある候補と、画面の path に
 * ID のない候補は null。発見の索引の型にした digest の一覧に入れ（印が違うので form の digest と当たらない）、API の UPDATE のシナリオが持つ。
 */
export const pagePathTemplatedIdentityDigestOf = (candidate: DiscoveredCandidate): string | null => {
  const segment = candidate.action === null || isSelfGetForm(candidate) ? lastRecordIdLikePathSegmentIndexOf(candidate.page.path) : null;
  if (segment === null) {
    return null;
  }
  const template = replacedPathOf(segmentsOf(candidate.page.path), segment, PATH_TEMPLATE_ID_SEGMENT);
  return createSha256Fingerprint(JSON.stringify([
    CANDIDATE_PAGE_TEMPLATE_IDENTITY_DIGEST_FORMAT, ...identityItemsOf(candidate, template, candidate.action === null ? null : template),
  ]));
};

/**
 * DEF-367: 送信先を書かない `<form>`（スクリプトが送信を受け持つ画面のふつうの形）の候補か。ブラウザは送信先を自分の画面の URL の GET とみなすので、送信先のない
 * 画面のボタンと同じく、画面の path だけを型にできる（送信先も同じ path）。
 */
const isSelfGetForm = ({ action, page, formMethod, methodOverride }: DiscoveredCandidate): boolean =>
  action !== null && isOriginInAllowedOrigins([page.origin], action.origin) && action.path === page.path && action.queryNames.length === 0 && formMethod === 'GET' && methodOverride === null;

/**
 * LU-11（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.4 の 4、D5）: 送信先のある候補（form）の、送信先の path の**最後の区切り**が番号の形
 * （core の `isRecordIdLikePathSegment`）のとき、その区切りだけを `{id}`（`PATH_TEMPLATE_ID_SEGMENT`）にした送信先の path の型（純粋。`/items/4` →
 * `/items/{id}`）。途中の区切りの番号（`/projects/7/items/4` の `7`）は変えない。送信先がない、最後の区切りが番号の形でない（空・`/items/4/update`）、
 * path が根の区切りだけのときは null。送信先を型にした識別の digest と、行の下に広がるフォームの下書きの型が使う唯一の決まり。
 */
export const actionPathRecordIdTemplateOf = (candidate: DiscoveredCandidate): string | null => {
  if (candidate.action === null) {
    return null;
  }
  const actionSegments = segmentsOf(candidate.action.path);
  const last = actionSegments.length - 1;
  return last <= 0 || !isRecordIdLikePathSegment(actionSegments[last] ?? '')
    ? null
    : replacedPathOf(actionSegments, last, PATH_TEMPLATE_ID_SEGMENT);
};

/**
 * LU-11: 送信先の path を型にした識別の digest（純粋）。入力は、識別の digest の並びの送信先の path を `actionPathRecordIdTemplateOf` の型にした形と、enctype
 * （画面の path はそのまま）。番号だけが違う送信先の候補（一覧の行ごとのフォーム）で同じになる。型を作れなければ null。`pagePathTemplatedIdentityDigestOf`
 * （送信先のない候補の画面の path）と対。
 */
export const actionPathTemplatedIdentityDigestOf = (candidate: DiscoveredCandidate): string | null => {
  const template = actionPathRecordIdTemplateOf(candidate);
  return template === null
    ? null
    : createSha256Fingerprint(JSON.stringify([
      CANDIDATE_ACTION_TEMPLATE_IDENTITY_DIGEST_FORMAT,
      ...identityItemsOf(candidate, candidate.page.path, template),
      candidate.enctype,
    ]));
};

/**
 * LU-11（D5）: 行の下に広がるフォーム（形 B）の、まとめる識別の digest（判定の唯一の置き場所）。画面の path に番号の区切りがない（core の
 * `lastRecordIdLikePathSegmentIndexOf`。番号のある画面は別の編集の画面（形 C））候補の、送信先を型にした識別の digest。ほかは null。自動の下書きの
 * 行のまとめ、下書きの確かめの型にした識別の digest、発見の索引の型にした digest の一覧が使う。
 */
export const listRowFormTemplatedIdentityDigestOf = (candidate: DiscoveredCandidate): string | null =>
  (lastRecordIdLikePathSegmentIndexOf(candidate.page.path) === null ? actionPathTemplatedIdentityDigestOf(candidate) : null);

/** path の型の中の、`{id}` の区切りの位置（`{id}` がちょうど 1 つで、区切りの全体でなければ null）。 */
const placeholderSegmentOf = (template: string): number | null => {
  const positions = segmentsOf(template).flatMap((segment, index) => (segment === PATH_TEMPLATE_ID_SEGMENT ? [index] : []));
  const occurrences = template.split(PATH_TEMPLATE_ID_SEGMENT).length - 1;
  return positions.length === 1 && occurrences === 1 ? positions[0] ?? null : null;
};

/**
 * 型に ID を入れた具体的な path（CCX-28。型の `{id}` の区切り（ちょうど 1 つ、区切りの全体）を `recordId` にする。純粋）。型がその形でない、
 * `recordId` が空か区切りの `/` を含むときは null。ID の形（登録の ID として使える形）は呼び出し側が確かめる。
 */
export const concretePathOfTemplate = (template: string, recordId: string): string | null => {
  const index = placeholderSegmentOf(template);
  return index === null || recordId.length === 0 || recordId.includes(PATH_SEPARATOR)
    ? null
    : replacedPathOf(segmentsOf(template), index, recordId);
};

/** シナリオの 2 つの path の型から、ID の区切りの組（それぞれ `{id}` をちょうど 1 つ、区切りの全体に持たなければ null）。 */
export const recordIdSegmentPairOfTemplates = (formPathTemplate: string, actionPathTemplate: string): RecordIdSegmentPair | null => {
  const pageSegment = placeholderSegmentOf(formPathTemplate);
  const actionSegment = placeholderSegmentOf(actionPathTemplate);
  return pageSegment === null || actionSegment === null ? null : Object.freeze({ pageSegment, actionSegment });
};

/**
 * 2 つの path の型に、候補の同じ位置の区切りの値を入れると、画面の path と送信先の path の両方に、同じ値で戻るときの、その値（ID）。戻らない、
 * 型が組を持たない、送信先がないときは null。ID の形は確かめない（呼び出し側が確かめる）。
 */
export const recordIdOfTemplates = (candidate: DiscoveredCandidate, formPathTemplate: string, actionPathTemplate: string): string | null => {
  const pair = recordIdSegmentPairOfTemplates(formPathTemplate, actionPathTemplate);
  if (pair === null || candidate.action === null) {
    return null;
  }
  const value = segmentsOf(candidate.page.path)[pair.pageSegment];
  if (value === undefined) {
    return null;
  }
  const restoredPage = replacedPathOf(segmentsOf(formPathTemplate), pair.pageSegment, value);
  const restoredAction = replacedPathOf(segmentsOf(actionPathTemplate), pair.actionSegment, value);
  return restoredPage === candidate.page.path && restoredAction === candidate.action.path ? value : null;
};

/** 候補から作れる path の型の組 1 つ（T31h-1）。 */
export interface PathTemplateOption {
  /** 更新の画面の path の型（ID の区切りを `{id}` にした形）。 */
  readonly formPathTemplate: string;
  /** 送信先の path の型（同じ形）。 */
  readonly actionPathTemplate: string;
  /** 型に入れると、候補の具体的な path に戻る ID の区切りの値。 */
  readonly recordId: string;
}

/**
 * 候補から作れる path の型の組の一覧（T31h-1。Task 31 の設計書 3 章の「UPDATE の指定」。画面が、候補の具体的な path から ID の区切りを選んで型を
 * 作るための口）。組の列挙は `recordIdSegmentPairsOf` と同じ（値が `isRecordId` に当たる組だけ。順と上限も同じ）。組ごとに、2 つの区切りを
 * `{id}` にした型と、その値を返す。型が候補の path に同じ値で戻らない組（path に `{id}` の文字が既にあるなど）は入れない（`recordIdOfTemplates`
 * で確かめる）。凍結。
 */
export const pathTemplateOptionsOf = (
  candidate: DiscoveredCandidate,
  isRecordId: (value: string) => boolean,
): readonly PathTemplateOption[] => {
  if (candidate.action === null) {
    return Object.freeze([]);
  }
  const pageSegments = segmentsOf(candidate.page.path);
  const actionSegments = segmentsOf(candidate.action.path);
  const options = recordIdSegmentPairsOf(candidate, isRecordId).flatMap((pair): readonly PathTemplateOption[] => {
    const formPathTemplate = replacedPathOf(pageSegments, pair.pageSegment, PATH_TEMPLATE_ID_SEGMENT);
    const actionPathTemplate = replacedPathOf(actionSegments, pair.actionSegment, PATH_TEMPLATE_ID_SEGMENT);
    const recordId = recordIdOfTemplates(candidate, formPathTemplate, actionPathTemplate);
    return recordId === null ? [] : [Object.freeze({ formPathTemplate, actionPathTemplate, recordId })];
  });
  return Object.freeze(options);
};

/** 数字だけの区切りか（型の選択肢の並び。T38f）。 */
const DIGITS_ONLY = /^[0-9]+$/u;

/**
 * 画面の path から作れる型の一覧（T38f。API の UPDATE の台帳の参照の、更新の画面の path の型の選択肢。送信先を持たない候補（form のない画面の
 * ボタン）のため、画面の path だけを見る）。区切りの値が `isRecordId` に当たる区切りごとに、その区切りを `{id}` にした型（型に値を入れると元の
 * path に戻るものだけ。`concretePathOfTemplate`）。区切りの値が数字だけの型を先に並べる（レコードの ID の案を先に示す。そのほかは path の順）。凍結。
 */
export const pagePathTemplateOptionsOf = (path: string, isRecordId: (value: string) => boolean): readonly string[] => {
  const segments = segmentsOf(path);
  const options = segments.flatMap((segment, index) => {
    if (index === 0 || segment.length === 0 || !isRecordId(segment)) {
      return [];
    }
    const template = replacedPathOf(segments, index, PATH_TEMPLATE_ID_SEGMENT);
    return concretePathOfTemplate(template, segment) === path ? [{ template, digits: DIGITS_ONLY.test(segment) }] : [];
  });
  return Object.freeze([...options.filter(({ digits }) => digits), ...options.filter(({ digits }) => !digits)].map(({ template }) => template));
};
