import { describe, expect, it } from 'vitest';
import type {
  CatalogItem,
  DiscountRuleInfo,
  PriceListInfo,
  PricingSnapshot,
  ScaleBarcodeFormatInfo,
  SnapshotTaxes,
  TaxCodeSnapshot,
} from '../../../../core/api/api-pos.types';
import { buildScaleBarcode, parseScaleBarcode, scaleLine } from './scale';
import { impliedDiscountPercent, priceReturn, priceSale, TillPricingError, type TillPricingContext } from './sale-pricing';
import { taxRoundingRulesFor } from './tax-calculator';

// The till's pipeline as the integration tests' Till driver runs it (PosFixtures.PriceResult / Return), with the server's mapping of
// a POS sale to tax lines (SalesDocumentPricer: LinePercent, LineAmount, free lines; the document discount). Every expected figure
// below is worked out by hand from the C# algorithm (TaxCalculator.Calculate, PricingRules.Resolve, SalesLineMath).

const guid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const COMPANY = guid(1);
const PCS = guid(2);
const KG = guid(3);
const STD = guid(4);
const RETAIL = guid(5);

function unit(unitId: string, code: string, isWeight = false) {
  return { unitId, code, nameAr: code, nameEn: code, factor: 1, decimals: isWeight ? 3 : 0, isBase: true, isWeight };
}

function item(id: string, code: string, o: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id,
    code,
    nameAr: code,
    nameEn: code,
    type: 'Stockable',
    tracking: 'None',
    baseUnitId: PCS,
    salesUnitId: null,
    taxCategoryId: STD,
    isWeighed: false,
    scaleCode: null,
    isActive: true,
    salesBlocked: false,
    templateId: null,
    units: [unit(PCS, 'PCS')],
    barcodes: [],
    updatedAt: null,
    groupId: null,
    ...o,
  };
}

function retailList(prices: [string, number][]): PriceListInfo {
  return {
    id: RETAIL,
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
    lines: prices.map(([itemId, unitPrice], k) => ({ id: guid(900 + k), itemId, unitId: null, minQuantity: 0, unitPrice, minimumPrice: null })),
  };
}

function rule(id: string, code: string, o: Partial<DiscountRuleInfo>): DiscountRuleInfo {
  return {
    id, code, nameAr: code, nameEn: code, kind: 'Percent', value: 0, itemId: null, itemGroupId: null, customerId: null, partnerGroupId: null, minQuantity: 0,
    buyQuantity: 0, freeQuantity: 0, freeItemId: null, currencyCode: null, validFrom: null, validTo: null, priority: 100, stackable: false, companyId: null,
    isActive: true, ...o,
  };
}

function taxes(country: 'EG' | 'SA', code: TaxCodeSnapshot, rate: number): SnapshotTaxes {
  return {
    rules: taxRoundingRulesFor(country),
    rates: [{ code, rate }],
    categories: [{ id: STD, code: 'STD', nameAr: 'عام', nameEn: 'Standard', isActive: true, codes: [{ taxCodeId: code.id ?? '', code: code.code, country, direction: null }] }],
    defaultCategoryId: STD,
  };
}

function context(pricing: PricingSnapshot, tax: SnapshotTaxes, items: CatalogItem[], o: Partial<TillPricingContext> = {}): TillPricingContext {
  return { pricing, taxes: tax, item: (id) => items.find((i) => i.id === id), currency: pricing.baseCurrency, date: '2026-11-20', ...o };
}

function snapshot(currency: string, lists: PriceListInfo[], rules: DiscountRuleInfo[]): PricingSnapshot {
  return { generatedAt: '2026-11-20T06:00:00Z', companyId: COMPANY, baseCurrency: currency, date: '2026-11-20', priceLists: lists, itemPrices: [], discountRules: rules, customers: [] };
}

function errorOf(action: () => unknown): TillPricingError {
  try {
    action();
  } catch (e) {
    if (e instanceof TillPricingError) return e;
    throw e;
  }
  throw new Error('Expected a TillPricingError.');
}

// ------------------------------------------------------------------------------------------------
// Egypt (EgyptEta): T1 VAT 14% on tax-inclusive shelf prices
// ------------------------------------------------------------------------------------------------

