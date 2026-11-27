import type { components } from '../../src/app/core/api/schema';
import type { ModuleMock } from './index';
import { allActions, fail, noContent, ok } from './respond';

type S = components['schemas'];

/**
 * Tax (P8): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the tax
 * screens. Answer only the module's own endpoints (`/api/tax/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['tax'] })`, which also grants `permissions`.
 *
 * Al Noor Trading (c1, Egypt): the lookups' codes (VAT 14 %, table tax 10 %, withholding 1 %, exempt),
 * October 2026's VAT return with an input VAT account that is 1,200 off the register, e-receipts on
 * since July with the ETA credentials saved, and the Alexandria branch still without its building
 * number and ETA branch code.
 */
const ROW = 'AAAAAAAAB9E=';

// ---- Codes and categories ------------------------------------------------------------------------
export const VAT14 = {
  id: 'tx1',
  country: 'EG',
  code: 'VAT14',
  nameAr: 'ضريبة القيمة المضافة 14%',
  nameEn: 'VAT 14%',
  kind: 'Vat',
  rateKind: 'Percent',
  calculationOrder: 100,
  compoundBase: true,
  includedInLaterBases: false,
  outputPurpose: 'outputVat',
  inputPurpose: 'inputVat',
  authorityTaxType: 'T1',
  authoritySubtype: 'V009',
  category: 'S',
  exemptionReasonCode: null,
  exemptionReasonAr: null,
  exemptionReasonEn: null,
  isExport: false,
  isActive: true,
  notes: 'السعر العام وفق القانون 67 لسنة 2016.',
  rates: [
    { id: 'tx1-r2', validFrom: '2017-07-01', validTo: null, rate: 14 },
    { id: 'tx1-r1', validFrom: '2016-09-08', validTo: '2017-06-30', rate: 13 },
  ],
  inUse: true,
  rowVersion: ROW,
} satisfies S['TaxCodeDto'];

const TIMELINE: S['ActivityDto'][] = [
  { id: 'ta1', kind: 'System', body: 'أضاف النسبة 14% اعتبارًا من 2017-07-01', data: null, mentions: [], createdBy: 'u2', createdByName: 'سارة أحمد', createdAt: '2026-11-01T09:00:00Z', editedAt: null, canEdit: false },
];

const categoryCode = (taxCodeId: string, code: string, direction: S['TaxDirection'] = null) => ({ taxCodeId, code, country: 'EG', direction }) satisfies S['TaxCategoryCodeInfo'];

export const CATEGORIES: S['TaxCategoryDto'][] = [
  { id: 'tc1', code: 'GEN', nameAr: 'سلع خاضعة بالسعر العام', nameEn: 'Standard-rated goods', isActive: true, notes: null, codes: [categoryCode('tx1', 'VAT14')], rowVersion: ROW },
  { id: 'tc2', code: 'TBL', nameAr: 'سلع الجدول', nameEn: 'Table-taxed goods', isActive: true, notes: null, codes: [categoryCode('tx2', 'TBL10'), categoryCode('tx1', 'VAT14')], rowVersion: ROW },
  { id: 'tc3', code: 'FOOD-EX', nameAr: 'سلع غذائية معفاة', nameEn: 'Exempt foodstuffs', isActive: true, notes: 'الخبز والألبان والخضروات الطازجة', codes: [categoryCode('tx4', 'EXEMPT')], rowVersion: ROW },
];

const SETTINGS = {
  companyId: 'c1',
  defaultCategoryId: 'tc1',
  exemptCodeId: 'tx4',
  zeroRatedCodeId: null,
  exportCodeId: null,
  outOfScopeCodeId: null,
  eInvoicingAdapter: 'manual',
  personIdThreshold: 50000,
  country: 'EG',
  rowVersion: ROW,
} satisfies S['TaxSettingsDto'];

const ADAPTERS: S['TaxAdapterDto'][] = [
  { key: 'manual', country: null, submits: false },
  { key: 'eta', country: 'EG', submits: true },
];

// ---- E-invoice readiness ---------------------------------------------------------------------------
const issue = (field: string, messageAr: string, messageEn: string) => ({ field, code: 'TAX_ETA_REQUIRED', messageAr, messageEn }) satisfies S['EInvoiceIssue'];

function readiness(branchId: unknown): S['EInvoiceReadinessResult'] {
  const missing =
    branchId === 'b2'
      ? [
          issue('seller.address.buildingNumber', 'رقم مبنى الفرع غير موجود', 'The branch has no building number'),
          issue('seller.branchId', 'كود الفرع لدى المصلحة غير موجود', 'The branch has no ETA branch code'),
        ]
      : [];
  return { country: 'EG', authority: 'ETA', required: true, ready: missing.length === 0, invoiceType: 'I', missing };
}

