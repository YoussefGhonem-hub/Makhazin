import type { Route } from '@playwright/test';
import type { IncomingChequeRow, TreasuryAccountRow } from '../../src/app/core/api/api-treasury.types';
import type { components } from '../../src/app/core/api/schema';
import type { MockRequest, ModuleMock } from './index';
import { LOOKUP_TREASURY } from './lookups';
import { allActions, ok } from './respond';

type S = components['schemas'];

/**
 * Treasury (P7): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * treasury screens. Answer only the module's own endpoints (`/api/treasury/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['treasury'] })`, which also grants `permissions`.
 */
const ROW = 'AAAAAAAAB9E=';

const field = (key: string, labelAr: string, labelEn: string, type: S['ListFieldType'], extra: Partial<S['ListFieldDto']> = {}) =>
  ({ key, labelAr, labelEn, type, filterable: true, sortable: true, groupable: type === 'Enum' || type === 'Boolean', searchable: type === 'Text', hidden: false, options: null, isCustom: false, ...extra }) satisfies S['ListFieldDto'];

// ---- Cash boxes and banks: the lookups' three, with their balances, and a petty cash box -------------

const BALANCES: Record<string, [number, number]> = { t1: [86420.75, 86420.75], t2: [1254300, 1254300], t3: [18250, 889687.5], t4: [3150, 3150] };

export const TREASURY_ACCOUNTS = [
  ...LOOKUP_TREASURY.map((a) => ({ ...a })),
  { ...LOOKUP_TREASURY[0], id: 't4', code: 'CASH-02', nameAr: 'خزينة المصروفات النثرية — الإسكندرية', nameEn: 'Petty cash — Alexandria', branchId: 'b2', glAccountId: 'a1101', glAccountCode: '1101', paymentLimit: 2000 },
].map((a) => ({
  ...a,
  kind: a.kind as S['TreasuryAccountKind'],
  balance: BALANCES[a.id][0],
  balanceBase: BALANCES[a.id][1],
  users: a.id === 't1' ? [{ userId: 'u2', isCustodian: true, canReceive: true, canPay: true, paymentLimit: 25000 }] : a.users,
  bankBranch: a.id === 't2' ? 'مصر الجديدة' : a.bankBranch,
  accountNumber: a.id === 't2' ? '1002003004005' : a.id === 't3' ? '100045678901' : a.accountNumber,
  iban: a.id === 't2' ? 'EG380019000500000000263180002' : a.iban,
})) satisfies S['TreasuryAccountDto'][];

const ACCOUNTS_LIST = {
  key: 'tr.accounts',
  customFieldEntityType: 'tr.account',
  defaultSort: 'code',
  canExport: true,
  fields: [
    field('kind', 'النوع', 'Kind', 'Enum', { options: [{ value: 'CashBox', labelAr: 'خزينة', labelEn: 'Cash box' }, { value: 'BankAccount', labelAr: 'حساب بنكي', labelEn: 'Bank account' }] }),
    field('code', 'الكود', 'Code', 'Text'),
    field('nameAr', 'الاسم بالعربي', 'Arabic name', 'Text'),
    field('nameEn', 'الاسم بالإنجليزي', 'English name', 'Text'),
    field('branchId', 'الفرع', 'Branch', 'Id', { hidden: true }),
    field('currencyCode', 'العملة', 'Currency', 'Text'),
    field('bankName', 'البنك', 'Bank', 'Text'),
    field('accountNumber', 'رقم الحساب', 'Account no.', 'Text'),
    field('isActive', 'نشط', 'Active', 'Boolean'),
  ],
} satisfies S['ListDefinitionDto'];

const ACCOUNT_ROWS: TreasuryAccountRow[] = TREASURY_ACCOUNTS.map((a) => ({
  id: a.id, kind: a.kind, code: a.code, nameAr: a.nameAr, nameEn: a.nameEn, branchId: a.branchId, currencyCode: a.currencyCode, bankName: a.bankName, accountNumber: a.accountNumber, isActive: a.isActive,
}));

// ---- A posted receipt by cheque from Al Noor Markets -----------------------------------------------

