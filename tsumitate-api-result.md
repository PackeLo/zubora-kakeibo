# 積立DB・API 実装結果

## 変更ファイル

| ファイル | 変更内容 |
|---|---|
| `migrations/0005_tsumitate.sql` | 積立テーブル、制約、日付インデックス |
| `app/back/src/domain/tsumitate.ts` | 型定義と純粋関数 `detectTsumitate` |
| `app/back/src/domain/ids.ts` | 積立IDの `tsu_` プレフィックス |
| `app/back/src/ports/repositories.ts`、`app/back/src/application/useCases.ts` | 積立リポジトリの契約と一覧・集計・取り込みユースケース |
| `app/back/src/adapters/d1/tsumitate.ts`、`app/back/src/adapters/d1/D1Repositories.ts` | D1の参照・集計・upsertとUnit of Workへの登録 |
| `app/back/src/adapters/memory/tsumitate.ts`、`app/back/src/adapters/memory/InMemoryRepositories.ts` | メモリ版の実装とテスト用Unit of Workへの登録 |
| `app/back/src/adapters/contracts/tsumitate.ts`、`app/back/src/adapters/http/app.ts`、`openapi/gpt-actions.yaml` | 共通スキーマとActionsの読み取りルート |
| `app/back/src/adapters/mcp/tools.ts`、`app/back/src/adapters/auth/scopes.ts`、`app/back/src/adapters/auth/sites-token.ts` | MCPの3ツール、OAuth権限、Sites経由の積立権限 |
| `scripts/build-connection.mjs`、`app/connection/generated/tools.json`、`plugins/zubora-kakeibo/mcp.json` | 28ツールのカタログとプラグイン向けOAuthスコープ |
| `scripts/import-local-tsumitate.sh` | 試作SQLite DBからローカルD1へ6件を再取り込み可能にするスクリプト |
| `tests/unit/tsumitate.test.ts`、`tests/integration/tsumitate-d1.test.ts` | 検知とマイグレーション・SQLの検証 |
| `tests/integration/mcp.test.ts`、`tests/integration/routes.test.ts`、`tests/integration/sites-connection.test.ts`、`tests/integration/oauth.test.ts` | MCP・HTTP・Sitesの追加テストとツール件数の更新 |
| `README.md`、`app/connection/README.md`、`plugins/zubora-kakeibo/README.md`、`plugins/zubora-kakeibo/skills/household-bookkeeping/SKILL.md` | 積立API、プラグインでの利用方法、ローカル投入の説明 |
| `tsumitate-api-result.md` | 実装結果と本番適用手順 |

## テーブル定義

`tsumitate` は既存D1内の家族共有データ。試作DBは所有者を持たないため、ユーザー別の所有者は設定せず、既存の家族認可を使う。

| カラム | 型 | 制約・意味 |
|---|---|---|
| `id` | TEXT | 主キー。API登録時は `tsu_` 付きのID |
| `month`、`date` | TEXT | YYYY-MM、YYYY-MM-DD。実在する取引日とその所属月 |
| `kind`、`name` | TEXT | 資産種別と銘柄・口座名。種別は自由テキスト |
| `amount`、`currency` | INTEGER、TEXT | 正の整数と大文字3字の通貨コード。JPYは円、他通貨は最小通貨単位 |
| `source`、`source_ref` | TEXT | 取得元と任意の参照情報 |
| `detection` | TEXT | `explicit` または `recurring_inferred` |
| `status` | TEXT | `confirmed` または `candidate`。繰り返し推定は `candidate` のみ |
| `note` | TEXT | 任意の照合メモ |
| `dedupe_key` | TEXT | 一意。取得元・口座・取引を特定する安定キー |
| `created_at`、`updated_at` | TEXT | UTCのISO 8601日時 |

`(date, id)` に索引を置いた。upsertと保存値の読み取りは同じD1バッチで実行する。キーが一致する更新はIDと作成日時を保持する。同じ内容の再送は更新日時も保持する。確定済みのキーに候補を再送した場合は保存済みの確定記録を返す。

## MCP

| ツール | スコープ | 引数と応答 |
|---|---|---|
| `listTsumitate` | `kakeibo:read` | `month` または `from`, `to`。任意の `status`。既定で確定と候補を含む `items` を日付の降順で返す |
| `getMonthlyTsumitateSummary` | `kakeibo:read` | 同じ期間指定と任意の `status`。既定は `confirmed`。月・種別・通貨別の `kindTotals` と、銘柄で細分した `nameTotals` を返す。各行に金額と件数を含む |
| `upsertTsumitate` | `kakeibo:tsumitate:write` | 必須は `date`, `kind`, `name`, `amount`, `source`, `detection`, `status`, `dedupeKey`。任意は `month`, `currency`（既定JPY）, `sourceRef`, `note`（既定null）。所属月は取引日から導出し、保存した1件を返す |

`month` は YYYY-MM、`from` と `to` は YYYY-MM-DD で両端を含む。書き込みの専用スコープは承認時に追加できる。Sitesは既存の署名付き本人情報と家族認可を通したうえでこのスコープを付ける。

## HTTPと認証

| メソッドと経路 | 応答 |
|---|---|
| `GET /api/action/tsumitate` | `listTsumitate` と同じ結果 |
| `GET /api/action/tsumitate/monthly` | `getMonthlyTsumitateSummary` と同じ結果 |

