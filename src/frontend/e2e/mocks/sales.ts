import type { components } from '../../src/app/core/api/schema';
import type { MockRequest, ModuleMock } from './index';
import { allActions, fail, ok } from './respond';

/**
 * Sales (P12): the module's fixtures for the e2e tests, typed with the generated schema (openapi/v1.json). Owned by the sales screens. It
 * answers only the module's own endpoints (`/api/sales/…`, `/api/lists/sa.*`, the shared document endpoints of `sa.*` types and the public
 * link of a shared quotation); the pickers' reference data stays in lookups.ts (customers p1–p2, items i1–i6, warehouses w1–w2, reps r1–r2).
 * The clock is pinned to 2026-11-22 (e2e/fixtures.ts). Tests turn the module on with `prepare({ signedIn: true, modules: ['sales'] })`.
 */
type S = components['schemas'];
const ROW = 'AAAAAAAAC2E=';
const TODAY = '2026-11-22';

/** What the sales endpoints received (method + path + body), for the tests to check (cleared per test). */
export const salesRequests: MockRequest[] = [];

// ---- Document types ------------------------------------------------------------------------------

/** The sales document types, for the screens' lifecycle (`page.route('**' + '/api/document-types')` in the spec). */
export const SALES_DOCUMENT_TYPES: S['DocumentTypeDto'][] = [
  { key: 'sa.quotation', moduleKey: 'sales', nameAr: 'عرض سعر', nameEn: 'Quotation', permissionResource: 'sa.quotations', defaultPrefix: 'QT', route: '/sales/quotations/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'sa.order', moduleKey: 'sales', nameAr: 'أمر بيع', nameEn: 'Sales order', permissionResource: 'sa.orders', defaultPrefix: 'SO', route: '/sales/orders/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'sa.delivery', moduleKey: 'sales', nameAr: 'إذن تسليم', nameEn: 'Delivery note', permissionResource: 'sa.deliveries', defaultPrefix: 'DLV', route: '/sales/deliveries/{id}', supportsApproval: false, supportsPosting: true, supportsCancellation: true },
  { key: 'sa.invoice', moduleKey: 'sales', nameAr: 'فاتورة بيع', nameEn: 'Sales invoice', permissionResource: 'sa.invoices', defaultPrefix: 'INV', route: '/sales/invoices/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'sa.return', moduleKey: 'sales', nameAr: 'مرتجع مبيعات', nameEn: 'Sales return', permissionResource: 'sa.returns', defaultPrefix: 'SR', route: '/sales/returns/{id}', supportsApproval: false, supportsPosting: true, supportsCancellation: true },
  { key: 'sa.creditNote', moduleKey: 'sales', nameAr: 'إشعار دائن', nameEn: 'Credit note', permissionResource: 'sa.creditNotes', defaultPrefix: 'CN', route: '/sales/credit-notes/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
];

// ---- Priced documents ----------------------------------------------------------------------------

function line(id: string, lineNo: number, itemId: string | null, quantity: number, unitPrice: number, extra: Partial<S['SalesLineDto']> = {}): S['SalesLineDto'] {
  const rule = extra.ruleDiscountPercent ?? 0;
  const manual = extra.discountPercent ?? 0;
  const net = Math.round(quantity * unitPrice * (1 - rule / 100) * (1 - manual / 100) * 100) / 100;
  const tax = Math.round(net * 14) / 100;
  return {
    id,
    lineNo,
    itemId,
    description: itemId ? null : 'خدمة توصيل',
    unitId: itemId ? 'u-pcs' : null,
    quantity,
    baseQuantity: quantity,
    unitPrice,
    listPrice: unitPrice,
    priceSource: 'DefaultPriceList',
    priceListId: 'pl1',
    minimumPrice: null,
    ruleDiscountPercent: rule,
    ruleDiscountAmount: 0,
    discountRuleIds: rule ? ['dr1'] : [],
    discountPercent: manual || null,
    manualDiscountPercent: manual,
    isFree: false,
    freeOfLineId: null,
    taxCategoryId: null,
    taxCodeIds: ['tx1'],
    isStock: !!itemId && itemId !== 'i5',
    warehouseId: itemId && itemId !== 'i5' ? 'w1' : null,
    costCenterId: null,
    discountAmount: Math.round((quantity * unitPrice - net) * 100) / 100,
    netAmount: net,
    taxAmount: tax,
    withholdingAmount: 0,
    lineTotal: Math.round((net + tax) * 100) / 100,
    etaSalesTotal: quantity * unitPrice,
    etaDiscount: Math.round((quantity * unitPrice - net) * 100) / 100,
    etaNetTotal: net,
    etaTotal: Math.round((net + tax) * 100) / 100,
    belowMinimum: false,
    ...extra,
  };
}

function document(id: string, typeKey: string, number: string | null, draftReference: string, status: S['DocumentStatus'], lines: S['SalesLineDto'][], extra: Partial<S['SalesDocumentDto']> = {}): S['SalesDocumentDto'] {
  const gross = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const net = lines.reduce((s, l) => s + l.netAmount, 0);
  const tax = lines.reduce((s, l) => s + l.taxAmount, 0);
  const total = Math.round((net + tax) * 100) / 100;
  return {
    id,
    typeKey,
    number,
    draftReference,
    status,
    documentDate: '2026-11-18',
    companyId: 'c1',
    branchId: 'b1',
    customerId: 'p1',
    partnerGroupId: null,
    salesRepId: 'r1',
    priceListId: null,
    paymentTermId: null,
    warehouseId: 'w1',
    currencyCode: 'EGP',
    exchangeRate: 1,
    pricesIncludeTax: false,
    documentDiscountPercent: null,
    customerReference: 'PO-778',
    description: null,
    reference: null,
    notes: null,
    grossTotal: Math.round(gross * 100) / 100,
    discountTotal: Math.round((gross - net) * 100) / 100,
    netTotal: Math.round(net * 100) / 100,
    taxTotal: Math.round(tax * 100) / 100,
    withholdingTotal: 0,
    total,
    payable: total,
    totalBase: total,
    maxManualDiscountPercent: 0,
    discountAboveLimit: false,
    belowMinimum: false,
    approvalRequired: false,
    creditStatus: 'NotChecked',
    creditExposureBase: null,
    creditLimitBase: null,
    creditOverdueDays: 0,
    reversalOfId: null,
    reversedById: null,
    cancellationReason: null,
    lines,
    rowVersion: ROW,
    ...extra,
  };
}

/** A draft quotation with a line below the item's minimum price: the company sends it for approval. */
export const QUOTATION_DRAFT = document(
  'q1',
  'sa.quotation',
  null,
  'QT-D-0007',
  'Draft',
  [
    line('q1l1', 1, 'i1', 10, 245),
    line('q1l2', 2, 'i2', 24, 82, { listPrice: 89.5, minimumPrice: 85, priceSource: 'Manual', belowMinimum: true }),
  ],
  { validUntil: '2026-12-02', revision: 0, belowMinimum: true, approvalRequired: true },
);

/** A released quotation the customer accepted through its link. */
export const QUOTATION_ACCEPTED = document(
  'q2',
  'sa.quotation',
  'QT-2026-000041',
  'QT-D-0005',
  'Posted',
  [line('q2l1', 1, 'i1', 40, 245), line('q2l2', 2, 'i2', 24, 89.5, { ruleDiscountPercent: 5 }), line('q2l3', 3, 'i5', 1, 150)],
  {
    documentDate: '2026-11-15',
    validUntil: '2026-12-06',
    revision: 0,
    response: { accepted: true, name: 'د. نور الدين سالم', comment: 'موافقون، نرجو التسليم يوم الأحد.', ipAddress: '41.33.10.7', userAgent: 'Mozilla/5.0', respondedAt: '2026-11-17T10:12:00Z', source: 'link', shareLinkId: 'sl1' },
  },
);

/** A draft order of a customer over their credit limit (the company blocks). */
export const ORDER_DRAFT = document('o1', 'sa.order', null, 'SO-D-0012', 'Draft', [line('o1l1', 1, 'i3', 300, 32)], { customerId: 'p2', salesRepId: 'r2', creditStatus: 'NotChecked' });

const progress = (lineId: string, lineNo: number, ordered: number, delivered: number, reserved: number, invoiced = 0): S['SalesOrderLineProgressDto'] => ({
  lineId,
  lineNo,
  ordered,
  delivered,
  invoiced,
  closed: 0,
  remainingToDeliver: ordered - delivered,
  remainingToInvoice: delivered - invoiced,
  reserved,
  isLate: false,
});

/** A released order delivered in part, with its reservations. */
export const ORDER_RELEASED = document(
  'o2',
  'sa.order',
  'SO-2026-000118',
  'SO-D-0009',
  'Posted',
  [
    { ...line('o2l1', 1, 'i1', 40, 245, { priceSource: 'Copied' }), progress: progress('o2l1', 1, 40, 25, 15, 25), quotationLineId: 'q2l1' },
    { ...line('o2l2', 2, 'i2', 24, 89.5, { ruleDiscountPercent: 5, priceSource: 'Copied' }), progress: progress('o2l2', 2, 24, 0, 24), quotationLineId: 'q2l2' },
    { ...line('o2l3', 3, 'i5', 1, 150, { priceSource: 'Copied' }), progress: { ...progress('o2l3', 3, 1, 0, 0), remainingToDeliver: 0, remainingToInvoice: 1 }, quotationLineId: 'q2l3' },
  ],
  { documentDate: '2026-11-17', quotationId: 'q2', expectedDate: '2026-11-24', isOpen: true, creditStatus: 'Ok', creditExposureBase: 21_400, creditLimitBase: 50_000 },
);

/** A posted invoice of the order's first delivery: part collected, the rest open, its e-invoice pending. */
export const INVOICE_POSTED = document('inv2', 'sa.invoice', 'INV-2026-000233', 'INV-D-0031', 'Posted', [{ ...line('inv2l1', 1, 'i1', 25, 245, { priceSource: 'Copied' }), costBase: 4_375, marginBase: 1_750, orderLineId: 'o2l1' }], {
  documentDate: '2026-11-19',
  orderId: 'o2',
  kind: 'Standard',
  dueDate: '2026-12-19',
  taxKind: 'Invoice',
  paidAmount: 0,
  payments: [],
  eInvoiceStatus: 'Pending',
  creditStatus: 'NotChecked',
  costTotalBase: 4_375,
  marginBase: 1_750,
  collectedAmount: 2_000,
  creditedAmount: 0,
  remainingAmount: 4_982.5,
});

// ---- Deliveries ----------------------------------------------------------------------------------

/** A draft delivery of the rest of the order, in a one-step warehouse. */
export const DELIVERY_DRAFT: S['DeliveryDto'] = {
  id: 'd1',
  number: null,
  draftReference: 'DLV-D-0004',
  status: 'Draft',
  documentDate: TODAY,
  companyId: 'c1',
  branchId: 'b1',
  customerId: 'p1',
  salesRepId: 'r1',
  orderId: 'o2',
  warehouseId: 'w1',
  flowId: null,
  flowSteps: 1,
  shippingAddress: '12 شارع النصر، مدينة نصر',
  carrier: null,
  description: null,
  reference: 'SO-2026-000118',
  notes: null,
  totalQuantity: 27,
  totalCostBase: null,
  reversalOfId: null,
  reversedById: null,
  rowVersion: ROW,
  lines: [
    { id: 'd1l1', lineNo: 1, orderLineId: 'o2l1', itemId: 'i1', unitId: 'u-pcs', description: null, quantity: 13, baseQuantity: 13, batchNumber: null, serialNumbers: [], locationId: null, costBase: null, lots: [] },
    { id: 'd1l2', lineNo: 2, orderLineId: 'o2l2', itemId: 'i2', unitId: 'u-pcs', description: null, quantity: 14, baseQuantity: 14, batchNumber: null, serialNumbers: [], locationId: null, costBase: null, lots: [] },
  ],
};

const PENDING: S['PendingDeliveryDto'][] = [
  { orderId: 'o2', orderNumber: 'SO-2026-000118', orderDate: '2026-11-17', customerId: 'p1', lineId: 'o2l1', lineNo: 1, itemId: 'i1', unitId: 'u-pcs', ordered: 40, delivered: 25, remaining: 15, expectedDate: '2026-11-24', reserved: 15 },
  { orderId: 'o2', orderNumber: 'SO-2026-000118', orderDate: '2026-11-17', customerId: 'p1', lineId: 'o2l2', lineNo: 2, itemId: 'i2', unitId: 'u-pcs', ordered: 24, delivered: 0, remaining: 24, expectedDate: '2026-11-24', reserved: 24 },
  { orderId: 'o7', orderNumber: 'SO-2026-000104', orderDate: '2026-11-08', customerId: 'p2', lineId: 'o7l1', lineNo: 1, itemId: 'i3', unitId: 'u-pcs', ordered: 120, delivered: 60, remaining: 60, expectedDate: '2026-11-15', reserved: 60 },
];

const DUE: S['DueInvoicesDto'] = {
  count: 3,
  overdueCount: 1,
  remainingBase: 18_732.5,
  overdueBase: 6_450,
  truncated: false,
  rows: [
    { invoiceId: 'inv1', typeKey: 'sa.invoice', number: 'INV-2026-000198', date: '2026-10-12', dueDate: '2026-11-11', customerId: 'p2', currencyCode: 'EGP', total: 6_450, remaining: 6_450, remainingBase: 6_450, overdue: true },
    { invoiceId: 'inv2', typeKey: 'sa.invoice', number: 'INV-2026-000233', date: '2026-11-19', dueDate: '2026-12-19', customerId: 'p1', currencyCode: 'EGP', total: 6_982.5, remaining: 4_982.5, remainingBase: 4_982.5, overdue: false },
  ],
};

// ---- Lists ---------------------------------------------------------------------------------------

type Field = S['ListFieldDto'];
const field = (key: string, labelAr: string, labelEn: string, type: Field['type'], extra: Partial<Field> = {}): Field => ({
  key,
  labelAr,
  labelEn,
  type,
  filterable: true,
  sortable: true,
  groupable: false,
  searchable: type === 'Text',
  hidden: false,
  options: null,
  isCustom: false,
  ...extra,
});
const options = (...pairs: [string, string, string][]): S['ListOption'][] => pairs.map(([value, labelAr, labelEn]) => ({ value, labelAr, labelEn }));
const statuses = options(['Draft', 'مسودة', 'Draft'], ['PendingApproval', 'بانتظار الاعتماد', 'Pending approval'], ['Approved', 'معتمد', 'Approved'], ['Posted', 'مرحّل', 'Posted'], ['Cancelled', 'ملغي', 'Cancelled']);
const documentFields = (): Field[] => [
  field('number', 'الرقم', 'Number', 'Text'),
  field('draftReference', 'المرجع المؤقت', 'Draft reference', 'Text', { hidden: true }),
  field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: statuses }),
  field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
  field('customerId', 'العميل', 'Customer', 'Id', { groupable: true }),
  field('salesRepId', 'المندوب', 'Sales rep', 'Id', { groupable: true, hidden: true }),
];
const definition = (key: string, defaultSort: string, fields: Field[], customFieldEntityType: string | null = null): S['ListDefinitionDto'] => ({ key, customFieldEntityType, defaultSort, canExport: true, fields });

