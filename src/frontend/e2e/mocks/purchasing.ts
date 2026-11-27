import type { Page, Route } from '@playwright/test';
import type { components } from '../../src/app/core/api/schema';
import type { ModuleMock } from './index';
import { allActions, fail, noContent, ok } from './respond';

/**
 * Purchasing (P11): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * purchasing screens. Answer only the module's own endpoints (`/api/purchasing/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['purchasing'] })`, which also grants `permissions`.
 *
 * The data: vendors p3 (Nile Oils Factory, EGP) and p4 (Arab Packaging Co., USD) of lookups.ts; a
 * released, partly received and late order PO-2026-00042; its receipt draft GRN-D… with a batch; a
 * posted bill held by the three-way match and one partly paid; an RFQ with three vendors' replies.
 */
type S = components['schemas'];
const ROW = 'AAAAAAAACQE=';
const DAY = '2026-11-22';

// ---- Lists ---------------------------------------------------------------------------------------
const field = (key: string, labelAr: string, labelEn: string, type: S['ListFieldType'], extra: Partial<S['ListFieldDto']> = {}) =>
  ({ key, labelAr, labelEn, type, filterable: true, sortable: true, groupable: false, searchable: false, hidden: false, options: null, isCustom: false, ...extra }) satisfies S['ListFieldDto'];
const STATUS_OPTIONS = [
  { value: 'Draft', labelAr: 'مسودة', labelEn: 'Draft' },
  { value: 'PendingApproval', labelAr: 'بانتظار الاعتماد', labelEn: 'Pending approval' },
  { value: 'Approved', labelAr: 'معتمد', labelEn: 'Approved' },
  { value: 'Posted', labelAr: 'مرحّل', labelEn: 'Posted' },
  { value: 'Cancelled', labelAr: 'ملغي', labelEn: 'Cancelled' },
];
const documentFields = () => [
  field('number', 'الرقم', 'Number', 'Text', { searchable: true }),
  field('draftReference', 'المرجع المؤقت', 'Draft reference', 'Text', { hidden: true }),
  field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: STATUS_OPTIONS }),
  field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
  field('branchId', 'الفرع', 'Branch', 'Id', { hidden: true }),
];
const definition = (key: string, type: string, fields: S['ListFieldDto'][]) =>
  ({ key, customFieldEntityType: type, defaultSort: 'documentDate', canExport: true, fields: [...documentFields(), ...fields] }) satisfies S['ListDefinitionDto'];

