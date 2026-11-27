import { describe, expect, it } from 'vitest';
import type { TaxCalculationTax, TaxCodeSnapshot, TaxRoundingRules } from '../../../../core/api/api-pos.types';
import { add, div, mul, round, sub, sum } from './decimal';
import {
  allocate,
  calculateTaxes,
  inclusiveFactor,
  TAX_CODE_NOT_ALLOWED,
  TAX_INVALID_DISCOUNT,
  TAX_INVALID_LINE,
  TaxCalculationError,
  taxRoundingRulesFor,
  type CalculatedDocument,
  type CalculatedLine,
  type TaxCalculationLine,
} from './tax-calculator';

// The parity proof of the port: the cases of the server's TaxCalculatorTests.cs (UnitTests), same inputs, same expected figures.

const Eta = taxRoundingRulesFor('EG');
const Zatca = taxRoundingRulesFor('SA');
const PerLine = taxRoundingRulesFor('AE');

let ids = 0;
const newId = (): string => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

// Egyptian codes configured as the seeded ones (T1 on net + table tax + taxable fees + value difference; T2 on net + fees + T3).
function T(type: string, kind: TaxCodeSnapshot['kind'], order: number, compound: boolean, included: boolean, rateKind: TaxCodeSnapshot['rateKind'] = 'Percent'): TaxCodeSnapshot {
  return {
    id: newId(),
    code: type,
    nameAr: type,
    nameEn: type,
    kind,
    rateKind,
    calculationOrder: order,
    compoundBase: compound,
    includedInLaterBases: included,
    authorityTaxType: type,
    authoritySubtype: `${type}-sub`,
    outputPurpose: 'outputVat',
    inputPurpose: 'inputVat',
  };
}

const Vat14 = T('T1', 'Vat', 100, true, false);
const Table = T('T2', 'TableTax', 50, true, true);
const TableFixed = T('T3', 'TableTax', 40, false, true, 'AmountPerUnit');
const Wht: TaxCodeSnapshot = { ...T('T4', 'Withholding', 200, false, false), outputPurpose: 'withholdingTaxReceivable' };

function Vat(code = 'VAT', category: string | null = 'S'): TaxCodeSnapshot {
  return { id: newId(), code, kind: 'Vat', compoundBase: true, category, outputPurpose: 'outputVat', inputPurpose: 'inputVat' };
}

function Zero(reason: string): TaxCodeSnapshot {
  return { id: newId(), code: `Z-${reason}`, kind: 'ZeroRated', category: 'Z', exemptionReasonCode: reason, outputPurpose: 'outputVat' };
}

const tx = (code: TaxCodeSnapshot, rate: number, amount: number | null = null): TaxCalculationTax => ({ code, rate, amount });
const Line = (quantity: number, price: number, ...taxes: TaxCalculationTax[]): TaxCalculationLine => ({ quantity, unitPrice: price, taxes });
const Calc = (rules: TaxRoundingRules, inclusive: boolean, ...lines: TaxCalculationLine[]): CalculatedDocument =>
  calculateTaxes({ rules, pricesIncludeTax: inclusive, lines });
const Tax = (line: CalculatedLine, code: string): number | undefined => line.taxes.find((t) => t.code.code === code)?.amount;

function assertIdentities(r: CalculatedDocument): void {
  const cur = r.rules.currencyDecimals;
  expect(r.total).toBe(sum([r.netTotal, r.taxTotal, -round(r.itemsDiscountTotal, cur), -round(r.extraDiscount, cur), r.roundingAdjustment]));
  expect(r.payable).toBe(sub(r.total, r.withholdingTotal));
  expect(r.netTotal).toBe(sum(r.lines.map((l) => l.postingNet)));
  expect(r.taxTotal).toBe(sum(r.taxes.filter((t) => !t.isWithholding).map((t) => t.amount)));
  for (const value of [r.netTotal, r.taxTotal, r.withholdingTotal, r.total, r.payable, r.roundingAdjustment]) {
    expect(value).toBe(round(value, cur));
  }
}

function errorOf(action: () => unknown): TaxCalculationError {
  try {
    action();
  } catch (e) {
    if (e instanceof TaxCalculationError) return e;
    throw e;
  }
  throw new Error('Expected a TaxCalculationError.');
}