const RECEIPT = {
  id: 'v1',
  typeKey: 'tr.receipt',
  number: 'RV-2026-00091',
  draftReference: 'RV-D000104',
  status: 'Posted',
  documentDate: '2026-11-21',
  companyId: 'c1',
  branchId: 'b1',
  treasuryAccountId: 't1',
  method: 'Cheque',
  currencyCode: 'EGP',
  exchangeRate: 1,
  amount: 15000,
  amountBase: 15000,
  accountCurrencyCode: 'EGP',
  accountAmount: 15000,
  accountRate: 1,
  partyName: 'أسواق النور',
  description: 'تحصيل فواتير أكتوبر',
  reference: 'تسليم المندوب عمر خالد',
  notes: null,
  sourceType: null,
  sourceId: null,
  sourceNumber: null,
  reversalOfId: null,
  reversedById: null,
  cancellationReason: null,
  lines: [
    {
      id: 'vl1', lineNo: 1, kind: 'Partner', partnerId: 'p1', role: 'Customer', entryKind: 'Payment', autoApply: false, accountId: null, expenseCategoryId: null, custodianId: null, costCenterId: null,
      amount: 15000, taxAmount: 0, total: 15000, description: 'سداد INV-2026-00412 وجزء من INV-2026-00431',
      allocations: [{ entryId: 'e1', amount: 12400 }, { entryId: 'e2', amount: 2600 }],
      taxCodeId: null,
      allocationDetails: [{ entryId: 'e1', number: 'INV-2026-00412', amount: 12400 }, { entryId: 'e2', number: 'INV-2026-00431', amount: 2600 }],
    },
  ],
  cheques: [
    { id: 'vc1', lineNo: 1, number: '100234', dueDate: '2026-11-27', amount: 7500, bankName: 'بنك مصر', drawer: 'أسواق النور', payee: null, endorsement: null, chequeBookId: null, chequeId: 'ch1', status: 'InSafe', notes: null },
    { id: 'vc2', lineNo: 2, number: '100235', dueDate: '2026-12-15', amount: 7500, bankName: 'بنك مصر', drawer: 'أسواق النور', payee: null, endorsement: null, chequeBookId: null, chequeId: 'ch2', status: 'InSafe', notes: null },
  ],
  ledgerEntries: [{ entryId: 'je1', entryNumber: 5531, date: '2026-11-21', kind: 'Standard', sourceType: 'tr.receipt', sourceId: 'v1', sourceNumber: 'RV-2026-00091', step: 'posted', reversalOfEntryId: null, totalDebitBase: 15000, lineCount: 2 }],
  partnerItems: [
    {
      id: 'pi1', entryNumber: 1140, companyId: 'c1', branchId: 'b1', partnerId: 'p1', role: 'Customer', kind: 'Payment', accountId: 'a1103', sourceType: 'tr.receipt', sourceId: 'v1', sourceNumber: 'RV-2026-00091', step: 'posted', sequence: 1,
      date: '2026-11-21', documentDate: '2026-11-21', dueDate: '2026-11-21', currencyCode: 'EGP', exchangeRate: 1, amount: -15000, amountBase: -15000, remaining: 0, remainingBase: 0, isOpen: false,
      reversalOfEntryId: null, reversedByEntryId: null, description: null, reference: null, onHold: false,
    },
  ],
  rowVersion: ROW,
} satisfies S['VoucherDto'];

// ---- Cheques ---------------------------------------------------------------------------------------

const CHEQUES_LIST = {
  key: 'tr.incomingCheques',
  customFieldEntityType: null,
  defaultSort: 'dueDate',
  canExport: true,
  fields: [
    field('number', 'رقم الشيك', 'Cheque no.', 'Text'),
    field('bankName', 'البنك المسحوب عليه', 'Drawee bank', 'Text'),
    field('drawer', 'الساحب', 'Drawer', 'Text'),
    field('receivedOn', 'تاريخ الاستلام', 'Received on', 'Date'),
    field('dueDate', 'تاريخ الاستحقاق', 'Due date', 'Date'),
    field('amount', 'المبلغ', 'Amount', 'Money'),
    field('currencyCode', 'العملة', 'Currency', 'Text'),
    field('status', 'الحالة', 'Status', 'Enum', { options: ['InSafe', 'Deposited', 'Collected', 'Bounced'].map((value) => ({ value, labelAr: value, labelEn: value })) }),
    field('branchId', 'الفرع', 'Branch', 'Id', { hidden: true }),
    field('sourceNumber', 'السند', 'Voucher', 'Text'),
  ],
} satisfies S['ListDefinitionDto'];

const cheque = (id: string, number: string, bankName: string, drawer: string, receivedOn: string, dueDate: string, amount: number, status: IncomingChequeRow['status'], sourceNumber: string): IncomingChequeRow & { branchId: string } => ({
  id, number, bankName, drawer, receivedOn, dueDate, amount, currencyCode: 'EGP', status, sourceNumber, branchId: 'b1',
});

