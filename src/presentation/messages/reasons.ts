/**
 * 共通の理由の説明と、次にできること（未完了・止めた通信・BeakSight の止めとの関係・Interaction の理由）。HTML の報告・CLI・画面が共に使う。
 * - 理由の `detail`（Interaction では `reasonDetail`）は、英数字の技術的な詳細として、表示面がエスケープしてそのまま示す（ここでは訳さない）。
 * - Interaction の lifecycle の理由のコード（`InteractionLifecycleReasonCode`）は表示しないので、説明を持たない（RC18 の M8）。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import type { BeakSightBlockRelationReason } from '../../core/beaksight-block-relation.js';
import type { IncompleteReasonCode } from '../../core/contracts.js';
import { isOutsideAuditScopeNavigation } from '../../core/contracts.js';
import type { BLOCKED_REQUEST_REASONS, InteractionReasonCode } from '../../core/evidence-types.js';
import { deepFreeze } from '../../core/immutable.js';

/**
 * BN-c: 指摘と BeakSight の遮断の関係の理由のコード（`BEAKSIGHT_BLOCK_RELATION_REASONS`）ごとの、日本語の説明。HTML レポートの Finding の行が使う（バンドルの JSON は
 * コードのまま）。
 */
const BEAKSIGHT_BLOCK_RELATION_REASON_DESCRIPTIONS = deepFreeze({
  TARGET_REQUEST_BLOCKED: '指摘の対象の要求を、BeakSight が止めました。',
  TARGET_NAVIGATION_BLOCKED: '行き先のページの移動を、BeakSight が止めました。',
  MAIN_FRAME_NAVIGATION_BLOCKED: 'BeakSight が画面の移動を止めた後に、エラーの画面を測ったことが、記録から分かります。',
  MAIN_FRAME_NAVIGATION_BLOCKED_UNCONFIRMED: 'BeakSight が画面の移動を止めました。測ったのが止めた後のエラーの画面かは、記録からは分かりません（止めたのが測った後のこともあります）。',
  TARGET_REQUEST_PARTLY_BLOCKED: '指摘の対象の要求の一部を、BeakSight が止めました。',
  FETCH_FAILED_WITH_DATA_BLOCK: '同じ読み込みで、BeakSight がデータの要求（fetch・xhr）を止めました（どの呼び出しの失敗かは記録にありません）。',
  DISABLED_FEATURE: 'BeakSight が無効にした機能（SharedWorker）を、ページが呼びました。',
  SENSITIVE_KIND_BLOCKED: '同じ読み込みの間（閉じ始める前）に、この Rule の結果を変えうる種類の要求を、BeakSight が止めました。',
  APPROVED_SERVICE_UNAUTHORIZED: '同じ読み込みで、点検のために使うサービスが、ログインが要るという応答を返しました。BeakSight の側のログインの事情の見込みがあります。',
  NO_BLOCK_IN_LOAD: '結び付く読み込みの間（閉じ始める前）に、BeakSight は見える種類の要求を止めていません。',
  RULE_NOT_SENSITIVE: 'BeakSight は要求を止めましたが、この Rule の結果を変えうる種類ではありません。',
} as const satisfies Record<BeakSightBlockRelationReason, string>);

/** BN-c: 指摘と BeakSight の遮断の関係の理由の説明。 */
export const describeBeakSightBlockRelationReason = (reason: BeakSightBlockRelationReason): string =>
  BEAKSIGHT_BLOCK_RELATION_REASON_DESCRIPTIONS[reason];

/** BN-R0 の M-3: SAFETY の Finding の、止めた事象の時点の印に添える件数（引数は書式にかけた件数）。 */
export const blockedEventPhaseCountText = (count: string): string => `事象 ${count}`;

/** BN-d: CLI の要約の、BeakSight の遮断と結び付く指摘の行（ラベルと、本体から外したことの添え書き）。 */
export const BEAKSIGHT_BLOCK_RELATION_SUMMARY_TEXT = deepFreeze({
  label: 'BeakSight の遮断と結び付く指摘',
  /** 値（引数は区分の別の件数を並べた文）。 */
  value: (counts: string): string => `${counts}（ChatGPT 用バンドルの本体から外しました）`,
} as const);

/** Guard が要求を止めた理由（T35a）。 */
type BlockedRequestReason = (typeof BLOCKED_REQUEST_REASONS)[number];

