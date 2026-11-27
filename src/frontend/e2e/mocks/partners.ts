import type { Route } from '@playwright/test';
import type { OpenItemRow, PartnerRow } from '../../src/app/core/api/api-partners.types';
import type { components } from '../../src/app/core/api/schema';
import type { MockRequest, ModuleMock } from './index';
import { allActions, fail, ok } from './respond';

type S = components['schemas'];

/**
 * Customers and vendors (P6): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * partners screens. Answer only the module's own endpoints (`/api/partners/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['partners'] })`, which also grants `permissions`.
 */
const ROW = 'AAAAAAAAB9E=';

const field = (key: string, labelAr: string, labelEn: string, type: S['ListFieldType'], extra: Partial<S['ListFieldDto']> = {}) =>
  ({ key, labelAr, labelEn, type, filterable: true, sortable: true, groupable: type === 'Enum' || type === 'Boolean', searchable: type === 'Text', hidden: false, options: null, isCustom: false, ...extra }) satisfies S['ListFieldDto'];

const PARTNERS_LIST = {
  key: 'bp.partners',
  customFieldEntityType: 'bp.partner',
  defaultSort: 'code',
  canExport: true,
  fields: [
    field('code', 'الكود', 'Code', 'Text'),
    field('nameAr', 'الاسم بالعربي', 'Arabic name', 'Text'),
    field('nameEn', 'الاسم بالإنجليزي', 'English name', 'Text'),
    field('type', 'النوع', 'Type', 'Enum', { options: [{ value: 'Business', labelAr: 'منشأة', labelEn: 'Business' }, { value: 'Person', labelAr: 'فرد', labelEn: 'Person' }, { value: 'Foreign', labelAr: 'أجنبي', labelEn: 'Foreign' }] }),
    field('isCustomer', 'عميل', 'Customer', 'Boolean'),
    field('isVendor', 'مورد', 'Vendor', 'Boolean'),
    field('country', 'الدولة', 'Country', 'Text'),
    field('taxNumber', 'الرقم الضريبي', 'Tax number', 'Text'),
    field('currencyCode', 'العملة', 'Currency', 'Text'),
    field('groupName', 'المجموعة', 'Group', 'Text'),
    field('phone', 'الهاتف', 'Phone', 'Text'),
    field('mobile', 'الموبايل', 'Mobile', 'Text'),
    field('isActive', 'نشط', 'Active', 'Boolean'),
  ],
} satisfies S['ListDefinitionDto'];

const partnerRow = (id: string, code: string, nameAr: string, nameEn: string, roles: 'C' | 'V' | 'CV', extra: Partial<PartnerRow> = {}): PartnerRow => ({
  id, code, nameAr, nameEn, type: 'Business', isCustomer: roles !== 'V', isVendor: roles !== 'C', country: 'EG', taxNumber: null, currencyCode: 'EGP', groupName: null, phone: null, mobile: null, isActive: true,
  ...extra,
});

export const PARTNER_ROWS: PartnerRow[] = [
  partnerRow('p1', 'C-0001', 'أسواق النور', 'Al Noor Markets', 'C', { taxNumber: '312555001', groupName: 'عملاء الجملة', mobile: '01001234567' }),
  partnerRow('p2', 'C-0002', 'شركة الدلتا للأغذية', 'Delta Foods', 'C', { taxNumber: '312555002', groupName: 'عملاء الجملة', mobile: '01112223344' }),
  partnerRow('p3', 'V-0001', 'مصنع النيل للزيوت', 'Nile Oils Factory', 'V', { taxNumber: '215777010', groupName: 'موردو المواد الخام', phone: '0224556677' }),
  partnerRow('p4', 'V-0002', 'الشركة العربية للتعبئة', 'Arab Packaging Co.', 'V', { country: 'AE', type: 'Foreign', currencyCode: 'USD', groupName: 'موردون خارجيون' }),
  partnerRow('p5', 'CV-001', 'مؤسسة الفجر', 'Al Fajr Est.', 'CV', { country: 'SA', taxNumber: '300123456700003', currencyCode: 'SAR', mobile: '0551234567' }),
  partnerRow('p6', 'C-0003', 'سوبر ماركت الهدى', 'Al Huda Supermarket', 'C', { taxNumber: '312555010', groupName: 'عملاء التجزئة', mobile: '01223334455' }),
  partnerRow('p7', 'C-0004', 'محمد عبد الرحمن', 'Mohamed Abdelrahman', 'C', { type: 'Person', groupName: 'عملاء التجزئة', mobile: '01098887766', isActive: false }),
];