export const INCOMING_CHEQUES = [
  cheque('ch3', '558120', 'البنك التجاري الدولي', 'شركة الدلتا للأغذية', '2026-10-25', '2026-11-20', 9800, 'InSafe', 'RV-2026-00071'),
  cheque('ch1', '100234', 'بنك مصر', 'أسواق النور', '2026-11-21', '2026-11-27', 7500, 'InSafe', 'RV-2026-00091'),
  cheque('ch2', '100235', 'بنك مصر', 'أسواق النور', '2026-11-21', '2026-12-15', 7500, 'InSafe', 'RV-2026-00091'),
  cheque('ch4', '771045', 'بنك القاهرة', 'سوبر ماركت الهدى', '2026-11-02', '2026-11-16', 4250, 'Deposited', 'RV-2026-00079'),
  cheque('ch5', '300981', 'البنك الأهلي المصري', 'مؤسسة الفجر', '2026-10-01', '2026-10-31', 12000, 'Collected', 'RV-2026-00052'),
  cheque('ch6', '664310', 'بنك الإسكندرية', 'محمد عبد الرحمن', '2026-10-05', '2026-11-05', 3100, 'Bounced', 'RV-2026-00058'),
];

const reportRow = (c: (typeof INCOMING_CHEQUES)[number], daysToDue: number) =>
  ({
    id: c.id, direction: 'Receipt', number: c.number, bankName: c.bankName, party: c.drawer, partnerId: null, partnerName: null, date: c.receivedOn, dueDate: c.dueDate, daysToDue, amount: c.amount, currencyCode: 'EGP', amountBase: c.amount,
    status: c.status, sourceNumber: c.sourceNumber, accountId: 't1', accountCode: 'CASH-01',
  }) satisfies S['ChequeReportRow'];

const CHEQUE_REPORT = {
  companyId: 'c1',
  asOf: '2026-11-22',
  baseCurrency: 'EGP',
  rows: [reportRow(INCOMING_CHEQUES[0], -2), reportRow(INCOMING_CHEQUES[1], 5), reportRow(INCOMING_CHEQUES[2], 23)],
  byStatus: [
    { direction: 'Receipt', status: 'InSafe', count: 3, amountBase: 24800 },
    { direction: 'Receipt', status: 'Deposited', count: 1, amountBase: 4250 },
    { direction: 'Payment', status: 'Issued', count: 2, amountBase: 37500 },
  ],
  byDue: [
    { direction: 'Receipt', bucket: 'overdue', count: 2, amountBase: 14050 },
    { direction: 'Receipt', bucket: '0-7', count: 1, amountBase: 7500 },
    { direction: 'Receipt', bucket: '8-30', count: 1, amountBase: 7500 },
    { direction: 'Payment', bucket: '0-7', count: 1, amountBase: 22000 },
    { direction: 'Payment', bucket: '31-90', count: 1, amountBase: 15500 },
  ],
} satisfies S['ChequeReport'];

// ---- Reconciliation of the National Bank account, in progress -------------------------------------

const RECON_STATUS = [
  { accountId: 't2', code: 'NBE-01', nameAr: 'البنك الأهلي — جاري', nameEn: 'National Bank — current', currencyCode: 'EGP', lastReconciledOn: '2026-10-31', lastStatementBalance: 1198400, openReconciliationId: 'rc1', openReconciliationDate: '2026-11-20', lastStatementDate: '2026-11-20', unmatchedStatementLines: 3, unmatchedStatementAmount: 15550, bookBalance: 1254300 },
  { accountId: 't3', code: 'CIB-USD', nameAr: 'التجاري الدولي — دولار', nameEn: 'CIB — USD', currencyCode: 'USD', lastReconciledOn: '2026-10-31', lastStatementBalance: 17600, openReconciliationId: null, openReconciliationDate: null, lastStatementDate: '2026-10-31', unmatchedStatementLines: 0, unmatchedStatementAmount: 0, bookBalance: 18250 },
] satisfies S['ReconciliationStatusRow'][];

const recLine = (id: string, side: S['ReconciliationSide'], date: string, amount: number, description: string | null, reference: string | null, extra: Partial<S['ReconciliationLineDto']> = {}) =>
  ({ id, side, date, amount, description, reference, sourceType: null, sourceNumber: null, matchId: null, hasEntry: false, sourceId: null, ...extra }) satisfies S['ReconciliationLineDto'];

