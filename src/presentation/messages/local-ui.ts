/**
 * 管理画面の、画面をまたぐ文（画面の枠・共通の文・使えないサイトの片付け・表示の設定・サイトの名前）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { MAX_PROFILE_DISPLAY_NAME_LENGTH } from '../../core/limits.js';

/** ローカルの管理画面の文言（設計書 4.7）。 */
export const LOCAL_UI_TEXT = deepFreeze({
  appName: 'BeakSight',
  appTagline: '点検の管理（このパソコンだけ）',
  skipToContent: '本文へ移動',
  navigationLabel: '画面の一覧',
  listeningBadge: 'このパソコンからだけ開けます',
  backToList: '一覧に戻る',
  reload: '読み込み直す',
  // D-03: 画面の操作の Server Function の呼び出しが例外で終わった（画面のサーバが止まった後・入力の確かめの誤り・CSRF の誤り）ときの 1 行。止める操作
  // （`stopRequestFailed`）・知らせ（`LOCAL_UI_MANUAL_LOGIN_TEXT.requestFailed`）の文と同じ組み立てで、目的語を「操作」にした。
  requestFailed:
    '画面のサーバとのやりとりで誤りが起きたため、操作を届けられませんでした（通信の誤りか、送った内容の確かめの誤り）。画面のサーバが動いているかを、起動したときの画面（コンソール）で確かめてから、もう一度行ってください。',
  // MI-1（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.2）: たたんだ区画の部品（`components/AdvancedSettings.tsx`）の見出し。PL-3（設計書
  // `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1）: 直すための欄と、調べるための情報の両方を入れるので「詳しい内容」（前は「詳しい設定」）。
  advancedSettings: {
    summary: '詳しい内容',
  },
  pages: {
    profiles: '点検するサイト',
    newProfile: 'サイトを足す',
    editProfile: 'サイトの設定',
    environment: '環境の状態',
  },
  notFound: {
    title: 'ページが見つかりません',
    body: 'このアドレスの画面はありません。左のメニューから画面を選んでください。',
  },
  error: {
    title: '画面を表示できませんでした',
    body: '読み込み直しても直らない場合は、画面のサーバを起動したウィンドウの表示を確かめてください。',
  },
  profileList: {
    caption: '登録したサイト',
    // PL-1（設計書 `2026-10-26-beaksight-plain-ui-design.md` 13 章の 12）: 一覧の要点の 1 行（何をする道具か）。主のボタン「サイトを足す」は、この直下。
    intro: 'BeakSight は、テスト用のサイトや公開の画面を見て回り、困りごとがないかを点検します。',
    empty: 'まだサイトがありません。「サイトを足す」を押して、点検したいページのアドレスを入れます。',
    newProfile: 'サイトを足す',
    columns: {
      profileId: '名前',
      // PL-1: 行の、次にすること（サイトの画面と同じ判定の段の文）と「続ける」。
      next: '次にすること',
      environment: 'サイトの種類',
      mode: '点検のしかた',
      auth: 'ログインのしかた',
      status: '状態',
      revision: '何回目の変更か',
      updatedAt: '最後の更新',
      lastRun: '前回の点検',
    },
  },
  profileForm: {
    // T43b（Task 43 の設計書 4.2）: 開始の URL から対象の設定のファイルを作るか、すでにある設定のファイルを使うか。PL-1（設計書
    // `2026-10-26-beaksight-plain-ui-design.md` 6 章の 1）: 作成の画面はいつも開始のアドレスから決め、同じサイトの設定のファイルが決まらないときだけ、
    // 保存の拒否の知らせの中で選ぶ（`targetChoice`）。
    targetChoice: 'どれを使いますか',
    targetSourceNew: '開始のアドレスから新しく作る',
    startUrl: '開始のアドレス',
    startUrlHint: '点検を始めるページのアドレスを貼り付けます（例: https://example.test/admin）。',
    // MI-1: 使い方の 2 択（環境・監査モード・認証の方式は、ここから決まる。詳しい設定で直せる）。
    usage: '使い方',
    // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D11）: ログインが要るかで選ぶ語にした。
    // NL-3（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.3 の 1）: ログインの有無は聞かない。自分たちで用意したテスト用のサイトか、公開して
    // いるサイトかで選ぶ（ログインのないテスト用のサイトも前者。ログインが要るかは、下調べで BeakSight が決める）。
    usageTestAuth: 'テスト用のサイト（自分たちで用意したサイト）',
    usagePublic: '公開しているサイト（見るだけ）',
    // PL-1: 隔離の扱いの 2 択（作成）は外した（保存した日の未確認の参照をサーバが作り、確かめた記録の参照は「書き込みも試す」の確認で選ぶ。PL-5。OP-2 で、その確認も外した）。作成の
    // 「詳しい設定」の欄（と、その空のままのときの決め方の説明）も消した。
    // MI-2（設計書 4.2 の「保存して入口を確かめる」）: テスト環境のときの保存のボタンと、その下の説明。
    // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D11、4.1.3 の 3）: ボタンは 1 つ。保存 → サイトの下調べ → 点検へ、自動で進む。
    // OP-1（設計書 4.1 の D5、4.1.3 の 2）: サイトの設定の「毎回手でログインする」の切り替え（詳しい内容の中）。
    manualLoginEveryTime: '毎回手でログインする',
    manualLoginEveryTimeHint: '入れると、点検のたびに開いたブラウザで手でログインします。外すと、BeakSight が自動でログインします（保存した ID とパスワードは消しません）。',
    saveAndCheckEntry: '点検を始める',
    // NL-3: ログインのないテスト用のサイトもこの説明になるので、ログインの文は「ログインの画面があるサイト」に限って言う。
    saveAndCheckEntryNote:
      '押すと、サイトを下調べしてから点検を始めます。ログインの画面があるサイトでは、開いたブラウザで、いつもどおりログインしてください。次からは BeakSight がログインします。',
    // OP-1 修正の 2 回目（4.1.3 の 3。設計者の判断「公開のサイトも点検を始める 1 つ」）: ログインしなくても見られるサイトのときの説明（ログインの文はない）。
    saveAndCheckEntryNotePublic: '押すと、サイトを下調べしてから点検を始めます。',
    // MI-1: 開始の URL の Origin を許可 Origin に含む設定のファイルが 2 つ以上あった（何も保存していない）。
    targetConfigAmbiguous: {
      description: '同じサイトの設定のファイルが複数あります。どれを使うかを決められないので、保存していません。',
      action: '上で使うファイルを選んでから、もう一度保存してください。',
    },
    // MI-C2 項目 16 の `newServiceOriginsFromAutomatedLogin` は、MI-F1 で `PROFILE_SAVE_GUARD_REJECTION_DESCRIPTIONS` に置き換えた。
    // MI-C: 開始の URL の Origin を許可 Origin に含む設定のファイルはあるが、どれも別の開始の URL だった（新しいファイルを作らず、何も保存していない）。
    targetConfigStartUrlMismatch: {
      description: '同じサイトの設定のファイルが、別の開始のアドレスであります。どれを使うか、新しく作るかを決められないので、保存していません。',
      action: '上で、使うファイルか「開始のアドレスから新しく作る」を選んでから、もう一度保存してください。',
    },
    // MI-2: 保存はできたが、続けて入口の確かめを始められなかったとき（プロファイルの詳細に出す）。
    entryCheckNotStarted: {
      heading: 'サイトは保存しましたが、サイトの下調べを始められませんでした',
      action: '「サイトの下調べをやり直す」を押して、もう一度始めてください。',
      requestFailed: '画面のサーバとのやりとりで誤りが起きたため、サイトの下調べを始めたかを確かめられませんでした。始まっていることがあります。',
      // MI-F3（MI-R の Minor 14b）: 応答を取れなかったときの、このプロファイルの入口の確かめのジョブ（動いているもの・終わったもの）。押し直す前に見る。
      jobsFound:
        'このサイトの下調べの作業が、次のとおりあります。作業の画面で、様子と結果を確かめてください。もう一度始めると、開始のアドレスのページをもう 1 回読みます。',
      noJobs: 'このサイトの下調べの作業は、まだありません。',
    },
    profileId: '名前',
    /** DN-1: 編集の欄の見分けの印のラベル（画面に出す名前は別の欄で変える）。 */
    profileIdFixed: '最初に付けた名前（変えられません）',
    profileIdHint: '使える文字は、小文字の英字と数字とハイフン（-）です（例: example-public）。保存した後は変えられません。',
    targetConfigPath: '設定のファイル',
    targetConfigPathHint: 'config/targets/ か local/targets/ の中の JSON です。',
    targetConfigPathPlaceholder: '選んでください',
    noTargetConfigs: '設定のファイルが見つかりません。config/targets/ か local/targets/ に JSON を置いてください。',
    environment: 'サイトの種類',
    mode: '点検のしかた',
    auth: 'ログインのしかた',
    approvedTestOrigins: 'テスト用のサイトのアドレス（1 行に 1 つ）',
    approvedTestOriginsHint: 'テスト用のサイトを点検するときだけ書きます（例: https://test.example.invalid）。',
    environmentEvidenceRef: 'テスト用のサイトであることを確かめた記録（名前や置き場所）',
    environmentEvidenceRefHint: 'テスト用のサイトを点検するときだけ書きます。秘密（パスワードなど）は書かないでください。',
    required: 'この項目を入力してください。',
    save: '保存する',
    saving: '保存しています…',
    created: 'サイトを登録しました。',
    updated: 'サイトの設定を更新しました。',
    rejectedHeading: '保存できませんでした',
    revisionText: (revision: number): string => `${revision} 回目の変更`,
    configCheckHeading: '設定のファイルの確かめ',
    configOk: '設定のファイルに誤りはありません。',
    configChecking: '確かめています…',
    retiredNotice: 'このサイトの登録は取り消してあります。変更はできません。',
  },
  retireDialog: {
    open: 'このサイトの登録を取り消す',
    title: 'サイトの登録を取り消しますか',
    body: '取り消すと、元に戻せません。同じ名前は使い直せません。続けて点検する場合は、別の名前でサイトを足してください。保存した ID とパスワードがあれば、それも消します。',
    confirm: '取り消す',
    cancel: 'やめる',
    done: 'サイトの登録を取り消しました。',
    // T26g-2（T26R の I1）: 取り消しの後に、保存した資格情報を消せなかったとき（取り消しは成功のまま）。
    credentialNotRemoved: '保存した ID とパスワードを消せませんでした。ID とパスワードの画面から消してください。',
  },
  environmentStatus: {
    nodeVersion: 'Node.js の版',
    sqliteVersion: 'SQLite の版',
    databaseLocation: '管理データの場所',
    schemaVersion: '管理データの版',
    schemaVersionText: (current: number, latest: number): string => `版 ${current}（この BeakSight の最新: 版 ${latest}）`,
    profileCounts: '登録したサイトの件数',
    quickCheck: '管理データに壊れがないかの確かめ',
    quickCheckOk: '問題はありません',
    quickCheckProblem: '問題があります。npm run setup:local の表示を確かめてください。',
    listening: 'この画面を開ける所',
    listeningValue: 'このパソコンの中からだけ（127.0.0.1）',
  },
} as const);