// ---- E-receipts (D11) ------------------------------------------------------------------------------
const receiptIssue = (field: string, code = 'TAX_ETA_REQUIRED') => ({ field, code, detail: null }) satisfies S['EtaReceiptIssue'];

const E_RECEIPTS = {
  companyId: 'c1',
  country: 'EG',
  applies: true,
  enabled: true,
  enabledFrom: '2026-07-01',
  environment: 'Production',
  portalUrl: null,
  effectivePortalUrl: 'https://invoicing.eta.gov.eg',
  rin: '312456789',
  activityCode: '4711',
  buyerIdThreshold: 150000,
  hasCredentials: true,
  clientIdHint: '…4f2a',
  credentialsUpdatedAt: '2026-11-02T09:00:00Z',
  branches: [
    { branchId: 'b1', code: 'CAI-01', nameAr: 'الفرع الرئيسي', nameEn: 'Main branch', taxBranchCode: '0', activityCode: null, issues: [] },
    { branchId: 'b2', code: 'ALX-01', nameAr: 'فرع الإسكندرية', nameEn: 'Alexandria', taxBranchCode: null, activityCode: null, issues: [receiptIssue('seller.branchCode'), receiptIssue('seller.branchAddress.buildingNumber')] },
  ],
  rowVersion: ROW,
} satisfies S['EtaReceiptSettingsDto'];

// ---- VAT return: October 2026 ----------------------------------------------------------------------
const box = (key: string, section: string, nameAr: string, nameEn: string, amount: number, tax: number, count = 0, supported = true) => ({ key, section, nameAr, nameEn, amount, tax, count, supported }) satisfies S['VatReturnBox'];
const codeRow = (taxCodeId: string, code: string, nameAr: string, nameEn: string, direction: 'Output' | 'Input', kind: S['TaxKind'], rate: number, category: string, baseAmount: number, taxAmount: number, count: number) =>
  ({ taxCodeId, code, nameAr, nameEn, direction, kind, rate, category, baseAmount, taxAmount, count }) satisfies S['VatReturnCodeRow'];