const VAT14: TaxCodeSnapshot = {
  id: guid(10), code: 'T1-V009', nameAr: 'ض.ق.م', nameEn: 'VAT', kind: 'Vat', rateKind: 'Percent', calculationOrder: 100, compoundBase: true,
  includedInLaterBases: false, outputPurpose: 'outputVat', inputPurpose: 'inputVat', authorityTaxType: 'T1', authoritySubtype: 'V009',
};

const A = guid(20); // 114.00, the item's own category
const B = guid(21); // 57.00, the company's default category, a 10% rule
const C = guid(22); // 80.00 per kg, weighed (scale code 123)
const D = guid(23); // 10.00, buy 3 get 1 free
const NO_PRICE = guid(24);
const B_RULE = guid(30);
const D_DEAL = guid(31);
const GROUP_RULE = guid(32);
const VIP_GROUP = guid(40);
const CUSTOMER = guid(41);

const egItems = [
  item(A, 'A'),
  item(B, 'B', { taxCategoryId: null }),
  item(C, 'C', { baseUnitId: KG, units: [unit(KG, 'KG', true)], isWeighed: true, scaleCode: '123' }),
  item(D, 'D'),
  item(NO_PRICE, 'X'),
];
const egPricing = snapshot('EGP', [retailList([[A, 114], [B, 57], [C, 80], [D, 10]])], [
  rule(B_RULE, 'B10', { itemId: B, value: 10 }),
  rule(D_DEAL, 'D3G1', { kind: 'FreeGoods', itemId: D, buyQuantity: 3, freeQuantity: 1 }),
  rule(GROUP_RULE, 'VIP20', { itemId: A, partnerGroupId: VIP_GROUP, value: 20 }),
]);
const egTaxes = taxes('EG', VAT14, 14);
const eg = (o: Partial<TillPricingContext> = {}): TillPricingContext => context(egPricing, egTaxes, egItems, { country: 'EG', ...o });

const scaleFormat: ScaleBarcodeFormatInfo = {
  id: guid(50), code: 'W', nameAr: 'وزن', nameEn: 'Weight', prefix: '21', itemCodeLength: 5, valueKind: 'Weight', valueLength: 5, valueDecimals: 3,
  hasCheckDigit: true, totalLength: 13, weightUnitCode: 'KG', isActive: true,
};

