import type { BranchDto } from '../../core/api/api-types';
import type { TaxCategoryCodeInfo, TaxCodeDto, TaxRatePeriod, TaxSettingsDto } from '../../core/api/api-tax.types';
import { branchBody } from './einvoice/branch-tax-dialog';
import { codesMissingAuthority, missingSettings } from './einvoice/readiness.page';
import { hasOverride } from './partners/partner-profiles.page';
import { NOT_SUPPORTED, boxNumber } from './reports/vat-return.page';
import { eReceiptFix } from './settings/e-receipts.page';
import { simLine, simulationRequest } from './simulator/simulator.page';
import {
  categoryCodesText,
  categoryProblem,
  defaultCategoryOf,
  egsCode,
  fixTarget,
  isValidEgs,
  isValidGs1,
  isVatLike,
  isZeroRate,
  itemCodeProblem,
  kindDefaults,
  periodOn,
  rateText,
  rateTimeline,
} from './tax-rules';

const code = (id: string, changes: Partial<TaxCodeDto> = {}) => ({ id, code: id.toUpperCase(), kind: 'Vat', country: 'EG', isActive: true, authorityTaxType: 'T1', authoritySubtype: 'V009', exemptionReasonCode: null, ...changes }) as unknown as TaxCodeDto;
const rate = (validFrom: string, validTo: string | null, value: number) => ({ id: validFrom, validFrom, validTo, rate: value }) as unknown as TaxRatePeriod;

describe('tax kinds', () => {
  it('knows the VAT treatments and their zero rates', () => {
    expect(isVatLike('Vat')).toBe(true);
    expect(isVatLike('OutOfScope')).toBe(true);
    expect(isVatLike('TableTax')).toBe(false);
    expect(isZeroRate('Exempt')).toBe(true);
    expect(isZeroRate('Vat')).toBe(false);
    expect(defaultCategoryOf('ZeroRated')).toBe('Z');
    expect(defaultCategoryOf('Exempt')).toBe('E');
    expect(defaultCategoryOf('TableTax')).toBe('S');
  });

  it('gives a new code of a kind the server defaults: table tax before VAT, withholding last and outside the total', () => {
    expect(kindDefaults('TableTax')).toEqual({ order: 50, compound: true, included: true, output: 'tableTax', input: null });
    expect(kindDefaults('Vat')).toMatchObject({ order: 100, output: 'outputVat', input: 'inputVat' });
    expect(kindDefaults('Withholding')).toMatchObject({ order: 200, compound: false, included: false, output: 'withholdingTaxReceivable', input: 'withholdingTaxPayable' });
    expect(kindDefaults('Other').order).toBeLessThan(kindDefaults('TableTax').order);
  });
});

describe('effective-dated rates', () => {
  const rates = [rate('2024-01-01', '2025-12-31', 14), rate('2026-01-01', '2026-06-30', 15), rate('2026-07-01', null, 16)];

  it('finds the rate in force on a date', () => {
    expect(periodOn(rates, '2025-06-01')?.rate).toBe(14);
    expect(periodOn(rates, '2026-06-30')?.rate).toBe(15);
    expect(periodOn(rates, '2030-01-01')?.rate).toBe(16);
    expect(periodOn(rates, '2023-12-31')).toBeNull();
  });

  it('shows the rates newest first, marking the past, the current and the coming ones', () => {
    expect(rateTimeline(rates, '2026-03-01').map((r) => [r.validFrom, r.state])).toEqual([
      ['2026-07-01', 'future'],
      ['2026-01-01', 'current'],
      ['2024-01-01', 'past'],
    ]);
    expect(rateText({ rateKind: 'Percent' }, 14)).toBe('14%');
    expect(rateText({ rateKind: 'AmountPerUnit' }, 2.5)).toBe('2.5');
    expect(rateText({ rateKind: 'Percent' }, null)).toBe('—');
  });
});