describe('decimal sums (the server adds decimals exactly)', () => {
  it('adds and subtracts decimal figures without binary noise, also between close large figures', () => {
    expect(add(0.1, 0.2)).toBe(0.3);
    expect(sub(6.98, 6.84)).toBe(0.14);
    expect(sub(2500000.11, 2500000)).toBe(0.11);
    expect(sum([1000, 70, 103.5, -0.01])).toBe(1173.49);
    expect(sum(Array.from({ length: 250 }, () => 0.07))).toBe(17.5);
    expect(sub(1, 1)).toBe(0);
    expect(Object.is(sub(0.1, 0.1), 0)).toBe(true);
  });
});

describe('tax calculator: the official ETA sample (TaxCalculatorTests)', () => {
  const EtaRates: [string, number][] = [
    ['T1', 14], ['T2', 12], ['T3', 0], ['T4', 5], ['T5', 14], ['T6', 0], ['T7', 10], ['T8', 14], ['T9', 12], ['T10', 10], ['T11', 14], ['T12', 12],
    ['T13', 10], ['T14', 14], ['T15', 12], ['T16', 10], ['T17', 10], ['T18', 14], ['T19', 12], ['T20', 10],
  ];

  function etaSampleCodes(): Map<string, TaxCodeSnapshot> {
    const codes = new Map<string, TaxCodeSnapshot>([['T1', Vat14], ['T2', Table], ['T3', TableFixed], ['T4', Wht]]);
    for (let i = 5; i <= 20; i++) {
      // T5–T12 are taxable fees (in the T1 and T2 bases); T13–T20 the same fees, non-taxable. T6 is the stamping tax as an amount.
      codes.set(`T${i}`, T(`T${i}`, 'Other', 10, false, i <= 12, i === 6 ? 'AmountPerUnit' : 'Percent'));
    }
    return codes;
  }

  const etaSampleTaxes = (codes: Map<string, TaxCodeSnapshot>): TaxCalculationTax[] =>
    EtaRates.map(([type, rate]) => tx(codes.get(type) as TaxCodeSnapshot, rate, type === 'T3' ? 30 : type === 'T6' ? 60 : null));

  it('reproduces the sample with all twenty tax types to the piaster', () => {
    const codes = etaSampleCodes();
    const result = calculateTaxes({
      rules: Eta,
      lines: [
        { quantity: 5, unitPrice: 189.4, discountPercent: 7, itemsDiscount: 5, valueDifference: 7, taxes: etaSampleTaxes(codes) },
        { quantity: 7, unitPrice: 94.7, discountAmount: 10, itemsDiscount: 9, valueDifference: 6, taxes: etaSampleTaxes(codes) },
      ],
      extraDiscount: 5,
    });

    const first = result.lines[0];
    expect([first.salesTotal, first.discount, first.net]).toEqual([947, 66.29, 880.71]);
    const expected1 = [
      272.07, 208.22, 30, 43.79, 123.3, 60, 88.07, 123.3, 105.69, 88.07, 123.3, 105.69, 88.07, 123.3, 105.69, 88.07, 88.07, 123.3, 105.69, 88.07,
    ];
    expect(expected1.map((_, i) => Tax(first, `T${i + 1}`))).toEqual(expected1);
    expect(first.payable).toBe(2969.89);

    const second = result.lines[1];
    expect([second.salesTotal, second.discount, second.net]).toEqual([662.9, 10, 652.9]);
    const expected2 = [
      205.47, 157.25, 30, 32.2, 91.41, 60, 65.29, 91.41, 78.35, 65.29, 91.41, 78.35, 65.29, 91.41, 78.35, 65.29, 65.29, 91.41, 78.35, 65.29,
    ];
    expect(expected2.map((_, i) => Tax(second, `T${i + 1}`))).toEqual(expected2);
    expect(second.payable).toBe(2226.61);

    // The header: totalSalesAmount, totalDiscountAmount, netAmount, taxTotals per type, items and extra discounts, totalAmount.
    expect([result.salesTotal, result.discountTotal, result.netAmount, result.itemsDiscountTotal, result.extraDiscount]).toEqual([1609.9, 76.29, 1533.61, 14, 5]);
    expect(Object.fromEntries(result.authorityTotals.map((t) => [t.taxType, t.amount]))).toEqual({
      T1: 477.54, T2: 365.47, T3: 60, T4: 75.99, T5: 214.71, T6: 120, T7: 153.36, T8: 214.71, T9: 184.04, T10: 153.36, T11: 214.71, T12: 184.04,
      T13: 153.36, T14: 214.71, T15: 184.04, T16: 153.36, T17: 153.36, T18: 214.71, T19: 184.04, T20: 153.36,
    });
    expect(result.authorityTotals.map((t) => t.taxType)).toEqual(EtaRates.map(([type]) => type));
    expect(result.authorityTotal).toBe(5191.5);

    // The posting figures agree with it: what the customer pays is the ETA totalAmount; withholding apart.
    expect([result.payable, result.withholdingTotal, result.roundingAdjustment]).toEqual([5191.5, 75.99, 0]);
    assertIdentities(result);
  });

  it('keeps five decimals on the line and posts two (the XML sample)', () => {
    const exportCode: TaxCodeSnapshot = { id: newId(), code: 'T1-V001', kind: 'ZeroRated', authorityTaxType: 'T1', authoritySubtype: 'V001', isExport: true };
    const result = Calc(Eta, false, Line(100.12134, 100, tx(exportCode, 0)));
    expect([result.lines[0].salesTotal, result.lines[0].total, result.authorityTotal]).toEqual([10012.134, 10012.134, 10012.134]);
    expect(result.lines[0].taxes[0].amount).toBe(0);
    expect([result.netTotal, result.payable]).toEqual([10012.13, 10012.13]);
    assertIdentities(result);
  });
});

