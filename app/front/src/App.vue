<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Archive,
  BarChart3,
  CalendarDays,
  CircleDollarSign,
  Database,
  FolderInput,
  ListChecks,
  PieChart,
  RefreshCw,
  Save,
  Tag as TagIcon,
  Trash2
} from "lucide-vue-next";
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  type Category,
  type CategorySummary,
  type DailySummary,
  type Entry,
  type EntrySourceItem,
  type FinancialAsset,
  type PersonProfile,
  type Receipt,
  type ReceiptPage,
  type Tag,
  type User
} from "./api/client";
import { createPieSlices, formatCurrency } from "./utils/chart";
import SourceItemReview from "./components/SourceItemReview.vue";
import EntryEditor from "./components/EntryEditor.vue";
import EntryDetails from "./components/EntryDetails.vue";
import EntryList from "./components/EntryList.vue";
import PersonName from "./components/PersonName.vue";
import { assetTypeNames, formatMoney } from "./utils/display";
import { movePeriod, periodRange, type DashboardPeriod } from "./utils/period";
import { entryEditorBusy, hasInAppPrevious, previousNavEntry } from "./navigation";

type Tab = "dashboard" | "entries" | "receipts" | "source-items" | "duplicates" | "assets" | "taxonomy" | "archives";

// URLを画面状態の唯一の正本にする（routeから導出し、UIイベントではrouterだけを操作する）。
const route = useRoute();
const router = useRouter();
const routeName = computed(() => (typeof route.name === "string" ? route.name : ""));
const isNotFound = computed(() => routeName.value === "not-found");
const TAB_BY_ROUTE: Record<string, Tab> = {
  dashboard: "dashboard",
  "dashboard-category": "dashboard",
  "dashboard-day": "dashboard",
  entries: "entries",
  "entry-details": "entries",
  "entry-edit": "entries",
  "entry-new": "entries",
  receipts: "receipts",
  "source-items": "source-items",
  "source-item-register": "source-items",
  duplicates: "duplicates",
  assets: "assets",
  "asset-new": "assets",
  "asset-edit": "assets",
  taxonomy: "taxonomy",
  "category-new": "taxonomy",
  "category-edit": "taxonomy",
  "tag-new": "taxonomy",
  "tag-edit": "taxonomy",
  archives: "archives"
};
const activeTab = computed<Tab>(() => TAB_BY_ROUTE[routeName.value] ?? "dashboard");
const isEntryDetails = computed(() => routeName.value === "entry-details");
const isEntryEdit = computed(() => routeName.value === "entry-edit");
const isEntryNew = computed(() => routeName.value === "entry-new");

// 集中画面（詳細・編集・新規登録など単一対象の画面）ではサイドバーと topbar を出さず、対象のパネルだけにする。
const FOCUSED_ROUTES = new Set([
  "entry-details", "entry-edit", "entry-new",
  "asset-new", "asset-edit",
  "category-new", "category-edit",
  "tag-new", "tag-edit",
  "source-item-register"
]);
const isFocused = computed(() => FOCUSED_ROUTES.has(routeName.value));

function queryString(key: string): string | undefined {
  const value = route.query[key];
  return typeof value === "string" ? value : undefined;
}
function queryWithout(...keys: string[]): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(route.query)) {
    if (!keys.includes(key) && typeof value === "string") query[key] = value;
  }
  return query;
}
function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
const pendingOperations = ref(0);
const loading = computed(() => pendingOperations.value > 0);
// 初回 refreshAll が成功したか（フォーム画面で対象が見つからない判定に使う）。
const dataLoaded = ref(false);
const notice = ref("");
const error = ref("");
const currentUser = ref<User | null>(null);
const users = ref<User[]>([]);
const profiles = ref<PersonProfile[]>([]);

const taxonomy = reactive<{ categories: Category[]; incomeCategories: Category[]; tags: Tag[] }>({
  categories: [],
  incomeCategories: [],
  tags: []
});
const entries = ref<Entry[]>([]);
const receiptPage = ref<ReceiptPage>({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0, filteredReceiptTotals: [] });
const selectedEntryIds = ref<string[]>([]);
const receiptDisplayName = ref("");
// レシートのページはクエリが正本（不正値は1に倒す）。
const receiptPageNumber = computed(() => {
  const raw = queryString("page");
  if (!raw) return 1;
  const page = Number(raw);
  return Number.isInteger(page) && page >= 1 ? page : 1;
});
const sourceItems = ref<EntrySourceItem[]>([]);
const daily = ref<DailySummary[]>([]);
const monthly = ref<Array<{ month: string; incomeTotal: number; expenseTotal: number; netCashflow: number }>>([]);
const categorySummary = ref<CategorySummary[]>([]);
const assets = ref<FinancialAsset[]>([]);
const archives = ref<any[]>([]);
const duplicateMap = reactive<Record<string, any[]>>({});

const today = new Date().toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;
// ダッシュボードの期間はクエリが正本（不正値は既定値に倒す）。
const dashboardPeriod = computed<DashboardPeriod>(() => {
  if (queryString("mode") === "year") {
    const year = Number(queryString("year"));
    return { mode: "year", year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : new Date().getFullYear() };
  }
  const month = queryString("month");
  return { mode: "month", month: month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : today.slice(0, 7) };
});
function periodQuery(period: DashboardPeriod): Record<string, string> {
  return period.mode === "year" ? { mode: "year", year: String(period.year) } : { month: period.month };
}
const filters = reactive({
  type: "all" as "all" | "expense" | "income",
  from: monthStart,
  to: today,
  categoryIds: [] as string[],
  tagIds: [] as string[],
  excludedCategoryIds: [] as string[],
  excludedTagIds: [] as string[],
  subjectUserIds: [] as string[],
  registeredByEmails: [] as string[]
});

type DashboardSelection = { kind: "category"; id: string | null; name: string } | { kind: "day"; date: string; name: string };
// ダッシュボードの絞り込みはパス（カテゴリ/日付）から導出する。
const dashboardCategory = computed<DashboardSelection | null>(() => {
  if (routeName.value === "dashboard-category") {
    const param = String(route.params.categoryId ?? "");
    const id = param === "uncategorized" ? null : param;
    const name = allCategories.value.find((category) => category.id === id)?.name
      ?? categorySummary.value.find((item) => item.categoryId === id)?.categoryName
      ?? (id === null ? "未分類" : id);
    return { kind: "category", id, name };
  }
  if (routeName.value === "dashboard-day") {
    const date = String(route.params.date ?? "");
    if (!isValidDateString(date)) return null;
    return { kind: "day", date, name: new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)) };
  }
  return null;
});
const invalidDashboardDay = computed(() => routeName.value === "dashboard-day" && !isValidDateString(String(route.params.date ?? "")));

// 詳細・編集はパスのIDからAPIで読み込む。
const routedEntryId = computed(() => (isEntryDetails.value || isEntryEdit.value ? String(route.params.id ?? "") : null));
const routedEntry = ref<Entry | null>(null);
const routedEntryError = ref("");
let routedEntryGeneration = 0;
async function loadRoutedEntry(id: string) {
  const generation = ++routedEntryGeneration;
  routedEntryError.value = "";
  if (routedEntry.value?.id === id) return;
  routedEntry.value = null;
  try {
    const entry = await apiGet<Entry>(`/api/entries/${id}`);
    if (generation !== routedEntryGeneration) return;
    routedEntry.value = entry;
  } catch {
    if (generation !== routedEntryGeneration) return;
    routedEntry.value = null;
    routedEntryError.value = "明細が見つからなかったよ。";
  }
}
watch(routedEntryId, (id) => {
  if (id) void loadRoutedEntry(id);
  else {
    routedEntryGeneration += 1;
    routedEntry.value = null;
    routedEntryError.value = "";
  }
}, { immediate: true });
const editingEntry = computed(() => (isEntryEdit.value ? routedEntry.value : null));
function setEntryEditorBusy(value: boolean) {
  entryEditorBusy.value = value;
}

const categoryForm = reactive({
  id: "",
  code: "",
  name: "",
  kind: "expense" as "expense" | "income",
  sortOrder: 0,
  dedupeEnabled: true,
  isActive: true
});

const tagForm = reactive({
  id: "",
  name: "",
  isActive: true
});

const assetForm = reactive({
  id: "",
  ownerUserId: "",
  name: "",
  assetType: "bank_deposit",
  quantityText: "",
  valuationMinor: 0,
  currency: "JPY",
  valuationNote: ""
});

