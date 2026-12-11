import type { Actor, ArchiveExport, ArchiveYear, Category, DuplicateExclusion, Entry, EntryFilters, EntrySource, EntrySourceItem, EntryType, EntryWithDetails, FinancialAsset, Receipt, ReceiptFilters, ReceiptPage, ReceiptTotal, ReceiptView, SourceType, SummaryFilters, Tag, User } from "../../domain/types";
import type {
  HouseholdOverview,
  ArchiveRepository,
  CategorySummary,
  DailySummary,
  DuplicateRepository,
  EntryRepository,
  EntrySourceItemRepository,
  EntrySourceRepository,
  SourceItemFilters,
  FinancialAssetRepository,
  MonthlySummary,
  ReceiptRepository,
  SummaryRepository,
  TaxonomyRepository,
  UnitOfWork,
  UserRepository
} from "../../ports/repositories";
import { daysBetween, monthOf, nowIso } from "../../domain/dates";
import { MemoryTsumitateRepository } from "./tsumitate";
import { MemoryTsumitatePlanRepository } from "./tsumitatePlans";

export class InMemoryUnitOfWork implements UnitOfWork {
  users = new MemoryUserRepository();
  taxonomy = new MemoryTaxonomyRepository(() => ({
    entries: [...this.entries.rows.values()],
    items: [...this.entrySourceItems.rows.values()],
    entryTags: [...this.entries.entryTags.values()]
  }));
  entrySources = new MemoryEntrySourceRepository(() => [...this.entrySourceItems.rows.values()]);
  entrySourceItems = new MemoryEntrySourceItemRepository();
  duplicates = new MemoryDuplicateRepository();
  financialAssets = new MemoryFinancialAssetRepository();
  tsumitate = new MemoryTsumitateRepository();
  tsumitatePlans = new MemoryTsumitatePlanRepository();
  archives = new MemoryArchiveRepository();
  entries: MemoryEntryRepository;
  receipts: ReceiptRepository;
  summaries: SummaryRepository;

  constructor() {
    this.entries = new MemoryEntryRepository(this.taxonomy, this.entrySources, this.entrySourceItems);
    this.receipts = new MemoryReceiptRepository(this.entries);
    this.summaries = new MemorySummaryRepository(this.entries);
  }
}

class MemoryUserRepository implements UserRepository {
  rows = new Map<string, User>();

  async listActive(): Promise<User[]> {
    return [...this.rows.values()].filter((user) => user.isActive);
  }

  async findById(id: string): Promise<User | null> {
    return this.rows.get(id) ?? null;
  }

  async upsertAccessUser(actor: Actor): Promise<User> {
    const now = nowIso();
    const existing = this.rows.get(actor.id);
    const user: User = existing
      ? { ...existing, displayName: actor.displayName, role: actor.role, updatedAt: now }
      : {
          id: actor.id,
          passwordHash: "memory",
          displayName: actor.displayName,
          role: actor.role,
          isActive: true,
          createdAt: now,
          updatedAt: now
        };
    this.rows.set(actor.id, user);
    return user;
  }
}

class MemoryTaxonomyRepository implements TaxonomyRepository {
  categories = new Map<string, Category>();
  tags = new Map<string, Tag>();
  constructor(private readonly references: () => { entries: Entry[]; items: EntrySourceItem[]; entryTags: string[][] }) {}

  async listCategories(includeInactive = false): Promise<Category[]> {
    return [...this.categories.values()].filter((row) => includeInactive || row.isActive).sort((a, b) => a.kind.localeCompare(b.kind) || a.sortOrder - b.sortOrder);
  }

  async listTags(includeInactive = false): Promise<Tag[]> {
    return [...this.tags.values()].filter((row) => includeInactive || row.isActive).sort((a, b) => a.name.localeCompare(b.name));
  }

  async findCategoryById(id: string): Promise<Category | null> {
    return this.categories.get(id) ?? null;
  }

  async findCategoryByCode(code: string, kind?: EntryType): Promise<Category | null> {
    return [...this.categories.values()].find((category) => category.code === code && (!kind || category.kind === kind)) ?? null;
  }

  async findTagById(id: string): Promise<Tag | null> {
    return this.tags.get(id) ?? null;
  }

  async createCategory(category: Category): Promise<Category> {
    this.categories.set(category.id, category);
    return category;
  }