const LISTS: Record<string, { definition: S['ListDefinitionDto']; rows: Record<string, unknown>[] }> = {
  'pu.orders': {
    definition: definition('pu.orders', 'pu.order', [
      field('vendorId', 'المورد', 'Vendor', 'Id', { groupable: true }),
      field('currencyCode', 'العملة', 'Currency', 'Text', { groupable: true }),
      field('total', 'الإجمالي', 'Total', 'Money'),
      field('expectedDate', 'موعد التوريد', 'Expected', 'Date'),
      field('description', 'البيان', 'Description', 'Text'),
    ]),
    rows: [
      { id: 'o1', number: 'PO-2026-00042', draftReference: 'PO-D000051', status: 'Posted', documentDate: '2026-11-10', branchId: 'b1', vendorId: 'p3', currencyCode: 'EGP', total: 8577.6, expectedDate: '2026-11-18', description: 'زيوت وأرز — دفعة نوفمبر' },
      { id: 'o2', number: null, draftReference: 'PO-D000057', status: 'Draft', documentDate: DAY, branchId: 'b1', vendorId: 'p4', currencyCode: 'USD', total: 1260, expectedDate: '2026-12-05', description: 'Cartons and labels' },
      { id: 'o3', number: null, draftReference: 'PO-D000055', status: 'PendingApproval', documentDate: '2026-11-21', branchId: 'b2', vendorId: 'p3', currencyCode: 'EGP', total: 64500, expectedDate: '2026-12-01', description: 'طلبية الربع الأول' },
      { id: 'o4', number: 'PO-2026-00039', draftReference: 'PO-D000044', status: 'Cancelled', documentDate: '2026-11-02', branchId: 'b1', vendorId: 'p4', currencyCode: 'USD', total: 830, expectedDate: null, description: null },
    ],
  },
  'pu.bills': {
    definition: definition('pu.bills', 'pu.bill', [
      field('vendorId', 'المورد', 'Vendor', 'Id', { groupable: true }),
      field('vendorInvoiceNumber', 'رقم فاتورة المورد', 'Vendor invoice no.', 'Text'),
      field('payable', 'المستحق', 'Payable', 'Money'),
      field('matchStatus', 'المطابقة', 'Match', 'Enum', { options: [{ value: 'Matched', labelAr: 'مطابقة', labelEn: 'Matched' }, { value: 'Exceptions', labelAr: 'فروق', labelEn: 'Exceptions' }] }),
      field('onHold', 'موقوفة عن الدفع', 'On hold', 'Boolean'),
    ]),
    rows: [
      { id: 'b1', number: 'BILL-2026-00017', draftReference: 'BILL-D000020', status: 'Posted', documentDate: '2026-11-20', branchId: 'b1', vendorId: 'p3', vendorInvoiceNumber: 'NO-55120', payable: 2242, matchStatus: 'Exceptions', onHold: true },
      { id: 'b2', number: 'BILL-2026-00016', draftReference: 'BILL-D000019', status: 'Posted', documentDate: '2026-11-15', branchId: 'b1', vendorId: 'p3', vendorInvoiceNumber: 'NO-55077', payable: 4870.08, matchStatus: 'Matched', onHold: false },
    ],
  },
  'pu.receipts': {
    definition: definition('pu.receipts', 'pu.receipt', [
      field('vendorId', 'المورد', 'Vendor', 'Id'),
      field('warehouseId', 'المخزن', 'Warehouse', 'Id'),
      field('inWarehouse', 'في المخزن', 'In the warehouse', 'Boolean'),
      field('totalQuantity', 'الكمية', 'Quantity', 'Number'),
    ]),
    rows: [{ id: 'g1', number: null, draftReference: 'GRN-D000031', status: 'Draft', documentDate: DAY, branchId: 'b1', vendorId: 'p3', warehouseId: 'w1', inWarehouse: false, totalQuantity: 65 }],
  },
};

function listQuery(key: string, body: Record<string, unknown> | null): S['ListResult'] {
  const filters = (body?.['filters'] as S['ListFilter'][] | null) ?? [];
  const rows = LISTS[key].rows.filter((r) => filters.every((f) => r[f.field] === undefined || r[f.field] === f.value));
  return { items: rows as Record<string, never>[], total: rows.length, page: 1, pageSize: 25, groups: null };
}

// ---- The order, its receipt and bills --------------------------------------------------------------
const progress = (lineId: string, lineNo: number, ordered: number, received: number, billed: number, isLate: boolean) =>
  ({ lineId, rootLineId: lineId, lineNo, ordered, received, rejected: 0, returned: 0, billed, closed: 0, remaining: ordered - received, isLate }) satisfies S['PurchasingOrderLineProgressDto'];

const orderLine = (id: string, lineNo: number, itemId: string, description: string, unitId: string, quantity: number, unitPrice: number, received: number, billed: number, isLate: boolean) =>
  ({
    id, lineNo, rootLineId: id, itemId, description, accountId: null, unitId, quantity, baseQuantity: quantity, unitPrice, discountPercent: null,
    netAmount: Math.round(quantity * unitPrice * 100) / 100, taxAmount: Math.round(quantity * unitPrice * 14) / 100, withholdingAmount: 0, taxCategoryId: null, taxCodeIds: ['tx1'],
    withholdingTaxCodeId: null, noWithholding: false, warehouseId: 'w1', expectedDate: '2026-11-18', isStock: true, priceSource: 'PriceList', requestLineId: null, rfqLineId: null,
    costCenterId: null, projectId: null, progress: progress(id, lineNo, quantity, received, billed, isLate),
  }) satisfies S['OrderLineDto'];

