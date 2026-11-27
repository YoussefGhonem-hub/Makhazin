import type { components } from '../../src/app/core/api/schema';
import type { MockRequest, ModuleMock } from './index';
import { LOOKUP_ITEMS } from './lookups';
import { allActions, fail, noContent, ok } from './respond';

/**
 * Point of sale (P13): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * pos screens. Answer only the module's own endpoints (`/api/pos/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['pos'] })`, which also grants `permissions`.
 *
 * The back office's data: company c1 (Egypt, EGP), terminals T01 (branch b1, warehouse w1, cash box t1, card on t2) and T02 (branch
 * b2), their devices (d1 online selling, d2 silent with 7 receipts unsynced, d3 blocked, d4 idle and waiting for its ETA activation),
 * shifts (sh1 closed with a cash shortage, sh2 and sh3 open — sh3 for 14 hours), receipts (r1 a card-and-cash sale, r2 an offline sale
 * that took sugar below zero, r3 a return), the e-receipts (one near its deadline, one late, one to correct), the negative-stock
 * report, the cash reasons and movements, and the settings. Writes change the module's state; `resetPos()` puts it back (each test).
 * The till's own calls (`/api/pos/device/…`, a device's registration) are answered by the till section at the end (`till`).
 */
type S = components['schemas'];

const ROW = 'AAAAAAAAD1A=';
/** The tests' clock (fixtures.ts NOW: 2026-11-22 09:30 Cairo). */
const NOW = new Date('2026-11-22T07:30:00Z').getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const CASHIER = 'u2';
const OWNER = '0193a000-0000-7000-8000-0000000000a1';

/** What the pos endpoints received (writes only), for the tests to check. */
export const posRequests: MockRequest[] = [];

// ---- Terminals and devices ----------------------------------------------------------------------

function device(over: Partial<S['DeviceDto']> & Pick<S['DeviceDto'], 'id' | 'terminalId' | 'code' | 'name' | 'sequence'>): S['DeviceDto'] {
  return {
    registeredAt: '2026-11-02T08:00:00Z',
    registeredBy: OWNER,
    revokedAt: null,
    revokeReason: null,
    acceptUntil: null,
    lastSeenAt: null,
    lastSyncAt: null,
    lastReceiptSeq: 0,
    lastShiftSeq: 0,
    lastCashSeq: 0,
    trustedDeviceId: null,
    authoritySerial: null,
    hasOpenShift: false,
    etaSerial: `MKZ${over.code.replace('-', '')}0001`,
    etaModel: 'Chrome 142 · Windows',
    etaOsVersion: 'Windows 11',
    etaState: 'Active',
    etaActivatedAt: '2026-11-03T09:00:00Z',
    heartbeatAt: null,
    pendingReceipts: 0,
    oldestPendingIssuedAt: null,
    ...over,
  };
}

const method = (key: string, kind: S['PosPaymentKind'], nameAr: string, nameEn: string, treasuryAccountId: string, sortOrder: number): S['PaymentMethodDto'] => ({
  key,
  kind,
  nameAr,
  nameEn,
  treasuryAccountId,
  sortOrder,
  isActive: true,
});

function terminals(): S['TerminalDto'][] {
  return [
    {
      id: 'tm1',
      code: 'T01',
      nameAr: 'كاشير المدخل',
      nameEn: 'Front till',
      companyId: 'c1',
      branchId: 'b1',
      warehouseId: 'w1',
      cashBoxId: 't1',
      requiresTrustedDevice: false,
      oneShiftAtATime: false,
      isActive: true,
      notes: null,
      paymentMethods: [method('cash', 'Cash', 'نقدي', 'Cash', 't1', 10), method('card', 'Card', 'بطاقة', 'Card', 't2', 20)],
      devices: [
        device({ id: 'd1', terminalId: 'tm1', code: 'T01-01', name: 'كمبيوتر الكاشير', sequence: 1, hasOpenShift: true, lastSeenAt: ago(2), lastSyncAt: ago(4), heartbeatAt: ago(2), lastReceiptSeq: 131, lastShiftSeq: 42, lastCashSeq: 9 }),
        device({
          id: 'd2',
          terminalId: 'tm1',
          code: 'T01-02',
          name: 'تابلت الممر',
          sequence: 2,
          hasOpenShift: true,
          lastSeenAt: ago(50),
          lastSyncAt: ago(21 * 60),
          heartbeatAt: ago(50),
          lastReceiptSeq: 122,
          lastShiftSeq: 17,
          lastCashSeq: 2,
          pendingReceipts: 7,
          oldestPendingIssuedAt: ago(21 * 60),
          ...(state.revoked ? { revokedAt: ago(1), revokeReason: state.revoked.reason, acceptUntil: state.revoked.acceptUntil ?? ago(1), etaState: 'Deactivated' as const } : {}),
        }),
      ],
      rowVersion: state.terminalRow,
      ...state.terminal,
    },
    {
      id: 'tm2',
      code: 'T02',
      nameAr: 'كاشير الإسكندرية',
      nameEn: 'Alexandria till',
      companyId: 'c1',
      branchId: 'b2',
      warehouseId: 'w2',
      cashBoxId: 't1',
      requiresTrustedDevice: true,
      oneShiftAtATime: true,
      isActive: true,
      notes: null,
      paymentMethods: [method('cash', 'Cash', 'نقدي', 'Cash', 't1', 10)],
      devices: [
        device({ id: 'd3', terminalId: 'tm2', code: 'T02-01', name: 'الجهاز القديم', sequence: 1, revokedAt: '2026-11-15T10:00:00Z', revokeReason: 'استُبدل بجهاز جديد', acceptUntil: '2026-11-15T12:00:00Z', lastSeenAt: '2026-11-15T09:58:00Z', etaState: 'Deactivated' }),
        device({ id: 'd4', terminalId: 'tm2', code: 'T02-02', name: 'كمبيوتر الفرع', sequence: 2, lastSeenAt: ago(10 * 60), heartbeatAt: ago(10 * 60), etaState: state.activated ? 'Active' : 'Pending', etaActivatedAt: state.activated ? ago(0) : null }),
      ],
      rowVersion: ROW,
    },
  ];
}

function deviceStatus(id: string): S['DeviceStatusDto'] | null {
  const found = terminals().flatMap((t) => t.devices).find((d) => d.id === id);
  if (!found) return null;
  const prefix = found.code;
  return {
    device: found,
    numbers: {
      prefix,
      nextReceipt: found.lastReceiptSeq + 1,
      nextShift: found.lastShiftSeq + 1,
      nextCashMovement: found.lastCashSeq + 1,
      receiptFormat: `${prefix}-{seq:000000}`,
      shiftFormat: `${prefix}-S{seq:0000}`,
      cashMovementFormat: `${prefix}-C{seq:0000}`,
    },
    receiptGaps: id === 'd2' ? [116, 119, 120] : [],
    recent:
      id === 'd2'
        ? [
            { clientId: '0193b000-0000-7000-8000-0000000000f1', kind: 'Sale', status: 'Accepted', code: null, attempts: 1, offline: true, firstReceivedAt: ago(21 * 60), lastReceivedAt: ago(21 * 60) },
            { clientId: '0193b000-0000-7000-8000-0000000000f2', kind: 'Sale', status: 'Failed', code: 'POS_SYNC_FAILED', attempts: 3, offline: true, firstReceivedAt: ago(22 * 60), lastReceivedAt: ago(21 * 60 + 5) },
            { clientId: '0193b000-0000-7000-8000-0000000000f3', kind: 'ShiftOpen', status: 'Accepted', code: null, attempts: 1, offline: false, firstReceivedAt: ago(14 * 60), lastReceivedAt: ago(14 * 60) },
          ]
        : [],
  };
}