describe('tax calculator: the ZATCA SDK samples (TaxCalculatorTests)', () => {
  it('reproduces the simplified invoice sample to the halala', () => {
    // Simplified_Invoice.xml (SME00010): 33 × 3.00 and 3 × 34.00 at 15%.
    const vat = Vat();
    const result = Calc(Zatca, false, Line(33, 3, tx(vat, 15)), Line(3, 34, tx(vat, 15)));
    expect([result.lines[0].net, result.lines[0].taxTotal, result.lines[0].total]).toEqual([99, 14.85, 113.85]);
    expect([result.lines[1].net, result.lines[1].taxTotal, result.lines[1].total]).toEqual([102, 15.3, 117.3]);
    expect(result.categories).toEqual([{ category: 'S', rate: 15, exemptionReasonCode: null, taxableAmount: 201, taxAmount: 30.15 }]);
    expect([result.netAmount, result.authorityTotal, result.payable]).toEqual([201, 231.15, 231.15]);
    assertIdentities(result);
  });

  it('keeps a tax-inclusive price with the category VAT computed on document level (payable rounding sample)', () => {
    // A 1000.00 price including 15% VAT: price 869.57, line VAT 130.43 (KSA-12), category VAT 130.44, rounding −0.01, payable 1000.00.
    const result = Calc(Zatca, true, Line(1, 1000, tx(Vat(), 15)));
    const line = result.lines[0];
    expect(line.net).toBe(869.57);
    expect(round(line.unitPrice, 2)).toBe(869.57);
    expect([line.taxTotal, line.total]).toEqual([130.43, 1000]);
    expect(result.categories.map((c) => c.taxAmount)).toEqual([130.44]);
    expect([result.taxTotal, result.authorityTotal, result.roundingAdjustment, result.payable]).toEqual([130.44, 1000.01, -0.01, 1000]);
    assertIdentities(result);
  });

  it('splits the VAT breakdown by category (zero rated item sample)', () => {
    const result = Calc(Zatca, false, Line(1, 50, tx(Zero('VATEX-SA-35'), 0)), Line(1, 21.74, tx(Vat(), 15)));
    expect([result.lines[0].taxTotal, result.lines[0].total]).toEqual([0, 50]);
    expect([result.lines[1].taxTotal, result.lines[1].total]).toEqual([3.26, 25]);
    const z = result.categories.find((c) => c.category === 'Z');
    expect([z?.taxableAmount, z?.taxAmount, z?.exemptionReasonCode]).toEqual([50, 0, 'VATEX-SA-35']);
    const s = result.categories.find((c) => c.category === 'S');
    expect([s?.taxableAmount, s?.taxAmount]).toEqual([21.74, 3.26]);
    expect([result.netAmount, result.authorityTotal, result.payable]).toEqual([71.74, 75, 75]);
    assertIdentities(result);
  });

  it('computes the document VAT per category, within the SDK tolerance of the line VAT', () => {
    // 100 lines of 0.33 at 15%: each line rounds 0.0495 up to 0.05 (5.00 in all); the category's VAT is 33.00 × 15% = 4.95.
    const vat = Vat();
    const lines = Array.from({ length: 100 }, () => Line(1, 0.33, tx(vat, 15)));
    const zatca = Calc(Zatca, false, ...lines);
    expect(zatca.lines.every((l) => l.taxTotal === 0.05)).toBe(true);
    expect(zatca.taxTotal).toBe(4.95);
    expect(Math.abs(sub(zatca.taxTotal, sum(zatca.lines.map((l) => l.taxTotal))))).toBeLessThanOrEqual(zatca.lines.length * 0.01);
    expect(zatca.payable).toBe(37.95);
    assertIdentities(zatca);

    const eta = Calc(Eta, false, ...lines);
    expect([eta.taxTotal, eta.payable]).toEqual([5, 38]);
    assertIdentities(eta);
    expect(Calc(PerLine, false, ...lines).taxTotal).toBe(5);
  });
});

