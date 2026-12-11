/**
 * ChatGPT 用のバンドルの案内の文（`src/report/chatgpt-bundle.ts` が使う）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { REPORT_RULE_DIGEST_EXAMPLE_COUNT } from '../../core/limits.js';

// ---------------------------------------------------------------------------------------------------------------
// ChatGPT 用バンドルの読み方の案内（`README.md`。T44i）
// ---------------------------------------------------------------------------------------------------------------

/**
 * ChatGPT 用バンドルの読み方の案内（ZIP の中の `README.md`。日本語の Markdown。T44i。Task 44 の設計書 6 章の 2026-10-22 の行。P2-9）の文言の唯一の置き場所。
 * - Markdown に組むのは `src/report/chatgpt-bundle.ts` だけである。category・severity・区分・Run Status の名前は、表示カタログ（`src/presentation/catalog.ts`）から
 *   組む側が取る（ここには置かない）。
 * - ファイルの名前は、バンドルのファイルの名前の owner（`CHATGPT_BUNDLE_FILE_NAMES` など）から、組む側が Markdown のコードの形にして引数で渡す（このファイルは
 *   `src/report/` を import しない）。
 * - 案内には、URL・`targetId`・`startUrl`・Finding の文を書かない（ID とカタログの文と数だけで組む）。
 */
/** Q49: README の「知りたいことと、開くファイル」の表に書く、ファイルの名前の表記。 */
export interface BundleGuideFileNames {
  readonly manifest: string;
  readonly summary: string;
  readonly pages: string;
  readonly links: string;
  readonly keyActions: string;
  readonly pageJson: string;
}

