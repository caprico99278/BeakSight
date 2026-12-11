/**
 * HTML の報告と、書き込みの報告の文（`src/report/**` が使う。Finding の `message` は Rule が持つので、ここで作り直したり、言い換えたりしない）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import type { FindingCategory, PageSamenessDepth } from '../../core/contracts.js';
import { deepFreeze } from '../../core/immutable.js';
import { listText } from './common.js';
import { LOCAL_UI_WRITE_TEXT } from './local-ui-write.js';

/** EV-2: 指摘の保留の理由（`FINDING_HOLD_REASONS`）ごとの、利用者向けの 1 文（報告の画像の欄に出す）。 */
export const FINDING_HOLD_REASON_TEXT = deepFreeze({
  TARGET_NOT_IN_IMAGE: '画像に問題の場所が写っていないため、確かめを待っています。',
  PAGE_NOT_READY: '画面の準備が終わっていなかったため、確かめを待っています。',
  NOT_OPERATED: '問題の場所まで動かして撮れなかったため、確かめを待っています。',
  EVIDENCE_MISMATCH: '記録と画像の状態がずれたため、確かめ直しを待っています。',
  PAGE_READINESS_UNKNOWN: '画面の準備ができたかが分からなかったため、確かめを待っています。',
} as const);

/**
 * DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md` 3 章）: 報告のまとめの 1 文（軽い点検にした画面の数と、点検を省いた画面の数）。どちらも 0 なら
 * `null`（文を出さない）。数の書き方は、呼ぶ側の書き方（`count`）。
 */
export const samenessSummaryText = (lightPages: number, samePages: number, count: (value: number) => string): string | null => {
  const sentences = [
    ...(lightPages > 0 ? [`同じ作りの画面が多かったので、2 つ目からは画面の崩れなど主な点だけを確かめました（${count(lightPages)} 画面）。`] : []),
    ...(samePages > 0 ? [`中身がまったく同じ画面 ${count(samePages)} 個は、点検を省きました。`] : []),
  ];
  return sentences.length === 0 ? null : sentences.join('');
};

/**
 * 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 報告の要点の 1 文（読んでいない画面の数と、場所ごとの数）。読んでいない画面が
 * なければ `null`（文を出さない）。数の書き方は、呼ぶ側の書き方（`count`）。
 */
export const samplingSummaryText = (places: readonly { readonly path: string; readonly count: number }[], count: (value: number) => string): string | null => {
  const total = places.reduce((sum, place) => sum + place.count, 0);
  if (total === 0) {
    return null;
  }
  const byPlace = listText(places.map((place) => `「${place.path}」の下 ${count(place.count)} 件`));
  return `似た画面は見本だけ読みました（${count(total)} 件を読んでいません。${byPlace}）。`;
};

/**
 * 同じ型の画面は 1 件だけ詳しく点検する（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3）: 報告の要点の 1 文（見本で代表した画面の数）。代表した画面が
 * なければ `null`（文を出さない）。数の書き方は、呼ぶ側の書き方（`count`）。
 */
export const templateSummaryText = (representedPages: number, count: (value: number) => string): string | null =>
  (representedPages === 0 ? null : `同じ型の画面は 1 件だけ詳しく点検しました（${count(representedPages)} 件は型の確かめだけ）。`);

/** 同じ型の画面は 1 件だけ詳しく点検する: 報告の要点の、型ごとの見本の一覧の文言。 */
export const TEMPLATE_SAMPLES_TEXT = deepFreeze({
  lead: '型ごとに、詳しく点検した見本の画面です。かっこの中は、同じ型なので型の確かめだけにした画面の数です。',
  item: (representedPages: number, count: (value: number) => string): string => `（同じ型の画面 ${count(representedPages)} 件）`,
});

/**
 * DUP: 画面ごとの 1 文（`LIGHT` は同じ作りのしっかり点検した画面、`SAME` は同じ内容の点検した画面、DEF-403 の `FAMILY` は同じ家族のしっかり点検した画面。
 * `pageUrl` はその画面の URL）。
 */
export const samenessPageText = (depth: PageSamenessDepth, pageUrl: string): string => {
  switch (depth) {
    case 'LIGHT':
      return `「${pageUrl}」の画面と同じ作りなので、軽い点検にしました。`;
    case 'SAME':
      return `「${pageUrl}」の画面と同じ内容なので、点検を省きました。`;
    case 'FAMILY':
      return `「${pageUrl}」の画面と同じ作りなので、画面の幅を変えた確かめと、フォーカスの確かめを省きました。`;
    case 'TEMPLATE_REPRESENTED':
      return `「${pageUrl}」の画面と同じ型なので、詳しい点検を省き、型の確かめだけをしました。`;
  }
};

