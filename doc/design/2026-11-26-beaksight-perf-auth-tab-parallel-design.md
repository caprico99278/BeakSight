# BeakSight 認証付きの点検の段の並列（案 8-2: 1 つの認証の Context の中のタブ）

- 日付: 2026-11-26
- 上位文書: `2026-11-26-beaksight-perf-auth-parallel-decision.md`（調査と判断）、`2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md`、`2026-11-26-beaksight-perf-04-...`（5 章の適格の条件を更新する）、`2026-11-04-beaksight-login-session-design.md`（DEF-191・DEF-200）
- 根拠: 設計の下書き担当の調べ（指示書 `PERF-AUTH-8-2-design-brief.md`、コードの事実）と調査の実験（`perfauth`）
- ユーザーの判断（2026-11-26）: 「自動でログインし直す、という前提で 8-2 を作る」「必要に応じて、今の作りを無理に維持せず、並列処理用に再設計して」
- ユーザーからの事実（2026-11-26）: 「今回のサイトでは、少なくとも複数タブが許される」（本来の対象のサイトは 1 つのログインで複数のタブを開ける。タブを嫌って片方を止める作りではない）。同時の refresh による失効は、これとは別の危険として残る（自動ログインし直しで受ける）。
- 状態: 設計者が範囲を決めた。実装は T1 から。

## 1. 形
- 認証付きの Run で P≥2 のときだけ、点検の段に新しい部品 **`TabContextOwner`**（`src/browser/tab-context-owner.ts`）を置く。段の始めにログインの状態から Guard 付きの Context を 1 つ作り、段の終わりか halt のときに今の `closePassiveContext`（全タブを離れてから閉じる）で閉じる。
- 作業は「読み込みごとに新しいタブ → 離れる（about:blank）→ 閉じる」。レーンの中は D のタブ → 閉じる → 幅の走査のタブ（SWR は今どおり）→ 閉じる → M のタブ。「D を閉じてから幅の走査」の順は意味をそろえるために保つ。Mobile はタブの viewport（幅と高さだけ。今の Context の指定と同じ）。性能の init script はタブに付ける。
- タブの閉じ方: `announcePageLeave` → about:blank → 今の待ち（`AUDIT_SEND_CLOSE_SETTLE_MS`）→ about:blank の page を閉じる。離れられないタブは閉じずに隔離（Guard は付いたまま）。隔離が P を超えたら Context ごと今の道で閉じて作り直す（DEF-038: page を 1 つずつ閉じると離れるときの送信が Guard を通らない）。
- 持ち主の Context が生きている間、サービスの Origin へ送れるほかの Context を作らない（DEF-191 を保つ）。Interaction・凍結・`createPassiveContext` は拒む。
- **P=1（手動ログイン・ログインし直しの後を含む）は今の「読み込みごとの Context」の道のまま**。1 つの Context にすると HTTP キャッシュと第三者の storage が共有になり、P=1 の意味が変わりうる（未測定）。P=1 もタブにそろえる案は、T9 の後に意味の比べで違い 0 を測ってから諮る。
- 受け継ぎの部品（`#inheritedAuthenticatedState` など）は捨てない（P=1・操作さがし・READ・書き込みの段が使う）。