const PARTNER_P1 = {
  id: 'p1',
  code: 'C-0001',
  nameAr: 'أسواق النور',
  nameEn: 'Al Noor Markets',
  type: 'Business',
  isCustomer: true,
  isVendor: false,
  roles: [{ role: 'Customer', paymentTermId: 'pt2' }],
  country: 'EG',
  taxNumber: '312555001',
  nationalId: null,
  commercialRegistration: '84213',
  region: 'القاهرة',
  currencyCode: 'EGP',
  partnerGroupId: 'g1',
  paymentTermId: 'pt2',
  email: 'accounts@alnoor-markets.example',
  phone: '0224150000',
  mobile: '01001234567',
  website: null,
  notes: 'التحصيل كل خميس من المحاسب أ. هاني.',
  isActive: true,
  addresses: [
    { id: 'ad1', kind: 'Billing', street: 'شارع عباس العقاد', buildingNumber: '27', district: 'مدينة نصر', city: 'القاهرة', governorate: 'القاهرة', postalCode: '11765', additionalNumber: null, country: 'EG', isDefault: true },
    { id: 'ad2', kind: 'Shipping', street: 'المنطقة الصناعية الثانية', buildingNumber: '4', district: 'العبور', city: 'العبور', governorate: 'القليوبية', postalCode: null, additionalNumber: null, country: 'EG', isDefault: false },
  ],
  contacts: [
    { id: 'ct1', name: 'هاني فؤاد', jobTitle: 'المحاسب', phone: null, mobile: '01001234567', email: 'hany@alnoor-markets.example', isPrimary: true },
    { id: 'ct2', name: 'Salma Adel', jobTitle: 'Purchasing', phone: '0224150011', mobile: null, email: 'salma@alnoor-markets.example', isPrimary: false },
  ],
  bankAccounts: [{ id: 'bk1', bankName: 'البنك الأهلي المصري', accountName: 'أسواق النور', accountNumber: '1002003004005', iban: 'EG380019000500000000263180002', swiftCode: 'NBEGEGCX', currencyCode: 'EGP', isDefault: true }],
  createdAt: '2026-02-11T08:00:00Z',
  rowVersion: ROW,
  warnings: [],
} satisfies S['PartnerDto'];

export const PARTNER_GROUPS = [
  { id: 'g1', code: 'WHOLESALE', nameAr: 'عملاء الجملة', nameEn: 'Wholesale customers', notes: null, isActive: true, rowVersion: ROW },
  { id: 'g2', code: 'RETAIL', nameAr: 'عملاء التجزئة', nameEn: 'Retail customers', notes: null, isActive: true, rowVersion: ROW },
  { id: 'g3', code: 'RAW', nameAr: 'موردو المواد الخام', nameEn: 'Raw material vendors', notes: 'حساب الموردين المحليين', isActive: true, rowVersion: ROW },
] satisfies S['PartnerGroupDto'][];

export const PAYMENT_TERMS = [
  { id: 'pt1', code: 'CASH', nameAr: 'نقدًا', nameEn: 'Cash', kind: 'Net', days: 0, isActive: true, installments: [], rowVersion: ROW },
  { id: 'pt2', code: 'NET30', nameAr: '30 يومًا', nameEn: 'Net 30', kind: 'Net', days: 30, isActive: true, installments: [], rowVersion: ROW },
  { id: 'pt3', code: 'EOM15', nameAr: '15 يومًا بعد نهاية الشهر', nameEn: '15 days after month end', kind: 'EndOfMonth', days: 15, isActive: true, installments: [], rowVersion: ROW },
  { id: 'pt4', code: 'INST3', nameAr: 'ثلاثة أقساط', nameEn: 'Three installments', kind: 'Installments', days: 0, isActive: true, installments: [{ sequence: 1, percent: 40, days: 0 }, { sequence: 2, percent: 30, days: 30 }, { sequence: 3, percent: 30, days: 60 }], rowVersion: ROW },
] satisfies S['PaymentTermDto'][];

