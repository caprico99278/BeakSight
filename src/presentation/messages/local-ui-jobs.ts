/**
 * 管理画面の、点検の仕事（始める・止める・失敗・次にできること・結果のまとめ・段のつながり・安全の違反）の文。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import type { JobSafetyViolationStage } from '../../core/contracts.js';
import { deepFreeze } from '../../core/immutable.js';
import { ADVANCED_SETTINGS_REF_TEXT, WRITE_SCREENS_HEADING_TEXT, RECHECK_WRITE_SCREEN_ACTION_TEXT, UNCHECK_WRITE_SCREEN_ACTION_TEXT } from './common.js';
import { PREFLIGHT_EXTERNAL_LAUNCH_BLOCK_TEXT } from './reasons.js';
import { CLI_TEXT } from './cli.js';
import type { ControlReasonText } from './control.js';

// ---------------------------------------------------------------------------------------------------------------
// 監査のジョブ（ローカルの管理画面から動かす監査。Task 24 の設計書 4.4、4.8、4.9。T24f）
// ---------------------------------------------------------------------------------------------------------------

/** 監査を、同じプロファイルで続きから再開する手順の文（中断と失敗の手順で使う）。 */
const AUDIT_JOB_RESUME_ACTION_TEXT = '同じサイトで「点検を始める」を押すと、続きから再開します。';

/**
 * 止めた自動ログインを、人が確かめてから再び許す手順の文（Task 26 の設計書 4.2、4.6。T26e）。開始を拒む理由と、自動ログインの結果の手順で使う。
 */
const AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT =
  '確かめたら、「自動ログインの再開」の画面で、自動ログインの停止を解いてください。ID とパスワードを変えるときは、変更の画面でまとめて解けます。';

/**
 * 監査のジョブの開始を拒む理由ごとの説明と手順。理由の一覧は `src/control/job/job-records.ts` の `AUDIT_JOB_START_REJECTION_REASONS` が持ち、
 * 書き漏れと余分は画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる（このファイルは `src/control/` を import しない）。
 */
