# BeakSight PERF-07 見るだけの確かめ（READ・検索）の並列（判断待ち）

- 日付: 2026-11-26
- 上位文書: `2026-11-25-beaksight-parallel-audit-roadmap.md`（PERF-07）、`2026-11-26-beaksight-perf-06-discovery-parallel-design.md`、`2026-11-26-beaksight-perf-06-auth-lane-login-design.md`、`2026-11-18-beaksight-search-check-design.md`
- 根拠: 設計の下書き担当の調べ（指示書 `PERF-07-design-brief.md`、コードの事実。ブラウザの実験なし）
- 状態: ユーザーの判断（2026-11-26）「予定通り作る」。設計者の解釈: ロードマップ PERF-07 の「独立した画面/READ 定義のみ並列化する。同一 Context、認証、共有状態を要求する操作列は直列」に沿う案 7-1（ログインのないサイトだけ、まとまりの単位）を作る。認証付きは P=1（7-2 は採らない）。実装は 5 章。

## 1. 事実
- READ の段の所要の実測は、設計書にも記録にもない。検索の確かめの設計書 3 章の実環境の見込みは「組は数個〜十数個、数分」。人の READ の定義はふつう 0。
- 認証付きでは 8-2 は使えない: 候補の画面の読み（`readCandidatePage`）とスクリプトの組（`submissionProbeRun`）は Context の単位で凍結するので、タブの持ち主の Context と並べると同じ系列に 2 つ目の認証の Context になる（DEF-191）。
- 8-4 は形の上では使えるが、READ の段に 2 本目の系列がない（2 本目のログインは操作のさがしの段の始めだけ、持ち越し `RunStageCarried.latestState` は系列 1 つ分）。使うには READ の段でもう 1 回ログインする（1 回の Run でログイン 3 回、24 時間 20 回の上限で 1 日 6 回）か、持ち越しの契約を 2 系列に変える。

## 2. 利益の見積り（推測）
- 実環境でスクリプトの組 12 個・1 組約 20 秒なら直列約 4 分、P=2 で約 2 分、P=4 で約 1 分。段の連鎖全体（点検 188 分＋操作のさがし約 170 分＋…）の 1% 未満。
- ログインのないサイトで GET のフォームが多い場合は、1 回の作業が間隔以下なので間隔で頭打ち（ほぼ 0）。

## 3. 案
| 案 | 中身 | 利益 | 実装 |
|---|---|---|---|
| 7-0（勧め） | やらない（P=1 のまま。理由をこの文書に記録） | 0 | 0 |
| 7-1 | ログインのないサイトだけ、まとまり（候補の定義のまとまり・画面の path の定義・スクリプトの組）の単位で並べる。PERF-06 の部品（`schedulePageWorks`・`PageWorkHalt`・レーンの pacer・`WorkContextFactory`）を使う | 数分（公開のサイトだけ） | サブタスク 4 つ（比べの部品・輪の分割・レーンと帰属・止めの扱い）と結合・測定 |
| 7-2 | 7-1 ＋ 8-4 の 2 系列の持ち越し | 認証付きで 1〜2 分 | 中。採らない |

## 4. 設計者の勧めの理由
- 利益が数分で、全体の 1% 未満。本来の対象のサイト（認証付き）では 0〜2 分。
- 7-1 でも、止めの扱い・進みの単調さ・`read-evidence.json` の並び・違反の順など、P=1 と同じ意味を保つための作りとテストが要る（重い仕様の印）。