const item = (id: string, entryNumber: number, kind: S['PartnerEntryKind'], sourceType: string, sourceNumber: string, date: string, dueDate: string, amount: number, remaining: number, extra: Partial<S['PartnerItemInfo']> = {}) =>
  ({
    id, entryNumber, companyId: 'c1', branchId: 'b1', partnerId: 'p1', role: 'Customer', kind, accountId: 'a1103', sourceType, sourceId: `${id}-src`, sourceNumber, step: 'posted', sequence: 1,
    date, documentDate: date, dueDate, currencyCode: 'EGP', exchangeRate: 1, amount, amountBase: amount, remaining, remainingBase: remaining, isOpen: remaining !== 0,
    reversalOfEntryId: null, reversedByEntryId: null, description: null, reference: null, onHold: false,
    ...extra,
  }) satisfies S['PartnerItemInfo'];

export const OPEN_ITEMS = [
  item('e1', 1041, 'Invoice', 'sa.invoice', 'INV-2026-00412', '2026-09-30', '2026-10-30', 12400, 12400),
  item('e2', 1088, 'Invoice', 'sa.invoice', 'INV-2026-00431', '2026-10-13', '2026-11-12', 6000, 6000, { onHold: true, description: 'خلاف على الكمية المسلّمة' }),
  item('e3', 1120, 'Invoice', 'sa.invoice', 'INV-2026-00455', '2026-11-05', '2026-12-05', 42850.5, 42850.5),
  item('e4', 1131, 'Payment', 'tr.receipt', 'RV-2026-00088', '2026-11-18', '2026-11-18', -13000, -13000, { reference: 'تحويل بنكي 55871' }),
];

const BALANCE = { companyId: 'c1', partnerId: 'p1', role: 'Customer', asOf: null, baseCurrency: 'EGP', balanceBase: 48250.5, byCurrency: [{ currencyCode: 'EGP', balance: 48250.5, balanceBase: 48250.5 }] } satisfies S['PartnerBalance'];

const EXPOSURE = {
  companyId: 'c1', partnerId: 'p1', asOf: '2026-11-22', baseCurrency: 'EGP', balanceBase: 48250.5, openDebitBase: 61250.5, unappliedCreditBase: 13000, overdueBase: 18400, overdueCount: 2, oldestOverdueDays: 23, oldestOverdueDueDate: '2026-10-30',
} satisfies S['CreditExposure'];

const agingRow = (key: string, partnerId: string | null, code: string, nameAr: string, nameEn: string, notDue: number, d30: number, d60: number, d90: number, over: number, advances: number) => {
  const total = notDue + d30 + d60 + d90 + over;
  return { key, partnerId, partnerGroupId: null, code, nameAr, nameEn, currencyCode: null, notDue, days0To30: d30, days31To60: d60, days61To90: d90, over90: over, total, advances, net: total - advances, netBase: total - advances } satisfies S['AgingRow'];
};

const AGING_ROWS = [
  agingRow('p1', 'p1', 'C-0001', 'أسواق النور', 'Al Noor Markets', 42850.5, 18400, 0, 0, 0, 13000),
  agingRow('p2', 'p2', 'C-0002', 'شركة الدلتا للأغذية', 'Delta Foods', 15300, 0, 8200, 0, 0, 0),
  agingRow('p5', 'p5', 'CV-001', 'مؤسسة الفجر', 'Al Fajr Est.', 0, 4100, 0, 2750, 0, 0),
  agingRow('p6', 'p6', 'C-0003', 'سوبر ماركت الهدى', 'Al Huda Supermarket', 6400, 1950.75, 0, 0, 11800, 500),
];

function aging(partnerId: string | null) {
  const rows = partnerId ? AGING_ROWS.filter((r) => r.partnerId === partnerId) : AGING_ROWS;
  const sum = (k: 'notDue' | 'days0To30' | 'days31To60' | 'days61To90' | 'over90' | 'advances') => rows.reduce((n, r) => n + r[k], 0);
  return {
    companyId: 'c1', role: 'Customer', asOf: '2026-11-22', baseCurrency: 'EGP', currency: 'EGP', groupBy: 'Partner', rows,
    totals: agingRow('total', null, '', 'الإجمالي', 'Total', sum('notDue'), sum('days0To30'), sum('days31To60'), sum('days61To90'), sum('over90'), sum('advances')),
  } satisfies S['AgingReport'];
}

