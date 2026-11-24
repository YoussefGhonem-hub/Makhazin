import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DocumentTotals, type TaxTotal, totalsFromTaxResult } from './document-totals';

@Component({
  imports: [DocumentTotals],
  template: `<mk-document-totals [currency]="currency()" baseCurrency="EGP" [exchangeRate]="48.75" [subtotal]="5000" [discount]="250" [taxes]="taxes" [total]="5956.5" />`,
})
class Host {
  readonly currency = signal('USD');
  readonly taxes: TaxTotal[] = [
    { code: 'TBL10', label: 'Table tax', rate: 10, amount: 475 },
    { code: 'VAT14', label: 'VAT', rate: 14, amount: 731.5 },
    { code: 'WHT1', label: 'Withholding', rate: 1, amount: 47.5, withholding: true },
  ];
}

describe('DocumentTotals (the totals panel)', () => {
  it('shows subtotal, discount, net, each tax, the total, withholding and payable, and the base equivalent', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('USD 5,000.00');
    expect(text).toContain('USD -250.00');
    expect(text).toContain('USD 4,750.00');
    expect(text).toContain('Table tax 10%');
    expect(text).toContain('USD 731.50');
    expect(text).toContain('USD 5,956.50');
    expect(text).toContain('USD -47.50');
    expect(text).toContain('USD 5,909.00');
    expect(text).toContain('EGP 290,379.38');
  });

  it('shows no base equivalent in the base currency', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.currency.set('EGP');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.base')).toBeNull();
  });

  it("reads the tax engine's answer", () => {
    const result = {
      salesTotal: 1000,
      discountTotal: 50,
      itemsDiscountTotal: 0,
      extraDiscount: 10,
      total: 1083.6,
      taxes: [{ code: { code: 'VAT14', nameAr: 'ضريبة', nameEn: 'VAT', rateKind: 'Percent', isWithholding: false }, rate: 14, base: 940, lineAmount: 131.6, amount: 131.6, postingPurpose: null, isWithholding: false, recoverable: false }],
    };
    const totals = totalsFromTaxResult(result as never, { name: (r) => r?.nameEn ?? '' });
    expect(totals).toEqual({ subtotal: 1000, discount: 60, taxes: [{ code: 'VAT14', label: 'VAT', rate: 14, amount: 131.6, withholding: false }], total: 1083.6 });
  });
});