/**
 * MI-F3 項目 6（ユーザーの指示 2026-10-26「フォームやボタンは増やさない。基本的に自動化を厳守する」）: 画面のサーバの起動のときに、使えないプロファイルを自動で
 * 取り消したときの、画面のサーバのログ（標準出力）の行（取り消したプロファイルごとに 1 行。画面には出さない）。理由の鍵は `src/control/unusable-profile.ts` の
 * `UNUSABLE_PROFILE_REASONS`（網羅は `catalog-coverage.ts`）。
 */
export const LOCAL_UI_UNUSABLE_PROFILE_TEXT = deepFreeze({
  /** `credentialNotRemoved`: 取り消しの後に、保存した資格情報を消せなかった（取り消しは成功のまま。文は取り消しの画面と同じ）。 */
  retired: (profileId: string, reasonText: string, credentialNotRemoved: boolean): string =>
    `使えないサイトの登録を取り消しました: ${profileId}（理由: ${reasonText}）。${credentialNotRemoved ? LOCAL_UI_TEXT.retireDialog.credentialNotRemoved : ''}`,
  reasons: {
    AUTOMATED_LOGIN_WITHOUT_AUTH_SETUP:
      'ログインのしかたが自動ログインなのに、ログインの設定がないため、ログインの要る作業をどれも始められません。今は、手でログインするサイトの 1 回目の点検で手でログインすると、自動ログインになります',
  },
} as const);

