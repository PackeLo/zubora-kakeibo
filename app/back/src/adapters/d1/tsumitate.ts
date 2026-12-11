import { z } from "zod";
import type { TsumitateEntry, TsumitateRange, TsumitateStatus } from "../../domain/tsumitate";
import type { TsumitateRepository } from "../../ports/repositories";
import { tsumitateEntrySchema, tsumitateSummaryResultSchema } from "../contracts/tsumitate";

const columns = `id, month, date, kind, name, amount, currency, source,
  source_ref AS sourceRef, detection, status, note, dedupe_key AS dedupeKey,
  created_at AS createdAt, updated_at AS updatedAt`;

const upsertSql = `
  INSERT INTO tsumitate
    (id, month, date, kind, name, amount, currency, source, source_ref, detection, status, note, dedupe_key, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(dedupe_key) DO UPDATE SET
    month = excluded.month, date = excluded.date, kind = excluded.kind, name = excluded.name,
    amount = excluded.amount, currency = excluded.currency, source = excluded.source,
    source_ref = excluded.source_ref, detection = excluded.detection, status = excluded.status,
    note = excluded.note, updated_at = excluded.updated_at
  WHERE (tsumitate.status <> 'confirmed' OR excluded.status = 'confirmed')
    AND (tsumitate.date, tsumitate.kind, tsumitate.name, tsumitate.amount, tsumitate.currency,
         tsumitate.source, tsumitate.source_ref, tsumitate.detection, tsumitate.status, tsumitate.note)
    IS NOT (excluded.date, excluded.kind, excluded.name, excluded.amount, excluded.currency,
            excluded.source, excluded.source_ref, excluded.detection, excluded.status, excluded.note)
`;

export class D1TsumitateRepository implements TsumitateRepository {
  constructor(private readonly db: D1Database) {}

  async list({ from, to }: TsumitateRange, status?: TsumitateStatus) {
    const statusClause = status ? "AND status = ?" : "";
    const values = status ? [from, to, status] : [from, to];
    const { results } = await this.db.prepare(`
      SELECT ${columns} FROM tsumitate
      WHERE date BETWEEN ? AND ? ${statusClause}
      ORDER BY date DESC, id ASC
    `).bind(...values).all();
    return z.array(tsumitateEntrySchema).parse(results);
  }

  async summarize({ from, to }: TsumitateRange, status: TsumitateStatus) {
    const { results } = await this.db.prepare(`
      SELECT month, kind, name, currency, SUM(amount) AS amount, COUNT(*) AS count
      FROM tsumitate
      WHERE date BETWEEN ? AND ? AND status = ?
      GROUP BY month, kind, name, currency
      ORDER BY month, kind, name, currency
    `).bind(from, to, status).all();
    return tsumitateSummaryResultSchema.shape.nameTotals.parse(results);
  }

  async upsert(entry: TsumitateEntry) {
    const [stored] = await this.upsertMany([entry]);
    return stored;
  }

  async upsertMany(entries: readonly TsumitateEntry[]) {
    if (entries.length === 0) return [];
    const results = await this.db.batch(entries.flatMap((entry) => this.upsertStatements(entry)));
    return entries.map((_, index) => tsumitateEntrySchema.parse(results[index * 2 + 1].results[0]));
  }

  private upsertStatements(entry: TsumitateEntry) {
    const { id, month, date, kind, name, amount, currency, source, sourceRef, detection,
      status, note, dedupeKey, createdAt, updatedAt } = entry;
    return [
      this.db.prepare(upsertSql).bind(id, month, date, kind, name, amount, currency, source,
        sourceRef, detection, status, note, dedupeKey, createdAt, updatedAt),
      this.db.prepare(`SELECT ${columns} FROM tsumitate WHERE dedupe_key = ?`).bind(dedupeKey)
    ];
  }
}