const archiveConfirm = reactive({
  year: new Date().getFullYear() - 4,
  exportId: "",
  contentSha256: "",
  externalStorageNote: ""
});

// 資産・カテゴリ・タグのフォームは専用画面で開く（一覧には常駐させない）。
const isAssetNew = computed(() => routeName.value === "asset-new");
const isAssetEdit = computed(() => routeName.value === "asset-edit");
const isCategoryNew = computed(() => routeName.value === "category-new");
const isCategoryEdit = computed(() => routeName.value === "category-edit");
const isTagNew = computed(() => routeName.value === "tag-new");
const isTagEdit = computed(() => routeName.value === "tag-edit");

// 編集対象は取得済みの一覧から引く（ID単体の取得APIはない）。直接着地でも refreshAll で一覧が揃えば解決できる。
const routedAsset = computed<FinancialAsset | null>(() => isAssetEdit.value ? assets.value.find((asset) => asset.id === String(route.params.id ?? "")) ?? null : null);
const routedCategory = computed<Category | null>(() => isCategoryEdit.value ? [...taxonomy.categories, ...taxonomy.incomeCategories].find((category) => category.id === String(route.params.id ?? "")) ?? null : null);
const routedTag = computed<Tag | null>(() => isTagEdit.value ? taxonomy.tags.find((tag) => tag.id === String(route.params.id ?? "")) ?? null : null);
const assetNotFound = computed(() => isAssetEdit.value && dataLoaded.value && !routedAsset.value);
const categoryNotFound = computed(() => isCategoryEdit.value && dataLoaded.value && !routedCategory.value);
const tagNotFound = computed(() => isTagEdit.value && dataLoaded.value && !routedTag.value);

// 登録元明細の登録も専用画面で開く（一覧にはサマリーだけを並べる）。対象は取得済みの一覧から引く。
const isSourceItemRegister = computed(() => routeName.value === "source-item-register");
const routedSourceItem = computed<EntrySourceItem | null>(() => isSourceItemRegister.value ? sourceItems.value.find((item) => item.id === String(route.params.id ?? "")) ?? null : null);
const sourceItemNotFound = computed(() => isSourceItemRegister.value && dataLoaded.value && !routedSourceItem.value);

function resetAssetForm() {
  Object.assign(assetForm, { id: "", ownerUserId: currentUser.value?.id ?? "", name: "", assetType: "bank_deposit", quantityText: "", valuationMinor: 0, currency: "JPY", valuationNote: "" });
}
function fillAssetForm(asset: FinancialAsset) {
  Object.assign(assetForm, {
    id: asset.id,
    ownerUserId: asset.ownerUserId ?? currentUser.value?.id ?? "",
    name: asset.name,
    assetType: asset.assetType,
    quantityText: asset.quantityText ?? "",
    valuationMinor: asset.valuationMinor ?? 0,
    currency: asset.currency,
    valuationNote: asset.valuationNote ?? ""
  });
}
function resetCategoryForm() {
  Object.assign(categoryForm, { id: "", code: "", name: "", kind: "expense", sortOrder: 0, dedupeEnabled: true, isActive: true });
}
function fillCategoryForm(category: Category) {
  Object.assign(categoryForm, {
    id: category.id,
    code: category.code,
    name: category.name,
    kind: category.kind,
    sortOrder: category.sortOrder,
    dedupeEnabled: category.dedupeEnabled,
    isActive: category.isActive
  });
}
function resetTagForm() {
  Object.assign(tagForm, { id: "", name: "", isActive: true });
}
function fillTagForm(tag: Tag) {
  Object.assign(tagForm, { id: tag.id, name: tag.name, isActive: tag.isActive });
}

// フォーム画面に入るたびに、routeキー単位で1回だけ初期化する（前の編集値の残りや、一覧の再読み込みで編集中の入力が上書きされるのを防ぐ）。
let assetFormInitKey = "";
watch([routeName, () => route.params.id, routedAsset], () => {
  if (isAssetNew.value) {
    if (assetFormInitKey !== "asset-new") { resetAssetForm(); assetFormInitKey = "asset-new"; }
  } else if (isAssetEdit.value) {
    const asset = routedAsset.value;
    if (!asset) return;
    const key = `asset-edit:${asset.id}`;
    if (assetFormInitKey !== key) { fillAssetForm(asset); assetFormInitKey = key; }
  } else {
    assetFormInitKey = "";
  }
}, { immediate: true });

let categoryFormInitKey = "";
watch([routeName, () => route.params.id, routedCategory], () => {
  if (isCategoryNew.value) {
    if (categoryFormInitKey !== "category-new") { resetCategoryForm(); categoryFormInitKey = "category-new"; }
  } else if (isCategoryEdit.value) {
    const category = routedCategory.value;
    if (!category) return;
    const key = `category-edit:${category.id}`;
    if (categoryFormInitKey !== key) { fillCategoryForm(category); categoryFormInitKey = key; }
  } else {
    categoryFormInitKey = "";
  }
}, { immediate: true });

let tagFormInitKey = "";
watch([routeName, () => route.params.id, routedTag], () => {
  if (isTagNew.value) {
    if (tagFormInitKey !== "tag-new") { resetTagForm(); tagFormInitKey = "tag-new"; }
  } else if (isTagEdit.value) {
    const tag = routedTag.value;
    if (!tag) return;
    const key = `tag-edit:${tag.id}`;
    if (tagFormInitKey !== key) { fillTagForm(tag); tagFormInitKey = key; }
  } else {
    tagFormInitKey = "";
  }
}, { immediate: true });

// フォーム画面から一覧へ戻る: 一覧から来た場合は back() で戻り（スクロール位置も復元される）、直接着地時は一覧へ進む。
function backToList(listRouteName: "assets" | "taxonomy" | "entries" | "source-items") {
  if (hasInAppPrevious(router) && previousNavEntry(router)?.name === listRouteName) void router.back();
  else void router.push({ name: listRouteName });
}

const tabs: Array<{ key: Tab; label: string; icon: any }> = [
  { key: "dashboard", label: "ダッシュボード", icon: BarChart3 },
  { key: "entries", label: "支出・収入", icon: CircleDollarSign },
  { key: "receipts", label: "レシート", icon: ListChecks },
  { key: "source-items", label: "登録元明細", icon: FolderInput },
  { key: "duplicates", label: "重複確認", icon: ListChecks },
  { key: "assets", label: "金融資産", icon: Database },
  { key: "taxonomy", label: "カテゴリ・タグ", icon: TagIcon },
  { key: "archives", label: "アーカイブ", icon: Archive }
];

