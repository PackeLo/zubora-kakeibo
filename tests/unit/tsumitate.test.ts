import { describe, expect, it } from "vitest";
import { detectTsumitate, type StatementRecord, type TsumitatePlan } from "@back/domain/tsumitate";

describe("detectTsumitate", () => {
  const date = "2026-11-10";

  it("detects the ¥10,000 gold contribution from the multi-metal account", () => {
    expect(detectTsumitate([{
      date: "2026-11-04", name: "金 定時定額買付金", amount: 10000, accountSection: "SBI 金・銀・プラチナ口座"
    }])).toEqual([{
      date: "2026-11-04", month: "2026-11", name: "金 定時定額買付金", amount: 10000,
      currency: "JPY", kind: "金", detection: "explicit", status: "confirmed"
    }]);
  });

  it("detects four SBI fund purchases totaling ¥52,900", () => {
    const items = [
      { name: "eMAXIS Slim 全世界株式（オール・カントリー）", amount: 24900 },
      { name: "eMAXIS 先進国リートインデックス（除く日本）", amount: 14000 },
      { name: "世界インフラ戦略ファンド（為替ヘッジなし／資産成長型）", amount: 6000 },
      { name: "SBI・V・米国増配株式インデックス・ファンド", amount: 8000 }
    ];
    const detected = detectTsumitate(items.map((item) => ({
      ...item, date, description: "るいとう", accountSection: "投資信託"
    })));
    expect(detected).toMatchObject(items.map((item) => ({
      ...item, kind: "投信", detection: "explicit", status: "confirmed"
    })));
    expect(detected.reduce((sum, item) => sum + item.amount, 0)).toBe(52900);
  });

  it.each([
    { name: "米ドル建て外債", description: "定時定額買付", accountSection: "外国債券" },
    { description: "債券積立", accountSection: "約定履歴" },
    { name: "米国国債", description: "自動買付", accountSection: "約定履歴" },
    { name: "国内社債", description: "定期買付", accountSection: "約定履歴" }
  ])("classifies explicit bond purchases using the instrument, section or description ($description)", (fields) => {
    expect(detectTsumitate([{ date, amount: 10000, ...fields }])).toMatchObject([
      { kind: "債券", detection: "explicit", status: "confirmed" }
    ]);
  });

  it.each([
    ["積立", "株式", "株式"],
    ["つみたて", "暗号資産", "暗号資産"],
    ["定額買付", "プラチナ", "プラチナ"],
    ["クレカ積立", "銀", "銀"],
    ["自動買付", "積立預金", "その他"],
    ["積み立て", "仮想通貨", "暗号資産"]
  ])("detects %s and classifies the %s section", (description, accountSection, kind) => {
    expect(detectTsumitate([{ date, name: "銘柄", description, accountSection, amount: 100 }]))
      .toMatchObject([{ kind, detection: "explicit", status: "confirmed" }]);
  });

  const buy: StatementRecord = { date: "2026-12-18", name: "ETF A", amount: 2500, currency: "JPY", accountSection: "株式", description: "買付" };
  const bondPlan: TsumitatePlan = {
    id: "tsp_bond", kind: "債券", namePattern: "ＵＳ１２３", cadence: "隔月を目安", expectedAmount: 50000,
    startMonth: "2026-10", endMonth: "2026-12", status: "active", note: null,
    createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z"
  };

  it("matches normalized codes and literal keys in purchase descriptions at the inclusive month limits", () => {
    expect(detectTsumitate([
      { date: "2026-10-01", instrumentCode: "us123", transactionType: "purchase", amount: 48100, accountSection: "約定履歴" },
      { date: "2026-12-31", description: "手動買付 (US123)", amount: 76500, accountSection: "約定履歴" }
    ], [bondPlan])).toMatchObject([
      { date: "2026-10-01", amount: 48100, kind: "債券", detection: "declared_plan", status: "confirmed" },
      { date: "2026-12-31", amount: 76500, kind: "債券", detection: "declared_plan", status: "confirmed" }
    ]);
    const fundPlan = { ...bondPlan, kind: "投信", namePattern: "ファンドA(為替+)" } as const;
    expect(detectTsumitate([{ ...buy, name: "ファンドＡ（為替＋）" }], [fundPlan])).toMatchObject([
      { kind: "投信", detection: "declared_plan", status: "confirmed" }
    ]);
  });

  it("excludes inactive plans, out-of-period purchases, similar codes, sales and transfers", () => {
    const trade = { ...buy, name: "米国国債 US123", accountSection: "外国債券" };
    expect(detectTsumitate([
      { ...trade, date: "2026-09-30" },
      { ...trade, date: "2027-01-01" },
      { ...trade, name: "米国国債 US1234" },
      { ...trade, description: "売却" },
      { ...trade, description: "振替", transactionType: "other" },
      { ...trade, description: "振替" }
    ], [bondPlan])).toEqual([]);
    expect(detectTsumitate([trade], [{ ...bondPlan, status: "ended" }])).toEqual([]);
  });

  it("does not infer bond contributions from equal purchases in consecutive months", () => {
    const trade = { ...buy, name: "米国国債", accountSection: "外国債券" };
    expect(detectTsumitate([trade, { ...trade, date: "2027-01-18" }])).toEqual([]);
  });

  it("uses consecutive distinct months across years and keeps inferred purchases as candidates", () => {
    const explicit = { ...buy, date: "2027-02-01", description: "定期買付" };
    expect(detectTsumitate([explicit, buy, { ...buy, date: "2027-01-31", name: "ＥＴＦ　Ａ" }])).toMatchObject([
      { month: "2027-02", detection: "explicit", status: "confirmed" },
      { month: "2026-12", detection: "recurring_inferred", status: "candidate" },
      { month: "2027-01", detection: "recurring_inferred", status: "candidate" }
    ]);
  });

  it("excludes same-month, non-consecutive and unrelated purchases", () => {
    expect(detectTsumitate([
      buy,
      { ...buy, date: "2026-12-28" },
      { ...buy, date: "2027-02-18" },
      { ...buy, date: "2027-01-18", amount: 2499 },
      { ...buy, date: "2027-01-18", accountSection: "別口座" },
      { ...buy, date: "2027-01-18", currency: "USD" },
      { ...buy, date: "2027-01-18", name: "ETF B" }
    ])).toEqual([]);
  });

  it("ignores transfers, refunds, sales and zero amounts even if the names include an explicit marker", () => {
    expect(detectTsumitate([
      buy,
      { ...buy, date: "2027-01-18", description: "振替" },
      { ...buy, description: "積立取消" },
      { ...buy, description: "つみたて売却" },
      { ...buy, description: "積立返金" },
      { ...buy, description: "積立の別口座振替", transactionType: "other" },
      { ...buy, description: "積立", amount: 0 }
    ])).toEqual([]);
  });
});