  async updateCategory(id: string, patch: Partial<Omit<Category, "id" | "createdAt">>): Promise<Category> {
    const existing = this.categories.get(id);
    if (!existing) throw new Error("category not found");
    const next = { ...existing, ...defined(patch) };
    this.categories.set(id, next);
    return next;
  }

  async deleteCategory(id: string): Promise<void> {
    this.categories.delete(id);
  }

  async countCategoryReferences(id: string) {
    const rows = this.references();
    return {
      entries: rows.entries.filter((entry) => entry.categoryId === id).length,
      entrySourceItems: rows.items.filter((item) => item.categoryIdGuess === id).length
    };
  }

  async createTag(tag: Tag): Promise<Tag> {
    this.tags.set(tag.id, tag);
    return tag;
  }

  async updateTag(id: string, patch: Partial<Omit<Tag, "id" | "createdAt">>): Promise<Tag> {
    const existing = this.tags.get(id);
    if (!existing) throw new Error("tag not found");
    const next = { ...existing, ...defined(patch) };
    this.tags.set(id, next);
    return next;
  }

  async deleteTag(id: string): Promise<void> {
    this.tags.delete(id);
  }

  async countTagReferences(id: string, name: string) {
    const rows = this.references();
    return {
      entries: rows.entryTags.filter((ids) => ids.includes(id)).length,
      entrySourceItems: rows.items.filter((item) => (JSON.parse(item.tagsJson ?? "[]") as string[]).includes(name)).length
    };
  }
}

class MemoryEntrySourceRepository implements EntrySourceRepository {
  rows = new Map<string, EntrySource>();
  constructor(private readonly sourceItems: () => EntrySourceItem[]) {}

