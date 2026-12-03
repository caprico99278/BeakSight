# BeakSight PERF-02・PERF-03 ページ単位の並列の監査の作業の単位・スケジューラ・安全の基盤

- 日付: 2026-11-25
- 上位文書: `2026-11-25-beaksight-parallel-audit-roadmap.md`（PERF-02・PERF-03）、`2026-11-25-beaksight-perf-01-baseline-report.md`（ユーザーの判断 6.1）
- 根拠: 設計の下書き担当の調べ（指示書 `PERF-02-03-design-brief.md`）。コードの事実・偽の時計の pacer の実験（scratchpad の `perf0203`）
- 状態: PERF-02・PERF-03 の Exit Gate: PASS（2026-11-26、独立レビュー 3 回目で Critical 0・Important 0）
- 範囲: 点検の段のページ単位の監査だけ（desktop と mobile の組を 1 作業。幅の走査・FRET の押下列はその中で不可分）。操作さがし・READ・段の間は直列のまま。既定の並列度は 1。

## 0. 設計者の判断（2026-11-25）
- 確定を待つ窓 W の初期値は P（並列度）。PERF-04 の測定で決め直す（仮の値を製品の固定の制限にしない）。
- P が 2 以上のとき、最後のビューポートの見せたままの待ち（`nextPageFollows`）は外す（次の作業はほかのレーンが自分で待つ）。P=1 は今のまま。
- DUP の作り直しは 1 ページに 1 回まで（読み込みが最大 1 回増える。構造の事実で決まる上限で、網羅は削らない）。回数は DTIME で数える。
- 異常の経路の違い（6 章）は認める（不調のきっかけより後で、止まる前に終わった作業は確定して残す。直列より読み込みが最大 P−1 増える）。
- 認証付きの Run は P=1（直列）。並列にする作り（8 章の案 8-2）は、PERF-03 の後にユーザーに諮る。

## 1. 作業の単位と状態
- 並列は claim → 実行 → 確定 の 3 つ。claim と確定は `RunCoordinator` の輪の 1 つの owner。実行だけを最大 P 本重ねる。キューは今の `CrawlFrontier`（中の `CoverageQueue`）のまま。第二のキューを作らない。
- **確定は claim の順（論理の順）**。Page の ID・待ち行列の順・代表の表・`completedPageIds` が直列と同じになる（frontier は確定のときに ID と辺を振り、点検の段の待ち行列は FIFO）。
- 型（新 `src/orchestration/page-work.ts`。型と遷移の純粋な関数だけ）: `PageWorkId { pageId; order; pass; revisit }`（URL・秘密を入れない）。状態 `WAITING`・`RUNNING`・`AWAITING_COMMIT`・終端 `COMMITTED`・`DROPPED`。遷移は `RUNNING→AWAITING_COMMIT→COMMITTED`、`RUNNING→DROPPED`、`AWAITING_COMMIT→WAITING`（照らしが違った）、`AWAITING_COMMIT→DROPPED`（照らしが違い作り直せない。S10 fix round 1 で追加）、`WAITING→RUNNING`。
- claim: `frontier.next()` と `markAuditing` を await を挟まずに続けて行う。「新しいページを始めない理由」の確かめは claim の前。
- 結果 `PageWorkResult`: 監査の結果・その作業の Ledger・401 の数・再試行の記録と Evidence・DUP の決めと見込みの根拠・予約した鍵。共有の状態には確定のときに書く。
- スケジューラ（新 `src/orchestration/page-work-scheduler.ts`）: 実行の枠 P、確定待ちの窓 W、論理の順の確定、終わりの条件（`nextEntry()` が空で、`RUNNING`・`AWAITING_COMMIT`・`WAITING` がどれも 0）。網羅の判定は持たない。
- 直列に戻すもの: 認証付きの Run、EV-5 の読み直しの列（`revisitQueue`）、確かめ直し（`recheckEntry`）、WSO（初めは）。
- 並列度は `RunCoordinator` の依存の注入（`pageWorkParallelism`、既定 1）だけ。利用者の口は PERF-09。

