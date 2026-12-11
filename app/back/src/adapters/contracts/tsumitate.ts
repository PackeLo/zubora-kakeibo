import { z } from "zod";
import { tsumitatePlanKinds } from "../../domain/tsumitate";
import type { TsumitateRange } from "../../domain/tsumitate";

const month = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const date = z.iso.date().regex(/^[1-9]/);
const status = z.enum(["confirmed", "candidate"]);
const detection = z.enum(["explicit", "recurring_inferred", "declared_plan"]);
const text = z.string().trim().min(1);
const currency = z.string().regex(/^[A-Z]{3}$/);

const periodFields = {
  month: month.optional().describe("対象月（YYYY-MM）。またはfromとtoの両方を指定する。"),
  from: date.optional().describe("期間の開始日（YYYY-MM-DD、当日を含む）。"),
  to: date.optional().describe("期間の終了日（YYYY-MM-DD、当日を含む）。")
};

function validPeriod(period: { month?: string; from?: string; to?: string }): boolean {
  if (period.month !== undefined) return period.from === undefined && period.to === undefined;
  return period.from !== undefined && period.to !== undefined && period.from <= period.to;
}

const periodError = "monthだけ、またはfromとtoを開始日≦終了日で指定してください。";
export const tsumitateListSchema = z.object({ ...periodFields, status: status.optional() })
  .refine(validPeriod, periodError).brand<"TsumitateList">();
export const tsumitateSummarySchema = z.object({ ...periodFields, status: status.default("confirmed") })
  .refine(validPeriod, periodError).brand<"TsumitateSummary">();

export function tsumitateRange(period: z.output<typeof tsumitateListSchema> | z.output<typeof tsumitateSummarySchema>): TsumitateRange {
  if (period.month) {
    const [year, monthNumber] = period.month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    return { from: `${period.month}-01`, to: `${period.month}-${lastDay}` };
  }
  return { from: period.from!, to: period.to! };
}

const entryFields = {
  date,
  kind: text,
  name: text,
  amount: z.int().positive(),
  currency,
  source: text,
  sourceRef: text.nullable(),
  detection,
  status,
  note: z.string().nullable(),
  dedupeKey: text.max(512).describe("同じ取引に繰り返し使う取得元・口座・取引ID等からなる一意キー。")
};

export const tsumitateUpsertSchema = z.object({
  ...entryFields,
  month: month.optional().describe("所属月。省略可。指定時はdateの月と一致させる。"),
  currency: currency.default("JPY"),
  sourceRef: entryFields.sourceRef.default(null),
  note: entryFields.note.default(null)
}).refine((entry) => !entry.month || entry.date.startsWith(entry.month), { path: ["month"], message: "dateの月と一致させてください。" })
  .refine((entry) => entry.detection !== "recurring_inferred" || entry.status === "candidate", {
    path: ["status"], message: "繰り返し推定で見つけた積立はcandidateで登録してください。"
  }).refine((entry) => entry.detection !== "declared_plan" || entry.status === "confirmed", {
    path: ["status"], message: "宣言プランに一致した積立はconfirmedで登録してください。"
  }).brand<"TsumitateUpsert">();

export const tsumitateEntrySchema = z.object({
  ...entryFields, id: z.string(), month, createdAt: z.iso.datetime(), updatedAt: z.iso.datetime()
});
export const tsumitateListResultSchema = z.object({ items: z.array(tsumitateEntrySchema) });
const kindTotal = z.object({ month, kind: text, currency, amount: z.int().positive(), count: z.int().positive() });
export const tsumitateSummaryResultSchema = z.object({
  status,
  kindTotals: z.array(kindTotal),
  nameTotals: z.array(kindTotal.extend({ name: text }))
});

const planFields = {
  kind: z.enum(tsumitatePlanKinds),
  namePattern: text.describe("明細の銘柄名・摘要に含まれる文字列、または銘柄コード。"),
  cadence: text.describe("本人が申告した周期のメモ。例: monthly、bimonthly、irregular。"),
  expectedAmount: z.int().positive().nullable().describe("参考金額。通貨の最小単位で、変動する場合はnull。"),
  startMonth: month.describe("開始月（YYYY-MM、当月を含む）。"),
  endMonth: month.nullable().describe("予定終了月（YYYY-MM、当月を含む）。"),
  note: z.string().nullable()
};
const planStatus = z.enum(["active", "ended"]);
export const tsumitatePlanCreateSchema = z.object({
  ...planFields,
  expectedAmount: planFields.expectedAmount.default(null),
  endMonth: planFields.endMonth.default(null),
  note: planFields.note.default(null)
}).refine(({ startMonth, endMonth }) => endMonth === null || endMonth >= startMonth, {
  path: ["endMonth"], message: "終了月は開始月以降を指定してください。"
}).brand<"TsumitatePlanCreate">();
export const tsumitatePlanListSchema = z.object({ status: planStatus.optional() });
export const tsumitatePlanEndSchema = z.object({
  id: text,
  endMonth: month.describe("終了月（YYYY-MM）。終了したプランは直ちに以後の照合対象から外れる。")
});
export const tsumitatePlanSchema = z.object({
  ...planFields, id: text, status: planStatus, createdAt: z.iso.datetime(), updatedAt: z.iso.datetime()
});
export const tsumitatePlanListResultSchema = z.object({ items: z.array(tsumitatePlanSchema) });

const statementRecordSchema = z.object({
  date,
  name: text.optional(),
  description: text.optional(),
  instrumentCode: text.optional(),
  accountSection: text,
  transactionType: z.enum(["purchase", "other"]).optional().describe("明細で買付と確認できた場合はpurchase、非買付はother。"),
  amount: z.int().describe("通貨の最小単位の整数。正の買付金額が照合対象。"),
  currency: currency.optional(),
  source: entryFields.source,
  sourceRef: entryFields.sourceRef.default(null),
  note: entryFields.note.default(null),
  dedupeKey: entryFields.dedupeKey
}).refine((record) => record.name || record.description || record.instrumentCode, {
  message: "銘柄名、摘要、銘柄コードのいずれかを指定してください。"
});
export const tsumitateStatementSchema = z.object({
  records: z.array(statementRecordSchema).min(1).max(20)
}).refine(({ records }) => new Set(records.map((record) => record.dedupeKey)).size === records.length, {
  path: ["records"], message: "同じ明細のdedupeKeyは1回だけ指定してください。"
}).brand<"TsumitateStatement">();
