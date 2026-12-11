/**
 * 管理データの準備（`npm run setup:local`）と保存・サイトの設定の保存・画面の起動の文（`src/control/**`・画面のサーバと起動の部品・画面が使う）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { ADVANCED_SETTINGS_REF_TEXT, WRITE_SCREENS_HEADING_TEXT, listText } from './common.js';
import { cliFieldText } from './cli.js';

// ---------------------------------------------------------------------------------------------------------------
// 管理データの準備（`npm run setup:local`）と保存（Task 23 の設計書 4.3、4.6。T23d）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 利用者のファイルを消さない・上書きしないことを伝える文（設計書 4.3 の 3、4.6）。ファイルにかかわる理由の手順に、そのまま入れる。
 */
const CONTROL_FILES_KEPT_TEXT = 'BeakSight は、このファイルを消したり、上書きしたり、移したりしません。';

/** 名前を変えるか移せば、次の準備で新しく作られることの文（設計書 4.6。データベースを消す・作り直す機能はない）。 */
const CONTROL_RENAME_TO_RECREATE_TEXT =
  'そのファイルを別の名前に変えるか、別の場所へ移してから、もう一度 npm run setup:local を実行してください。新しい管理データが作られます。';

/** 理由ごとの、利用者への説明と、取るべき手順。 */
export interface ControlReasonText {
  /** 何が起きたか（表示される文）。 */
  readonly description: string;
  /** 利用者が取るべき手順。 */
  readonly action: string;
}

/**
 * 環境の確かめで止める理由ごとの説明と手順。理由の一覧は `src/control/environment/control-environment.ts` の
 * `CONTROL_ENVIRONMENT_FAILURE_REASONS` が持ち、書き漏れと余分は `src/control/setup-local.ts` で型で確かめる
 * （このファイルは `src/control/` を import しないため）。
 */
