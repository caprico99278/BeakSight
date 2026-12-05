/**
 * 管理画面の、ログイン（入口の確かめ・ログインの設定・自動ログイン・資格情報・ログインの段）と、画面ごとの次にできることの文。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { ADVANCED_SETTINGS_REF_TEXT, WRITE_SCREENS_HEADING_TEXT } from './common.js';
import type { ControlReasonText } from './control.js';
import { CREDENTIAL_DESTINATION_LOCKED_TEXT, PROFILE_SAVE_GUARD_REJECTION_DESCRIPTIONS } from './control.js';
import { LOCAL_UI_TEXT } from './local-ui.js';
import { RECHECK_ENTRY_ACTION_TEXT, LOCAL_UI_AUDIT_TEXT, LOCAL_UI_JOB_SUMMARY_TEXT } from './local-ui-jobs.js';

// ---------------------------------------------------------------------------------------------------------------
// 認証つきの読み取りの監査（ローカルの管理画面の認証の設定、ログインの案内と状態。Task 25 の設計書 4.5、4.6。T25e）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 認証の設定の検証の誤りのコード（`src/control/auth/auth-setup-contracts.ts` の `AUTH_SETUP_VALIDATION_ERROR_CODES`）ごとの、日本語の説明。
 * 書き漏れと余分は、画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。説明には、設定の値を入れない。
 */
export const AUTH_SETUP_VALIDATION_ERROR_DESCRIPTIONS = deepFreeze({
  AUTH_SETUP_SCHEMA_INVALID: 'ログインの設定の形が正しくありません（なくてはならない項目がない、値の種類が違う、同じ値が 2 回ある、など）。',
  AUTH_SETUP_LIMIT_EXCEEDED:
    '長さ、件数、または回数の上限を超えています。自動ログインのサイトでは、ログインの送信は 1 回だけです（アカウントがロックされて使えなくなるのを避けるため）。',
  AUTH_SETUP_PROFILE_INVALID: '今の設定のファイルでは、サイトの設定に誤りがあります。「サイトの設定」で直してください。',
  AUTH_SETUP_PROFILE_MISMATCH: 'このログインの設定は、このサイトのものではありません。',
  AUTH_SETUP_PROFILE_REVISION_MISMATCH:
    'この画面を開いた後に、サイトの設定が変わりました。ログインの設定は、今のサイトの設定に合わせて保存します。画面を読み込み直してから、もう一度保存してください。',
  AUTH_SETUP_MODE_UNSUPPORTED:
    'このサイトでは、ログインの設定を使いません。ログインの設定は、ログインして点検するサイト（点検のしかたがログインして見るだけか書き込みも試す点検で、ログインのしかたが手でログインか自動ログインのサイト）だけで使います。使うときは、「サイトの設定」で点検のしかたとログインのしかたを変えてください。',
  AUTH_SETUP_URL_INVALID: 'ページのアドレスの形が正しくありません。http:// か https:// で始まり、ユーザー名・パスワード・# を含まない、正しい形のアドレスにしてください。',
  AUTH_SETUP_PATH_INVALID: 'アドレスの後ろの形が正しくありません。/ で始め、//、..、符号化した .、空白、改行などの見えない文字を含めないでください。',
  AUTH_SETUP_ORIGIN_NOT_APPROVED: 'ページのアドレスの頭の部分（サイトのアドレス）が、テスト用のサイトのアドレスに入っていません。',
  AUTH_SETUP_ORIGIN_OUTSIDE_TARGET: 'テスト用のサイトのアドレスが、設定のファイルの「点検してよいサイトのアドレス」に入っていません。',
  // T34R-fix-b（M-6）: 必須の query の値の確かめ（値に見える文字列、メールアドレス）も、このコードで知らせる。
  AUTH_SETUP_SECRET_LIKE_VALUE:
    'ログインの画面のアドレスか、送信先に必ず付けるアドレスの ? の後ろに、秘密に見える名前（password、token、session など）か、値に見える文字列（長いでたらめな文字の並び、ログインの合い札の形、メールアドレス）があります。秘密や個人の情報は書かないでください。',
  AUTH_SETUP_IDP_NOT_SUPPORTED: 'ほかのサイトにあるログインの画面には、まだ対応していません。',
  AUTH_SETUP_SELECTOR_INVALID: '部品の目印が正しくありません（空白だけ、改行などの見えない文字を含む）。使わない場合は空にしてください。',
  // T32j-4: 自動ログインの 3 つのセレクタは、標準の CSS として読む（ログインの form の事前の確かめは isolated world の中で探し直す）。
  AUTH_SETUP_SELECTOR_NOT_STANDARD_CSS:
    '部品の目印に、標準の CSS で読めない書き方があります（:has-text()・:visible・>>、css=・xpath= などの前置き）。標準の CSS の書き方だけで書いてください。shadow root をまたぐ書き方も、動かすときにフォームを読めないとして止まります。',
  AUTH_SETUP_SUCCESS_CONDITION_AMBIGUOUS:
    '「ログインが済んだと判定するページ」が、ログインの画面（または「ログインが切れたと判定するページ」）にも当たります。ログインの後にだけ開くページのアドレスの後ろにしてください。',
  // T26b（Task 26 の設計書 4.3）: 自動ログインの設定の誤り。T26e で文言を見直した。
  AUTH_SETUP_AUTOMATED_LOGIN_REQUIRED:
    '自動ログインのサイトでは、自動ログインの設定が要ります。ユーザー名の欄、パスワードの欄、送信のボタンの部品の目印を入れてください。',
  AUTH_SETUP_AUTOMATED_LOGIN_NOT_ALLOWED:
    '手でログインするサイトでは、自動ログインの設定は使いません。自動ログインを使う場合は、サイトのログインのしかたを変えてください。',
  AUTH_SETUP_AUTOMATED_LOGIN_SELECTOR_DUPLICATED:
    'ユーザー名の欄、パスワードの欄、送信のボタンの部品の目印に、同じものがあります。それぞれ別の部品を指す目印にしてください。',
  AUTH_SETUP_RESULT_CONDITION_AMBIGUOUS:
    'ログインの結果を判定する条件が、同時に当たることがあります（アドレスの後ろが同じ条件で、部品の目印が同じか、どちらかに目印がない）。アドレスの後ろが同じ条件には、それぞれの画面にだけある部品の目印を入れてください。',
  // T34a（Task 34 の設計書 3.2）: 認証の設定の版 3（スクリプトで送るログイン）の誤り。画面の文言の見直しは T34d。
  AUTH_SETUP_SCRIPT_LOGIN_REQUIRED:
    'ページの中のプログラムで送るログインでは、ログインの送信先と、ログインが済んだと判定するブラウザの保存場所の名前が要ります。両方を入れてください。',
  // T35a: 監査の段の読み取りの手続きの呼び出しと、サービスの Origin への要求の上限も、スクリプトで送るログインだけの項目。
  AUTH_SETUP_SCRIPT_LOGIN_NOT_ALLOWED:
    'フォームの送信で行うログインでは、ページの中のプログラムの送信先、ログインに伴う送信、ブラウザの保存場所の名前、点検のステップの見るだけの呼び出し、外のサイトへの通信の回数の上限は使いません。ページの中のプログラムで送るログインにするか、これらを空にしてください。',
  AUTH_SETUP_LOGIN_POST_ENDPOINTS_REQUIRED:
    'フォームの送信で行うログインでは、ログインの送信先（サイトのアドレスとアドレスの後ろ）が 1 つ以上要ります。',
  // MI-8（設計書 4.9）: 承認したサービスの Origin は画面から足せない（MI-1。手動のログインの観察だけが足す）ので、足し方を手動のログインに合わせた。
  AUTH_SETUP_SERVICE_ORIGIN_NOT_APPROVED:
    'ページの中のプログラムの送信先のサイトのアドレスが、「ログインのときに通ってよい外のサイトのアドレス」にありません。送信先を直すか、一度、手でログインしてください（ログインのサーバのアドレスが自動で入ります）。',
  AUTH_SETUP_REQUIRED_QUERY_INVALID:
    '送信先に必ず付けるアドレスの ? の後ろに、空の名前、同じ名前の重なり、または使えない文字（改行などの見えない文字）があります。名前と値を直してください。',
  AUTH_SETUP_LOGIN_SIDE_REQUEST_DUPLICATED:
    'ログインに伴う送信に、ほかの送信（またはページの中のプログラムの送信先）と同じアドレスのものがあります。1 つにまとめてください。',
  AUTH_SETUP_STORAGE_KEY_INVALID:
    'ブラウザの保存場所の名前の始まりと終わりが、どちらも空か、使えない文字（改行などの見えない文字）を含みます。どの名前にも当たる指定は使えません。',
  // T35a（Task 35 の設計書 3.1）: 監査の段の読み取りの手続きの呼び出しの重なり。
  AUTH_SETUP_AUDIT_READ_REQUEST_DUPLICATED:
    '点検のステップの見るだけの呼び出しに、ほかの呼び出しと同じアドレスのものがあります。1 つにまとめてください。',
} as const);

/**
 * 認証の設定の保存の部品が保存を拒む理由（`src/control/store/auth-setup-store.ts` の `AUTH_SETUP_STORE_REJECTION_REASONS`）ごとの説明と手順。MI-C 項目 12:
 * 画面のサーバの保存が拒む `NEW_TARGET_FROM_AUTOMATED_LOGIN`（自動ログインのプロファイルに新しい承認したサービスの Origin を足す保存。MI-G と同じ理由）も
 * 持つ（型は `auth-setup-functions.ts` の `AuthSetupSaveRejectionReason`）。書き漏れと余分は、画面の側で型で確かめる。
 */