/** 未完了の理由のコードごとの、日本語の説明。 */
export const INCOMPLETE_REASON_DESCRIPTIONS = deepFreeze({
  DEADLINE_EXCEEDED: 'ページの情報を集める作業が、時間内に終わりませんでした。',
  EVALUATION_FAILED: 'ページの中で情報を集める作業が、失敗しました。',
  PAGE_CLOSED: '情報を集めている途中で、ページが閉じられました。',
  NAVIGATION_FAILED: 'ページを開けませんでした。',
  DOM_READINESS_FAILED: 'ページの表示の準備ができるのを、待てませんでした。',
  SCROLL_TARGET_UNRESOLVED: 'ページの内容が画面より大きいのに、どこをスクロールすればよいか分かりませんでした。',
  SCROLL_NOT_ADVANCED: 'スクロールを求めても、スクロールの位置が進みませんでした。',
  // T44c（Task 44 の設計書 P1-4）: 理由を詳しくした（次にできることは `INCOMPLETE_REASON_NEXT_STEPS`）。DEF-207: 今の振る舞い（いちばん大きい枠 1 つを
  // たどり、たどりきれなかったときだけこの理由）に合わせた。
  INNER_SCROLL_CONTAINER_NOT_TRAVERSED:
    'この画面でいちばん大きくスクロールできるのは、画面の中にある、読み込みの後に動く別のスクロールの枠でした。BeakSight はその枠もスクロールしてたどりますが、時間内に終わらなかったか、途中で動かなくなったため、たどりきれませんでした。その枠の中は全部は確かめていません。枠の中の問題を見落としているかもしれません。',
  INNER_SCROLL_SCAN_LIMIT_REACHED: '画面の中の別にスクロールする枠を探す作業が上限に達し、そうした枠がないことを確かめられませんでした。',
  SCROLL_TARGET_UNSTABLE: 'スクロールする場所を切り替えてやり直しても、どこをスクロールすればよいか定まりませんでした。',
  POSITION_NOT_AT_ORIGIN: 'スクロールの後に、ページの先頭へ戻せませんでした。',
  LAYOUT_COMPARISON_LIMIT_REACHED: '画面の部品の重なりの確認が、比べる数の上限に達して止まりました。',
  RESOURCE_LIMIT_REACHED: '画像やファイルの読み込みの記録が、件数の上限に達しました。',
  INVALID_BROWSER_DATA: 'ブラウザから返った値が、正しくありませんでした。',
  // DEF-129。
  PAGE_NAVIGATION_LIMIT_REACHED: '画面自身や画面の中の枠の読み込み直しや移動が、決まった回数を超えたため止めました。その画面は読み切れていません。',
  // DEF-130-fix。
  PAGE_SUBRESOURCE_LIMIT_REACHED: '画面が出す画像やデータの読み込みなどの要求が、1 画面あたりの決まった数を超えたため止めました。その画面は読み切れていません。',
  // DEF-210: 通知の枠の閉じるボタンを押したら、画面が移ろうとした。
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED: 'お知らせの枠を閉じたら、別の画面へ移ろうとしました。そのため、この画面は点検していません。',
  // DEF-250 の c: 点検の途中で、画面がメールなどのアプリを開こうとしたか、別の画面に替わった。
  DOCUMENT_LEFT_DURING_AUDIT: 'この画面は、メールなどのアプリを開く動きをしたか、別の画面に替わったため、途中まで確かめました。',
  // DEF-225: 開くとファイルのダウンロードになる画面。
  DOWNLOAD_RESPONSE: 'ファイルのダウンロードになるため読めませんでした。ファイルは保存していません。',
  PREFLIGHT_FAILED: '始める前の確認に、失敗しました。',
  RUN_DIRECTORY_UNAVAILABLE: '点検の結果を置くフォルダを、作れませんでした。',
  SAFETY_INVARIANT_VIOLATION: '安全の決まりに反する動きを、記録しました。',
  SAFETY_LEDGER_TRUNCATED: '安全の記録が上限に達し、一部を記録できませんでした。',
  UNHANDLED_FAILURE: '想定していない失敗が、起きました。',
  MAX_PAGES_REACHED: 'ページ数の上限に達しました。',
  MAX_DEPTH_REACHED: 'リンクの深さの上限に達しました。',
  MAX_RUNTIME_REACHED: '時間の上限に達しました。',
  REQUIRED_ARTIFACT_INVALID: 'できたファイルのうち必ず要るものが、決まった形に合いませんでした。',
  EXECUTION_INCOMPLETE: '点検が、最後まで終わりませんでした。',
  REQUIRED_WORK_SKIPPED: '必要な確認の一部を、行いませんでした。',
  REQUIRED_WORK_BLOCKED: '必要な確認の一部を、安全のために止めました。',
  REQUIRED_WORK_TIMED_OUT: '必要な確認の一部が、時間切れになりました。',
  REQUIRED_WORK_NOT_OBSERVED: '必要な確認の一部で、結果を見届けられませんでした。',
  REQUIRED_WORK_NOT_VERIFIED: '必要な確認の一部で、結果を確かめられませんでした。',
  REQUIRED_WORK_FAILED: '必要な確認の一部が、失敗しました。',
  COLLECTOR_INCOMPLETE: 'ページの情報を集める作業の一部が、終わりませんでした。',
  RULE_EVALUATION_FAILED: 'チェック項目の判定が、失敗しました。',
  PAGE_CRASHED: 'ページを表示するブラウザのプログラムが、止まりました。',
  SAFETY_VIOLATION_ABORT: '安全の決まりに反する動きを見つけたため、それより後の点検を始めませんでした。',
  CHECKPOINT_WRITE_FAILED: '再開のための途中の保存を書けなかったため、それより後の点検を始めませんでした。',
  RUN_INTERRUPTED: '止める指示（Ctrl+C など）を受けたため、それより後の点検を始めませんでした。',
  SITE_UNAVAILABLE: 'サイトが応答しないため、それより後の点検を始めませんでした。',
  AUTH_SESSION_LOST: 'ログインが切れたため、そのページを点検せず、それより後の点検を始めませんでした。',
  // T35a（Task 35 の設計書 3.4）: 承認したサービスの Origin への要求の上限。
  SERVICE_REQUEST_LIMIT_REACHED: 'ログインのときに通ってよい外のサイトへの要求が、上限（1 分あたりか、1 回の点検あたり）に届きました。そのため、その要求を止めたか、それより後の点検を始めませんでした。',
  // L0（設計書 `2026-11-09-beaksight-remove-limits-design.md` 5 の 1）: 進みの見張りが段を終えた（画面の文は 1 文）。
  STAGE_UNRESPONSIVE: '画面がしばらく全く反応しなくなったため、その作業をそこまでの記録で終えました。',
  STAGE_NEVER_QUIET: '画面の動きが止まらず作業が進まなくなったため、その作業をそこまでの記録で終えました。',
  // DUP: 表示の中身が点検した画面と同じなので、スマートフォンの幅を点検しなかった。
  SAME_CONTENT_AS_EARLIER_PAGE: '点検した画面と同じ内容なので、この幅の点検を省きました。',
  // 同じ型の画面は 1 件だけ詳しく点検する: 同じ型の見本を詳しく点検したので、スマートフォンの幅を点検しなかった。
  SAME_TEMPLATE_AS_EARLIER_PAGE: '同じ型の画面を詳しく点検したので、この幅の点検を省きました。',
} as const satisfies Record<IncompleteReasonCode, string>);