## 5. 案 7-1 の作り
- 並べる単位（作業）: 今の `check()`（`src/worker/read-check-run.ts`）の 1 回の流れを分けた、候補の定義のまとまり（`groupByPage` の `CANDIDATES`。候補の画面の読みとその確認を使う READ の URL の読み込みを同じ作業の中で直列）、画面の path の定義 1 つ（`PAGE`）、スクリプトの組 1 つ。GET のフォームの組はフォームのまとまりに入る。
- 作業の中だけで直列: 候補の形の確かめ直し（`confirmReadTargetOnPage`）、送れる欄の確かめ直し、URL の組み立てと事前の判定（`isReadUrlAllowed`）、REV-RCA の M-1、priorPresses の再現・凍結・押下、期待値と照合の対象の ID。
- 並べない: 書き込みの照合の READ（この輪の外）、ログインし直しの後に先に流す組（`bouncedSearchCheckKey`。ほかと重ねない作業として最初）、確かめ直し（DEF-136）。
- P=1 にする Run: 認証付き（`sessionLostPathPrefix !== null`）、`maxRuntimeMs` を指定した Run。適格の判定は `discoveryParallelismOf` と共通の 1 か所（共通にするか薄い包み）。
- 単一の owner（確定の口が論理の順に書く）: `checks`・`scriptEvidence`・`notOpenedSearchReads`・進み（`0/M` の N は単調、M は変わらない）、`read-evidence.json` 1.3 の並び（今のまま）、`sessionLostSearchCheckKey`（論理の順で最初の切れの組）、違反の中身（作業ごとに集め、論理の順で最初）。止めの後に実行中だった組は確定せずに捨てて `NOT_EXECUTED`。
- 止め: `PageWorkHalt`（PERF-06 D6 と同じ。P≥2 では作業の中で確かめ直さず、確定の口が `createJobSiteRecheck` を 1 回）。`onSessionLost` は 1 回だけ。
- pacer はレーンに結ぶ（`trackingPacer`・`navigationPacerForLane`、DEF-141 の包みの上）。P≥2 では見せたままの待ちを外す。帰属は `visitGuardedPage` の `work` に `WorkContextFactory`。
- 誤って PASS にしない: 作業の中の判定の関数（`CANDIDATE_NOT_FOUND`・`UNREADABLE`・`HTTP_ERROR_STATUS`・`RESULT_PAGE_UNREADABLE`・`PAGE_NOT_SETTLED`・`SERVICE_READ_REFUSED`・`AUDIT_STAGE_REQUEST_BLOCKED`・`searchCheckVerdictOf`）は変えない。
- 比べ: 新しい `tests/helpers/read-evidence-meaning.ts`（定義の ID ごと・組の key ごとの state・result・detail・理由・httpStatus・期待ごとの結果・blockedRequests、endReason、`sessionLostSearchCheckKey`、要約の数、違反の種類。runId と時刻は除く）。

| # | 内容 | ファイル | RED |
|---|---|---|---|
| R1 | 比べの部品 | `tests/helpers/read-evidence-meaning.ts`（新）・単体 | 1 つの組の detail だけ違う 2 つの記録が違いとして出る |
| R2 | `check()` を取得・実行・確定に分け `schedulePageWorks` に載せる（P=1、依存の注入 `readCheckParallelism`） | `read-check-run.ts`（大きければ `src/worker/read-check-works.ts`） | 今の read-check の単体が緑。偽の口の P=2 で確定が論理の順・進みが単調 |
| R3a | レーンの pacer・`WorkContextFactory`・見せたままの待ち・適格 | `read-check-run.ts`・`audit-stage-run.ts` | 認証付き・上限ありは P=1。偽の時計で 2 レーンの間隔が最小以上。2 作業の数が混ざらない |
| R3b | halt・確かめ直し・切れ・違反・先に流す組 | `read-check-run.ts` | 同時の不調で確かめ直し 1 回、halt の後の送信 0、捨てた組が `NOT_EXECUTED`、`sessionLostSearchCheckKey` が論理の順で最初 |
| R4 | 結合（ブラウザ 1 本）と手動の測定 1 回 | 結合・`tests/perf/` | 既存の read-check の fixture で P=1 と P=2 の違い 0、認証付きは P=1、サーバの記録（読み取りでない要求が同じ・DELETE 0・間隔が最小以上・目印が生で出ない）。短縮は群 F で測り、出なければ記録 |

## 6. 認証付き（ユーザーの判断 2026-11-26「ログインが要るサイトも予定通り作る」）
- 設計者の判断: 案 7-2 の (b) を採る。操作のさがしの段が `P2` と判断したとき（2 系列とも切れていない）だけ、2 系列の状態を READ の段へ持ち越し（`RunStageCarried` を系列ごとに）、READ の段はレーン 0 を系列 1、レーン 1 を系列 2 にして 8-4 と同じ形で並べる。新しいログインはしない（1 回の Run のログインは 2 回のまま、1 日 10 回の Run を保つ）。
- 採らない: READ の段でもう 1 回ログインする案（1 日 6 回に減る）。8-2（タブ）は凍結が Context の単位なので使えない。
- `P1_SINGLE_SESSION`・`P1_LANE_LOGIN_FAILED`・`P1_NOT_ELIGIBLE`・手動ログイン・操作のさがしでログインし直した後は、READ の段も P=1。
- 途中で片方の系列が切れたら、PERF-06 L5 と同じく生き残りの系列で P=1、両方切れたら今の DEF-200。
- 実装: R3a の適格を「認証付きは 2 系列を持ち越したときだけ」にし、R5（持ち越しの契約を系列ごとに・READ のレーンと系列・片方の切れ）を R3b の後に足す。親の側は、READ の段のジョブに 2 系列の状態を渡す口（`laneLogin` の印と同じ形）。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 ユーザーの判断「予定通り作る」で案 7-1 を作る（5 章）。