## 2. DUP（案 C: 見込みで進め、確定のときに照らす）
- 決め所（desktop の layout の後）で、確定済みの表に、実行中の先行が公開した決め（`templateKey`・深さ・`contentDigest`）を認められる見込みで足して `pageAuditDepthOf` を求める。鍵の分からない先行は違う鍵と見込む。待ちは 0。
- 確定のとき（先行はすべて確定済み）に本物の表で決め直す。深さと `sameAs` が同じなら残す。違えば試行を捨て（`AWAITING_COMMIT→WAITING`。frontier は `AUDITING` のまま、予約した鍵を外し、Ledger はページの外の Ledger として残す）、同じ鍵の先行がすべて確定し、ほかの先行の鍵がすべて分かってから作り直す（答えは直列と同じ。1 ページに 1 回まで）。
- 完了の順で代表を選び直さない（ロードマップ 5.3）。FULL で進めて後で削る形は採らない（通信が直列と変わる）。P=1 では見込みは起きない。
- 比べた案: A（Context を持ったまま待つ。同じ作りの群で利益がない）、B（閉じて戻す。ほぼ全部が読み直しになるか、前半が直列になる）。

## 3. 作業ごとの状態と共有の owner
| 状態 | 案 |
|---|---|
| `pageLedgerStart`・401 の数の差 | 作業ごとの Ledger と 401（factory を作業ごとの薄い包み `WorkContextFactory` で渡す）。Run 全体の配列・違反の監視は今のまま 1 つ |
| `pageSameness` | claim ごとに口を作る（見込みの答えと公開） |
| Page Auditor のページ固有の値 | レーンごとに Page Auditor を 1 つ（レーンは 1 度に 1 作業） |
| `#dialogFocusPressed`・`#notificationSeenDigests` | Run で 1 つの共有の覚え（`RunAuditMemory`。`claim`・`confirm`・`release`）。判定と記録を await を挟まずに続けて行う。`release` は DUP の作り直しのときだけ |
| `acceptOpenedStructure`・`acceptOpenedPress` | frontier に作業の予約と確定を分ける。状態の保存には確定だけを書く |
| 代表の表・採番・確かめ直しと減速・認証の世代 | 今のまま 1 つの owner |
- FRET の止めの続き（hold）は Guard の Context ごとの状態で、別のレーンでは外れない（事実）。
- 並列で受け持つページが変わりうる物（FRET・通知の枠・開いた状態）は、集合で直列と同じ（比べは集合で）。

## 4. pacer（許可を送るまで持つ予約）
- 許可にレーンを付ける。許可は (a) そのレーンの main frame の文書の要求の送信、(b) 送らずに終わった読み込みの取り消し、(c) そのレーンの次の呼び出し、(d) レーンの終わり、のどれかで決着する。決着まで次の許可を計算しない。新しい秒の値を足さない。
- `waitUntilNextNavigationDue(lane)` は、待ち終えた時点でそのレーンの次の許可を予約する（二重待ちをなくす）。
- `halt()`・`resume()`（確かめ直しの owner だけが呼ぶ）。`raiseMinimumInterval` は全体で 1 つ。間隔を並列度で割らない。
- 実験（偽の時計、3,000 ms）: 逆転の場面で送る間隔 400 ms → 3,100 ms。見せたままの二重待ち 2,950 ms → 0。

## 5. 採番・確定・Checkpoint
- 採番器は 1 つのまま（Evidence・Finding の採番は同期で、await を挟まないので衝突しない見込み。S9 で確かめる）。P が 2 以上のとき Evidence・Finding の番号は直列と違ってよい（比べは ID と時刻を除き、意味と参照の整合で）。
- 確定の順: DUP の照らし → `storeRunPage` → `markFinished` → `acceptPageReference` → `completePage` → 予約の確定 → `savePage` → `saveState`（保存してから完了）。
- 再開: 実行中・確定待ちの作業は `AUDITING` のまま保存され、再開で受け付けた順に戻る。確定していない作業の画像は孤立したファイル（最大 W+1 件＝実行中の先頭＋窓 W。P=1 は 1 件。再開の始めの `cleanUpForResume` が消すので結果に混ざらない。S12 で確かめた）。

## 6. 停止・不調・違反（owner は確定の側に 1 つ）
- サイトの不調・違反・認証の切れ: 全体の印と `pacer.halt()`。新しい claim をしない。止まった作業は捨てて frontier の順のまま残す（違反の Ledger を持つ作業は今どおり残す）。確かめ直しはきっかけのページだけ P=1 で 1 回。
- 利用者の停止・時間の上限・保存の失敗: 実行中の作業は最後まで進めて確定する。新しい claim をしない。

## 7. DebugTiming
- 行に `atMs`（Run の開始からの ms）と `lane`（整数）。書き手は 1 つ。`flush` を Promise の鎖で順に並べる。点 `PAGE_WORK`（`pass`・確定を待った ms）。切のときは何もしない。