/** HTML の部品（`src/report/html-components.ts`）が示す、日本語の文言（PL-R: 報告だけの文言。画面と同じやさしい言葉。設計書 5 章）。 */
export const REPORT_COMPONENT_TEXT = deepFreeze({
  /** Finding の表の列の見出し（`renderFindingRow` のセルの順）。 */
  findingColumns: ['重さ', '種類', '内容', 'ページ', '画面の幅', '規則', '証拠', '画面の写真'],
  /** OP-3: 報告の本文の、やさしい語の Finding の表の列の見出し（規則と証拠は、末尾の記録の段）。 */
  plainFindingColumns: ['重さ', '種類', '内容', 'ページ', '画面の幅', '画面の写真'],
  /** 該当するものがない。 */
  none: 'なし',
  /** ページによらない Finding（例: ページ間の Finding）のページの欄。 */
  pageIndependent: 'ページによらない',
  /** ビューポートによらない Finding のビューポートの欄。 */
  viewportIndependent: '画面の幅によらない',
  /** Finding の行のページの欄の、ページの一覧（文書の中のアンカー）へのリンク（U16c）。 */
  pageDetailLink: 'ページごとの結果で見る',
  /**
   * OP-G2（OP-G の指示書の 7。OP-3 の続き）: 報告の本文の、やさしい語の Finding の行の「種類」の欄で、表示カタログの名前（`FINDING_CATEGORY_CATALOG` の `label`）が
   * 技術の語の種類だけの、やさしい名前（ここにない種類は、表示カタログの名前のまま）。表示カタログの名前は、記録の段・CLI・ChatGPT 用のファイルのまま。
   */
  plainCategoryLabels: {
    HTTP: 'ページの返事',
    DOM: 'ページの作り',
  } satisfies Partial<Record<FindingCategory, string>>,
} as const);

/** Finding の行の、Rule の版（例: `版 2`）（U16c）。 */
export const ruleVersionText = (version: number): string => `版 ${version}`;

/** スクリーンショットへのリンクの文言（例: `デスクトップ・表示範囲`）。ラベルは、表示カタログのもの。 */
export const screenshotLinkText = (viewportLabel: string, captureTypeLabel: string): string =>
  `${viewportLabel}・${captureTypeLabel}`;

/** AUD-1c: 発表の前の確かめで、ファイルがなかった画像の印（スクリーンショットの参照の名前の後に添える）。 */
export const screenshotMissingText = '画像がありません';

/** AUD-3d: 幅の走査の幅の画像のリンクの文言に添える幅（例: `（幅 800 px）`）。幅は書式の関数で整えたもの。 */
export const screenshotStressWidthText = (widthText: string): string => `（幅 ${widthText}）`;

/** DEF-376: 分けて撮った全体の画像のリンクの文言に添える、何枚目か（例: `（3 枚中 2 枚目）`）。数は書式の関数で整えたもの。 */
export const screenshotPieceText = (countText: string, numberText: string): string => `（${countText} 枚中 ${numberText} 枚目）`;

/** DEF-375 の M-9: 押して変わった部分の画像のリンクの文言に添える、何番目の開いた状態か（例: `（2 番目に開いた状態で、押して変わった部分）`）。番号は書式の関数で整えたもの。 */
export const screenshotOpenedStatePartText = (numberText: string): string => `（${numberText} 番目に開いた状態で、押して変わった部分）`;

/** AUD-3d: 指摘の対象の場所の画像へのリンクの文言（報告の本文）。 */
export const findingImageRegionLinkText = '問題の場所の画像';

/** AUD-3d: 画像の上の、対象の場所の易しい説明（例: `左から 0 px、上から 12 px の所の、横 400 px・縦 60 px の範囲`）。値は書式の関数で整えたもの。 */
export const findingImageRegionPlaceText = (left: string, top: string, width: string, height: string): string =>
  `左から ${left}、上から ${top} の所の、横 ${width}・縦 ${height} の範囲`;

// ---------------------------------------------------------------------------------------------------------------
// HTML レポート（`src/report/html-report.ts`。U16c）
// ---------------------------------------------------------------------------------------------------------------

/** 開始の日時の項目の名前（Run の開始の日時と、実行の記録の表の列の見出し。R6）。 */
const STARTED_AT_LABEL = '開始の日時';

/** 終了の日時の項目の名前（Run の終了の日時と、実行の記録の表の列の見出し。R6）。 */
const FINISHED_AT_LABEL = '終了の日時';

/**
 * HTML レポートが示す、日本語の文言。節の名前と説明は、表示カタログ（`REPORT_SECTION_CATALOG`、`REPORT_CATEGORY_SECTION_CATALOG`）が
 * 持つ。ここには、節の中の小見出し、項目の名前、表の列の見出し、補足の文を置く。
 * PL-R（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 14 章、5 章）: 報告だけの文言なので、画面と同じやさしい言葉にした（監査 → 点検、Run → 点検の回、
 * 指摘 → 問題、ビューポート → 画面の幅、Evidence → 証拠 など）。CLI と ChatGPT 用のファイルと共有する文言（`RUN_SUMMARY_TEXT`・`AUDIT_SEND_TEXT` など）は、
 * ChatGPT 用のファイルの中身を変えないため、ここでは変えない。
 */
