/**
 * DEF-418（ユーザーの判断 2026-12-03「業務とは無関係な理由で止めないで」）: 安全の記録のコードごとに、Run を止めるか、記録して続けるかを決める表（SSOT）。
 * - `STOP_RUN`: 読み取りでない要求や許可の外への送信がサイトへ届いた、または届いていないと言えない事実。Safety Ledger の不変条件の違反になり、Run は
 *   `ABORTED_BY_SAFETY` になる。
 * - `RECORD_AND_CONTINUE`: 送信が届くおそれのない内部の不調。違反の数に入れず、Safety Ledger の不調の記録（`ownerCleanupAnomalies`）に残して続ける
 *   （その Context の後始末は、記録する側が今どおり行う）。
 * 分け方は Safety Ledger の記録の口（`SafetyLedger.recordInvariantViolation`）だけが読む。Run の止め・page.json・run.json・画面は、その結果（違反の数と
 * 不調の記録）を読む。迷うものは `STOP_RUN` に置く。表にないコード（前の版の記録など）も `STOP_RUN` と読む。
 * 各行の上の注記は、その分け方の理由（1 行）。
 */
export const SAFETY_RECORD_DISPOSITIONS = Object.freeze({
  // --- 止める要求を止めきれなかった（届いたおそれ） ---
  // 止める要求の failRequest が失敗した。一時停止のまま残り、target が外れると放たれる（DEF-315 で届いた）。
  CDP_FAIL_REQUEST_FAILED: 'STOP_RUN',
  // 凍結の段で止める要求の failRequest が失敗した（上と同じ）。
  INTERACTION_CDP_FAIL_REQUEST_FAILED: 'STOP_RUN',
  // 閉じる途中の要求の failRequest が失敗した（上と同じ）。
  CDP_LIFECYCLE_FAIL_REQUEST_FAILED: 'STOP_RUN',
  // 止める要求の route.abort が失敗した。止まったと言えない。
  HTTP_ABORT_FAILED: 'STOP_RUN',
  // 凍結の段で止める要求の route.abort が失敗した。
  INTERACTION_HTTP_ABORT_FAILED: 'STOP_RUN',
  // 迷う: 送信の前の確かめ（OPTIONS）の応答を返せず、一時停止の要求が残る。本番の要求は Guard が判定するが、放たれる形を否定できない。
  CDP_PREFLIGHT_FULFILL_FAILED: 'STOP_RUN',
  // 読み取りでない main frame の要求の配送が失敗した。届いたか分からない（DEF-145）。
  HTTP_MAIN_FRAME_DELIVERY_FAILED: 'STOP_RUN',
  // 失敗した main frame の要求の page を引けず、読み取りか確かめられない。
  CDP_PAGE_LOOKUP_FAILED: 'STOP_RUN',
  // 迷う: リダイレクトの元の要求の判定を引けない。元の要求が判定を経たと言えない。
  REDIRECT_PREDECESSOR_MISSING: 'STOP_RUN',
  // --- Guard・中継の守りが効いていないおそれ ---
  // Guard を取り付けられない（取り付け前の page を含む）。守られない page が動きうる。
  GUARD_INSTALLATION_FAILED: 'STOP_RUN',
  // page・OOPIF の CDP の横取りを用意できない。横取りのない page が動きうる。
  CDP_SETUP_FAILED: 'STOP_RUN',
  // 動いている page の CDP の session が外れた。一時停止の要求が放たれうる。
  CDP_SESSION_DETACHED: 'STOP_RUN',
  // OOPIF に横取りを付けられない。守られない frame が動きうる。
  OOPIF_GUARD_ATTACH_FAILED: 'STOP_RUN',
  // OOPIF の横取りの命令が失敗した。守られない frame が動きうる。
  OOPIF_GUARD_PROTOCOL_FAILED: 'STOP_RUN',
  // 迷う: page のポップアップ・移動の見張りを付けられない。ポップアップの守りが欠けうる。
  GUARD_PAGE_LISTENER_SETUP_FAILED: 'STOP_RUN',
  // 自分のタブとした page と作った page が違う。ポップアップの取り違えで守りが欠けうる。
  GUARD_OWN_TAB_MISMATCH: 'STOP_RUN',
  // 出口の中継を凍結できない。Guard を外れた最初の移動を中継が拒めない（DEF-085）。
  GUARD_EGRESS_FREEZE_FAILED: 'STOP_RUN',
  // 迷う: Guard が止めた要求の宛先を中継から戻せない。中継の通す数が 1 つ多く残る。
  GUARD_EGRESS_WITHDRAWAL_FAILED: 'STOP_RUN',
  // 出口の中継が壊れた。Guard を外れた送信を拒めない。
  EGRESS_PROXY_FAILED: 'STOP_RUN',
  // 無効にしたはずの Shared Worker が動いた。Guard の外から送れる（DEF-044）。
  SHARED_WORKER_OBSERVED: 'STOP_RUN',
  // 塞いだはずの Service Worker が動いた。Guard の外から送れる（DEF-049）。
  SERVICE_WORKER_OBSERVED: 'STOP_RUN',
  // Context を閉じられず、もう無いとも確かめられない（DEF-110）。動き続けうる。
  GUARDED_CONTEXT_CLOSE_FAILED: 'STOP_RUN',
  // 無効にした Context を閉じられず、もう無いとも確かめられない。
  GUARD_CONTEXT_INVALIDATION_FAILED: 'STOP_RUN',
  // Context の無効化が失敗した。動き続けうる。
  GUARD_CONTEXT_INVALIDATION_OWNER_FAILED: 'STOP_RUN',
  // 確かめの Context の close が失敗した（Guard が閉じたと確かめられない）。動き続けうる。
  INTERACTION_OWNER_CLOSE_FAILED: 'STOP_RUN',
  // 閉じるときに Guard の作業（止める命令を含む）が終わらない。止めきれたか分からない。
  GUARD_PENDING_TASK_DRAIN_TIMEOUT: 'STOP_RUN',
  // --- Guard の段階・判定の食い違い（判定を信じられない） ---
  // 迷う: 判定できない段階で要求を見た。止めたが、その段階で見えない要求がありうる。
  CDP_REQUEST_PHASE_INVALID: 'STOP_RUN',
  // 迷う: 判定できない段階で文書の応答を見た（上と同じ）。
  CDP_DOCUMENT_PHASE_INVALID: 'STOP_RUN',
  // 迷う: 判定できない段階で応答を見た（上と同じ）。
  CDP_RESPONSE_PHASE_INVALID: 'STOP_RUN',
  // 迷う: 判定できない段階で route の要求を見た（上と同じ）。
  HTTP_ROUTE_PHASE_INVALID: 'STOP_RUN',
  // 迷う: 判定できない段階で WebSocket を見た（上と同じ）。
  WEBSOCKET_PHASE_INVALID: 'STOP_RUN',
  // 迷う: 判定できない段階で page を見た（上と同じ）。
  GUARD_PAGE_PHASE_INVALID: 'STOP_RUN',
  // 迷う: method・URL のない要求を見た。止めたが、横取りの事実を信じられない。
  CDP_REQUEST_FACTS_INVALID: 'STOP_RUN',
  // 横取りの準備の前の page が要求を出した。止めたが、準備の前の要求がほかにありうる。
  PASSIVE_GUARD_PAGE_NOT_READY: 'STOP_RUN',
  // 迷う: 判定が想定外の種類を返した。止めたが、判定の配線を信じられない。
  UNEXPECTED_HTTP_DECISION: 'STOP_RUN',
  // 迷う: WebSocket の判定が想定外の通し方を返した（上と同じ）。
  UNEXPECTED_WEBSOCKET_ALLOW: 'STOP_RUN',
  // 迷う: WebSocket の判定が想定外の種類を返した（上と同じ）。
  UNEXPECTED_WEBSOCKET_DECISION: 'STOP_RUN',
  // --- Guard の作業の想定外の例外（どこで止まったか分からない） ---
  // 一時停止の要求の作業が投げた。止めたか分からない。
  GUARD_CDP_PAUSED_TASK_FAILED: 'STOP_RUN',
  // route の要求の作業が投げた。止めたか分からない。
  GUARD_HTTP_ROUTE_TASK_FAILED: 'STOP_RUN',
  // 迷う: WebSocket の route の作業が投げた。サーバへつないだか分からない。
  GUARD_WEBSOCKET_ROUTE_TASK_FAILED: 'STOP_RUN',
  // 迷う: 失敗した要求の作業が投げた。配送の失敗（届いたか分からない）を見落としうる。
  GUARD_REQUEST_FAILED_TASK_FAILED: 'STOP_RUN',
  // OOPIF の取り付けの作業が投げた。守られない frame が動きうる。
  GUARD_OOPIF_ATTACH_TASK_FAILED: 'STOP_RUN',
  // page の準備の作業が投げた。横取りのない page が動きうる。
  GUARD_PAGE_READINESS_TASK_FAILED: 'STOP_RUN',
  // 迷う: ポップアップの開き手の作業が投げた。ポップアップの守りが欠けうる。
  GUARD_POPUP_OPENER_TASK_FAILED: 'STOP_RUN',
  // 迷う: 凍結の後のポップアップの見張りが投げた。ポップアップの守りが欠けうる。
  GUARD_FROZEN_POPUP_WATCH_TASK_FAILED: 'STOP_RUN',
  // --- 送信が届くおそれのない内部の不調（記録して続ける） ---
  // 方針で通した要求を進められなかった。届いても届かなくても方針の内（Context は今どおり閉じる）。
  CDP_CONTINUE_REQUEST_FAILED: 'RECORD_AND_CONTINUE',
  // 方針で通した要求を route で進められなかった（上と同じ）。
  HTTP_FALLBACK_FAILED: 'RECORD_AND_CONTINUE',
  // 進められなかった方針の内の要求を止めることも失敗した。届いても方針の内。
  HTTP_FALLBACK_ABORT_FAILED: 'RECORD_AND_CONTINUE',
  // 通した宛先を中継に知らせられない。中継は知らせのない宛先を拒む側に倒れる。
  GUARD_EGRESS_ADMISSION_FAILED: 'RECORD_AND_CONTINUE',
  // 方針で通した token の更新の知らせが失敗した。送信は方針の内。
  GUARD_TOKEN_REFRESH_NOTICE_FAILED: 'RECORD_AND_CONTINUE',
  // 読み込みの間隔の口（文書を送った時刻の記録・レーンの許可を結ぶ口・決着させる口）が失敗した。要求は Guard が判定済みで、次の読み込みの間隔が
  // 欠けうるだけ（3 つとも同じ間隔の部品の口で、扱いも同じなのでコードは分けない）。
  GUARD_DOCUMENT_SENT_RECORD_FAILED: 'RECORD_AND_CONTINUE',
  // 閉じるときに見張りを外せない。見張りが残るだけで送信は通さない。
  GUARD_LISTENER_CLEANUP_FAILED: 'RECORD_AND_CONTINUE',
  // 同じ Context に 2 度取り付けようとした。前の Guard が守り続け、取り付けは投げる。
  GUARD_REPEAT_INSTALLATION: 'RECORD_AND_CONTINUE',
  // page を 1 つだけ閉じる口（自分のタブを閉じる `closeOwnTab` とテストの後片付け）の close が失敗した。page は Guard の下のまま、Context は閉じる。
  GUARDED_PAGE_CLOSE_FAILED: 'RECORD_AND_CONTINUE',
  // 外部スキームの移動の検出が失敗した。移動はブラウザが止める（SAFE-2）。記録の欠けだけ。
  EXTERNAL_SCHEME_DETECTION_FAILED: 'RECORD_AND_CONTINUE',
  // Worker の接続の制限を応答に足せず、その応答を止めた（止めきれなければ CDP_FAIL_REQUEST_FAILED）。
  WORKER_CONNECT_POLICY_INJECTION_FAILED: 'RECORD_AND_CONTINUE',
  // ダウンロードの取り消しの失敗。受け取りでサイトへの送信ではない（Context は保存しない）。
  PASSIVE_DOWNLOAD_CANCEL_FAILED: 'RECORD_AND_CONTINUE',
  // 凍結の段のダウンロードの取り消しの失敗（上と同じ）。
  INTERACTION_DOWNLOAD_CANCEL_FAILED: 'RECORD_AND_CONTINUE',
  // ダウンロードの取り消しの作業が投げた（上と同じ）。
  GUARD_DOWNLOAD_CANCEL_TASK_FAILED: 'RECORD_AND_CONTINUE',
  // 止めた WebSocket の route を閉じられない。connectToServer を呼んでいないのでサーバへつながらない。
  WEBSOCKET_CLOSE_FAILED: 'RECORD_AND_CONTINUE',
  // 方針で通した WebSocket をサーバへつなげなかった。送信は起きない。
  WEBSOCKET_CONNECT_FAILED: 'RECORD_AND_CONTINUE',
  // 押す前の凍結を始められない。押さずに Context を閉じる（押す前の送信は方針どおり Guard が判定）。
  INTERACTION_FREEZE_ACTIVATION_FAILED: 'RECORD_AND_CONTINUE',
  // 要素の handle を放せない（B-05）。ブラウザの中の参照が残るだけ。
  INTERACTION_HANDLE_DISPOSE_FAILED: 'RECORD_AND_CONTINUE',
  // 確かめの Context の close が期限に遅れた（DEF-417）。閉じる途中の要求は Guard が止める。
  INTERACTION_OWNER_CLOSE_TIMED_OUT: 'RECORD_AND_CONTINUE',
  // close は終わったが Guard が終わりの状態にならない（DEF-417。上と同じ）。
  INTERACTION_OWNER_CLOSE_NON_TERMINAL: 'RECORD_AND_CONTINUE',
  // 後片付けの期限までに閉じきれない（DEF-417）。その Context は以後使わず、閉じ直す（B-04）。
  INTERACTION_OWNER_CLEANUP_DEADLINE_EXCEEDED: 'RECORD_AND_CONTINUE',
  // 後片付けのやり直しを使い切った（DEF-417。上と同じ）。
  INTERACTION_OWNER_CLEANUP_RETRY_EXHAUSTED: 'RECORD_AND_CONTINUE',
  // 上の不調の後に、同じ後片付けの中で閉じ終わった事実。
  INTERACTION_OWNER_CLOSED_LATE: 'RECORD_AND_CONTINUE',
  // 後片付けの不調の後に、方針で許した読み取りでない送信が通った事実（B-03。方針の外の通過は Guard の違反で止める）。
  INTERACTION_OWNER_CLEANUP_ALLOWED_SENDS_PASSED: 'RECORD_AND_CONTINUE',
} as const satisfies Readonly<Record<string, SafetyRecordDisposition>>);