  async list(): Promise<EntrySource[]> {
    return [...this.rows.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findById(id: string): Promise<EntrySource | null> {
    return this.rows.get(id) ?? null;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<EntrySource | null> {
    return [...this.rows.values()].find((source) => source.idempotencyKey === idempotencyKey) ?? null;
  }

  async create(source: EntrySource): Promise<EntrySource> {
    this.rows.set(source.id, source);
    return source;
  }

  async update(id: string, patch: Partial<EntrySource>): Promise<EntrySource> {
    const existing = this.rows.get(id);
    if (!existing) throw new Error("source not found");
    const next = { ...existing, ...defined(patch) };
    this.rows.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
  }

  async refreshStatus(id: string) {
    const existing = this.rows.get(id);
    if (!existing) throw new Error("source not found");
    const items = this.sourceItems().filter((item) => item.entrySourceId === id);
    const remainingItems = items.filter((item) => item.status === "pending").length;
    const status: EntrySource["status"] = remainingItems === 0 ? "posted" : remainingItems === items.length ? "pending" : "partially_posted";
    this.rows.set(id, { ...existing, status, updatedAt: nowIso() });
    return { sourceId: id, status, remainingItems };
  }
}

class MemoryEntrySourceItemRepository implements EntrySourceItemRepository {
  rows = new Map<string, EntrySourceItem>();

  async list(filters: SourceItemFilters): Promise<EntrySourceItem[]> {
    return [...this.rows.values()].filter((item) => {
      if (filters.status && item.status !== filters.status) return false;
      if (filters.type && item.entryType !== filters.type) return false;
      if (filters.entrySourceId && item.entrySourceId !== filters.entrySourceId) return false;
      if (filters.from && (!item.entryDate || item.entryDate < filters.from)) return false;
      if (filters.to && (!item.entryDate || item.entryDate > filters.to)) return false;
      return true;
    });
  }

  async listBySourceId(entrySourceId: string): Promise<EntrySourceItem[]> {
    return [...this.rows.values()].filter((item) => item.entrySourceId === entrySourceId).sort((a, b) => a.itemIndex - b.itemIndex);
  }

  async findById(id: string): Promise<EntrySourceItem | null> {
    return this.rows.get(id) ?? null;
  }

  async create(item: EntrySourceItem): Promise<EntrySourceItem> {
    this.rows.set(item.id, item);
    return item;
  }

  async update(id: string, patch: Partial<EntrySourceItem>): Promise<EntrySourceItem> {
    const existing = this.rows.get(id);
    if (!existing) throw new Error("item not found");
    const next = { ...existing, ...defined(patch) };
    this.rows.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
  }

  async deleteBySourceId(entrySourceId: string): Promise<void> {
    for (const item of [...this.rows.values()]) if (item.entrySourceId === entrySourceId) this.rows.delete(item.id);
  }

  async updatePending(item: EntrySourceItem, expectedUpdatedAt: string): Promise<EntrySourceItem | null> {
    const existing = this.rows.get(item.id);
    if (!existing || existing.status !== "pending" || existing.updatedAt !== expectedUpdatedAt) return null;
    this.rows.set(item.id, item);
    return item;
  }

  async deletePending(id: string, expectedUpdatedAt: string): Promise<boolean> {
    const item = this.rows.get(id);
    if (!item || item.status !== "pending" || item.updatedAt !== expectedUpdatedAt) return false;
    return this.rows.delete(id);
  }

  async countBySourceId(entrySourceId: string): Promise<number> {
    return [...this.rows.values()].filter((item) => item.entrySourceId === entrySourceId).length;
  }
}

class MemoryEntryRepository implements EntryRepository {
  rows = new Map<string, Entry>();
  entryTags = new Map<string, string[]>();

  constructor(
    private readonly taxonomy: MemoryTaxonomyRepository,
    private readonly entrySources: MemoryEntrySourceRepository,
    private readonly entrySourceItems: MemoryEntrySourceItemRepository
  ) {}

  async list(filters: EntryFilters): Promise<EntryWithDetails[]> {
    const rows = [...this.rows.values()].filter((entry) => {
      if (filters.type && entry.entryType !== filters.type) return false;
      if (filters.from && entry.entryDate < filters.from) return false;
      if (filters.to && entry.entryDate > filters.to) return false;
      if (filters.categoryIds?.length && (!entry.categoryId || !filters.categoryIds.includes(entry.categoryId))) return false;
      if (entry.categoryId && filters.excludedCategoryIds?.includes(entry.categoryId)) return false;
      if (filters.subjectUserIds?.length && (!entry.subjectUserId || !filters.subjectUserIds.includes(entry.subjectUserId))) return false;
      if (filters.registeredByEmails?.length) {
        const source = entry.entrySourceId ? this.entrySources.rows.get(entry.entrySourceId) : undefined;
        if (!source?.createdBy || !filters.registeredByEmails.includes(source.createdBy)) return false;
      }
      const tagIds = this.entryTags.get(entry.id) ?? [];
      if (filters.tagIds?.length && !filters.tagIds.some((id) => tagIds.includes(id))) return false;
      if (filters.excludedTagIds?.some((id) => tagIds.includes(id))) return false;
      if (filters.receiptIds?.length && (!entry.receiptId || !filters.receiptIds.includes(entry.receiptId))) return false;
      return !entry.archivedAt;
    });
    return Promise.all(rows.slice(0, filters.limit ?? rows.length).map((entry) => this.withDetails(entry)));
  }

  async findById(id: string): Promise<EntryWithDetails | null> {
    const entry = this.rows.get(id);
    return entry ? this.withDetails(entry) : null;
  }

  async create(entry: Entry, tagIds: string[]): Promise<EntryWithDetails> {
    this.rows.set(entry.id, entry);
    this.entryTags.set(entry.id, tagIds);
    return this.withDetails(entry);
  }

  async postSourceItem(entry: Entry, tagIds: string[], item: EntrySourceItem, expectedUpdatedAt: string): Promise<EntryWithDetails | null> {
    const current = this.entrySourceItems.rows.get(item.id);
    if (!current || current.status !== "pending" || current.updatedAt !== expectedUpdatedAt) return null;
    if ([...this.rows.values()].some((row) => row.entrySourceItemId === item.id)) return null;
    this.rows.set(entry.id, entry);
    this.entryTags.set(entry.id, [...tagIds]);
    this.entrySourceItems.rows.set(item.id, item);
    await this.entrySources.refreshStatus(item.entrySourceId);
    return this.withDetails(entry);
  }

  async update(entry: Entry, expectedRevision: string, tagIds?: string[]): Promise<EntryWithDetails | null> {
    const existing = this.rows.get(entry.id);
    if (!existing || existing.archivedAt || existing.revision !== expectedRevision) return null;
    if (existing.receiptId && entry.entryType !== "expense") return null;
    this.rows.set(entry.id, { ...entry, receiptId: existing.receiptId });
    if (tagIds !== undefined) this.entryTags.set(entry.id, [...tagIds]);
    return this.withDetails(entry);
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
    this.entryTags.delete(id);
  }

  async listDuplicateCandidates(input: { item: EntrySourceItem; sourceType: SourceType; days: number }): Promise<EntryWithDetails[]> {
    const rows = await this.list({ type: input.item.entryType });
    return rows.filter((entry) => input.item.amount === entry.amount && input.item.entryDate && daysBetween(input.item.entryDate, entry.entryDate) <= input.days);
  }

  async listByYear(year: number): Promise<EntryWithDetails[]> {
    return this.list({ from: `${year}-01-01`, to: `${year}-12-31` });
  }

  async deleteByYear(year: number): Promise<void> {
    for (const entry of await this.listByYear(year)) this.rows.delete(entry.id);
  }

  private async withDetails(entry: Entry): Promise<EntryWithDetails> {
    const category = entry.categoryId ? await this.taxonomy.findCategoryById(entry.categoryId) : null;
    const tags = await Promise.all((this.entryTags.get(entry.id) ?? []).map((tagId) => this.taxonomy.findTagById(tagId)));
    return {
      ...entry,
      category,
      tags: tags.filter((tag): tag is Tag => Boolean(tag)),
      source: entry.entrySourceId ? await this.entrySources.findById(entry.entrySourceId) : null,
      sourceItem: entry.entrySourceItemId ? await this.entrySourceItems.findById(entry.entrySourceItemId) : null
    };
  }
}

class MemoryReceiptRepository implements ReceiptRepository {
  rows = new Map<string, Receipt>();

  constructor(private readonly entries: MemoryEntryRepository) {}

  async list(filters: ReceiptFilters): Promise<ReceiptPage> {
    const views: ReceiptView[] = [];
    for (const receipt of this.rows.values()) {
      const entries = await this.entries.list({ receiptIds: [receipt.id] });
      if (entries.length === 0 || !entries.some((entry) => receiptEntryMatches(entry, filters))) continue;
      views.push(memoryReceiptView(receipt, entries));
    }
    views.sort((a, b) => b.toDate.localeCompare(a.toDate) || b.updatedAt.localeCompare(a.updatedAt));
    const totalItems = views.length;
    const start = (filters.page - 1) * filters.pageSize;
    const totalsByCurrency = new Map<string, number>();
    for (const view of views) {
      for (const total of view.totals) {
        totalsByCurrency.set(total.currency, (totalsByCurrency.get(total.currency) ?? 0) + total.amount);
      }
    }
    return {
      items: views.slice(start, start + filters.pageSize),
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / filters.pageSize),
      filteredReceiptTotals: [...totalsByCurrency.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, amount]) => ({ currency, amount }))
    };
  }