// ---- Settings, cash reasons ---------------------------------------------------------------------

const DEFAULT_SETTINGS: S['PosSettingsDto'] = {
  companyId: 'c1',
  glMode: 'PerReceipt',
  allowOffline: true,
  shiftAlertHours: 12,
  varianceAlertAmount: 50,
  customerCacheLimit: 5000,
  receiptHeaderAr: 'شركة النور للتجارة — الفرع الرئيسي',
  receiptHeaderEn: 'Al Noor Trading — Main branch',
  receiptFooterAr: 'شكرًا لزيارتكم. الاستبدال خلال 14 يومًا بالإيصال.',
  receiptFooterEn: 'Thank you. Exchanges within 14 days with the receipt.',
};

const REASONS: S['CashReasonDto'][] = [
  { id: 'cr1', code: 'FLOAT', nameAr: 'تعزيز رصيد الدرج', nameEn: 'Float top-up', companyId: 'c1', direction: 'In', counterKind: 'TreasuryAccount', counterAccountId: 't1', isActive: true, rowVersion: ROW },
  { id: 'cr2', code: 'PETTY', nameAr: 'مصروفات نثرية', nameEn: 'Petty expenses', companyId: 'c1', direction: 'Out', counterKind: 'GlAccount', counterAccountId: 'a5101', isActive: true, rowVersion: ROW },
];

// ---- Shifts and their reports -------------------------------------------------------------------

interface ShiftFixture {
  id: string;
  number: string;
  terminalId: string;
  deviceId: string;
  branchId: string;
  status: S['PosShiftStatus'];
  openedAt: string;
  closedAt: string | null;
  openingFloat: number;
  cashVariance: number;
  openedOffline: boolean;
  forced: boolean;
}

function shifts(): ShiftFixture[] {
  return [
    { id: 'sh1', number: 'T01-01-S0041', terminalId: 'tm1', deviceId: 'd1', branchId: 'b1', status: 'Closed', openedAt: '2026-11-21T06:00:00Z', closedAt: '2026-11-21T16:10:00Z', openingFloat: 500, cashVariance: -12.5, openedOffline: false, forced: false },
    { id: 'sh2', number: 'T01-01-S0042', terminalId: 'tm1', deviceId: 'd1', branchId: 'b1', status: 'Open', openedAt: ago(3 * 60), closedAt: null, openingFloat: 500, cashVariance: 0, openedOffline: false, forced: false },
    state.forced
      ? { id: 'sh3', number: 'T01-02-S0017', terminalId: 'tm1', deviceId: 'd2', branchId: 'b1', status: 'Closed', openedAt: ago(14 * 60), closedAt: ago(0), openingFloat: 300, cashVariance: 0, openedOffline: true, forced: true }
      : { id: 'sh3', number: 'T01-02-S0017', terminalId: 'tm1', deviceId: 'd2', branchId: 'b1', status: 'Open', openedAt: ago(14 * 60), closedAt: null, openingFloat: 300, cashVariance: 0, openedOffline: true, forced: false },
  ];
}

const shiftRow = (s: ShiftFixture) => ({ ...s, companyId: 'c1', cashierId: CASHIER, glMode: 'PerReceipt' });

function shiftDto(s: ShiftFixture): S['ShiftDto'] {
  return {
    id: s.id,
    number: s.number,
    terminalId: s.terminalId,
    deviceId: s.deviceId,
    companyId: 'c1',
    branchId: s.branchId,
    cashierId: CASHIER,
    status: s.status,
    glMode: 'PerReceipt',
    currencyCode: 'EGP',
    openingFloat: s.openingFloat,
    openedAt: s.openedAt,
    openSyncedAt: s.openedAt,
    openedOffline: s.openedOffline,
    closedAt: s.closedAt,
    finalizedAt: s.closedAt,
    closedBy: s.forced ? OWNER : null,
    forced: s.forced,
    cashVariance: s.cashVariance,
    missingItems: s.id === 'sh3' && !s.forced ? ['0193b000-0000-7000-8000-0000000000f9'] : [],
    counts: s.status === 'Closed' ? [{ methodKey: 'cash', kind: 'Cash', treasuryAccountId: 't1', expected: 4321.75, counted: 4309.25, variance: -12.5 }] : [],
    notes: null,
    closeNotes: s.id === 'sh1' ? 'نقص 12.50 في الفكة' : null,
    flags: s.openedOffline ? ['offline'] : [],
  };
}