interface ListFixture {
  definition: S['ListDefinitionDto'];
  rows: Record<string, unknown>[];
}

const docRow = (d: S['SalesDocumentDto'], extra: Record<string, unknown> = {}) => ({
  id: d.id,
  number: d.number,
  draftReference: d.draftReference,
  status: d.status,
  documentDate: d.documentDate,
  customerId: d.customerId,
  salesRepId: d.salesRepId,
  currencyCode: d.currencyCode,
  total: d.total,
  totalBase: d.totalBase,
  isReversal: false,
  ...extra,
});

const SALES_LISTS: Record<string, ListFixture> = {
  'sa.quotations': {
    definition: definition('sa.quotations', 'documentDate', [
      ...documentFields(),
      field('validUntil', 'صالح حتى', 'Valid until', 'Date'),
      field('total', 'الإجمالي', 'Total', 'Money'),
      field('accepted', 'قبول العميل', 'Accepted', 'Boolean', { groupable: true }),
    ], 'sa.quotation'),
    rows: [
      docRow(QUOTATION_ACCEPTED, { validUntil: '2026-12-06', accepted: true }),
      docRow(QUOTATION_DRAFT, { validUntil: '2026-12-02', accepted: null }),
      { id: 'q3', number: 'QT-2026-000039', draftReference: 'QT-D-0003', status: 'Posted', documentDate: '2026-11-08', customerId: 'p2', salesRepId: 'r2', currencyCode: 'EGP', total: 11_970, totalBase: 11_970, isReversal: false, validUntil: '2026-11-24', accepted: null },
    ],
  },
  'sa.orders': {
    definition: definition('sa.orders', 'documentDate', [
      ...documentFields(),
      field('expectedDate', 'موعد التسليم', 'Expected date', 'Date'),
      field('total', 'الإجمالي', 'Total', 'Money'),
      field('creditStatus', 'الائتمان', 'Credit', 'Enum', { groupable: true, options: options(['NotChecked', 'لم يُفحص', 'Not checked'], ['Ok', 'سليم', 'OK'], ['ApprovalRequired', 'يحتاج اعتماد', 'Approval required'], ['Overridden', 'تجاوز بصلاحية', 'Overridden']) }),
    ], 'sa.order'),
    rows: [docRow(ORDER_RELEASED, { expectedDate: '2026-11-24', creditStatus: 'Ok' }), docRow(ORDER_DRAFT, { expectedDate: null, creditStatus: 'NotChecked' })],
  },
  'sa.invoices': {
    definition: definition('sa.invoices', 'documentDate', [
      ...documentFields(),
      field('kind', 'الفاتورة', 'Kind', 'Enum', { groupable: true, options: options(['Standard', 'عادية', 'Standard'], ['Direct', 'مباشرة', 'Direct'], ['Pos', 'نقطة بيع', 'POS']) }),
      field('dueDate', 'الاستحقاق', 'Due date', 'Date'),
      field('total', 'الإجمالي', 'Total', 'Money'),
      field('totalBase', 'الإجمالي بالعملة الأساسية', 'Total (base)', 'Money', { hidden: true }),
      field('costTotalBase', 'التكلفة', 'Cost', 'Money'),
      field('marginBase', 'هامش الربح', 'Margin', 'Money'),
      field('eInvoiceStatus', 'الفاتورة الإلكترونية', 'E-invoice', 'Enum', { groupable: true }),
    ], 'sa.invoice'),
    rows: [
      docRow(INVOICE_POSTED, { kind: 'Standard', dueDate: '2026-12-19', costTotalBase: 4_375, marginBase: 1_750, eInvoiceStatus: 'Pending' }),
      { id: 'inv5', number: 'INV-2026-000240', draftReference: 'INV-D-0038', status: 'Posted', documentDate: TODAY, customerId: 'p1', salesRepId: 'r1', currencyCode: 'EGP', total: 9_120, totalBase: 9_120, isReversal: false, kind: 'Direct', dueDate: TODAY, costTotalBase: 6_400, marginBase: 1_600, eInvoiceStatus: 'Pending' },
      { id: 'inv6', number: 'INV-2026-000241', draftReference: 'INV-D-0039', status: 'Posted', documentDate: TODAY, customerId: 'p2', salesRepId: 'r2', currencyCode: 'EGP', total: 3_762, totalBase: 3_762, isReversal: false, kind: 'Standard', dueDate: '2026-12-22', costTotalBase: 2_500, marginBase: 800, eInvoiceStatus: 'Pending' },
    ],
  },
  'sa.deliveries': {
    definition: definition('sa.deliveries', 'documentDate', [...documentFields(), field('warehouseId', 'المخزن', 'Warehouse', 'Id', { groupable: true }), field('totalQuantity', 'الكمية', 'Quantity', 'Number')], 'sa.delivery'),
    rows: [{ id: 'd1', number: null, draftReference: 'DLV-D-0004', status: 'Draft', documentDate: TODAY, customerId: 'p1', salesRepId: 'r1', warehouseId: 'w1', totalQuantity: 27, isReversal: false }],
  },
  'sa.returns': { definition: definition('sa.returns', 'documentDate', documentFields(), 'sa.return'), rows: [] },
  'sa.creditNotes': { definition: definition('sa.creditNotes', 'documentDate', documentFields(), 'sa.creditNote'), rows: [] },
  'sa.priceLists': { definition: definition('sa.priceLists', 'code', [field('code', 'الكود', 'Code', 'Text'), field('nameAr', 'الاسم', 'Name', 'Text')], 'sa.priceList'), rows: [] },
  'sa.discounts': { definition: definition('sa.discounts', 'priority', [field('code', 'الكود', 'Code', 'Text'), field('nameAr', 'الاسم', 'Name', 'Text')], 'sa.discountRule'), rows: [] },
  'sa.reps': { definition: definition('sa.reps', 'code', [field('code', 'الكود', 'Code', 'Text'), field('nameAr', 'الاسم', 'Name', 'Text')], 'sa.rep'), rows: [] },
};

