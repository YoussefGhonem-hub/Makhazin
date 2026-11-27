import { closeCustody, custodyLineForm, saveCustodyLine, settleCustody } from './custody-model';

describe('custody settlements', () => {
  it('take the expenses and the cash given back off the custody', () => {
    expect(settleCustody(5000, 3200, 1800, 0, 2)).toEqual({ credit: 5000, remaining: 0, problem: null });
    expect(settleCustody(5000, 1200, 0, 0, 2)).toEqual({ credit: 1200, remaining: 3800, problem: null });
  });

  it('pay the employee only what the expenses exceed the custody by', () => {
    expect(settleCustody(5000, 5750, 0, 750, 2)).toEqual({ credit: 5000, remaining: 0, problem: null });
    expect(settleCustody(5000, 5750, 0, 500, 2).problem).toBe('exceeded');
    expect(settleCustody(5000, 4000, 0, 500, 2).problem).toBe('reimburseCloses');
  });

  it('are refused as the server would refuse them', () => {
    expect(settleCustody(5000, 1000, 200, 100, 2).problem).toBe('both');
    expect(settleCustody(5000, 0, 0, 0, 2).problem).toBe('nothing');
    expect(settleCustody(1000, 1500, 0, 0, 2).problem).toBe('exceeded');
  });

  it('close a custody either way', () => {
    expect(closeCustody(5000, 3200, 2)).toEqual({ returned: 1800, reimbursed: 0 });
    expect(closeCustody(5000, 5750.5, 2)).toEqual({ returned: 0, reimbursed: 750.5 });
  });

  it('send a category line without an account, and the tax only with a code', () => {
    const line = custodyLineForm({ expenseCategoryId: 'cat', accountId: 'acc', amount: 114, taxAmount: 14, includesTax: true, supplierName: ' Cairo Stationery ' });
    expect(saveCustodyLine(line.getRawValue())).toEqual(
      expect.objectContaining({ expenseCategoryId: 'cat', accountId: null, taxCodeId: null, taxAmount: null, amountIncludesTax: false, supplierName: 'Cairo Stationery' }),
    );
    line.controls.taxCodeId.setValue('vat14');
    expect(saveCustodyLine(line.getRawValue())).toEqual(expect.objectContaining({ taxCodeId: 'vat14', taxAmount: 14, amountIncludesTax: true }));
  });
});