## 8. 認証付き（今回は P=1）
- 事実: DEF-191 で、サービスの Origin へ送れる Context は同時に 1 つ。ページ単位の並列と衝突する。
- 案 8-2（候補、PERF-03 の後に諮る）: 同じ利用者の認証の Context を 1 つにし、作業をその中のタブにする（cookie・storage を共有）。Ledger・Guard の帰属をページ単位に分ける大きな変更が要る。
- 採らない: Guard で refresh を止めて並べる（通信の方針を変える）。
- rotation のある fixture: refresh token を 1 回で替え、古いものが来たら系列を失効。access token は短い命。cookie 型と localStorage 型。P=2 で Context を分けると `AUTH_SESSION_LOST` になること（危険の再現）と、案のとおりなら再利用 0・止まらない（AT-10）。

## 9. 実装の分け方
| # | 内容 | 変えるファイル | RED |
|---|---|---|---|
| S1 | 作業の型と遷移 | `page-work.ts`（新） | 遷移の表 |
| S2 | スケジューラの核 | `page-work-scheduler.ts`（新） | fake の port で二重取得なし・空の待ち行列でも実行中の子を待つ・飢餓とデッドロックなし・論理の順の確定・窓の背圧・早く終わらない |
| S3 | DebugTiming | `debug-timing.ts` | `atMs`・`lane`・`flush` の順・切なら記録なし |
| S4 | pacer の予約 | `navigation-pacer.ts` | 偽の時計で逆転しても間隔・見せたままの予約・halt の後に許可なし・P=1 は今と同じ |
| S5 | 作業ごとの帰属 | `context-factory.ts`・`work-context-factory.ts`（新） | 2 作業を交互に動かしても Ledger・401・送った時刻が混ざらない |
| S6 | 予約の決着の呼び所 | `page-auditor.ts`・`context-factory.ts` | 送らずに終わった読み込みが許可を取り消す |
| S7 | 共有の覚え・レーンごとの Page Auditor | `run-audit-memory.ts`（新）・`page-auditor.ts`・`crawl-frontier.ts` | FRET・通知・開いた状態がレーンをまたいで 1 回・作り直しで外す・保存には確定だけ |
| S8 | 輪を claim・実行・確定に分ける（P=1） | `run-coordinator.ts` | 今のテストがすべて緑（AT-01）。fake の Page Auditor で P=2 にしたとき確定が論理の順 |
| S9 | 採番 | テストだけ | 同時の 2 作業で ID の衝突なし・参照の整合 |
| S10 | DUP の見込みと照らし | `page-audit-plan.ts`・`run-coordinator.ts` | 同じ作りに同時に着く・先行の FULL の失敗で作り直す・SAME・LIGHT・WSO・作り直し 1 回まで・P=1 は見込みなし |
| S11 | 停止・不調・違反 | `run-coordinator.ts` | 2 レーンが同時に不調でも確かめ直し 1 回・halt の後に送信なし・違反の証拠を残す |
| S12 | Checkpoint | `run-coordinator.ts`・`run-checkpoint.ts` | 複数の `AUDITING` の再開・保存の失敗・確定待ちで落ちたら未完了 |
| S13 | 結合（ブラウザ 1 本） | テストだけ | fixture のサーバの記録で P=2 でも送る間隔が間隔以上（AT-05） |
- PERF-02 の Exit Gate は S1・S2・S8。残りは PERF-03。ブラウザを使うのは S13 だけ。

## 10. 受け入れの対応
AT-01: S8・S4。AT-02・AT-03: S2。AT-04: S2・S10。AT-05: S4・S13。AT-06: S11。AT-07: S5・S11。AT-08: S12。AT-09: S9。AT-24: S10・S12。AT-27・AT-31: S5・S7。AT-30: S3。AT-33: S5・S6 の回帰（DEF-304 のテスト）。

