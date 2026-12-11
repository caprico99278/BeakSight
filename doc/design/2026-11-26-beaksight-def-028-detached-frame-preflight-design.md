# BeakSight DEF-028 埋め込みの枠（OOPIF）が消えたときの事前確認の満たしの失敗

- 日付: 2026-11-26
- 上位文書: `2026-10-08-beaksight-def-042-guard-fetch-all-design.md`、不具合台帳 DEF-026・DEF-028・DEF-293
- 根拠: 調査担当の実機の実験（指示書 `DEF-028-investigation-brief.md`、127.0.0.1 の自前のサーバ、既定（`--site-per-process`）と CLI の Chromium）
- ユーザーの判断（2026-11-26）: 「公開ページで安全を理由に停止する理由は全く発生しない」。既存の方針: サイト自身の自動の通信は削除のほか止めない（PASS_EXCEPT_DELETE が既定、削除の止めは BeakSight が自分で起こした通信だけ）。埋め込みの別のサイトの中は監査の対象外。

## 1. 原因（実験の事実）
- PASS_EXCEPT_DELETE では、OOPIF の CORS の事前確認（OPTIONS）を Guard が中継でサーバへ送り（`forwardAuditSendPreflight`）、その応答で満たす。応答を待つ間に親が iframe を消すと `Fetch.fulfillRequest` が失敗し、`CDP_PREFLIGHT_FULFILL_FAILED` で Context が閉じる（本物の Guard で両方の Chromium とも 12/12）。READ_ONLY でも消す時機によって 19/24 回起きる。実 Run の 2 つの文言と一致。
- 枠が消えた確かな証拠: 一時停止の後に iframe を消した 120 回のすべてで、命令の失敗の応答より前に `Target.detachedFromTarget`・`Target.targetDestroyed`・`Page.frameDetached`（reason `remove`）が来た。
- ただし target が外れると Chromium は止めていた要求を解き放つ: OPTIONS は届く（10/10）、keepalive の事前確認は本番の要求も届く、止めた keepalive の DELETE は fail の失敗で届く（10/10）。keepalive でない GET・POST は届かない。

## 2. 判断（案 A と共通化）
- 事前確認の満たしの失敗（`passive-request-guard.ts` の 7081 行付近と 7358 行付近）は、次の両方のときだけ違反にせず記録する:
  - その OOPIF の channel が閉じている（Guard が `detachedFromTarget` を受けた。文言の一致だけでは決めない。閉じていなければ違反のまま。fail-closed）。
  - 本番の要求（`Access-Control-Request-Method` と URL）を今の判定が通す（転送の経路、または読み取りの method）。
- 記録: 本番の要求を「届いたかもしれない、通した要求」として Ledger に残す（記録されない要求を作らない）。解き放たれた OPTIONS（読み取り）は記録の欠けとして既知の限界に書く（DEF-293 と同じ系統）。
- **止める命令（fail）の失敗は違反のまま**（BeakSight の押下・凍結・READ_ONLY で止めるはずの要求が届く本物の道）。Worker の `continueResponse` の失敗も違反のまま。
- 「外れた失敗」の判定を 1 つの関数にする（今の `continueAllowedRequest` の `recordDetachedTargetContinue` と合わせ、命令の種類で決める: continue と通す事前確認は記録だけ、fail と continueResponse は違反のまま）。ユーザーの方針「共通化は優先してよい」。
- 新しい秒の値は足さない。

## 3. 効果と残り
- PASS_EXCEPT_DELETE の試しの止まり 24/24 → 0 の見込み。BeakSight 自身の読み取りでない要求・削除を通す道は増えない。
- READ_ONLY で、読み取りでない本番の要求の事前確認が外れた場合は違反のまま（人が READ_ONLY を選んだときだけ）。
- 別件（記録だけ）: keepalive で事前確認の要る読み取りでない要求は、枠が消えた後に Guard を通らずに届くことがある。PASS_EXCEPT_DELETE では方針どおり（記録の欠け）。READ_ONLY と凍結での扱いは DEF-315 として登録する。

## 4. 受け入れ
- 単体（偽の CDP）: channel が閉じた後の満たしの失敗で、通す本番の要求なら違反 0・記録 1、通さない本番の要求なら違反、channel が閉じていなければ違反、fail の失敗は違反のまま。
- 結合（両方の Chromium、`--site-per-process`）: 調査の実験の形（子が許可 Origin へ PUT、親が iframe を消す）で、PASS_EXCEPT_DELETE は 10 回以上で止まり 0、サーバに届いた要求は Ledger の記録と合う。READ_ONLY は今と同じ扱い。
- 独立レビュー（安全）で Critical 0・Important 0。

## 設計変更履歴
- 2026-11-26 新規。