describe('an Egyptian sale (EgyptEta)', () => {
  it('prices the lines, the rule discount and a scale label to the payable the server posts', () => {
    // The scale label: 1.255 kg of the item with scale code 123 at 80.00 → 1.255 kg, 100.40.
    const label = buildScaleBarcode(scaleFormat, '123', 1.255);
    const reading = parseScaleBarcode(label, [scaleFormat]);
    const weighed = egItems.find((i) => i.scaleCode === String(Number(reading?.itemCode)));
    expect(weighed?.id).toBe(C);
    expect(scaleLine(false, reading?.value ?? 0, 80)).toEqual({ quantity: 1.255, amount: 100.4 });

    const sale = priceSale(eg(), [
      { itemId: A, quantity: 2 },
      { itemId: B, quantity: 3 },
      { itemId: C, quantity: 1.255, barcode: label, scaleWeight: 1.255 },
    ]);

    // What the sync item carries: the list price, the rule discount as resolved, no manual discount.
    expect(sale.lines).toEqual([
      { itemId: A, quantity: 2, unitPrice: 114, unitId: PCS, ruleDiscountPercent: 0, ruleDiscountAmount: 0, discountRuleIds: null, discountPercent: null,
        isFree: false, barcode: null, scaleWeight: null, description: null },
      { itemId: B, quantity: 3, unitPrice: 57, unitId: PCS, ruleDiscountPercent: 10, ruleDiscountAmount: 0, discountRuleIds: [B_RULE], discountPercent: null,
        isFree: false, barcode: null, scaleWeight: null, description: null },
      { itemId: C, quantity: 1.255, unitPrice: 80, unitId: KG, ruleDiscountPercent: 0, ruleDiscountAmount: 0, discountRuleIds: null, discountPercent: null,
        isFree: false, barcode: label, scaleWeight: 1.255, description: null },
    ]);
    expect(sale.listPrices).toEqual([114, 57, 80]);
    expect(sale.pricesIncludeTax).toBe(true);

    // A: 114 / 1.14 = 100.00000 × 2; B: 50.00000 × 3 less the rule's 17.1 inclusive (15.00000 net); C: 80 / 1.14 = 70.17544 × 1.255.
    const [a, b, c] = sale.result.lines;
    expect([a.unitPrice, a.salesTotal, a.discount, a.net, a.taxTotal, a.total]).toEqual([100, 200, 0, 200, 28, 228]);
    expect([b.unitPrice, b.salesTotal, b.discount, b.net, b.taxTotal, b.total]).toEqual([50, 150, 15, 135, 18.9, 153.9]);
    expect([c.unitPrice, c.salesTotal, c.discount, c.net, c.taxTotal, c.total, c.postingNet]).toEqual([70.17544, 88.07018, 0, 88.07018, 12.33, 100.40018, 88.07]);
    expect([sale.result.salesTotal, sale.result.discountTotal, sale.result.netAmount, sale.result.authorityTotal]).toEqual([438.07018, 15, 423.07018, 482.30018]);
    expect([sale.result.netTotal, sale.result.taxTotal, sale.result.roundingAdjustment, sale.result.total, sale.result.payable]).toEqual([423.07, 59.23, 0, 482.3, 482.3]);
    expect(sale.total).toBe(482.3);
    expect(sale.result.authorityTotals).toEqual([{ taxType: 'T1', amount: 59.23 }]);
    expect([sale.result.country, sale.result.currencyCode]).toEqual(['EG', 'EGP']);
    expect(a.resolution).toEqual([{ source: 'ItemCategory', codes: ['T1-V009'], applied: true, categoryId: STD }]);
    expect(b.resolution[0].source).toBe('CompanyDefault');
  });

  it('takes a manual line discount and the receipt discount as the server spreads it', () => {
    // A lower typed price (108.30 for 114.00) is a 5% line discount; the receipt's 10% is spread by net amount before tax.
    expect(impliedDiscountPercent(114, 108.3)).toBe(5);
    const sale = priceSale(eg(), [{ itemId: A, quantity: 2, discountPercent: 5 }, { itemId: B, quantity: 3 }], 10);
    expect(sale.lines[0].discountPercent).toBe(5);
    const [a, b] = sale.result.lines;
    // A: 200 less 10 (5%) less 19 (its share of 32.5); B: 150 less 15 (the rule) less 13.5.
    expect([a.discount, a.net, a.taxTotal, a.total]).toEqual([29, 171, 23.94, 194.94]);
    expect([b.discount, b.net, b.taxTotal, b.total]).toEqual([28.5, 121.5, 17.01, 138.51]);
    expect([sale.result.netTotal, sale.result.taxTotal, sale.result.payable]).toEqual([292.5, 40.95, 333.45]);
  });

  it('keeps a typed higher price and its tax', () => {
    const sale = priceSale(eg(), [{ itemId: A, quantity: 1, priceOverride: 120 }]);
    expect([sale.lines[0].unitPrice, sale.listPrices[0]]).toEqual([120, 114]);
    const [a] = sale.result.lines;
    // 120 / 1.14 = 105.263157… → 105.26316; T1 14.7368424 → 14.74; the line 120.00316, the receipt 120.00.
    expect([a.unitPrice, a.net, a.taxTotal, a.total]).toEqual([105.26316, 105.26316, 14.74, 120.00316]);
    expect([sale.result.netTotal, sale.result.taxTotal, sale.result.payable]).toEqual([105.26, 14.74, 120]);
  });

  it("adds a quantity deal's free line after its line, at the list price and 100% off", () => {
    const sale = priceSale(eg(), [{ itemId: D, quantity: 3 }]);
    expect(sale.lines).toEqual([
      { itemId: D, quantity: 3, unitPrice: 10, unitId: PCS, ruleDiscountPercent: 0, ruleDiscountAmount: 0, discountRuleIds: [D_DEAL], discountPercent: null,
        isFree: false, barcode: null, scaleWeight: null, description: null },
      { itemId: D, quantity: 1, unitPrice: 10, unitId: PCS, ruleDiscountPercent: 100, ruleDiscountAmount: 0, discountRuleIds: [D_DEAL], discountPercent: null,
        isFree: true, description: null },
    ]);
    expect(sale.listPrices).toEqual([10, 10]);
    const [paid, free] = sale.result.lines;
    // 10 / 1.14 = 8.77193; 3 × = 26.31579, T1 3.68; the free line's discount is its whole sales total.
    expect([paid.salesTotal, paid.taxTotal, paid.total]).toEqual([26.31579, 3.68, 29.99579]);
    expect([free.salesTotal, free.discount, free.net, free.taxTotal, free.total]).toEqual([8.77193, 8.77193, 0, 0, 0]);
    expect([sale.result.netTotal, sale.result.taxTotal, sale.result.payable]).toEqual([26.32, 3.68, 30]);
  });

  it("gives a customer its group's rules, from the snapshot or from the customer's own group", () => {
    // VIP20 is 20% off A for the VIP group: 114 less 22.8 inclusive → net 80.00, T1 11.20, 91.20.
    expect(priceSale(eg(), [{ itemId: A, quantity: 1 }]).total).toBe(114);
    const vip = priceSale(eg({ customerId: CUSTOMER, partnerGroupId: VIP_GROUP }), [{ itemId: A, quantity: 1 }]);
    expect([vip.lines[0].ruleDiscountPercent, vip.lines[0].discountRuleIds]).toEqual([20, [GROUP_RULE]]);
    expect([vip.result.lines[0].discount, vip.result.lines[0].net, vip.result.taxTotal, vip.total]).toEqual([20, 80, 11.2, 91.2]);
    const listed = { ...egPricing, customers: [{ customerId: CUSTOMER, priceListId: null, partnerGroupId: VIP_GROUP, salesRepId: null }] };
    expect(priceSale(context(listed, egTaxes, egItems, { customerId: CUSTOMER }), [{ itemId: A, quantity: 1 }]).total).toBe(91.2);
  });

  it('refuses what it cannot price, with the line and the item', () => {
    expect(errorOf(() => priceSale(eg(), [])).code).toBe('noLines');
    expect(errorOf(() => priceSale(eg(), [{ itemId: guid(99), quantity: 1 }]))).toMatchObject({ code: 'unknownItem', lineIndex: 0, itemId: guid(99) });
    expect(errorOf(() => priceSale(eg(), [{ itemId: A, quantity: 1 }, { itemId: NO_PRICE, quantity: 1 }]))).toMatchObject({ code: 'noPrice', lineIndex: 1 });
    expect(errorOf(() => priceSale(eg(), [{ itemId: A, quantity: 1, unitId: KG }])).code).toBe('unknownUnit');
    expect(errorOf(() => priceSale(eg(), [{ itemId: A, quantity: 0 }])).code).toBe('invalidLine');
    expect(errorOf(() => priceSale(eg(), [{ itemId: A, quantity: 1, discountPercent: 120 }])).code).toBe('invalidDiscount');
    expect(errorOf(() => priceSale(eg(), [{ itemId: A, quantity: 1 }], -5)).code).toBe('invalidDiscount');
    // A typed price prices an item the snapshot has no price for.
    expect(priceSale(eg(), [{ itemId: NO_PRICE, quantity: 2, priceOverride: 11.4 }]).total).toBe(22.8);
  });

  it("credits a return at the sale line's net per unit, before tax (PosFixtures.Return)", () => {
    const sale = priceSale(eg(), [{ itemId: A, quantity: 2 }, { itemId: B, quantity: 3 }, { itemId: C, quantity: 1.255 }]);
    const [, b, c] = sale.result.lines;
    const result = priceReturn(egTaxes.rules, [
      { quantity: 1, postingNet: b.postingNet, soldQuantity: 3, taxes: b.taxes },
      { quantity: 1.255, postingNet: c.postingNet, soldQuantity: 1.255, taxes: c.taxes },
    ]);
    // B: 135 / 3 = 45; C: 88.07 / 1.255 = 70.175299 → 1.255 × = 88.07000 net, T1 12.33.
    expect(result.pricesIncludeTax).toBe(false);
    expect(result.lines.map((l) => [l.unitPrice, l.net, l.taxTotal, l.total])).toEqual([[45, 45, 6.3, 51.3], [70.175299, 88.07, 12.33, 100.4]]);
    expect([result.netTotal, result.taxTotal, result.payable, result.authorityTotal]).toEqual([133.07, 18.63, 151.7, 151.7]);
  });
});