/** Rows matching the list request (`eq` and `between` filters, the search, one page), and the groups' counts and money sums. */
function query(key: string, body: Record<string, unknown> | null): S['ListResult'] {
  const list = SALES_LISTS[key];
  const filters = (body?.['filters'] as S['ListFilter'][] | null | undefined) ?? [];
  const search = String(body?.['search'] ?? '').trim().toLowerCase();
  const rows = list.rows.filter(
    (row) =>
      filters.every((f) => {
        const v = row[f.field];
        if (f.op === 'eq') return v === f.value || (f.value === false && v === undefined);
        if (f.op === 'between') return typeof v === 'string' && v >= String(f.value) && v <= String(f.value2);
        return true;
      }) && (!search || Object.values(row).some((v) => typeof v === 'string' && v.toLowerCase().includes(search))),
  );
  const page = Number(body?.['page'] ?? 1);
  const pageSize = Number(body?.['pageSize'] ?? 25);
  const groupBy = body?.['groupBy'] as string | null | undefined;
  const groups = groupBy
    ? [...new Set(rows.map((r) => r[groupBy]))].map((key) => {
        const members = rows.filter((r) => r[groupBy] === key);
        const sum = (f: string) => members.reduce((s, r) => s + (typeof r[f] === 'number' ? (r[f] as number) : 0), 0);
        return { key, count: members.length, sums: { total: sum('total'), totalBase: sum('totalBase') } };
      })
    : null;
  return { items: rows.slice((page - 1) * pageSize, page * pageSize) as Record<string, never>[], total: rows.length, page, pageSize, groups };
}