export const ORDER = {
  id: 'o1', number: 'PO-2026-00042', draftReference: 'PO-D000051', status: 'Posted', documentDate: '2026-11-10', companyId: 'c1', branchId: 'b1', vendorId: 'p3',
  currencyCode: 'EGP', exchangeRate: 1, warehouseId: 'w1', paymentTermId: null, expectedDate: '2026-11-18', vendorReference: 'NO-Q-8812', pricesIncludeTax: false,
  description: 'زيوت وأرز — دفعة نوفمبر', reference: null, notes: null, revision: 1, rootOrderId: 'o1', revisionOfId: null, requestId: 'r1', rfqId: null,
  netTotal: 7524, taxTotal: 1053.36, withholdingTotal: 0, total: 8577.36, totalBase: 8577.36, isOpen: true, reversalOfId: null, reversedById: null, cancellationReason: null,
  lines: [
    orderLine('ol1', 1, 'i1', 'أرز مصري 5 كجم', 'u-pcs', 100, 32.5, 60, 0, true),
    orderLine('ol2', 2, 'i2', 'زيت عباد الشمس 1.5 لتر', 'u-pcs', 48, 89, 48, 48, false),
  ],
  confirmations: [{ orderId: 'o1', confirmedDeliveryDate: '2026-11-18', vendorReference: 'NO-Q-8812', notes: 'التوريد على دفعتين', source: 'buyer' }],
  rowVersion: ROW,
} satisfies S['OrderDto'];

const receiptLine = (id: string, lineNo: number, orderLineId: string, itemId: string, description: string, quantity: number, unitPrice: number, lots: S['ReceiptLotDto'][]) =>
  ({
    id, lineNo, orderLineId, orderRootLineId: orderLineId, itemId, description, unitId: 'u-pcs', isStock: true, quantity, baseQuantity: quantity, rejectedBaseQuantity: 0, unitPrice,
    unitCostBase: unitPrice, valueBase: Math.round(quantity * unitPrice * 100) / 100, locationId: 'l1', expectedDate: '2026-11-18', billed: 0, returned: 0, lots,
  }) satisfies S['PurchasingReceiptLineDto'];

export const RECEIPT = {
  id: 'g1', number: null, draftReference: 'GRN-D000031', status: 'Draft', documentDate: DAY, companyId: 'c1', branchId: 'b1', vendorId: 'p3', orderId: 'o1', rootOrderId: 'o1',
  warehouseId: 'w1', currencyCode: 'EGP', exchangeRate: 1, vendorDeliveryNote: 'DN-4471', description: null, reference: null, notes: null, flowId: null, flowSteps: 1,
  totalQuantity: 40, totalValueBase: 1300, reversalOfId: null, reversedById: null,
  lines: [
    receiptLine('gl1', 1, 'ol1', 'i1', 'أرز مصري 5 كجم', 40, 32.5, [
      { id: 'lot1', lineId: 'gl1', batchNumber: 'B-2611', productionDate: '2026-10-01', expiryDate: '2027-06-30', quantity: 40, baseQuantity: 40, serialNumbers: [] },
    ]),
  ],
  ledgerEntries: [],
  rowVersion: ROW,
} satisfies S['PurchasingReceiptDto'];

/** The posted receipt the bills were made from. */
const POSTED_RECEIPT = {
  ...RECEIPT, id: 'g0', number: 'GRN-2026-00027', draftReference: 'GRN-D000029', status: 'Posted', documentDate: '2026-11-16', totalQuantity: 108,
  lines: [
    receiptLine('gl0', 1, 'ol1', 'i1', 'أرز مصري 5 كجم', 60, 32.5, []),
    receiptLine('gl9', 2, 'ol2', 'i2', 'زيت عباد الشمس 1.5 لتر', 48, 89, []),
  ],
} satisfies S['PurchasingReceiptDto'];

