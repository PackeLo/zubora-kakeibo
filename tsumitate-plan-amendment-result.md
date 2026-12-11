# 積立API 宣言プラン方式の実装結果

本人が開始を伝えた銘柄を積立プランとして登録できる。見回りで明細を送ると、有効なプランに一致した買付が `declared_plan / confirmed` で保存され、既存の積立一覧と月次サマリーに反映される。

## 変更ファイル

| ファイル | 変更内容 |
|---|---|
| `migrations/0006_tsumitate_plans.sql` | プランテーブルの新設。積立レコードを保持しつつ検知区分の制約を更新 |
| `app/back/src/domain/tsumitate.ts`、`app/back/src/domain/ids.ts` | プランの型、買付の照合、プランIDの `tsp_` プレフィックス |
| `app/back/src/application/useCases.ts`、`app/back/src/ports/repositories.ts` | プラン管理と、見回り明細の検知・一括保存 |
| `app/back/src/adapters/d1/tsumitatePlans.ts`、`app/back/src/adapters/d1/tsumitate.ts`、`app/back/src/adapters/d1/D1Repositories.ts` | D1でのプランの登録・一覧・終了と、積立レコードのトランザクション内一括保存 |
| `app/back/src/adapters/memory/tsumitatePlans.ts`、`app/back/src/adapters/memory/tsumitate.ts`、`app/back/src/adapters/memory/InMemoryRepositories.ts` | メモリ版のプラン管理と一括保存 |
| `app/back/src/adapters/contracts/tsumitate.ts`、`app/back/src/adapters/mcp/tools.ts`、`app/back/src/adapters/http/app.ts`、`app/back/src/adapters/auth/scopes.ts`、`openapi/gpt-actions.yaml` | 入出力スキーマ、MCP・Actionsの公開操作、OAuth同意画面の権限説明 |
| `scripts/build-connection.mjs`、`app/connection/generated/tools.json` | 32ツールの接続カタログを生成 |
| `README.md`、`app/connection/README.md`、`plugins/zubora-kakeibo/README.md`、`plugins/zubora-kakeibo/skills/household-bookkeeping/SKILL.md` | 本人の申告から登録する手順と、見回りで取引明細を渡す手順 |
| `tests/unit/tsumitate.test.ts`、`tests/integration/tsumitate-d1.test.ts`、`tests/integration/mcp.test.ts`、`tests/integration/routes.test.ts`、`tests/integration/sites-connection.test.ts`、`tests/integration/oauth.test.ts` | 検知、移行、権限、公開経路の検証。ツール数とSitesの転送テストを更新 |
| `tsumitate-plan-amendment-result.md` | 実装・検証結果と本番適用手順 |

## プランのテーブル定義

D1の `tsumitate_plans` は、既存の積立記録と同じ家族共有データ。APIの入出力ではカラム名をcamelCaseで返す。

| カラム | 型 | 制約・意味 |
|---|---|---|
| `id` | TEXT | 主キー、必須。登録時に `tsp_` 付きIDを発行 |
| `kind` | TEXT | 必須。債券、投信、株式、金属、暗号資産、その他 |
| `name_pattern` | TEXT | 必須。銘柄名・摘要を照合する文字列、または銘柄コード |
| `cadence` | TEXT | 必須の自由記述。例は `monthly`、`bimonthly`、`irregular` |
| `expected_amount` | INTEGER | 任意、既定NULL。通貨の最小単位で表す正の安全な整数 |
| `start_month` | TEXT | 必須。YYYY-MM |
| `end_month` | TEXT | 任意、既定NULL。指定時は開始月以降のYYYY-MM。終了済みでは必須 |
| `status` | TEXT | 必須。登録時は `active`、終了すると `ended` |
| `note` | TEXT | 任意、既定NULL |
| `created_at`、`updated_at` | TEXT | 必須。UTCのISO 8601日時 |

索引は `(status, start_month DESC, id)`。マイグレーションは既存 `tsumitate` の全カラム、行、ID、一意キーを新しい定義へ引き継ぎ、日付索引を作り直す。`explicit` は確定・候補、`recurring_inferred` は候補、`declared_plan` は確定をDBで許可する。

## 追加ツールとエンドポイント

| MCPツール | OAuthスコープ | Actions HTTP | 入力と結果 |
|---|---|---|---|
| `createTsumitatePlan` | `kakeibo:tsumitate:write` | `POST /api/action/tsumitate/plans` | `kind`、`namePattern`、`cadence`、`startMonth` が必須。`expectedAmount`、`endMonth`、`note` は任意。作成したプランを返す。HTTPは201 |
| `listTsumitatePlans` | `kakeibo:read` | `GET /api/action/tsumitate/plans` | 任意の `status` で絞り込み。省略時は全件。応答は `{ items }` |
| `endTsumitatePlan` | `kakeibo:tsumitate:write` | `POST /api/action/tsumitate/plans/{id}/end` | IDと `endMonth` を指定。終了済みプランを返す。再送時は初回の終了内容を返す。HTTPで未登録IDは404 |
| `recordTsumitatePurchases` | `kakeibo:tsumitate:write` |  | 見回りの明細を最大20件受け取り、有効なプラン・マーカー・繰り返し条件に該当した行を一括保存する。応答は `{ items }` |