// ---- Settings, customers, prices, reports --------------------------------------------------------

const SETTINGS: S['SalesSettings'] = {
  companyId: 'c1',
  creditControl: 'Block',
  defaultMaxOverdueDays: 60,
  discountLimitAction: 'Refuse',
  belowMinimumAction: 'Approval',
  invoiceBeforeDelivery: false,
  reservation: 'Strict',
  postDiscountsSeparately: false,
  pricesIncludeTax: false,
  quotationValidityDays: 14,
  quotationExpiryAlertDays: 3,
  lateDeliveryGraceDays: 2,
  returnsToInspection: false,
  rowVersion: ROW,
  id: 'set1',
};

const PRICE_LISTS: S['PriceListDto'][] = [
  { id: 'pl1', code: 'RETAIL', nameAr: 'قطاعي', nameEn: 'Retail', kind: 'Retail', currencyCode: 'EGP', pricesIncludeTax: false, isDefault: true, companyId: null, validFrom: null, validTo: null, isActive: true, notes: null, lines: [], rowVersion: ROW },
  { id: 'pl2', code: 'WHOLE', nameAr: 'جملة', nameEn: 'Wholesale', kind: 'Wholesale', currencyCode: 'EGP', pricesIncludeTax: false, isDefault: false, companyId: null, validFrom: '2026-01-01', validTo: '2026-12-31', isActive: true, notes: null, lines: [], rowVersion: ROW },
];