const billLine = (id: string, lineNo: number, quantity: number, unitPrice: number, extra: Partial<S['BillLineDto']> = {}) =>
  ({
    id, lineNo, kind: 'Receipt', itemId: 'i1', description: 'أرز مصري 5 كجم', accountId: null, receiptId: 'g0', receiptLineId: 'gl0', orderId: 'o1', orderLineId: 'ol1',
    unitId: 'u-pcs', quantity, baseQuantity: quantity, unitPrice, discountPercent: null, netAmount: Math.round(quantity * unitPrice * 100) / 100,
    taxAmount: Math.round(quantity * unitPrice * 14) / 100, nonRecoverableTax: 0, withholdingAmount: 0, taxCategoryId: null, taxCodeIds: ['tx1'], withholdingTaxCodeId: null,
    noWithholding: false, isStock: true, matchedBaseQuantity: quantity, grniBase: quantity * 32.5, priceDifferenceBase: Math.round(quantity * (unitPrice - 32.5) * 100) / 100,
    fxDifferenceBase: 0, excessBase: 0, ...extra,
  }) satisfies S['BillLineDto'];

const openItem = (sourceId: string, amount: number, remaining: number, onHold: boolean) =>
  ({
    id: `pi-${sourceId}`, entryNumber: 3104, companyId: 'c1', branchId: 'b1', partnerId: 'p3', role: 'Vendor', kind: 'Invoice', accountId: 'a2101', sourceType: 'pu.bill', sourceId,
    sourceNumber: null, step: 'post', sequence: 1, date: '2026-11-20', documentDate: '2026-11-20', dueDate: '2026-12-20', currencyCode: 'EGP', exchangeRate: 1, amount: -amount,
    amountBase: -amount, remaining: -remaining, remainingBase: -remaining, isOpen: remaining > 0, reversalOfEntryId: null, reversedByEntryId: null, description: null, reference: null, onHold,
  }) satisfies S['PartnerItemInfo'];

const journal = (entryNumber: number, total: number) =>
  ({ entryId: `je-${entryNumber}`, entryNumber, date: '2026-11-20', kind: 'Standard', sourceType: 'pu.bill', sourceId: 'b1', sourceNumber: null, step: 'post', reversalOfEntryId: null, totalDebitBase: total, lineCount: 4 }) satisfies S['LedgerEntryInfo'];

function bill(id: string, overrides: Partial<S['BillDto']>): S['BillDto'] {
  return {
    id, number: 'BILL-2026-00017', draftReference: 'BILL-D000020', status: 'Posted', documentDate: '2026-11-20', companyId: 'c1', branchId: 'b1', vendorId: 'p3',
    vendorInvoiceNumber: 'NO-55120', vendorInvoiceDate: '2026-11-19', dueDate: '2026-12-20', paymentTermId: null, currencyCode: 'EGP', exchangeRate: 1, pricesIncludeTax: false,
    orderId: 'o1', description: null, reference: null, notes: null, netTotal: 2760, taxTotal: 386.4, withholdingTotal: 0, total: 3146.4, payable: 3146.4, totalBase: 3146.4,
    matchStatus: 'Matched', hold: null, exceptions: [], openItems: [openItem(id, 3146.4, 3146.4, false)], reversalOfId: null, reversedById: null,
    lines: [billLine(`${id}-l1`, 1, 60, 46)], ledgerEntries: [journal(3104, 3146.4)], rowVersion: ROW, ...overrides,
  };
}

const HOLD_ACTIVE = {
  id: 'h1', billId: 'b1', status: 'Active', reason: 'السعر أعلى من أمر الشراء بنسبة 41.5% (السماح 5%) | Price 41.5% above the order (tolerance 5%)', placedAt: '2026-11-20T09:10:00Z',
  releasedAt: null, releasedBy: null, releaseReason: null, debitNoteId: null,
} satisfies S['HoldDto'];

export const HELD_BILL = bill('b1', {
  matchStatus: 'Exceptions',
  hold: HOLD_ACTIVE,
  exceptions: [{ billLineId: 'b1-l1', kind: 'Price', expected: 32.5, actual: 46, differencePercent: 41.54, differenceBase: 810, tolerancePercent: 5, toleranceAmount: 50 }],
  openItems: [openItem('b1', 3146.4, 3146.4, true)],
});