function shiftReport(s: ShiftFixture): S['ShiftReportDto'] {
  const closed = s.status === 'Closed';
  const methods: S['ShiftMethodTotals'][] = [
    { methodKey: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash', float: s.openingFloat, sales: 3986.4, refunds: 64.65, cashIn: 200, cashOut: 300, expected: 4321.75, counted: closed ? 4309.25 : null, variance: closed ? -12.5 : null },
    { methodKey: 'card', kind: 'Card', nameAr: 'بطاقة', nameEn: 'Card', float: 0, sales: 2150, refunds: 0, cashIn: 0, cashOut: 0, expected: 2150, counted: closed ? 2150 : null, variance: closed ? 0 : null },
  ];
  return {
    shiftId: s.id,
    number: s.number,
    kind: closed ? 'Z' : 'X',
    status: s.status,
    terminalId: s.terminalId,
    terminalCode: 'T01',
    terminalNameAr: 'كاشير المدخل',
    terminalNameEn: 'Front till',
    deviceId: s.deviceId,
    deviceCode: s.deviceId === 'd1' ? 'T01-01' : 'T01-02',
    cashierId: CASHIER,
    cashierName: 'سارة أحمد',
    companyId: 'c1',
    branchId: s.branchId,
    openedAt: s.openedAt,
    closedAt: s.closedAt,
    finalizedAt: s.closedAt,
    glMode: 'PerReceipt',
    currencyCode: 'EGP',
    openingFloat: s.openingFloat,
    totals: {
      sales: 86,
      returns: 2,
      grossSales: 5612.5,
      discounts: 112.5,
      manualDiscounts: 40,
      netSales: 5500,
      salesTax: 636.4,
      salesTotal: 6136.4,
      returnsNet: 56.71,
      returnsTax: 7.94,
      returnsTotal: 64.65,
      netTotal: 6071.75,
      cashIn: 200,
      cashOut: 300,
      overrides: 3,
      voidedLines: 4,
      voidedLinesAmount: 182.5,
      voidedReceipts: 1,
      voidedReceiptsAmount: 95,
      methods,
      taxes: [{ code: 'VAT14', rate: 14, salesBase: 4545.71, salesTax: 636.4, returnsBase: 56.71, returnsTax: 7.94, netTax: 628.46 }],
      topItems: [],
      flags: { offline: 12, overridden: 3, negativeStock: 1 },
      cashVariance: closed ? -12.5 : null,
    },
    topItems: [
      { itemId: 'i1', code: 'RICE-5', nameAr: 'أرز مصري 5 كجم', nameEn: 'Egyptian rice 5 kg', quantity: 42, netAmount: 2730 },
      { itemId: 'i2', code: 'OIL-15', nameAr: 'زيت عباد الشمس 1.5 لتر', nameEn: 'Sunflower oil 1.5 L', quantity: 31, netAmount: 1798 },
      { itemId: 'i3', code: 'SUG-1', nameAr: 'سكر أبيض 1 كجم', nameEn: 'White sugar 1 kg', quantity: 36, netAmount: 972 },
    ],
    missingItems: s.id === 'sh3' && !s.forced ? ['0193b000-0000-7000-8000-0000000000f9'] : [],
    forced: s.forced,
    flags: s.openedOffline ? ['offline'] : [],
  };
}

// ---- Receipts -----------------------------------------------------------------------------------

const item = (id: string) => LOOKUP_ITEMS.find((i) => i.id === id)!;

function line(id: string, lineNo: number, itemId: string, quantity: number, unitPrice: number, extra: Partial<S['PosReceiptLineDto']> = {}): S['PosReceiptLineDto'] {
  const it = item(itemId);
  const net = Math.round(quantity * unitPrice * 100) / 100 - (extra.discountAmount ?? 0);
  const tax = Math.round(net * 14) / 100;
  return {
    id,
    lineNo,
    itemId,
    itemCode: it.code,
    itemNameAr: it.nameAr,
    itemNameEn: it.nameEn,
    unitId: 'u-pcs',
    quantity,
    baseQuantity: quantity,
    unitPrice,
    listPrice: unitPrice,
    ruleDiscountPercent: 0,
    ruleDiscountAmount: 0,
    manualDiscountPercent: null,
    discountAmount: 0,
    net,
    tax,
    total: Math.round((net + tax) * 100) / 100,
    isFree: false,
    barcode: null,
    scaleWeight: null,
    originalLineId: null,
    priceChanged: false,
    returned: 0,
    ...extra,
  };
}

function eReceipt(over: Partial<S['EReceiptDto']> & Pick<S['EReceiptDto'], 'id' | 'receiptId' | 'receiptNumber' | 'dateTimeIssued' | 'state'>): S['EReceiptDto'] {
  const issued = new Date(over.dateTimeIssued).getTime();
  return {
    kind: 'Sale',
    salesDocumentType: 'sa.posSale',
    salesDocumentId: `sd-${over.receiptId}`,
    companyId: 'c1',
    branchId: 'b1',
    terminalId: 'tm1',
    deviceId: 'd1',
    posSerial: 'MKZT01010001',
    chainSequence: 120,
    uuid: '7f3c9a51e0b24d6f8c1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70',
    previousUuid: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809',
    referenceUuid: null,
    referenceOldUuid: null,
    receivedAt: over.dateTimeIssued,
    submitBy: new Date(issued + 24 * 3_600_000).toISOString(),
    correctBy: new Date(issued + 96 * 3_600_000).toISOString(),
    arrivedLate: false,
    chainStatus: 'Verified',
    issues: [],
    qrPayload: 'https://invoicing.eta.gov.eg/receipts/search/7f3c9a51/share/2026-11-22T07:00:00Z#Total:238.55,IssuerRIN:312456789',
    totalAmount: 238.55,
    attempts: 0,
    submissionUuid: null,
    statusMessage: null,
    correctionOfId: null,
    correctedById: null,
    rawJson: '{"header":{"dateTimeIssued":"2026-11-22T07:00:00Z","receiptNumber":"T01-01-000131","uuid":"7f3c9a51","previousUUID":"1a2b3c4d","currency":"EGP"},"totalAmount":238.55}',
    ...over,
  };
}

function eReceipts(): S['EReceiptDto'][] {
  return [
    eReceipt({ id: 'er1', receiptId: 'r2', receiptNumber: 'T01-02-000118', deviceId: 'd2', posSerial: 'MKZT01020001', dateTimeIssued: ago(19 * 60), state: 'Pending', totalAmount: 96 }),
    eReceipt({ id: 'er2', receiptId: 'r1', receiptNumber: 'T01-01-000131', dateTimeIssued: ago(30), state: 'Pending', totalAmount: 238.55 }),
    eReceipt({ id: 'er3', receiptId: 'r4', receiptNumber: 'T02-01-000087', terminalId: 'tm2', branchId: 'b2', deviceId: 'd3', posSerial: 'MKZT02010001', dateTimeIssued: ago(30 * 60), receivedAt: ago(5 * 60), state: 'Late', arrivedLate: true, totalAmount: 142.5 }),
    eReceipt({
      id: 'er4',
      receiptId: 'r5',
      receiptNumber: 'T01-02-000115',
      deviceId: 'd2',
      posSerial: 'MKZT01020001',
      dateTimeIssued: ago(26 * 60),
      state: 'NeedsCorrection',
      chainStatus: 'Broken',
      issues: ['chainBroken', 'totals:itemData[1].total'],
      totalAmount: 61.5,
    }),
  ];
}

const RECEIPT_E: S['EReceiptDto'] = eReceipt({ id: 'er2', receiptId: 'r1', receiptNumber: 'T01-01-000131', dateTimeIssued: ago(30), state: 'Pending', totalAmount: 238.55 });

function receipts(): S['PosReceiptDto'][] {
  const base = {
    shiftId: 'sh2',
    shiftNumber: 'T01-01-S0042',
    deviceId: 'd1',
    terminalId: 'tm1',
    companyId: 'c1',
    branchId: 'b1',
    warehouseId: 'w1',
    cashierId: CASHIER,
    customerId: null,
    customerMobile: null,
    buyerName: null,
    buyerTaxNumber: null,
    originalReceiptId: null,
    creditNoteId: null,
    creditNoteNumber: null,
    date: '2026-11-22',
    currencyCode: 'EGP',
    manualDiscount: 0,
    deviceTotal: null,
    journalDeferred: false,
    eInvoiceStatus: 'Pending' as const,
    overrideBy: null,
    overrideKind: null,
    overrideVerified: false,
    voidedLines: 0,
    voidedAmount: 0,
    reason: null,
  };
  const l1 = line('rl1', 1, 'i1', 2, 65);
  const l2 = line('rl2', 2, 'i2', 1, 58, { discountAmount: 5.75, net: 52.25, tax: 7.32, total: 59.57 });
  const l3 = line('rl3', 3, 'i3', 1, 27, { returned: 1 });
  return [
    {
      ...base,
      id: 'r1',
      kind: 'Sale',
      number: 'T01-01-000131',
      deviceNumber: 'T01-01-000131',
      madeAt: ago(30),
      syncedAt: ago(29),
      offline: false,
      customerMobile: '01001234567',
      gross: 215,
      discount: 5.75,
      net: 209.25,
      tax: 29.3,
      total: 238.55,
      tendered: 250,
      change: 11.45,
      paid: 238.55,
      flags: [],
      lines: [l1, l2, l3],
      payments: [
        { methodKey: 'card', kind: 'Card', treasuryAccountId: 't2', tendered: 150, amount: 150, reference: '4471' },
        { methodKey: 'cash', kind: 'Cash', treasuryAccountId: 't1', tendered: 100, amount: 88.55, reference: null },
      ],
      taxes: [{ taxCodeId: 'tx1', code: 'VAT14', rate: 14, baseAmount: 209.25, taxAmount: 29.3 }],
      eReceipt: RECEIPT_E,
    },
    {
      ...base,
      id: 'r2',
      kind: 'Sale',
      number: 'T01-02-000118',
      deviceNumber: 'T01-02-000118',
      shiftId: 'sh3',
      shiftNumber: 'T01-02-S0017',
      deviceId: 'd2',
      madeAt: ago(19 * 60),
      syncedAt: ago(18 * 60),
      offline: true,
      gross: 84.21,
      discount: 0,
      net: 84.21,
      tax: 11.79,
      total: 96,
      tendered: 100,
      change: 4,
      paid: 96,
      flags: ['offline', 'negativeStock'],
      lines: [line('rl4', 1, 'i3', 3, 28.07)],
      payments: [{ methodKey: 'cash', kind: 'Cash', treasuryAccountId: 't1', tendered: 100, amount: 96, reference: null }],
      taxes: [{ taxCodeId: 'tx1', code: 'VAT14', rate: 14, baseAmount: 84.21, taxAmount: 11.79 }],
      eReceipt: null,
    },
    {
      ...base,
      id: 'r3',
      kind: 'Return',
      number: 'T01-01-000129',
      deviceNumber: 'T01-01-000129',
      originalReceiptId: 'r1',
      creditNoteId: 'cn1',
      creditNoteNumber: 'CN-2026-00031',
      madeAt: ago(20),
      syncedAt: ago(19),
      offline: false,
      gross: 27,
      discount: 0,
      net: 27,
      tax: 3.78,
      total: 30.78,
      tendered: 30.78,
      change: 0,
      paid: 30.78,
      flags: ['overridden'],
      overrideBy: OWNER,
      overrideKind: 'return',
      overrideVerified: true,
      reason: 'العبوة تالفة',
      lines: [line('rl5', 1, 'i3', 1, 27, { originalLineId: 'rl3' })],
      payments: [{ methodKey: 'cash', kind: 'Cash', treasuryAccountId: 't1', tendered: 30.78, amount: 30.78, reference: null }],
      taxes: [{ taxCodeId: 'tx1', code: 'VAT14', rate: 14, baseAmount: 27, taxAmount: 3.78 }],
      eReceipt: null,
    },
  ];
}

const receiptRow = (r: S['PosReceiptDto']) => ({
  id: r.id,
  kind: r.kind,
  number: r.number,
  date: r.date,
  madeAt: r.madeAt,
  shiftId: r.shiftId,
  terminalId: r.terminalId,
  branchId: r.branchId,
  cashierId: r.cashierId,
  customerId: r.customerId,
  customerMobile: r.customerMobile,
  total: r.total,
  tax: r.tax,
  paid: r.paid,
  offline: r.offline,
  flags: r.flags.join(',') || null,
  eInvoiceStatus: r.eInvoiceStatus,
});

// ---- The negative-stock report -------------------------------------------------------------------

const NEGATIVE_STOCK: S['NegativeStockReportDto'] = {
  companyId: 'c1',
  from: '2026-11-01',
  to: '2026-11-30',
  offlineOnly: true,
  rows: [
    { itemId: 'i3', itemCode: 'SUG-1', itemNameAr: 'سكر أبيض 1 كجم', itemNameEn: 'White sugar 1 kg', warehouseId: 'w1', terminalId: 'tm1', terminalCode: 'T01', deviceId: 'd2', deviceCode: 'T01-02', shiftId: 'sh3', shiftNumber: 'T01-02-S0017', receiptId: 'r2', receiptNumber: 'T01-02-000118', date: '2026-11-21', madeAt: ago(19 * 60), syncedAt: ago(18 * 60), quantity: 3, onHandAfter: -2, shortQuantity: 2, offline: true },
    { itemId: 'i3', itemCode: 'SUG-1', itemNameAr: 'سكر أبيض 1 كجم', itemNameEn: 'White sugar 1 kg', warehouseId: 'w1', terminalId: 'tm1', terminalCode: 'T01', deviceId: 'd2', deviceCode: 'T01-02', shiftId: 'sh3', shiftNumber: 'T01-02-S0017', receiptId: 'r6', receiptNumber: 'T01-02-000121', date: '2026-11-21', madeAt: ago(17 * 60), syncedAt: ago(18 * 60 - 5), quantity: 4, onHandAfter: -6, shortQuantity: 4, offline: true },
    { itemId: 'i2', itemCode: 'OIL-15', itemNameAr: 'زيت عباد الشمس 1.5 لتر', itemNameEn: 'Sunflower oil 1.5 L', warehouseId: 'w1', terminalId: 'tm1', terminalCode: 'T01', deviceId: 'd2', deviceCode: 'T01-02', shiftId: 'sh3', shiftNumber: 'T01-02-S0017', receiptId: 'r6', receiptNumber: 'T01-02-000121', date: '2026-11-21', madeAt: ago(17 * 60), syncedAt: ago(18 * 60 - 5), quantity: 2, onHandAfter: -1, shortQuantity: 1, offline: true },
    { itemId: 'i1', itemCode: 'RICE-5', itemNameAr: 'أرز مصري 5 كجم', itemNameEn: 'Egyptian rice 5 kg', warehouseId: 'w2', terminalId: 'tm2', terminalCode: 'T02', deviceId: 'd3', deviceCode: 'T02-01', shiftId: 'sh9', shiftNumber: 'T02-01-S0033', receiptId: 'r4', receiptNumber: 'T02-01-000087', date: '2026-11-15', madeAt: '2026-11-15T09:40:00Z', syncedAt: '2026-11-15T11:05:00Z', quantity: 5, onHandAfter: -3, shortQuantity: 3, offline: true },
  ],
  items: [
    { itemId: 'i3', itemCode: 'SUG-1', itemNameAr: 'سكر أبيض 1 كجم', itemNameEn: 'White sugar 1 kg', warehouseId: 'w1', receipts: 2, shortQuantity: 6, onHandNow: -6 },
    { itemId: 'i1', itemCode: 'RICE-5', itemNameAr: 'أرز مصري 5 كجم', itemNameEn: 'Egyptian rice 5 kg', warehouseId: 'w2', receipts: 1, shortQuantity: 3, onHandNow: 40 },
    { itemId: 'i2', itemCode: 'OIL-15', itemNameAr: 'زيت عباد الشمس 1.5 لتر', itemNameEn: 'Sunflower oil 1.5 L', warehouseId: 'w1', receipts: 1, shortQuantity: 1, onHandNow: 11 },
  ],
};

// ---- Lists (P4) -----------------------------------------------------------------------------------

type Field = S['ListFieldDto'];
const field = (key: string, labelAr: string, labelEn: string, type: S['ListFieldType'], extra: Partial<Field> = {}): Field => ({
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
const options = (...values: string[]): S['ListOption'][] => values.map((v) => ({ value: v, labelAr: v, labelEn: v }));
const definition = (key: string, defaultSort: string, fields: Field[]): S['ListDefinitionDto'] => ({ key, customFieldEntityType: null, defaultSort, canExport: true, fields });

const LISTS: Record<string, { definition: S['ListDefinitionDto']; rows: () => Record<string, unknown>[] }> = {
  'pos.shifts': {
    definition: definition('pos.shifts', 'openedAt', [
      field('number', 'الوردية', 'Shift', 'Text'),
      field('terminalId', 'نقطة البيع', 'Terminal', 'Id', { groupable: true }),
      field('deviceId', 'الجهاز', 'Device', 'Id', { groupable: true, hidden: true }),
      field('branchId', 'الفرع', 'Branch', 'Id', { groupable: true }),
      field('cashierId', 'الكاشير', 'Cashier', 'Id', { groupable: true }),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: options('Open', 'Closing', 'Closed') }),
      field('openedAt', 'الفتح', 'Opened', 'DateTime'),
      field('closedAt', 'الإقفال', 'Closed', 'DateTime'),
      field('openingFloat', 'رصيد الافتتاح', 'Opening float', 'Money'),
      field('cashVariance', 'فرق النقدية', 'Cash variance', 'Money'),
      field('openedOffline', 'فُتحت أوفلاين', 'Opened offline', 'Boolean', { hidden: true }),
      field('forced', 'أقفلها مشرف', 'Forced close', 'Boolean', { hidden: true }),
    ]),
    rows: () => shifts().map(shiftRow),
  },
  'pos.receipts': {
    definition: definition('pos.receipts', 'madeAt', [
      field('number', 'الإيصال', 'Receipt', 'Text'),
      field('kind', 'النوع', 'Kind', 'Enum', { groupable: true, options: options('Sale', 'Return') }),
      field('date', 'التاريخ', 'Date', 'Date'),
      field('madeAt', 'الوقت', 'Time', 'DateTime'),
      field('shiftId', 'الوردية', 'Shift', 'Id', { groupable: true }),
      field('terminalId', 'نقطة البيع', 'Terminal', 'Id', { groupable: true }),
      field('branchId', 'الفرع', 'Branch', 'Id', { groupable: true }),
      field('cashierId', 'الكاشير', 'Cashier', 'Id', { groupable: true }),
      field('customerMobile', 'موبايل العميل', 'Customer mobile', 'Text'),
      field('total', 'الإجمالي', 'Total', 'Money'),
      field('tax', 'الضريبة', 'Tax', 'Money', { hidden: true }),
      field('paid', 'المدفوع / المردود', 'Paid / refunded', 'Money'),
      field('offline', 'أوفلاين', 'Offline', 'Boolean', { groupable: true }),
      field('flags', 'ملاحظات المزامنة', 'Sync flags', 'Text'),
      field('eInvoiceStatus', 'الإيصال الإلكتروني', 'E-receipt', 'Enum', { groupable: true, options: options('NotRequired', 'Pending', 'Submitted', 'Accepted', 'Rejected', 'Cancelled') }),
    ]),
    rows: () => receipts().map(receiptRow),
  },
  'pos.cashMovements': {
    definition: definition('pos.cashMovements', 'madeAt', [
      field('number', 'الرقم', 'Number', 'Text'),
      field('shiftId', 'الوردية', 'Shift', 'Id', { groupable: true }),
      field('branchId', 'الفرع', 'Branch', 'Id', { groupable: true }),
      field('cashierId', 'الكاشير', 'Cashier', 'Id', { groupable: true }),
      field('direction', 'الاتجاه', 'Direction', 'Enum', { groupable: true, options: options('In', 'Out') }),
      field('reasonId', 'السبب', 'Reason', 'Id', { groupable: true }),
      field('amount', 'المبلغ', 'Amount', 'Money'),
      field('date', 'التاريخ', 'Date', 'Date'),
      field('madeAt', 'الوقت', 'Time', 'DateTime'),
      field('posted', 'مرحّل', 'Posted', 'Boolean'),
      field('flags', 'ملاحظات المزامنة', 'Sync flags', 'Text'),
      field('notes', 'ملاحظات', 'Notes', 'Text'),
    ]),
    rows: () => [
      { id: 'cm1', number: 'T01-01-C0009', shiftId: 'sh2', branchId: 'b1', cashierId: CASHIER, direction: 'In', reasonId: 'cr1', amount: 200, date: '2026-11-22', madeAt: ago(150), posted: true, flags: null, notes: null },
      { id: 'cm2', number: 'T01-01-C0008', shiftId: 'sh1', branchId: 'b1', cashierId: CASHIER, direction: 'Out', reasonId: 'cr2', amount: 300, date: '2026-11-21', madeAt: '2026-11-21T12:00:00Z', posted: true, flags: 'overridden', notes: 'شراء أكياس' },
    ],
  },
  'pos.terminals': {
    definition: definition('pos.terminals', 'code', [
      field('code', 'الكود', 'Code', 'Text'),
      field('nameAr', 'الاسم', 'Name (Arabic)', 'Text'),
      field('nameEn', 'الاسم بالإنجليزية', 'Name', 'Text'),
      field('branchId', 'الفرع', 'Branch', 'Id', { groupable: true }),
      field('warehouseId', 'المخزن', 'Warehouse', 'Id', { groupable: true }),
      field('cashBoxId', 'الخزينة', 'Cash box', 'Id'),
      field('requiresTrustedDevice', 'جهاز موثوق', 'Trusted device', 'Boolean'),
      field('isActive', 'نشطة', 'Active', 'Boolean', { groupable: true }),
      field('devices', 'الأجهزة', 'Devices', 'Number'),
    ]),
    rows: () =>
      terminals().map((t) => ({
        id: t.id,
        code: t.code,
        nameAr: t.nameAr,
        nameEn: t.nameEn,
        branchId: t.branchId,
        warehouseId: t.warehouseId,
        cashBoxId: t.cashBoxId,
        requiresTrustedDevice: t.requiresTrustedDevice,
        isActive: t.isActive,
        devices: t.devices.filter((d) => !d.revokedAt).length,
      })),
  },
};

/** Rows matching a list request: `eq` and `in` filters, the search, the first sort, one page. */
function query(key: string, body: Record<string, unknown> | null): S['ListResult'] {
  const filters = (body?.['filters'] as S['ListFilter'][] | null | undefined) ?? [];
  const search = String(body?.['search'] ?? '').trim().toLowerCase();
  const sort = (body?.['sort'] as S['ListSort'][] | null | undefined)?.[0];
  const rows = LISTS[key]
    .rows()
    .filter(
      (row) =>
        filters.every((f) => (f.op === 'eq' ? row[f.field] === f.value : f.op === 'in' && Array.isArray(f.value) ? (f.value as unknown[]).includes(row[f.field]) : true)) &&
        (!search || Object.values(row).some((v) => typeof v === 'string' && v.toLowerCase().includes(search))),
    );
  if (sort) rows.sort((a, b) => String(a[sort.field] ?? '').localeCompare(String(b[sort.field] ?? '')) * (sort.desc ? -1 : 1));
  const page = Number(body?.['page'] ?? 1);
  const pageSize = Number(body?.['pageSize'] ?? 25);
  return { items: rows.slice((page - 1) * pageSize, page * pageSize) as Record<string, never>[], total: rows.length, page, pageSize, groups: null };
}

// ---- State --------------------------------------------------------------------------------------

const state: {
  settings: S['PosSettingsDto'];
  terminal: Partial<S['TerminalDto']>;
  terminalRow: string;
  revoked: { reason: string; acceptUntil: string | null } | null;
  activated: boolean;
  forced: boolean;
  pin: string | null;
} = { settings: DEFAULT_SETTINGS, terminal: {}, terminalRow: ROW, revoked: null, activated: false, forced: false, pin: null };

/** Puts the module's data back as it was (the spec calls it before each test). */
export function resetPos(): void {
  posRequests.length = 0;
  state.settings = { ...DEFAULT_SETTINGS };
  state.terminal = {};
  state.terminalRow = ROW;
  state.revoked = null;
  state.activated = false;
  state.forced = false;
  state.pin = null;
  resetTill();
}

// ---- The handler ----------------------------------------------------------------------------------

export const posMock: ModuleMock = {
  module: 'pos',
  permissions: [...allActions('pos.terminals', 'pos.shifts', 'pos.sales', 'pos.returns', 'pos.cashMovements', 'pos.setup', 'pos.reports'), 'sensitive.posOverride', 'sensitive.posAllShifts'],
  async handler(route, request) {
    const { method, path, url, body } = request;
    const list = /^\/api\/lists\/(pos\.\w+)(\/query|\/saved-filters)?$/.exec(path);
    if (list && LISTS[list[1]]) {
      if (method === 'GET' && !list[2]) return ok(route, LISTS[list[1]].definition);
      if (method === 'GET' && list[2] === '/saved-filters') return ok(route, []);
      if (method === 'POST' && list[2] === '/query') return ok(route, query(list[1], body));
    }
    // The till's own calls (registration, bootstrap, sync, heartbeat…): the till section at the end.
    if (isTillCall(path)) return tillHandler(route, request);
    if (!path.startsWith('/api/pos/')) return false;
    if (method !== 'GET') posRequests.push(request);

    switch (`${method} ${path}`) {
      case 'GET /api/pos/settings':
        return ok(route, { ...state.settings, companyId: url.searchParams.get('companyId') ?? 'c1' });
      case 'PUT /api/pos/settings':
        state.settings = { ...state.settings, ...(body as Partial<S['PosSettingsDto']>) };
        return ok(route, state.settings);
      case 'PUT /api/pos/pin': {
        const pin = String(body?.['pin'] ?? '');
        if (!/^\d{4,8}$/.test(pin)) return fail(route, 400, 'POS_PIN_INVALID');
        state.pin = pin;
        return noContent(route);
      }
      case 'GET /api/pos/cash-reasons':
        return ok(route, REASONS);
      case 'GET /api/pos/terminals':
        return ok(route, terminals().filter((t) => !url.searchParams.get('branchId') || t.branchId === url.searchParams.get('branchId')));
      case 'GET /api/pos/e-receipts': {
        const wanted = url.searchParams.get('state');
        return ok(route, eReceipts().filter((e) => !wanted || e.state === wanted));
      }
      case 'GET /api/pos/e-receipts/needs-correction':
        return ok(route, eReceipts().filter((e) => e.state === 'NeedsCorrection' || e.state === 'Invalid'));
      case 'GET /api/pos/reports/negative-stock':
        return ok(route, { ...NEGATIVE_STOCK, from: url.searchParams.get('from') ?? NEGATIVE_STOCK.from, to: url.searchParams.get('to') ?? NEGATIVE_STOCK.to });
    }

    const terminal = /^\/api\/pos\/terminals\/(\w+)$/.exec(path);
    if (terminal) {
      const found = terminals().find((t) => t.id === terminal[1]);
      if (!found) return fail(route, 404, 'POS_TERMINAL_NOT_FOUND');
      if (method === 'GET') return ok(route, found);
      if (method === 'PUT' && found.id === 'tm1') {
        const saved = body as unknown as S['SaveTerminalRequest'];
        state.terminalRow = 'AAAAAAAAD1B=';
        state.terminal = {
          code: saved.code,
          nameAr: saved.nameAr,
          nameEn: saved.nameEn ?? '',
          branchId: saved.branchId,
          warehouseId: saved.warehouseId,
          cashBoxId: saved.cashBoxId,
          requiresTrustedDevice: saved.requiresTrustedDevice ?? false,
          oneShiftAtATime: saved.oneShiftAtATime ?? false,
          isActive: saved.isActive ?? true,
          notes: saved.notes ?? null,
          paymentMethods: (saved.paymentMethods ?? []).map((m) => ({ key: m.key, kind: m.kind, nameAr: m.nameAr, nameEn: m.nameEn ?? '', treasuryAccountId: m.treasuryAccountId, sortOrder: m.sortOrder ?? 0, isActive: m.isActive ?? true })),
        };
        return ok(route, terminals()[0]);
      }
    }

    const deviceCall = /^\/api\/pos\/devices\/(\w+)(\/revoke|\/eta\/activate)?$/.exec(path);
    if (deviceCall) {
      const status = deviceStatus(deviceCall[1]);
      if (!status) return fail(route, 404, 'POS_DEVICE_NOT_FOUND');
      if (method === 'GET' && !deviceCall[2]) return ok(route, status);
      if (method === 'POST' && deviceCall[2] === '/revoke' && deviceCall[1] === 'd2') {
        state.revoked = { reason: String(body?.['reason'] ?? ''), acceptUntil: (body?.['acceptUntil'] as string | null | undefined) ?? null };
        return ok(route, deviceStatus('d2')!.device);
      }
      if (method === 'POST' && deviceCall[2] === '/eta/activate' && deviceCall[1] === 'd4') {
        state.activated = true;
        return ok(route, deviceStatus('d4')!.device);
      }
    }

    const shift = /^\/api\/pos\/shifts\/(\w+)(\/report|\/force-close)?$/.exec(path);
    if (shift) {
      const found = shifts().find((s) => s.id === shift[1]);
      if (!found) return fail(route, 404, 'POS_SHIFT_NOT_FOUND');
      if (method === 'GET' && !shift[2]) return ok(route, shiftDto(found));
      if (method === 'GET' && shift[2] === '/report') return ok(route, shiftReport(found));
      if (method === 'POST' && shift[2] === '/force-close') {
        if (found.status === 'Closed') return fail(route, 409, 'POS_SHIFT_NOT_OPEN');
        state.forced = true;
        return ok(route, shiftDto(shifts().find((s) => s.id === found.id)!));
      }
    }

    const receipt = /^\/api\/pos\/receipts\/(\w+)$/.exec(path);
    if (receipt && method === 'GET') {
      const found = receipts().find((r) => r.id === receipt[1]);
      return found ? ok(route, found) : fail(route, 404, 'POS_RECEIPT_NOT_FOUND');
    }

    const one = /^\/api\/pos\/e-receipts\/(\w+)$/.exec(path);
    if (one && method === 'GET') {
      const found = eReceipts().find((e) => e.id === one[1]);
      return found ? ok(route, found) : fail(route, 404, 'POS_ERECEIPT_NOT_FOUND');
    }
    return false;
  },
};

// ---- The till (/pos/till): registration, bootstrap, sync, heartbeat ------------------------------

/**
 * The cashier's till: this browser registers as device T01-01 of terminal T01 (cash and card), its snapshot sells rice (barcode
 * 6221234500011), oil, sugar and a weighed cheese (scale labels 20 · 00123 · grams · check digit) at VAT 14% on shelf prices, with the
 * cash reasons, a supervisor (PIN 2468) and one customer; Egyptian e-receipts are on. The sync answers each item Accepted with its
 * result data unless a test sets `till.answer`. What the till sent is in `tillRequests`.
 */
export const tillRequests: MockRequest[] = [];
export const till: {
  /** Another answer for a sync item (Refused, Rejected…); null keeps Accepted. */
  answer: ((item: S['SyncItem']) => Partial<S['SyncItemResult']> | null) | null;
  eReceipts: boolean;
} = { answer: null, eReceipts: true };

export function resetTill(): void {
  tillRequests.length = 0;
  till.answer = null;
  till.eReceipts = true;
}

const TILL_DEVICE = (): S['DeviceDto'] =>
  device({ id: 'd1', terminalId: 'tm1', code: 'T01-01', name: 'كمبيوتر الكاشير', sequence: 1, lastReceiptSeq: 131, lastShiftSeq: 42, lastCashSeq: 9, registeredAt: ago(1) });
const TILL_NUMBERS: S['DeviceNumbersDto'] = {
  prefix: 'T01-01',
  nextReceipt: 132,
  nextShift: 43,
  nextCashMovement: 10,
  receiptFormat: 'T01-01-{seq:000000}',
  shiftFormat: 'T01-01-S{seq:0000}',
  cashMovementFormat: 'T01-01-C{seq:0000}',
};
const VAT14: S['TaxCodeSnapshot'] = {
  id: 'tx1', code: 'VAT14', nameAr: 'ضريبة القيمة المضافة 14%', nameEn: 'VAT 14%', kind: 'Vat', rateKind: 'Percent', calculationOrder: 100, compoundBase: true,
  includedInLaterBases: false, outputPurpose: 'outputVat', inputPurpose: 'inputVat', authorityTaxType: 'T1', authoritySubtype: 'V009',
};
const TILL_UNIT_PCS = { unitId: 'u-pcs', code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, decimals: 0, isBase: true, isWeight: false };
const TILL_UNIT_KG = { unitId: 'u-kg', code: 'KG', nameAr: 'كيلوجرام', nameEn: 'Kilogram', factor: 1, decimals: 3, isBase: true, isWeight: true };

function tillItem(id: string): S['CatalogItem'] {
  const source = LOOKUP_ITEMS.find((i) => i.id === id)!;
  return {
    id,
    code: source.code,
    nameAr: source.nameAr,
    nameEn: source.nameEn,
    type: 'Stockable',
    tracking: 'None',
    baseUnitId: source.isWeighed ? 'u-kg' : 'u-pcs',
    salesUnitId: null,
    taxCategoryId: 'cat-std',
    isWeighed: source.isWeighed,
    scaleCode: source.scaleCode,
    isActive: true,
    salesBlocked: source.salesBlocked,
    templateId: null,
    units: [source.isWeighed ? TILL_UNIT_KG : TILL_UNIT_PCS],
    barcodes: source.barcodes.filter((b) => !b.unitId).map((b) => ({ ...b })),
    updatedAt: null,
    groupId: null,
    taxCode: { type: 'EGS', code: `EG-312456789-${source.code}` },
  } as S['CatalogItem'];
}

function tillSnapshot(): S['PosSnapshotDto'] {
  const items = [tillItem('i1'), tillItem('i2'), tillItem('i3'), tillItem('i4')];
  const prices: [string, number][] = [['i1', 85.5], ['i2', 114], ['i3', 34.2], ['i4', 240]];
  return {
    generatedAt: ago(0),
    cursor: 'till-cursor-1',
    isDelta: false,
    device: TILL_DEVICE(),
    numbers: TILL_NUMBERS,
    terminal: {
      id: 'tm1', code: 'T01', nameAr: 'كاشير المدخل', nameEn: 'Front till', companyId: 'c1', branchId: 'b1', warehouseId: 'w1', cashBoxId: 't1',
      requiresTrustedDevice: false, oneShiftAtATime: false,
      paymentMethods: [method('cash', 'Cash', 'نقدي', 'Cash', 't1', 1), method('card', 'Card', 'بطاقة', 'Card', 't2', 2)],
    },
    company: { id: 'c1', code: 'ALNOOR', nameAr: 'شركة النور للتجارة', nameEn: 'Al Noor Trading', country: 'EG', baseCurrency: 'EGP', currencyDecimals: 2, timeZone: 'Africa/Cairo' },
    seller: {
      nameAr: 'شركة النور للتجارة', nameEn: 'Al Noor Trading', vatNumber: '312456789', commercialRegistration: '12345', branchCode: 'CAI-01', branchNameAr: 'الفرع الرئيسي',
      branchNameEn: 'Main branch', activityCode: '4711', taxBranchCode: '0', street: 'شارع التحرير', buildingNumber: '12', district: 'الدقي', city: 'القاهرة', region: null, postalCode: '12611',
    },
    settings: {
      glMode: 'PerReceipt', allowOffline: true, shiftAlertHours: 12,
      receipt: { headerAr: 'أهلًا بكم في أسواق النور', headerEn: 'Welcome to Al Noor', footerAr: 'شكرًا لزيارتكم', footerEn: 'Thank you for shopping with us' },
    },
    cashier: {
      userId: OWNER, displayName: 'Youssef Ghonem', maxDiscountPercent: 10, cashPayoutLimit: 500, canReturn: true, canDiscountAboveLimit: false, canOverride: true,
      seesAllShifts: true, permissions: ['pos.sales.create', 'pos.shifts.create', 'pos.cashMovements.create', 'pos.returns.create', 'sensitive.posOverride'],
    },
    supervisors: [{ userId: 'u7', displayName: 'منى فتحي' }],
    cashReasons: REASONS,
    openShift: null,
    catalog: {
      generatedAt: ago(0),
      since: null,
      changed: items,
      units: [
        { id: 'u-pcs', code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', decimals: 0, isWeight: false },
        { id: 'u-kg', code: 'KG', nameAr: 'كيلوجرام', nameEn: 'Kilogram', decimals: 3, isWeight: true },
      ],
      taxCategories: [],
      scaleFormats: [
        {
          id: 'sf1', code: 'EG-SCALE', nameAr: 'ملصق الميزان', nameEn: 'Scale label', prefix: '20', itemCodeLength: 5, valueKind: 'Weight', valueLength: 5, valueDecimals: 3,
          hasCheckDigit: true, totalLength: 13, weightUnitCode: 'KG', isActive: true,
        },
      ],
    },
    pricing: {
      generatedAt: ago(0), companyId: 'c1', baseCurrency: 'EGP', date: '2026-11-22', itemPrices: [], discountRules: [], customers: [],
      priceLists: [
        {
          id: 'pl1', code: 'RETAIL', nameAr: 'قطاعي', nameEn: 'Retail', kind: 'Retail', currencyCode: 'EGP', pricesIncludeTax: true, isDefault: true, companyId: null,
          validFrom: null, validTo: null, isActive: true,
          lines: prices.map(([itemId, unitPrice], i) => ({ id: `pll${i}`, itemId, unitId: null, minQuantity: 0, unitPrice, minimumPrice: null })),
        },
      ],
    },
    taxes: {
      rules: { method: 'EgyptEta', currencyDecimals: 2, lineDecimals: 5, taxDecimals: 2, priceDecimals: 5 },
      rates: [{ code: VAT14, rate: 14 }],
      categories: [{ id: 'cat-std', code: 'STD', nameAr: 'خاضع للضريبة', nameEn: 'Standard rated', isActive: true, codes: [{ taxCodeId: 'tx1', code: 'VAT14', country: 'EG', direction: null }] }],
      defaultCategoryId: 'cat-std',
    },
    customers: [{ id: 'p1', code: 'C-0001', nameAr: 'أسواق النور', nameEn: 'Al Noor Markets', mobile: '01001234567', phone: null, taxNumber: null, partnerGroupId: null, isActive: true }],
    customersTruncated: false,
    serverTime: new Date(NOW).toISOString(),
    eReceipt: till.eReceipts
      ? {
          typeVersion: '1.2', environment: 'PreProduction', portalUrl: 'https://preprod.invoicing.eta.gov.eg', enabledFrom: '2026-11-01',
          seller: {
            rin: '312456789', companyTradeName: 'شركة النور للتجارة', branchCode: '0',
            branchAddress: { country: 'EG', governate: 'القاهرة', regionCity: 'الدقي', street: 'شارع التحرير', buildingNumber: '12', postalCode: '12611' },
            deviceSerialNumber: 'MKZT01010001', activityCode: '4711',
          },
          posState: 'Active', currencyCode: 'EGP', buyerIdThreshold: 150000, submissionHours: 24, correctionHours: 96, alertHours: [12, 20, 24],
          unitTypes: { PCS: 'EA', KG: 'KGM' }, paymentMethods: { Cash: 'C', Card: 'V', Other: 'O' },
          taxTypes: [{ taxCodeId: 'tx1', code: 'VAT14', taxType: 'T1', subType: 'V009' }], issues: [],
        }
      : null,
    chainHead: null,
  } as S['PosSnapshotDto'];
}

/** The result data of an accepted item, per kind (ADR 0015 §5.3). */
function tillResultData(item: S['SyncItem']): unknown {
  const eReceipt = (e: S['EReceiptItem'] | null | undefined) =>
    e ? { id: `er-${item.clientId}`, uuid: e.uuid, state: 'Pending', chainStatus: 'Verified', submitBy: ahead(24 * 60), issues: [] } : null;
  switch (item.kind) {
    case 'ShiftOpen':
      return { shiftId: item.clientId, number: item.shiftOpen?.number, glMode: 'PerReceipt', openingFloat: item.shiftOpen?.openingFloat };
    case 'Sale': {
      const s = item.sale!;
      const tendered = s.tenders.reduce((n, t) => n + t.amount, 0);
      return {
        receiptId: item.clientId, number: s.number, total: s.total, tax: 0, paid: s.total, tendered, change: Math.max(0, Math.round((tendered - s.total) * 100) / 100),
        paymentAdjustment: 0, journalDeferred: false, eInvoiceStatus: 'Pending', negativeStockItems: [], eReceipt: eReceipt(s.eReceipt),
      };
    }
    case 'Return': {
      const r = item.return!;
      return {
        receiptId: item.clientId, number: r.number, creditNoteId: `cn-${item.clientId}`, creditNoteNumber: 'CN-0001', total: r.total, tax: 0, refunded: r.total,
        refundAdjustment: 0, eInvoiceStatus: 'Pending', eReceipt: eReceipt(r.eReceipt),
      };
    }
    case 'CashMovement':
      return { id: item.clientId, number: item.cashMovement?.number, posted: true };
    case 'ShiftClose': {
      const cash = item.shiftClose?.counts.find((c) => c.methodKey === 'cash')?.counted ?? 0;
      return { shiftId: item.shiftClose?.shiftId, number: 'T01-01-S0043', status: 'Closed', cashExpected: cash, cashCounted: cash, cashVariance: 0, missing: [] };
    }
    case 'Customer':
      return { customerId: item.clientId, code: 'C-0100', nameAr: item.customer?.name, existing: false };
    default:
      return null;
  }
}

/** The till's calls (the module's handler sends them here). */
export function isTillCall(path: string): boolean {
  return path.startsWith('/api/pos/device/') || /^\/api\/pos\/terminals\/\w+\/devices$/.test(path) || /^\/api\/pos\/shifts\/[0-9a-f-]{36}(\/report)?$/.test(path);
}

export async function tillHandler(route: Parameters<ModuleMock['handler']>[0], request: MockRequest): Promise<boolean> {
  const { method: verb, path, body } = request;
  if (verb !== 'GET') tillRequests.push(request);
  if (verb === 'POST' && path === '/api/pos/terminals/tm1/devices') {
    return ok(route, { device: TILL_DEVICE(), deviceKey: 'till-key-1', numbers: TILL_NUMBERS });
  }
  if (verb === 'POST' && /^\/api\/pos\/terminals\/\w+\/devices$/.test(path)) return fail(route, 409, 'POS_TOO_MANY_DEVICES');
  // The server's report of a shift the till opened: not kept here, the till shows its own figures.
  if (/^\/api\/pos\/shifts\/[0-9a-f-]{36}(\/report)?$/.test(path)) return fail(route, 404, 'POS_SHIFT_NOT_FOUND');
  switch (`${verb} ${path}`) {
    case 'GET /api/pos/device/bootstrap':
    case 'GET /api/pos/device/delta':
      return ok(route, tillSnapshot());
    case 'POST /api/pos/device/heartbeat':
      return ok(route, { serverTime: new Date(NOW).toISOString(), revoked: false, etaSerial: 'MKZT01010001', etaState: 'Active', alertLevel: 0, submitBy: null, chainHead: null });
    case 'POST /api/pos/device/sync': {
      const items = (body?.['items'] as S['SyncItem'][] | undefined) ?? [];
      const results = items.map((item): S['SyncItemResult'] => {
        const other = till.answer?.(item) ?? null;
        return {
          clientId: item.clientId, kind: item.kind, status: 'Accepted', code: null, message: null, details: null,
          flags: item.offline ? ['offline'] : [], data: other ? null : tillResultData(item), ...other,
        };
      });
      return ok(route, { serverTime: new Date(NOW).toISOString(), revoked: false, numbers: TILL_NUMBERS, results, chainHead: null });
    }
    case 'GET /api/pos/device/customers':
      return ok(route, []);
    case 'POST /api/pos/device/customers': {
      const name = String(body?.['name'] ?? '');
      return ok(route, { id: String(body?.['clientId'] ?? 'p9'), code: 'C-0100', nameAr: name, nameEn: name, mobile: String(body?.['mobile'] ?? ''), phone: null, taxNumber: null, isActive: true });
    }
    case 'GET /api/pos/device/receipts/lookup':
      return fail(route, 404, 'POS_RECEIPT_NOT_FOUND');
    case 'POST /api/pos/device/supervisor/verify':
      return ok(route, body?.['pin'] === '2468' ? { valid: true, reason: null } : { valid: false, reason: 'pin' });
  }
  return fail(route, 404, 'NOT_FOUND');
}