function vatReturn(from: string | null, to: string | null): S['VatReturnReport'] {
  return {
    companyId: 'c1',
    country: 'EG',
    baseCurrency: 'EGP',
    from: from ?? '2026-10-01',
    to: to ?? '2026-10-31',
    branchId: null,
    registration: '312-456-789',
    boxes: [
      box('sales.vat.14.goods', 'sales', 'مبيعات سلع خاضعة 14%', 'Goods sales at 14%', 3_250_000, 455_000, 412),
      box('sales.vat.14.services', 'sales', 'مبيعات خدمات خاضعة 14%', 'Services sales at 14%', 180_000, 25_200, 22),
      box('sales.zero', 'sales', 'مبيعات بسعر صفر (صادرات)', 'Zero-rated sales (exports)', 0, 0),
      box('sales.exempt', 'sales', 'مبيعات معفاة', 'Exempt sales', 96_500, 0, 35),
      box('sales.total', 'sales', 'إجمالي المبيعات وضريبة القيمة المضافة', 'Total sales and output VAT', 3_526_500, 480_200, 469),
      box('table.10', 'table', 'ضريبة جدول 10%', 'Table tax 10%', 420_000, 42_000, 64),
      box('table.total', 'table', 'ضريبة الجدول واجبة الأداء', 'Table tax due', 420_000, 42_000, 64),
      box('inputs.goods.local', 'inputs', 'مدخلات سلع محلية', 'Local inputs: Goods', 2_140_000, 299_600, 87),
      box('inputs.goods.imported', 'inputs', 'مدخلات سلع مستوردة', 'Imported inputs: Goods', 310_000, 43_400, 4),
      box('inputs.services.local', 'inputs', 'مدخلات خدمات محلية', 'Local inputs: Services', 95_000, 13_300, 12),
      box('inputs.services.imported', 'inputs', 'مدخلات خدمات مستوردة', 'Imported inputs: Services', 0, 0),
      box('inputs.capital.local', 'inputs', 'مدخلات آلات ومعدات محلية', 'Local inputs: Machinery and equipment', 0, 0),
      box('inputs.capital.imported', 'inputs', 'مدخلات آلات ومعدات مستوردة', 'Imported inputs: Machinery and equipment', 0, 0),
      box('inputs.exempt', 'inputs', 'مشتريات معفاة أو بسعر صفر', 'Exempt and zero-rated purchases', 64_000, 0, 9),
      box('inputs.total', 'inputs', 'إجمالي المدخلات وضريبتها', 'Total inputs and input VAT', 2_609_000, 356_300, 112),
      box('summary.output', 'summary', 'ضريبة القيمة المضافة على المبيعات', 'Output VAT', 0, 480_200),
      box('summary.input', 'summary', 'ضريبة المدخلات', 'Input VAT', 0, 356_300),
      box('summary.due', 'summary', 'الضريبة المستحقة (أو الرصيد الدائن)', 'VAT due (or credit)', 0, 123_900),
      box('summary.previousCredit', 'summary', 'الرصيد الدائن السابق', 'Credit brought forward', 0, 0, 0, false),
      box('withholding.deducted', 'withholding', 'ضريبة الخصم تحت الحساب المخصومة من الموردين (نموذج 41)', 'Withholding deducted from vendors (Form 41)', 185_000, 1_850, 14),
      box('withholding.suffered', 'withholding', 'ضريبة الخصم تحت الحساب التي خصمها العملاء', 'Withholding deducted by customers', 260_000, 2_600, 9),
      box('oos', 'info', 'توريدات غير خاضعة (لا تظهر في الإقرار)', 'Supplies not subject to VAT (not on the return)', 12_000, 0, 3),
    ],
    codes: [
      codeRow('tx1', 'VAT14', 'ضريبة القيمة المضافة 14%', 'VAT 14%', 'Output', 'Vat', 14, 'S', 3_430_000, 480_200, 434),
      codeRow('tx2', 'TBL10', 'ضريبة الجدول 10%', 'Table tax 10%', 'Output', 'TableTax', 10, 'S', 420_000, 42_000, 64),
      codeRow('tx4', 'EXEMPT', 'معفى', 'Exempt', 'Output', 'Exempt', 0, 'E', 96_500, 0, 35),
      codeRow('tx1', 'VAT14', 'ضريبة القيمة المضافة 14%', 'VAT 14%', 'Input', 'Vat', 14, 'S', 2_545_000, 356_300, 99),
      codeRow('tx3', 'WHT1', 'الخصم من المنبع 1%', 'Withholding 1%', 'Input', 'Withholding', 1, 'O', 185_000, 1_850, 14),
    ],
    outputTax: 480_200,
    inputTax: 356_300,
    netTax: 123_900,
    reconciliation: [
      { accountId: 'a2102', accountCode: '2102', nameAr: 'ضريبة القيمة المضافة المستحقة', nameEn: 'Output VAT payable', register: 480_200, ledger: 480_200, difference: 0 },
      { accountId: 'a1203', accountCode: '1203', nameAr: 'ضريبة المدخلات القابلة للخصم', nameEn: 'Input VAT recoverable', register: 356_300, ledger: 355_100, difference: 1_200 },
      { accountId: 'a2103', accountCode: '2103', nameAr: 'ضريبة الجدول المستحقة', nameEn: 'Table tax payable', register: 42_000, ledger: 42_000, difference: 0 },
    ],
    isReconciled: false,
    notSupported: ['Credit carried from the previous month', 'Settlements and adjustments', 'The split of supplies by kind of activity'],
    isDraft: true,
  };
}

export const taxMock: ModuleMock = {
  module: 'tax',
  permissions: [...allActions('tax.codes', 'tax.categories', 'tax.setup', 'tax.register', 'tax.reports'), 'sensitive.overrideLineTax'],
  async handler(route, { method, path, url, body }) {
    const companyId = url.searchParams.get('companyId');
    switch (`${method} ${path}`) {
      case 'GET /api/tax/codes/tx1':
        return ok(route, VAT14);
      case 'GET /api/timeline/tax.code/tx1':
        return ok(route, TIMELINE);
      case 'GET /api/attachments/tax.code/tx1':
        return ok(route, []);
      case 'GET /api/tax/categories':
        return ok(route, CATEGORIES);
      case 'GET /api/tax/settings':
        return companyId === 'c1' ? ok(route, SETTINGS) : fail(route, 404, 'NOT_FOUND');
      case 'GET /api/tax/adapters':
        return ok(route, ADAPTERS);
      case 'POST /api/tax/einvoice/readiness':
        return ok(route, readiness(body?.['branchId']));
      case 'GET /api/tax/e-receipts/settings':
        return ok(route, companyId === 'c2' ? { ...E_RECEIPTS, companyId: 'c2', country: 'SA', applies: false, enabled: false, branches: [] } : E_RECEIPTS);
      case 'PUT /api/tax/e-receipts/credentials':
        return String(body?.['clientId'] ?? '').trim() && String(body?.['clientSecret'] ?? '').trim() ? noContent(route) : fail(route, 400, 'VALIDATION_FAILED');
      case 'GET /api/tax/reports/vat-return':
        return ok(route, vatReturn(url.searchParams.get('from'), url.searchParams.get('to')));
    }
    if (method === 'GET' && /^\/api\/tax\/codes\/[\w-]+$/.test(path)) return fail(route, 404, 'TAX_CODE_NOT_FOUND');
    return false;
  },
};
