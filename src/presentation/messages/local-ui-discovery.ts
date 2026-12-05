/**
 * 管理画面の、下調べ（操作さがし）と読み取りの確かめの文。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { listText } from './common.js';
import type { ControlReasonText } from './control.js';

/**
 * READ の確かめの定義の保存を拒む理由（`src/control/read-check-policy.ts` の `READ_CHECK_DEFINITION_REJECTION_REASONS`。Task 27 の設計書 4.5。T27c）
 * ごとの説明と手順。書き漏れと余分は、画面の側で型で確かめる（T27f で文言を見直し、取り消したプロファイルの理由を足した）。画面の「削除」は、
 * 定義を一覧から外す操作（管理データの行は消さずに、取り消した時刻を書く）。
 */
export const READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS = deepFreeze({
  READ_CHECK_INPUT_INVALID: {
    description: '見るだけの確かめの中身の形が正しくありません。あるはずのものがない、確かめる中身の種類が違う、数や文の長さや件数が上限を超えている、などです。保存していません。',
    action: 'あるはずのものの欄と送る値を見直してから、もう一度保存してください。',
  },
  READ_PARAMETER_SECRET_LIKE: {
    description: '秘密に見える名前（token、session、code、state、key など）の欄には、値を送りません。保存していません。',
    action: 'その欄の値を空にしてから、もう一度保存してください。この欄に値が要る画面は、見るだけの確かめに使えません。',
  },
  READ_PARAMETER_NOT_ALLOWED: {
    description: '値を送れるのは、対象の操作の候補の欄のうち、見えていて、使えて、変えられる欄だけです。パスワードとファイルの欄は、名前にかかわらず送りません。保存していません。',
    action: '前回の操作さがしの結果で、欄が見えなくなったり、変えられなくなったりしていないかを確かめてください。送れる欄だけに値を入れてから、もう一度保存してください。',
  },
  READ_CANDIDATE_UNKNOWN: {
    description: '対象の操作の候補が、前回の操作さがしの結果にありません。保存していません。',
    action: '操作さがしをもう一度行い、今の候補から選び直してください。',
  },
  READ_CANDIDATE_NOT_READ: {
    description: '対象の操作の候補は、前回の操作さがしの結果で、見るだけの操作に分けられていません。見るだけの確かめには使えません。保存していません。',
    action: '見るだけの操作に分けられた候補を選んでください。',
  },
  READ_CHECK_PROFILE_NOT_FOUND: {
    description: '対象のサイトが見つかりません。保存していません。',
    action: 'サイトの一覧を読み込み直して、対象を確かめてください。',
  },
  READ_CHECK_NOT_FOUND: {
    description: '対象の見るだけの確かめが見つかりません。',
    action: '見るだけの確かめの一覧を読み込み直して、対象を確かめてください。',
  },
  READ_CHECK_REVISION_CONFLICT: {
    description: 'この画面を開いた後に、この見るだけの確かめが変わりました。保存していません。',
    action: '画面を読み込み直して、今の内容を確かめてから、もう一度保存してください。',
  },
  READ_CHECK_CANCELED: {
    description: 'この見るだけの確かめは削除されています。変えられません。',
    action: '必要なら、新しく作ってください。',
  },
  // T27f（T27c の申し送り 6）: 取り消したプロファイルでは、定義を作らない・変えない（削除はできる）。
  READ_CHECK_PROFILE_RETIRED: {
    description: '取り消したサイトでは、見るだけの確かめを作ったり変えたりできません。保存していません。',
    action: '使い続ける場合は、新しい名前でサイトを足し直してください。',
  },
  // T27R-fix-1（DEF-088）: 送る値の名前か値が、発見の分類の危険な語（日本語を含む）に当たる。
  READ_PARAMETER_DANGEROUS_WORD: {
    description: '送る値の名前か値に、危険な語（削除、取り消し、一括、無効、解約、ログアウト、delete、cancel など）があります。この値は送りません。保存していません。',
    action: 'その欄の値を、危険な語を含まない値に変えるか、空にしてから、もう一度保存してください。',
  },
  // T28b fix round 1: READ の確かめを許さないモードのプロファイル（公開の監査）では、定義を作らない・変えない（削除はできる）。
  READ_CHECK_PROFILE_NOT_ELIGIBLE: {
    description: 'このサイトの点検のしかたでは、見るだけの確かめを使えません。見るだけの確かめは、点検のしかたが「ログインして見るだけの点検」か「書き込みも試す点検」のサイトだけで使えます。保存していません。',
    action: '見るだけの確かめを使う場合は、テスト用のサイトのうち、点検のしかたが「ログインして見るだけの点検」か「書き込みも試す点検」のもので作ってください。',
  },
  // T37d（Task 37 の設計書 3.5）: 画面の path の定義の理由。
  READ_PAGE_PATH_INVALID: {
    description: '画面のアドレスの後ろの形が正しくありません。/ で始まり、? と # を含まない形だけを使えます。日本語や空白は %XX の形にしてください。保存していません。',
    action: '前回の操作さがしで読んだ画面から選ぶか、ブラウザのアドレス欄に出る形でアドレスの後ろを入れてから、もう一度保存してください。',
  },
  READ_PAGE_START_URL_UNKNOWN: {
    description: 'サイトの開始のアドレスを読めないため、アドレスの後ろから、読むページのアドレスを決められません。保存していません。',
    action: '設定のファイルを読めるかを確かめてから、もう一度保存してください。',
  },
  READ_PAGE_ORIGIN_NOT_ALLOWED: {
    description: '開始のアドレスのサイトが、点検してよいサイトのアドレスに入っていません。画面を読む見るだけの確かめは、開始のアドレスと同じサイトの画面だけを読みます。保存していません。',
    action: 'サイトの設定の、点検してよいサイトのアドレスと、設定のファイルの開始のアドレスを見直してください。',
  },
  READ_PAGE_PATH_EXCLUDED: {
    description: 'その画面は、読まないページ、読む範囲の外、またはログインの画面です。読みません。保存していません。',
    action: 'ログインの設定の、読まないページと読む範囲を確かめてください。読んでよい画面のアドレスの後ろを選んでください。',
  },
  READ_PAGE_PATH_DANGEROUS_WORD: {
    description: '画面のアドレスの後ろに、危険な語（logout、delete、remove、cancel など）があります。読みません。保存していません。',
    action: '危険な語を含まない画面のアドレスの後ろを選んでください。',
  },
} as const satisfies Record<string, ControlReasonText>);