const RECONCILIATION = {
  id: 'rc1',
  bankAccountId: 't2',
  accountCode: 'NBE-01',
  accountNameAr: 'البنك الأهلي — جاري',
  accountNameEn: 'National Bank — current',
  currencyCode: 'EGP',
  date: '2026-11-20',
  startDate: null,
  status: 'Open',
  statementBalance: 1257500,
  bookBalance: 1254300,
  unmatchedStatementTotal: 15550,
  unmatchedBookTotal: 12300,
  reconciledBalance: 1254250,
  difference: -50,
  matchedCount: 1,
  unmatchedStatementCount: 3,
  unmatchedBookCount: 3,
  statementLines: [
    recLine('sl4', 'Statement', '2026-11-10', -22000, 'صرف شيك 000731', '000731', { matchId: 'm1' }),
    recLine('sl1', 'Statement', '2026-11-18', 7500, 'إيداع شيك 100234', '100234'),
    recLine('sl2', 'Statement', '2026-11-19', -150, 'رسوم خدمة الحساب', null),
    recLine('sl3', 'Statement', '2026-11-20', 8200, 'تحويل وارد — شركة الدلتا', 'TRF-88213'),
  ],
  bookLines: [
    recLine('bl4', 'Book', '2026-11-09', -22000, 'مصنع النيل للزيوت', '000731', { sourceType: 'tr.payment', sourceNumber: 'PV-2026-00131', sourceId: 'pv131', matchId: 'm1' }),
    recLine('bl1', 'Book', '2026-11-17', 7500, 'أسواق النور', '100234', { sourceType: 'tr.receipt', sourceNumber: 'RV-2026-00087', sourceId: 'rv87' }),
    recLine('bl2', 'Book', '2026-11-19', -3400, 'الشركة العربية للتعبئة', '000744', { sourceType: 'tr.payment', sourceNumber: 'PV-2026-00140', sourceId: 'pv140' }),
    recLine('bl3', 'Book', '2026-11-20', 8200, 'شركة الدلتا للأغذية', 'TRF-88213', { sourceType: 'tr.receipt', sourceNumber: 'RV-2026-00090', sourceId: 'rv90' }),
  ],
  matches: [{ id: 'm1', kind: 'Suggested', rule: 'AmountAndReference', amount: -22000, statementLineIds: ['sl4'], ledgerLineIds: ['bl4'] }],
  closedAt: null,
  notes: null,
  rowVersion: ROW,
} satisfies S['ReconciliationDto'];

const SUGGESTIONS = [
  { statementLineId: 'sl1', ledgerLineId: 'bl1', rule: 'AmountAndReference', score: 100, dayGap: 1, amount: 7500, statementDate: '2026-11-18', ledgerDate: '2026-11-17', statementReference: '100234', ledgerReference: '100234' },
  { statementLineId: 'sl3', ledgerLineId: 'bl3', rule: 'AmountAndReference', score: 100, dayGap: 0, amount: 8200, statementDate: '2026-11-20', ledgerDate: '2026-11-20', statementReference: 'TRF-88213', ledgerReference: 'TRF-88213' },
] satisfies S['MatchSuggestionDto'][];

// ---- Open bills of Nile Oils Factory (p3), for a payment opened from a bill ------------------------

const bill = (id: string, sourceId: string, number: string, dueDate: string, remaining: number, onHold: boolean) =>
  ({
    id, entryNumber: 2200 + Number(sourceId.slice(1)), companyId: 'c1', branchId: 'b1', partnerId: 'p3', role: 'Vendor', kind: 'Invoice', accountId: 'a2101', sourceType: 'pu.bill', sourceId, sourceNumber: number, step: 'posted', sequence: 1,
    date: '2026-10-20', documentDate: '2026-10-20', dueDate, currencyCode: 'EGP', exchangeRate: 1, amount: remaining, amountBase: remaining, remaining, remainingBase: remaining, isOpen: true,
    reversalOfEntryId: null, reversedByEntryId: null, description: null, reference: null, onHold,
  }) satisfies S['PartnerItemInfo'];

export const VENDOR_BILLS = [bill('vb1', 'b77', 'BILL-2026-00077', '2026-11-19', -18240.5, false), bill('vb2', 'b80', 'BILL-2026-00080', '2026-12-04', -6400, true)];