Actions HTTPは既存の `Authorization: Bearer <GPT_ACTION_TOKEN>` を使用する。未認証は401、無効な入力は400。Sites接続は既存の本人確認と家族認可で積立書き込みスコープを付与する。新規スコープの追加は不要。

## 照合と保存

- 買付と確認でき、取引月が有効プランの開始月から予定終了月までの間にある明細を照合する。境界月を含み、予定終了月がNULLなら上限なし。終了操作をしたプランは、その時点以後の照合対象から外れる。保存済みの買付は残る。
- 銘柄名・摘要の照合は、NFKC、空白、英字の大小を正規化したうえでリテラル部分一致を使う。英数字で始まる、または終わる側では、隣の英数字との連結を除外する。銘柄コード欄は正規化後の完全一致。複数の有効プランが該当する場合は照合キーの長いプランを選び、同じ長さならID順とする。
- 周期と参考金額は本人の申告を残すための項目。金額や買付間隔にかかわらず、プランに一致した買付を `declared_plan / confirmed` で保存する。摘要で買付と分からない場合は、約定区分で買付を確認したうえで `transactionType: "purchase"` を渡せる。
- 債券の手動買付は購入最低単位によって金額や間隔が変動するため、同名・同額の反復推定に頼らず宣言プランを使う。この理由は検知コードにも記載した。債券以外の反復推定は `recurring_inferred / candidate`、既存の積立マーカーは `explicit / confirmed` として扱う。反復推定に使う前後月の明細は同じリクエストで渡す。
- 見回りの再送には同じ `dedupeKey` を使う。同じ内容の再送ではIDと更新日時を保ち、確定後に候補を受け取った場合は確定記録を保持する。見回りスケジュールからの呼び出しは、既存の見回り側で設定する。

## 検証結果

| 検証 | 結果 |
|---|---|
| Vitest全体 | 20ファイル、196件合格。失敗・スキップなし |
| 今回の追加 | 9件。検知3件、D1 SQL 2件、MCP 2件、HTTP 2件。既存のSites接続テストでも新ツールの転送を確認 |
| 型検査 | バックエンド、フロント、テスト、Sites接続の4系統が合格 |
| ビルド | フロントとSites接続サーバーのビルド、32ツールのカタログ生成が合格 |
| OpenAPI | YAMLの構文、積立関連の5 operation ID、共通Bearer認証を確認 |

積立マーカーなしの米国国債買付を3件用意した。8月48,100円、10月76,500円、12月52,400円の隔月買付を、プラン登録前と登録後に同じMCPツールへ送った。登録前は0件、登録後は3件とも確定した。再送で件数が増えず、各月の確定額が一致し、プラン終了後も保存済みの3件が残ることを確認した。

実行環境でWranglerのローカルD1は `listen EPERM: 127.0.0.1` で起動できなかった。D1アダプターが使うSQLをSQLite上で実行し、全マイグレーションの適用、既存行の移行、プランの登録・終了、制約、一括処理のロールバックを確認した。実workerdとD1バインディングを通した確認は未実施。

## 未実施の本番適用手順

本番D1操作、Workerデプロイ、Sites再公開、Actionsの再取り込みは実施していない。

1. 本番適用前に、ローカルの待ち受けが許可された環境でマイグレーションを実行し、既存レコードの一覧と新規プランの登録・終了を確認する。

   ```bash
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler d1 migrations apply zubora-kakeibo --local
   ```

2. ゆうかが適用を決めたら、適用先のCloudflareアカウント・D1を確認し、未適用マイグレーションを適用する。`0005_tsumitate.sql` が未適用の場合は `0006_tsumitate_plans.sql` より先に適用される。先行runの試作データ6件は別途承認された場合のみ投入する。

   ```bash
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler d1 migrations apply zubora-kakeibo --remote
   ```

3. フロントをビルドし、Workerの型を確認してからデプロイする。

   ```bash
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/vite build --config /home/hatch/workspace/zk-clone/app/front/vite.config.ts && /home/hatch/workspace/zk-clone/node_modules/.bin/tsc -p /home/hatch/workspace/zk-clone/tsconfig.worker.json --noEmit
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler deploy
   ```

4. GPT Actionsに `/home/hatch/workspace/zk-clone/openapi/gpt-actions.yaml` を再取り込みする。既存Bearer設定で既存の積立一覧・月次サマリーと新規プラン一覧の応答を確認する。
5. 接続成果物を再生成してSitesを再公開する。新規チャットで4つの追加ツールを確認し、OAuth接続で登録・終了・取り込みを行う場合は `kakeibo:tsumitate:write` が許可されていることを確認する。

   ```bash
   cd /home/hatch/workspace/zk-clone && node /home/hatch/workspace/zk-clone/scripts/build-connection.mjs
   ```