/**
 * Guard が要求を止めた理由（`src/core/evidence-types.ts` の `BLOCKED_REQUEST_REASONS`）ごとの、日本語の説明（T35a。Task 35 の設計書 3.2、3.4）。
 */
export const BLOCKED_REQUEST_REASON_DESCRIPTIONS = deepFreeze({
  NON_READ_METHOD: '読み取りでない送信（GET と HEAD のほか）を止めました。',
  SERVICE_REQUEST_LIMIT_REACHED: '承認したサービスの Origin への要求の上限（1 分あたりか、1 回の Run あたり）に届いたため、止めました。',
  // T35R-fix（T35R の C-1）: 幅の走査と Interaction の読み込みでは、承認したサービスの Origin へ送らない。
  SERVICE_ORIGIN_REVISIT: '幅の走査と操作の確かめの読み込みでは、承認したサービスの Origin（API など）へ送りません（API の読み取りは Desktop と Mobile の最初の読み込みだけです）。',
  // DEF-129: ページ自身の読み込み直しや移動の回数の上限。
  PAGE_NAVIGATION_LIMIT_REACHED: '画面自身や画面の中の枠（iframe）の読み込み直しや移動が、決まった回数を超えたため、止めました（その画面は読み切れていません）。',
  // DEF-130-fix: 1 画面の読み込みあたりの、ページが出す文書でない要求の数の上限。
  PAGE_SUBRESOURCE_LIMIT_REACHED: '画面が出す画像やデータの読み込みなどの要求が、1 画面あたりの決まった数を超えたため、止めました（その画面は読み切れていません）。',
  // AS-a: 監査の段の送信の扱い（削除のほかは通す）で、1 回の読み込みで通す数の上限。
  AUDIT_SEND_OVER_LIMIT: '画面が出す書き込みの送信が、1 回の読み込みで通す決まった数を超えたため、止めました。',
  // T44R の I-1: 閉じる前にページを離れた後の、画面が出す要求の上限と、離れた後の画面の読み込み。
  PAGE_LEAVE_REQUEST_LIMIT_REACHED: '閉じる前に画面を離れた後に、画面が出す要求が決まった数を超えたか、画面を読み込み直そうとしたため、止めました（その画面の読み取りは、離れる前に終わっています）。',
  // DEF-210: 通知の枠の閉じるボタンを押す間の決まり。
  NOTIFICATION_DISMISSAL_RESTRICTED: '通知の枠を閉じるボタンを押した間に、画面が別の画面へ移ろうとしたか、送ってはいけない送信をしようとしたため、止めました。',
  // REV-EV4: 横にスクロールする欄でキーを試す間の決まり。
  SCROLL_KEY_PRESS_RESTRICTED: '点検のためにキーを押した間に、画面が別の画面へ移ろうとしたか、窓を開くボタンを押した間に送信が出たため、止めました。',
} as const satisfies Record<BlockedRequestReason, string>);

/**
 * T44R2 の M-7: Guard が要求を止めた理由の説明（止めた要求の理由でなければ `null`）。HTML レポートの Safety の事象の一覧の、止めた要求の行の理由の欄が使う
 * （表示はこの 1 か所）。
 */
export const describeBlockedRequestReason = (reason: string): string | null =>
  Object.hasOwn(BLOCKED_REQUEST_REASON_DESCRIPTIONS, reason)
    ? BLOCKED_REQUEST_REASON_DESCRIPTIONS[reason as BlockedRequestReason]
    : null;

/** 未完了の理由のコードの、日本語の説明。 */
export const describeIncompleteReason = (code: IncompleteReasonCode): string => INCOMPLETE_REASON_DESCRIPTIONS[code];

/**
 * OP-G2（OP-G の指示書の 7）: 理由の詳しい内容のある所（点検の結果の報告の、末尾の記録の段。段の名前は表示カタログの `REPORT_SECTION_CATALOG.RECORD`）。前はファイルの
 * 名前（`run.json`・`page.json`）を書いていたが、この文は報告の本文と画面に出るので、利用者に分かる所の名前にした（ファイルの名前は記録の段にある）。
 */