const allCategories = computed(() => [...taxonomy.categories, ...taxonomy.incomeCategories]);
// レシートは支出だけをまとめるので、レシートタブの絞り込みには支出カテゴリだけを出す。
const filterCategories = computed(() => activeTab.value === "receipts" ? taxonomy.categories : allCategories.value);
const categoryLegend = computed(() => categorySummary.value.filter((item) => item.amount > 0));
const pieSlices = computed(() => createPieSlices(categoryLegend.value.map((item) => ({ label: item.categoryName, value: item.amount }))));
const incomeTotal = computed(() => daily.value.reduce((sum, day) => sum + day.incomeTotal, 0));
const expenseTotal = computed(() => daily.value.reduce((sum, day) => sum + day.expenseTotal, 0));
const assetTotals = computed(() => {
  const totals = new Map<string, number>();
  for (const asset of filteredAssets.value) if (asset.valuationMinor != null) {
    const currency = asset.currency || "JPY";
    totals.set(currency, (totals.get(currency) ?? 0) + asset.valuationMinor);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b));
});
// 金融資産の検索・絞り込みはダッシュボードと同じ形（assetFiltersが正本）。
const assetFilters = reactive({
  keyword: "",
  assetTypes: [] as string[],
  ownerUserIds: [] as string[],
  excludedAssetTypes: [] as string[],
  excludedOwnerUserIds: [] as string[]
});
const hasAssetFilters = computed(() => assetFilters.keyword.trim() !== "" || assetFilters.assetTypes.length > 0 || assetFilters.ownerUserIds.length > 0 || assetFilters.excludedAssetTypes.length > 0 || assetFilters.excludedOwnerUserIds.length > 0);
const filteredAssets = computed(() => {
  const terms = assetFilters.keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return assets.value.filter((asset) => {
    if (assetFilters.excludedAssetTypes.includes(asset.assetType)) return false;
    if (asset.ownerUserId && assetFilters.excludedOwnerUserIds.includes(asset.ownerUserId)) return false;
    if (assetFilters.assetTypes.length > 0 && !assetFilters.assetTypes.includes(asset.assetType)) return false;
    if (assetFilters.ownerUserIds.length > 0 && !(asset.ownerUserId && assetFilters.ownerUserIds.includes(asset.ownerUserId))) return false;
    if (terms.length === 0) return true;
    const haystack = [
      asset.name,
      assetTypeNames[asset.assetType] ?? "",
      asset.assetType,
      users.value.find((user) => user.id === asset.ownerUserId)?.displayName ?? "",
      asset.quantityText ?? "",
      asset.valuationNote ?? "",
      asset.currency || "JPY"
    ].join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
});
const assetExclusionSummary = computed(() => [
  assetFilters.excludedAssetTypes.length ? `除外種別: ${assetFilters.excludedAssetTypes.map((type) => assetTypeNames[type] ?? type).join("、")}` : "",
  assetFilters.excludedOwnerUserIds.length ? `除外所有者: ${assetFilters.excludedOwnerUserIds.map((id) => users.value.find((user) => user.id === id)?.displayName ?? "所有者").join("、")}` : ""
].filter(Boolean).join("・"));
const assetFilterSummary = computed(() => {
  if (!hasAssetFilters.value) return "すべての資産";
  const parts: string[] = [];
  if (assetFilters.keyword.trim()) parts.push(`キーワード「${assetFilters.keyword.trim()}」`);
  if (assetFilters.assetTypes.length) parts.push(`種別${assetFilters.assetTypes.length}件`);
  parts.push(...assetFilters.ownerUserIds.map((id) => users.value.find((user) => user.id === id)?.displayName ?? "所有者"));
  if (assetExclusionSummary.value) parts.push(assetExclusionSummary.value);
  return parts.join("・");
});
function clearAssetFilters() {
  assetFilters.keyword = "";
  assetFilters.assetTypes = [];
  assetFilters.ownerUserIds = [];
  clearAssetExclusions();
}
function clearAssetExclusions() {
  assetFilters.excludedAssetTypes = [];
  assetFilters.excludedOwnerUserIds = [];
}
const currentRange = computed(() => activeTab.value === "dashboard" ? periodRange(dashboardPeriod.value) : { from: filters.from, to: filters.to });
const exclusionSummary = computed(() => [
  filters.excludedCategoryIds.length ? `除外カテゴリ: ${filters.excludedCategoryIds.map(id => allCategories.value.find(category => category.id === id)?.name ?? id).join('、')}` : '',
  filters.excludedTagIds.length ? `除外タグ: ${filters.excludedTagIds.map(id => taxonomy.tags.find(tag => tag.id === id)?.name ?? id).join('、')}` : ''
].filter(Boolean).join('・'));
const filterSummary = computed(() => {
  const names = [
    ...filters.registeredByEmails.map((email) => profiles.value.find(person => person.email === email)?.displayName ?? email),
    ...filters.subjectUserIds.map((id) => users.value.find(user => user.id === id)?.displayName ?? "対象者")
  ];
  if (activeTab.value === "receipts") {
    const subjects = filters.subjectUserIds.map((id) => users.value.find(user => user.id === id)?.displayName ?? "対象者");
    return `${currentRange.value.from}〜${currentRange.value.to}・支出レシート${subjects.length ? `・${subjects.join('、')}` : ''}${filters.categoryIds.length ? `・カテゴリ${filters.categoryIds.length}件` : ''}${filters.tagIds.length ? `・タグ${filters.tagIds.length}件` : ''}`;
  }
  return `${currentRange.value.from}〜${currentRange.value.to}・${filters.type === 'all' ? '収入と支出' : filters.type === 'expense' ? '支出' : '収入'}${names.length ? `・${names.join('、')}` : ''}${filters.categoryIds.length ? `・カテゴリ${filters.categoryIds.length}件` : ''}${filters.tagIds.length ? `・タグ${filters.tagIds.length}件` : ''}${exclusionSummary.value ? `・${exclusionSummary.value}` : ''}`;
});
const dashboardEntries = computed(() => {
  const selected = dashboardCategory.value;
  if (!selected) return [];
  return entries.value.filter(entry => selected.kind === "day" ? entry.entryDate === selected.date : (entry.categoryId ?? null) === selected.id);
});
const annualMonths = computed(() => {
  const year = dashboardPeriod.value.mode === "year" ? dashboardPeriod.value.year : Number(dashboardPeriod.value.month.slice(0, 4));
  return Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, "0")}`;
    return { month, incomeTotal: 0, expenseTotal: 0, netCashflow: 0, ...monthly.value.find(item => item.month === month) };
  });
});
const calendarDays = computed(() => {
  const map = new Map(daily.value.map((day) => [day.date, day]));
  const start = new Date(`${currentRange.value.from}T00:00:00Z`);
  const end = new Date(`${currentRange.value.to}T00:00:00Z`);
  const days: Array<{ date: string; summary?: DailySummary }> = [];
  for (let current = start; current <= end; current = new Date(current.getTime() + 86_400_000)) {
    const date = current.toISOString().slice(0, 10);
    days.push({ date, summary: map.get(date) });
    if (days.length > 370) break;
  }
  return days;
});
const calendarOffset = computed(() => new Date(`${currentRange.value.from}T00:00:00Z`).getUTCDay());

onMounted(() => {
  void refreshAll();
  void normalizeRouteQuery();
});

// 期間・タブ・レシートページがURL経由で変わったら読み直す（期間は値で比較し、同じ値の遷移では再読み込みしない）。
watch([activeTab, () => (dashboardPeriod.value.mode === "year" ? `year:${dashboardPeriod.value.year}` : `month:${dashboardPeriod.value.month}`), receiptPageNumber], () => {
  void refreshAll();
});

// 不正なクエリは安全な値へ replace で正規化する（画面は落とさない）。
async function normalizeRouteQuery() {
  if (routeName.value.startsWith("dashboard")) {
    const mode = queryString("mode");
    const month = queryString("month");
    const year = queryString("year");
    if (mode && mode !== "month" && mode !== "year") {
      void router.replace({ query: queryWithout("mode") });
    } else if (mode === "year" && year && !/^\d{4}$/.test(year)) {
      void router.replace({ query: { ...queryWithout("year"), year: String(new Date().getFullYear()) } });
    } else if (mode !== "year" && month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      void router.replace({ query: queryWithout("month") });
    }
  }
  if (routeName.value === "receipts") {
    const page = queryString("page");
    if (page && !(/^\d+$/.test(page) && Number(page) >= 1)) {
      await router.replace({ query: queryWithout("page") });
    }
  }
}
watch(() => route.fullPath, () => {
  void normalizeRouteQuery();
});

let refreshGeneration = 0;
async function refreshAll() {
  const generation = ++refreshGeneration;
  const query = buildFilterQuery();
  const receiptQuery = buildReceiptFilterQuery();
  const selectedType = filters.type;
  pendingOperations.value += 1;
  error.value = "";
  notice.value = "";
  try {
    const me = await apiGet<User>("/api/me");
    const [tx, entryRows, receiptRows, itemRows, days, categories, assetRows, archiveRows, userRows, months] = await Promise.all([
      apiGet<typeof taxonomy>("/api/taxonomy", { includeInactive: true }),
      apiGet<{ items: Entry[] }>("/api/entries", query),
      apiGet<ReceiptPage>("/api/receipts", receiptQuery),
      apiGet<{ items: EntrySourceItem[] }>("/api/entry-source-items", { status: "pending", type: selectedType === "all" ? undefined : selectedType }),
      apiGet<{ days: DailySummary[] }>("/api/summaries/daily", query),
      apiGet<{ items: CategorySummary[] }>("/api/summaries/category", { ...query, type: selectedType === "all" ? "expense" : selectedType }),
      apiGet<{ items: FinancialAsset[] }>("/api/financial-assets"),
      me.role === "admin" ? apiGet<{ items: any[] }>("/api/admin/archive-years") : Promise.resolve({ items: [] }),
      apiGet<{ items: User[]; profiles?: PersonProfile[] }>("/api/users"),
      apiGet<{ months: typeof monthly.value }>("/api/summaries/monthly", query)
    ]);
    if (generation !== refreshGeneration) return;
    if (!currentUser.value) assetForm.ownerUserId = me.id;
    dataLoaded.value = true;
    currentUser.value = me;
    taxonomy.categories = tx.categories;
    taxonomy.incomeCategories = tx.incomeCategories;
    taxonomy.tags = tx.tags;
    entries.value = entryRows.items;
    selectedEntryIds.value = selectedEntryIds.value.filter((id) =>
      entryRows.items.some((entry) => entry.id === id && entry.entryType === "expense" && !entry.receiptId)
    );
    receiptPage.value = receiptRows;
    sourceItems.value = itemRows.items;
    daily.value = days.days;
    categorySummary.value = categories.items;
    assets.value = assetRows.items;
    archives.value = archiveRows.items;
    users.value = userRows.items;
    profiles.value = [...new Map([...userRows.items.map(user => ({ email: user.email ?? user.displayName, displayName: user.displayName })), ...(userRows.profiles ?? [])].map(person => [person.email, person])).values()];
    monthly.value = months.months ?? [];
  } catch (err) {
    if (generation === refreshGeneration) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    pendingOperations.value -= 1;
  }
}

async function editEntry(id: string) {
  if (entryEditorBusy.value) return;
  await router.push({ name: "entry-edit", params: { id } });
}

async function viewEntry(id: string) {
  if (entryEditorBusy.value) return;
  await router.push({ name: "entry-details", params: { id } });
}

// 直接着地時はアプリ内履歴がないため親一覧へ進む（OS戻るでアプリが閉じるのはブラウザの制限で保証対象外）。
function backFromDetails() {
  if (hasInAppPrevious(router)) void router.back();
  else void router.push({ name: "entries" });
}

// 編集の保存・キャンセル後: アプリ内から来た場合は back() で戻り（詳細が重複しない）、直接着地時は詳細へ replace する。
function finishEditNavigation(saved?: Entry) {
  if (hasInAppPrevious(router) && previousNavEntry(router)) {
    void router.back();
    return;
  }
  const id = saved?.id ?? routedEntryId.value;
  if (id) void router.replace({ name: "entry-details", params: { id } });
  else void router.replace({ name: "entries" });
}

function cancelEntryEdit() {
  if (!isEntryEdit.value) return;
  entryEditorBusy.value = false;
  finishEditNavigation();
}

async function entrySaved(saved: Entry) {
  const wasRoutedEdit = isEntryEdit.value;
  const wasEntryNew = isEntryNew.value;
  if (wasRoutedEdit) routedEntry.value = saved;
  // 保存は完了しているので、遷移ガードを解除してから戻る。
  entryEditorBusy.value = false;
  await refreshAll();
  notice.value = wasRoutedEdit ? "明細の変更を保存した。" : "登録した。";
  if (wasRoutedEdit) finishEditNavigation(saved);
  // 新規登録画面では保存後に一覧へ戻る（一覧に常駐していた頃はその場で完結していた）。
  else if (wasEntryNew) backToList("entries");
}

async function deleteEntry(id: string) {
  await run(async () => {
    await apiDelete(`/api/entries/${id}`);
    await refreshAll();
  });
}

async function createReceipt() {
  await run(async () => {
    await apiPost<Receipt>("/api/receipts", {
      entryIds: selectedEntryIds.value,
      displayName: receiptDisplayName.value || null
    });
    selectedEntryIds.value = [];
    receiptDisplayName.value = "";
    await refreshAll();
    notice.value = "選んだ明細をレシートにまとめた。";
  });
}

async function saveReceiptName(receipt: Receipt) {
  await run(async () => {
    await apiPatch(`/api/receipts/${receipt.id}`, { displayName: receipt.displayName || null });
    await refreshAll();
    notice.value = "レシート名を保存した。";
  });
}

async function ungroupReceipt(receipt: Receipt) {
  if (!window.confirm(`${receipt.displayName || "レシート"}のまとまりを解除します。明細は削除されません。`)) return;
  await run(async () => {
    await apiDelete(`/api/receipts/${receipt.id}`);
    await refreshAll();
    notice.value = "レシートのまとまりを解除した。";
  });
}

// ページ送りは画面遷移ではないので replace でクエリだけを変える。
async function changeReceiptPage(page: number) {
  if (page < 1 || (receiptPage.value.totalPages > 0 && page > receiptPage.value.totalPages)) return;
  const query = queryWithout("page");
  if (page > 1) query.page = String(page);
  await router.replace({ query });
  await refreshAll();
}

// 絞り込みが変わったらレシートは1ページ目へ戻す。
async function refreshFromFilters() {
  selectedEntryIds.value = [];
  if (routeName.value === "receipts" && receiptPageNumber.value !== 1) {
    await router.replace({ query: queryWithout("page") });
  }
  await refreshAll();
}

function formatReceiptAmount(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("ja-JP", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${amount.toLocaleString("ja-JP")} ${currency}`;
  }
}

