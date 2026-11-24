import { accountTotals, isBlankValue, itemLineAmounts, itemTotals } from './line-math';
import { accountLineColumns, accountLineForm, itemLineColumns, itemLineForm, oneSided } from './line-presets';

describe('line math', () => {
  it('computes an item line: gross, the percent and amount discount, net', () => {
    expect(itemLineAmounts({ quantity: 4, unitPrice: 325, discountPercent: 5 })).toEqual({ gross: 1300, discount: 65, net: 1235 });
    expect(itemLineAmounts({ quantity: 3, unitPrice: 10, discountPercent: 10, discountAmount: 2 })).toEqual({ gross: 30, discount: 5, net: 25 });
    expect(itemLineAmounts({ quantity: 1, unitPrice: 10, discountAmount: 50 })).toEqual({ gross: 10, discount: 10, net: 0 });
    expect(itemLineAmounts({ quantity: null, unitPrice: 10 })).toEqual({ gross: 0, discount: 0, net: 0 });
  });

  it("rounds to the currency's decimals", () => {
    expect(itemLineAmounts({ quantity: 3, unitPrice: 1.115 }, 2).gross).toBe(3.35);
    expect(itemLineAmounts({ quantity: 3, unitPrice: 1.115 }, 3).gross).toBe(3.345);
  });

  it('sums item lines', () => {
    expect(itemTotals([{ quantity: 4, unitPrice: 325, discountPercent: 5 }, { quantity: 24, unitPrice: 89.5 }])).toEqual({ gross: 3448, discount: 65, net: 3383 });
  });

  it('tells whether account lines balance (an unbalanced entry can never be saved)', () => {
    expect(accountTotals([{ debit: 100, credit: null }, { debit: null, credit: 100 }])).toEqual({ debit: 100, credit: 100, difference: 0, balanced: true });
    expect(accountTotals([{ debit: 100, credit: null }, { debit: null, credit: 90.5 }])).toEqual({ debit: 100, credit: 90.5, difference: 9.5, balanced: false });
    expect(accountTotals([]).balanced).toBe(false);
  });

  it('treats empty values as a blank line', () => {
    expect([null, undefined, '', 0, []].every(isBlankValue)).toBe(true);
    expect(isBlankValue('x')).toBe(false);
    expect(isBlankValue(['tx1'])).toBe(false);
  });
});

describe('line presets', () => {
  it('builds item lines with a computed net column and quantity and net totals', () => {
    const columns = itemLineColumns({ purpose: 'sale', discountAmount: true, warehouse: true });
    expect(columns.map((c) => c.field)).toEqual(['itemId', 'description', 'unitId', 'quantity', 'unitPrice', 'discountPercent', 'discountAmount', 'taxCodeIds', 'warehouseId', 'net']);
    const net = columns.find((c) => c.field === 'net')!;
    const line = itemLineForm({ quantity: 2, unitPrice: 50, discountPercent: 10 });
    expect(net.value!(line, 0)).toBe(90);
    expect(columns.filter((c) => c.total).map((c) => c.field)).toEqual(['quantity', 'net']);
  });

  it('builds account lines whose debit and credit balance, one side per line', () => {
    const columns = accountLineColumns();
    expect(columns.filter((c) => c.balance).map((c) => `${c.field}:${c.balance}`)).toEqual(['debit:debit', 'credit:credit']);
    expect(columns[0].noControl).toBe(true);
    const line = oneSided(accountLineForm({ debit: 100 }));
    line.controls.credit.setValue(40);
    expect(line.getRawValue()).toEqual(expect.objectContaining({ debit: null, credit: 40 }));
  });
});
