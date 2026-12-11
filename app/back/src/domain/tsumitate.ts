import { DomainValidationError } from "./errors";
import { monthOf } from "./dates";

export type TsumitateDetection = "explicit" | "recurring_inferred" | "declared_plan";
export type TsumitateStatus = "confirmed" | "candidate";

export const tsumitatePlanKinds = ["債券", "投信", "株式", "金属", "暗号資産", "その他"] as const;
export type TsumitatePlanStatus = "active" | "ended";

export interface TsumitatePlanInput {
  kind: typeof tsumitatePlanKinds[number];
  namePattern: string;
  cadence: string;
  expectedAmount: number | null;
  startMonth: string;
  endMonth: string | null;
  note: string | null;
}

export interface TsumitatePlan extends TsumitatePlanInput {
  id: string;
  status: TsumitatePlanStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TsumitateCandidate {
  month: string;
  date: string;
  kind: string;
  name: string;
  amount: number;
  currency: string;
  detection: TsumitateDetection;
  status: TsumitateStatus;
}

export interface TsumitateEntry extends TsumitateCandidate {
  id: string;
  source: string;
  sourceRef: string | null;
  note: string | null;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface TsumitateRange {
  from: string;
  to: string;
}

export interface TsumitateKindTotal {
  month: string;
  kind: string;
  currency: string;
  amount: number;
  count: number;
}

export interface TsumitateNameTotal extends TsumitateKindTotal {
  name: string;
}

export interface StatementRecord {
  date: string;
  name?: string;
  description?: string;
  instrumentCode?: string;
  amount: number;
  currency?: string;
  accountSection: string;
  transactionType?: "purchase" | "other";
}

const explicitMarker = /クレカ積立|積み?立|つみたて|るいとう|定時定額|定額買付|定期買付|自動買付/;
const nonPurchase = /売却|売付|解約|取消|キャンセル|返金|償還|分配金|配当|利金/;
const purchase = /買付|買い付け|買入|購入/;

const fund = /投資信託|投信|ファンド/;
const bond = /債券|国債|社債|外債/;
const cryptoAsset = /暗号資産|仮想通貨/;
const equity = /株式/;
const metals = [
  { kind: "金", pattern: /(?:^|[\s・/／(（:：])(?:純金|金)(?=$|[\s・/／)）:：]|積み?立|つみたて|定時定額|定額|定期|自動|買付|口座|地金|ETF)|金地金|ゴールド/ },
  { kind: "プラチナ", pattern: /プラチナ|白金/ },
  { kind: "銀", pattern: /(?:^|[\s・/／(（:：])銀(?=$|[\s・/／)）:：]|積み?立|つみたて|定時定額|定額|定期|自動|買付|口座|地金|ETF)|銀地金/ }
];

function instrumentKind(text: string): string | undefined {
  if (fund.test(text)) return "投信";
  if (bond.test(text)) return "債券";
  if (cryptoAsset.test(text)) return "暗号資産";
  const matchingMetals = metals.filter(({ pattern }) => pattern.test(text));
  if (matchingMetals.length === 1) return matchingMetals[0].kind;
  if (equity.test(text)) return "株式";
}

function assetKind(name: string, description: string, section: string): string {
  const sectionKind = instrumentKind(section);
  // NOTE: 投信口座の銘柄名には「株式」や「債券」が含まれることがある。
  if (sectionKind === "投信") return sectionKind;
  return instrumentKind(name) ?? sectionKind ?? instrumentKind(description) ?? "その他";
}

function normalize(text: string): string {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function detectTsumitate(records: readonly StatementRecord[], plans: readonly TsumitatePlan[] = []): TsumitateCandidate[] {
  return detectTsumitateRecords(records, plans).map(({ candidate }) => candidate);
}

export function detectTsumitateRecords<T extends StatementRecord>(records: readonly T[], plans: readonly TsumitatePlan[]) {
  const activePlans = plans.filter(({ status }) => status === "active").map((plan) => {
    const pattern = normalize(plan.namePattern).toLowerCase();
    const literal = pattern.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
    const prefix = /^[a-z0-9]/.test(pattern) ? "(?<![a-z0-9])" : "";
    const suffix = /[a-z0-9]$/.test(pattern) ? "(?![a-z0-9])" : "";
    return { plan, pattern, matcher: new RegExp(prefix + literal + suffix) };
  }).sort((a, b) => b.pattern.length - a.pattern.length || a.plan.id.localeCompare(b.plan.id));

  const purchases = records.flatMap((record) => {
    const name = normalize(record.name ?? "");
    const description = normalize(record.description ?? "");
    const section = normalize(record.accountSection);
    const text = `${name} ${description}`;
    if (!Number.isSafeInteger(record.amount) || record.amount <= 0 || record.transactionType === "other") return [];
    if (record.transactionType !== "purchase" && nonPurchase.test(description || name)) return [];
    const explicit = explicitMarker.test(text);
    const isPurchase = record.transactionType === "purchase" || purchase.test(text);
    if (!explicit && (!isPurchase || (!name && !description && !record.instrumentCode))) return [];

    const month = monthOf(record.date);
    const instrumentCode = normalize(record.instrumentCode ?? "").toLowerCase();
    const plan = isPurchase ? activePlans.find(({ plan, pattern, matcher }) =>
      month >= plan.startMonth && (plan.endMonth === null || month <= plan.endMonth) &&
      (instrumentCode === pattern || matcher.test(name.toLowerCase()) || matcher.test(description.toLowerCase()))
    )?.plan : undefined;
    if (!explicit && !plan && !name) return [];
    const [year, monthNumber] = month.split("-").map(Number);
    const currency = (record.currency ?? "JPY").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new DomainValidationError("currency must be a three-letter code");
    const recurringKey = JSON.stringify([name, record.amount, currency, section]);
    return [{
      record, monthIndex: year * 12 + monthNumber, recurringKey, explicit, plan,
      trade: {
        month, name: record.name?.trim() || record.description?.trim() || record.instrumentCode?.trim() || "",
        date: record.date, kind: plan?.kind ?? assetKind(name, description, section), amount: record.amount, currency
      }
    }];
  });

  const monthsByPurchase = new Map<string, Set<number>>();
  for (const item of purchases) {
    const months = monthsByPurchase.get(item.recurringKey) ?? new Set<number>();
    months.add(item.monthIndex);
    monthsByPurchase.set(item.recurringKey, months);
  }

  return purchases.flatMap<{ record: T; candidate: TsumitateCandidate }>(({ record, explicit, plan, monthIndex, recurringKey, trade }) => {
    if (plan) return [{ record, candidate: { ...trade, detection: "declared_plan", status: "confirmed" } }];
    if (explicit) return [{ record, candidate: { ...trade, detection: "explicit", status: "confirmed" } }];
    // NOTE: 債券は購入最低単位で金額や間隔が変わるため、同額反復からは推定しない。
    if (trade.kind === "債券") return [];
    const months = monthsByPurchase.get(recurringKey)!;
    if (months.has(monthIndex - 1) || months.has(monthIndex + 1)) {
      return [{ record, candidate: { ...trade, detection: "recurring_inferred", status: "candidate" } }];
    }
    return [];
  });
}