async function deleteSourceItem(id: string) {
  await run(async () => {
    await apiDelete(`/api/entry-source-items/${id}`);
    await refreshAll();
  });
}

// 登録画面で確定（post）が成功したら一覧へ戻る（下書き保存の changed では画面に留まる）。
async function sourceItemPosted() {
  await refreshAll();
  backToList("source-items");
}

// 登録画面での削除は、成功したら一覧へ戻る。
async function deleteRoutedSourceItem() {
  const item = routedSourceItem.value;
  if (!item) return;
  let deleted = false;
  await run(async () => {
    await apiDelete(`/api/entry-source-items/${item.id}`);
    await refreshAll();
    deleted = true;
  });
  if (deleted) backToList("source-items");
}

async function loadDuplicateCandidates(itemId: string) {
  await run(async () => {
    const response = await apiGet<{ items: any[] }>(`/api/entry-source-items/${itemId}/duplicate-candidates`);
    duplicateMap[itemId] = response.items;
  });
}

async function markDuplicate(itemId: string) {
  await run(async () => {
    await apiPost(`/api/entry-source-items/${itemId}/mark-duplicate`);
    await refreshAll();
  });
}

async function markNotDuplicate(itemId: string, entryId: string) {
  await run(async () => {
    await apiPost(`/api/entry-source-items/${itemId}/mark-not-duplicate`, { entryId, reason: "UIで別物と判断" });
    await loadDuplicateCandidates(itemId);
  });
}

async function saveCategory() {
  let saved = false;
  await run(async () => {
    const body = { ...categoryForm, sortOrder: Number(categoryForm.sortOrder) };
    if (isCategoryEdit.value) await apiPatch(`/api/categories/${String(route.params.id ?? "")}`, body);
    else await apiPost("/api/categories", body);
    await refreshAll();
    saved = true;
  });
  if (saved) backToList("taxonomy");
}

function cancelCategoryForm() {
  backToList("taxonomy");
}

async function deleteCategory(id: string) {
  await run(async () => {
    const result = await apiDelete<{ mode: string; references: { entries: number; entrySourceItems: number } }>(`/api/categories/${id}`);
    notice.value = result.mode === "deleted" ? "カテゴリを削除した。" : `使用中のため無効化した。参照 ${result.references.entries + result.references.entrySourceItems} 件。`;
    await refreshAll();
  });
}

async function saveTag() {
  let saved = false;
  await run(async () => {
    const body = { name: tagForm.name, isActive: tagForm.isActive };
    if (isTagEdit.value) await apiPatch(`/api/tags/${String(route.params.id ?? "")}`, body);
    else await apiPost("/api/tags", body);
    await refreshAll();
    saved = true;
  });
  if (saved) backToList("taxonomy");
}

function cancelTagForm() {
  backToList("taxonomy");
}

async function deleteTag(id: string) {
  await run(async () => {
    const result = await apiDelete<{ mode: string; references: { entries: number; entrySourceItems: number } }>(`/api/tags/${id}`);
    notice.value = result.mode === "deleted" ? "タグを削除した。" : `使用中のため無効化した。参照 ${result.references.entries + result.references.entrySourceItems} 件。`;
    await refreshAll();
  });
}

async function saveAsset() {
  let saved = false;
  await run(async () => {
    const body = {
      ...assetForm,
      valuationMinor: Number(assetForm.valuationMinor),
      quantityText: assetForm.quantityText || null,
      valuationNote: assetForm.valuationNote || null
    };
    if (isAssetEdit.value) await apiPatch(`/api/financial-assets/${String(route.params.id ?? "")}`, body);
    else await apiPost("/api/financial-assets", body);
    await refreshAll();
    saved = true;
  });
  if (saved) backToList("assets");
}

