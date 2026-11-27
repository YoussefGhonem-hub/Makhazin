import type { components } from '../../src/app/core/api/schema';
import type { ModuleMock } from './index';
import { LOOKUP_ACCOUNTS } from './lookups';
import { allActions, fail, ok } from './respond';

type S = components['schemas'];

/**
 * Accounting (P5): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * accounting screens. Answer only the module's own endpoints (`/api/accounting/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['accounting'] })`, which also grants `permissions`.
 *
 * Al Noor Trading (c1, EGP): fiscal year 2026 by month, January to October closed; posting purposes of
 * an older chart without their accounts (cash in transit 120290, card clearing 120291, bank interest
 * 420190, purchase price variance 510104, purchased services 520210, internal use 530104); a draft
 * journal JV-D000014 of November's rent and utilities.
 */
const ROW = 'AAAAAAAAB9E=';
const at = '2026-11-20T08:15:00Z';

// ---- Posting setup -------------------------------------------------------------------------------
const purpose = (key: string, moduleKey: string, groupAr: string, groupEn: string, nameAr: string, nameEn: string, byItemGroup = false, byPartnerGroup = false) =>
  ({ key, moduleKey, groupAr, groupEn, nameAr, nameEn, byItemGroup, byPartnerGroup }) satisfies S['PostingPurposeDto'];

export const PURPOSES: S['PostingPurposeDto'][] = [
  purpose('salesRevenue', 'sales', 'المبيعات', 'Sales', 'إيرادات المبيعات', 'Sales revenue', true, true),
  purpose('accountsReceivable', 'sales', 'المبيعات', 'Sales', 'العملاء', 'Accounts receivable', false, true),
  purpose('outputVat', 'tax', 'المبيعات', 'Sales', 'ضريبة القيمة المضافة على المبيعات', 'Output VAT'),
  purpose('accountsPayable', 'purchasing', 'المشتريات', 'Purchasing', 'الموردون', 'Accounts payable', false, true),
  purpose('inputVat', 'tax', 'المشتريات', 'Purchasing', 'ضريبة القيمة المضافة على المشتريات', 'Input VAT'),
  purpose('purchaseExpense', 'purchasing', 'المشتريات', 'Purchasing', 'مشتريات الخدمات والمستلزمات', 'Purchased services and supplies'),
  purpose('purchasePriceVariance', 'purchasing', 'المشتريات', 'Purchasing', 'فروق أسعار المشتريات', 'Purchase price variance', true),
  purpose('inventory', 'inventory', 'المخزون', 'Inventory', 'المخزون', 'Inventory', true),
  purpose('internalConsumption', 'inventory', 'المخزون', 'Inventory', 'عينات ومسحوبات داخلية', 'Samples and internal use', true),
  purpose('cashInTransit', 'treasury', 'الخزينة', 'Treasury', 'نقدية بالطريق', 'Cash in transit'),
  purpose('cardClearing', 'treasury', 'الخزينة', 'Treasury', 'مدفوعات البطاقات تحت التسوية', 'Card payments clearing'),
  purpose('bankInterestIncome', 'treasury', 'الخزينة', 'Treasury', 'فوائد بنكية دائنة', 'Bank interest income'),
];

const account = (id: string) => LOOKUP_ACCOUNTS.find((a) => a.id === id)!;
const rule = (id: string, purposeKey: string, accountId: string, extra: Partial<S['PostingRuleDto']> = {}) => {
  const a = account(accountId);
  return { id, companyId: 'c1', purpose: purposeKey, itemGroupId: null, partnerGroupId: null, accountId, accountCode: a.code, accountNameAr: a.nameAr, accountNameEn: a.nameEn, ...extra } satisfies S['PostingRuleDto'];
};

export const RULES: S['PostingRuleDto'][] = [
  rule('pr1', 'salesRevenue', 'a4101'),
  rule('pr2', 'accountsReceivable', 'a1103'),
  rule('pr3', 'accountsReceivable', 'a1103', { partnerGroupId: 'pg1' }),
  rule('pr4', 'outputVat', 'a2102'),
  rule('pr5', 'accountsPayable', 'a2101'),
  rule('pr6', 'inventory', 'a1104'),
];

