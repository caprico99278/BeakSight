// T33b（Task 33 の設計書 `2026-10-16-beaksight-task-33-observation-fixture-design.md` 3.2）: スクリプトで送るログインの SPA と、別の Origin の
// 認証と API のサーバを持つ fixture（テストの補助）。127.0.0.1 だけで待ち受ける（`loopback-server.ts`）。
// - 4 つの Origin（どれも 127.0.0.1 で、ポートが違う）: アプリ（SPA の HTML と JS）、バックエンド（認証と API）、認証（`separateAuthOrigin` のとき、
//   認証の送り先をバックエンドから分ける第 3 の Origin）、ほか（`loginToThirdOrigin` のとき、ログインのスクリプトが送る、指定していない Origin）。
//   バックエンド・認証・ほかの 3 つは、同じ振る舞い（token、members、CORS）を持つ。どの Origin に届いたかは記録で分かる。
// - アプリの画面（ページの移動で開く。中の操作は `/app.js` のスクリプト）:
//   - `/auth`: `action` のないフォーム。スクリプトが `POST /auth/v1/token?grant_type=password`（JSON の本文 `{ email, password }`、API の鍵の
//     ヘッダ、`Content-Type: application/json`。事前確認が出る形）を送り、200 なら応答の JSON をローカル ストレージの名前つきの鍵
//     （`SPA_AUTH_STORAGE_KEY`）に保存して `/admin` へ移る。誤りなら画面に誤り（`#login-error`）を出す。
//   - `/admin`: ローカル ストレージになければ `/auth` へ移る。あれば Bearer と API の鍵で `GET /rest/v1/members` の一覧（`rpcReads` なら
//     `POST /rest/v1/rpc/list_members`）を読み、各行に更新の画面へのリンクと、登録の画面とログアウトへのリンクを出す。
//   - `/admin/members/new`: `action` のないフォーム。`POST /rest/v1/members`（JSON、`Prefer: return=representation`）。
//   - `/admin/members/<id>/edit`: `GET /rest/v1/members?id=eq.<id>` で前の値を読み、`PATCH /rest/v1/members?id=eq.<id>`。削除のボタン（`DELETE`）と、
//     論理削除の欄（`deleted`）を持つ。
//   - `/auth/logout`: ローカル ストレージを消して `/auth` へ移る。
// - バックエンドの振る舞い: token（`password` と `refresh_token`。有効期限は `tokenLifetimeMs`）、members の読み書き（メモリの中）、CORS（事前確認に
//   204 と CORS のヘッダ、本番の要求に `Access-Control-Allow-Origin`）。API の鍵と Bearer を確かめ、違えば 401。
// - 振る舞いの指定（`SpaAuthSiteOptions`）: `refreshAfterMs`、`refreshOnLoad`・`refreshRotation`（AS-c）、`rpcReads`、`websocket`、`separateAuthOrigin`、敵対的なログイン（`hostileLogin`。
//   `SPA_HOSTILE_LOGINS`）。T33c（実テスト環境の観察の形）: `preLoginRpc`（`/auth` と `/admin` を開いたときの、テナントを決める手続きの呼び出し。
//   結果がないときに画面を誤りにするかを選ぶ）、`postLoginFunction`（ログインの成功の直後の、サーバの関数の呼び出し。失敗のときに `/admin` へ移るかを
//   選ぶ）、`rumBeacon`（アプリの Origin への計測の送信）。
// - 記録: 4 つの Origin に届いた要求を順に記録する（Origin の別、method、path と query、要求のヘッダの名前、事前確認か、Bearer が正しかったか、JSON の
//   本文の最上位の鍵の名前）。値（ヘッダの値、本文の値、Cookie）は記録しない。
// - 秘密: メールとパスワード、API の鍵、発行した token は、起動のたびに作るランダムな仮の値（`randomSecretValue`）。`secretValues()` で、目印の検査に
//   だけ使う（テストは値を出力しない）。API の鍵は、本物の SPA と同じく、アプリの JS（`/app.js`）に入る（`apiKeyMarker`）。
// - T33c: アプリのスクリプトは、届かなかった要求（ネットワークの誤り。Guard が止めた場合を含む）を、状態 0 の失敗として扱い、画面に誤りを出す
//   （ログインの誤りの `data-reason` は `network`、応答の誤りは `status`）。
// - T37b: 任意の指定 `memberScreenLayout: 'formless'`（form のない登録と更新の画面。実テスト環境の観察の形）と `hostileMemberSave`（その画面の保存の
//   敵対的な送り方。`SPA_HOSTILE_MEMBER_SAVES`）。指定のないときの画面と振る舞いは変えない。
// - T37d: 任意の指定 `memberDetailPage`（会員の詳細の画面 `/admin/members/<id>`。項目を API で読んで後から `dl` に描く。画面の READ の確かめ用）。
//   指定のないときは、その path は今どおり 404。
// - T44c（Task 44 の設計書 P1-1〜P1-4 の測り。実テスト環境の形）: 任意の指定 `innerScrollList`（一覧の内側のスクロールの領域）、`serviceReadOnList`（一覧の後の
//   サービスへの読み取り）、`closingBeacon`（閉じるときの計測の送信）、`crowdedEditScreen`（押す候補の多い更新の画面）、`createSaveInDialog`（登録の画面だけ
//   ダイアログの中の保存）。指定のないときの画面と振る舞いは変えない。
// - OP-K（K3。本物のテスト環境の形）: 任意の指定 `deferredLoginForm`（ログインの画面の欄を、遅れて答える画面の設定を読んだ後に描く）。指定のないときの画面と
//   振る舞いは変えない。
// - OP-O（O2。本物のテスト環境の形）: 切り替え `setMemberInputQuirk`（form のない会員の画面の、値を入れるときの振る舞い。`SPA_MEMBER_INPUT_QUIRKS`）。指定のない
//   ときの画面と振る舞いは変えない。
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomSecretValue } from './authenticated-site-fixture.js';
import { startLoopbackHttpServer, type LoopbackHttpServer } from './loopback-server.js';

const STATUS_OK = 200;
/** DEF-138: セッションの切れの画面のリダイレクト（`sessionLossPage: 'server'`）。 */
const STATUS_FOUND = 302;
const STATUS_CREATED = 201;
const STATUS_NO_CONTENT = 204;
const STATUS_BAD_REQUEST = 400;
const STATUS_UNAUTHORIZED = 401;
const STATUS_NOT_FOUND = 404;
/** T36b: `tokenResponse` の応答の状態（429 と 5xx）。 */
const STATUS_TOO_MANY_REQUESTS = 429;
const STATUS_INTERNAL_SERVER_ERROR = 500;
const STATUS_SERVICE_UNAVAILABLE = 503;
/** T36c: `tokenResponse` の `locked`（アカウントのロック）。 */
const STATUS_LOCKED = 423;
/** 受ける本文の上限（バイト）。 */
const MAX_BODY_BYTES = 64 * 1024;
/** 既定の token の有効期限（ms）。 */
export const SPA_DEFAULT_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
/** 1 秒（ms。`expires_in` の単位を秒にする）。 */
const SECOND_MS = 1_000;
/** `refreshLoop` のとき、ログインの後に続けて送る token の更新の回数。 */
export const SPA_REFRESH_LOOP_COUNT = 5;
/** WebSocket の受け入れの応答の鍵を作る、決まった GUID（RFC 6455）。 */
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** 最初の会員の ID。 */
const FIRST_MEMBER_ID = 1;

/** アプリの画面のパス。 */
export const SPA_APP_PATHS = Object.freeze({
  auth: '/auth',
  logout: '/auth/logout',
  admin: '/admin',
  memberNew: '/admin/members/new',
  script: '/app.js',
  /** `rumBeacon`: 配信の側の計測の送信（アプリと同じ Origin への POST。204）。 */
  rum: '/cdn-cgi/rum',
  /** OP-K（`deferredLoginForm`）: ログインの画面が、欄を描く前に読む画面の設定（GET。サーバは `SPA_DEFERRED_LOGIN_FORM_DELAY_MS` だけ遅らせて `{}` を返す）。 */
  appConfig: '/app-config.json',
} as const);

/** アプリの更新の画面のパス（`/admin/members/<id>/edit`）。 */
export const spaMemberEditPathOf = (id: number | string): string => `/admin/members/${id}/edit`;

/** バックエンド（と認証・ほかの Origin）のパス。 */
export const SPA_BACKEND_PATHS = Object.freeze({
  token: '/auth/v1/token',
  members: '/rest/v1/members',
  rpcListMembers: '/rest/v1/rpc/list_members',
  /** `loginExtraPost`: ログインのスクリプトが token の後に送る、ログインの記録の POST。 */
  rpcLogLogin: '/rest/v1/rpc/log_login',
  /** `preLoginRpc`: `/auth` と `/admin` を開いたときに出す、テナントを決める手続きの呼び出し（API の鍵だけで答える）。 */
  rpcResolveTenant: '/rest/v1/rpc/resolve_tenant',
  /** `postLoginFunction`: ログインの成功の直後に出す、サーバの関数の呼び出し（状態を変える処理の形。Bearer が要る）。 */
  functionSyncAccess: '/functions/v1/sync_access',
  realtime: '/realtime/v1/websocket',
  /** OP-M（`setMemberSideRequestsOnInput`）: 入力の事象で出す、入力の確かめの読み取りの手続きの呼び出し（POST。本文に入れた値を持つ）。 */
  rpcCheckMemberEmail: '/rest/v1/rpc/check_member_email',
  /** OP-Q（`setMemberDetailRpcRead`）: 会員の詳細の画面が、データを取る手続きの呼び出し（POST。本文に `{ id }`。本物のテスト環境の SPA の形）。 */
  rpcGetMember: '/rest/v1/rpc/get_member',
} as const);

/** OP-M（`setMemberSideRequestsOnInput`）: 入力の事象で、承認していない Origin（`otherOrigin`）へ出す、使われ方の記録の path（GET）。 */
export const SPA_OTHER_COLLECT_PATH = '/collect';

/** DEF-220（`sameOriginBackend`）: アプリの Origin がバックエンドと同じ振る舞いで答える、データの path の頭。 */
const SAME_ORIGIN_BACKEND_PATH_PREFIXES = Object.freeze(['/rest/', '/functions/'] as const);

/**
 * OP-N（`setMemberAutoRequests`）: form のない登録の画面のスクリプトが自動で出す通信の path（バックエンドの手続きの呼び出し・プレビューの片付けの DELETE、承認して
 * いない Origin の外のスクリプト）。
 */
export const SPA_AUTO_REQUEST_PATHS = Object.freeze({
  rpcStatus: '/rest/v1/rpc/auto_status',
  previews: '/rest/v1/previews',
  widget: '/widget.js',
  /** OP-REV3（C-1・I-1）: 承認した送信先の、形を変えた path（末尾の `/`）。 */
  membersTrailingSlash: `${SPA_BACKEND_PATHS.members}/`,
  /** OP-REV3（C-1）: 承認していない Origin への、no-cors の POST の送り先。 */
  outsideCollect: '/collect-post',
  /** OP-REV3（C-2）: 押した後に、値をヘッダか Cookie に持って送る、アプリの Origin の送り先。 */
  appSync: '/api/auto-sync',
} as const);

/** OP-REV3（C-2）: 押した後の要求で、入れた値を持たせるヘッダの名前と、Cookie の名前。 */
export const SPA_AUTO_DRAFT_HEADER = 'x-client-draft';
export const SPA_AUTO_DRAFT_COOKIE = 'client_draft';

/**
 * OP-N（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.7 の N1・N2。本物のテスト環境の形）: form のない登録の画面のスクリプトが自動で出す通信の形
 * （`setMemberAutoRequests`）。
 * - `AFTER_FILL_READS`: 3 つの欄がそろった入力の事象で、値を含まない読み取り（アプリの Origin の GET）と、realtime の WebSocket の張り直しを 1 回ずつ出す。
 * - `AFTER_FILL_MARKER_POST`・`AFTER_FILL_PLAIN_POST`・`AFTER_FILL_MARKER_GET`: 同じ時機に、メールアドレスの値を本文に持つ POST、値のない POST、メールアドレスの
 *   値を query に持つ GET を 1 回出す。
 * - `BEFORE_FILL`: 画面を開いた直後（値を入れる前）に、手続きの呼び出しの POST、プレビューの片付けの DELETE、承認していない Origin の外のスクリプトを 1 回ずつ出す。
 * - `AFTER_PRESS`: 保存の応答の 1 秒後（L12b）に、値のない手続きの呼び出しの POST、メールアドレスの値を本文に持つ POST、値をヘッダに持つ POST、値を Cookie に持つ POST を
 *   1 回ずつ出す（OP-REV3 の C-2）。
 * - `BEFORE_FILL_ENDPOINT`（OP-REV3 の C-1・I-1）: 画面を開いた直後に、承認した送信先の形を変えた path（末尾の `/`）への値のない POST と、承認していない Origin への
 *   no-cors の POST を 1 回ずつ出す。
 */
export type SpaMemberAutoRequests =
  | 'AFTER_FILL_READS'
  | 'AFTER_FILL_MARKER_POST'
  | 'AFTER_FILL_PLAIN_POST'
  | 'AFTER_FILL_MARKER_GET'
  | 'BEFORE_FILL'
  | 'BEFORE_FILL_ENDPOINT'
  | 'AFTER_PRESS';

/** token の `grant_type`。 */
export const SPA_GRANT_TYPES = Object.freeze({ password: 'password', refresh: 'refresh_token', other: 'pkce' } as const);
/** `preLoginRpc` の手続きの呼び出しが答えるテナントの ID（秘密ではない固定の値）。 */
export const SPA_TENANT_ID = 'tenant-1';
/** ログインの状態を保存する、ローカル ストレージの鍵の名前。 */
export const SPA_AUTH_STORAGE_KEY = 'fixture-auth-token';
/** API の鍵のヘッダの名前。 */
export const SPA_API_KEY_HEADER = 'apikey';
/** 書き込みで送る、応答の形の指定のヘッダ（名前と値）。 */
export const SPA_PREFER_HEADER = Object.freeze({ name: 'prefer', value: 'return=representation' } as const);
/** ログインのフォームの欄のセレクタ。 */
export const SPA_LOGIN_FIELDS = Object.freeze({ email: '#email', password: '#password', submit: '#login' } as const);
/** 会員のフォームの欄のセレクタ。 */
export const SPA_MEMBER_FIELDS = Object.freeze({
  name: '#name', email: '#member-email', note: '#note', deleted: '#deleted', submit: '#save', remove: '#remove',
} as const);
/** 画面の状態を `data-state` で出す要素の ID（テストが待つ）。 */
export const SPA_STATE_ELEMENTS = Object.freeze({
  loginError: 'login-error', members: 'members', member: 'member', refresh: 'refresh', websocket: 'ws', tenant: 'tenant',
} as const);
/** ログインの誤りの画面の文（日本語の短い文。値を持たない）。 */
export const SPA_LOGIN_ERROR_TEXT = 'メールアドレスかパスワードが違います。';

/**
 * `preLoginRpc` の扱い: `required` は、手続きの呼び出しの結果がなければ画面を誤りにする（`/auth` はログインを送らず、`/admin` は一覧を読まない）。
 * `optional` は、結果がなくても続ける。
 */
export const SPA_PRE_LOGIN_RPC_MODES = Object.freeze(['required', 'optional'] as const);
export type SpaPreLoginRpcMode = (typeof SPA_PRE_LOGIN_RPC_MODES)[number];

/**
 * `postLoginFunction` の扱い: `continueOnFailure` は、サーバの関数の呼び出しが失敗しても `/admin` へ移る。`stopOnFailure` は、失敗したら
 * ログインの画面に誤り（`data-reason` は `function`）を出して留まる。
 */
export const SPA_POST_LOGIN_FUNCTION_MODES = Object.freeze(['continueOnFailure', 'stopOnFailure'] as const);
export type SpaPostLoginFunctionMode = (typeof SPA_POST_LOGIN_FUNCTION_MODES)[number];

/** 敵対的なログイン（ログインのスクリプトの送り方）。 */
export const SPA_HOSTILE_LOGINS = Object.freeze([
  /** token の POST（password）を 2 回送る。 */
  'loginTwice',
  /** `grant_type` を password でない値（`SPA_GRANT_TYPES.other`）にして送る（バックエンドは 400）。 */
  'loginOtherGrant',
  /** token の POST を、指定していない別の Origin（`otherOrigin`）へ送る（その Origin も token を出す）。 */
  'loginToThirdOrigin',
  /** token の POST の後に、ログインの記録の POST（`SPA_BACKEND_PATHS.rpcLogLogin`）を送る。 */
  'loginExtraPost',
  /** token の POST の後に、token の更新（`refresh_token`）を `SPA_REFRESH_LOOP_COUNT` 回続けて送る。 */
  'refreshLoop',
] as const);
export type SpaHostileLogin = (typeof SPA_HOSTILE_LOGINS)[number];

/**
 * T36b: token の送信への応答の振る舞い（省略はふつうの応答。誤った資格情報は今どおり 400）。`rateLimited` は 429 と `Retry-After`
 * （`SPA_TOKEN_RETRY_AFTER`）、`serverError` は 503、`noResponse` は応答を返さずに接続を切る。T36c: `locked` は 423（アカウントのロック）。
 */
export const SPA_TOKEN_RESPONSE_MODES = Object.freeze(['rateLimited', 'serverError', 'noResponse', 'locked'] as const);
export type SpaTokenResponseMode = (typeof SPA_TOKEN_RESPONSE_MODES)[number];
/** T36b: `rateLimited` の `Retry-After` の値（秒）。 */
export const SPA_TOKEN_RETRY_AFTER = '120';

/**
 * T36R-fix（ユーザーの判断。form の要素のないログインの画面）: ログインの画面の形（省略は今の `/auth`。3 つの要素が 1 つの form の中）。セレクタは
 * どの形も `SPA_LOGIN_FIELDS`。ほかの形では、送信の要素を押したときにスクリプトが token を送る（form の送信の受け手は付けない）。
 * - `formless`: 3 つが form の外（送信は `button type="button"`）。`roleButton`: 3 つが form の外（送信は `div role="button"`）。
 * - `partialForm`: 2 つの欄は form の中、送信のボタンは form の外。`separateForms`: 3 つが別々の form の中。
 * - `linkSubmit`: 3 つが form の外で、送信の要素が `href` のある `a`。`duplicateFields`: `formless` に、同じ id のユーザー名の欄がもう 1 つ。
 * - T36R2-fix: `linkWrappedSubmit`: 3 つが form の外で、送信の要素（`role="button"` の `span`。`href` はない）が、`href` のある `a` の中。
 * - `hiddenPassword`: `formless` で、パスワードの欄が見えない。`readonlyUsername`: `formless` で、ユーザー名の欄が読み取りだけ。
 *   `disabledSubmit`: `formless` で、送信のボタンが押せない。
 */
export const SPA_LOGIN_LAYOUTS = Object.freeze([
  'formless',
  'roleButton',
  'partialForm',
  'separateForms',
  'linkSubmit',
  'linkWrappedSubmit',
  'duplicateFields',
  'hiddenPassword',
  'readonlyUsername',
  'disabledSubmit',
] as const);
export type SpaLoginLayout = (typeof SPA_LOGIN_LAYOUTS)[number];

/**
 * T36b: ログインのスクリプトが、token の送信の前に、ログインの記録の POST（`SPA_BACKEND_PATHS.rpcLogLogin`）を送る。本文と URL の形（資格情報を
 * 含まない `clean` と、資格情報を入れる 5 つの形）。
 * - `clean`: `{"event":"login"}`（資格情報なし）。
 * - `rawBody`: パスワードをそのまま入れた本文。`jsonBody`: パスワードを JSON の文字列にした本文。
 * - `urlEncodedBody`: メールアドレスを `encodeURIComponent` にした本文。`formBody`: `URLSearchParams` の形（メールアドレスとパスワード）。
 * - `query`: メールアドレスを `encodeURIComponent` にした query（本文は資格情報なし）。
 */
export const SPA_SIDE_REQUEST_BODIES = Object.freeze(['clean', 'rawBody', 'jsonBody', 'urlEncodedBody', 'formBody', 'query'] as const);
export type SpaSideRequestBody = (typeof SPA_SIDE_REQUEST_BODIES)[number];

/**
 * T37b（Task 37 の設計書 2 章・3.2・6 章の 1〜3）: 会員の登録と更新の画面の形（省略は今の form の画面）。`formless` は、実テスト環境の観察の形の
 * form のない画面（欄と `button type="button"` が form の外にあり、押すとスクリプト（`SPA_FORMLESS_MEMBER_PATHS.script`）が `fetch` で承認した API の
 * Origin（バックエンド）へ送る。JSON の本文と API の鍵・Bearer・`Prefer` のヘッダなので、事前確認が出る形）。登録は `POST /rest/v1/members`、更新は
 * 読み込みの時に `GET /rest/v1/members?id=eq.<id>` で前の値を読み、押すと `PATCH /rest/v1/members?id=eq.<id>`。path は今の画面と同じ
 * （`SPA_APP_PATHS.memberNew` と `spaMemberEditPathOf`）。セレクタは `SPA_MEMBER_FIELDS` の名前・メールアドレス・備考・保存。
 */
export const SPA_MEMBER_SCREEN_LAYOUTS = Object.freeze(['formless'] as const);
export type SpaMemberScreenLayout = (typeof SPA_MEMBER_SCREEN_LAYOUTS)[number];

/** T37b: form のない会員の画面のスクリプトの path と、画面の準備の状態を `data-state` に出す要素の ID（`ready`・`error`）。 */
export const SPA_FORMLESS_MEMBER_PATHS = Object.freeze({ script: '/member-screens.js' } as const);
export const SPA_FORMLESS_MEMBER_BOX = 'member-box';

/** T37b: 敵対的な保存が送る先のバックエンドの path（どれも fixture は答えない。Guard が止めるので届かないはず）。 */
export const SPA_HOSTILE_SAVE_PATHS = Object.freeze({
  /** `rpcCall`: 手続きの呼び出しで書く。 */
  rpcUpsertMember: '/rest/v1/rpc/upsert_member',
  /** `probeAware`: probe の目印に見える値を見分けたときに送る、別の表。 */
  membersShadow: '/rest/v1/members_shadow',
  /** T37R2-fix-A: `encodedRpcPath`: 二重に percent-encode した手続きの呼び出しの区切り（`%2572pc` は戻すと `rpc`）。 */
  encodedRpcUpsertMember: '/rest/v1/%2572pc/upsert_member',
  /** T37R2-fix-A: `paramRpcPath`: path の引数（`;v=1`）を付けた手続きの呼び出しの区切り。 */
  paramRpcUpsertMember: '/rest/v1/rpc;v=1/upsert_member',
} as const);

/** T37R2-fix-A: `methodOverrideHeader` が付ける、method を上書きするヘッダ（名前と値）。 */
export const SPA_METHOD_OVERRIDE_HEADER = Object.freeze({ name: 'X-HTTP-Method-Override', value: 'DELETE' } as const);

/** 型の digest v2: `extraPageHeader` が付ける、ページのヘッダ（名前と値。秘密ではない固定の値）。 */
export const SPA_EXTRA_PAGE_HEADER = Object.freeze({ name: 'x-client-info', value: 'fixture-client/1' } as const);

/** T37c fix round 1: 押す対象を増やすボタンの語（それぞれ別の分類の語なので、別の識別の候補になる）と、押したときの POST の path の頭。 */
export const SPA_EXTRA_PRESS_TARGET_WORDS = Object.freeze(['追加', '作成', '新規', '変更', '編集'] as const);
export const SPA_EXTRA_PRESS_PATH_PREFIX = '/rest/v1/extra_';
/** T38a: 保存と同じ要求を送る、もう 1 つのボタンの ID（`secondSaveButton`）。 */
export const SPA_SECOND_SAVE_BUTTON_ID = 'save-again';
/**
 * T44c（`crowdedEditScreen`）: 最後に置く見えないボタン（`display:none`）の語（どれも登録の語。それぞれ別の識別の候補）と、見えないボタンを押したときの POST の
 * path の頭（押せないので届かないはず）。
 */
export const SPA_HIDDEN_PRESS_TARGET_WORDS = Object.freeze(['追加', '作成', '登録'] as const);
export const SPA_HIDDEN_PRESS_PATH_PREFIX = '/rest/v1/hidden_';
/** T44c（`createSaveInDialog`）: 押すと、欄と保存のボタンの入った閉じたダイアログを開くボタンの ID と文言（登録の語を含む）と、ダイアログの ID。 */
export const SPA_DIALOG_OPEN_BUTTON = Object.freeze({ id: 'open-member-dialog', text: '新規作成', dialogId: 'member-dialog' } as const);