describe('the implied discount of a lower typed price', () => {
  it.each([
    [114, 108.3, 5],
    [3, 1, 66.6667],
    [100, 100, 0],
    [100, 120, 0],
    [100, 0, 100],
    [0, 5, 0],
    [57.5, 51.75, 10],
  ])('list %d typed %d → %d%%', (list, typed, percent) => {
    expect(impliedDiscountPercent(list, typed)).toBe(percent);
  });
});

// ------------------------------------------------------------------------------------------------
// Saudi Arabia (SaudiZatca): VAT 15% on tax-inclusive prices, the category VAT on document level, the payable rounding
// ------------------------------------------------------------------------------------------------

const VAT15: TaxCodeSnapshot = { id: guid(60), code: 'VAT15', nameAr: 'ضريبة', nameEn: 'VAT', kind: 'Vat', compoundBase: true, category: 'S', outputPurpose: 'outputVat' };
const S1 = guid(61); // 1000.00 (the ZATCA "payable rounding" sample)
const S2 = guid(62); // 10.00
const S3 = guid(63); // 57.50, a 10% rule
const S3_RULE = guid(64);
const saItems = [item(S1, 'S1'), item(S2, 'S2'), item(S3, 'S3')];
const saPricing = snapshot('SAR', [{ ...retailList([[S1, 1000], [S2, 10], [S3, 57.5]]), currencyCode: 'SAR' }], [rule(S3_RULE, 'S310', { itemId: S3, value: 10 })]);
const saTaxes = taxes('SA', VAT15, 15);
const sa = (): TillPricingContext => context(saPricing, saTaxes, saItems, { country: 'SA' });