export const HTML_REPORT_TEXT = deepFreeze({
  /** 文書の題（`<title>` と `<h1>`）。 */
  title: 'BeakSight 点検の結果',
  /** 指摘のない節の文。 */
  noFindings: 'この種類の問題は、見つかりませんでした。',
  /** 節の中の、指摘の件数の項目。 */
  findingCount: '問題の数',
  /** 未完了の理由の表の列の見出し。 */
  reasonColumns: ['記号', '説明', 'くわしい記録'],
  /** T44c: 未完了の理由の説明の後に出す、次にできること（`INCOMPLETE_REASON_NEXT_STEPS` の文）。 */
  reasonNextStep: (text: string): string => `次にできること: ${text}`,
  /**
   * PL-R: 冒頭の「まとめ」の段（表示用モデルの `overview` と `summary` を描くだけ）。何を見たか、問題の数（重さごと）、大事な 3 つ、見なかったもの。
   */
  overview: {
    /**
     * OP-H（撮影 UI-W4 の 3）: チェックした画面がある点検の、監査の段の報告のまとめの 1 行（この後の書き込みの段で登録・更新する。監査の段の「読み取りだけ」は、
     * 監査の段の事実のまま残す）。
     */
    plannedWrites: 'この点検では、この後に、チェックした画面でテスト用のデータを登録・更新します。結果はサイトの画面に出ます。',
    /** WSO: 「チェックした画面だけ」の点検の報告のまとめの 1 行（ChatGPT 用バンドルも同じ文）。 */
    checkedScreensOnly: (pageCount: string): string => `チェックした画面だけを点検しました（${pageCount} 画面）。ほかの画面は見ていません。`,
    scopeHeading: '何を見たか',
    site: '点検したサイト（はじめのページ）',
    result: '点検の結果',
    discoveredPages: '見つけたページ',
    checkedPages: '開いて見たページ',
    countsHeading: '見つかった問題の数',
    /** 問題（サイト品質の指摘。安全は分けて数える）の数の文。 */
    problemsFound: (countText: string): string => `問題が ${countText}見つかりました。`,
    /** AUD-9c: 問題を同じ作りの所でまとめた数の文（引数は書式にかけた数）。 */
    problemGroups: (countText: string): string => `同じ作りの所でまとめると ${countText} か所です。`,
    noProblems: '問題は見つかりませんでした。',
    countsNote: '重さごとの数です。「安全」は、サイトのデータを変えないように止めた送信などの記録で、問題の数には入れません。',
    topHeading: '大事な問題（重い順に 3 つまで）',
    /** 大事な問題の 1 件の、出た回数とページの数。 */
    problemTimes: (countText: string, pagesText: string): string => `（${countText}、${pagesText} ページ）`,
    /** ページによらない問題（いくつかのページを比べた問題など。ページの数が 0）の、出た回数だけ。 */
    problemTimesWithoutPages: (countText: string): string => `（${countText}）`,
    /** 大事な問題から、種類ごとの問題の表の行へのリンク。 */
    problemLink: 'くわしく見る',
    notCheckedHeading: '見られなかったところ',
    notFullyCheckedPages: (pagesText: string): string => `最後まで見られなかったページが ${pagesText} ページあります。`,
    runReasonsCaption: '点検の全体で見られなかった理由',
    pageReasonsCaption: 'ページで見られなかった理由',
    /** ページの理由の 1 行（説明と、その理由のあったページの数）。 */
    pageReason: (description: string, pagesText: string): string => `${description}（${pagesText} ページ）`,
    nothingLeft: '見られなかったところは、ありません。',
  },
  /** 記録の段（前の要約の節）の、HTML レポートだけで使う文言（CLI と共通の文言は `RUN_SUMMARY_TEXT`）。 */
  summary: {
    runHeading: '点検の回',
    runId: '点検の回の ID',
    allowedOrigins: '点検してよいサイトのアドレス（許可 Origin）',
    startedAt: STARTED_AT_LABEL,
    finishedAt: FINISHED_AT_LABEL,
    countsHeading: '問題の数（くわしく）',
    countsNote: 'サイトの問題（エラー、警告、情報）と安全は、分けて数えます。',
    countColumns: ['区分', '重さ', '数'],
    totalFindings: '問題と記録の合計',
    safetyInvariantViolations: '安全の決まりに反したこと',
    /** BN-d: BeakSight の遮断と指摘の関係の件数の説明と、バンドルの本体の指摘の件数の項目（区分の名前は `BEAKSIGHT_BLOCK_RELATION_CATALOG`）。 */
    blockRelationNote:
      'サイトの問題を、BeakSight が止めた要求との関係で分けて数えます。「遮断が原因」と「遮断の影響の可能性」の問題と安全の記録は、ChatGPT 用のファイルの本体（findings.json）から外し、別のファイルに理由つきで残します。',
    blockRelationCount: (label: string): string => `サイトの問題のうち「${label}」`,
    bundleMainFindings: 'ChatGPT 用のファイルの本体の問題',
    /** AUD-2d: ページが落ち着く前だけに見え、落ち着いた後に確かめ直したら消えた問題の件数（本体の数に含めない）。 */
    initialOnlyFindings: 'ページが落ち着く前だけに見えた問題（本体の数に含めていません）',
    /** AUD-2d の直し: ページが落ち着いた後に確かめ直して、新しく見つかった問題の件数（本体の数に含める）。 */
    lateFindings: 'ページが落ち着いた後に新しく見つかった問題（本体の数に含めています）',
    limitsHeading: '上限',
    limitColumns: ['上限', '設定', '届いたか'],
    limits: {
      maxPages: 'ページの数',
      maxDepth: 'リンクをたどる深さ',
      maxRuntime: '点検の時間',
    },
    reached: '届いた',
    notReached: '届いていない',
    unverifiedInteractions: '確かめられなかった、押す操作',
    unverifiedInternalLinks: '確かめられなかった、サイトの中のリンク',
    /** 「サイトへの負荷」の小節（見出しは `RUN_SUMMARY_TEXT.loadHeading`）の説明。 */
    loadNote: 'BeakSight が点検したサイトに送った要求の記録です。それぞれの処理が次の画面へ移るときは、いちばん短い間隔より長く空けました。',
    /**
     * 「サイトへの負荷」の小節の項目（`RunSummary.load` の順。許可 Origin への要求は、CLI と共通の `RUN_SUMMARY_TEXT.allowedOriginRequests`）。
     * ページの読み込みの回数は、間隔の判定に使った読み込みの開始の回数で、始められなかった読み込みを含む（多めに数える側。設計書 4.5）。
     */
    load: {
      minNavigationInterval: 'ページの読み込みの、いちばん短い間隔',
      maxInteractionsPerPage: '1 ページで押して確かめる操作の上限',
      navigationCount: 'ページの読み込みの回数（始められなかったものを含む）',
      pacingWait: '間隔を空けるために待った時間の合計',
      otherOriginRequests: '点検してよいサイトの外への要求',
      servedFromCache: '点検の回の全体で、取っておいた写しから返した要求',
      withheldOtherOrigins: '送らなかった、点検してよいサイトの外への要求',
    },
    /** 「実行の記録」の小節（`RunSummary.executions`。中断した Run の再開の設計書 4.8 の「表示」。R6）の見出し。 */
    executionsHeading: '起動の記録',
    /** 「実行の記録」の小節の説明。 */
    executionsNote:
      'BeakSight を起動した回ごとの、始めと終わりの日時と、終わり方です。途中で止まった点検の回を、続きから点検した起動を、再開として数えます。',
    /** 「実行の記録」の小節の項目（実行の回数と、再開の回数）。 */
    executions: {
      count: '起動の回数',
      resumeCount: '再開の回数',
    },
    /**
     * 実行の一覧の表の列の見出し（何回目、開始の日時、終了の日時、終わり方）。終わり方の欄は、表示カタログのラベル、コード、説明を示す。
     * 開始と終了の日時の列は、Run の開始と終了の日時と同じ名前にする。
     */
    executionColumns: ['何回目の起動', STARTED_AT_LABEL, FINISHED_AT_LABEL, '終わり方'],
    /** 「実行の環境」の小節。Playwright の版の項目は、CLI と共通の `RUN_SUMMARY_TEXT.playwrightVersion`。 */
    environmentHeading: '動かした環境',
    environment: {
      nodeVersion: 'Node.js',
      platform: 'OS',
      osRelease: 'OS の版',
      arch: 'CPU の種類',
      chromiumVersion: 'Chromium',
    },
  },
  interactions: {
    countsHeading: '結果ごとの数',
    notVerifiableHeading: '確かめられなかったものの、わけごとの数',
    listHeading: '押す候補ごとの結果',
    /** 候補ごとの結果の表の列の見出し。理由の欄は、コード、日本語の説明、詳細を示す（C18o）。 */
    columns: ['ページ', '画面の幅', '押したもの', '結果', '確かめられなかったわけ', '理由', '証拠'],
    /** OP-3: 本文の、候補ごとの結果の表の列の見出し（理由はやさしい説明だけ。コード・詳細・証拠は記録の段）。 */
    plainColumns: ['ページ', '画面の幅', '押したもの', '結果', '確かめられなかったわけ', 'くわしいわけ'],
    /** OP-3: 本文の「押したもの」で、名前のない部品（要素の名前と役割は記録の段）。 */
    unnamedTarget: '名前のない部品',
    noInteractions: '押す候補の記録はありません。',
  },
  safety: {
    guard: '送信を止める守り',
    guardEnabled: '使った',
    guardDisabled: '使わなかった',
    blockedActionsHeading: '止めた動き',
    blockedActions: {
      requests: '要求',
      navigations: 'ページの移動',
      externalActions: '外への動きのある操作',
      popups: '別の窓（ポップアップ）',
      downloads: 'ダウンロード',
      webSockets: '常時の接続',
      // SAFE-2 の 4: 違反にしない止めた記録と、外部スキームへの移動の試み（やさしい文。技術の名前は出さない）。
      frameChecks: '画面の中の枠で、どこのものか確かめられなかった移動',
      readNavigations: '画面を開くための移動で、届いたか分からなかったもの',
      externalApps: 'ほかのアプリ（メールや電話など）を開こうとした動き',
    },
    excludedInteractionCandidates: '安全のため外した、押す候補',
    invariantViolationCount: '安全の決まりに反したこと',
    record: '安全の記録',
    recordComplete: 'すべて記録した',
    recordTruncated: '上限に届き、一部を記録できなかった',
    lowerBoundNote: '安全の記録が上限に届いたので、止めた動きの数は少なめです。本当の数は、これより多いことがあります。',
    methodsCaption: '送り方（メソッド）ごとの、止めた要求',
    methodColumns: ['送り方（メソッド）', '数'],
    violationsCaption: '安全の決まりに反したことの一覧',
    violationColumns: ['記号', '内容（技術のくわしい記録）'],
    /** Q12（B-08）: 記録の段の、確かめの後片付けの不調の、記号ごとの数（起きたときだけ出す。違反でない記録）。 */
    cleanupAnomaliesCaption: '点検を止めずに記録した、ブラウザの中の不調の数（サイトへの送信が届くおそれのないもので、安全の決まりに反したことではありません）',
    cleanupAnomalyColumns: ['記号', '数'],
    /** 事象の一覧の小見出し（C16d。設計書 6.1.10）。遮断した事象と、記録だけの事象（外部スキームへの移動の試み。C18a）の両方を含む。 */
    eventsHeading: '安全のために止めたことの一覧',
    /** 事象の一覧の説明。 */
    eventsNote: 'ページの安全の記録（証拠）にあることを、ページ、証拠、種類の順に並べたものです。',
    /** 安全の記録が上限に達したときの、事象の一覧の注意。 */
    eventsTruncatedNote: '安全の記録が上限に届いたので、この一覧には、記録できなかったものが入っていません。',
    /** 事象の表の列の見出し（「候補」は Interaction の候補の ID。C16e）。 */
    eventColumns: ['種類', 'ページ', '画面の幅', '送り方（メソッド）', 'アドレス（URL）', '押す候補', '理由', '証拠'],
  },
  pages: {
    url: 'ページのアドレス',
    status: '状態',
    pageJson: 'ページの記録（page.json）',
    visibleText: '見えている文字',
    reasons: '見られなかった理由',
    viewportsHeading: '画面の幅ごとの状態',
    viewportColumns: ['画面の幅', '状態', '開いたアドレス', '最後に着いたアドレス', '返事の番号（HTTP）', '開いた結果', '見られなかった理由'],
    screenshotsHeading: '画面の写真',
    findingsHeading: 'このページの問題',
    retriesHeading: 'やり直す前の記録',
    retriesNote: '最後に開き直す前に行った試しの記録です。問題の数と、問題の参照には入れません。',
    retryColumns: ['試し', '開いた結果', 'くわしい記録', '証拠', '画面の写真'],
    noPages: 'ページの記録はありません。',
    /** OP-3: 本文のページの見出し（`numberText` は何番目かの `formatInteger`。ページの番号は記録の段）。 */
    heading: (numberText: string): string => `${numberText} ページ目`,
    /** OP-3: 本文の、画面の幅ごとの状態の表の列の見出し（返事の番号と開いた結果のコードは記録の段）。 */
    plainViewportColumns: ['画面の幅', '状態', '開いたアドレス', '最後に着いたアドレス', '見られなかった理由'],
  },
  /**
   * OP-3（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 14 章、`2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D12）: 末尾の記録の段に移した、
   * 本文の技術の記録（問題の規則と証拠、押して確かめた操作の理由のコードと証拠、安全の送り方と事象、ページの番号とファイルと返事の番号）。
   */
  record: {
    findingsHeading: '問題の技術の記録',
    // OP-R2: 本文はやさしい文なので、規則の文（Rule の `message`）は、ここに出す。
    findingsNote: '種類ごとの問題の、番号、規則と版、規則の文、証拠、画面の写真の記録です。',
    findingColumns: ['問題の番号', '規則', '規則の文', '証拠', '画面の写真'],
    interactionsHeading: '押して確かめた操作の技術の記録',
    interactionColumns: ['ページ', '押したもの', '理由', '証拠'],
    safetyHeading: '安全の技術の記録',
    pagesHeading: 'ページの技術の記録',
    pageColumns: ['ページ', 'ページの番号', 'ページの記録（page.json）', '見えている文字', '見られなかった理由（記号）'],
    viewportColumns: ['ページの番号', '画面の幅', '返事の番号（HTTP）', '開いた結果', '見られなかった理由（記号）'],
    /** ページのやり直す前の記録の表の題（`pageId` はページの番号）。 */
    retriesCaption: (pageId: string): string => `${pageId} のやり直す前の記録`,
    /** AUD-1c: 発表の前の確かめで見つからなかったファイル（画像など）の数（引数は書式にかけた数。1 以上のときだけ出す）。 */
    missingArtifacts: (count: string): string => `見つからないファイル（画像など）が ${count} 件あります。`,
  },
  /**
   * OP-3: 本文の送信の扱いの、やさしい説明（送り方の名前を書かない。送り方を書いた表示カタログの説明は、記録の段と ChatGPT 用のファイルのまま）。鍵は送信の扱いの一覧
   * （`AUDIT_SEND_POLICIES`）と同じ（網羅は `html-report.ts` の型）。
   */
  plainAuditSend: {
    READ_ONLY: 'ページが出す書き込みの送信は、すべて止めました。',
    // SD-3（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md`）: サイトの通信は止めない。削除の守りは BeakSight の操作の前の判定。
    PASS_EXCEPT_DELETE: 'サイトの通信は止めませんでした。BeakSight は、消す・取り消すなどのボタンを押しません。',
  },
} as const);

