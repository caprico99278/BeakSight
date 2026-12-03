# BeakSight PERF-06 操作のさがしの並列（画面の単位）

- 日付: 2026-11-26
- 上位文書: `2026-11-25-beaksight-parallel-audit-roadmap.md`（PERF-06）、`2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md`、`2026-11-26-beaksight-perf-04-...`、`2026-11-26-beaksight-perf-auth-parallel-decision.md`
- 根拠: 設計の下書き担当の調べ（指示書 `PERF-06-design-brief.md`、コードの事実。ブラウザの実験なし）
- ユーザーの判断（2026-11-26）: 「残りの高速化（PERF-06〜08）は予定通り続けて」「必要に応じて、今の作りを無理に維持せず、並列処理用に再設計して」
- ユーザーの判断（2026-11-26）: 「ログインが要るサイトで操作のさがしも速くする」。案 8-4（レーンごとに別にログイン）を設計する。1 つしかログインを許さないサイトかは前もって分からないので、Run の始めに 2 本目のログインで 1 本目が切れないかを確かめ、切れたら自動でログインし直して P=1 に戻す（設計者が会話で示した形。設計書 `2026-11-26-beaksight-perf-06-auth-lane-login-design.md` で決める）。
- 状態: 設計者が範囲を決めた。実装は D1 から。

## 1. 判断
- **画面の単位で並べる**（待ち行列から取り出した 1 状態の読み＝`visitPage` 1 回を 1 作業。読み込み・凍結・押す輪・その画面の読み直しの列までを 1 レーンの中で直列）。PERF-02 の `schedulePageWorks`（claim → 実行 → 確定、論理の順の確定）に載せる。第二のスケジューラ・キューは作らない。
- **凍結の範囲をタブにする作り直しは採らない**: 凍結は「Context に開いたページがちょうど 1 つ」の条件と、Context に 1 つの出口の中継で fail-closed を保っている（コードの事実）。Chromium にタブごとの中継はなく、Service Worker・WebSocket などの要求をタブに分けられない見込み（推測）。最後の守りを外すことになるので、ユーザーの「安全の守りは変えない」に反する。
- 1 回の読みが今すでに 1 つの Context・1 つの中継・Context ごとの Ledger なので、凍結と中継はそのまま使える。作り直すのは巡回の輪（`discovery-run.ts`）と共有の覚えの置き方。
- **状態の枝の単位（読み直し・選択肢の段・作り直し）は並べない**（前の読み直しの進みで次を決める順の依存。作り直しは 7.6 分で利益が小さい）。

## 2. 利益の見積り（推測）
- 直近の実 Run（約 2 時間 50 分・79 画面・押下 1,406 回）の主な内訳は、押した後の窓 61 分・落ち着き 28 分・準備 26 分（PREADY で直した）・入力の確かめ 14 分・作り直し 8 分。約 115 分以上が CPU を使わない待ちで重ねやすい。
- 公開のサイトで同じ規模なら、P=2 で約 90〜100 分、P=4 で約 60〜70 分。移動の回数は記録がなく、下限は未確定（次の実 Run の DTIME で数える）。
- **認証付き（本来の対象のサイト）は、8-2 の形では 0**（凍結が Context の単位で、DEF-191 で認証の Context は同時に 1 つ）。認証付きでも効く形は「レーンごとに別にログインする案 8-4」だけで、1 人 1 セッションのサイトで前のセッションが切れる危険がある（未実験）。8-4 は 8-2 の設計の下書きと合わせて、ユーザーに諮る。

## 3. 並べる条件
- P=1 のままにするもの: 認証付きの Run（8-4 の判断まで）、再開の作り直しの読み（`entry.rebuild`）、確かめ直し（`siteRecheck`）、利用者が `maxPages`・`maxRuntimeMs` を指定した Run（読む画面の集合が取り出しの順で変わる）。
- 取り出しの条件（数の上限ではない。構造の事実で決まる）:
  - (a) 最初の画面は 1 本で読んで確定するまで、ほかを始めない（共通の枠のボタン SLK-1 を直列と同じく最初の画面で押す）。
  - (b) data を除いた path（`dataFreePathKeyOf`）が同じ状態を、実行中に 2 本取らない（PSKIP・ISKIP・CALDAY の代表を直列と同じ最初の画面にする）。
  - 取れないときはスケジューラに「今は取れない」を返し、確定の後に取り直す。