export const PAID_BILL = bill('b2', {
  number: 'BILL-2026-00016', draftReference: 'BILL-D000019', vendorInvoiceNumber: 'NO-55077', documentDate: '2026-11-15', netTotal: 4272, taxTotal: 598.08, total: 4870.08,
  payable: 4870.08, totalBase: 4870.08, lines: [billLine('b2-l1', 1, 48, 89, { itemId: 'i2', description: 'زيت عباد الشمس 1.5 لتر', orderLineId: 'ol2', receiptLineId: 'gl9', receiptId: 'g0', priceDifferenceBase: 0 })],
  openItems: [openItem('b2', 4870.08, 2870.08, false)],
});

// ---- The RFQ and its comparison -----------------------------------------------------------------
const rfqLine = (id: string, lineNo: number, itemId: string, description: string, quantity: number) =>
  ({ id, lineNo, itemId, description, unitId: 'u-pcs', quantity, baseQuantity: quantity, neededBy: '2026-12-01', warehouseId: 'w1', requestLineId: null, ordered: 0, remaining: quantity }) satisfies S['RfqLineDto'];
const rfqVendor = (id: string, partnerId: string, status: S['RfqVendorStatus'], currency: string | null, paymentDays: number, lead: number | null) =>
  ({
    id, partnerId, email: `sales@${partnerId}.example`, status, sentAt: '2026-11-18T08:00:00Z', respondedAt: status === 'Responded' ? '2026-11-20T10:00:00Z' : null, currencyCode: currency,
    paymentTermId: null, paymentDays, leadTimeDays: lead, validUntil: '2026-12-15', notes: null, source: 'buyer', quotes: [],
  }) satisfies S['RfqVendorDto'];

export const RFQ = {
  id: 'q1', number: 'RFQ-2026-00008', draftReference: 'RFQ-D000009', status: 'Posted', documentDate: '2026-11-17', companyId: 'c1', branchId: 'b1', responseDueDate: '2026-11-24',
  requestId: 'r1', description: 'تسعير زيوت وسكر للربع الأول', reference: null, notes: null, reversalOfId: null, reversedById: null,
  lines: [rfqLine('ql1', 1, 'i2', 'زيت عباد الشمس 1.5 لتر', 480), rfqLine('ql2', 2, 'i3', 'سكر أبيض 1 كجم', 1000)],
  vendors: [rfqVendor('qv1', 'p3', 'Responded', 'EGP', 30, 5), rfqVendor('qv2', 'p4', 'Responded', 'USD', 60, 21), rfqVendor('qv3', 'p5', 'Sent', null, 0, null)],
  rowVersion: ROW,
} satisfies S['RfqDto'];

const cq = (vendorId: string, code: string, name: string, currency: string, unitPrice: number, priceBase: number, lead: number, days: number, scores: [number, number, number, number], rank: number) =>
  ({
    quoteId: `cq-${vendorId}-${code}-${rank}`, vendorId, vendorCode: code, vendorName: name, currencyCode: currency, unitPrice, priceBase, leadTimeDays: lead, paymentDays: days, minQuantity: null,
    validUntil: '2026-12-15', priceScore: scores[0], leadTimeScore: scores[1], termsScore: scores[2], score: scores[3], rank, expired: false, minQuantityAboveRequested: false, awardedQuantity: 0,
  }) satisfies S['ComparisonQuoteDto'];