// ---------------------------------------------------------------------------------------------------------------
// 操作の候補の発見と READ の確かめ（ローカルの管理画面。Task 27 の設計書 4.3、4.5、4.7。T27f）
// 値の一覧と意味は `src/discovery/`（画面へは `src/control/discovery-view.ts` から公開し直す）が持ち、ここは文言だけを持つ。書き漏れと余分は、
// 画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。文言には、入力の値・トークン・選択肢の label を入れない。
// ---------------------------------------------------------------------------------------------------------------

/** 候補の分類の理由のコード（`CANDIDATE_REASON_CODES`）ごとの説明。 */
export const CANDIDATE_REASON_DESCRIPTIONS = deepFreeze({
  ACTION_OUTSIDE_ALLOWED_ORIGINS: '送信先が、点検してよいサイトのアドレスの外か、送信先のサイトのアドレスを読めません。',
  DESTRUCTIVE: '送り方が削除か、ボタンの文言・送信先・アドレスの ? の後ろの名前に、削除や取り消しなどの危険な語があります。',
  READ_GET_FORM: '見るだけの通信で送るフォームで、ページの中のプログラムが結び付いていません。',
  GET_WITH_PASSWORD_FIELD: '見るだけの通信のフォームに、パスワードの欄があります。パスワードをページのアドレスに入れて送る形なので、扱いません。',
  GET_WITH_MULTIPART: '見るだけの通信のフォームの送り方が、ファイルを送る形です。',
  POST_SEARCH: '送る通信で行う検索や絞り込みです。送る通信で読む画面は、扱いません。',
  GRAPHQL_ENDPOINT: '送信先が、GraphQL（データをまとめて扱う窓口）への送る通信です。',
  JS_BOUND: 'フォームか送信のボタンに、ページの中のプログラムの処理が結び付いています。',
  JS_DELEGATED: '画面の全体か、外側の部品に、押す・送る操作を受けるページの中のプログラムがあります。',
  NO_KNOWN_ACTION: 'フォームの外のボタン（またはリセットのボタン）で、押したときの処理が分かりません。',
  DIALOG_METHOD: 'ダイアログを閉じるだけのフォームで、サイトへ送りません。',
  METHOD_OVERRIDE_UNRECOGNIZED: '送り方を上書きする欄（_method）の値が、更新か削除の送り方のどれでもないため、実際の送り方が決まりません。',
  UPDATE_METHOD: '実際の送り方が、更新の送り方です。',
  UPDATE_WORD: '書き込みの送り方で、ボタンの文言か送信先に、更新・保存・編集などの語があります。',
  CREATE_WORD: '書き込みの送り方で、ボタンの文言か送信先に、登録・追加・作成などの語があります。',
  UNCLASSIFIED: '分け方の決まりのどれにも当たりませんでした。',
  DUPLICATE_IDENTITY_CONFLICT: '同じ画面に、見分けのつかない操作の候補が 2 つ以上あり、欄の決まりなどが違うため、1 つにまとめました。',
} as const satisfies Record<string, string>);

