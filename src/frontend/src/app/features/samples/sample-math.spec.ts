import { copyLines } from './copy-from-dialog';
import { formPath, lineTotal, showCost, totals } from './sample-math';

describe('sample request lines', () => {
  it('computes a line total as the server does', () => {
    expect(lineTotal({ quantity: 10, unitPrice: 32.5, discountPercent: 5 })).toBe(308.75);
    expect(lineTotal({ quantity: 4, unitPrice: 89, discountPercent: 0 })).toBe(356);
    expect(lineTotal({ quantity: 60, unitPrice: 27.75, discountPercent: 10 })).toBe(1498.5);
    expect(lineTotal({ quantity: null, unitPrice: 10, discountPercent: null })).toBe(0);
    // A discount over 100% counts as 100%.
    expect(lineTotal({ quantity: 1, unitPrice: 10, discountPercent: 150 })).toBe(0);
  });

  it('adds up the document', () => {
    expect(
      totals([
        { quantity: 12, unitPrice: 145, discountPercent: 0 },
        { quantity: 60, unitPrice: 27.75, discountPercent: 10 },
      ]),
    ).toEqual({ gross: 3405, discount: 166.5, total: 3238.5 });
    expect(totals([])).toEqual({ gross: 0, discount: 0, total: 0 });
  });

  it('shows the cost column only to users who see costs', () => {
    expect(showCost([{ unitCost: 20 }, { unitCost: 60 }], false)).toBe(true);
    expect(showCost([{ unitCost: null }, { unitCost: null }], true)).toBe(false);
    expect(showCost(null, true)).toBe(true);
    expect(showCost([], false)).toBe(false);
  });

  it('maps API field paths onto the form', () => {
    expect(formPath('lines[1].quantity')).toBe('lines.1.quantity');
    expect(formPath('Lines[0].UnitPrice')).toBe('lines.0.unitPrice');
    expect(formPath('partnerName')).toBe('partnerName');
  });

  it('copies only lines with a quantity, never more than what is left', () => {
    const line = (id: string, remaining: number) => ({ sourceLineId: id, description: id, ordered: remaining, taken: 0, remaining });
    expect(
      copyLines([
        { line: line('a', 12), quantity: 5 },
        { line: line('b', 60), quantity: 0 },
        { line: line('c', 3), quantity: 9 },
        { line: line('d', 1), quantity: null },
      ]),
    ).toEqual([
      { sourceLineId: 'a', quantity: 5 },
      { sourceLineId: 'c', quantity: 3 },
    ]);
  });
});