/** サイト品質や安全の区分ごとの合計の項目（例: `サイト品質の合計`）。ラベルは、表示カタログのもの。 */
export const severityGroupTotalText = (groupLabel: string): string => `${groupLabel}の合計`;

/** User-Agent の項目（例: `User-Agent（デスクトップ）`）。ラベルは、表示カタログのもの。 */
export const userAgentLabelText = (viewportLabel: string): string => `User-Agent（${viewportLabel}）`;

/** 何回目か（例: `1回目`）。再試行の前の試行の番号と、実行（起動）の番号（実行の記録の表。R6）の、共通の書き方。 */
export const ordinalText = (ordinal: number): string => `${ordinal}回目`;

/** 再試行の前の試行の番号（例: `1回目`）。 */
export const retryAttemptText = (attempt: number): string => ordinalText(attempt);

/** 再試行の前の試行の記録であることの印（例: `再試行の前の記録（1回目）`。Safety の事象の表。C16d）。 */
export const earlierAttemptRecordText = (attempt: number): string =>
  `${HTML_REPORT_TEXT.pages.retriesHeading}（${retryAttemptText(attempt)}）`;

/**
 * 書き込みの報告（`action-report.html` と書き込みのバンドルの目録。Task 32 の設計書 4.1。T32f）の文言。画面と同じ意味の文言は、`LOCAL_UI_WRITE_TEXT`
 * の値をそのまま使う（同じ文を 2 か所に書かない）。
 */
