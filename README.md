# Dot ダッシュボード

本人がスマホで要対応・期限、見守り中の最終確認・次回時刻・理由、スケジュールの稼働状況を確認するための初版です。時刻は日本時間（JST）で表示します。

## 架空データで起動

このディレクトリで実行します。Node.js と Python 3 があれば追加パッケージは不要です。

```sh
node scripts/build.mjs
python3 -m http.server 3000 --bind 127.0.0.1 --directory preview
```

コマンドを実行した端末のブラウザーで `http://127.0.0.1:3000/` を開きます。配信用ディレクトリは `preview/` です。画面は「ダミーデータ」と表示します。デモにはネットワーク経由のデータ取得がありません。

## 本番方針と GitHub Pages の構成

本番用の静的画面は `pages/`、接続先の専用 GAS は `gas-pages/` です。架空データのプレビューは `preview/`、専用 GAS を直接開く代案は `gas/` にあります。

Pages 版は Google Identity Services のポップアップから受け取った認可コードを専用 GAS に POST します。GAS はブラウザーに紐づく有効期限付きチャレンジを検証し、新しい OAuth クライアントでコードを交換します。Google UserInfo の確認済みメールと必要に応じてアカウント ID（`sub`）を照合した後、シートを一括で読み取ります。認証と読み取りは毎回このフローを通ります。画面に表示したデータを閉じると一覧を消去します。アプリ側に OAuth トークンやログインセッションを保存しません。