/**
 * FM-1（手動の操作を減らす設計書 2.2 の画面）: プロファイルの表示の設定（ジョブのブラウザを表示する。既定は表示）と、ジョブの画面の「見るだけ。操作しない」
 * の注意。理由は閉じた一覧（`PROFILE_DISPLAY_SETTINGS_REJECTION_REASONS`。網羅は `catalog-coverage.ts`）。
 */
export const LOCAL_UI_DISPLAY_SETTINGS_TEXT = deepFreeze({
  heading: '表示の設定',
  showJobBrowser: '作業中のブラウザを画面に出す',
  /** FM-3: 欄の説明（切り替えるとすぐ保存する。専用の保存のボタンはない）。 */
  autoSaveNote:
    'この欄の設定は、切り替えるとすぐ保存します。サイトの設定の保存とは別です（「保存する」のボタンを押す必要はなく、押してもこの欄は変わりません）。',
  hint:
    '点検・操作さがし・見るだけの確かめ・書き込みの作業中のブラウザを画面に出して、様子を見られます（ログインのステップのブラウザは、いつも出します）。切り替えると、すぐ保存します。切り替えても、サイトの設定の変更の回数と書き込みの OK は変わりません。次に始める作業から使います。',
  saving: '保存しています…',
  saved: '表示の設定を保存しました。',
  /** FM-3: 保存できなかったとき（チェックは元の値に戻す）。 */
  rejected: '表示の設定を保存できませんでした。チェックを、切り替える前の値に戻しました。',
  /** FM-3: Server Function が例外を投げたとき（入力の検証の誤り、通信の誤り）の理由。 */
  requestFailed: '画面のサーバとのやりとりで誤りが起きました（送った内容の確かめの誤りか、通信の誤り）。画面のサーバが動いているかを確かめてから、もう一度切り替えてください。',
  reasons: {
    PROFILE_NOT_FOUND: 'このサイトが見つかりません。',
    SETTINGS_INVALID: '表示の設定の値が正しくありません。',
  },
  watchOnly:
    '作業中のブラウザを画面に出しています。ログインを頼まれたときのほかは、ブラウザを操作しないでください（操作すると、結果が乱れます。ブラウザを閉じると、作業は失敗として終わります）。',
  /** AS-b（監査の段の送信の扱いの設計書 2.1）: 監査の段の送信の扱いの切り替え（OP-I の I1 から、サイトの既定は通す側）。 */
  // OP-U: 点検のほか、登録・更新の作業の値を入れる前にも当たるので、作業の名前を並べず「ページを見ている間」と言う。
  // SD-3: サイトの通信は止めない。BeakSight は消す・取り消すなどの操作をしない。
  auditSendPassExceptDelete: 'サイトの通信を止めない（ページを見ている間）',
  auditSendHint:
    '既定は通す側です。通すと、ページが出す書き込みの送信がサイトに届きます。BeakSight は、消す・取り消すなどのボタンを押しません。外すと見るだけになります（ページが出す書き込みの送信を止めます）。通す側にするときは、確認のダイアログで「通す」を選んだときに保存します。外すときは、切り替えるとすぐ保存します。切り替えても、サイトの設定の変更の回数と書き込みの OK は変わりません。次に始める作業から使います。',
  auditSendDialogTitle: 'ページが出す書き込みの送信を通しますか',
  auditSendDialogBody: 'ページが出す書き込みの送信がサイトに届きます。BeakSight は、消す・取り消すなどのボタンを押しません。',
  auditSendConfirm: '通す',
  auditSendCancel: 'やめる',
  // OP-I（I1）: 「削除のほかを通す」はサイトの既定になったので、要点の「守りを緩めています」の印（`auditSendRelaxed`）はなくした。
} as const);