const credit = (exposure: number, open: number, limit: number | null, days: number, maxDays: number | null, mode: S['CreditControlMode'], amount = 0): S['CustomerCreditDto'] => {
  const total = exposure + open + amount;
  return {
    policy: { mode, limitBase: limit, maxOverdueDays: maxDays },
    exposure: { companyId: 'c1', partnerId: 'p1', asOf: TODAY, baseCurrency: 'EGP', balanceBase: exposure, openDebitBase: exposure, unappliedCreditBase: 0, overdueBase: days > 0 ? 6_450 : 0, overdueCount: days > 0 ? 1 : 0, oldestOverdueDays: days, oldestOverdueDueDate: days > 0 ? '2026-11-11' : null },
    openOrdersBase: open,
    check: { exceedsAmount: limit !== null && amount > 0 && total > limit, exceedsDays: maxDays !== null && days > maxDays, exposureBase: total, limitBase: limit, availableBase: limit === null ? null : limit - total, oldestOverdueDays: days, maxOverdueDays: maxDays },
  };
};

const SALES_REPORT: S['SalesAnalysisReport'] = {
  companyId: 'c1',
  from: '2026-11-01',
  to: '2026-11-30',
  groupBy: 'customer',
  baseCurrency: 'EGP',
  totalNetBase: 186_420.5,
  totalCostBase: 139_100,
  totalMarginBase: 47_320.5,
  rows: [
    { key: 'p1', code: 'C-0001', name: 'أسواق النور', quantity: 0, netBase: 112_300, taxBase: 15_722, costBase: 83_900, marginBase: 28_400, marginPercent: 25.29, documents: 14 },
    { key: 'p2', code: 'C-0002', name: 'شركة الدلتا للأغذية', quantity: 0, netBase: 61_620.5, taxBase: 8_626.87, costBase: 46_200, marginBase: 15_420.5, marginPercent: 25.02, documents: 9 },
    { key: 'p5', code: 'CV-001', name: 'مؤسسة الفجر', quantity: 0, netBase: 12_500, taxBase: 1_750, costBase: 9_000, marginBase: 3_500, marginPercent: 28, documents: 3 },
  ],
};