describe('tax categories', () => {
  const codes = [code('vat14'), code('exempt', { kind: 'Exempt' }), code('tbl', { kind: 'TableTax' }), code('wht', { kind: 'Withholding' }), code('ksa', { kind: 'Vat', country: 'SA' })];

  it('refuses withholding and two VAT treatments on one side of one country', () => {
    expect(categoryProblem([{ taxCodeId: 'vat14', direction: null }, { taxCodeId: 'tbl', direction: null }, { taxCodeId: 'ksa', direction: null }], codes)).toBeNull();
    expect(categoryProblem([{ taxCodeId: 'vat14', direction: 'Input' }, { taxCodeId: 'exempt', direction: 'Output' }], codes)).toBeNull();
    expect(categoryProblem([{ taxCodeId: 'vat14', direction: null }, { taxCodeId: 'exempt', direction: 'Output' }], codes)).toBe('twoVat');
    expect(categoryProblem([{ taxCodeId: 'wht', direction: null }], codes)).toBe('withholding');
    expect(categoryProblem([{ taxCodeId: null, direction: null }], codes)).toBeNull();
  });

  it('writes the codes of a category by side', () => {
    const info = [
      { code: 'VAT14', direction: null },
      { code: 'TBL-8', direction: null },
      { code: 'EXEMPT', direction: 'Output' },
    ] as unknown as TaxCategoryCodeInfo[];
    expect(categoryCodesText(info, { sales: 'Sales', purchases: 'Purchases' })).toBe('VAT14 + TBL-8 · Sales: EXEMPT');
  });
});

describe('item codes (ETA)', () => {
  it('checks the GS1 check digit and length', () => {
    expect(isValidGs1('4006381333931')).toBe(true);
    expect(isValidGs1('96385074')).toBe(true);
    expect(isValidGs1('4006381333932')).toBe(false);
    expect(isValidGs1('12345')).toBe(false);
    expect(isValidGs1('ABCDEFGH')).toBe(false);
  });

  it('builds and checks EGS codes against the registration number', () => {
    expect(egsCode(' 123456789 ', ' SKU-1 ')).toBe('EG-123456789-SKU-1');
    expect(isValidEgs('EG-123456789-SKU-1')).toBe(true);
    expect(isValidEgs('EG-12345-SKU')).toBe(false);
    expect(isValidEgs('EG-123456789-')).toBe(false);
    expect(isValidEgs('EG-123456789-SKU-1', '987654321')).toBe(false);
  });

  it('says what an item lacks', () => {
    expect(itemCodeProblem({ taxCodeType: null, taxItemCode: null }, null)).toBe('missing');
    expect(itemCodeProblem({ taxCodeType: 'GS1', taxItemCode: '4006381333932' }, null)).toBe('invalid');
    expect(itemCodeProblem({ taxCodeType: 'EGS', taxItemCode: 'EG-123456789-1' }, '987654321')).toBe('otherRegistration');
    expect(itemCodeProblem({ taxCodeType: 'EGS', taxItemCode: 'EG-123456789-1' }, '123456789')).toBeNull();
  });
});