## 2. Guard の分け方
| もの | 持ち主 | どのタブか分からない要求 |
|---|---|---|
| Ledger | タブごと（`openTab` で発行して作業に結ぶ）。Context にも 1 つ（ページの外の Ledger として Run の集計へ） | Context の Ledger に記録 |
| 役割・`readRequestsAllowed`・`maxPerPageLoad`・移動の上限・401 の数 | タブごと | 厳しい側（REVISIT、数える）。401 はセッションの切れ |
| 許可の結びと決着（`navigationPermitSource`） | タブ | — |
| 押下（通知・キー・窓）と hold | **持ち主はタブ、効き目は Context 全体（全タブの和）**。外すのは持ち主のタブ自身の読み込みか離れる手順だけ | 和 |
| 押下の期間の移動とポップアップの数 | 押したタブ | — |
| 段階・中継・init script・閉じる処理・無効化 | Context に 1 つ | — |
- **自分のタブとポップアップの見分け**: タブを作るのは、どのタブも押下の期間でも hold でもないときだけ（事象を待つ。秒の値なし）。タブを作っている間は新しい押下を始めない（相互排除）。`newPage` が返した page と Guard が自分のタブと判定した page が違えば fail-closed（Context を無効に）。opener が分かるポップアップは opener のタブの状態、分からなければ和。
- **違反のとき**: Context を無効にして全タブを止める（fail-closed）。違反した作業の Ledger と結果は PERF-03 の S10 の案 B・S11 のとおり残す。ほかの確定していない作業はすべて捨てて `AUDITING` のまま（再開で読み直す）。
- **設計者の判断（和の効き目）**: A の押下の間、B の背景の送信も止まり、B の証拠に止めた記録が混ざる（P=1 と違う点）。安全を優先して和を採る。頻度を T9 で測り、意味の比べで違いが出たら、その作業を作り直すか既知の違いとして記録するかを決める。

## 3. refresh のゲート
- 新しい部品 `TokenRefreshGate`（`src/crawl/token-refresh-gate.ts`）: 持ち主の Context の `request` で `isTokenRefreshRequest` に当たる要求を +1、`requestfinished`・`requestfailed` で −1、Context が閉じたら 0。
- pacer の包み `withTokenRefreshGate`（`navigation-pacer.ts`、`withAdditionalNavigationWait` と同じ形）: 許可の後、BeakSight 自身の文書の要求を送る前に、飛んでいる refresh が 0 になる事象を待つ。halt なら `NavigationPacerHaltedError`。
- 待ちに新しい長さを足さない。上限は今の L0 の見張り（`progressWatchQuietLimitMs`）で、届かなければ今のサイトの不調の道（設計者が採った）。
- 限界: 見えるのは登録した token の送信先の形の refresh だけ。失効を減らす守りで、なくす守りではない。最後は自動ログインし直しで受ける。

## 4. ログインの切れと自動ログインし直し
- どれか 1 つのタブで切れを検知したら（path・鍵の消失・401）、PERF-03 の S11 の halt。新しい claim なし、ほかの作業は捨てて `AUDITING`、持ち主は Context ごと閉じる。Run は `STOPPED_BY_AUTH_SESSION_LOST`。その後は今の DEF-200（新しいジョブ・ログイン・Context、上限は今のまま）。
- 持ち主の Context は長く生きるので、**作業ごとの終わりに Context の状態を読む**（サイトへの要求は出さない）で鍵の消失を早く見つける。
- **同じ段で 1 回でもログインし直したら、その段の残りは P=1（今の道）**（素朴なサイトで上限 2 回を使い切って PARTIAL になるのを防ぐ。設計者が採った）。
- 手動ログインは P=1 のまま。

## 5. 適格の条件（PERF-04 5 章の更新）
P≥2 は次のすべてを満たす Run の点検の段だけ。
- 認証付きなら: 自動ログインし直しが使える（`automatedRelogin === true`）、スクリプトで送るログイン（`auditStage` あり）、その段でまだログインし直していない。
- 送信の扱いが READ_ONLY か PASS_EXCEPT_DELETE。
- 端末のメモリの使用が 70% 未満（口は PERF-09）。
認証付きの P≥2 は `TabContextOwner`、P=1 は今の道。適格でない Run は P=1 で最後まで。