export const COMPARISON = {
  rfqId: 'q1', baseCurrency: 'EGP', priceWeight: 60, leadTimeWeight: 25, paymentTermsWeight: 15,
  lines: [
    { lineId: 'ql1', lineNo: 1, itemId: 'i2', description: 'زيت عباد الشمس 1.5 لتر', quantity: 480, remaining: 480, bestVendorId: 'p3',
      quotes: [cq('p3', 'V-0001', 'مصنع النيل للزيوت', 'EGP', 86.5, 86.5, 5, 30, [1, 1, 0.5, 0.925], 1), cq('p4', 'V-0002', 'الشركة العربية للتعبئة', 'USD', 1.85, 90.19, 21, 60, [0.9591, 0.2727, 1, 0.8187], 2)] },
    { lineId: 'ql2', lineNo: 2, itemId: 'i3', description: 'سكر أبيض 1 كجم', quantity: 1000, remaining: 1000, bestVendorId: 'p4',
      quotes: [cq('p4', 'V-0002', 'الشركة العربية للتعبئة', 'USD', 0.52, 25.35, 21, 60, [1, 0.2727, 1, 0.8182], 1), cq('p3', 'V-0001', 'مصنع النيل للزيوت', 'EGP', 27.9, 27.9, 5, 30, [0.9086, 1, 0.5, 0.8452], 2)] },
  ],
  vendors: [
    { vendorId: 'p3', vendorCode: 'V-0001', vendorName: 'مصنع النيل للزيوت', linesQuoted: 2, lines: 2, totalBase: 69420, score: 0.8851, rank: 1, linesBest: 1, status: 'Responded' },
    { vendorId: 'p4', vendorCode: 'V-0002', vendorName: 'الشركة العربية للتعبئة', linesQuoted: 2, lines: 2, totalBase: 68641.2, score: 0.8185, rank: 2, linesBest: 1, status: 'Responded' },
    { vendorId: 'p5', vendorCode: 'CV-001', vendorName: 'مؤسسة الفجر', linesQuoted: 0, lines: 2, totalBase: 0, score: 0, rank: 3, linesBest: 0, status: 'Sent' },
  ],
} satisfies S['RfqComparisonDto'];

// ---- Settings and reports -----------------------------------------------------------------------
export const SETTINGS = {
  companyId: 'c1', overReceiptPercent: 5, underReceiptPercent: 2, matchQuantityPercent: 0, matchPricePercent: 5, matchAmountTolerance: 50, billFxDifference: 'Inventory',
  creatorPayment: 'Warn', priceWeight: 60, leadTimeWeight: 25, paymentTermsWeight: 15, lateOrderGraceDays: 2, billDueAlertDays: 3,
} satisfies S['PurchasingSettingsDto'];

const TOLERANCES = [
  { id: 't1', partnerId: 'p4', itemId: null, overReceiptPercent: 10, underReceiptPercent: null, matchQuantityPercent: null, matchPricePercent: 8 },
  { id: 't2', partnerId: null, itemId: 'i4', overReceiptPercent: 3, underReceiptPercent: 3, matchQuantityPercent: 2, matchPricePercent: null },
] satisfies S['ToleranceDto'][];

const openRow = (orderId: string, number: string, vendorId: string, vendorCode: string, vendorName: string, lineId: string, lineNo: number, itemId: string, ordered: number, received: number, expectedDate: string, daysLate: number, price: number) =>
  ({
    orderId, number, date: '2026-11-10', vendorId, vendorCode, vendorName, lineId, lineNo, itemId, description: null, ordered, received, closed: 0, remaining: ordered - received,
    expectedDate, daysLate, currencyCode: 'EGP', remainingAmount: (ordered - received) * price, remainingBase: (ordered - received) * price,
  }) satisfies S['PurchasingOpenOrderRow'];

export const OPEN_ORDERS = {
  companyId: 'c1', asOf: DAY, lateOnly: false,
  rows: [
    openRow('o1', 'PO-2026-00042', 'p3', 'V-0001', 'مصنع النيل للزيوت', 'ol1', 1, 'i1', 100, 60, '2026-11-18', 4, 32.5),
    openRow('o5', 'PO-2026-00044', 'p4', 'V-0002', 'الشركة العربية للتعبئة', 'ol9', 1, 'i3', 500, 0, '2026-12-02', 0, 26.4),
    openRow('o6', 'PO-2026-00045', 'p3', 'V-0001', 'مصنع النيل للزيوت', 'ol10', 1, 'i2', 240, 120, '2026-11-15', 7, 88),
  ],
  orders: 3, lateLines: 2,
} satisfies S['PurchasingOpenOrdersReport'];

const HOLDS = [
  { billId: 'b1', number: 'BILL-2026-00017', vendorInvoiceNumber: 'NO-55120', vendorId: 'p3', vendorName: 'مصنع النيل للزيوت', date: '2026-11-20', currencyCode: 'EGP', payable: 3146.4,
    status: 'Active', reason: HOLD_ACTIVE.reason, placedAt: HOLD_ACTIVE.placedAt, releasedAt: null, releaseReason: null, exceptions: HELD_BILL.exceptions },
] satisfies S['HoldRow'][];

