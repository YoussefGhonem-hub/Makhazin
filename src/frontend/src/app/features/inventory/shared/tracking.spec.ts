import type { ScanDto } from '../../../core/api/api-inventory.types';
import { withFixed } from './inv-list';
import { applyScan, scanQuantity, scanTarget, ScanLine } from './scan-lines';
import { daysBetween, duplicates, expiryState, fromBase, normalizeNumber, parseSerials, toBase, trackingProblem, TrackedItem } from './tracking';
import { isPayload } from './tracking-dialog';

const carton: TrackedItem = {
  id: 'i1',
  code: 'MLK-1',
  nameAr: 'لبن كامل الدسم 1 لتر',
  nameEn: 'Full-cream milk 1 l',
  tracking: 'Batch',
  hasExpiry: true,
  baseUnitId: 'pc',
  units: [
    { unitId: 'pc', code: 'PC', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true },
    { unitId: 'ctn', code: 'CTN', nameAr: 'كرتونة', nameEn: 'Carton', factor: 12, isBase: false },
  ],
};
const none = { batchNumber: null, productionDate: null, expiryDate: null, serialNumbers: [] };

describe('inventory tracking rules', () => {
  it('stores batch and serial numbers trimmed, upper case and in Western digits', () => {
    expect(normalizeNumber('  b-٢٠٢٦a ')).toBe('B-2026A');
    expect(normalizeNumber('   ')).toBeNull();
    expect(normalizeNumber(null)).toBeNull();
  });

  it('splits pasted serials on new lines, commas (Arabic too), semicolons and tabs', () => {
    expect(parseSerials('sn1\nsn2, sn3،sn4;sn5\tsn6\n\n')).toEqual(['SN1', 'SN2', 'SN3', 'SN4', 'SN5', 'SN6']);
    expect(duplicates(['A', 'B', 'A', 'C', 'B', 'A'])).toEqual(['A', 'B']);
  });

  it('converts between a unit and the base unit with six decimals', () => {
    expect(toBase(carton, 'ctn', 2.5)).toBe(30);
    expect(fromBase(carton, 'ctn', 7)).toBe(0.583333);
    expect(toBase(carton, 'unknown', 3)).toBe(3);
    expect(toBase(null, null, null)).toBe(0);
  });

  it('asks a batch item for its batch, and for the expiry of a new batch coming in', () => {
    expect(trackingProblem(carton, none, 12)).toBe('batch');
    expect(trackingProblem(carton, { ...none, batchNumber: 'B1' }, 12)).toBe('expiry');
    expect(trackingProblem(carton, { ...none, batchNumber: 'b1' }, 12, { direction: 'in', knownBatches: ['B1'] })).toBeNull();
    expect(trackingProblem(carton, { ...none, batchNumber: 'B1' }, 12, { direction: 'out' })).toBeNull();
    expect(trackingProblem(carton, none, 12, { direction: 'out', batchOptional: true })).toBeNull();
    expect(trackingProblem(carton, { ...none, batchNumber: 'B1', productionDate: '2026-11-01', expiryDate: '2026-10-01' }, 12)).toBe('dates');
  });

  it('asks a serial item for one serial per base unit, each once (or none where the server picks them)', () => {
    const phone = { tracking: 'Serial' as const, hasExpiry: false };
    expect(trackingProblem(phone, { ...none, serialNumbers: ['S1', 'S2'] }, 2)).toBeNull();
    expect(trackingProblem(phone, { ...none, serialNumbers: ['S1'] }, 2)).toBe('serials');
    expect(trackingProblem(phone, { ...none, serialNumbers: ['S1', 'S1'] }, 2)).toBe('duplicate');
    expect(trackingProblem(phone, none, 2, { direction: 'out', serialsOptional: true })).toBeNull();
    expect(trackingProblem(phone, none, 0)).toBe('serials');
    expect(trackingProblem({ tracking: 'None', hasExpiry: false }, none, 5)).toBeNull();
  });

  it('tells expired, expiring within the alert days, and fine batches apart', () => {
    expect(daysBetween('2026-11-27', '2026-12-27')).toBe(30);
    expect(expiryState('2026-11-26', '2026-11-27')).toBe('expired');
    expect(expiryState('2026-11-27', '2026-11-27')).toBe('soon');
    expect(expiryState('2026-12-27', '2026-11-27', 30)).toBe('soon');
    expect(expiryState('2026-12-28', '2026-11-27', 30)).toBe('ok');
    expect(expiryState(null, '2026-11-27')).toBe('ok');
  });

  it('recognises a GS1 element string or QR payload, not a plain number', () => {
    expect(isPayload('(01)06291041500213(17)271231(10)B7')).toBe(true);
    expect(isPayload(`0106291041500213${String.fromCharCode(29)}10B7`)).toBe(true);
    expect(isPayload(']Q3ABC')).toBe(true);
    expect(isPayload('6291041500213')).toBe(false);
  });
});