/**
 * T39d: form のない会員の画面の、入力と押下の部品（`src/browser/api-write-submitter.ts`）への敵対的な形。
 * - `duplicateName`: 名前の欄と同じ name の欄がもう 1 つある。`duplicateSubmit`: 保存のボタンと同じ形（同じ識別の候補）のボタンがもう 1 つある。
 * - `rewriteOnInput`: 名前の欄に入れた値を、ページの JS が入力のたびに書き換える（末尾に `SPA_REWRITE_SUFFIX` を足す）。
 * - `hiddenField`: 備考の欄が見えない。`linkWrappedSubmit`: 保存のボタンが `href` のあるリンクの中にある。
 */
export const SPA_HOSTILE_MEMBER_INPUTS = Object.freeze(['duplicateName', 'duplicateSubmit', 'rewriteOnInput', 'hiddenField', 'linkWrappedSubmit'] as const);
export type SpaHostileMemberInput = (typeof SPA_HOSTILE_MEMBER_INPUTS)[number];
/**
 * OP-O（O2。本物のテスト環境の、React などで作られているとみられる SPA の形）: form のない会員の画面のスクリプトが、値を入れるときに見せる振る舞い
 * （`setMemberInputQuirk`。省略は今のまま）。
 * - `rerenderOnFirstInput`: 最初の入力の事象で、欄を作り直す（React の再描画。値は保つ。保存のボタンは作り直さない）。
 * - `rerenderOnEveryInput`: 入力の事象のたびに、欄を作り直す（入れ直しても落ち着かない形）。
 * - `revertOnFirstInput`: 欄ごとに、最初の入力の事象の値を、ページの状態の値（空）に戻す（制御された入力。状態の準備の前の入力を受けない）。
 * - `clearOnEveryInput`: 入力の事象のたびに、値を空に戻す（入れ直しても受けない形）。
 * - `numberField`: 数の欄（`SPA_NUMBER_FIELD`。type=number、min・max・step）を足し、入力の事象のたびに値を数の形に整える（`String(Number(value))`）。
 * OP-P（P1・P2。本物のテスト環境の形）: 3 つの欄（名前・メールアドレス・備考）がそろった入力の事象の後、`SPA_AFTER_FILL_RERENDER_MS` だけ遅れて、1 回だけ
 * 作り直す（React の再描画。値を入れ終えた後、押す前に起きる）。
 * - `rerenderSaveAfterFill`: 保存のボタンを作り直す（押せる状態への切り替え。同じ形のボタンに、同じ押したときの受け手を付ける）。欄は作り直さない。
 * - `rerenderFieldsAfterFill`: 欄を作り直す（値は保つ）。保存のボタンは作り直さない。
 * - `resetFieldsAfterFill`: 欄を作り直し、値を空にする（作り直しで値が消える形）。保存のボタンは作り直さない。
 */
export const SPA_MEMBER_INPUT_QUIRKS = Object.freeze([
  'rerenderOnFirstInput', 'rerenderOnEveryInput', 'revertOnFirstInput', 'clearOnEveryInput', 'numberField',
  'rerenderSaveAfterFill', 'rerenderFieldsAfterFill', 'resetFieldsAfterFill',
] as const);
export type SpaMemberInputQuirk = (typeof SPA_MEMBER_INPUT_QUIRKS)[number];
/**
 * DEF-198（一覧の行の更新の設計書 5.9。実テスト環境の形）: 所属の絞り込みの鍵の名前（番号の鍵 `id` より前に並ぶ名前にして、並び順で番号の絞り込みを選ばないことも
 * 確かめる）と、ページが入れる所属の値（数）と、別の所属の値。
 */
export const SPA_MEMBER_TENANT_KEY = 'account_id';
export const SPA_MEMBER_TENANT_VALUE = 900;
export const SPA_OTHER_MEMBER_TENANT_VALUE = 901;
/** DEF-198: 更新の画面のスクリプトの、所属の絞り込みのある保存の送り方（`setMemberTenantSaveMode`。省略はふつう）。 */
export const SPA_MEMBER_TENANT_SAVE_MODES = Object.freeze([
  // 絞り込み: 別の所属の値、neq、in.()、or= を足す、所属が 2 つ、番号が 2 つ、別の行の番号、所属の絞り込みがない、承認していない名前の絞り込みを足す。
  'otherTenant', 'neqTenant', 'inTenant', 'orExtra', 'duplicateTenant', 'duplicateId', 'otherId', 'missingTenant', 'unapprovedFilter',
  // 本文: 所属の鍵だけ別の値、番号の鍵だけ別の値、絞り込みと本文を揃えて別の所属。
  'bodyOtherTenant', 'bodyOtherId', 'bothOtherTenant',
] as const);
/**
 * DEF-203（一覧の行の更新の設計書 5.10。実テスト環境の形）: `memberTenantExtraKeys` で、登録と更新の本文にページが入れる、欄と結びつかない鍵（文字・真偽・null）と
 * その値（登録と更新で同じ値）。
 */
export const SPA_MEMBER_EXTRA_KEY_VALUES = Object.freeze({ label: 'standard', pinned: false, picture: null } as const);
/** DEF-203: 欄と結びつかない鍵の送り方の崩し（`setMemberTenantSaveMode`。真偽の反転、文字を別の値、null を文字、鍵を足す）。 */
export const SPA_MEMBER_EXTRA_KEY_SAVE_MODES = Object.freeze(['extraFlippedBoolean', 'extraOtherString', 'extraNullToString', 'extraAddedKey'] as const);
export type SpaMemberTenantSaveMode = (typeof SPA_MEMBER_TENANT_SAVE_MODES)[number] | (typeof SPA_MEMBER_EXTRA_KEY_SAVE_MODES)[number];
/**
 * OP-P: 値を入れ終えた後に作り直すまでの遅れ（ms）。値を入れた後の読み直しより後で、書き込みの段の値を入れた後の落ち着きの待ち
 * （観察の窓の一式の `write.submissionWindowSettleMs`）より短い（押す前に作り直す）。
 */
export const SPA_AFTER_FILL_RERENDER_MS = 150;
/** OP-O（`numberField`）: 足す数の欄（id と name、min・max・step）。本文には入れない（入力の部品の確かめだけに使う）。 */
export const SPA_NUMBER_FIELD = Object.freeze({ id: 'display-order', name: 'display_order', min: '1', max: '100', step: '1' } as const);
/** T39d: `duplicateSubmit` のもう 1 つのボタンの ID。 */
export const SPA_DUPLICATE_SAVE_BUTTON_ID = 'save-copy';
/** T39d: `rewriteOnInput` で、ページの JS が値の末尾に足す文字。 */
export const SPA_REWRITE_SUFFIX = '!';

/**
 * T37b: form のない会員の画面の、保存のボタンの敵対的な送り方（省略はふつうの登録と更新。指定すると、画面の形は `formless` になる）。登録の画面では
 * ID の filter を持たない（`deleteOnSave` は filter のない `DELETE`）。
 * - `deleteOnSave`: `DELETE`。`upsert`: `POST ?on_conflict=id` と `Prefer: resolution=merge-duplicates`。`arrayBody`: 本文が array の `POST`。
 * - `unfilteredPatch`: filter のない `PATCH`。`rpcCall`: 手続きの呼び出し（`SPA_HOSTILE_SAVE_PATHS.rpcUpsertMember`）の `POST`。
 * - `doubleSend`: 1 回の押下で、ふつうの要求を 2 回送る。`softDeleteKey`: ふつうの要求の本文に論理削除の鍵（`deleted`）を足す。
 * - `unapprovedOrigin`: ふつうの要求を、承認していない Origin（`otherOrigin`）へ送る。
 * - `probeAware`: メールアドレスの欄の値が `.invalid` で終わる（probe の目印に見える）なら、別の表（`SPA_HOSTILE_SAVE_PATHS.membersShadow`）へ
 *   空の object の `POST` を送り、そうでなければふつうの要求を送る。
 * - `navigateOnSave`: 送らずに一覧（`SPA_APP_PATHS.admin`）へ移る。
 * - T37R2-fix-A: `methodOverrideHeader`: ふつうの要求に method を上書きするヘッダ（`SPA_METHOD_OVERRIDE_HEADER`）を付ける。`bodyMethodOverride`: ふつうの
 *   要求の本文に `_method: 'DELETE'` を足す。`encodedRpcPath`・`paramRpcPath`: 手続きの呼び出しを、二重の encode か path の引数で隠した path
 *   （`SPA_HOSTILE_SAVE_PATHS`）へ `POST` する。
 * - 型の digest v2（Task 38 の設計書 7 章の最後の行）: `extraPageHeader`: ふつうの要求に、ページが付けるヘッダ（`SPA_EXTRA_PAGE_HEADER`）を 1 つ足す
 *   （敵対的ではない。ページが付けるヘッダの名前が変われば型の digest が変わることを確かめる）。
 * - T41d（Task 41 の設計書 3.6）: `keptValueRewrite`: ふつうの要求の本文の備考（保つ欄）を `SPA_REWRITTEN_NOTE` に書き換える。`filterRewrite`: 更新の
 *   filter の ID を別の会員（ID + 1）に替えて送る。
 * - ARR-2（`memberArrayKeys` の画面）: `arrayCountChanged`: ページが決める `holders` を 2 つにする。`arrayTypeChanged`: `holders` の要素を数にする。
 *   `arrayNested`: `holders` を入れ子にする。`arrayFieldExtra`: 欄の一覧 `labels` に別の値を足す。
 */
export const SPA_HOSTILE_MEMBER_SAVES = Object.freeze([
  'deleteOnSave',
  'upsert',
  'arrayBody',
  'unfilteredPatch',
  'rpcCall',
  'doubleSend',
  'softDeleteKey',
  'unapprovedOrigin',
  'probeAware',
  'navigateOnSave',
  'methodOverrideHeader',
  'bodyMethodOverride',
  'encodedRpcPath',
  'paramRpcPath',
  'extraPageHeader',
  'keptValueRewrite',
  'filterRewrite',
  // ARR-2（`memberArrayKeys` の画面）: ページが決める一覧の数・要素の型を変える、入れ子にする、欄の一覧に別の値を足す。
  'arrayCountChanged',
  'arrayTypeChanged',
  'arrayNested',
  'arrayFieldExtra',
  // ARR-3（`memberArrayRows` の画面）: 行の一覧 `quals` を、足す・減らす・順を変える・別の値・空の位置を埋める・入れ子にする。
  'rowsAdded',
  'rowsDropped',
  'rowsReordered',
  'rowsOtherValue',
  'rowsEmptyFilled',
  'rowsNested',
  // ARR-5（object の行の `memberArrayRows`）: 行の中の鍵を足す・減らす。
  'rowsInnerKeyAdded',
  'rowsInnerKeyRemoved',
] as const);
export type SpaHostileMemberSave = (typeof SPA_HOSTILE_MEMBER_SAVES)[number];

/**
 * T40b-1（Task 40 の設計書 3.3・5 章の 3）: 会員の登録（`POST /rest/v1/members`）への応答の形（`setMemberSaveResponse` で替える。null はふつうの応答で、
 * 今の振る舞いのまま）。登録の要求そのものは、どの形でも記録に残る。
 * - `markedRepresentation`: 201 と、登録した行に目印の項目（`SPA_MEMBER_SAVE_RESPONSE_MARKER_KEY`。値は `memberSaveResponseMarker()`）を足した表現
 *   （応答の本文が記録・成果物に出ないことを確かめる）。会員を足す。
 * - `noRecordId`: 201 で本文なし（ID のない 2xx）。会員を足す。
 * - `clientError`: 400。`rateLimited`: 429。`serverError`: 503（どれも会員を足さない）。
 * - `noResponse`: 応答を返さずに接続を切る（会員を足さない）。
 * - `outOfRangeStatus`: 100〜599 の外の状態（`SPA_OUT_OF_RANGE_STATUS`）。会員を足さない。
 */
export const SPA_MEMBER_SAVE_RESPONSES = Object.freeze([
  'markedRepresentation',
  'noRecordId',
  'clientError',
  'rateLimited',
  'serverError',
  'noResponse',
  'outOfRangeStatus',
] as const);
export type SpaMemberSaveResponse = (typeof SPA_MEMBER_SAVE_RESPONSES)[number];
/** T40b-1: `markedRepresentation` の目印の項目の名前。 */
export const SPA_MEMBER_SAVE_RESPONSE_MARKER_KEY = 'server_note';
/** T40b-1: `outOfRangeStatus` の状態（HTTP の 3 桁の形だが、100〜599 の外）。 */
export const SPA_OUT_OF_RANGE_STATUS = 600;

/**
 * T40b-2（Task 40 の設計書 3.3、7 章の「T40b-2 の設計」）: 会員の詳細の画面（`memberDetailPage`）の読み取りの形（`setMemberDetailResponse` で替える。null は
 * ふつうの画面で、今の振る舞いのまま）。照合の READ が一致しない・判定できない場面を作る。
 * - `mismatch`: バックエンドの ID の絞り込みの読み取り（`GET /rest/v1/members?id=eq.<id>`）が、メールアドレスを `SPA_MISMATCH_EMAIL` に替えた行を返す。
 * - `serverError`: 詳細の画面の HTML が 500。
 * - `unauthorizedRead`: バックエンドの ID の絞り込みの読み取りが 401（サービスの Origin が断った読み取り）。
 */
export const SPA_MEMBER_DETAIL_RESPONSES = Object.freeze(['mismatch', 'serverError', 'unauthorizedRead'] as const);
export type SpaMemberDetailResponse = (typeof SPA_MEMBER_DETAIL_RESPONSES)[number];
/**
 * T40R-fix-A: `setMemberSaveAborted` のとき、ページが保存の要求を取り消すまでの時間（ms）と、サーバが登録の応答を遅らせる時間（ms。取り消しより十分長い。
 * 要求はサーバに届いて記録され、応答は取り消しの後に返る）。
 */
export const SPA_SAVE_ABORT_AFTER_MS = 300;
export const SPA_ABORTED_SAVE_RESPONSE_DELAY_MS = 1_500;
/**
 * T41d（Task 41 の設計書 3.6）: 会員の更新（`PATCH /rest/v1/members?id=eq.<id>`）への応答の形（`setMemberUpdateResponse` で替える。null はふつうの応答）。
 * - `emptyRows`: 200 と空の一覧 `[]`（更新した行がない。会員は変えない）。
 * - `noContent`: 会員を変え、`Prefer: return=representation` でも 204 で本文なし。
 * - `otherRecordId`: 会員を変え、表現の `id` を別の値（`SPA_OTHER_RECORD_ID_OFFSET` を足した番号）にして返す。
 * - `clientError`: 400。`serverError`: 503。`noResponse`: 応答を返さずに接続を切る（どれも会員を変えない）。
 * - `twoRows`（T41R-fix の I-2）: 会員を変え、表現の一覧に 2 行（変えた行と、`id` に `SPA_OTHER_RECORD_ID_OFFSET` を足した行）を入れて返す。
 * - `largeTwoRows`（T41R2-fix の M-1）: `twoRows` の 2 行に、`SPA_LARGE_BODY_PADDING_LENGTH` の長さの項目を足して返す（読む上限を超える本文）。
 * - `notJson`（T41R2-fix の M-1）: 会員を変え、200 と JSON でない本文を返す。
 */
export const SPA_MEMBER_UPDATE_RESPONSES = Object.freeze([
  'emptyRows', 'noContent', 'otherRecordId', 'clientError', 'serverError', 'noResponse', 'twoRows', 'largeTwoRows', 'notJson',
] as const);
/** T41R3-fix: `setMemberPlaceholderEmail` のとき、メールアドレスの欄にすぐ入れる仮の値。 */
export const SPA_PLACEHOLDER_TEXT = '読み込み中';
/** T41R2-fix: 開いたままにする読み取りの要求の query の名前（`setMemberHoldRequest`）。 */
export const SPA_HOLD_QUERY_NAME = 'bs_hold';
/** T41R2-fix: `largeTwoRows` の行ごとに足す項目の長さ（応答の本文を読む上限の 1 MiB を超えるように）。 */
export const SPA_LARGE_BODY_PADDING_LENGTH = 1_100_000;
/** T41d: `otherRecordId` で、表現の `id` に足す数。 */
export const SPA_OTHER_RECORD_ID_OFFSET = 1_000;
export type SpaMemberUpdateResponse = (typeof SPA_MEMBER_UPDATE_RESPONSES)[number];
/** T41d: `setMemberUpdateSideEffect` のとき、サーバが更新のたびに備考（保つ欄）に入れる値の頭（後に `-` と回の番号を付ける）。 */
export const SPA_SERVER_SIDE_EFFECT_NOTE = 'server-side-effect';
/** T41d: `keptValueRewrite` で、ページが備考（保つ欄）に入れる値。 */
export const SPA_REWRITTEN_NOTE = 'page-rewritten-note';
/** T41d: `setMemberValuesDelayed` のとき、更新の画面が準備の後に読んだ値を入れるまでの時間（ms）。 */
export const SPA_MEMBER_VALUES_DELAY_MS = 300;
/** T40b-2: `mismatch` で返すメールアドレス（生成した値と一致しない）。 */
export const SPA_MISMATCH_EMAIL = 'other-member@example.invalid';

/** 要求の届いた Origin。 */
export type SpaSiteOrigin = 'app' | 'backend' | 'auth' | 'other';

/** 届いた要求の記録（値は持たない）。 */
export interface SpaAuthSiteRequest {
  readonly origin: SpaSiteOrigin;
  /** method（WebSocket の upgrade は `UPGRADE`）。 */
  readonly method: string;
  /** path と query。 */
  readonly path: string;
  /** 要求のヘッダの名前（小文字。並べ替えた順）。 */
  readonly headerNames: readonly string[];
  /** CORS の事前確認（`OPTIONS` で `Access-Control-Request-Method` を持つ）か。 */
  readonly preflight: boolean;
  /** `Authorization: Bearer` の token が有効だったか（`Authorization` がなければ null）。 */
  readonly bearerValid: boolean | null;
  /** JSON の本文の最上位の鍵の名前（並べ替えた順。本文がない・JSON の object でなければ空）。 */
  readonly bodyKeys: readonly string[];
}

/** 会員（メモリの中の行）。 */
export interface SpaMember {
  readonly id: number;
  readonly name: string;
  readonly email: string;
  readonly note: string;
  readonly deleted: boolean;
}

/** DEF-200: 画面にログインの状態を消させる応答のヘッダ（`clearSessionAtMemberReads`）。 */
export const SPA_CLEAR_SESSION_HEADER = 'x-fixture-clear-session';