function cancelAssetForm() {
  backToList("assets");
}

async function deleteAsset(id: string) {
  await run(async () => {
    await apiDelete(`/api/financial-assets/${id}`);
    await refreshAll();
  });
}

async function prepareArchive() {
  await run(async () => {
    const year = new Date().getFullYear();
    await apiPost(`/api/admin/archive-years/prepare?currentYear=${year}`);
    await refreshAll();
  });
}

async function confirmArchive() {
  await run(async () => {
    await apiPost(`/api/admin/archive-years/${archiveConfirm.year}/confirm-external-backup`, archiveConfirm);
    await refreshAll();
  });
}

async function purgeArchive() {
  if (!window.confirm(`${archiveConfirm.year}年の本データをパージします。外部バックアップを確認済みの場合だけ続行してください。`)) return;
  await run(async () => {
    await apiPost(`/api/admin/archive-years/${archiveConfirm.year}/purge`);
    await refreshAll();
  });
}

function archiveDownloadUrl(year: number) {
  return `/api/admin/archive-years/${year}/download`;
}

function buildFilterQuery() {
  return {
    type: filters.type === "all" ? undefined : filters.type,
    ...currentRange.value,
    categoryIds: filters.categoryIds,
    tagIds: filters.tagIds,
    excludedCategoryIds: filters.excludedCategoryIds,
    excludedTagIds: filters.excludedTagIds,
    subjectUserIds: filters.subjectUserIds,
    registeredByEmails: filters.registeredByEmails
  };
}

// レシート API は支出だけを扱い、登録者・除外条件は受け付けないので、期間・カテゴリ・タグ・対象者だけを渡す。
function buildReceiptFilterQuery() {
  const query = buildFilterQuery();
  return {
    from: query.from,
    to: query.to,
    categoryIds: query.categoryIds,
    tagIds: query.tagIds,
    subjectUserIds: query.subjectUserIds,
    page: receiptPageNumber.value,
    pageSize: 20
  };
}

function clearExclusions() {
  filters.excludedCategoryIds = [];
  filters.excludedTagIds = [];
  void refreshFromFilters();
}

// 期間変更は画面遷移ではないので replace でクエリだけを変える。
function replacePeriod(period: DashboardPeriod) {
  const query = { ...queryWithout("mode", "month", "year"), ...periodQuery(period) };
  void router.replace({ query });
  void refreshAll();
}

function setPeriodMode(mode: "month" | "year") {
  const period = dashboardPeriod.value;
  if (period.mode === mode) return;
  const year = period.mode === "year" ? period.year : Number(period.month.slice(0, 4));
  replacePeriod(mode === "year" ? { mode, year } : { mode, month: `${year}-01` });
}

function selectMonth(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
  replacePeriod({ mode: "month", month });
}

function selectYear(value: string) {
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return;
  replacePeriod({ mode: "year", year });
}

function shiftPeriod(step: number) { replacePeriod(movePeriod(dashboardPeriod.value, step)); }

// 内訳へのスクロールは router の scrollBehavior に任せる（ここで scrollIntoView すると競合する）。
async function selectCategory(id: string | null, _name: string) {
  await router.push({ name: "dashboard-category", params: { categoryId: id ?? "uncategorized" }, query: { ...route.query, ...periodQuery(dashboardPeriod.value) } });
}

async function selectDay(date: string) {
  await router.push({ name: "dashboard-day", params: { date }, query: { ...route.query, ...periodQuery(dashboardPeriod.value) } });
}

function closeDashboardDrilldown() {
  if (hasInAppPrevious(router) && previousNavEntry(router)?.name === "dashboard") void router.back();
  else void router.push({ name: "dashboard", query: periodQuery(dashboardPeriod.value) });
}

const TAB_ROUTE: Record<Tab, string> = {
  dashboard: "dashboard",
  entries: "entries",
  receipts: "receipts",
  "source-items": "source-items",
  duplicates: "duplicates",
  assets: "assets",
  taxonomy: "taxonomy",
  archives: "archives"
};

function changeTab(tab: Tab) {
  if (entryEditorBusy.value) return;
  const query = tab === "dashboard" ? periodQuery(dashboardPeriod.value) : tab === "receipts" && receiptPageNumber.value > 1 ? { page: String(receiptPageNumber.value) } : {};
  void router.push({ name: TAB_ROUTE[tab], query });
}

async function run(task: () => Promise<void>) {
  pendingOperations.value += 1;
  error.value = "";
  notice.value = "";
  try {
    await task();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    pendingOperations.value -= 1;
  }
}
</script>