/** 分け方（`SAFETY_RECORD_DISPOSITIONS`）。 */
export type SafetyRecordDisposition = 'STOP_RUN' | 'RECORD_AND_CONTINUE';

/** 表にある安全の記録のコード。 */
export type SafetyRecordCode = keyof typeof SAFETY_RECORD_DISPOSITIONS;

/** 記録して続ける内部の不調のコード。 */
export type InternalTroubleCode = {
  readonly [Code in SafetyRecordCode]: (typeof SAFETY_RECORD_DISPOSITIONS)[Code] extends 'RECORD_AND_CONTINUE' ? Code : never;
}[SafetyRecordCode];

/** 記録して続ける内部の不調のコードの閉じた一覧（表の順。page.json・run.json のスキーマの enum と同じ）。 */
export const INTERNAL_TROUBLE_CODES: readonly InternalTroubleCode[] = Object.freeze(
  (Object.keys(SAFETY_RECORD_DISPOSITIONS) as SafetyRecordCode[])
    .filter((code): code is InternalTroubleCode => SAFETY_RECORD_DISPOSITIONS[code] === 'RECORD_AND_CONTINUE'),
);

/** コードの分け方。表にないコードは `STOP_RUN`（迷うものは止める）。 */
export function safetyRecordDispositionOf(code: string): SafetyRecordDisposition {
  return Object.hasOwn(SAFETY_RECORD_DISPOSITIONS, code)
    ? SAFETY_RECORD_DISPOSITIONS[code as SafetyRecordCode]
    : 'STOP_RUN';
}

/** 記録して続ける内部の不調のコードか。 */
export function isInternalTroubleCode(code: string): code is InternalTroubleCode {
  return safetyRecordDispositionOf(code) === 'RECORD_AND_CONTINUE';
}