describe('inventory scanning into lines', () => {
  const scan = (over: Partial<ScanDto> = {}): ScanDto => ({
    itemId: 'i1',
    itemCode: 'MLK-1',
    itemNameAr: 'لبن',
    itemNameEn: 'Milk',
    tracking: 'Batch',
    unitId: 'pc',
    unitCode: 'PC',
    code: '6291041500213',
    match: 'Barcode',
    quantity: 1,
    baseQuantity: null,
    price: null,
    batchNumber: null,
    expiryDate: null,
    productionDate: null,
    serialNumber: null,
    gs1: null,
    ...over,
  });
  const line = (over: Partial<ScanLine> = {}): ScanLine => ({ itemId: 'i1', unitId: 'pc', quantity: 1, batchNumber: null, serialNumbers: [], ...over });

  it('counts a scan as its quantity, a scale label as its weight, else as one', () => {
    expect(scanQuantity(scan())).toBe(1);
    expect(scanQuantity(scan({ quantity: 6 }))).toBe(6);
    expect(scanQuantity(scan({ quantity: 0 }))).toBe(1);
    expect(scanQuantity(scan({ match: 'ScaleLabel', baseQuantity: 1.235 }))).toBe(1.235);
  });

  it('adds to the line of the same item, unit and batch, or a line still without a batch', () => {
    const lines = [line({ batchNumber: 'B1' }), line({ unitId: 'ctn' }), line()];
    expect(scanTarget(lines, scan())).toBe(0);
    expect(scanTarget(lines, scan({ batchNumber: 'b1' }))).toBe(0);
    expect(scanTarget(lines, scan({ batchNumber: 'B2' }))).toBe(2);
    expect(scanTarget(lines, scan({ unitId: 'ctn' }))).toBe(1);
    expect(scanTarget(lines, scan({ itemId: 'i2' }))).toBe(-1);
    expect(scanTarget(lines, scan({ serialNumber: 'S1', unitId: 'other' }))).toBe(0);
  });

  it('adds the quantity, takes the batch and dates of a GS1 code, and a serial only once', () => {
    expect(applyScan(line({ quantity: 2 }), scan({ batchNumber: 'b9', expiryDate: '2027-01-31' }))).toMatchObject({ quantity: 3, batchNumber: 'B9', expiryDate: '2027-01-31' });
    expect(applyScan(null, scan())).toMatchObject({ itemId: 'i1', unitId: 'pc', quantity: 1, batchNumber: null });
    const once = applyScan(line({ quantity: 1, serialNumbers: ['S1'] }), scan({ serialNumber: 's1' }));
    expect(once).toMatchObject({ quantity: 1, serialNumbers: ['S1'] });
    expect(applyScan(line({ quantity: 1, serialNumbers: ['S1'] }), scan({ serialNumber: 'S2' })).serialNumbers).toEqual(['S1', 'S2']);
  });

  it("adds a page's own conditions to every list query, and its first sort only when the user chose none", () => {
    const fixed = [{ field: 'warehouseId', op: 'eq', value: 'w1' }];
    expect(withFixed({ page: 1, pageSize: 25, includeCustomFields: false, filters: [{ field: 'status', op: 'eq', value: 'Open' }] }, fixed, { field: 'documentDate', desc: true })).toEqual({
      page: 1,
      pageSize: 25,
      includeCustomFields: false,
      filters: [{ field: 'status', op: 'eq', value: 'Open' }, ...fixed],
      sort: [{ field: 'documentDate', desc: true }],
    });
    expect(withFixed({ page: 2, pageSize: 25, includeCustomFields: false, sort: [{ field: 'number', desc: false }] }, [], { field: 'documentDate', desc: true })).toEqual({
      page: 2,
      pageSize: 25,
      includeCustomFields: false,
      sort: [{ field: 'number', desc: false }],
    });
  });
});