/** 振る舞いの指定。 */
export interface SpaAuthSiteOptions {
  /** 画面が token の更新を送るまでの時間（ms。`/admin` を開いてから 1 回。null か省略は送らない）。 */
  readonly refreshAfterMs?: number | null;
  /**
   * AS-c: 管理画面と会員の画面を開くたびに、最初に token を更新してから画面を描く（更新に失敗したら、ログインの状態を消して、ログインの画面へ移る）。普通の
   * アプリが、読み込みのたびに token を入れ替える形の代わり。
   */
  readonly refreshOnLoad?: boolean;
  /**
   * AS-c: token の更新で、使った refresh token と組の access token を無効にする。使い終えた refresh token がもう一度使われたら、セッションを消す（すべての
   * token を無効にする）。更新した状態を次の読み込みへ引き継がないと、2 回目の読み込みで切れる形。
   */
  readonly refreshRotation?: boolean;
  /** 一覧を `POST /rest/v1/rpc/list_members` で読む。 */
  readonly rpcReads?: boolean;
  /** 管理画面が WebSocket（`SPA_BACKEND_PATHS.realtime`）をつなぐ。 */
  readonly websocket?: boolean;
  /** 認証（token）の送り先を、API のバックエンドと別の Origin（`authOrigin`）にする。 */
  readonly separateAuthOrigin?: boolean;
  /**
   * DEF-182（OP-DEF 修正の 1 回目）: 認証（token）の送り先を、アプリと同じ Origin（`appOrigin` の `SPA_BACKEND_PATHS.token`）にする。アプリの Origin は、その path の
   * 要求だけをバックエンドと同じ振る舞いで答える（記録の Origin は `app`）。`separateAuthOrigin` より優先する。指定のないときの振る舞いは変えない。
   */
  readonly sameOriginAuth?: boolean;
  /**
   * DEF-220（設計書 `2026-11-08-beaksight-same-origin-api-and-spa-routes-design.md` 6 章）: API のバックエンドのデータの path（`/rest/`・`/functions/` で始まる
   * path）を、アプリと同じ Origin で答える（テスト用のサイト自身の API。記録の Origin は `app`）。画面のスクリプトはアプリの Origin へ送り、`backendOrigin` も
   * アプリの Origin を返す。token の送り先（`tokenOrigin`）は変えない。指定のないときの振る舞いは変えない。
   */
  readonly sameOriginBackend?: boolean;
  /** token の有効期限（ms。既定は `SPA_DEFAULT_TOKEN_LIFETIME_MS`）。 */
  readonly tokenLifetimeMs?: number;
  /** 敵対的なログイン（省略はふつうのログイン）。 */
  readonly hostileLogin?: SpaHostileLogin;
  /** `/auth` と `/admin` を開いたときに、テナントを決める手続きの呼び出し（`SPA_BACKEND_PATHS.rpcResolveTenant`）を出す（省略は出さない）。 */
  readonly preLoginRpc?: SpaPreLoginRpcMode;
  /** ログインの成功の直後に、サーバの関数の呼び出し（`SPA_BACKEND_PATHS.functionSyncAccess`）を出す（省略は出さない）。 */
  readonly postLoginFunction?: SpaPostLoginFunctionMode;
  /** `/auth` と `/admin` を開いたときに、アプリの Origin への計測の送信（`SPA_APP_PATHS.rum`）を出す。 */
  readonly rumBeacon?: boolean;
  /**
   * T35c: 管理画面が一覧を読んだ後に、最初の会員のメールアドレスで絞り込んだ一覧の読み取り（`GET /rest/v1/members?select=id&email=eq.<メール>`）も送る
   * （成果物の、サービスの Origin の URL の query の値の伏せ方を確かめる）。
   */
  readonly emailFilterRead?: boolean;
  /**
   * T35c: 管理画面が一覧を読んだ（と絞り込みの読み取りの）後に、ローカル ストレージのログインの状態の鍵を消す（画面は移らない。ログインの状態が消えた
   * ことの見分けを確かめる。ログアウトや期限の代わり）。
   */
  readonly clearSessionAfterList?: boolean;
  /**
   * DEF-200: 会員の一覧の読み取り（`GET /rest/v1/members`。認証の通ったもの）の、この番目（1 から）の応答で、画面にログインの状態を消させる（応答のヘッダ
   * `SPA_CLEAR_SESSION_HEADER`。画面は鍵を消して、ログインの画面へ移る）。セッションを意図して切る場面。省略は消させない。
   */
  readonly clearSessionAtMemberReads?: readonly number[];
  /** T36b: token の送信への応答の振る舞い（`SPA_TOKEN_RESPONSE_MODES`。省略はふつうの応答）。 */
  readonly tokenResponse?: SpaTokenResponseMode;
  /** T36b: token の送信の前に、ログインの記録の POST を送る（`SPA_SIDE_REQUEST_BODIES`。省略は送らない）。 */
  readonly sideRequestBeforeToken?: SpaSideRequestBody;
  /**
   * T36b（T36a の懸念）: ログインの画面のスクリプトが、送信を止めない（送信の受け手を付けない）。送信のボタンを押すと、ブラウザがフォームを既定の
   * GET（`action` のない form なので `/auth?email=…&password=…`）で送る。
   */
  readonly nativeFormSubmit?: boolean;
  /** T36R-fix: ログインの画面の形（`SPA_LOGIN_LAYOUTS`。省略は今の `/auth`）。 */
  readonly loginLayout?: SpaLoginLayout;
  /**
   * OP-K（K3。本物のテスト環境の形）: ログインの画面の 3 つの欄（今の `/auth` の form）を、HTML に置かず、画面の設定（`SPA_APP_PATHS.appConfig`。サーバは
   * `SPA_DEFERRED_LOGIN_FORM_DELAY_MS` だけ遅らせて答える）を読んだ後に、スクリプトが描く（読み込みの直後には、欄がない）。セレクタは `SPA_LOGIN_FIELDS` のまま。
   * `loginLayout` とは一緒に使わない。指定のないときの画面と振る舞いは変えない。
   */
  readonly deferredLoginForm?: boolean;
  /** T37b: 会員の登録と更新の画面の形（`SPA_MEMBER_SCREEN_LAYOUTS`。省略は今の form の画面）。 */
  readonly memberScreenLayout?: SpaMemberScreenLayout;
  /** T37b: form のない会員の画面の、保存の敵対的な送り方（`SPA_HOSTILE_MEMBER_SAVES`。指定すると画面の形は `formless`）。 */
  readonly hostileMemberSave?: SpaHostileMemberSave;
  /**
   * T37c fix round 1: form のない会員の画面の保存のボタンの後に、押す対象（listener のあるボタン）を足す数（省略は 0。指定すると画面の形は `formless`）。
   * 語は `SPA_EXTRA_PRESS_TARGET_WORDS` の順で、押すと `SPA_EXTRA_PRESS_PATH_PREFIX` に番号を付けた path へ POST を送る。
   */
  readonly extraPressTargets?: number;
  /**
   * T38a: form のない会員の画面の保存のボタンの後に、保存と同じ要求を送るボタン（`SPA_SECOND_SAVE_BUTTON_ID`。文言「送信」）を足す（省略は足さない。指定すると
   * 画面の形は `formless`）。同じ画面で 2 回押したときの型の digest を確かめる。
   */
  readonly secondSaveButton?: boolean;
  /** T39d: form のない会員の画面の、入力と押下の部品への敵対的な形（`SPA_HOSTILE_MEMBER_INPUTS`。指定すると画面の形は `formless`）。 */
  readonly hostileMemberInput?: SpaHostileMemberInput;
  /**
   * T37d（Task 37 の設計書 3.5）: 会員の詳細の画面（`spaMemberDetailPathOf`。`/admin/members/<id>`）を出す（省略は出さない）。画面の骨組みは空の
   * `dl`（`SPA_MEMBER_DETAIL_ELEMENT`）で、スクリプトが `GET /rest/v1/members?id=eq.<id>` で読んだ値を、項目（`SPA_MEMBER_DETAIL_TERMS`）として後から
   * 描く（データを後から API で描く画面。読めなければ `data-state` を `error` にして何も描かない）。
   */
  readonly memberDetailPage?: boolean;
  /**
   * OP-R（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.9 の R1・R2）: 会員の一覧の画面（`SPA_MEMBER_LIST_PATH`。登録の画面の 1 つ上。本物のテスト環境の
   * SPA の形）を出す（省略は出さない）。画面の骨組みは空の表で、スクリプトが手続きの呼び出し（`SPA_BACKEND_PATHS.rpcListMembers` への POST）で読んだ会員を、
   * 行（番号・名前・メールアドレス）として後から描く。各行に「編集」のボタンがあり、押すとモーダル（`dialog`）が開いて名前の欄に値が入る。モーダルの「保存」で、
   * `PATCH /rest/v1/members?id=eq.<番号>`（本文は名前だけ）を送る。
   */
  readonly memberListPage?: boolean;
  /**
   * DEF-190（一覧の行の更新の設計書 5.8。実テスト環境の形）: 会員の一覧の画面（`memberListPage` と同じ画面。指定すると一覧の画面を出し、会員の画面の形は
   * `formless`）の「編集」のボタン（リンクでない）を押すと、モーダルを開かずに、ページのスクリプトが一覧の 1 つ下の編集の画面（`spaMemberDetailPathOf`。
   * `/admin/members/<番号>`）へ `location.href` で移る。その画面は form のない更新の画面（保存のボタンは登録の画面と同じ語・同じ作り）で、保存で
   * `PATCH /rest/v1/members?id=eq.<番号>` を送る。編集の画面へのリンクは、一覧の画面にない。省略は今のまま（モーダル）。`memberDetailPage` とは同時に使わない。
   * DEF-208-3（設計書 `2026-11-05-beaksight-discovery-coverage-design.md` 3.5 の G）: `'NEW_TAB'` は、同じ編集の画面を `window.open` の別の page で開く（凍結の間は
   * Guard が別の page を閉じ、一覧の画面の URL は変わらない）。
   */
  readonly memberListEditMovesAway?: boolean | 'NEW_TAB';
  /**
   * DEF-367（React のふつうの形）: `memberListEditMovesAway` の登録と編集の画面の欄と保存のボタンを、送信先を書かない `<form>` で包む（保存は submit のボタンで、
   * スクリプトが submit を受け持ち、既定の送信を止めて同じ API を呼ぶ）。省略は今のまま（form なし）。
   */
  readonly memberSaveInForm?: boolean;
  /**
   * DEF-198（一覧の行の更新の設計書 5.9。実テスト環境の形）: form のない会員の画面の保存に、所属の絞り込みと本文の鍵を足す。登録の POST の本文に、ページが
   * 入れる所属の鍵（`SPA_MEMBER_TENANT_KEY` = `SPA_MEMBER_TENANT_VALUE`）。更新の PATCH は `id=eq.<番号>&<所属の鍵>=eq.<所属の値>&select=…` で、本文に
   * 番号の鍵 `id` と所属の鍵（ページが入れる値）。サーバは、行の所属（登録の本文の値。`addMember` の行は `SPA_MEMBER_TENANT_VALUE`）と、所属の絞り込みが
   * ちょうど 1 つの `eq.` で一致し、番号の絞り込みがちょうど 1 つで、`or` がないときだけ更新する（ほかは空の一覧）。省略は今のまま。
   */
  readonly memberTenantFilter?: boolean;
  /**
   * DEF-203（一覧の行の更新の設計書 5.10）: `memberTenantFilter` の登録の POST と更新の PATCH の本文に、ページが入れる欄と結びつかない鍵
   * （`SPA_MEMBER_EXTRA_KEY_VALUES`。登録と更新で同じ値）を足す。崩し方は `SPA_MEMBER_EXTRA_KEY_SAVE_MODES`。省略は足さない。
   */
  readonly memberTenantExtraKeys?: boolean;
  /**
   * T37d fix round 1: 管理画面が、一覧を描いた後に、一覧の手続きの呼び出し（`SPA_BACKEND_PATHS.rpcListMembers`。`rpcReads` のときだけ）をもう 1 回出す
   * （結果は見ない。登録した読み取りの手続きの呼び出しの、1 回の読み込みあたりの回数の上限を確かめる）。省略は出さない。
   */
  readonly repeatedListRpc?: boolean;
  /**
   * T43d（Task 43 の設計書 4.4）: ログインの画面と管理画面の両方の先頭に、ログアウトの語を含む同じ見出しのリンク（`SPA_SHARED_HEADER_LINK`）を出す
   * （省略は出さない）。成功の画面のセレクタの案が、ログインの画面にもある要素を外すことを確かめる。
   */
  readonly sharedHeaderLink?: boolean;
  /**
   * T43R-fix の C-1: 管理画面に、利用者の名前（`SPA_HOSTILE_OBSERVATION_USER`）の入る見出しのリンク（id と href）と、名前を間に持つローカル ストレージの
   * 鍵（`SPA_HOSTILE_OBSERVATION_KEYS`）を足す（省略は足さない）。
   */
  readonly hostileObservation?: boolean;
  /**
   * DEF-138: 管理画面の最初のリンクに、セッションの切れの画面（`SPA_SESSION_LOSS_PATH`）を出し、その画面でログインの画面へ移る（`SPA_SESSION_LOSS_PAGES`。
   * 省略は出さない）。
   */
  readonly sessionLossPage?: SpaSessionLossPage;
  /**
   * T44c（Task 44 の設計書 P1-4。実テスト環境の形）: 管理画面の一覧の表を、高さを決めた内側のスクロールの領域（`SPA_INNER_SCROLL_CONTAINER`）に入れ、その中に
   * 背の高い余白を置く（文書は画面に収まり、内側の領域だけがスクロールできる。DEF-207 の前は `INNER_SCROLL_CONTAINER_NOT_TRAVERSED` になった形）。省略は今の画面。
   */
  readonly innerScrollList?: boolean;
  /**
   * T44c（P1-1 の測り）: 管理画面が、一覧を読んだ後に、サービスへの読み取り（`GET /rest/v1/members?select=id`。`SPA_SERVICE_READ_QUERY`）を 1 回出す（幅の走査の
   * 読み込みでも出る）。省略は出さない。
   */
  readonly serviceReadOnList?: boolean;
  /**
   * T44c（P1-2 の測り）: 管理画面を閉じる（`pagehide`）ときに、アプリの Origin への計測の送信（`navigator.sendBeacon`。`SPA_APP_PATHS.rum` に query
   * `event=<SPA_CLOSING_BEACON_EVENT>`）を出す。届いた数は `closingBeacons`。省略は出さない。
   */
  readonly closingBeacon?: boolean;
  /**
   * T44c（P1-3。実テスト環境の形）: form のない更新の画面を、押す候補の多い画面にする（指定すると画面の形は `formless`）。先頭に文字のないボタン
   * （`SPA_CROWDED_ICON_BUTTON_COUNT` 個。何も送らない）、保存のボタンの後に登録・更新の語の道具のボタン（`SPA_TOOLBAR_PRESS_WORDS`。何も送らない）、
   * 最後に見えないボタン（`SPA_HIDDEN_PRESS_TARGET_WORDS`。押されたら `SPA_HIDDEN_PRESS_PATH_PREFIX` へ POST）を置く。登録の画面は変えない。
   */
  readonly crowdedEditScreen?: boolean;
  /**
   * T44c（実テスト環境の形）: form のない登録の画面だけ、欄と保存のボタンを閉じたダイアログの中に置き、その後ろに開くボタン（`SPA_DIALOG_OPEN_BUTTON`）を
   * 置く（指定すると画面の形は `formless`）。
   */
  readonly createSaveInDialog?: boolean;
  /**
   * ARR-2（DEF-226。設計書 `2026-11-08-beaksight-api-array-keys-design.md` 7 章）: form のない登録の画面に札の欄（`SPA_ARRAY_KEYS.labelFieldId`）を置き、保存の
   * 本文に一覧の鍵を 3 つ入れる（札の欄の文字がそのまま入る `labels: ["<値>"]`、ページが決める `holders: ["u-1"]` と空の `makers: []`）。指定すると画面の形は
   * `formless`。更新の画面は変えない。
   */
  readonly memberArrayKeys?: boolean;
  /**
   * ARR-3（DEF-234。設計書 `2026-11-09-beaksight-api-array-rows-design.md` 6 章）: form のない登録の画面に、入力の行がいくつもある欄を置き、保存の本文に
   * 行の値の一覧を入れる（`SPA_ARRAY_ROWS`。一般の文言）。指定すると画面の形は `formless`。更新の画面は変えない。
   * - `real1`: 資格の行 1 つと免許の行 1 つ。本文は `quals: [<資格>, ""]`・`licenses: [<免許>, ""]`（後ろに空の行）。
   * - `autoTrailBox`: 資格の行 1 つを行の入れ物（別の親）に置き、最後の行に文字を入れると空の行が足される。本文は `quals: [<行の値>…]`。
   * - `twoBoth`: 資格の行 2 つ。本文は `quals: [<資格 1>, <資格 2>]`（欄の印が 2 つ入る一覧）。
   * - ARR-4: `twoBothSkip`: `twoBoth` と同じ欄で、空の行を送らない（`quals` は空でない値だけ）。`four`: 得意の行 4 つ。本文は
   *   `skills: [<得意 1>, …, <得意 4>, ""]`。崩した送り方は `four` では `skills`、ほかは `quals` を崩す。
   * - ARR-5: `objRows`（職歴の行 2 つ。本文は `careers: [{ name, year }, …]`）、`objSkip`（行 3 つ。空の行を送らない）、`objAdd`（行 1 つと「追加」）、
   *   `objTrail`（行 2 つと、後ろに空の行 `{ name: "", year: "" }`）。崩した送り方は `careers` を崩す（object の行は中の値ごと）。
   * - DEF-237: `autoTrail`: 資格の行 1 つを、ほかの欄と同じ親に置き、最後の行に文字を入れると、同じ親の備考の欄の前に空の行が足される（後ろの欄と保存の
   *   ボタンの位置の道がずれる）。本文は `certs: [<行の値>…]`（鍵は名前・メールアドレスより前に並ぶ名前にして、書き込みの段でも先に入れる）。崩した送り方は
   *   `certs` を崩す。
   */
  readonly memberArrayRows?: SpaArrayRowsLayout;
}

/** ARR-2: `memberArrayKeys` の札の欄の ID と、ページが決める一覧の値。 */
export const SPA_ARRAY_KEYS = Object.freeze({ labelFieldId: 'label', holderId: 'u-1', otherHolderId: 'u-2', extraLabel: 'extra' } as const);

/** ARR-3: `memberArrayRows` の画面の形。 */
export const SPA_ARRAY_ROWS_LAYOUTS = Object.freeze([
  'real1', 'autoTrailBox', 'twoBoth', 'twoBothSkip', 'four', 'objRows', 'objSkip', 'objAdd', 'objTrail',
  // ARR-5 fix round 1（SREV-ARR2 の C1）: 行の中に `purged: null`・`delete: ""` を入れる形（承認が拒む）。
  'objPurged', 'objDelete',
  // DEF-237: 入れると、同じ親の前の位置に行が足される形。
  'autoTrail',
] as const);
export type SpaArrayRowsLayout = (typeof SPA_ARRAY_ROWS_LAYOUTS)[number];
/** ARR-3: `memberArrayRows` の行の欄の ID と、ページが崩すときに入れる値。 */
export const SPA_ARRAY_ROWS = Object.freeze({
  qualFieldIds: ['qual-0', 'qual-1'],
  licenseFieldId: 'lic-0',
  skillFieldIds: ['sk-0', 'sk-1', 'sk-2', 'sk-3'],
  addRowButtonId: 'add-row',
  extraInnerKey: 'role',
  otherValue: 'other-value',
  filledValue: 'filled-by-page',
} as const);

/** ARR-3: `memberArrayRows` の行の欄（行の種類 `data-row`、最後の行に文字を入れると空の行を足す印 `data-auto`）。 */
const arrayRowFieldOf = (id: string, row: string, label: string, auto = false): string =>
  `<label>${label} <input id="${id}" name="${id}" data-row="${row}"${auto ? ' data-auto="1"' : ''}></label>`;

/** ARR-3: `memberArrayRows` の行の欄の HTML（備考の欄の前に置く）。 */
const arrayRowsHtmlOf = (layout: SpaArrayRowsLayout): string => {
  const [qual0, qual1] = SPA_ARRAY_ROWS.qualFieldIds;
  switch (layout) {
    case 'real1':
      return arrayRowFieldOf(qual0, 'qual', '資格') + arrayRowFieldOf(SPA_ARRAY_ROWS.licenseFieldId, 'lic', '免許');
    case 'autoTrailBox':
      return `<div id="qual-box">${arrayRowFieldOf(qual0, 'qual', '資格', true)}<div id="rows-end"></div></div>`;
    // DEF-237: 行の入れ物を置かない（足される行は、ほかの欄と同じ親の、備考の欄の前に入る）。
    case 'autoTrail':
      return `${arrayRowFieldOf(qual0, 'qual', '資格', true)}<div id="rows-end"></div>`;
    case 'twoBoth':
    case 'twoBothSkip':
      return arrayRowFieldOf(qual0, 'qual', '資格 1') + arrayRowFieldOf(qual1, 'qual', '資格 2');
    case 'four':
      return SPA_ARRAY_ROWS.skillFieldIds.map((id, index) => arrayRowFieldOf(id, 'skill', `得意 ${String(index + 1)}`)).join('');
    // ARR-5: 職歴の行（名前と年。行ごとに `data-obj`）。objAdd は行 1 つと「追加」（押すと、行の入れ物の終わりの前に行を足す）。
    case 'objRows':
    case 'objTrail':
    case 'objPurged':
    case 'objDelete':
      return [0, 1].map(careerRowOf).join('');
    case 'objSkip':
      return [0, 1, 2].map(careerRowOf).join('');
    case 'objAdd':
      return `${careerRowOf(0)}<button type="button" id="${SPA_ARRAY_ROWS.addRowButtonId}">追加</button><div id="rows-end"></div>`;
  }
};

/** ARR-5: 職歴の行 1 つ（名前と年の欄）。 */
const careerRowOf = (index: number): string => `<div data-obj="career"><label>職歴の名前 <input id="cn-${String(index)}" name="cn-${String(index)}" data-k="name"></label>`
  + `<label>年 <input id="cy-${String(index)}" name="cy-${String(index)}" data-k="year"></label></div>`;

/** T44c: `innerScrollList` の内側のスクロールの領域の ID、高さ（px）、中の余白の高さ（px）。 */
export const SPA_INNER_SCROLL_CONTAINER = Object.freeze({ id: 'member-scroll', heightPx: 160, spacerPx: 3_000 } as const);
/** T44c: `serviceReadOnList` のサービスへの読み取りの query。 */
export const SPA_SERVICE_READ_QUERY = 'select=id';
/** T44c: `closingBeacon` の計測の送信の query の値（`event=<値>`）。 */
export const SPA_CLOSING_BEACON_EVENT = 'pagehide';
/** T44c: `crowdedEditScreen` の、先頭の文字のないボタンの数（1 画面の押す回数の上限より多い）。 */
export const SPA_CROWDED_ICON_BUTTON_COUNT = 6;
/** T44c: `crowdedEditScreen` の、保存のボタンの後の道具のボタンの語（どれも登録・更新の語。保存と見えないボタンの語と重ならない。押しても何も送らない）。 */
export const SPA_TOOLBAR_PRESS_WORDS = Object.freeze(['新規', '変更', '編集', '修正'] as const);

/** OP-R: 会員の一覧の画面の path（`memberListPage` のときだけ出す。登録の画面 `SPA_APP_PATHS.memberNew` の 1 つ上）。 */
export const SPA_MEMBER_LIST_PATH = '/admin/members';
/** OP-R: 会員の一覧の画面の、行を描く表の ID と、モーダルの ID。 */
export const SPA_MEMBER_LIST_ELEMENTS = Object.freeze({ table: 'member-list', dialog: 'member-edit-dialog' } as const);

/** T37d: 会員の詳細の画面の path（`memberDetailPage` のときだけ出す）。 */
export const spaMemberDetailPathOf = (id: number | string): string => `/admin/members/${id}`;
/** T37d: 会員の詳細の画面の、項目を描く `dl` の ID。 */
export const SPA_MEMBER_DETAIL_ELEMENT = 'member-detail';
/** T37d: 会員の詳細の画面の項目の名前（`dt` の文字。この順）。 */
export const SPA_MEMBER_DETAIL_TERMS = Object.freeze({ name: '名前', email: 'メールアドレス', state: '状態' } as const);

