import type { Actor } from "../../domain/types";
import { AppError } from "../../application/errors";

export const scopeDescriptions = {
  "kakeibo:read": "家計の分類・明細・集計・金融資産・積立を読む",
  "kakeibo:import": "レシートなどを確認待ちの下書きとして登録する",
  "kakeibo:drafts:write": "確認待ちの明細を編集する",
  "kakeibo:entries:post": "信頼度95%超の確認待ち明細を検証して家計簿へ確定する",
  "kakeibo:entries:write": "確定済みの家計簿明細を編集し、積立の記録を登録・更新してプランを登録・終了する",
  "kakeibo:taxonomy:write": "カテゴリ・タグを登録、編集、削除または無効化する（管理者のみ）",
  "kakeibo:assets:write": "家族の金融資産を登録、編集、無効化する",
  "kakeibo:tsumitate:write": "積立プランを登録・終了し、見回りの積立記録を登録・更新する",
  offline_access: "接続を更新して継続利用する"
} as const;
export type KakeiboScope = keyof typeof scopeDescriptions;
export const supportedScopes = Object.keys(scopeDescriptions);

export function assertGrantScopes(scopes: string[], actor: Actor): void {
  for (const scope of scopes) {
    if (!supportedScopes.includes(scope)) throw new AppError("FORBIDDEN", "unsupported scope");
    if (scope === "kakeibo:taxonomy:write" && actor.role !== "admin") {
      throw new AppError("FORBIDDEN", "分類の変更は管理者のみ許可できます。");
    }
  }
}