/**
 * DN-1（設計書 `2026-11-16-beaksight-profile-display-name-design.md` 2 章）: サイトの画面の詳しい内容の、画面に出す名前の欄（`SiteNamePanel`）。
 * 技術の語（ID・プロファイル）は出さない。
 */
export const LOCAL_UI_DISPLAY_NAME_TEXT = deepFreeze({
  heading: '画面に出す名前',
  label: '画面に出す名前',
  hint: `サイトの一覧・この画面の題・作業の履歴に出す名前です。${String(MAX_PROFILE_DISPLAY_NAME_LENGTH)} 文字まで、1 行で入れます。変えても、これまでの点検の結果と設定はそのままです。`,
  // サイトの設定の「保存する」と同じ語を含めない（同じ画面にあるので、押すボタンを取り違えないように）。
  save: '名前を変える',
  saving: '保存しています…',
  saved: '画面に出す名前を保存しました。',
  rejected: '画面に出す名前を保存できませんでした。',
  requestFailed: '画面のサーバとのやりとりで誤りが起きました。画面のサーバが動いているかを確かめてから、もう一度保存してください。',
  reasons: {
    PROFILE_NOT_FOUND: 'このサイトが見つかりません。',
    DISPLAY_NAME_EMPTY: '名前が空です。1 文字以上入れてください。',
    DISPLAY_NAME_TOO_LONG: `名前が長すぎます。${String(MAX_PROFILE_DISPLAY_NAME_LENGTH)} 文字までにしてください。`,
    DISPLAY_NAME_CONTROL_CHARACTER: '名前に改行などの使えない文字があります。1 行の名前にしてください。',
  },
} as const);

/**
 * PL-V（設計書 `2026-10-26-beaksight-plain-ui-design.md` 13 章）: ローカルの管理画面の枠の、共通の文言（今どこにいるかの 1 行の区切り、知らせの種類の語、
 * 左のメニューの環境の知らせ）。言葉は同じ設計書の 5 章にそろえる。1 行の項目の名前は、各画面の題と同じ鍵を使う（ここに書き写さない）。
 */
export const LOCAL_UI_FRAME_TEXT = deepFreeze({
  /** 今どこにいるかの 1 行の区切り（`components/PageFrame.tsx` の中の 1 か所だけが使う。読み上げでは読まない）。 */
  trailSeparator: '＞',
  /** 知らせに見出しがないときに出す、種類の語（鍵は `apps/local-ui/src/display/notice-kind.ts` の `NoticeKind`。網羅は `catalog-coverage.ts`）。 */
  noticeKinds: {
    caution: '注意',
    critical: '大事',
    positive: '済み',
  },
  /** 左のメニューの、環境に問題があるときだけ出す項目（行き先は環境の状態の画面）。 */
  environmentProblem: '環境に問題があります',
} as const);