export const ACTION_REPORT_TEXT = deepFreeze({
  title: '書き込みの報告',
  humanEnteredValuesHeading: '人が入れた値が入りうる報告です',
  humanEnteredValuesBody:
    'この報告には、更新の前に画面から読んだ値や、照合の READ で画面から読んだ値が入っています。これらは BeakSight が作った値ではなく、テスト環境で人が入れた値かもしれません。共有する前に、中身を確かめてください。',
  /** 書き込みのバンドルの目録（`manifest.json`）に書く注意。 */
  bundleHumanEnteredValuesNotice:
    'このバンドルには、更新の前に画面から読んだ値や、照合の READ で画面から読んだ値が入っています。テスト環境で人が入れた値かもしれません。共有する前に、中身を確かめてください。',
  /** 結果ごとの先頭のお知らせ（ここにない結果には出さない）。 */
  resultNotices: {
    UNKNOWN: { heading: LOCAL_UI_WRITE_TEXT.unknownHeading, body: LOCAL_UI_WRITE_TEXT.unknownBody },
    PARTIAL: { heading: LOCAL_UI_WRITE_TEXT.partialHeading, body: LOCAL_UI_WRITE_TEXT.partialBody },
  },
  sections: {
    notices: '注意',
    summary: '結果',
    precheck: '送る前の確かめ',
    submission: '送信',
    // T40d: API の書き込みの要約の節（FORM の報告には置かない）。
    api: '送り方と API の要求の型',
    response: '応答',
    update: LOCAL_UI_WRITE_TEXT.diffHeading,
    readVerification: '照合の READ',
    guard: '送信の見張り（Guard）の記録',
    approval: '承認の要約',
    decisions: '人が決めたことと、BeakSight が自動で行ったこと',
  },
  labels: {
    result: LOCAL_UI_WRITE_TEXT.columns.result,
    reason: LOCAL_UI_WRITE_TEXT.columns.reason,
    kind: '種類',
    job: LOCAL_UI_WRITE_TEXT.columns.job,
    run: 'Run',
    scenario: '書き込みの手順',
    revision: '何回目の変更か',
    grant: '実行の許可',
    recordId: LOCAL_UI_WRITE_TEXT.columns.recordId,
    reservation: '予約の締め（ワーカーの判定）',
    startedAt: '始めた日時',
    finishedAt: '終えた日時',
    candidateDigest: '画面の候補',
    blockReason: LOCAL_UI_WRITE_TEXT.columns.blockReason,
    submission: LOCAL_UI_WRITE_TEXT.columns.submission,
    actionPath: '送り先',
    submittedAt: LOCAL_UI_WRITE_TEXT.columns.submittedAt,
    httpStatus: LOCAL_UI_WRITE_TEXT.columns.httpStatus,
    judgement: LOCAL_UI_WRITE_TEXT.columns.responseJudgement,
    judgedAt: '判定した日時',
    target: LOCAL_UI_WRITE_TEXT.columns.target,
    readCheck: 'READ の確かめの定義',
    readResult: LOCAL_UI_WRITE_TEXT.columns.readVerification,
    readDetail: '詳しい理由',
    readUrl: '読んだ URL',
    receipt: '承認の記録',
    approvalDigest: '承認の digest',
    approvedAt: '承認した日時',
    approver: '承認者',
    revokedAtStart: '始めた時点で撤回されていた',
    inputRule: '入力の規則の参照',
    // LZ-3c: 承認の期限・期限の日数・累積の上限は出さない（判定に使わない名残。承認は期限で切れない）。
    limits: '1 回の件数',
    grantIssuedAt: '許可を出した日時',
    grantExpiresAt: '許可の期限',
    grantConsumedAt: '許可を使った日時',
    reservationCount: '予約した件数',
    reservedAt: '予約した日時',
    cumulative: '使った件数',
    capturedAt: '要約を読んだ日時',
  },
  atStartNote:
    '承認の要約の値は、書き込みを始めた時点のものです。予約の締めと累積の件数の確定の値は、管理画面の書き込みの結果で確かめてください。',
  candidateDigest: {
    matched: '承認した候補と同じでした',
    notMatched: '承認した候補と違いました',
    notChecked: '確かめまで進みませんでした',
  },
  submittedValuesHeading: LOCAL_UI_WRITE_TEXT.submittedValuesHeading,
  noSubmittedValues: LOCAL_UI_WRITE_TEXT.noSubmittedValues,
  valueColumns: { field: LOCAL_UI_WRITE_TEXT.diffColumns.field, value: '値' },
  diffNote: LOCAL_UI_WRITE_TEXT.diffNote,
  diffColumns: LOCAL_UI_WRITE_TEXT.diffColumns,
  changedDiffHeading: LOCAL_UI_WRITE_TEXT.changedDiffHeading,
  keptDiffHeading: LOCAL_UI_WRITE_TEXT.keptDiffHeading,
  noUpdateEvidence: LOCAL_UI_WRITE_TEXT.noUpdateEvidence,
  matchedValue: LOCAL_UI_WRITE_TEXT.matchedValue,
  notMatchedValue: LOCAL_UI_WRITE_TEXT.notMatchedValue,
  undeterminedValue: LOCAL_UI_WRITE_TEXT.undeterminedValue,
  readNotExecuted: '照合の READ は行っていません（送らなかった、結果が成功でなかった、または更新の後の照合で止めました）。',
  expectationsHeading: '期待ごとの結果',
  expectationColumns: { kind: '期待の種類', expected: '期待', result: '結果', observed: '読んだ値' },
  /** 詳細の項目の期待（項目の名前と値）。 */
  detailExpectation: (field: string, value: string): string => `${field} = ${value}`,
  found: '含んでいた',
  notFound: '含んでいなかった',
  noGuard: '書き込みの段に入っていません。',
  guardLabels: {
    blockedByOtherRulesInWindow: '送信の窓の中で止めた要求',
    submissionWindowOpen: '終わりの時点で送信の窓が開いていた',
    documentCharsetRead: '文書の文字コードを読めた',
    responseDeliveryCanceled: '応答を画面に返せなかった',
    /** 送信の段だけの理由で止めた要求の数（理由のコード）。 */
    blockedByReason: (code: string): string => `送信の段で止めた要求（${code}）`,
    /** 送る中身の照合で止めた要求の数（理由のコード）。 */
    blockedByPayloadReason: (code: string): string => `送る中身の照合で止めた要求（${code}）`,
  },
  yes: 'はい',
  no: 'いいえ',
  none: LOCAL_UI_WRITE_TEXT.notApplicable,
  /** 1 回の件数（`perRunText` は `formatInteger` の結果。LZ-3c: 累積の上限は出さない）。 */
  limitsValue: (perRunText: string): string => `1 回の Run で ${perRunText} 件`,
  /** 使った件数（`usedText` は `formatInteger` の結果。LZ-3c: 上限は出さない）。 */
  cumulativeValue: (usedText: string): string => `${usedText} 件`,
  /** 入力の規則の参照（`revisionText` は `formatInteger` の結果）。 */
  inputRuleValue: (ruleSetId: string, revisionText: string, digest: string): string => `${ruleSetId}（版 ${revisionText}）・${digest}`,
  sideEffectsHeading: '副作用の確認',
  sideEffectColumns: { item: '項目', confirmed: '確かめたか' },
  sideEffectConfirmed: '確かめた',
  sideEffectNotConfirmed: '確かめていない',
  humanDecisionsHeading: '人が決めたこと',
  automatedActionsHeading: 'BeakSight が自動で行ったこと',
  /** T40d: API の書き込みの要約の節の項目名と文言（画面と同じ）。 */
  api: LOCAL_UI_WRITE_TEXT.api,
} as const);

