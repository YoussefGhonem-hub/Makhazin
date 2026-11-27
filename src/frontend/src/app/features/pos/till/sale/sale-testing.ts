import type {
  CatalogItem,
  CatalogUnit,
  PaymentMethodDto,
  PricingSnapshot,
  SnapshotCashier,
  SnapshotEReceipt,
  SnapshotTaxes,
  TaxCodeSnapshot,
} from '../../../../core/api/api-pos.types';
import type { TillPricingContext } from '../engine/sale-pricing';
import { taxRoundingRulesFor } from '../engine/tax-calculator';

/**
 * A small Egyptian till for the unit tests of the till's builders (no test-runner imports, so the app build type-checks it; nothing in
 * the app imports it): VAT 14% (T1/V009) on tax-inclusive shelf prices, a piece item at 114, one at 57 and a weighed one at 80 per kg,
 * cash and card, an e-receipt profile.
 */
export const T = {
  company: 'co-1',
  pcs: 'u-pcs',
  kg: 'u-kg',
  std: 'cat-std',
  list: 'pl-retail',
  vat: 'tax-vat14',
  a: 'item-a',
  b: 'item-b',
  w: 'item-w',
} as const;

export const VAT14: TaxCodeSnapshot = {
  id: T.vat,
  code: 'VAT14',
  nameAr: 'ضريبة القيمة المضافة',
  nameEn: 'VAT',
  kind: 'Vat',
  rateKind: 'Percent',
  calculationOrder: 100,
  compoundBase: true,
  includedInLaterBases: false,
  outputPurpose: 'outputVat',
  inputPurpose: 'inputVat',
  authorityTaxType: 'T1',
  authoritySubtype: 'V009',
};

const pcs = { unitId: T.pcs, code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, decimals: 0, isBase: true, isWeight: false };
const kg = { unitId: T.kg, code: 'KG', nameAr: 'كجم', nameEn: 'kg', factor: 1, decimals: 3, isBase: true, isWeight: true };

function item(id: string, code: string, nameAr: string, o: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id,
    code,
    nameAr,
    nameEn: code,
    type: 'Stockable',
    tracking: 'None',
    baseUnitId: T.pcs,
    salesUnitId: null,
    taxCategoryId: T.std,
    isWeighed: false,
    scaleCode: null,
    isActive: true,
    salesBlocked: false,
    templateId: null,
    units: [pcs],
    barcodes: [],
    updatedAt: null,
    groupId: null,
    taxCode: { type: 'EGS', code: `EG-123456789-${code}` },
    ...o,
  };
}

export const ITEMS: CatalogItem[] = [
  item(T.a, 'RICE', 'أرز', { barcodes: [{ barcode: '6221234567890', unitId: null, isPrimary: true }] }),
  item(T.b, 'OIL', 'زيت'),
  item(T.w, 'CHEESE', 'جبن', { baseUnitId: T.kg, units: [kg], isWeighed: true, scaleCode: '123' }),
];

export const UNITS: CatalogUnit[] = [
  { id: T.pcs, code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', decimals: 0, isWeight: false },
  { id: T.kg, code: 'KG', nameAr: 'كجم', nameEn: 'kg', decimals: 3, isWeight: true },
];

export const PRICING: PricingSnapshot = {
  generatedAt: '2026-11-20T06:00:00Z',
  companyId: T.company,
  baseCurrency: 'EGP',
  date: '2026-11-20',
  priceLists: [
    {
      id: T.list,
      code: 'RETAIL',
      nameAr: 'قطاعي',
      nameEn: 'Retail',
      kind: 'Retail',
      currencyCode: 'EGP',
      pricesIncludeTax: true,
      isDefault: true,
      companyId: null,
      validFrom: null,
      validTo: null,
      isActive: true,
      lines: [
        { id: 'pl-1', itemId: T.a, unitId: null, minQuantity: 0, unitPrice: 114, minimumPrice: null },
        { id: 'pl-2', itemId: T.b, unitId: null, minQuantity: 0, unitPrice: 57, minimumPrice: null },
        { id: 'pl-3', itemId: T.w, unitId: null, minQuantity: 0, unitPrice: 80, minimumPrice: null },
      ],
    },
  ],
  itemPrices: [],
  discountRules: [],
  customers: [],
};

export const TAXES: SnapshotTaxes = {
  rules: taxRoundingRulesFor('EG'),
  rates: [{ code: VAT14, rate: 14 }],
  categories: [{ id: T.std, code: 'STD', nameAr: 'عام', nameEn: 'Standard', isActive: true, codes: [{ taxCodeId: T.vat, code: 'VAT14', country: 'EG', direction: null }] }],
  defaultCategoryId: T.std,
};

export const METHODS: PaymentMethodDto[] = [
  { key: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash', treasuryAccountId: 'box-1', sortOrder: 1, isActive: true },
  { key: 'card', kind: 'Card', nameAr: 'بطاقة', nameEn: 'Card', treasuryAccountId: 'bank-1', sortOrder: 2, isActive: true },
];

export const CASHIER: SnapshotCashier = {
  userId: 'user-1',
  displayName: 'Sara',
  maxDiscountPercent: 10,
  cashPayoutLimit: 100,
  canReturn: false,
  canDiscountAboveLimit: false,
  canOverride: false,
  seesAllShifts: false,
  permissions: ['pos.sales.create', 'pos.shifts.create', 'pos.cashMovements.create'],
};

export const E_RECEIPT: SnapshotEReceipt = {
  typeVersion: '1.2',
  environment: 'PreProduction',
  portalUrl: 'https://preprod.invoicing.eta.gov.eg',
  enabledFrom: '2026-11-01',
  seller: {
    rin: '123456789',
    companyTradeName: 'شركة النور',
    branchCode: '0',
    branchAddress: { country: 'EG', governate: 'القاهرة', regionCity: 'مدينة نصر', street: 'شارع عباس', buildingNumber: '12', postalCode: '11371' },
    deviceSerialNumber: 'MKZ-0123456789ABCDEF',
    activityCode: '4711',
  },
  posState: 'Pending',
  currencyCode: 'EGP',
  buyerIdThreshold: 150000,
  submissionHours: 24,
  correctionHours: 96,
  alertHours: [12, 20, 24],
  unitTypes: { PCS: 'EA', KG: 'KGM' },
  paymentMethods: { Cash: 'C', Card: 'V', Other: 'O' },
  taxTypes: [{ taxCodeId: T.vat, code: 'VAT14', taxType: 'T1', subType: 'V009' }],
  issues: [],
};

/** The pricing context of the test till. */
export function pricingContext(o: Partial<TillPricingContext> = {}): TillPricingContext {
  return { pricing: PRICING, taxes: TAXES, item: (id) => ITEMS.find((i) => i.id === id), currency: 'EGP', date: '2026-11-20', country: 'EG', ...o };
}

export const LOOKUPS = {
  item: (id: string) => ITEMS.find((i) => i.id === id) ?? null,
  unit: (id: string) => UNITS.find((u) => u.id === id) ?? null,
};