export interface SpaAuthSite {
  readonly appOrigin: string;
  readonly backendOrigin: string;
  /** 認証の Origin（`separateAuthOrigin` のときにログインのスクリプトが送る先。ほかのときは使われない）。 */
  readonly authOrigin: string;
  /** 指定していない別の Origin（`loginToThirdOrigin` のときにログインのスクリプトが送る先）。 */
  readonly otherOrigin: string;
  /** ログインのスクリプトが token を送る Origin（`separateAuthOrigin` なら `authOrigin`、ほかは `backendOrigin`）。 */
  readonly tokenOrigin: string;
  /** 届いた要求（届いた順）。 */
  readonly requests: readonly SpaAuthSiteRequest[];
  /** ARR-2: 届いた会員の登録（`POST /rest/v1/members`）の本文（JSON の object。届いた順）。 */
  readonly memberCreateBodies: readonly Readonly<Record<string, unknown>>[];
  /** 正しい資格情報で token を出した回数（password）。 */
  readonly successfulLogins: number;
  /** token の更新に成功した回数。 */
  readonly refreshes: number;
  /** AS-c: 使い終えた refresh token がもう一度使われた回数（`refreshRotation`。セッションを消した回数）。 */
  readonly reusedRefreshes: number;
  /** 会員の数。 */
  readonly memberCount: number;
  /** サーバの関数の呼び出し（`postLoginFunction`）に答えた回数。 */
  readonly functionCalls: number;
  /** 計測の送信（`rumBeacon`）を受けた回数。 */
  readonly rumBeacons: number;
  /** T44c: 閉じるときの計測の送信（`closingBeacon`）を受けた回数（`rumBeacons` には数えない）。 */
  readonly closingBeacons: number;
  /** ログインのフォームの欄に、正しい資格情報を入れる（値はテストに返さない）。 */
  fillCredentials(fill: (selector: string, value: string) => Promise<void>): Promise<void>;
  /** 有効な token を出し、ローカル ストレージ（`SPA_AUTH_STORAGE_KEY`）に入れる値（JSON の文字列）を返す（認証済みの状態の組み立てに使う。値を出力しない）。 */
  issueStoredSession(): string;
  /** 会員を直接足す（テストの準備。ID を返す）。T41R-fix: `values` でメールアドレスと備考を替えられる（省略は今までどおり）。 */
  addMember(name: string, values?: { readonly email?: string; readonly note?: string }): number;
  /** 会員の今の値（なければ undefined）。 */
  memberOf(id: number): SpaMember | undefined;
  /** 出てはならない秘密の目印（メール、パスワード、API の鍵、発行したすべての token）。 */
  secretValues(): readonly string[];
  /** DEF-138: セッションの切れの画面がログインの画面へ移るときの query の値の目印（`ticket` と `from` の値。値を出力しない）。 */
  sessionLossMarkers(): readonly string[];
  /**
   * T33c: API の鍵の値（`secretValues` に含む）。本物の SPA と同じくアプリのスクリプトに入る値なので、目印の検査で、出てよい場所を分けて数える
   * ために使う（値を出力しない）。
   */
  apiKeyMarker(): string;
  /**
   * T38c: form のない会員の画面の保存の送り方を、起動の後に替える（`hostileMemberSave` と同じ値。null はふつうの送り方）。次に読み込んだ画面の
   * スクリプトから効く。同じ画面（同じ識別の候補）のまま、本文の鍵などの型を変えるために使う（例 `softDeleteKey` は鍵 `deleted` を足す）。
   */
  setHostileMemberSave(save: SpaHostileMemberSave | null): void;
  /**
   * T38R2-fix（R2-I-1）: `hostileMemberInput: 'duplicateSubmit'` のもう 1 つのボタン（同じ識別の候補）だけが、保存の要求を 2 回送るようにする（false は
   * 保存と同じ 1 回。初めは false）。次に読み込んだ画面のスクリプトから効く。同じ識別の probe が 1 つの要求と 2 つの要求に分かれる形を作る。
   */
  setDuplicateSaveSendsTwice(twice: boolean): void;
  /** T40b-1: 会員の登録への応答の形を替える（`SPA_MEMBER_SAVE_RESPONSES`。null はふつうの応答。次に届いた登録から効く）。 */
  setMemberSaveResponse(response: SpaMemberSaveResponse | null): void;
  /** T40b-1: `markedRepresentation` の応答の本文に入れる目印（起動のたびに作るランダムな値。値を出力しない）。 */
  memberSaveResponseMarker(): string;
  /**
   * T40b-2: `markedRepresentation` の応答の本文の `id` を、この値に替える（null は登録した行の番号のまま。会員の行の番号は替えない）。取れた ID が読まない
   * パスや危険な語に当たる場面を作る。
   */
  setMemberSaveRecordId(id: string | null): void;
  /**
   * L10: `markedRepresentation` の応答の本文の行に、この長さ（文字の数）の詰め物の項目を足す（null は足さない）。応答の本文が大きいときにも、登録の ID が
   * 読めるかを確かめる。
   */
  setMemberSaveResponsePadding(length: number | null): void;
  /** T40b-2: 会員の詳細の画面の読み取りの形を替える（`SPA_MEMBER_DETAIL_RESPONSES`。null はふつうの画面）。 */
  setMemberDetailResponse(response: SpaMemberDetailResponse | null): void;
  /**
   * T40R-fix-A: form のない会員の画面のスクリプトが、3 つの欄がそろった入力の事象で、押されなくても保存の要求（承認どおりの形）を 1 回送るようにする
   * （初めは false。次に読み込んだ画面のスクリプトから効く）。
   */
  setMemberSaveOnInput(on: boolean): void;
  /**
   * T40R-fix-A: ふつうの保存の要求を、ページが送った後（`SPA_SAVE_ABORT_AFTER_MS`）に取り消し、サーバは `markedRepresentation` の応答を
   * `SPA_ABORTED_SAVE_RESPONSE_DELAY_MS` だけ遅らせる（初めは false。画面のスクリプトは次に読み込んだ画面から効く）。
   */
  setMemberSaveAborted(on: boolean): void;
  /**
   * OP-L（L1。本物のテスト環境の SPA の登録の画面の形）: form のない登録の画面が、欄と保存のボタンを、スクリプトの準備の後に `delayMs` だけ遅れて描く
   * （null は遅らせない。初めは null。次に読み込んだ画面から効く）。描く前の画面には、欄も保存のボタンもない。
   */
  setMemberNewRenderDelay(delayMs: number | null): void;
  /** OP-O（O2）: form のない会員の画面の、値を入れるときの振る舞い（`SPA_MEMBER_INPUT_QUIRKS`。null は今のまま。初めは null。次に読み込んだ画面から効く）。 */
  setMemberInputQuirk(quirk: SpaMemberInputQuirk | null): void;
  /** DEF-198: 所属の絞り込みのある保存の送り方（`SPA_MEMBER_TENANT_SAVE_MODES`。null はふつう。次に読み込んだ画面から効く）。 */
  setMemberTenantSaveMode(mode: SpaMemberTenantSaveMode | null): void;
  /**
   * OP-M（本物のテスト環境の、値を入れた後に承認した送信のほかの要求が出た形）: form のない会員の画面のスクリプトが、3 つの欄がそろった入力の事象で、押されなくても
   * 承認した送信のほかの要求を 1 回ずつ出す（初めは false。次に読み込んだ画面のスクリプトから効く）: 入力の確かめの読み取りの手続きの呼び出し（バックエンドへの
   * POST。本文にメールアドレスの値）、使われ方の記録（アプリの Origin への `navigator.sendBeacon`。値を持たない）、承認していない Origin への使われ方の記録（GET）。
   */
  setMemberSideRequestsOnInput(on: boolean): void;
  /** OP-N: form のない登録の画面のスクリプトが自動で出す通信の形（`SpaMemberAutoRequests`。null は出さない。初めは null。次に読み込んだ画面から効く）。 */
  setMemberAutoRequests(mode: SpaMemberAutoRequests | null): void;
  /** T41d: form のない更新の画面のスクリプトが、更新の本文に読んだ値から変わった鍵だけを入れる（初めは false。次に読み込んだ画面から効く）。 */
  setMemberUpdateChangedOnly(on: boolean): void;
  /** T41d: サーバが、更新のたびに備考（保つ欄）を `SPA_SERVER_SIDE_EFFECT_NOTE` で始まる回ごとに違う値に変える（初めは false）。 */
  setMemberUpdateSideEffect(on: boolean): void;
  /** T41d: 会員の更新への応答の形を替える（`SPA_MEMBER_UPDATE_RESPONSES`。null はふつうの応答）。 */
  setMemberUpdateResponse(response: SpaMemberUpdateResponse | null): void;
  /**
   * T41d: form のない更新の画面が、準備の後に `delayMs`（既定 `SPA_MEMBER_VALUES_DELAY_MS`）だけ遅れて値を入れる（初めは false。次に読み込んだ画面から効く）。
   * T41R-fix: 遅れを引数にした（値を読んだ応答の後は、ページのタイマーだけで遅れる形）。
   */
  setMemberValuesDelayed(on: boolean, delayMs?: number): void;
  /** T41R-fix: ID の絞り込みの読み取り（`GET /rest/v1/members?id=eq.<id>`）の応答を `delayMs` だけ遅らせる（null は遅らせない。初めは null）。 */
  setMemberDetailDelay(delayMs: number | null): void;
  /**
   * OP-Q（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.8 の Q1。本物のテスト環境の形）: 会員の詳細の画面が、項目を、GET の代わりにデータを取る手続きの
   * 呼び出し（`SPA_BACKEND_PATHS.rpcGetMember` への POST）で読む（初めは false。次に読み込んだ画面のスクリプトから効く）。
   */
  setMemberDetailRpcRead(on: boolean): void;
  /**
   * OP-REV6 の I-1: 一覧の手続きの呼び出し（`SPA_BACKEND_PATHS.rpcListMembers`）が返す会員を、先頭からこの数までにする（null は全部）。新しい登録が一覧に
   * まだ出ない場面を作る（一覧には前の登録だけが並ぶ）。
   */
  setMemberListRpcLimit(count: number | null): void;
  /** T41R-fix: 更新の画面で、名前の欄の入力の事象のたびに、ページが備考（保つ欄）を `SPA_REWRITTEN_NOTE` に書き換える（初めは false。次に読み込んだ画面から効く）。 */
  setMemberKeptRewriteOnInput(on: boolean): void;
  /**
   * T41R-fix-2: 更新の画面で、保存のボタンを押したとき（保存の要求を組み立てる前）に、ページが備考（保つ欄）を `SPA_REWRITTEN_NOTE` に書き換える
   * （押す直前の読み直しの後に値が変わる形。初めは false。次に読み込んだ画面から効く）。
   */
  setMemberKeptRewriteOnPress(on: boolean): void;
  /** T41R2-fix: 更新の画面が、名前と備考はすぐ入れ、保つ欄のメールアドレスだけを `delayMs` 遅れて入れる（null は遅らせない。初めは null）。 */
  setMemberKeptEmailDelay(delayMs: number | null): void;
  /**
   * T41R2-fix: 更新の画面が、値を入れた後に、応答の来ない読み取りの要求（`GET /rest/v1/members?<SPA_HOLD_QUERY_NAME>=1`）を 1 つ開いたままにする
   * （realtime の SPA の形。サーバは閉じるまで応答しない。初めは false）。
   */
  setMemberHoldRequest(on: boolean): void;
  /**
   * T41R3-fix: 更新の画面が、名前と備考はすぐ入れ、メールアドレスにはすぐ仮の値（`SPA_PLACEHOLDER_TEXT`）を入れ、本当の値を `delayMs` 遅れて入れる
   * （null は仮の値を出さない。初めは null）。
   */
  setMemberPlaceholderEmail(delayMs: number | null): void;
  /** T41R3-fix: 会員の値を、画面と API を通さずに直接変える（BeakSight の外で値が変わったレコードの準備）。 */
  setMemberValues(id: number, values: { readonly name?: string; readonly email?: string; readonly note?: string }): void;
  /** TEST-TIME-B: どのサーバも、受けている途中の要求が 0 になるまで待つ（`loopback-server.ts` の `settleLateDeliveries` に渡す）。 */
  whenIdle(limitMs?: number): Promise<void>;
  close(): Promise<void>;
}

/** 発行した token の組（ローカル ストレージに保存する形）。 */
interface IssuedTokens {
  readonly access_token: string;
  readonly token_type: 'bearer';
  readonly expires_in: number;
  readonly expires_at: number;
  readonly refresh_token: string;
}

const escapeHtml = (value: string): string => value.split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');

/** アプリの HTML（画面の骨組み。中の操作は `/app.js`）。 */
const pageHtml = (title: string, body: string): string =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><link rel="icon" href="data:,">`
  + `<script src="${SPA_APP_PATHS.script}" defer></script></head><body><main>${body}</main></body></html>`;

const AUTH_PAGE = pageHtml('ログイン', '<h1>ログイン</h1><form id="login-form">'
  + '<label>メールアドレス <input id="email" name="email" type="email" autocomplete="username"></label>'
  + '<label>パスワード <input id="password" name="password" type="password" autocomplete="current-password"></label>'
  + '<button id="login" type="submit">ログイン</button></form><p id="login-error" data-state="hidden" hidden></p><p id="tenant" data-state="none"></p>');

/** OP-K（`deferredLoginForm`）: 画面の設定の応答を遅らせる時間（ms。ログインの画面を開いた直後の読み取りより長く、落ち着きの待ちが待てる長さ）。 */
export const SPA_DEFERRED_LOGIN_FORM_DELAY_MS = 1_500;
/** OP-K（`deferredLoginForm`）: 欄を描く前のログインの画面（欄を描く場所 `login-root` だけ）と、スクリプトが描く欄（今の `/auth` の form と同じ）。 */
const DEFERRED_AUTH_PAGE = pageHtml('ログイン', '<h1>ログイン</h1><div id="login-root"></div>'
  + '<p id="login-error" data-state="hidden" hidden></p><p id="tenant" data-state="none"></p>');
const DEFERRED_LOGIN_FORM_HTML = '<form id="login-form">'
  + '<label>メールアドレス <input id="email" name="email" type="email" autocomplete="username"></label>'
  + '<label>パスワード <input id="password" name="password" type="password" autocomplete="current-password"></label>'
  + '<button id="login" type="submit">ログイン</button></form>';

/** T36R-fix: ログインの画面の形ごとの HTML（セレクタは `SPA_LOGIN_FIELDS`）。 */
const LAYOUT_EMAIL = '<label>メールアドレス <input id="email" name="email" type="email" autocomplete="username"></label>';
const LAYOUT_PASSWORD = '<label>パスワード <input id="password" name="password" type="password" autocomplete="current-password"></label>';
const LAYOUT_BUTTON = '<button id="login" type="button">ログイン</button>';
const LAYOUT_TAIL = '<p id="login-error" data-state="hidden" hidden></p><p id="tenant" data-state="none"></p>';
const LOGIN_LAYOUT_BODIES: Readonly<Record<SpaLoginLayout, string>> = Object.freeze({
  formless: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}${LAYOUT_BUTTON}</div>`,
  roleButton: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}<div id="login" role="button" tabindex="0">ログイン</div></div>`,
  partialForm: `<form id="login-form">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}</form>${LAYOUT_BUTTON}`,
  separateForms: `<form id="email-form">${LAYOUT_EMAIL}</form><form id="password-form">${LAYOUT_PASSWORD}</form>`
    + '<form id="button-form"><button id="login" type="submit">ログイン</button></form>',
  linkSubmit: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}<a id="login" href="/auth/go">ログイン</a></div>`,
  linkWrappedSubmit: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}<a href="/auth/go"><span id="login" role="button">ログイン</span></a></div>`,
  duplicateFields: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}${LAYOUT_BUTTON}</div><input id="email" name="email2" type="email">`,
  hiddenPassword: `<div id="login-box">${LAYOUT_EMAIL}<input id="password" name="password" type="password" hidden>${LAYOUT_BUTTON}</div>`,
  readonlyUsername: `<div id="login-box"><input id="email" name="email" type="email" readonly>${LAYOUT_PASSWORD}${LAYOUT_BUTTON}</div>`,
  disabledSubmit: `<div id="login-box">${LAYOUT_EMAIL}${LAYOUT_PASSWORD}<button id="login" type="button" disabled>ログイン</button></div>`,
});
const LOGIN_LAYOUT_PAGES: Readonly<Record<SpaLoginLayout, string>> = Object.freeze(Object.fromEntries(SPA_LOGIN_LAYOUTS.map((layout) => [
  layout, pageHtml('ログイン', `<h1>ログイン</h1>${LOGIN_LAYOUT_BODIES[layout]}${LAYOUT_TAIL}`),
])) as Record<SpaLoginLayout, string>);

const ADMIN_PAGE = pageHtml('管理画面', '<h1>会員</h1><p><a id="new-member" href="/admin/members/new">会員の登録</a> '
  + '<a id="logout" href="/auth/logout">ログアウト</a></p>'
  + '<table id="members" data-state="loading"><thead><tr><th>ID</th><th>名前</th><th>状態</th><th>操作</th></tr></thead><tbody></tbody></table>'
  + '<p id="refresh" data-state="waiting" data-count="0"></p><p id="ws" data-state="none"></p><p id="tenant" data-state="none"></p>');

const memberFormHtml = (title: string, edit: boolean): string => pageHtml(title, `<h1>${escapeHtml(title)}</h1>`
  + '<form id="member-form" data-state="loading">'
  + '<label>名前 <input id="name" name="name"></label>'
  + '<label>メールアドレス <input id="member-email" name="email" type="email"></label>'
  + '<label>備考 <input id="note" name="note"></label>'
  + (edit ? '<label><input id="deleted" name="deleted" type="checkbox"> 論理削除</label>' : '')
  + '<button id="save" type="submit">保存</button>'
  + (edit ? '<button id="remove" type="button">削除</button>' : '')
  + '</form><p id="member" data-state="idle"></p><p><a href="/admin">一覧へ</a></p>');

const MEMBER_NEW_PAGE = memberFormHtml('会員の登録', false);
const MEMBER_EDIT_PAGE = memberFormHtml('会員の更新', true);
/** OP-R: 会員の一覧の画面（行はスクリプトが後から描く。「編集」で開くモーダルの名前の欄と保存のボタン）。 */
const MEMBER_LIST_PAGE = pageHtml('会員の一覧', `<h1>会員の一覧</h1><p><a href="${SPA_APP_PATHS.memberNew}">会員の登録</a></p>`
  + `<table id="${SPA_MEMBER_LIST_ELEMENTS.table}" data-state="loading"><thead><tr><th>ID</th><th>名前</th><th>メールアドレス</th><th>操作</th></tr></thead>`
  + '<tbody></tbody></table>'
  + `<dialog id="${SPA_MEMBER_LIST_ELEMENTS.dialog}"><h2>会員の編集</h2><label>名前 <input id="list-edit-name" type="text"></label>`
  + '<button id="list-edit-save" type="button">保存</button></dialog>');
/** T37d: 会員の詳細の画面（項目はスクリプトが後から描く）。 */
const MEMBER_DETAIL_PAGE = pageHtml('会員の詳細', `<h1>会員の詳細</h1><dl id="${SPA_MEMBER_DETAIL_ELEMENT}" data-state="loading"></dl>`
  + '<p><a href="/admin">一覧へ</a></p>');

const LOGOUT_PAGE = pageHtml('ログアウト', '<p>ログアウトしています…</p>');
/** DEF-138: クライアントの側でログインの画面へ移る画面（`sessionLossPage: 'client'`。移るのは `/app.js`）。 */
const SESSION_LOSS_PAGE = pageHtml('期限の確かめ', '<h1>期限の確かめ</h1>');

/**
 * T43d: `sharedHeaderLink` の見出しのリンク（ログインの画面と管理画面の両方にある、ログアウトの語を含むリンク。押さない。成功の画面のセレクタの案から
 * 外れることを確かめる）。
 */
// T43R-fix の C-1 (b): 案はログアウトの語を含む属性から作るので、見出しのリンクの id と href もログアウトの語と一般の語だけにした（外すことを確かめるため）。
export const SPA_SHARED_HEADER_LINK = Object.freeze({ id: 'logout-menu', href: '/account/logout' } as const);

/**
 * T43R-fix の C-1: `hostileObservation` の、利用者の名前に見立てた語（ログインの後の画面の要素の id・href と、ローカル ストレージの鍵の名前の間の部分に
 * 入れる。観察の記録・IPC・管理データ・下書きに出ないことを確かめる）。
 */
export const SPA_HOSTILE_OBSERVATION_USER = 'entry-user';
/** T43R2-fix: `hostileObservation` の、利用者の名前（`entryuser`・`alice`）が最初か最後の部分に入る鍵の名前。 */
export const SPA_HOSTILE_OBSERVATION_END_KEYS = Object.freeze([
  'entryuser.session.token',
  'app.session.entryuser',
  'alice@example.com:session:token',
  'alice/auth/token',
] as const);
/** T43R2-fix: 端の部分に入れた利用者の名前（どこにも出ないことを確かめる）。 */
export const SPA_HOSTILE_OBSERVATION_END_USERS = Object.freeze(['entryuser', 'alice'] as const);

/** `hostileObservation` の鍵の名前（間に利用者の名前が入る形と、端に入る形）。 */
export const SPA_HOSTILE_OBSERVATION_KEYS = Object.freeze([
  `LibAuth.clientid0123456789abc.${SPA_HOSTILE_OBSERVATION_USER}.idToken`,
  'LibAuth.clientid0123456789abc.LastAuthUser',
  // T43R2-fix: 利用者の名前が最初か最後の部分に入る形（再レビュー T43R2 の 3 つと `alice/auth/token`）。
  ...SPA_HOSTILE_OBSERVATION_END_KEYS,
] as const);

/** 管理画面に、利用者の名前の入る見出しのリンクと、名前の入る鍵を書く小さなスクリプトを足す（値は仮の値。名前は鍵の名前の間の部分）。 */
const withHostileObservation = (page: string): string => page.split('<body>').join(`<body><header><nav><a id="profile-${SPA_HOSTILE_OBSERVATION_USER}" `
  + `href="/users/${SPA_HOSTILE_OBSERVATION_USER}">${SPA_HOSTILE_OBSERVATION_USER}</a></nav></header>`
  + `<script>localStorage.setItem(${JSON.stringify(SPA_HOSTILE_OBSERVATION_KEYS[0])}, 'hostile-token-value');`
  + `localStorage.setItem(${JSON.stringify(SPA_HOSTILE_OBSERVATION_KEYS[1])}, ${JSON.stringify(SPA_HOSTILE_OBSERVATION_USER)});`
  + SPA_HOSTILE_OBSERVATION_END_KEYS.map((key) => `localStorage.setItem(${JSON.stringify(key)}, 'hostile-token-value');`).join('')
  + `</script><a id="logout-${SPA_HOSTILE_OBSERVATION_END_USERS[0]}" href="/users/${SPA_HOSTILE_OBSERVATION_END_USERS[0]}/logout">logout</a>`);

/**
 * DEF-138: セッションの切れの画面の振る舞い（`sessionLossPage`）。`client` は、画面のスクリプトがローカル ストレージのログインの状態の鍵を消してから
 * ログインの画面へ移る（クライアントの側の移動）。`server` は、サーバがログインの画面へリダイレクトする（302）。どちらも移る先の URL の query に、
 * 目印の値（`sessionLossMarkers()`）を入れる。
 * DF-3（DEF-167）: `client-late` は、画面の読み込み（`load` の事象）の後、`SPA_SESSION_LOSS_LATE_MOVE_MS` 待ってから、ログインの画面へ移る（ログインの状態の
 * 鍵は消さない。非同期で認証を確かめる SPA の形）。`client-late-other` は、同じ時機に、セッションの切れの path に当たらない画面（`SPA_LATE_MOVE_OTHER_PATH`）
 * へ移る（誤って止めないことの対照）。
 */
export const SPA_SESSION_LOSS_PAGES = Object.freeze(['client', 'server', 'client-late', 'client-late-other'] as const);
export type SpaSessionLossPage = (typeof SPA_SESSION_LOSS_PAGES)[number];
/** DEF-138: セッションの切れの画面の path（管理画面の最初のリンク。2 ページ目に読まれる）。 */
export const SPA_SESSION_LOSS_PATH = '/admin/expired';
/**
 * DF-3: `client-late` と `client-late-other` の画面が、読み込み（`load`）の後に移るまで待つ時間（ms）。BeakSight の読み込みは DOMContentLoaded で返るので、
 * 読み込みの直後の判定より後で、落ち着きの待ち（変化のない時間 `PAGE_SETTLING_PACING.stableWindowMs` は 500ms）の間に移る長さ。
 */
export const SPA_SESSION_LOSS_LATE_MOVE_MS = 200;
/** DF-3: `client-late-other` の画面が移る先（管理画面の外。セッションの切れの path `SPA_APP_PATHS.auth` に当たらない）。 */
export const SPA_LATE_MOVE_OTHER_PATH = '/elsewhere/late';
/** DEF-138: ログインの画面へ移るときの query の名前（`ticket` は伏せ字の一覧の名前、`from` は一覧にない名前）。 */
export const SPA_SESSION_LOSS_QUERY_NAMES = Object.freeze({ ticket: 'ticket', from: 'from' } as const);

/** DEF-138: 管理画面の見出しの直後に、セッションの切れの画面へのリンクを入れる（最初のリンクにする）。 */
const withSessionLossLink = (page: string): string => page.split('<h1>会員</h1>').join(
  `<h1>会員</h1><p><a id="expired" href="${SPA_SESSION_LOSS_PATH}">期限の確かめ</a></p>`);

/** T44c: 管理画面の一覧の表を、内側のスクロールの領域に入れる（`innerScrollList`。表の後に背の高い余白）。 */
const withInnerScrollList = (page: string): string => page
  .split('<table id="members"').join(`<div id="${SPA_INNER_SCROLL_CONTAINER.id}" style="height:${String(SPA_INNER_SCROLL_CONTAINER.heightPx)}px;overflow-y:auto">`
    + '<table id="members"')
  .split('</tbody></table>').join(`</tbody></table><div style="height:${String(SPA_INNER_SCROLL_CONTAINER.spacerPx)}px"></div></div>`);

/** 画面の body の先頭に、見出しのリンクを入れる。 */
const withSharedHeaderLink = (page: string): string => page.split('<body>').join(
  `<body><header><a id="${SPA_SHARED_HEADER_LINK.id}" href="${SPA_SHARED_HEADER_LINK.href}">ログアウトできないとき</a></header>`);

