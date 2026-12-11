import type { TsumitatePlan, TsumitatePlanStatus } from "../../domain/tsumitate";
import type { TsumitatePlanRepository } from "../../ports/repositories";

export class MemoryTsumitatePlanRepository implements TsumitatePlanRepository {
  private readonly plans = new Map<string, TsumitatePlan>();

  async create(plan: TsumitatePlan) {
    this.plans.set(plan.id, { ...plan });
    return { ...plan };
  }

  async list(status?: TsumitatePlanStatus) {
    return [...this.plans.values()]
      .filter((plan) => !status || plan.status === status)
      .sort((a, b) => b.startMonth.localeCompare(a.startMonth) || a.id.localeCompare(b.id))
      .map((plan) => ({ ...plan }));
  }

  async end(id: string, endMonth: string, now: string) {
    const plan = this.plans.get(id);
    if (!plan) return null;
    if (plan.status === "ended" || endMonth < plan.startMonth) return { ...plan };
    const ended: TsumitatePlan = { ...plan, status: "ended", endMonth, updatedAt: now };
    this.plans.set(id, ended);
    return { ...ended };
  }
}
