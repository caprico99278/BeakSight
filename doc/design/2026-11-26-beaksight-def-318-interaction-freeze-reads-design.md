# BeakSight DEF-318 押した後の凍結の窓で、サイトの読み取りを止めない

- 日付: 2026-11-26
- 根拠: 調査担当の実機の実験（指示書 `DEF-318-investigation-brief.md`、127.0.0.1 の 2 つのサーバ、両方の Chromium）
- ユーザーの判断（2026-11-26）: 「止めない。ここまで何度も伝えたが治っていない。もう止めない寄りに寄せて」。既存の方針: サイトの自然な送信を止めない（削除だけ止める）。守りの重心は BeakSight 自身の操作を意図どおりに制御すること。

## 1. 原因（コードと実験の事実）
- 押した後の凍結の段で読み取りを通すかは `isFrozenReadAdmissible`（`src/safety/request-policy.ts`）の 1 か所。送り先が許可 Origin か承認したサービスの Origin のときだけ通す。公開の監査は承認したサービスの Origin が空なので、サイト自身の別の Origin への GET・HEAD が止まる。凍結の外では止めていない（`classifyStrictPassiveRequest` は ALLOW）。凍結の段だけが狭い（設計書 `2026-11-05-beaksight-discovery-coverage-design.md` 3.1 の「監査の段と同じ範囲」とも食い違う）。
- Isolated Interaction の Guard には事前確認（OPTIONS）を満たす口がなく、OPTIONS は送り先を問わず止まる。
- 止めた要求が 1 件でも Ledger にあると結果は必ず `SAFETY_FREEZE_BLOCKED`（`interactionFreezeEventRecorded`）。凍結は押す前に入るので、押下と関係のないサイトの定期の読み取りでもボタンが BLOCKED になる。
- 実験の 7 場面で確かめられたのは 2 場面。

## 2. 判断（案 (c): 読み取りを通し、止めた要求でも結果を止めの印にしない）
1. **Interaction の凍結の窓で、サイトの読み取りを通す**: Interaction の Guard（`admitFrozenReads` があり観察の口がない）で、`isFrozenReadAdmissible` の送り先の条件を「http(s) のどの Origin でもよい」に広げる。ほかの条件（URL に認証情報がない、危険な語と読まないパスに当たらない、DELETE の上書きでない、main frame の移動でない、サービスの Origin へ送らない Context の要求でない）は残す。資格情報の守り（`credentialCheckedDecision`）も今どおり。
2. **読み取りの事前確認を Guard が満たす**: 要求したい method が GET か HEAD で、本番の要求が同じ判定で通る事前確認は、凍結の外と同じく Guard が満たす（サーバへ送らない）。
3. **止めた要求を理由に結果を BLOCKED にしない**: 凍結で止めた要求があっても、観察できた変化で判定する（変化があれば VERIFIED、なければ今の NOT_VERIFIABLE の理由）。止めた要求は今どおり Ledger に記録し、報告では「押した後に止めた送信」として数える。BLOCKED_BY_SAFETY（`SAFETY_FREEZE_BLOCKED`）は、押下の効き目そのものを止めた場合（main frame の移動・ポップアップ・ダウンロード・外部スキームへの移動・凍結の後の frame の判定の失敗）と `OWNER_CLOSE_SAFETY_FAILURE` だけに残す。凍結で止めた読み取り（GET・HEAD）、読み取りでない要求（押下と関係のない beacon の POST など）、WebSocket の張り直しは、止めて記録するが結果の印にしない（2026-11-26 設計者が改めた。ユーザーの「止めない寄りに」）。
4. 通した読み取りは数として記録に残す（記録されない要求を作らない。1 件ずつの記録が要るかは今の凍結の後の記録と同じ扱い）。
5. **変えないもの**: 読み取りでない要求（BeakSight の押下が起こす書き込み）は今どおり止める。削除は止める。操作のさがしの凍結（目印を運ぶ GET を通す設計）は広げない。新しい秒の値は足さない。