export const CHATGPT_BUNDLE_GUIDE_TEXT = deepFreeze({
  title: 'BeakSight の監査の結果（ChatGPT 用のバンドル）',
  intro:
    'この ZIP は、BeakSight が Web サイトを監査した結果です。監査の間にページが出した送信をどこまで通したかは、要約の `auditSend` にあります。JSON の値（状態・重大度・category・理由など）は英数字のコードのままで、日本語のラベルは入っていません。Finding の文（`message`）は日本語です。',
  runHeading: 'Run の状態と網羅',
  runId: 'Run の ID',
  /**
   * T44R2 の I-5（設計者の判断 (b)）: ログインの送信の一般の文。今の記録では、認証つきの Run かどうかを正しく見分けられないので、値で分けた行は作らず、条件を付けた
   * 一般の文を、送信の扱いの行の近くに置く。
   */
  loginNote: 'ログインして監査した Run では、BeakSight はログインのための送信もします。',
  /** BN-R1 の M-5: 本体と外した指摘を合わせた全部の件数であることを、名前に書く（本体の件数は「本体の指摘と、外した指摘」の節）。 */
  findingCounts: '指摘の件数（本体と外した指摘を合わせた全部）',
  /** 判定できないページの説明（`summaryName` は `summary.json` の名前）。 */
  incompletePagesNote: (summaryName: string): string =>
    `一部未完了・失敗・スキップのページには、確かめられなかった部分があります。そのページに指摘がないことは、問題がないことを意味しません。値は ${summaryName} の \`runStatus\` と \`coverage\` にあります。`,
  /**
   * Q49: 問いごとに開くファイルの節（README の冒頭）。読む側がサイトの中身と、BeakSight が確かめていないことを、入口から短い手数で引けるように。判断の基準は
   * 書かない（事実と証拠の場所だけ）。`answer` の引数は、ファイルの名前の表記。
   */
  questionHeading: '知りたいことと、開くファイル',
  questionIntro: '知りたいことごとに、最初に開くファイルです。',
  questionColumns: ['知りたいこと', '開くファイル'],
  questions: [
    {
      question: 'どんな画面があり、どうつながっているか',
      answer: (files: BundleGuideFileNames): string =>
        `${files.pages}: 画面ごとの題（\`title\`）・URL・状態と、リンクで移れる画面（\`linksTo\`。ページの ID）。リンクごとの事実（行き先の画面 \`targetPageId\`・確かめの状態・移った結果）は ${files.links} にあります。`,
    },
    {
      question: 'ある画面の画像・見えている文字・操作・指摘',
      answer: (files: BundleGuideFileNames): string =>
        `${files.pages} のその画面の行: 画像（\`screenshots\`）・見えている文字（\`visibleTextPath\`）・指摘のファイル（\`findingFilePath\`。指摘のない画面は \`null\`）。押せる部品の候補の位置は ${files.keyActions}、操作の記録は ${files.pageJson} にあります。`,
    },
    {
      question: 'ある指摘の証拠の画像が、どの部のどのファイルか',
      answer: (files: BundleGuideFileNames): string =>
        `指摘の \`screenshotPaths\` と \`imageRegion\` の \`relativePath\` のパスを、${files.manifest} の \`files\` で引きます（\`part\` が部の番号）。\`files\` にないパスは、\`sameContentFiles\` の \`sameAs\` が、同じ中身で入れたファイルです。`,
    },
    {
      question: '画面の間の移り（リンク・操作）と、操作のしやすさ',
      answer: (files: BundleGuideFileNames): string =>
        `${files.links}（どの画面からどの画面へ移れるか、移った結果）、${files.keyActions}（主要な行動の候補の位置）、各画面の画像と見えている文字。指摘のない画面の画像も、画面の間のつながりを見るための証拠として入れています。`,
    },
    {
      question: 'BeakSight が判定できなかったこと・確かめていないこと',
      answer: (files: BundleGuideFileNames): string =>
        `${files.summary} の \`coverage\`・\`incompleteReasons\`・\`evidenceSufficiency\`・\`webVitalsCoverage\`・\`contrastUnmeasured\`、${files.pages} の画面ごとの \`incompleteReasons\`、${files.links} の \`UNVERIFIED\` のリンク、指摘ごとの \`verification\`、${files.manifest} の \`omittedFiles\`。BeakSight は、これらを判定していません。`,
    },
  ],
  readingOrderHeading: '読む順',
  readingOrderIntro: '次の順に読んでください。',
  /** 読む順の各項目（引数はファイルの名前）。 */
  readingOrder: {
    summary: (name: string): string =>
      `${name}: 要約です。Run の状態、ページの網羅、重大度・区分の別の件数、category の別の件数（\`findingCountsByCategory\`）、Rule の別の件数（\`findingCountsByRule\`）、本体の指摘と外した指摘の件数（\`beaksightBlockRelation\`）があります。重大度・category・Rule の別の件数は、外した指摘も含む全部の件数です。`,
    findingsByRule: (name: string): string =>
      `${name}: Rule ごとの要約です。本体の指摘の要約（\`main\`）と、外した指摘の要約（\`excluded\`）に分けてあります。件数、重大度の別の件数、出たページの数、ビューポートの別の件数、BeakSight の遮断との関係の区分の別の件数（\`byBlockRelation\`）と、例（${REPORT_RULE_DIGEST_EXAMPLE_COUNT} 件まで。ページの違うものが先）があります。全体の傾向は、\`main\` で見てください。`,
    /** REC-4: 指摘のファイルの場所の一覧（引数は、一覧・ページごとの指摘のファイル・ページに属さない指摘のファイルの名前）。 */
    findingFiles: (listName: string, pageFindingsName: string, runFindingsName: string): string =>
      `${listName}: 指摘のファイルの場所の一覧です。指摘は、ページごとのファイル（${pageFindingsName}）と、ページに属さない指摘のファイル（${runFindingsName}）に分けてあります。指摘のないページのファイルはありません。一覧には、ファイルごとに、ページの ID（\`pageId\`）・場所（\`path\`）・次の 3 つの一覧の件数があります。`,
    findings: (name: string): string =>
      `${name}: 本体の Finding です。BeakSight が止めた要求と結び付かない、サイト品質の指摘だけです（サイトの欠陥の候補）。Finding ごとに、参照する Evidence の場所と、関係するスクリーンショットのパスと、入る候補群の ID（\`groupId\`）があります。`,
    /** BN-d: 外した指摘のファイル（引数はファイルの名前）。 */
    relatedFindings: (name: string): string =>
      `${name}: 本体から外した Finding です。BeakSight の遮断が原因の指摘、遮断の影響の可能性がある指摘、安全の区分の指摘です。Finding ごとに、BeakSight の遮断との関係（\`beaksightBlockRelation\`。区分 \`relation\`・理由 \`reason\`・結び付いた遮断 \`blocks\`。安全の区分の指摘は \`null\`）があります。安全の区分の指摘には、止めた事象の時点の別の件数（\`safetyBlockPhaseCounts\`。\`CLOSING\` は閉じる途中とページを離れた後）があります。`,
    /** AUD-2d: 初めの表示だけの指摘のファイル（引数はファイルの名前）。 */
    initialOnlyFindings: (name: string): string =>
      `${name}: 本体から分けた、初めの表示だけの Finding です。ページが落ち着いた後に、読み込み直さずに確かめ直したら消えた指摘です（\`verification.recheck\` が \`INITIAL_ONLY\`）。消さずに残しているので、別に評価できます。反対に、確かめ直しで新しく出た Finding は、見落とさないように本体に入れ、\`verification.recheck\` を \`LATE\` にしています。ページごとの確かめ直しの表は、\`page.json\` のビューポートの \`recheck\` にあります。`,
    /** REC-4: 指摘の ID の一覧は持たず、件数だけ。 */
    pages: (name: string): string =>
      `${name}: 画面の一覧です。画面ごとに、題（\`title\`）・URL・状態・ビューポートごとの状態、画像（\`screenshots\`）と見える文字（\`visibleTextPath\`）の場所、本体の指摘の件数（\`mainFindingCounts\`）と外した指摘の件数（\`excludedFindingCounts\`）、指摘のファイルの場所（\`findingFilePath\`）、リンクで移れる画面（\`linksTo\`）があります。指摘そのものは、ページごとの指摘のファイルにあります。`,
    /** REC-4: Evidence の索引は置かない。指摘の `evidence` の場所でたどる（引数は page.json のパスの表記）。 */
    evidence: (pageJsonName: string): string =>
      `${pageJsonName}・スクリーンショット: 一次の証拠です。指摘の \`evidence\` の \`path\` と \`pointer\`（JSON Pointer）で、ZIP の中の ${pageJsonName} の記録をたどれます。`,
  },
  /** REC-4: page.json 2.0 の短い形の節。 */
  pageRecordHeading: 'page.json の短い形',
  /** REC-4: page.json 2.0 の短い形の読み方（レイアウトとアクセシビリティの記録だけ。指摘と、記録の並びは変えない）。 */
  pageRecordNote:
    '`page.json`（`page-schema/2.0`）は、レイアウトとアクセシビリティの記録の、同じ形の繰り返しを短く書いています。指摘と、記録の並び（`pointer` の番号）は変えていません。一覧が `{ "keys", "common", "items" }` の形のときは、全部の項目で同じ値の欄を `common` に 1 回だけ書いています。`items` の各項目に `common` の欄を足すと元の項目になり、欄の並びは `keys` のとおりです。要素の重なり（`elementOverlaps`）の `first`・`second` が数のときは、同じレイアウトの `overlapElements` の番号です。`recheckBase` のある記録は、落ち着いた後の確かめ直しの記録です。その中の `sameAs`（`{ "sameAs": <番号> }` の形）は、`recheckBase` の記録（1 回目）の同じ一覧の、その番号の項目と同じという意味です。',
  /** `page.json` のパスの中の、ページの ID の置き場所の表記（例: `pages/<pageId>/page.json`）。 */
  pageIdPlaceholder: '<pageId>',
  /** 読む順に入らないファイルの説明。 */
  otherFiles: (manifestName: string, runName: string): string =>
    `${manifestName} は、ZIP の中のファイルの一覧（大きさとハッシュの値と部の番号）と、同じ中身のため 1 回だけ入れた画像の一覧（\`sameContentFiles\`）と、入れられなかったファイルです。${runName} は、Run の記録そのものです。`,
  repetitionHeading: '同じ指摘の繰り返し',
  repetitionNote: (findingsName: string, findingsByRuleName: string): string =>
    `${findingsName} には、同じ Rule の指摘が、ページごと・ビューポートごとに繰り返し並びます（どのページにも共通の部分の指摘は、ページの数だけ出ます）。全体の傾向は、${findingsByRuleName} と、下の表で見てください。`,
  /** BN-R1 の M-5: 本体と外した指摘を合わせた全部の件数の表であることを、見出しに書く。 */
  categoryHeading: 'category の別の件数（本体と外した指摘を合わせた全部）',
  categoryColumns: ['category', 'コード', '件数'],
  ruleHeading: 'Rule の別の件数（本体の指摘）',
  ruleIntro: '本体の指摘を、重大度の重い順、件数の多い順に並べています。',
  ruleColumns: ['Rule', '重大度', 'category', '件数', 'ページの数'],
  noRules: '指摘はありません。',
  safetyHeading: '安全の区分の指摘',
  /**
   * 安全の区分の説明（`groupLabel` は、表示カタログの重大度の区分の名前）。T44R2 の M-6: 区分の Finding は、BeakSight の決まりで止めた送信や操作の記録であり、
   * 多くはページが出した送信であることを書く（重大度と区分を混ぜない）。
   */
  safetyNote: (groupLabel: string): string =>
    `重大度の区分が「${groupLabel}」の Finding は、BeakSight が自分の決まりで止めた送信や操作の記録です。多くは、ページが出した送信です。サイトの欠陥ではないので、サイト品質の指摘とは分けて数えています。`,
  /** SAFE-2 の 4: 違反にしない止めた記録の数の読み方（値は run.json の safety）。 */
  stoppedRecordsNote:
    '`run.json` の `safety` の `frameClassificationFailureCount` は、画面の中の枠で、どこのものか確かめられなかったので止めた移動の数、`readNavigationFailureCount` は、画面を開くための移動で、届いたか分からなかったものの数、`externalSchemeNavigationCount` は、ほかのアプリ（メールや電話など）を開こうとした動きの数です。どれも安全の決まりに反したことではなく、BeakSight が止めたり記録したりしたものです。',
  /** BN-d（設計書 `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.5）: 本体と外した指摘の節。 */
  blockHeading: '本体の指摘と、外した指摘',
  /** 本体の意味（引数は、本体と外した指摘のファイルの名前）。 */
  bodyNote: (findingsName: string, relatedName: string): string =>
    `${findingsName} の指摘は、BeakSight が止めた要求と結び付かない、サイト品質の指摘だけです（サイトの欠陥の候補）。BeakSight の遮断と結び付く指摘と、安全の区分の指摘は、${relatedName} に理由つきで分けました。`,
  /** 本体の件数の項目の名前。 */
  bodyCount: '本体の指摘',
  /** 外した件数の項目の名前（引数は区分の名前）。 */
  excludedCount: (label: string): string => `外した指摘（${label}）`,
  /** 外した件数の値に、区分の説明を続けた文（引数は書式にかけた件数と、表示カタログの説明）。 */
  excludedCountValue: (count: string, description: string): string => `${count}。${description}`,
  /** page.json の中の、BeakSight の遮断の記録の説明（引数は page.json のパスの表記）。 */
  blockedByClientNote: (pageJsonName: string): string =>
    `${pageJsonName} の network の失敗のうち \`ERR_BLOCKED_BY_CLIENT\` のもの（\`blockedByBeakSight\` が真）と、console の「Failed to load resource」の文のうち \`ERR_BLOCKED_BY_CLIENT\` を含むものは、BeakSight が止めた要求の記録です。サイトの欠陥ではありません。`,
  /** 閉じる途中の遮断の説明。 */
  /** BN-R1 の M-5: 閉じる途中の遮断の扱い（事実に合わせた）。 */
  closingNote:
    '閉じる途中とページを離れた後に BeakSight が止めた要求（時点 `phase` が `CLOSING` の記録と、safety の Evidence の `blockedClosingRequests`）は、測りの後のものです。影響の可能性（`POSSIBLE`）の元には使いません。指摘の対象の要求そのものを閉じる途中に止めた場合（その URL に、読み込みの最中の本当の失敗がないとき）は、遮断が原因（`CAUSED`）の参照に入ります。',
  /** AUD-1a・1b（設計書 `2026-11-09-beaksight-audit-precision-triage.md`）: 入れた画像と、入れなかったファイルの節。 */
  artifactsHeading: '入れた画像と、部の分け方',
  /**
   * どの画像を入れるかと、部の分け方と、欠けの一覧の読み方（引数は `manifest.json` の名前）。AUD-1d（ユーザーの判断 2026-11-09）: 集めた証拠は全部入れる。
   * 起きた事実だけを書く。
   */
  artifactsNote: (manifestName: string): string =>
    `点検で集めた画像（見える範囲の \`viewport.png\`、ページ全体の \`full-page.png\`、やり直す前の試行の画像）と、縦に長いページの全体の画像の続き（2 枚目からは \`part-<何枚目か>/full-page.png\`。画像の \`piece\` に、何枚目か・枚数・ページの中の位置）と、各ページの見える文字（\`visible-text.txt\`）を、全部入れました。1 つの ZIP に入りきらないときは、第 1 部・第 2 部…に分けました。第 1 部には、${manifestName}、この案内、\`run.json\`、要約・ページの一覧・指摘のファイルの場所の一覧などの入口の JSON があります。ページごとの指摘のファイル、各ページの \`page.json\`、見える文字、画像は、この順に（画像は指摘に関係するものを先にして）、第 1 部の残りと第 2 部以降にあります。1 つのファイルだけで大きいものは、そのファイルだけで 1 つの部です。どのファイルが何部にあるか（どのページの \`page.json\` が何部にあるかを含む）は、${manifestName} の \`files\` の \`part\` にあります。撮影・保存できなかったファイルは、${manifestName} の \`omittedFiles\` に、パス（\`path\`）・元の Evidence の ID（\`evidenceIds\`）・起きたこと（\`reason\`）つきであります。JSON の中の \`pages/\` のパスは、どれかの部にあるか、同じ中身の画像の一覧（\`sameContentFiles\`）にあるか、この一覧にあります。\`reason\` の値は次のとおりです。`,
  /** AUD-1d: 各部の README の冒頭の行（引数は書式にかけた部の数と、この部の番号）。 */
  partOf: (partCount: string, partNumber: string): string => `全 ${partCount} 部のうち第 ${partNumber} 部です。`,
  /** AUD-1d: 第 2 部以降の README の説明（引数は README と manifest の名前）。 */
  laterPartNote: (readmeName: string, manifestName: string): string =>
    `この部には、指摘のファイル・\`page.json\`・見える文字・画像のどれかが入っています。読み方は第 1 部の ${readmeName} に、どのファイルが何部にあるかは第 1 部の ${manifestName} にあります。どの部にもない画像のパスは、第 1 部の ${manifestName} の \`sameContentFiles\` で、同じ中身で入れたファイル（\`sameAs\`）を引けます。`,
  /** Q49: 各部の README の「この部の中身」の節。 */
  partContentHeading: 'この部の中身',
  partContentIntro: 'この部にある、ページごとのファイルです（ページの範囲は、ページの一覧の順で最初と最後のページです）。',
  partContentColumns: ['ファイルの種類', 'ファイルの数', 'ページの数', '最初のページ', '最後のページ'],
  partContentKinds: {
    FINDING_FILE: '指摘のファイル（`findings.json`・`run-findings.json`）',
    PAGE_JSON: '記録（`page.json`）',
    VISIBLE_TEXT: '見える文字（`visible-text.txt`）',
    VIEWPORT: '見える範囲の画像（`viewport.png`）',
    FULL_PAGE: 'ページ全体の画像（`full-page.png`）',
    RETRY: 'やり直す前の試行の画像（`retry-<番号>/` の下）',
  },
  /** ページに属さない指摘のファイルだけの行の、ページの欄。 */
  partContentNoPage: 'なし',
  partContentEmpty: 'この部には、ページごとのファイルはありません（入口のファイルだけです）。',
  /** Q49: 同じ中身の画像の示し方（引数は manifest の名前と、書式にかけた数）。全部の画像の場所は残し、中身だけを 1 回にしたことを書く。 */
  sameContentNote: (manifestName: string, count: string): string =>
    `同じ中身（同じバイト列）の画像は、ZIP に 1 回だけ入れました（ほかの画像は、どれも入れています）。2 つ目からの画像（${count}）は、${manifestName} の \`sameContentFiles\` に、元のパス（\`path\`）と、同じ中身で入れたファイルのパス（\`sameAs\`）があります。\`page.json\`・\`pages.json\`・指摘のファイルの画像のパスは元のままなので、ZIP にないパスは、この一覧で引いてください。`,
  /** 理由の 1 行（引数は理由のコードの表記、表示カタログの名前と説明）。 */
  omissionReasonLine: (code: string, label: string, description: string): string => `${code}（${label}）: ${description}`,
  /** 発表の前の確かめで見つからなかったファイルの数の項目の名前（値は `manifest.json` の `missingArtifactCount` と同じ）。 */
  missingArtifactCount: '成果物のフォルダに見つからなかったファイルの数',
  /** 発表の前の確かめをしていないときの値。 */
  missingArtifactCountNotChecked: '確かめていません',
  /** AUD-6a・6c: 検証の状態と、Web Vitals の観測の範囲の節。 */
  verificationHeading: '指摘の確かめ方と、性能の観測の範囲',
  /** AUD-6a: 指摘ごとの検証の状態の読み方。 */
  verificationNote:
    '指摘ごとの `verification` は、その指摘を何で確かめたかです。`basis` は Rule ごとに決まった根拠で、`STATIC_CANDIDATE`（文書の構造から見た候補）、`RENDERED`（描いた画面で確かめた）、`NAVIGATION_OBSERVED`（読み込み・移動の結果で確かめた）、`INTERACTION_REPRODUCED`（操作で再現した）のどれかです。`status` は、ふつうは `basis` と同じです。指摘が指す記録やファイルが成果物になかったときは、`status` が `UNVERIFIED` になり、`reason` に起きたことがあります（`EVIDENCE_NOT_FOUND`: 指摘が指す記録が、どのページの記録にもなかった。`EVIDENCE_FILE_MISSING`: 指摘の画像などのファイルを、撮影・保存できなかった）。指摘そのものは、`basis` の方法で見つけたものです。',
  /** R12-U2: BeakSight では取れない情報の符号の読み方（表の前に置く）。 */
  unavailableInformationNote:
    '指摘の `verification.unavailableInformation` は、その指摘を確かめきるのに要るが、BeakSight では取れない情報の符号の一覧です。Rule ごとに決まっていて、次の表の Rule の指摘にだけあります（ほかの指摘にはこの項目がありません）。この情報が証拠にないのは、取りこぼしではなく、監査の範囲の外だからです。',
  /** R12-U2: 符号の表の見出し。 */
  unavailableInformationColumns: ['符号', '取れない情報', '理由', 'Rule'],
  /** AUD-9c: 候補群の節。 */
  findingGroupsHeading: '同じ作りの所の候補群',
  /** AUD-9c: 候補群の読み方（引数は `finding-groups.json` の名前）。 */
  findingGroupsNote: (name: string): string =>
    `${name} は、同じ Rule で、同じ要素の目印（selector など。\`groupingKeys\`）を持つ指摘を、1 つの群にまとめたものです。ページやビューポートが違っても、同じ作りの所なら同じ群になります。指摘は、指摘ごとの \`groupId\` で群に結び付きます。群ごとに、影響したページ（\`pageIds\`・\`pageCount\`）、発生の数（\`occurrenceCount\`）、ビューポート、検証の状態の数（\`verification\`）、画像などのファイルを撮影・保存できなかった指摘の数（\`missingEvidenceFindingCount\`）、確信度（\`confidence\`: \`HIGH\`・\`MEDIUM\`・\`LOW\`）があります。要素の作りの印（タグの名前と class の並び。\`structure\`）が分かる指摘は、selector の番号（\`:nth-of-type(2)\` など）を \`n\` にまとめ、作りの印が同じものだけを同じ群にしました。作りの印が分からない指摘は、番号をまとめていないので、番号だけ違う所は別の群です（\`structure\` は \`null\`）。目印のない指摘は、1 件だけの群です。\`groupingKeys\` の \`findingClass\` は確信度を 1 段下げた指摘の区分（\`INTENDED_PLACEMENT\`: 画像の上に意図して置いた部品の候補、\`SAME_TEMPLATE\`: 同じ作りの画面の別のデータ。そのときの \`sameTemplate\` は、作りの鍵と題名の digest）で、区分の違う指摘は同じ群にしません。\`sameTitle\` は、違う画面どうしで題名が同じ指摘の、題名の digest です（同じ題名の指摘を 1 つの群にまとめます）。群は重さの順に並び、数や確信度では並べ替えていません。確信度は、指摘の確からしさの目安で、重さ（優先度）ではありません。\`findings-by-rule.json\` の Rule ごとの \`groupCount\`・\`groupIds\` は、その Rule の指摘が入る群です。`,
  /** AUD-6c: Web Vitals の観測の範囲の読み方。 */
  webVitalsCoverageNote:
    '`summary.json` の `webVitalsCoverage` は、性能の指標（LCP・FCP・CLS・TTFB・INP）ごとに、観測できた数（`observed`）、観測できなかった数（`notObserved`）、ブラウザが対応していない数（`unsupported`）、集められなかった数（`notCollected`）です。数える単位は、ページとビューポートごとの性能の記録です。未観測は、良いという意味ではありません。とくに INP は、操作への応答の指標なので、見て回るだけの点検では、ほとんど観測できません。性能の指摘がないことは、観測できた指標が境界を超えなかったことだけを意味します。',
  /** AUD-8: 色差の「測定できない」の読み方。 */
  labelInNameNote:
    '名前の不一致（`A11Y_LABEL_CONTENT_NAME_MISMATCH`）の指摘の `verification.labelInName` は、ブラウザのアクセシビリティの木で求めた名前（`axName`）と、その命名元（`nameSource`）、画面に見える文字のかたまり（`labelSegments`）です。`labelClass` が区分です: `MAIN_LABEL_MISSING`（見える文字の先頭のかたまりが、全角と半角・空白・区切りの記号・数字の並びの書き方をそろえても名前にない）、`UNDETERMINED`（名前か見える文字がなく、比べられない）。見える文字の全部が名前に含まれるもの・書き方の違いだけのもの・先頭は名前にあり後の補足の文字だけがないものは、指摘にしていません（axe の違反は page.json に残ります）。古い Run には、`SUPPLEMENT_ONLY_MISSING`・`LABEL_IN_NAME`・`NORMALIZED_MATCH` の指摘もあります。区分は候補群の鍵（`groupingKeys` の `labelClass`）にも入れ、区分の違う指摘を同じ群にしません。`MAIN_LABEL_MISSING` のほかは、候補群の確信度を 1 段下げています。page.json の axe の要素の `nameContext` に、もとの事実があります。',
  focusChecksNote:
    '`summary.json` の `focusChecks` は、画面の外に置いた、押せる部品（スキップリンクなど）に、ほかの記録を集め終えた後でキーボードの移動（フォーカス）を当てて確かめた数です。`APPEARS` は画面に正しく出てきたもの（指摘にしていません）、`OUTSIDE_VIEWPORT`・`NOT_VISIBLE`・`NOT_HITTABLE` はフォーカスしても画面の外・見えない・ほかの要素の下にあったもの（`FOCUSED_CONTROL_HIDDEN` の指摘。フォーカスを当てたままの画像を参照します）、`NOT_FOCUSED` はフォーカスが当たらなかったもの、`FRONT_WINDOW_COVERED` は開いた前面の窓（大きな小窓）の背後にあって、Tab でも背後へ移らなかったので指摘にしなかったものです（Tab で背後へ移ったものは `NOT_HITTABLE` の指摘です）。`findingsWithoutSequentialTab` は、指摘にしたもののうち、画面の先頭から Tab のキーで移る確かめがないもの（直にフォーカスを当てた事実だけの指摘。確信度を 1 段下げています）の数です。page.json の `focus` の記録に、要素ごとの矩形と事実（前面の窓の背後は `frontWindowCovered`）があります。'
    + '`focusChecks.dialogFocus` は、窓を開くボタンを Enter で押し、Esc（閉じなければ窓の中の閉じるボタン）で閉じて、閉じた後のフォーカスの戻り先を確かめた数です'
    + '（`screens` は確かめた画面、`screensWithoutPressables` は押す物のなかった画面、`pressed` は押した物、`alreadyChecked` は同じ物を前の画面で確かめたので押さなかった物）。'
    + '要素ごとの事実は page.json の `focus` の記録の `dialogFocus` にあります（`DIALOG_FOCUS_NOT_RETURNED`・`DIALOG_FOCUS_NOT_MOVED`・`DIALOG_NOT_CLOSABLE_BY_KEYBOARD` の指摘）。'
    + '`dialogFocus` の `nonReadRequestCount`・`lateNonReadRequestCount` は、ボタンを押してから画面を閉じるまでに BeakSight が止めた送信の数で、押下が原因とは限りません（その間にサイトが自動で出した送信も数えます）。'
    + '`lateWebSocketFrameSentCount` は、押した後、確かめの終わりまでに、押す前から開いていた WebSocket の接続が送った数です（止めていません）。'
    + 'その後に送った分も含めた画面を閉じるまでの数は、safety の記録の `passedAuditSendWebSockets.framesAfterDialogPress` にあります。'
    + 'safety の記録の `passedAuditSendRequests.afterDialogPressLeave` は、押した画面の閉じる時に通した送信の数で、サイト自身の後始末を含みます。',
  specialSchemeLinksNote:
    '`summary.json` の `specialSchemeLinks` は、電話（scheme が `tel`）やメール（scheme が `mailto`）など、ふつうの Web ページではないものを開くリンクの数と、リンクごとの事実（ページ・scheme・href・リンクの文字）です。これらは、ふつうの Web リンクとして開いて確かめていません。不具合としては数えていません。',
  imageRegionNote:
    '指摘ごとの `imageRegion` は、その指摘を見つけたときと同じ状態（同じ読み込み。幅を変えて調べた指摘は、その幅。落ち着いた後に確かめ直して見つけた指摘は、確かめ直したときの画像）の画面の画像と、画像の上の対象の場所です。`relativePath` が画像のファイル（ZIP に入れなかった画像は `null`）、`stressWidth` が幅を変えて調べた画像の幅、`regions` が対象の矩形（`x`・`y`・`width`・`height`。画像の左上からの px）です。矩形の `role` は、`TARGET` が指摘の要素、`OVERLAY` が覆う部品、`COVERED` が覆われた要素です。`imageScrollPosition` と `regionScrollPosition` は、画像を撮ったときと矩形を読んだときのページの位置で、矩形はその差を直して画像にそろえています。切り出した画像は作っていません。同じ状態の画像がないときは `reason` に理由があります（`EVIDENCE_WITHOUT_STATE`: 状態を記録する前の版の記録。`NO_SCREENSHOT_OF_STATE`: その状態の画像がない）。アクセシビリティの指摘で要素の矩形がないときは、`regionUnavailableReason` に理由があります（`NOT_FOUND`: 要素が見つからなかった、`IN_FRAME`: 枠（iframe）の中の要素、`NO_BOX`: 要素の大きさがない、`NOT_READ`: 読めなかった、`NOT_RECORDED`: 矩形を記録する前の版の記録、`TARGET_NOT_IN_EVIDENCE`: 指摘の要素が記録にない）。'
    + '部品の重なり・画面に止まって動かない部品の覆い・フォーカスの指摘では、BeakSight が画面を対象の所まで動かして撮り直しています。'
    + '`targetInImage` は、画像に対象が写ったかです（`INSIDE`: 全部写った、`PARTIAL`: 一部だけ、`OUTSIDE`: 写っていない。ほかの部品の下に隠れた対象も写っていないとします）。'
    + '`holdReason` があれば、その指摘は確かめを待っています（`TARGET_NOT_IN_IMAGE`: 画像に対象が写っていない、`PAGE_NOT_READY`: 画面の準備が終わっていなかった、'
    + '`NOT_OPERATED`: 対象の所まで動かして撮れなかった、`EVIDENCE_MISMATCH`: 記録を読んだときと画像を撮ったときで、画面の作りや内側のスクロールの位置が'
    + 'ずれた、`PAGE_READINESS_UNKNOWN`: 画面が落ち着くのを待ちきれず、準備ができたかが分からなかった）。フォーカスしても画面に出ない指摘は、写らないこと自体が問題なので、確かめを待つことにはしません。'
    + '`revealScreenshotEvidenceIds` は、その指摘の対象の所まで動かして撮った画像の記録の番号です。'
    + '`summary.json` の `evidenceSufficiency` は、確かめを待つ指摘の数（`heldFindingCount`）と理由ごとの数（`heldByReason`）、画像に対象が写ったかを決めた指摘の数'
    + '（`targetImageJudgedCount`）とそのうち全部写った数（`targetInImageCount`）、まだ見ていないページ（`uncollectedPageCount`）とビューポート'
    + '（`uncollectedViewportCount`。見ていないページの分も数える）、読み込めなかったページ（`failedPageCount`）の数です。確かめ直しで消えた指摘の数は `recheck` にあります。'
    + '通知の枠を閉じたなどの点検のための操作の記録は、指摘の数に入れず、`summary.json` の `operationRecordCount` に数だけを置いています。'
    + '同じ作りの画面の 2 つ目以降は、画面の崩れなど主な点（Desktop と Mobile の layout・画像、Desktop の axe）だけを確かめる軽い点検にし、'
    + '表示の中身も点検した画面と同じ画面は点検を省いています（Rule には安全・通信・console の記録だけを渡しています）。'
    + '`summary.json` の `samenessNote` がその数の 1 文、`pages.json` の各ページの `samenessNote` が、どの画面と同じかの 1 文です'
    + '（点検を省いた画面の Mobile は `SAME_CONTENT_AS_EARLIER_PAGE` の理由で始めておらず、まだ見ていない数には入れていません）。'
    + '似た画面の読み方が「同じ型の画面は 1 件だけ詳しく点検する」の点検では、型（骨組みと、CSS と script の出どころ）が同じ画面の 2 件目からは、Desktop の DOM と'
    + 'リンクまでを読み、指摘を作っていません（各ページの `sameness.depth` が `TEMPLATE_REPRESENTED`、`sameAs` が見本の画面。Mobile は'
    + ' `SAME_TEMPLATE_AS_EARLIER_PAGE` の理由で始めていません）。`run.json` の `templateSamples` が型ごとの見本の画面と代表した数、`summary.json` の'
    + ' `templateNote`・`templateSamples` がその 1 文と一覧です。',
  fixedOverlapNote:
    '画面に止まって動かない部品（固定要素）の重なりは、重なりの中の 5 点（中心と、内側に寄せた四隅）で、いちばん手前の要素を調べて区分しています。`FIXED_ELEMENT_OCCLUSION`・`OVERSIZED_FIXED_ELEMENT` の指摘の `verification.overlap.overlapClass` が区分です: `RENDER_AND_POINTER`（内容を隠し、押すこともできない）、`POINTER_ONLY`（透明だが、押しても下に届かない）、`RENDER_ONLY`（隠すが、押すことはできる）。`renderDetermined` が `false` の指摘は、半透明や文字だけの部品などで、隠れているとまでは言い切れないもので、候補群の確信度を 1 段下げています。`summary.json` の `fixedOverlapsNotCounted` は、指摘にしなかった重なりの数です（`GEOMETRY_ONLY`: 枠が重なるだけで、内容は見えて押せる。`MODAL`: 開いたモーダル。`SCROLL_REVEALABLE`: ページを動かせば見える）。点ごとの事実（いちばん手前の要素・`pointer-events`・不透明度・背景）は、page.json の layout の `hitTest` にあります。区分のない指摘は、点の事実を記録する前の版の記録です。',
  contrastUnmeasuredNote:
    '`summary.json` の `contrastUnmeasured` は、文字の色と後ろの色の差を axe が測定できなかった要素の数（`nodeCount`）と、理由（`messageKey`。例: `bgImage` は背景が画像、`bgGradient` は背景がグラデーション、`bgOverlap` は別の要素が重なっている）ごとの数（`byReason`）です。測定できなかった要素は指摘にしていません。差が足りない（閾値未満）とも、足りているとも言えません。page.json の各要素の `checks` に、測った色・比・文字の大きさがあります。',
  /** AUD-7: 4xx・5xx の応答の区分の読み方。 */
  httpErrorsNote:
    '`HTTP_4XX`・`RESOURCE_4XX`・`RESOURCE_5XX` の指摘の `verification.httpError.errorClass` は、応答の区分です: `SITE_FAILURE`（画面に誤りが出た、または回復しなかった）、`COLLECTION_CAUSED`（BeakSight の側の事情の見込み。`beaksightBlockRelation` が `CAUSED`・`POSSIBLE`）、`UNDETERMINED`（手がかりがぶつかって決められない。候補群の確信度を 1 段下げています）。`responses` に応答ごとの事実があります: 要求に資格（Cookie・Authorization）があったか（`credentials`。値は残していません）、同じ読み込みで後に同じ口（メソッド・Origin・path）が 2xx を返したか（`recovered`）、やり直しの結果（`retryStatuses`）、画面の誤りの表示（`errorDisplay`: role=alert・aria-live=assertive・見出し・aria-invalid の欄の近くに、誤りの語があったか）、承認したサービスの応答か（`approvedService`）、本文の要旨（`bodySummary`。許した鍵だけ・200 文字まで。秘密に見える値は残さず `secretLike` の印だけ）。`summary.json` の `httpErrorsNotCounted` は、正常の分岐（`EXPECTED_BRANCH`: 回復して、画面に誤りがない 4xx）として指摘にしなかった応答の数と事実です。',
  /** AUD-6b: リンクの確かめの読み方。 */
  linkChecksNote:
    '`links.json` は、ページのリンクごとの確かめの状態です。`status` が `NAVIGATED`（行き先のページを読んで確かめた。`navigation` に、ビューポートごとの状態の番号・最後の URL・リダイレクトの鎖）、`STATIC_CANDIDATE`（外部のリンク・電話やメールのリンク・書き方が正しくない href。開いて確かめていない）、`UNVERIFIED`（サイトの中のリンクで、行き先を読んでいない。`unverified` に理由と、次に要る手順）のどれかです。理由が `OUTSIDE_READ_SCOPE` のリンクは、行き先が点検の範囲の外なので、意図して読んでいません。理由が `REPRESENTED_BY_SAMPLE` のリンクは、似た画面の見本を 1 つ読んだので、意図して読んでいません（`run.json` の `pagesRepresentedBySample` に場所ごとにあります）。`access` は、行き先が開けたか（`OPEN`）、BeakSight が止めたか（`BLOCKED`）、権限がないという応答か（`NO_PERMISSION`）です。`counts` の `unverified` は、リンク切れ（`navigatedBroken`）や確かめたリンクとは別の数で、点検の範囲の外のリンク（`outsideReadScope`）と、見本で代表した行き先へのリンク（`representedBySample`）を含みません。1 行は、リンク元のページ（`sourcePageId`）と href（`href`。正規化の前）の組です。`resolvedUrl` は正規化した URL、`targetPageId` は行き先の画面、`anchorText` はアンカーの文字、`occurrences` は同じ組の置き場所の全部（ビューポートごとの link の記録と、同じページの別の位置。`sourcePageId`・`evidenceId`・`anchorText`）です。`navigation` の `redirectChain` は行き先を開いたときのリダイレクトの列（URL と状態の番号を順に）、`finalUrl` は最後の URL、`httpStatus` は最後の応答の状態の番号です。指摘の `links` は、その指摘が指す行（`links.json` の JSON Pointer。例: `/links/3`）で、行き先のページの応答の指摘（`HTTP_4XX`・`HTTP_5XX`）はそのページへのリンクの行を全部、内部リンクの指摘（`BROKEN_INTERNAL_LINK`）はそのリンク元からの行を指します。2 つの指摘が同じ行き先なら、`groupingKeys` の `linkTarget` が同じ値です。今ある記録だけで作り、新しく移って確かめてはいません。',
  /** COV-4 の区切り 3: 操作で開いた状態の監査の読み方。 */
  openedStatesNote:
    '見るだけの点検で、押して開いた状態（タブ・折りたたみ・窓など）も、読み込み直さずに点検しました。開いた状態の記録と指摘は、段（`capture.phase`）が `opened-state`、状態の ID（`capture.stateId`）の終わりが `:state-<番号>` で、画像は `…/<viewport>/state-<番号>/viewport.png` です。同じ作りの開いた状態は、点検全体で 1 回だけ点検しました。`summary.json` の `openedStates` は、点検した数（`audited`）、同じ作りを前に点検したので点検しなかった数（`sameStructureSeen`）、途中までの数（`partial`）と、開く前の画面と同じ指摘だったので除いた数（`duplicateFindingsDropped`）です。',
  /** R12-U3: Mobile で確かめ直さなかった操作の候補の読み方。 */
  mobileInteractionNote:
    '操作の候補のうち、Desktop の同じページに同じ候補（識別・同じ識別の中の順番・見えるかが同じ）があったものは、Mobile で確かめ直していません。'
    + 'その数は、page.json の `viewports.mobile.interactionCandidatesSameAsDesktop` にあります（Mobile で候補を見つけたページだけ）。',
  /** 設計者の判断 2026-11-11: 同じ口のくり返しをまとめた記録の読み方。 */
  repeatedReadsNote:
    '同じ宛先（method・Origin・path）へ、成功した読み取りがくり返されたときは、`page.json` の network の記録に 1 件ずつ並べず、`repeatedReads` にまとめました。最初の 1 件は、今までどおり 1 件の記録として残り（`firstRequestId`）、まとめた記録には、件数（`count`）、最初と最後の時刻、転送量の合計、最初の 1 件といちばん遅かった 1 件の URL と時間の内訳、query の値の違いの数があります。HTTP の誤り（4xx・5xx）・読み込みの失敗・止めた要求は、まとめずに 1 件ずつ残しています。`summary.json` の `repeatedReads` は、まとめた記録の数（`groupCount`）、その中の要求の数（`requestCount`）と、1 件ずつ並べなかった要求の数（`unlistedRequestCount`）です。',
  /** BS-1: 計測タグの一覧の節。 */
  measurementTagsHeading: '計測のタグの一覧',
  /** BS-1: 計測タグの一覧の読み方（引数は `measurement-tags.json` の名前）。事実と、確かめていないことを分ける。 */
  measurementTagsNote: (name: string): string =>
    `${name} は、BeakSight が記録した要求の中に、決まった計測のサービス（タグの管理の入れ物・分析・広告）の読み込みを観測した事実の一覧です。行は種類（\`service\`）と識別子（\`tagId\`）の組ごとで、サイト全体で同じ構成が繰り返されても 1 行です。行ごとに、観測したページ（\`pageIds\`・\`pageCount\`）、ビューポートごとの観測の有無（\`viewports\`）、要求の数（\`requestCount\`。同じ宛先のくり返しをまとめた記録の分を含む）と種類（\`requestKinds\`）、結果の数（\`results\`: 応答の状態の番号の範囲、\`REQUEST_FAILED\` 失敗、\`BLOCKED\` BeakSight が止めた、\`NO_RESPONSE\` 応答を観測していない）、根拠の参照（\`evidence\` の \`path\` と \`pointer\`）があります。\`countsByGroup\` は分け方ごとの行の数です。\`limits\` は限界の事実です: Run の状態と、読み込めなかったページ・まだ見ていないページ・理由の数、監査の送信の扱い（\`auditSendPolicy\`）、計測のサービスへの BeakSight が止めた要求の数（\`blockedRequestCount\`）。一覧にないサービスと、ページの中の記述（埋め込みの設定）からの検出は数えていません。分かっているのは読み込みを観測したことだけで、設置した人・設定の中身・送り先で受け付けられたか・成果の計上（重なり・漏れ）は確かめていません。候補にするときは、これらを断定しないでください。要求の URL の値は伏せてありますが、この一覧の識別子だけは残しています（ページに公開で書かれる値です）。`,
  /** BS-2: 主要な行動の候補の位置の節。 */
  keyActionsHeading: '主要な行動の候補の位置',
  /** BS-2: 主要な行動の候補の位置の読み方（引数は `key-actions.json` の名前）。事実と、確かめていないことを分ける。 */
  keyActionsNote: (name: string): string =>
    `${name} は、押せる要素（リンク・ボタン）のうち、決まった行き先の型（電話 \`tel\`・メール \`mailto\`）、メッセージのサービスのホスト、汎用の語（予約・問い合わせ・購入など）に当たったもの（主要な行動の候補）の位置の事実です。\`pages\` はページとビューポートごとの行で、候補ごとに種類（\`kind\`: \`PHONE\`・\`EMAIL\`・\`MESSAGE\`・\`BOOKING\`・\`CONTACT\`・\`PURCHASE\`・\`OTHER\`）、名前（\`name\`。電話番号とメールアドレスに見える文字は伏せてあります）、文書の中の位置（\`top\`・\`height\`。px）、最初の画面に入るか（\`inFirstView\`）、画面に止まって動かない表示の中か（\`fixed\`）、見えるか（\`visible\`）、ページの高さ（\`pageHeight\`）に対する位置の割合（\`positionRatio\`。固定の表示は \`null\`）、ページに共通の部分（メニューなど。データを除いた path の違う 2 つ以上のページに、同じ要素として出る候補）か（\`sharedFrame\`）があります。文書がスクロールせず内側の入れ物がスクロールする画面は、ページの高さがその入れ物の高さ（\`pageHeightBasis\` が \`INNER_SCROLL_CONTAINER\`）で、入れ物の中の候補（\`inScrollContainer\`）だけ、入れ物の中の位置と割合です。高さが分からない行（\`pageHeightBasis\` が \`UNKNOWN\`）は、割合を出していません。\`summary\` は、種類ごとの候補を持つページの数（\`pagesWithKind\`。本文の候補 \`pagesWithKindInBody\` と、共通の部分の候補 \`pagesWithKindInSharedFrame\` に分けた数も）、固定の表示の候補のあるページの数、最初の画面に候補がないページの数、ページの高さの分布です。\`scope\` は、探した範囲（要素の種類・行き先の型・ホスト・語の一覧）です。\`actions\` が空の行は、この範囲で見つからなかったという意味で、候補が「ない」とは限りません（画像の中の文字・名前のないアイコン・ほかの言い回しは拾えません）。固定の表示の覆いの指摘の \`verification.keyActions\` は、覆う側（\`overlayKinds\`）と覆われる側（\`coveredKinds\`）の候補の種類と、押せないかを確かめた証拠の有無（\`pressCheck\`。\`NOT_CHECKED\` は、画面の上で重なっているだけで、操作の支障は確かめていない）です。どれが大事かは、利用者の目的で決めてください。`,
  /** R12-U6: 要素のページの中の置き場所の読み方。 */
  pagePlaceNote:
    'ページの中の置き場所: リンク・重複する id・見出しの順の要素に、ページの中の置き場所を付けています。値は `HEADER`（ヘッダー）・`NAV`（メニュー）・`MAIN`（本文）・'
    + '`ASIDE`（補足の欄）・`FOOTER`（フッター）・`DIALOG`（小窓）・`NONE`（どれにも入らない）で、要素と祖先の landmark（`header`・`nav`・`main`・`aside`・`footer`・'
    + '`dialog` の要素と、`banner`・`navigation`・`main`・`complementary`・`contentinfo`・`dialog`・`alertdialog` の role）のうち、要素に最も近いものから決めます'
    + '（`article`・`section` などの中の `header`・`footer` は、ヘッダー・フッターにしません）。リンクは `links.json` の `occurrences` の `place`、重複する id は '
    + '`page.json` の DOM の記録の `duplicateIds` の `places`（同じ id の要素ごとに文書の順）、見出しの順（axe の `heading-order`）は accessibility の記録の要素の '
    + '`headingPlace`（`place` は今の見出し、`previousPlace` は文書の順で 1 つ前の見出し、置き場所が違えば `crossesLandmark` が `true`）です。axe の判定はページ全体の'
    + '見出しの順で、置き場所では変えていません。リンク切れ（`BROKEN_INTERNAL_LINK`）と重複する id（`DUPLICATE_ELEMENT_ID`）の指摘は、`groupingKeys` の `pagePlace` に'
    + '置き場所を持ち、`finding-groups.json` の群は `pagePlaces` にまとめます。`HEADER`・`NAV`・`FOOTER` だけの群が多くのページ（`pageCount`）に出ていれば、共通の部品'
    + '（ヘッダー・メニュー・フッター）を 1 か所直せば消える候補です。前の版の記録には置き場所がありません。',
  /** AUD-6c: 性能の値の観測の範囲の読み方。 */
  performanceObservationsNote:
    '`summary.json` の `performanceObservations` は、性能の記録ごとの観測の範囲です。`stage` は測った段、`observedForMs` はページの読み込みの始まりから測った時までの時間（ms）、`operations` は測る前に BeakSight がページにした操作（縦に動かした `scrolled`、通知の枠の閉じるボタンを押した `notificationFramePressed`）です。`inp` が `NOT_OBSERVED` のときは、操作がなかったので INP を観測していません（良いという意味ではありません）。`slowMetrics` は、境界を超えた指標（LCP・FCP・TTFB）です。遅い記録の `breakdown` は時間の内訳で、`waitUntilFirstDataRequestMs` は最初のデータの要求（fetch・XHR）が始まるまでの待ち、`firstDataRequest.communicationMs` はその要求の通信の時間（Resource Timing）です。',
  /** R12-U5: 性能の内訳・network の timing・レイアウトの移動・測った条件の読み方。 */
  performanceBreakdownNote:
    '性能の内訳: 遅い記録の `breakdown` の `phases` は区間ごとの時間で、`source` が `NAVIGATION`（Navigation Timing の `redirect`・`dns`・`connect`・`waiting`・`download`）、'
    + '`TTFB`（web-vitals の `waitingDuration`・`cacheDuration`・`dnsDuration`・`connectionDuration`・`requestDuration`）、`FCP`（`timeToFirstByte`・`firstByteToFCP`）、'
    + '`LCP`（`timeToFirstByte`・`resourceLoadDelay`・`resourceLoadDuration`・`elementRenderDelay`）です。`status` が `NOT_OBSERVED` の区間は、ブラウザが報告しなかったか、'
    + '前の版の記録にない区間で、0 ms や速いという意味ではありません（リダイレクトがなかったときも `NOT_OBSERVED` です）。`firstDataRequestStatus` は、最初のデータの要求が'
    + 'あった（`OBSERVED`）、資源を観測できてデータの要求がなかった（`NONE`）、資源を観測できなかった（`NOT_OBSERVED`）を分けます。値の元は `page.json` の performance の記録'
    + '（`webVitals` の各指標の `attribution`、`navigationTiming` の区間の時刻。0 は報告しなかった区間）です。LCP の `attribution` には、要素のタグ（`elementTag`）・'
    + '描画の大きさ（`elementSize`）・描画の時刻（`renderTime`）・資源の転送量（`resourceTransferSize`）と届き方（`resourceDeliveryType`。空の文字は通信で取ったもの）も'
    + 'あります。network の記録の要求ごとの `timing` は、`startTime` が要求の始まり（1970 年からの ms）、ほかの欄が `startTime` からの ms です（DNS は `domainLookupStart`〜'
    + '`domainLookupEnd`、接続は `connectStart`〜`connectEnd`、TLS は `secureConnectionStart`〜`connectEnd`、応答待ちは `requestStart`〜`responseStart`、受信は `responseStart`〜'
    + '`responseEnd`）。-1 は観測しなかった欄です。性能の記録とは別の記録なので、同じ URL で照らし合わせます。レイアウトの移動: CLS の `attribution.shifts` は、CLS の値を作った移動ごとの時刻・値・直前の入力の印（`hadRecentInput`）・'
    + 'source の数（`sourceCount`）と、source ごとの動く前と後の矩形（`previousRect`・`currentRect`）です。移動の直前の画像は撮れないので、代わりに新旧の座標を残しています。'
    + 'BeakSight が縦に動かす前に読んだ CLS は `clsBeforeScroll`、そのときのスクロールの位置は `scrollPositionBeforeScroll` です（BeakSight のスクロールは入力ではないので、'
    + 'スクロールの間の移動も CLS に数えられます。判定は今までどおり `webVitals.CLS` で行います）。同じ記録の CLS から作った指摘（`POOR_CLS` と `DYNAMIC_LAYOUT_SHIFT`）は、'
    + '`groupingKeys` の `layoutShift` が同じ値です。測った条件: 性能は、ページとビューポートごとに、新しい Context（空のキャッシュ）の初回の読み込みで 1 回だけ測ります'
    + '（`measurementConditions`。測り直していません）。',
} as const);