  async findById(id: string): Promise<Receipt | null> {
    return this.rows.get(id) ?? null;
  }

  async findByEntrySourceId(entrySourceId: string): Promise<Receipt | null> {
    return [...this.rows.values()].find((receipt) => receipt.entrySourceId === entrySourceId) ?? null;
  }

  async ensureForEntrySource(receipt: Receipt): Promise<Receipt> {
    const existing = receipt.entrySourceId ? await this.findByEntrySourceId(receipt.entrySourceId) : null;
    if (existing) return existing;
    this.rows.set(receipt.id, receipt);
    return receipt;
  }

  async create(receipt: Receipt, entryIds: string[]): Promise<Receipt | null> {
    if (entryIds.length < 2 || new Set(entryIds).size !== entryIds.length) return null;
    const entries = entryIds.map((entryId) => this.entries.rows.get(entryId));
    if (entries.some((entry) => !entry || entry.entryType !== "expense" || entry.receiptId || entry.archivedAt)) return null;
    this.rows.set(receipt.id, receipt);
    for (const [index, entryId] of entryIds.entries()) {
      const entry = entries[index]!;
      this.entries.rows.set(entryId, { ...entry, receiptId: receipt.id });
    }
    return receipt;
  }

  async update(id: string, patch: Partial<Receipt>): Promise<Receipt> {
    const existing = this.rows.get(id);
    if (!existing) throw new Error("receipt not found");
    const next = { ...existing, ...defined(patch) };
    this.rows.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    for (const [entryId, entry] of this.entries.rows) {
      if (entry.receiptId === id) this.entries.rows.set(entryId, { ...entry, receiptId: null });
    }
    this.rows.delete(id);
  }