// ---- The document framework for the module's types -----------------------------------------------
const activity = (id: string, kind: S['ActivityKind'], body: string | null, data: unknown, at: string) =>
  ({ id, kind, body, data: data === null ? null : JSON.stringify(data), mentions: [], createdBy: null, createdByName: 'Youssef Ghonem', createdAt: at, editedAt: null, canEdit: false }) satisfies S['ActivityDto'];

const TIMELINE: Record<string, S['ActivityDto'][]> = {
  o1: [activity('pt2', 'StatusChange', 'status:Posted', { from: 'Approved', to: 'Posted', number: 'PO-2026-00042', reason: null }, '2026-11-10T12:00:00Z')],
  b1: [activity('pt3', 'Comment', 'المورد أرسل قائمة أسعار جديدة؛ نراجع الفرق مع المدير المالي قبل الدفع.', null, '2026-11-21T09:10:00Z')],
};

const LINKS: Record<string, S['LinkGroupDto'][]> = {
  o1: [
    { typeKey: 'pu.request', nameAr: 'طلب شراء', nameEn: 'Purchase request', route: '/purchasing/requests/{id}', direction: 'incoming', count: 1,
      items: [{ id: 'r1', number: 'PR-2026-00031', draftReference: 'PR-D000040', status: 'Posted', documentDate: '2026-11-08', amount: null, kind: 'CopiedFrom' }] },
    { typeKey: 'pu.receipt', nameAr: 'أذون الاستلام', nameEn: 'Goods receipts', route: '/purchasing/receipts/{id}', direction: 'outgoing', count: 2,
      items: [
        { id: 'g0', number: 'GRN-2026-00027', draftReference: 'GRN-D000029', status: 'Posted', documentDate: '2026-11-16', amount: null, kind: 'CopiedFrom' },
        { id: 'g1', number: null, draftReference: 'GRN-D000031', status: 'Draft', documentDate: DAY, amount: null, kind: 'CopiedFrom' },
      ] },
  ],
};

/** The state a test changes (a released hold, an award), per page. */
interface State {
  holdReleased: boolean;
}
const states = new WeakMap<Page, State>();
function state(route: Route): State {
  const page = route.request().frame().page();
  let current = states.get(page);
  if (!current) {
    current = { holdReleased: false };
    states.set(page, current);
  }
  return current;
}

function heldBill(route: Route): S['BillDto'] {
  if (!state(route).holdReleased) return HELD_BILL;
  return {
    ...HELD_BILL,
    hold: { ...HOLD_ACTIVE, status: 'Released', releasedAt: '2026-11-22T07:30:00Z', releasedBy: 'u1', releaseReason: 'السعر الجديد معتمد من الإدارة' },
    openItems: [openItem('b1', 3146.4, 3146.4, false)],
  };
}

const DOCUMENTS: Record<string, (route: Route) => unknown> = {
  '/api/purchasing/orders/o1': () => ORDER,
  '/api/purchasing/receipts/g1': () => RECEIPT,
  '/api/purchasing/receipts/g0': () => POSTED_RECEIPT,
  '/api/purchasing/bills/b1': heldBill,
  '/api/purchasing/bills/b2': () => PAID_BILL,
  '/api/purchasing/rfqs/q1': () => RFQ,
};