/** 発見のジョブで読まなかった画面の理由（`DISCOVERY_UNREAD_REASONS`）の表示の名前。 */
export const DISCOVERY_UNREAD_REASON_LABELS = deepFreeze({
  EXCLUDED: '読まないページ・読む範囲の外・危険な語（設定どおり）',
  MAX_DEPTH_REACHED: '深さの上限',
  NAVIGATION_FAILED: '読み込みの失敗',
  // DEF-136: 4xx・5xx の画面（候補もリンクも拾わない）。
  HTTP_ERROR_STATUS: 'サイトがエラーを返した画面',
  MAX_PAGES_REACHED: 'ページの上限',
  MAX_RUNTIME_REACHED: '時間の上限',
  STOPPED: '止める要求',
  AUTH_SESSION_LOST: 'ログインが切れた',
  // T37a（Task 37 の設計書 3.1）。
  SERVICE_REQUEST_LIMIT_REACHED: '通ってよい外のサイトへの要求の上限',
  // DEF-136。
  SITE_UNAVAILABLE: 'サイトが応答しない',
  SAFETY_VIOLATION: '安全の決まりの違反',
  PREFLIGHT_FAILED: '始める前の確認の失敗',
  // DEF-208-4（F）: 同じ作りの画面は 1 つだけ読む。
  SAME_TEMPLATE_PAGE_READ: '同じ作りの画面をもう読んだ',
  // COV-2c fix round 5: 続きから始めた後、前の画面を作り直せなかった。
  REBUILD_FAILED: '続きから始めたとき、前の画面を作り直せなかった',
  // SKIP-1: 点検で、押すところがないと分かった画面は読まない。
  NO_PRESSABLE_ELEMENTS: '押すところのない画面（点検で確かめ済み）',
} as const satisfies Record<string, string>);

