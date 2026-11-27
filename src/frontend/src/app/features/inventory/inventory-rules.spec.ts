import type { MasterDto, StockAgingReport, StockBalanceInfo } from '../../core/api/api-inventory.types';
import { docLineForm, docLinesBody, firstTrackingProblem, isBlankDocLine, lineCost } from './documents/document-lines';
import { HOME_COUNTERS, HOME_SECTIONS } from './inventory-home.page';
import { INVENTORY_NAV } from './inventory.nav';
import { INVENTORY_ROUTES } from './inventory.routes';
import { layoutFits } from './labels/label-templates.page';
import { labelCount, sheets } from './labels/labels.page';
import { categoryOptions, categoryTree, parentChoices } from './masters/category-tree';
import { suggestedFor } from './replenishment/replenishment.page';
import { agingRows, withIds } from './reports/inventory-reports';
import { INVENTORY_REPORTS } from './reports/reports.page';
import { isInStorePrefix, scaleLengthOk, scaleSample } from './settings/barcodes.page';
import { batchChoices } from './shared/tracking-dialog';
import type { TrackedItem } from './shared/tracking';
import { stockFilters } from './stock/stock.page';
import { negativeOf, negativeValue } from './warehouses/warehouse-form.page';

const milk: TrackedItem = {
  id: 'i1',
  code: 'MLK-1',
  nameAr: 'لبن',
  nameEn: 'Milk',
  tracking: 'Batch',
  hasExpiry: true,
  baseUnitId: 'pc',
  units: [{ unitId: 'pc', code: 'PC', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true }],
};

describe('inventory document lines', () => {
  it('sends only typed lines, the cost of opening stock only with the cost permission, cost centers on internal issues', () => {
    const lines = [docLineForm({ itemId: 'i1', quantity: 5, unitCost: 12.5, batchNumber: 'B1', expiryDate: '2027-01-31', costCenterId: 'cc1', description: '  رصيد افتتاحي ' }), docLineForm()];
    expect(isBlankDocLine(lines[1])).toBe(true);
    const opening = docLinesBody(lines, 'openings', true);
    expect(opening).toHaveLength(1);
    expect(opening[0]).toMatchObject({ itemId: 'i1', quantity: 5, unitCost: 12.5, costCenterId: null, description: 'رصيد افتتاحي', serialNumbers: null });
    expect(docLinesBody(lines, 'openings', false)[0].unitCost).toBeNull();
    expect(docLinesBody(lines, 'internal-issues', true)[0]).toMatchObject({ unitCost: null, costCenterId: 'cc1' });
    expect(lineCost(lines[0], 2)).toBe(62.5);
  });

  it('finds the first line whose batch is missing: a new batch needs its expiry coming in, any batch going out', () => {
    const lines = [docLineForm(), docLineForm({ itemId: 'i1', quantity: 2, batchNumber: 'B1' })];
    expect(firstTrackingProblem(lines, 'openings', () => milk)).toBe(1);
    expect(firstTrackingProblem(lines, 'scraps', () => milk)).toBe(-1);
  });

  it('offers the batches in stock here, nearest expiry first, with the FEFO picks marked', () => {
    const balance = (over: Partial<StockBalanceInfo>): StockBalanceInfo => ({
      companyId: 'co1',
      itemId: 'i1',
      warehouseId: 'w1',
      locationId: 'def',
      locationKind: 'Default',
      batchId: null,
      batchNumber: 'B1',
      expiryDate: '2027-03-31',
      quantity: 5,
      ...over,
    });
    const balances = [
      balance({}),
      balance({ locationId: 'bin-1', locationKind: 'Bin', quantity: 3 }),
      balance({ batchNumber: 'B2', expiryDate: '2027-01-31', quantity: 4 }),
      balance({ batchNumber: 'B3', locationId: 'dmg', locationKind: 'Damaged', quantity: 9 }),
      balance({ batchNumber: 'B4', quantity: 0 }),
    ];
    expect(batchChoices(balances, null, ['B2'])).toEqual([
      { number: 'B2', expiryDate: '2027-01-31', quantity: 4, suggested: true },
      { number: 'B1', expiryDate: '2027-03-31', quantity: 8, suggested: false },
    ]);
    expect(batchChoices(balances, 'bin-1', []).map((c) => [c.number, c.quantity])).toEqual([['B1', 3]]);
  });
});