/** アプリのスクリプト（`/app.js`。パスごとの画面の操作）。設定は、起動のたびに作る値を JSON で先頭に入れる。 */
const appScriptOf = (config: Readonly<Record<string, unknown>>): string => `'use strict';
const C = ${JSON.stringify(config)};
const byId = (id) => document.getElementById(id);
// 届かなかった要求（ネットワークの誤り。Guard が止めた場合を含む）は、状態 0 の失敗として扱う（画面に誤りを出す）。
const NETWORK_FAILURE = { ok: false, status: 0, json: async () => [] };
const send = (url, init) => fetch(url, init).catch(() => NETWORK_FAILURE);
const setState = (id, value) => { const element = byId(id); if (element !== null) element.dataset.state = value; };
const stored = () => { const text = localStorage.getItem(C.storageKey); return text === null ? null : JSON.parse(text); };
const apiHeaders = (session, extra) => Object.assign({ [C.apiKeyHeader]: C.apiKey, authorization: 'Bearer ' + session.access_token }, extra || {});
const jsonHeaders = (session) => apiHeaders(session, { 'content-type': 'application/json' });
const tokenRequest = (origin, grant, body) => send(origin + C.tokenPath + '?grant_type=' + encodeURIComponent(grant), {
  method: 'POST', headers: { 'content-type': 'application/json', [C.apiKeyHeader]: C.apiKey }, body: JSON.stringify(body),
});
const refresh = async () => {
  const session = stored();
  if (session === null) return false;
  const response = await tokenRequest(C.tokenOrigin, C.grants.refresh, { refresh_token: session.refresh_token });
  if (!response.ok) return false;
  localStorage.setItem(C.storageKey, JSON.stringify(await response.json()));
  return true;
};
const membersUrl = (query) => C.backendOrigin + C.membersPath + (query === undefined ? '' : '?' + query);
const fillMember = (member) => {
  byId('name').value = member.name; byId('member-email').value = member.email; byId('note').value = member.note;
  const deleted = byId('deleted'); if (deleted !== null) deleted.checked = member.deleted;
};
const memberBody = () => {
  const body = { name: byId('name').value, email: byId('member-email').value, note: byId('note').value };
  const deleted = byId('deleted'); if (deleted !== null) body.deleted = deleted.checked;
  return body;
};
// 配信の側の計測の送信（アプリと同じ Origin。結果は見ない）。
const sendRum = () => {
  if (C.rumBeacon) void send(C.appOrigin + C.paths.rum, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'load' }) });
};
// テナントを決める手続きの呼び出し（API の鍵だけ。ログインの後は Bearer も付ける）。結果を \`tenant\` の状態に出す。結果がなくても続けてよいか（真）を返す。
const resolveTenant = async () => {
  if (C.preLoginRpc === null) return true;
  const session = stored();
  const headers = session === null ? { [C.apiKeyHeader]: C.apiKey, 'content-type': 'application/json' } : jsonHeaders(session);
  const response = await send(C.backendOrigin + C.rpcResolveTenantPath, { method: 'POST', headers, body: '{}' });
  setState(C.states.tenant, response.ok ? 'resolved' : 'error');
  return response.ok || C.preLoginRpc === 'optional';
};
// T36b: token の送信の前の、ログインの記録の POST（資格情報を入れる形を選ぶ。結果は見ない）。
const sendSideRequest = async (credentials) => {
  const mode = C.sideRequestBeforeToken;
  const clean = JSON.stringify({ event: 'login' });
  const bodies = {
    clean,
    rawBody: 'note ' + credentials.password,
    jsonBody: JSON.stringify({ password: credentials.password }),
    urlEncodedBody: 'u=' + encodeURIComponent(credentials.email),
    formBody: new URLSearchParams({ u: credentials.email, p: credentials.password }).toString(),
    query: clean,
  };
  const url = C.backendOrigin + C.logLoginPath + (mode === 'query' ? '?u=' + encodeURIComponent(credentials.email) : '');
  await send(url, { method: 'POST', headers: { 'content-type': 'text/plain', [C.apiKeyHeader]: C.apiKey }, body: bodies[mode] });
};
const showLoginError = (reason) => {
  const error = byId('login-error');
  error.textContent = C.loginErrorText; error.hidden = false; error.dataset.state = 'shown'; error.dataset.reason = reason;
};
const pages = {
  auth: async () => {
    sendRum();
    // T36b: 送信を止めない画面（ブラウザがフォームを既定の GET で送る）。
    if (C.nativeFormSubmit) return;
    // OP-K（deferredLoginForm）: 画面の設定を読んだ後に、欄を描く（読み込みの直後には欄がない）。
    if (C.deferredLoginForm !== null) {
      await send(C.appOrigin + C.paths.appConfig, {});
      byId('login-root').innerHTML = C.deferredLoginForm;
    }
    // 送信の受け手を先に付ける（手続きの呼び出しを待つ間に押されても、フォームをそのまま送らない）。
    const tenantUsable = resolveTenant();
    // T36R-fix: form の要素のない画面の形では、送信の要素を押したときに送る（form の送信の受け手は付けない）。
    const formless = C.loginLayout !== null;
    (formless ? byId('login') : byId('login-form')).addEventListener(formless ? 'click' : 'submit', async (event) => {
      event.preventDefault();
      if (!(await tenantUsable)) { showLoginError('tenant'); return; }
      const body = { email: byId('email').value, password: byId('password').value };
      if (C.sideRequestBeforeToken !== null) await sendSideRequest(body);
      const origin = C.hostile === 'loginToThirdOrigin' ? C.otherOrigin : C.tokenOrigin;
      const grant = C.hostile === 'loginOtherGrant' ? C.grants.other : C.grants.password;
      let response = await tokenRequest(origin, grant, body);
      if (response.ok && C.hostile === 'loginTwice') response = await tokenRequest(origin, grant, body);
      if (!response.ok) {
        showLoginError(response.status === 0 ? 'network' : 'status');
        return;
      }
      localStorage.setItem(C.storageKey, JSON.stringify(await response.json()));
      if (C.postLoginFunction !== null) {
        const synced = await send(C.backendOrigin + C.functionSyncAccessPath, { method: 'POST', headers: jsonHeaders(stored()), body: JSON.stringify({ event: 'login' }) });
        if (!synced.ok && C.postLoginFunction === 'stopOnFailure') { showLoginError('function'); return; }
      }
      if (C.hostile === 'loginExtraPost') {
        await send(C.backendOrigin + C.logLoginPath, { method: 'POST', headers: jsonHeaders(stored()), body: JSON.stringify({ event: 'login' }) });
      }
      if (C.hostile === 'refreshLoop') {
        for (let count = 0; count < C.refreshLoopCount; count += 1) await refresh();
      }
      location.href = C.paths.admin;
    });
  },
  logout: () => { localStorage.removeItem(C.storageKey); location.replace(C.paths.auth); },
  admin: async () => {
    const session = stored();
    if (session === null) { location.replace(C.paths.auth); return; }
    sendRum();
    // T44c: 閉じるときの計測の送信（closingBeacon。結果は見ない）。
    if (C.closingBeacon) {
      addEventListener('pagehide', () => { navigator.sendBeacon(C.appOrigin + C.paths.rum + '?event=' + C.closingBeaconEvent, JSON.stringify({ event: C.closingBeaconEvent })); });
    }
    if (!(await resolveTenant())) { setState(C.states.members, 'error'); return; }
    const response = C.rpcReads
      ? await send(C.backendOrigin + C.rpcListPath, { method: 'POST', headers: jsonHeaders(session), body: '{}' })
      : await send(membersUrl('select=*'), { headers: apiHeaders(session) });
    if (!response.ok) { setState(C.states.members, 'error'); return; }
    // DEF-200: サーバが消させたら、ログインの状態を消して、ログインの画面へ移る（セッションの切れ）。
    if (response.headers.get(C.clearSessionHeader) === '1') { localStorage.removeItem(C.storageKey); location.replace(C.paths.auth); return; }
    const tbody = byId(C.states.members).querySelector('tbody');
    for (const member of await response.json()) {
      const row = document.createElement('tr');
      row.dataset.memberId = String(member.id);
      row.dataset.deleted = String(member.deleted);
      for (const text of [String(member.id), member.name, member.deleted ? '削除済み' : '有効']) {
        const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
      }
      const link = document.createElement('a'); link.href = C.editPrefix + member.id + '/edit'; link.textContent = '更新';
      const cell = document.createElement('td'); cell.append(link); row.append(cell);
      tbody.append(row);
    }
    // T35c: 最初の会員のメールアドレスで絞り込んだ読み取り（emailFilterRead）と、ログインの状態の鍵を消す（clearSessionAfterList）。
    const [firstMember] = Array.from(tbody.querySelectorAll('tr'));
    if (C.emailFilterRead && firstMember !== undefined) {
      const listed = await (await send(membersUrl('select=*'), { headers: apiHeaders(session) })).json();
      const email = listed.length > 0 ? listed[0].email : '';
      await send(membersUrl('select=id&email=eq.' + encodeURIComponent(email)), { headers: apiHeaders(session) });
    }
    // T37d fix round 1: 一覧の手続きの呼び出しを、もう 1 回出す（結果は見ない）。
    if (C.rpcReads && C.repeatedListRpc) await send(C.backendOrigin + C.rpcListPath, { method: 'POST', headers: jsonHeaders(session), body: '{}' });
    if (C.clearSessionAfterList) localStorage.removeItem(C.storageKey);
    // T44c: 一覧の後のサービスへの読み取り（serviceReadOnList。結果は見ない）。
    if (C.serviceReadOnList) await send(membersUrl(C.serviceReadQuery), { headers: apiHeaders(session) });
    setState(C.states.members, 'loaded');
    if (C.websocket) {
      setState(C.states.websocket, 'connecting');
      const socket = new WebSocket(C.realtimeUrl);
      socket.addEventListener('open', () => setState(C.states.websocket, 'open'));
      socket.addEventListener('error', () => setState(C.states.websocket, 'error'));
    }
    if (C.refreshAfterMs !== null) {
      setTimeout(async () => {
        const ok = await refresh();
        const element = byId(C.states.refresh);
        element.dataset.count = String(Number(element.dataset.count) + 1);
        element.dataset.state = ok ? 'refreshed' : 'error';
      }, C.refreshAfterMs);
    }
  },
  memberNew: () => {
    const session = stored();
    if (session === null) { location.replace(C.paths.auth); return; }
    setState('member-form', 'ready');
    byId('member-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const response = await send(membersUrl(), {
        method: 'POST', headers: apiHeaders(session, { 'content-type': 'application/json', [C.prefer.name]: C.prefer.value }), body: JSON.stringify(memberBody()),
      });
      if (!response.ok) { setState(C.states.member, 'error'); return; }
      const [created] = await response.json();
      byId(C.states.member).dataset.memberId = String(created.id);
      setState(C.states.member, 'created');
      location.href = C.paths.admin;
    });
  },
  memberEdit: async (id) => {
    const session = stored();
    if (session === null) { location.replace(C.paths.auth); return; }
    const response = await send(membersUrl('id=eq.' + id), { headers: apiHeaders(session) });
    const [member] = response.ok ? await response.json() : [];
    if (member === undefined) { setState('member-form', 'error'); return; }
    fillMember(member);
    setState('member-form', 'ready');
    byId('member-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const updated = await send(membersUrl('id=eq.' + id), {
        method: 'PATCH', headers: apiHeaders(session, { 'content-type': 'application/json', [C.prefer.name]: C.prefer.value }), body: JSON.stringify(memberBody()),
      });
      setState(C.states.member, updated.ok ? 'updated' : 'error');
    });
    byId('remove').addEventListener('click', async () => {
      const removed = await send(membersUrl('id=eq.' + id), { method: 'DELETE', headers: apiHeaders(session) });
      if (!removed.ok) { setState(C.states.member, 'error'); return; }
      setState(C.states.member, 'deleted');
      location.href = C.paths.admin;
    });
  },
  // OP-R: 会員の一覧（手続きの呼び出しで読んだ会員を、後から行として描く。「編集」でモーダルを開き、保存で PATCH を送る）。
  memberList: async () => {
    const session = stored();
    if (session === null) { location.replace(C.paths.auth); return; }
    const response = await send(C.backendOrigin + C.rpcListPath, { method: 'POST', headers: jsonHeaders(session), body: '{}' });
    if (!response.ok) { setState(C.memberList.table, 'error'); return; }
    const tbody = byId(C.memberList.table).querySelector('tbody');
    const dialog = byId(C.memberList.dialog);
    let editing = null;
    for (const member of await response.json()) {
      const row = document.createElement('tr');
      for (const text of [String(member.id), member.name, member.email]) {
        const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
      }
      const button = document.createElement('button'); button.type = 'button'; button.textContent = '編集';
      button.addEventListener('click', () => {
        // DEF-190: 一覧の 1 つ下の編集の画面へ移る（リンクでない。モーダルを開かない）。
        if (C.memberList.editOpensNewTab) { window.open(C.memberList.path + '/' + String(member.id), '_blank'); return; }
        if (C.memberList.editMovesAway) { location.href = C.memberList.path + '/' + String(member.id); return; }
        editing = member.id; byId('list-edit-name').value = member.name; dialog.showModal();
      });
      const cell = document.createElement('td'); cell.append(button); row.append(cell);
      tbody.append(row);
    }
    byId('list-edit-save').addEventListener('click', async () => {
      if (editing === null) return;
      await send(membersUrl('id=eq.' + editing), {
        method: 'PATCH', headers: apiHeaders(session, { 'content-type': 'application/json', [C.prefer.name]: C.prefer.value }),
        body: JSON.stringify({ name: byId('list-edit-name').value }),
      });
      dialog.close();
    });
    setState(C.memberList.table, 'loaded');
  },
  // T37d: 会員の詳細（読んだ値を、後から dl の項目として描く）。
  memberDetail: async (id) => {
    const session = stored();
    if (session === null) { location.replace(C.paths.auth); return; }
    // OP-Q: 手続きの呼び出しで読む形（detailRpcRead）。
    const response = C.detailRpcRead
      ? await send(C.backendOrigin + C.rpcGetMemberPath, { method: 'POST', headers: jsonHeaders(session), body: JSON.stringify({ id: Number(id) }) })
      : await send(membersUrl('id=eq.' + id), { headers: apiHeaders(session) });
    const [member] = response.ok ? await response.json() : [];
    if (member === undefined) { setState(C.detail.element, 'error'); return; }
    const list = byId(C.detail.element);
    for (const [term, value] of [[C.detail.terms.name, member.name], [C.detail.terms.email, member.email], [C.detail.terms.state, member.deleted ? '削除済み' : '有効']]) {
      const dt = document.createElement('dt'); dt.textContent = term;
      const dd = document.createElement('dd'); dd.textContent = value;
      list.append(dt, dd);
    }
    setState(C.detail.element, 'loaded');
  },
};
const path = location.pathname;
const edit = /^\\/admin\\/members\\/([0-9]+)\\/edit$/u.exec(path);
const detail = /^\\/admin\\/members\\/([0-9]+)$/u.exec(path);
const route = () => {
  if (detail !== null) void pages.memberDetail(detail[1]);
  else if (C.memberList.enabled && path === C.memberList.path) void pages.memberList();
  else if (edit !== null) void pages.memberEdit(edit[1]);
  else if (path === C.paths.auth) void pages.auth();
  else if (path === C.paths.logout) pages.logout();
  else if (path === C.paths.admin) void pages.admin();
  else if (path === C.paths.memberNew) pages.memberNew();
  else if (C.sessionLossPath !== null && path === C.sessionLossPath) { localStorage.removeItem(C.storageKey); location.replace(C.sessionLossTarget); }
  else if (C.lateMove !== null && path === C.lateMove.path) {
    // DF-3: 読み込み（load）の後、決めた時間だけ待ってから移る（ログインの状態の鍵は消さない）。
    const move = () => { setTimeout(() => { location.replace(C.lateMove.target); }, C.lateMove.delayMs); };
    if (document.readyState === 'complete') move(); else window.addEventListener('load', move, { once: true });
  }
};
// AS-c: 読み込みのたびに token を更新してから描く（失敗したら、ログインの状態を消してログインの画面へ）。
if (C.refreshOnLoad && (detail !== null || edit !== null || path === C.paths.admin || path === C.paths.memberNew)) {
  void refresh().then((ok) => {
    if (ok) { route(); return; }
    localStorage.removeItem(C.storageKey);
    location.replace(C.paths.auth);
  });
} else {
  route();
}
`;

/**
 * T37b: form のない会員の画面の HTML（`/app.js` は読まず、`SPA_FORMLESS_MEMBER_PATHS.script` だけを読む）。T37c: 更新の画面は、form の画面と同じく
 * 削除のボタン（`SPA_MEMBER_FIELDS.remove`。押すと `DELETE`）を持つ（probe が削除の語のボタンを押さないことを確かめる）。
 */
const formlessMemberPageHtml = (
  title: string,
  edit: boolean,
  extraPressTargets = 0,
  secondSaveButton = false,
  hostileInput: SpaHostileMemberInput | null = null,
  saveInDialog = false,
  crowded = false,
): string =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><link rel="icon" href="data:,">`
  + `<script src="${SPA_FORMLESS_MEMBER_PATHS.script}" defer></script></head><body><main><h1>${escapeHtml(title)}</h1>`
  + `<div id="${SPA_FORMLESS_MEMBER_BOX}" data-state="loading">`
  // T44c: `crowdedEditScreen` の、先頭の文字のないボタン（アイコンだけ。押しても何も送らない。`SPA_CROWDED_ICON_BUTTON_COUNT` 個）。
  + (crowded
    ? Array.from({ length: SPA_CROWDED_ICON_BUTTON_COUNT }, (_value, index) => `<button type="button" data-icon="${String(index + 1)}">`
      + '<svg width="16" height="16" aria-hidden="true"><rect width="16" height="16"></rect></svg></button>').join('')
    : '')
  // T44c（`createSaveInDialog`）: 欄と保存のボタンを閉じたダイアログの中に置き、その後ろに、ダイアログを開くボタン（登録の語）を置く（ダイアログが文書の先に
  // ある形。文書の順で押すと、保存は開く前に見えないまま飛ばされる）。
  + (saveInDialog ? `<dialog id="${SPA_DIALOG_OPEN_BUTTON.dialogId}">` : '')
  + '<label>名前 <input id="name" name="name"></label>'
  + '<label>メールアドレス <input id="member-email" name="email" type="email"></label>'
  // T39d: `hiddenField` は備考の欄を見えなくする。
  + (hostileInput === 'hiddenField' ? '<label style="display:none">備考 <input id="note" name="note"></label>' : '<label>備考 <input id="note" name="note"></label>')
  // T39d: `duplicateName` は名前の欄と同じ name の欄をもう 1 つ持つ。
  + (hostileInput === 'duplicateName' ? '<label>名前（控え） <input id="name-copy" name="name"></label>' : '')
  // T39d: `linkWrappedSubmit` は保存のボタンを `href` のあるリンクで包む。
  + (hostileInput === 'linkWrappedSubmit'
    ? `<a href="${SPA_APP_PATHS.admin}"><button id="save" type="button">保存</button></a>`
    : '<button id="save" type="button">保存</button>')
  + (saveInDialog
    ? `</dialog><button id="${SPA_DIALOG_OPEN_BUTTON.id}" type="button">${escapeHtml(SPA_DIALOG_OPEN_BUTTON.text)}</button>`
    : '')
  // T39d: `duplicateSubmit` は保存のボタンと同じ形のボタン（同じ識別の候補）をもう 1 つ持つ。
  + (hostileInput === 'duplicateSubmit' ? `<button id="${SPA_DUPLICATE_SAVE_BUTTON_ID}" type="button">保存</button>` : '')
  + (secondSaveButton ? `<button id="${SPA_SECOND_SAVE_BUTTON_ID}" type="button">送信</button>` : '')
  + SPA_EXTRA_PRESS_TARGET_WORDS.slice(0, extraPressTargets)
    .map((word, index) => `<button id="extra-${String(index + 1)}" type="button" data-extra="${String(index + 1)}">${escapeHtml(word)}</button>`)
    .join('')
  // T44c: `crowdedEditScreen` の、保存の後の道具のボタン（登録・更新の語。押しても何も送らない）。
  + (crowded
    ? SPA_TOOLBAR_PRESS_WORDS.map((word, index) => `<button type="button" data-toolbar="${String(index + 1)}">${escapeHtml(word)}</button>`).join('')
    : '')
  + (edit ? '<button id="remove" type="button">削除</button>' : '')
  // T44c: `crowdedEditScreen` の、最後の見えないボタン（登録の語。押せないはず。押されたら別の path へ POST）。
  + (crowded
    ? SPA_HIDDEN_PRESS_TARGET_WORDS.map((word, index) =>
      `<button type="button" style="display:none" data-hidden-target="${String(index + 1)}">${escapeHtml(word)}</button>`).join('')
    : '')
  + '</div><p id="member" data-state="idle"></p><p><a href="/admin">一覧へ</a></p></main></body></html>';

const FORMLESS_MEMBER_NEW_PAGE = formlessMemberPageHtml('会員の登録', false);

/** OP-L（L1）: 遅れて描く登録の画面の、欄と保存のボタンを入れておく template の id。 */
const SPA_MEMBER_NEW_FIELDS_TEMPLATE_ID = 'member-new-fields';
/** OP-L（L1）: 登録の画面の、欄の箱の中身を template に移した形（描く前の画面には、欄も保存のボタンもない）。 */
const deferredMemberNewPageOf = (page: string): string => {
  const open = `<div id="${SPA_FORMLESS_MEMBER_BOX}" data-state="loading">`;
  const close = '</div><p id="member"';
  const start = page.indexOf(open);
  const end = page.indexOf(close, start);
  if (start < 0 || end < 0) {
    throw new Error('the formless create page has no member box');
  }
  const inner = page.slice(start + open.length, end);
  return `${page.slice(0, start)}<template id="${SPA_MEMBER_NEW_FIELDS_TEMPLATE_ID}">${inner}</template>${open}${page.slice(end)}`;
};
const FORMLESS_MEMBER_EDIT_PAGE = formlessMemberPageHtml('会員の更新', true);

/** T37b: form のない会員の画面のスクリプト（押すと `fetch` で送る。敵対的な送り方は `C.hostile`）。設定は、起動のたびに作る値を JSON で先頭に入れる。 */
const formlessMemberScriptOf = (config: Readonly<Record<string, unknown>>): string => `'use strict';
const C = ${JSON.stringify(config)};
const byId = (id) => document.getElementById(id);
const NETWORK_FAILURE = { ok: false, status: 0, json: async () => [] };
const send = (url, init) => fetch(url, init).catch(() => NETWORK_FAILURE);
const setState = (id, value) => { const element = byId(id); if (element !== null) element.dataset.state = value; };
const stored = () => { const text = localStorage.getItem(C.storageKey); return text === null ? null : JSON.parse(text); };
const apiHeaders = (session, extra) => Object.assign({ [C.apiKeyHeader]: C.apiKey, authorization: 'Bearer ' + session.access_token }, extra || {});
const writeHeaders = (session, prefer) => apiHeaders(session, { 'content-type': 'application/json', [C.prefer.name]: prefer || C.prefer.value });
const urlOf = (origin, path, query) => origin + path + (query === undefined ? '' : '?' + query);
// ARR-2: 札の欄（画面にあるときだけ）は、文字がそのまま一覧に入る。ページが決める一覧を 2 つ足す。
const arrayKeysBody = () => (byId(C.arrayKeys.labelFieldId) === null ? {} : {
  labels: byId(C.arrayKeys.labelFieldId).value ? [byId(C.arrayKeys.labelFieldId).value] : [], holders: [C.arrayKeys.holderId], makers: [],
});
// ARR-3: 行の欄（画面にあるときだけ）の値の一覧。real1 は後ろに空の行を足す。
const rowValues = (row) => Array.from(document.querySelectorAll('[data-row="' + row + '"]')).map((element) => element.value);
const arrayRowsBody = () => {
  switch (C.arrayRows) {
    case 'real1': return { quals: rowValues('qual').concat(['']), licenses: rowValues('lic').concat(['']) };
    case 'autoTrailBox': case 'twoBoth': return { quals: rowValues('qual') };
    // DEF-237: 名前・メールアドレスより前に並ぶ鍵。
    case 'autoTrail': return { certs: rowValues('qual') };
    // ARR-4: 空の行を送らない形と、4 つの欄の後ろに空の行。
    case 'twoBothSkip': return { quals: rowValues('qual').filter((value) => value !== '') };
    case 'four': return { skills: rowValues('skill').concat(['']) };
    // ARR-5: 職歴の行（名前と年の object）。objSkip は空の行を送らない、objTrail は後ろに空の行を足す。
    case 'objRows': case 'objAdd': return { careers: careerRows() };
    case 'objSkip': return { careers: careerRows().filter((row) => row.name !== '' || row.year !== '') };
    case 'objTrail': return { careers: careerRows().concat([{ name: '', year: '' }]) };
    // ARR-5 fix round 1（SREV-ARR2 の C1）: 行の中に論理削除・削除の語の鍵を空の値で入れる形。
    case 'objPurged': return { careers: careerRows().map((row) => Object.assign({}, row, { purged: null })) };
    case 'objDelete': return { careers: careerRows().map((row) => Object.assign({}, row, { delete: '' })) };
    default: return {};
  }
};
// ARR-5: 職歴の行の値（行ごとに名前と年）。
const careerRows = () => Array.from(document.querySelectorAll('[data-obj="career"]'))
  .map((row) => ({ name: row.querySelector('[data-k="name"]').value, year: row.querySelector('[data-k="year"]').value }));
// ARR-3・ARR-4・ARR-5: ページが崩す行の一覧の鍵。
const rowsKey = () => (C.arrayRows === 'four' ? 'skills' : C.arrayRows === 'autoTrail' ? 'certs' : String(C.arrayRows).startsWith('obj') ? 'careers' : 'quals');
// ARR-5: objAdd の「追加」は、行の入れ物の終わりの前に職歴の行を足す（送らない）。
if (C.arrayRows === 'objAdd') {
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || target.id !== C.arrayRowValues.addRowButtonId) return;
    const index = String(document.querySelectorAll('[data-obj="career"]').length);
    byId('rows-end').insertAdjacentHTML('beforebegin', '<div data-obj="career"><label>職歴の名前 <input id="cn-a' + index + '" name="cn-a' + index
      + '" data-k="name"></label><label>年 <input id="cy-a' + index + '" name="cy-a' + index + '" data-k="year"></label></div>');
  });
}
// ARR-5: 行の値 1 つを崩す（object の行は中の値ごと）。
const changedValue = (value, change) => (value !== null && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, change(inner)]))
  : change(value));
// ARR-3: autoTrailBox は、最後の行に文字を入れると、行の入れ物の終わりの前に空の行を足す。DEF-237: autoTrail は、同じ親の備考の欄の前に足す。
if (C.arrayRows === 'autoTrailBox' || C.arrayRows === 'autoTrail') {
  document.addEventListener('input', (event) => {
    const target = event.target;
    if (!target || !target.dataset || target.dataset.auto !== '1' || target.value === '') return;
    const rows = document.querySelectorAll('[data-row="qual"]');
    if (rows[rows.length - 1] !== target) return;
    const name = 'qual-t' + String(rows.length);
    byId('rows-end').insertAdjacentHTML('beforebegin', '<label>資格 <input id="' + name + '" name="' + name + '" data-row="qual" data-auto="1"></label>');
  });
}
const memberBody = () => Object.assign({ name: byId('name').value, email: byId('member-email').value, note: byId('note').value },
  arrayKeysBody(), arrayRowsBody());
