/**
 * 表示面をまたいで使う、文言の部品（観測できなかった値・書式の単位・一覧の書式・画面の区画の名前・書き込みの画面のチェックの案内）。
 * 一覧の区切り（`、`）で連ねるのは、このファイルの `listText`・`truncatedListText` だけ（UI Gate の CC-016）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';

/** 観測できなかった値の表示（上位の設計書 14.11）。0 や空文字、「良好」などで代えない。 */
export const NOT_OBSERVED_TEXT = '未観測';

/**
 * 画面のたたんだ区画（`apps/local-ui/src/components/AdvancedSettings.tsx`）の見出しの語の 1 か所（PL-3・PL-T。設計書
 * `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）。文の中で区画を指すときも、この語を読む（前は「詳しい設定」）。
 */
const ADVANCED_SETTINGS_SUMMARY_TEXT = '詳しい内容';

/** 文の中で区画を指すときの形（「詳しい内容」）。 */
export const ADVANCED_SETTINGS_REF_TEXT = `「${ADVANCED_SETTINGS_SUMMARY_TEXT}」`;

/** OP-F: サイトの画面の「登録・更新を試せる画面」の一覧の見出し（一覧の見出しと、まとめて実行の次にできることの文と、SPEC-4 のチェックの案内が使う）。 */
export const WRITE_SCREENS_HEADING_TEXT = '登録・更新を試せる画面';

/**
 * SPEC-4（設計書 `2026-11-14-beaksight-slim-and-simplify-design.md` 5.1）: 書き込みは一覧のチェックだけで決めるので、人に直させる文はチェックの案内にそろえる。
 * 技術の語（決まり・OK・手順）を使わない。
 */
export const RECHECK_WRITE_SCREEN_ACTION_TEXT =
  `サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」で、この画面にもう一度チェックを入れてから、次の点検を始めてください。`;

/** SPEC-4: BeakSight が自動で直せない画面の案内（チェックを外してもらう）。 */
export const UNCHECK_WRITE_SCREEN_ACTION_TEXT =
  `この画面は、今は試せません。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」で、この画面のチェックを外してください。`;

/** SPEC-4: 更新の下書きを BeakSight が作れないときの案内（人が直せることはない。登録は、チェックのまま試す）。 */
export const UPDATE_NOT_TRIABLE_ACTION_TEXT =
  `この画面の更新は試せません。登録は、サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」でチェックしたまま試せます。`;

/** 書式（`src/presentation/format.ts`）が付ける、日本語の単位。 */
export const FORMAT_UNIT_TEXT = deepFreeze({
  /** 秒（例: `1.5秒`、経過時間の `24分10秒`）。 */
  seconds: '秒',
  /** 件数（例: `3件`）。 */
  count: '件',
  /** 回数（例: `284回`。ページの読み込みの回数。サイトへの負荷の制御の設計書 4.5、4.8）。 */
  times: '回',
  /** 経過時間の日（例: `1日`、`2日3時間`。PL-4。自動ログインの回数の決まりの「1日 10回まで」）。 */
  days: '日',
  /** 経過時間の時間（例: `1時間5分`。設計書 4.8）。 */
  hours: '時間',
  /** 経過時間の分（例: `24分10秒`。設計書 4.8）。 */
  minutes: '分',
  /** OP-3: ふだんの画面の日時の月と日（例: `10 月 27 日 15:30`。`formatPlainDateTime`）。 */
  monthOfYear: '月',
  dayOfMonth: '日',
} as const);

// ---------------------------------------------------------------------------------------------------------------
// 文言の中の一覧の書式（Rule の Finding の文言と CLI の共通。C17a、CC-016）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 項目を、一覧の区切り（`、`）で1つの文字列に並べる（例: `エラー 3件、警告 2件`、`desktop: 404、mobile: 500`）。
 * 一覧の区切りは、このファイルの外に書かない（UI Gate で確かめる）。
 */
export const listText = (items: readonly string[]): string => items.join('、');

/**
 * 項目を `maxListed` 件まで並べ、超えた分は、残りの件数を添える（例: `u1、u2、u3、u4、u5、ほか 2 件`）。項目は並べ替え済みであること。
 * 入力は変えない。
 */
export const truncatedListText = (items: readonly string[], maxListed: number): string => {
  const rest = items.length - maxListed;
  return rest > 0 ? listText([...items.slice(0, maxListed), `ほか ${rest} 件`]) : listText(items);
};