const REPORT_RECORD_PLACE_TEXT = '点検の結果の報告の終わりにある「記録」';

/** T44h の判断 (1): BeakSight の不具合と見られる理由の、次にできること。 */
// T44R2 の M-11: 宛先は「BeakSight の開発者」（BeakSight はローカルの道具で、窓口の仕組みはない）。
const REPORT_DEFECT_NEXT_STEP_TEXT =
  `もう一度点検してください。続けて起きるときは、BeakSight の不具合と見られます。${REPORT_RECORD_PLACE_TEXT}の、理由の詳しい内容を添えて、BeakSight の開発者に知らせてください。`;

/** T44h の判断 (1): 安全の違反で止まったときの、レポートの次にできること（画面の文は `SAFETY_STOP_NEXT_STEP_TEXT`）。 */
const SAFETY_STOP_REPORT_NEXT_STEP_TEXT = `${REPORT_RECORD_PLACE_TEXT}の、安全の技術の記録で、違反の中身を確かめてください。原因を直すまで、同じ設定で点検し直さないでください。`;

/** T44h の判断 (1): 確かめきれなかった部分を、人が確かめる手順。 */
const MANUAL_PAGE_CHECK_TEXT = 'そのページをブラウザで開き、確かめきれなかった部分を手で確かめてください';

/** T44h の判断 (1): もう一度監査して、続けて起きるときは手で確かめる手順（`cause` は起きやすい場面）。 */
const retryThenManualOf = (cause: string): string => `${cause}もう一度点検してください。続けて起きるときは、${MANUAL_PAGE_CHECK_TEXT}。`;

/** T44h の判断 (1): 出力先のフォルダを確かめる手順（`then` は、その後にすること）。 */
const outputFolderNextStepOf = (then: string): string =>
  `出力先（設定のファイルの output.directory）のフォルダに書けるか（空きの容量、権限、ほかのプログラムが開いていないか）を確かめてから、${then}。`;

/**
 * EL-12（設計書 `2026-10-24-beaksight-external-launch-block-design.md` 3.2・3.5）: 始める前の確認の項目 `EXTERNAL_LAUNCH_BLOCK`（起動の部品の自己検査の
 * 不合格。閉じた理由 `EXTERNAL_LAUNCH_BLOCK_UNAVAILABLE`）で止まったときの、次にできることに足す文。理由の詳細（`detail`）は技術的な詳細として示す。
 */
/**
 * EL-F（設計書 `2026-10-24-beaksight-external-launch-block-design.md`。EL-R の M2）: Chromium の起動の部品が、既定の Context の頁に置く「BeakSight の内部の窓」
 * の文（`src/browser/chromium-launch.ts` の `BEAKSIGHT_INTERNAL_WINDOW_URL`。headed で最小化して残る窓）。HTML の特別な文字を含めない（そのまま頁に埋める）。
 */
export const BEAKSIGHT_INTERNAL_WINDOW_TEXT = deepFreeze({
  title: 'BeakSight の内部の窓',
  body: 'BeakSight の内部の窓です（外部のアプリを開かせない設定の確かめに使いました）。どこへも通信しません。監査の間は、この窓を閉じないでください。',
} as const);

export const PREFLIGHT_EXTERNAL_LAUNCH_BLOCK_TEXT =
  'メールや電話などの外のアプリを開かせないブラウザ（Chromium）の設定が、このパソコンで効かなかったこともあります（パソコンの管理の設定が上書きしている場合など）。そのときは、パソコンの管理者に確かめてください。';

/**
 * T44c（Task 44 の設計書 P1-4）: 未完了の理由ごとの、利用者が次にできることの文（理由の説明 `INCOMPLETE_REASON_DESCRIPTIONS` の後に出す）。
 * T44h の判断 (1)（設計書の履歴の「T44h の測りとユーザーの判断」の行）: すべての理由のコード（ページの理由と、Run の閉じた一覧の外の理由）に足した。網羅は型
 * （`satisfies Record<IncompleteReasonCode, string>`）で確かめる。CLI でも作る HTML レポートの文なので、画面の操作の名前は書かない（画面の文は
 * `LOCAL_UI_JOB_NEXT_STEPS.runReasons`。画面は、そこに載せていない理由にこの文を使う）。
 */