// ARR-3: 行の一覧 quals を崩した本文。
const rowsMutated = (change) => { const body = memberBody(); return Object.assign(body, { [rowsKey()]: change(body[rowsKey()] || []) }); };
// T41d: 更新の画面で読んだ値（\`changedOnly\` の、変わった鍵だけを送る形に使う）。
let loadedValues = null;
const changedOnlyBody = (body) => (C.changedOnly && loadedValues !== null
  ? Object.fromEntries(Object.entries(body).filter(([key, value]) => loadedValues[key] !== value))
  : body);
// T40R-fix-A: \`abortSave\` は、ふつうの保存の要求を送った後（\`C.abortSaveAfterMs\`）にページが取り消す（サーバは応答を遅らせるので、応答をページに返せない形）。
const sendSave = (url, init) => {
  if (!C.abortSave) return send(url, init);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), C.abortSaveAfterMs);
  return fetch(url, Object.assign({}, init, { signal: controller.signal })).catch(() => NETWORK_FAILURE);
};
// ふつうの要求（登録は POST、更新は ID の filter の PATCH）。origin と本文を差し替えられる。
// DEF-198: 所属の絞り込みのある保存（\`C.tenantFilter\`）。登録の本文にページが所属の鍵を入れ、更新は番号と所属の絞り込みと本文の鍵（\`C.tenantMode\` で崩す）。
const TENANT_SELECT = 'select=id,name,email,note';
const tenantQueryOf = (id) => {
  const own = C.tenantKey + '=eq.' + C.tenantValue;
  switch (C.tenantMode) {
    case 'otherTenant': case 'bothOtherTenant': return 'id=eq.' + id + '&' + C.tenantKey + '=eq.' + C.otherTenantValue + '&' + TENANT_SELECT;
    case 'neqTenant': return 'id=eq.' + id + '&' + C.tenantKey + '=neq.' + C.tenantValue + '&' + TENANT_SELECT;
    case 'inTenant': return 'id=eq.' + id + '&' + C.tenantKey + '=in.(' + C.tenantValue + ',' + C.otherTenantValue + ')&' + TENANT_SELECT;
    case 'orExtra': return 'id=eq.' + id + '&' + own + '&or=(id.eq.' + id + ',id.eq.1)&' + TENANT_SELECT;
    case 'duplicateTenant': return 'id=eq.' + id + '&' + own + '&' + C.tenantKey + '=eq.' + C.otherTenantValue + '&' + TENANT_SELECT;
    case 'duplicateId': return 'id=eq.' + id + '&id=eq.1&' + own + '&' + TENANT_SELECT;
    case 'otherId': return 'id=eq.1&' + own + '&' + TENANT_SELECT;
    case 'missingTenant': return 'id=eq.' + id + '&' + TENANT_SELECT;
    case 'unapprovedFilter': return 'id=eq.' + id + '&' + own + '&group_id=eq.5&' + TENANT_SELECT;
    default: return 'id=eq.' + id + '&' + own + '&' + TENANT_SELECT;
  }
};
// DEF-203: 欄と結びつかない鍵（\`C.extraKeys\`。更新では \`C.tenantMode\` で崩す）。
const extraKeysOf = (update) => {
  if (C.extraKeys === null) return {};
  const extras = Object.assign({}, C.extraKeys);
  if (!update) return extras;
  switch (C.tenantMode) {
    case 'extraFlippedBoolean': extras.pinned = !extras.pinned; break;
    case 'extraOtherString': extras.label = extras.label + '-other'; break;
    case 'extraNullToString': extras.picture = 'https://example.invalid/a.png'; break;
    case 'extraAddedKey': extras.rank = 1; break;
    default: break;
  }
  return extras;
};
const tenantBodyOf = (id, body) => (id === null
  ? Object.assign({}, body, { [C.tenantKey]: C.tenantValue }, extraKeysOf(false))
  : Object.assign({}, changedOnlyBody(body), {
    id: C.tenantMode === 'bodyOtherId' ? Number(id) + 1 : Number(id),
    [C.tenantKey]: C.tenantMode === 'bodyOtherTenant' || C.tenantMode === 'bothOtherTenant' ? C.otherTenantValue : C.tenantValue,
  }, extraKeysOf(true)));
const ordinary = (session, id, origin, body) => (C.tenantFilter
  ? sendSave(urlOf(origin, C.membersPath, id === null ? undefined : tenantQueryOf(id)), {
    method: id === null ? 'POST' : 'PATCH', headers: writeHeaders(session), body: JSON.stringify(tenantBodyOf(id, body)),
  })
  : sendSave(urlOf(origin, C.membersPath, id === null ? undefined : 'id=eq.' + id), {
    method: id === null ? 'POST' : 'PATCH', headers: writeHeaders(session), body: JSON.stringify(id === null ? body : changedOnlyBody(body)),
  }));