GAS のレスポンスは非表示のフレームから `postMessage` で設定済みの Pages 生成元に送ります。Pages は返信元の Google ホスト、要求を送ったフレーム、使い捨ての要求識別子を照合します。配布する静的ファイルに必要な接続設定は専用 GAS の公開可能な URL だけです。初期値は空で、画面は設定未完了を表示します。[Google のコードモデル](https://developers.google.com/identity/oauth2/web/guides/use-code-model)

### Pages 版を接続する際に本人が行う設定

1. 非公開リポジトリで Pages を利用できる契約か、Pages サイトの公開範囲がどうなるかを GitHub の設定で確認します。非公開リポジトリでも配布したサイトが公開される場合があります。既存サイトと別オリジンになる専用 HTTPS ホスト名を決めます。同じ `sssztttt.github.io` の別パスでは分離できません。専用カスタムドメインを使う場合は所有権・DNS・HTTPS の設定を確認します。[GitHub Pages の利用条件](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) · [サイトの公開範囲](https://docs.github.com/enterprise-cloud@latest/pages/getting-started-with-github-pages/changing-the-visibility-of-your-github-pages-site)
2. 新規の Google OAuth ウェブクライアントを作成し、同意画面を設定します。テスト公開の場合は本人をテストユーザーに追加します。承認済み JavaScript 生成元と、ポップアップのコード交換に用いる承認済みリダイレクト URI に専用 HTTPS オリジンを登録します。例は `https://dot.example.test` です。取得する OAuth スコープは `openid email` です。
3. 新しい独立 GAS プロジェクトに `gas-pages/Code.gs`、`Read.gs`、`appsscript.json` を反映します。Sheets API v4 を有効にし、まず架空シートを使って下記のシート ID と3範囲を設定します。さらにスクリプトプロパティに `DOT_PAGES_ORIGIN`（パス・末尾スラッシュなし）、`DOT_OAUTH_CLIENT_ID`、`DOT_OAUTH_CLIENT_SECRET`、`DOT_OWNER_EMAIL` を設定します。Gmail 以外のアカウントでは `DOT_OWNER_SUB` に信頼できる Google 認証結果から得た本人の `sub` も指定します。Gmail でも指定できます。値は GAS 管理画面に入力します。
4. Pages 用 GAS は「デプロイしたユーザーとして実行」「全員（匿名アクセスを含む）」で将来デプロイします。POST の受付は公開され、データの認可は GAS 内の Google 本人照合が担います。組織ポリシーでこのデプロイ方式を選べなければ、直接 GAS 方式など別の接続方法が必要です。発行した `https://script.google.com/macros/s/…/exec` を `pages/config.js` の `endpoint` に指定します。
5. 各設定を確認してから、Pages の配信対象に `pages/` の成果物だけを選びます。架空シートで本人許可、未ログイン、別アカウント拒否、設定欠損、およびスマホ実機の Google ポップアップと GAS フレームの応答を検証してから、実シートの対象範囲へ切り替えます。今回、Pages の有効化・デプロイ・実データ接続は実施していません。

静的な Pages 版の未設定画面をローカルで確認するには、ビルド後に `python3 -m http.server 3000 --bind 127.0.0.1 --directory pages` を実行し `http://127.0.0.1:3000/` を開きます。Google 接続には設定済みの HTTPS 生成元が必要です。

## 代案の実装済み GAS 直結方式

専用のスタンドアロン Google Apps Script ウェブアプリの `/exec` が本番の入口です。画面と読み取り処理を同じ専用 GAS に置き、HTML Service の `google.script.run` でページを開くたびに 1 回読み取ります。既存サイトとは別オリジンです。Google のデプロイ設定でアクセスを本人のみに限定し、さらに GAS でアクティブユーザーと実行ユーザーのメールを専用プロパティと照合します。本人照合と設定検証の後にのみ Sheets API が呼ばれます。識別子、メール、エラー詳細はブラウザーに返しません。ブラウザーストレージやアプリ独自セッションも使いません。

`gas/Index.html` にはデモの項目が含まれません。ローカルで開くと設定未完了の画面になります。本番 GAS で本人確認、設定、読み取りのいずれかが失敗した場合も該当の状態を表示します。

## 既存の管理シートの読み取り契約

シートの実物は未調査です。人間が既存列を以下の表示項目に対応付け、整合する範囲を決定してください。列や並びが異なる場合は、実シートに書き込む前提を置かず、GAS 側のマッピングを実際の範囲に合わせて調整してください。現在の実装は下表の順序・見出しの連続列を受け付けます。その他の列、実行ログ、内部 ID、通知先は取得対象から外します。

| プロパティ | 管理シートの対象 | 見出しと列順 |
| --- | --- | --- |
| `DOT_ACTIONS_RANGE` | 対応が必要な項目 | `title`, `dueAt`, `reason` |
| `DOT_WATCHES_RANGE` | 見守り中の項目 | `title`, `checkedAt`, `nextAt`, `reason` |
| `DOT_SCHEDULES_RANGE` | 表示対象のスケジュール | `title`, `state`, `lastRunAt`, `nextAt` |

各範囲は引用符付きシート名と開始・終了セルを指定します。たとえば架空の `'例'!A1:C21` です。範囲には見出しと最大 200 件のデータ行を含めます。対象行が範囲から漏れないように構成を確認してください。空行は除き、期限のある要対応項目を期限順に表示します。時刻列はタイムゾーン付き ISO 8601 文字列（例 `2026-12-15T18:00:00+09:00`）か空欄です。シート上の表示値がこの形式になるようマッピングしてください。空欄は画面で「—」になります。見出し・時刻・状態に不整合がある場合は一覧全体を読み取り失敗として表示します。

| `state` | 画面表示 | 管理シートから対応付ける意味 |
| --- | --- | --- |
| `ok` | 正常 | 実行と成功結果が確認済み |
| `unchanged` | 変化なし | 実行と差分なしの結果が確認済み |
| `not_run` | 未実行 | 対象回の実行が確認されていない |
| `unverified` | 結果未確認 | 実行の記録はあるが結果の確認が済んでいない |
| `failed` | 失敗 | 実行失敗が記録されている |

状態は既存の記録から対応付けます。時刻から結果を推測するロジック、ポーリング、定期実行、書き込みはありません。

## GAS 直結の代案を使う際に本人が行う設定

1. 所有者の Google アカウントで専用の GAS プロジェクトを作り、ビルド済みの `gas/Code.gs`、`gas/Index.html`、`gas/appsscript.json` を反映します。Advanced Google Sheets API（識別子 `Sheets`）が有効であることと、読み取り専用スコープを確認します。標準 Google Cloud プロジェクトを紐づけた場合は、そちらでも Sheets API を有効にします。
2. まず架空シートで列・日付・状態の対応を確認します。専用 GAS のスクリプトプロパティに `DOT_OWNER_EMAIL`、`DOT_SHEET_ID`、表にある 3 つの範囲を設定します。値は GAS の管理画面に入力します。
3. 専用ウェブアプリを「アクセスしているユーザーとして実行」「自分のみ」でデプロイします。設定画面でこの選択を確認し、本人アカウントで読み取り権限を承認します。
4. 発行した `/exec` を本人アカウントでスマホから開きます。別アカウントと未ログインの両方でデータが見えないこと、設定欠損時に一覧が表示されないこと、架空シートの各状態・時刻・空欄が正しく表示されることを確認します。
5. 本人限定アクセスとマッピングを確認後、実際の管理シートの対象範囲に切り替え、本人のスマホで再確認します。使用する入口は専用 `/exec` です。

参考にした既存アプリは、公開画面と認証付き GAS の責務を分けています。この初版の本番入口は GAS 自体に置いています。[README](https://github.com/SSSZTTTT/sssztttt-arknights-roster/blob/HEAD/README.md) · [GAS](https://github.com/SSSZTTTT/sssztttt-arknights-roster/blob/HEAD/gas/editor/Code.gs) · [クライアント](https://github.com/SSSZTTTT/sssztttt-arknights-roster/blob/HEAD/src/editor.js)

## ローカル検証

```sh
node scripts/build.mjs
node --test tests/pages-gas.test.mjs
python3 tests/pages-browser.py
```

GAS テストは Google のコード交換、UserInfo、Sheets API を模擬し、本人許可と拒否時の読み取り回数を検証します。ブラウザーテストには Python の Playwright と `/usr/bin/chromium` が必要です。Pages の入口を、Google と GAS の通信を模擬してモバイル幅で検証します。
