import { tsumitatePlanListResultSchema, tsumitatePlanSchema } from "../contracts/tsumitate";
import type { TsumitatePlan, TsumitatePlanStatus } from "../../domain/tsumitate";
import type { TsumitatePlanRepository } from "../../ports/repositories";

const columns = `id, kind, name_pattern AS namePattern, cadence, expected_amount AS expectedAmount,
  start_month AS startMonth, end_month AS endMonth, status, note, created_at AS createdAt, updated_at AS updatedAt`;

export class D1TsumitatePlanRepository implements TsumitatePlanRepository {
  constructor(private readonly db: D1Database) {}

  async create(plan: TsumitatePlan) {
    const { id, kind, namePattern, cadence, expectedAmount, startMonth, endMonth, status, note, createdAt, updatedAt } = plan;
    const { results } = await this.db.prepare(`
      INSERT INTO tsumitate_plans (id, kind, name_pattern, cadence, expected_amount,
        start_month, end_month, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${columns}
    `).bind(id, kind, namePattern, cadence, expectedAmount, startMonth, endMonth, status, note, createdAt, updatedAt).all();
    return tsumitatePlanSchema.parse(results[0]);
  }

  async list(status?: TsumitatePlanStatus) {
    const { results } = await this.db.prepare(`
      SELECT ${columns} FROM tsumitate_plans ${status ? "WHERE status = ?" : ""}
      ORDER BY start_month DESC, id ASC
    `).bind(...(status ? [status] : [])).all();
    return tsumitatePlanListResultSchema.shape.items.parse(results);
  }

  async end(id: string, endMonth: string, now: string) {
    const [, stored] = await this.db.batch([
      this.db.prepare(`
        UPDATE tsumitate_plans SET status = 'ended', end_month = ?, updated_at = ?
        WHERE id = ? AND status = 'active' AND start_month <= ?
      `).bind(endMonth, now, id, endMonth),
      this.db.prepare(`SELECT ${columns} FROM tsumitate_plans WHERE id = ?`).bind(id)
    ]);
    return stored.results.length ? tsumitatePlanSchema.parse(stored.results[0]) : null;
  }
}