export const INCOMPLETE_REASON_NEXT_STEPS = deepFreeze({
  DEADLINE_EXCEEDED: retryThenManualOf('読み込みの遅い画面で起きます。サイトが混んでいない時間に、'),
  EVALUATION_FAILED: retryThenManualOf('画面の中のプログラムが、情報を集めるのを妨げることがあります。'),
  PAGE_CLOSED: retryThenManualOf('画面が自分で閉じる作りのことがあります。'),
  NAVIGATION_FAILED: 'そのページのアドレスをブラウザで開けるか、サイトが応答しているかを確かめてから、もう一度点検してください。',
  // T44R2 の I-7: この理由は、読み込みの落ち着きの待ちが PARTIAL のときに付く（`page-auditor.ts`）。LZ-1: 期限（`crawl.resourceSettlingTimeoutMs`）は今は
  // 使わないので、その期限を長くする案内は消した。
  DOM_READINESS_FAILED: 'サイトが応答しているかを確かめてから、もう一度点検してください。',
  SCROLL_TARGET_UNRESOLVED: 'ページの下の方は、確かめきれていないことがあります。そのページをブラウザで開き、下までスクロールして手で確かめてください。',
  SCROLL_NOT_ADVANCED: 'スクロールを止める作り（スクロールの固定など）の画面で起きます。そのページをブラウザで開き、下までスクロールして手で確かめてください。',
  INNER_SCROLL_CONTAINER_NOT_TRAVERSED:
    'その枠の中に確かめたい内容があれば、ブラウザで画面を開き、その枠をスクロールして手で確かめてください。',
  INNER_SCROLL_SCAN_LIMIT_REACHED: '部品の多い画面で起きます。画面の中に別にスクロールする枠があれば、ブラウザで画面を開き、その枠をスクロールして手で確かめてください。',
  SCROLL_TARGET_UNSTABLE: '読み込みの後に形が変わる画面で起きます。そのページをブラウザで開き、表示が落ち着いてから、スクロールして手で確かめてください。',
  POSITION_NOT_AT_ORIGIN: 'スクロールした後の先頭の表示は、確かめきれていないことがあります。そのページをブラウザで開き、先頭の表示を手で確かめてください。',
  LAYOUT_COMPARISON_LIMIT_REACHED: '部品の多い画面では、重なりの問題の一部を見落としていることがあります。重なりが気になる場所は、ブラウザで画面を開いて手で確かめてください。',
  RESOURCE_LIMIT_REACHED: '読み込みの多い画面では、表示の速さの問題の一部を見落としていることがあります。読み込みの量は、ブラウザの開発者ツールで確かめてください。',
  INVALID_BROWSER_DATA: REPORT_DEFECT_NEXT_STEP_TEXT,
  PAGE_NAVIGATION_LIMIT_REACHED:
    '画面が自分で読み込み直しや移動を繰り返す作りです。そのページをブラウザで開き、表示が落ち着くかを確かめてください。ログインして点検するときは、そのページをログインの設定の「読まないページ」に足すと、次から読みません。',
  PAGE_SUBRESOURCE_LIMIT_REACHED: '画面が多くの画像やデータを読み込む作りです。そのページをブラウザで開き、表示の内容を手で確かめてください。',
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED: 'そのページをブラウザで開き、お知らせの枠を閉じてから、表示の内容を手で確かめてください。',
  DOCUMENT_LEFT_DURING_AUDIT: 'そのページをブラウザで開いて、表示の内容を手で確かめてください。',
  DOWNLOAD_RESPONSE: 'ファイルの中身を確かめたいときは、そのページをブラウザで開いて、手で確かめてください。',
  PREFLIGHT_FAILED: `ブラウザ（Chromium）を起動できるか、出力先のフォルダに書けるかを確かめてから、もう一度監査してください。${PREFLIGHT_EXTERNAL_LAUNCH_BLOCK_TEXT}`,
  RUN_DIRECTORY_UNAVAILABLE: outputFolderNextStepOf('もう一度監査してください'),
  SAFETY_INVARIANT_VIOLATION: SAFETY_STOP_REPORT_NEXT_STEP_TEXT,
  SAFETY_LEDGER_TRUNCATED:
    '止めた要求が多すぎる画面があります。安全の記録で止めた要求の多いページを確かめ、範囲を狭めて（ログインして点検するときは「読まないページ」に足すなど）、もう一度点検してください。',
  UNHANDLED_FAILURE: REPORT_DEFECT_NEXT_STEP_TEXT,
  MAX_PAGES_REACHED: '残りのページも監査するには、設定のファイルのページの上限（crawl.maxPages）を上げてから、もう一度監査してください。',
  MAX_DEPTH_REACHED: 'もっと深いページも監査するには、設定のファイルのリンクの深さの上限（crawl.maxDepth）を上げてから、もう一度監査してください。',
  MAX_RUNTIME_REACHED: '残りのページは、続きから再開すると監査します。1 回で長く監査するには、設定のファイルの時間の上限（crawl.maxRuntimeMs）を上げてください。',
  REQUIRED_ARTIFACT_INVALID: `この点検の回でできたファイルの一部は使えません。${REPORT_DEFECT_NEXT_STEP_TEXT}`,
  EXECUTION_INCOMPLETE: '点検を始めなかったページがあります。終わり方の理由（時間の上限、止める指示など）を確かめ、続きから再開するか、もう一度点検してください。',
  REQUIRED_WORK_SKIPPED: `行わなかった確認は、ページの理由の詳しい内容で分かります。要るときは、${MANUAL_PAGE_CHECK_TEXT}。`,
  REQUIRED_WORK_BLOCKED: `安全のために止めた確認です（BeakSight は送信を伴う操作をしません）。要るときは、${MANUAL_PAGE_CHECK_TEXT}。`,
  REQUIRED_WORK_TIMED_OUT: retryThenManualOf('読み込みの遅い画面で起きます。サイトが混んでいない時間に、'),
  REQUIRED_WORK_NOT_OBSERVED: `結果が画面に出なかった確認です。要るときは、${MANUAL_PAGE_CHECK_TEXT}。`,
  REQUIRED_WORK_NOT_VERIFIED: `結果を確かめられなかった確認です。要るときは、${MANUAL_PAGE_CHECK_TEXT}。`,
  REQUIRED_WORK_FAILED: retryThenManualOf(''),
  COLLECTOR_INCOMPLETE: retryThenManualOf('欠けた確認は、理由の詳しい内容（段階と理由）で分かります。'),
  RULE_EVALUATION_FAILED: REPORT_DEFECT_NEXT_STEP_TEXT,
  PAGE_CRASHED: retryThenManualOf('画面が重いか、記憶域が足りないことがあります。ほかのプログラムを閉じてから、'),
  SAFETY_VIOLATION_ABORT: SAFETY_STOP_REPORT_NEXT_STEP_TEXT,
  CHECKPOINT_WRITE_FAILED: outputFolderNextStepOf('続きから再開してください'),
  RUN_INTERRUPTED: '残りのページは、続きから再開すると監査します。',
  SITE_UNAVAILABLE: 'サイトが応答するようになったことを確かめてから、続きから再開してください。',
  AUTH_SESSION_LOST:
    'ログインの状態が切れたページのパスを、認証の設定の「読まないパス」に足すと、次から読みません。残りのページは、続きから再開すると監査します。',
  SERVICE_REQUEST_LIMIT_REACHED: 'ログインの設定にある、ログインのときに通ってよい外のサイトへの要求の上限を見直してから、続きから再開してください。',
  // L0: 進みの見張りが段を終えた。
  STAGE_UNRESPONSIVE: retryThenManualOf('画面のプログラムが止まっていることがあります。'),
  STAGE_NEVER_QUIET: `動き続ける画面（時計や動きのある表示など）で起きます。要るときは、${MANUAL_PAGE_CHECK_TEXT}。`,
  SAME_CONTENT_AS_EARLIER_PAGE: 'することはありません。同じ内容の画面の点検の結果を見てください。',
  SAME_TEMPLATE_AS_EARLIER_PAGE: 'することはありません。同じ型の画面の点検の結果を見てください。この型の画面を全部詳しく見たいときは、似た画面の読み方を「全部読む」にして点検してください。',
} as const satisfies Record<IncompleteReasonCode, string>);