/** 発見で画面を読み切れなかった理由（`INCOMPLETE_REASONS`。候補の契約の値）の説明。 */
export const DISCOVERY_INCOMPLETE_REASON_DESCRIPTIONS = deepFreeze({
  INCOMPLETE_SETTLE_TIMEOUT: '待つ時間の上限までに、画面の表示が落ち着きませんでした（後から表示される候補があるかもしれません）。',
  INCOMPLETE_FRAME_OR_CLOSED_SHADOW: '画面の中の枠か、外から読めない部品の中は読みません。その中の操作の候補は示しません。',
  INCOMPLETE_FREEZE_UNAVAILABLE: '画面を止めてから読む条件がそろわなかったため、読んでいません。',
  INCOMPLETE_READ_FAILED: '画面を読む途中で失敗したか、読む間に画面が変わりました。',
  INCOMPLETE_LIMIT_REACHED: '部品・候補・欄などの数か、ページのアドレスの長さの上限に達したため、読めた分だけを示します。',
  // DEF-129。
  INCOMPLETE_PAGE_NAVIGATION_LIMIT:
    '画面自身や画面の中の枠の読み込み直しや移動が、決まった回数を超えたため止めました。読んだ内容が途中のものかもしれないため、読めた分だけを示します。',
  // DEF-130-fix。
  INCOMPLETE_PAGE_SUBRESOURCE_LIMIT:
    '画面が出す画像やデータの読み込みなどの要求が、1 画面あたりの決まった数を超えたため止めました。画面がデータを描き切れなかったかもしれないため、読めた分だけを示します。',
  // T37a（Task 37 の設計書 3.1）。T37R2-fix: 今数えている項目（上限・401・止めた登録した呼び出し・サービスの Origin への読み取りでない要求）に合わせた。
  SERVICE_READ_REFUSED:
    'この画面を読む間に、通ってよい外のサイトへの要求を上限で止めた、外のサイトがログインしている状態を受け付けなかった、登録した見るだけの呼び出しを止めた、外のサイトへの見るだけでない要求を止めた、のどれかがありました。画面がデータを描けなかったかもしれないため、読めた分だけを示します。',
  // fix round 4（通知の枠の設計書 3.2.3 の 3）。
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED: 'お知らせの枠を閉じたら、別の画面へ移ろうとしたため止めました。そのため、この画面は読んでいません。',
  // L6/L3-1（L0 の進みの見張り）: 操作さがしの 1 画面を、それまでの記録で終えた。
  STAGE_UNRESPONSIVE: '画面が反応しなくなったので、ここから先は確かめられませんでした',
  STAGE_NEVER_QUIET: '画面が動き続けて落ち着かなかったので、ここまでで確かめを終えました',
} as const satisfies Record<string, string>);

/** READ の確かめの結果の詳しい理由（`READ_CHECK_DETAILS`）の説明。 */
export const READ_CHECK_DETAIL_DESCRIPTIONS = deepFreeze({
  EXPECTATIONS_EVALUATED: '読んで、あるはずのものと照らしました。',
  TARGET_PAGE_UNKNOWN: '対象の操作の候補がどの画面にあるかが分かりません。最後に見た操作さがしの結果を読めませんでした。',
  TARGET_PAGE_UNREADABLE: '対象の操作の候補の画面を読めませんでした。読み込みの失敗、サイトがエラーを返した、画面を止めて読む条件がそろわない、表示が落ち着かない、などです。',
  CANDIDATE_NOT_FOUND: '対象の操作の候補の画面を読みましたが、同じ候補がありませんでした。',
  CANDIDATE_NOT_READ: '対象の操作の候補が、今は見るだけの操作に分けられていません。',
  SECRET_LIKE_PARAMETER: '送る値に、秘密に見える名前の欄があります。',
  // T27R-fix-1（DEF-088）: 保存の後に残った定義も、実行の前の確かめで止める。
  PARAMETER_DANGEROUS_WORD: '送る値の名前か値に、危険な語（削除、取り消し、一括、無効、delete、cancel など）があったため、読みませんでした。',
  // CCX-10: 保存の後に、欄が見えなくなった・読み取り専用になった・無効になった（実行の前の確かめ直しで止めた）。
  PARAMETER_NOT_SENDABLE: '送る値の欄が、今の画面では値を送れない欄（見えない、変えられない、使えない、パスワード、ファイル）になっていました。',
  URL_NOT_BUILT: '読むページのアドレスを組み立てられませんでした。送信先が候補のサイトの外になる、アドレスの後ろを開始のアドレスのサイトで組み立てられない、長さの上限、などです。',
  REQUEST_POLICY: '読まないページ、危険な語、点検してよいサイトのアドレス、ログインの画面の決まりに当たったため、止めました。',
  NAVIGATION_FAILED: '読んだページの読み込みが失敗しました（時間切れ、接続の失敗、点検の範囲の外へ移ったので読まなかった、など）。',
  HTTP_ERROR_STATUS: '読んだページで、サイトがエラーを返しました。',
  RESULT_PAGE_UNREADABLE: '読んだページは読み込めましたが、結果の画面の形を読めませんでした。',
  SESSION_LOST: '読んだページの読み込みで、ログインが切れていました（ブラウザに残るログインの印が消えた場合を含みます）。',
  // L4（L0 の進みの見張り）: 読み取りを終えた（ほかの定義へ進む）。
  STAGE_UNRESPONSIVE: '画面がしばらく全く反応しなくなったため、見るのをやめました。',
  STAGE_NEVER_QUIET: '画面の動きが止まらず読み取りが進まなくなったため、見るのをやめました。',
  // T37d（Task 37 の設計書 3.5）: 読んで照らしたが、監査の段の事実で判定しなかった（照らした結果に関係なく判定できない）。
  SERVICE_READ_REFUSED:
    '読む間に、通ってよい外のサイトへの見るだけの要求を上限で止めたか、外のサイトがログインしている状態を受け付けませんでした。画面がデータを描けなかったかもしれないため、照らした結果に関係なく判定していません。',
  AUDIT_STAGE_REQUEST_BLOCKED:
    '読む間に、登録した見るだけの手続きの呼び出しを回数の上限か送り方で止めたか、外のサイトへの見るだけでない要求（登録していない手続きの呼び出しなど）を止めました。画面がデータを描けなかったかもしれないため、照らした結果に関係なく判定していません。',
} as const satisfies Record<string, string>);