export const CONTROL_ENVIRONMENT_FAILURE_DESCRIPTIONS = deepFreeze({
  NODE_VERSION_UNSUPPORTED: {
    description: 'Node.js の版が古く、管理データ（SQLite）の機能を使えません。',
    action: 'Node.js 24 の最新の版（24.22.1 以上）を入れてから、もう一度実行してください。版は node -v で確かめられます。',
  },
  NODE_SQLITE_UNAVAILABLE: {
    description: 'この Node.js では、組み込みの SQLite（node:sqlite）を使えません。',
    action:
      'SQLite は Node.js に組み込まれているので、別に入れるものはありません。SQLite を止める指定（--no-experimental-sqlite。環境変数 NODE_OPTIONS の中を含む）があれば外し、それでも使えなければ Node.js 24 の最新の版を公式の配布から入れ直してください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * 管理データの部品が止める理由ごとの説明と手順（先頭の 2 つは環境の確かめの理由で、上と同じ文）。理由の一覧は
 * `src/control/store/store-errors.ts` の `CONTROL_STORE_FAILURE_REASONS` が持ち、書き漏れと余分は `src/control/setup-local.ts` で型で確かめる。
 */
export const CONTROL_STORE_FAILURE_DESCRIPTIONS = deepFreeze({
  ...CONTROL_ENVIRONMENT_FAILURE_DESCRIPTIONS,
  DATA_DIRECTORY_NOT_DIRECTORY: {
    description: '管理データを置くフォルダ（local-data）の位置に、フォルダではないファイルがあります。',
    action: `そのファイルを別の名前に変えるか、別の場所へ移してから、もう一度実行してください。${CONTROL_FILES_KEPT_TEXT}`,
  },
  DATA_DIRECTORY_NOT_WRITABLE: {
    description: '管理データを置くフォルダを作れないか、そのフォルダに書き込めません。',
    action: 'フォルダの書き込みの権限を確かめてください。リポジトリは、ローカルのディスクに置いてください（ネットワークのドライブや同期のフォルダでの動作は確かめていません）。',
  },
  NOT_A_SQLITE_FILE: {
    description: '管理データのファイルの位置に、SQLite ではないファイル（またはフォルダ）があります。',
    action: `${CONTROL_RENAME_TO_RECREATE_TEXT}${CONTROL_FILES_KEPT_TEXT}`,
  },
  NOT_A_BEAKSIGHT_DATABASE: {
    description: 'SQLite のファイルですが、BeakSight の管理データではありません。',
    action: `${CONTROL_RENAME_TO_RECREATE_TEXT}${CONTROL_FILES_KEPT_TEXT}`,
  },
  DATABASE_FROM_NEWER_VERSION: {
    description: 'この管理データは、今より新しい版の BeakSight で作られています。この版では読み書きしません。',
    action: `新しい版の BeakSight を使ってください。${CONTROL_FILES_KEPT_TEXT}`,
  },
  // LG-2: 基準の版（`src/control/store/control-schema-v17.ts` の `CONTROL_SCHEMA_V17`）より前の版。文の版の数は、テストで基準の版と比べる。
  DATABASE_FROM_OLDER_VERSION: {
    description: 'この管理データは、前の版（管理データの版 17 より前）の BeakSight で作られています。この BeakSight は、版 17 より前の管理データを開けません。読み書きしていません。',
    action: `${CONTROL_RENAME_TO_RECREATE_TEXT}前のデータは、名前を変えたファイルに残ります。${CONTROL_FILES_KEPT_TEXT}`,
  },
  DATABASE_LOCKED: {
    description: '別のプログラムが、管理データのファイルを開いているか、書き込んでいます。',
    action: '画面のサーバ（npm run ui）や、ほかにこのファイルを開いているプログラムを閉じてから、もう一度実行してください。',
  },
  DATABASE_READ_ONLY: {
    description: '管理データのファイルが読み取り専用で、書き込めません。',
    action: 'ファイルの読み取り専用の設定と、書き込みの権限を確かめてから、もう一度実行してください。',
  },
  DATABASE_WAL_UNAVAILABLE: {
    description: '管理データのファイルを、必要な書き込みの方式（WAL）にできません。ネットワークのドライブなどに置かれている可能性があります。',
    action: 'リポジトリをローカルのディスクに置いてから、もう一度実行してください。',
  },
  DATABASE_INTEGRITY_FAILED: {
    description: '管理データのファイルが壊れています。',
    action: `${CONTROL_RENAME_TO_RECREATE_TEXT}前のデータは、名前を変えたファイルに残ります。${CONTROL_FILES_KEPT_TEXT}`,
  },
  MIGRATION_FAILED: {
    description: '管理データの版を上げる処理が失敗しました。途中の変更は元に戻してあります。',
    action: 'もう一度実行してください。繰り返し失敗する場合は、表示された詳細を開発者に伝えてください。',
  },
  DATABASE_OPEN_FAILED: {
    description: '管理データのファイルを開けませんでした。',
    action: 'ほかのプログラムがファイルを開いていないか、ファイルの権限を確かめてから、もう一度実行してください。表示された詳細も確かめてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * MI-F1（設計書 `doc/design/2026-10-26-beaksight-minimal-input-ux-design.md` 4.7.1 の 3）: 自動ログインのプロファイルで、資格情報の送信先を変える保存を拒んだ
 * ときの説明と手順（理由 `CREDENTIAL_DESTINATION_LOCKED`。プロファイルの保存の部品・認証の設定の保存の部品・表の行の「登録する」の 3 つのカタログが同じ文を使う）。
 */
export const CREDENTIAL_DESTINATION_LOCKED_TEXT = deepFreeze({
  description: '自動ログインにしたサイトでは、ログインの送信先を変えられません。保存していません。',
  action: `変えるときは、${ADVANCED_SETTINGS_REF_TEXT}でログインのしかたを「手でログインする」に戻してください。次の点検で手でもう一度ログインすると、BeakSight が送信先を記録して、自動でログインするように切り替えます。`,
} as const satisfies ControlReasonText);

/**
 * MI-F1（設計書 4.7.1 の 1・2）: プロファイルの作成・編集と、認証の設定の画面の下書きからの保存で、画面のサーバが拒む理由ごとの説明と手順。理由の一覧は
 * `src/control/auth/credential-destination.ts` の `PROFILE_SAVE_GUARD_REJECTIONS` が持ち、書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const PROFILE_SAVE_GUARD_REJECTION_DESCRIPTIONS = deepFreeze({
  SERVICE_ORIGIN_ADD_NOT_OBSERVED: {
    description: 'ログインのときに通ってよい外のサイトのアドレスは、ここでは足せません。保存していません。',
    action: 'このアドレスは、手で 1 回ログインすると、BeakSight がログインの送信先を見て自動で入れます。入ったアドレスを消すことはできます。',
  },
  AUTOMATED_LOGIN_SWITCH_REQUIRED: {
    description: 'サイトを足すときや設定を変えるときは、ログインのしかたを自動ログインにできません。保存していません。',
    action: '「手でログインする」のまま保存してください。1 回目の点検で手でログインすると、BeakSight が自動でログインするように切り替えます。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * プロファイルの保存の部品が変更を拒む理由ごとの説明と手順（画面の表示で使う。T23f）。理由の一覧は
 * `src/control/store/profile-store.ts` の `PROFILE_STORE_REJECTION_REASONS` が持ち、書き漏れと余分は `src/control/setup-local.ts` で型で確かめる。
 */
export const PROFILE_STORE_REJECTION_DESCRIPTIONS = deepFreeze({
  PROFILE_INVALID: {
    description: 'サイトの設定の内容に、誤りがあります。',
    action: '表示された誤りを直してから、もう一度保存してください。',
  },
  TARGET_CONFIG_UNAVAILABLE: {
    description: 'このサイトの設定のファイルを読めないか、その内容に誤りがあります。',
    action: '設定のファイルの場所と内容を確かめてから、もう一度保存してください。',
  },
  PROFILE_REVISION_NOT_INITIAL: {
    description: '新しく足すサイトなのに、変更の回数が最初の値になっていません。',
    action: '新しく足すサイトは、変更の回数を最初の値にして保存してください。',
  },
  PROFILE_ALREADY_EXISTS: {
    description: '同じ名前のサイトが、もうあります（取り消したものも含みます）。',
    action: '別の名前にするか、もうあるサイトの設定を変えてください。',
  },
  PROFILE_NOT_FOUND: {
    description: 'そのサイトが見つかりません。',
    action: '一覧を読み込み直して、対象を確かめてください。',
  },
  PROFILE_RETIRED: {
    description: '取り消したサイトは、変更も取り消しもできません。',
    action: '使い続けるときは、新しい名前でサイトを足し直してください。',
  },
  PROFILE_REVISION_CONFLICT: {
    description: '別の変更が先に保存されたため、この変更を保存しませんでした。',
    action: '一覧を読み込み直して、今の内容を確かめてから、もう一度変更してください。',
  },
  PROFILE_REVISION_NOT_ADVANCED: {
    description: '変更の回数が、保存されている回数より進んでいません。',
    action: '一覧を読み込み直して、今の内容を確かめてから、もう一度変更してください。',
  },
  STORED_PROFILE_INVALID: {
    description: '保存されているサイトの設定が壊れているか、今の決まりに合いません。変更はしていません。',
    action: '表示された誤りを開発者に伝えてください。BeakSight は、保存されている内容を消したり変えたりしていません。',
  },
  // MI-F1（設計書 4.7.1 の 3）: 自動ログインのプロファイルの、設定のファイル・テスト環境の Origin・承認したサービスの Origin を変える保存。
  CREDENTIAL_DESTINATION_LOCKED: CREDENTIAL_DESTINATION_LOCKED_TEXT,
} as const satisfies Record<string, ControlReasonText>);

/**
 * T43b（Task 43 の設計書 4.2）: プロファイルの作成で、開始の URL と許可 Origin の欄の誤り（欄に出す）。一覧は `src/config/target-config-draft.ts` の
 * `TARGET_SITE_PROBLEMS` が持ち、書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const TARGET_SITE_PROBLEM_DESCRIPTIONS = deepFreeze({
  START_URL_REQUIRED: '開始のアドレスを入力してください。',
  START_URL_INVALID: '開始のアドレスは、http:// か https:// で始まるアドレスにしてください（例: https://example.test/）。',
  START_URL_HAS_CREDENTIALS: '開始のアドレスに、ユーザー名やパスワード（@ の前の部分）を含めないでください。',
  START_URL_HAS_FRAGMENT: '開始のアドレスに、# から後ろの部分を含めないでください。',
  ALLOWED_ORIGINS_REQUIRED: '点検してよいサイトのアドレスを 1 つ以上入力してください。',
  ALLOWED_ORIGIN_INVALID: '点検してよいサイトのアドレスは、1 行に 1 つ、https://example.test のような形で書いてください。最後の / や、その後ろの部分は付けないでください。',
  ALLOWED_ORIGINS_MISSING_START: '点検してよいサイトのアドレスに、開始のアドレスの頭の部分（https://〜 のサイトのアドレス）を入れてください。',
} as const);

/**
 * T43b（Task 43 の設計書 4.2）: 開始の URL から対象の設定のファイルを作れなかった理由ごとの説明と手順（フォームの上に出す）。一覧は
 * `src/config/target-config-draft.ts` の `TARGET_CONFIG_CREATION_FAILURES` が持ち、書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const TARGET_CONFIG_CREATION_FAILURE_DESCRIPTIONS = deepFreeze({
  TARGET_SITE_INVALID: {
    description: '開始のアドレスか、点検してよいサイトのアドレスに、誤りがあります。設定のファイルは作っていません。',
    action: '表示された誤りを直してから、もう一度保存してください。',
  },
  TARGET_CONFIG_INVALID: {
    description: '開始のアドレスと、点検してよいサイトのアドレスから作った設定が、設定の決まりに合いません。設定のファイルは作っていません。',
    action: '開始のアドレスと、点検してよいサイトのアドレスを確かめてから、もう一度保存してください。',
  },
  // T43R-fix-D（M-6）: Windows の予約名の名前と、置き場所がリンク（junction・symlink）であること。
  TARGET_CONFIG_NAME_RESERVED: {
    description: 'この名前（con、nul、aux、prn、com1〜com9、lpt1〜lpt9 など）は、Windows ではファイルの名前に使えません。設定のファイルを作らず、サイトも登録していません。',
    action: '別の名前にしてから、もう一度保存してください。',
  },
  TARGET_CONFIG_EXISTS: {
    description: '同じ名前の設定のファイル（local/targets/ の中の、名前と同じ .json）が、もうあります。上書きはしていません。サイトも登録していません。',
    action: '別の名前にするか、「すでにある設定のファイルを使う」を選んで、そのファイルを選んでください。',
  },
  TARGET_CONFIG_LOCATION_UNSAFE: {
    description: '設定のファイルを置くフォルダ（local か local/targets）が、ほかの場所へのリンク（junction・シンボリックリンク）か、フォルダではありません。何も書かずに止めました。サイトも登録していません。',
    action: 'local と local/targets を、リンクでない普通のフォルダにしてから、もう一度保存してください。',
  },
  TARGET_CONFIG_WRITE_FAILED: {
    description: '設定のファイルを書けませんでした。サイトは登録していません。',
    action: 'local/targets/ のフォルダに書けるかを確かめてから、もう一度保存してください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * T44d（Task 44 の設計書 P2-1）: プロファイルの画面の「監査の負荷」の欄の値の誤りごとの説明（欄に出す）。一覧は `src/config/target-config-draft.ts` の
 * `TARGET_CRAWL_LIMIT_PROBLEMS`。書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const TARGET_CRAWL_LIMIT_PROBLEM_DESCRIPTIONS = deepFreeze({
  NOT_POSITIVE_INTEGER: '1 以上の整数にしてください。',
  NOT_NON_NEGATIVE_INTEGER: '0 以上の整数にしてください。',
  BELOW_NAVIGATION_INTERVAL_FLOOR: '今の下限より短くはできません（サイトへの負荷の決まり）。下限は、欄の下に示しています。',
} as const);

/**
 * S1b（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 似た画面の読み方の場所の欄の誤りごとの説明（欄に出す）。一覧は
 * `src/config/target-config-draft.ts` の `TARGET_CRAWL_SAMPLING_PROBLEMS`。書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const TARGET_CRAWL_SAMPLING_PROBLEM_DESCRIPTIONS = deepFreeze({
  SAMPLING_PATHS_EMPTY: '場所を 1 つ以上入れてください。',
  SAMPLING_PATH_FORM: '場所として読めません。/articles/ のように、アドレスの後ろを入れてください。',
  SAMPLING_PATH_WHOLE_SITE: 'サイト全体は指定できません。もっと下の場所を入れてください。',
  SAMPLING_PATH_OTHER_SITE: '開始のアドレスと違うサイトのアドレスです。このサイトのアドレスを入れてください。',
} as const);

/**
 * T44d: 「監査の負荷」を変えられなかった理由ごとの説明と手順（欄の上に出す）。一覧は `src/config/target-config-draft.ts` の
 * `TARGET_CRAWL_LIMITS_CHANGE_FAILURES`。書き漏れと余分は画面の `display/catalog-coverage.ts` で型で確かめる。
 */
export const TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS = deepFreeze({
  PROFILE_NOT_FOUND: {
    description: 'そのサイトが見つかりません。設定のファイルは変えていません。',
    action: 'サイトの一覧を読み込み直して、対象を確かめてください。',
  },
  PROFILE_RETIRED: {
    description: '取り消したサイトの設定のファイルは、画面からは変えられません。',
    action: '使い続けるときは、新しい名前でサイトを足し直してください。',
  },
  TARGET_CONFIG_NOT_EDITABLE: {
    description: 'この設定のファイルは、画面からは変えられません（画面から書くのは、local/targets/ の中の、名前と同じ .json だけです）。',
    action: '設定のファイルを直してください。',
  },
  TARGET_CONFIG_INVALID: {
    description: '設定のファイルを読めないか、内容が設定の決まりに合いません（変えた後の内容が合わない場合も含みます）。設定のファイルは変えていません。',
    action: '設定のファイルの場所と内容を確かめてから、もう一度変えてください。',
  },
  CRAWL_LIMITS_INVALID: {
    description: '値に誤りがあります。設定のファイルは変えていません。',
    action: '表示された誤りを直してから、もう一度変えてください。',
  },
  CRAWL_LIMITS_UNCHANGED: {
    description: '値が今と同じです。設定のファイルは変えていません。書くと、書き込みの手順に出した書き込みの OK が外れるため、同じ値では書きません。',
    action: '変える値を入れてから、もう一度変えてください。',
  },
  TARGET_CONFIG_CHANGED: {
    description: 'この画面を開いた後に、設定のファイルが変わりました。上書きはしていません。',
    action: '画面を読み込み直して、今の値を確かめてから、もう一度変えてください。',
  },
  TARGET_CONFIG_LOCATION_UNSAFE: {
    description: '設定のファイルか、それを置くフォルダ（local か local/targets）が、ほかの場所へのリンク（junction・シンボリックリンク）か、ファイル・フォルダではありません。何も書かずに止めました。',
    action: 'local と local/targets と設定のファイルを、リンクでない普通のフォルダとファイルにしてから、もう一度変えてください。',
  },
  TARGET_CONFIG_WRITE_FAILED: {
    description: '設定のファイルを書けませんでした。今の設定のファイルは変えていません。',
    action: 'local/targets/ のフォルダに書けるかを確かめてから、もう一度変えてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/** T44d（Task 44 の設計書 P2-1）: プロファイルの画面の「監査の負荷」（ページの上限・時間の上限・読み込みの間隔）の文言。 */
export const LOCAL_UI_CRAWL_LIMITS_TEXT = deepFreeze({
  heading: '点検の負荷',
  body: 'このサイトの設定のファイルにある、ページの上限・時間の上限・ページの読み込みの間隔です。変えると、設定のファイルを更新します（サイトの変更の回数は進みません）。ページの読み込みの間隔は、点検・操作さがし・見るだけの確かめ・書き込みの試しのすべてに使います。時間の上限は、点検・操作さがし・見るだけの確かめに使います。ページの上限は、点検と操作さがしに使います。',
  targetConfigPath: '設定のファイル',
  notEditable: 'この設定のファイルは、画面からは変えられません（画面から書くのは、local/targets/ の中の、名前と同じ .json だけです）。変えるときは、設定のファイルを直してください。',
  unreadable: '設定のファイルを読めないか、内容が設定の決まりに合わないため、画面からは変えられません。設定のファイルを確かめてください。',
  /** 入力の欄のラベル（単位つき）。 */
  fields: {
    maxPages: 'ページの上限（ページの数）',
    maxRuntimeMs: '時間の上限（ミリ秒）',
    minNavigationIntervalMs: 'ページの読み込みの間隔（ミリ秒）',
  },
  /** 欄の下の、今の値（`valueText` は書式を整えた値）。 */
  currentValue: (valueText: string): string => `今の値: ${valueText}`,
  /** S1b（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.1・2.2）: 似た画面の読み方。 */
  sampling: {
    label: '似た画面の読み方',
    choices: {
      ALL: '全部読む',
      PATHS: '指定した場所の下は 1 件だけ読む',
      TEMPLATE: '同じ型の画面は 1 件だけ詳しく点検する',
    },
    /** S3: 「同じ型の画面は 1 件だけ詳しく点検する」を選んだときの説明（1 行）。 */
    templateHint: '画面は全部開いて型を見分けます。同じ型の 2 件目からは、詳しい点検を省きます。',
    paths: '1 件だけ読む場所（1 行に 1 つ）',
    /** 確認のダイアログと、変えられないときの値の項目の名前。 */
    pathsItem: '1 件だけ読む場所',
    pathsHint: 'この場所の下の画面は、最初に見つけた 1 件だけを読みます。一覧の画面は今までどおり読みます。',
    /** 確認のダイアログの、場所がないとき（全部読む）。 */
    noPaths: 'なし',
    /** 場所の行の誤り（`row` は入れた行、`description` は誤りの説明）。 */
    rowProblem: (row: string, description: string): string => `「${row}」: ${description}`,
  },
  /** L14: ページの上限と時間の上限の欄の下に添える、空の意味。 */
  emptyMeansNoLimit: '空にすると、上限を決めずに点検します。',
  /** 読み込みの間隔の下限（`floorText` は `formatDuration` の結果）。 */
  intervalFloor: (floorText: string): string => `下限: ${floorText}（これより短くはできません。サイトへの負荷の決まり）`,
  review: '変更を確かめる',
  reviewing: '確かめています…',
  dialog: {
    title: '点検の負荷を変えますか',
    body: '設定のファイルの値を、次のとおりに変えます。',
    item: '項目',
    before: '変える前',
    after: '変えた後',
    confirm: '設定のファイルを更新する',
    cancel: '変えずに戻る',
  },
  /** 書き込みのモードで、今承認が有効なシナリオがあるとき（`countText` は `formatCount` の結果）。 */
  approvalNotice: (countText: string): string =>
    `チェックした画面（${countText}）のチェックが外れます。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」で、もう一度チェックしてください。`,
  /**
   * 途中の Run は再開されない旨（いつも出す。途中の Run を探す部品は、画面のコードが読み込めない範囲にあるため、あるかどうかは示さない）。
   */
  resumeNotice:
    '途中で止まった点検があれば、設定が変わるため、続きからは再開されません。次に点検を始めると、続きからでなく、新しい点検の回として始めます。',
  saved: '点検の負荷を変えました。',
  rejectedHeading: '点検の負荷を変えられませんでした',
  requestFailed:
    '画面のサーバとのやりとりで誤りが起きたため、確かめられませんでした（通信の誤りか、入れた値の確かめでの誤り）。画面のサーバが動いているかを、起動したコンソールで確かめてから、もう一度押してください。',
} as const);

/** `npm run setup:local` の表示の文言（設計書 4.6）。 */
export const SETUP_LOCAL_TEXT = deepFreeze({
  /** 準備が終わったときの見出し。 */
  doneHeading: '管理データの準備ができました。',
  /** 止めたときの見出し。 */
  failedHeading: '管理データの準備ができませんでした。',
  locationLabel: '管理データの場所',
  resultLabel: '結果',
  sqliteVersionLabel: 'SQLite の版',
  profilesLabel: 'プロファイル',
  quickCheckLabel: '整合性の確かめ（quick_check）',
  reasonLabel: '理由',
  actionLabel: '取るべき手順',
  detailLabel: '詳細',
  quickCheckOk: '問題はありません（ok）',
  /** 利用者のファイルを消さない・上書きしないことの文（ファイルにかかわる理由の手順に入っている）。 */
  filesKept: CONTROL_FILES_KEPT_TEXT,
  /** 新しく作った（版 N）。 */
  createdText: (schemaVersion: number): string => `新しく作りました（版 ${schemaVersion}）。`,
  /** 既にあった（版 N）。 */
  existingText: (schemaVersion: number): string => `既にありました（版 ${schemaVersion}）。何も変えていません。`,
  /** 既にあり、版を上げた。 */
  upgradedText: (fromVersion: number, toVersion: number): string => `既にありました。版 ${fromVersion} から版 ${toVersion} に上げました。`,
  /** 状態ごとのプロファイルの件数（件数の書式は `formatCount` のもの）。 */
  profileCountsText: (activeCountText: string, retiredCountText: string): string =>
    listText([`有効 ${activeCountText}`, `取り消し ${retiredCountText}`]),
  /** `quick_check` が問題の行を返した。 */
  quickCheckProblemText: (problemCountText: string): string => `問題があります（${problemCountText}）`,
  /** Node の版（今の版と、必要な版）。 */
  nodeVersionText: (currentVersion: string, minimumVersion: string): string =>
    `今の Node.js の版: ${currentVersion}（必要な版: ${minimumVersion} 以上）`,
  /** 次に行うこと（準備ができたとき）。 */
  nextStep: '画面は npm run ui で起動します（doc/spec/local-ui.md）。',
  // T26e（Task 26 の設計書 4.1 の「起動のとき」）: 資格情報のフォルダの一時のファイルの片付けと、暗号化の確かめの結果（値は出さない）。
  credentialProtectionLabel: '資格情報の暗号化（自動ログイン）',
  credentialProtectionAvailable: '使えます（Windows の DPAPI）',
  credentialProtectionUnavailable:
    '使えません（Windows の暗号化（DPAPI）を確かめられないか、Windows でないため、自動ログインは始められません。公開の監査と手動のログインの監査は使えます）',
  /** 資格情報のフォルダに残っていた一時のファイルを消した（`countText` は `formatCount` の結果）。 */
  temporaryCredentialFilesRemovedText: (countText: string): string =>
    `資格情報のフォルダに残っていた書きかけの一時のファイル（${countText}）を消しました。`,
  /** 資格情報のフォルダを読めず、一時のファイルを片付けられなかった。 */
  temporaryCredentialFilesUnreadable: '資格情報のフォルダを読めず、書きかけの一時のファイルを片付けられませんでした。フォルダの権限を確かめてください。',
} as const);

// ---------------------------------------------------------------------------------------------------------------
// ローカルの管理画面（`apps/local-ui/`。Task 23 の設計書 4.4、4.7。T23f）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 画面のサーバの守りの部品（`apps/local-ui/launcher/request-guard.ts`）が拒否するときの本文（T23e から移した）。鍵は HTTP の状態の名前。
 * token の値は含めない。
 */
export const LOCAL_UI_GUARD_REJECTION_TEXT = deepFreeze({
  BAD_REQUEST: '要求の形が正しくありません。',
  UNAUTHORIZED: 'この画面を開くには、画面のサーバを起動したときにコンソールに表示されたアドレスを開いてください。',
  MISDIRECTED_REQUEST: 'このアドレスでは開けません。コンソールに表示された、http://127.0.0.1 で始まるアドレスを使ってください。',
} as const);

/** 画面のサーバのコンソールの文言（起動の部品と開発のサーバ）。token の URL は、コンソールにだけ出す。 */
export const LOCAL_UI_CONSOLE_TEXT = deepFreeze({
  tokenUrl: (url: string): string => `BeakSight 管理画面: ${url}`,
  devTokenUrl: (url: string): string => `BeakSight 管理画面（開発）: ${url}`,
  tokenNotice: 'この URL は、この起動のあいだだけ使えます。ほかの人に渡さないでください。',
  requestFailed: '画面のサーバの要求の処理で、誤りが起きました。',
  /** UI-close: 管理画面のブラウザが閉じられたので、画面のサーバを止めるとき（もう一度使うときの手順つき）。 */
  closedByUi: '管理画面が閉じられたので、画面のサーバを止めました。もう一度使うときは、npm run ui を実行してください。',
} as const);

/** 画面のサーバ（本番の起動の部品と開発のサーバ）を起動できなかった理由（閉じた一覧。T23h）。 */
export type LocalUiStartFailure =
  | { readonly kind: 'PORT_IN_USE'; readonly port: number }
  | { readonly kind: 'PORT_INVALID'; readonly value: string }
  | { readonly kind: 'PORT_PERMISSION_DENIED'; readonly port: number }
  | { readonly kind: 'HOST_NOT_ALLOWED'; readonly host: string | true }
  | { readonly kind: 'LISTEN_ADDRESS_NOT_ALLOWED'; readonly address: string }
  | { readonly kind: 'START_FAILED'; readonly detail: string }
  | { readonly kind: 'PREVIEW_NOT_SUPPORTED' }
  /** ほかの画面のサーバが動いている（管理のロックの持ち主。DEF-061。T24h-4）。`port` は分からなければ `null`。 */
  | { readonly kind: 'ALREADY_RUNNING'; readonly processId: number; readonly port: number | null };

/** 画面のサーバを起動できなかったときの文言（何が起きたかと、取るべき手順）。 */
export const LOCAL_UI_START_FAILURE_TEXT = deepFreeze({
  heading: '画面のサーバを起動できませんでした。',
  portInUse: (port: number): string => `port ${port} は、ほかのプログラムが使っています。`,
  portInUseAction:
    'ほかの画面のサーバ（npm run ui、npm run ui:dev）を閉じるか、--port で別の番号を指定してください（例: npm run ui -- --port 4400）。',
  portInvalid: (value: string): string => `--port の値（${value}）が正しくありません。`,
  portInvalidAction: '--port には、1 から 65535 までの番号を指定してください（例: npm run ui -- --port 4400）。',
  portPermissionDenied: (port: number): string => `port ${port} で待ち受ける権限がありません。`,
  portPermissionDeniedAction: '--port で、ほかの番号（例: 4400）を指定してください。',
  hostNotAllowed: (host: string): string =>
    `待ち受けのアドレスに ${host} が指定されました。管理画面は 127.0.0.1 だけで待ち受けます（ほかのパソコンから開けないようにするため）。`,
  hostNotAllowedAction: '--host を指定せずに、もう一度起動してください。',
  /** `--host` だけ（値なし）を指定したときの、待ち受けのアドレスの表示。 */
  allAddresses: 'すべてのアドレス',
  listenAddressNotAllowed: (address: string): string =>
    `画面のサーバが ${address} で待ち受けました。管理画面は 127.0.0.1 だけで待ち受けるので、止めました。`,
  listenAddressNotAllowedAction: '--host などの待ち受けのアドレスの指定を外して、もう一度起動してください。',
  startFailed: '画面のサーバの待ち受けを始められませんでした。',
  startFailedAction: '表示された詳細を確かめてから、もう一度起動してください。',
  previewNotSupported: '管理画面は、Vite の preview（vite preview）では起動できません（守りの部品を通らないため）。',
  previewNotSupportedAction: '画面は npm run ui で起動してください（開発のときは npm run ui:dev）。',
  /** ほかの画面のサーバが動いている（DEF-061。T24h-4）。`portText` は「、port N」か空。 */
  alreadyRunning: (processId: number, portText: string): string =>
    `画面のサーバは、すでに動いています（プロセスの ID ${processId}${portText}）。画面のサーバは、同時に 1 つだけ動かせます。`,
  alreadyRunningPort: (port: number): string => `、port ${port}`,
  alreadyRunningAction: '動いている画面のサーバを使うか、それを止めてから起動してください（npm run ui と npm run ui:dev、--port の違いも、同じ扱いです）。',
} as const);

/** 起動できなかった理由を、コンソールに出す行にする（見出し、何が起きたか、取るべき手順、詳細）。 */
export const describeLocalUiStartFailure = (failure: LocalUiStartFailure): readonly string[] => {
  const text = LOCAL_UI_START_FAILURE_TEXT;
  const [description, action, detail] = ((): readonly [string, string, string | null] => {
    switch (failure.kind) {
      case 'PORT_IN_USE':
        return [text.portInUse(failure.port), text.portInUseAction, null];
      case 'PORT_INVALID':
        return [text.portInvalid(failure.value), text.portInvalidAction, null];
      case 'PORT_PERMISSION_DENIED':
        return [text.portPermissionDenied(failure.port), text.portPermissionDeniedAction, null];
      case 'HOST_NOT_ALLOWED':
        return [text.hostNotAllowed(failure.host === true ? text.allAddresses : failure.host), text.hostNotAllowedAction, null];
      case 'LISTEN_ADDRESS_NOT_ALLOWED':
        return [text.listenAddressNotAllowed(failure.address), text.listenAddressNotAllowedAction, null];
      case 'START_FAILED':
        return [text.startFailed, text.startFailedAction, failure.detail];
      case 'PREVIEW_NOT_SUPPORTED':
        return [text.previewNotSupported, text.previewNotSupportedAction, null];
      case 'ALREADY_RUNNING':
        return [
          text.alreadyRunning(failure.processId, failure.port === null ? '' : text.alreadyRunningPort(failure.port)),
          text.alreadyRunningAction,
          null,
        ];
    }
  })();
  return Object.freeze([
    text.heading,
    description,
    cliFieldText(SETUP_LOCAL_TEXT.actionLabel, action),
    ...(detail === null ? [] : [cliFieldText(SETUP_LOCAL_TEXT.detailLabel, detail)]),
  ]);
};

/**
 * プロファイルの検証の誤りのコード（`src/control/contracts.ts` の `PROFILE_VALIDATION_ERROR_CODES`）ごとの、日本語の説明。書き漏れと余分は、
 * 画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。
 */
export const PROFILE_VALIDATION_ERROR_DESCRIPTIONS = deepFreeze({
  PROFILE_SCHEMA_INVALID: 'サイトの設定の形が正しくありません。',
  PROFILE_ID_INVALID: '名前は、小文字の英字・数字とハイフン（-）で書き、英字か数字から始め、63 文字までにしてください。',
  PROFILE_TARGET_PATH_INVALID: '設定のファイルは、config/targets/ か local/targets/ の中の .json を選んでください。',
  PROFILE_MODE_ENVIRONMENT_MISMATCH: 'この点検のしかたは、このサイトの種類では選べません。テスト用のサイトでの点検は、テスト用のサイトだけで選べます。',
  PROFILE_AUTH_MISMATCH: 'この点検のしかたでは、このログインのしかたは選べません。公開の画面の点検ではログインせず、テスト用のサイトでの点検ではログインします。',
  PROFILE_TEST_ORIGINS_REQUIRED: 'この点検のしかたでは、テスト用のサイトのアドレスを 1 つ以上書いてください。',
  PROFILE_TEST_ORIGIN_INVALID: 'テスト用のサイトのアドレスの形が正しくありません（https://… か、このパソコンの http://…）。',
  PROFILE_TEST_ORIGIN_OUTSIDE_TARGET: 'テスト用のサイトのアドレスが、点検してよいサイトのアドレスに入っていません。',
  PROFILE_ENVIRONMENT_EVIDENCE_REQUIRED: 'この点検のしかたでは、テスト用のサイトであることを確かめた記録の参照を書いてください。',
  PROFILE_REVISION_NOT_ADVANCED: '変更の回数が、保存されている回数より進んでいません。',
  // T34a（Task 34 の設計書 3.1）: 承認したサービスの Origin。
  // MI-F4（MI-R の文言の指摘）: 承認したサービスの Origin は画面から書かない（手動のログインの観察だけが入れる）ので、書き方の案内をやめ、外し方を示す。
  PROFILE_SERVICE_ORIGIN_INVALID:
    'ログインのときに通ってよい外のサイトのアドレスの形が正しくありません（https://… か、このパソコンの http://…）。このアドレスは、手でログインしたときに BeakSight が見て入れるものです。テスト用のサイトとして点検するサイトだけが持てます。要らないアドレスは「消す」で外してください。',
  // MI-1（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.9）: 承認したサービスの Origin は画面から足さない（手動のログインの観察だけが足す）ので、
  // 書き方の案内をやめ、何が入らないかと、どこから入るかを示す。
  PROFILE_SERVICE_ORIGIN_INSIDE_TARGET:
    '点検する管理画面のサイトのアドレス（点検してよいサイトのアドレス）は、ログインのときに通ってよい外のサイトのアドレスには入れません。手でログインすると、ログインの先のサイトのアドレスが自動で入ります。',
  // PL-F 修正の 1 回目（PL-REV の Minor 2）: 確かめた記録の参照が秘密に見える。
  ISOLATION_REFERENCE_SECRET_LIKE: 'パスワードなどの秘密に見える文字は入れられません。確かめた記録の名前だけを入れてください。',
  // NL-1（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.1 の 2）: ログインのないテスト用のサイトは、このパソコンで動くサイトだけ。
  PROFILE_NO_LOGIN_REQUIRES_LOOPBACK: 'ログインのないサイトで操作をさがしたり書き込みを試したりできるのは、このパソコンで動かしているサイトだけです。',
} as const);
