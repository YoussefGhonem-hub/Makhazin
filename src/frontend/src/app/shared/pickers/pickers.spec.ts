import { Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { I18n } from '../../core/i18n/i18n.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { Lookups } from '../lookups/lookups';
import { ItemPicker, UnitPicker, type ItemScan } from './item-picker';
import { ExchangeRateField, TaxCodePicker, taxRateOn } from './money-pickers';
import { AccountPicker, PartnerPicker } from './pickers';
import { ScanBuffer } from './scanner';

const account = (id: string, code: string, nameEn: string, extra: Record<string, unknown> = {}) => ({ id, code, nameAr: nameEn, nameEn, type: 'Asset', isGroup: false, isControl: false, isActive: true, ...extra });
const ACCOUNTS = [
  account('a1', '1', 'Assets', { isGroup: true }),
  account('a1101', '1101', 'Cash on hand'),
  account('a1103', '1103', 'Receivables', { isControl: true }),
  account('a2101', '2101', 'Payables', { type: 'Liability', isControl: true }),
  account('a9', '1199', 'Closed account', { isActive: false }),
];
const RICE = { id: 'i1', code: 'RICE-5', nameAr: 'أرز', nameEn: 'Rice', isActive: true, isTemplate: false, salesBlocked: false, purchaseBlocked: false, baseUnitId: 'u-pcs', salesUnitId: null, units: [{ unitId: 'u-pcs', code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true }, { unitId: 'u-ctn', code: 'CTN', nameAr: 'كرتونة', nameEn: 'Carton', factor: 10, isBase: false }] };
const VAT = { id: 'tx1', code: 'VAT14', nameAr: 'ق.م', nameEn: 'VAT', kind: 'Vat', rateKind: 'Percent', isActive: true, rates: [{ validFrom: '2020-01-01', validTo: '2026-06-30', rate: 14 }, { validFrom: '2026-07-01', validTo: null, rate: 15 }] };

class FakeLookups {
  readonly calls: string[] = [];
  accounts = async (companyId: string | null) => {
    this.calls.push(`accounts:${companyId}`);
    return ACCOUNTS;
  };
  searchPartners = async (query: string, role: string | null) => {
    this.calls.push(`partners:${query}:${role}`);
    return [{ id: 'p1', code: 'C-0001', nameAr: 'أسواق النور', nameEn: 'Al Noor Markets', isCustomer: true, isVendor: false, taxNumber: '312', currencyCode: 'EGP', isActive: true }];
  };
  partner = async () => null;
  searchItems = async () => [RICE];
  item = async (id: string) => (id === 'i1' ? RICE : null);
  itemByCode = async (code: string) => (code === '6221234500011' ? { item: RICE, unit: { ...RICE.units[1], decimals: 0, isWeight: false }, code, scale: null, baseQuantity: null } : null);
  taxCodes = async () => [VAT];
  rate = async (_company: string, currency: string, date: string) => ({ companyId: 'c1', currencyCode: currency, date, rate: currency === 'USD' ? 48.75 : null, baseCurrency: 'EGP' });
}

@Component({
  imports: [ReactiveFormsModule, AccountPicker, PartnerPicker, ItemPicker, UnitPicker, TaxCodePicker, ExchangeRateField],
  template: `
    <mk-account-picker inputId="acc" [formControl]="account" noControl ariaLabel="Account" (picked)="pickedAccount.set($event?.code ?? null)" />
    <mk-account-picker inputId="acc-ro" readonly [value]="'a1101'" />
    <mk-partner-picker inputId="customer" role="Customer" [(value)]="customer" />
    <mk-item-picker #items inputId="item" [formControl]="item" ariaLabel="Item" (scanned)="events.push('scanned')" (picked)="events.push('picked:' + ($event?.code ?? null))" (notFound)="events.push('missing:' + $event)" />
    <mk-unit-picker inputId="unit" itemId="i1" [(value)]="unit" />
    <mk-tax-code-picker inputId="tax" multiple date="2026-11-22" [formControl]="taxes" />
    <mk-exchange-rate inputId="rate" [formControl]="rate" [currency]="currency()" date="2026-11-22" companyId="c1" baseCurrency="EGP" />
  `,
})
class Host {
  readonly account = new FormControl<string | null>(null);
  readonly item = new FormControl<string | null>(null);
  readonly taxes = new FormControl<string[]>(['tx1']);
  readonly rate = new FormControl<number | null>(null);
  readonly customer = signal<string | null>(null);
  readonly unit = signal<string | null>('u-ctn');
  readonly currency = signal<string | null>('USD');
  readonly pickedAccount = signal<string | null>(null);
  readonly events: string[] = [];
  readonly items = viewChild.required<ItemPicker>('items');
}

describe('pickers (shared/pickers)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let lookups: FakeLookups;
  const el = () => fixture.nativeElement as HTMLElement;
  const trigger = (id: string) => el().querySelector<HTMLButtonElement>(`#${id}`)!;
  const options = () => [...document.querySelectorAll<HTMLElement>('.cdk-overlay-container [role="option"]')];
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0));
      fixture.detectChanges();
    }
  };

  beforeEach(async () => {
    lookups = new FakeLookups();
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: Lookups, useValue: lookups },
        { provide: BranchContext, useValue: { company: signal({ id: 'c1', country: 'EG', baseCurrency: 'EGP' }) } },
      ],
    });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await settle();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('lists the postable, active accounts of the company, control accounts refused, and takes one', async () => {
    trigger('acc').click();
    await settle();
    // Code, name, then the detail (the type, or 'control account').
    // The detail goes through I18n, which another spec in the same worker may already have loaded: expect what it answers.
    const i18n = TestBed.inject(I18n);
    const flat = (key: string) => i18n.t(key).replace(/\s+/g, '');
    expect(options().map((o) => o.textContent!.replace(/\s+/g, ''))).toEqual([
      `1101Cashonhand${flat('pickers.accountType.Asset')}`,
      `1103Receivables${flat('pickers.account.control')}`,
      `2101Payables${flat('pickers.account.control')}`,
    ]);
    expect(options()[1].getAttribute('aria-disabled')).toBe('true');
    options()[0].click();
    await settle();
    expect(host.account.value).toBe('a1101');
    expect(host.pickedAccount()).toBe('1101');
    expect(trigger('acc').textContent).toContain('1101');
    expect(lookups.calls.every((c) => c === 'accounts:c1')).toBe(true);
  });

  it('opens with a search for what is typed on the closed picker (a code typed straight in)', async () => {
    trigger('acc').dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }));
    await settle();
    const search = document.querySelector<HTMLInputElement>('.cdk-overlay-container input[type="search"]')!;
    expect(search.value).toBe('2');
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('2101')]);
  });

  it('shows the label of a value set from outside, and plain text when read-only', async () => {
    host.account.setValue('a1103');
    await settle();
    expect(trigger('acc').textContent).toContain('Receivables');
    const text = el().querySelector('#acc-ro')!;
    expect(text.tagName).toBe('SPAN');
    expect(text.querySelector('bdi.code')!.textContent).toBe('1101');
    expect(text.querySelector('.name')!.textContent).toBe('Cash on hand');
  });

  it('searches partners on the server with the role', async () => {
    trigger('customer').click();
    await settle();
    expect(lookups.calls).toContain('partners::Customer');
    options()[0].click();
    await settle();
    expect(host.customer()).toBe('p1');
  });

  it('takes a scanned or typed code: the item becomes the value, the scan comes before the item', async () => {
    const input = el().querySelector<HTMLInputElement>('#item')!;
    input.value = '6221234500011';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(host.item.value).toBe('i1');
    expect(host.events).toEqual(['scanned', 'picked:RICE-5']);
    expect(input.value).toBe('Rice');
  });

  it('says when no item has the code, and hands the scan over for a code from elsewhere', async () => {
    await host.items().scan('000');
    await settle();
    expect(host.events).toEqual(['missing:000']);
    expect(el().querySelector('mk-item-picker .missing')).not.toBeNull();
    const result: ItemScan | null = await host.items().scan('6221234500011');
    expect(result).toEqual({ item: RICE, unitId: 'u-ctn', quantity: null, code: '6221234500011' });
  });

  it("offers the item's units with their factor", async () => {
    expect(trigger('unit').textContent).toContain('Carton');
    trigger('unit').click();
    await settle();
    expect(options().map((o) => o.textContent!.replace(/\s+/g, ''))).toEqual(['Piece', 'Carton×10']);
  });

  it('shows tax codes with their rate on the document date', async () => {
    expect(taxRateOn(VAT as never, '2026-06-30')).toBe(14);
    expect(taxRateOn(VAT as never, '2026-11-22')).toBe(15);
    trigger('tax').click();
    await settle();
    expect(options()[0].textContent).toContain('15%');
  });

  it("fills the exchange rate with the day's rate, keeps a typed one, and locks the base currency at 1", async () => {
    expect(host.rate.value).toBe(48.75);
    const input = el().querySelector<HTMLInputElement>('#rate')!;
    input.value = '50';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.rate.value).toBe(50);
    const useDefault = el().querySelector<HTMLButtonElement>('mk-exchange-rate .note button')!;
    expect(useDefault).not.toBeNull();
    useDefault.click();
    await settle();
    expect(host.rate.value).toBe(48.75);
    host.currency.set('EGP');
    await settle();
    expect(host.rate.value).toBe(1);
    expect(input.readOnly).toBe(true);
  });
});

describe('ScanBuffer (a hardware barcode scanner)', () => {
  it('takes a fast burst ended by Enter as a scan, and typing as typing', () => {
    const scan = new ScanBuffer();
    let t = 1000;
    for (const c of '6221234500011') expect(scan.key(c, (t += 10))).toBeNull();
    expect(scan.key('Enter', (t += 10))).toBe('6221234500011');
    for (const c of '1234') scan.key(c, (t += 200));
    expect(scan.key('Enter', (t += 200))).toBeNull();
    for (const c of '123') scan.key(c, (t += 5));
    expect(scan.key('Enter', t + 5)).toBeNull();
  });
});