const COMMISSIONS: S['CommissionReport'] = {
  companyId: 'c1',
  from: '2026-11-01',
  to: '2026-11-30',
  baseCurrency: 'EGP',
  totalCommission: 3_045.75,
  rows: [
    { repId: 'r1', code: 'REP-01', name: 'عمر خالد', basis: 'Sales', percent: 2, netSalesBase: 124_800, collectedBase: 0, commissionBase: 124_800, commission: 2_496, targetBase: 150_000, achievementPercent: 83.2 },
    { repId: 'r2', code: 'REP-02', name: 'منى فتحي', basis: 'Collections', percent: 1.5, netSalesBase: 61_620.5, collectedBase: 36_650, commissionBase: 36_650, commission: 549.75, targetBase: 50_000, achievementPercent: 123.24 },
  ],
};

// ---- The shared quotation link --------------------------------------------------------------------

const SHARED_QUOTATION: S['PublicShareDto'] = {
  tenantName: 'Al Noor Trading',
  typeNameAr: 'عرض سعر',
  typeNameEn: 'Quotation',
  number: 'QT-2026-000039',
  documentDate: '2026-11-08',
  amount: 11_970,
  status: 'Posted',
  purpose: 'Approval',
  expiresAt: '2026-12-08T00:00:00Z',
  response: null,
  respondedAt: null,
};