/** 期待と照らせなかった理由（`READ_EXPECTATION_UNDETERMINED_REASONS`）の説明。 */
export const READ_EXPECTATION_UNDETERMINED_REASON_DESCRIPTIONS = deepFreeze({
  STRUCTURE_NOT_FOUND: '数える表・一覧か、項目と値の並び（詳細）が、画面の主な所にありません。',
  STRUCTURE_AMBIGUOUS: '数える表・一覧が 2 つ以上あるか、同じ名前の詳細の項目が 2 つ以上あり、どれを照らすか決められません。',
  STRUCTURE_LIMIT_REACHED: '読む上限（部品や表の数、文字の長さ）に達し、読み切れませんでした。',
  PAGE_NOT_SETTLED: '待つ時間の上限までに、画面の表示が落ち着きませんでした。',
} as const satisfies Record<string, string>);

/** 行を数えた構造（`READ_ROW_SOURCES`）の表示の名前。 */
export const READ_ROW_SOURCE_LABELS = deepFreeze({
  TABLE: '表',
  LIST: '一覧',
} as const satisfies Record<string, string>);

/** ローカルの管理画面の、操作の候補の画面の文言（Task 27 の設計書 4.7。T27f）。 */
export const LOCAL_UI_DISCOVERY_TEXT = deepFreeze({
  pages: {
    discovery: '操作さがし',
  },
  profileDetail: {
    openDiscovery: '操作さがしの結果を見る',
    openReadChecks: '見るだけの確かめを開く',
  },
  guidance: 'BeakSight がログインしてから、ログインの設定の読む範囲の管理画面を見るだけで、フォームとボタンを集めて分けます。送信や書き込みはしません。読み込みの間隔とページの上限は、設定のファイルの値です。',
  submit: '操作さがしを始める',
  submitting: '始めています…',
  cannotStartHeading: 'このサイトでは、今は操作さがしを始められません',
  rejectedHeading: '操作さがしの作業を始められませんでした',
  notEligible: '操作さがしは、点検のしかたが「ログインして見るだけの点検」か「書き込みも試す点検」のサイトだけで行えます。',
  latestHeading: '前回の操作さがし',
  noDiscovery: 'まだ操作さがしの記録はありません。「操作さがしを始める」から始めます。',
  pagesRead: '読んだ画面',
  unreadReasonsHeading: '読まなかった理由',
  incompletePagesHeading: '読み切れなかった画面',
  noCandidates: '操作の候補はありません。',
  noAction: 'なし（フォームの外のボタン）',
  // T27R-fix-1（DEF-086）: 候補はボタンの文言を持たず、文言が当たった分類の語だけを持つ。
  submitterWords: 'ボタンの分類の語',
  /** ボタンの分類の語の表示（一覧の区切りで並べる。0 件なら「分類の語なし」）。 */
  submitterWordsValue: (words: readonly string[]): string => (words.length === 0 ? '分類の語なし' : listText(words)),
  flags: {
    required: '必須',
    readonly: '変えられない',
    disabled: '使えない',
    hidden: '見えない',
  },
  noFlags: 'なし',
  /** ジョブの画面の、発見と READ の確かめのジョブの欄（進み具合を送らない。T27d の申し送り 5）。 */
  job: {
    openDiscovery: '操作さがしの結果を見る',
    openReadChecks: '見るだけの確かめの結果を開く',
    downloadDiscoveryJson: 'discovery.json をダウンロードする',
    downloadReadEvidenceJson: 'read-evidence.json をダウンロードする',
  },
} as const);

