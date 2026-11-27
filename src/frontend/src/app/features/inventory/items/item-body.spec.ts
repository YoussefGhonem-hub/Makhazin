import type { ItemDto } from '../../../core/api/api-inventory.types';
import { barcodeHint, barcodesProblem, duplicateOf, gtinCheckDigit, isGtin, saveBodyOf, trackingRules, unitsProblem } from './item-body';
import { vendorsBody } from './item-vendors';
import { variantCode } from './variant-dialog';

const item: ItemDto = {
  id: 'i1',
  code: 'TSH-100',
  nameAr: 'تيشيرت قطن',
  nameEn: 'Cotton T-shirt',
  type: 'Stockable',
  tracking: 'None',
  hasExpiry: false,
  expiryAlertDays: null,
  categoryId: 'c1',
  groupId: 'g1',
  brandId: null,
  baseUnitId: 'pc',
  purchaseUnitId: 'dz',
  salesUnitId: 'pc',
  units: [
    { unitId: 'pc', code: 'PC', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true },
    { unitId: 'dz', code: 'DZ', nameAr: 'دستة', nameEn: 'Dozen', factor: 12, isBase: false },
  ],
  barcodes: [{ barcode: '6291041500213', unitId: 'pc', isPrimary: true }],
  taxCategoryId: 't1',
  taxCodeType: 'EGS',
  taxItemCode: 'EG-100200300-TSH100',
  hsCode: '6109.10',
  countryOfOrigin: 'EG',
  weight: 0.2,
  volume: null,
  isWeighed: false,
  scaleCode: null,
  isActive: true,
  purchaseBlocked: false,
  salesBlocked: false,
  isTemplate: true,
  templateId: null,
  size: null,
  color: null,
  packSize: null,
  hasImage: false,
  description: null,
  notes: null,
  issuePolicy: null,
  onHand: 0,
  hasMovements: false,
  costs: null,
  rowVersion: 'AAAAAAAAB9E=',
};

describe('inventory item rules', () => {
  it('works out the GS1 check digit and tells a valid GTIN', () => {
    expect(gtinCheckDigit('400638133393')).toBe(1);
    expect(gtinCheckDigit('629104150021')).toBe(3);
    expect(isGtin('4006381333931')).toBe(true);
    expect(isGtin('96385074')).toBe(true);
    expect(isGtin('٦٢٩١٠٤١٥٠٠٢١٣')).toBe(true);
    expect(isGtin('4006381333932')).toBe(false);
    expect(isGtin('ABC-123')).toBe(false);
  });

  it('warns about a wrong check digit only on GTIN-length numbers', () => {
    expect(barcodeHint('6291041500213')).toBe('ok');
    expect(barcodeHint('6291041500214')).toBe('badCheckDigit');
    expect(barcodeHint('SKU-0042')).toBe('other');
    expect(barcodeHint('12345')).toBe('other');
  });

  it('finds a barcode typed twice and two main barcodes', () => {
    expect(barcodesProblem([{ barcode: '6291041500213', isPrimary: true }, { barcode: ' 6291041500213', isPrimary: false }])).toBe('duplicate');
    expect(barcodesProblem([{ barcode: 'a1', isPrimary: true }, { barcode: 'A2', isPrimary: true }])).toBe('primary');
    expect(barcodesProblem([{ barcode: 'a1', isPrimary: true }, { barcode: 'A2', isPrimary: false }])).toBeNull();
  });

  it('checks the other units: chosen, not the base, once each, with a positive factor', () => {
    expect(unitsProblem('pc', [{ unitId: 'dz', factor: 12 }, { unitId: 'ctn', factor: 48 }])).toBeNull();
    expect(unitsProblem('pc', [{ unitId: null, factor: 12 }])).toBe('missing');
    expect(unitsProblem('pc', [{ unitId: 'pc', factor: 1 }])).toBe('base');
    expect(unitsProblem('pc', [{ unitId: 'dz', factor: 12 }, { unitId: 'dz', factor: 6 }])).toBe('duplicate');
    expect(unitsProblem('pc', [{ unitId: 'dz', factor: 0 }])).toBe('factor');
  });

  it('tracks only stockable items, and gives expiry dates to batches only', () => {
    expect(trackingRules('Stockable', 'Batch')).toEqual({ tracking: true, expiry: true });
    expect(trackingRules('Stockable', 'Serial')).toEqual({ tracking: true, expiry: false });
    expect(trackingRules('Service', 'None')).toEqual({ tracking: false, expiry: false });
  });

  it('saves an item with its other units only, and duplicates it without code, barcodes or row version', () => {
    const body = saveBodyOf(item);
    expect(body.units).toEqual([{ unitId: 'dz', factor: 12 }]);
    expect(body.barcodes).toEqual([{ barcode: '6291041500213', unitId: 'pc', isPrimary: true }]);
    expect(body.rowVersion).toBe('AAAAAAAAB9E=');
    const copy = duplicateOf(item);
    expect(copy).toMatchObject({ code: null, barcodes: [], scaleCode: null, isActive: true, rowVersion: null, nameAr: 'تيشيرت قطن', units: [{ unitId: 'dz', factor: 12 }] });
  });

  it("names a variant after its template and its values", () => {
    expect(variantCode('TSH-100', ['M', ' Blue ', null, ''])).toBe('TSH-100-M-Blue');
    expect(variantCode('X', ['a'.repeat(60)])).toHaveLength(50);
  });

  it('saves each vendor once, with one preferred vendor at most', () => {
    expect(
      vendorsBody([
        { partnerId: 'p1', vendorItemCode: ' V-1 ', isPreferred: true, leadTimeDays: 7 },
        { partnerId: null, vendorItemCode: '', isPreferred: false, leadTimeDays: null },
        { partnerId: 'p2', vendorItemCode: '', isPreferred: true, leadTimeDays: 3 },
        { partnerId: 'p1', vendorItemCode: 'again', isPreferred: false, leadTimeDays: 1 },
      ]),
    ).toEqual([
      { partnerId: 'p1', vendorItemCode: 'V-1', isPreferred: false, leadTimeDays: 7 },
      { partnerId: 'p2', vendorItemCode: null, isPreferred: true, leadTimeDays: 3 },
    ]);
  });
});