const suggestion = (purposeKey: string, code: string, nameAr: string, nameEn: string, type: S['AccountType'], category: S['AccountCategory'], parentId: string | null, extra: Partial<S['PostingSuggestionDto']> = {}) => {
  const parent = parentId ? account(parentId) : null;
  return { purpose: purposeKey, code, nameAr, nameEn, type, category, isControl: false, accountId: null, parentId, parentCode: parent?.code ?? null, parentNameAr: parent?.nameAr ?? null, parentNameEn: parent?.nameEn ?? null, ...extra } satisfies S['PostingSuggestionDto'];
};

export const SUGGESTIONS: S['PostingSuggestionDto'][] = [
  suggestion('cashInTransit', '120290', 'نقدية بالطريق', 'Cash in transit', 'Asset', 'CashAndEquivalents', 'a11', { isControl: true }),
  suggestion('cardClearing', '120291', 'مدفوعات البطاقات تحت التسوية', 'Card payments clearing', 'Asset', 'CashAndEquivalents', 'a11'),
  suggestion('bankInterestIncome', '420190', 'فوائد بنكية دائنة', 'Bank interest income', 'Revenue', 'OtherIncome', 'a4'),
  suggestion('purchasePriceVariance', '510104', 'فروق أسعار المشتريات', 'Purchase price variance', 'Expense', 'CostOfSales', 'a5'),
  suggestion('purchaseExpense', '520210', 'مشتريات خدمات ومستلزمات', 'Purchased services and supplies', 'Expense', 'OperatingExpenses', 'a5'),
  suggestion('internalConsumption', '530104', 'عينات ومسحوبات داخلية من المخزون', 'Samples and internal use of stock', 'Expense', 'OperatingExpenses', 'a5'),
  suggestion('inputVat', '120310', 'ضريبة القيمة المضافة على المشتريات', 'Input VAT recoverable', 'Asset', 'OtherCurrentAssets', null, { parentCode: '1203', parentNameAr: 'أرصدة مدينة أخرى', parentNameEn: 'Other receivables' }),
];

const GROUPS = {
  itemGroups: [
    { id: 'ig1', code: 'FOOD', nameAr: 'مواد غذائية', nameEn: 'Groceries', isActive: true },
    { id: 'ig2', code: 'SRV', nameAr: 'خدمات', nameEn: 'Services', isActive: true },
  ],
  partnerGroups: [{ id: 'pg1', code: 'WHOLESALE', nameAr: 'عملاء الجملة', nameEn: 'Wholesale customers', isActive: true }],
} satisfies S['PostingGroupsDto'];

