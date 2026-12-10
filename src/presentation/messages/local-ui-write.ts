/**
 * 管理画面の、書き込み（登録・更新を試せる画面・下書き・書き込みの結果・台帳・書き込みの段）の文。
 * - 利用者向けの文言の唯一の owner（UI追補設計書 第4章）の一部。使う側は、入口 `src/presentation/messages.ts` から import する。
 * - このフォルダが import してよいのは、`src/core/**` と `src/config/types.ts` と、このフォルダのほかのファイルだけ（UI追補設計書 4.1）。
 */
import { deepFreeze } from '../../core/immutable.js';
import { WRITE_SCREENS_HEADING_TEXT, RECHECK_WRITE_SCREEN_ACTION_TEXT, UNCHECK_WRITE_SCREEN_ACTION_TEXT, UPDATE_NOT_TRIABLE_ACTION_TEXT } from './common.js';
import type { ControlReasonText } from './control.js';
import { LOCAL_UI_NEXT_STEP_TEXT } from './local-ui-auth.js';

// ---------------------------------------------------------------------------------------------------------------
// シナリオの承認（ローカルの管理画面。Task 28 の設計書 4.1、4.6、4.7。T28e）
// 値の一覧と意味は `src/control/approval/`（画面へは `src/control/approval-view.ts` から公開し直す）と画面のサーバが持ち、ここは文言だけを持つ。
// 書き漏れと余分は、画面の側（`apps/local-ui/src/display/catalog-coverage.ts`）で型で確かめる。文言には、入力の値・トークン・hidden の値・
// 選択肢の label を入れない。
// ---------------------------------------------------------------------------------------------------------------