export const purchasingMock: ModuleMock = {
  module: 'purchasing',
  permissions: [
    ...allActions('pu.requests', 'pu.rfqs', 'pu.orders', 'pu.receipts', 'pu.bills', 'pu.returns', 'pu.debitNotes', 'pu.landedCosts', 'pu.priceLists', 'pu.setup', 'pu.reports'),
    'sensitive.viewPurchasePrice',
    'sensitive.viewCost',
    'pu.bills.releaseHold',
    'pu.receipts.overTolerance',
  ],
  async handler(route, { method, path, url, body }) {
    // Lists
    const list = /^\/api\/lists\/(pu\.[\w]+)(\/query|\/saved-filters)?$/.exec(path);
    if (list && LISTS[list[1]]) {
      if (method === 'GET' && !list[2]) return ok(route, LISTS[list[1]].definition);
      if (method === 'POST' && list[2] === '/query') return ok(route, listQuery(list[1], body));
      if (method === 'GET' && list[2] === '/saved-filters') return ok(route, []);
    }

    // The documents
    if (method === 'GET' && DOCUMENTS[path]) return ok(route, DOCUMENTS[path](route));
    if (method === 'PUT' && path === '/api/purchasing/receipts/g1') {
      const lines = (body?.['lines'] as { quantity: number }[] | undefined) ?? [];
      return ok(route, { ...RECEIPT, lines: RECEIPT.lines.map((l, i) => ({ ...l, quantity: lines[i]?.quantity ?? l.quantity })) } satisfies S['PurchasingReceiptDto']);
    }
    if (method === 'POST' && path === '/api/purchasing/receipts/g1/scan') {
      const code = String(body?.['code'] ?? '');
      if (code !== '6221234500011') return fail(route, 404, 'INV_SCAN_NOT_FOUND');
      return ok(route, { lineId: 'gl1', lineNo: 1, itemId: 'i1', itemCode: 'RICE-5', quantity: 1, batchNumber: 'B-2611', expiryDate: '2027-06-30', serialNumber: null } satisfies S['ReceiptScanDto']);
    }
    if (method === 'POST' && path === '/api/documents/pu.receipt/g1/post') {
      return fail(route, 409, 'PU_OVER_TOLERANCE', { details: { line: 1, ordered: 100, taken: 60, allowed: 45, receiving: 46, tolerance: 5 } });
    }
    if (method === 'POST' && path === '/api/purchasing/bills/b1/release-hold') {
      state(route).holdReleased = true;
      return ok(route, heldBill(route).hold);
    }
    if (method === 'GET' && path === '/api/purchasing/rfqs/q1/comparison') return ok(route, COMPARISON);
    if (method === 'POST' && path === '/api/purchasing/rfqs/q1/award') {
      const chosen = (body?.['lines'] as { vendorId: string }[] | undefined) ?? [];
      const vendors = [...new Set(chosen.map((l) => l.vendorId))];
      return ok(route, vendors.map((v, i) => ({ id: i === 0 ? 'o1' : `o-new-${i}`, draftReference: `PO-D00006${i}`, vendorId: v, currencyCode: v === 'p4' ? 'USD' : 'EGP', lines: 1 })));
    }

    // Settings, tolerances, reports
    if (path === '/api/purchasing/settings') return method === 'GET' ? ok(route, SETTINGS) : ok(route, { ...SETTINGS, ...(body ?? {}) });
    if (method === 'GET' && path === '/api/purchasing/tolerances') return ok(route, TOLERANCES);
    if (method === 'GET' && path === '/api/purchasing/reports/open-orders') {
      return ok(route, url.searchParams.get('lateOnly') === 'true' ? { ...OPEN_ORDERS, lateOnly: true, rows: OPEN_ORDERS.rows.filter((r) => r.daysLate > 0) } : OPEN_ORDERS);
    }
    if (method === 'GET' && path === '/api/purchasing/reports/holds') return ok(route, HOLDS);
    if (method === 'GET' && path.startsWith('/api/purchasing/reports/') && path.endsWith('/export')) return noContent(route);

    // The document framework for the module's types
    const doc = /^\/api\/documents\/(pu\.\w+)\/([\w-]+)\/(approvals|links)$/.exec(path);
    if (method === 'GET' && doc) return ok(route, doc[3] === 'links' ? (LINKS[doc[2]] ?? []) : []);
    const timeline = /^\/api\/timeline\/(pu\.\w+)\/([\w-]+)$/.exec(path);
    if (timeline && method === 'GET') return ok(route, TIMELINE[timeline[2]] ?? []);
    if (method === 'GET' && /^\/api\/attachments\/pu\.\w+\/[\w-]+$/.test(path)) return ok(route, []);
    return false;
  },
};
