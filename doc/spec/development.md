# 開発者向け

BeakSight を開発する人のための、npm のスクリプト、ローカルでの検証の手順、Git に載せない語の検査、アーカイブのスクリプトです。

[README に戻る](../../README.md)・[仕様の索引](README.md)

## npm のスクリプト

| コマンド | 内容 |
| --- | --- |
| `npm run build` | 監査の本体を、新しい版のフォルダ `builds/<版>/` に作り、今の版（`builds/current.json`）にします。管理画面のサーバや監査が動いている間に流してもよいです（動いているものは、始めた版を使い続けます。「[版ごとの組み立て](#版ごとの組み立て)」）。 |
| `npm run typecheck` | 型チェックだけを行います（ファイルは出力しません）。 |
| `npm test` | ルートのテスト（`tests/` の unit・integration・heavy の project）を、既定の Chromium で 1 回ずつ実行します。画面のテストと CLI の回は含みません。 |
| `npm run test:fast` | 単体の系（`tests/unit`、`tests/component`、`tests/architecture`）を実行します（「[テストの組](#テストの組)」）。 |
| `npm run test:integration` | 結合のテストのうち、重い組でないものを実行します。 |
| `npm run test:heavy` | 結合のテストのうち、重い組を実行します。 |
| `npm run test:safety` | 安全の一覧を既定の Chromium で実行し、続けて CLI の回の一覧を CLI の Chromium で実行します。 |
| `npm run test:preship` | 出す前の組を実行します。速い組の全部（unit・unit-isolated の project）、安全の一覧の回（`SAFETY_DEFAULT_RUN` を既定の Chromium で）、安全の CLI の回（`CLI_CHROMIUM_TEST_FILES` を CLI の Chromium で）、本番のビルドの 7 本（`SLOW_BUILT_PRODUCT_TEST_FILES`）を順に流します。Chromium を起こす 3 回は、ファイルを 1 本ずつ流します。先に `build`・`build:ui` をしなくてかまいません。 |
| `npm run test:full` | 全部の組（ルートの全部と CLI の回、画面のテスト）を順に実行します（`build` と `build:ui` の後）。CLI の回は、ルートの回の中で結合と同じ並列の枠で流します。 |
| `npm run verify` | `typecheck`、`build`、`build:ui`、`typecheck:ui`、`test:full` を順に実行します（全部を確かめます）。 |
| `npm run build:ui` | 管理画面を、同じ形でビルドします（`apps/local-ui/builds/<版>/`）。 |
| `npm run typecheck:ui` | 管理画面のコードの型チェックを行います。最初に、経路の型のファイル（`apps/local-ui/src/routeTree.gen.ts`。Git の外）だけを作ります（`tools/build/generate-route-tree.mjs`。Vite の設定を解決して TanStack Start の生成を動かします。`build:ui` と同じ中身で、画面のビルドはしません）。`npm ci` の直後でも単独で流せます。 |
| `npm run test:ui` | 管理画面とそのサーバのテスト（`apps/local-ui/tests/`）を実行します（`build:ui` と `build` の後。どちらも、今の版を使います）。 |
| `npm run verify:ui` | `build:ui`、`typecheck:ui`、`test:ui` を順に実行します。 |
| `npm run verify:all` | `verify` と同じです（全部を確かめます）。 |
| `npm run check:commit` | ブラウザを使わない速い検査の全部（`typecheck`、`typecheck:ui`、`test:fast`、画面のテストのうちブラウザもビルドも使わないもの）を順に流します。コミットのフックも流します（「[コミットの前の検査](#コミットの前の検査)」）。 |
| `npm run ui` | 監査の本体（`build`。画面から動かす監査のワーカー）と管理画面（`build:ui`）を、今のソースからビルド済みでなければビルドしてから、管理画面を起動します（「[起動のときのビルドの省略](#起動のときのビルドの省略)」「[管理画面（ローカル）](local-ui.md)」）。`npm run ui -- --port 4400` で port を指定できます。 |
| `npm run ui:dev` | 管理画面の開発のサーバを起動します。 |
| `npm run setup:local` | ビルドしてから、管理データ（`local-data/beaksight-control.sqlite`）を準備します。何回実行してもよいです（「[管理データの準備](local-setup.md)」）。 |

## 版ごとの組み立て

- `npm run build` と `npm run build:ui` は、出力を毎回新しいフォルダに作り終えてから、版の名前（出力の中身の SHA-256）に変えます。同じソースを同じ置き場所でビルドすれば同じ版になり、前の版をそのまま使います。途中で失敗しても、今の版は変わりません。
- 動いている管理画面のサーバは、起動のときの版（画面と監査のワーカー）を使い続けます。新しい版は、管理画面を起動し直すと使われます。動いている CLI の監査も、始めた版を最後まで使います。監査のワーカーだけは、次の「入れ替えてよい」の印の付いた版に、起動し直さずに替わります。
- `npm run build -- --swappable` は、その版に「動いている版から入れ替えてよい」の印を付けます（`builds/current.json` の `swappableFrom`）。付けるのは、保存の形・指摘の決まり・巡回の範囲などの意味が変わらない変更だけにしてください。管理画面から新しく始める作業は、印があり、保存の schema・指摘の決まり・ワーカーとの契約・依存の digest が、動いている版・新しい版・管理画面の版で同じときだけ、新しい版のワーカーで始まります。どれかを満たさなければ、今までの版で始まり、理由が管理画面のサーバのコンソールに 1 回だけ出ます。digest の対象は、`schemas/`・`src/audit/`・`src/config/`・`src/control/worker-protocol.ts`・`src/orchestration/run-checkpoint.ts`・`package.json`・`package-lock.json` です。管理画面の束（`npm run build:ui`）も同じ対象で求めるので、これらを変えたときは管理画面の起動し直しが要ります。
- 動いている作業のうち、ログインなしの点検（まとめて実行の点検の段を含みます）は、同じ条件を満たすと、画面の区切りで新しい版に替わります（「[点検の途中の版の入れ替え](resume.md#点検の途中の版の入れ替え)」）。ほかの作業は、始めた版のままです。
- 新しい版のワーカーが準備を終える前に倒れたときは、同じ作業を、動いていた版で 1 回だけ起こし直します。倒れた版は、管理画面を起動し直すまで使いません。管理画面が使い始めた版は、管理画面を終えるまで消えません。開発のサーバ（`npm run ui:dev`）は、起動のときの版のまま替わりません。
- 使われていない古い版は、次のビルドの終わりに消えます。動いているものが使っている版と、消せない版は残ります。`builds/` を手で消すときは、管理画面と監査を止めてからにしてください。
- `dist/cli/index.js` と `dist/control/setup-local.js` は、今の版の同じ入口を読むだけの入口です（タスク スケジューラなどに登録したコマンドは、そのまま使えます）。`dist/` と `apps/local-ui/dist/` に残った、前の形のビルドの出力のほかのファイルは使いません。

### 起動のときのビルドの省略

- `npm run ui`（`BeakSight.cmd`・`beaksight.sh` も同じ）は、監査の本体と管理画面のそれぞれで、今のソースからビルドした版が今の版で、壊れていなければ、ビルドしません。1 つでも確かめられなければビルドします。`npm run build` と `npm run build:ui` は、いつもビルドします。
- 確かめるのは、ビルドの入力の SHA-256 が記録（`builds/build-inputs.json`、`apps/local-ui/builds/build-inputs.json`）と同じこと、記録の版が今の版（`current.json`）と同じこと、版の中身が版の名前と合うこと、`dist/` の入口が正しいこと（監査の本体だけ）です。
- 監査の本体の入力は、`src/`・`schemas/`・`tsconfig*.json`・`package.json`・`package-lock.json`・`node_modules/.package-lock.json`（入っている依存の記録）・`tools/build/` と、Node.js の版、リポジトリの場所です。管理画面の入力は、これに加えて `apps/local-ui/` の全部です（`builds/`・`dist/`・`node_modules/`・`tests/`・`vitest.config.ts` と、ビルドが作る `src/routeTree.gen.ts` を除く）。
- 入力は、ビルドの前後の 2 回求め、同じときだけ記録します（途中で変わった・読めないときは記録せず、次の起動でビルドします）。記録を消せば、次の起動でビルドします。
- 環境変数と、`node_modules/` の中のファイルを手で直したことは見分けません。そのときは `npm run build` と `npm run build:ui` を実行してください。
- 省いたときは、版・「入れ替えてよい」の印・使用中の印・古い版の片付けは、何も変わりません。

## ローカルでの検証の手順

1. Chromium を入れます（初回だけ）: `npx playwright install chromium`
2. 全体を確かめます: `npm run verify`
3. fixture の全体の監査を確かめます:

```bash
npx vitest run tests/integration/control-audit-jobs-worker.test.ts
```

fixture の全体の監査のテスト（このファイルの最初の場面）は、次のことを行います。

- テスト用の fixture のサイト（`fixtures/site/full-crawl/`）を、ローカルのサーバで動かします。
- 画面と同じジョブの管理から、ビルドしたワーカーを別のプロセスで起動し、headless で最後まで監査します。
- 既定の設定で、Run が `COMPLETE` になることを確かめます。わざと壊した箇所ごとに期待した Finding が出ること、安全の不変条件の違反がないこと、サーバに届いたリクエストが `GET` と `HEAD` だけであることも確かめます。

テストは、Chromium を headless だけで起動します。実在の外部のサイトにはアクセスしません。

## テストの組

テストは、流す時に合わせて組に分けています。どのファイルがどの組かは、`tests/suites.ts` にだけ書いています（Vitest の設定と、組を流す部品 `tests/run-suite.mjs` は、そこから読みます）。ファイルを足したり分けたりしたときは、`tests/suites.ts` を直します。一覧のファイルが実在すること、一覧が重ならないこと、`tests/` のテストのファイルがどれも Vitest の project のちょうど 1 つに入ることは、Architecture Gate（`tests/architecture/test-suites.test.ts`）が確かめます。

| 組 | 中身 | いつ流すか |
| --- | --- | --- |
| `test:fast` | 単体の系（unit と unit-isolated の project: `tests/unit`、`tests/component`、`tests/architecture`） | いつも（変更のたび） |
| `test:safety` | 安全の一覧（`SAFETY_TEST_FILES`。Guard・Context・中継・ブラウザ自身の通信の検査など 32 ファイル）を既定の Chromium で流し、続けて CLI の回の一覧（`CLI_CHROMIUM_TEST_FILES`）を CLI の Chromium で流します。2 つの Chromium の組は、両方の Chromium に広げます | 安全に関わる変更のとき |
| `test:preship` | 速い組の全部、安全の一覧の回、安全の CLI の回、本番のビルドの 7 本を順に流します。Chromium を起こす 3 回は `--no-file-parallelism` でファイルを 1 本ずつ流します（約 25 分。2026-12-05 の測り。速い組 1 分 50 秒・安全の一覧 10 分・CLI の回 4 分・本番のビルド 9 分） | 版を作るたび（本番の監査と同じ端末で流せる） |
| `test:integration` | 結合（`tests/integration`）のうち、重い組でないもの（integration の project） | 変えた所に関係するものを、ファイルを指定して流す |
| `test:heavy` | 結合のうち、重い組（`HEAVY_TEST_FILES`。heavy の project） | 全部の組の中で |
| `test:ui` | 画面とそのサーバのテスト（`apps/local-ui/tests/`。3 つのファイルを同時に流します） | 全部の組の中で。画面を変えたときは関係するファイルだけ |
| `test:full` | ルートの全部（unit・integration・heavy の project を既定の Chromium で 1 回ずつ。CLI の回の一覧は、同じ回の `cli` の project で CLI の Chromium でも 1 回。結合と同じ並列の枠）、`test:ui` を順に流します。どの回も、回数を重ねるテストを全部の回数で流します（`BEAKSIGHT_TEST_TIER=full`）。2 つの Chromium の組は、CLI の起動の設定の 1 つだけです | Task の区切り（`verify`・`verify:all` から） |

- 重い組の目安は、組み直しの前の測り（2026-10-24。15 並列の混雑の下）で、1 ファイルの時間（フックを含む）が 60 秒以上の結合のファイルです。安全の一覧のファイルは、重くても安全の組に入れます（重い組には入れません）。
- CLI の回の一覧は、安全の一覧のうち、テストの既定の Chromium で流すテストを、同じファイルの中で CLI の Chromium でも流していないものだけです。ほかの安全のファイルは、ファイルの中で両方の Chromium を流しているか、環境変数を読みません。
- 単体の系は、続けて流すファイルの間でモジュールを共有します（unit の project。`isolate: false`）。`vi.mock`・`vi.doMock` でモジュールを差し替えるファイルと、テストの Chromium を起こすファイルだけは、ファイルごとに別のプロセスで流します（unit-isolated の project。一覧は `tests/suites.ts` の `UNIT_ISOLATED_TEST_FILES`。条件との一致は Architecture Gate が確かめます）。
- ルートの Vitest は、unit と unit-isolated の project を先に流し、そのあとに integration と heavy の project を一緒に流します（`sequence.groupOrder`）。単体の時間の検査と、ブラウザを使う結合が CPU を取り合わないようにするためです。結合の並列の数は `vitest.config.ts` の `INTEGRATION_MAX_WORKERS`（今は 6）です。
- 画面のテストは、`apps/local-ui/vitest.config.ts` の `UI_MAX_WORKERS`（今は 3）の数のファイルを同時に流します。どのファイルも、一時の root（管理データ、画面のサーバのロック、出力）をファイルごとに OS の一時のフォルダに作り、port は空きのもの（127.0.0.1 の 0 で得たもの）を使い、process の残りは自分が起動した画面のサーバの子孫だけを数えます。画面のテストを足すときも、この形にします（リポジトリの `local-data/`・`node_modules/.vite`・製品の既定の port 4317 を使いません）。
- 1 つのファイルだけを流すときは、組を選ばずに `npx vitest run <ファイル>` を使います（`--project` を付けると、その project に入っていないファイルは流れません）。
- `test:safety`・`test:full`・`test:preship` は、途中の回が失敗しても残りの回を流し、終わりに回ごとの結果を出します。どれかが失敗すれば、終了コードは 1 です。中断（Ctrl+C）の後は、次の回を始めません。
- `test:safety`・`test:full`・`test:preship` の後ろに付けた引数（`npm run test:safety -- --reporter=json --outputFile=out.json` など）は、どの回の Vitest にも渡します。`--outputFile` のファイルは、回ごとに名前を分けます（`out.safety-default.json`、`out.safety-cli.json`、`out.root.json`、`out.ui.json`、`out.unit.json`、`out.built-product.json`）。
- 結合（integration）と重い組（heavy）の project は、並列の数（`maxWorkers`）を自分の設定に持つため、コマンドの `--maxWorkers=1` は届きません。ブラウザを同時に 1 本にしたいときは `--no-file-parallelism` を付けます（2026-12-05 Q42 の発見。vitest のソースを読んだ推測で、実際の並列の数は数えていません）。
- 同じ場面を何回もくり返して確かめるテスト（ロックの取り合い、ポップアップと閉じる処理の競合など）の回数は、`tests/helpers/test-rounds.ts` にだけ書いています（テストのファイルは `roundsOf` で読みます）。場面ごとに、ふだんの組の値と全部の組の値を持ちます。全部の組の値は、減らす前の回数です（安全の確かめの強さは、全部の組では変わりません）。ふだんの組の値は、競合の場面を少なくとも 1 回は通る数で、止めた証拠の確かめはふだんの組でも行います。全部の組の値は `test:full` のときだけ使います（ファイルを 1 つだけ全部の回数で流すときは、`BEAKSIGHT_TEST_TIER=full` を付けます）。
- 大きなテストのファイルは、並列で流せるように分けています。分けたファイルの本文と共通の補助は、テストでないモジュール（`*-cases.ts`）に 1 つだけ置き、分けたテストのファイルは、そこが公開する登録の関数を呼びます（`isolated-interaction-cases.ts` と、それを流す `isolated-interaction-*.test.ts`）。テストの名前は、分ける前と同じです。
- Chromium（Playwright）の版を上げるときは、`node tests/run-suite.mjs chromium-upgrade` を流します。Chromium の振る舞いに依る「誤って違反・失敗にしない」確かめ（`tests/suites.ts` の `CHROMIUM_UPGRADE_TEST_FILES`）と安全の一覧を、両方の Chromium で流します。この束は、区切りの遅い組では流しません。
- 一時のビルド（ビルドした CLI やワーカーを子の process で動かす結合のテストが使う）は、1 回の Vitest で 1 回だけ作り、結合のテストで共有します（`tests/helpers/shared-temporary-build.ts` の `useSharedTemporaryBuild`。integration と heavy の project の `globalSetup`）。テストだけの入口は、`buildEntryPath` で名前を分けて置きます。ビルドの中身を書き換えるテストと、ビルドのパスで自分の起動したプロセスを見分けるテストは、共有せずに `buildIntoTemporaryDirectory` で自分のビルドを使います。
- 時間の検査は、並行の混雑で揺れない測り方にしています。純粋な計算の速さ（Architecture Gate の 1 ファイル 1 秒の上限 `MAX_GATE_MS`、単体のテストの名前つきの上限）は、壁時計ではなく CPU の時間（`tests/architecture/source-scan.ts` の `startCpuStopwatch`）で、検査の本体の直前から測ります。単体の系に壁時計の経過（`performance.now() - started` の形）を新しく書かないことは、Architecture Gate（`tests/architecture/wall-clock-speed-checks.test.ts`。タイマーの待ちを測るテストは理由つきの除外）が確かめます。タイマーの待ちを確かめる単体のテストのうち、混雑で揺れたもの（DEF-149 のワーカーの生きている合図）は、偽のタイマー（`vi.useFakeTimers`）で進めます。結合のテストで、確かめる判定に関わらない本番の期限が混雑で切れるときは、名前つきの混雑の倍率（`tests/helpers/loaded-deadline.ts` の `LOADED_DEADLINE_FACTOR`）を掛けた期限を注入します（本番の値は変えません）。

### 変えたファイルに関係するテストだけを流す

`node tests/run-suite.mjs related` は、変えたファイルに関係するテストだけを流します。選んだテストは、速い組（直すたびに流す）と遅い組（区切りに流す）に分けます。

```bash
node tests/run-suite.mjs related --list                 # 速い組と遅い組の一覧を出すだけ（流さない）
node tests/run-suite.mjs related                        # 速い組を流す
node tests/run-suite.mjs related --slow                 # 遅い組を流す（CLI の回を含む。2 つの Chromium の組は CLI の起動の設定の 1 つだけ）
node tests/run-suite.mjs related --both-chromium        # 遅い組を、2 つの Chromium の組を両方に広げて流す
node tests/run-suite.mjs related --with-safety          # 安全の一覧を必ず足して、遅い組を両方の Chromium に広げて流す
node tests/run-suite.mjs related src/core/deadline.ts   # 変えたファイルを指定する
```

| 段 | 組 | 流し方 |
| --- | --- | --- |
| 直すたび | 速い組 | `related`（変えたファイルに関係する速い組だけ） |
| 束の区切り | 遅い組（1 つの Chromium） | `related --slow`（束で変えたファイルの和から 1 回選ぶ） |
| Guard・中継・Chromium の起動の部品を変えた束の区切り、Chromium（Playwright）の版を上げるとき | 遅い組（両方の Chromium） | `related --both-chromium` |
| 安全の不具合の束の区切り | 遅い組と安全の一覧（両方の Chromium） | `related --with-safety`（安全の一覧を必ず足し、2 つの Chromium の組を両方に広げる） |
| ロードマップの区切り | 全部 | `npm run verify:all`（承認の後に 1 回） |

- Chromium: ファイルの中で 2 つの Chromium（テストの既定の headless shell と、CLI の起動の設定）で同じ場面を流す組は、入口 `tests/helpers/chromium.ts` の `chromiumRunsOf`（と `BOTH_CHROMIUM_LAUNCHERS`）から受け取ります。遅い組と区切りでは、CLI の起動の設定（本番）の 1 つだけで流します。両方に広げるのは、`--both-chromium`・`--with-safety` と `test:safety` だけです。1 回だけ流す場面は、受け取った組の先頭の回で流します。組を入口に通すことは、Architecture Gate が確かめます。
- 安全の不具合を直す束では、`--with-safety`（安全の一覧と両方の Chromium）を使います。安全の不具合の RED と GREEN は、両方の Chromium で確かめます（直したファイルは `--both-chromium` で流します）。
- 組: 遅い組は `tests/suites.ts` の `SLOW_TEST_FILES` です（一時のビルドの本番を子の process で動かすテスト、画面のサーバを起こすテスト、CLI の Chromium を起こすテスト、1 ファイルが 2 分を超えたテストと、子の process で大きなヒープを測るテスト）。漏れの確かめの一覧（`BOTH_CHROMIUM_LEAK_CHECK_FILES`）は、その束で両方の Chromium に広げる一覧で、遅い組の一覧ではありません（載るファイルは、CLI の Chromium を起こすので遅い組に入ります）。ほかは速い組です（単体・部品・architecture、同じ process の中だけで済む 2 分以内の結合と画面のテスト）。CLI の回は遅い組の回です。一覧と構造の条件（`tests/architecture/test-group-criteria.ts`）が合うことは、Architecture Gate が確かめます。2 分を超えた結合を細くしたら、`SLOW_LONG_TEST_FILES` から外します。
- 変えたファイルは、引数で渡したファイルです。渡さなければ、Git の表示（`git diff --name-only HEAD` と、`git status --porcelain` の未追跡のファイル）から読みます。
- 台帳: 広く import される部品（`src/safety/redact.ts`・`src/core/contracts.ts`・`src/presentation/messages.ts` など）は、import をたどるとほぼ全部のテストが選ばれます。テストが子の process やパスの文字列で使う部品（伏せる語の検査 `tools/secret-terms/scan.mjs`・`.claude/hooks/block-secret-terms.mjs`、起動の部品 `tools/launcher/`・`BeakSight.cmd`・`beaksight.sh`）は、import のたどりで選べません。これらも台帳（`tests/component-test-ledger.ts`）に載せ、載る部品を変えたときは、台帳の組だけを選びます。組には、部品の振る舞いを網羅する単体と、本番の通り道で使うことの代表の結合を書きます。
- ほかの変えたファイルは、テストのファイルの import のたどり（Vitest の `related`。ルートの設定と、画面のテストの設定のそれぞれ）で選びます。
- ビルドした本番（ワーカー・CLI・画面のサーバ）を子の process で動かすテストは、import からは見えません。テストのファイルに通る部品の印（`// covers: src/discovery/, src/control/job/` の 1 行）があれば、印の部品に入る変えたファイルがあるときに選びます。印がなければ、変えたファイルが本番の入口から import でたどれる（`tests/architecture/source-scan.ts` の `reachableFiles`）ときに選びます。
- 出力には、安全の一覧と漏れの確かめの一覧のファイルに印を付けます。CLI の回の一覧のファイルは、遅い組で CLI の Chromium の回でも流します。画面のテストを含むときは、先に `npm run build` と `npm run build:ui` が要ります。
- `--` で始まるほかの引数（`--reporter=verbose` のように、値を `=` でつなぐ）は、どの回の Vitest にも渡します。
- 流す組（速い組、`--slow` などでは遅い組）に選んだテストが 0 件のときは、何も流さなかったことを 1 行で出し、終了コード 0 で終わります（テストのないファイルだけの変更でも、同じ手順で使えるように）。関係するテストがあるのに 0 件なら、台帳に足します。
- テストの大きさ: `node tools/test-size/count.mjs [<版>...] [--report <Vitest の JSON の報告>]` は、テストのファイルと行の数・src の行の数・遅い組のファイルの数（報告を渡せば遅い組の時間の和）を出します。2 つの版を渡すと増減も出します。数を出すだけで、Gate ではありません。束の報告に増減を 1 行で入れます。

### テストの環境変数

| 環境変数 | 意味 |
| --- | --- |
| `BEAKSIGHT_TEST_DEFAULT_CHROMIUM` | `cli` のとき、テストの既定の Chromium（`tests/helpers/chromium.ts` の `launchHeadlessChromium`）を、CLI と同じ起動の設定に替えます（どちらも headless）。`test:safety` の CLI の回は起動の部品がこの値を渡し、`test:full` ではルートの回の `cli` の project がこの値を持ちます。既定の Chromium の回では、呼び出した側に値があっても外します。ほかの値と省略は、テストの既定の headless shell です。 |

| `BEAKSIGHT_TEST_BOTH_CHROMIUM` | `both` のとき、2 つの Chromium の組（`tests/helpers/chromium.ts` の `chromiumRunsOf`）を、両方の Chromium に広げます。`test:safety` と `related --with-safety`・`--both-chromium` は、起動の部品がどの回にもこの値を渡します。ほかの回では、呼び出した側に値があっても外します。ほかの値と省略は、CLI の起動の設定の 1 つだけです（ファイルを 1 つだけ両方で流すときは、`BEAKSIGHT_TEST_BOTH_CHROMIUM=both` を付けます）。 |

| `BEAKSIGHT_TEST_CLI_PROJECT` | `on` のとき、ルートの Vitest の設定に `cli` の project（CLI の回の一覧を CLI の Chromium で、結合と同じ組・並列の数で流す）を足します。`test:full` のルートの回だけに、起動の部品がこの値を渡します。ほかの回では、呼び出した側に値があっても外します。 |

| `BEAKSIGHT_TEST_TIER` | `full` のとき、同じ場面を何回もくり返して確かめるテストを、全部の組の回数（`tests/helpers/test-rounds.ts` の `full`）で流します。`test:full` は、起動の部品がどの回にもこの値を渡します。ほかの値と省略は、ふだんの組の回数（`regular`）です。 |

環境変数は、npm の scripts の中では書きません（Git Bash と PowerShell で書き方が違うため）。起動の部品 `tests/run-suite.mjs` が、子のプロセスに渡します。環境変数の名前と値は、`tests/helpers/test-run-environment.ts` にだけ書いています（ほかのファイルに書き写さないことは、Architecture Gate が確かめます）。

## コミットの前の検査

`npm run check:commit`（`tools/dev/check-commit.mjs`）は、ブラウザを使わない速い検査の全部を順に流します（2026-12-13 の測りで約 90 秒）。

- 流すもの: `typecheck`、`typecheck:ui`、`test:fast`（`tests/unit`・`tests/component`・`tests/architecture`）、画面のテスト（`apps/local-ui/tests/`）のうち、遅い組（`tests/suites.ts` の `SLOW_TEST_FILES`。画面のサーバや Chromium を起こす）に入らず、ビルドした画面（`helpers/local-server.ts` の `BUILT_*`）も読まないもの。
- 流さないもの: ブラウザを使う結合、`test:full`、`verify`。
- 調べるのは作業ツリーの中身です（stage した中身だけではありません）。
- 始めに `node_modules` がそろっているか（`node_modules/typescript/bin/tsc` と `node_modules/.package-lock.json`）を確かめ、なければ「npm ci を流してください」の 1 文で止めます。
- どれかが落ちても残りを流し、終わりに、落ちた検査と直す場所を出して止めます。`tests/architecture` の落ちは、リポジトリ全体の決まりへの違反です。変えたファイルに関係するテストだけを流しても見つかりません。

Git のフック（`git config core.hooksPath .githooks` で有効にします）は、コミットのたびに、伏せる語の検査の後にこの検査を流します。`.githooks/pre-commit` が流し、マージのコミット（衝突なしの `git merge`）では `.githooks/pre-merge-commit` が同じものを呼びます。衝突を直した後のコミットでは、Git が pre-commit を流します。

### 実装者の worktree を作る

実装者の worktree は、本体の作業ツリーで、取り込む先のブランチにいるときに、次の 1 つの命令で作ります。

```bash
node tools/dev/new-agent-worktree.mjs <id>
```

`.claude/worktrees/<id>` に、今のブランチから `agent/<id>` のブランチを作り、その中で lock どおりの `npm ci` を流します（依存は足しません）。終わりに `node_modules` がそろったことを確かめます。もう worktree があるときは作らず、`node_modules` が欠けていれば `npm ci` だけを流します。

## Git に載せない語の検査

監査の対象のサイトの名前や、そのサイトの画面の名前・資源の path・欄の名前などは、Git に載るファイルに書きません。GitHub に届く前に止めるため、伏せる語の一覧を使う検査を 3 か所に置いています。どれも、共通の部品 `tools/secret-terms/scan.mjs`（Node の標準だけ）で判定します。

| 検査 | いつ止めるか | 場所 |
| --- | --- | --- |
| Claude Code のフック | Claude Code が Git に載るファイルを書く前（`Write`・`Edit`・`MultiEdit`・`NotebookEdit`、Desktop Commander の `write_file`・`edit_block`）。書く文字列と、書く先の path を調べます | `.claude/hooks/block-secret-terms.mjs`（`.claude/settings.json` の `PreToolUse`） |
| Git の pre-commit | コミットのとき（コミットする中身の、追加・変更したファイルの中身と path） | `.githooks/pre-commit` |
| Git の pre-push | push のとき（送るコミットのそれぞれで変わったファイルの中身と path、送るコミットのメッセージ） | `.githooks/pre-push` |

ファイルの中身は、UTF-8、BOM つきの UTF-16（LE・BE）、cp932（Windows PowerShell 5.1 の `Set-Content` の既定）のどれで書いてあっても調べます。UTF-8 として正しくない中身は、cp932 と UTF-8 の両方で読んで調べます。BOM がなく NUL を含むファイルは、バイナリとして中身を調べません（path は調べます）。消すファイルは調べません。

### 有効にする

Git のフックは、clone ごとに 1 回、次の命令で有効にします（Claude Code のフックは `.claude/settings.json` にあるので、設定は要りません）。

```bash
git config core.hooksPath .githooks
```

### 一覧の置き場所と形

- 置き場所: `local/secret-terms.txt`（`local/` は Git の外です。この PC にだけ置きます）。
- 作業用の写し（`git worktree add` で作った worktree）には `local/` が入りません。写しの `local/secret-terms.txt` がないときは、本体の作業ツリー（Git の `--git-common-dir` の親）の `local/secret-terms.txt` を使います。3 か所の検査は同じ決まり（`scan.mjs` の `secretTermsFilePath`）で一覧を探します。
- 別の場所の一覧を使うときは、環境変数 `BEAKSIGHT_SECRET_TERMS_FILE` にその path を書きます（上の決まりより先に使います）。同じ PC で作った別の clone には本体の一覧が届かないので、この環境変数で一覧を渡します。
- 1 行に 1 語を書きます。`#` で始まる行と空の行は飛ばします。前後の空白は取ります。
- 大文字と小文字、全角と半角（Unicode の NFKC で揃えます）は区別しない、ただの部分一致です（正規表現ではありません）。日本語の語も書けます。
- 文字コードは UTF-8（BOM があってもよい）、改行は CRLF でも LF でもかまいません。
- 一覧がないとき（クラウドやほかの PC の clone、CI）は、何も止めません。Git のフックは標準エラーに 1 行の注意を出し、Claude Code のフックは注意（`systemMessage`）を出します。どちらも照合はしていないので、「一覧がない」と出たら、調べられていないと受け取ってください。
- 一覧が読めたが使えないときは、「ない」ときとは違い、止めます（Git のフックは終了コード 2、Claude Code のフックは書き込みを拒否）。使えない一覧は、UTF-16 で書かれている、UTF-8 として正しくない（cp932 など）、語に制御文字がある、語が 1 つもない、読み取りに失敗した、のどれかです。出るのは一覧の path と理由だけで、一覧の中身は出しません。

例（架空の語）:

```text
# 伏せる語の一覧
zzforbiddenzz
禁止の語の例
```

### 止まったときの直し方

当たったときは、ファイルの path・行の番号・当たった語の番号（一覧の何行目か）だけを出します。語そのものは、端末やログに残さないため出しません。

path に語があるときは、語を含む区切り（`/` の間）を `<伏せた名前>` に置き換えて出します（語が `/` をまたぐときは、path 全体を `<伏せた path>` にします）。

```text
secret-terms: doc/spec/example.md:12: 伏せる語の一覧の 3 行目の語が含まれています
secret-terms: doc/<伏せた名前>/notes.md: ファイルの path に、伏せる語の一覧の 3 行目の語が含まれています
secret-terms: コミット 0123456789ab のメッセージ:1: 伏せる語の一覧の 3 行目の語が含まれています
secret-terms: Git に載せない語です。一般の形（登録の画面、/rest/v1/<x> など）で書き直してください（語の中身は local/secret-terms.txt で確かめます）。
```

1. 一覧（`local/secret-terms.txt`）の、出た番号の行を見て、どの語かを確かめます。
2. 出た path と行で、その語を一般の形（「登録の画面」、`/rest/v1/<x>` など）に書き直します。path に語があるときは、ファイルやフォルダの名前を変えます。
3. コミットで止まったときは、直したファイルを `git add` し直してから、もう一度コミットします。
4. push で止まったときは、出たコミット（`（コミット <sha>）`、`コミット <sha> のメッセージ`）に語が入っています。後のコミットで直しても、そのコミットが送る中に残るので止まります。語の入ったコミット（中身・path・メッセージ）を直して（`git rebase -i` など）から push します。
5. 「一覧が使えません」と出たときは、一覧を UTF-8 で 1 行に 1 語の形に書き直します。

終了コードは、当たらなければ 0、当たれば 1、Git の失敗や使えない一覧などで調べられなければ 2 です（1 と 2 は、どちらもコミットと push を止めます）。手で調べるときは、`node tools/secret-terms/scan.mjs --staged`（コミットする中身）、`--push <ローカルの sha> <リモートの sha>`（送るコミット）、`--text <path>`（標準入力のバイト列。ファイルの中身と同じ読み方をします。`<path>` は表示だけ）を使います。

### 限界

- 一覧にない語は止められません。新しく伏せる語ができたら、一覧に足します。
- Claude Code のフックが調べるのは、上の道具で書く文字列（`Edit` は `new_string` だけ）と書く先の path だけです。Bash や PowerShell などで書いたファイルは、書くときには止まらず、コミットのとき（pre-commit）に止まります。
- Claude Code のフックは、Git に載らない path（`git check-ignore` で無視されるもの、リポジトリの外）を調べません。
- Git のフックは、`--no-verify` を付けたコミットと push では流れません。付けないでください。
- BOM のない UTF-16 と、UTF-8・UTF-16・cp932 のほかの文字コード（EUC-JP など）で書いた語は、見つけられません。
- コミットのメッセージを調べるのは push のとき（pre-push）だけです。コミットのときは止まりません。
- push する ref の名前（ブランチ・タグ）と、コミットの作者・コミットした人の名前は調べません。

## アーカイブのスクリプト

`tools/archive_beaksight.ps1` は、本番用のソースだけの ZIP を作ります。
入れるのは、本体と管理画面の組み立ての入力（`src`・`schemas`・`apps/local-ui`・`tools/build`・`package.json`・`package-lock.json`・`tsconfig*.json`）と、起動の道具（`BeakSight.cmd`・`beaksight.sh`・`tools/launcher`）と、設定の例（`config`）です。
展開して `npm ci` をすれば、`npm run build`・`npm run build:ui`・`npm run ui` が動きます。
一覧は `tools/build/build-inputs.ts` の `sourceArchivePathsOf` が組み立ての入力から作るので、入力が増えれば ZIP にも入ります。
一覧を求めるのに Node.js を使います。
依存パッケージ、生成物、テスト、fixture、ドキュメント、リポジトリのメタデータ、エージェントの作業ファイルは、含めません。
スクリプトのテストは `npm run test:archive` です（Windows の PowerShell）。

```powershell
powershell -ExecutionPolicy Bypass -File tools/archive_beaksight.ps1
```

出力先の既定は、環境変数 `BEAKSIGHT_ARCHIVE_OUTPUT_DIR` の値です。
設定していない場合は、リポジトリと同じ階層の `BeakSight-archive` フォルダです。
`-OutputDirectory` で指定することもできます。