describe('a Saudi sale (SaudiZatca)', () => {
  it('comes back to the shelf prices per line while the category VAT is computed on the document', () => {
    const sale = priceSale(sa(), [
      { itemId: S1, quantity: 1 },
      { itemId: S2, quantity: 7 },
      { itemId: S3, quantity: 2 },
    ]);
    const [s1, s2, s3] = sale.result.lines;
    // S1: 869.565217 → 869.57, VAT 130.4355 → 130.44, taken back to 130.43 so the line is 1000.00 (KSA-12).
    expect([s1.unitPrice, s1.net, s1.taxTotal, s1.total]).toEqual([869.565217, 869.57, 130.43, 1000]);
    // S2: 8.695652 × 7 = 60.87, VAT 9.13: 70.00.
    expect([s2.unitPrice, s2.net, s2.taxTotal, s2.total]).toEqual([8.695652, 60.87, 9.13, 70]);
    // S3: 50 × 2 = 100 less the rule's 11.50 inclusive (10.00 net): 90.00, VAT 13.50, 103.50.
    expect([s3.unitPrice, s3.salesTotal, s3.discount, s3.net, s3.taxTotal, s3.total]).toEqual([50, 100, 10, 90, 13.5, 103.5]);
    // The category: 1020.44 × 15% = 153.066 → 153.07, one halala above the lines' 153.06: the payable rounding takes it back.
    expect(sale.result.categories).toEqual([{ category: 'S', rate: 15, exemptionReasonCode: null, taxableAmount: 1020.44, taxAmount: 153.07 }]);
    expect(sale.result.taxes.map((t) => [t.base, t.lineAmount, t.amount])).toEqual([[1020.44, 153.06, 153.07]]);
    expect([sale.result.netTotal, sale.result.taxTotal, sale.result.authorityTotal, sale.result.roundingAdjustment, sale.result.payable]).toEqual([
      1020.44, 153.07, 1173.51, -0.01, 1173.5,
    ]);
    expect(sale.total).toBe(1173.5);
  });

  it('credits a return before tax, so the category VAT of the net comes back', () => {
    const sale = priceSale(sa(), [{ itemId: S1, quantity: 1 }]);
    const [s1] = sale.result.lines;
    expect(sale.total).toBe(1000);
    const result = priceReturn(saTaxes.rules, [{ quantity: 1, postingNet: s1.postingNet, soldQuantity: 1, taxes: s1.taxes }]);
    // 869.57 net, VAT 130.44 (869.57 × 15% = 130.4355): the credit note's 1000.01, as P12 credits it.
    expect([result.lines[0].unitPrice, result.netTotal, result.taxTotal, result.roundingAdjustment, result.payable]).toEqual([869.57, 869.57, 130.44, 0, 1000.01]);
  });
});
