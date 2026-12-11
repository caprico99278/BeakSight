# BeakSight PERF-05 ページの中の並列（判断: 直列のまま・帰属と性能の確かめ）

- 日付: 2026-11-26
- 上位文書: `2026-11-25-beaksight-parallel-audit-roadmap.md`（PERF-05）、`2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md`（4 章の測定）、`2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md`
- 根拠: 設計の下書き担当の調べ（指示書 `PERF-05-design-brief.md`、コードの事実）と、設計者が PERF-04 の生の記録（DTIME の `atMs`・`lane`）から数えたレーンの空き
- 状態: 設計者が判断した（ロードマップの Exit Gate「独立性を証明できない処理は直列のままでよいが、理由を報告する」に沿う）

## 1. 判断
- **ページの中の処理はすべて直列のまま**（案 0）。ページの中の並列の口・借用の枠は作らない。
- 代わりに、ページ単位の並列のもとでの帰属（Desktop／Mobile・幅・画像・状態 ID）を比べの部品と結合で固定し、性能の指標（performance）がページ単位の並列で変わるかを確かめる。

## 2. 理由（測った事実と推測を分ける）
- **利益の上限が小さい（事実）**: 共通の枠の中では、ページの中の子は空いた枠しか使えない。PERF-04 の記録で、どのレーンも作業を持たない時間はレーンあたり平均 P=2 で 22 s（所要 917 s の 2.4%）、P=4 で 56 s（615 s の 9.1%）。これが子の作業で取り戻せる時間の上限（設計者の集計。作業の始まりは各ページの最初の記録、終わりは `PAGE_WORK` から確定待ちを引いた時刻）。
- **P=4 は目標をすでに達成し、pacer と CPU で頭打ちに近い（事実＋推測）**: 下限 322 s に対し 615 s、間隔の待ち 167 s、段の合計 +32%（CPU の取り合いと推測。CPU は未測定）。並列をさらに足すと遅くなる見込み。
- **本来の対象のサイトでは利益 0（事実）**: 認証付きの Run は P=1。DEF-191 で、サービスの Origin へ送れる Context は同時に 1 つなので、ページの中で 2 つの Context を同時に使えない。認証付きは Interaction を行わない（`authenticated-run.ts` が `interactions: false`）。
- **速さが要るときは P を上げるほうが簡単で効く**（PERF-09 で既定の P を決める）。
- 確定を待つ窓 W は P のまま（P=2 の空きが 2.4% なので、W を広げても得られるのは最大でその範囲）。

## 3. ページの中の依存と適格（下書きの 2・3 章の要約）
| 処理 | 判定 | 理由 |
|---|---|---|
| 同じ Page の段（settling・scroll・dom・layout・axe・画像・recheck・フォーカス・FRET） | 直列 | 同じ Page を同時に操作する。scroll・フォーカス・窓が証拠の状態を変える |
| 幅の走査の resize 列・最小幅の読み直し・不一致の読み直しと捨て | 直列（不可分） | 同じ文書の依存操作（ロードマップ 5.3）。幅ごとの Context は読み込みを増やす |
| FRET の押下・窓・閉鎖・hold | 直列 | 同じ文書と Context の状態に依存 |
| Interaction の候補どうし・入れ子の開いた状態 | 直列 | 予約は先取り、不調で残りを始めない、上限は index、親の押す順に依存、候補ごとに移動 1 回で pacer が律速 |
| Desktop と Mobile | 直列 | DUP の決め・Desktop の候補一覧・再試行の判断・違反の後に始めない決まりを待つ |
| Desktop の幅の走査と Mobile | 直列（候補だったが採らない） | 利益の上限が小さい（2 章）。走査の中の違反の後に Mobile が始まっている異常の経路の違い、Context の状態の受け継ぎの順の違いが出る。認証付きでは不可 |
| 性能の指標 | 直列。並列の影響を 4 章の S3 で確かめる | ほかのレーンの負荷で値が変わりうる |

## 4. 実装の分け方
| # | 内容 | 変えるファイル | RED |
|---|---|---|---|
| S1 | 比べの部品を細かくする（Evidence の数を種類 × viewport × 幅ごと、画像の相対パスの集合（Origin・ID を除く）、各 Evidence の `capture.stateId` が自分の viewport の状態か、幅の走査の幅の列と STRESS_WIDTH の `widths`） | `tests/helpers/run-meaning.ts`・`tests/unit/run-meaning.test.ts` | viewport か幅だけが違う 2 つの Run の違いが今は 0 → 違いとして出る |
| S2 | ページ単位の並列のもとで帰属を固定（AT-14・AT-25） | `fixtures/site/perf-parallel/`（既存の `stress-resize-css.html`・`stress-resize-js-load.html` へのリンク）・`tests/integration/parallel-page-audit.test.ts` | P=1 と P=2 で S1 の比べが一致。2 画面の文書の読み込みが P=1 と同じ回数 |
| S3 | 性能の指標の確かめ（手動。どの組にも入れない） | `tests/perf/` の入口に performance を入れた形 | P=1 と P=2 で、性能の Evidence の帰属と理由が一致。値の差は報告（合否にしない） |
- S3 で値が並列で大きく変わると分かったら、ロードマップ 9 章の「排他的な計測区間に残す」の形をユーザーに諮る（新しい秒の値を足す案は出さない）。

## 5. Exit Gate
- 全 viewport・幅・必要な操作の実行が保たれ、画像・指摘・理由が混ざらない（S1・S2 で P=1 と P=2 が一致）。
- 性能の計測の品質: S3 の結果を数で示す。帰属と理由が一致すること。
- 直列のままにした処理と理由: 3 章。

## 6. 結果（2026-11-26）
- S1: 比べの部品の Evidence の数を種類 × viewport × 幅 × 状態の印（own／other／-）ごとにし、画像の相対パスの集合（ページ ID は伏せる）と幅の列（layout の stressSweep、STRESS_WIDTH の width・widths）を足した。RED（viewport だけ違う Run の違いが 0）→ GREEN。
- S2: perf-parallel に幅の走査の 2 画面を足した（17 画面）。P=1 と P=2 の意味の違い 0、2 画面の文書の読み込みの回数も同じ。既定の Chromium 303 s・CLI の Chromium 325 s で合格（上限 400 s の中）。
- S3（手動、既定の Chromium、17 画面、performance 入り）: 所要 P=1 181 s → P=2 126 s。性能の Evidence 22 行の帰属（viewport・状態 ID）と理由は一致、PARTIAL 0。差の中央値は LCP −2 ms・TTFB −0.7 ms・observedForMs −3 ms、差の絶対値の最大 109 ms（観察の長さ）。ページ単位の並列で値が大きく変わる様子はない（ループバックの fixture の事実。実サイトの揺れは未確認）。排他の計測区間の案は諮らない。
- 設計者の再実行: tsc（root・apps/local-ui）0、architecture と関係する単体 61 ファイル 622 件合格。`src/` の変更なし。
- 未実行: S3 の CLI の Chromium と 200 画面での performance 入り。
- **PERF-05 の Exit Gate: PASS**（実行・画像・指摘・理由が混ざらない、性能の帰属と理由が一致、直列のままの理由は 3 章）。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 結果（6 章）を足した。