/** ローカルの管理画面の、READ の確かめの画面の文言（Task 27 の設計書 4.5、4.7。T27f）。 */
export const LOCAL_UI_READ_CHECK_TEXT = deepFreeze({
  pages: {
    readChecks: '見るだけの確かめ',
    newReadCheck: '見るだけの確かめを作る',
    editReadCheck: '見るだけの確かめを変える',
  },
  guidance: 'BeakSight がログインしてから、保存した見るだけの確かめを 1 つずつ行います。候補を読むものは、送る値でページのアドレスを組み立てて読みます。画面を読むものは、その画面を読みます。どちらも、結果をあるはずのものと照らします。フォームの送信や書き込みはしません。',
  valuesNote: '送る値は、テスト用のサイトのテスト用の値だけにしてください。値は管理データにそのまま保存し、この画面に表示します。秘密に見える名前の欄には、値を送りません。',
  submit: '見るだけの確かめを始める',
  submitting: '始めています…',
  cannotStartHeading: 'このサイトでは、今は見るだけの確かめを始められません',
  rejectedHeading: '見るだけの確かめを始められませんでした',
  notEligible: '見るだけの確かめは、点検のしかたが「ログインして見るだけの点検」か「書き込みも試す点検」のサイトだけで行えます。',
  retired: '取り消したサイトでは、見るだけの確かめを作ったり変えたりできません。',
  definitionsHeading: '保存した確かめ',
  noDefinitions: 'まだ見るだけの確かめはありません。下の「見るだけの操作の候補」から作るか、「画面の読み方を決める」から作ります。',
  // L4（COV-7）: 件数だけを出す（上限を置かないので、上限の文を出さない）。
  definitionCount: (countText: string): string => countText,
  candidatesHeading: '見るだけの操作の候補',
  candidatesNote: '前回の操作さがしの結果のうち、見るだけの確かめに使える候補です。',
  noCandidates: '見るだけの確かめに使える候補はありません。先に操作さがしを行ってください。',
  candidateMissing: '対象の操作の候補が、前回の操作さがしの結果にありません。この見るだけの確かめは変えられません（削除はできます）。',
  columns: {
    page: '画面',
    action: '送信先',
    submitterWords: 'ボタンの分類の語',
    parameters: '送る値',
    expectations: 'あるはずのもの',
    updatedAt: '最後に変えた日時',
    operations: '操作',
  },
  noParameters: 'なし',
  create: 'この候補で作る',
  edit: '変える',
  remove: '削除',
  formHeading: '確かめの中身',
  parametersHeading: '送る値',
  parametersNote: '値を入れた欄だけを送ります。空の欄は送りません。値を送れるのは、見えていて、読み取り専用でも無効でもない欄だけです（パスワードとファイルの欄は送りません）。',
  noSendableFields: 'この候補には、値を送れる欄がありません（送る値なしで読みます）。',
  optionsHint: (valuesText: string): string => `選べる値: ${valuesText}`,
  secretLikeHint: '秘密に見える名前の欄です。値を入れても送れません（保存のときに拒みます）。',
  expectationsHeading: 'あるはずのもの',
  /** 期待の数の説明。L4（COV-7）: 上限を置かないので、上限の文を出さない。 */
  expectationsNote: '1 件以上。あるはずのものがすべて合うと「一致」になります。',
  expectationKind: '確かめる中身の種類',
  expectationCount: '行の数',
  expectationText: '含む文',
  expectationField: '詳細の項目の名前',
  expectationValue: '詳細の項目の値',
  addExpectation: 'あるはずのものを足す',
  removeExpectation: 'この項目を外す',
  expectationNumber: (numberText: string): string => `あるはずのもの ${numberText}`,
  save: '保存する',
  saving: '保存しています…',
  saved: '保存しました。',
  removed: '削除しました。',
  saveRejectedHeading: '保存できませんでした',
  removeRejectedHeading: '削除できませんでした',
  removeDialog: {
    title: 'この見るだけの確かめを削除しますか',
    body: '一覧から外し、見るだけの確かめで読まないようにします。前の結果の記録は残ります。元に戻すときは、作り直してください。',
    confirm: '削除する',
    cancel: 'やめる',
  },
  resultsHeading: '結果',
  noResults: 'まだ結果はありません。',
  resultsJob: (jobText: string): string => `${jobText} の作業`,
  endReason: '終わり方',
  recordedAt: '記録した日時',
  openEvidence: 'read-evidence.json をダウンロードする',
  evidenceUnavailable: 'この作業の結果のファイル（read-evidence.json）を読めないため、詳しい理由と、あるはずのものごとの結果は示せません。',
  resultColumns: {
    definition: '確かめ',
    revision: '何回目の変更か',
    result: '結果',
    detail: '詳しい理由',
    httpStatus: 'サイトの返事の番号',
    expectations: 'あるはずのものごとの結果',
  },
  notExecuted: '確かめなかったもの',
  observedRowCount: (countText: string, sourceText: string): string => `数えた行 ${countText}（${sourceText}）`,
  found: '含んでいた',
  notFound: '含んでいなかった',
  observedValue: (valueText: string): string => `取れた値: ${valueText}`,
  observedNone: '取れた値なし',
  definitionRemoved: '削除した確かめ',
  /** T37d（Task 37 の設計書 3.5）: 画面の path を読む定義。 */
  page: {
    targetHeading: '読む対象',
    pagePath: '画面のアドレスの後ろ',
    pagePathHint: '開始のアドレスと同じサイトの画面の、アドレスの後ろです。/ で始まり、? と # を含まない、ブラウザのアドレス欄に出る形で入れてください。',
    /** T38f: `{id}` つきの画面の path の型の案内（`placeholder` は型の印。API のシナリオの照合の READ に使える）。 */
    pageTemplateHint: (placeholder: string): string =>
      `アドレスの後ろの / で区切った 1 つを ${placeholder} にすると、画面を通さずに送る書き込みの手順の答え合わせに使えます。${placeholder} には、作ったデータの一覧にある、登録したデータの番号が入ります。区切りの全体を ${placeholder} にし、1 つだけ置いてください。この形のものは、見るだけの確かめとしては単独で読みません。`,
    choosePath: '前回の操作さがしで読んだ画面から選ぶ',
    chooseNone: '選ばない（入力する）',
    noPagePaths: '前回の操作さがしの結果を読めないため、選べる一覧はありません。アドレスの後ろを入れてください。',
    note: '画面を読むものは、その画面を 1 回読み込み、データが描かれて落ち着いてから、あるはずのものと照らします。値は送りません。読む間に、外のサイトへの見るだけの要求を止めたり、外のサイトに断られたりしたときは、「判定できない」になります。',
    candidateNote: '候補を読むものは、見るだけの確かめの画面の「見るだけの操作の候補」の一覧から、候補を選んで作ります。',
    chooseCandidate: '候補を選ぶ',
    create: '画面の読み方を決める',
    target: '対象',
  },
} as const);

/** T37d（Task 37 の設計書 3.5）: READ の確かめの定義の対象の種類（`READ_CHECK_TARGET_KINDS`）の表示の名前。 */
export const READ_CHECK_TARGET_KIND_LABELS = deepFreeze({
  CANDIDATE: '候補を読む',
  PAGE: '画面を読む',
} as const satisfies Record<string, string>);