/** T44c: 未完了の理由のコードの、次にできること（T44h の判断 (1) から、すべての理由にある）。 */
export const nextStepOfIncompleteReason = (code: IncompleteReasonCode): string => INCOMPLETE_REASON_NEXT_STEPS[code];

/**
 * PIR: 点検の範囲の外へ移ったので点検しなかった読み込みの失敗（`isOutsideAuditScopeNavigation`。コードは `NAVIGATION_FAILED` で、detail が鍵）の、理由の説明と
 * 次にできること。範囲の外は、点検してよいサイトの外のほか、読まないページや危険な語のアドレスも含む。
 */
const OUTSIDE_AUDIT_SCOPE_NAVIGATION_TEXT = deepFreeze({
  description: '点検の範囲の外へ移るページなので、点検しませんでした。',
  nextStep:
    '移る先は、点検してよいサイトの外か、読まないページなどです。移る先も点検したいときは、そのページをブラウザで開いて移る先を確かめ、点検してよいサイトのアドレスに入っているかを見直してください。',
} as const);

/** PIR: 未完了の理由（コードと detail）の説明。点検の範囲の外へ移った読み込みの失敗は別の文、ほかはコードの文（`describeIncompleteReason`）。 */
export const describeIncompleteReasonOf = (reason: { readonly code: IncompleteReasonCode; readonly detail?: string | null }): string =>
  isOutsideAuditScopeNavigation(reason) ? OUTSIDE_AUDIT_SCOPE_NAVIGATION_TEXT.description : describeIncompleteReason(reason.code);

/** PIR: 未完了の理由（コードと detail）の次にできること。点検の範囲の外へ移った読み込みの失敗は別の文、ほかはコードの文。 */
export const nextStepOfIncompleteReasonOf = (reason: { readonly code: IncompleteReasonCode; readonly detail?: string | null }): string =>
  isOutsideAuditScopeNavigation(reason) ? OUTSIDE_AUDIT_SCOPE_NAVIGATION_TEXT.nextStep : nextStepOfIncompleteReason(reason.code);

/**
 * SD-1（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.3）: 削除に関する操作なので押さなかった理由（`DESTRUCTIVE_ACTION_SKIPPED`）の文。Interaction の
 * 理由の説明と、発見の probe の理由の表示（`src/presentation/catalog.ts`）が同じ文を使う。
 */
export const DESTRUCTIVE_ACTION_SKIPPED_TEXT = '消す・取り消すなどのボタンなので、押しませんでした';

/** AIW（ユーザーの判断 2026-11-20）: AI のボタンなので押さなかった理由（`AI_ACTION_SKIPPED`）の文。Interaction の理由の説明と、発見の probe の理由の表示が同じ文を使う。 */
export const AI_ACTION_SKIPPED_TEXT = 'AI を動かすボタンなので、押しませんでした';