// ---- The handler ---------------------------------------------------------------------------------

const DOCUMENTS: Record<string, unknown> = {
  '/api/sales/quotations/q1': QUOTATION_DRAFT,
  '/api/sales/quotations/q2': QUOTATION_ACCEPTED,
  '/api/sales/orders/o1': ORDER_DRAFT,
  '/api/sales/orders/o2': ORDER_RELEASED,
  '/api/sales/invoices/inv2': INVOICE_POSTED,
  '/api/sales/deliveries/d1': DELIVERY_DRAFT,
};

const LINKS: Record<string, S['LinkGroupDto'][]> = {
  'sa.order/o2': [
    { typeKey: 'sa.quotation', nameAr: 'عرض سعر', nameEn: 'Quotation', route: '/sales/quotations/{id}', direction: 'incoming', count: 1, items: [{ id: 'q2', number: 'QT-2026-000041', draftReference: 'QT-D-0005', status: 'Posted', documentDate: '2026-11-15', amount: null, kind: 'CopiedFrom' }] },
    { typeKey: 'sa.delivery', nameAr: 'أذون التسليم', nameEn: 'Delivery notes', route: '/sales/deliveries/{id}', direction: 'outgoing', count: 1, items: [{ id: 'd0', number: 'DLV-2026-000087', draftReference: 'DLV-D-0002', status: 'Posted', documentDate: '2026-11-19', amount: null, kind: 'CopiedFrom' }] },
    { typeKey: 'sa.invoice', nameAr: 'فواتير البيع', nameEn: 'Sales invoices', route: '/sales/invoices/{id}', direction: 'outgoing', count: 1, items: [{ id: 'inv2', number: 'INV-2026-000233', draftReference: 'INV-D-0031', status: 'Posted', documentDate: '2026-11-19', amount: null, kind: 'CopiedFrom' }] },
  ],
  'sa.invoice/inv2': [
    { typeKey: 'sa.order', nameAr: 'أمر بيع', nameEn: 'Sales order', route: '/sales/orders/{id}', direction: 'incoming', count: 1, items: [{ id: 'o2', number: 'SO-2026-000118', draftReference: 'SO-D-0009', status: 'Posted', documentDate: '2026-11-15', amount: null, kind: 'CopiedFrom' }] },
  ],
};