  async deleteIfEmpty(id: string): Promise<void> {
    if (![...this.entries.rows.values()].some((entry) => entry.receiptId === id)) this.rows.delete(id);
  }

  async deleteIfEmptyByEntrySourceId(entrySourceId: string): Promise<void> {
    const receipt = await this.findByEntrySourceId(entrySourceId);
    if (receipt) await this.deleteIfEmpty(receipt.id);
  }

  async deleteAllEmpty(): Promise<void> {
    for (const receipt of [...this.rows.values()]) await this.deleteIfEmpty(receipt.id);
  }
}

class MemoryFinancialAssetRepository implements FinancialAssetRepository {
  rows = new Map<string, FinancialAsset>();

  async list(includeInactive = false): Promise<FinancialAsset[]> {
    return [...this.rows.values()].filter((asset) => includeInactive || asset.isActive);
  }

  async findById(id: string): Promise<FinancialAsset | null> {
    return this.rows.get(id) ?? null;
  }

  async create(asset: FinancialAsset): Promise<FinancialAsset> {
    this.rows.set(asset.id, asset);
    return asset;
  }

  async update(id: string, patch: Partial<FinancialAsset>): Promise<FinancialAsset> {
    const existing = this.rows.get(id);
    if (!existing) throw new Error("asset not found");
    const next = { ...existing, ...defined(patch) };
    this.rows.set(id, next);
    return next;
  }

  async deactivate(id: string, actor: Actor, now: string): Promise<FinancialAsset> {
    return this.update(id, { isActive: false, updatedBy: actor.displayName, updatedAt: now });
  }
}

class MemoryDuplicateRepository implements DuplicateRepository {
  rows = new Map<string, DuplicateExclusion>();

  async findExclusion(pairKey: string): Promise<DuplicateExclusion | null> {
    return this.rows.get(pairKey) ?? null;
  }

  async createExclusion(exclusion: DuplicateExclusion): Promise<DuplicateExclusion> {
    this.rows.set(exclusion.pairKey, exclusion);
    return exclusion;
  }

  async deleteByEntryId(entryId: string): Promise<void> {
    for (const row of [...this.rows.values()]) if (row.entryId === entryId) this.rows.delete(row.pairKey);
  }

  async deleteByEntrySourceItemId(entrySourceItemId: string): Promise<void> {
    for (const row of [...this.rows.values()]) if (row.entrySourceItemId === entrySourceItemId) this.rows.delete(row.pairKey);
  }
}

class MemorySummaryRepository implements SummaryRepository {
  constructor(private readonly entries: EntryRepository) {}