/**
 * Interaction の理由のコードごとの、日本語の説明（Task 19 の前の整理の設計書 5.1.2 の「表示」。C18o）。
 * コードの一覧と、status ごとの対応は、`src/core/evidence-types.ts` の `INTERACTION_REASON_CODES`、`INTERACTION_REASON_CODES_BY_STATUS`。
 * 技術的な詳細（completeness や identityStatus の値、エラーの文言）は Evidence の `reasonDetail` にあるので、説明には書かない。
 * 「確認の期限」は、1つの操作の候補を確かめる期限。「安全のために通信を止める」は、クリックの前の Safety の凍結。
 */
export const INTERACTION_REASON_DESCRIPTIONS = deepFreeze({
  // VERIFIED
  OBSERVABLE_STATE_CHANGED: 'クリックの後に、ページの状態が変わることを観測しました。',
  // REJECTED_UNSAFE（`classifyInteractionCandidate` の除外の理由）
  SUBMISSION_CONTROL: '送信のボタンなので、操作しませんでした。',
  RESET_CONTROL: 'フォームを初期の状態に戻すボタンなので、操作しませんでした。',
  FORM_ASSOCIATED: 'フォームに属する要素なので、操作しませんでした。',
  NAVIGATION_HREF: 'ほかのページへ移動するリンクなので、操作しませんでした。',
  // OP-G2（OP-G の指示書の 7）: 報告の本文に出るので、技術の語（Origin・scheme）を使わない（コードは記録の段）。
  EXTERNAL_ACTION: 'ほかのサイトや、電話・メールなどのアプリへ移る部品なので、押しませんでした。',
  DOWNLOAD: 'ダウンロードを始める要素なので、操作しませんでした。',
  DISABLED: '無効になっている要素なので、操作しませんでした。',
  NOT_VISIBLE: '画面に表示されていない要素なので、操作しませんでした。',
  MALFORMED_CANDIDATE: '候補の記録が不正で、安全かを判断できないので、操作しませんでした。',
  // SD-1（設計書 `2026-11-16-beaksight-action-based-delete-guard-design.md` 2.3 の文）。
  DESTRUCTIVE_ACTION_SKIPPED: `${DESTRUCTIVE_ACTION_SKIPPED_TEXT}。`,
  // AIW: 名前に AI の語があるボタン。
  AI_ACTION_SKIPPED: `${AI_ACTION_SKIPPED_TEXT}。`,
  // B4: 認証つきの Run の確定の操作と切り替え。
  COMMIT_ACTION_SKIPPED: '保存・公開・送信などのボタンなので、押しませんでした。',
  TOGGLE_ACTION_SKIPPED: '設定などを切り替える部品なので、押しませんでした。',
  // BLOCKED_BY_SAFETY
  // `SAFETY_FREEZE_BLOCKED`: 凍結の後の、通信・移動・ポップアップ・ダウンロード・WebSocket の遮断と、外部スキームへの移動の試み
  // （`isolated-auditor.ts` の `hasFreezeEvent`）。ページのスクリプトによる外部スキームへの移動は止められないので、そのことを隠さない
  // （Task 19 の前の整理の設計書 4.2、4.2.1。RC18 の M1）。
  SAFETY_FREEZE_BLOCKED:
    '安全のために通信を止めた後で、ページが、通信、ほかのページへの移動、ポップアップ、ダウンロード、外部のアプリ（電話やメールなど）を開く移動のどれかを試みました。外部のアプリを開く移動のほかは、遮断しました。外部のアプリを開く移動は、止められなかったおそれがあります。',
  // `OWNER_CLOSE_SAFETY_FAILURE`（`isolated-auditor.ts` の `cleanupViolation`）: 後片付けで違反を記録したとき。違反は、閉じる処理の失敗（いつも）と、
  // 最初の不調（期限切れ・閉じ終わったのに閉じた状態にならない）の後に Guard が違反を記録したこと（方針の外の通過。方針で通した送信は数えない。B-03）。
  // その後に、環境が閉じた場合だけ、このコードになる（閉じなければ `InteractionOwnerCleanupError`）。違反にしない不調では、結果をこのコードにしない。
  OWNER_CLOSE_SAFETY_FAILURE:
    '操作に使った画面を閉じる処理が失敗しました。または、閉じるのが遅れた間に、安全のために止めるはずの通信がサイトへ送られたおそれがあります。このことは安全の記録に残しました。画面は、その後に閉じました。',
  // NOT_VERIFIABLE: 操作用のブラウザの環境と、ページの読み込み
  SESSION_OPEN_DEADLINE: '操作用のブラウザの環境を開く途中で、確認の期限を過ぎました。',
  INITIAL_LOAD_BEFORE_LOAD: 'ページの読み込みを始める前に、確認の期限を過ぎました。',
  INITIAL_LOAD_DURING_LOAD: 'ページの読み込みの途中で、確認の期限を過ぎました。',
  INITIAL_LOAD_AFTER_LOAD: 'ページの読み込みを終えた後に、確認の期限を過ぎました。',
  INITIAL_LOAD_BEFORE_RENDER: 'ページの最初の描画が終わる前に、確認の期限を過ぎました。',
  // NOT_VERIFIABLE: 通信を止める前の下準備（スクロール、マウスを重ねる）
  SCROLL_PREPARATION_DEADLINE: 'スクロールとマウスを重ねる下準備の途中で、確認の期限を過ぎました。',
  SCROLL_PREPARATION_FAILED: 'スクロールとマウスを重ねる下準備が、失敗しました。',
  // NOT_VERIFIABLE: 通信を止めた後の、対象の探し直し、対象の要素の確認、クリック
  CANDIDATE_IDENTITY_NOT_REDISCOVERED: '探し直しても、対象の要素が見つかりませんでした。',
  CANDIDATE_IDENTITY_AMBIGUOUS: '探し直すと、対象の要素と区別できない要素が複数ありました。',
  TARGET_HANDLE_NOT_RESOLVED: '対象の要素への参照を、取れませんでした。',
  TARGET_DISCONNECTED_BEFORE_ADMISSION: '操作してよいかを判定する前に、対象の要素がページから外れました。',
  TARGET_CHANGED_DURING_EXACT_NODE_RESOLUTION: 'クリックする要素を1つに定める途中で、対象の要素が変わりました。',
  TARGET_NOT_SCROLL_PREPARED: '安全のために通信を止める前に、対象の要素を画面の中に入れられませんでした。',
  DEADLINE_BEFORE_EXACT_NODE_CLICK: '安全のために通信を止めた後、クリックを始める前に、確認の期限を過ぎました。',
  TARGET_COVERED_BY_OTHER: 'ほかの表示に覆われていて押せないので、押しませんでした。',
  TARGET_OUTSIDE_VIEWPORT: '画面の外にあり、スクロールしても見えないので、押しませんでした。',
  CLICK_TIMED_OUT: 'クリックが、期限までに終わりませんでした。',
  // NOT_VERIFIABLE: クリックの後の観測（SPEC-5: 落ち着きを待ってから 1 回だけ観測する）
  DEADLINE_DURING_POST_CONDITION_OBSERVATION: 'クリックの後の状態を観測し終える前に、確認の期限を過ぎました。',
  NO_OBSERVABLE_CHANGE: 'クリックの後に、ページの状態の変化を観測しませんでした。',
  RETAINED_IDENTITY_LOST: 'クリックの後に、対象の要素が同じ要素であることを確かめられなくなりました。',
  // L5: 進みの見張りが操作を終えた（操作さがしの 1 画面の見張りの文と同じ文）。
  STAGE_UNRESPONSIVE: '画面が反応しなくなったので、ここから先は確かめられませんでした',
  STAGE_NEVER_QUIET: '画面が動き続けて落ち着かなかったので、ここまでで確かめを終えました',
  // COV-4 の区切り 3: 入れ子の開いた状態まで押し直せなかった。
  TRAIL_NOT_REPRODUCED: '前の操作を再現できなかったので、確かめられませんでした。',
  // EXECUTION_FAILED
  EXECUTION_FAILED: '操作を確かめる処理が、途中でエラーになりました。',
  CLICK_FAILED: 'クリックが、期限切れ以外の理由で失敗しました。',
} as const satisfies Record<InteractionReasonCode, string>);