const OPEN_ITEMS_LIST = {
  key: 'bp.openItems',
  customFieldEntityType: null,
  defaultSort: 'dueDate',
  canExport: true,
  fields: [
    field('entryNumber', 'رقم الحركة', 'Entry no.', 'Number'),
    field('partnerName', 'اسم الطرف', 'Partner', 'Text'),
    field('kind', 'النوع', 'Kind', 'Enum'),
    field('sourceNumber', 'رقم المستند', 'Document no.', 'Text'),
    field('date', 'التاريخ', 'Date', 'Date'),
    field('dueDate', 'تاريخ الاستحقاق', 'Due date', 'Date'),
    field('currencyCode', 'العملة', 'Currency', 'Text'),
    field('amount', 'المبلغ', 'Amount', 'Money'),
    field('remaining', 'المتبقي', 'Remaining', 'Money'),
    field('isOpen', 'مفتوح', 'Open', 'Boolean'),
    field('onHold', 'موقوف عن السداد', 'On hold', 'Boolean'),
    field('partnerId', 'الطرف', 'Partner', 'Id', { hidden: true }),
    field('role', 'الدفتر', 'Ledger', 'Enum', { hidden: true }),
    field('companyId', 'الشركة', 'Company', 'Id', { hidden: true }),
  ],
} satisfies S['ListDefinitionDto'];

const OPEN_ITEM_ROWS: OpenItemRow[] = [
  ...OPEN_ITEMS.map((i) => ({ ...i, partnerCode: 'C-0001', partnerName: 'أسواق النور', isReversal: false, onHold: i.onHold ?? false })),
  { ...OPEN_ITEMS[0], id: 'e0', entryNumber: 1002, kind: 'Invoice' as const, sourceNumber: 'INV-2026-00388', date: '2026-08-20', dueDate: '2026-09-19', amount: 9800, amountBase: 9800, remaining: 0, remainingBase: 0, isOpen: false, partnerCode: 'C-0001', partnerName: 'أسواق النور', isReversal: false, onHold: false },
].sort((a, b) => b.date.localeCompare(a.date));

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

const partnersList = list(PARTNERS_LIST, PARTNER_ROWS);
const openItemsList = list(OPEN_ITEMS_LIST, OPEN_ITEM_ROWS);

export const partnersMock: ModuleMock = {
  module: 'partners',
  permissions: [...allActions('bp.partners', 'bp.setup', 'bp.ledger', 'bp.settlements', 'bp.reports'), 'sensitive.exceedCreditLimit'],
  async handler(route, request) {
    const { method, path, url, body } = request;
    if (await partnersList(route, request)) return true;
    if (await openItemsList(route, request)) return true;
    switch (`${method} ${path}`) {
      case 'GET /api/partners/groups':
        return ok(route, PARTNER_GROUPS);
      case 'GET /api/partners/payment-terms':
        return ok(route, PAYMENT_TERMS);
      case 'GET /api/partners/p1':
        return ok(route, PARTNER_P1);
      case 'GET /api/partners/p1/balance':
        return ok(route, BALANCE);
      case 'GET /api/partners/p1/credit-exposure':
        return ok(route, EXPOSURE);
      case 'GET /api/partners/p1/open-items':
        return ok(route, OPEN_ITEMS);
      case 'GET /api/partners/reports/aging':
        return ok(route, aging(url.searchParams.get('PartnerId')));
      case 'POST /api/partners/check':
        return ok(route, { errors: [], duplicates: [] } satisfies S['CheckPartnerResult']);
      case 'POST /api/partners': {
        if (!String(body?.['nameAr'] ?? '').trim()) return fail(route, 400, 'VALIDATION_FAILED', { errors: { nameAr: ['REQUIRED'] } });
        return ok(route, { ...PARTNER_P1, id: 'p1', nameAr: String(body?.['nameAr']), nameEn: String(body?.['nameEn'] ?? '') || PARTNER_P1.nameEn });
      }
    }
    return false;
  },
};