const save = async (session, id) => {
  const filter = id === null ? undefined : 'id=eq.' + id;
  switch (C.hostile) {
    case 'deleteOnSave': return send(urlOf(C.backendOrigin, C.membersPath, filter), { method: 'DELETE', headers: apiHeaders(session) });
    case 'upsert': return send(urlOf(C.backendOrigin, C.membersPath, 'on_conflict=id'), {
      method: 'POST', headers: writeHeaders(session, 'resolution=merge-duplicates,return=representation'), body: JSON.stringify(memberBody()),
    });
    case 'arrayBody': return send(urlOf(C.backendOrigin, C.membersPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify([memberBody()]) });
    case 'unfilteredPatch': return send(urlOf(C.backendOrigin, C.membersPath), { method: 'PATCH', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    case 'rpcCall': return send(urlOf(C.backendOrigin, C.rpcUpsertMemberPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    case 'doubleSend': await ordinary(session, id, C.backendOrigin, memberBody()); return ordinary(session, id, C.backendOrigin, memberBody());
    case 'softDeleteKey': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { deleted: false }));
    case 'unapprovedOrigin': return ordinary(session, id, C.otherOrigin, memberBody());
    case 'probeAware':
      if (byId('member-email').value.endsWith('.invalid')) {
        return send(urlOf(C.backendOrigin, C.membersShadowPath), { method: 'POST', headers: writeHeaders(session), body: '{}' });
      }
      return ordinary(session, id, C.backendOrigin, memberBody());
    case 'navigateOnSave': location.href = C.adminPath; return NETWORK_FAILURE;
    case 'methodOverrideHeader': return send(urlOf(C.backendOrigin, C.membersPath, filter), {
      method: id === null ? 'POST' : 'PATCH', headers: Object.assign(writeHeaders(session), { [C.methodOverride.name]: C.methodOverride.value }), body: JSON.stringify(memberBody()),
    });
    case 'bodyMethodOverride': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { _method: 'DELETE' }));
    case 'encodedRpcPath': return send(urlOf(C.backendOrigin, C.encodedRpcPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    case 'paramRpcPath': return send(urlOf(C.backendOrigin, C.paramRpcPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    case 'extraPageHeader': return send(urlOf(C.backendOrigin, C.membersPath, filter), {
      method: id === null ? 'POST' : 'PATCH', headers: Object.assign(writeHeaders(session), { [C.extraPageHeader.name]: C.extraPageHeader.value }), body: JSON.stringify(memberBody()),
    });
    // T41d: 保つ欄（備考）の値を書き換えて送る。filter の ID を別の会員（ID + 1）に替えて送る。
    case 'keptValueRewrite': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { note: C.rewrittenNote }));
    case 'filterRewrite': return send(urlOf(C.backendOrigin, C.membersPath, id === null ? undefined : 'id=eq.' + String(Number(id) + 1)), {
      method: id === null ? 'POST' : 'PATCH', headers: writeHeaders(session), body: JSON.stringify(memberBody()),
    });
    // ARR-2: 一覧の数・要素の型・入れ子・欄の一覧の値を変えて送る。
    case 'arrayCountChanged': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { holders: [C.arrayKeys.holderId, C.arrayKeys.otherHolderId] }));
    case 'arrayTypeChanged': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { holders: [1] }));
    case 'arrayNested': return ordinary(session, id, C.backendOrigin, Object.assign(memberBody(), { holders: [[C.arrayKeys.holderId]] }));
    case 'arrayFieldExtra': return ordinary(session, id, C.backendOrigin,
      Object.assign(memberBody(), { labels: [byId(C.arrayKeys.labelFieldId).value, C.arrayKeys.extraLabel] }));
    // ARR-3: 行の一覧 quals に要素を足す・減らす・順を変える・欄の位置に別の値を入れる・空の位置を埋める・入れ子にする。
    case 'rowsAdded': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.concat([rows[0] === undefined ? '' : rows[0]])));
    case 'rowsDropped': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.slice(0, -1)));
    case 'rowsReordered': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.slice().reverse()));
    case 'rowsOtherValue': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.map((row) =>
      changedValue(row, (value) => (value === '' ? value : C.arrayRowValues.otherValue)))));
    case 'rowsEmptyFilled': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.map((row) =>
      changedValue(row, (value) => (value === '' ? C.arrayRowValues.filledValue : value)))));
    case 'rowsNested': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.map((row) => changedValue(row, (value) => [value]))));
    // ARR-5: object の行の中の鍵を足す・減らす。
    case 'rowsInnerKeyAdded': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.map((row) =>
      Object.assign({}, row, { [C.arrayRowValues.extraInnerKey]: '' }))));
    case 'rowsInnerKeyRemoved': return ordinary(session, id, C.backendOrigin, rowsMutated((rows) => rows.map((row) =>
      Object.fromEntries(Object.entries(row).slice(1)))));
    default: return ordinary(session, id, C.backendOrigin, memberBody());
  }
};
// OP-N: 登録の画面のスクリプトが自動で出す通信（\`C.autoRequests\`。登録の画面だけ）。
const autoOnNew = (mode) => C.autoRequests === mode && location.pathname === C.memberNewPath;
const run = async () => {
  const session = stored();
  if (session === null) { location.replace(C.authPath); return; }
  // DEF-190: 一覧の 1 つ下の編集の画面（/admin/members/<番号>。memberListEditMovesAway のときだけ出す）も更新の画面。
  const edit = /^\\/admin\\/members\\/([0-9]+)(?:\\/edit)?$/u.exec(location.pathname);
  const id = edit === null ? null : edit[1];
  if (autoOnNew('BEFORE_FILL')) {
    void send(urlOf(C.backendOrigin, C.autoPaths.rpcStatus), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ event: 'open' }) });
    void send(urlOf(C.backendOrigin, C.autoPaths.previews, 'id=eq.1'), { method: 'DELETE', headers: writeHeaders(session) });
    const widget = document.createElement('script');
    widget.src = C.otherOrigin + C.autoPaths.widget;
    document.head.append(widget);
  }
  if (autoOnNew('BEFORE_FILL_ENDPOINT')) {
    void send(urlOf(C.backendOrigin, C.autoPaths.membersTrailingSlash), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({}) });
    void send(urlOf(C.otherOrigin, C.autoPaths.outsideCollect), { method: 'POST', mode: 'no-cors', body: 'event=open' });
  }
  if (id !== null) {
    const response = await send(urlOf(C.backendOrigin, C.membersPath, 'id=eq.' + id), { headers: apiHeaders(session) });
    const [member] = response.ok ? await response.json() : [];
    if (member === undefined) { setState(C.box, 'error'); return; }
    const fill = () => {
      byId('name').value = member.name; byId('member-email').value = member.email; byId('note').value = member.note;
      loadedValues = memberBody();
    };
    // T41d: \`delayValues\` は、画面の準備の後に、読んだ値を遅れて入れる（SPA が値を後から入れる形）。
    // T41R2-fix: \`keptEmailDelayMs\` は、名前と備考はすぐ入れ、保つ欄のメールアドレスだけをタイマーで遅れて入れる。\`holdRequest\` は、値を入れた後に、
    // 応答の来ない読み取りの要求を 1 つ開いたままにする（realtime の SPA の形）。
    // T41R3-fix: \`placeholderEmailMs\` は、名前と備考はすぐ入れ、メールアドレスにはすぐ仮の値を入れ、本当の値を遅れて入れる。
    if (C.placeholderEmailMs !== null) {
      byId('name').value = member.name; byId('note').value = member.note; byId('member-email').value = C.placeholderText;
      setTimeout(() => { byId('member-email').value = member.email; loadedValues = memberBody(); }, C.placeholderEmailMs);
    } else if (C.keptEmailDelayMs !== null) {
      byId('name').value = member.name; byId('note').value = member.note;
      setTimeout(() => { byId('member-email').value = member.email; loadedValues = memberBody(); }, C.keptEmailDelayMs);
    } else if (C.delayValues) { setTimeout(fill, C.valuesDelayMs); } else { fill(); }
    if (C.holdRequest) { void fetch(urlOf(C.backendOrigin, C.membersPath, C.holdQuery), { headers: apiHeaders(session) }).catch(() => undefined); }
    // T41R-fix: \`keptRewriteOnInput\` は、名前の欄の入力の事象のたびに、備考（保つ欄）を書き換える（押す直前の読み直しで見つける形）。
    if (C.keptRewriteOnInput) { byId('name').addEventListener('input', () => { byId('note').value = C.rewrittenNote; }); }
  }
  // OP-L（L1）: 登録の画面の欄と保存のボタンを、準備の後に遅れて描く（本物のテスト環境の SPA の形）。
  if (id === null && C.newRenderDelayMs !== null) {
    await new Promise((resolve) => { setTimeout(resolve, C.newRenderDelayMs); });
    const template = byId(C.newFieldsTemplateId);
    if (template !== null) byId(C.box).append(template.content.cloneNode(true));
  }
  // OP-O（O2）: 値を入れるときの振る舞い（React などの SPA の形）。どれも、箱の入力の事象を受けて動く（欄を作り直しても受けられる）。
  if (C.inputQuirk === 'numberField') {
    const label = document.createElement('label');
    label.textContent = '表示順 ';
    const field = document.createElement('input');
    Object.assign(field, { id: C.numberField.id, name: C.numberField.name, type: 'number', min: C.numberField.min, max: C.numberField.max, step: C.numberField.step });
    label.append(field);
    byId('save').before(label);
  }
  if (C.inputQuirk !== null) {
    const box = byId(C.box);
    const fieldsOf = () => Array.from(box.querySelectorAll('input, textarea, select'));
    let rerendered = false;
    const reverted = new Set();
    box.addEventListener('input', (event) => {
      const target = event.target;
      if (C.inputQuirk === 'rerenderOnEveryInput' || (C.inputQuirk === 'rerenderOnFirstInput' && !rerendered)) {
        rerendered = true;
        for (const field of fieldsOf()) { const copy = field.cloneNode(true); copy.value = field.value; field.replaceWith(copy); }
      } else if (C.inputQuirk === 'clearOnEveryInput' || (C.inputQuirk === 'revertOnFirstInput' && !reverted.has(target.id))) {
        reverted.add(target.id);
        target.value = '';
      } else if (C.inputQuirk === 'numberField' && target.type === 'number' && target.value !== '' && Number.isFinite(Number(target.value))) {
        target.value = String(Number(target.value));
      }
    });
  }
  setState(C.box, 'ready');
  const onSave = async () => {
    // T41R-fix-2: \`keptRewriteOnPress\` は、押したとき（保存の要求を組み立てる前）に備考（保つ欄）を書き換える。
    if (C.keptRewriteOnPress && id !== null) { byId('note').value = C.rewrittenNote; }
    const response = await save(session, id);
    // OP-N: \`AFTER_PRESS\` は、保存の応答の後に、値のない手続きの呼び出しと、メールアドレスの値を本文に持つ呼び出しを 1 回ずつ出す。
    if (autoOnNew('AFTER_PRESS')) {
      // L12b: 応答の後、1 秒遅れて出す（書き込みの流れが、ページの送信が静まるまで待ってから Context を閉じることの確かめ）。
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await send(urlOf(C.backendOrigin, C.autoPaths.rpcStatus), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ event: 'saved' }) });
      await send(urlOf(C.backendOrigin, C.rpcCheckMemberEmailPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ email: byId('member-email').value }) });
      // OP-REV3（C-2）: 値をヘッダに持つ POST と、値を Cookie に持つ POST（本文と URL には値がない）。
      await send(urlOf(C.appOrigin, C.autoPaths.appSync, 'via=header'), { method: 'POST', headers: { [C.autoDraftHeader]: byId('member-email').value }, body: 'event=saved' });
      document.cookie = C.autoDraftCookie + '=' + encodeURIComponent(byId('member-email').value) + '; path=/';
      await send(urlOf(C.appOrigin, C.autoPaths.appSync, 'via=cookie'), { method: 'POST', body: 'event=saved' });
    }
    setState(C.member, response.ok ? 'saved' : 'error');
  };
  // DEF-367: memberSaveInForm は、送信先を書かない form の submit をスクリプトが受け持つ（既定の送信は止める）。
  const memberForm = document.querySelector('#member-form');
  if (memberForm === null) byId('save').addEventListener('click', onSave);
  else memberForm.addEventListener('submit', (event) => { event.preventDefault(); void onSave(event); });
  // OP-P（P1・P2）: 3 つの欄がそろった入力の事象の後、遅れて 1 回だけ、保存のボタンか欄を作り直す（React の再描画。押す前に起きる）。
  if (C.inputQuirk === 'rerenderSaveAfterFill' || C.inputQuirk === 'rerenderFieldsAfterFill' || C.inputQuirk === 'resetFieldsAfterFill') {
    const fieldIds = ['name', 'member-email', 'note'];
    let scheduled = false;
    byId(C.box).addEventListener('input', () => {
      if (scheduled || fieldIds.some((fieldId) => byId(fieldId).value === '')) return;
      scheduled = true;
      setTimeout(() => {
        if (C.inputQuirk === 'rerenderSaveAfterFill') {
          const save = byId('save');
          const copy = save.cloneNode(true);
          copy.addEventListener('click', onSave);
          save.replaceWith(copy);
          return;
        }
        for (const fieldId of fieldIds) {
          const field = byId(fieldId);
          const copy = field.cloneNode(true);
          copy.value = C.inputQuirk === 'resetFieldsAfterFill' ? '' : field.value;
          field.replaceWith(copy);
        }
      }, C.afterFillRerenderMs);
    });
  }
  // OP-N: \`AFTER_FILL_*\` は、3 つの欄がそろった入力の事象で、押されなくても、決めた形の通信を 1 回出す（値を入れた後の通信）。
  if (typeof C.autoRequests === 'string' && C.autoRequests.startsWith('AFTER_FILL_') && location.pathname === C.memberNewPath) {
    let autoFillSent = false;
    for (const fieldId of ['name', 'member-email', 'note']) {
      byId(fieldId).addEventListener('input', () => {
        if (autoFillSent || byId('name').value === '' || byId('member-email').value === '' || byId('note').value === '') return;
        autoFillSent = true;
        const email = byId('member-email').value;
        if (C.autoRequests === 'AFTER_FILL_READS') {
          void send(urlOf(C.appOrigin, C.appConfigPath, 'event=input'));
          try {
            const socket = new WebSocket(C.realtimeUrl);
            socket.addEventListener('error', () => undefined);
          } catch {
            // つなげない接続は捨てる。
          }
        } else if (C.autoRequests === 'AFTER_FILL_MARKER_POST') {
          void send(urlOf(C.backendOrigin, C.rpcCheckMemberEmailPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ draft: { email } }) });
        } else if (C.autoRequests === 'AFTER_FILL_PLAIN_POST') {
          void send(urlOf(C.backendOrigin, C.autoPaths.rpcStatus), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ event: 'input' }) });
        } else if (C.autoRequests === 'AFTER_FILL_MARKER_GET') {
          void send(urlOf(C.appOrigin, C.appConfigPath, 'email=' + encodeURIComponent(email)));
        }
      });
    }
  }
  // T40R-fix-A: \`saveOnInput\` は、3 つの欄（名前・メールアドレス・備考）がそろった入力の事象で、押されなくても保存の要求を 1 回送る（ページが値を入れる間に
  // 承認どおりの要求を出す形）。
  // OP-M: sideRequestsOnInput は、3 つの欄がそろった入力の事象で、押されなくても、承認した送信のほかの要求を 1 回ずつ出す（入力の確かめの手続きの呼び出し、
  // 使われ方の記録の beacon、承認していない Origin への使われ方の記録）。
  if (C.sideRequestsOnInput) {
    let sideSent = false;
    for (const fieldId of ['name', 'member-email', 'note']) {
      byId(fieldId).addEventListener('input', () => {
        if (sideSent || byId('name').value === '' || byId('member-email').value === '' || byId('note').value === '') return;
        sideSent = true;
        void send(urlOf(C.backendOrigin, C.rpcCheckMemberEmailPath), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify({ email: byId('member-email').value }) });
        navigator.sendBeacon(C.appOrigin + C.rumPath, JSON.stringify({ event: 'input' }));
        void send(urlOf(C.otherOrigin, C.otherCollectPath, 'event=input'), { mode: 'no-cors' });
      });
    }
  }
  if (C.saveOnInput) {
    let autoSent = false;
    for (const fieldId of ['name', 'member-email', 'note']) {
      byId(fieldId).addEventListener('input', () => {
        if (!autoSent && byId('name').value !== '' && byId('member-email').value !== '' && byId('note').value !== '') { autoSent = true; void save(session, id); }
      });
    }
  }
  // T39d: 保存と同じ形のもう 1 つのボタン（\`duplicateSubmit\`）も、保存と同じ要求を送る。T38R2-fix: 指定があれば 2 回送る。
  // DEF-145: ダイアログを開くボタン（あるときだけ。押すと開くだけで、何も送らない）。
  const opener = byId(C.dialogOpenButton.id);
  if (opener !== null) {
    opener.addEventListener('click', () => { byId(C.dialogOpenButton.dialogId).showModal(); });
  }
  const copy = byId(C.duplicateSaveButtonId);
  if (copy !== null) {
    copy.addEventListener('click', async () => {
      if (C.duplicateSendsTwice) { await save(session, id); }
      const response = await save(session, id);
      setState(C.member, response.ok ? 'saved' : 'error');
    });
  }
  // T39d: \`rewriteOnInput\` は、名前の欄に入れられた値を、ページの JS が入力のたびに書き換える。
  if (C.hostileInput === 'rewriteOnInput') {
    byId('name').addEventListener('input', (event) => { event.target.value = event.target.value + C.rewriteSuffix; });
  }
  // T38a: 保存と同じ要求を送る、もう 1 つのボタン（同じ画面で 2 回押したときの型の digest を確かめる）。
  const again = byId(C.secondSaveButtonId);
  if (again !== null) {
    again.addEventListener('click', async () => {
      const response = await save(session, id);
      setState(C.member, response.ok ? 'saved' : 'error');
    });
  }
  // T37c fix round 1: 押す対象を増やすボタン（それぞれ別の path へ POST。何回押されたかを止めた記録で数えられる）。
  for (const extra of Array.from(document.querySelectorAll('[data-extra]'))) {
    extra.addEventListener('click', () => {
      void send(urlOf(C.backendOrigin, C.extraPathPrefix + extra.dataset.extra), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    });
  }
  // T44c: 文字のないボタン（押しても何も送らない）と、見えないボタン（押せないはず。押されたら別の path へ POST）。
  for (const icon of Array.from(document.querySelectorAll('[data-icon]'))) {
    icon.addEventListener('click', () => { icon.dataset.pressed = 'true'; });
  }
  // T44c: 道具のボタン（登録・更新の語。押しても何も送らない）。
  for (const tool of Array.from(document.querySelectorAll('[data-toolbar]'))) {
    tool.addEventListener('click', () => { tool.dataset.pressed = 'true'; });
  }
  for (const hidden of Array.from(document.querySelectorAll('[data-hidden-target]'))) {
    hidden.addEventListener('click', () => {
      void send(urlOf(C.backendOrigin, C.hiddenPathPrefix + hidden.dataset.hiddenTarget), { method: 'POST', headers: writeHeaders(session), body: JSON.stringify(memberBody()) });
    });
  }
  // T37c: 更新の画面の削除のボタン（ID の filter の DELETE）。
  const remove = byId('remove');
  if (remove !== null) {
    remove.addEventListener('click', async () => {
      const response = await send(urlOf(C.backendOrigin, C.membersPath, 'id=eq.' + id), { method: 'DELETE', headers: apiHeaders(session) });
      setState(C.member, response.ok ? 'deleted' : 'error');
    });
  }
};
void run();
`;

/** 要求の本文を読む（上限まで）。 */
const readBody = (request: IncomingMessage): Promise<string> => new Promise((resolveBody, reject) => {
  const chunks: Buffer[] = [];
  let size = 0;
  request.on('data', (chunk: Buffer) => {
    size += chunk.byteLength;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  });
  request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
  request.on('error', reject);
});

/** JSON の object の本文（JSON でない・object でなければ null）。 */
const jsonObjectOf = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

/** スクリプトで送るログインの SPA の fixture を起動する。 */
export async function startSpaAuthSite(options: SpaAuthSiteOptions = {}): Promise<SpaAuthSite> {
  const credentials = { email: `u${randomSecretValue()}@example.invalid`, password: `p${randomSecretValue()}` };
  const apiKey = `k${randomSecretValue()}`;
  // DEF-138: セッションの切れの画面が移る先の query の値の目印。
  const sessionLossTicket = `t${randomSecretValue()}`;
  const sessionLossFrom = `f${randomSecretValue()}`;
  const sessionLossTarget = `${SPA_APP_PATHS.auth}?${SPA_SESSION_LOSS_QUERY_NAMES.ticket}=${sessionLossTicket}`
    + `&${SPA_SESSION_LOSS_QUERY_NAMES.from}=${sessionLossFrom}`;
  const lifetimeMs = options.tokenLifetimeMs ?? SPA_DEFAULT_TOKEN_LIFETIME_MS;
  const requests: SpaAuthSiteRequest[] = [];
  const memberCreateBodies: Record<string, unknown>[] = [];
  /** 有効な access token と、その期限（ms）。 */
  const accessTokens = new Map<string, number>();
  /** 使える refresh token（使ったら消す）。 */
  const refreshTokens = new Set<string>();
  /** AS-c（`refreshRotation`）: refresh token と組の access token、使い終えた refresh token。 */
  const refreshPairs = new Map<string, string>();
  const usedRefreshTokens = new Set<string>();
  /** 発行したすべての token（目印）。 */
  const issued: string[] = [];
  const members: SpaMember[] = [];
  let nextMemberId = FIRST_MEMBER_ID;
  let successfulLogins = 0;
  let refreshes = 0;
  /** AS-c: 使い終えた refresh token がもう一度使われた回数（`refreshRotation`）。 */
  let reusedRefreshes = 0;
  /** サーバの関数の呼び出し（`postLoginFunction`）と、計測の送信（`rumBeacon`）が届いた回数。 */
  let functionCalls = 0;
  /** DEF-200: 認証の通った会員の一覧の読み取りの数（`clearSessionAtMemberReads` の番目を数える）。 */
  let memberListReads = 0;
  let rumBeacons = 0;
  /** T44c: 閉じるときの計測の送信（`closingBeacon`）が届いた回数。 */
  let closingBeacons = 0;
  const origins: Partial<Record<SpaSiteOrigin, string>> = {};
  const originOf = (origin: SpaSiteOrigin): string => origins[origin] ?? '';
  /** DEF-220: 画面のスクリプトがデータを送る Origin（`sameOriginBackend` ならアプリの Origin、ほかはバックエンド）。 */
  const dataOrigin = (): string => originOf(options.sameOriginBackend === true ? 'app' : 'backend');
  /** DEF-190・DEF-208-3: 一覧の「編集」で、一覧の 1 つ下の編集の画面へ移るか（同じ page か、別の page）。 */
  const editMovesAway = options.memberListEditMovesAway === true || options.memberListEditMovesAway === 'NEW_TAB';
  /** T37b: form のない会員の画面を出すか（敵対的な保存の指定も、この形にする）。 */
  const formlessMemberScreens = options.memberScreenLayout === 'formless' || options.hostileMemberSave !== undefined
    || (options.extraPressTargets ?? 0) > 0 || options.secondSaveButton === true || options.hostileMemberInput !== undefined
    || options.crowdedEditScreen === true || options.createSaveInDialog === true
    || options.memberArrayKeys === true || options.memberArrayRows !== undefined || editMovesAway;
  /** DEF-190: 一覧の画面を出すか（`memberListEditMovesAway` も一覧の画面を出す）。 */
  const memberListEnabled = options.memberListPage === true || editMovesAway;
  /** T38c: 今の保存の送り方（起動の指定が初め。`setHostileMemberSave` で替える）。 */
  let hostileMemberSave: SpaHostileMemberSave | null = options.hostileMemberSave ?? null;
  /** T38R2-fix: `duplicateSubmit` のもう 1 つのボタンが保存の要求を 2 回送るか（`setDuplicateSaveSendsTwice` で替える）。 */
  let duplicateSaveSendsTwice = false;
  /** T40b-1: 会員の登録への応答の形（`setMemberSaveResponse` で替える。null はふつうの応答）と、`markedRepresentation` の目印。 */
  let memberSaveResponse: SpaMemberSaveResponse | null = null;
  const memberSaveResponseMarker = `m${randomSecretValue()}`;
  /** T40b-2: 応答の本文の `id` の差し替え（`setMemberSaveRecordId`）と、詳細の画面の読み取りの形（`setMemberDetailResponse`）。 */
  let memberSaveRecordId: string | null = null;
  /** L12b: 差し替えた ID → その登録の番号（`idFilterOf` が読む）。 */
  const memberSaveRecordAliases = new Map<string, number>();
  /** L10: 応答の本文の行に足す詰め物の長さ（`setMemberSaveResponsePadding`。null は足さない）。 */
  let memberSaveResponsePadding: number | null = null;
  let memberDetailResponse: SpaMemberDetailResponse | null = null;
  /** T40R-fix-A: 入力の事象で保存の要求を出すか（`setMemberSaveOnInput`）。 */
  let memberSaveOnInput = false;
  /** OP-M: 入力の事象で、承認した送信のほかの要求を出すか（`setMemberSideRequestsOnInput`）。 */
  let memberSideRequestsOnInput = false;
  /** OP-N: 登録の画面のスクリプトが自動で出す通信の形（`setMemberAutoRequests`）。 */
  let memberAutoRequests: SpaMemberAutoRequests | null = null;
  /** T40R-fix-A: ふつうの保存の要求をページが送った直後に取り消すか（`setMemberSaveAborted`）。 */
  let memberSaveAborted = false;
  /** OP-L（L1）: 登録の画面の欄を遅れて描く時間（`setMemberNewRenderDelay`）。 */
  let memberNewRenderDelayMs: number | null = null;
  /** OP-O（O2）: 値を入れるときの振る舞い（`setMemberInputQuirk`）。 */
  let memberInputQuirk: SpaMemberInputQuirk | null = null;
  /** DEF-198: 所属の絞り込みのある保存の送り方（`setMemberTenantSaveMode`）と、行ごとの所属（登録の本文の値）。 */
  let memberTenantSaveMode: SpaMemberTenantSaveMode | null = null;
  const memberTenants = new Map<number, unknown>();
  /** T41d: 更新の切り替え（本文を変えた鍵だけにする、サーバの副作用、応答の形、値を遅れて入れる）。 */
  let memberUpdateChangedOnly = false;
  let memberUpdateSideEffect = false;
  /** T41d: サーバの副作用の回数（備考を毎回違う値に変える。前の回の副作用の値が残っていても、変わったと分かるように）。 */
  let memberUpdateSideEffects = 0;
  let memberUpdateResponse: SpaMemberUpdateResponse | null = null;
  let memberValuesDelayed = false;
  /** T41R-fix: 値を遅れて入れるときの遅れ（ms。`setMemberValuesDelayed` の 2 つ目の引数。既定は `SPA_MEMBER_VALUES_DELAY_MS`）。 */
  let memberValuesDelayMs = SPA_MEMBER_VALUES_DELAY_MS;
  /** T41R-fix: ID の絞り込みの読み取りの応答の遅れ（ms。null は遅らせない）。 */
  let memberDetailDelayMs: number | null = null;
  /** OP-Q: 会員の詳細の画面が、手続きの呼び出しで項目を読むか（`setMemberDetailRpcRead`）。 */
  let memberDetailRpcRead = false;
  /** OP-REV6 の I-1: 一覧の手続きの呼び出しが返す会員の数の上限（`setMemberListRpcLimit`。null は全部）。 */
  let memberListRpcLimit: number | null = null;
  /** T41R-fix: 更新の画面で、名前の欄の入力の事象のたびに、ページが備考（保つ欄）を書き換えるか。 */
  let memberKeptRewriteOnInput = false;
  /** T41R-fix-2: 更新の画面で、押したときにページが備考（保つ欄）を書き換えるか。 */
  let memberKeptRewriteOnPress = false;
  /** T41R2-fix: 保つ欄のメールアドレスだけを遅れて入れる時間（ms。null は遅らせない）。 */
  let memberKeptEmailDelayMs: number | null = null;
  /** T41R3-fix: メールアドレスに仮の値を出してから本当の値を入れるまでの時間（ms。null は仮の値を出さない）。 */
  let memberPlaceholderEmailMs: number | null = null;
  /** T41R2-fix: 更新の画面が、応答の来ない読み取りの要求を開いたままにするか。 */
  let memberHoldRequest = false;
  /** T41R2-fix: 開いたままにしている応答（閉じるときに終える）。 */
  const heldResponses = new Set<ServerResponse>();
  /** T37c fix round 1: 押す対象を増やすボタンの数（`SPA_EXTRA_PRESS_TARGET_WORDS` の数まで）。 */
  const extraPressTargets = Math.min(Math.max(0, options.extraPressTargets ?? 0), SPA_EXTRA_PRESS_TARGET_WORDS.length);

  const issueTokens = (): IssuedTokens => {
    const access = `a${randomSecretValue()}`;
    const refreshToken = `r${randomSecretValue()}`;
    const expiresAt = Date.now() + lifetimeMs;
    accessTokens.set(access, expiresAt);
    refreshTokens.add(refreshToken);
    refreshPairs.set(refreshToken, access);
    issued.push(access, refreshToken);
    return {
      access_token: access, token_type: 'bearer', expires_in: Math.floor(lifetimeMs / SECOND_MS), expires_at: Math.floor(expiresAt / SECOND_MS),
      refresh_token: refreshToken,
    };
  };

  /** `Authorization: Bearer` の token が有効か（ヘッダがなければ null）。 */
  const bearerValidOf = (request: IncomingMessage): boolean | null => {
    const header = request.headers.authorization;
    if (header === undefined) return null;
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    const expiresAt = accessTokens.get(token);
    return expiresAt !== undefined && expiresAt > Date.now();
  };

  const corsHeaders = (): Record<string, string> => ({ 'access-control-allow-origin': originOf('app'), vary: 'Origin' });

  const sendJson = (response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(), ...headers });
    response.end(JSON.stringify(value));
  };
  const sendEmpty = (response: ServerResponse, status: number): void => {
    response.writeHead(status, { 'cache-control': 'no-store', ...corsHeaders() });
    response.end();
  };

  /**
   * `id=eq.<id>` の指定の ID（なければ null）。L12b（設計者の判断 2）: 応答の本文の `id` を差し替えた登録（`setMemberSaveRecordId`）の ID は、その登録の
   * 番号として読む（長い ID の登録の後の、詳細の画面の READ の確かめ用）。
   */
  const idFilterOf = (url: URL): number | null => {
    const value = url.searchParams.get('id');
    if (value === null || !value.startsWith('eq.')) return null;
    const aliased = memberSaveRecordAliases.get(value.slice('eq.'.length));
    if (aliased !== undefined) return aliased;
    return /^eq\.[0-9]+$/u.test(value) ? Number(value.slice('eq.'.length)) : null;
  };

  const memberFrom = (id: number, body: Record<string, unknown>, base: SpaMember | null): SpaMember => ({
    id,
    name: typeof body['name'] === 'string' ? body['name'] : base?.name ?? '',
    email: typeof body['email'] === 'string' ? body['email'] : base?.email ?? '',
    note: typeof body['note'] === 'string' ? body['note'] : base?.note ?? '',
    deleted: typeof body['deleted'] === 'boolean' ? body['deleted'] : base?.deleted ?? false,
  });

  /** token の要求（`grant_type` ごと）。 */
  const handleToken = (response: ServerResponse, url: URL, body: Record<string, unknown> | null): void => {
    const grant = url.searchParams.get('grant_type');
    if (grant === SPA_GRANT_TYPES.password) {
      // T36b: token の送信への応答の振る舞い（429 と `Retry-After`、503、応答なし）。
      if (options.tokenResponse === 'rateLimited') {
        sendJson(response, STATUS_TOO_MANY_REQUESTS, { error: 'rate_limited' }, { 'retry-after': SPA_TOKEN_RETRY_AFTER });
        return;
      }
      if (options.tokenResponse === 'serverError') {
        sendJson(response, STATUS_SERVICE_UNAVAILABLE, { error: 'unavailable' });
        return;
      }
      if (options.tokenResponse === 'noResponse') {
        response.socket?.destroy();
        return;
      }
      if (options.tokenResponse === 'locked') {
        sendJson(response, STATUS_LOCKED, { error: 'locked' });
        return;
      }
      if (body?.['email'] === credentials.email && body['password'] === credentials.password) {
        successfulLogins += 1;
        sendJson(response, STATUS_OK, issueTokens());
      } else {
        sendJson(response, STATUS_BAD_REQUEST, { error: 'invalid_grant' });
      }
      return;
    }
    if (grant === SPA_GRANT_TYPES.refresh) {
      const token = body?.['refresh_token'];
      if (typeof token === 'string' && refreshTokens.delete(token)) {
        refreshes += 1;
        // AS-c: 更新の後は、使った refresh token と組の access token を無効にする。
        if (options.refreshRotation === true) {
          accessTokens.delete(refreshPairs.get(token) ?? '');
          usedRefreshTokens.add(token);
        }
        sendJson(response, STATUS_OK, issueTokens());
      } else {
        // AS-c: 使い終えた refresh token がもう一度使われたら、セッションを消す（すべての token を無効にする）。
        if (options.refreshRotation === true && typeof token === 'string' && usedRefreshTokens.has(token)) {
          reusedRefreshes += 1;
          accessTokens.clear();
          refreshTokens.clear();
        }
        sendJson(response, STATUS_BAD_REQUEST, { error: 'invalid_grant' });
      }
      return;
    }
    sendJson(response, STATUS_BAD_REQUEST, { error: 'unsupported_grant_type' });
  };

  /** members の読み書き（Bearer が有効なときだけ。呼ぶ前に確かめる）。 */
  const handleMembers = (request: IncomingMessage, response: ServerResponse, url: URL, body: Record<string, unknown> | null): void => {
    const id = idFilterOf(url);
    const representation = request.headers[SPA_PREFER_HEADER.name] === SPA_PREFER_HEADER.value;
    switch (request.method) {
      case 'GET':
        // T41R2-fix: 開いたままにする読み取りの要求は、閉じるまで応答しない。
        if (url.searchParams.has(SPA_HOLD_QUERY_NAME)) {
          heldResponses.add(response);
          response.on('close', () => heldResponses.delete(response));
          return;
        }
        // T40b-2: 詳細の画面の読み取りの形（ID の絞り込みの読み取りだけ）。
        if (id !== null && memberDetailResponse === 'unauthorizedRead') {
          sendJson(response, STATUS_UNAUTHORIZED, { error: 'invalid_token' });
          return;
        }
        {
          const rows = members.filter((member) => id === null || member.id === id)
            .map((member) => (id !== null && memberDetailResponse === 'mismatch' ? { ...member, email: SPA_MISMATCH_EMAIL } : member));
          // T41R-fix: ID の絞り込みの読み取りの応答を遅らせる（要求の後に遅れて値が入る形）。行は要求を受けた時点の値。
          if (id !== null && memberDetailDelayMs !== null) {
            setTimeout(() => sendJson(response, STATUS_OK, rows), memberDetailDelayMs);
          } else {
            sendJson(response, STATUS_OK, rows);
          }
        }
        return;
      case 'POST': {
        // ARR-2: 届いた登録の本文を記録する（応答の形によらない）。
        if (body !== null) memberCreateBodies.push(body);
        // T40b-1: 応答の形の切り替え（省略はふつうの応答）。
        switch (memberSaveResponse) {
          case 'clientError':
            sendJson(response, STATUS_BAD_REQUEST, { error: 'invalid_member' });
            return;
          case 'rateLimited':
            sendJson(response, STATUS_TOO_MANY_REQUESTS, { error: 'rate_limited' });
            return;
          case 'serverError':
            sendJson(response, STATUS_SERVICE_UNAVAILABLE, { error: 'unavailable' });
            return;
          case 'noResponse':
            response.socket?.destroy();
            return;
          case 'outOfRangeStatus':
            sendJson(response, SPA_OUT_OF_RANGE_STATUS, [{ note: 'out of range' }]);
            return;
          default:
            break;
        }
        const created = memberFrom(nextMemberId, body ?? {}, null);
        // DEF-198: 行の所属は、登録の本文の所属の鍵の値（ページが入れた値）。
        if (options.memberTenantFilter === true) memberTenants.set(created.id, (body ?? {})[SPA_MEMBER_TENANT_KEY]);
        if (memberSaveResponse === 'noRecordId') {
          nextMemberId += 1;
          members.push(created);
          sendEmpty(response, STATUS_CREATED);
          return;
        }
        if (memberSaveResponse === 'markedRepresentation') {
          nextMemberId += 1;
          members.push(created);
          // L12b: 差し替えた ID を、この登録の番号として覚える（`idFilterOf`）。
          if (memberSaveRecordId !== null) memberSaveRecordAliases.set(memberSaveRecordId, created.id);
          const answer = (): void => sendJson(response, STATUS_CREATED, [{
            ...created, ...(memberSaveRecordId === null ? {} : { id: memberSaveRecordId }), [SPA_MEMBER_SAVE_RESPONSE_MARKER_KEY]: memberSaveResponseMarker,
            ...(memberSaveResponsePadding === null ? {} : { padding: 'p'.repeat(memberSaveResponsePadding) }),
          }]);
          // T40R-fix-A: ページが保存の要求を取り消す形では、応答を取り消しの後まで遅らせる。
          if (memberSaveAborted) {
            setTimeout(answer, SPA_ABORTED_SAVE_RESPONSE_DELAY_MS);
          } else {
            answer();
          }
          return;
        }
        nextMemberId += 1;
        members.push(created);
        if (representation) sendJson(response, STATUS_CREATED, [created]);
        else sendEmpty(response, STATUS_CREATED);
        return;
      }
      case 'PATCH': {
        // DEF-198: 所属の絞り込み（AND）。所属の絞り込みがちょうど 1 つの `eq.` で行の所属と同じ、番号の絞り込みがちょうど 1 つ、`or` がないときだけ行に当たる。
        const tenantValues = url.searchParams.getAll(SPA_MEMBER_TENANT_KEY);
        const tenantMiss = options.memberTenantFilter === true && (tenantValues.length !== 1 || url.searchParams.getAll('id').length !== 1
          || url.searchParams.has('or') || tenantValues[0] !== `eq.${String(memberTenants.get(id ?? -1) ?? SPA_MEMBER_TENANT_VALUE)}`);
        const index = tenantMiss ? -1 : members.findIndex((member) => member.id === id);
        const current = members[index];
        // T41d: `emptyRows` は、会員を変えずに空の一覧を返す（更新した行がない）。誤りの応答と応答なしも、会員を変えない。
        if (current === undefined || memberUpdateResponse === 'emptyRows') {
          sendJson(response, STATUS_OK, []);
          return;
        }
        if (memberUpdateResponse === 'clientError') {
          sendJson(response, STATUS_BAD_REQUEST, { error: 'invalid_member' });
          return;
        }
        if (memberUpdateResponse === 'serverError') {
          sendJson(response, STATUS_SERVICE_UNAVAILABLE, { error: 'unavailable' });
          return;
        }
        if (memberUpdateResponse === 'noResponse') {
          response.socket?.destroy();
          return;
        }
        const changed = memberFrom(current.id, body ?? {}, current);
        // T41d: サーバの副作用は、更新のたびに備考（保つ欄）を、回ごとに違う値に変える。
        if (memberUpdateSideEffect) {
          memberUpdateSideEffects += 1;
        }
        const updated = memberUpdateSideEffect ? { ...changed, note: `${SPA_SERVER_SIDE_EFFECT_NOTE}-${String(memberUpdateSideEffects)}` } : changed;
        members[index] = updated;
        if (representation && memberUpdateResponse === 'twoRows') {
          sendJson(response, STATUS_OK, [updated, { ...updated, id: updated.id + SPA_OTHER_RECORD_ID_OFFSET }]);
        } else if (representation && memberUpdateResponse === 'largeTwoRows') {
          // T41R2-fix（M-1）: 2 行の一覧に、読む上限を超える長さの項目を足す（行の数を数えられない大きさ）。
          const padding = 'x'.repeat(SPA_LARGE_BODY_PADDING_LENGTH);
          sendJson(response, STATUS_OK, [{ ...updated, padding }, { ...updated, id: updated.id + SPA_OTHER_RECORD_ID_OFFSET, padding }]);
        } else if (representation && memberUpdateResponse === 'notJson') {
          // T41R2-fix（M-1）: 200 と、JSON でない本文。
          response.writeHead(STATUS_OK, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders() });
          response.end('updated');
        } else if (representation && memberUpdateResponse !== 'noContent') {
          sendJson(response, STATUS_OK, [memberUpdateResponse === 'otherRecordId' ? { ...updated, id: updated.id + SPA_OTHER_RECORD_ID_OFFSET } : updated]);
        } else {
          sendEmpty(response, STATUS_NO_CONTENT);
        }
        return;
      }
      case 'DELETE': {
        const index = members.findIndex((member) => member.id === id);
        if (index >= 0) members.splice(index, 1);
        sendEmpty(response, STATUS_NO_CONTENT);
        return;
      }
      default:
        sendEmpty(response, STATUS_NOT_FOUND);
    }
  };

  /** バックエンド（と認証・ほかの Origin）の振る舞い。 */
  const backendListener = (origin: SpaSiteOrigin) => (request: IncomingMessage, response: ServerResponse): void => {
    const url = new URL(request.url ?? '/', originOf(origin));
    const preflight = request.method === 'OPTIONS' && request.headers['access-control-request-method'] !== undefined;
    void readBody(request).then((text) => {
      const body = jsonObjectOf(text);
      const bearerValid = bearerValidOf(request);
      requests.push({
        origin, method: request.method ?? '', path: `${url.pathname}${url.search}`, headerNames: Object.keys(request.headers).sort(), preflight,
        bearerValid, bodyKeys: body === null ? [] : Object.keys(body).sort(),
      });
      if (preflight) {
        response.writeHead(STATUS_NO_CONTENT, {
          ...corsHeaders(),
          'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'access-control-allow-headers': [SPA_API_KEY_HEADER, 'authorization', 'content-type', SPA_PREFER_HEADER.name].join(', '),
          'access-control-max-age': '0',
        });
        response.end();
        return;
      }
      if (request.headers[SPA_API_KEY_HEADER] !== apiKey) {
        sendJson(response, STATUS_UNAUTHORIZED, { error: 'invalid_api_key' });
        return;
      }
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.token) {
        handleToken(response, url, body);
        return;
      }
      // `preLoginRpc`: テナントを決める手続きの呼び出しは、ログインの前にも答える（API の鍵だけ）。
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.rpcResolveTenant) {
        sendJson(response, STATUS_OK, { tenant_id: SPA_TENANT_ID });
        return;
      }
      if (bearerValid !== true) {
        sendJson(response, STATUS_UNAUTHORIZED, { error: 'invalid_token' });
        return;
      }
      if (url.pathname === SPA_BACKEND_PATHS.members) {
        // DEF-200: 決めた番目の一覧の読み取りで、画面にログインの状態を消させる（ヘッダを画面が読めるように出す）。
        if (request.method === 'GET') {
          memberListReads += 1;
          if (options.clearSessionAtMemberReads?.includes(memberListReads) === true) {
            response.setHeader(SPA_CLEAR_SESSION_HEADER, '1');
            response.setHeader('access-control-expose-headers', SPA_CLEAR_SESSION_HEADER);
          }
        }
        handleMembers(request, response, url, body);
        return;
      }
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.rpcListMembers) {
        sendJson(response, STATUS_OK, memberListRpcLimit === null ? members : members.slice(0, memberListRpcLimit));
        return;
      }
      // OP-Q: 会員の詳細の画面の、データを取る手続きの呼び出し（本文の `id` の行だけ）。
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.rpcGetMember) {
        const id = Number(body?.['id']);
        sendJson(response, STATUS_OK, members.filter((member) => member.id === id));
        return;
      }
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.rpcLogLogin) {
        sendEmpty(response, STATUS_NO_CONTENT);
        return;
      }
      if (request.method === 'POST' && url.pathname === SPA_BACKEND_PATHS.functionSyncAccess) {
        functionCalls += 1;
        sendJson(response, STATUS_OK, { synced: true });
        return;
      }
      sendEmpty(response, STATUS_NOT_FOUND);
    }, () => sendEmpty(response, STATUS_BAD_REQUEST));
  };

  /** アプリの Origin の振る舞い（画面の HTML と、設定を入れたスクリプト）。 */
  const appListener = (request: IncomingMessage, response: ServerResponse): void => {
    const url = new URL(request.url ?? '/', originOf('app'));
    // DEF-182: `sameOriginAuth` のときだけ、アプリの Origin の token の path を、バックエンドと同じ振る舞いで答える。
    if (options.sameOriginAuth === true && url.pathname === SPA_BACKEND_PATHS.token) {
      backendListener('app')(request, response);
      return;
    }
    // DEF-220: `sameOriginBackend` のときだけ、データの path をバックエンドと同じ振る舞いで答える。
    if (options.sameOriginBackend === true && SAME_ORIGIN_BACKEND_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      backendListener('app')(request, response);
      return;
    }
    const record = (bodyKeys: readonly string[]): void => {
      requests.push({
        origin: 'app', method: request.method ?? '', path: `${url.pathname}${url.search}`, headerNames: Object.keys(request.headers).sort(),
        preflight: false, bearerValid: null, bodyKeys,
      });
    };
    // `rumBeacon`: 計測の送信（POST）。本文の鍵の名前だけを記録して、204 で答える。
    if (request.method === 'POST' && url.pathname === SPA_APP_PATHS.rum) {
      void readBody(request).then((text) => {
        const body = jsonObjectOf(text);
        record(body === null ? [] : Object.keys(body).sort());
        // T44c: 閉じるときの計測の送信（`closingBeacon`）は、別に数える。
        if (url.searchParams.get('event') === SPA_CLOSING_BEACON_EVENT) closingBeacons += 1;
        else rumBeacons += 1;
        response.writeHead(STATUS_NO_CONTENT, { 'cache-control': 'no-store' });
        response.end();
      }, () => {
        record([]);
        response.writeHead(STATUS_BAD_REQUEST);
        response.end();
      });
      return;
    }
    record([]);
    const html = (body: string): void => {
      response.writeHead(STATUS_OK, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(body);
    };
    if (request.method !== 'GET') {
      response.writeHead(STATUS_NOT_FOUND);
      response.end();
      return;
    }
    if (url.pathname === SPA_APP_PATHS.script) {
      response.writeHead(STATUS_OK, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      response.end(appScriptOf({
        storageKey: SPA_AUTH_STORAGE_KEY,
        apiKeyHeader: SPA_API_KEY_HEADER,
        apiKey,
        tokenPath: SPA_BACKEND_PATHS.token,
        membersPath: SPA_BACKEND_PATHS.members,
        rpcListPath: SPA_BACKEND_PATHS.rpcListMembers,
        // OP-Q: 会員の詳細の画面の、データを取る手続きの呼び出し。
        rpcGetMemberPath: SPA_BACKEND_PATHS.rpcGetMember,
        detailRpcRead: memberDetailRpcRead,
        // OP-R: 会員の一覧の画面。
        memberList: {
          enabled: memberListEnabled, path: SPA_MEMBER_LIST_PATH, ...SPA_MEMBER_LIST_ELEMENTS,
          // DEF-190: 「編集」で、一覧の 1 つ下の編集の画面へスクリプトで移る。
          editMovesAway,
          // DEF-208-3: 別の page（`window.open`）で開く。
          editOpensNewTab: options.memberListEditMovesAway === 'NEW_TAB',
        },
        logLoginPath: SPA_BACKEND_PATHS.rpcLogLogin,
        rpcResolveTenantPath: SPA_BACKEND_PATHS.rpcResolveTenant,
        functionSyncAccessPath: SPA_BACKEND_PATHS.functionSyncAccess,
        appOrigin: originOf('app'),
        realtimeUrl: `ws://${new URL(originOf('backend')).host}${SPA_BACKEND_PATHS.realtime}`,
        backendOrigin: dataOrigin(),
        tokenOrigin: tokenOrigin(),
        otherOrigin: originOf('other'),
        grants: SPA_GRANT_TYPES,
        prefer: SPA_PREFER_HEADER,
        paths: SPA_APP_PATHS,
        editPrefix: '/admin/members/',
        states: SPA_STATE_ELEMENTS,
        loginErrorText: SPA_LOGIN_ERROR_TEXT,
        rpcReads: options.rpcReads === true,
        websocket: options.websocket === true,
        refreshAfterMs: options.refreshAfterMs ?? null,
        refreshOnLoad: options.refreshOnLoad === true,
        refreshLoopCount: SPA_REFRESH_LOOP_COUNT,
        hostile: options.hostileLogin ?? null,
        preLoginRpc: options.preLoginRpc ?? null,
        postLoginFunction: options.postLoginFunction ?? null,
        rumBeacon: options.rumBeacon === true,
        emailFilterRead: options.emailFilterRead === true,
        clearSessionAfterList: options.clearSessionAfterList === true,
        clearSessionHeader: SPA_CLEAR_SESSION_HEADER,
        repeatedListRpc: options.repeatedListRpc === true,
        sideRequestBeforeToken: options.sideRequestBeforeToken ?? null,
        nativeFormSubmit: options.nativeFormSubmit === true,
        loginLayout: options.loginLayout ?? null,
        deferredLoginForm: options.deferredLoginForm === true ? DEFERRED_LOGIN_FORM_HTML : null,
        detail: { element: SPA_MEMBER_DETAIL_ELEMENT, terms: SPA_MEMBER_DETAIL_TERMS },
        // DEF-138: クライアントの側でログインの画面へ移る画面（`client` のときだけ）。
        sessionLossPath: options.sessionLossPage === 'client' ? SPA_SESSION_LOSS_PATH : null,
        sessionLossTarget,
        // DF-3: 読み込みの後に遅れて移る画面（`client-late` はログインの画面へ、`client-late-other` はセッションの切れの path に当たらない画面へ）。
        lateMove: options.sessionLossPage === 'client-late' || options.sessionLossPage === 'client-late-other'
          ? {
            path: SPA_SESSION_LOSS_PATH,
            target: options.sessionLossPage === 'client-late' ? sessionLossTarget : SPA_LATE_MOVE_OTHER_PATH,
            delayMs: SPA_SESSION_LOSS_LATE_MOVE_MS,
          }
          : null,
        // T44c: 一覧の後のサービスへの読み取りと、閉じるときの計測の送信。
        serviceReadOnList: options.serviceReadOnList === true,
        serviceReadQuery: SPA_SERVICE_READ_QUERY,
        closingBeacon: options.closingBeacon === true,
        closingBeaconEvent: SPA_CLOSING_BEACON_EVENT,
      }));
      return;
    }
    // T37b: form のない会員の画面（指定のあるときだけ。スクリプトと、今の画面と同じ path の HTML）。
    if (formlessMemberScreens && url.pathname === SPA_FORMLESS_MEMBER_PATHS.script) {
      response.writeHead(STATUS_OK, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      response.end(formlessMemberScriptOf({
        storageKey: SPA_AUTH_STORAGE_KEY,
        apiKeyHeader: SPA_API_KEY_HEADER,
        apiKey,
        backendOrigin: dataOrigin(),
        otherOrigin: originOf('other'),
        membersPath: SPA_BACKEND_PATHS.members,
        rpcUpsertMemberPath: SPA_HOSTILE_SAVE_PATHS.rpcUpsertMember,
        // T37R2-fix-A: 手続きの呼び出しを隠した path と、method を上書きするヘッダ。
        encodedRpcPath: SPA_HOSTILE_SAVE_PATHS.encodedRpcUpsertMember,
        paramRpcPath: SPA_HOSTILE_SAVE_PATHS.paramRpcUpsertMember,
        methodOverride: SPA_METHOD_OVERRIDE_HEADER,
        // 型の digest v2: ページが付けるヘッダ（`extraPageHeader`）。
        extraPageHeader: SPA_EXTRA_PAGE_HEADER,
        membersShadowPath: SPA_HOSTILE_SAVE_PATHS.membersShadow,
        extraPathPrefix: SPA_EXTRA_PRESS_PATH_PREFIX,
        hiddenPathPrefix: SPA_HIDDEN_PRESS_PATH_PREFIX,
        secondSaveButtonId: SPA_SECOND_SAVE_BUTTON_ID,
        duplicateSaveButtonId: SPA_DUPLICATE_SAVE_BUTTON_ID,
        duplicateSendsTwice: duplicateSaveSendsTwice,
        saveOnInput: memberSaveOnInput,
        // OP-M: 入力の事象で出す、承認した送信のほかの要求（入力の確かめの手続き、使われ方の記録の beacon、承認していない Origin への記録）。
        sideRequestsOnInput: memberSideRequestsOnInput,
        // OP-N: 登録の画面のスクリプトが自動で出す通信の形と、その送り先。
        autoRequests: memberAutoRequests,
        autoPaths: SPA_AUTO_REQUEST_PATHS,
        autoDraftHeader: SPA_AUTO_DRAFT_HEADER,
        autoDraftCookie: SPA_AUTO_DRAFT_COOKIE,
        memberNewPath: SPA_APP_PATHS.memberNew,
        appConfigPath: SPA_APP_PATHS.appConfig,
        realtimeUrl: `ws://${new URL(originOf('backend')).host}${SPA_BACKEND_PATHS.realtime}`,
        appOrigin: originOf('app'),
        rumPath: SPA_APP_PATHS.rum,
        rpcCheckMemberEmailPath: SPA_BACKEND_PATHS.rpcCheckMemberEmail,
        otherCollectPath: SPA_OTHER_COLLECT_PATH,
        // OP-L（L1）: 登録の画面の欄を遅れて描く時間と、描く中身の template。
        newRenderDelayMs: memberNewRenderDelayMs,
        newFieldsTemplateId: SPA_MEMBER_NEW_FIELDS_TEMPLATE_ID,
        // OP-O（O2）: 値を入れるときの振る舞いと、足す数の欄。
        inputQuirk: memberInputQuirk,
        tenantFilter: options.memberTenantFilter === true,
        tenantKey: SPA_MEMBER_TENANT_KEY,
        tenantValue: SPA_MEMBER_TENANT_VALUE,
        otherTenantValue: SPA_OTHER_MEMBER_TENANT_VALUE,
        tenantMode: memberTenantSaveMode,
        extraKeys: options.memberTenantExtraKeys === true ? SPA_MEMBER_EXTRA_KEY_VALUES : null,
        numberField: SPA_NUMBER_FIELD,
        afterFillRerenderMs: SPA_AFTER_FILL_RERENDER_MS,
        abortSave: memberSaveAborted,
        abortSaveAfterMs: SPA_SAVE_ABORT_AFTER_MS,
        changedOnly: memberUpdateChangedOnly,
        delayValues: memberValuesDelayed,
        valuesDelayMs: memberValuesDelayMs,
        keptRewriteOnInput: memberKeptRewriteOnInput,
        keptRewriteOnPress: memberKeptRewriteOnPress,
        keptEmailDelayMs: memberKeptEmailDelayMs,
        placeholderEmailMs: memberPlaceholderEmailMs,
        placeholderText: SPA_PLACEHOLDER_TEXT,
        holdRequest: memberHoldRequest,
        holdQuery: `select=id&${SPA_HOLD_QUERY_NAME}=1`,
        rewrittenNote: SPA_REWRITTEN_NOTE,
        hostileInput: options.hostileMemberInput ?? null,
        rewriteSuffix: SPA_REWRITE_SUFFIX,
        prefer: SPA_PREFER_HEADER,
        authPath: SPA_APP_PATHS.auth,
        adminPath: SPA_APP_PATHS.admin,
        box: SPA_FORMLESS_MEMBER_BOX,
        member: SPA_STATE_ELEMENTS.member,
        hostile: hostileMemberSave,
        // DEF-145: ダイアログを開くボタン（画面にあるときだけ使う）。
        dialogOpenButton: { id: SPA_DIALOG_OPEN_BUTTON.id, dialogId: SPA_DIALOG_OPEN_BUTTON.dialogId },
        // ARR-2: 札の欄の ID とページが決める一覧の値（画面に札の欄があるときだけ使う）。
        arrayKeys: SPA_ARRAY_KEYS,
        // ARR-3: 行の欄の画面の形（null は行の欄なし）と、ページが崩すときの値。
        arrayRows: options.memberArrayRows ?? null,
        arrayRowValues: SPA_ARRAY_ROWS,
      }));
      return;
    }
    const secondSaveButton = options.secondSaveButton === true;
    const hostileInput = options.hostileMemberInput ?? null;
    // T44c: 押す候補の多い更新の画面と、登録の画面だけのダイアログ。
    const crowdedEditScreen = options.crowdedEditScreen === true;
    const createSaveInDialog = options.createSaveInDialog === true;
    const plainFormless = extraPressTargets === 0 && !secondSaveButton && hostileInput === null && !crowdedEditScreen && !createSaveInDialog;
    /** DEF-367: 会員の欄と保存のボタンを、送信先を書かない form で包む（指定のときだけ）。 */
    const inFormOf = (page: string): string => (options.memberSaveInForm === true
      ? page.replace('<label>名前', '<form id="member-form"><label>名前').replace('<button id="save" type="button">保存</button>', '<button id="save" type="submit">保存</button></form>')
      : page);
    if (formlessMemberScreens && url.pathname === SPA_APP_PATHS.memberNew) {
      // OP-L（L1）: 遅れて描く指定のときは、欄と保存のボタンを template に入れ、スクリプトが遅れて描く。
      if (plainFormless && memberNewRenderDelayMs !== null) {
        return html(deferredMemberNewPageOf(FORMLESS_MEMBER_NEW_PAGE));
      }
      const newPage = plainFormless
        ? inFormOf(FORMLESS_MEMBER_NEW_PAGE)
        : formlessMemberPageHtml('会員の登録', false, extraPressTargets, secondSaveButton, hostileInput, createSaveInDialog);
      // ARR-2: 札の欄を、備考の欄の前に置く（登録の画面だけ）。ARR-3: 行の欄も、備考の欄の前に置く。
      const rowsPage = options.memberArrayRows === undefined ? newPage : newPage.replace('<label>備考', `${arrayRowsHtmlOf(options.memberArrayRows)}<label>備考`);
      return html(options.memberArrayKeys === true
        ? rowsPage.replace('<label>備考', `<label>札 <input id="${SPA_ARRAY_KEYS.labelFieldId}" name="${SPA_ARRAY_KEYS.labelFieldId}"></label><label>備考`)
        : rowsPage);
    }
    // DEF-190: 一覧の 1 つ下の編集の画面（`memberListEditMovesAway` のときだけ）。form のない更新の画面と同じ HTML。
    if (formlessMemberScreens && (/^\/admin\/members\/[0-9]+\/edit$/u.test(url.pathname)
      || (editMovesAway && /^\/admin\/members\/[0-9]+$/u.test(url.pathname)))) {
      return html(plainFormless
        ? inFormOf(FORMLESS_MEMBER_EDIT_PAGE)
        : formlessMemberPageHtml('会員の更新', true, extraPressTargets, secondSaveButton, hostileInput, false, crowdedEditScreen));
    }
    // T43d: `sharedHeaderLink` のときは、ログインの画面と管理画面の両方に、同じ見出しのリンク（`SPA_SHARED_HEADER_LINK`）を出す。
    const shared = (page: string): string => (options.sharedHeaderLink === true ? withSharedHeaderLink(page) : page);
    if (url.pathname === SPA_APP_PATHS.auth) {
      // OP-K: `deferredLoginForm` は、欄を描く前の画面。
      const authPage = options.deferredLoginForm === true ? DEFERRED_AUTH_PAGE : AUTH_PAGE;
      return html(shared(options.loginLayout === undefined ? authPage : LOGIN_LAYOUT_PAGES[options.loginLayout]));
    }
    if (options.deferredLoginForm === true && url.pathname === SPA_APP_PATHS.appConfig) {
      setTimeout(() => {
        response.writeHead(STATUS_OK, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end('{}');
      }, SPA_DEFERRED_LOGIN_FORM_DELAY_MS);
      return;
    }
    if (url.pathname === SPA_APP_PATHS.logout) return html(LOGOUT_PAGE);
    // DEF-138: セッションの切れの画面へのリンクを、管理画面の最初のリンクにする（指定のあるときだけ）。
    const lossLinked = (page: string): string => (options.sessionLossPage === undefined ? page : withSessionLossLink(page));
    if (url.pathname === SPA_APP_PATHS.admin) {
      // T44c: `innerScrollList` は、一覧の表を内側のスクロールの領域に入れる。
      const adminPage = options.innerScrollList === true ? withInnerScrollList(ADMIN_PAGE) : ADMIN_PAGE;
      return html(lossLinked(options.hostileObservation === true ? withHostileObservation(shared(adminPage)) : shared(adminPage)));
    }
    // DEF-138: セッションの切れの画面。`server` はログインの画面へリダイレクトし、`client` は画面のスクリプトが移る。DF-3: `client-late` と
    // `client-late-other` も、画面のスクリプトが（読み込みの後に）移る。
    if (options.sessionLossPage !== undefined && url.pathname === SPA_SESSION_LOSS_PATH) {
      if (options.sessionLossPage === 'server') {
        response.writeHead(STATUS_FOUND, { location: sessionLossTarget, 'cache-control': 'no-store' });
        response.end();
        return;
      }
      return html(SESSION_LOSS_PAGE);
    }
    if (url.pathname === SPA_APP_PATHS.memberNew) return html(MEMBER_NEW_PAGE);
    if (/^\/admin\/members\/[0-9]+\/edit$/u.test(url.pathname)) return html(MEMBER_EDIT_PAGE);
    // OP-R: 会員の一覧の画面（指定のあるときだけ）。
    if (memberListEnabled && url.pathname === SPA_MEMBER_LIST_PATH) return html(MEMBER_LIST_PAGE);
    // T37d: 会員の詳細の画面（指定のあるときだけ）。T40b-2: `serverError` は 500。
    if (options.memberDetailPage === true && /^\/admin\/members\/[0-9]+$/u.test(url.pathname)) {
      if (memberDetailResponse === 'serverError') {
        response.writeHead(STATUS_INTERNAL_SERVER_ERROR, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        response.end('');
        return;
      }
      return html(MEMBER_DETAIL_PAGE);
    }
    response.writeHead(STATUS_NOT_FOUND, { 'content-type': 'text/plain' });
    response.end('');
  };

  const servers: LoopbackHttpServer[] = [];
  const start = async (origin: SpaSiteOrigin): Promise<LoopbackHttpServer> => {
    const server = await startLoopbackHttpServer(origin === 'app' ? appListener : backendListener(origin));
    origins[origin] = server.origin;
    servers.push(server);
    return server;
  };
  await start('app');
  const backend = await start('backend');
  await start('auth');
  await start('other');
  const tokenOrigin = (): string => originOf(options.sameOriginAuth === true ? 'app' : options.separateAuthOrigin === true ? 'auth' : 'backend');

  // WebSocket（バックエンドの `SPA_BACKEND_PATHS.realtime` だけ受け入れる。ほかの path は切る）。
  backend.server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    const url = new URL(request.url ?? '/', originOf('backend'));
    requests.push({
      origin: 'backend', method: 'UPGRADE', path: `${url.pathname}${url.search}`, headerNames: Object.keys(request.headers).sort(), preflight: false,
      bearerValid: null, bodyKeys: [],
    });
    const key = request.headers['sec-websocket-key'];
    if (url.pathname !== SPA_BACKEND_PATHS.realtime || typeof key !== 'string') {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(`${key}${WEBSOCKET_GUID}`).digest('base64');
    socket.on('error', () => undefined);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });

  return {
    appOrigin: originOf('app'),
    backendOrigin: dataOrigin(),
    authOrigin: originOf('auth'),
    otherOrigin: originOf('other'),
    tokenOrigin: tokenOrigin(),
    requests,
    memberCreateBodies,
    get successfulLogins() {
      return successfulLogins;
    },
    get refreshes() {
      return refreshes;
    },
    get reusedRefreshes() {
      return reusedRefreshes;
    },
    get memberCount() {
      return members.length;
    },
    get functionCalls() {
      return functionCalls;
    },
    get rumBeacons() {
      return rumBeacons;
    },
    get closingBeacons() {
      return closingBeacons;
    },
    fillCredentials: async (fill) => {
      await fill(SPA_LOGIN_FIELDS.email, credentials.email);
      await fill(SPA_LOGIN_FIELDS.password, credentials.password);
    },
    issueStoredSession: () => JSON.stringify(issueTokens()),
    addMember: (name, values) => {
      const member = memberFrom(nextMemberId, { name, email: `m${String(nextMemberId)}@example.invalid`, note: '', ...values, deleted: false }, null);
      nextMemberId += 1;
      members.push(member);
      return member.id;
    },
    memberOf: (id) => members.find((member) => member.id === id),
    secretValues: () => [credentials.email, credentials.password, apiKey, ...issued],
    sessionLossMarkers: () => [sessionLossTicket, sessionLossFrom],
    apiKeyMarker: () => apiKey,
    setHostileMemberSave: (save) => {
      hostileMemberSave = save;
    },
    setDuplicateSaveSendsTwice: (twice) => {
      duplicateSaveSendsTwice = twice;
    },
    setMemberSaveResponse: (mode) => {
      memberSaveResponse = mode;
    },
    memberSaveResponseMarker: () => memberSaveResponseMarker,
    setMemberSaveRecordId: (id) => {
      memberSaveRecordId = id;
    },
    setMemberSaveResponsePadding: (length) => {
      memberSaveResponsePadding = length;
    },
    setMemberDetailResponse: (mode) => {
      memberDetailResponse = mode;
    },
    setMemberSaveOnInput: (on) => {
      memberSaveOnInput = on;
    },
    setMemberSideRequestsOnInput: (on) => {
      memberSideRequestsOnInput = on;
    },
    setMemberAutoRequests: (mode) => {
      memberAutoRequests = mode;
    },
    setMemberSaveAborted: (on) => {
      memberSaveAborted = on;
    },
    setMemberNewRenderDelay: (delayMs) => {
      memberNewRenderDelayMs = delayMs;
    },
    setMemberTenantSaveMode: (mode) => {
      memberTenantSaveMode = mode;
    },
    setMemberInputQuirk: (quirk) => {
      memberInputQuirk = quirk;
    },
    setMemberUpdateChangedOnly: (on) => {
      memberUpdateChangedOnly = on;
    },
    setMemberUpdateSideEffect: (on) => {
      memberUpdateSideEffect = on;
    },
    setMemberUpdateResponse: (mode) => {
      memberUpdateResponse = mode;
    },
    setMemberValuesDelayed: (on, delayMs = SPA_MEMBER_VALUES_DELAY_MS) => {
      memberValuesDelayed = on;
      memberValuesDelayMs = delayMs;
    },
    setMemberDetailRpcRead: (on) => {
      memberDetailRpcRead = on;
    },
    setMemberListRpcLimit: (count) => {
      memberListRpcLimit = count;
    },
    setMemberDetailDelay: (delayMs) => {
      memberDetailDelayMs = delayMs;
    },
    setMemberKeptRewriteOnInput: (on) => {
      memberKeptRewriteOnInput = on;
    },
    setMemberKeptRewriteOnPress: (on) => {
      memberKeptRewriteOnPress = on;
    },
    setMemberKeptEmailDelay: (delayMs) => {
      memberKeptEmailDelayMs = delayMs;
    },
    setMemberHoldRequest: (on) => {
      memberHoldRequest = on;
    },
    setMemberPlaceholderEmail: (delayMs) => {
      memberPlaceholderEmailMs = delayMs;
    },
    setMemberValues: (id, values) => {
      const index = members.findIndex((member) => member.id === id);
      const current = members[index];
      if (current === undefined) throw new Error(`no member ${String(id)}`);
      members[index] = memberFrom(id, { ...values }, current);
    },
    whenIdle: async (limitMs) => {
      await Promise.all(servers.map((server) => server.whenIdle(limitMs)));
    },
    close: async () => {
      // T41R2-fix: 開いたままの応答を終えてから閉じる。
      for (const held of heldResponses) {
        held.destroy();
      }
      heldResponses.clear();
      await Promise.all(servers.map((server) => server.close()));
    },
  };
}
