# 積立 MCP 書き込みスコープ修正結果（2026-12-12）

`upsertTsumitate`、`createTsumitatePlan`、`endTsumitatePlan`、`recordTsumitatePurchases` は、`kakeibo:tsumitate:write` と `kakeibo:entries:write` のいずれか一方で実行できる。修正を本番へ反映した時点で、`kakeibo:entries:write` を持つ既存の OAuth 接続は再接続なしで4ツールを利用できる。`listTsumitate`、`getMonthlyTsumitateSummary`、`listTsumitatePlans` は `kakeibo:read` を要求する。

## 認可の仕組み

インストール済みの MCP SDK の `requireScopes` は、指定したすべてのスコープを要求する。そこで HTTP の `scopeChallenge` とツール実行時の `invoke` で許可条件を共有し、積立の書き込みでは候補のいずれかがトークンに含まれるかを検査する。権限不足の場合は HTTP 403 を返し、`WWW-Authenticate` で積立専用の `kakeibo:tsumitate:write` を要求する。

MCP の `_meta.securitySchemes` は各スコープを個別の OAuth 代替条件として公開する。Sites の接続カタログは上流の `_meta` を除いて生成するため、4ツールの説明にも同じ条件を記載した。HTTP Actions の Bearer 認証と Sites トークンの付与スコープは既存の実装を使う。

## 変更ファイル

| ファイル | 変更内容 |
| --- | --- |
| `app/back/src/adapters/mcp/tools.ts` | 許可条件の共有、HTTP チャレンジ、OAuth メタデータ、ツール説明 |
| `app/back/src/adapters/auth/scopes.ts` | OAuth 同意画面に出る `kakeibo:entries:write` の権限説明 |
| `app/connection/generated/tools.json` | 接続ビルドで32ツールのカタログを再生成。積立書き込み4ツールの説明を更新 |
| `tests/integration/mcp.test.ts` | OAuth 経由の書き込み成功・拒否、照会スコープ、OAuth メタデータの検証 |
| `tests/integration/sites-connection.test.ts` | Sites のツール一覧に表示される認可条件の検証 |
| `README.md`、`plugins/zubora-kakeibo/README.md` | 積立の読み取り・書き込みに必要なスコープの説明 |
| `tsumitate-scope-fix-result.md` | 実装と検証の結果 |

## 検証

| 対象 | 結果 |
| --- | --- |
| 全テスト | 20ファイル・198件合格。`pnpm exec vitest run --maxWorkers=2 --minWorkers=2 --silent` |
| MCP・Sites 統合テスト | 2ファイル・27件合格 |
| バックエンド・フロント・テスト・接続サーバーの型検査 | `typecheck:back`、`typecheck:front`、`typecheck:test`、`typecheck:connection` が合格 |
| ビルド | `build:front`、`build:back`、`build:connection` が合格。接続カタログ32件と接続サーバーのバンドルを生成 |

- `kakeibo:entries:write` のみと `kakeibo:tsumitate:write` のみの OAuth トークンで、同じ4ツールがそれぞれ書き込みに成功した。
- `kakeibo:read` のみの OAuth トークンでは、書き込み4ツールがすべて HTTP 403 と `insufficient_scope` を返した。読み取り3ツールは成功し、いずれかの書き込みスコープだけでは読み取り3ツールが拒否された。
- 初回は型検査・ビルドと並行して全テストを実行し、既存の Sites 統合テスト1件が5秒の制限を超えた。型検査・ビルドの完了後にテストワーカーを2つに絞り、既定のタイムアウトで全件が合格した。

検証はローカルで実施した。本番へはデプロイしておらず、本番 D1 への操作も実施していない。