## 設計変更履歴
- 2026-11-25 新規（下書きに基づく。0 章は設計者の判断）。
- 2026-11-25 S3・S4 の実装の解釈を承認: halt の間の pacer の呼び出しは待たせず `NavigationPacerHaltedError` で reject（止まった作業は捨てる）。取り消しとレーンの終わりは 1 つの口 `releaseNavigationPermit(lane)`。返す待った時間は今どおり番が来てからの待ちだけ。**S6 の必須の条件**: 許可・予約を持ったまま決着せずに終わるレーンがあると、ほかのレーンが待ち続けるので、読み込みの取り消しとレーンの終わり（finally）の呼び所を必ず付ける。包む部品（`audit-stage-run.ts` の `intervalTrackingNavigationPacer`・`run-coordinator.ts` の包み）と Guard の `onMainFrameDocumentSent` にレーンを通すのも S6。
- 2026-11-25 PERF-02 の Exit Gate: PASS（S1・S2・S8。並列度 1 で今の単体・結合が緑、fake の P=2 で確定が論理の順。設計者が tsc・run-coordinator 222・pacer・scheduler の単体と cli-stop-resume・audit-token-rotation の結合を流し直して緑）。S8 の判断: 取り出してから始めない理由を確かめる今の順を保つ（同期なので意味は同じ）。読み直し・確かめ直しは確定していない作業があるあいだ取らない。
- 2026-11-25 S5 済み。事実: 1 回の main frame の読み込みで `onMainFrameDocumentSent` が 2 回呼ばれる（Guard の 2 つの層）。S6 で送信で許可を決着させるとき、2 回目（決着の後）が害にならないことを確かめる。
- 2026-11-25 S7 済み。承認: 通知の枠の口を `claimSeenDigest`（同期の claim）に変えた（await を挟んで 2 レーンが同じ枠を初めてにしうるため）。予約の確定は確定の口の先頭（どの保存より前。S10 で DUP の照らしをその前に置き、作り直しなら RELEASE）。覚え・予約の持ち主は作業の order。
- 2026-11-25 S6 済み（決着の呼び所・レーンを通す・帰属の組み込み・P≥2 の見せたままの待ちを外す）。2 回の送信の知らせは無害と確かめ、無視の仕組みは入れない。設計者が factory-session-key・cli-stop-resume・audit-token-rotation・visible-pacing-wait-worker の結合を流し直して緑。
- 2026-11-25 S10 の実装（判定の純粋な関数を page-audit-plan.ts の 1 か所 `samenessAnswersAmong`・`pageReferenceRecordOf`・`expectedSamenessAnswersOf`・`samenessDecisionHolds` に寄せ、frontier の写し `pageReferenceOf`・`samePageOf` を消した。DUP の口は作業ごと `PageWorkSameness`）。fix round 1 の判断: 照らしが違い作り直せないとき、見込みの決めのまま確定しない（参照先を失敗にしうる）。Run の止まりが理由なら DROPPED で `AUDITING` のまま（再開で読み直す）、試行に安全の違反があれば結果は確定し、参照が確定済みでなければ既存の未完了の理由で部分にする。
- 2026-11-25 S10 fix round 1・2 の判断: 照らしの結果は `HOLDS`・`DROP`・`REDO`。Run の止まり（新しいページを始めない理由、試行の不調・セッションの切れ）と、試行の安全の違反のときは `DROP`（確定しない。RELEASE、frontier は `AUDITING`、再開で読み直す。違反は Run の安全の記録に残る前提を単体で確かめる。残らなければ未完了の印の案に替える）。新しい理由の値は足さない。作り直しの試行は見込みなしで必ず合う（上限の守りは `transitionPageWork` の 1 か所）。P≥2 で試行の不調で捨てたときの確かめ直しの道は S11。
- 2026-11-25 S10 fix round 3: 違反の試行を DROP にすると SAFETY の指摘（ページの Rule が作る）が残らないと分かった（run.json の safety の件数は残る）。案 B に替える: 違反があり照らしが違う試行は確定し、ページと Desktop に `SAFETY_VIOLATION_ABORT`（detail null）を足して PARTIAL。1 回目の表に入らない（`acceptsAsSamenessReference`）。既知の違い: この理由は本来「始めなかった」SKIPPED の値で、ここでは監査したページに付く。`sameAs` が認められていないページを指しうるが、ページは未完了として記録される。
- 2026-11-25 S11 済み。halt は不調・違反・切れを見つけた作業が返った時点。resume は止めの中の作業がすべて確定するか捨てられた後の取得（halt は確かめ直しの試行も断るので、確かめ直しの前に外す。確かめ直しは直列で、ほかのレーンは送らない）。承認。S10 の不調の試行はきっかけとして直列の確かめ直しの道に乗せる。
- 2026-11-25 S12・S9 済み（製品のコードの変更なし、テストだけ）。再開は取った順に読み直す、保存の失敗の後は新しく取らない、P=2 で ID の衝突なし・参照の整合（AT-08・AT-09）。5 章の孤立の件数を W+1 に訂正。
- 2026-11-25 S13 済み（テストだけ）。fixture のサーバに `recordArrival`（受けた時刻 `receivedAtMs`・文書の要求 `documentRequest`）。専用の 10 画面（`fixtures/site/perf-parallel/`）を本物の部品で P=1・P=2 で点検: 文書の要求の間隔の最小は設定 400 ms に対し P=1 430 ms・P=2 423 ms（AT-05）。ID と時刻を除いた意味は一致（FRET・通知はページを外した集合で。AT-07・AT-27・AT-31）。読み取りでない要求 0・違反 0。所要 P=1 127 秒・P=2 76 秒（約 40% 短い）。headless shell のみで、CLI の Chromium は未確認。
- 2026-11-25 独立レビュー 1 回目: NEEDS FIXES。C-1 P=2 で、あるレーンのリダイレクトの 2 歩目と画面が自分で始めた移動が、別のレーンの許可済みの読み込みと最小の間隔より近く届く（30〜207 ms、設定 400 ms、両方の Chromium で 6/6）。許可が最初の送信で決着するため。I-1 不調で捨てた作業の未完了の理由が直列の `SITE_UNAVAILABLE` でなく `EXECUTION_INCOMPLETE`。M-1 確定の途中のすき間で不要な作り直し。M-2 案 B は参照の不変条件を文字どおりは守らない（既知）。M-3 共有の覚えは先に取った作業が勝ち（止まりの経路だけ、0 章の範囲）。判断: C-1a リダイレクトは許可を main frame の読み込みの確定まで持たせて直す。**C-1b サイトが自分で始める移動（JS の location・meta refresh など許可のない文書の要求）は、ユーザーの判断（2026-11-25「今のまま通す」）で待たせない。P≥2 では、サイト自身の移動が別のレーンの BeakSight の読み込みと最小の間隔より近く届くことがある（限界）。BeakSight 自身の移動（リダイレクトの各歩を含む）どうしは最小の間隔を守る**。I-1・M-1 は直す。S13 のテストの網にリダイレクトと自分で移る画面を足す。
- 2026-11-26 fix round 1 済み: C-1a 許可は main frame の読み込みの確定（`onMainFrameLoadSettled`。リダイレクトでない最後の応答）か `releaseNavigationPermit` で決着、送信では決着させない（`settleNavigationPermit`）。RED は P=2 で間隔の割れ（既定 17〜336 ms の 4 件、CLI 37〜73 ms の 3 件）、直した後は両方の Chromium で 0。応答しない読み込みでは見張りが終えるまで許可を持つ（ほかのレーンは待つ。直列より負荷は増えない）。I-1 取り直さずに終えた捨てた作業は直列と同じ SKIPPED の理由（止める印で捨てた作り直しの試行は、直列が後のページに付ける止めの理由）。M-1 済み。テストのファイルは遅い組へ（約 4.5 分）。再レビュー中。
- 2026-11-26 再レビュー（2 回目）: C-1a・I-1・M-1 は直った（別の読み込みどうしの最小 421〜427 ms、両方の Chromium で 6/6）。Critical 0。Important N-1: 決着がレーン単位なので、同じレーンで開いたままの画面が自分で移ると、その確定の知らせで次の許可が送る前に決着しうる → fix round 2 で、決着を許可の後に最初に文書の要求を送った Context の確定に限る。Minor（既知の違いとして直さない）: N-2 応答しない読み込みの間、ほかのレーンは見張り（最長 180 秒）まで待つ（止まり続けない。直列と同じ長さ）。N-3 同じ読み込みの中のリダイレクトの歩どうしの間隔はサーバの 302 の遅れのとおりで、P=1 でも同じ（前からある。別の読み込みとの間は守る）。
- 2026-11-26 fix round 2 済み（N-1）: 許可は Guard の `onMainFrameRequestContinued` で、許可の後にそのレーンで最初に文書の要求を送った Context の印に結び（`bindNavigationPermit`）、その Context の確定でだけ決着（`settleNavigationPermit(lane, source)`）。RED は偽の時計の単体。両方の Chromium で parallel-page-audit 緑。残る狭い窓: 許可の後、許可の読み込みより先に開いたままの画面が自分で移る要求を送ると、許可はその画面に結ばれる。再レビュー（3 回目）中。
- 2026-11-26 再レビュー（3 回目）: Critical 0・Important 0。N-1 の主な形は直った（場面 r の 7 回で BeakSight 自身の要求どうしの最小 422 ms 以上）。Minor（既知）: 許可から自身の文書の要求を送るまで（実測 34〜186 ms、新しい Context を作る時間）の窓に、開いたままの画面が自分で移る要求を送ると、許可はその要求に結ばれ早く決着しうる（CLI で 4 件観察。間隔を割った実例なし。最大で窓の長さだけ縮みうる見込み）。直す案（許可を受ける側が読む Context を明示して結ぶ）は PERF-04 の小さな作業に入れる。**PERF-03 の Exit Gate: PASS**。ユーザーの指示（2026-11-25「レビューが通ったら PERF-04 へ進めて」）で PERF-04 へ進む。