## 4. 単一の owner と予約（新 `DiscoveryRunMemory`。`RunAuditMemory` と同じ `claim`・`confirm`・`release`）
| 物 | 扱い |
|---|---|
| `pressRegistry`（`acceptPress`・`hasPressed`）、ISKIP の最初の入力の確かめ、CALDAY の組と `sharedLayout.onPressed`、`sharedLayoutDigests` | 作業の order で同期に予約、確定で confirm、捨てたら release。checkpoint には確定した物だけ（今は未確定の押下も `queue.snapshot().pressed` に入り、再開で押さずに失う。並列でなくても直す） |
| 構造の既出・閉じた連鎖・作り直し待ち・`completeRead` | 確定の口で論理の順に |
| `unfrozenLoads` | 取り出しのときに同期で予約（2 本が同時に根を凍結の外で読み込み、サイトの自動の書き込みを 2 回届けるのを防ぐ） |
| `runMarkerValues`・`markerValuesByState` | 目印を作った時点で同期に Run へ登録（別のレーンが未確定の目印入りの URL を凍結の外で読まないように。伏せ字の守り） |
| `dataEndpointMemory` | 共有で先勝ち（待つ長さだけに効く） |
| PREADY の覚え・候補の digest・採番 | 作業の中（ID は直列と違ってよい） |
| `readPages`・`unreadReasons`・`excluded`・`crawledPages`・進み具合・`persist` | 確定の口だけが書く |
| DSEED・`pagesDiscoveredSplit`・SKIP-1 | 変えない |
- pacer: 作業の中の移動（`visitGuardedPage`・`loadHop`）にレーンを付け、PERF-04 の明示の結びで読む Context に結ぶ。P≥2 では最後の見せたままの待ちを外す。
- 停止・不調・違反・セッションの切れ: PERF-02・03 の 6 章と同じ（halt、新しく取らない、確かめ直しは P=1 で 1 回、捨てた作業は `READING` のまま再開で読み直す）。

## 5. 変えないもの
凍結した押下の後の観察、API・フォームの候補、登録・更新の候補の分け方、削除の操作の前の判定（SD-1・SD-2）、伏せ字の仕組み（登録の時機だけ早める）、READ の候補、`searchTriggers` と押下ごとの GET の帰属（Context ごと）、文書の中の入力の順、priorPresses と `pressTrail`。

## 6. 比べ
新しい部品 `tests/helpers/discovery-meaning.ts`（URL は伏せた形、ID・時刻・順は除く）: 状態の集合と親子の辺、読まなかった理由ごとの集合、除外、閉じた連鎖、候補（digest・分類・登録と更新・押した結果の理由）、押した組の鍵、`searchTriggers` と GET の口の形、`pagesDiscoveredSplit`、凍結の後に通した読み取りの数、`blockedRequests`。共通の枠の押下の持ち主は集合で比べる。