describe('tax calculator: rule-based cases (TaxCalculatorTests)', () => {
  it.each([
    [0.125, 2, 0.13],
    [-0.125, 2, -0.13],
    [2.675, 2, 2.68],
    [0.0049999, 2, 0],
    [32.195, 2, 32.2],
    [1.000005, 5, 1.00001],
    [123.4949, 2, 123.49],
    [123.4951, 2, 123.5],
  ])('rounds %d to %d decimals half away from zero: %d', (value, decimals, expected) => {
    expect(round(value, decimals)).toBe(expected);
  });

  it.each([
    [0.25, 14, 0.04],
    [0.1, 5, 0.01],
    [0.03, 15, 0],
    [0.7, 15, 0.11],
    [33.3, 15, 5],
  ])('rounds a tax on the half-halala boundary up: %d at %d%% = %d', (net, rate, expected) => {
    for (const rules of [Eta, Zatca, PerLine]) {
      const result = Calc(rules, false, Line(1, net, tx(Vat(), rate)));
      expect(result.lines[0].taxTotal).toBe(expected);
      expect(result.taxTotal).toBe(expected);
      assertIdentities(result);
    }
  });

  it('gives the same document for a tax-exclusive and a tax-inclusive price', () => {
    for (const rules of [Eta, Zatca, PerLine]) {
      const exclusive = Calc(rules, false, Line(3, 100, tx(Vat(), 14)));
      expect([exclusive.netTotal, exclusive.taxTotal, exclusive.payable]).toEqual([300, 42, 342]);
      const inclusive = Calc(rules, true, Line(3, 114, tx(Vat(), 14)));
      expect([inclusive.netTotal, inclusive.taxTotal, inclusive.payable]).toEqual([300, 42, 342]);
      expect(inclusive.lines[0].unitPrice).toBe(100);
      assertIdentities(inclusive);
    }
  });

  it('keeps the identities for a tax-inclusive price that does not divide evenly, and ZATCA pays the shelf price', () => {
    for (const gross of [10, 99.99, 1, 0.07, 1234.56]) {
      const zatca = Calc(Zatca, true, Line(7, gross, tx(Vat(), 15)));
      expect(zatca.payable).toBe(round(mul(7, gross), 2));
      expect(Math.abs(zatca.roundingAdjustment)).toBeLessThanOrEqual(0.01);
      assertIdentities(zatca);

      const eta = Calc(Eta, true, Line(7, gross, tx(Vat(), 14)));
      expect(Math.abs(sub(eta.payable, mul(7, gross)))).toBeLessThanOrEqual(0.01);
      assertIdentities(eta);
    }
  });

  it('puts the table tax in the VAT base, exclusive and inclusive', () => {
    // 100 net: table tax 8% = 8, VAT 14% on 108 = 15.12, total 123.12.
    const result = Calc(Eta, false, Line(1, 100, tx(Table, 8), tx(Vat14, 14)));
    expect(Tax(result.lines[0], 'T2')).toBe(8);
    expect(result.lines[0].taxes.find((t) => t.code.code === 'T1')?.base).toBe(108);
    expect(Tax(result.lines[0], 'T1')).toBe(15.12);
    expect(result.payable).toBe(123.12);
    assertIdentities(result);

    // The same price including both taxes comes back to a net of 100.
    const inclusive = Calc(Eta, true, Line(1, 123.12, tx(Table, 8), tx(Vat14, 14)));
    expect([inclusive.lines[0].net, inclusive.payable]).toEqual([100, 123.12]);

    // A fixed table tax per unit (T3) enters both later bases.
    const fixedTax = Calc(Eta, false, Line(10, 20, tx(TableFixed, 1.5), tx(Table, 8), tx(Vat14, 14)));
    expect([Tax(fixedTax.lines[0], 'T3'), Tax(fixedTax.lines[0], 'T2'), Tax(fixedTax.lines[0], 'T1')]).toEqual([15, 17.2, 32.51]);
    assertIdentities(fixedTax);
  });

  it('computes withholding apart: it lowers only what is paid', () => {
    const wht: TaxCodeSnapshot = { ...Wht, inputPurpose: 'withholdingTaxPayable' };
    for (const rules of [Eta, Zatca, PerLine]) {
      const result = calculateTaxes({ rules, direction: 'Input', lines: [Line(1, 1000, tx(Vat14, 14), tx(wht, 1))] });
      expect([result.taxTotal, result.withholdingTotal, result.total, result.payable]).toEqual([140, 10, 1140, 1130]);
      expect(result.taxes.find((t) => t.isWithholding)?.postingPurpose).toBe('withholdingTaxPayable');
      expect(result.lines[0].taxes.find((t) => t.isWithholding)?.base).toBe(1000);
      assertIdentities(result);
    }

    // ETA: the withholding base is the net amount less the items discount.
    const eta = Calc(Eta, false, { quantity: 1, unitPrice: 1000, itemsDiscount: 100, taxes: [tx(Vat14, 14), tx(Wht, 1)] });
    expect(eta.lines[0].taxes.find((t) => t.isWithholding)?.base).toBe(900);
    expect(eta.withholdingTotal).toBe(9);
  });

  it('spreads a document discount over the lines by net amount before tax', () => {
    const vat = Vat();
    const result = calculateTaxes({
      rules: Zatca,
      lines: [Line(1, 100, tx(vat, 15)), Line(1, 100, tx(vat, 15)), Line(1, 100, tx(vat, 15))],
      documentDiscount: { amount: 100 },
    });
    expect(result.lines.map((l) => l.discount)).toEqual([33.33, 33.33, 33.34]);
    expect([result.netTotal, result.taxTotal, result.payable]).toEqual([200, 30, 230]);
    assertIdentities(result);

    const percent = calculateTaxes({
      rules: Eta,
      lines: [Line(1, 100, tx(Vat14, 14)), Line(2, 25, tx(Vat14, 14))],
      documentDiscount: { percent: 10 },
    });
    expect(percent.lines.map((l) => l.discount)).toEqual([10, 5]);
    expect([percent.netTotal, percent.taxTotal]).toEqual([135, 18.9]);

    expect(allocate(100, [1, 1, 1], 2)).toEqual([33.33, 33.33, 33.34]);
    expect(allocate(0.03, [1, 2], 2)).toEqual([0.01, 0.02]);
  });

  it('takes a line discount off before tax, and an after-tax discount only lowers the total', () => {
    const result = calculateTaxes({
      rules: Eta,
      lines: [{ quantity: 2, unitPrice: 50, discountPercent: 10, itemsDiscount: 3, taxes: [tx(Vat14, 14)] }],
      extraDiscount: 2,
    });
    expect([result.lines[0].net, result.taxTotal, result.total]).toEqual([90, 12.6, 97.6]);
    assertIdentities(result);
  });

  it('carries no tax on zero-rated, exempt and out-of-scope lines but keeps their taxable amount', () => {
    const exempt: TaxCodeSnapshot = { id: newId(), code: 'E', kind: 'Exempt', exemptionReasonCode: 'VATEX-SA-29' };
    const oos: TaxCodeSnapshot = { id: newId(), code: 'O', kind: 'OutOfScope', exemptionReasonCode: 'VATEX-SA-OOS' };
    const result = Calc(Zatca, false, Line(1, 100, tx(Zero('VATEX-SA-32'), 5)), Line(1, 40, tx(exempt, 0)), Line(1, 10, tx(oos, 0)));
    expect(result.lines.every((l) => l.taxTotal === 0)).toBe(true);
    expect(result.categories.map((c) => c.category).sort()).toEqual(['E', 'O', 'Z']);
    expect(result.categories.find((c) => c.category === 'Z')?.taxableAmount).toBe(100);
    expect(result.payable).toBe(150);
    assertIdentities(result);
  });

  it('posts balanced figures for many lines whose line rounding would drift', () => {
    // The C# test draws its lines with System.Random(8); any draw proves the identities, so a seeded generator of our own is used.
    let seed = 8;
    const next = (min: number, max: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return min + Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min));
    };
    const vat = Vat();
    for (const rules of [Eta, Zatca, PerLine]) {
      for (const inclusive of [false, true]) {
        const lines: TaxCalculationLine[] = Array.from({ length: 250 }, () => ({
          quantity: add(next(1, 40), rules === Eta ? div(next(0, 1000), 1000) : 0),
          unitPrice: div(next(1, 100_000), 100),
          discountPercent: next(0, 4) === 0 ? next(1, 30) : null,
          taxes: [tx(vat, rules === Zatca ? 15 : 14)],
        }));
        const result = calculateTaxes({ rules, pricesIncludeTax: inclusive, lines, documentDiscount: { amount: 123.45 } });
        assertIdentities(result);
        if (rules === Zatca) {
          expect(Math.abs(sub(result.taxTotal, sum(result.lines.map((l) => l.taxTotal))))).toBeLessThanOrEqual(result.lines.length * 0.01);
        }
      }
    }
  });

  it('refuses impossible lines and discounts', () => {
    const vat = Vat();
    expect(errorOf(() => Calc(Eta, false))).toMatchObject({ field: 'lines', code: 'REQUIRED' });
    expect(errorOf(() => Calc(Eta, false, { unitPrice: 10, discountAmount: 11, taxes: [tx(vat, 14)] })).code).toBe(TAX_INVALID_DISCOUNT);
    expect(errorOf(() => Calc(Eta, false, Line(1, 10, tx(vat, 14), tx(Vat('VAT5'), 5)))).code).toBe(TAX_CODE_NOT_ALLOWED);
    expect(errorOf(() => calculateTaxes({ rules: Zatca, lines: [Line(1, 10, tx(vat, 15))], documentDiscount: { amount: 20 } })).code).toBe(TAX_INVALID_DISCOUNT);
    expect(errorOf(() => Calc(Eta, false, Line(-1, 10, tx(vat, 14)))).code).toBe(TAX_INVALID_LINE);
  });

  it('follows the dependent bases in the inclusive factor', () => {
    expect(inclusiveFactor([tx(Table, 8), tx(Vat14, 14)], 1)).toEqual({ factor: 0.2312, fixed: 0 });
    expect(inclusiveFactor([tx(TableFixed, 2), tx(Vat14, 14)], 3)).toEqual({ factor: 0.14, fixed: 6.84 });
  });

  it('follows the country in its rules', () => {
    expect([Eta.method, Eta.lineDecimals, Eta.taxDecimals]).toEqual(['EgyptEta', 5, 2]);
    expect([Zatca.method, Zatca.lineDecimals, Zatca.taxDecimals]).toEqual(['SaudiZatca', 2, 2]);
    expect(PerLine.method).toBe('PerLine');
    expect(taxRoundingRulesFor('KW', 3).currencyDecimals).toBe(3);
  });
});
