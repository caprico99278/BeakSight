# DEF-435 読み込みごとに変わる token の query を、URL の正規化と伏せ字で除く（設計書）

- 日付: 2026-12-08
- 状態: ユーザーの判断「よい」（2026-12-08）で設計に入った
- 拡張する文書: `src/core/secret-query-names.ts` の方針の一覧（CCX-4）、L14（`2026-11-09-beaksight-remove-limits-design.md` 6 の L14、表 A の N7）

## 1. 何が困るか

利用者の監査の待ち行列の記録で、同じ予約の画面が 3 回読まれていた。URL の query の 1 つ（名前は `<接頭辞>_token`、値は 64 文字の 16 進）が読み込みごとに変わるためである。

- `src/core/normalize-url.ts` の `isKeptQueryParameter` は、捨てる名前を方針 1（`isSecretUrlQueryParameterName`。区切りを除いた形の完全一致）で判定する。
- 接頭辞のある名前は一覧に当たらないので、query が残る。そのため、同じ画面が別のページになる。
- 値も、正規化した URL として記録と報告に残る。

## 2. 決めたこと

方針 1 の一覧と比べ方は変えない。URL の正規化と伏せ字のためだけに、狭い決まりを 1 つ足す。

### 2.1 新しい判定（`src/core/secret-query-names.ts` の方針 7）

- 語の一覧 `SECRET_URL_QUERY_NAME_TAIL_WORDS`: `token`、`jwt`、`sessionid`、`secret`、`password`、`passwd`、`apikey`、`signature`、`credential`、`credentials`。
- 判定 `isSecretUrlQueryName(name)` は、次のどちらかで真になる。
  1. 方針 1 に当たる（`isSecretUrlQueryParameterName`）。
  2. 名前を語に分け、終わりの語を後ろから 1 つ以上つないだ形が、上の一覧のどれかと同じである（`session-id` は `sessionid`、`api_key` は `apikey` として当たる）。
- 語の分け方: percent-encode と `+` を戻し、区切り（`-`、`_`、`.`、空白）と、小文字の後の大文字（camelCase）で分けて、小文字にする。語が 2 つ以上あるときだけ 2. を見る（1 語なら 1. だけで決まる）。
- 区切りのない名前（`batoken` のような形）は当たらない。これは残る限界として書く。

一覧に入れない語と、その理由:

- `code`、`state`、`key`、`pass`、`auth`、`ticket`、`sig`、`otp`、`nonce`、`session`、`sid`: `product_code`、`sort_key`、`page_state`、`class_session` のように、画面を分ける正当な query の名前の最後の語になりやすい。
- これらを捨てると、別の画面を 1 つにまとめ、読まないページが出る。

### 2.2 使う所（URL を扱う所だけ）

方針 1 の代わりに `isSecretUrlQueryName` を使う所:

- `src/core/normalize-url.ts` の `isKeptQueryParameter`（捨てる名前）。
- `src/safety/redact.ts` の `redactUrlSecrets`（記録と報告の URL の伏せ字）。
- `src/discovery/state-keys.ts` の状態の鍵の前の伏せ字。
- `src/orchestration/authenticated-run.ts` の、選んでよくない `allowedQueryParameters` の名前の確かめ。正規化で捨てる名前と同じにする。
- `src/control/ui-server-log.ts` の、ログの文の伏せ字。伏せるだけなので、広げても止めることは増えない。
- `src/core/secret-like-text.ts` の、文の中の秘密に見える値の判定。これは、利用者が書く参照の文と、記録に残す文に資格情報を入れないための拒む判定である。`<語>_token=値` の形を含む文は、今後は拒む。サイトの判定（点検の結果）には関わらないので、「判定できない」は増えない。

方針 1 のままにする所（変えない）:

- フォーム、READ の確かめ、承認、検索の確かめ、データの規則、API の書き込みの本文、ワーカーの約束（`worker-protocol.ts`）、管理画面の候補の欄。
- `src/safety/request-policy.ts` の `urlCarriesCredential`（通知を閉じる間の止め）。
- 理由: これらは拒む・止める判定である。広げると、「判定できない」と止める判断が増える。今回の困りごと（URL の数と記録の値）には関わらない。

## 3. 受け入れ条件

1. 引数の名前が `<語>_token` で値だけが違う 2 つの URL は、正規化で同じ URL になる。正規化した URL に、その引数は残らない。
2. `redactUrlSecrets` は、`<語>_token`・`<語>Token`・`<語>-session-id`・`<語>_password` の値を伏せる。
3. `product_code`、`sort_key`、`page_state`、`class_session`、`keyword`、`author`、`page` は、正規化で残り、伏せ字もしない。
4. 方針 1 のままにする所の振る舞いは変わらない。とくに、`<語>_token` という名前のフォームの欄は、今までどおりの扱いになる（既存のテストが通る）。
5. 語の一覧は `secret-query-names.ts` にだけ書く（`tests/architecture/secret-name-policies.test.ts` の (a)）。

## 4. サイトへの負荷と記録

- 読む数は減る方向にだけ変わる（同じ画面を何度も読まない）。速さの上限と読み込みの間隔は変えない。
- 前の版で作った記録（再開の待ち行列）には、引数つきの URL が残っている。再開した Run では、前の URL の記録は今までどおり読み、新しく見つけた URL だけを新しい形で正規化する。前の記録は書き直さない。

## 5. 残る限界

- 区切りのない名前（`batoken`）と、一覧にない語で終わる名前は、今までどおり残る。
- 方針 1 のままにする所では、`<語>_token` の名前は秘密として扱わない（今までどおり）。

## 変更履歴

- 2026-12-08: 初版（DEF-435）。
- 2026-12-08: 実装者（D435）の報告で 2 点を直した。2.1 の比べ方を「終わりの語をつないだ形」に（受け入れ条件 2 の `<語>-session-id` を当てるため）。2.2 の `secret-like-text.ts` を、伏せ字でなく拒む判定と書き直した。