## 7. 実装の分け方（各段 P=1 で緑のまま）
| # | 内容 | 変えるファイル | RED |
|---|---|---|---|
| D1 | 比べの部品 | `tests/helpers/discovery-meaning.ts`（新）・単体 | 押した結果の理由だけ違う 2 つの記録が違いとして出る |
| D2 | `DiscoveryRunMemory` と確定だけの書き出し | `src/discovery/discovery-run-memory.ts`（新）・`coverage-queue.ts` | 2 作業の同じ鍵で 1 回だけ真・捨てたら外れる・書き出しに未確定がない |
| D3 | 取り出しの条件・`unfrozenLoads` の予約・目印の早い登録 | `coverage-queue.ts`・`discovery-run.ts` | 同じ path の 2 状態が同時に取れない・根の凍結の外の読み込み 1 回・未確定の目印入りの URL を凍結の外で読まない |
| D4 | 輪を取り出し・実行・確定に分けて `schedulePageWorks` に載せる（P=1） | `discovery-run.ts` | 今の discovery の単体・結合が緑。偽の口で P=2 の確定が論理の順 |
| D5 | レーンと pacer・見せたままの待ち・DTIME のレーン | `discovery-run.ts`・`worker-run-session.ts` | 偽の時計で 2 レーンの間隔が最小以上 |
| D6 | 停止・不調・違反・切れ、checkpoint（複数の `READING`） | `discovery-run.ts` | 2 レーン同時の不調で確かめ直し 1 回・halt の後の送信 0・再開で押下を失わない |
| D7 | 適格の条件と並列度の依存の注入（利用者の口は PERF-09） | `discovery-run.ts`・`audit-stage-run.ts` | 認証付き・上限ありで P=1 |
| D8 | 結合（ブラウザ 1 本）と手動の測定 1 回 | テスト・`tests/perf/` | 8 章 |

## 8. 受け入れ（Exit Gate）
- 既存の操作のさがしの fixture の組で、P=1 と P=2 の D1 の比べの違いが 0。
- 凍結の安全: サーバに届いた読み取りでない要求が P=1 と同じ（探しただけの操作から 0）、BeakSight 自身の DELETE 0、目印の値が記録・checkpoint に生で出ない。
- 移動の間隔: BeakSight 自身の別の読み込みどうしが最小以上（サーバの記録）。
- Checkpoint の回復: P=2 で途中で止めて再開し、意味が P=1 と同じ。
- 所要の短縮を数で示す（手動の測定 1 回）。
- 独立レビュー（安全と同等性）で Critical 0・Important 0。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 D1〜D3 の結果と設計者の判断: (1) 目印の値の Run への登録は、押す部品が移り先を知らせた時点（`onOpenerPageChanged`・`onSameDocumentUrlChanged`・`onPageMoved`）とする（目印を作った時点にすると XHR だけの目印まで拒む対象になり P=1 が変わる。移り先に載る目印だけを早めるので、増えても凍結の外の読み込みを拒む側にだけ効く）。(2) `markerValuesByState` は `edgesOf` のまま。**D4 で `edgesOf` と `completeRead` を同じ同期の確定の口に並べたまま保つこと**（状態は `completeRead` まで取られないので、ほかのレーンが未登録の状態を読まない）。(3) `CoverageQueue.next(canTake)` は作り直し（`rebuild`）を飛ばさない。
- 2026-11-26 D4〜D6 の結果と設計者の判断: (1) P≥2 の止める理由は違反が先（点検の段と同じ。後から確定した違反は `AUTH_SESSION_LOST`・`SITE_UNAVAILABLE` を `SAFETY_VIOLATION` に替え、中身は最初の違反）。(2) 捨てた作業が残る間は待ち行列から新しく取らない。(3) P=1 も明示の結び（点検の段と同じ、待ちの長さは同じ）。(4) 既知の違い: レーン 1 以上の凍結の Context は作業の帰属（`WorkContextFactory`）がまだなく、許可は読み込みの後の `releaseNavigationPermit` で決着する（安全側に長く持つ）。L1・L2 で `WorkContextFactory` に凍結の口を足して帰属させる。(5) 止めの制御の糊（halt の印・断られた覚え・捨てた作業の列・確かめ直しのきっかけ）が `run-coordinator.ts` と `discovery-run.ts` に同じ形で 2 つある。共通の部品にまとめる（D7 で行う。ユーザーの方針「共通化は優先してよい」）。(6) halt で断られた作業の凍結の読み込みが `frozenStartFallbacks` に数えられることがある。D8 の意味の比べで違いになるなら、数え方を直すか既知の違いにする。