## 6. 実装の分け方（T1〜T8 は既定で切。P=1 と認証付きの振る舞いは今と同じ）
| # | 内容 | ファイル | RED |
|---|---|---|---|
| T1 | タブの状態と、和・持ち主の判定の純粋な関数 | `src/safety/guard-tab-state.ts`（新） | 和の規則、持ち主だけが外せる、opener が分からないときは和 |
| T2 | Guard の押下と hold をタブの持ち主に（効き目は和、外すのは持ち主だけ） | `passive-request-guard.ts` | B の自分の読み込みで A の hold が外れない |
| T3 | Guard の Ledger・役割・数・許可の結びをタブごとに。分からない要求は Context の Ledger と厳しい側へ | `passive-request-guard.ts`・`guard-tab-state.ts` | 帰属を混ぜない |
| T4 | タブを作るときの相互排除と page の一致の確かめ | `passive-request-guard.ts`・`guard-tab-state.ts` | 押下の間はタブを作らない、page が違えば無効 |
| T5 | `TabContextOwner` と factory の口 | `tab-context-owner.ts`（新）・`context-factory.ts`・`work-context-factory.ts` | 離れられないタブを閉じない、作業の帰属、拒む口 |
| T6 | `TokenRefreshGate`・`withTokenRefreshGate` | `token-refresh-gate.ts`（新）・`navigation-pacer.ts` | 飛んでいる間は送らない、failed・close で外れる、halt で reject |
| T7 | タブ版の監査の読み込みの口（`AuditLoadPorts` の 2 つ目の実装、許可の印は page） | `src/orchestration/tab-audit-load-ports.ts`（新）・`page-auditor.ts` | Context を作らずにタブで D → S → M |
| T8 | RunCoordinator の適格・持ち主の命・違反で全部捨てる・し直しの後は P=1 | `run-coordinator.ts`・`authenticated-run.ts` | 違反で確定していない作業を全部捨てる、count ≥ 1 なら P=1 |
| T9 | 結合（ブラウザ 1 本ずつ、両方の Chromium）と独立レビュー | テストと fixture | 7 章 |
- T3 の前に、調査の実験の SharedWorker と beacon の帰属の結果を確かめる（`perfauth` の記録、なければ T3 の結合で）。

## 7. 受け入れ（AT-10）
- fixture: rotation のある 3 つの型（素朴な localStorage・素朴な cookie・locks）。帰属を見る画面（iframe・専用の Worker・SharedWorker・pagehide の beacon）。
- 3 つの型 × P=2: Run が COMPLETED、またはログインし直してから COMPLETED（し直し 2 回以下、し直しの後は P=1）。locks の型は失効 0。サーバに届いた読み取りでない要求は、サイトの refresh と許した送信だけ。
- 帰属: iframe・Worker はタブの Ledger。SharedWorker・beacon は Context の Ledger で厳しい側。
- 押下の期間中に別のタブ: B のタブ作成は待たされ、A のポップアップは止めて記録、B の読み取りでない要求は和で止めて記録。
- 1 つのタブの違反: Context を閉じた後にサーバへ要求が届かない。B の作業は捨てられ再開で読み直す。違反の証拠は残る。
- ゲート: サーバの記録で、BeakSight の文書の要求が refresh の飛んでいる間に届かない。
- 回帰: P=1 の audit-token-rotation・factory-session-key・cli-stop-resume が緑。P=1 と P=2 の意味の比べ（`run-meaning`、FRET と通知はページを外した集合）。
- 独立レビュー（Critical 0・Important 0）の要点: タブを 1 つずつ閉じる経路（DEF-038）、ポップアップの取り違え、どのタブか分からない要求、押下と hold の外れ・効かない、中継の共有、ゲートと halt の競争、状態の読み取りがサイトへ要求を出さないこと。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 T9 の結果と設計者の判断: pagehide の beacon は Playwright が page を引けるので、beacon の画面のタブの Ledger の通した送信に入る（7 章の「Context の Ledger」を「タブの Ledger（page が引けないものは Context の Ledger）」に改める。帰属がより細かいので可）。SharedWorker の読み取りはどのタブか分からない要求として厳しい側で届かない。押下の止めの和で別のタブの証拠に止めた記録が混ざった画面は 0/11。押下の期間中に別のタブを作る重なりは単体（T2・T4・DEF-319）で確かめ、結合では作らない（肥大化を避ける）。違反のときにほかの作業が FAILED で残るのは設計と違うので DEF-320 で直す。DEF-319（閉じたタブの押下の行が残る）は直した。
