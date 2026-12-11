# BeakSight DEF-317 同じ Interaction の候補を、ページごとに読み込み直して確かめ直さない

- 日付: 2026-11-26
- 根拠: 公開のサイトの試しの Run（間隔 10 秒、PASS_EXCEPT_DELETE、ログインなし）の checkpoint の記録（設計者の集計。サイト名は伏せる）
- ユーザーの判断（2026-11-26）: 「その直し方で進めて」（前のページで確かめた同じボタンは、次のページで確かめ直さない）

## 1. 事実
- 19 画面を終えた時点で約 137 分。8〜17 画面目は 1 画面 6〜9 分で、Interaction の候補が 1 画面 54〜62 件、そのうち前の画面と同じ候補（`candidateId` とビューポートが同じ）が 39〜50 件、同じ候補で読み込み直したものが 21〜32 件。
- 候補の ID（`identityFor`）は tagName・role・accessibleName・textFingerprint・ariaControls・formAssociated・formMethod・formAction・href・hrefKind・download・type から作り、画面の path を含まない。同じ ID は、属性の上で同じボタン（共通の枠のメニュー・ヘッダーなど）。
- 操作のさがしには共通の枠を Run で 1 回だけ押す決まり（SLK-1）があるが、点検の段の Interaction にはない。

## 2. 判断
- 点検の段の Interaction で、**同じ Run・同じビューポートで、前の画面ですでに確かめた候補（同じ `candidateId`）は、読み込み直さず、pacer の許可も取らない**。結果は、最初に確かめた画面の Evidence を参照する印つきで記録する。
- Run で 1 回の判定と記録は `RunAuditMemory`（`WorkClaims`）の予約で行う（`claim` は同期、確定の口で `confirm`、DUP の作り直しで `release`）。並列（P≥2）でも論理の順で最初の画面が持ち主（PERF-03 の FRET・通知と同じ扱い）。
- 前もって決まる候補（DEF-314 の `PASSIVE_DECIDED_REJECTION_REASONS`）は今のまま（読み込み直さないので、この決まりの対象外でよい）。
- 入れ子の開いた状態の中の候補は、押す順の列（`pressTrail`）も同じときだけ同じとみなす。
- 最初の確かめが未完了（`NOT_VERIFIABLE` の一時的な理由・不調・切れなど）だった候補は、後の画面で確かめ直してよい（確かめた結果が決まったものだけを使い回す）。どの結果を「決まった」とするかは、実装者が今の結果の種類から一覧にして報告する。
- 記録の形: `interaction` の Evidence に、使い回した印と最初の画面の Evidence の ID（または page と候補）を持たせる。新しい理由の値を足すなら、表示のカタログ（日本語の文言）と schema も足す（表示面のコードは変えない。UI の SSOT の決まり）。
- 指摘の作り方（Rule）が、使い回した Evidence で二重に指摘を作らないこと。

## 3. 受け入れ
- 単体（偽の口）: 2 つの画面に同じ候補があるとき、2 つ目では読み込み直し 0・pacer の許可 0・使い回しの印つきの結果。未完了だった候補は 2 つ目で確かめ直す。開いた状態の中は `pressTrail` が違えば別。P=2 で論理の順の最初の画面が持ち主。DUP の作り直しで release。
- 結合（ブラウザ 1 本、既定の Chromium）: 共通のメニューを持つ 2〜3 画面の fixture で、2 画面目以降の Interaction の隔離の Context の数が減り、指摘が二重にならない。

## 4. 結果と設計者の判断（2026-11-26）
- 使い回すのは確定した前の画面の記録だけ。決まった結果の一覧 `REUSABLE_INTERACTION_REASONS`（VERIFIED の `OBSERVABLE_STATE_CHANGED`、REJECTED_UNSAFE の候補の ID に入る属性か名前で決まる理由、NOT_VERIFIABLE の `NO_OBSERVABLE_CHANGE`・`RETAINED_IDENTITY_LOST`）かつ閉じる処理に理由がなく違反がないとき。`DISABLED`・`NOT_VISIBLE`・`TARGET_COVERED_BY_OTHER`・未完了・安全の止め・不調は使い回さない。操作の後の URL が辺になる結果と、開いた状態の監査が PARTIAL の結果も使い回さない。
- 使い回した画面では、その候補で開いた状態の監査と入れ子の候補を確かめない（前の画面で同じ候補の開いた状態を確かめている。設計者が採った）。
- 参照の印 `InteractionEvidence.reusedFrom: { pageId, evidenceId }`。表示面・カタログは変えない。Safety の記録を足さないので指摘は二重にならない。
- 確かめ: 単体（RED → GREEN）、結合 `tests/integration/interaction-once-per-run.test.ts`（既定の Chromium、fixture `fixtures/site/shared-menu/`）。未実行: `parallel-page-audit`（P=1 と P=2 の比べ）と CLI の Chromium は、次の結合の回でまとめて流す。

## 5. 並列での使い回し（DEF-325 への設計者の判断、2026-11-26）
- 事実: 使い回すのが確定した前の画面の記録だけなので、P≥2 で前の画面が確定する前（残りの段を進めている間）に同じ候補へ着いた後の画面は自分で確かめ、開いた状態の監査と入れ子も走る。perf200 の P=2 で読み込み +5 回、Evidence と画像が増える（指摘の集合は同じ）。DUP の作り直しではない。
- 判断（案 B ＋ 狭い案 A）:
  - **論理の順で前の作業が記録した決まった結果は、まだ確定していなくても使い回す**（PERF-02・03 の DUP の案 C と同じ「見込みで進め、確定のときに照らす」）。確定のときに、参照した記録の持ち主の作業が release されていた（DUP の作り直し・DROP）なら、使い回した作業も照らし違いとして作り直す（1 ページに 1 回まで。今の `RETRY` の道）。
  - それでも二つの画面がほぼ同時に同じ候補へ着いたとき（前の作業がまだ記録していない）は、今どおり両方が確かめる。この残りの違いは、比べの部品 `run-meaning` で狭く扱う: 「片方の Run が `reusedFrom`、もう片方が自分で確かめた」候補の、開いた状態の Evidence・入れ子・Safety の snapshot の数と画像の path だけを比べから外す。主の候補の結果の理由と指摘の集合は比べ続ける。
  - PERF-04・09 の受け入れの「意味の違い 0」は「上の狭い例外のほか違い 0」に改める。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 結果と判断（4 章）。
- 2026-11-26 DEF-324 と 2 回目のレビューの直し: 読み込みで移った画面（302 の先など）も使い回す。移った先の辺は Passive の読み込みの最終の URL（各ビューポートの `finalUrl`、読み込みが OK のときだけ、判定は `interactionEdgeOf`、同じ URL は 1 本）から作る（`auditPageOutcomeOf` の `loadMovedEdgesOf`）。副作用で LIGHT・SAME の 302 の先も点検される（網羅が増える方向。設計者が採った）。