// ---- Fiscal year 2026 ----------------------------------------------------------------------------
const month = (year: number, n: number, closed: boolean): S['FiscalPeriodDto'] => {
  const start = `${year}-${String(n).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(year, n, 0)).toISOString().slice(0, 10);
  const closedAt = n === 12 ? `${year + 1}-01-08T10:00:00Z` : `${year}-${String(n + 1).padStart(2, '0')}-05T10:00:00Z`;
  return { id: `fp${year}-${n}`, number: n, startDate: start, endDate: end, status: closed ? 'Closed' : 'Open', closedAt: closed ? closedAt : null, closedBy: closed ? 'u2' : null };
};

export const YEARS: S['FiscalYearDto'][] = [
  {
    id: 'fy2025',
    companyId: 'c1',
    name: '2025',
    startDate: '2025-01-01',
    endDate: '2025-12-31',
    status: 'Closed',
    closedAt: '2026-02-10T12:00:00Z',
    closedBy: 'u2',
    periods: Array.from({ length: 12 }, (_, i) => month(2025, i + 1, true)),
  },
  { id: 'fy2026', companyId: 'c1', name: '2026', startDate: '2026-01-01', endDate: '2026-12-31', status: 'Open', closedAt: null, closedBy: null, periods: Array.from({ length: 12 }, (_, i) => month(2026, i + 1, i < 10)) },
];

// ---- Journals ------------------------------------------------------------------------------------
const journalLine = (lineNo: number, accountId: string, debit: number, credit: number, description: string | null, costCenterId: string | null = null): S['JournalLineDto'] => {
  const a = account(accountId);
  return { id: `j1-l${lineNo}`, lineNo, accountId, accountCode: a.code, accountNameAr: a.nameAr, accountNameEn: a.nameEn, branchId: 'b1', description, currencyCode: 'EGP', exchangeRate: 1, debit, credit, debitBase: debit, creditBase: credit, costCenterId, projectId: null, salesRepId: null, costCenterSplit: [] };
};

export const JOURNAL = {
  id: 'j1',
  typeKey: 'gl.journal',
  number: null,
  draftReference: 'JV-D000014',
  status: 'Draft',
  documentDate: '2026-11-20',
  companyId: 'c1',
  branchId: 'b1',
  currencyCode: 'EGP',
  exchangeRate: 1,
  kind: 'Standard',
  description: 'إيجار ومرافق شهر نوفمبر 2026',
  reference: 'NBE-TRF-88412',
  notes: null,
  autoReverse: false,
  reverseOn: null,
  recurringEntryId: null,
  autoReversalOfId: null,
  reversalOfId: null,
  reversedById: null,
  cancellationReason: null,
  totalDebit: 31100,
  totalCredit: 31100,
  lines: [journalLine(1, 'a5101', 25000, 0, 'إيجار المقر الرئيسي', 'cc1'), journalLine(2, 'a5102', 6100, 0, 'كهرباء ومياه المخزن', 'cc3'), journalLine(3, 'a1102', 0, 31100, 'تحويل بنكي')],
  ledgerEntries: [],
  rowVersion: ROW,
} satisfies S['JournalDto'];

const TIMELINE: S['ActivityDto'][] = [
  { id: 'ja1', kind: 'System', body: 'أنشأ القيد', data: null, mentions: [], createdBy: 'u2', createdByName: 'سارة أحمد', createdAt: at, editedAt: null, canEdit: false },
  { id: 'ja2', kind: 'Comment', body: 'المبلغ مطابق لكشف البنك الأهلي.', data: null, mentions: [], createdBy: 'u2', createdByName: 'سارة أحمد', createdAt: '2026-11-20T08:20:00Z', editedAt: null, canEdit: false },
];

// ---- Lists ---------------------------------------------------------------------------------------
const field = (key: string, labelAr: string, labelEn: string, type: S['ListFieldType'], extra: Partial<S['ListFieldDto']> = {}) =>
  ({ key, labelAr, labelEn, type, filterable: true, sortable: true, groupable: false, searchable: false, hidden: false, options: null, isCustom: false, ...extra }) satisfies S['ListFieldDto'];
const option = (value: string, labelAr: string, labelEn: string) => ({ value, labelAr, labelEn }) satisfies S['ListOption'];

const JOURNALS_LIST = {
  key: 'gl.journals',
  customFieldEntityType: 'gl.journal',
  defaultSort: 'documentDate',
  canExport: true,
  fields: [
    field('number', 'الرقم', 'Number', 'Text', { searchable: true }),
    field('draftReference', 'المرجع المؤقت', 'Draft reference', 'Text', { searchable: true, hidden: true }),
    field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: [option('Draft', 'مسودة', 'Draft'), option('PendingApproval', 'في انتظار الاعتماد', 'Pending approval'), option('Approved', 'معتمد', 'Approved'), option('Posted', 'مرحّل', 'Posted'), option('Cancelled', 'ملغي', 'Cancelled')] }),
    field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
    field('companyId', 'الشركة', 'Company', 'Id', { groupable: true, hidden: true }),
    field('branchId', 'الفرع', 'Branch', 'Id', { groupable: true, hidden: true }),
    field('kind', 'النوع', 'Kind', 'Enum', { groupable: true, options: [option('Standard', 'قيد عادي', 'Standard'), option('Opening', 'قيد افتتاحي', 'Opening')] }),
    field('description', 'البيان', 'Description', 'Text', { searchable: true }),
    field('reference', 'المرجع', 'Reference', 'Text', { searchable: true }),
    field('currencyCode', 'العملة', 'Currency', 'Text', { groupable: true }),
    field('totalDebit', 'الإجمالي', 'Total', 'Money'),
    field('autoReverse', 'عكس تلقائي', 'Auto-reversing', 'Boolean', { groupable: true }),
    field('recurringEntryId', 'قيد متكرر', 'Recurring entry', 'Id', { hidden: true }),
  ],
} satisfies S['ListDefinitionDto'];

const journalRow = (id: string, number: string | null, draftReference: string, status: S['DocumentStatus'], documentDate: string, description: string, totalDebit: number, extra: Record<string, unknown> = {}) => ({
  id,
  number,
  draftReference,
  status,
  documentDate,
  companyId: 'c1',
  branchId: 'b1',
  kind: 'Standard',
  description,
  reference: null,
  currencyCode: 'EGP',
  totalDebit,
  autoReverse: false,
  recurringEntryId: null,
  ...extra,
});

const JOURNAL_ROWS = [
  journalRow('j1', null, 'JV-D000014', 'Draft', '2026-11-20', 'إيجار ومرافق شهر نوفمبر 2026', 31100),
  journalRow('j2', null, 'JV-D000013', 'Draft', '2026-11-18', 'Accrued audit fees — Q4', 45000, { autoReverse: true }),
  journalRow('j3', null, 'JV-D000012', 'PendingApproval', '2026-11-15', 'تسوية فروق جرد المخزن الرئيسي', 128750),
  journalRow('j4', 'JV-2026-000211', 'JV-D000011', 'Posted', '2026-11-10', 'Bank charges — National Bank', 1850),
  journalRow('j5', 'JV-2026-000001', 'JV-D000001', 'Posted', '2026-01-01', 'الأرصدة الافتتاحية 2026', 2450000, { kind: 'Opening' }),
];

type Filter = { field?: string; value?: unknown };
function journalsQuery(body: Record<string, unknown> | null): S['ListResult'] {
  const filters = (body?.['filters'] as Filter[] | undefined) ?? [];
  const rows = JOURNAL_ROWS.filter((r) => filters.every((f) => f.field === 'companyId' || !f.field || (r as Record<string, unknown>)[f.field] === f.value));
  return { items: rows as unknown as S['ListResult']['items'], total: rows.length, page: 1, pageSize: Number(body?.['pageSize'] ?? 25), groups: null };
}

// ---- Recurring entries ---------------------------------------------------------------------------
const recurring = (id: string, nameAr: string, nameEn: string, dayOfMonth: number, lastError: string | null): S['RecurringEntryDto'] => ({
  id,
  companyId: 'c1',
  branchId: 'b1',
  nameAr,
  nameEn,
  description: null,
  frequency: 'Monthly',
  dayOfMonth,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  nextRunDate: `2026-12-${String(dayOfMonth).padStart(2, '0')}`,
  lastRunDate: `2026-11-${String(dayOfMonth).padStart(2, '0')}`,
  runCount: 11,
  autoPost: false,
  currencyCode: 'EGP',
  exchangeRate: null,
  runAsUserId: 'u2',
  isActive: true,
  lastError,
  lines: [],
  rowVersion: ROW,
});

const RECURRING = [recurring('re1', 'إيجار المقر الرئيسي', 'Head office rent', 1, null), recurring('re2', 'استهلاك التأمين المدفوع مقدمًا', 'Prepaid insurance amortisation', 5, 'GL_PERIOD_CLOSED')];

// ---- Reports -------------------------------------------------------------------------------------
const line = (key: string, labelAr: string, labelEn: string, level: number, amount: number, compare: number | null, extra: Partial<S['StatementLine']> = {}) =>
  ({ key, labelAr, labelEn, amount, compare, isTotal: false, level, accountId: null, accountCode: null, change: null, ...extra }) satisfies S['StatementLine'];

const INCOME = {
  report: 'income-statement',
  companyId: 'c1',
  currencyCode: 'EGP',
  from: '2026-01-01',
  to: '2026-11-22',
  compareFrom: '2025-01-01',
  compareTo: '2025-11-22',
  lines: [
    line('revenue', 'الإيرادات', 'Revenue', 1, 0, null),
    line('revenue.a4101', 'إيرادات المبيعات', 'Sales revenue', 2, 4_865_300, 4_120_000, { accountId: 'a4101', accountCode: '4101' }),
    line('revenue.total', 'إجمالي الإيرادات', 'Total revenue', 1, 4_865_300, 4_120_000, { isTotal: true }),
    line('costOfSales.total', 'إجمالي تكلفة المبيعات', 'Total cost of sales', 1, 3_120_500, 2_662_000, { isTotal: true }),
    line('expenses.a5101', 'الإيجار', 'Rent', 2, 275_000, 250_000, { accountId: 'a5101', accountCode: '5101' }),
    line('expenses.a5102', 'الكهرباء والمياه', 'Electricity and water', 2, 61_550, 18_000, { accountId: 'a5102', accountCode: '5102' }),
    line('netProfit', 'صافي الربح', 'Net profit', 0, 1_408_250, 1_190_000, { isTotal: true }),
  ],
  result: 1_408_250,
  compareResult: 1_190_000,
  balanced: true,
} satisfies S['AccountingStatementDto'];

/** The year to date: opening balances, then sales, collections, purchases, cost of sales, expenses and payments. */
const TB_ACCOUNTS: [id: string, code: string, nameAr: string, nameEn: string, parentId: string, type: S['AccountType'], opening: number, debit: number, credit: number][] = [
  ['a1101', '1101', 'النقدية بالخزينة', 'Cash on hand', 'a11', 'Asset', 85_000, 1_420_000, 1_385_400],
  ['a1102', '1102', 'البنك الأهلي — حساب جاري', 'National Bank — current account', 'a11', 'Asset', 1_240_000, 6_151_150, 5_040_000],
  ['a1103', '1103', 'العملاء', 'Accounts receivable', 'a11', 'Asset', 640_000, 5_546_442, 5_102_300],
  ['a1104', '1104', 'المخزون', 'Inventory', 'a11', 'Asset', 485_000, 3_310_000, 3_120_500],
  ['a2101', '2101', 'الموردون', 'Accounts payable', 'a2', 'Liability', -910_000, 2_980_000, 3_310_000],
  ['a2102', '2102', 'ضريبة القيمة المضافة المستحقة', 'Output VAT payable', 'a2', 'Liability', -84_000, 640_000, 681_142],
  ['a3101', '3101', 'رأس المال والأرباح المرحلة', 'Capital and retained earnings', 'a3', 'Equity', -1_456_000, 0, 0],
  ['a4101', '4101', 'إيرادات المبيعات', 'Sales revenue', 'a4', 'Revenue', 0, 0, 4_865_300],
  ['a5001', '5001', 'تكلفة البضاعة المباعة', 'Cost of goods sold', 'a5', 'Expense', 0, 3_120_500, 0],
  ['a5101', '5101', 'الإيجار', 'Rent', 'a5', 'Expense', 0, 275_000, 0],
  ['a5102', '5102', 'الكهرباء والمياه', 'Electricity and water', 'a5', 'Expense', 0, 61_550, 0],
];
const TB_GROUPS: [id: string, code: string, nameAr: string, nameEn: string, parentId: string | null, type: S['AccountType']][] = [
  ['a1', '1', 'الأصول', 'Assets', null, 'Asset'],
  ['a11', '11', 'الأصول المتداولة', 'Current assets', 'a1', 'Asset'],
  ['a2', '2', 'الخصوم', 'Liabilities', null, 'Liability'],
  ['a3', '3', 'حقوق الملكية', 'Equity', null, 'Equity'],
  ['a4', '4', 'الإيرادات', 'Revenue', null, 'Revenue'],
  ['a5', '5', 'المصروفات', 'Expenses', null, 'Expense'],
];

type Sums = Pick<S['TrialBalanceRow'], 'openingDebit' | 'openingCredit' | 'periodDebit' | 'periodCredit' | 'closingDebit' | 'closingCredit'>;
const add = (s: Sums, r: Sums): Sums => ({
  openingDebit: s.openingDebit + r.openingDebit,
  openingCredit: s.openingCredit + r.openingCredit,
  periodDebit: s.periodDebit + r.periodDebit,
  periodCredit: s.periodCredit + r.periodCredit,
  closingDebit: s.closingDebit + r.closingDebit,
  closingCredit: s.closingCredit + r.closingCredit,
});

function trialBalance(): S['TrialBalanceDto'] {
  const zero: Sums = { openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, closingDebit: 0, closingCredit: 0 };
  const leaves = TB_ACCOUNTS.map(([accountId, code, nameAr, nameEn, parentId, type, opening, periodDebit, periodCredit]) => {
    const closing = opening + periodDebit - periodCredit;
    const level = parentId === 'a11' ? 3 : 2;
    return { accountId, code, nameAr, nameEn, parentId, level, isGroup: false, type, openingDebit: Math.max(opening, 0), openingCredit: Math.max(-opening, 0), periodDebit, periodCredit, closingDebit: Math.max(closing, 0), closingCredit: Math.max(-closing, 0) } satisfies S['TrialBalanceRow'];
  });
  const under = (id: string): typeof leaves => leaves.filter((l) => l.parentId === id).concat(...TB_GROUPS.filter((g) => g[4] === id).map((g) => under(g[0])));
  const groups = TB_GROUPS.map(([accountId, code, nameAr, nameEn, parentId, type]) => ({ accountId, code, nameAr, nameEn, parentId, level: code.length, isGroup: true, type, ...under(accountId).reduce(add, zero) }) satisfies S['TrialBalanceRow']);
  const rows = [...groups, ...leaves].sort((a, b) => (a.code < b.code ? -1 : 1));
  return { companyId: 'c1', currencyCode: 'EGP', from: '2026-01-01', to: '2026-11-22', rows, totals: { ...leaves.reduce(add, zero), difference: 0 } };
}

export const accountingMock: ModuleMock = {
  module: 'accounting',
  permissions: [...allActions('gl.accounts', 'gl.journals', 'gl.periods', 'gl.currencies', 'gl.postingSetup', 'gl.dimensions', 'gl.reports'), 'sensitive.postClosedPeriod'],
  async handler(route, { method, path, url, body }) {
    const key = `${method} ${path}`;
    switch (key) {
      case 'GET /api/accounting/posting-setup/purposes':
        return ok(route, PURPOSES);
      case 'GET /api/accounting/posting-setup':
        return ok(route, RULES);
      case 'GET /api/accounting/posting-setup/groups':
        return ok(route, GROUPS);
      case 'GET /api/accounting/posting-setup/suggestions':
        return ok(route, SUGGESTIONS);
      case 'POST /api/accounting/posting-setup/suggestions': {
        const asked = (body?.['purposes'] as string[] | null | undefined) ?? SUGGESTIONS.map((s) => s.purpose);
        return ok(route, asked.filter((p) => SUGGESTIONS.some((s) => s.purpose === p && (s.accountId || s.parentId))) satisfies string[]);
      }
      case 'GET /api/accounting/fiscal-years':
        return ok(route, url.searchParams.get('companyId') === 'c2' ? [] : YEARS);
      case 'GET /api/accounting/recurring-entries':
        return ok(route, RECURRING);
      case 'GET /api/accounting/templates':
        return ok(route, []);
      case 'GET /api/accounting/reports/income-statement':
        return ok(route, INCOME);
      case 'GET /api/accounting/reports/trial-balance':
        return ok(route, trialBalance());
      case 'GET /api/accounting/journals/j1':
        return ok(route, JOURNAL);
      case 'PUT /api/accounting/journals/j1':
        return ok(route, { ...JOURNAL, ...(body ?? {}), rowVersion: 'AAAAAAAAB9F=' });
      case 'GET /api/lists/gl.accounts/saved-filters':
        return ok(route, []);
      case 'GET /api/lists/gl.journals':
        return ok(route, JOURNALS_LIST);
      case 'GET /api/lists/gl.journals/saved-filters':
        return ok(route, []);
      case 'POST /api/lists/gl.journals/query':
        return ok(route, journalsQuery(body));
      case 'GET /api/documents/gl.journal/j1/approvals':
      case 'GET /api/documents/gl.journal/j1/links':
      case 'GET /api/attachments/gl.journal/j1':
        return ok(route, []);
      case 'GET /api/timeline/gl.journal/j1':
        return ok(route, TIMELINE);
    }
    if (method === 'GET' && /^\/api\/accounting\/journals\/[\w-]+$/.test(path)) return fail(route, 404, 'GL_JOURNAL_NOT_FOUND');
    return false;
  },
};