// ---------------------------------------------------------------------------------------------------------------
// BS-2: 主要な行動の候補の位置（設計書 `2026-11-20-beaksight-key-action-positions-design.md` 2.4）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 主要な行動の候補の位置の文言の唯一の置き場所（HTML の節・バンドルの README）。見つけた候補の位置の事実だけを書き、どれが大事か・見つけやすいか・押せるかを
 * 確かめたとは書かない。種類の名前は表示カタログ（`KEY_ACTION_KIND_CATALOG`）。
 */
export const KEY_ACTION_TEXT = deepFreeze({
  heading: '主要な行動の候補の位置',
  /** いつも付ける限界の文。 */
  limitNote: '見つけた候補の位置の事実です。どれが大事か、利用者が見つけやすいか、実際に押せるかは確かめていません。見つからなかった候補が『ない』とは限りません。',
  // AUDR2: 本文と、ページに共通の部分（メニューなど。データを除いた path の違う 2 つ以上のページに同じ要素として出る候補）に分けた数も出す。
  columns: ['種類', '候補のあるページの数', '本文に候補のあるページの数', 'ページに共通の部分（メニューなど）に候補のあるページの数'],
  /** 固定の表示の中に候補があるページの数（引数は書式にかけた数）。 */
  fixedNote: (count: string): string => `画面に止まって動かない表示の中に候補があるページ: ${count}`,
  /** 最初の画面に見える候補がないページの数（引数は「ビューポートの名前 数」を並べた文）。 */
  firstViewNote: (items: string): string => `最初の画面に見える候補がないページ: ${items}`,
} as const);