describe('e-invoice readiness', () => {
  it('sends each problem to the screen that fixes it', () => {
    expect(fixTarget('seller.companyTradeName')).toBe('company');
    expect(fixTarget('seller.rin')).toBe('eReceipt');
    expect(fixTarget('seller.branchAddress.street')).toBe('branch');
    expect(fixTarget('lines[0].taxCodes')).toBe('codes');
    expect(fixTarget('lines[0].unitCode')).toBe('units');
    expect(fixTarget('lines[0].itemCode')).toBe('items');
    expect(fixTarget('buyer.id')).toBeNull();
    expect(eReceiptFix('seller.rin')).toBe('settings');
    expect(eReceiptFix('seller.companyTradeName')).toBe('company');
    expect(eReceiptFix('seller.branchCode')).toBe('branch');
  });

  it('lists the codes the authority cannot read', () => {
    const codes = [code('ok'), code('noSub', { authoritySubtype: null }), code('off', { isActive: false, authorityTaxType: null }), code('zero', { country: 'SA', kind: 'ZeroRated' }), code('sa', { country: 'SA' }), code('reason', { country: 'SA', kind: 'Exempt', exemptionReasonCode: 'VATEX-SA-29' })];
    expect(codesMissingAuthority(codes, 'EG').map((c) => c.id)).toEqual(['noSub']);
    expect(codesMissingAuthority(codes, 'SA').map((c) => c.id)).toEqual(['zero']);
  });

  it('lists the treatments without a code', () => {
    expect(missingSettings(null)).toEqual([]);
    const s = { defaultCategoryId: 'c', exemptCodeId: null, zeroRatedCodeId: 'z', exportCodeId: null, outOfScopeCodeId: 'o' } as unknown as TaxSettingsDto;
    expect(missingSettings(s)).toEqual(['exemptCode', 'exportCode']);
  });

  it('saves a branch with its tax fields changed and the rest kept', () => {
    const branch = { id: 'b', companyId: 'c', code: 'CAI', nameAr: 'القاهرة', nameEn: 'Cairo', address: 'Tahrir St', city: 'Cairo', region: 'Cairo', postalCode: null, phone: '+20 2 1234', taxRegistrationNumber: null, activityCode: '4711', isActive: true, rowVersion: 'v1' } as unknown as BranchDto;
    const body = branchBody(branch, { taxBranchCode: '0', buildingNumber: '12', district: 'Downtown' });
    expect(body).toMatchObject({ code: 'CAI', phone: '+20 2 1234', activityCode: '4711', rowVersion: 'v1', taxBranchCode: '0', buildingNumber: '12', district: 'Downtown' });
    expect(branchBody(branch, {})).toMatchObject({ taxBranchCode: null, buildingNumber: null, district: null });
  });
});

describe('partner profiles, the VAT return and the simulator', () => {
  it('knows a partner that is not simply standard', () => {
    const standard = { salesTreatment: 'Standard', purchaseTreatment: 'Standard', salesTaxCodeId: null, purchaseTaxCodeId: null, purchaseWithholdingCodeId: null, salesWithholdingCodeId: null } as const;
    expect(hasOverride(standard)).toBe(false);
    expect(hasOverride({ ...standard, salesTreatment: 'Export' })).toBe(true);
    expect(hasOverride({ ...standard, purchaseWithholdingCodeId: 'w' })).toBe(true);
  });

  it('numbers the boxes that have a number, and lists what each country enters by hand', () => {
    expect(boxNumber({ key: '7' })).toBe('7');
    expect(boxNumber({ key: 'sales.standard' })).toBe('');
    expect(NOT_SUPPORTED['SA']).toContain('reverseCharge');
    expect(NOT_SUPPORTED['EG']).toContain('previousCredit');
  });

  it('asks the engine for the priced lines only, and nothing without a company', () => {
    const header = { date: '2026-11-27', branchId: null, direction: 'Output' as const, partnerId: null, currencyCode: null, pricesIncludeTax: false, discountPercent: 10, extraDiscount: null, applyWithholding: true };
    const lines = [simLine({ quantity: 2, unitPrice: 1000, taxCodeIds: ['vat14'] }), simLine({ unitPrice: null }), simLine({ quantity: 0, unitPrice: 5 })].map((l) => l.getRawValue());
    expect(simulationRequest(null, header, lines)).toBeNull();
    expect(simulationRequest('c', header, [lines[1]])).toBeNull();
    const request = simulationRequest('c', header, lines)!;
    expect(request.lines).toEqual([{ key: '1', quantity: 2, unitPrice: 1000, discountPercent: null, taxCategoryId: null, taxCodeIds: ['vat14'] }]);
    expect(request).toMatchObject({ companyId: 'c', documentDiscount: { percent: 10 }, extraDiscount: 0, applyWithholding: true, useCompanyDefaultCategory: true, checkOverridePermission: false });
    expect(simulationRequest('c', { ...header, discountPercent: null }, [simLine({ unitPrice: 5 }).getRawValue()])!).toMatchObject({ documentDiscount: null, lines: [{ quantity: 1, taxCodeIds: null }] });
  });
});
