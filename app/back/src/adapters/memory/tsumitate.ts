import type { TsumitateEntry, TsumitateNameTotal, TsumitateRange, TsumitateStatus } from "../../domain/tsumitate";
import type { TsumitateRepository } from "../../ports/repositories";

export class MemoryTsumitateRepository implements TsumitateRepository {
  private readonly entries = new Map<string, TsumitateEntry>();

  async list({ from, to }: TsumitateRange, status?: TsumitateStatus) {
    return [...this.entries.values()]
      .filter((entry) => entry.date >= from && entry.date <= to && (!status || entry.status === status))
      .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .map((entry) => ({ ...entry }));
  }

  async summarize(range: TsumitateRange, status: TsumitateStatus) {
    const entries = await this.list(range, status);
    const totals = new Map<string, TsumitateNameTotal>();
    for (const { month, kind, name, currency, amount } of entries) {
      const key = JSON.stringify([month, kind, name, currency]);
      const total = totals.get(key) ?? { month, kind, name, currency, amount: 0, count: 0 };
      total.amount += amount;
      total.count += 1;
      totals.set(key, total);
    }
    return [...totals.entries()].sort(([a], [b]) => a < b ? -1 : Number(a !== b)).map(([, total]) => total);
  }

  async upsert(entry: TsumitateEntry) {
    return this.save(entry);
  }

  async upsertMany(entries: readonly TsumitateEntry[]) {
    return entries.map((entry) => this.save(entry));
  }

  private save(entry: TsumitateEntry) {
    const previous = this.entries.get(entry.dedupeKey);
    if (previous?.status === "confirmed" && entry.status === "candidate") return { ...previous };
    if (previous) {
      const updated = { ...entry, id: previous.id, createdAt: previous.createdAt, updatedAt: previous.updatedAt };
      if ((Object.keys(updated) as (keyof TsumitateEntry)[]).every((key) => updated[key] === previous[key])) {
        return { ...previous };
      }
      entry = { ...updated, updatedAt: entry.updatedAt };
    }
    this.entries.set(entry.dedupeKey, { ...entry });
    return { ...entry };
  }
}