/** A list answered from fixed rows: the definition, no saved filters, and the rows filtered by exact values. */
function list<T extends object>(definition: S['ListDefinitionDto'], rows: readonly T[]) {
  return async (route: Route, { method, path, body }: MockRequest): Promise<boolean> => {
    const base = `/api/lists/${definition.key}`;
    if (method === 'GET' && path === base) return ok(route, definition);
    if (method === 'GET' && path === `${base}/saved-filters`) return ok(route, []);
    if (method === 'POST' && path === `${base}/query`) {
      const filters = ((body?.['filters'] as { field: string; op: string; value: unknown }[] | null) ?? []).filter((f) => f.op === 'eq');
      const found = rows.filter((r) => filters.every((f) => (r as Record<string, unknown>)[f.field] === undefined || (r as Record<string, unknown>)[f.field] === f.value));
      return ok(route, { items: found, total: found.length, page: 1, pageSize: Number(body?.['pageSize'] ?? 25), groups: null });
    }
    return false;
  };
}

const PAYMENTS_LIST = {
  key: 'tr.payments',
  customFieldEntityType: 'tr.payment',
  defaultSort: 'documentDate',
  canExport: true,
  fields: [
    field('number', 'الرقم', 'Number', 'Text'),
    field('status', 'الحالة', 'Status', 'Enum'),
    field('documentDate', 'التاريخ', 'Date', 'Date'),
    field('partyName', 'صرفنا إلى', 'Paid to', 'Text'),
    field('currencyCode', 'العملة', 'Currency', 'Text'),
    field('amount', 'المبلغ', 'Amount', 'Money'),
  ],
} satisfies S['ListDefinitionDto'];

const accountsList = list(ACCOUNTS_LIST, ACCOUNT_ROWS);
const paymentsList = list(PAYMENTS_LIST, [] as { id: string }[]);
const chequesList = list(CHEQUES_LIST, INCOMING_CHEQUES);

export const treasuryMock: ModuleMock = {
  module: 'treasury',
  permissions: [...allActions('tr.accounts', 'tr.receipts', 'tr.payments', 'tr.expenses', 'tr.transfers', 'tr.custody', 'tr.cheques', 'tr.reconciliation', 'tr.setup', 'tr.reports'), 'sensitive.viewTreasuryBalances', 'sensitive.allTreasuryAccounts'],
  async handler(route, request) {
    const { method, path, url, body } = request;
    if (await accountsList(route, request)) return true;
    if (await chequesList(route, request)) return true;
    if (await paymentsList(route, request)) return true;
    switch (`${method} ${path}`) {
      case 'GET /api/treasury/accounts': {
        const kind = url.searchParams.get('kind');
        const inactive = url.searchParams.get('includeInactive') === 'true';
        return ok(route, TREASURY_ACCOUNTS.filter((a) => (!kind || a.kind === kind) && (inactive || a.isActive)));
      }
      case 'GET /api/treasury/payments/open-items':
        return ok(route, url.searchParams.get('partnerId') === 'p3' ? VENDOR_BILLS : []);
      case 'GET /api/treasury/reports/cheques':
        return ok(route, CHEQUE_REPORT);
      case 'GET /api/treasury/reports/reconciliation-status':
        return ok(route, RECON_STATUS);
      case 'GET /api/treasury/receipts/v1':
        return ok(route, RECEIPT);
      case 'GET /api/documents/tr.receipt/v1/approvals':
      case 'GET /api/documents/tr.receipt/v1/links':
      case 'GET /api/timeline/tr.receipt/v1':
      case 'GET /api/attachments/tr.receipt/v1':
        return ok(route, []);
      case 'GET /api/treasury/reconciliations/rc1':
        return ok(route, RECONCILIATION);
      case 'GET /api/treasury/reconciliations/rc1/suggestions':
        return ok(route, SUGGESTIONS);
      case 'POST /api/treasury/cheques/incoming/deposit': {
        const ids = (body?.['chequeIds'] as string[] | undefined) ?? [];
        const deposited = INCOMING_CHEQUES.filter((c) => ids.includes(c.id)).map(
          (c) =>
            ({
              id: c.id, companyId: 'c1', branchId: 'b1', number: c.number, bankName: c.bankName, drawer: c.drawer, endorsement: null, dueDate: c.dueDate, receivedOn: c.receivedOn, amount: c.amount, currencyCode: 'EGP', exchangeRate: 1, amountBase: c.amount,
              partnerId: 'p1', partnerRole: 'Customer', holdingAccountId: 't1', depositAccountId: String(body?.['bankAccountId'] ?? ''), sourceType: 'tr.receipt', sourceId: 'v1', sourceNumber: c.sourceNumber,
              status: 'Deposited', depositedOn: String(body?.['date'] ?? ''), collectedOn: null, bouncedOn: null, bounceReason: null, cancelledOn: null, events: [], ledgerEntries: [],
            }) satisfies S['IncomingChequeDto'],
        );
        return ok(route, deposited);
      }
    }
    return false;
  },
};