## 2.1 ユーザーの判断（2026-11-26、続き）
- 言葉: 「同一サイトの別のページへの移動・同一サイトの新しい窓が開くこと は問題ない。ファイルのダウンロード・電話やメールのアプリが開くこと は止めていい」。
- 設計者の解釈: Interaction の押した後の窓で、許可 Origin（同一サイト）への main frame の移動と、許可 Origin の新しい窓（ポップアップ）は止めない（Guard の下で通し、移動の先・開いた窓の URL を記録し、観察の結果に使う。開いた窓の中の送信は今の Guard の決まりのまま。読み取りでない要求は止める）。許可 Origin の外への移動・窓は今どおり止める。ダウンロードと外部スキーム（電話・メールなど）は止める。結果の印 `SAFETY_FREEZE_BLOCKED` に残すのは、止めたダウンロード・外部スキーム・許可 Origin の外への移動と窓・凍結の後の frame の判定の失敗と `OWNER_CLOSE_SAFETY_FAILURE`。

## 2.2 設計者の判断（2026-11-26、実装の Blocker への答え）
- **同一サイトへの main frame の移動**: Interaction の Guard で、許可 Origin への main frame の GET（リダイレクトの各段も同じ判定、危険な語・読まないパスは止める）を通す。押下が移動を起こしたら、その時点で観察を終え（移った後の文書で読み取りの観察をしない）、結果は VERIFIED、変化の種類に新しい値 `NAVIGATED_SAME_SITE`（schema の enum と表示のカタログに足す。表示面のコードは変えない）、移動の先の URL は今の `postInteractionUrl` と辺の扱い（frontier には今の決まり以上に広げない）。
- **同一サイトの新しい窓**: 凍結の後の窓に Guard を付ける作り直し（DEF-036 の閉じ方の見直し）は今回しない。押下が許可 Origin の新しい窓を開こうとしたら、その URL を記録して結果は VERIFIED、変化の種類 `POPUP_SAME_SITE`。窓の中身は読み込まずに今の決まりで閉じる（中の送信は今どおり route の層が止める。サイトの書き込みは起きない）。結果の印 `SAFETY_FREEZE_BLOCKED` にはしない。窓の中身まで確かめる必要が出たら、ユーザーに諮って DEF-036 を見直す。
- 許可 Origin の外への移動・窓、ダウンロード、外部スキームは止めて `SAFETY_FREEZE_BLOCKED`。

## 3. 受け入れ
- 調査の実験の 7 場面を結合（両方の Chromium）にし、VERIFIED が 6/7 以上（事前確認つきの場面も）。ログアウトの GET は届かない。読み取りでない要求・削除はサーバへ届かない。
- 単体: 別の Origin の GET・HEAD が凍結で通る、読み取りの事前確認を満たす、読み取りでない事前確認は止める、止めた要求があっても変化で判定する。
- 独立レビュー（安全）で Critical 0・Important 0。

## 4. 既知の限界（独立レビュー REV-INTERACTION-FREEZE の Minor）
- 押下が空の窓（about:blank など）を開き、後から同一サイトの URL へ移す形は、窓を開いた時点で許可 Origin の窓と見分けられないので、止めて `SAFETY_FREEZE_BLOCKED`。窓の中の送信はサイトへ届かない。確かめる必要が出たら DEF-036 の閉じ方の見直しとあわせてユーザーに諮る。
- 同一サイトの別の画面への移動は、移った文書の domcontentloaded の時点で観察を終えて VERIFIED（`navigatedSameSite`）。移った先の応答の状態（404 など）や中身の正しさは確かめない（中身の点検は巡回の段に任せる）。
- DEF-317 の使い回しの鍵（候補の ID）はクリックの処理を含まない。見た目と構造が同じで処理だけ違う候補は前の画面の結果を使い回す（その画面の「押した後に止めた送信」は出ない。届く要求は 0）。使い回しの記録には `frozenReadRequests` も写さない。
- fix round 1: 通した凍結の読み取りの数を Interaction の Evidence の `frozenReadRequests` に残す。凍結の読み取りは method の上書きのヘッダ（`X-HTTP-Method-Override`・`X-HTTP-Method`・`X-Method-Override`）が GET・HEAD 以外の値なら止める（`isNonReadHeaderOverride`。凍結の外は変えない。操作さがしの凍結と通知の押下の期間でも同じく締まる）。

## 設計変更履歴
- 2026-11-26 新規。
- 2026-11-26 独立レビューの結果と fix round 1（4 章）。
