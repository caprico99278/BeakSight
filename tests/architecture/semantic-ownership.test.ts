/**
 * GATE-ARCH02〜08 Semantic Ownership（実装タスク指示 第5章・第10章、Task 18 の設計書 4.4）。
 * - `src/**` の読み込みは、このファイルの読み込み時に1回だけ行い、各検査で共有する。
 * - 判定は、`fs`、正規表現、文字列の走査だけで行う（AST・TypeScript のコンパイラ API・外部ツール・子プロセス・`dist/` を使わない）。
 * - 近似の検査である。誤検知は、下の `EXCLUSIONS` に理由を付けて加える（除外の一覧は、このファイルの中の1か所だけ）。
 */
import { describe, expect, it } from 'vitest';
import { RUN_STATUSES } from '../../src/core/contracts.js';
import {
  countIdentifier,
  findCallSites,
  findModuleReferences,
  findModuleSpecifiers,
  loadSourceFiles,
  matchingBracket,
  scanSource,
  sourceFileAt,
  splitTopLevelArguments,
  withoutModuleExtension,
  type ScannedSource,
  type SourceFile,
} from './source-scan.js';

const SOURCE_FILES = loadSourceFiles();

// ---------------------------------------------------------------------------------------------------------------
// 検出の関数（近似）
// ---------------------------------------------------------------------------------------------------------------

/** `patterns` のそれぞれに一致した式の一覧（前後の空白を除く）。 */
const matchesOf = (text: string, patterns: readonly RegExp[]): readonly string[] =>
  patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0].trim()));

/** `name(…)` の呼び出しを、`name(` の形で返す（コメントと文字列の中は数えない）。 */
const callsOf = (source: ScannedSource, name: string): readonly string[] => findCallSites(source.bare, name).map(() => `${name}(`);

/**
 * 指定子の最後の部分（拡張子 `.js`・`.ts` を除く）が `pattern` に一致する参照の指定子。CCX-27（CC-074）: 使う検査（ARCH02・03・07）は
 * owner の外の参照を禁じるので、import の文だけでなく、`require`・`createRequire`・テンプレートの指定子・`new URL(…, import.meta.url)` も
 * 数える（`findModuleSpecifiers`。広げると強くなる側）。
 */
const importsMatching = (source: ScannedSource, pattern: RegExp): readonly string[] =>
  findModuleSpecifiers(source.code).filter((specifier) => pattern.test(withoutModuleExtension(specifier).split('/').at(-1) ?? ''));

/** ARCH02: `loadConfig(…)` の呼び出し。 */
const findLoadConfigCalls = (source: ScannedSource): readonly string[] => callsOf(source, 'loadConfig');

/** ARCH02: `load-config` の import。 */
const findLoadConfigImports = (source: ScannedSource): readonly string[] => importsMatching(source, /^load-config$/u);

/**
 * ARCH03: anchor と href の抽出にあたる式（`code`。文字列の中を含む）。
 * - `getAttribute('href')`、セレクタの `a[href`、`document.links`、`getElementsByTagName('a')`、
 *   `querySelector(All)`・`locator`・`$`・`$$`・`closest`・`matches` の `'a'`、`HTMLAnchorElement`
 */