describe('inventory labels, barcodes and setup rules', () => {
  it('counts the labels and the sheets they take, after the slots already used', () => {
    expect(labelCount([{ copies: 3 }, { copies: 2.7 }, { copies: -1 }])).toBe(5);
    expect(sheets(0, 24, 0)).toBe(0);
    expect(sheets(25, 24, 0)).toBe(2);
    expect(sheets(20, 24, 5)).toBe(2);
    expect(sheets(20, 24, 99)).toBe(2);
    expect(sheets(7, 1, 3)).toBe(7);
  });

  it('checks that a sheet of labels fits its page', () => {
    const a4 = { media: 'Sheet' as const, widthMm: 63.5, heightMm: 38.1, pageWidthMm: 210, pageHeightMm: 297, columns: 3, rows: 7, marginTopMm: 15.1, marginLeftMm: 7.2, gapXMm: 2.5, gapYMm: 0, fontSize: 9 };
    expect(layoutFits(a4)).toBe(true);
    expect(layoutFits({ ...a4, columns: 4 })).toBe(false);
    expect(layoutFits({ ...a4, rows: 8 })).toBe(false);
    expect(layoutFits({ ...a4, media: 'Thermal', columns: 9 })).toBe(true);
    expect(layoutFits({ ...a4, widthMm: 5 })).toBe(false);
  });

  it('accepts only GS1 in-store prefixes and scale formats whose parts add up', () => {
    expect(['20', '29', '02', '045', '210'].map(isInStorePrefix)).toEqual([true, true, true, true, true]);
    expect(['30', '1', '2a', '2999'].map(isInStorePrefix)).toEqual([false, false, false, false]);
    const format = { prefix: '22', itemCodeLength: 5, valueLength: 5, hasCheckDigit: true, totalLength: 13 };
    expect(scaleLengthOk(format)).toBe(true);
    expect(scaleLengthOk({ ...format, hasCheckDigit: false })).toBe(false);
    expect(scaleSample(format)).toBe('22IIIIIVVVVVC');
  });

  it("keeps a warehouse's negative-stock choice, null meaning the company's setting", () => {
    expect([true, false, null, undefined].map(negativeOf)).toEqual(['allow', 'refuse', 'company', 'company']);
    expect((['allow', 'refuse', 'company'] as const).map(negativeValue)).toEqual([true, false, null]);
  });

  it('suggests what brings the available stock up to the maximum, in order multiples', () => {
    const rule = { minQuantity: 10, maxQuantity: 50, reorderPoint: 15, orderMultiple: 12 };
    expect(suggestedFor(20, rule)).toBe(0);
    expect(suggestedFor(15, rule)).toBe(0);
    expect(suggestedFor(14, rule)).toBe(36);
    expect(suggestedFor(-6, rule)).toBe(60);
    expect(suggestedFor(4, { minQuantity: 10, maxQuantity: null, reorderPoint: null, orderMultiple: null })).toBe(6);
  });

  it('orders the category tree under its parents and never offers a category under itself', () => {
    const cat = (id: string, code: string, parentId: string | null, isActive = true): MasterDto => ({ id, code, nameAr: code, nameEn: code, isActive, parentId, level: null, costingMethod: null, rowVersion: 'AA==' });
    const list = [cat('c3', 'B', null), cat('c2', 'A2', 'c1'), cat('c1', 'A', null), cat('c4', 'A1', 'c1', false), cat('c5', 'X', 'gone')];
    expect(categoryTree(list).map((n) => [n.master.id, n.depth, n.hasChildren])).toEqual([
      ['c1', 0, true],
      ['c4', 1, false],
      ['c2', 1, false],
      ['c3', 0, false],
      ['c5', 0, false],
    ]);
    expect(categoryOptions(list, (c) => c.nameAr)[1]).toEqual({ value: 'c4', label: '— A1', hint: 'A1', disabled: true });
    expect(parentChoices(list, 'c1').map((c) => c.id)).toEqual(['c3', 'c5']);
    expect(parentChoices(list, null)).toHaveLength(5);
  });
});