<template>
  <div class="app-shell" :class="{ focused: isFocused }">
    <aside v-if="!isFocused" class="sidebar">
      <div class="brand">
        <CircleDollarSign :size="28" />
        <div>
          <strong>ズボラ家計簿</strong>
          <span>Family cashflow</span>
        </div>
      </div>
      <nav>
        <button v-for="tab in tabs" :key="tab.key" :class="{ active: activeTab === tab.key }" :disabled="entryEditorBusy" @click="changeTab(tab.key)">
          <component :is="tab.icon" :size="18" />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
    </aside>

    <main class="main">
      <header v-if="!isFocused" class="topbar">
        <details v-if="activeTab === 'dashboard' || activeTab === 'entries' || activeTab === 'receipts' || activeTab === 'assets'" class="search-panel" data-testid="search-panel">
          <summary><strong>検索・絞り込み</strong><span>{{ activeTab === 'assets' ? assetFilterSummary : filterSummary }}</span></summary>
          <template v-if="activeTab === 'assets'">
            <div class="filters">
              <label>キーワード<input v-model="assetFilters.keyword" name="assetSearch" type="search" placeholder="資産名・数量メモ・評価メモ" /></label>
              <label>種別<select v-model="assetFilters.assetTypes" name="assetFilterTypes" multiple><option v-for="[value, label] in Object.entries(assetTypeNames)" :key="value" :value="value">{{ label }}</option></select></label>
              <label>所有者<select v-model="assetFilters.ownerUserIds" name="assetFilterOwners" multiple><option v-for="user in users" :key="user.id" :value="user.id">{{ user.displayName }}</option></select></label>
            </div>
            <div class="exclusion-filters">
              <p class="muted">選んだ種別、または所有者のどれかに該当する資産を、合計・一覧から除外するよ。</p>
              <div class="exclusion-groups">
                <fieldset class="exclusion-options"><legend>除外する種別</legend>
                  <label v-for="[value, label] in Object.entries(assetTypeNames)" :key="value"><input v-model="assetFilters.excludedAssetTypes" type="checkbox" name="excludedAssetTypes" :value="value" /><span>{{ label }}</span></label>
                </fieldset>
                <fieldset class="exclusion-options"><legend>除外する所有者</legend>
                  <label v-for="user in users" :key="user.id"><input v-model="assetFilters.excludedOwnerUserIds" type="checkbox" name="excludedAssetOwners" :value="user.id" /><span>{{ user.displayName }}</span></label>
                  <p v-if="!users.length" class="muted">所有者がいないよ。</p>
                </fieldset>
              </div>
              <button v-if="assetExclusionSummary" type="button" @click="clearAssetExclusions">除外条件を解除</button>
              <button v-if="hasAssetFilters" type="button" @click="clearAssetFilters">絞り込みを解除</button>
            </div>
          </template>
          <template v-else>
          <div class="filters">
            <label v-if="activeTab !== 'receipts'">種別<select v-model="filters.type" name="filterType" @change="refreshFromFilters"><option value="all">収入と支出</option><option value="expense">支出</option><option value="income">収入</option></select></label>
            <span v-else class="filter-static">支出レシート</span>
            <template v-if="activeTab !== 'dashboard'">
              <label>開始日<input v-model="filters.from" name="filterFrom" type="date" @change="refreshFromFilters" /></label>
              <label>終了日<input v-model="filters.to" name="filterTo" type="date" @change="refreshFromFilters" /></label>
            </template>
            <label>含めるカテゴリ<select v-model="filters.categoryIds" name="filterCategories" multiple @change="refreshFromFilters"><option v-for="category in filterCategories" :key="category.id" :value="category.id">{{ category.name }}</option></select></label>
            <label>含めるタグ<select v-model="filters.tagIds" name="filterTags" multiple @change="refreshFromFilters"><option v-for="tag in taxonomy.tags" :key="tag.id" :value="tag.id">{{ tag.name }}</option></select></label>
            <label v-if="activeTab !== 'receipts'">登録者<select v-model="filters.registeredByEmails" name="filterRegisteredBy" multiple @change="refreshFromFilters"><option v-for="person in profiles" :key="person.email" :value="person.email">{{ person.displayName }}</option></select></label>
            <label>対象者<select v-model="filters.subjectUserIds" name="filterSubjects" multiple @change="refreshFromFilters"><option v-for="user in users" :key="user.id" :value="user.id">{{ user.displayName }}</option></select></label>
          </div>
          <p v-if="activeTab === 'receipts'" class="muted">レシートの絞り込みには、登録者と除外条件は使わないよ。</p>
          <div v-else class="exclusion-filters">
            <p class="muted">選んだカテゴリ、またはタグのどれかに該当する明細を、合計・グラフ・明細一覧から除外するよ。</p>
            <div class="exclusion-groups">
              <fieldset class="exclusion-options"><legend>除外するカテゴリ</legend>
                <label v-for="category in allCategories" :key="category.id"><input v-model="filters.excludedCategoryIds" type="checkbox" name="excludedCategories" :value="category.id" @change="refreshFromFilters" /><span>{{ category.name }}<small v-if="!category.isActive">（無効）</small></span></label>
                <p v-if="!allCategories.length" class="muted">カテゴリがないよ。</p>
              </fieldset>
              <fieldset class="exclusion-options"><legend>除外するタグ</legend>
                <label v-for="tag in taxonomy.tags" :key="tag.id"><input v-model="filters.excludedTagIds" type="checkbox" name="excludedTags" :value="tag.id" @change="refreshFromFilters" /><span>{{ tag.name }}<small v-if="!tag.isActive">（無効）</small></span></label>
                <p v-if="!taxonomy.tags.length" class="muted">タグがないよ。</p>
              </fieldset>
            </div>
            <button v-if="exclusionSummary" type="button" @click="clearExclusions">除外条件を解除</button>
          </div>
          </template>
        </details>
        <button class="icon-button" title="再読み込み" @click="refreshAll">
          <RefreshCw :size="18" />
        </button>
      </header>

      <p v-if="notice" class="notice">{{ notice }}</p>
      <p v-if="error" class="error">{{ error }}</p>
      <p v-if="loading" class="loading">読み込み中。</p>

      <section v-if="isNotFound" class="panel" data-testid="not-found">
        <h2>ページが見つからなかったよ</h2>
        <p class="muted">URLを確認してね。</p>
        <button type="button" @click="router.push({ name: 'dashboard' })">ダッシュボードへ</button>
      </section>
      <section v-if="(isEntryDetails || isEntryEdit) && routedEntryError" class="panel" data-testid="entry-not-found">
        <h2>明細を表示できないよ</h2>
        <p class="error">{{ routedEntryError }}</p>
        <button type="button" @click="backFromDetails">元の一覧に戻る</button>
      </section>
      <section v-if="invalidDashboardDay" class="panel" data-testid="invalid-day">
        <h2>日付を表示できないよ</h2>
        <p class="muted">URLの日付を確認してね。</p>
        <button type="button" @click="router.push({ name: 'dashboard', query: periodQuery(dashboardPeriod) })">ダッシュボードへ</button>
      </section>
      <EntryDetails v-if="isEntryDetails && routedEntry" :entry="routedEntry" :users="users" :busy="loading"
        @back="backFromDetails" @edit="editEntry(routedEntry.id)" />
      <EntryEditor v-if="isEntryEdit && routedEntry" :entry="routedEntry" :categories="allCategories" :tags="taxonomy.tags" :users="users"
        :default-subject-user-id="currentUser?.id ?? ''" :disabled="loading" @saved="entrySaved" @cancel="cancelEntryEdit" @busy="setEntryEditorBusy" />
      <template v-if="isEntryNew">
        <EntryEditor :entry="null" :categories="allCategories" :tags="taxonomy.tags" :users="users"
          :default-subject-user-id="currentUser?.id ?? ''" :disabled="loading"
          @saved="entrySaved" @cancel="cancelEntryEdit" @busy="setEntryEditorBusy" />
        <p class="form-screen-back"><button type="button" @click="backToList('entries')">一覧に戻る</button></p>
      </template>

      <section v-if="activeTab === 'dashboard' && !isNotFound && !invalidDashboardDay" class="content-grid">
        <section class="panel wide period-panel">
          <div class="period-modes" aria-label="ダッシュボードの表示期間"><button type="button" :class="{ active: dashboardPeriod.mode === 'month' }" :disabled="loading" @click="setPeriodMode('month')">月別</button><button type="button" :class="{ active: dashboardPeriod.mode === 'year' }" :disabled="loading" @click="setPeriodMode('year')">年別</button></div>
          <div class="period-navigation"><button type="button" aria-label="前の期間" :disabled="loading" @click="shiftPeriod(-1)">前へ</button>
            <label v-if="dashboardPeriod.mode === 'month'">対象月<input name="dashboardMonth" type="month" :value="dashboardPeriod.month" :disabled="loading" @change="selectMonth(($event.target as HTMLInputElement).value)" /></label>
            <label v-else>対象年<input name="dashboardYear" type="number" min="1000" max="9999" :value="dashboardPeriod.year" :disabled="loading" @change="selectYear(($event.target as HTMLInputElement).value)" /></label>
            <button type="button" aria-label="次の期間" :disabled="loading" @click="shiftPeriod(1)">次へ</button></div>
        </section>
        <div class="metric">
          <span>収入</span>
          <strong>{{ formatCurrency(incomeTotal) }}</strong>
        </div>
        <div class="metric">
          <span>支出</span>
          <strong>{{ formatCurrency(expenseTotal) }}</strong>
        </div>
        <div class="metric">
          <span>差額</span>
          <strong>{{ formatCurrency(incomeTotal - expenseTotal) }}</strong>
        </div>
        <section v-if="dashboardPeriod.mode === 'month'" class="panel wide">
          <h2><CalendarDays :size="20" /> カレンダー</h2>
          <p class="muted">日付を押すと、その日の明細を確認できるよ。</p>
          <div class="calendar-grid">
            <span v-for="weekday in ['日', '月', '火', '水', '木', '金', '土']" :key="weekday" class="weekday">{{ weekday }}</span>
            <div v-for="pad in calendarOffset" :key="`pad-${pad}`" aria-hidden="true"></div>
            <button v-for="day in calendarDays" :key="day.date" type="button" class="calendar-day" :class="{ filled: day.summary }" :disabled="!day.summary?.entryCount" :aria-label="`${day.date}の明細 ${day.summary?.entryCount ?? 0}件`" @click="selectDay(day.date)">
              <time :datetime="day.date">{{ Number(day.date.slice(8)) }}</time>
              <strong v-if="day.summary?.expenseTotal" class="negative calendar-amount">−{{ formatCurrency(day.summary.expenseTotal) }}</strong>
              <span v-if="day.summary?.incomeTotal" class="positive calendar-amount">+{{ formatCurrency(day.summary.incomeTotal) }}</span>
              <span v-if="day.summary" class="day-indicators" aria-hidden="true"><i v-if="day.summary.expenseTotal" class="expense-dot"></i><i v-if="day.summary.incomeTotal" class="income-dot"></i></span>
              <small v-if="day.summary?.entryCount">{{ day.summary.entryCount }}件</small>
            </button>
          </div>
          <p class="calendar-key muted">赤は支出、緑は収入のある日だよ。</p>
        </section>

        <section v-else class="panel wide">
          <h2>月ごとの収支</h2>
          <div class="annual-months"><button v-for="month in annualMonths" :key="month.month" type="button" class="month-summary" :aria-label="`${month.month}の月別を表示`" :disabled="loading" @click="selectMonth(month.month)"><strong>{{ Number(month.month.slice(5)) }}月</strong><span>収入 {{ formatCurrency(month.incomeTotal) }}</span><span>支出 {{ formatCurrency(month.expenseTotal) }}</span><span>差額 {{ formatCurrency(month.netCashflow) }}</span></button></div>
        </section>

        <section class="panel wide">
          <h2><PieChart :size="20" /> {{ filters.type === 'income' ? '収入' : '支出' }}の内訳</h2>
          <p class="muted">カテゴリを押すと明細を確認できるよ。</p>
          <p v-if="!categoryLegend.length" class="empty-state">条件に一致する明細がないよ。</p>
          <svg v-else class="pie" viewBox="0 0 42 42" role="img" aria-label="カテゴリ別金額の割合">
            <circle cx="21" cy="21" r="15.915" fill="transparent" stroke="#e5e7eb" stroke-width="7" />
            <circle
              v-for="slice in pieSlices"
              :key="slice.label + slice.dashOffset"
              cx="21"
              cy="21"
              r="15.915"
              fill="transparent"
              :stroke="slice.color"
              stroke-width="7"
              :stroke-dasharray="slice.dashArray"
              :stroke-dashoffset="slice.dashOffset"
            />
          </svg>
          <ul class="legend">
            <li v-for="(category, index) in categoryLegend" :key="category.categoryId ?? 'uncategorized'">
              <button type="button" class="category-drilldown" :aria-label="`${category.categoryName}の明細を表示`" @click="selectCategory(category.categoryId, category.categoryName)">
                <i :style="{ background: pieSlices[index]?.color }"></i><span>{{ category.categoryName }}</span><b>{{ formatMoney(category.amount, category.currency) }}</b>
              </button>
            </li>
          </ul>
        </section>
        <section v-if="dashboardCategory" class="panel dashboard-entries wide">
          <div class="detail-header"><h2>{{ dashboardCategory.name }}の明細</h2><button type="button" @click="closeDashboardDrilldown">内訳を閉じる</button></div>
          <p class="muted">{{ currentRange.from }}〜{{ currentRange.to }}</p>
          <EntryList :entries="dashboardEntries" :busy="loading || entryEditorBusy" @details="viewEntry" @edit="editEntry" />
        </section>
      </section>

      <section v-if="routeName === 'entries'">
        <section class="panel list-panel">
          <div class="detail-header"><h2><ListChecks :size="20" /> 明細</h2><button type="button" class="primary" @click="router.push({ name: 'entry-new' })">新規登録</button></div>
          <form class="receipt-group-form" @submit.prevent="createReceipt">
            <input v-model="receiptDisplayName" name="receiptDisplayName" placeholder="レシート名（例: 〇〇パン）" :disabled="loading" />
            <button class="primary" :disabled="loading || selectedEntryIds.length < 2">選択した{{ selectedEntryIds.length }}件をまとめる</button>
          </form>
          <EntryList :entries="entries" :busy="loading || entryEditorBusy" can-delete v-model:selected-ids="selectedEntryIds"
            @details="viewEntry" @edit="editEntry" @remove="deleteEntry" />
        </section>
      </section>

      <section v-if="activeTab === 'receipts'" class="receipt-view">
        <section class="panel receipt-summary">
          <div>
            <h2><ListChecks :size="20" /> レシート</h2>
            <p>条件に該当したレシートの買物全体を表示しているよ。</p>
          </div>
          <div class="receipt-summary-totals">
            <span v-for="total in receiptPage.filteredReceiptTotals" :key="total.currency">
              {{ formatReceiptAmount(total.amount, total.currency) }}
            </span>
          </div>
        </section>

        <p v-if="receiptPage.items.length === 0" class="panel empty-state">該当するレシートはないよ。</p>

        <article v-for="receipt in receiptPage.items" :key="receipt.id" class="panel receipt-card">
          <header class="receipt-card-head">
            <div class="receipt-title-edit">
              <input v-model="receipt.displayName" aria-label="レシート名" placeholder="レシート" />
              <button class="small" @click="saveReceiptName(receipt)">名前を保存</button>
            </div>
            <div class="receipt-meta">
              <span>{{ receipt.fromDate === receipt.toDate ? receipt.fromDate : `${receipt.fromDate}〜${receipt.toDate}` }}</span>
              <span>{{ receipt.entryCount }}件</span>
              <strong v-for="total in receipt.totals" :key="total.currency">
                {{ formatReceiptAmount(total.amount, total.currency) }}
              </strong>
            </div>
          </header>
          <div class="receipt-entry-list">
            <div v-for="entry in receipt.entries" :key="entry.id" class="receipt-entry-row">
              <span class="receipt-entry-target">{{ entry.target || "用途なし" }}</span>
              <span>{{ entry.category?.name ?? "未分類" }}</span>
              <span class="receipt-entry-tags">{{ entry.tags.map((tag) => tag.name).join("・") }}</span>
              <strong>{{ formatReceiptAmount(entry.amount, entry.currency) }}</strong>
            </div>
          </div>
          <footer class="receipt-card-actions">
            <button class="danger small" @click="ungroupReceipt(receipt)">まとまりを解除</button>
          </footer>
        </article>

        <nav v-if="receiptPage.totalPages > 1" class="receipt-pagination" aria-label="レシートのページ">
          <button :disabled="receiptPage.page <= 1" @click="changeReceiptPage(receiptPage.page - 1)">前へ</button>
          <span>{{ receiptPage.page }} / {{ receiptPage.totalPages }}</span>
          <button :disabled="receiptPage.page >= receiptPage.totalPages" @click="changeReceiptPage(receiptPage.page + 1)">次へ</button>
        </nav>
      </section>

      <section v-if="routeName === 'source-items'" class="panel list-panel">
        <h2><FolderInput :size="20" /> 登録元明細</h2>
        <p v-if="sourceItems.length === 0">確認待ちの明細はないよ。</p>
        <div v-for="item in sourceItems" :key="item.id" class="source-item-row" data-testid="source-item-row">
          <div class="source-item-summary">
            <strong>{{ item.entryDate ?? "日付未定" }} {{ item.target || "用途なし" }}</strong>
            <span v-if="item.amount != null">{{ formatCurrency(item.amount) }}</span>
            <span class="muted">推定カテゴリ: {{ item.categoryNameGuess ?? "未分類" }} ・ 信頼度: {{ item.confidence == null ? "不明" : `${Math.round(item.confidence * 100)}%` }}</span>
          </div>
          <div class="actions">
            <button type="button" class="primary small" @click="router.push({ name: 'source-item-register', params: { id: item.id } })">登録</button>
            <button type="button" class="danger small" @click="deleteSourceItem(item.id)">削除</button>
          </div>
        </div>
      </section>

      <section v-if="sourceItemNotFound" class="panel" data-testid="source-item-not-found">
        <h2>登録元明細を表示できないよ</h2>
        <p class="muted">対象の登録元明細が見つからなかったよ。</p>
        <button type="button" @click="router.push({ name: 'source-items' })">登録元明細の一覧に戻る</button>
      </section>
      <section v-if="isSourceItemRegister && routedSourceItem" class="panel list-panel">
        <div class="detail-header"><h2><FolderInput :size="20" /> 登録元明細を登録</h2><button type="button" @click="backToList('source-items')">一覧に戻る</button></div>
        <SourceItemReview
          :item="routedSourceItem"
          :categories="allCategories"
          :tags="taxonomy.tags"
          :users="users"
          :default-subject-user-id="currentUser?.id ?? ''"
          @changed="refreshAll"
          @posted="sourceItemPosted"
          @remove="deleteRoutedSourceItem"
        />
      </section>

      <section v-if="activeTab === 'duplicates'" class="panel list-panel">
        <h2><ListChecks :size="20" /> 重複候補</h2>
        <div v-for="item in sourceItems" :key="item.id" class="duplicate-block">
          <div class="duplicate-head">
            <strong>{{ item.entryDate }} {{ item.target }} {{ item.amount == null ? "" : formatCurrency(item.amount) }}</strong>
            <button class="small" @click="loadDuplicateCandidates(item.id)">候補取得</button>
          </div>
          <div v-for="candidate in duplicateMap[item.id] ?? []" :key="candidate.entry.id" class="candidate-row">
            <span>{{ candidate.entry.entryDate }} {{ candidate.entry.target }} {{ formatCurrency(candidate.entry.amount) }}</span>
            <b>{{ candidate.score }}</b>
            <button class="danger small" @click="markDuplicate(item.id)">重複</button>
            <button class="small" @click="markNotDuplicate(item.id, candidate.entry.id)">別物</button>
          </div>
        </div>
      </section>

      <section v-if="assetNotFound" class="panel" data-testid="asset-not-found">
        <h2>金融資産を表示できないよ</h2>
        <p class="muted">対象の金融資産が見つからなかったよ。</p>
        <button type="button" @click="router.push({ name: 'assets' })">金融資産の一覧に戻る</button>
      </section>
      <form v-if="(isAssetNew || isAssetEdit) && !assetNotFound" class="panel form" @submit.prevent="saveAsset">
        <h2><Database :size="20" /> {{ isAssetEdit ? "金融資産を編集" : "金融資産を登録" }}</h2>
        <select v-model="assetForm.ownerUserId" name="assetOwnerUserId" aria-label="所有者" required>
          <option value="">所有者を選んでね</option>
          <option v-for="user in users" :key="user.id" :value="user.id">{{ user.displayName }}</option>
        </select>
        <input v-model="assetForm.name" placeholder="資産名" required />
        <select v-model="assetForm.assetType">
          <option value="cash">現金</option>
          <option value="bank_deposit">銀行預金</option>
          <option value="investment_trust">投資信託</option>
          <option value="stock">株式</option>
          <option value="crypto">暗号資産</option>
          <option value="pension">年金</option>
          <option value="other">その他</option>
        </select>
        <input v-model="assetForm.quantityText" placeholder="数量メモ" />
        <input v-model.number="assetForm.valuationMinor" type="number" min="0" placeholder="評価額" />
        <textarea v-model="assetForm.valuationNote" placeholder="評価メモ"></textarea>
        <div class="actions">
          <button type="button" @click="cancelAssetForm">キャンセル</button>
          <button class="primary"><Save :size="18" /> 保存</button>
        </div>
      </form>

      <section v-if="routeName === 'assets'" class="split">
        <section class="panel wide asset-totals" data-testid="asset-totals">
          <h2>登録資産の合計（目安）</h2>
          <p class="muted">{{ hasAssetFilters ? "検索・絞り込みに一致した資産の評価額の合計だよ。未登録分は含まれないよ。" : "登録されている評価額の合計だよ。未登録分は含まれないよ。" }}</p>
          <p v-if="assetTotals.length === 0">評価額の登録はまだないよ。</p>
          <div v-for="[currency, total] in assetTotals" :key="currency"><span>{{ currency }}</span><strong>{{ formatMoney(total, currency) }}</strong></div>
        </section>
        <section class="panel list-panel">
          <div class="detail-header"><h2>登録資産</h2><button type="button" class="primary" @click="router.push({ name: 'asset-new' })">新規登録</button></div>
          <p class="muted" data-testid="asset-search-count">{{ filteredAssets.length }}件 / 全{{ assets.length }}件</p>
          <p v-if="filteredAssets.length === 0" class="muted" data-testid="asset-search-empty">{{ hasAssetFilters ? "検索・絞り込みの条件に一致する資産はないよ。" : "登録資産はまだないよ。" }}</p>
          <table v-else class="asset-table">
            <thead><tr><th>資産名</th><th>種別</th><th>所有者</th><th>評価額</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="asset in filteredAssets" :key="asset.id">
                <td data-label="資産名">{{ asset.name }}</td>
                <td data-label="種別">{{ assetTypeNames[asset.assetType] ?? asset.assetType }}</td>
                <td data-label="所有者"><PersonName :name="users.find(user => user.id === asset.ownerUserId)?.displayName ?? '不明'" /></td>
                <td data-label="評価額">{{ asset.valuationMinor == null ? '未登録' : formatMoney(asset.valuationMinor, asset.currency) }}</td>
                <td class="actions">
                  <button class="small" @click="router.push({ name: 'asset-edit', params: { id: asset.id } })">編集</button>
                  <button class="icon-button danger" title="無効化" @click="deleteAsset(asset.id)"><Trash2 :size="16" /></button>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </section>

      <section v-if="categoryNotFound" class="panel" data-testid="category-not-found">
        <h2>カテゴリを表示できないよ</h2>
        <p class="muted">対象のカテゴリが見つからなかったよ。</p>
        <button type="button" @click="router.push({ name: 'taxonomy' })">カテゴリ・タグの一覧に戻る</button>
      </section>
      <form v-if="(isCategoryNew || isCategoryEdit) && !categoryNotFound" class="panel form" @submit.prevent="saveCategory">
        <h2><TagIcon :size="20" /> {{ isCategoryEdit ? "カテゴリを編集" : "カテゴリを追加" }}</h2>
        <input v-model="categoryForm.code" placeholder="コード" required />
        <input v-model="categoryForm.name" placeholder="名前" required />
        <select v-model="categoryForm.kind">
          <option value="expense">支出</option>
          <option value="income">収入</option>
        </select>
        <input v-model.number="categoryForm.sortOrder" type="number" placeholder="表示順" />
        <label><input v-model="categoryForm.dedupeEnabled" type="checkbox" /> 重複判定</label>
        <label><input v-model="categoryForm.isActive" type="checkbox" /> 有効</label>
        <div class="actions">
          <button type="button" @click="cancelCategoryForm">キャンセル</button>
          <button class="primary"><Save :size="18" /> 保存</button>
        </div>
      </form>
      <section v-if="tagNotFound" class="panel" data-testid="tag-not-found">
        <h2>タグを表示できないよ</h2>
        <p class="muted">対象のタグが見つからなかったよ。</p>
        <button type="button" @click="router.push({ name: 'taxonomy' })">カテゴリ・タグの一覧に戻る</button>
      </section>
      <form v-if="(isTagNew || isTagEdit) && !tagNotFound" class="panel form" @submit.prevent="saveTag">
        <h2><TagIcon :size="20" /> {{ isTagEdit ? "タグを編集" : "タグを追加" }}</h2>
        <input v-model="tagForm.name" placeholder="名前" required />
        <label><input v-model="tagForm.isActive" type="checkbox" /> 有効</label>
        <div class="actions">
          <button type="button" @click="cancelTagForm">キャンセル</button>
          <button class="primary"><Save :size="18" /> 保存</button>
        </div>
      </form>

      <section v-if="routeName === 'taxonomy'" class="split">
        <section class="panel list-panel wide">
          <div class="detail-header"><h2>一覧</h2><span class="actions"><button type="button" class="primary" @click="router.push({ name: 'category-new' })">カテゴリを追加</button><button type="button" class="primary" @click="router.push({ name: 'tag-new' })">タグを追加</button></span></div>
          <table>
            <tbody>
              <tr v-for="category in allCategories" :key="category.id">
                <td>{{ category.kind }}</td>
                <td>{{ category.code }}</td>
                <td>{{ category.name }}</td>
                <td>{{ category.isActive ? "有効" : "無効" }}</td>
                <td class="actions">
                  <button class="small" @click="router.push({ name: 'category-edit', params: { id: category.id } })">編集</button>
                  <button class="icon-button danger" title="削除または無効化" @click="deleteCategory(category.id)"><Trash2 :size="16" /></button>
                </td>
              </tr>
              <tr v-for="tag in taxonomy.tags" :key="tag.id">
                <td>tag</td>
                <td></td>
                <td>{{ tag.name }}</td>
                <td>{{ tag.isActive ? "有効" : "無効" }}</td>
                <td class="actions">
                  <button class="small" @click="router.push({ name: 'tag-edit', params: { id: tag.id } })">編集</button>
                  <button class="icon-button danger" title="削除または無効化" @click="deleteTag(tag.id)"><Trash2 :size="16" /></button>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </section>

      <section v-if="activeTab === 'archives'" class="split">
        <section class="panel form">
          <h2><Archive :size="20" /> 操作</h2>
          <button class="primary" @click="prepareArchive">prepare</button>
          <input v-model.number="archiveConfirm.year" type="number" placeholder="年" />
          <input v-model="archiveConfirm.exportId" placeholder="exportId" />
          <input v-model="archiveConfirm.contentSha256" placeholder="content sha256" />
          <textarea v-model="archiveConfirm.externalStorageNote" placeholder="外部保存メモ"></textarea>
          <button @click="confirmArchive">外部保存確認</button>
          <button class="danger" @click="purgeArchive">パージ</button>
        </section>
        <section class="panel list-panel">
          <h2>アーカイブ年</h2>
          <table>
            <tbody>
              <tr v-for="archive in archives" :key="archive.id">
                <td>{{ archive.year }}</td>
                <td>{{ archive.status }}</td>
                <td>{{ archive.entryCount }}</td>
                <td><a :href="archiveDownloadUrl(archive.year)">download</a></td>
              </tr>
            </tbody>
          </table>
        </section>
      </section>
    </main>
  </div>
</template>