export const AUDIT_JOB_START_REJECTION_DESCRIPTIONS = deepFreeze({
  INVALID_REQUEST: {
    description: '始める要求の形が正しくないか、画面のサーバが終わるところです。まだ何も始めていません。',
    action: '画面を読み込み直してから、もう一度開始してください。',
  },
  PROFILE_NOT_FOUND: {
    description: '点検するサイトが見つかりません。',
    action: 'サイトの一覧を読み込み直して、サイトを確かめてください。',
  },
  PROFILE_RETIRED: {
    description: '登録を取り消したサイトでは、点検を始められません。',
    action: '続けて点検する場合は、新しい名前でサイトを足してください。',
  },
  PROFILE_REVISION_CONFLICT: {
    description: 'この画面を開いた後に、サイトの設定が変わりました。点検は始めていません。',
    action: '画面を読み込み直して、今の内容を確かめてから、もう一度開始してください。',
  },
  // T27f（Task 27 の設計書 4.7）: 操作の候補の発見と READ の確かめは、認証つきの読み取りの監査のプロファイルだけで行う（公開の監査のプロファイルも
  // この理由になる）ので、説明を見直した。T28b（Task 28 の設計書 4.5）: 書き込みのモードのプロファイルでも、発見と READ の確かめを行えるようにした。
  // MI-5（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.5）: 書き込みのモードのプロファイルでも、読み取りの監査を始められるようにした（監査は
  // 読むだけ）ので、「書き込みのモードでは監査を始められない」の文を外した。
  MODE_NOT_EXECUTABLE: {
    description: 'このサイトの点検のしかたでは、この作業を始められません。',
    action: '点検は、「公開の画面の点検」か、テスト用のサイトの点検（「ログインして見るだけの点検」か「書き込みも試す点検」）のサイトで始めてください。点検そのものは、どれも見るだけです。操作さがしと見るだけの確かめは、「ログインして見るだけの点検」か「書き込みも試す点検」のサイトの画面から始めてください。書き込みは、サイトの画面の一覧「登録・更新を試せる画面」でチェックした画面だけ、点検のときに行います。',
  },
  TARGET_PATH_INVALID: {
    description: 'このサイトが使う設定のファイルの場所を、受け付けません。',
    action: '「サイトの設定」の画面で、config/targets/ か local/targets/ の中の .json を選び直してください。',
  },
  TARGET_CONFIG_UNAVAILABLE: {
    description: 'このサイトが使う設定のファイルを読めないか、その内容に誤りがあります。',
    action: '設定のファイルの場所と内容を確かめてから、もう一度開始してください。',
  },
  PROFILE_INVALID: {
    description: '今の設定のファイルでは、サイトの設定に誤りがあります。',
    action: '表示された誤りを、「サイトの設定」の画面で直してから、もう一度始めてください。',
  },
  // PAR-b（設計書 `2026-11-17-beaksight-parallel-site-audits-design.md` 2・3 章）: 作業はサイトごとに同時に 1 つ。別のサイトの作業は同時に動かせる。
  // REV-PAR の m-3: 管理が知らない前の作業（前の画面のサーバのもの）でも拒むので、中立の文にした。
  JOB_ALREADY_ACTIVE: {
    description: 'このサイトか、前に動かした作業が、まだ終わっていません。',
    action: '終わってから始めてください。',
  },
  // PAR-c（設計書 3 章）: 開始の画面の押す前の確かめと、押した後の拒否で、同じ 1 文（説明と手順の 2 つで 1 文になる）を出す。
  SITE_ALREADY_ACTIVE: {
    description: 'このサイトは、いま別の設定で点検しています。',
    action: '終わってから始めてください。',
  },
  MACHINE_MEMORY_LOW: {
    description: 'パソコンの空きが足りません。',
    action: '動いている点検が終わってから始めてください。',
  },
  // T24h-4（DEF-061）: この画面のサーバが、画面のサーバを 1 つだけにするロックを失った（ほかの画面のサーバが取り直した）。
  CONTROL_INSTANCE_LOCK_LOST: {
    description: 'ほかの画面のサーバが動き始めたため、この画面のサーバでは作業を始められません。画面のサーバは、同時に 1 つだけ動かせます。',
    action: 'この画面のサーバを止めて、動いている画面のサーバを使ってください。',
  },
  // T25d（Task 25 の設計書 4.4、4.5）: 認証つきの読み取りの監査の開始の確かめ。
  // T26e: 自動ログインは方式として実行できるようになった（Windows だけであることは、資格情報の暗号化の確かめで決める）。今この理由になるのは、
  // ログインの確かめを自動ログインでないプロファイルで始めようとしたときと、監査モードに合わない認証の方式のとき。
  AUTH_STRATEGY_NOT_EXECUTABLE: {
    // PL-T: 画面からログインの確かめを始める道はなくなったので、ログインの確かめの説明は外した。
    description: 'このサイトのログインのしかたでは、この作業を始められません。',
    action: 'サイトのログインのしかたを確かめてください。手でログインするサイトは、「点検を始める」から始めてください。',
  },
  AUTH_SETUP_MISSING: {
    description: 'このサイトには、ログインの設定がありません。点検は始めていません。',
    // MI-8（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.9）: 認証の設定は入口の確かめの後に BeakSight が案で保存する（MI-3）ので、先に入口を確かめる。
    action: `サイトの画面の「サイトの下調べをやり直す」を押してください。ログインの画面が見つかると、BeakSight がログインの設定の案を保存します。保存できなかったときは、${ADVANCED_SETTINGS_REF_TEXT}からログインの設定を作ってから、もう一度始めてください。`,
  },
  AUTH_SETUP_STALE: {
    description: 'ログインの設定を作った後に、サイトの設定が変わりました。古いログインの設定では、点検を始めません。',
    action: 'ログインの設定を開いて、今のサイトの設定で保存し直してから、もう一度始めてください。',
  },
  AUTH_SETUP_INVALID: {
    description: '今のサイトの設定と設定のファイルでは、ログインの設定に誤りがあります。点検は始めていません。',
    action: 'ログインの設定を開いて、誤りを直して保存してから、もう一度始めてください。',
  },
  // T26c（Task 26 の設計書 4.5 の開始の前の確かめ）: 自動ログインの資格情報と上限。T26e で文言を見直した（ログインの確かめと監査の両方で使う）。
  CREDENTIAL_MISSING: {
    description: 'このサイトには、自動ログインに使う ID とパスワードが保存されていません。ログインは始めていません。',
    action: 'サイトの画面から ID とパスワードの画面を開き、テスト用のアカウントの ID とパスワードを登録してから、もう一度始めてください。',
  },
  CREDENTIAL_STALE: {
    description: 'ID とパスワードを保存したときのログインの画面と、今のログインの設定のログインの画面とで、サイトのアドレスが違います。ログインは始めていません。',
    action: 'ID とパスワードの画面で、ID とパスワードの両方を入れ直してから、もう一度始めてください。',
  },
  CREDENTIAL_PROTECTION_UNAVAILABLE: {
    description: 'このパソコンでは、パスワードを守る Windows の暗号化を使えないため、自動ログインを始めません。Windows でないパソコンでは、自動ログインは使えません。',
    action: '「環境の状態」の画面で、パスワードの暗号化の状態を確かめてください。Windows では、ID とパスワードを保存したときと同じ Windows の利用者で、画面のサーバを動かしてください。',
  },
  AUTO_LOGIN_HELD: {
    description: '前の自動ログインがうまくいかなかったため、アカウントがロックされて使えなくなるのを避けるために、このサイトの自動ログインを止めています。',
    action: `前の作業の結果の案内に従って、テスト用のサイトのアカウントと、保存した ID とパスワードと、ログインの設定を確かめてください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  AUTO_LOGIN_RATE_LIMITED: {
    description: 'まだ自動ログインを始められません。前の自動ログインから間がないか、24 時間の回数の上限に達したか、サイトが示した待ち時間の中です。サイトに負担をかけず、アカウントのロックを避けるための決まりです。',
    action: '少し時間をおいてから、もう一度始めてください。次に始められる日時が出ているときは、その日時を過ぎてから始めてください。',
  },
  // T27e（Task 27 の設計書 4.5、4.6）: READ の確かめを、定義が 1 件もないプロファイルで始めようとした（T27f で文言を見直した）。
  READ_CHECK_DEFINITIONS_MISSING: {
    description: 'このサイトには、見るだけの確かめがありません（削除したものは数えません）。見るだけの確かめは始めていません。サイトにはつないでいません。',
    action: '「見るだけの確かめ」の画面で、見るだけの操作を選び、送る値とあるはずのものを決めて保存してから、もう一度始めてください。見つかった操作がなければ、先に「操作さがしを始める」を押してください。',
  },
  // T30e（Task 30 の設計書 3 章）: 書き込みのジョブの開始を拒む理由。画面の始める口は T30g。
  // SPEC-4: 人に直させる文は、一覧のチェックの案内にした（決まりや答え合わせを人に選ばせない）。
  WRITE_GRANT_REJECTED: {
    description: 'この画面を試してよいという確認が、今は使えませんでした（サイトの設定が変わった、など）。書き込みは送っていません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  WRITE_DATA_NOT_GENERATED: {
    description: 'BeakSight が、この画面に入れる値を作れませんでした。書き込みは送っていません。',
    action: UNCHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  // T37d（設計者の判断 5）: 書き込みの照合の READ に、画面の path の定義は使わない。
  WRITE_READ_VERIFICATION_PAGE_TARGET: {
    description: 'この画面は、書き込んだ後に結果を確かめるしかたが決まりませんでした。書き込みは送っていません。',
    action: UNCHECK_WRITE_SCREEN_ACTION_TEXT,
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * DEF-146: 止める確認のダイアログ（`LOCAL_UI_AUDIT_TEXT.stopDialog`・`forceStopDialog`）の題と確定のボタンに入れる、止める対象の呼び名（ジョブの種類
 * `AUDIT_JOB_KINDS` ごと。網羅は画面の側の `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる）。
 */
export const AUDIT_JOB_STOP_TARGET_NAMES = deepFreeze({
  AUDIT: '点検',
  LOGIN_CHECK: 'ログインの確かめ',
  DISCOVERY: '操作さがし',
  READ_CHECK: '見るだけの確かめ',
  WRITE_CREATE: '登録の書き込み',
  WRITE_UPDATE: '更新の書き込み',
  ENTRY_CHECK: 'サイトの下調べ',
} as const);

/**
 * T44d: 監査のほかの種類のジョブの止め方の本文の、再開しない旨（`target` は `AUDIT_JOB_STOP_TARGET_NAMES` の値）。RS5: 1 つだけ始めた作業の文（まとめて実行の
 * ステップの作業は、点検の本文 `AUDIT` を出す。画面の `stopKind`）。
 */
const stopWithoutResumeText = (target: string): string => `止めた${target}は再開しません。もう一度行うときは、最初から始め直してください。`;

/**
 * T44d（Task 44 の設計書 P2-3。DEF-146 の残り）: 止める確認のダイアログ（`LOCAL_UI_AUDIT_TEXT.stopDialog`・`forceStopDialog`）の本文。ジョブの種類
 * （`AUDIT_JOB_KINDS`）ごとに、止めたときに何が起きるかを書く（`stop` はふつうの止め方、`force` は強制の止め方）。続きから再開できるのは、監査と、まとめて実行
 * （RS5。どのステップの作業も点検の本文 `AUDIT` を出す）。1 つだけ始めたほかの種類の作業は再開しない。
 * 書き込みは、送る直前の確かめ直しの後に止めると送る（`doc/spec/approved-create.md` の「確かめ直しの後の撤回」）。強制の止め方では、ワーカーの終わり方に
 * よって、送ったか分からない（`UNKNOWN`）で締めることがある。網羅は画面の側の `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる。
 */
export const AUDIT_JOB_STOP_DIALOG_BODIES = deepFreeze({
  AUDIT: {
    stop: '今のページの点検を終えてから止めます。止めた点検の回は、一部が終わっていない状態になります。後で「点検を始める」を押すと、続きから再開します。',
    force: '今のページの点検を待たずに、すぐに止めます。続きから再開するための記録は、最後に点検を終えたページまで残ります。',
  },
  LOGIN_CHECK: {
    stop: `ログインを送る前なら、送らずに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.LOGIN_CHECK)}`,
    force: `待たずに、すぐに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.LOGIN_CHECK)}`,
  },
  DISCOVERY: {
    stop: `次の画面を読まずに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.DISCOVERY)}`,
    force: `今の画面を待たずに、すぐに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.DISCOVERY)}`,
  },
  READ_CHECK: {
    stop: `次の確かめに進まずに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.READ_CHECK)}`,
    force: `今の読み込みを待たずに、すぐに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.READ_CHECK)}`,
  },
  WRITE_CREATE: {
    stop: `書き込みを送る前なら、送らずに止めます。送る直前の確かめ直しの後に止めたときは、そのまま送り、その回の結果を記録します。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.WRITE_CREATE)}`,
    force: `待たずに、すぐに止めます。送った後に止めると、送ったか分からない（結果が分からない）として記録することがあります。そのときは、テスト用のサイトでデータの状態を確かめてください。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.WRITE_CREATE)}`,
  },
  WRITE_UPDATE: {
    stop: `書き込みを送る前なら、送らずに止めます。送る直前の確かめ直しの後に止めたときは、そのまま送り、その回の結果を記録します。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.WRITE_UPDATE)}`,
    force: `待たずに、すぐに止めます。送った後に止めると、送ったか分からない（結果が分からない）として記録することがあります。そのときは、テスト用のサイトでデータの状態を確かめてください。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.WRITE_UPDATE)}`,
  },
  ENTRY_CHECK: {
    stop: `開始のアドレスのページを読む前なら、読まずに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.ENTRY_CHECK)}`,
    force: `待たずに、すぐに止めます。${stopWithoutResumeText(AUDIT_JOB_STOP_TARGET_NAMES.ENTRY_CHECK)}`,
  },
} as const);

/**
 * T44d（設計の変更の履歴の T44d の行の P2-3 の残り）: 止める要求を送った後に、ジョブの画面に出す文（ジョブの種類ごと。止まり方は
 * `AUDIT_JOB_STOP_DIALOG_BODIES` の `stop` と同じ）。網羅は画面の側の `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる。
 */
export const AUDIT_JOB_STOP_REQUESTED_TEXTS = deepFreeze({
  AUDIT: '止める要求を送りました。今のページの点検を終えてから止まります。',
  LOGIN_CHECK: '止める要求を送りました。ログインを送る前なら、送らずに止まります。',
  DISCOVERY: '止める要求を送りました。次の画面を読まずに止まります。',
  READ_CHECK: '止める要求を送りました。次の確かめに進まずに止まります。',
  WRITE_CREATE: '止める要求を送りました。書き込みを送る前なら、送らずに止まります。',
  WRITE_UPDATE: '止める要求を送りました。書き込みを送る前なら、送らずに止まります。',
  ENTRY_CHECK: '止める要求を送りました。開始のアドレスのページを読む前なら、読まずに止まります。',
} as const);

/** 監査のジョブの停止を拒む理由ごとの説明と手順（理由の一覧は `AUDIT_JOB_STOP_REJECTION_REASONS`）。 */
export const AUDIT_JOB_STOP_REJECTION_DESCRIPTIONS = deepFreeze({
  JOB_NOT_FOUND: {
    description: '対象の作業が見つかりません。',
    action: '作業の履歴を読み込み直して、対象を確かめてください。',
  },
  JOB_NOT_ACTIVE: {
    description: 'この作業は、もう終わっています。',
    action: '画面を読み込み直して、今の状態を確かめてください。',
  },
  JOB_NOT_OWNED: {
    description: 'この作業は、前に起動した画面のサーバのものなので、この画面からは止められません。',
    action: '画面を読み込み直してください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * 監査で、設定のファイルの `crawl.allowedQueryParameters` に秘密に見える名前があって始めなかったときの案内（T25f round 1）。ワーカーは
 * 設定のエラー（`CONFIG_ERROR`）で終えるので、`AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS.CONFIG_ERROR` の手順に足す。T44g（Task 44 の P4-1 の発見事項 4）:
 * 公開の監査も同じ理由で始めないので、文は公開の監査にも当てはまる形にした（名前は今のまま）。
 */
export const AUTHENTICATED_RUN_SECRET_QUERY_PARAMETERS_ACTION =
  '公開の画面の点検でも、ログインして点検するときでも、設定のファイルで読んでよい「アドレスの ? の後ろ」の名前（設定の項目 crawl.allowedQueryParameters）に、秘密に見える名前（token、session、code、state など）は入れられません。';

/**
 * 監査のジョブの失敗と中断の理由ごとの説明と手順（理由の一覧は `src/control/job/job-records.ts` の `AUDIT_JOB_FAILURE_REASONS`。先頭の 6 つは
 * ワーカーが送る理由）。監査の外の失敗の文は、CLI と同じもの（`CLI_TEXT.failure`）を使う。
 */
export const AUDIT_JOB_FAILURE_REASON_DESCRIPTIONS = deepFreeze({
  CONFIG_ERROR: {
    description: '設定のファイルに誤りがあるため、点検を始められませんでした。',
    action: `設定のファイルの内容を確かめてから、もう一度開始してください。${AUTHENTICATED_RUN_SECRET_QUERY_PARAMETERS_ACTION}`,
  },
  ARTIFACT_WRITE_FAILED: {
    description: CLI_TEXT.failure.artifactWriteFailed,
    action: '出力先のフォルダの空きと書き込みの権限を確かめてから、もう一度開始してください。',
  },
  UNEXPECTED_FAILURE: {
    description: CLI_TEXT.failure.unexpected,
    action: `${AUDIT_JOB_RESUME_ACTION_TEXT}繰り返し起きる場合は、画面のサーバを起動したウィンドウの表示を確かめてください。`,
  },
  PROTOCOL_VIOLATION: {
    description: '画面のサーバと点検のプログラムのやりとりの形が正しくなかったため、点検のプログラムを止めました。',
    action: `${AUDIT_JOB_RESUME_ACTION_TEXT}繰り返し起きる場合は、npm run build を実行してから、画面のサーバを起動し直してください。`,
  },
  START_TIMEOUT: {
    description: '点検のプログラムが、始める合図を、決まった時間の中に受け取れませんでした。',
    action: 'もう一度開始してください。',
  },
  // T24h-1 の M3: 開始の直前の検証の後に、ターゲット設定のファイルが変わった。
  CONFIG_CHANGED: {
    description: '始める前の確かめの後に、設定のファイルが変わったため、点検を始めませんでした。',
    action: '設定のファイルの内容を確かめてから、もう一度開始してください。',
  },
  WORKER_START_FAILED: {
    description: '点検のプログラムを起動できませんでした。',
    action: 'npm run build を実行してから、画面のサーバを起動し直してください（npm run ui は、ビルド済みならビルドを省きます）。',
  },
  WORKER_NOT_READY: {
    description: '点検のプログラムが、決まった時間の中に準備を終えませんでした。',
    action: 'もう一度開始してください。繰り返し起きる場合は、npm run build を実行してから、画面のサーバを起動し直してください。',
  },
  WORKER_EXITED: {
    description: '点検のプログラムが、結果を返す前に終わりました。',
    action: AUDIT_JOB_RESUME_ACTION_TEXT,
  },
  WORKER_UNRESPONSIVE: {
    description: '点検のプログラムが応答しなくなったため、止めました。',
    action: AUDIT_JOB_RESUME_ACTION_TEXT,
  },
  STOP_TIMEOUT: {
    description: '強制的に止める要求の後も終わらなかったため、点検のプログラムを止めました。',
    action: AUDIT_JOB_RESUME_ACTION_TEXT,
  },
  SERVER_RESTARTED: {
    description: '画面のサーバが、作業の途中で終わりました。',
    action: AUDIT_JOB_RESUME_ACTION_TEXT,
  },
  SERVER_SHUTDOWN: {
    description: '画面のサーバを終えるときに、決まった時間の中に作業が終わらなかったため、止めました。',
    action: AUDIT_JOB_RESUME_ACTION_TEXT,
  },
  // T25d（Task 25 の設計書 4.4）: ワーカーが `FAILED` で送る、認証つきの監査の理由（監査は始めていない）。
  AUTH_SETUP_CHANGED: {
    description: '始める前の確かめの後に、ログインの設定が変わったため、ログインも点検も始めませんでした。',
    action: 'ログインの設定を確かめてから、もう一度始めてください。',
  },
  AUTH_SETUP_REQUIRED: {
    description: 'ログインに使うブラウザが閉じられたか、ログインの画面を安全に開けなかったため、点検を始めませんでした。',
    action: 'ログインの設定（ログインの画面のアドレスなど）を確かめてから、もう一度始めてください。',
  },
  UNSUPPORTED_AUTH_STATE: {
    description: 'ログインの後に、点検してよいサイトについて、ブラウザに残るログインの印も、ブラウザの保存場所の中身もなかったため、点検を始めませんでした。',
    action: 'この形のログイン（別のサイトにあるログインの画面など）には、まだ対応していません。ログインの設定を確かめてください。',
  },
  LOGIN_TIMEOUT: {
    description: '決められた時間の中に、ログインが済まなかったため、点検を始めませんでした。',
    action: 'もう一度開始して、BeakSight が開いたブラウザでログインしてください。',
  },
  LOGIN_ATTEMPTS_EXCEEDED: {
    description: 'ログインの送り先への送信を止めたため、ログインを止めました。ログインの設定の回数の上限を超えたか、BeakSight が扱えない形のログイン（ページの中のプログラムで送るログインなど）の可能性があります。点検は始めていません。',
    action: 'ログインの画面が、ふつうのフォームの送信（ページが移る形）でログインするかを確かめてください。そうであれば、ID とパスワードと、ログインの設定の回数の上限を確かめてから、もう一度始めてください。',
  },
  // T26c（Task 26 の設計書 4.5 の結果の閉じた一覧）: 自動ログインが成功以外で終わった。ログインを送った（か分からない）ときは、そのプロファイルの
  // 自動ログインを止めている。T26e で文言を見直した（人がすることを、手順の先頭に書く）。
  INVALID_CREDENTIALS: {
    description: 'ログインの画面が、ID かパスワードの誤りを示しました。アカウントのロックを避けるため、このサイトの自動ログインを止めました。',
    action: `テスト用のサイトで正しい ID とパスワードを確かめ、ID とパスワードの画面で変更してください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  ACCOUNT_LOCKED: {
    description: 'ログインの画面が、アカウントがロックされて使えないことを示しました。このサイトの自動ログインを止めました。',
    action: `テスト用のサイトの管理者に、アカウントのロックの解除を頼み、解除されたことを確かめてください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  MFA_REQUIRED: {
    description: 'ログインの後に、2 段階の確認などの人の操作を求められました。BeakSight は、この操作をしません。このサイトの自動ログインを止めました。',
    action: `2 段階の確認があるアカウントは、自動ログインに使えません。2 段階の確認を求めないテスト用のアカウントに変え、ID とパスワードの画面で変更してください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  CREDENTIAL_EXPIRED: {
    description: 'ログインの画面が、パスワードの期限切れを示しました。このサイトの自動ログインを止めました。',
    action: `テスト用のサイトでパスワードを新しくしてから、ID とパスワードの画面でパスワードを変更してください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  RATE_LIMITED: {
    description: 'ログインの送信が、サイトの回数の制限で断られました。このサイトの自動ログインを止めました。',
    action: `時間をおいてください。サイトが示した日時を過ぎるまでは、停止を解いても自動ログインを始められません。テスト用のサイトの状態を確かめてください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  AUTH_RESULT_UNKNOWN: {
    description: 'ログインの結果を、ログインの設定の条件で 1 つに決められませんでした（どの条件にも当たらない、2 つ以上に当たる、サイトの誤り、途中で点検のプログラムが終わった、など）。このサイトの自動ログインを止めました。',
    action: `テスト用のサイトでアカウントの状態を確かめ、ログインの設定の成功の条件と失敗の条件（アドレスの後ろと部品の目印）を見直してください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  LOGIN_FORM_INVALID: {
    description: 'ログインのフォームが、安全に値を入れられる形ではなかったため、値を入れずに止めました。ログインは送信していないので、自動ログインは止めていません。',
    action: '表示された理由を見て、ログインの設定の部品の目印と、ログインの送り先（送るフォーム、送り先のサイトのアドレスとアドレスの後ろ）を見直してください。',
  },
  LOGIN_FORM_INPUT_FAILED: {
    description: 'ログインのフォームに値を入れるか、送信するところで失敗しました。送信したかが分からないときは、このサイトの自動ログインを止めています。',
    action: `ログインの設定の部品の目印を見直してください。自動ログインを止めているときは、テスト用のサイトのアカウントの状態を確かめてください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  CREDENTIAL_CHANGED: {
    description: '始める前の確かめの後に、保存した ID とパスワードが変わったため、ログインを始めませんでした。ログインは送信していません。',
    action: 'ID とパスワードの画面で今の状態を確かめてから、もう一度始めてください。',
  },
  CREDENTIAL_UNAVAILABLE: {
    description: '保存した ID とパスワードを読み出せなかった（暗号を解けなかった）ため、ログインを始めませんでした。ログインは送信していません。',
    action: 'ID とパスワードを保存したときと同じ Windows の利用者で、画面のサーバを動かしているかを確かめてください。直らない場合は、ID とパスワードの画面で消してから、登録し直してください。',
  },
  // T26g-1（設計書の変更履歴の「T26R」の行）: 送信の窓の中で、ページが許した送信のほかの要求を出そうとしたので止めた。
  UNEXPECTED_LOGIN_REQUEST: {
    description: 'ログインの画面が、入力した値を、決めたログインの送信のほかの通信（画像、別のサイト、別のフォームなど）で送ろうとしました。そのため、その通信を止めてログインを中止しました。値は送っていません。ログインを送った（か分からない）ときは、このサイトの自動ログインを止めています。',
    action: `ログインの画面が、入力した値を別の通信で送る作りになっていないかを確かめてください。BeakSight は、この形のログインを自動では扱えません。手でログインするしかたに切り替えるか、ログインの画面を直してください。自動ログインを止めているときは、テスト用のサイトのアカウントの状態も確かめてください。${AUTO_LOGIN_HOLD_CLEAR_ACTION_TEXT}`,
  },
  // T27c（Task 27 の設計書の変更履歴「Blocker: T27c」の行の (2)）: ワーカーがまだ対応していない種類のジョブを受けたので、ログインも監査もせずに
  // 止めた（T27f で文言を見直した。画面のサーバとワーカーのビルドの版が合わないときに起きる）。
  JOB_KIND_NOT_SUPPORTED: {
    description: '点検のプログラムが、この種類の作業に対応していなかったため、ログインも点検もせずに止めました。サイトにはつないでいません。画面のサーバと点検のプログラムのビルドが合っていない可能性があります。',
    action: 'npm run build を実行してから、画面のサーバを起動し直してください（npm run ui は、ビルド済みならビルドを省きます）。繰り返し起きる場合は、BeakSight の版を確かめてください。',
  },
  // T27d（Task 27 の設計書の変更履歴「Blocker: T27d」の行の (1)）: 発見のジョブの結果（`discovery.json`）を読めなかったので、候補の一覧を
  // 変えずに止めた（T27f で文言を見直した）。
  DISCOVERY_RESULT_INVALID: {
    description: '操作さがしの作業の結果のファイル（discovery.json）を読めないか、形が正しくなかったため、見つかった操作の一覧を変えずに止めました。',
    action: 'もう一度「操作さがしを始める」を押してください。繰り返し起きる場合は、出力先のフォルダに書き込めるか、設定のファイルの出力先が変わっていないか、BeakSight の版を確かめてください。',
  },
  // T27e（Task 27 の設計書 4.5）: READ の確かめのジョブの結果（`read-evidence.json`）を読めなかったので、結果を記録せずに止めた（T27f で文言を
  // 見直した）。
  READ_CHECK_RESULT_INVALID: {
    description: '見るだけの確かめの作業の結果のファイル（read-evidence.json）を読めないか、形が正しくなかったため、結果を記録せずに止めました。',
    action: 'もう一度、見るだけの確かめを始めてください。繰り返し起きる場合は、出力先のフォルダに書き込めるか、設定のファイルの出力先が変わっていないか、BeakSight の版を確かめてください。',
  },
  // T30d（Task 30 の設計書 3 章の「記録」）: 書き込みのジョブ（`WRITE_CREATE`）の理由。始める口と画面は T30e・T30g。
  WRITE_GRANT_REJECTED: {
    description: 'この画面を試してよいという確認が、今は使えなかった（チェックが外れた、サイトの設定が変わった、など）ため、送らずに止めました。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  WRITE_RESULT_INVALID: {
    description: '書き込みの作業の結果のファイル（action-run.json）を読めないか、形が正しくなかったため、結果を「分からない」として記録しました。登録されたかどうかは分かりません。',
    action: 'テスト用のサイトで、登録されたかどうかを確かめてください。書き込みの件数は、使ったものとして数えています。',
  },
  // T43c（Task 43 の設計書 4.3）: 入口の確かめのジョブの結果（`entry-check.json`）を読めなかったので、その案を使わずに止めた。
  ENTRY_CHECK_RESULT_INVALID: {
    description: 'サイトの下調べの作業の結果のファイル（entry-check.json）を読めないか、形が正しくなかったため、その結果から作った案は使いません。',
    action: 'もう一度「サイトを下調べする」を始めてください。繰り返し起きる場合は、出力先のフォルダに書き込めるか、設定のファイルの出力先が変わっていないか、BeakSight の版を確かめてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/** 画面のサーバのコンソールの、監査のジョブの文言（設計書 4.4 の「画面のサーバの起動のとき」と「終わり」）。 */
export const LOCAL_UI_JOB_CONSOLE_TEXT = deepFreeze({
  /** 起動のときに、前の画面のサーバで終わっていなかったジョブを中断に直した（`countText` は `formatCount` の結果）。 */
  recoveredJobs: (countText: string): string =>
    `前の画面のサーバで終わっていなかった点検の作業（${countText}）を、中断として記録しました。${AUDIT_JOB_RESUME_ACTION_TEXT}`,
  /** 1 回目の Ctrl+C で、動いているジョブがある（`waitText` は待つ時間の上限。`formatDuration` の結果）。 */
  jobsStopping: (waitText: string): string =>
    `動いている点検を止めています。今のページの点検を終えるまで、最大 ${waitText} 待ってから終えます。すぐに終えるには、もう一度 Ctrl+C を押してください。`,
  /** 2 回目の Ctrl+C で、待たずに終える。 */
  exitingNow: `すぐに終えます。動いていた点検は、次に画面のサーバを起動したときに中断として記録されます。${AUDIT_JOB_RESUME_ACTION_TEXT}`,
  /** ジョブの管理の背後の処理（IPC の受け手、タイマー）の誤り。詳細（英語）を添えて出す。 */
  backgroundError: '点検の作業の管理で、誤りが起きました。',
  /**
   * DEF-199: まとめて実行の始めに、一覧でチェックしていない画面の書き込みの OK を取り消した（「チェックした画面だけに書き込む」を保つ、意図した動き。
   * 誤りではないので、誤りの文とは分ける）。理由のコードを添えて出す。
   */
  uncheckedApprovalRevoked: '一覧でチェックしていない画面の書き込みの OK を取り消しました。',
} as const);

/** T44e: 時間の上限で止まったときの、次にできること（監査と発見と READ の確かめで共用する前半）。 */
const RAISE_RUNTIME_LIMIT_TEXT = 'サイトの画面の「点検の負荷」で時間の上限を上げられます';

/** T44e: 変えると途中の Run は再開されない旨（P2-1 と同じ決まり）。 */
const LIMIT_CHANGE_RESTARTS_TEXT = '（上限を変えると、途中の点検の回は続きから再開されず、新しく始まります）';

/** T44e: 安全の違反で止まったときの、次にできること。 */
const SAFETY_STOP_NEXT_STEP_TEXT = '安全の違反の中身（点検の報告（HTML）の安全の記録か、この画面の安全の違反の欄）を確かめてください。原因を直すまで、同じ設定で始め直さないでください。';

/** T44e: 始める前の確認で止まったときの、次にできること（`action` は始め直す操作の名前）。 */
const preflightNextStepOf = (action: string): string =>
  `ブラウザ（Chromium）を起動できるか、できたファイルを置くフォルダに書けるかを確かめてから、もう一度「${action}」を押してください。${PREFLIGHT_EXTERNAL_LAUNCH_BLOCK_TEXT}`;

/** T44e: 承認したサービスの Origin への要求の上限で止まったときの、次にできること（`action` は始め直す操作の名前）。 */
const serviceLimitNextStepOf = (action: string): string =>
  `ログインの設定で、ログインのときに通ってよい外のサイトへの通信の上限を見直してから、もう一度「${action}」を押してください。`;

/**
 * PL-4（PL-1 の報告による設計者の判断）: 入口の確かめのボタンの名前（サイトの画面・ログインの設定の画面の `EntryCheckPanel`・作業の画面の次にすることの文で
 * 同じ語）。`LOCAL_UI_NEXT_STEP_TEXT.actions.RECHECK_ENTRY` の値。ジョブの画面の次にできること（`LOCAL_UI_JOB_NEXT_STEPS`）は、そのカタログより前に定義する
 * （const の宣言の前に読むと落ちる）ので、名前はこの 1 か所に置き、両方から読む。
 */
export const RECHECK_ENTRY_ACTION_TEXT = 'サイトの下調べをやり直す';

/**
 * T44e（Task 44 の設計書 P2-7。測りの記録 `T44a-baseline.md` の 3.3）: ローカルの管理画面のジョブの画面に、終わり方と理由の説明（表示のカタログ
 * `RUN_EXECUTION_END_REASON_CATALOG`・`RUN_STATUS_CATALOG`・`AUDIT_JOB_END_KIND_CATALOG`・`DISCOVERY_END_REASON_CATALOG`・`READ_CHECK_END_REASON_CATALOG`・
 * `ENTRY_CHECK_END_REASON_CATALOG`・`INCOMPLETE_REASON_DESCRIPTIONS`）の後に出す「次にできること」。成功の終わり方と、説明が手順を含むものは `null`。
 * - 画面の操作（「前回の続きから再開する」「監査の負荷」など）を書くので、CLI でも作る HTML レポートの文（`INCOMPLETE_REASON_NEXT_STEPS`）とは分ける。
 *   Run の理由（`runReasons`）に載せていない理由は、`INCOMPLETE_REASON_NEXT_STEPS` の文を使う（画面の側で）。
 * - 網羅は画面の側の `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる（Run の理由は、Run の全体に付く理由の閉じた一覧）。
 */
export const LOCAL_UI_JOB_NEXT_STEPS = deepFreeze({
  /** 監査の 1 回の実行の終わり方（`RUN_EXECUTION_END_REASONS`）。 */
  runExecutionEndReasons: {
    COMPLETED: null,
    STOPPED_BY_RUNTIME_LIMIT:
      `残りのページは、「点検を始める」を押すと、続きから点検します。1 回で長く点検するには、${RAISE_RUNTIME_LIMIT_TEXT}${LIMIT_CHANGE_RESTARTS_TEXT}。`,
    STOPPED_BY_SIGNAL: '続きを点検するには、「点検を始める」を押してください。',
    STOPPED_BY_SAFETY_VIOLATION: SAFETY_STOP_NEXT_STEP_TEXT,
    STOPPED_BY_SITE_UNAVAILABLE: 'サイトがまた開けるようになったことを確かめてから、「点検を始める」を押してください。続きから点検します。',
    INTERRUPTED_ABNORMALLY: '「点検を始める」を押すと、最後に保存したページの続きから点検します。',
    STOPPED_BY_AUTH_SESSION_LOST: 'この画面の「ログイン」の欄の案内（止まったページを「読まないページ」に足すなど）に従ってから、「点検を始める」を押してください。続きから点検します。',
    STOPPED_BY_SERVICE_REQUEST_LIMIT: serviceLimitNextStepOf('点検を始める'),
  },
  /** Run の状態（`RUN_STATUSES`）。 */
  runStatuses: {
    COMPLETE: null,
    PARTIAL: '最後まで終えられなかった理由は、この欄と、HTML レポートの各ページにあります。理由ごとの「次にできること」を見てください。',
    FAILED: 'この欄の理由を確かめ、直してから、もう一度始めてください。',
    ABORTED_BY_SAFETY: `${SAFETY_STOP_NEXT_STEP_TEXT}直した後は、「新しく始める」を選んで「点検を始める」を押してください。`,
  },
  /** 監査のジョブの終わり方（`WORKER_OUTCOME_KINDS`）。説明が手順を含むものは `null`。 */
  endKinds: {
    RAN: null,
    RUN_ACTIVE: null,
    VERSION_MISMATCH: null,
    RUN_DIRECTORY_UNAVAILABLE:
      '結果を書き出すフォルダ（設定のファイルで決めた出力先）に書き込めるかを確かめてから、もう一度始めてください。空きの容量、書き込みの権限、ほかのプログラムが開いていないかを見てください。',
    RESUME_UNAVAILABLE:
      '同じサイトの、ほかの点検（コマンドで始めたものを含む）が動いていないかを確かめてから、もう一度始めてください。続けて起きるときは、「新しく始める」を選んで「点検を始める」を押してください。',
  },
  /**
   * Run の全体に付く理由（`IncompleteReasonCode` のうち、Run の理由に入るもの。閉じた一覧は `catalog-coverage.ts`）。ページごとの理由は HTML レポートに出す。
   */
  runReasons: {
    MAX_PAGES_REACHED: `残りのページも点検するには、サイトの画面の「点検の負荷」でページの上限を上げてから、もう一度始めてください${LIMIT_CHANGE_RESTARTS_TEXT}。`,
    MAX_DEPTH_REACHED: 'もっと深いページも点検するには、設定のファイルで、リンクをたどる深さの上限を上げてから、もう一度始めてください。',
    MAX_RUNTIME_REACHED:
      `残りのページは、「点検を始める」を押すと、続きから点検します。1 回で長く点検するには、${RAISE_RUNTIME_LIMIT_TEXT}${LIMIT_CHANGE_RESTARTS_TEXT}。`,
    RUN_INTERRUPTED: '続きを点検するには、「点検を始める」を押してください。',
    SITE_UNAVAILABLE: 'サイトがまた開けるようになったことを確かめてから、「点検を始める」を押してください。続きから点検します。',
    AUTH_SESSION_LOST: 'ログインが切れたページを、ログインの設定の「読まないページ」に足すと、次からそのページを読みません。続きは、「点検を始める」を押してください。',
    SERVICE_REQUEST_LIMIT_REACHED: serviceLimitNextStepOf('点検を始める'),
    SAFETY_VIOLATION_ABORT: SAFETY_STOP_NEXT_STEP_TEXT,
    PREFLIGHT_FAILED: preflightNextStepOf('点検を始める'),
    CHECKPOINT_WRITE_FAILED: '結果を書き出すフォルダに書き込めるか（空きの容量、書き込みの権限）を確かめてから、「点検を始める」を押してください。続きから点検します。',
    RUN_DIRECTORY_UNAVAILABLE: '結果を書き出すフォルダに書き込めるか（空きの容量、書き込みの権限）を確かめてから、もう一度始めてください。',
  },
  /** 発見のジョブの終わり方（`DISCOVERY_END_REASONS`）。説明が手順を含むものは `null`。 */
  discoveryEndReasons: {
    COMPLETED: null,
    MAX_PAGES_REACHED: '残りの画面も読むには、サイトの画面の「点検の負荷」でページの上限を上げてから、もう一度「操作さがしを始める」を押してください。',
    MAX_RUNTIME_REACHED: `残りの画面も読むには、${RAISE_RUNTIME_LIMIT_TEXT}。上げてから、もう一度「操作さがしを始める」を押してください。`,
    STOPPED: null,
    AUTH_SESSION_LOST: null,
    SERVICE_REQUEST_LIMIT_REACHED: serviceLimitNextStepOf('操作さがしを始める'),
    SITE_UNAVAILABLE: null,
    SAFETY_VIOLATION: SAFETY_STOP_NEXT_STEP_TEXT,
    PREFLIGHT_FAILED: preflightNextStepOf('操作さがしを始める'),
  },
  /** READ の確かめのジョブの終わり方（`READ_CHECK_END_REASONS`）。説明が手順を含むものは `null`。 */
  readCheckEndReasons: {
    COMPLETED: null,
    MAX_RUNTIME_REACHED: `残りの確かめも行うには、${RAISE_RUNTIME_LIMIT_TEXT}。上げてから、もう一度「見るだけの確かめを始める」を押してください。`,
    STOPPED: null,
    AUTH_SESSION_LOST: null,
    SERVICE_REQUEST_LIMIT_REACHED: serviceLimitNextStepOf('見るだけの確かめを始める'),
    SITE_UNAVAILABLE: null,
    SAFETY_VIOLATION: SAFETY_STOP_NEXT_STEP_TEXT,
    PREFLIGHT_FAILED: preflightNextStepOf('見るだけの確かめを始める'),
  },
  /** 入口の確かめのジョブの終わり方（`ENTRY_CHECK_END_REASONS`）。止めたものと読んだものは `null`。 */
  entryCheckEndReasons: {
    READ: null,
    LEFT_ALLOWED_ORIGINS:
      `開始のアドレスと、点検してよいサイトのアドレスが正しいかを確かめてください。ログインの画面がほかのサイト（外のログインのサービス）にある形には、まだ対応していません。ログインの設定は、サイトの画面の${ADVANCED_SETTINGS_REF_TEXT}から作ってください。`,
    // MI-8（設計書 4.9）: 認証の設定の画面は「詳しい設定」から開く（MI-3）。
    // PL-4: ボタンの名前は、サイトの画面と同じ語（`RECHECK_ENTRY_ACTION_TEXT`）。
    READ_FAILED: `少し時間をおいて、もう一度「${RECHECK_ENTRY_ACTION_TEXT}」を押してください。続けて読めないときは、ログインの設定を、サイトの画面の${ADVANCED_SETTINGS_REF_TEXT}から作ってください。`,
    NAVIGATION_FAILED: `サイトが開けるかと、開始のアドレスが正しいかを確かめてから、もう一度「${RECHECK_ENTRY_ACTION_TEXT}」を押してください。`,
    // PL-3: ボタンの名前は、サイトの画面と同じ語（RECHECK_ENTRY_ACTION_TEXT）。
    PREFLIGHT_FAILED: preflightNextStepOf(RECHECK_ENTRY_ACTION_TEXT),
    STOPPED: null,
    SAFETY_VIOLATION: `安全の決まりに反する動きがあったため、この結果は使えません。ログインの設定は、サイトの画面の${ADVANCED_SETTINGS_REF_TEXT}から作ってください。`,
  },
} as const);

/**
 * T44e（Task 44 の設計書 P2-4）: 書き込みのジョブが送る前の確かめで送らずに止めた（`PRECHECK_FAILED`）ときの、具体的な理由（`action-run.json` の
 * `precheckDetail`。一覧は `src/control/actions/action-contracts.ts` の `PRECHECK_FAILURE_DETAILS`）ごとの説明と次にできること。網羅は画面の側の
 * `apps/local-ui/src/display/catalog-coverage.ts` で型で確かめる。
 */
export const PRECHECK_FAILURE_DETAIL_DESCRIPTIONS = deepFreeze({
  STOPPED: {
    description: '止める合図（書き込みの OK の取り消し、書き込みの手順の変更、止める操作）を受けたため、送らずに止めました。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SESSION_LOST: {
    description: '書き込みの画面で、ログインが切れていました。送っていません。',
    action: 'ログインできるか（ログインの設定と、テスト用のサイトのアカウント）を確かめてから、もう一度始めてください。',
  },
  PAGE_UNAVAILABLE: {
    description: '書き込みの画面を読めませんでした（読み込みに失敗した、サイトが誤りの応答を返した、欄の値を読めない）。送っていません。',
    action: 'テスト用のサイトで書き込みの画面が開けるかを確かめてから、もう一度始めてください。',
  },
  CANDIDATE_CHANGED: {
    description: '書き込みの画面の操作が、チェックしたときの操作と合いませんでした（画面が変わった）。送っていません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  PRIOR_VALUES_EMPTY: {
    description: '更新の前に読んだ画面で、BeakSight の印を入れた欄がすべて空でした（値が入る前の画面を読んだとみなしました）。送っていません。',
    action: '少し時間をおいて、もう一度始めてください。続けて起きるときは、テスト用のサイトで、更新するデータの値を確かめてください。',
  },
  KNOWN_KEPT_VALUE_MISMATCH: {
    description:
      '保つ欄の値が、作ったデータの一覧にある値（BeakSight が新しく登録や更新で送った値）と違いました。BeakSight の外で値が変わったデータや、結果が分からなかった更新の後のデータは、違う値を上書きしないために更新しません。送っていません。',
    action: 'テスト用のサイトで、更新するデータの値を確かめてください。新しく登録する書き込みで新しいデータを作ると、そのデータは更新できます。',
  },
  PRIOR_VALUE_UNUSABLE: {
    description: '更新の前の値を、記録や答え合わせに使えませんでした（長すぎる、チェックしたときの値の種類に変えられない）。送っていません。',
    action: 'テスト用のサイトで、更新するデータの値を確かめてください。',
  },
  PRIOR_VALUE_CHANGED: {
    description:
      '書き込みの画面の値が、更新の前に読んだ値と違いました（開き直した画面か、押す直前の読み直し）。ページが値を変えたか、ほかの人がデータを変えた可能性があります。送っていません。',
    action: '少し時間をおいて、もう一度始めてください。続けて起きるときは、テスト用のサイトで、更新するデータと画面の動きを確かめてください。',
  },
  FORM_NOT_READY: {
    description: '入力の前の確かめ、値の入力、押す操作のどれかに失敗しました。送っていません。',
    action: '書き込みの画面が、チェックしたときと同じかを確かめてから、もう一度始めてください。',
  },
  UNEXPECTED_REQUEST: {
    description: '値を入れた後に、チェックしたときの送信のほかの通信が出たため、押しませんでした。',
    action: 'ページが入力の値を別の通信で送る作りでないかを、テスト用のサイトで確かめてください。',
  },
  RECHECK_REFUSED: {
    description: '送る直前の確かめ直しで、この画面のチェックが外れていました（チェックを外した、サイトの設定が変わった、など）。送っていません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  AUDIT_STAGE_STOPPED: {
    description: 'ブラウザに残るログインの印がなくなったか、ログインのときに通ってよい外のサイトへの通信の回数が上限に届いたため、送りませんでした。',
    action: 'ログインしている状態と、ログインの設定の通信の回数の上限を確かめてから、もう一度始めてください。',
  },
  PREFLIGHT_FAILED: {
    description: '始める前の確認（ブラウザの起動など）に失敗しました。送っていません。',
    action: `ブラウザ（Chromium）を起動できるか、出力先のフォルダに書けるかを確かめてから、もう一度始めてください。${PREFLIGHT_EXTERNAL_LAUNCH_BLOCK_TEXT}`,
  },
  // PL-6a（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1 の「事前の確かめ」）: form の登録を送る前の答え合わせ。
  VALUE_ALREADY_PRESENT: {
    description: 'この値はもうサイトにあるので、書き込みの結果を確かめられません。送る前の答え合わせで、作る値がもうサイトの画面に見えていました。送っていません。',
    action: '入れる値の決まりが、毎回同じ値を作る形になっていないかを確かめてください。答え合わせの画面（一覧や検索の画面）が、探した文字をそのまま画面に出していないかも、テスト用のサイトで確かめてください。',
  },
  // PL-F（安全のレビュー PL-REV の Minor 3）: 止める振る舞いは変えず、文をやさしくした。
  VERIFICATION_READ_UNAVAILABLE: {
    description: 'サイトの一覧を読めなかったので、書き込みませんでした。',
    action: '少し待ってから、もう一度始めてください。',
  },
  // LU-10（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.6）: 一覧の行から開く更新で送らずに止めたとき。画面の文は LU-13 でまとめる（ここは最低限の文）。
  ROW_NOT_UNIQUE: {
    description: '更新できませんでした（作った行が、一覧の最初のページに 1 つだけ見つかりませんでした）。送っていません。',
    action: 'テスト用のサイトの一覧で、作ったデータが最初のページに 1 つだけ出ているかを確かめてください。',
  },
  OPENER_NOT_FOUND: {
    description: '更新できませんでした（作った行に、編集のボタンが見つかりませんでした）。送っていません。',
    action: '操作さがしをやり直してから、もう一度始めてください。',
  },
  OPENER_UNNAMED: {
    description: 'この画面の更新は自動で扱えません（編集のボタンに名前がありません）。送っていません。',
    action: 'この画面の更新は、BeakSight では行えません。',
  },
  OPENER_DELETE_LIKE: {
    description: '更新できませんでした（編集のボタンが、削除のボタンに見えました）。押していません。送っていません。',
    action: '操作さがしをやり直してから、もう一度始めてください。',
  },
  PRIOR_VALUES_NOT_ACCEPTED: {
    description: '更新できませんでした（更新の前の値を、安全の確かめに渡せませんでした）。送っていません。',
    action: '少し時間をおいて、もう一度始めてください。',
  },
  TARGET_RECORD_UNUSABLE: {
    description: '更新できませんでした（更新するデータの番号の形が使えませんでした）。送っていません。',
    action: '新しく登録する書き込みで新しいデータを作ってから、もう一度始めてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/** T44e: ジョブの画面の「終わり方と理由」の欄の文言。 */
export const LOCAL_UI_JOB_END_TEXT = deepFreeze({
  heading: '終わり方と理由',
  executionEnd: '最後の実行の終わり方',
  reasons: '点検の回の理由',
  endReason: '終わり方',
  nextStep: '次にできること',
  /** ページごとの理由の置き場所（引数は、一部未完了・失敗・監査しなかったページの数。`formatCount` の結果）。 */
  pageReasons: (partialText: string, failedText: string, skippedText: string): string =>
    `終えられなかったページ（一部未完了 ${partialText}、失敗 ${failedText}、点検しなかった ${skippedText}）の理由は、HTML レポートの各ページにあります。`,
} as const);

/** ローカルの管理画面の、監査の開始・進み具合・実行履歴・成果物の文言（設計書 4.8）。 */
export const LOCAL_UI_AUDIT_TEXT = deepFreeze({
  pages: {
    jobs: '作業の履歴',
    startAudit: '点検を始める',
  },
  profileList: {
    startAudit: '点検を始める',
    lastRunNone: 'まだ点検していません',
    lastRunDetail: '詳細',
  },
  start: {
    // PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 3 章の 1、2 章の判断 3）: 要点のパネルの、1 回押すと何が起きるかの文（主のボタンが始めるもの
    // ごと。決めるのは画面のサーバの `primaryStart`）。ログインのしかたの案内は、続けて `LOCAL_UI_AUTH_TEXT.start` の文を出す。
    whatHappens: {
      STAGE_CHAIN: 'サイトのページを見て回り、操作できる所を探します。読むだけで、書き込みはしません。',
      AUDIT_ONLY: 'サイトのページを見て回ります。読むだけで、書き込みはしません。',
    },
    /** OP-G（指示書の 5）: チェックした画面があるときの、まとめて実行の文（「読むだけ」は、チェックがないときだけ）。 */
    whatHappensWithWrites: 'サイトのページを見て回り、操作できる所を探します。チェックした画面では、テスト用のデータを登録・更新します。そのほかは見るだけです。',
    /** WSO: チェックした画面があるときだけ出す、点検する画面の 2 択（既定は「サイトの全部の画面」）。 */
    pageScope: {
      legend: '点検する画面',
      all: 'サイトの全部の画面',
      checkedOnly: 'チェックした画面だけ（早く終わります）',
    },
    /**
     * PL-3（4 章の 4）: 前回が最後まで終わらなかったときだけ出す一文（始め方の選択は詳しい内容。`foldedHeading` はたたんだ区画の見出し
     * `LOCAL_UI_TEXT.advancedSettings.summary`）。RS5（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` の D10）: 続きは、止まったステップから。
     */
    resumeNote: (foldedHeading: string): string =>
      `前回の点検は、最後まで終わっていません。止まったところの続きから進めます。最初からやり直すときは、「${foldedHeading}」の「始め方」で選んでください。`,
    // PL-3: 詳しい内容の、まとめて実行のステップの並びの見出し。
    stagesLabel: '行うステップ（この順）',
    // MI-3 の D（MI-5 の報告による設計者の判断）: 書き込みのモードのプロファイルで監査を始めるときだけ出す一文（監査は読み取りだけ）。
    readOnlyInWriteMode: 'この点検は見るだけで行います（書き込みは送りません）。',
    // T44d（Task 44 の設計書 P2-1）: 間隔と上限は、プロファイルの画面の「監査の負荷」で変えられる。PL-3: 設定のファイルの置き場所の話は出さない
    // （変えられないときの案内は、サイトの画面の「点検の負荷」の欄が出す）。
    configNote: 'この画面では変えられません。読むページの数と間隔は、サイトの画面の「点検の負荷」で変えます。',
    startUrl: '開始のアドレス',
    maxPages: 'ページの上限',
    maxRuntime: '時間の上限',
    minNavigationInterval: 'ページの読み込みの間隔',
    modeLegend: '始め方',
    resume: '前回の続きから再開する',
    // RS5（D10）: 2 択のまま、続きの意味を「止まったステップの続きから」に広げた。
    resumeHint: '止まったところの続きから進めます。終わったところは、やり直しません。',
    startNew: '新しく始める',
    startNewHint: '止まったところがあっても、続きからではなく、最初から始めます。',
    submit: '点検を始める',
    submitting: '開始しています…',
    cannotStartHeading: 'このサイトでは、点検を始められません',
    rejectedHeading: '点検を始められませんでした',
  },
  jobs: {
    caption: '作業（新しい順）',
    empty: 'まだ作業はありません。「点検するサイト」の一覧の「点検を始める」から始めます。',
  },
  job: {
    summaryHeading: '作業',
    state: '作業の状態',
    profileId: 'サイト',
    startMode: '始め方',
    runId: '点検の回',
    runStatus: '点検の回の状態',
    endKind: '終わり方',
    exitCode: '終了コード',
    failureReason: '失敗・中断の理由',
    createdAt: '開始を頼んだ日時',
    startedAt: '始まった日時',
    finishedAt: '終わりの日時',
    stopRequestedAt: '停止を頼んだ日時',
    none: 'なし',
    progressHeading: '進み具合',
    pagesProgressLabel: '点検を終えたページの割合（ページの上限に対して）',
    /**
     * DPROG: 操作さがし（と見るだけの確かめ）の段の進み具合の欄（点検の連鎖が動いている間の点検の画面と、その段の作業の画面）。`stage` は段の呼び名
     * （`auditJobKindDisplay`）。数は画面の語で、確かめた画面・見つけた画面・経過だけ。
     */
    stageProgressHeading: (stage: string): string => `進み具合（${stage}）`,
    screensFinished: '確かめた画面',
    screensDiscovered: '見つけた画面',
    /**
     * DSEED2: まとめて実行の連鎖の操作さがしの、見つけた画面の数の分け方（進み具合の欄と見積もりの 1 行で共用。数はワーカーが数えたまま。`totalText` は
     * 見つけた画面の数）。
     */
    screensDiscoveredSplit: (totalText: string, fromAuditText: string, newText: string): string =>
      `${totalText}（点検から引き継いだ ${fromAuditText}・新しく見つけた ${newText}）`,
    screensProgressLabel:'確かめた画面の割合（見つけた画面に対して）',
    /** RCA-8（検索の確かめの設計書 2.3）: 見るだけの確かめの段の進み具合の欄の語（数は検索の確かめの組。全部の数は始める前に決まり、増えない）。 */
    searchesFinished: '確かめた検索',
    searchesTotal: '全部の検索',
    searchesProgressLabel: '確かめた検索の割合（全部の検索に対して）',
    noticeHeading: '知らせ',
    /** T44d（Task 44 の設計書 P2-3）: ジョブの画面の大きい止めるボタン（`target` は止める対象の呼び名。`AUDIT_JOB_STOP_TARGET_NAMES`）。 */
    stop: (target: string): string => `${target}を止める`,
    forceStop: '強制的に止める',
    forceStopHint: (waitText: string): string => `止める要求から ${waitText} たっても止まらないため、強制的に止められます。`,
    stopRejectedHeading: '止められませんでした',
    /**
     * DEF-146: 止める要求の Server Function の呼び出しが例外で終わった（通信の誤り、入力の検証の誤り）、または結果の形でない値で終わったときの理由
     * （ジョブの管理には届いていない）。
     */
    stopRequestFailed:
      '画面のサーバとのやりとりで誤りが起きたため、止める操作を届けられませんでした。画面のサーバが動いているかを、BeakSight を起動した黒い画面（コンソール）で確かめてから、もう一度止めてください。',
    artifactsHeading: 'できたファイル',
    /** D436（13 章の 11）: 点検の作業がその Run を書いている間の、できたファイルの代わりの 1 行（作業の画面とサイトの画面）。 */
    artifactsPending: 'できたファイルは、点検が終わると出ます。',
    openReport: 'HTML レポートを開く',
    downloadRunJson: 'run.json をダウンロードする',
    downloadAuditJson: 'audit.json をダウンロードする',
    downloadBundle: 'ChatGPT に渡すまとめファイル（ZIP）をダウンロードする',
    /** AUD-1d: まとめファイルを分けたときの、リンクの文言（引数は書式にかけた全部の数と、この番号）。 */
    downloadBundlePart: (partCount: string, partNumber: string): string =>
      `ChatGPT に渡すまとめファイル（ZIP。全 ${partCount} 個のうち ${partNumber} 個目）をダウンロードする`,
    /** DLALL: 「できたファイル」の一覧の全部を、一覧の順に 1 つずつダウンロードするボタンと、押した後の 1 行（引数は書式にかけた数）。 */
    downloadAll: 'まとめてダウンロードする',
    downloadAllStarted: (countText: string): string => `${countText} 個のファイルのダウンロードを始めました`,
  },
  /**
   * DEF-146: 題と確定のボタンは、止める対象の呼び名（ジョブの種類ごと。`AUDIT_JOB_STOP_TARGET_NAMES`）を入れる。取り消しは「止めずに戻る」（前の「やめる」は、
   * 確定の「止める」と読み違えた）。T44d: 本文は、ジョブの種類ごとの `AUDIT_JOB_STOP_DIALOG_BODIES`。
   */
  stopDialog: {
    title: (target: string): string => `${target}を止めますか`,
    confirm: (target: string): string => `${target}を止める`,
    cancel: '止めずに戻る',
  },
  forceStopDialog: {
    title: (target: string): string => `${target}を強制的に止めますか`,
    confirm: (target: string): string => `${target}を強制的に止める`,
    cancel: '止めずに戻る',
  },
  /** 成果物の Server Routes が、許可の一覧の外や、ないファイルに返す本文（404）。 */
  artifactNotFound: 'このファイルはありません。',
} as const);

/**
 * PL-2（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 3 章の 1・5、13 章の 10・11・13）: 作業の画面の要点（結果の 1 行、待つ間の進み具合、
 * 主のボタン）と、作業の一覧の 3 つの列。結果の種類と主のボタンの種類は、画面のサーバ（`apps/local-ui/src/server/audit-job-functions.ts` の `jobSummaryOf`）が
 * 決める。書き漏れと余分は `apps/local-ui/src/display/catalog-coverage.ts` で確かめる。`target` は作業の呼び名（`AUDIT_JOB_STOP_TARGET_NAMES`）。
 */
/**
 * RCA-8（検索の確かめの設計書 2.4）: 検索の確かめの結果の文言（作業の画面の要点と、プロファイルの詳細の要点の 1 行。材料は `src/discovery/search-check-results.ts`）。
 * 欄の名前・URL・値は出さない。数は `formatInteger` で整えた文字。
 */
export const SEARCH_CHECK_RESULT_TEXT = deepFreeze({
  /**
   * ためした数と、問題があった数の 1 行（誤りがなければ、問題がなかったこと）。REV-RCA の M-2: 操作さがしの誤りは混ぜない（`exploration`）。「画面が開けません
   * でした」は、起きたことの `NOT_OPENED` だけに使う。
   */
  summary: (triedText: string, errorCount: number, errorText: string): string => (errorCount === 0
    ? `検索を ${triedText} 通りためしました。問題はありませんでした。`
    : `検索を ${triedText} 通りためしました。${errorText} 通りで問題がありました。`),
  /** REV-RCA の M-2: 操作さがしの中で、サイトの誤りが返った操作の数の 1 行（検索の数とは別）。 */
  exploration: (errorText: string): string => `操作さがしの中で、${errorText} か所の操作にサイトが誤りを返しました。`,
  heading: '問題があった検索',
  explorationHeading: '操作さがしでサイトが誤りを返した操作',
  unnamedScreen: '名前のない画面',
  /** 見るだけの確かめの組の試し方。 */
  how: {
    BASELINE: '何も入れずに検索したとき',
    TEXT_EMPTY: '何も入れずに検索したとき',
    TEXT_HALF_WIDTH: '半角の文字を入れて検索したとき',
    TEXT_FULL_WIDTH: '全角の文字を入れて検索したとき',
    OPTION: (numberText: string): string => `選択肢の ${numberText} 番目を選んで検索したとき`,
    CHECK: 'チェックを入れて検索したとき',
  },
  /** 操作さがしのきっかけ。 */
  discovery: {
    PRESS: '操作さがしでボタンを押したとき',
    OPTION: '操作さがしで選択肢を選んだとき',
    TYPED: '操作さがしで文字を入れたとき',
  },
  happened: {
    SERVER_ERROR: 'サイトが誤りを返しました。',
    NOT_OPENED: '画面が開けませんでした。',
    LOGIN_BOUNCE: 'ログインの画面に戻されました。',
  },
  /** 一覧の 1 行（画面の名前、どう試したか、起きたこと）。 */
  item: (screen: string, how: string, happened: string): string => `${screen}：${how}、${happened}`,
});

export const LOCAL_UI_JOB_SUMMARY_TEXT = deepFreeze({
  /** 動いている間の結果の 1 行（止めている間は、種類ごとの `AUDIT_JOB_STOP_REQUESTED_TEXTS`）。 */
  active: {
    STARTING: (target: string): string => `${target}を始めています。`,
    RUNNING: (target: string): string => `${target}をしています。`,
    AWAITING_LOGIN: '開いたブラウザで、ログインしてください。',
  },
  /**
   * OP-G2（OP-G の指示書の 6）: まとめて実行の連鎖が動いている間に、点検の画面にとどまって出す結果の 1 行（今の段。鍵は `JOB_SUMMARY_CHAIN_STAGES`。`NEXT` は
   * 段と段の間）。
   */
  chainStage: {
    AUDIT: '点検をしています。',
    DISCOVERY: '点検の続きで、操作さがしをしています。',
    READ_CHECK: '点検の続きで、見るだけの確かめをしています。',
    WRITE_CREATE: 'チェックした画面で登録しています。',
    WRITE_UPDATE: 'チェックした画面で更新しています。',
    NEXT: '点検の続きを始めています。',
  },
  /**
   * D436（13 章の 11 の「まとめの段」）: 点検が全ページの作業を終えた後の、終わりの処理の間。`summary` は結果の 1 行（まとめて実行の点検の段でも同じ）、
   * `step` は見積もりの行の代わりの今の段（鍵は `RunFinishingStep`）、`bundleParts` は 2 つ目の段に添える部の数（数は `formatInteger`）。
   */
  finishing: {
    summary: 'ページの点検は終わりました。結果をまとめています。',
    step: {
      RECORD: '結果の記録を書いています（1 / 2）。',
      REPORT: '報告とまとめファイルを作っています（2 / 2）。',
    },
    bundleParts: (writtenText: string, totalText: string): string => `まとめファイル ${writtenText} / ${totalText} 個`,
  },
  /** WSO: 「チェックした画面だけ」の点検の作業の画面の要点の 1 行。 */
  checkedScreensOnly: 'この点検は、チェックした画面だけを見ます。',
  /** 終わった後の結果の 1 行。 */
  finished: {
    AUDIT_COMPLETE: '点検が終わりました。最後まで見ました。',
    AUDIT_PARTIAL: '点検が終わりました。一部のページは見られませんでした。',
    ENTRY_CHECK_LOGIN_PAGE: 'サイトの下調べが終わりました。ログインの画面が見つかりました。',
    ENTRY_CHECK_READ: 'サイトの下調べが終わりました。はじめのページを見られました。',
    ENTRY_CHECK_NEEDS_SETUP: 'サイトの下調べが終わりました。ログインのしかたを、BeakSight だけでは決められませんでした。',
    ENTRY_CHECK_NOT_READ: 'サイトの下調べで、はじめのページを見られませんでした。',
    LOGIN_CHECK_SUCCEEDED: 'ログインできました。',
    DISCOVERY_FINISHED: '操作さがしが終わりました。',
    READ_CHECK_FINISHED: '見るだけの確かめが終わりました。',
    WRITE_VERIFIED: '書き込みが終わりました。サイトに入ったことを確かめました。',
    WRITE_PARTIAL: '書き込みを送りましたが、入ったかを最後まで確かめられませんでした。',
    WRITE_UNKNOWN: '送ったかどうか分かりません。テスト用のサイトでデータがあるか確かめてください。',
    WRITE_NOT_SENT: '書き込みを送らずに止めました。',
    WRITE_PENDING: '書き込みの結果を待っています。',
    SAFETY_VIOLATION: '安全のため止めました。送ってはいけない送信を見つけました。',
    SESSION_LOST: '途中でログインが切れたので、止まりました。',
    FAILED: '作業がうまくいきませんでした。',
    INTERRUPTED: '作業が途中で止まりました。',
  },
  /**
   * PL-R（設計書 14 章、13 章の 13。PL-2 の持ち越し）: 点検が最後まで終わり、報告を作る時に書いた小さなまとめ（`report-summary.json`）を読めたときの結果の 1 行
   * （`finished.AUDIT_COMPLETE` の代わり。問題はサイトの問題の数で、安全の記録は入れない。`countText` は `formatInteger`）。
   */
  auditCompleteWithProblems: (countText: string): string => `点検が終わりました。問題が ${countText} 件見つかりました。`,
  auditCompleteWithoutProblems: '点検が終わりました。問題は見つかりませんでした。',
  /** 主のボタンの語（ほかの画面と同じ語は、その画面のカタログを使う）。 */
  openResult: '結果を見る',
  /**
   * 点検（DEF-195: 操作さがしも）を待つ間の進み具合と、終わるまでの見積もり（13 章の 11。DEF-192: 分母は見つけたページの数（上限まで）。見つけたページが
   * 増えうるので「長くても」とは言わない。分は切り上げ）。
   */
  progressEstimate: (pagesText: string, pagesTotalText: string, minutesText: string): string =>
    `読んだページ ${pagesText} / ${pagesTotalText}。あと 約 ${minutesText} 分`,
  /** DPROG: 操作さがしの見積もりの 1 行（画面の語。見つけた画面は確かめるたびに増えうるので、延びることを言う。分は切り上げ）。 */
  stageProgressEstimate: (screensText: string, screensTotalText: string, minutesText: string): string =>
    `確かめた画面 ${screensText} / 見つけた画面 ${screensTotalText}。あと 約 ${minutesText} 分（新しい画面が見つかると延びます）`,
  /** RCA-8（検索の確かめの設計書 2.3）: 見るだけの確かめの見積もりの 1 行（全部の数は増えないので、延びるとは言わない。分は切り上げ）。 */
  searchProgressEstimate: (searchesText: string, searchesTotalText: string, minutesText: string): string =>
    `確かめた検索 ${searchesText} / 全部 ${searchesTotalText}。あと 約 ${minutesText} 分`,
  /** 動いている間の、画面が新しくなることと、閉じても続くこと（読み直しの間隔は書かない）。 */
  autoRefresh: (target: string): string => `この画面は自動で新しくなります。閉じても${target}は続きます。`,
  /** 確かめきれなかった所があるとき（`details` はたたんだ区画の見出し。`LOCAL_UI_TEXT.advancedSettings.summary`）。 */
  incomplete: (details: string): string => `確かめきれなかった所があります。くわしくは、下の「${details}」を開いて見てください。`,
  /** ログインが切れたこと（OP-3: 要点にはアドレスを出さない。切れたページのアドレスは詳しい内容の「ログイン」の欄）。 */
  sessionLostPage: 'ページを見ている途中で、ログインが切れました。',
  /** 行の登録が要るとき（`details` はたたんだ区画の見出し）。自動の登録の理由があれば、その次にすることを続けて出す。 */
  registrationNeeded: (details: string): string => `ログインの設定に足りない送信があります。下の「${details}」の表で、行を選んで登録してください。`,
  /** 作業の一覧の 3 つの列（何の作業か・いつ・結果）。 */
  listColumns: {
    what: '何の作業か',
    when: 'いつ',
    result: '結果',
  },
} as const);

/**
 * ジョブの詳細の、発見と READ の確かめのジョブの監査の段の数（T37a。Task 37 の設計書 3.1。成果物の `authentication`。`run.json` と同じ形）の文言。
 * ログインの段の要約（`LOCAL_UI_LOGIN_STAGE_TEXT`）と並べて出す。数だけで、URL・値は出さない。
 */
export const LOCAL_UI_AUDIT_STAGE_TEXT = deepFreeze({
  heading: 'ログインした後の通信の数',
  body: 'ログインした後に画面を見る間に、外のサイト（ログインのときに通ってよいサイト）へ出た通信の数です。残すのは数だけです（アドレス・本文・値は残しません）。',
  registeredReadRequestsAllowed: '通した、登録した見るだけの呼び出し',
  tokenRefreshBlocked: '止めた、ログインの合い札の取り直し',
  otherNonReadBlocked: '止めた、そのほかの見るだけでない送信',
  serviceUnauthorizedResponses: '外のサイトが、ログインしている状態を受け付けなかった返事',
  serviceRequestLimitReached: '外のサイトへの通信の上限',
  /** DEF-141: 1 分あたりの上限で、次の読み込みの前に待った回数と時間の合計。 */
  serviceRequestPacingWaits: '外のサイトへの通信の、1 分あたりの上限で待った回数',
  serviceRequestPacingWaitMs: '外のサイトへの通信の、1 分あたりの上限で待った時間',
  limitReached: '届きました',
  limitNotReached: '届いていません',
  /** 上限に届いたときの説明。 */
  limitReachedNote:
    '外のサイトへの通信の、点検の 1 回あたりの上限に届いたため、残りの画面は読んでいません。上限はログインの設定で決まります。時間を置いてから、もう一度始めてください。',
} as const);

/**
 * DEF-144: 発見と READ の確かめのジョブが安全の違反で止まったときの、違反の中身（成果物 `discovery.json`・`read-evidence.json` の `safetyViolation`）の表示。
 * 違反の種類のコードと文は英数字のまま出す（`run.json` と同じ値）。段の表示は `JOB_SAFETY_VIOLATION_STAGE_LABELS`。
 */
export const LOCAL_UI_SAFETY_VIOLATION_TEXT = deepFreeze({
  heading: '安全のために止めた理由',
  body: '安全の決まりに反することが起きたため、作業を止めました。残すのは、起きたことの種類と場所だけです（本文・アドレスの ? の後ろの値・ブラウザに残るログインの印・ログインの合い札は残しません）。',
  stage: '起きたとき',
  pagePath: 'ページのアドレスの後ろ',
  pressedWords: '押していたボタンの語',
  pressedNoWords: '（語のないボタン）',
  pressedIdentity: '押していた操作の記号',
  count: '違反の数',
  recordTruncated: '安全の記録は、上限に届いたため一部が欠けています（数は全体の数です）。',
  tableCaption: '違反の一覧',
  columns: { code: '起きたこと', message: 'くわしい内容', method: '通信の種類', origin: 'サイトのアドレス', path: 'アドレスの後ろ' },
  noRequest: '（通信なし）',
  noOrigin: '（サイトのアドレスなし）',
  /**
   * PL-W: 違反の記号（`code`。英大文字の識別子）の代わりに出す、起きたことの名前。記号の頭の語で分ける（分け方は画面の側の
   * `apps/local-ui/src/display/labels.ts` の `safetyViolationCodeLabel`）。記号そのものは画面に出さない。
   */
  codeFamilies: {
    CDP: 'ブラウザへの指示がうまくいきませんでした',
    GUARD: 'BeakSight の送信の見張りが、うまく動きませんでした',
    HTTP: '通信を止める処理が、うまくいきませんでした',
    WEBSOCKET: 'つないだままやりとりする接続の扱いが、うまくいきませんでした',
    INTERACTION: 'ボタンを押す試しの後片付けが、うまくいきませんでした',
    REDIRECT: 'ページの移り先をたどれませんでした',
    EGRESS: '外への通信の見張りが、うまく動きませんでした',
    WORKER: 'ページの中の別のプログラムの見張りが、うまく動きませんでした',
    EXTERNAL_SCHEME: '外部のアプリへ移るボタンを見分けられませんでした',
    OTHER: '安全の守りの中で、思わぬことが起きました',
  },
  /** 一覧に載せなかった違反の数（`countText` は `formatCount` の結果で、単位「件」を含む。MI-F3: 後ろに「件」を重ねない）。 */
  omittedText: (countText: string): string => `一覧に載せなかった違反が ${countText}あります。`,
} as const);

/**
 * DEF-144（設計書 `2026-10-20-beaksight-probe-external-scheme-design.md` 2.3）: 発見のジョブの、外部のアプリへ移るボタンの扱い（成果物の
 * `externalSchemeProbes`）の表示。
 */
export const LOCAL_UI_EXTERNAL_SCHEME_PROBE_TEXT = deepFreeze({
  heading: '外部のアプリへ移るボタン',
  body: 'メールや電話など、外部のアプリへ移るボタンは押しません。押してから分かったときは、安全のため画面を閉じ、その画面を 1 回だけ読み込み直して残りのボタンを確かめます。',
  notPressed: '外部のアプリへ移るので押さなかったボタン',
  reloadedPages: '残りのボタンを確かめるために読み込み直した画面',
} as const);

/**
 * T44c（Task 44 の設計書 P1-4。設計者の判断）: 監査のジョブの、ページの未完了の理由ごとのページ数（`run.json` の `pageIncompleteReasonCounts`）の表示。理由の
 * 説明は `describeIncompleteReasonOf`、次にできることは `nextStepOfIncompleteReasonOf`（PIR: 点検の範囲の外へ移った読み込みの失敗は別の文）。
 */
export const LOCAL_UI_PAGE_INCOMPLETE_REASON_TEXT = deepFreeze({
  heading: '確かめきれなかったページの理由',
  body: '点検したページのうち、一部を確かめきれなかったページの数を、理由ごとに示します。くわしくはレポートのページの欄を見てください。',
  tableCaption: '理由ごとのページ数',
  columns: { reason: '理由', pages: 'ページ数', nextStep: '次にできること' },
  /** PIR: ページの数の欄の、そのページのアドレスの全部を開いて見るたたみの見出し（アドレスを持たない前の書き手の Run には出さない）。 */
  pageUrls: 'ページのアドレス',
} as const);

/** DEF-144: 違反が起きた段（`JobSafetyViolationStage`）の表示。 */
export const JOB_SAFETY_VIOLATION_STAGE_LABELS = deepFreeze({
  CONTEXT_OPEN: 'ブラウザの画面を開く間',
  PAGE_LOAD: '画面を開いて読むところ',
  SUBMISSION_PROBE: '画面を読み込んで見ている間',
  CONTEXT_CLOSE: '送らずに様子を見るためにボタンを押している間',
} as const satisfies Record<JobSafetyViolationStage, string>);

/** FM2d: まとめて実行の、各段のジョブの画面で次にできることを確かめる案内（止めた理由の多くに共通）。 */
const STAGE_CHAIN_SEE_STAGE_TEXT = '止まったステップの作業の様子を開き、その画面の「次にできること」を確かめてください。';

/** PL-3: まとめて実行を始め直す操作の文（開始の画面の主のボタン「点検を始める」）。 */
const STAGE_CHAIN_RESTART_TEXT = `もう一度「${LOCAL_UI_AUDIT_TEXT.start.submit}」を押してください。`;

/**
 * RS5（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` の D10）: もう一度始めると、止まったステップの続きから進む旨（判定は `chainStartPointOf`。
 * 安全の違反と、途中でサイトの設定が変わったときは続けない）。
 */
const STAGE_CHAIN_CONTINUE_TEXT = `${STAGE_CHAIN_RESTART_TEXT}止まったステップの続きから進みます。`;

/**
 * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の画面の文言。ジョブの詳細の連鎖の欄（`detail`）、
 * 止めた理由ごとの次にできること（`stopReasons`。`CHAIN_STOP_REASONS`）。PL-3（設計書 `2026-10-26-beaksight-plain-ui-design.md` 2 章の判断 3）: 開始の画面の
 * 「まとめて実行する」の欄（前の `start`）はなくした（主のボタン「点検を始める」が、まとめて実行を始める。文言は `LOCAL_UI_AUDIT_TEXT.start`）。状態と理由のラベルと色は、表示カタログ（`catalog.ts`。FM2R の Minor 3）。
 * 段の種類の名前は、ジョブの種類の表示（`AUDIT_JOB_KIND_CATALOG`）を使う（ここに書かない）。網羅は画面の側の `catalog-coverage.ts` で型で確かめる。
 */
export const LOCAL_UI_STAGE_CHAIN_TEXT = deepFreeze({
  detail: {
    heading: 'まとめて実行',
    state: '状態',
    stages: 'ステップ',
    /** OP-3: 要点のパネルの中の、止まった理由の 1 行（`label` は止めた理由の表示）。 */
    stopReasonLine: (label: string): string => `止まった理由: ${label}`,
    thisStage: 'この作業',
    openStage: '作業の様子を見る',
    /** FM2R の Minor 1: この画面が止まった段のジョブで、止めた理由がこの画面の終わり方と同じとき（理由と次にできることを繰り返さない）。 */
    stoppedHere: 'まとめて実行は、このステップで止まりました。次にできることは、この画面の欄にあります。',
    // OP-3（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D12）: 「まとめて実行をやめる」のボタンと、その結果の文はなくした（止めるのは、要点の
    // 「点検を止める」の 1 つ）。
  },
  // FM2R の Minor 3: 連鎖の状態・段の状態・止めた理由のラベルと色は、表示カタログ（`STAGE_CHAIN_STATE_CATALOG` など。`catalog.ts`）。ここは次にできることの文。
  stopReasons: {
    USER_STOPPED: { nextStep: STAGE_CHAIN_CONTINUE_TEXT },
    SAFETY_VIOLATION: { nextStep: SAFETY_STOP_NEXT_STEP_TEXT },
    SESSION_LOST: { nextStep: `${STAGE_CHAIN_SEE_STAGE_TEXT}ログインの欄の案内に従ってから、${STAGE_CHAIN_CONTINUE_TEXT}` },
    SITE_UNAVAILABLE: { nextStep: `サイトが応答するようになったことを確かめてから、${STAGE_CHAIN_CONTINUE_TEXT}` },
    SERVICE_REQUEST_LIMIT_REACHED: { nextStep: serviceLimitNextStepOf(LOCAL_UI_AUDIT_TEXT.start.submit) },
    STAGE_FAILED: { nextStep: `${STAGE_CHAIN_SEE_STAGE_TEXT}直してから、${STAGE_CHAIN_CONTINUE_TEXT}` },
    // RS5: 設定が変わった後は、続けずに点検のステップから始める（`chainStartPointOf` の改訂の比べ）。
    PROFILE_REVISION_CHANGED: {
      nextStep: `まとめて実行は、始めたときのサイトの設定に結びついています。変更を確かめてから、${STAGE_CHAIN_RESTART_TEXT}設定が変わったので、点検のステップから始め直します。`,
    },
    NEXT_STAGE_REJECTED: {
      nextStep: `画面のサーバが終わる途中か、使用中の印を失った可能性があります。画面のサーバを確かめてから、${STAGE_CHAIN_CONTINUE_TEXT}`,
    },
    // OP-2: 結果が分からない画面の後は、残りの登録・更新をしない（作ったデータが残っているかもしれない）。RS5（D8）: 同じ連なりの続きでは、その画面に送らず、
    // 残りの画面を続ける。どの画面かは、サイトの画面の一覧の行に出る（`LOCAL_UI_WRITE_SCREENS_TEXT.lastResult` の送ったか分からない 1 行）。
    WRITE_RESULT_UNKNOWN: {
      nextStep: `送ったかどうか分からない画面があります。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」の一覧でその画面を見て、テスト用のサイトにデータがあるか確かめてください。この点検の続きでは、その画面に送りません。`,
    },
    // OP-F: 試せなかった画面には、何も送っていない。行の様子は、サイトの画面の一覧に出る。
    WRITE_NOT_TRIED: {
      nextStep: `試せなかった画面には、何も送っていません。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」の一覧で、その画面の様子を確かめてください。`,
    },
  },
} as const);