両APIとも、既存Actionsと同じ `Authorization: Bearer <GPT_ACTION_TOKEN>` が必要。トークンの欠落・不一致は401。月・期間・ステータスの不備は400。MCPの同名ツールと同じ引数をクエリで渡す。フロントUIは作業対象外。

## 検知ロジック

入力は取引日、名称または摘要、金額、口座セクション、任意の通貨・取引区分。名称・摘要・セクションは判定用にNFKCと空白の正規化を行い、返却する銘柄名には元の表記を使う。

| 条件 | 判定 |
|---|---|
| 名称・摘要に積立、つみたて、るいとう、定時定額、定額買付、クレカ積立、定期買付、自動買付のいずれかを含む | `explicit / confirmed`。取引の確定が未確認と分かっている場合の保存には `explicit / candidate` を使える |
| 同じ正規化名称・金額・通貨・口座セクションの買付が前月または翌月にもある | 明示マーカーのない該当買付を `recurring_inferred / candidate` にする。同じ月の複数件だけでは成立しない |
| 単発の買付、明示マーカーのない振替、売却・取消などの非買付、非正数や非整数の金額 | 検知対象外 |
| 投資信託・投信・ファンド、債券・国債・社債・外債、金・プラチナ・銀、株式、暗号資産・仮想通貨の手掛かり | 名称・口座セクション・摘要から種別を推定。投信セクション内の「株式」などは投信として扱う。複数金属を含むだけの口座名で特定の金属を割り当てない。該当なしは「その他」 |

債券の実保有を前提にせず、外国債券の定時定額買付、摘要が「債券積立」の取引、国債・社債の買付をテストした。

## 試作DBの6件

| 月 | 種別 | ステータス | 件数 | 合計 |
|---|---|---|---:|---:|
| 2026-11 | 投信 | 確定 | 4 | 52,900円 |
| 2026-11 | 金 | 確定 | 1 | 10,000円 |
| 2026-12 | 金 | 候補 | 1 | 10,000円 |

12月の金は備考に買付確定を次回照合するとあるため候補にした。11月の金は試作DBの積立額10,000円を保持し、別途記録されていた振替額との差は元メモに残した。スクリプトは元DBを読み取り専用で開き、元IDから `legacy-tsumitate:sbi:<id>` を作る。同じ歴史データを後から取り込む際は保存済みキーを再利用する。

通常のローカルD1で再現するコマンド。

```bash
cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler d1 migrations apply zubora-kakeibo --local
bash /home/hatch/workspace/zk-clone/scripts/import-local-tsumitate.sh /home/hatch/workspace/goals/zubora-kakeibo-mcp-connection/files/tsumitate.db
```

## 検証結果

- Vitestは全20ファイル、187件合格。追加21件は検知15件、D1 SQL 1件、MCP 2件、HTTP 2件、Sites 1件。
- バックエンド、フロント、テスト、Sites接続の型検査が合格。フロントと接続サーバーのビルド、28ツールのカタログ生成が合格。
- OpenAPI YAMLの構文、2つのoperation ID、Bearer定義を確認した。
- 空のSQLiteへ全マイグレーションを適用し、試作DBから生成したSQLを2回流して6件・6一意キーと上記集計を確認した。D1アダプターのupsert、候補再送、期間絞り込み、集計、制約もSQLiteで実行した。
- Wranglerの `--local` は実行環境で `listen EPERM: 127.0.0.1` となった。ローカルworkerdの待ち受けとD1バインディングを通した確認は残っている。

## 未実施と本番適用手順

本番D1の適用、初期6件の本番投入、Workerのデプロイ、Sitesの再公開、GPT ActionsへのOpenAPI再取り込みは未実施。週次・月次の見回りcronへの組み込みは、ちゃむ側の後続作業。

1. デプロイを行う環境のローカルD1で、上記のマイグレーションと6件の投入を確認する。本番操作はゆうかの判断後に進める。
2. Cloudflareの本番アカウントと対象D1を確認し、`0005_tsumitate.sql` を適用する。

   ```bash
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler d1 migrations apply zubora-kakeibo --remote
   ```

3. フロントをビルドし、バックエンドを型検査してからWorkerをデプロイする。

   ```bash
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/vite build --config app/front/vite.config.ts && /home/hatch/workspace/zk-clone/node_modules/.bin/tsc -p tsconfig.worker.json --noEmit
   cd /home/hatch/workspace/zk-clone && /home/hatch/workspace/zk-clone/node_modules/.bin/wrangler deploy
   ```

4. GPT Actionsに `/home/hatch/workspace/zk-clone/openapi/gpt-actions.yaml` を再取り込みし、既存のBearer設定で2本のGETを確認する。AccessからログインHTMLが返る場合は既存Actions経路のAccess設定を確認する。
5. Sitesは `cd /home/hatch/workspace/zk-clone && node /home/hatch/workspace/zk-clone/scripts/build-connection.mjs` で接続成果物を生成してから再公開する。新しいチャットで3ツールを確認する。OAuth接続で取り込みを行う場合は `kakeibo:tsumitate:write` を許可する。
6. 初期6件の本番投入は別途判断する。投入する場合は、ローカルで照合した `legacy-tsumitate:sbi:<id>` を使い、積立書き込みスコープのあるMCPから登録する。投入後は11月の確定62,900円と12月の候補10,000円を照合する。