/** シナリオの下書きを拒む理由（`src/control/approval/scenario-policy.ts` の `SCENARIO_DRAFT_REJECTION_REASONS`）ごとの説明と手順。 */
export const SCENARIO_DRAFT_REJECTION_DESCRIPTIONS = deepFreeze({
  SCENARIO_INPUT_INVALID: {
    description: '書き込みの手順の中身の形が正しくありません。項目の過不足、値の形、件数と長さの上限、重複、上限と期限の最小、などです。保存していません。',
    action: '画面を読み込み直して、入力を見直してから、もう一度保存してください。',
  },
  SCENARIO_CANDIDATE_UNKNOWN: {
    description: '対象の操作の候補が、前回の操作さがしの結果にありません。保存していません。',
    action: '操作さがしをもう一度行い、今の候補から作り直してください。',
  },
  SCENARIO_CANDIDATE_NOT_WRITABLE: {
    description: '対象の操作の候補は、新しく登録か更新に分けられていません。書き込みの手順は、新しく登録か更新の候補からだけ作れます。保存していません。',
    action: '新しく登録か更新に分けられた候補を選んでください。',
  },
  SCENARIO_CANDIDATE_REQUEST_UNSUPPORTED: {
    description:
      '対象の操作の候補の送り方が、書き込みの手順で扱う形ではありません。扱えるのは、送信先と送る中身の形がある、送る通信のフォームだけです（送り方の上書きは、更新の送り方だけ）。保存していません。',
    action: 'この候補は、書き込みの手順にできません。',
  },
  SCENARIO_FIELD_SECRET_LIKE: {
    description: '秘密に見える名前（token、session、code、state、key など）の欄には、値を送りません。保存していません。',
    action: 'その欄を、送る欄から外してください。',
  },
  SCENARIO_FIELD_DANGEROUS_WORD: {
    description: '欄の名前に、危険な語（削除、取り消し、一括、無効、delete、cancel など）があります。この欄には値を送りません。保存していません。',
    action: 'その欄を、送る欄から外してください。',
  },
  // DEF-094: 名前にかかわらず、パスワードの欄とファイルの欄には値を送らない。
  SCENARIO_FIELD_TYPE_NOT_SENDABLE: {
    description: 'パスワードの欄とファイルの欄には、名前にかかわらず値を送りません。保存していません。',
    action: 'その欄を、送る欄から外してください。',
  },
  SCENARIO_CREATE_DEFAULT_VALUE_FIELD_NOT_SENT: {
    description:
      '登録の画面に、送る欄に選んでいない、見えていて操作できる選択の欄（プルダウンなど）・スライダー・色の欄があります。選ばないと、ブラウザが画面の既定の値で送るので、送る前に中身を確かめられません。保存していません。',
    action: 'その欄を、送る欄に選んでください。',
  },
  SCENARIO_FIELD_NOT_ALLOWED: {
    description:
      '値を送れるのは、対象の操作の候補の欄のうち、見えていて、使えて、変えられる欄だけです。パスワードとファイルの欄と、送り方を上書きする欄（_method）は送りません。保存していません。',
    action: '前回の操作さがしの結果で欄が変わっていないかを確かめ、送れる欄だけを選んでください。',
  },
  // T31b（Task 31 の設計書 3 章の「UPDATE の指定」）: UPDATE の指定の理由（文言の確かめは T31h）。SPEC-4: 下書きは BeakSight が一覧のチェックで作るので、
  // 手順は、チェックの案内（作り直せるもの）か、更新は試せないことの案内にした。
  SCENARIO_UPDATE_SPEC_MISSING: {
    description: '更新する書き込みの手順には、更新の指定（参照する作ったデータの一覧、アドレスの形、保つ欄）が要ります。保存していません。',
    action: UPDATE_NOT_TRIABLE_ACTION_TEXT,
  },
  SCENARIO_UPDATE_SPEC_NOT_ALLOWED: {
    description: '新しく登録する書き込みの手順は、更新の指定を持てません。保存していません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_UPDATE_TARGET_NOT_FOUND: {
    description: '作ったデータの一覧として使う書き込みの手順が、このサイトにありません。保存していません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_UPDATE_TARGET_NOT_CREATE: {
    description: '作ったデータの一覧には、この手順とは別の、新しく登録する書き込みの手順だけを使えます。保存していません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_UPDATE_PATH_MISMATCH: {
    description: 'アドレスの形の {id} に候補の画面の値を入れても、更新の画面と送信先の、両方のアドレスの後ろに同じ値で戻りません。保存していません。',
    action: UPDATE_NOT_TRIABLE_ACTION_TEXT,
  },
  SCENARIO_UPDATE_RECORD_ID_UNSAFE: {
    description: 'アドレスの形の {id} の位置の値が、データの番号として受ける形ではありません。保存していません。',
    action: UPDATE_NOT_TRIABLE_ACTION_TEXT,
  },
  // T31R-fix-1 の I-2。
  SCENARIO_UPDATE_PATH_NOT_BOUND_TO_LEDGER_ID: {
    description: 'アドレスの形の {id} の位置が、作ったデータの一覧（参照した登録の手順）での、登録したデータの番号の取り方に合いません。番号をアドレスの形から取るときは、{id} の前の区切りが同じである必要があります。番号を画面の部品から取るときは、{id} が送信先の最後の区切りである必要があります。保存していません。',
    action: '作ったデータの一覧の番号の取り方に合うアドレスの形（同じ種類のデータの番号の区切り）を選んでください。',
  },
  SCENARIO_UPDATE_FORM_HAS_SECRET_LIKE_FIELD: {
    description: '更新の画面に、秘密に見える名前の見える欄があります。値を読めないので、この画面は更新に使えません。保存していません。',
    action: 'テスト用のサイトの画面の欄を確かめてください。この画面では、更新する書き込みの手順を作れません。',
  },
  // T31e fix round 1（文言の確かめは T31h）。
  SCENARIO_UPDATE_FORM_HAS_SECRET_LIKE_STATE_FIELD: {
    description: '更新の画面に、状態を表す名前で、秘密にも見える名前の、隠れた欄か変えられない欄があります。値を読めず、更新の前と後で照らせないので、この画面は更新に使えません。保存していません。',
    action: 'テスト用のサイトの画面の欄を確かめてください。この画面では、更新する書き込みの手順を作れません。',
  },
  SCENARIO_STATE_FIELD_NOT_CHANGEABLE: {
    description: '状態の欄（有効・無効、公開、削除の印など）は、変える欄にできません（保つ欄だけにできます）。保存していません。',
    action: 'その欄を、変える欄から保つ欄に移してください。',
  },
  // T31R2-fix-1（DEF-108 の残り）。
  SCENARIO_FORM_HAS_UNREADABLE_SECRET_FIELD: {
    description: 'この画面には、秘密に見える名前の、隠れた欄か変えられない欄があります（ページが作る、なりすまし防止の値などの欄のほかに）。値を読めず、送る中身を照らせないので、この画面には書き込めません。保存していません。',
    action: 'テスト用のサイトの画面から、その欄をなくすか、名前を変えてから、操作さがしをやり直してください。',
  },
  // T31R-fix-1 の I-1。
  SCENARIO_REMOVAL_FIELD_NOT_CHANGEABLE: {
    description: '削除・取り消し・無効化・締め出しの語に当たる名前の欄（削除の印、ごみ箱、退会、ロックなど）は、変える欄にできません（保つ欄だけにできます）。保存していません。',
    action: 'その欄を、変える欄から保つ欄に移してください。',
  },
  SCENARIO_UPDATE_FIELD_ROLE_OVERLAP: {
    description: '同じ欄が、変える欄と保つ欄の両方に入っています。保存していません。',
    action: 'その欄を、どちらか一方だけに入れてください。',
  },
  SCENARIO_UPDATE_FIELD_ROLE_MISSING: {
    description: '見えていて編集できる欄は、すべて変える欄か保つ欄のどちらかにする必要があります。保存していません。',
    action: 'その欄を、変える欄か保つ欄に入れてください。',
  },
  SCENARIO_UPDATE_NO_CHANGED_FIELD: {
    description: '更新する書き込みの手順には、変える欄が 1 つ以上要ります。保存していません。',
    action: '変える欄を 1 つ以上選んでください。',
  },
  SCENARIO_READ_CHECK_NOT_FOUND: {
    description: '照らす見るだけの確かめが、このサイトにありません。保存していません。',
    action: '画面を読み込み直して、今の見るだけの確かめから選び直してください。',
  },
  SCENARIO_READ_CHECK_CANCELED: {
    description: '照らす見るだけの確かめは、削除されています。保存していません。',
    action: '画面を読み込み直して、今の見るだけの確かめから選び直してください。',
  },
  SCENARIO_READ_CHECK_REVISION_MISMATCH: {
    description: '照らす見るだけの確かめが、この画面を開いた後に変わりました。保存していません。',
    action: '画面を読み込み直して、もう一度選び直してください。',
  },
  // T30a（Task 30 の設計書 3 章の「検証の指定」）: 検証の指定の理由。
  SCENARIO_VERIFICATION_PARAMETER_UNKNOWN: {
    description: '答え合わせの見るだけの確かめで、BeakSight が作った値に結び付けた送る値が、その見るだけの確かめの今の中身にありません。保存していません。',
    action: '見るだけの確かめの送る値の名前を確かめて、結び付けを直してから、もう一度保存してください。',
  },
  SCENARIO_VERIFICATION_FIELD_NOT_SENT: {
    description: '答え合わせの見るだけの確かめの結び付けか、あるはずのものに使った欄が、書き込みの手順の送る欄にありません（BeakSight が作った値がありません）。保存していません。',
    action: '送る欄に加えるか、答え合わせの見るだけの確かめの欄を直してから、もう一度保存してください。',
  },
  SCENARIO_LIMIT_ABOVE_DEFAULT: {
    description: '上限が、既定の件数を超えています。書き込みの手順の上限は、既定以下だけにできます。保存していません。',
    action: '上限を、欄の説明にある既定以下にしてください。',
  },
  // T37d fix round 1: 書き込みの照合の READ に、画面の path を読む定義は使わない。
  SCENARIO_VERIFICATION_READ_CHECK_PAGE_TARGET: {
    description: '答え合わせに選んだ見るだけの確かめは、画面を読むものです。書き込みの答え合わせには、見るだけの操作の候補を読むものだけを使えます。保存していません。',
    action: '答え合わせには、候補を読む見るだけの確かめを選んでください。',
  },
  // T38b（Task 38 の設計書 3.2）: API で送るシナリオの下書き。
  SCENARIO_API_CANDIDATE_NOT_API: {
    description: '対象の操作の候補は、送らずに観察した送り方が、画面を通さない送信の登録・更新ではないか、観察の記録（入れた欄と値の形）がありません。保存していません。',
    action: '操作さがしをもう一度行い、送り方が画面を通さない送信の登録・更新の候補から作ってください。',
  },
  SCENARIO_API_STATE_KEY: {
    description: '送る中身に、削除の印にあたる状態の項目があります。画面を通さずに送る書き込みの手順にはできません。保存していません。',
    action: '状態を変えない画面のボタンから作ってください。',
  },
  SCENARIO_API_METHOD_OVERRIDE: {
    description: '送る中身が、送り方を上書きしています（_method の項目）。保存していません。',
    action: '送り方を上書きしない画面のボタンから作ってください。',
  },
  SCENARIO_API_HEADER_METHOD_OVERRIDE: {
    description: 'ページが送信に添える情報に、送り方を上書きする名前があります。保存していません。',
    action: '送り方を上書きしない画面のボタンから作ってください。',
  },
  SCENARIO_API_ORIGIN_NOT_APPROVED: {
    description: '送り先のサイトのアドレスが、このサイトの「ログインのときに通ってよい外のサイトのアドレス」にありません。保存していません。',
    action: 'サイトの設定の「ログインのときに通ってよい外のサイトのアドレス」を確かめ、必要なら操作さがしをやり直してください。',
  },
  SCENARIO_API_SHAPE_NOT_EXECUTABLE: {
    description: '送る要求の形を確かめ直すと、登録・更新の形ではありませんでした（削除、上書き、一括、更新する行を選ぶ条件の不備など）。保存していません。',
    action: '操作さがしをやり直し、登録・更新の形の候補から作ってください。',
  },
  SCENARIO_API_FIELD_KEY_MISMATCH: {
    description: '送る項目と画面の欄が 1 対 1 で対応していません（欄のない項目を送る、同じ欄が 2 つの項目に対応する、欄のある項目を送らない、など）。保存していません。',
    action: '欄に対応する項目をすべて、ちょうど 1 回ずつ送る項目に選んでください。',
  },
  SCENARIO_API_FIELD_TYPE_MISMATCH: {
    description: '欄の種類と、送る中身の値の形が合いません（数の欄の値を文字で送る、など）。保存していません。',
    action: 'この候補は、画面を通さずに送る書き込みの手順にできません。画面の作りを確かめてください。',
  },
  SCENARIO_API_KEY_NOT_ALLOWED: {
    description: '欄に対応しない項目が、ページが決める項目の一覧にないか、一覧の名前が欄のない項目ではありません。保存していません。',
    action: 'ページが決める項目（例: 会社や店ごとの番号）を、名前を確かめて一覧に入れてください。値は照らさず、書き込んだときの値を記録に残します。',
  },
  SCENARIO_API_PAGE_KEY_SECRET_LIKE: {
    description: '秘密に見える名前の項目は、ページが決める項目にできません。保存していません。',
    action: 'この候補は、画面を通さずに送る書き込みの手順にできません。',
  },
  SCENARIO_API_FILTER_MISMATCH: {
    description: '更新する行を選ぶ条件の名前が、送る要求のものと違います（登録には、この条件はありません）。保存していません。',
    action: '要求の形に出ている、行を選ぶ条件の名前を確かめて入れてください。',
  },
  // T38c（T38b の報告の (2)）: 候補を見つけた発見のジョブのプロファイルの改訂が、今の改訂と違う。
  SCENARIO_API_DISCOVERY_PROFILE_STALE: {
    description: 'この候補を見つけた操作さがしの後に、サイトの設定を変えました（要求の送り先の確かめが、今の設定と合いません）。保存していません。',
    action: '操作さがしをもう一度行ってから、書き込みの手順を作り直してください。',
  },
  // T38R-fix の I-2: ページが決める鍵の JSON の型、登録の ID を読む応答の鍵の名前。
  SCENARIO_API_PAGE_KEY_NOT_SCALAR: {
    description: 'この項目は、値が、中に項目を持つまとまりか並びです。中の値を照らせないため、ページが決める項目は、値が文字・数・はい/いいえ・空の項目だけにできます。保存していません。',
    action: 'この項目を、ページが決める項目から外してください。外せない場合は、この候補では書き込みの手順を作れません。',
  },
  SCENARIO_API_RECORD_ID_KEY_SECRET_LIKE: {
    description: '登録したデータの番号を読む、サイトの返事の項目の名前が、秘密に見えます。値を照らさない項目に、秘密を運ばせないためです。保存していません。',
    action: '番号の項目を別の項目にするか、空にして、書き込みの後の確かめ方にある、番号の取り方を使ってください。',
  },
  // T40R-fix-B（Task 40 の設計書 7 章の「T40R」の行の I-2）: API のシナリオの照合の READ。T40R2-fix: 画面から取る登録の ID の型は拒まない
  // （SPEC-4: 注意の文言も捨てた）。
  SCENARIO_API_READ_VERIFICATION_NOT_BOUND: {
    description: '答え合わせに使う、画面を読む見るだけの確かめ（{id} の形）のあるはずのものが、行の数だけです。登録した値と比べるものがないと、別の画面を読んでも一致しうるので、答え合わせに使えません。保存していません。',
    action: 'あるはずのものに「本文が含む」か「詳細の項目の値」を足し、比べる値に送る欄を選んでください。',
  },
  // T41a（Task 41 の設計書 3.1、3.3 のページが決める鍵。ユーザーの判断 2）: API の更新のページが決める鍵と、台帳の ID と filter の結び付け。
  SCENARIO_API_PAGE_KEY_NOT_IDENTIFIABLE: {
    description: 'この項目は、ページが値を決める項目ですが、更新の画面の欄として見分けられません。更新では、送る前の値と照らせる項目（画面の選択の欄など）だけを許します。保存していません。',
    action: 'この項目を、ページが決める項目から外してください。外せない場合は、この画面では、画面を通さずに送る更新の手順を作れません。',
  },
  SCENARIO_API_FILTER_NOT_BOUND_TO_LEDGER_ID: {
    description: '作ったデータの一覧（参照した登録の手順）の番号で、更新する行を選べるか分かりません。登録が画面を通さずに送るものでない、登録と更新の送り先（サイトのアドレスとアドレスの後ろ）が違う（別の表）、または登録したデータの番号を読む返事の項目の名前が、行を選ぶ条件の名前と違います。保存していません。',
    action: '同じ送り先（同じ表）に画面を通さずに登録し、返事の項目の名前が行を選ぶ条件の名前と同じ登録の手順を、作ったデータの一覧に選んでください。',
  },
  // ARR-2（設計書 `2026-11-08-beaksight-api-array-keys-design.md` 3.1）: 登録の並びの値の項目。
  SCENARIO_API_ARRAY_NESTED: {
    description: 'この項目の値は並びで、その中にさらにまとまりか並びがあります。中の値を照らせないため、扱えません。保存していません。',
    action: 'この項目を、ページが決める項目から外してください。外せない場合は、この候補では書き込みの手順を作れません。',
  },
  SCENARIO_API_ARRAY_OVER_LIMIT: {
    description: 'この項目の値は並びで、並びの数か、中の文字の長さが、扱える上限を超えています。保存していません。',
    action: 'この項目を、ページが決める項目から外してください。外せない場合は、この候補では書き込みの手順を作れません。',
  },
  SCENARIO_API_ARRAY_ELEMENT_TYPE_MISMATCH: {
    description: '欄の文字が入る並びの項目に、文字でない値が入っています。欄の値をそのまま照らせないため、扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  SCENARIO_API_ARRAY_ELEMENT_COUNT_MISMATCH: {
    description: '欄の文字が入る並びの項目に、欄の文字のほかの値も入っています（欄の文字 1 つだけの並びでありません）。扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  // ARR-3（設計書 `2026-11-09-beaksight-api-array-rows-design.md` 2.2 の 3、2.5）: 欄の文字が 2 つ以上入る並びの項目。
  // ARR-5（設計書 `2026-11-09-beaksight-api-array-rows-design.md` 2.4）: まとまりが並ぶ項目。
  SCENARIO_API_ARRAY_ROW_KEYS_MISMATCH: {
    description: 'この項目の値は、まとまりの並びで、まとまりごとに中の項目の組が違います。照らせないため、扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  SCENARIO_API_ARRAY_INNER_KEY_NOT_ALLOWED: {
    description: 'この項目の値は、まとまりの並びで、中の項目の名前に、秘密に見える名前、状態を表す名前、または読めない名前があります。扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  // ARR-5 fix round 1（SREV-ARR2 の M1・M2）。
  SCENARIO_API_ARRAY_PATH_CONFLICT: {
    description: 'この項目の値は並びで、並びの行の欄の呼び名が、ほかの項目か、ほかの並びの行の欄と同じになります。欄ごとに照らせないため、扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  SCENARIO_API_BODY_KEY_DUPLICATE: {
    description: '送る中身に、同じ名前の項目が 2 回あります。どちらの値が使われるか分からないため、扱えません。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  SCENARIO_API_FIELD_VALUES_NOT_SENT: {
    description: '欄に入れた値が、保存のときに送る中身に見つかりませんでした（保存の前に別の確かめを送る画面など）。保存していません。',
    action: 'この候補では、画面を通さずに送る書き込みの手順を作れません。',
  },
  SCENARIO_API_ARRAY_MULTIPLE_FIELDS: {
    description: 'この項目の値は並びで、その中に 2 つ以上の欄の文字が入っています。ページが決める値として扱えず、今は欄ごとに照らせないため、扱えません。保存していません。',
    action: 'この項目を、ページが決める項目から外してください。外せない場合は、この候補では書き込みの手順を作れません。',
  },
} as const satisfies Record<string, ControlReasonText>);

/**
 * シナリオの画面の要求（作成・変更・承認・撤回）を拒む理由ごとの説明と手順。理由の一覧は、保存の部品の
 * `SCENARIO_STORE_REJECTION_REASONS`（`src/control/approval/scenario-store.ts`）と、画面のサーバの理由
 * （`apps/local-ui/src/server/scenario-facts.ts` の `SCENARIO_REQUEST_LOCAL_REJECTION_REASONS`）。
 */
export const SCENARIO_REQUEST_REJECTION_DESCRIPTIONS = deepFreeze({
  SCENARIO_PROFILE_NOT_FOUND: {
    description: '対象のサイトが見つかりません。何も変えていません。',
    action: 'サイトの一覧を読み込み直して、対象を確かめてください。',
  },
  SCENARIO_PROFILE_RETIRED: {
    description: '取り消したサイトでは、書き込みの手順を作ったり変えたりできません。何も変えていません。',
    action: '使い続ける場合は、新しい名前でサイトを足し直してください。',
  },
  SCENARIO_MODE_NOT_WRITE: {
    description: '書き込みの手順は、点検のしかたが「書き込みも試す点検」のサイトだけで使えます。何も変えていません。',
    action: 'テスト用のサイトのうち、点検のしかたが「書き込みも試す点検」のもので作ってください。',
  },
  SCENARIO_DISCOVERY_NOT_LATEST: {
    description: '前回の操作さがしの結果を読めないか、まだ操作さがしの記録がありません。保存していません。',
    action: '操作さがしを行ってから、もう一度保存してください。',
  },
  SCENARIO_CANDIDATE_NOT_FOUND: {
    description:
      '対象の操作の候補が、前回の操作さがしの結果にないか、そこで確かめられません（消えた、読み直していない、欄の決まりか分類が変わった）。保存していません。',
    action: '操作さがしをもう一度行い、今の候補から作り直してください。',
  },
  SCENARIO_DRAFT_INVALID: {
    description: '入力に誤りがあります。保存していません。',
    action: '項目ごとの理由を見て直してから、もう一度保存してください。',
  },
  SCENARIO_NOT_FOUND: {
    description: '対象の書き込みの手順が見つかりません。何も変えていません。',
    action: '書き込みの手順の一覧を読み込み直して、対象を確かめてください。',
  },
  SCENARIO_REVISION_CONFLICT: {
    description: 'この画面を開いた後に、この書き込みの手順が変わりました。何も変えていません。',
    action: '画面を読み込み直して、今の内容を確かめてから、もう一度操作してください。',
  },
  // SPEC-4: 承認と撤回は一覧のチェックだけになったので、人に直させる文はチェックの案内にした。
  SCENARIO_APPROVAL_DIGEST_MISMATCH: {
    description: '確かめている間に、この画面の内容が変わったため、チェックできませんでした。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_SIDE_EFFECTS_UNCONFIRMED: {
    description: 'ほかへの影響の確認が済んでいないため、チェックできませんでした。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_NOT_APPROVABLE: {
    description: '今の状態では、この画面をチェックできません。',
    action: '操作さがしをもう一度行ってから、もう一度チェックしてください。',
  },
  SCENARIO_NOT_APPROVED: {
    description: 'この画面には、外すチェックがありません。何も変えていません。',
    action: '画面を読み込み直して、今の状態を確かめてください。',
  },
  SCENARIO_FACTS_CHANGED: {
    description: '確かめている間に、操作さがしの結果が記録されました。何も変えていません。',
    action: '画面を読み込み直してから、もう一度操作してください。',
  },
  SCENARIO_INPUT_RULES_NOT_LATEST: {
    description: 'BeakSight が付けようとした入れる値の決まりが、いちばん新しいものではありませんでした。書き込みの手順は変えていません。',
    action: RECHECK_WRITE_SCREEN_ACTION_TEXT,
  },
  SCENARIO_FACTS_UNAVAILABLE: {
    description: 'サイトが指す設定のファイルか、保存した ID とパスワードの記録を読めないため、チェックの状態を確かめられません。チェックを入れることも外すこともしていません。',
    action: '設定のファイルの場所と中身を確かめてから、もう一度操作してください。自動ログインなら、ID とパスワードの画面も確かめてください。',
  },
} as const satisfies Record<string, ControlReasonText>);

/** ローカルの管理画面の、シナリオの画面の文言（Task 28 の設計書 4.6。T28e）。 */
export const LOCAL_UI_SCENARIO_TEXT = deepFreeze({
  pages: {
    scenarios: '書き込みの手順',
    scenario: '書き込みの手順の詳細',
  },
  notEligible: '書き込みの手順は、書き込みも試す点検のサイトだけで使えます。',
  retired: '取り消したサイトでは、書き込みを試せません。記録は見られます。',
  // SPEC-4: 書き込みは一覧のチェックだけで決める（この画面は読むだけ）。
  noExecution: `この画面からは、書き込みをしません。試すかどうかは、サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」でチェックして決めます。`,
  listHeading: '書き込みの手順',
  // PL-U（設計書 14.1 の U4）: 0 件の一覧にも主のボタン「書き込みの手順を作る」を置くので、ほかの画面へは案内しない。
  noScenarios: 'まだ書き込みの手順はありません。',
  /** PL-U（14.1 の U4）: 0 件の一覧で、使える操作さがしの結果がないとき（主のボタンは、操作さがしを始める）。 */
  emptyListStartDiscovery: '次は「書き込みの手順を作る」を押します。先に、書き込める操作をさがします。まだ何も書き込みません。',
  columns: {
    kind: '種類',
    page: '画面',
    state: '状態',
    // LZ-3c: 書き込みの OK の期限の列は捨てた（OK は期限で切れない）。
    limits: '1 回の件数と使った件数',
    operations: '操作',
    /** T29e: 入力の規則の状態。 */
    inputRules: '入れる値の決まり',
  },
  /** 1 回の件数と使った件数（`perRunText`・`usedText` は `formatCount` の結果。LZ-3c: 累積の上限は出さない）。 */
  limitsValue: (perRunText: string, usedText: string): string => `1 回に ${perRunText}・合計 ${usedText}`,
  usedNote: '使った件数は、送る前に取り置いた件数・送った件数・送ったか分からない件数の合計です。送る前に取り置きを戻した件数は数えません。',
  open: '開く',
  factsUnavailable: 'サイトが使う設定のファイルか、保存した ID とパスワードが何回目の変更かを読めないため、チェックの状態を確かめられません。',
  fieldsHeading: '送る欄',
  /** T38c（Task 38 の設計書 3.3）: API の欄の名前の表示（ARR-5。SPEC-4 で、作成の画面と承認の画面の要約の文言は捨てた）。 */
  api: {
    /** ARR-5: 並びの行（番号は 1 から）。`list` は画面の見出しか、なければ `arrayListFallback`。 */
    arrayRow: (list: string, row: number): string => `${list}（${String(row)} 行目）`,
    /** ARR-5: まとまりの並びの行の中の項目。`inner` は画面の見出しか、なければ `arrayInnerFallback`。 */
    arrayRowInner: (list: string, row: number, inner: string): string => `${list}（${String(row)} 行目）の ${inner}`,
    arrayListFallback: '並びの項目',
    arrayInnerFallback: '中の項目',
    // MI-7（設計書 `2026-10-26-beaksight-minimal-input-ux-design.md` 4.6）: 更新の照合の READ を、台帳の登録のシナリオの照合の READ から埋める。PL-5 の 9 の (2):
    // 写すのは保存の口だけ（`update-verification-copy.ts`）。埋められない理由（`ledgerReadUnavailable`）は閉じた一覧の文言として残す（網羅は
    // `catalog-coverage.ts`）。
    ledgerReadUnavailable: {
      LEDGER_READ_VERIFICATION_MISSING: {
        description: '作ったデータの一覧にした登録の手順に、答え合わせの確かめがありません。そのため、答え合わせの確かめを入れていません。',
        action: UNCHECK_WRITE_SCREEN_ACTION_TEXT,
      },
      LEDGER_READ_CHECK_UNUSABLE: {
        description: '作ったデータの一覧にした登録の手順の答え合わせの確かめは、この更新には使えないため、答え合わせの確かめを入れていません。',
        action: UNCHECK_WRITE_SCREEN_ACTION_TEXT,
      },
    },
  },
  /** T31h-1: 更新の指定の表示（SPEC-4 で入力の文言は捨てた）。 */
  update: {
    none: 'なし',
    plannedTarget: '更新する予定のデータ',
    noPlannedTarget: '更新できるデータがありません（作ったデータの一覧にした登録の手順で、答え合わせが合った登録がありません）。',
  },
} as const);

/**
 * T39d（Task 39 の設計書 3.5）: API のシナリオの書き込みの、入力と押下の部品の止めた理由（`src/browser/api-write-submitter.ts` の
 * `API_WRITE_INPUT_REASONS`）の日本語の説明。値は、どの文言にも入れない。書き漏れと余分は、テストで確かめる。
 */
export const API_WRITE_INPUT_REASON_DESCRIPTIONS = deepFreeze({
  SPEC_INVALID: '入れる欄か送信の要素の指定が正しくありませんでした（同じ欄を 2 回指定した、CSS の形が正しくない、など）。',
  PAGE_UNREADABLE: '画面を読めませんでした（時間切れや、読む間の画面の移動など）。',
  FIELD_NOT_FOUND: '入れる欄が、画面に見つかりませんでした。',
  FIELD_AMBIGUOUS: '入れる欄の指定が、画面の 2 つ以上の欄に当たりました。',
  FIELD_TYPE_NOT_SUPPORTED: '入れる欄が、値を入れられる種類（文字の欄、文章の欄、選択の欄）ではありませんでした。',
  FIELD_NOT_VISIBLE: '入れる欄が、画面に見えていませんでした。',
  FIELD_NOT_EDITABLE: '入れる欄が、無効か読み取り専用でした。',
  SUBMITTER_NOT_FOUND: '押す送信の要素が、画面に見つかりませんでした。',
  SUBMITTER_AMBIGUOUS: '押す送信の要素と同じ形の要素が、画面に 2 つ以上ありました。',
  SUBMITTER_INSIDE_LINK: '押す送信の要素が、リンク（href のある要素）か、その中にありました（押すと画面が移りうるため、押しません）。',
  ELEMENT_CHANGED: '入れる・押す直前に、確かめた欄か送信の要素が入れ替わっていました。',
  INPUT_FAILED: '欄に値を入れる操作が失敗しました。',
  VALUE_CHANGED: '入れた値が、押す前に画面の処理で変えられていました（押していません）。',
  SUBMIT_FAILED: '送信の要素を押す操作が失敗しました（送られたかは分かりません）。',
} as const);

/**
 * FM2a（手を減らす段 2 の設計書 3A 章の共通の決まり）: 自動で作る下書きの案の根拠（`src/control/approval/draft-value-origin.ts` の
 * `DRAFT_VALUE_GROUNDS`）の日本語の文言。値は、どの文言にも入れない。書き漏れと余分は、テストで確かめる。
 * CC-107（FM2e の片づけ）: 出どころ（`DRAFT_VALUE_ORIGINS`）の名前の文は、表示カタログ `catalog.ts` の `DRAFT_VALUE_ORIGIN_CATALOG` の 1 か所だけに置く
 * （名前・順・色の区分。画面の部品 `DraftValueMark` はそれを読む）。ここには写しを置かない。
 */
export const DRAFT_VALUE_TEXT = deepFreeze({
  grounds: {
    API_FIELDED_KEYS: '送る項目は、操作さがしで画面の欄と結びついた項目のすべてです。',
    API_UNFIELDED_KEYS: 'ページが決める項目は、画面の欄と結びつかない項目のうち、選べる項目のすべてです。',
    API_SHAPE_FILTER: '更新するデータを選ぶ項目の名前は、操作さがしで記録した送信の形にある名前です。',
    CONTRACT_DEFAULTS: '1 回に書き込む件数の上限は、初めから決まっている値です。',
    SIDE_EFFECTS_UNCONFIRMED: `ほかへの影響の確認は、まだしていません。サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」で、この画面にチェックを入れると、確かめたことになります。`,
    SINGLE_BOUND_LEDGER: '作ったデータの一覧は、この更新に結びつく登録の書き込みの手順が 1 つだけなので、それにしました。',
    ONLY_FORM_PATH_TEMPLATE: '更新の画面のアドレスの形は、選べる形が 1 つだけなので、それにしました。',
    FIRST_FORM_PATH_TEMPLATE: '更新の画面のアドレスの形は、選べる形が 2 つ以上あるので、先頭の形にしました。',
    RECORD_ID_KEY_FROM_UPDATE_FILTER: '登録したデータの番号を読む、返事の項目は、同じ表を更新するときにデータを選ぶ項目の名前から推しました。',
    READ_PAGE_TEMPLATE_FROM_READ_PATH: '答え合わせで見るページのアドレスの形は、見られたページのアドレスの後ろから推しました。',
    READ_EXPECTATION_FROM_VARYING_FIELD: '答え合わせで見る欄（ページの文にあるはずの値）は、入れる値の決まりで毎回値が変わる欄から推しました。',
    DEFAULT_RANGE_WITHOUT_HINT: '値の範囲の手がかりがない日付・数の欄なので、推した入れる値の決まりに、初めから決まっている幅を入れました。',
    HUMAN_CHOICE: '人が選んだ値です。',
    LOGIN_FIELD_SINGLE_CANDIDATE: '手でログインしたときのログインの画面で、この欄に当たる部品が 1 つだけだったので、それから作りました。入れた値は読んでいません。',
    FORM_RECORD_ID_FROM_UPDATE_CANDIDATE: '作ったデータの番号の取り方は、同じデータを更新する画面のアドレスの形から推しました。',
    ANSWER_READ_FROM_SEARCH_CANDIDATE: '答え合わせは、操作さがしで見つかった検索や一覧の画面に、作った値を入れて探す形にしました。',
    FORM_RECORD_ID_FROM_CREATE_ACTION: '作ったデータの番号の取り方は、データがまだないので、登録の送り先のアドレスの後ろに番号が付く、よくある形から推しました。',
    API_RECORD_ID_KEY_COMMON_NAME: '登録したデータの番号を読む、返事の項目は、データがまだないので、よくある番号の項目の名前から推しました。',
    READ_PAGE_TEMPLATE_COMMON_SHAPE: '答え合わせで見るページのアドレスの形は、データがまだないので、登録の画面の 1 つ上のアドレスの後ろに番号が付く、よくある形から推しました。',
    READ_PAGE_LIST_OF_CREATE_PAGE: '答え合わせは、登録の画面の 1 つ上にある一覧の画面に、作った値が出るかで見ることにしました。',
  },
} as const);

/**
 * FM2b（手を減らす段 2 の設計書 3A.2。案 2）: シナリオの下書きをボタン 1 回で作る画面の文言（発見の画面のボタンと確認のダイアログと結果、作成の画面の
 * 案内、シナリオの画面の推測の項目）。理由と状態の一覧は `src/control/approval/api-scenario-autodraft.ts`（`AUTO_DRAFT_BLOCKERS`・
 * `AUTO_DRAFT_READ_CHECK_OUTCOMES`・`AUTO_DRAFT_INFERRED_ITEMS`）。書き漏れと余分は `apps/local-ui/src/display/catalog-coverage.ts`。値（目印・送る値）は
 * 入れない。
 */
export const LOCAL_UI_AUTO_DRAFT_TEXT = deepFreeze({
  creating: '作っています…',
  cannotHeading: '今は、書き込みの手順の下書きを作れません',
  blockers: {
    PROFILE_NOT_EDITABLE: {
      description: 'このサイトでは、書き込みの手順を作れません。点検のしかたが「書き込みも試す点検」でないか、取り消したサイトです。',
      action: 'テスト用のサイトで、点検のしかたが「書き込みも試す点検」のサイトで行ってください。',
    },
    DISCOVERY_MISSING: {
      description: '前回の操作さがしの結果を読めないか、まだ操作さがしの記録がありません。',
      action: '「操作さがしを始める」で操作さがしをしてから、もう一度押してください。',
    },
    DISCOVERY_STALE: {
      description: '前回の操作さがしの後に、サイトの設定を変えました（操作さがしのときと今とで、何回目の変更かが違います）。',
      action: '「操作さがしを始める」でやり直してから、押してください。',
    },
    NO_WRITE_ROWS: {
      description: '前回の操作さがしの結果に、新しく登録する形・更新する形がありません。',
      action: '書き込みの画面までたどれるように、操作さがしをやり直してください。',
    },
    PREVIEW_OUTDATED: {
      description: '確かめた後に、サイトの設定か前回の操作さがしの結果が変わりました。何も作っていません。',
      action: '画面を読み込み直して、作るものをもう一度確かめてください。',
    },
  },
  /** PL-U の修正の 1 回目（設計書 14.1 の判断、U3）: 作った結果の 1 行（確認のダイアログはなくした。`countText` は `formatInteger`）。 */
  createdCount: (countText: string): string => `書き込みの手順を ${countText} 個作りました。`,
  /** PL-D2: 作った書き込みの手順が 0 個のときの 1 行（「0 個作りました」とは言わない）。 */
  noneCreated: '新しく作る書き込みの手順はありませんでした。',
  createStatuses: {
    NEW: '下書きを作ります',
    EXISTING: '既にあります（作りません）',
    REJECTED: '作れません',
  },
  createdStatus: '下書きを作りました',
  failedStatus: '保存できませんでした',
  // OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D10）: 更新で変える欄は BeakSight が決める（前は人が作成の画面で選んだ）。
  updateStatuses: {
    NEW: '更新の下書きを作ります（変える欄は BeakSight が決めます）',
    NO_CHANGED_FIELD: '更新で変えられる欄がありません（更新は試せません）',
    EXISTING: '既にあります（作りません）',
    REJECTED: '作れません',
    CREATED: '更新の下書きを作りました',
    NOT_SAVED: '更新の下書きを作れませんでした',
  },
  // SPEC-4: 規則の画面を外したので、人に決めさせない（試せないことだけを伝える）。
  rulesFailed: 'BeakSight がこの画面に入れる値を決められませんでした。この画面は試せないことがあります。',
  openScenario: '書き込みの手順を開く',
  resultHeading: '作った結果',
  // シナリオの画面。
  inferredHeading: '推測した項目（確かめてください）',
  inferredItems: {
    RECORD_ID_KEY: '登録したデータの番号を読む、返事の項目',
    READ_PAGE_TEMPLATE: '答え合わせで見るページのアドレスの形',
    READ_EXPECTATION: '答え合わせで見る欄（ページの文にあるはずの値）',
    UPDATE_FORM_PATH_TEMPLATE: '更新の画面のアドレスの形（前もって選んだ先頭の形）',
    DEFAULT_RANGE_FIELD: '範囲に初めから決まっている幅を入れた欄（入れる値の決まり）',
  },
  // PL-6b（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1 の「決められないとき」）: フォームの形の下書きの時点で出す、決められなかった理由（1 行）。
  formGaps: {
    RECORD_ID_NOT_FOUND: '作ったデータを後で探せません（更新は試せません）。同じデータを更新する画面が、操作さがしで見つかりませんでした。',
    ANSWER_READ_NO_CANDIDATE: '答え合わせに使える検索や一覧の画面が、操作さがしで見つかりませんでした。書き込みの結果を確かめられません。',
    ANSWER_READ_NO_TEXT_FIELD: '検索や一覧の画面か書き込みの画面に、文字を入れる欄がありません。書き込みの結果を確かめられません。',
  },
  // PL-6b: 書き換えの答え合わせを、作ったデータの一覧の書き込みの手順から写せない理由（1 行）。
  updateCopyUnavailable: {
    LEDGER_READ_VERIFICATION_MISSING: '作ったデータの一覧の書き込みの手順に答え合わせがないので、更新の答え合わせを写せません。',
    LEDGER_READ_CHECK_UNUSABLE: '作ったデータの一覧の書き込みの手順の答え合わせは、更新には使えない形なので、写せません。',
    CHANGED_FIELD_NOT_TEXT: '変える欄に文字の欄がないので、作った値で探す答え合わせはできません（更新した後の答え合わせはします）。',
  },
} as const);

/** ローカルの管理画面の、書き込みの文言（Task 30 の設計書 2 章、3 章、10 章。T30g）。 */
export const LOCAL_UI_WRITE_TEXT = deepFreeze({
  // SPEC-4: 検証の指定の入力（作成の画面）と、書き込みの開始の画面の文言は、画面を外したので捨てた。ID の型が書き込みの画面にも当たるときの注意も、
  // 出す画面がなくなったので捨てた。
  writesHeading: '書き込みの履歴',
  noWrites: 'まだ書き込んでいません。',
  // 結果。
  resultHeading: '書き込みの結果',
  /** T44e（Task 44 の設計書 P2-4）: 送る前の確かめで止めた具体的な理由の欄の見出し。 */
  precheckDetailHeading: '送らずに止めた理由',
  resultPending: 'まだ結果が決まっていません。',
  // PL-S（設計書 7 章）: 書き込みの結果が分からない（`UNKNOWN`）ときの文を、やさしい言葉に直した（書き込みの報告の知らせも同じ文を使う）。
  unknownHeading: '送ったかどうか分かりません',
  unknownBody:
    'テスト用のサイトでデータがあるか確かめてください。BeakSight は成功とは見なしていません。この 1 件は使った数に入ります。自動では送り直しません。',
  /** PL-S（設計書 7 章）: 書き込みの後の作業の画面の要点（BeakSight はデータを消さない）。 */
  noCleanup: '作ったデータは消しません。片付けはテスト用のサイトの管理者に頼んでください。',
  partialHeading: '答え合わせができていません',
  partialBody: '成功の画面は出ましたが、登録の ID か、見るだけの確かめでの答え合わせで、確かめられていません。テスト用のサイトで、登録の内容を確かめてください。',
  // T31h-2: 更新（UPDATE）の結果。
  partialUpdateBody: '成功の画面は出ましたが、取れた ID か、更新の後の答え合わせで、確かめられていません。テスト用のサイトで、このデータの内容を確かめてください。',
  diffHeading: '更新の前と後',
  diffNote: '変えた欄は、更新の前に読んだ値と、送った新しい値を出します。変えない欄は値を残さないので、更新の後も同じだったかだけを出します。',
  changedDiffHeading: '変えた欄',
  keptDiffHeading: '変えない欄',
  noUpdateEvidence: '更新の後の答え合わせの記録がありません。',
  diffColumns: {
    field: '欄',
    previous: '前の値',
    next: '新しい値',
    matched: '更新の後の答え合わせ',
  },
  matchedValue: '一致',
  notMatchedValue: '一致しない',
  undeterminedValue: '答え合わせできない',
  columns: {
    job: '作業',
    result: '結果',
    reason: '理由',
    submission: '送信',
    blockReason: '止めた理由',
    httpStatus: 'サイトからの答えの状態の番号',
    responseJudgement: 'サイトからの答えの判定',
    recordId: '登録の ID',
    // T31h-2: 更新（UPDATE）の対象のレコードの ID と、成功の後に取れた ID。
    target: '更新の対象のデータ',
    obtainedId: '取れた ID',
    readVerification: '答え合わせ（見るだけの確かめ）',
    reservation: '上限の件数の扱い',
    recordedAt: '記録した日時',
    submittedAt: '送った日時',
    settledAt: '結果を決めた日時',
  },
  notApplicable: 'なし',
  submittedValuesHeading: '送った値（作り物のテストデータ）',
  noSubmittedValues: '送った値はありません。',
  openJob: '作業の様子を見る',
  /**
   * T40d（Task 40 の設計書 3.4、3.5）: 送り方と API の要約の項目名と文言（書き込みの結果・履歴・開始の画面と、書き込みの報告が共用する。送り方の値の
   * ラベルは `SCENARIO_TRANSPORT_CATALOG`）。SPEC-4: シナリオの作成の画面の文言を捨てたので、同じ意味の項目名は、ここに置く。
   */
  api: {
    heading: '画面を通さない送信の形（チェックしたときの形）',
    transport: '送り方',
    method: '通信の種類',
    origin: '送り先のサイトのアドレス',
    pathShape: 'アドレスの形',
    shapeDigest: '形の照らし合わせ用の文字列',
    keyNames: '送る鍵',
    httpFieldNames: '許すヘッダの名前',
    recordIdKey: '登録したデータの ID を読む、応答の項目',
    recordIdKeyUnset: '指定なし（結果の確かめ方で決めた取り方を使います）',
    pageKeyValuesHeading: 'ページが決める鍵とその値',
    pageKeyColumns: { key: '鍵', value: '値（JSON）' },
    noPageKeys: 'ページが決める項目はありません。',
    none: 'なし',
    /** 成否の条件と入力の誤りの条件を使わないことと、判定のしかた（T40a の報告の設計者の判断）。 */
    judgementNote:
      '書き込みの結果は、人が決める成功の条件や入力の誤りの条件を使わずに決めます（画面で送る書き込みも同じです）。画面を通さずに送る書き込みは、サイトから返ってきた答えの種類（うまくいった、送る回数が多すぎる、入力の誤り、サイトの側の誤り）と、取れた登録の ID で結果を決めます。「サイトからの答えの判定」は、こうして決めた結果です。',
    /** ページが決める鍵の値の null の印（長さの上限を超えた値は残さない）。 */
    pageKeyValueCut: '長さの上限を超えたので、値を残していません',
    /** ページが決める鍵の値の全体がない回（送らなかった、送る前の確かめまで進まなかった）。 */
    pageKeyValuesNotRecorded: '値はありません（送らなかったか、送る前の確かめまで進みませんでした）',
    /** T41e: 更新のページが決める鍵（送る前の値と照らし、値は残さない）。 */
    pageKeyValueNotKeptForUpdate: '更新では値を残しません（送る前の画面の値と同じであることを照らしました）',
  },
  // SPEC-4: 「登録してから更新する」の文言（`chain`）は、続けて始める口と表示ごと捨てた。
} as const);

/**
 * 書き込みの報告の配布（T32g。Task 32 の設計書 4.1 の「親の確かめと画面の配布」）の画面の文言。ジョブの詳細の書き込みの結果と、シナリオの
 * 書き込みの履歴と、ジョブの成果物の一覧が使う。親の確かめの結果の表示は `WRITE_REPORT_CHECK_CATALOG`。
 */
export const LOCAL_UI_WRITE_REPORT_TEXT = deepFreeze({
  heading: '書き込みの報告',
  /** 書き込みの履歴の列の見出し。 */
  column: '報告',
  checkLabel: '報告の確かめ',
  openReport: '報告を開く',
  downloadBundle: '報告のまとめファイル（ZIP）をダウンロードする',
  notDistributed: '報告は配りません。書き込みの結果は、この画面の結果の欄で確かめてください。',
  notChecked: '報告はまだ確かめていません。書き込みが終わっていないか、結果が出る前に点検のプログラムが終わりました。報告は配りません。',
  /** 書き込みの履歴の、配らない報告の欄。 */
  notDistributedShort: '配らない',
  /** ジョブの詳細の成果物の一覧のリンク。 */
  artifacts: {
    openActionReport: '書き込みの報告（HTML）を開く',
    downloadActionEvidenceJson: 'action-evidence.json をダウンロードする',
    downloadApprovalSummaryJson: 'approval-summary.json をダウンロードする',
    downloadActionBundle: '書き込みの報告のまとめファイル（ZIP）をダウンロードする',
  },
} as const);

/**
 * 監査済みデータの台帳の画面（T32g。Task 32 の設計書 4.1 の「監査済みデータの台帳」。ロードマップ 13.4）の文言。台帳は画面だけで、書き出しの
 * ファイルは作らない。
 */
export const LOCAL_UI_LEDGER_TEXT = deepFreeze({
  pages: {
    ledger: '作ったデータの一覧',
  },
  profileDetail: {
    open: '作ったデータの一覧を開く',
  },
  notEligible: '作ったデータの一覧は、点検のしかたが「書き込みも試す点検」のサイトにだけ出します。',
  note: 'BeakSight は、登録したデータを消すことも、元に戻すこともしません。テスト用のサイトのデータの片付けは、この一覧をもとに、テスト用のサイトの管理者に頼んでください。',
  noEntries: 'まだ登録はありません。',
  columns: {
    recordId: '登録の ID',
    verification: '答え合わせの状態',
    updates: 'この ID の更新',
  },
  scenariosHeading: '件数（書き込みの手順ごと）',
  noScenarios: 'まだ書き込みの手順はありません。',
  notObtained: '取れていない',
  notApplicable: 'なし',
  /** UPDATE の回数（`countText` は `formatCount` の結果）。 */
  updateCountValue: (countText: string): string => `${countText} 回`,
  lastUpdateLabel: '最後の結果',
  /** 累計の件数（`usedText` は `formatCount` の結果。LZ-3c: 上限は出さない）。 */
  cumulativeValue: (usedText: string): string => `合計 ${usedText}`,
  cumulativeNote: '合計の件数は、書き込みを始めるときの確かめと同じ数え方です（送ったか分からない回を含みます）。',
  openScenario: '書き込みの手順を開く',
} as const);

/**
 * PL-5（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 3 章の 1、4 章の 5・6、6 章の 6〜8、8 章）: 書き込みのステップの画面（操作さがし、書き込みの
 * 手順の詳細、作ったデータの一覧、見るだけの確かめ。SPEC-4 で、書き込みを始める画面は外した）の、要点のパネルの文と主のボタンの語。言葉は同じ設計書の 5 章にそろえる。数は
 * `formatCount` の結果を受ける（ここで組み立てない）。
 */
export const LOCAL_UI_WRITE_STAGE_TEXT = deepFreeze({
  /** 要点のパネルの見出し（サイトの画面と同じ語）。 */
  summaryHeading: LOCAL_UI_NEXT_STEP_TEXT.summaryHeading,
  discovery: {
    /** 書き込める操作（登録と書き換えの形）の数（`countText` は `formatCount` の結果）。 */
    found: (countText: string): string => `書き込める操作が ${countText}見つかりました。`,
    foundNone: '書き込める操作は見つかりませんでした。',
    /** 書き込みを試さないサイトの、見つかった操作の数。 */
    foundReadOnly: (countText: string): string => `操作さがしが終わりました。見つかった操作は ${countText}です。`,
    nextCreate: '次は「書き込みの手順を作る」を押します。まだ何も送りません。',
    drafted: `書き込みの手順は作ってあります。試すかどうかは、サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」でチェックして決めます。`,
    searchAgain: 'もう一度さがす',
    createDrafts: '書き込みの手順を作る',
    openScenarios: '書き込みの手順を見る',
    candidatesHeading: '見つかった操作',
    /** 画面ごとの見出し（`path` はアドレスの後ろ）。 */
    pageHeading: (path: string): string => `${path} の画面`,
  },
  // SPEC-4: 詳細の画面は読むだけ（OK と開始のボタンは外した）。試すかは一覧のチェックで決める。
  scenario: {
    /** 次にすることの文（一覧のチェックへの案内）。 */
    nextCheck: `試すかどうかは、サイトの画面の「${WRITE_SCREENS_HEADING_TEXT}」でチェックして決めます。`,
    /** 9 の (4): フォームの登録で、作ったデータの ID の取り方を決められなかった（書き込みはできるが、書き換えはその登録からはできない）。 */
    recordIdUndetermined: '作ったデータを後で探せないので、この登録で作ったデータの更新は試せません（登録は試せます）。',
    /** 答え合わせのしかたを決められなかった。 */
    verificationMissing: '書き込んだ後に結果を確かめるしかたが決まらなかったので、この画面は試せません。',
    /** 推せなかった欄がある。 */
    rulesInsufficient: 'BeakSight が入れる値を決められない欄があるので、この画面は試せません。',
    /** 9 の (2): 書き換えの答え合わせを、登録の書き込みの手順から写した。 */
    verificationCopied: '答え合わせは登録のときと同じしかたで行います。',
    /** 書き換えの手順の、書き換えるデータがまだないとき。 */
    noPlannedTarget: '更新するデータがまだありません。点検で登録ができたら、その後の点検で更新を試します。',
  },
  ledger: {
    /** 行の数（`countText` は `formatCount` の結果）。 */
    count: (countText: string): string => `BeakSight が作ったデータは ${countText}です。`,
    none: 'BeakSight が作ったデータは、まだありません。',
    columns: {
      what: '何を作ったか',
      at: 'いつ',
      updated: '更新したか',
    },
    /** 行の「何を作ったか」（OP-3: `screenText` は画面の呼び名 `LOCAL_UI_WRITE_SCREENS_TEXT.screenName` の結果。アドレスの後ろは出さない）。 */
    what: (screenText: string): string => `${screenText}で登録したデータ`,
    updatedYes: (countText: string): string => `更新した（${countText}）`,
    updatedNo: 'まだ更新していない',
  },
  readChecks: {
    /** 見るだけの確かめの数（`countText` は `formatCount` の結果）。 */
    count: (countText: string): string => `見るだけの確かめは ${countText}あります。`,
    none: '見るだけの確かめは、まだありません。操作さがしの後に、BeakSight が答え合わせに使うものを作ります。',
    optional: 'この画面は、見るだけの点検をしたいときだけ使います。ふだんの書き込みの流れでは開かなくてかまいません。',
  },
} as const);

/** LU-13: 一覧の行から開く更新が送らずに止まったときの、更新の 1 行の文（`LOCAL_UI_WRITE_SCREENS_TEXT.lastResult.listRowUpdateNotSent` だけが使う）。 */
const LIST_ROW_UPDATE_NOT_SENT_TEXT = '更新できませんでした。';

const LIST_ROW_UPDATE_ROW_NOT_FOUND_TEXT = '更新できませんでした（作った行が一覧の最初のページに見つかりませんでした）。';

const LIST_ROW_UPDATE_OPENER_NOT_FOUND_TEXT = '更新できませんでした（一覧の行の『編集』が見つかりませんでした）。';

/**
 * OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'、4.1.2 の R1〜R3）: サイトの画面の「登録・更新を試せる画面」の一覧（チェックの欄つき）。
 * 一覧の上の 1 行、行の名前（画面の名前が取れないときの、やさしい形の 1 行）、行の状態、前の点検の結果の 1 行、保存できなかったときの 1 行。
 */
export const LOCAL_UI_WRITE_SCREENS_TEXT = deepFreeze({
  heading: WRITE_SCREENS_HEADING_TEXT,
  intro: 'チェックした画面では、点検のときに、テスト用のデータを 1 件登録し、1 回更新します。作ったデータは消しません。',
  none: '登録・更新を試せる画面は、まだ見つかっていません。点検をすると、見つかった画面がここに出ます。',
  /** 画面の名前が取れないときの、やさしい形の 1 行（`word` は path の、番号でない最後の区切り）。 */
  screenName: (word: string): string => (word.length === 0 ? '登録の画面' : `「${word}」の登録の画面`),
  /**
   * OP-G（指示書の 7）: 「登録・更新を試せる画面」の一覧で、見出しの取れない画面の名前（英字の path を出さない。`positionText` は、名前のない行の中の順の番号の
   * `formatInteger` の結果）。
   */
  unnamedScreen: (positionText: string): string => `登録の画面（${positionText}）`,
  /**
   * WDEDUP: 同じ画面の中で、同じ送り方になる操作をまとめた行の 1 行（`countText` は、まとめた操作の数の `formatInteger` の結果。2 以上のときだけ出す）。
   * `checkedCountText` は、まとめた操作のうちチェック済みの数（2 以上のときだけ渡す。ほかは null）。
   */
  sameSendCount: (countText: string, checkedCountText: string | null): string =>
    `この画面では、同じ送り方になる操作が ${countText} 件あるので、1 行にまとめています。${checkedCountText === null ? '' : `うち ${checkedCountText} 件をチェック済みです。`}`,
  /**
   * OP-2 の修正の 1 回目（判断 1）: メールや電話への知らせを送ることがある画面の行の 1 行（副作用の確認の 4 つの約束のうち、通知の約束をやさしい形にした文）。
   * チェックを入れることが、この確認を兼ねる。
   */
  mayNotify: 'この画面は、メールや電話への知らせを送ることがあります。テスト用のサイトで、だれにも届かない設定のときだけチェックしてください。',
  states: {
    CHECKED: 'チェックしています',
    CHECKABLE: 'チェックできます',
    RECHECK_NEEDED: '前にチェックした後で変わったことがあるので、チェックが外れました。もう一度チェックしてください。',
    NOT_CHECKABLE: 'この画面では試せません',
  },
  /**
   * OP-2 の修正の 2 回目（判断 2）: 試せない行の理由（種類ごとのやさしい 1 行。種類の振り分けは `write-screen-functions.ts` の `writeScreenNotCheckableKindOf`。
   * 網羅は `catalog-coverage.ts`）。
   */
  notCheckable: {
    SECRET_FIELD: 'パスワードなどの秘密に見える欄があるため、試せません。',
    DESTRUCTIVE: '消す・取り消すなどの操作に当たる欄があるため、試せません。',
    ANSWER_CHECK: '答え合わせのしかたを決められないため、試せません。',
    SITE_CHANGED: 'サイトの設定が変わったため、まだ試せません。もう一度点検すると、試せるようになります。',
    UNSUPPORTED: 'この画面の入力のしかたを扱えないため、試せません。',
    // OP-K（K2）: 本物のテスト環境で「扱えない」になった理由に合わせた 1 行。
    SECRET_KEY: '画面が自動で送る項目に、秘密に見える名前のものがあるため、試せません。',
    FIELD_SHAPE: '入れた値と、送る中身の結び付きが分からないため、試せません。',
    // WBF（DEF-291 の B1）: 保存の前に別の確かめを送る画面など、入れた値を送るところまで見届けられない。
    VALUES_NOT_SENT: '保存のときに入れた値が送られるところを見届けられないため、試せません。',
  },
  /**
   * OP-2 の修正の 2 回目（設計書 4.1.2 の R1）: 更新の 1 行。更新の画面は作ったデータがあるときにしか見つからないので、まだ見つからないときは次の点検で試す。
   * 見つかったが更新する欄を決められないときは、登録だけを試す。
   */
  update: {
    // WSO: 「チェックした画面だけ」の点検は操作さがしをしないので、更新の画面はサイトの全部の画面の点検で見つかる。
    NEXT_INSPECTION: '更新は、サイトの全部の画面を点検したときに試します。',
    NOT_DECIDABLE: '更新する欄を決められないため、登録だけを試します。',
    /** OP-F（安全のレビューの M-3）: 点検の中で見つかった更新の画面が知らせを送ることがあり、チェックがそれを確かめていない（更新は自動では承認しない）。 */
    MAY_NOTIFY: '更新の画面は、メールや電話への知らせを送ることがあります。もう一度チェックすると、更新も試します。',
    /** DEF-351: 更新の結果を確かめる方法がない（許可が必ず拒まれる）。更新は承認しない。 */
    NOT_VERIFIABLE: '更新の結果を確かめる方法が決められないため、登録だけを試します。',
    /** DEF-356: 最後の操作さがしで更新を確かめられなかった（承認は残る。次に同じ中身で見つかれば試す）。 */
    NOT_SEEN: '前の操作さがしでは、更新の操作を確かめられませんでした。サイトの全部の画面の点検で確かめられたら、更新も試します。',
    /** DEF-356: 更新の承認が外れている（中身が変わったなど）。登録は続ける。 */
    RECHECK_NEEDED: '更新の操作が変わったなどのため、今は登録だけを試します。チェックを入れ直すと、更新も試します。',
  },
  /** DEF-357: 最後の操作さがしで登録を確かめられなかった（押せなかった・読まなかった）、チェックした行の 1 行（チェックは外さない。確かめられるまで送らない）。 */
  createNotSeen: '前の操作さがしでは、この操作を確かめられませんでした。サイトの全部の画面の点検で確かめられたら、試します。',
  /**
   * LU-13 fix round 1（設計書 `2026-11-02-beaksight-list-row-update-design.md` 4.0 の D3、5.6）: 更新の 1 行が `NOT_DECIDABLE` で、同じ表の更新の画面が名前のない
   * 開き手（アイコンだけ）から開くものだけのときの文（`update.NOT_DECIDABLE` の代わり。状態は足さない）。理由の細部は記録にだけ残る。
   */
  updateOpenerUnnamed: 'この画面の更新は自動で扱えません。',
  lastResult: {
    heading: '前の点検の結果',
    created: '登録しました',
    /** OP-2 の修正の 2 回目（R1）: 更新の書き込みの手順がまだない行の、登録だけの 1 行。 */
    createdOnly: '登録しました。',
    createNotVerified: '登録は確かめられませんでした。',
    /**
     * RS5（設計書 `2026-12-10-beaksight-resume-all-stages-design.md` の D8）: 送ったかどうか分からない（`UNKNOWN`）回（まとめて実行の続きは、この画面に送らない。
     * 止まった理由の次にできることが、この一覧の行を見るよう言う）。
     */
    createUnknown: '登録を送ったかどうか分かりません。テスト用のサイトで確かめてください。',
    updated: '更新しました',
    updateNotVerified: '更新は確かめられませんでした',
    updateUnknown: '更新を送ったかどうか分かりません。テスト用のサイトで確かめてください',
    updateNotTried: '更新は試せませんでした',
    /** 登録の文と更新の文をつないだ 1 行（OP-H: どちらの文も句点で終わる）。 */
    line: (createText: string, updateText: string): string => `${createText}。${updateText}。`,
    /**
     * OP-F（設計者の判断の 4）: 最後の回が、送らずに締めた回（準備が通らなかった・止めた）のときの 1 行（`reason` は理由の文）。前に確かめた結果は、別の 1 行で残す。
     */
    notTried: (reason: string): string => `前回は試せませんでした。${reason}`,
    /** 最後の更新の回だけが、送らずに締めた回のとき。 */
    updateNotTriedLast: (reason: string): string => `前回は更新を試せませんでした。${reason}`,
    /** 送らずに締めた理由（`ACTION_BLOCK_REASONS`）のやさしい文。網羅は `catalog-coverage.ts`。 */
    notSentReasons: {
      PRECHECK_FAILED: '点検の中で止めたか、送る前の準備が整わなかったため、何も送っていません。',
      PAYLOAD_MISMATCH: '送る直前の確かめで、送る内容が決めたものと違ったため、何も送っていません。',
    },
    /**
     * LU-13（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.6）: 一覧の行から開く更新が送らずに止まったときの、更新の 1 行（短い 1 文。
     * `updateNotTriedLast` の代わりに出す）。鍵は送らずに止めた具体的な理由（`PRECHECK_FAILURE_DETAILS` のうち一覧の行の更新のもの）。理由から文への対応は
     * ここの 1 か所（網羅は `shared/write-screen-values.ts` の型）。理由の細部は記録にだけ残る。
     */
    listRowUpdateNotSent: {
      ROW_NOT_UNIQUE: LIST_ROW_UPDATE_ROW_NOT_FOUND_TEXT,
      OPENER_NOT_FOUND: LIST_ROW_UPDATE_OPENER_NOT_FOUND_TEXT,
      OPENER_UNNAMED: LIST_ROW_UPDATE_OPENER_NOT_FOUND_TEXT,
      OPENER_DELETE_LIKE: LIST_ROW_UPDATE_OPENER_NOT_FOUND_TEXT,
      PRIOR_VALUES_NOT_ACCEPTED: LIST_ROW_UPDATE_NOT_SENT_TEXT,
      TARGET_RECORD_UNUSABLE: LIST_ROW_UPDATE_NOT_SENT_TEXT,
    },
  },
  saving: '保存しています…',
  rejections: {
    PROFILE_NOT_FOUND: 'サイトが見つかりません。サイトの一覧から開き直してください。',
    MODE_SWITCH_FAILED: 'このサイトを書き込みに使えるようにできませんでした。ログインの設定を確かめてから、もう一度チェックしてください。',
    SCREEN_NOT_DRAFTABLE: 'この画面の登録・更新の手順を作れませんでした。点検をもう一度してから、チェックしてください。',
    SCREEN_NOT_FOUND: 'この画面が見つかりませんでした。画面を読み込み直してください。',
    FACTS_UNAVAILABLE: 'サイトの設定を読めませんでした。画面を読み込み直してください。',
    APPROVAL_REJECTED: 'この画面の登録・更新を有効にできませんでした。点検をもう一度してから、チェックしてください。',
  },
  requestFailed: '保存できませんでした。画面を読み込み直してください。',
  /**
   * 点検の要点の書き込みの 1 行（OP-G: 実際に送った段と結果から決める。前は書き込みの段があれば、結果によらず「登録・更新も行いました」の 1 つだった。決め方は
   * `shared/write-screen-values.ts` の `inspectionWriteOutcomeOf`。網羅は `catalog-coverage.ts`）。
   */
  inspectionWrite: {
    /** 登録も更新も確かめられた。 */
    WROTE: 'チェックした画面では登録・更新も行いました。',
    /** 登録だけを行い、確かめられた（更新の画面がまだない）。 */
    CREATED: 'チェックした画面では登録も行いました。',
    /** 送ったが確かめられなかったもの、または試せなかった画面がある。 */
    NOT_CONFIRMED: 'チェックした画面の登録・更新に、確かめられなかったものか、試せなかったものがあります。',
    /** チェックした画面があったが、1 つも試せなかった（何も送っていない）。 */
    NOT_TRIED: 'チェックした画面の登録・更新は、試せませんでした（何も送っていません）。',
  },
} as const);