export const AUTH_SETUP_STORE_REJECTION_DESCRIPTIONS = deepFreeze({
  AUTH_SETUP_INVALID: {
    description: 'ログインの設定に、誤りがあります。保存していません。',
    action: '表示された誤りを直してから、もう一度保存してください。',
  },
  PROFILE_NOT_FOUND: {
    description: '対象のサイトが見つかりません。',
    action: 'サイトの一覧を読み込み直して、対象を確かめてください。',
  },
  PROFILE_RETIRED: {
    description: '取り消したサイトには、ログインの設定を保存できません。',
    action: '使い続ける場合は、「サイトを足す」から新しい名前で作り直してください。',
  },
  TARGET_CONFIG_UNAVAILABLE: {
    description: 'サイトが使う設定のファイルを読めないか、その内容に誤りがあります。保存していません。',
    action: '設定のファイルの場所と内容を確かめてから、もう一度保存してください。',
  },
  PROFILE_INVALID: {
    description: '今の設定のファイルでは、サイトの設定に誤りがあります。保存していません。',
    action: '「サイトの設定」で誤りを直してから、もう一度保存してください。',
  },
  PROFILE_REVISION_CONFLICT: {
    description: '保存の途中で、サイトの設定が変わりました。保存していません。',
    action: '画面を読み込み直して、今の内容を確かめてから、もう一度保存してください。',
  },
  // N06: 画面を開いた後に、別の保存（ほかの画面の保存など）がログインの設定を変えた（画面が読んだ古い値に戻さない）。
  AUTH_SETUP_CHANGED: {
    description: 'この画面を開いた後に、ほかの保存でログインの設定が変わりました。保存していません。',
    action: '画面を読み込み直して、今の内容を確かめてから、もう一度保存してください。',
  },
  NEW_TARGET_FROM_AUTOMATED_LOGIN: {
    description: '自動ログインのサイトには、「ログインのときに通ってよい外のサイトのアドレス」（ログインの送信先）を新しく足せません。保存していません。',
    action: `${ADVANCED_SETTINGS_REF_TEXT}でログインのしかたを手でログインに戻してから、一度、手でログインしてください。ログインの送信先が自動で登録されます。`,
  },
  // MI-F1（設計書 4.7.1 の 3）: 自動ログインのプロファイルの、ログインの送信先を変える認証の設定の保存。
  CREDENTIAL_DESTINATION_LOCKED: CREDENTIAL_DESTINATION_LOCKED_TEXT,
  // MI-F1（設計書 4.3）: 「設定がないときだけ保存する」保存で、設定がすでにあった（入口の確かめの後の案の保存。画面の保存では出ない）。
  AUTH_SETUP_ALREADY_EXISTS: {
    description: 'ログインの設定が、すでにあります。上書きしていません。',
    action: '画面を読み込み直して、今のログインの設定を確かめてください。',
  },
  // MI-F1（設計書 4.7.1 の 1）: 下書きからの保存で、ジョブの行が観察していない承認したサービスの Origin を足そうとした。
  SERVICE_ORIGIN_ADD_NOT_OBSERVED: PROFILE_SAVE_GUARD_REJECTION_DESCRIPTIONS.SERVICE_ORIGIN_ADD_NOT_OBSERVED,
  // MI-F5（設計書 4.7.1 の 6）: 認証の設定の画面の保存（方式によらない）で、ログインの送信先を、入口の確かめと手動のログインの観察にない値にしようとした。
  CREDENTIAL_DESTINATION_OBSERVED_ONLY: {
    description: 'ログインの送信先は、サイトの下調べと、手でログインしたときに BeakSight が見た送信からだけ入ります。保存していません。',
    action: 'ログインの送信先を変えるには、サイトを作り直してください（作るときに入れるのは開始のアドレスだけです）。ほかの欄は、送信先を変えずに保存できます。',
  },
  // MI-F3（設計書 4.3）: 監査の開始の画面の読まないパスの保存で、替える元の認証の設定が保存されていない（開始の画面は、認証の設定があるときだけ欄を出すので、
  // 画面の操作ではふつう出ない）。
  AUTH_SETUP_NOT_FOUND: {
    description: 'ログインの設定がまだありません。読まないページを保存していません。',
    action: '画面を読み込み直して、今のログインの設定を確かめてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/** ローカルの管理画面の、認証つきの読み取りの監査の文言（認証の設定の画面、開始の画面の案内、ジョブの画面の認証の状態）。 */
export const LOCAL_UI_AUTH_TEXT = deepFreeze({
  pages: {
    authSetup: 'ログインの設定',
  },
  /** プロファイルの詳細の、認証の設定への案内。 */
  profileDetail: {
    open: 'ログインの設定を開く',
  },
  /**
   * T44e（Task 44 の設計書 P2-8）: 手動のログインのプロファイルで、スクリプトで送るログインの送信先と鍵が空のときの案内（入口の確かめの結果と、認証の設定の
   * 画面。空の欄は、手動のログインの成功の後の自動の登録が埋める）。
   */
  // T44h の判断 (2)（測りの記録の N3）: 承認したサービスの Origin も自動の登録が足すので、先にプロファイルで足さない旨を含める（足すと改訂が進み、認証の設定が
  // 古くなって手順が増える）。
  // MI-8（設計書 4.9）: 承認したサービスの Origin は画面から足せなくなった（MI-1）ので、「先に足さなくてかまいません」の言い方をやめた。
  scriptLoginAutoRegistrationNote:
    'ページの中のプログラムで送るログインの送信先と、ログインが済んだと判定するブラウザの保存場所の名前は、空のまま保存できます（手でログインするサイトだけ）。「ログインのときに通ってよい外のサイトのアドレス」も、空のままでかまいません。この設定で点検などを始め、BeakSight が開くブラウザで一度、手でログインすると、送信先と保存場所の名前と、送信先のサイトのアドレス（ログインのときに通ってよい外のサイトのアドレス）が自動で登録されます。',
  /**
   * プロファイルの登録・編集のフォームで、認証の設定が要るモードを選んだときの案内。MI-8（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.9）:
   * 認証の設定は、入口の確かめの後に BeakSight が案で保存する（MI-3）ので、利用者が作る手順の案内をやめた。
   */
  profileFormNotice:
    `ログインして点検するしかたでは、ログインの設定（ログインの画面や読む範囲など）を使います。サイトの下調べでログインの画面が見つかると、BeakSight が案を作って保存します。保存できなかったときだけ、サイトの画面の${ADVANCED_SETTINGS_REF_TEXT}から作ってください。`,
  setup: {
    // PL-4: サイトの値の表（名前・改訂・点検のしかた・ログインのしかた・状態・Origin の一覧・最後の保存）は出さなくなったので、その見出しと項目の名前は消した。
    state: 'ログインの設定の状態',
    notSaved: 'まだ保存していません',
    staleHeading: 'サイトの設定が変わりました',
    staleBody: 'このログインの設定は、サイトの設定が変わる前に保存したものです。古い設定では点検を始めません。内容を見直して、保存し直してください。',
    notEligible: 'このサイトでは、ログインの設定を使いません。ログインの設定は、ログインして点検するサイト（点検のしかたがログインして見るだけか書き込みも試す点検で、ログインのしかたが手でログインか自動ログインのサイト）だけで使います。使うときは、「サイトの設定」で点検のしかたとログインのしかたを変えてください。',
    retired: '取り消したサイトには、ログインの設定を保存できません。',
    /**
     * PL-4（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・2・3。作業記録 UX-1 の画面 C の 5.3）: ログインの設定の画面の要点の文（「どこから来た値か」の
     * 表とサイトの値の表の代わり）。ログインの送り先の欄は、詳しい内容の中にも出さない。
     */
    summarySaved:
      'このログインの設定は、BeakSight がサイトを見て自動で作りました。ふだんは直す必要はありません。直すのは、自動で入らない欄（ログインした後のページ、読む範囲、読まないページ など）だけです。',
    summaryNotSaved:
      `ログインの設定は、まだありません。「${RECHECK_ENTRY_ACTION_TEXT}」を押すと、BeakSight がサイトを見て自動で作ります。`,
    noSecretBody:
      'パスワードや、ブラウザに残るログインの印の値などの秘密は、この画面に書きません（保存もしません）。ログインは、点検を始めたときに BeakSight が開くブラウザで、人が行います。',
    /** 自動ログインのプロファイルの、秘密を書かない案内（T26e）。 */
    noSecretBodyAutomated:
      'パスワードや、ブラウザに残るログインの印の値などの秘密は、この画面に書きません（保存もしません）。自動ログインのユーザー名とパスワードは、別の「ID とパスワード」の画面で、暗号化して保存します。',
    formHeading: 'ログインと点検の範囲',
    // MI-F5（設計書 4.7.1 の 6）: 認証の設定があるときの、ログインの送信先の欄の案内。PL-4: 送信先の欄は出さなくなったので、出さない理由の文にした。
    destinationLockedNote:
      'ログインの送り先（ログインの画面、送り方、ログインの欄）は、サイトの下調べと、手でログインしたときに BeakSight が見たものだけを使います。この画面には出さず、変えられません。変えるときは、サイトを作り直してください。',
    /** T43b（Task 43 の設計書 4.2）: 新しい認証の設定で、開始の URL の path から案を埋めたときの案内（`path` は開始の URL の path）。 */
    startUrlDraftNotice: (path: string): string =>
      `開始のアドレスの後ろ（${path}）から、「ログインが済んだと判定するページ」と「読む範囲のページ」の案を入れました。まだ保存していません。違うときは直して保存してください。`,
    loginStartUrl: 'ログインの画面のアドレス',
    loginStartUrlHint: 'BeakSight が開くブラウザで、最初に開く画面です（例: https://test.example.invalid/login）。',
    loginPostEndpoints: 'ログインの送信先（1 行に 1 つ）',
    loginPostEndpointsHint: 'ログインのフォームの送信先のページのアドレスです。ログインの間だけ、ここへの送る通信を通します（アドレスの ? の後ろは比べません）。',
    successPathPrefix: 'ログインが済んだと判定するページ（アドレスの後ろ）',
    successPathPrefixHint: 'ログインの後に開くページのアドレスの後ろが、これで始まるかで見ます（例: /admin）。ログインの画面のアドレスには当たらない値にします。',
    successSelector: 'ログインが済んだと判定する部品の目印（任意）',
    successSelectorHint: 'そのページにある部品の目印です（例: #dashboard）。使わない場合は空にします。',
    sessionLostPathPrefix: 'ログインが切れたと判定するページ（アドレスの後ろ。任意）',
    sessionLostPathPrefixHint: '点検の途中で、アドレスの後ろがこれで始まるページへ移ったら、ログインが切れたと判定して止めます。空なら、ログインの画面のアドレスの後ろを使います。',
    excludedPaths: '読まないページ（1 行に 1 つ）',
    excludedPathsHint: '点検で読まないページです。アドレスの後ろがこれで始まるページを読みません。ログアウトの画面のアドレスの後ろを必ず入れてください。',
    auditPathPrefixes: '読む範囲のページ（1 行に 1 つ。任意）',
    auditPathPrefixesHint: '点検で読むページです。アドレスの後ろがこれで始まるページだけを読みます。空なら、範囲を絞りません。',
    maxLoginAttempts: 'ログインの送信の回数の上限',
    maxLoginAttemptsHint: (minText: string, maxText: string): string =>
      `ログインの間に通す送信の回数です（${minText}〜${maxText}。パスワードを何度も試さないため）。`,
    /** 自動ログインのプロファイルの回数（変えられない。`countText` は `formatTimes` の結果。T26e）。 */
    maxLoginAttemptsFixedText: (countText: string): string => `${countText}（自動ログインでは変えられません）`,
    // DEF-099（`doc/spec/automated-login.md` の「ログインの送信の回数と上限」）: Guard が通すのは 1 回だけ。応答の前に接続が切れるとブラウザが
    // 送り直しうるので、回数の上限（24 時間の回数）では、応答がなかった回を 2 回と数える。
    maxLoginAttemptsFixedHint:
      '自動ログインでは、アカウントがロックされるのを避けるため、1 回の作業で BeakSight が通すログインの送信は 1 回だけです。ただし、応答の前に接続が切れると、ブラウザが同じ送信を送り直し、サーバに 2 回届くことがあります。このため、回数の上限では、応答がなかった回を 2 回と数えます。',
    // T26e（Task 26 の設計書 4.3）: 自動ログインの設定の欄（認証の方式が自動ログインのプロファイルだけ）。
    automatedHeading: '自動ログイン',
    automatedBody:
      'BeakSight が、保存した ID とパスワードを入れるログインのフォームの部品の目印と、送信の後の画面がどの失敗かを見分ける条件です。ユーザー名とパスワードの値は、ここには書きません。',
    usernameSelector: 'ユーザー名の欄（部品の目印）',
    usernameSelectorHint: 'ログインのフォームのユーザー名の入力の欄を、ちょうど 1 つ指す目印です（例: #username）。',
    passwordSelector: 'パスワードの欄（部品の目印）',
    passwordSelectorHint: 'パスワードの入力の欄（type=password）を、ちょうど 1 つ指す目印です（例: #password）。',
    submitSelector: '送信のボタン（部品の目印）',
    submitSelectorHint: '同じフォームの送信のボタンを、ちょうど 1 つ指す目印です（例: #login-button）。',
    failureConditionsHeading: 'ログインの失敗を見分ける条件（任意）',
    failureConditionsBody:
      '使わない条件は、アドレスの後ろと部品の目印の両方を空にします。結果は、成功の条件とここの条件のうち、ちょうど 1 つに当たったときだけ決めます（どれにも当たらないか、2 つ以上に当たるときは「結果が分からない」として止めます）。',
    failureConditionNames: {
      invalidCredentials: 'ID かパスワードの誤り',
      accountLocked: 'アカウントのロック',
      mfaRequired: '人の操作（2 段階の確認など）が必要',
      credentialExpired: 'パスワードの期限切れ',
    },
    /** 失敗の条件のパスの欄のラベル（`nameText` は `failureConditionNames` の値）。 */
    failurePathPrefixLabel: (nameText: string): string => `${nameText}: ページのアドレスの後ろ`,
    /** 失敗の条件のセレクタの欄のラベル。 */
    failureSelectorLabel: (nameText: string): string => `${nameText}: 部品の目印（任意）`,
    failurePathPrefixHint: 'その画面のアドレスの後ろが、これで始まるかで見ます（例: /login-error）。',
    failureSelectorHint: 'その画面にだけある部品の目印です。アドレスの後ろが同じ条件がほかにもあるときは、どの条件にも入れてください。',
    defaultExcludedHeading: 'いつも読まない語',
    defaultExcludedBody: 'アドレスの後ろか ? の後ろにこの語を含むページは、上の設定にかかわらず読みません。ログアウトや削除などの操作を避けるためです。この画面では変えられません。',
    save: '保存する',
    saving: '保存しています…',
    saved: 'ログインの設定を保存しました。',
    rejectedHeading: '保存できませんでした',
    /** 1 行に 1 つの項目の、誤りのある行（`lineText` は `formatCount` などで書式を整えた値）。 */
    lineText: (lineText: string): string => `${lineText} 行目`,
  },
  /** 監査の開始の画面（認証つきのプロファイル）。 */
  start: {
    heading: 'ログイン',
    guidance: 'BeakSight が開くブラウザでログインしてください。ログインが済むと、自動で作業が進みます。',
    guidanceNote: 'ログインしている状態（ブラウザに残るログインの印など）は保存しません。この作業の間だけ使います。続きから始めるときも、もう一度ログインします。',
    // T26e（Task 26 の設計書 4.6）: 自動ログインのプロファイルの案内と、上限の状態。
    automatedGuidance: 'BeakSight が、保存した ID とパスワードで自動でログインします。ブラウザは開きません。',
    /** OP-G（設計書 4.1.4 の E3）: 表示の設定で作業中のブラウザを画面に出すサイトの、自動ログインの案内（`automatedGuidance` は出さないサイト）。 */
    automatedGuidanceBrowserShown: 'BeakSight が、保存した ID とパスワードで自動でログインします。作業中のブラウザが画面に出ます。',
    automatedGuidanceNote:
      'ログインしている状態（ブラウザに残るログインの印など）は保存しません。この作業の間だけ使います。続きから始めるときも、もう一度自動でログインします（回数の上限に数えます）。',
    limitState: '自動ログインの状態',
    limitReady: '今すぐ始められます',
    limitHeld: '止めています（人が確かめて停止を解くまで始められません）',
    /** 次に始められる日時（`dateTimeText` は `formatDateTime` の結果）。 */
    limitWaitText: (dateTimeText: string): string => `${dateTimeText} を過ぎると始められます`,
    openCredentials: 'ID とパスワードの画面を開く',
    // PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 6 章の最後）: ログインの確かめの画面は、止めた自動ログインを再開する入口としてだけ残す。
    openLoginCheck: '自動ログインの再開の画面を開く',
    loginStartUrl: 'ログインの画面のアドレス',
    auditScope: '読む範囲',
    auditScopeAll: '制限なし（点検してよいサイトの中）',
    openSetup: 'ログインの設定を開く',
    // MI-3 の C（設計書 4.3）: 監査の開始の画面の「読まないパス」（認証の設定のあるプロファイルだけ）。変えて始めると、認証の設定を保存してから始める。
    excludedPaths: '読まないページ（任意。1 行に 1 つ）',
    excludedPathsHint:
      '点検で読まないページです。アドレスの後ろがこれで始まるページを読みません（ログアウトの画面など）。変えて「点検を始める」を押すと、ログインの設定を保存してから始めます。変えなければ保存しません。',
    // MI-C 項目 9: 承認済みのシナリオがあるプロファイルだけ（`countText` は `formatCount` の結果で、単位「件」を含む。変えると認証の設定の digest が変わり、承認が外れる）。
    excludedPathsReapproval: (countText: string): string =>
      `変えると、チェックした画面（${countText}）は、もう一度チェックが要ります。`,
    excludedPathsDefaultWords: '次の語をアドレスの後ろか ? の後ろに含むページは、ここに書かなくても読みません。',
    excludedPathsRejected: '読まないページを保存できなかったため、まだ始めていません。',
    /** PL-3: 要点のパネルの知らせ（欄は詳しい内容の中。`foldedHeading` はたたんだ区画の見出し `LOCAL_UI_TEXT.advancedSettings.summary`）。 */
    excludedPathsRejectedNote: (foldedHeading: string): string =>
      `点検は、まだ始めていません。「${foldedHeading}」の「読まないページ」の欄に、保存できなかった理由があります。直してから、もう一度押してください。`,
  },
  /** 監査のジョブの画面（認証つきの監査）。 */
  job: {
    heading: 'ログイン',
    state: 'ログインの状態',
    sessionLostUrl: '止まったページのアドレス',
    sessionLostGuidance: 'このページを「読まないページ」に足すと、次からこのページを読みません。足すときは、ログインの設定を開いて保存し直してください。',
    openSetup: 'ログインの設定を開く',
  },
} as const);

// ---------------------------------------------------------------------------------------------------------------
// 自動ログイン（ローカルの管理画面の資格情報、ログインの確かめ、ジョブの結果。Task 26 の設計書 4.2、4.6、4.7。T26e）
// ---------------------------------------------------------------------------------------------------------------

/**
 * 資格情報の画面の要求（登録、変更、入れ直し、削除、自動ログインの停止の解除）を拒む理由ごとの説明と手順。理由の一覧は
 * `src/control/auth/credential-request-rejection.ts` の `CREDENTIAL_REQUEST_REJECTION_REASONS`（資格情報のファイルの部品の誤りのコードと、画面の
 * サーバの理由）。書き漏れと余分は、画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。説明と手順に、値を入れない。
 */
export const CREDENTIAL_REQUEST_REJECTION_DESCRIPTIONS = deepFreeze({
  CREDENTIAL_PROFILE_ID_INVALID: {
    description: 'サイトの名前の形が正しくありません。ID とパスワードは変えていません。',
    action: '画面を読み込み直してから、もう一度操作してください。',
  },
  CREDENTIAL_ORIGIN_INVALID: {
    description: 'ログインの設定にあるログインの画面のアドレスから、ログインのサイトのアドレスを求められません。ID とパスワードは保存していません。',
    action: 'ログインの設定で、ログインの画面のアドレスを確かめて、保存し直してください。',
  },
  CREDENTIAL_VALUE_EMPTY: {
    description: '空の欄があります。空の欄は「消す」の意味にはなりません。ID とパスワードは保存していません。',
    action: '空の欄に値を入れてください。変えない項目は、変更の画面で選ばないでください。',
  },
  CREDENTIAL_VALUE_TOO_LONG: {
    description: 'ユーザー名かパスワードが、長さの上限を超えています。ID とパスワードは保存していません。',
    action: '欄の説明にある長さまでにしてください。',
  },
  // T36c（Task 36 の設計者の判断 2）: 短い値は、自動ログインの資格情報の守りで正しく比べられないので受けない。
  CREDENTIAL_VALUE_TOO_SHORT: {
    description: 'ユーザー名かパスワードが短すぎます。短いと、自動ログインのときに値が外へ送られていないかを確かめられないため、受け付けません。ID とパスワードは保存していません。',
    action: '欄の説明にある長さ以上にしてください。',
  },
  CREDENTIAL_VALUE_MALFORMED: {
    description: 'ユーザー名かパスワードに、扱えない文字があります。ID とパスワードは保存していません。',
    action: '値を入れ直してください。',
  },
  CREDENTIAL_CHANGE_EMPTY: {
    description: '変える項目が選ばれていません。ID とパスワードは変えていません。',
    action: '「ユーザー名を変える」か「パスワードを変える」の、少なくとも一方を選んでください。',
  },
  CREDENTIAL_ALREADY_EXISTS: {
    description: 'このサイトには、もう ID とパスワードが保存されています。上書きはしていません。',
    action: '画面を読み込み直して、変更の画面から変えてください。',
  },
  CREDENTIAL_MISSING: {
    description: 'このサイトには、ID とパスワードが保存されていません。',
    action: '画面を読み込み直して、新しく登録してください。',
  },
  CREDENTIAL_STALE: {
    description:
      '保存したときのログインのサイトのアドレスが、今のログインの設定と違います。そのため、一部だけを変えることはできません。ID とパスワードは変えていません。',
    action: '「入れ直す」で、ユーザー名とパスワードの両方を入れ直してください。',
  },
  CREDENTIAL_FILE_INVALID: {
    description: '保存してある ID とパスワードのファイルが壊れているか、このサイトのものではありません。',
    action: '「保存した ID とパスワードを消す」で消してから、登録し直してください。',
  },
  CREDENTIAL_READ_FAILED: {
    description: 'ID とパスワードのファイルか、そのフォルダを読めませんでした。',
    action: 'ID とパスワードを入れるフォルダ（場所は doc/spec/local-ui.md に書いてあります）の権限を確かめてから、もう一度操作してください。',
  },
  CREDENTIAL_PLATFORM_UNSUPPORTED: {
    description: 'このパソコンは Windows でないため、ID とパスワードを保存できません。自動ログインは Windows だけで使えます。',
    action: '自動ログインを使う場合は、Windows で画面のサーバを動かしてください。',
  },
  CREDENTIAL_STORAGE_UNSAFE: {
    description: 'ID とパスワードを入れるフォルダの持ち主か権限が、今の Windows の利用者だけになっていないため、保存しませんでした。',
    action:
      'ID とパスワードを入れるフォルダ（場所は doc/spec/local-ui.md に書いてあります）の権限を、今の利用者だけに直してください。直せないときは、中身を確かめてからフォルダを別の場所へ移し、もう一度保存してください（BeakSight が新しく作って、権限を絞ります）。',
  },
  CREDENTIAL_REPLACE_FAILED: {
    description: 'ID とパスワードのファイルを置き換えられませんでした。前に保存した ID とパスワードは、そのまま残っています。',
    action: 'ほかのプログラムが ID とパスワードのファイルを開いていないかを確かめてから、もう一度保存してください。',
  },
  CREDENTIAL_DELETE_FAILED: {
    description: 'ID とパスワードのファイルを消せませんでした。',
    action: 'ほかのプログラムが ID とパスワードのファイルを開いていないかを確かめてから、もう一度消してください。',
  },
  CREDENTIAL_IN_USE: {
    description: 'このサイトの作業が動いているため、ID とパスワードを変えられません。ID とパスワードは変えていません。',
    action: '「作業の履歴」で、その作業が終わるのを待つか、止めてから、もう一度操作してください。',
  },
  PROFILE_NOT_FOUND: {
    description: 'そのサイトが見つかりません。',
    action: 'サイトの一覧を読み込み直して、どのサイトかを確かめてください。',
  },
  CREDENTIAL_NOT_ELIGIBLE: {
    description:
      'このサイトでは、この操作はできません。ID とパスワードは、点検のしかたが「ログインして見るだけの点検」か「書き込みも試す点検」で、ログインのしかたが自動ログインの、取り消していないサイトだけで使います。',
    action: 'サイトの状態、点検のしかた、ログインのしかたを確かめてください。',
  },
  AUTH_SETUP_MISSING: {
    description: 'このサイトには、まだログインの設定がありません。ID とパスワードは、ログインの設定にあるログインの画面のサイトのアドレスに結びつけて保存します。',
    action: '先にログインの設定（ログインの画面のアドレスと、自動ログインの設定）を保存してから、もう一度保存してください。',
  },
  CREDENTIAL_CONFIRMATION_MISMATCH: {
    description: '2 回入れたパスワードが同じではありません。ID とパスワードは保存していません。',
    action: 'パスワードを、2 つの欄に同じように入れ直してください。',
  },
  CREDENTIAL_PROTECTION_FAILED: {
    description: 'ID とパスワードを暗号化できませんでした（Windows の暗号化の仕組みを使います）。ID とパスワードは保存していません。',
    action: '「環境の状態」の画面で、「ID とパスワードの暗号化」の状態を確かめてから、もう一度保存してください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * 自動ログインのフォームの確かめが通らなかった理由のコード（`src/control/worker-protocol.ts` の `WORKER_LOGIN_FORM_INVALID_REASONS`）ごとの、
 * 日本語の説明。書き漏れと余分は、画面の側で型で確かめる。
 */
export const LOGIN_FORM_INVALID_REASON_DESCRIPTIONS = deepFreeze({
  SELECTOR_NOT_UNIQUE: 'ユーザー名の欄、パスワードの欄、送信のボタンの部品の目印のどれかが、画面の部品のちょうど 1 つに当たりませんでした。',
  USERNAME_FIELD_INVALID: 'ユーザー名の欄が、値を入れられる入力の欄ではありませんでした。',
  PASSWORD_FIELD_INVALID: 'パスワードの欄が、パスワード用の入力の欄ではありませんでした。',
  SUBMIT_BUTTON_INVALID: '送信のボタンが、フォームを送るボタンではありませんでした。',
  NOT_SAME_FORM: 'ユーザー名の欄、パスワードの欄、送信のボタンが、同じフォームの中にありませんでした。',
  METHOD_NOT_POST: 'フォームの送り方が、値をページのアドレスに載せる形（見るだけの通信）でした。この形のフォームに値を入れると、ID とパスワードがアドレスに載ってしまいます。',
  ACTION_NOT_ALLOWED: 'フォームの送り先が、ログインの設定にあるログインの送り先と合いませんでした。',
  FORM_TARGET_NOT_SELF: 'フォームを送った結果を、別の窓か、ページの中の別の枠に開く形でした。',
  FORM_UNREADABLE: 'ログインのフォームを読めませんでした。',
} as const);

/** ローカルの管理画面の、資格情報の画面の文言（Task 26 の設計書 4.2、4.7。T26e）。値（ユーザー名とパスワード）は、どの文言にも入れない。 */
export const LOCAL_UI_CREDENTIAL_TEXT = deepFreeze({
  pages: {
    credentials: 'ID とパスワード（自動ログイン）',
  },
  /** プロファイルの詳細の、資格情報とログインの確かめへの案内。 */
  profileDetail: {
    open: 'ID とパスワードの画面を開く',
    // T26g-3: 自動ログインでないプロファイルに、資格情報のファイルが残っているとき（プロファイルの詳細の画面の案内）。
    leftover: '保存した ID とパスワードが残っています。このサイトでは使わないので、ID とパスワードの画面から消してください。',
  },
  // PL-4（設計書 `2026-10-26-beaksight-plain-ui-design.md` 7 章。作業記録 UX-1 の画面 C の 9 章の 1・3・4）: 入力の欄がある画面だけに出す、テスト用のアカウントだけを
  // 入れることと保存の場所（DPAPI・Git・リポジトリの語を外した）。
  testAccountOnlyHeading: 'テスト用のアカウントだけを入れてください',
  testAccountOnlyBody:
    '本番のパスワードは入れないでください。入れた ID とパスワードは、このパソコンの中に、今のユーザーだけが開ける形で保存します。画面にも記録にも出しません。消すか、サイトを取り消すまで残ります。',
  browserSaveNote: 'ブラウザが「パスワードを保存しますか」と聞いたら、保存しないを選んでください。',
  /**
   * PL-4（設計書 3 章の 1・2）: ID とパスワードの画面の要点の行（日時・改訂・Origin・暗号化の行は出さない。ログインする先はホストだけ）。止めているときの
   * することは `AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS` の `action`。
   */
  summary: {
    saved: '自動ログインを使っています。ID とパスワードはこのパソコンの中に、今のユーザーだけが開ける形で保存しています。',
    notSaved: '自動ログインに使う ID とパスワードが、まだ保存されていません。',
    /** ログインする先（`hostText` はログインの画面のホストだけ）。 */
    destination: (hostText: string): string => `ログインする先: ${hostText} のログインの画面です。`,
    /** 止めている（`reasonText` は自動ログインの結果のラベル）。 */
    held: (reasonText: string): string => `前の自動ログインがうまくいかなかったため、自動ログインを止めています（${reasonText}）。`,
  },
  status: {
    readFailedHeading: '保存した ID とパスワードを読めません',
  },
  /** PL-4（作業記録 UX-1 の画面 C の S4）: 手でログインするサイトで、ログインの設定がまだないとき（主のボタンは「点検を始める」）。 */
  notEligibleManual: '先に 1 回、手でログインして点検してください。そのあと自動ログインにできます。',
  /** PL-4: 公開の画面だけを点検するサイト（ボタンなし）。 */
  notEligiblePublic: 'このサイトはログインしないので、ID とパスワードは要りません。',
  retired: '取り消したサイトには、ID とパスワードを保存できません。保存してある ID とパスワードは、消せます。',
  // T26g-2 round 1: 自動ログインでないプロファイルに、資格情報のファイルが残っているとき（削除の操作だけを出す）。
  leftoverNotEligible: '保存した ID とパスワードが残っています。このサイトでは使わないので、消してください。',
  unavailableHeading: 'このパソコンでは、ID とパスワードを保存できません',
  authSetupMissingHeading: '先にログインの設定を保存してください',
  authSetupMissingBody:
    'ID とパスワードは、ログインの設定にあるログインの画面のサイトのアドレスに結びつけて保存します。ログインの画面のアドレスと自動ログインの設定を、先に保存してください。',
  openAuthSetup: 'ログインの設定を開く',
  inUseHeading: 'このサイトの作業が動いています',
  inUseBody: 'このサイトの作業が終わるまで、ID とパスワードを変えることも消すこともできません。',
  /** 欄の長さの説明（`minText`・`maxText` は単位のない整数の書式 `formatInteger` の結果。T36c で下限を足した。T36R-fix で DEF-123 を直した）。 */
  valueLengthHint: (minText: string, maxText: string): string => `${minText} 文字以上、${maxText} 文字まで。`,
  username: 'ユーザー名',
  password: 'パスワード',
  passwordConfirmation: 'パスワード（確かめのため、もう一度）',
  register: {
    body: 'ユーザー名とパスワードの両方を入れてください。パスワードは、打ち間違いでログインに失敗したり、アカウントがロックされて使えなくなったりしないように、2 回入れます。',
    submit: '登録する',
    submitting: '登録しています…',
    done: 'ID とパスワードを登録しました。',
  },
  change: {
    heading: 'ID とパスワードを変える',
    legend: '変える項目',
    changeUsername: 'ユーザー名を変える',
    changePassword: 'パスワードを変える',
    newUsername: '新しいユーザー名',
    newPassword: '新しいパスワード',
    newPasswordConfirmation: '新しいパスワード（確かめのため、もう一度）',
    unchangedNote: '選ばなかった項目は、保存してある値をそのまま使います。',
    submit: '変更する',
    submitting: '変更しています…',
    done: 'ID とパスワードを変更しました。',
  },
  replace: {
    body: 'ログインする先が変わりました。ユーザー名とパスワードの両方を入れ直してください。',
    submit: '入れ直す',
    submitting: '入れ直しています…',
    done: 'ID とパスワードを入れ直しました。',
  },
  clearHold: {
    label: '自動ログインの停止も解く',
    hint: 'テスト用のサイトのアカウントの状態（ロックが解けているか、パスワード、2 段階の確認など）を確かめた場合だけ選んでください。ID とパスワードを変えただけでは、停止は解きません。',
    done: '自動ログインの停止も解きました。',
  },
  remove: {
    open: '保存した ID とパスワードを消す',
    title: '保存した ID とパスワードを消しますか',
    body: '消すと、もう一度登録するまで、このサイトでは自動ログインを使えません。',
    confirm: '消す',
    cancel: 'やめる',
    done: '保存した ID とパスワードを消しました。',
  },
  rejectedHeading: 'ID とパスワードを保存できませんでした',
  removeRejectedHeading: '保存した ID とパスワードを消せませんでした',
  /** 環境の状態の画面の項目。 */
  environment: {
    protection: 'ID とパスワードの暗号化（自動ログイン）',
  },
} as const);

/** ローカルの管理画面の、ログインの確かめの画面と、ジョブの画面の自動ログインの文言（Task 26 の設計書 4.6。T26e）。 */
export const LOCAL_UI_LOGIN_CHECK_TEXT = deepFreeze({
  /**
   * PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 2 章の判断 1、6 章の最後）: ログインの確かめの画面は、止めた自動ログインを再開する入口としてだけ残す
   * （ふだんの流れからは行かない。点検の最初の自動ログインが、ログインの確かめを兼ねる）。画面の題と、要点のパネルの文。ログインだけを試すボタンはなくした
   * （試すと自動ログインの間隔に当たり、すぐに点検を始められない。点検で兼ねる）。
   */
  title: '自動ログインの再開',
  summary: {
    notHeld: '自動ログインは止まっていません。点検を始めると、最初の自動ログインで、ログインできるかも確かめます。',
    notAutomated: 'このサイトは、自動ログインを使いません。この画面ですることはありません。',
  },
  /**
   * 上限の説明（`intervalText` と `windowText` は `formatElapsedTime`、`countText` は `formatTimes` の結果）。PL-4: 「1日 10回まで」の形にした（前は
   * 「24時間 の間に 10回 まで」）。
   */
  limitNote: (intervalText: string, windowText: string, countText: string): string =>
    `アカウントを守るため、自動ログイン（点検の前のログインも数えます）は、同じサイトで ${intervalText}に 1回、${windowText} ${countText}までです。成功しなかったときは、アカウントのロックを避けるため、あなたが確かめて停止を解くまで、自動ログインを止めます。`,
  nextAllowedAt: '次に始められる日時',
  openCredentials: 'ID とパスワードの画面を開く',
  hold: {
    // PL-3: 要点のパネルの文（なぜ止まったか。確かめることは、止めた理由ごとの「人がすること」）。
    summary: '自動ログインがうまくいかなかったので、アカウントを守るため、自動ログインを止めています。下の「人がすること」を確かめてから、再開してください。',
    reason: '止めた理由',
    heldAt: '止めた日時',
    action: '人がすること',
    clear: '確かめたので再開する',
    dialogTitle: '自動ログインを再開しますか',
    dialogBody:
      'テスト用のサイトのアカウントの状態（ロックが解けているか、パスワード、2 段階の確認など）と、保存した ID とパスワード、ログインの設定を確かめた場合だけ、再開してください。再開しても、自動ログインどうしの間隔と、サイトが示した待つ時間は守ります。',
    confirm: '再開する',
    cancel: 'やめる',
    cleared: '自動ログインの停止を解きました。',
    notHeld: '自動ログインは止めていませんでした。',
  },
  /** ジョブの画面の自動ログインの欄。 */
  job: {
    kind: '作業の種類',
    heading: '自動ログイン',
    result: '結果',
    pending: 'まだ結果はありません',
    submitted: 'ログインの送信',
    retryAfterUntil: 'サイトが示した、次に試してよい日時',
    formInvalidReason: 'フォームの確かめで止めた理由',
    action: '人がすること',
    // PL-3: ログインの確かめの画面は、止めた自動ログインを再開する入口（`LOCAL_UI_AUTH_TEXT.start.openLoginCheck` と同じ語）。
    openLoginCheck: LOCAL_UI_AUTH_TEXT.start.openLoginCheck,
  },
} as const);

// ---------------------------------------------------------------------------------------------------------------
// プロファイルの「次にすること」と、保存の後の次の手順（T43a。Task 43 の設計書 4.1）
// ---------------------------------------------------------------------------------------------------------------

/**
 * サイトの画面の要点のパネル（今の様子の文、主のボタンと二次のボタン）と、サイトの一覧の行の短い文、保存の後の次の手順のリンクの文言（T43a で作り、PL-1
 * で設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の形に置き換えた）。段とボタンの一覧は `apps/local-ui/src/display/next-steps.ts` の `PROFILE_STAGES`・
 * `PROFILE_ACTIONS`（書き漏れと余分は `catalog-coverage.ts`）。始められない理由の説明と手順は `AUDIT_JOB_START_REJECTION_DESCRIPTIONS`、入口の確かめの後の
 * 認証の設定の状態の理由は `LOCAL_UI_AUTH_SETUP_PROPOSAL_TEXT`。
 */
export const LOCAL_UI_NEXT_STEP_TEXT = deepFreeze({
  /** 要点のパネルの見出し。 */
  summaryHeading: '今の様子',
  /** 段ごとの、今の様子の文（やさしい言葉で 1〜2 文）。 */
  stages: {
    SITE_RETIRED: LOCAL_UI_TEXT.profileForm.retiredNotice,
    ENTRY_NOT_CHECKED:
      'ログインの画面をまだ見つけていません。「サイトの下調べをやり直す」を押すと、開始のアドレスのページを 1 回だけ読んで調べます（ログインも書き込みもしません）。',
    AUTH_SETUP_CREATE: 'ログインの設定を、BeakSight が自動で作れませんでした。「ログインの設定を開く」から作ってください。',
    AUTH_SETUP_FIX: 'ログインの設定を直してから、点検を始めます。',
    CREDENTIAL_FIX: '自動ログインに使う ID とパスワードを入れ直してから、点検を始めます。',
    AUTO_LOGIN_WAIT: '自動ログインは、続けては行えません（サイトとアカウントを守る決まりです）。',
    AUTO_LOGIN_HELD:
      '前の自動ログインがうまくいかなかったため、自動ログインを止めています。テスト用のアカウントと、保存した ID とパスワードを確かめてから、停止を解いてください。',
    BLOCKED: '今は、このサイトで点検を始められません。',
    AUDIT_PUBLIC: '公開の画面を点検します。「点検を始める」を押してください。',
    AUDIT_MANUAL_LOGIN: 'ログインの画面が見つかりました。次は、点検を始めて、開いたブラウザで手でログインします。',
    AUDIT_AUTOMATED_LOGIN:
      '次の点検から、BeakSight が自動でログインします。ログインに失敗したときは、点検は止まり、作業の画面に理由が出ます。',
    // NL-3（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.3 の 4）: ログインのないテスト用のサイト（ログインの語を出さない）。
    AUDIT_NO_LOGIN: 'テスト用のサイトを、そのまま点検します。「点検を始める」を押してください。',
    // OP-2: 「書き込みも試す」と「書き込みの手順へ」の段は外した（書き込みは、下の一覧でチェックした画面だけ、点検の中で行う）。
    AUDIT_AGAIN: '前回の点検が終わりました。もう一度点検するときは、「点検を始める」を押してください。',
    // DEF-197: 点検（まとめて実行の連鎖のどれかの段）が動いている間。文は作業の画面の、連鎖の点検の段の 1 行と同じ。
    AUDIT_RUNNING: LOCAL_UI_JOB_SUMMARY_TEXT.chainStage.AUDIT,
  },
  /**
   * OP-3（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D12）: 点検から移ってきたときの段の文（要点の 1 行目が点検の結果の 1 行なので、
   * 「点検が終わりました」を繰り返さない）。ない段は `stages` のまま。
   */
  afterAuditArrival: {
    AUDIT_AGAIN: 'もう一度点検するときは、「点検を始める」を押してください。',
  },
  /** 自動ログインの間隔の中の、始められる時刻（`dateText` は `formatPlainDateTime` の結果。OP-3）。 */
  waitUntil: (dateText: string): string => `${dateText} から始められます。`,
  /**
   * OP-G（指示書の 4）: サイトの画面の要点の、自動ログインの間隔の中の 1 行（段の文と始められる時刻を 1 行にまとめる。`dateText` は `formatPlainDateTime` の結果）。
   */
  autoLoginWaitUntil: (dateText: string): string => `自動ログインは続けては行えないため（サイトとアカウントを守る決まりです）、${dateText} から始められます。`,
  /** 自動ログインの間隔の中で、始められる時刻が分からないとき。 */
  waitUnknown: '少し時間をおいてから、もう一度この画面を開いてください。',
  /** ボタンの名前（行き先ごと）。 */
  actions: {
    RECHECK_ENTRY: RECHECK_ENTRY_ACTION_TEXT,
    AUTH_SETUP: LOCAL_UI_AUTH_TEXT.profileDetail.open,
    CREDENTIAL: LOCAL_UI_CREDENTIAL_TEXT.profileDetail.open,
    AUDIT_START: LOCAL_UI_AUDIT_TEXT.profileList.startAudit,
    SCENARIOS: '書き込みの手順へ',
    CLEAR_HOLD: '自動ログインの停止を解く',
    // PL-U（設計書 14.1 の U2）: 最新の点検の報告を開く（作業の画面の主のボタンと同じ語）。
    AUDIT_RESULT: LOCAL_UI_JOB_SUMMARY_TEXT.openResult,
  },
  /** 入口を確かめ直すボタンの、押すと何をするかの文（詳しい内容の中）。 */
  entryCheckNote: '開始のアドレスのページを 1 回だけ読み、ログインの画面かを調べ直します（ログインも書き込みもしません）。',
  /** 詳しい内容の中の、ほかの画面への入口の見出し。 */
  otherScreensHeading: 'ほかの画面',
  /** サイトの一覧の行の、段ごとの短い文。 */
  listStages: {
    SITE_RETIRED: '取り消してあります',
    ENTRY_NOT_CHECKED: 'サイトの下調べが要ります',
    AUTH_SETUP_CREATE: 'ログインの設定が要ります',
    AUTH_SETUP_FIX: 'ログインの設定を直す必要があります',
    CREDENTIAL_FIX: 'ID とパスワードを入れ直す必要があります',
    AUTO_LOGIN_WAIT: '自動ログインの間隔を待っています',
    AUTO_LOGIN_HELD: '自動ログインを止めています',
    BLOCKED: '今は点検を始められません',
    AUDIT_PUBLIC: '次は点検です',
    AUDIT_MANUAL_LOGIN: '次は点検です（手でログインします）',
    AUDIT_AUTOMATED_LOGIN: '次は点検です（自動でログインします）',
    AUDIT_NO_LOGIN: '次は点検です',
    AUDIT_AGAIN: '点検が終わっています',
    // DEF-197: 点検が動いている間（文は上の段の文と同じ 1 か所）。
    AUDIT_RUNNING: LOCAL_UI_JOB_SUMMARY_TEXT.chainStage.AUDIT,
  },
  /** サイトの一覧の行の、サイトの画面へ進むボタン。 */
  continue: '続ける',
  /** 保存の後に出す、次の手順のリンク（ほかの画面）。 */
  after: {
    heading: '次の手順',
    openOverview: 'サイトの画面で次にすることを見る',
    actions: {
      AUTH_SETUP: LOCAL_UI_AUTH_TEXT.profileDetail.open,
      CREDENTIAL: 'ID とパスワードを登録する',
      AUDIT_START: LOCAL_UI_AUDIT_TEXT.profileList.startAudit,
    },
  },
} as const);

/**
 * スクリプトで送るログインの画面の文言（T34d。Task 34 の設計書 3.1、3.2、3.6）。プロファイルの画面の「承認したサービスの Origin」の欄と、認証の
 * 設定の画面の、ログインの送り方・token の送信先・必須の query・ログインに伴う送信・成功のローカル ストレージの鍵の欄。ログインの送り方の名前は
 * `LOGIN_TRANSPORT_CATALOG`。
 */
export const LOCAL_UI_SCRIPT_LOGIN_TEXT = deepFreeze({
  // MI-1（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.2）: プロファイルの編集では、承認したサービスの Origin を読むだけの一覧と「消す」だけに
  // する（足す欄はない。手動のログインの観察だけが足す）。作成の画面には出さない。
  profile: {
    approvedServiceOrigins: 'ログインのときに通ってよい外のサイトのアドレス',
    approvedServiceOriginsHint:
      'ここからは足せません。手でログインすると、ログインに使った外のサイトのアドレスが自動で入ります。要らないアドレスは「消す」で外してから、保存してください。',
    approvedServiceOriginsNone: 'まだありません（手でログインすると、自動で入ります）。',
    /** 1 つの Origin を一覧から外すボタンの名前（`origin` は外す Origin）。 */
    removeServiceOrigin: '消す',
    removeServiceOriginLabel: (origin: string): string => `${origin} を消す`,
  },
  setup: {
    loginTransport: 'ログインの送り方',
    loginTransportHint: 'ログインの画面で、ログインのボタンを押したときの送り方です。',
    scriptHeading: 'ページの中のプログラムが送るログイン',
    scriptBody:
      'ログインのステップで通すのは、下の「ログインの送り先」へ、ページの中のプログラムが送る通信だけです（アドレスの ? の後ろに要る組がすべてあるときだけ、回数の上限まで）。ほかの送信は止めて記録します。',
    // MI-3（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）: 誤りの見た目でなく知らせ（ヒント）。承認したサービスの Origin は、プロファイルの画面から
    // 足せない（MI-1）。手動のログインの観察だけが足す。
    // MI-8（設計書 4.9）: この知らせは自動ログインのプロファイルだけに出る（`script-login-notices.ts`）。自動ログインのプロファイルからは足せない（MI-G）ので、
    // 先に手動のログインへ戻すことを含める（戻す道は MI-4 が確かめた）。
    noServiceOriginsNotice:
      `まだ、ログインのときに通ってよい外のサイトのアドレスがありません。自動ログインのサイトからは足せません。${ADVANCED_SETTINGS_REF_TEXT}でログインのしかたを「手でログインする」に戻してから、手で 1 回ログインすると、ログインに使った外のサイトのアドレスが自動で入ります。`,
    scriptOrigin: 'ログインの送り先のサイトのアドレス',
    selectPlaceholder: '選んでください',
    scriptPath: 'ログインの送り先のアドレスの後ろ',
    methodFixed: '送る通信の種類',
    methodFixedValue: '送る通信だけ',
    requiredQuery: 'アドレスの ? の後ろに要る組',
    sideRequests: 'ログインに伴う送信',
    storageKeyHeading: 'ログインできた印になる、ブラウザの保存場所の項目',
    storageKeyBody:
      'ログインの後に、このサイトのアドレスのブラウザの保存場所に、決めた始まりで始まり、決めた終わりで終わる名前の項目があれば、ログインが済んだとみなします（成功の条件に足します。値は読みません）。',
    storageOrigin: '項目があるサイトのアドレス',
    storageOriginHint: 'サイトの設定の「テスト用のサイトのアドレス」から選びます。',
    storagePrefix: '項目の名前の始まり',
    storagePrefixHint: '項目の名前の始まりです（例: app-）。始まりと終わりの両方を空にはできません。',
    storageSuffix: '項目の名前の終わり',
    storageSuffixHint: '項目の名前の終わりです（例: -auth-token）。',
  },
} as const);

/**
 * ジョブの詳細の「ログインの段で止めた送信」（T34e。Task 34 の設計書 3.5 と 8 章の T34e の行）。止めた読み取りでない要求の Origin と path と種類と理由と
 * 回数の表、数のまとめ、登録の案内。値・query・本文は、画面のサーバに届かない（ジョブの記録には、Origin と path だけがある）。
 */
export const LOCAL_UI_LOGIN_STAGE_TEXT = deepFreeze({
  heading: 'ログインのステップで止めた送信',
  body: 'ログインのステップで止めた、見るだけでない送信です。サイトのアドレスと、アドレスの後ろと、? の後ろの名前だけを残します。値と本文は残しません（grant_type の決まった形の値だけは残します）。',
  guidance:
    'ログインに要る送信なら、ログインの設定の「ログインに伴う送信」に登録してください。見るだけの送信か、ログインに要る送信かは、あなたが決めます。',
  openSetup: 'ログインの設定を開く',
  tableCaption: '止めた送信（サイトのアドレス・アドレスの後ろ・種類・理由が同じものは 1 行にまとめます）',
  columns: {
    origin: 'サイトのアドレス',
    path: 'アドレスの後ろ',
    resourceType: '種類',
    reason: '理由',
    count: '回数',
  },
  /** 値に見える区切り（長い base64url・16 進、JWT の形）を `[REDACTED]` に伏せたパスに添える文（T34e fix round 1）。 */
  redactedPathNote: '（値に見える区切りを伏せました）',
  /** 一覧の上限を超えた送信の数（`countText` は `formatCount` の結果）。 */
  unlisted: (countText: string): string => `ほかに ${countText}の送信を止めました（一覧の上限を超えたので、表には出していません）。`,
  tokenRequestsAllowed: '通したログインの送信',
  sideRequestsAllowed: '通したログインに伴う送信',
  serviceOriginReads: 'ログインのときに通ってよい外のサイトへの、見るだけの送信',
  blockedTotal: '止めた、見るだけでない送信',
  /**
   * T36R-fix（T36R の M-7）: 自動ログインで、資格情報を含む要求を止めた数（token の送信のほか。読み取りの要求も含むので、止めた読み取りでない送信の数には
   * 足さず、独立の欄に出す）。
   */
  credentialRequestsBlocked: 'ID とパスワードを含む送信を止めた数',
  /** ML-b（手動のログインの通して記録する決まり。設計書 2.3）: 手動のログインの段で通した送信の表。 */
  passedTableCaption: '手でログインする間に通した送信（サイトのアドレス・アドレスの後ろ・種類が同じものは 1 行にまとめます。値は残しません）',
  /** ML-b-3: token の送信より前に最初に見た行の印（自動の登録は、この印のある手続きの呼び出しだけをログインに伴う送信にします）。 */
  passedBeforeToken: 'ログインの送信より前',
  passedUnlisted: (countText: string): string => `ほかに ${countText}の送信を通しました（一覧の上限を超えたので、表には出していません）。`,
} as const);

/**
 * ML-b（設計書 `2026-10-19-beaksight-manual-login-pass-through-design.md` の 2.2〜2.4）: 手動のログインの「ログインを終えた」と、手動のログインの成功から自動で
 * 登録した設定の文言（ジョブの画面とプロファイルの画面）。
 */
export const LOCAL_UI_MANUAL_LOGIN_TEXT = deepFreeze({
  confirm: 'ログインを終えた',
  confirming: '知らせています…',
  accepted: 'ログインを終えたことを知らせました。ログインしている状態を保存して、点検に進みます。',
  rejected: 'ログインを終えたことを、受け付けられませんでした。',
  /** DEF-146: 「ログインを終えた」の Server Function の呼び出しが例外で終わった・結果の形でない値で終わったときの理由（ジョブの管理には届いていない）。 */
  requestFailed:
    '画面のサーバとのやりとりで誤りが起きたため、知らせを届けられませんでした（通信の誤りか、送った内容の確かめの誤り）。画面のサーバが動いているかを、起動したときの画面（コンソール）で確かめてから、もう一度押してください。',
  /**
   * ML-b-2: 拒んだ理由の説明（ジョブの管理の閉じた一覧 `AUDIT_JOB_LOGIN_CONFIRM_REJECTION_REASONS`。網羅は画面の側の
   * `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる）。
   */
  rejectionReasons: {
    JOB_NOT_FOUND: 'この作業が見つかりません。作業の履歴から開き直してください。',
    JOB_NOT_ACTIVE: 'この作業は、もう動いていません。続けるなら、点検を始め直してください。',
    NOT_AWAITING_LOGIN: 'この作業は、今は手でログインするのを待っていません（ログインの前か後、または止める操作の後です）。画面の状態を確かめてください。',
    ALREADY_CONFIRMED: 'ログインを終えたことは、もう知らせてあります。点検に進むまで待ってください。',
  },
  /**
   * ML-b-2（設計書 2.3）: 手動のログインの成功から、ジョブの管理がジョブの終わりの後に設定を自動で登録した結果（ジョブの画面）。SKIPPED の理由は閉じた一覧
   * `AUDIT_JOB_LOGIN_AUTO_REGISTRATION_SKIP_REASONS`（網羅は `catalog-coverage.ts` で型で確かめる）。
   */
  autoRegistration: {
    saved: 'この作業で手でログインしたときの様子から、設定を覚えました。',
    // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 1）: 手でのログインの値を受け取って、自動ログインに切り替えたとき。
    switched: '次の点検から、BeakSight が自動でログインします。',
    savedRevision: '保存したサイトの設定',
    addedServiceOrigins: '足した、ログインのときに通ってよい外のサイトのアドレス',
    skipped: 'この作業で手でログインしたときの様子からは、設定を覚えませんでした。',
    // OP-K（K3）: 自動ログインへ切り替えられなかった理由の 1 行（閉じた一覧 `AUDIT_JOB_AUTOMATED_LOGIN_UNAVAILABLE_REASONS`。網羅は `catalog-coverage.ts`）。
    automatedLoginReasons: {
      TOKEN_TARGET_ON_TEST_ORIGIN: 'ログインの送り先がテスト用のサイトと同じアドレスのため、自動ログインにできませんでした。',
      LOGIN_FIELDS_MISSING: 'ログインの画面の入力欄とボタンの場所が分からなかったため、自動ログインにできませんでした。',
      SWITCH_INVALID: '自動ログインの設定を組み立てられなかったため、自動ログインにできませんでした。',
      DESTINATION_MISMATCH: '入れた ID とパスワードが、覚えたログインの送り先とは別の所へ送られたため、自動ログインにしませんでした。',
      CREDENTIAL_NOT_WRITABLE: 'この PC では ID とパスワードを保存できないため、自動ログインにできませんでした。',
      CREDENTIAL_NOT_SAVED: 'ID とパスワードを保存できなかったため、自動ログインにできませんでした。',
      REGISTRATION_NOT_SAVED: 'サイトの設定を保存できなかったため、自動ログインにできませんでした。',
    },
    skipReason: '理由',
    next: '次にすること',
    skipReasons: {
      NO_PASSED_REQUESTS: {
        label: '通した送信がない',
        next: 'ログインの間に通した送信がないため、覚えるものはありません。ログインの画面が、ページの中のプログラムで送る形なら、もう一度「点検を始める」から、手でログインしてください（通した送信から、自動で覚えます）。',
      },
      NO_TOKEN_REQUEST: {
        label: 'ログインの送信が見つからない',
        next: '通した送信に、ログインの送信の形（grant_type を持つ送信）がありませんでした。ログインのステップの、通した送信の表にログインの送信の行があれば、その行の「登録する」で登録してください。',
      },
      NO_STORAGE_KEY: {
        label: 'ログインできた印の案がない',
        next: 'ログインの後のブラウザの保存場所に、新しい項目が見つかりませんでした。ログインを最後まで済ませてから「ログインを終えた」を押したかを確かめ、もう一度、手でログインしてください。',
      },
      NOTHING_NEW: {
        label: '足すものがない',
        next: '通した送信は、今の設定にすべて入っています。することはありません。',
      },
      PROFILE_CHANGED: {
        label: 'サイトの設定かログインの設定が変わった',
        next: '作業を始めた後に、サイトの設定かログインの設定が変わったため、上書きしませんでした。要るなら、ログインのステップの表の「登録する」から入れてください。',
      },
      SAVE_REJECTED: {
        label: '保存の確かめを通らなかった',
        next: '組み立てた設定を、保存の確かめが受け付けませんでした。ログインのステップの表の行の「登録する」で、行ごとに登録してください（登録できない行には、理由が出ます）。',
      },
      MULTIPLE_TOKEN_TARGETS: {
        label: 'ログインの送り先が 1 つに決まらない',
        next: 'ログインの送り先が 2 つ以上あり、1 つに決まらないため、覚えませんでした。通した送信の表のログインの送信の行から「登録する」で、正しい送り先を選んで登録してください。',
      },
      // DEF-182（OP-DEF 修正の 1 回目）: token の送信先がテスト環境と同じアドレス。自動ログインは使えず、手動のログインのまま（行の登録も要らない）。
      TOKEN_TARGET_ON_TEST_ORIGIN: {
        label: 'ログインの送り先がテスト用のサイトと同じアドレス',
        next: 'このサイトは、ログインの送り先がテスト用のサイトと同じアドレスのため、自動ログインを使えません。手でログインして点検してください。',
      },
    },
  },
  setupHeading: 'ログインから覚えた設定',
  setupNote:
    `手でログインしてうまくいったときに、通した送信とログインの後の様子から、BeakSight の送信の見張りを通るための設定を自動で覚えます。自動ログインは、この設定に入っている送信だけを通します。中身を見直し、足りなければ、ログインのステップの表の「登録する」で足してください。違う値を直すときだけ、${ADVANCED_SETTINGS_REF_TEXT}のログインの設定の画面を開きます。`,
  token: 'ログインの送り先',
  /** token の送信先の必須の query（名前だけ）。 */
  tokenQueryNames: (names: string): string => `（アドレスの ? の後ろに要る名前: ${names}）`,
  sideRequests: 'ログインに伴う送信',
  /** ログインに伴う送信 1 件（`maxText` は `formatCount` の結果）。 */
  sideRequestValue: (method: string, target: string, maxText: string): string => `${method} ${target}（ログインのステップ 1 回あたり ${maxText}まで）`,
  serviceOrigins: 'ログインのときに通ってよい外のサイトのアドレス',
  successKey: 'ログインできた印になる、ブラウザの保存場所の項目',
  /** 鍵の形（接頭辞と接尾辞。間の部分は持たない）。 */
  successKeyValue: (prefix: string, suffix: string): string => `${prefix}…${suffix}`,
  none: 'なし',
  revisionNote:
    '設定を保存すると、サイトの設定の変更の回数が進みます。チェックした画面や、操作さがし・見るだけの確かめの結果は、やり直しが要ることがあります。',
  review: 'ログインの設定の画面で見直す',
} as const);

/**
 * T43d（Task 43 の設計書 4.4）: 観察した要求の「登録する」と、ログインの段の観察（成功の鍵の名前と成功の画面のセレクタの案）、認証の設定の画面の下書きの
 * 文言。「登録する」はその場で保存しない（認証の設定の画面を下書きつきで開き、利用者が確かめて保存する）。
 */
export const LOCAL_UI_LOGIN_OBSERVATION_TEXT = deepFreeze({
  columns: {
    query: '? の後ろの名前',
    register: '登録',
  },
  /** query の名前の一覧の後に、一覧に入れなかった名前の数を添える文（`countText` は `formatCount` の結果）。 */
  omittedQueryNames: (countText: string): string => `ほか ${countText}`,
  /** 残した値（`grant_type=password` の形で出す）の前に置く語。 */
  recordedValue: '値',
  noQuery: 'なし',
  register: '登録する',
  /** 行の登録先（ボタンの説明）。 */
  registerTokenTarget: 'ログインの送り先として登録します（送り方は、ページの中のプログラムが送る形）。',
  registerSideRequest: 'ログインに伴う送信として登録します（送る通信で、1 回のログインで 1 回まで）。',
  /** ボタンを出さない行の案内。 */
  manualRedactedPath: '値に見える部分を伏せたアドレスなので、登録の案を作れません。ログインの設定に手で入れてください。',
  manualAlreadyRegistered: '登録してある送信の上限か送り方で止めました。ログインの設定を開いて、登録の内容を手で直してください。',
  /** DEF-194: 自動ログインの段で、サイトが自動で送った通信として通した行と、削除・危ないことばで止めた行（登録は要らない）。 */
  manualNotNeeded: '登録は要りません。',
  /** ログインの段の観察の欄。 */
  observationHeading: 'ログインのステップで見つけた案',
  observationBody: 'ログインのステップの始めと終わりに読んだことから作った案です（値と画面の文字は残しません）。保存は、ログインの設定の画面であなたが行います。',
  /** T43R-fix の C-1 (a): 鍵の名前は、区切りで分けた最初と最後の部分だけ（間の部分は残さない）。 */
  storageKeys: '新しく出た、ブラウザの保存場所の項目の名前の形（ログインできた印の案。最初と最後の部分だけで、間の部分は残しません）',
  storageKeysOrigin: '項目があるサイトのアドレス',
  /** 1 つの形の、接頭辞と接尾辞の間に置く語。 */
  storageKeyMiddle: '…',
  successSelector: 'ログインできた画面の部品の目印の案',
  /** 案の説明（`word` は閉じた一覧のログアウトの語）。T43R-fix の C-1 (b): ログアウトの語を含む属性の CSS だけ。 */
  successSelectorLogout: (word: string): string => `ログアウトの語「${word}」を含む、見えるリンクかボタンの目印`,
  /** T43R-fix の C-1 (c): 自動ログインで、入れた資格情報を含んだので捨てた案の数（`countText` は `formatCount` の結果）。 */
  credentialDiscarded: (countText: string): string => `入れた ID かパスワードを含んでいたので、${countText}の案を捨てました。`,
  /** T43R-fix の M-5: ログインの段のまとめが管理データの上限を超えたので、観察と query の名前を省いた。 */
  observationOmitted: 'ログインのステップのまとめが大きすぎたので、見つけた案と ? の後ろの名前を省きました。',
  applyObservation: '案をログインの設定に入れる',
  /** 認証の設定の画面の下書きの知らせ（T43R-fix の M-3: 下書きはジョブに結び付かない。URL で受け取ったもの）。 */
  draftHeading: 'ページのアドレスで受け取った下書き',
  draftBody: 'ページのアドレスで受け取った下書き（登録の案）を、欄に入れました。まだ保存していません。確かめてから保存してください。',
  /** 保存のときにプロファイルの承認したサービスの Origin にも足す Origin の知らせ（足す Origin は保存の時点の欄から決め直す）。 */
  draftServiceOrigins:
    '保存すると、保存のときのログインの送り先とログインに伴う送信のサイトのアドレスのうち、まだ通ってよいとしていないもの（今の欄では次のアドレス）を、サイトの設定の「ログインのときに通ってよい外のサイトのアドレス」にも足します。サイトの設定とログインの設定は、1 回で保存します。',
  draftInvalid: 'ページのアドレスで受け取った下書きの形が正しくないので、欄に入れませんでした。',
} as const);

/** MI-3（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）: 認証の設定を自動で保存できなかったときに、プロファイルの詳細の「次にすること」が出すリンク。 */
const AUTH_SETUP_CREATE_IN_ADVANCED_LABEL = `${ADVANCED_SETTINGS_REF_TEXT}でログインの設定を作る`;

/**
 * MI-F4（MI-R の文言の指摘）: 認証の設定がないか、プロファイルの今の改訂に結びついていないときの手順（自動ログインへの切り替えと「書き込みにも使う」の拒否）。
 * 認証の設定の画面はふだんの流れから外したので、プロファイルの詳細の「次にすること」の道（古いときの「…を直す」と、ないときのリンク）を示す。
 */
// PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）: 前は「次にすること」の「ログインの設定を直す」を指していた。今のサイトの画面の言葉に合わせた。
const AUTH_SETUP_NOT_CURRENT_ACTION_TEXT = `サイトの画面の「${LOCAL_UI_NEXT_STEP_TEXT.actions.AUTH_SETUP}」から、ログインの設定の中身を確かめて保存してから、もう一度行ってください。ログインの設定がまだないときは、サイトの画面の「${LOCAL_UI_NEXT_STEP_TEXT.actions.RECHECK_ENTRY}」を押してください。`;

/**
 * FM2e（手を減らす段 2 の設計書 3A.4）: 1 回の操作で自動ログインの設定を終える画面（資格情報の画面の、手動のログインのプロファイルの形）と、「次から
 * 自動でログインする」の案内（FM-1 の手動の操作を減らす設計書 2.3。ジョブの画面とプロファイルの画面。FM2e で、3 つの画面への案内の
 * `LOCAL_UI_AUTOMATED_LOGIN_OFFER_TEXT` をここへ寄せて消した）の文言。理由と戻しの一覧は `apps/local-ui/src/server/credential-service.ts`（`AUTOMATED_LOGIN_SETUP_REJECTION_REASONS`・
 * `AUTOMATED_LOGIN_SETUP_ROLLBACKS`）。書き漏れと余分は `apps/local-ui/src/display/catalog-coverage.ts`。値（ユーザー名とパスワード）は入れない。
 */
export const LOCAL_UI_AUTOMATED_LOGIN_SETUP_TEXT = deepFreeze({
  // MI-C 項目 15: 見出しと入口の文言は、プロファイルの詳細の「次にすること」の「次から自動でログインする」（`AutomatedLoginReadinessNote`）が使う。
  /**
   * MI-4（設計書 `doc/design/2026-10-26-beaksight-minimal-input-ux-design.md` 4.4）: プロファイルの詳細の「次にすること」の「次から自動でログインする」。状態の一覧は
   * `apps/local-ui/src/server/credential-service.ts` の `AUTOMATED_LOGIN_READINESS_STATES`（書き漏れと余分は `catalog-coverage.ts`）。
   */
  /**
   * PL-4（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・2、6 章の 4）: 要点の文。ログインの欄の目印（CSS セレクタ）は、観察の案が 3 つそろうときだけ
   * そのまま使い、画面に出さない（方式の表も出さない）。
   */
  intro:
    // OP-1: 手でのログインの値は、1 回目の点検で BeakSight が受け取って自動ログインにする。この画面は、それができなかったときや入れ替えるときの直す道。
    'テスト用のアカウントの ID とパスワードを入れてください。次の点検から、BeakSight がこのアカウントで自動でログインします。',
  /** PL-4: 観察の案が 3 つそろわないとき（欄もボタンも出さない）。 */
  notAvailable: 'このサイトでは自動ログインを使えません。手でログインして点検してください。',
  credentials: {
    heading: 'ログインに使う ID とパスワード',
  },
  authSetupNotCurrentHeading: '先にログインの設定を保存し直してください',
  authSetupNotCurrentBody:
    'ログインの設定がないか、サイトの設定を最後に変えたときより前のものです（サイトの下調べで自動で保存できなかったか、サイトの設定を変えた後です）。下の「ログインの設定を開く」で中身を確かめて保存してから、この画面に戻ってください。',
  openAuthSetup: 'ログインの設定を開く',
  /** PL-4: 主のボタン（確定のダイアログを開く）。前は「変更を確かめる」。 */
  review: '自動ログインにする',
  dialog: {
    title: '自動ログインに切り替えますか',
    body: '次のとおりに保存します。途中で失敗したときは、保存した ID とパスワードを消して、前の状態に戻します。',
    item: '項目',
    before: '変える前',
    after: '変えた後',
    method: 'ログインのしかた',
    maxLoginAttempts: 'ログインのステップで送る回数の上限',
    credential: 'ログインの ID とパスワード',
    credentialAfter: '登録する（値は表示しません）',
    credentialBefore: 'なし',
    /** 改訂が進むこと（`beforeText` と `afterText` は改訂の表示）。 */
    revisionNotice: (beforeText: string, afterText: string): string =>
      `サイトの設定は「${beforeText}」から「${afterText}」になります。操作さがし・見るだけの確かめの結果は、やり直しが要ることがあります。`,
    /** 今承認が有効なシナリオがあるとき（`countText` は `formatCount` の結果）。 */
    approvalNotice: (countText: string): string =>
      `チェックした画面（${countText}）のチェックが外れます。サイトの設定を変えると外れるためです。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」で、もう一度チェックしてください。`,
    confirm: '保存する',
    cancel: '保存せずに戻る',
    /**
     * PL-S（設計書 `2026-10-26-beaksight-plain-ui-design.md` 7 章・9 章の 2）: パスワードを入れる先（`hostText` はログインの画面のホストだけ。Origin の表記や path は
     * 出さない）。ログインの画面が分からないときは `destinationUnknown`。
     */
    destination: (hostText: string): string => `パスワードを入れる先: 手でログインしたときと同じ、${hostText} のログインの画面です。`,
    destinationUnknown: 'パスワードを入れる先: 手でログインしたときと同じログインの画面です。',
    testAccountOnly: 'テスト用のアカウントだけを入れてください。本番のパスワードは入れないでください。',
    storage: 'パスワードは、このパソコンの中に、今のユーザーだけが開ける形で保存します。',
    /** 回数の決まり（`minutesText`・`daysText`・`countText` は、定義元の定数（`auto-login-limits.ts`）の `formatInteger` の結果）。 */
    limits: (minutesText: string, daysText: string, countText: string): string =>
      `自動ログインは ${minutesText} 分に 1 回、${daysText} 日に ${countText} 回までです。うまくいかないと止まり、あなたが確かめるまで再開しません。`,
  },
  saving: '保存しています…',
  /**
   * PL-4（設計書 6 章の 4、13 章の最後の段落）: 確定の後に移る点検の開始の画面の、要点の 1 行目（移った印 `automatedLoginSetUpSearch` があるときに出す）。
   * 前の保存の後の画面（済んだ知らせと「ログインを確かめる」の案内）はなくした。
   */
  arrived: '自動ログインにしました。',
  rejectedHeading: '自動ログインに切り替えられませんでした',
  rejections: {
    PROFILE_NOT_FOUND: {
      description: '点検するサイトが見つかりません。',
      action: 'サイトの一覧から開き直してください。',
    },
    NOT_OFFERED: {
      description: 'このサイトは、手でログインする、使える状態のサイトではありません（すでに自動ログインか、取り消してあります）。',
      action: '画面を読み直してください。ID とパスワードの変更は、ID とパスワードの画面の今の操作で行ってください。',
    },
    PROFILE_REVISION_CONFLICT: {
      description: 'この画面を開いた後に、サイトの設定が変わりました（別の保存が先に行われました）。',
      action: '画面を読み直して、中身を確かめてから、もう一度保存してください。',
    },
    AUTH_SETUP_NOT_CURRENT: {
      description: 'ログインの設定がないか、サイトの設定を最後に変えたときより前のものです。',
      action: AUTH_SETUP_NOT_CURRENT_ACTION_TEXT,
    },
    TARGET_CONFIG_UNAVAILABLE: {
      description: 'このサイトの設定のファイルを読めませんでした。',
      action: '設定のファイルがあり、読めることを確かめてから、もう一度行ってください。',
    },
    PROFILE_INVALID: {
      description: 'ログインのしかたを変えたサイトの設定が、確かめを通りませんでした。',
      action: 'サイトの設定の画面で中身を確かめてください。',
    },
    AUTH_SETUP_INVALID: {
      description: 'ログインの欄の目印を入れたログインの設定が、確かめを通りませんでした。',
      // PL-4: 欄の目印は画面に出さない（観察の案だけを使う）ので、直す道は手でログインして観察し直すこと。
      action: '手でログインして 1 回点検し直してから、もう一度行ってください。ほかの項目の誤りは、ログインの設定の画面で直してください。',
    },
    SAVE_FAILED: {
      description: 'BeakSight の記録を保存できませんでした。',
      action: '画面のサーバを起動したコンソールに出た誤りを確かめてから、もう一度行ってください。',
    },
  },
  rollbacks: {
    NOT_NEEDED: '何も保存していません（前の状態のままです）。',
    REMOVED: '保存した ID とパスワードのファイルを消し、前の状態に戻しました。',
    FAILED: '保存した ID とパスワードのファイルを消せませんでした。この画面を読み直し、「保存した ID とパスワードを消す」で消してください。',
  },
  requestFailed:
    '画面のサーバとのやりとりで誤りが起きたため、保存したかを確かめられませんでした。画面を読み直して、今の状態を確かめてください。',
} as const);

/**
 * FM-1（手動の操作を減らす設計書 2.1）: ログインの段の表の「登録する」（確認のダイアログの後に、その場で保存する。画面は移らない）の文言。理由は閉じた一覧
 * （組み立ての `LOGIN_STAGE_ROW_REGISTRATION_REJECTIONS` と、画面のサーバの `LOGIN_STAGE_ROW_REQUEST_REJECTIONS`。網羅は `catalog-coverage.ts`）。
 */
export const LOCAL_UI_LOGIN_STAGE_REGISTER_TEXT = deepFreeze({
  /** 認証の設定の画面を下書きつきで開くリンク（T43d の下書き。保存は利用者）。 */
  editDraft: 'ログインの設定の画面で直す',
  preparing: '案を作っています…',
  dialogTitle: 'この送信を登録しますか',
  dialogBody:
    '次の内容をログインの設定に足して、その場で保存します。保存するとサイトの設定の変更の回数が進みます。そのため、チェックした画面や、操作さがし・見るだけの確かめの結果は、やり直しが要ることがあります。',
  tokenTarget: 'ログインの合い札をもらう送信先（ページの中のプログラムで送る形です。今の送信先があれば、これに替えます）',
  /** token の送信先の必須の query（名前だけ）。 */
  tokenQueryNames: (names: string): string => `（アドレスの ? の後ろに必ずある名前: ${names}）`,
  sideRequest: 'ログインに伴う送信',
  addServiceOrigins: 'ログインのときに通ってよい外のサイトのアドレスに足すもの',
  nextRevision: '保存した後のサイトの設定',
  confirm: '登録する',
  cancel: 'やめる',
  saving: '保存しています…',
  /** 保存の知らせ（`revisionText` は改訂の表示）。 */
  saved: (revisionText: string): string => `登録しました（サイトの設定は「${revisionText}」になりました）。`,
  rejected: 'この送信は登録できません。',
  /** 保存の部品が拒んだ理由のコード。 */
  codes: (codes: string): string => `くわしい理由の記号: ${codes}`,
  reasons: {
    // MI-F3（MI-F4 の報告の片付け）: 利用者が知りえない値を手で入れさせる案内は、最後の手段にする（まず手動のログインでもう一度ログインする）。
    REDACTED_PATH:
      'アドレスの後ろのうち、値に見える部分を伏せてあるので、この行からは送信先が決まりません。まず、もう一度手でログインしてください（ログインの送信先は、決まれば自動で登録されます）。それでも決まらないときだけ、ブラウザの開発者ツールの通信の記録で送信先のアドレスの後ろを確かめ、「ログインの設定の画面で直す」から入れてください。',
    EXCLUDED_PATH: '読まないページか、危険な語（ログアウト・削除など）を含むアドレスなので、登録しません。',
    ALREADY_REGISTERED: 'この送信は、もう登録してあります。回数の上限か送り方の違いで止めた行は、「ログインの設定の画面で直す」から直してください。',
    NO_TOKEN_TARGET: 'ログインの合い札をもらう送信先がまだないので、ログインに伴う送信を足せません。先に、合い札をもらう送信の行を登録してください。',
    NO_STORAGE_KEY:
      'ログインできたことを示す、ブラウザの保存場所の鍵が分かりません。まず、もう一度手でログインしてください（ログインの後の画面で鍵を見つけられれば、自動で入ります）。それでも決まらないときだけ、ブラウザの開発者ツールのローカル ストレージで鍵の名前を確かめ、「ログインの設定の画面で直す」から成功の鍵の形を入れてください。',
    // MI-8（設計書 4.9、MI-4 の判断）: 自動ログインのプロファイルの利用者は、先に手動のログインへ戻す必要がある（詳しい設定の編集で方式を戻す）。
    NEW_TARGET_FROM_AUTOMATED_LOGIN:
      `自動ログインの記録や、自動ログインのサイトからは、新しいログインの送信先（ログインの合い札をもらう送信先と、ログインのときに通ってよい外のサイトのアドレス）を足せません。一度手でログインすると、ログインの送信先が自動で登録されます。自動ログインのサイトでは、${ADVANCED_SETTINGS_REF_TEXT}でログインのしかたを「手でログインする」に戻してから、一度手でログインしてください。`,
    // MI-F1（設計書 4.7.1 の 3）: 自動ログインのプロファイルで、ログインの送信先を変える登録（保存の部品の層と同じ文）。
    CREDENTIAL_DESTINATION_LOCKED: `${CREDENTIAL_DESTINATION_LOCKED_TEXT.description}${CREDENTIAL_DESTINATION_LOCKED_TEXT.action}`,
    JOB_NOT_FOUND: 'この作業が見つかりません。',
    ROW_NOT_FOUND: 'この行が見つかりません。画面を読み直してください。',
    PROFILE_NOT_FOUND: '点検するサイトが見つかりません。',
    AUTH_SETUP_NOT_FOUND: 'ログインの設定がまだありません。先にログインの設定の画面で保存してください。',
    PROFILE_CHANGED: '確かめた後にサイトの設定が変わりました。画面を読み直して、もう一度押してください。',
    SAVE_REJECTED: '保存の確かめを通りませんでした。「ログインの設定の画面で直す」から、中身を確かめてください。',
  },
} as const);

/**
 * ログインの段で止めた読み取りでない要求の理由（`src/control/worker-protocol.ts` の `WORKER_LOGIN_STAGE_BLOCK_REASONS`）ごとの表示（T34e）。書き漏れと
 * 余分は、画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。
 */
export const LOGIN_STAGE_BLOCK_REASON_LABELS = deepFreeze({
  TOKEN_REQUEST_OVER_LIMIT: 'ログインの合い札をもらう送信が、回数の上限を超えた',
  TOKEN_REQUEST_NOT_SCRIPT: 'ログインの合い札をもらう送信先への、ページの中のプログラムからでない送信',
  TOKEN_REQUEST_QUERY_MISMATCH: 'ログインの合い札をもらう送信先への、アドレスの ? の後ろに必ずある名前が違う送信',
  SIDE_REQUEST_OVER_LIMIT: 'ログインに伴う送信の回数の上限を超えた',
  SIDE_REQUEST_NOT_SCRIPT: 'ログインに伴う送信の送信先への、ページの中のプログラムからでない送信',
  UNREGISTERED_NON_READ: '登録していない、見るだけでない送信',
  // T36R-fix（T36R の M-2）: 資格情報を含む要求の理由は行にしない（数だけ。`LOCAL_UI_LOGIN_STAGE_TEXT.credentialRequestsBlocked`）。
  NON_READ_METHOD: 'ログインの送信先でない所への、見るだけでない送信',
  // DEF-194: 自動ログインの段の行だけの理由（登録は要らない）。
  AUTOMATED_LOGIN_PASSED: 'サイトが自動で送った通信（止めずに通しました）',
  AUTOMATED_LOGIN_RULE_BLOCKED: '削除か、危ないことばを含む通信（止めました）',
} as const);

/**
 * ログインの後の SPA の監査の画面の文言（T35d。Task 35 の設計書 3.1、3.4）。認証の設定の画面の、スクリプトの送信のときだけ出す「監査で通す読み取りの
 * 手続きの呼び出し」の一覧（LZ-3c: 「サービスの Origin への要求の上限」の欄は捨てた）。
 */
export const LOCAL_UI_SPA_AUDIT_TEXT = deepFreeze({
  setup: {
    auditReads: '点検のときに通す、見るだけの呼び出し',
    /** L11（設計書 `2026-11-09-beaksight-remove-limits-design.md` 4）: 件数と回数の上限を撤廃した後の一覧の補足。 */
    auditReadsUnlimitedHint:
      '点検のステップで、ページの中のプログラムが出す送る通信のうち、ここに登録した送信先へのものを通します（何件でも登録でき、何回でも通します）。',
    auditReadsJudgement:
      '登録するのは、データを見るだけの呼び出しです。見るだけかどうかは、あなたが判断して登録します。まず空のまま試し、点検でできたファイルの安全の記録で止めた通信を見て、要るものだけを登録してください。',
    readOrigin: '呼び出し先のサイトのアドレス',
    readPath: '呼び出し先のアドレスの後ろ',
    addRead: '呼び出しを足す',
    removeRead: 'この呼び出しを消す',
    noReads: '点検のときに通す、見るだけの呼び出しはありません。',
    // LZ-3c: 上限の欄（見出し・補足・既定の値の文）は捨てた。前に保存した設定の上限の値の誤りを示す欄の名前だけを残す。
    perMinute: '1 分あたりの上限',
    perRun: '点検の 1 回あたりの上限',
  },
} as const);

/**
 * 入口の確かめの画面の文言（T43c。Task 43 の設計書 4.3）。プロファイルの詳細と認証の設定の画面の「入口を確かめる」、ジョブの詳細の読んだ事実と案、
 * 認証の設定の画面の案の案内。終わり方と置き方のラベルは表示のカタログ（`ENTRY_CHECK_END_REASON_CATALOG`・`ENTRY_CHECK_FORM_PLACEMENT_CATALOG`）。
 */
export const LOCAL_UI_ENTRY_CHECK_TEXT = deepFreeze({
  panel: {
    heading: 'サイトの下調べ',
    body: 'ログインしないで開始のアドレスを 1 回だけ読み、ログインの画面の欄と送り方を調べて、ログインの設定の案を作ります。欄の値は読まず、送信や書き込みはしません。読み込みは 1 回だけで、ほかの作業と同時には動きません。',
    // PL-4: ボタンの名前は、サイトの画面と同じ `LOCAL_UI_NEXT_STEP_TEXT.actions.RECHECK_ENTRY`（`EntryCheckPanel` が読む。前は「入口を確かめる」）。
    starting: '始めています…',
    cannotStart: '今はサイトを下調べできません。',
    rejectedHeading: 'サイトの下調べを始められませんでした',
    latestHeading: '最後に成功したサイトの下調べ',
    latestJob: '作業の様子を見る',
    latestFinishedAt: '終わった日時',
    noLatest: 'まだ成功したサイトの下調べはありません。',
    proposalAvailable: 'この結果から、ログインの設定の案を作れました。ログインの設定がまだなかったときは、BeakSight がこの案で保存します（すでにある設定は更新しません）。',
    noProposal: 'この結果からは、ログインの設定の案を作れませんでした（ログインの画面に見えない、点検してよいサイトの外へ移った、など）。',
  },
  job: {
    heading: 'サイトの下調べの結果',
    unavailable: 'サイトの下調べの結果のファイル（entry-check.json）を読めないため、結果を示せません。',
    endReason: '終わり方',
    landing: '移った先',
    landingInside: '点検してよいサイトの中',
    landingOutside: '点検してよいサイトの外（サイトのアドレスだけを記録）',
    loginPage: 'ログインの画面に見えるか',
    loginPageYes: '見える（見えるパスワードの欄がある）',
    loginPageNo: '見えない（見えるパスワードの欄がない）',
    fieldsHeading: '欄の候補',
    fieldColumn: '欄',
    candidatesColumn: '見える候補の数',
    selectorColumn: '1 つだけを指す部品の目印',
    noSelector: '（案なし）',
    fields: { username: 'ユーザー名の欄', password: 'パスワードの欄', submit: '送信の部品' },
    formHeading: 'フォーム',
    placement: '3 つの部品の置き方',
    placementUnknown: '（3 つのどれかの候補がちょうど 1 つでないため、分かりません）',
    method: '通信の種類',
    action: '送り先',
    none: 'なし',
    proposalHeading: 'ログインの設定の案',
    noProposal: '案は作っていません。',
    loginStartUrl: 'ログインを始めるページのアドレス',
    sessionLostPathPrefix: 'ログインが切れたと見なすアドレスの後ろ（これで始まる）',
    loginTransport: '送り方',
    loginPostEndpoint: 'フォームの送信先',
    selectorsHeading: '自動ログインの部品の目印',
    blockedRequests: 'BeakSight の送信の見張りが止めた、ページが出した通信',
    downloadEntryCheckJson: 'サイトの下調べの結果（entry-check.json）を保存する',
  },
  authSetup: {
    /** 新しい認証の設定に、入口の確かめの案を埋めたことの案内（`finishedAt` は表示の日時）。 */
    proposalNotice: (finishedAt: string): string =>
      `サイトの下調べ（${finishedAt}）の案を欄に埋めました。まだ保存していません。値を確かめ、変えたい欄だけを書き直してから保存してください。`,
    /** 自動ログインのプロファイル（全部の欄が要る）の、送り方の案がスクリプトで送るときの文。 */
    // MI-8（設計書 4.9）: 自動ログインのプロファイルからは送信先を足せない（MI-G）ので、手動のログインに戻して観察する道を示す。
    scriptTargetNeeded:
      `送り方の案は、ページの中のプログラムで送る形です。ログインの合い札をもらう送信先はサイトの下調べでは分からず、自動ログインのサイトからは足せません。${ADVANCED_SETTINGS_REF_TEXT}でログインのしかたを「手でログインする」に戻してから、一度手でログインすると、自動で登録されます。`,
    /**
     * T44h の判断 (2)（測りの記録の N3）: 手動のログインのプロファイルの、送り方の案がスクリプトで送るときの文（送信先は、手動のログインの後の自動の登録が埋める）。
     */
    scriptTargetAutoRegistered: `送り方の案は、ページの中のプログラムで送る形です。ログインの合い札をもらう送信先はサイトの下調べでは分からないので、空のまま保存してください。一度手でログインすると、自動で登録されます（下の「${LOCAL_UI_SCRIPT_LOGIN_TEXT.setup.scriptHeading}」の欄の案内）。`,
  },
} as const);

/**
 * MI-3（設計書 `doc/design/2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）: 入口の確かめの後の認証の設定の状態（`src/control/auth/auth-setup-proposal.ts` の
 * `ENTRY_CHECK_AUTH_SETUP_STATES`）のうち、認証の設定がないとき（自動で保存できなかったとき）の理由 1 行と、「詳しい設定で認証の設定を作る」のリンク。ジョブの画面の「入口の確かめの結果」と、プロファイルの
 * 詳細の「次にすること」が出す（設計者の判断: 認証の設定があるとき（`PRESENT`）は文を出さず、次の段（監査の開始）だけを案内する。`NOT_USED` も出さない）。書き漏れと余分は `apps/local-ui/src/display/catalog-coverage.ts`。認証の設定の画面の「どこから来た値か」の要約も、ここに置く。
 */
export const LOCAL_UI_AUTH_SETUP_PROPOSAL_TEXT = deepFreeze({
  states: {
    NOT_CHECKED: `まだサイトを下調べしていないため、ログインの設定を案で作っていません。サイトの画面の「サイトの下調べをやり直す」を押すか、${ADVANCED_SETTINGS_REF_TEXT}で作ってください。`,
    NOT_READ: `サイトの下調べで開始のアドレスを読めなかったため、ログインの設定を案で作りませんでした。もう一度サイトを下調べするか、${ADVANCED_SETTINGS_REF_TEXT}で作ってください。`,
    NOT_LOGIN_PAGE:
      `サイトの下調べで、開始のアドレスのページはログインの画面に見えませんでした（見えるパスワードの欄がありません）。そのため、ログインの設定を案で作りませんでした。${ADVANCED_SETTINGS_REF_TEXT}で作ってください。`,
    PROPOSAL_INVALID:
      `サイトの下調べの案は、ログインの設定の確かめを通らないため、保存しませんでした（たとえば、ログインが済んだと見なすアドレスの後ろを、開始のアドレスから決められないとき）。${ADVANCED_SETTINGS_REF_TEXT}で作ってください。`,
    NOT_SAVED: `保存できませんでした。もう一度サイトを下調べするか、${ADVANCED_SETTINGS_REF_TEXT}で作ってください。`,
  },
  createInAdvanced: AUTH_SETUP_CREATE_IN_ADVANCED_LABEL,
} as const);
