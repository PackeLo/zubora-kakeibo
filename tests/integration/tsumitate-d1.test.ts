// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { expect, it } from "vitest";
import { D1TsumitateRepository } from "@back/adapters/d1/tsumitate";
import { D1TsumitatePlanRepository } from "@back/adapters/d1/tsumitatePlans";
import type { TsumitateEntry, TsumitatePlan } from "@back/domain/tsumitate";

function sqliteD1(sqlite: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      return {
        bind(...params: SQLInputValue[]) {
          return { all: async () => ({ results: statement.all(...params) }) };
        }
      };
    },
    async batch(statements: { all: () => Promise<unknown> }[]) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  } as unknown as D1Database;
}

it.skipIf(!isBuiltin("node:sqlite"))("applies all migrations and persists, deduplicates and aggregates tsumitate using the D1 SQL", async () => {
  const sqliteModule: typeof import("node:sqlite") = createRequire(import.meta.url)("node:sqlite");
  const sqlite = new sqliteModule.DatabaseSync(":memory:");
  try {
    const migrations = new URL("../../migrations/", import.meta.url);
    for (const file of readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort()) {
      sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));
    }
    const repository = new D1TsumitateRepository(sqliteD1(sqlite));
    const entry: TsumitateEntry = {
      id: "tsu_test", month: "2026-11", date: "2026-11-10", kind: "投信", name: "ファンドA", amount: 24900,
      currency: "JPY", source: "約定履歴", sourceRef: null, note: null, dedupeKey: "account:tx-1",
      detection: "recurring_inferred", status: "candidate", createdAt: "2026-11-20T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z"
    };
    const later = "2026-12-01T00:00:00Z";
    expect(await repository.upsert(entry)).toEqual(entry);
    expect(await repository.upsert({ ...entry, id: "retry", updatedAt: later })).toEqual(entry);
    const corrected = { ...entry, amount: 25000, status: "confirmed", detection: "explicit", sourceRef: "tx-1", updatedAt: later } as const;
    expect(await repository.upsert({ ...corrected, id: "retry", createdAt: later })).toEqual(corrected);
    expect(await repository.upsert(entry)).toEqual(corrected);
    await repository.upsert({ ...corrected, id: "tsu_test2", dedupeKey: "account:tx-2", date: "2026-11-30", amount: 100 });
    await repository.upsert({ ...entry, id: "tsu_test3", dedupeKey: "account:tx-3", date: "2026-11-11", amount: 111 });
    const range = { from: "2026-11-10", to: "2026-11-30" };
    expect((await repository.list(range)).map(({ id }) => id)).toEqual(["tsu_test2", "tsu_test3", "tsu_test"]);
    expect(await repository.list(range, "candidate")).toMatchObject([{ id: "tsu_test3" }]);
    expect(await repository.summarize(range, "confirmed")).toEqual([
      { month: "2026-11", kind: "投信", name: "ファンドA", currency: "JPY", amount: 25100, count: 2 }
    ]);
    await expect(repository.upsert({ ...entry, date: "2026-11-31" })).rejects.toThrow(/CHECK constraint failed/);
    await expect(repository.upsert({ ...entry, status: "confirmed" })).rejects.toThrow(/CHECK constraint failed/);
    expect(await repository.list(range, "confirmed")).toHaveLength(2);
  } finally { sqlite.close(); }
});

it.skipIf(!isBuiltin("node:sqlite"))("preserves existing contribution rows across the plan migration and enforces detection statuses", async () => {
  const { DatabaseSync }: typeof import("node:sqlite") = createRequire(import.meta.url)("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(readFileSync(new URL("../../migrations/0005_tsumitate.sql", import.meta.url), "utf8"));
    const repository = new D1TsumitateRepository(sqliteD1(sqlite));
    const legacy = {
      id: "tsu_legacy", month: "2026-11", date: "2026-11-10", kind: "投信", name: "ファンドA", amount: 24900,
      currency: "JPY", source: "約定履歴", sourceRef: "証跡", note: "旧データ", dedupeKey: "legacy:1",
      detection: "explicit", status: "confirmed", createdAt: "2026-11-20T00:00:00Z", updatedAt: "2026-11-21T00:00:00Z"
    } as const;
    const candidate = { ...legacy, id: "tsu_candidate", dedupeKey: "legacy:2", detection: "recurring_inferred", status: "candidate" } as const;
    await repository.upsertMany([legacy, candidate]);
    sqlite.exec(readFileSync(new URL("../../migrations/0006_tsumitate_plans.sql", import.meta.url), "utf8"));
    const range = { from: "2026-11-01", to: "2026-11-30" };
    expect(await repository.list(range)).toEqual([candidate, legacy]);
    const declared = { ...legacy, id: "tsu_declared", dedupeKey: "bond:1", detection: "declared_plan", kind: "債券" } as const;
    expect(await repository.upsertMany([declared])).toEqual([declared]);
    await expect(repository.upsertMany([
      { ...declared, id: "tsu_rolled_back", dedupeKey: "bond:2" },
      { ...declared, status: "candidate" }
    ])).rejects.toThrow(/CHECK constraint failed/);
    expect(await repository.list(range, "confirmed")).toEqual([declared, legacy]);
  } finally { sqlite.close(); }
});

it.skipIf(!isBuiltin("node:sqlite"))("stores nullable plan fields and ends a plan only once and within its date range", async () => {
  const { DatabaseSync }: typeof import("node:sqlite") = createRequire(import.meta.url)("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  try {
    for (const file of ["0005_tsumitate.sql", "0006_tsumitate_plans.sql"]) {
      sqlite.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
    }
    const plans = new D1TsumitatePlanRepository(sqliteD1(sqlite));
    const plan: TsumitatePlan = {
      id: "tsp_bond", kind: "債券", namePattern: "米国国債", cadence: "隔月", startMonth: "2026-10",
      endMonth: null, expectedAmount: null, note: null, status: "active",
      createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z"
    };
    expect(await plans.create(plan)).toEqual(plan);
    expect(await plans.list()).toEqual([plan]);
    expect(await plans.list("active")).toEqual([plan]);
    const now = "2026-12-01T00:00:00Z";
    expect(await plans.end("missing", "2026-12", now)).toBeNull();
    expect(await plans.end(plan.id, "2026-09", now)).toEqual(plan);
    const ended = { ...plan, status: "ended", endMonth: "2026-12", updatedAt: now };
    expect(await plans.end(plan.id, "2026-12", now)).toEqual(ended);
    expect(await plans.end(plan.id, "2027-01", "2027-01-01T00:00:00Z")).toEqual(ended);
    expect(await plans.list("active")).toEqual([]);
    expect(await plans.list("ended")).toEqual([ended]);
    await expect(plans.create({ ...plan, id: "invalid", expectedAmount: 0 })).rejects.toThrow(/CHECK constraint failed/);
  } finally { sqlite.close(); }
});