describe('inventory stock views and reports', () => {
  it('asks each stock tab for its rows, one warehouse when chosen', () => {
    expect(stockFilters('negative', 'w1')).toEqual([
      { field: 'isNegative', op: 'eq', value: true },
      { field: 'warehouseId', op: 'eq', value: 'w1' },
    ]);
    expect(stockFilters('batches', 'w1')).toEqual([]);
    expect(stockFilters('commitments', null)).toEqual([{ field: 'status', op: 'eq', value: 'Open' }]);
  });

  it('gives report rows an id, and spreads the aging buckets into columns', () => {
    expect(withIds([{ a: 1 }, { a: 2 }])).toEqual([
      { a: 1, id: '0' },
      { a: 2, id: '1' },
    ]);
    expect(withIds(null)).toEqual([]);
    const report: StockAgingReport = {
      companyId: 'co1',
      asOf: '2026-11-27',
      warehouseId: null,
      buckets: [
        { key: 'b0', fromDays: 0, toDays: 30 },
        { key: 'b1', fromDays: 31, toDays: null },
      ],
      rows: [{ itemId: 'i1', itemCode: 'MLK-1', itemNameAr: 'لبن', itemNameEn: 'Milk', quantity: 9, quantities: [4, 5], values: [40, 50], value: 90, oldestReceipt: '2026-09-01' }],
      totalQuantities: [4, 5],
      totalValues: [40, 50],
    };
    expect(agingRows(report)[0]).toMatchObject({ id: '0', itemCode: 'MLK-1', quantity: 9, value: 90, q_b0: 4, q_b1: 5, v_b0: 40, v_b1: 50 });
    expect(agingRows({ ...report, rows: [{ ...report.rows[0], values: null, value: null }] })[0]).not.toHaveProperty('v_b0');
  });
});

describe('inventory menu, routes and hub', () => {
  const paths = (routes: typeof INVENTORY_ROUTES): string[] => routes.map((r) => r.path ?? '');

  it('guards every route with its permission and the module, and warns before leaving a form', () => {
    for (const route of INVENTORY_ROUTES) {
      expect(route.canMatch?.length, route.path).toBe(1);
      expect(route.data?.['module'], route.path).toBe('inventory');
      expect(route.data?.['permission'] ?? route.data?.['anyOf'], route.path).toBeTruthy();
      expect(route.data?.['titleKey'], route.path).toMatch(/^inventory\./);
    }
    const guarded = INVENTORY_ROUTES.filter((r) => r.canDeactivate?.length).map((r) => r.path);
    expect(guarded).toEqual(expect.arrayContaining(['items/new', 'items/:id/edit', 'openings/:id', 'transfers/new', 'counts/:id', 'flows/:id', 'settings', 'settings/barcodes', 'settings/warehouses/:id']));
  });

  it('has a route for every link of the hub, the reports and the menu', () => {
    const known = paths(INVENTORY_ROUTES).map((p) => `/inventory${p ? '/' + p : ''}`);
    const links = [
      ...HOME_COUNTERS.map((c) => c.url),
      ...HOME_SECTIONS.flatMap((s) => s.links.map((l) => l.url)),
      ...INVENTORY_REPORTS.map((r) => r.url.split('?')[0]),
      ...INVENTORY_NAV.flatMap((g) => g.entries.map((e) => e.url)),
    ];
    expect(links.filter((url) => !known.includes(url))).toEqual([]);
  });

  it('puts each menu entry under the module with a permission, in the agreed groups', () => {
    expect(INVENTORY_NAV.map((g) => [g.group, g.order])).toEqual([
      ['operations', 30],
      ['reports', 30],
      ['settings', 130],
    ]);
    for (const entry of INVENTORY_NAV.flatMap((g) => g.entries)) {
      expect(entry.module).toBe('inventory');
      expect(entry.tenant).toBe(true);
      expect(entry.id.startsWith('inventory')).toBe(true);
      expect(entry.permission ?? entry.anyOf).toBeTruthy();
    }
  });
});