const LINK_EXTRACTION_PATTERNS: readonly RegExp[] = [
  /\bgetAttribute\s*\(\s*(['"`])href\1\s*\)/gu,
  /(?<![\w$<-])a\[href\b/gu,
  /\bdocument\s*\.\s*links\b/gu,
  /\bgetElementsByTagName\s*\(\s*(['"`])a\1\s*\)/giu,
  /(?<![\w$])(?:querySelectorAll|querySelector|locator|closest|matches|\$\$|\$)\s*\(\s*(['"`])a\1\s*\)/gu,
  /\bHTMLAnchorElement\b/gu,
];
const findLinkExtractions = (source: ScannedSource): readonly string[] => matchesOf(source.code, LINK_EXTRACTION_PATTERNS);

/** ARCH03: Link の抽出の入口（`discover-links` の import と、`discoverLinks` の参照）。 */
const findLinkDiscoveryReferences = (source: ScannedSource): readonly string[] => [
  ...importsMatching(source, /^discover-links$/u),
  ...Array.from({ length: countIdentifier(source.bare, 'discoverLinks') }, () => 'discoverLinks'),
];

/** ARCH03: `link` の Evidence（`…EvidenceOfType(…, 'link', …)`）を選び、その `links` を読んでいるか。 */
const readsLinkEvidence = (source: ScannedSource): boolean =>
  /EvidenceOfType\s*\([^()]*(['"`])link\1/u.test(source.code) && /\.\s*links\b/u.test(source.bare);

/**
 * ARCH04: URL の正規化にあたる式（近似）。
 * - URL の部分への代入（`.hash =`、`.search =`、`.pathname =`、`.hostname =`、`.host =`、`.protocol =`、`.port =`、`.username =`、`.password =`）
 * - query の組み替え（`searchParams.delete|set|append|sort(`、`new URLSearchParams(`）
 * - 部分からの組み立て（`${….protocol}//`、`.protocol + '//'`、`${….origin}${….pathname}`）
 * - fragment の切り落とし（`.split('#')`、`.replace(/#…`）
 * - ホスト名の小文字化（`.hostname|host|origin.toLowerCase(`）
 */
const URL_NORMALIZATION_BARE_PATTERNS: readonly RegExp[] = [
  /\.\s*(?:hash|search|pathname|hostname|host|protocol|port|username|password)\s*=(?![=>])/gu,
  /\bsearchParams\s*\.\s*(?:delete|set|append|sort)\s*\(/gu,
  /\bnew\s+URLSearchParams\s*\(/gu,
  /\.\s*(?:hostname|host|origin)\s*\.\s*toLowerCase\s*\(/gu,
];
const URL_NORMALIZATION_CODE_PATTERNS: readonly RegExp[] = [
  /\.protocol\s*\}\s*\/\//gu,
  /\.protocol\s*\+\s*(['"`])\/\//gu,
  /\.(?:origin|host)\s*\}\s*\$\{[^}]*\.pathname\b/gu,
  /\.split\s*\(\s*(['"`])#\1\s*\)/gu,
  /\.replace\s*\(\s*\/#/gu,
];
const findUrlNormalizations = (source: ScannedSource): readonly string[] => [
  ...matchesOf(source.bare, URL_NORMALIZATION_BARE_PATTERNS),
  ...matchesOf(source.code, URL_NORMALIZATION_CODE_PATTERNS),
];

/**
 * ARCH04: URL の受け入れの判定にあたる式（近似）。
 * - Origin の集合・配列への所属の確認: メソッドの呼び出し `.has(…)`・`.includes(…)`（`?.` を含む）で、引数に `origin` の語
 *   （大文字と小文字を区別しない）を含むもの。引数が式や呼び出しでもよい（`.has(new URL(url).origin)`、`.has(originOf(url))`。R18 の M1）。
 *   検出した式は `.has(<引数>)` の形で返す（引数の中の空白の並びは、1つの空白にまとめる）。
 * - Origin の比較（`.origin ===`、`!== x.origin` など）
 */
const ORIGIN_MEMBERSHIP_METHODS: readonly string[] = ['has', 'includes'];
const ORIGIN_WORD = /origin/iu;
/** 直前が `.` か `?.` である（メソッドの呼び出し。関数の呼び出しとメソッドの定義を除く）。 */
const MEMBER_ACCESS_BEFORE = /\??\.\s*$/u;
const URL_ADMISSION_PATTERNS: readonly RegExp[] = [
  /\.origin\s*[!=]==?/gu,
  /[!=]==?\s*[\w$.?]+\.origin\b/gu,
];
const findOriginMemberships = (source: ScannedSource): readonly string[] =>
  ORIGIN_MEMBERSHIP_METHODS.flatMap((method) =>
    findCallSites(source.bare, method)
      .filter(({ index, argumentText }) =>
        MEMBER_ACCESS_BEFORE.test(source.bare.slice(Math.max(0, index - 8), index)) && ORIGIN_WORD.test(argumentText))
      .map(({ argumentText }) => `.${method}(${argumentText.replace(/\s+/gu, ' ').trim()})`));
const findUrlAdmissions = (source: ScannedSource): readonly string[] => [
  ...findOriginMemberships(source),
  ...matchesOf(source.bare, URL_ADMISSION_PATTERNS),
];

/** ARCH05: `deriveRunStatus(…)` の呼び出し。 */
const findRunStatusDerivations = (source: ScannedSource): readonly string[] => callsOf(source, 'deriveRunStatus');

const RUN_STATUS_ASSIGNMENT_PATTERN = /(?<![\w$])runStatus\s*\??\s*(?::|=(?![=>]))\s*([^,;\n)}]*)/gu;
/** Run Status の値（`RUN_STATUSES`）。 */
const RUN_STATUS_VALUES: ReadonlySet<string> = new Set(RUN_STATUSES);
/** `runStatus` に入れてよい値: `deriveRunStatus(…)` の結果、決まった Run Status の写し（`….runStatus`）、型の注記（`RunStatus`）。 */
const ALLOWED_RUN_STATUS_VALUES: readonly RegExp[] = [/^deriveRunStatus\s*\(/u, /^[\w$.?]*\.runStatus$/u, /^RunStatus$/u];
/** 文字列リテラル1つだけの値（表示の文言の鍵など）。Run Status の値そのものでなければ、許す。 */
const SINGLE_STRING_LITERAL = /^(['"`])((?:(?!\1)[^\\]|\\.)*)\1$/u;

/**
 * ARCH05: `deriveRunStatus` 以外で Run Status を決めている式（近似。`code` から）。
 * - `runStatus` への代入（`runStatus: …`、`runStatus = …`）で、値が上の許す形でないもの
 * - Run Status を返す関数の宣言（`): RunStatus =>`、`): RunStatus {`）
 * - Run Status への型の読み替え（`as RunStatus`、`satisfies RunStatus`）
 */
const findRunStatusDecisions = (source: ScannedSource): readonly string[] => {
  const assignments = [...source.code.matchAll(RUN_STATUS_ASSIGNMENT_PATTERN)].flatMap((match) => {
    const value = (match[1] ?? '').trim();
    if (ALLOWED_RUN_STATUS_VALUES.some((pattern) => pattern.test(value))) {
      return [];
    }
    const literal = SINGLE_STRING_LITERAL.exec(value);
    if (literal !== null && !RUN_STATUS_VALUES.has(literal[2] ?? '')) {
      return [];
    }
    return [match[0].trim()];
  });
  return [...assignments, ...matchesOf(source.bare, [/\)\s*:\s*RunStatus\s*(?:=>|\{)/gu, /\b(?:as|satisfies)\s+RunStatus\b/gu])];
};

/** ARCH06: `createFindingFingerprint(…)` の呼び出し。 */
const findFingerprintCreations = (source: ScannedSource): readonly string[] => callsOf(source, 'createFindingFingerprint');

const FINGERPRINT_ASSIGNMENT_PATTERN = /(?<![\w$])fingerprint\s*\??\s*(?::|=(?![=>]))\s*([^,;\n)}]*)/gu;
/** `fingerprint` に入れてよい値: `createFindingFingerprint(…)` の結果、作った fingerprint の写し（`….fingerprint`）、型の注記（`string`）。 */
const ALLOWED_FINGERPRINT_VALUES: readonly RegExp[] = [/^createFindingFingerprint\s*\(/u, /^[\w$.?]*\.fingerprint$/u, /^string$/u];

/**
 * ARCH06: fingerprint の組み立てにあたる式（近似）。
 * - ハッシュの計算（`createHash(`、`.digest(`、`subtle.digest(`）
 * - `sha256` を含む文字列リテラル（`'sha256:'` の接頭辞など）
 * - `fingerprint` への代入で、値が上の許す形でないもの
 */
const findFingerprintConstructions = (source: ScannedSource): readonly string[] => [
  ...matchesOf(source.bare, [/(?<![\w$])createHash\s*\(/gu, /\.\s*digest\s*\(/gu]),
  ...source.literals.filter((literal) => /sha-?256/iu.test(literal)).map((literal) => `literal ${JSON.stringify(literal)}`),
  ...[...source.code.matchAll(FINGERPRINT_ASSIGNMENT_PATTERN)]
    .filter((match) => !ALLOWED_FINGERPRINT_VALUES.some((pattern) => pattern.test((match[1] ?? '').trim())))
    .map((match) => match[0].trim()),
];

/** ARCH07: `RULE_CATALOG` の宣言。 */
const findRuleCatalogDeclarations = (source: ScannedSource): readonly string[] =>
  matchesOf(source.bare, [/\b(?:const|let|var)\s+RULE_CATALOG\b/gu]);

/** ARCH07: `RULE_CATALOG` の宣言の、`freezeCatalog([…])` の配列の項目。 */
const findRuleCatalogEntries = (source: ScannedSource): readonly string[] => {
  const declaration = /\b(?:const|let|var)\s+RULE_CATALOG\b/u.exec(source.bare);
  if (declaration === null) {
    return [];
  }
  const rest = source.bare.slice(declaration.index);
  const [site] = findCallSites(rest, 'freezeCatalog');
  const [array] = site === undefined ? [] : splitTopLevelArguments(site.argumentText);
  if (array === undefined || !array.startsWith('[') || !array.endsWith(']')) {
    return [];
  }
  return splitTopLevelArguments(array.slice(1, -1));
};

/** ARCH07: page rule のファイルが公開する Rule の配列（`export const <NAME>_RULES`）の名前。 */
const findPageRuleArrayDeclarations = (source: ScannedSource): readonly string[] =>
  [...source.bare.matchAll(/\bexport\s+const\s+([A-Z][A-Z0-9_]*_RULES)\b/gu)].map((match) => match[1] ?? '');

/** ARCH07: page rule のファイル（`*-rules`。`cross-page-rules` を除く）の import。 */
const findPageRuleFileImports = (source: ScannedSource): readonly string[] =>
  importsMatching(source, /^(?!cross-page-rules$)[\w-]+-rules$/u);

/** ARCH07: `new RuleEngine({ … catalog … })`（Rule Engine に、RULE_CATALOG の代わりの一覧を渡す）。 */
const findRuleEngineCatalogOverrides = (source: ScannedSource): readonly string[] =>
  findCallSites(source.bare, 'RuleEngine')
    .filter((site) => /\bnew\s*$/u.test(source.bare.slice(Math.max(0, site.index - 10), site.index)))
    .filter((site) => /(?<![\w$.])catalog\b/u.test(site.argumentText))
    .map(() => 'new RuleEngine({ catalog })');

/** ARCH07: `evaluateCrossPageRules(…)` の呼び出しと、その引数の数（2つ目の引数は、評価する Rule の一覧の差し替え）。 */
const findCrossPageEvaluations = (source: ScannedSource): readonly string[] =>
  findCallSites(source.bare, 'evaluateCrossPageRules').map((site) => {
    const count = splitTopLevelArguments(site.argumentText).length;
    return `evaluateCrossPageRules(${count} ${count === 1 ? 'argument' : 'arguments'})`;
  });

/** ARCH07: Cross-page rule の定義（`category: 'CROSS_PAGE'`）。 */
const findCrossPageRuleDefinitions = (source: ScannedSource): readonly string[] =>
  matchesOf(source.code, [/\bcategory\s*:\s*(['"`])CROSS_PAGE\1/gu]);

/** ARCH07: Rule の評価の部品（Rule Engine、Rule の一覧、Cross-page の評価、Rule の `evaluate`）への参照。 */
const RULE_EVALUATION_IDENTIFIERS: readonly RegExp[] = [
  /(?<![\w$])(?:RuleEngine|evaluateCrossPageRules|materializeFindingDrafts|RULE_CATALOG|[A-Z][A-Z0-9_]*_RULES)(?![\w$])/gu,
  /\.\s*evaluate\s*\(/gu,
];
const findRuleEvaluationReferences = (source: ScannedSource): readonly string[] => [
  ...importsMatching(source, /^(?:rule-engine|rule-catalog|[\w-]+-rules)$/u),
  ...matchesOf(source.bare, RULE_EVALUATION_IDENTIFIERS),
];

/** ARCH08: `validateArtifact(…)` の呼び出し。 */
const findArtifactValidations = (source: ScannedSource): readonly string[] => callsOf(source, 'validateArtifact');

/** ARCH08: スキーマの検証の部品（Ajv）を直接使う式（`ajv` の import と、`Ajv` の参照）。 */
const findSchemaValidatorUses = (source: ScannedSource): readonly string[] => [
  // CCX-27（CC-074）: `require('ajv')` なども数える（禁じる検査なので、広げると強くなる側）。
  ...findModuleSpecifiers(source.code).filter((specifier) => /^ajv(?:$|[/-])/u.test(specifier)),
  ...matchesOf(source.bare, [/(?<![\w$])Ajv(?![\w$])/gu]),
];

/** ARCH08（Task 22 の T22d。T22R の I2）: 成果物のスキーマの検証の owner のモジュール（`…/schema-validator`。`control-schema-validator` は含まない）。 */
const SCHEMA_VALIDATOR_MODULE_SPECIFIER = /(?:^|\/)schema-validator(?:\.[cm]?[jt]s)?$/u;

/**
 * ARCH08（T22d）: スキーマの検証器の登録の部品（`createSchemaValidatorRegistry`）を呼べる参照（近似）。
 * - 識別子 `createSchemaValidatorRegistry`（`bare`。import、呼び出し、再 export、分割代入を含む）
 * - `src/core/schema-validator` のモジュールの全体を受け取る形。名前を書かずに、モジュールの全体から部品を引けるので数える。
 *   CCX-9（台帳の CC-054）: 全体を受け取る形は、`source-scan.ts` の `findModuleReferences` の `wholeModule`（`import * as`、`export *`、
 *   動的 import、`require`、`createRequire(…)(…)`、`getBuiltinModule`。テンプレートの指定子を含む）で取る。報告は、書いたままの形。
 */
const findSchemaValidatorRegistryReferences = (source: ScannedSource): readonly string[] => [
  ...matchesOf(source.bare, [/(?<![\w$])createSchemaValidatorRegistry(?![\w$])/gu]),
  ...findModuleReferences(source.code)
    .filter((reference) => reference.wholeModule && SCHEMA_VALIDATOR_MODULE_SPECIFIER.test(reference.specifier))
    .map((reference) => reference.text),
];

/**
 * ARCH08: ファイルへの書き込み（近似）。
 * - `writeFile`、`writeFileSync`、`appendFile(Sync)`、`createWriteStream`、`rename(Sync)`、`copyFile(Sync)`、`cp(Sync)` の呼び出し
 * - Playwright の、ファイルへの書き出し（`screenshot({ … path: … })`、`pdf({ … path: … })`、`saveAs(`）
 */
const FILE_WRITE_BARE_PATTERNS: readonly RegExp[] = [
  /(?<![\w$])(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|renameSync|rename|copyFileSync|copyFile|cpSync|cp)\s*\(/gu,
  /\.\s*saveAs\s*\(/gu,
];
const FILE_WRITE_CODE_PATTERNS: readonly RegExp[] = [/\.\s*(?:screenshot|pdf)\s*\(\s*\{[^}]*\bpath\s*:/gu];
const findFinalFileWrites = (source: ScannedSource): readonly string[] => [
  ...matchesOf(source.bare, FILE_WRITE_BARE_PATTERNS),
  ...matchesOf(source.code, FILE_WRITE_CODE_PATTERNS),
];

/**
 * DEF-038: Guard の付いた Passive の page を個別に閉じる関数。page を個別に閉じると、ページを離れるときの送信が Guard を通らずに
 * 出るので、production では呼ばない（テストの後片付けだけで使う）。Passive の page は、Context と一緒に閉じる。
 */
const INDIVIDUAL_PASSIVE_PAGE_CLOSE_FUNCTIONS = ['closePassivePage', 'closePassiveGuardedPage', 'closePassivePageBeforeDeadline'] as const;
// CCX-21（CC-049）: `closePassivePageBeforeDeadline` は消した。名前は一覧に残し、作り直して呼ぶことも止める。

/** `INDIVIDUAL_PASSIVE_PAGE_CLOSE_FUNCTIONS` の呼び出しを、`name(` の形で返す（定義は数えない）。 */
const findIndividualPassivePageCloses = (source: ScannedSource): readonly string[] =>
  INDIVIDUAL_PASSIVE_PAGE_CLOSE_FUNCTIONS.flatMap((name) => callsOf(source, name));

// `bare` の `open` の位置の開き括弧（`(` か `{`）に対応する閉じ括弧の位置は、`source-scan.ts` の `matchingBracket`（PRE42-CC 組 G）。

/**
 * `definition`（関数かメソッドの定義の始まりから、引数の開き括弧 `(` までに一致する正規表現）の本体の範囲（`{` から `}` まで）。
 * 定義が1つだけ見つからない場合は `null`（近似。引数の型の中の `{}` は、引数の括弧の対応で飛ばす）。
 */
const definitionBodyRange = (bare: string, definition: RegExp): { readonly start: number; readonly end: number } | null => {
  const matches = [...bare.matchAll(new RegExp(definition.source, 'gu'))];
  const [match] = matches;
  if (matches.length !== 1 || match === undefined) {
    return null;
  }
  const parametersEnd = matchingBracket(bare, match.index + match[0].length - 1);
  const start = parametersEnd < 0 ? -1 : bare.indexOf('{', parametersEnd);
  const end = start < 0 ? -1 : matchingBracket(bare, start);
  return end < 0 ? null : { start, end };
};

// ---------------------------------------------------------------------------------------------------------------
// 検出の関数の単体テスト（違反の例と、違反でない例）
// ---------------------------------------------------------------------------------------------------------------

const detects = (detector: (source: ScannedSource) => readonly string[], line: string): readonly string[] => detector(scanSource(line));

describe('source scanner', () => {
  it('separates comments and string literals, and keeps regular expression literals', () => {
    const scanned = scanSource([
      "const a = 'x // y'; // comment 'z'",
      'const b = /["\']\\/*/u.test(c); /* block',
      "loadConfig('q') */ const d = `t${e('f')}u`;",
      "await context.route('**/*', handler); writeFile(p);",
    ].join('\n'));
    expect(scanned.literals).toEqual(['x // y', 't', 'f', 'u', '**/*']);
    expect(scanned.code).not.toContain('comment');
    expect(scanned.code).not.toContain("loadConfig('q')");
    expect(scanned.code).toContain('/["\']\\/*/u');
    expect(scanned.bare).toContain("const a = '';");
    expect(scanned.bare).toContain("`${e('')}`");
    expect(scanned.bare).toContain('writeFile(p);');
    expect(scanned.code.split('\n')).toHaveLength(4);
  });

  it('finds calls, and ignores function and method definitions', () => {
    const bare = scanSource([
      'export function loadConfig(path) { return x; }',
      'class A { evaluate(input: I): R { return loadConfig(input); } }',
      'const c = await loadConfig<Config>(a, { b: f(1) });',
      'const d = loadConfigLater(a);',
    ].join('\n')).bare;
    expect(findCallSites(bare, 'loadConfig').map((site) => site.argumentText)).toEqual(['input', 'a, { b: f(1) }']);
    expect(findCallSites(bare, 'evaluate')).toEqual([]);
    expect(splitTopLevelArguments('a, { b: f(1, 2) }, [c, d]')).toEqual(['a', '{ b: f(1, 2) }', '[c, d]']);
    expect(countIdentifier(bare, 'loadConfig')).toBe(3);
  });
});

describe('GATE-ARCH02〜08 detectors', () => {
  it('ARCH02: detect calls and imports of loadConfig', () => {
    for (const line of ['const c = await loadConfig(path, overrides);', 'const c = await config.loadConfig();']) {
      expect(detects(findLoadConfigCalls, line), line).toHaveLength(1);
    }
    for (const line of ['// loadConfig(path)', '/** `loadConfig` で検証済み */', "const t = 'loadConfig(x)';", 'export const loadConfig = async (path) => x;']) {
      expect(detects(findLoadConfigCalls, line), line).toHaveLength(0);
    }
    expect(detects(findLoadConfigImports, "import { loadConfig } from '../config/load-config.js';")).toHaveLength(1);
    expect(detects(findLoadConfigImports, "import type { AuditConfig } from '../config/types.js';")).toHaveLength(0);
    // CCX-27（CC-074）: import の文のほかの読み込み方も数える。
    expect(detects(findLoadConfigImports, "const config = require('../config/load-config.js');")).toHaveLength(1);
    expect(detects(findLoadConfigImports, "const load = createRequire(import.meta.url); load('../config/load-config.js');")).toHaveLength(1);
  });

  it('ARCH03: detect anchor and href extraction, and references to the link discovery', () => {
    for (const line of [
      "const links = await page.locator('a[href]').evaluateAll(f);",
      'const href = element.getAttribute("href");',
      'const all = document.links;',
      "const anchors = document.getElementsByTagName('a');",
      "const anchors = document.querySelectorAll('a');",
      'const anchor = element as HTMLAnchorElement;',
    ]) {
      expect(detects(findLinkExtractions, line), line).toHaveLength(1);
    }
    for (const line of [
      "const title = element.getAttribute('title');",
      '// a[href] の要素',
      "const links = payload.links;",
      "const b = document.querySelectorAll('button');",
      '`<a href="${x}">`',
    ]) {
      expect(detects(findLinkExtractions, line), line).toHaveLength(0);
    }
    for (const line of ["import { discoverLinks } from '../crawl/discover-links.js';", 'const l = await collectors.discoverLinks(page);', 'const f = discoverLinks;']) {
      expect(detects(findLinkDiscoveryReferences, line), line).not.toHaveLength(0);
    }
    expect(detects(findLinkDiscoveryReferences, '// discoverLinks()')).toHaveLength(0);
    expect(readsLinkEvidence(scanSource("viewportEvidenceOfType(result, 'link', ['desktop']).flatMap(({ payload }) => payload.links)"))).toBe(true);
    expect(readsLinkEvidence(scanSource("viewportEvidenceOfType(result, 'dom', ['desktop'])"))).toBe(false);
  });

  it('ARCH04: detect URL normalization and admission outside the owners', () => {
    for (const line of [
      "url.hash = '';",
      'parsed.search = query.toString();',
      "url.searchParams.delete('utm_source');",
      'const q = new URLSearchParams();',
      'const origin = `${url.protocol}//${url.host}`;',
      "const origin = url.protocol + '//' + url.host;",
      'const key = `${url.origin}${url.pathname}`;',
      "const withoutFragment = raw.split('#')[0];",
      "const withoutFragment = raw.replace(/#.*$/u, '');",
      'const host = url.hostname.toLowerCase();',
    ]) {
      expect(detects(findUrlNormalizations, line), line).toHaveLength(1);
    }
    for (const line of [
      'if (url.hash === expected) {}',
      'const parsed = new URL(raw);',
      'const text = `${url.pathname}`;',
      "// url.hash = '';",
      "const entries = [...url.searchParams.entries()];",
      "const a = raw.split(',');",
    ]) {
      expect(detects(findUrlNormalizations, line), line).toHaveLength(0);
    }
    for (const line of [
      'if (allowedOrigins.has(url.origin)) {}',
      'return origins.includes(origin);',
      'return new URL(a).origin === new URL(b).origin;',
      'if (parsed.origin !== expected) {}',
      'if (expected === parsed.origin) {}',
      // R18 の M1: 引数が式や呼び出しでも、`origin` を含めば検出する。
      'if (allowedOrigins.has(new URL(url).origin)) {}',
      'if (allowedOrigins.has(originOf(url))) {}',
      'return origins.includes(parsed?.origin ?? fallback);',
      'return allowed?.has(canonicalOrigin(new URL(raw)));',
      'return allowedOrigins.has(\n  new URL(url).origin,\n);',
    ]) {
      expect(detects(findUrlAdmissions, line), line).toHaveLength(1);
    }
    expect(detects(findUrlAdmissions, 'if (allowedOrigins.has(new URL(url).origin)) {}')).toEqual(['.has(new URL(url).origin)']);
    expect(detects(findUrlAdmissions, 'return allowedOrigins.has(\n  new URL(url).origin,\n);')).toEqual(['.has(new URL(url).origin,)']);
    for (const line of [
      'const admission = classifyUrl(url, policy);',
      'const origin = new URL(raw).origin;',
      "if (origin === 'null') {}",
      'set.has(url.href);',
      '// allowedOrigins.has(url.origin)',
      '// allowedOrigins.has(new URL(url).origin)',
      "const text = 'allowedOrigins.has(originOf(url))';",
      'visited.has(normalizeUrl(url, base, allowed));',
      'if (has(origin)) {}',
      'class OriginSet { has(origin: string): boolean { return true; } }',
    ]) {
      expect(detects(findUrlAdmissions, line), line).toHaveLength(0);
    }
  });

  it('ARCH05: detect calls of deriveRunStatus and other decisions of the Run Status', () => {
    expect(detects(findRunStatusDerivations, 'runStatus: deriveRunStatus(statusInput),')).toHaveLength(1);
    expect(detects(findRunStatusDerivations, 'export const deriveRunStatus = (input: RunStatusInput): RunStatus => {')).toHaveLength(0);
    for (const line of [
      "const run = { runStatus: 'PARTIAL' };",
      "run.runStatus = 'FAILED';",
      "const summary = { runStatus: failed ? 'FAILED' : status };",
      'const summary = { runStatus: status };',
      'const pick = (input: X): RunStatus => input.value;',
      'function pick(input: X): RunStatus { return x; }',
      "const status = 'COMPLETE' as RunStatus;",
      "const status = 'COMPLETE' satisfies RunStatus;",
    ]) {
      expect(detects(findRunStatusDecisions, line), line).toHaveLength(1);
    }
    for (const line of [
      'runStatus: deriveRunStatus(statusInput),',
      'runStatus: run.runStatus,',
      'readonly runStatus: RunStatus;',
      "runStatus: 'Run の状態',",
      'if (run.runStatus === status) {}',
      'const exit = (status: RunStatus): number => 1;',
      "// runStatus: 'FAILED'",
    ]) {
      expect(detects(findRunStatusDecisions, line), line).toHaveLength(0);
    }
  });

  it('ARCH06: detect calls of createFindingFingerprint and other SHA-256 fingerprints', () => {
    expect(detects(findFingerprintCreations, 'fingerprint: createFindingFingerprint({ ruleId }),')).toHaveLength(1);
    expect(detects(findFingerprintCreations, 'export const createFindingFingerprint = (input: X): string => {')).toHaveLength(0);
    for (const line of [
      "const h = createHash('sha1');",
      "const digest = await crypto.subtle.digest('SHA-1', bytes);",
      'const hex = hash.digest(encoding);',
      "const prefix = 'sha256:';",
      "const finding = { fingerprint: `x:${id}` };",
      'finding.fingerprint = hashOf(draft);',
    ]) {
      expect(detects(findFingerprintConstructions, line), line).not.toHaveLength(0);
    }
    for (const line of [
      'fingerprint: createFindingFingerprint({ ruleId }),',
      'fingerprint: finding.fingerprint,',
      'readonly fingerprint: string;',
      "// createHash('sha256')",
      'textFingerprint: createSha256Fingerprint(text),',
      "import { randomUUID } from 'node:crypto';",
    ]) {
      expect(detects(findFingerprintConstructions, line), line).toHaveLength(0);
    }
  });

  it('ARCH07: detect the rule registry, page rule imports, rule engine overrides and cross-page evaluation', () => {
    const catalog = scanSource([
      'export const RULE_CATALOG: readonly AuditRule[] = freezeCatalog([',
      '  ...TECHNICAL_RULES,',
      '  ...LAYOUT_RULES,',
      '  ...TECHNICAL_RULES,',
      ']);',
    ].join('\n'));
    expect(findRuleCatalogDeclarations(catalog)).toHaveLength(1);
    expect(findRuleCatalogEntries(catalog)).toEqual(['...TECHNICAL_RULES', '...LAYOUT_RULES', '...TECHNICAL_RULES']);
    expect(detects(findRuleCatalogDeclarations, 'const rules = RULE_CATALOG;')).toHaveLength(0);
    expect(detects(findPageRuleArrayDeclarations, 'export const LAYOUT_RULES: readonly AuditRule[] = Object.freeze([')).toEqual(['LAYOUT_RULES']);
    expect(detects(findPageRuleArrayDeclarations, 'const LOCAL_RULES = [];')).toEqual([]);
    for (const line of ["import { LAYOUT_RULES } from './layout-rules.js';", "import { SAFETY_RULES } from '../audit/safety-rules.js';"]) {
      expect(detects(findPageRuleFileImports, line), line).toHaveLength(1);
    }
    for (const line of ["import { evaluateCrossPageRules } from '../audit/cross-page-rules.js';", "import { evidenceOfType } from './rule-helpers.js';", "import type { AuditRule } from './rule.js';"]) {
      expect(detects(findPageRuleFileImports, line), line).toHaveLength(0);
    }
    expect(detects(findRuleEngineCatalogOverrides, 'new RuleEngine({ targetId, catalog: rules })')).toHaveLength(1);
    expect(detects(findRuleEngineCatalogOverrides, 'new RuleEngine({ targetId, catalog })')).toHaveLength(1);
    expect(detects(findRuleEngineCatalogOverrides, 'new RuleEngine({ targetId: config.target.id, firstFindingSequence })')).toHaveLength(0);
    expect(detects(findCrossPageEvaluations, 'const r = evaluateCrossPageRules({ pages, evidence });')).toEqual(['evaluateCrossPageRules(1 argument)']);
    expect(detects(findCrossPageEvaluations, 'const r = evaluateCrossPageRules(input, rules);')).toEqual(['evaluateCrossPageRules(2 arguments)']);
    expect(detects(findCrossPageEvaluations, 'export const evaluateCrossPageRules = (input, rules = CROSS_PAGE_RULES) => x;')).toEqual([]);
    expect(detects(findCrossPageRuleDefinitions, "{ ruleId: 'X', version: 1, category: 'CROSS_PAGE', severity: 'WARN' }")).toHaveLength(1);
    expect(detects(findCrossPageRuleDefinitions, "const categories = ['CROSS_PAGE'];")).toHaveLength(0);
    for (const line of [
      "import { RuleEngine } from '../audit/rule-engine.js';",
      "import { RULE_CATALOG } from '../audit/rule-catalog.js';",
      "import { evaluateCrossPageRules } from '../audit/cross-page-rules.js';",
      "import { TECHNICAL_RULES } from '../audit/technical-rules.js';",
      'const r = rule.evaluate(input);',
      'const all = CROSS_PAGE_RULES.length;',
    ]) {
      expect(detects(findRuleEvaluationReferences, line), line).not.toHaveLength(0);
    }
    for (const line of [
      "import { evidenceOfType } from '../audit/rule-helpers.js';",
      "import { distinctSorted } from '../audit/rule-helpers.js';",
      '// RuleEngine',
      "const label = 'RULE_CATALOG';",
    ]) {
      expect(detects(findRuleEvaluationReferences, line), line).toHaveLength(0);
    }
  });

  it('ARCH08: detect artifact validation, direct schema validation and file writes', () => {
    expect(detects(findArtifactValidations, 'const result = await validateArtifact(schema, value);')).toHaveLength(1);
    expect(detects(findArtifactValidations, 'export const validateArtifact = async (name, value) => x;')).toHaveLength(0);
    for (const line of ["import { Ajv } from 'ajv';", "import addFormats from 'ajv-formats';", 'const ajv = new Ajv({ strict: true });']) {
      expect(detects(findSchemaValidatorUses, line), line).not.toHaveLength(0);
    }
    expect(detects(findSchemaValidatorUses, "import { validateArtifact } from '../core/schema-validator.js';")).toHaveLength(0);
    for (const line of [
      'await writeFile(path, data);',
      'writeFileSync(path, data);',
      'await fs.rename(from, to);',
      'await appendFile(path, data);',
      'const stream = createWriteStream(path);',
      'await copyFile(from, to);',
      "await page.screenshot({ path: out, type: 'png' });",
      'await download.saveAs(path);',
    ]) {
      expect(detects(findFinalFileWrites, line), line).toHaveLength(1);
    }
    for (const line of [
      'await writeFileAtomically(path, data);',
      'const text = await readFile(path);',
      '// await writeFile(path, data);',
      "const label = 'writeFile(path)';",
      'const shot = await page.screenshot();',
      'await stream.write(text);',
    ]) {
      expect(detects(findFinalFileWrites, line), line).toHaveLength(0);
    }
  });

  it('ARCH08 (T22d): detect references that can call createSchemaValidatorRegistry', () => {
    for (const line of [
      "import { createSchemaValidatorRegistry } from '../core/schema-validator.js';",
      "import { createSchemaValidatorRegistry as create } from '../core/schema-validator.js';",
      "export { createSchemaValidatorRegistry } from '../core/schema-validator.js';",
      'const registry = createSchemaValidatorRegistry(schemas);',
      "const { createSchemaValidatorRegistry: create } = await import('../core/schema-validator.js');",
      "import * as validators from '../core/schema-validator.js';",
      "export * from '../core/schema-validator.js';",
      "export * as validators from '../core/schema-validator';",
      "const validators = await import('../core/schema-validator.js');",
      "const validators = require('./schema-validator.js');",
    ]) {
      expect(detects(findSchemaValidatorRegistryReferences, line), line).not.toHaveLength(0);
    }
    for (const line of [
      "import { validateArtifact } from '../core/schema-validator.js';",
      "import type { ArtifactSchemaName } from './schema-validator.js';",
      "import { validateControlDocument } from './control-schema-validator.js';",
      "import * as control from './control-schema-validator.js';",
      '// const registry = createSchemaValidatorRegistry(schemas);',
      "const label = 'createSchemaValidatorRegistry';",
      'const registry = createSchemaValidatorRegistryFor(schemas);',
    ]) {
      expect(detects(findSchemaValidatorRegistryReferences, line), line).toHaveLength(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 持ち主（owner）と除外
// ---------------------------------------------------------------------------------------------------------------

/** GATE の検出の1件。 */
interface Detection {
  readonly path: string;
  readonly match: string;
}

/** 除外の単位（Gate と、その中の確認）。 */
type ExclusionScope =
  | 'ARCH02'
  | 'ARCH03-extraction'
  | 'ARCH03-discovery'
  | 'ARCH04'
  | 'ARCH05'
  | 'ARCH06'
  | 'ARCH07-registry'
  | 'ARCH07-cross-page'
  | 'ARCH07-reporter'
  | 'ARCH08';

/**
 * 除外の一覧（GATE-ARCH02〜08 の除外は、ここに1か所だけ置く）。値は、除外の理由。
 * - 鍵が `<ファイル>` の場合は、そのファイルの検出をすべて除く（ファイルがあることを確かめる）。
 * - 鍵が `<ファイル>: <検出した式>` の場合は、その式の検出だけを除く（除外が使われていること、つまり古くなっていないことを確かめる）。
 */
const EXCLUSIONS: Readonly<Record<ExclusionScope, ReadonlyMap<string, string>>> = {
  ARCH02: new Map([
    ['src/config/load-config.ts', '`loadConfig` の定義の場所（Effective configuration の owner。呼び出し元ではない）'],
    // T24d（Task 24 の設計書 4.2）: 監査のワーカーは、CLI と同じ監査の入口（画面から始めた監査を動かす）。設定の意味の owner は
    // `load-config.ts` のまま。上書きは、CLI の `--headless` に当たるもの（`WORKER_CONFIG_OVERRIDES`）だけ。
    // T25d: ワーカーの入口の組み立てを `audit-worker-process.ts` に移した（入口 `audit-worker.ts` は、それを呼ぶだけ）。
    [
      'src/worker/audit-worker-process.ts: ../config/load-config.js',
      'ワーカーの入口が、CLI と同じ `loadConfig` を、ワーカーの流れに渡す（Task 24 の設計書 4.2。設定の owner は変えない）',
    ],
    [
      'src/worker/audit-worker-session.ts: loadConfig(',
      'ワーカーの流れが、入口から渡された `loadConfig` を、検証した `START` のパスと `--headless` に当たる上書きだけで呼ぶ（Task 24 の設計書 4.2）',
    ],
    // FM-2（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 2.2）: テストだけの口（`hideJobBrowser`）で、ワーカーの流れに渡す `loadConfig` を、
    // CLI の `--headless` と同じ上書き（`HEADLESS_CONFIG_OVERRIDES`）だけで呼ぶ形に包む。設定の owner は変えない。
    [
      'src/worker/audit-worker-process.ts: loadConfig(',
      'ワーカーの入口の組み立てが、テストだけの口で、`loadConfig` を `--headless` に当たる上書きだけで呼ぶ形に包む（FM-2。ジョブのブラウザを今どおり headless にする）',
    ],
  ]),
  'ARCH03-extraction': new Map([
    [
      "src/evidence/dom-collector.ts: getAttribute('href')",
      '`<link rel="canonical">` の href を、DOM の Evidence（canonicalUrl）として読む。anchor のリンクの抽出ではない',
    ],
    [
      "src/interaction/discover-candidates.ts: getAttribute('href')",
      'Interaction の候補の Evidence（hrefKind の判定の入力）として読む。クロールのリンクの抽出ではない',
    ],
    [
      'src/interaction/layout-frame-read.ts: a[href',
      'REV-SD の M-4: 共通の枠の部分の構造の鍵に、枠の中のリンクの path の型の集合を入れるために読む（FRET で submission-probe.ts から共通の読み取りへ移した）。クロールのリンクの抽出ではない',
    ],
    [
      'src/browser/in-page-readers.ts: a[href',
      'SD-1: 押す要素の祖先のリンクの移る先を、操作の前の判定（削除の語）の入力として読む。クロールのリンクの抽出ではない',
    ],
    [
      'src/evidence/layout-collector.ts: a[href',
      'レイアウトの要素の種類（link）の分類と、大きさ0の操作できる要素の判定のセレクタ。href の値を読まない',
    ],
    [
      'src/core/key-actions.ts: a[href',
      'BS-2: 主要な行動の候補を選ぶ前の、押せる要素のセレクタ（layout の読み取りが使う）。クロールのリンクの抽出ではない',
    ],
    [
      'src/evidence/layout-collector.ts: HTMLAnchorElement',
      'BS-2: 押せる要素の行き先の scheme とホストだけを、主要な行動の候補の種類の判定の入力として読む（行き先の値は記録しない）。クロールのリンクの抽出ではない',
    ],
  ]),
  'ARCH03-discovery': new Map([
    // T27d（Task 27 の設計書 4.2、T27d の指示書の「リンクの抽出（`discoverLinks`）を使って」）: 発見のジョブは、監査の Page Auditor を通らずに
    // 管理画面を巡回する（今の監査の流れに手を入れないため。設計書 3 章）。リンクの抽出は、唯一の入口 `discoverLinks` を同じページで 1 回だけ
    // 呼ぶ（抽出を書き写さない。Link の Evidence は作らない）。
    [
      'src/worker/discovery-run.ts',
      '発見のジョブの巡回（Task 27 の設計書 3 章、4.2）が、リンクの抽出の唯一の入口 `discoverLinks` を、発見と同じページで 1 回だけ呼ぶ',
    ],
    // Q36: 本物の監査の読み込みの口（RB-10。Page Auditor から `src/browser/playwright/` へ移した adapter）は、Page Auditor が渡す collector の
    // `discoverLinks` を page に結ぶだけ。呼ぶのは Page Auditor（`view.discoverLinks`）。
    [
      'src/browser/playwright/audit-load-ports.ts: discoverLinks',
      '監査の読み込みの口の adapter が、Page Auditor の渡す collector の `discoverLinks` を page に結ぶ（呼ぶのは Page Auditor）',
    ],
    // Q37: Page Auditor の口の型（Page Auditor から分けた型だけのファイル）。`typeof discoverLinks` で collector と口の形を書くだけで、呼ばない。
    [
      'src/orchestration/page-audit/audit-ports.ts',
      'Page Auditor の口の型が、collector と口の形を `typeof discoverLinks` で書く（型だけ。呼ぶのは Page Auditor）',
    ],
  ]),
  ARCH04: new Map([
    [
      'src/safety/request-policy.ts: .has(candidate.origin)',
      'Passive HTTP の遮断の判定（SSOT Owner Matrix の Passive HTTP authority の owner）。許可 Origin の正規化は `canonicalizeAllowedOrigins` に委ねている',
    ],
    [
      'src/config/validate-config.ts: .has(startUrl.origin)',
      '設定の値どうしの整合の検証（開始の URL の Origin が許可 Origin に含まれるか）。許可 Origin の正規化は `canonicalizeAllowedOrigins` に委ね、開始の URL の受け入れの判定そのものは PREFLIGHT が `classifyUrl` で行う',
    ],
    [
      'src/orchestration/site-metadata.ts: .origin !==',
      '引数が Origin の直列化であるかの入力の検証。取得する URL の受け入れの判定は、直後に `classifyUrl` で行う',
    ],
    [
      'src/evidence/performance-collector.ts: .origin ===',
      'Resource Timing の大きさが、別 Origin のために隠されたかの判定（ブラウザの same-origin の規則）。URL の受け入れではない',
    ],
    // AUD-7: 誤りの応答の文脈の印（承認したサービスの Origin への要求の応答か）。記録の事実で、URL の受け入れではない（要求を通すかは Guard が決める）。
    [
      'src/evidence/network-collector.ts: .has(new URL(url).origin)',
      '誤りの応答の文脈の Evidence（承認したサービスの Origin の応答か）。URL の受け入れではない',
    ],
    [
      'src/interaction/discover-candidates.ts: .origin ===',
      'Interaction の候補の hrefKind（文書と同じ Origin か）の Evidence。Interaction の受け入れの owner は `src/safety/interaction-policy.ts`',
    ],
    // T27e（Task 27 の設計書 4.5、3 章の「READ は URL を組み立てて GET で読む」）: READ の URL は、候補の送信先（Origin と path）に、定義の送る値だけを
    // form の GET と同じ符号化で付けて組み立てる（巡回の正規化 `normalizeUrl` は通さない、と設計書が決めている）。組み立てた URL の受け入れは、
    // 読み込む前にワーカーが要求の判定の owner（`classifyPassiveRequest`）で行う（`src/worker/read-check-run.ts` の `isReadUrlAllowed`）。
    [
      'src/discovery/read-check-evaluation.ts: .pathname =',
      'READ の URL の組み立て（候補の送信先の path を置く。設計書 4.5。巡回の正規化を通さない）。受け入れは `classifyPassiveRequest`',
    ],
    [
      'src/discovery/read-check-evaluation.ts: new URLSearchParams(',
      'READ の URL の組み立て（定義の送る値を、form の GET と同じ符号化で付ける。設計書 4.5）。受け入れは `classifyPassiveRequest`',
    ],
    [
      'src/discovery/read-check-evaluation.ts: .origin}${url.pathname',
      'READ の URL の組み立て（Origin と path と、送る値だけの query をつなぐ。設計書 4.5）。受け入れは `classifyPassiveRequest`',
    ],
    [
      'src/discovery/read-check-evaluation.ts: .origin !==',
      'READ の URL の組み立てで、送信先の path が Origin を変えない（`//` で始まる path など）かの入力の検証。受け入れの判定ではない',
    ],
    [
      'src/discovery/read-check-evaluation.ts: !== action.origin',
      'READ の URL の組み立てで、送信先の path が Origin を変えない（`//` で始まる path など）かの入力の検証。受け入れの判定ではない',
    ],
    [
      'src/audit/technical-rules.ts: .origin ===',
      '`normalizeUrl` が受け入れなかったリンク（正規化した URL がなく、`classifyUrl` にかけられない）を、ページと同じ Origin かで内部とみなす Rule の判定。page rule の入力には許可 Origin がない',
    ],
  ]),
  ARCH05: new Map([
    // T24d（Task 24 の設計書 4.3）: IPC の契約は、中核の結果の Run Status を写すだけで、決めない。`null` は Run Status を持たない結果の種類。
    [
      'src/control/worker-protocol.ts: runStatus: RunStatus | null',
      'IPC の契約の型の注記（Run Status を持たない結果の種類では null）。Run Status を決めない',
    ],
    [
      'src/worker/audit-worker-session.ts: runStatus: null',
      'Run Status を持たない結果の種類（RUN_ACTIVE、VERSION_MISMATCH、RESUME_UNAVAILABLE）の IPC の写し。Run Status を決めない',
    ],
    // T27d（Task 27 の設計書の変更履歴「Blocker: T27d」の行）: 発見のジョブは監査の Run（`run.json`）を作らない。発見の Run Status の owner は
    // `src/discovery/discovery-result.ts` の `discoveryRunStatusOf`。Run のディレクトリを作れなかったときだけ、監査の
    // `RUN_DIRECTORY_UNAVAILABLE`（`deriveRunStatus` が `FAILED` と導く）と同じ値を、結果の型の値として返す。
    // T27e: Run のディレクトリとロックの部品を、READ の確かめのジョブと共有するために `worker-run-session.ts` に切り出した（振る舞いは同じ）。
    [
      "src/worker/worker-run-session.ts: runStatus: 'FAILED'",
      '発見と READ の確かめのジョブの、Run のディレクトリを作れなかった結果（監査の RUN_DIRECTORY_UNAVAILABLE と同じ FAILED）。監査の Run の Run Status は決めない',
    ],
    // A-06: 操作さがし・READ の確かめ・入口の確かめの終わり方の Run Status への写しは、ジョブの終わり方の owner `src/core/job-end-reasons.ts` の
    // `jobRunStatusOf` の 1 か所（終わり方の種類と、ジョブが渡す数を Run Status の入力に写す）。
    [
      'src/core/job-end-reasons.ts: deriveRunStatus(',
      'ジョブの Run Status は、終わり方の種類とジョブの数を Run Status の入力に写して、唯一の判定 `deriveRunStatus` に任せる（判定を書き写さない）',
    ],
    [
      'src/core/job-end-reasons.ts: ): RunStatus =>',
      '`jobRunStatusOf` は、`deriveRunStatus` の結果をそのまま返す（入力を写すだけ。判定はしない）',
    ],
    [
      'src/discovery/discovery-result.ts: ): RunStatus =>',
      '`discoveryRunStatusOf` は、`jobRunStatusOf`（`deriveRunStatus` に任せる）の結果をそのまま返す（数を渡すだけ。判定はしない）',
    ],
    [
      'src/worker/discovery-run.ts: runStatus: discoveryRunStatusOf(crawled',
      '成果物 discovery.json の Run Status に、`deriveRunStatus` に任せた `discoveryRunStatusOf` の結果を入れる（判定はしない）',
    ],
    // T27e（Task 27 の設計書 4.5）: READ の確かめのジョブも監査の Run（`run.json`）を作らない。READ の確かめの Run Status の owner は
    // `src/discovery/read-check-evaluation.ts` の `readEvidenceRunStatusOf`（事実を `deriveRunStatus` の入力に写すだけ）。
    [
      'src/discovery/read-check-evaluation.ts: ): RunStatus =>',
      '`readEvidenceRunStatusOf` は、`jobRunStatusOf`（`deriveRunStatus` に任せる）の結果をそのまま返す（数を渡すだけ。判定はしない）',
    ],
    // T30f（Task 30 の設計書 3 章の「記録」）: 書き込みのジョブも監査の Run（`run.json`）を作らない。書き込みの Run Status は、書き込みの流れの
    // `writeRunStatusOf`（事実を `deriveRunStatus` の入力に写すだけ）。
    [
      'src/worker/write-create-run.ts: deriveRunStatus(',
      '書き込みの Run Status は、事実を Run Status の入力に写して、唯一の判定 `deriveRunStatus` に任せる（判定を書き写さない）',
    ],
    [
      'src/worker/write-create-run.ts: ): RunStatus =>',
      '`writeRunStatusOf` は、`deriveRunStatus` の結果をそのまま返す（入力を写すだけ。判定はしない）',
    ],
    // T43c（Task 43 の設計書 4.3）: 入口の確かめのジョブも監査の Run（`run.json`）を作らない。入口の確かめの Run Status の owner は
    // `src/control/entry-check.ts` の `entryCheckRunStatusOf`（終わり方を `deriveRunStatus` の入力に写すだけ）。
    [
      'src/control/entry-check.ts: ): RunStatus =>',
      '`entryCheckRunStatusOf` は、`jobRunStatusOf`（`deriveRunStatus` に任せる）の結果をそのまま返す（数を渡すだけ。判定はしない）',
    ],
    [
      'src/worker/entry-check-run.ts: runStatus = entryCheckRunStatusOf(visit.endReason',
      '成果物 entry-check.json の Run Status に、`deriveRunStatus` に任せた `entryCheckRunStatusOf` の結果を入れる（判定はしない）',
    ],
    [
      'src/worker/write-create-run.ts: runStatus = writeRunStatusOf(outcome.result',
      '書き込みのジョブの結果の Run Status に、`deriveRunStatus` に任せた `writeRunStatusOf` の結果を入れる（判定はしない）',
    ],
    [
      'src/worker/read-check-run.ts: runStatus: readEvidenceRunStatusOf(base',
      '成果物 read-evidence.json の Run Status に、`deriveRunStatus` に任せた `readEvidenceRunStatusOf` の結果を入れる（判定はしない）',
    ],
  ]),
  ARCH06: new Map([
    // T24h-1 の M3: IPC の契約が、ターゲット JSON のファイルの内容の SHA-256 を求める（親の検証とワーカーの読み込みの間に、設定が変わって
    // いないことの確かめ）。Finding の fingerprint ではない（Finding の fingerprint の owner は `createFindingFingerprint` のまま）。
    // SHA-256 の計算は、CCX-11（CC-059）で `src/core/ids.ts` の `sha256HexOfBytes`・`sha256HexOfText` に移したので、計算の除外はもうない。
    ['src/control/worker-protocol.ts: literal "/targetConfigSha256 must match "', '`START` の項目の名前（`targetConfigSha256`）を含む、英語の検証の誤りの文'],
    // T25d: 同じ方式で、認証の設定の文書と許可 Origin の SHA-256（`workerAuthenticationDigestOf`）を求める。Finding の fingerprint ではない。
    [
      'src/control/worker-protocol.ts: literal "/authentication/authenticationSha256 must match "',
      '`START` の項目の名前（`authenticationSha256`）を含む、英語の検証の誤りの文',
    ],
  ]),
  'ARCH07-registry': new Map([
    [
      'src/audit/cross-page-rules.ts: RULE_CATALOG',
      'Cross-page rule の ruleId が page rule と重ならないかを、`freezeCatalog(rules, RULE_CATALOG)` で検査するために読むだけ。page rule を評価しない',
    ],
  ]),
  'ARCH07-cross-page': new Map(),
  'ARCH07-reporter': new Map([
    // OP-R2（PL 設計書 14 章。UI の SSOT の決まり「Finding の文言は Rule が持つ」）: 報告の本文に出すやさしい文の持ち主は Rule の定義なので、表示用モデルが、
    // Finding の ruleId から Rule の定義の文を引く `rulePlainMessageOf` を import する（Rule を評価しない。評価の部品の名前と `.evaluate(` の検出は、そのまま効く）。
    [
      'src/report/view-model.ts: ../audit/cross-page-rules.js',
      '表示用モデルが、Rule の定義のやさしい文を ruleId で引くだけ（`rulePlainMessageOf`）。Rule を評価しない',
    ],
  ]),
  ARCH08: new Map([
    [
      'src/evidence/screenshot-collector.ts: .screenshot({ path:',
      'スクリーンショットの PNG は、collector が Evidence の取得として直接書く（最終の JSON・HTML・バンドルの書き出しではない。設計書 4.4）',
    ],
    [
      'src/orchestration/preflight.ts: writeFile(',
      'PREFLIGHT が、出力先に書けるかを、空の一時ファイルを新しく作ってすぐ消して確かめる（artifact ではない）',
    ],
    [
      'src/browser/chromium-launch.ts: writeFile(',
      'EL-12: 起動の部品が、OS の一時のフォルダに作った使い捨ての Chromium のプロファイルに、外部のアプリの起動を止める Preferences を書く（artifact ではない）',
    ],
    // T26a（Task 26 の設計書 4.1）: 資格情報のファイル（`local/secrets/`。Run の artifact ではない）の唯一の owner が、一時のファイルに書いて
    // fsync してから rename する。境界は `tests/architecture/credential-boundary.test.ts`。
    // T27d（Task 27 の設計書の変更履歴「T27b・T27c の報告と T27d の前の判断」の (3)、「Blocker: T27d」の行）: ジョブの管理（親）が、ワーカーが
    // ArtifactWriter で書いた `discovery.json` を読み、成果物のスキーマの検証の owner（`validateArtifact`）で確かめてから、索引を更新する。
    // `src/control/` は ArtifactWriter（`src/report/`。`src/safety/` を読み込む）を import できない（`control-boundary.test.ts` の (b)）ので、
    // 検証の関数そのものを呼ぶ。検証器は作らない（Ajv は使わない）。Q39（D-04）: 読む所をジョブの管理の結果の読み取りの部品へ移した。
    [
      'src/control/job/manager/job-results.ts: validateArtifact(',
      '発見のジョブの終わりに、ワーカーの書いた discovery.json を、成果物のスキーマで確かめる（Task 27 の設計書の変更履歴「Blocker: T27d」）',
    ],
    // T32g（Task 32 の設計書 4.1 の「親の確かめと画面の配布」）: ジョブの管理（親）が、書き込みのジョブの締めで、ワーカーが ArtifactWriter で
    // 書いた書き込みの報告の 2 つの JSON を、成果物のスキーマの検証の owner で確かめる（上の T27d と同じ理由。検証器は作らない）。書かない。
    [
      'src/control/job/write-report-check.ts: validateArtifact(',
      '書き込みのジョブの締めに、ワーカーの書いた action-evidence.json と approval-summary.json を、成果物のスキーマで確かめる（Task 32 の設計書 4.1）',
    ],
    // DBG-1（設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.2）: 測りの記録の共通部品が、入のときだけ Run のフォルダの
    // `debug-timing.jsonl` に、ためた行をまとめて足す（成果物ではない。バンドルと報告には入れない。既定は切で書かない）。
    // SWAP-1（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 2 章）: 組み立てた版の置き場の、空の「使用中の印」。
    [
      'src/core/build-versions.ts: writeFileSync(',
      '組み立ての片付けに使っている版を消させないための、空の印のファイルを、版の置き場（`builds/in-use/`。Run の外）に置く（artifact ではない。SWAP-1）',
    ],
    [
      'src/core/debug-timing.ts: appendFile(',
      '測りの記録（入のときだけ。成果物・バンドル・報告ではない開発者向けの記録）を、Run のフォルダの 1 つのファイルにまとめて足す（DBG-1）',
    ],
    [
      'src/control/credentials/credential-store.ts: writeFile(',
      '資格情報のファイルの置き換え（一時のファイルの `FileHandle.writeFile`）。最終の JSON・HTML・バンドルの書き出しではない（Task 26 の設計書 4.1）',
    ],
  ]),
};

const detectionKey = ({ path, match }: Detection): string => `${path}: ${match}`;

/** `files` の検出から、`gate` の除外を除いたもの（`<ファイル>: <検出した式>` の形）。あわせて、除外が古くなっていないことを確かめる。 */
const violationsAfterExclusions = (gate: ExclusionScope, detections: readonly Detection[]): readonly string[] => {
  const exclusions = EXCLUSIONS[gate];
  for (const key of exclusions.keys()) {
    const isFileKey = !key.includes(': ');
    const used = isFileKey
      ? SOURCE_FILES.some((file) => file.path === key)
      : detections.some((detection) => detectionKey(detection) === key);
    expect(used, `${gate} の除外が古くなっている: ${key}`).toBe(true);
  }
  return detections
    .filter((detection) => !exclusions.has(detection.path) && !exclusions.has(detectionKey(detection)))
    .map(detectionKey);
};

/** `detector` を、`files` のそれぞれにかけた検出。 */
const detectIn = (files: readonly SourceFile[], detector: (source: ScannedSource) => readonly string[]): readonly Detection[] =>
  files.flatMap((file) => detector(file).map((match) => ({ path: file.path, match })));

const sourceFile = (path: string): SourceFile => sourceFileAt(SOURCE_FILES, path);

const filesOtherThan = (paths: readonly string[]): readonly SourceFile[] => SOURCE_FILES.filter((file) => !paths.includes(file.path));

const CLI_DIRECTORY = 'src/cli/';
const REPORT_DIRECTORY = 'src/report/';

// 持ち主（実装タスク指示 第5章 SSOT Owner Matrix）と、決まった呼び出し元。
const LINK_EXTRACTION_OWNER = 'src/crawl/discover-links.ts';
const PAGE_AUDITOR = 'src/orchestration/page-auditor.ts';
const RUN_COORDINATOR = 'src/orchestration/run-coordinator.ts';
const URL_CANONICALIZATION_OWNER = 'src/core/normalize-url.ts';
const URL_ADMISSION_OWNER = 'src/core/admission-policy.ts';
const RUN_STATUS_OWNER = 'src/core/status.ts';
const ARTIFACT_WRITER = 'src/report/artifact-writer.ts';
const FINGERPRINT_OWNER = 'src/core/ids.ts';
const RULE_ENGINE = 'src/audit/rule-engine.ts';
const RULE_CATALOG_OWNER = 'src/audit/rule-catalog.ts';
const CROSS_PAGE_RULES_OWNER = 'src/audit/cross-page-rules.ts';
const SCHEMA_VALIDATION_OWNER = 'src/core/schema-validator.ts';
const PREFLIGHT = 'src/orchestration/preflight.ts';
/** `createSchemaValidatorRegistry` を呼べるファイル（定義の owner と、Control のスキーマの検証の部品。T22d）。 */
const SCHEMA_VALIDATOR_REGISTRY_USERS: readonly string[] = [SCHEMA_VALIDATION_OWNER, 'src/control/control-schema-validator.ts'];

/** page rule のファイル（`src/audit/*-rules.ts`。Cross-page rule のファイルを除く）。 */
const isPageRuleFile = (path: string): boolean => /^src\/audit\/[^/]+-rules\.ts$/u.test(path) && path !== CROSS_PAGE_RULES_OWNER;

/**
 * DEF-038: page を個別に閉じる関数（`INDIVIDUAL_PASSIVE_PAGE_CLOSE_FUNCTIONS`）の定義のファイルと、その中で許す呼び出し。
 * - `defines`: そのファイルで定義する関数の、定義の始まりから引数の `(` までに一致する正規表現。
 * - `allowedCalls`: 呼んでよい関数と、その呼び出しを囲む定義（その定義の本体の中でだけ許す。例: `closePassivePageAndContext` の中では
 *   呼ばない）。
 */
const INDIVIDUAL_PASSIVE_PAGE_CLOSE_DEFINITIONS: ReadonlyMap<string, {
  readonly defines: RegExp;
  readonly allowedCalls: readonly { readonly call: string; readonly within: RegExp }[];
}> = new Map([
  ['src/safety/passive-request-guard.ts', {
    defines: /\bexport\s+async\s+function\s+closePassiveGuardedPage\s*\(/u,
    allowedCalls: [],
  }],
  ['src/browser/context-factory.ts', {
    defines: /\basync\s+closePassivePage\s*\(/u,
    allowedCalls: [
      { call: 'closePassiveGuardedPage(', within: /\basync\s+closePassivePage\s*\(/u },
      // PERF-AUTH T5（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章）: 自分のタブは about:blank へ離れて待った後の page だけを閉じる
      // （離れられないタブは閉じずに残す）。
      { call: 'closePassivePage(', within: /\basync\s+closeOwnTab\s*\(/u },
    ],
  }],
]);

// ---------------------------------------------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------------------------------------------

describe('GATE-ARCH02〜08 Semantic Ownership', () => {
  it('reads the source files once', () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(0);
  });

  it('GATE-ARCH02: only src/cli/** calls or imports loadConfig', () => {
    expect(findLoadConfigCalls(sourceFile('src/cli/main.ts')).length).toBeGreaterThan(0);
    const files = SOURCE_FILES.filter((file) => !file.path.startsWith(CLI_DIRECTORY));
    const violations = violationsAfterExclusions('ARCH02', [
      ...detectIn(files, findLoadConfigCalls),
      ...detectIn(files, findLoadConfigImports),
    ]);
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH03: only src/crawl/discover-links.ts extracts anchors and hrefs', () => {
    expect(findLinkExtractions(sourceFile(LINK_EXTRACTION_OWNER)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions('ARCH03-extraction', detectIn(filesOtherThan([LINK_EXTRACTION_OWNER]), findLinkExtractions));
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH03: only the Page Auditor runs the link discovery, and the Run Coordinator reuses its link Evidence', () => {
    expect(findLinkDiscoveryReferences(sourceFile(PAGE_AUDITOR)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions(
      'ARCH03-discovery',
      detectIn(filesOtherThan([LINK_EXTRACTION_OWNER, PAGE_AUDITOR]), findLinkDiscoveryReferences),
    );
    expect(violations).toEqual([]);
    expect(readsLinkEvidence(sourceFile(RUN_COORDINATOR))).toBe(true);
  });

  it('GATE-ARCH04: URLs are normalized and admitted only by normalizeUrl and classifyUrl', () => {
    const owners = [URL_CANONICALIZATION_OWNER, URL_ADMISSION_OWNER];
    // 検出の関数が、実際の owner のファイルで働くことの確かめ。
    expect(findUrlNormalizations(sourceFile(URL_CANONICALIZATION_OWNER)).length).toBeGreaterThan(0);
    expect(findUrlAdmissions(sourceFile(URL_ADMISSION_OWNER)).length).toBeGreaterThan(0);
    const files = filesOtherThan(owners);
    const violations = violationsAfterExclusions('ARCH04', [
      ...detectIn(files, findUrlNormalizations),
      ...detectIn(files, findUrlAdmissions),
    ]);
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH05: only deriveRunStatus decides the final Run Status', () => {
    const callers = [RUN_COORDINATOR, ARTIFACT_WRITER];
    for (const caller of callers) {
      expect(findRunStatusDerivations(sourceFile(caller)).length, caller).toBeGreaterThan(0);
    }
    expect(findRunStatusDecisions(sourceFile(RUN_STATUS_OWNER)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions('ARCH05', [
      ...detectIn(filesOtherThan(callers), findRunStatusDerivations),
      ...detectIn(filesOtherThan([RUN_STATUS_OWNER]), findRunStatusDecisions),
    ]);
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH06: only createFindingFingerprint creates Finding fingerprints', () => {
    expect(findFingerprintCreations(sourceFile(RULE_ENGINE)).length).toBeGreaterThan(0);
    expect(findFingerprintConstructions(sourceFile(FINGERPRINT_OWNER)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions('ARCH06', [
      ...detectIn(filesOtherThan([RULE_ENGINE]), findFingerprintCreations),
      ...detectIn(filesOtherThan([FINGERPRINT_OWNER]), findFingerprintConstructions),
    ]);
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH07: page rules are registered once in RULE_CATALOG, and the Rule Engine uses only it', () => {
    const catalog = sourceFile(RULE_CATALOG_OWNER);
    expect(SOURCE_FILES.flatMap((file) => findRuleCatalogDeclarations(file).map(() => file.path))).toEqual([RULE_CATALOG_OWNER]);
    const pageRuleFiles = SOURCE_FILES.filter((file) => isPageRuleFile(file.path));
    expect(pageRuleFiles.length).toBeGreaterThan(0);
    const pageRuleArrays = pageRuleFiles.flatMap((file) => findPageRuleArrayDeclarations(file));
    expect(pageRuleArrays).toHaveLength(pageRuleFiles.length);
    // 各 Rule のファイルの配列が、RULE_CATALOG に1回ずつだけ並ぶ（ほかの項目がない）。
    expect([...findRuleCatalogEntries(catalog)].sort()).toEqual(pageRuleArrays.map((name) => `...${name}`).sort());
    const violations = violationsAfterExclusions('ARCH07-registry', [
      // page rule のファイルを import するのは、RULE_CATALOG のファイルだけ。
      ...detectIn(filesOtherThan([RULE_CATALOG_OWNER]), findPageRuleFileImports),
      // Rule Engine に、RULE_CATALOG の代わりの一覧を渡さない。
      ...detectIn(SOURCE_FILES, findRuleEngineCatalogOverrides),
      // RULE_CATALOG を参照するのは、登録先と Rule Engine だけ。
      ...filesOtherThan([RULE_CATALOG_OWNER, RULE_ENGINE]).flatMap((file) =>
        Array.from({ length: countIdentifier(file.bare, 'RULE_CATALOG') }, () => ({ path: file.path, match: 'RULE_CATALOG' }))),
    ]);
    expect(violations).toEqual([]);
    expect(countIdentifier(sourceFile(RULE_ENGINE).bare, 'RULE_CATALOG')).toBeGreaterThan(0);
  });

  it('GATE-ARCH07: cross-page rules are evaluated only through evaluateCrossPageRules()', () => {
    expect(findCrossPageEvaluations(sourceFile(RUN_COORDINATOR))).toEqual(['evaluateCrossPageRules(1 argument)']);
    expect(findCrossPageRuleDefinitions(sourceFile(CROSS_PAGE_RULES_OWNER)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions('ARCH07-cross-page', [
      ...detectIn(filesOtherThan([RUN_COORDINATOR]), findCrossPageEvaluations),
      ...detectIn(filesOtherThan([CROSS_PAGE_RULES_OWNER]), findCrossPageRuleDefinitions),
      ...filesOtherThan([CROSS_PAGE_RULES_OWNER]).flatMap((file) =>
        Array.from({ length: countIdentifier(file.bare, 'CROSS_PAGE_RULES') }, () => ({ path: file.path, match: 'CROSS_PAGE_RULES' }))),
    ]);
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH07: src/report/** and src/cli/** do not evaluate rules', () => {
    const files = SOURCE_FILES.filter((file) => file.path.startsWith(REPORT_DIRECTORY) || file.path.startsWith(CLI_DIRECTORY));
    expect(files.some((file) => file.path === ARTIFACT_WRITER)).toBe(true);
    const violations = violationsAfterExclusions('ARCH07-reporter', detectIn(files, findRuleEvaluationReferences));
    expect(violations).toEqual([]);
  });

  it('GATE-ARCH08: JSON validation is delegated to validateArtifact, and only ArtifactWriter writes the final artifacts', () => {
    const validators = [PREFLIGHT, RUN_COORDINATOR, ARTIFACT_WRITER];
    for (const caller of validators) {
      expect(findArtifactValidations(sourceFile(caller)).length, caller).toBeGreaterThan(0);
    }
    expect(findSchemaValidatorUses(sourceFile(SCHEMA_VALIDATION_OWNER)).length).toBeGreaterThan(0);
    expect(findFinalFileWrites(sourceFile(ARTIFACT_WRITER)).length).toBeGreaterThan(0);
    const violations = violationsAfterExclusions('ARCH08', [
      ...detectIn(filesOtherThan(validators), findArtifactValidations),
      ...detectIn(filesOtherThan([SCHEMA_VALIDATION_OWNER]), findSchemaValidatorUses),
      ...detectIn(filesOtherThan([ARTIFACT_WRITER]), findFinalFileWrites),
    ]);
    expect(violations).toEqual([]);
  });

  // Task 22 の T22d（T22R の I2）: スキーマの検証器を作れるのは、成果物のスキーマの検証の owner（定義）と、Control のスキーマの検証の
  // 部品の 2 つだけ（ほかのファイルが、閉じたスキーマの名前の一覧を通らずに、検証器を作らない）。
  it('GATE-ARCH08 (T22d): only the schema validation owner and the Control schema validator can call createSchemaValidatorRegistry', () => {
    for (const user of SCHEMA_VALIDATOR_REGISTRY_USERS) {
      expect(findSchemaValidatorRegistryReferences(sourceFile(user)).length, user).toBeGreaterThan(0);
    }
    const violations = detectIn(filesOtherThan(SCHEMA_VALIDATOR_REGISTRY_USERS), findSchemaValidatorRegistryReferences).map(detectionKey);
    expect(violations).toEqual([]);
  });
});

// DEF-038（設計書 `2026-10-08-beaksight-def-038-passive-page-close-design.md` の変更履歴の DEF-038-fix の Blocker の行）:
// Guard の付いた Passive の page を個別に閉じると、ページを離れるときの送信が Guard を通らずに出る。production の page は、
// Context と一緒に閉じる。page を個別に閉じる関数は、テストの後片付けだけで使う。
describe('DEF-038: guarded Passive pages are closed only together with their Context', () => {
  it('detects the calls of the functions that close a guarded Passive page by itself, and ignores their definitions', () => {
    for (const line of [
      'await factory.closePassivePage(page);',
      'await closePassiveGuardedPage(page);',
      'const failure = await closePassivePageBeforeDeadline(factory, page, { timeoutMs });',
    ]) {
      expect(detects(findIndividualPassivePageCloses, line), line).toHaveLength(1);
    }
    for (const line of [
      'async closePassivePage(page: Page): Promise<void> {',
      'export async function closePassiveGuardedPage(page: Page): Promise<void> {',
      '// factory.closePassivePage(page)',
      "const name = 'closePassivePage(page)';",
      'await closePassivePageAndContext(factory, context, deadlines);',
    ]) {
      expect(detects(findIndividualPassivePageCloses, line), line).toHaveLength(0);
    }
  });

  it('calls them nowhere in src/** but inside their own definitions', () => {
    const violations: string[] = [];
    for (const [path, { defines, allowedCalls }] of INDIVIDUAL_PASSIVE_PAGE_CLOSE_DEFINITIONS) {
      const file = sourceFile(path);
      expect(definitionBodyRange(file.bare, defines), `${path}: ${defines.source}`).not.toBeNull();
      const calls = INDIVIDUAL_PASSIVE_PAGE_CLOSE_FUNCTIONS.flatMap((name) =>
        findCallSites(file.bare, name).map(({ index }) => ({ call: `${name}(`, index })));
      const inside = calls.filter(({ call, index }) => allowedCalls.some((allowed) => {
        const range = allowed.call === call ? definitionBodyRange(file.bare, allowed.within) : null;
        return range !== null && index > range.start && index < range.end;
      }));
      violations.push(...calls.filter((call) => !inside.includes(call)).map(({ call }) => `${path}: ${call}`));
      // 許した呼び出しが古くなっていない（定義の中に実際にある）ことの確かめ。
      expect(inside.map(({ call }) => call).sort(), path).toEqual(allowedCalls.map(({ call }) => call).sort());
    }
    violations.push(...detectIn(
      filesOtherThan([...INDIVIDUAL_PASSIVE_PAGE_CLOSE_DEFINITIONS.keys()]),
      findIndividualPassivePageCloses,
    ).map(detectionKey));
    expect(violations).toEqual([]);
  });
});