  async monthly(filters: SummaryFilters): Promise<MonthlySummary[]> {
    const rows = await this.entries.list(filters);
    const map = new Map<string, MonthlySummary>();
    for (const entry of rows) {
      const month = monthOf(entry.entryDate);
      const current = map.get(month) ?? { month, incomeTotal: 0, expenseTotal: 0, netCashflow: 0, currency: entry.currency };
      if (entry.entryType === "income") current.incomeTotal += entry.amount;
      else current.expenseTotal += entry.amount;
      current.netCashflow = current.incomeTotal - current.expenseTotal;
      map.set(month, current);
    }
    return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async daily(filters: SummaryFilters): Promise<DailySummary[]> {
    const rows = await this.entries.list(filters);
    const map = new Map<string, DailySummary>();
    for (const entry of rows) {
      const current = map.get(entry.entryDate) ?? { date: entry.entryDate, incomeTotal: 0, expenseTotal: 0, netCashflow: 0, entryCount: 0, currency: entry.currency };
      if (entry.entryType === "income") current.incomeTotal += entry.amount;
      else current.expenseTotal += entry.amount;
      current.entryCount += 1;
      current.netCashflow = current.incomeTotal - current.expenseTotal;
      map.set(entry.entryDate, current);
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  async category(filters: SummaryFilters): Promise<CategorySummary[]> {
    const rows = await this.entries.list(filters);
    const map = new Map<string, CategorySummary>();
    for (const entry of rows) {
      const key = entry.category?.id ?? "none";
      const current = map.get(key) ?? { categoryId: entry.category?.id ?? null, categoryName: entry.category?.name ?? "未分類", amount: 0, entryCount: 0, currency: entry.currency };
      current.amount += entry.amount;
      current.entryCount += 1;
      map.set(key, current);
    }
    return [...map.values()].sort((a, b) => b.amount - a.amount);
  }

  async cashflow(year: number): Promise<MonthlySummary[]> {
    return this.monthly({ from: `${year}-01-01`, to: `${year}-12-31` });
  }

  async householdOverview(filters: SummaryFilters): Promise<HouseholdOverview> {
    const monthly = await this.monthly(filters);
    const topExpenseCategories = await this.category({ ...filters, type: "expense" });
    const incomeTotal = monthly.reduce((sum, row) => sum + row.incomeTotal, 0);
    const expenseTotal = monthly.reduce((sum, row) => sum + row.expenseTotal, 0);
    return {
      from: filters.from ?? "",
      to: filters.to ?? "",
      incomeTotal,
      expenseTotal,
      netCashflow: incomeTotal - expenseTotal,
      currency: "JPY",
      monthly,
      topExpenseCategories,
      topTags: [],
      subjectUserTotals: []
    };
  }
}

class MemoryArchiveRepository implements ArchiveRepository {
  years = new Map<number, ArchiveYear>();
  exports = new Map<string, ArchiveExport>();
  pendingSourceItems = new Map<number, number>();

  async listYears(): Promise<ArchiveYear[]> {
    return [...this.years.values()].sort((a, b) => b.year - a.year);
  }

  async findYear(year: number): Promise<ArchiveYear | null> {
    return this.years.get(year) ?? null;
  }

  async createYear(archiveYear: ArchiveYear): Promise<ArchiveYear> {
    this.years.set(archiveYear.year, archiveYear);
    return archiveYear;
  }

  async updateYear(id: string, patch: Partial<ArchiveYear>): Promise<ArchiveYear> {
    const existing = [...this.years.values()].find((year) => year.id === id);
    if (!existing) throw new Error("archive year not found");
    const next = { ...existing, ...defined(patch) };
    this.years.set(next.year, next);
    return next;
  }

  async createExport(archiveExport: ArchiveExport): Promise<ArchiveExport> {
    this.exports.set(archiveExport.id, archiveExport);
    return archiveExport;
  }

  async updateExport(id: string, patch: Partial<ArchiveExport>): Promise<ArchiveExport> {
    const existing = this.exports.get(id);
    if (!existing) throw new Error("archive export not found");
    const next = { ...existing, ...defined(patch) };
    this.exports.set(id, next);
    return next;
  }

  async findExport(id: string): Promise<ArchiveExport | null> {
    return this.exports.get(id) ?? null;
  }

  async findLatestExport(year: number): Promise<ArchiveExport | null> {
    return [...this.exports.values()].filter((row) => row.year === year).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0] ?? null;
  }

  async isYearPurged(year: number): Promise<boolean> {
    return this.years.get(year)?.status === "purged";
  }

  async countPendingSourceItemsForYear(year: number): Promise<number> {
    return this.pendingSourceItems.get(year) ?? 0;
  }
}

function defined<T extends Record<string, unknown>>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function receiptEntryMatches(entry: EntryWithDetails, filters: ReceiptFilters): boolean {
  if (entry.entryType !== "expense" || entry.archivedAt) return false;
  if (filters.from && entry.entryDate < filters.from) return false;
  if (filters.to && entry.entryDate > filters.to) return false;
  if (filters.categoryIds?.length && (!entry.categoryId || !filters.categoryIds.includes(entry.categoryId))) return false;
  if (filters.subjectUserIds?.length && (!entry.subjectUserId || !filters.subjectUserIds.includes(entry.subjectUserId))) return false;
  if (filters.tagIds?.length && !entry.tags.some((tag) => filters.tagIds?.includes(tag.id))) return false;
  return true;
}

function memoryReceiptView(receipt: Receipt, entries: EntryWithDetails[]): ReceiptView {
  const dates = entries.map((entry) => entry.entryDate).sort();
  const totalsByCurrency = new Map<string, number>();
  for (const entry of entries) {
    totalsByCurrency.set(entry.currency, (totalsByCurrency.get(entry.currency) ?? 0) + entry.amount);
  }
  const totals: ReceiptTotal[] = [...totalsByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({ currency, amount }));
  return {
    ...receipt,
    fromDate: dates[0] ?? "",
    toDate: dates.at(-1) ?? "",
    entryCount: entries.length,
    totals,
    entries
  };
}