/** Interaction の理由のコードの、日本語の説明。 */
export const describeInteractionReason = (code: InteractionReasonCode): string => INTERACTION_REASON_DESCRIPTIONS[code];

/**
 * R12-U2: BeakSight では取れない情報の符号の閉じた一覧。指摘を確かめきるのに要るが、公開された画面を読むだけの監査の範囲の外にある情報で、外部のレビューが
 * 取りこぼしと区別できるように、指摘に付ける。Rule ごとの対応は `src/audit/rule-verification-basis.ts` の表（1 か所）。ChatGPT 用バンドルの指摘と README に
 * だけ出す（HTML の報告と管理画面には出さない）。
 */
export const UNAVAILABLE_INFORMATION_CODES = Object.freeze(['SUBMISSION_RESULT', 'PUBLISHING_HISTORY', 'EDITOR_SOURCE', 'MEASUREMENT_VARIANCE'] as const);
export type UnavailableInformationCode = (typeof UNAVAILABLE_INFORMATION_CODES)[number];

/** R12-U2: 符号ごとの、取れない情報と理由（技術向けの文。バンドルの README の表が使う）。 */
export const UNAVAILABLE_INFORMATION_TEXT = deepFreeze({
  SUBMISSION_RESULT: {
    information: '見るだけでない送信（申込み・登録など）の結果と、文字を入れたときの検索の結果',
    reason: '公開サイトの監査では、見るだけでない送信はしません。見るだけと確かめたフォームも、欄を空のまま押します。送信の確かめは、テスト環境の書き込みの点検で行います。',
  },
  PUBLISHING_HISTORY: {
    information: 'ページの公開・公開の停止・移動・移行の履歴',
    reason: '公開サイトの監査では、サイトの管理の画面を見ません。',
  },
  EDITOR_SOURCE: {
    information: '編集の画面での入力の書式と、部品の生成元（テンプレートなど）',
    reason: '公開サイトの監査では、サイトの管理の画面を見ず、公開された HTML だけを見ます。',
  },
  MEASUREMENT_VARIANCE: {
    information: '計測を繰り返したときの値のばらつき',
    reason: 'サイトへの負荷を抑えるため、性能は 1 回だけ測ります（指摘の文の「1 回の測り」と同じ事実です）。',
  },
} as const satisfies Record<UnavailableInformationCode, { readonly information: string; readonly reason: string }>);