/** AUD-6b: 検証できなかった指摘（`verification.status` が `UNVERIFIED`）の、次に要る手順（理由ごと。バンドルにだけ出す）。 */
export const FINDING_UNVERIFIED_NEXT_STEP_TEXT = deepFreeze({
  EVIDENCE_NOT_FOUND: '指摘が指す記録がありません。もう一度点検すると、記録をそろえられます。',
  EVIDENCE_FILE_MISSING: '指摘の画像などのファイルがありません。もう一度点検すると、ファイルをそろえられます。',
} as const satisfies Record<'EVIDENCE_NOT_FOUND' | 'EVIDENCE_FILE_MISSING', string>);

/** AUD-6b: 確かめていないリンクの、次に要る手順（理由ごと。バンドルの `links.json` にだけ出す）。 */
export const LINK_CHECK_NEXT_STEP_TEXT = deepFreeze({
  TARGET_NOT_AUDITED: '行き先のページを、まだ読んでいません。行き先を読む点検で確かめられます。',
  TARGET_NOT_NAVIGATED: '行き先のページを開けませんでした。行き先を読み直す点検で確かめられます。',
  // DEF-296: 巡回の候補から外した行き先（読む範囲の外・読まないパス・危険な語）。
  OUTSIDE_READ_SCOPE: '点検の範囲の外のページなので、読んでいません。',
  // 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 見本で代表した行き先。
  REPRESENTED_BY_SAMPLE: '似た画面の見本を 1 つ読んだので、このページは読んでいません。',
} as const satisfies Record<'TARGET_NOT_AUDITED' | 'TARGET_NOT_NAVIGATED' | 'OUTSIDE_READ_SCOPE' | 'REPRESENTED_BY_SAMPLE', string>);