export const salesMock: ModuleMock = {
  module: 'sales',
  permissions: [
    ...allActions('sa.quotations', 'sa.orders', 'sa.deliveries', 'sa.invoices', 'sa.returns', 'sa.creditNotes', 'sa.collections', 'sa.priceLists', 'sa.discounts', 'sa.reps', 'sa.setup', 'sa.reports'),
    'sensitive.viewCost',
    'sensitive.viewMargin',
    'sensitive.editPrice',
    'sensitive.discountAboveLimit',
    'sensitive.sellNegativeStock',
    'sensitive.exceedCreditLimit',
    'sensitive.sellBelowMinimum',
  ],
  async handler(route, request) {
    const { method, path, url, body } = request;
    const list = /^\/api\/lists\/(sa\.[\w.]+?)(\/query|\/saved-filters)?$/.exec(path);
    if (list && SALES_LISTS[list[1]]) {
      if (method === 'GET' && !list[2]) return ok(route, SALES_LISTS[list[1]].definition);
      if (method === 'GET' && list[2] === '/saved-filters') return ok(route, []);
      if (method === 'POST' && list[2] === '/query') return ok(route, query(list[1], body));
    }
    // The shared document endpoints, for this module's own document types only.
    const shared = /^\/api\/(documents|timeline|attachments)\/(sa\.\w+)\/([\w-]+)(?:\/(\w+))?$/.exec(path);
    if (shared && method === 'GET') {
      if (shared[1] === 'documents' && shared[4] === 'links') return ok(route, LINKS[`${shared[2]}/${shared[3]}`] ?? []);
      return ok(route, []);
    }
    if (shared && method === 'POST' && shared[1] === 'documents') salesRequests.push(request);
    if (path === '/api/public/share/tok-quote') return ok(route, SHARED_QUOTATION);
    if (method === 'POST' && path === '/api/public/share/tok-quote/respond') {
      return (body?.['accept'] as boolean) ? fail(route, 410, 'SA_QUOTATION_EXPIRED', { details: { validUntil: '2026-11-20' } }) : ok(route, {});
    }
    if (!path.startsWith('/api/sales/')) return false;
    if (method !== 'GET') salesRequests.push(request);

    if (method === 'GET' && DOCUMENTS[path]) return ok(route, DOCUMENTS[path]);
    const profile = /^\/api\/sales\/customers\/(p\d)\/(profile|credit)$/.exec(path);
    if (profile && method === 'GET') {
      const amount = Number(url.searchParams.get('amount') ?? 0);
      if (profile[2] === 'credit') return ok(route, profile[1] === 'p2' ? credit(41_800, 6_000, 45_000, 72, 60, 'Block', amount) : credit(16_400, 5_000, 50_000, 0, 60, 'Block', amount));
      return ok(route, {
        partnerId: profile[1], salesRepId: profile[1] === 'p2' ? 'r2' : 'r1', priceListId: 'pl1', creditLimit: profile[1] === 'p2' ? 45_000 : 50_000, creditLimitCurrency: null, maxOverdueDays: 60,
        creditControl: 'Inherit', notes: null, rowVersion: ROW,
      } satisfies S['CustomerProfileDto']);
    }
    switch (`${method} ${path}`) {
      case 'GET /api/sales/settings':
        return ok(route, SETTINGS);
      case 'PUT /api/sales/settings':
        return ok(route, { ...SETTINGS, ...(body ?? {}) });
      case 'GET /api/sales/price-lists':
        return ok(route, PRICE_LISTS);
      case 'GET /api/sales/item-prices':
        return ok(route, [
          { id: 'ip1', itemId: 'i1', currencyCode: 'EGP', unitId: null, price: 245, minimumPrice: 220, pricesIncludeTax: false },
          { id: 'ip2', itemId: 'i1', currencyCode: 'EGP', unitId: 'u-ctn10', price: 2_390, minimumPrice: 2_150, pricesIncludeTax: false },
          { id: 'ip3', itemId: 'i1', currencyCode: 'USD', unitId: null, price: 5.2, minimumPrice: null, pricesIncludeTax: false },
        ] satisfies S['ItemPriceInfo'][]);
      case 'GET /api/sales/deliveries/pending':
        return ok(route, PENDING);
      case 'GET /api/sales/collections/due':
        return ok(route, DUE);
      case 'GET /api/sales/collections/open-invoices':
        return ok(route, [] satisfies S['OpenInvoiceDto'][]);
      case 'GET /api/sales/invoices/inv2/einvoice':
        return ok(route, { status: 'Pending', authority: 'ETA', authorityId: null, message: null, readiness: { country: 'EG', authority: 'ETA', required: true, ready: true, invoiceType: 'I', missing: [] } } satisfies S['EInvoiceDto']);
      case 'GET /api/sales/pricing/resolve': {
        const itemId = url.searchParams.get('itemId') ?? 'i1';
        const quantity = Number(url.searchParams.get('quantity') ?? 1);
        return ok(route, {
          itemId, unitId: 'u-pcs', quantity, currencyCode: 'EGP', listPrice: 245, source: 'DefaultPriceList', priceListId: 'pl1', pricesIncludeTax: false, minimumPrice: 220,
          ruleDiscountPercent: quantity >= 10 ? 5 : 0, ruleDiscountAmount: 0, netUnitPrice: quantity >= 10 ? 232.75 : 245, discountRuleIds: quantity >= 10 ? ['dr1'] : [], freeBaseQuantity: quantity >= 10 ? Math.floor(quantity / 10) : 0, freeItemId: null,
        } satisfies S['ResolvedPrice']);
      }
      case 'POST /api/sales/quotations/q2/order':
        return ok(route, { id: 'o2', draftReference: 'SO-D-0009', lines: 3 });
      case 'POST /api/sales/orders/o2/delivery':
        return ok(route, { id: 'd1', draftReference: 'DLV-D-0004', lines: 2 });
      case 'GET /api/sales/reports/sales':
        return ok(route, { ...SALES_REPORT, groupBy: url.searchParams.get('groupBy') ?? 'customer' });
      case 'GET /api/sales/reports/commissions':
        return ok(route, COMMISSIONS);
      case 'GET /api/sales/reports/open-orders':
        return ok(route, { companyId: 'c1', asOf: TODAY, lateOnly: false, rows: [], orders: 0, lateLines: 0 } satisfies S['SalesOpenOrdersReport']);
      case 'GET /api/sales/reports/invoice-margins':
        return ok(route, [] satisfies S['InvoiceMarginRow'][]);
    }
    return false;
  },
};
