import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UsersApi } from '../../core/api/api';
import { AccountingApi } from '../../core/api/api-accounting';
import { ApiError } from '../../core/api/api-error';
import { InventoryApi } from '../../core/api/api-inventory';
import { PartnersApi } from '../../core/api/api-partners';
import { SalesApi } from '../../core/api/api-sales';
import { TaxApi } from '../../core/api/api-tax';
import { TreasuryApi } from '../../core/api/api-treasury';
import { currencyDecimals } from '../../core/i18n/format';
import { SessionService } from '../../core/session/session.service';
import { Lookups } from './lookups';

class FakeSession {
  readonly current = signal<{ id: string } | null>({ id: 't1' });
  readonly tenant = this.current.asReadonly();
}

describe('Lookups (the shared reference-data cache)', () => {
  let session: FakeSession;
  let lookups: Lookups;
  const calls: string[] = [];
  let failNext = false;

  beforeEach(() => {
    calls.length = 0;
    failNext = false;
    session = new FakeSession();
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionService, useValue: session },
        {
          provide: AccountingApi,
          useValue: {
            accounts: async (companyId: string | null) => {
              calls.push(`accounts:${companyId}`);
              if (failNext) {
                failNext = false;
                throw new ApiError(500, 'INTERNAL_ERROR');
              }
              return [{ id: 'a1', code: '1101' }];
            },
            currencies: async () => [{ code: 'BHD', nameAr: '', nameEn: '', symbol: '', decimals: 3, isActive: true }],
            rateLookup: async (c: string, cur: string, d: string) => ({ companyId: c, currencyCode: cur, date: d, rate: 48.75, baseCurrency: 'EGP' }),
          },
        },
        {
          provide: PartnersApi,
          useValue: {
            lookup: async (q: string, role: string) => {
              calls.push(`lookup:${q}:${role}`);
              return [{ id: 'p1', code: 'C-1', nameAr: 'النور', nameEn: 'Noor' }];
            },
            partner: async (id: string) => {
              calls.push(`partner:${id}`);
              throw new ApiError(404, 'NOT_FOUND');
            },
          },
        },
        {
          provide: InventoryApi,
          useValue: {
            items: async () => [{ id: 'i1', code: 'RICE' }],
            item: async (id: string) => {
              calls.push(`item:${id}`);
              return { id, code: 'X' };
            },
            lookup: async (code: string) => {
              if (code !== '622') throw new ApiError(404, 'ITEM_NOT_FOUND');
              return { item: { id: 'i9', code: 'OIL' }, unit: { unitId: 'u1' }, code, scale: null, baseQuantity: null };
            },
          },
        },
        { provide: TreasuryApi, useValue: {} },
        { provide: TaxApi, useValue: {} },
        { provide: SalesApi, useValue: {} },
        { provide: UsersApi, useValue: {} },
      ],
    });
    lookups = TestBed.inject(Lookups);
  });

  it('asks for a list once, shared by every caller at the same time', async () => {
    const [a, b] = await Promise.all([lookups.accounts('c1'), lookups.accounts('c1')]);
    await lookups.accounts('c1');
    expect(a).toBe(b);
    expect(calls).toEqual(['accounts:c1']);
    await lookups.accounts('c2');
    expect(calls).toEqual(['accounts:c1', 'accounts:c2']);
  });

  it('does not keep a failure, and forgets on invalidate and on a tenant switch', async () => {
    failNext = true;
    await expect(lookups.accounts('c1')).rejects.toBeInstanceOf(ApiError);
    await lookups.accounts('c1');
    expect(calls).toEqual(['accounts:c1', 'accounts:c1']);
    lookups.invalidate('accounts');
    await lookups.accounts('c1');
    session.current.set({ id: 't2' });
    await lookups.accounts('c1');
    expect(calls.length).toBe(4);
  });

  it('remembers what a search returned, so the label of a chosen id needs no request', async () => {
    await lookups.searchPartners(' nour ', 'Customer');
    expect(await lookups.partner('p1')).toEqual(expect.objectContaining({ code: 'C-1' }));
    expect(calls).toEqual(['lookup:nour:Customer']);
    expect(await lookups.partner('p404')).toBeNull();
    await lookups.searchItems('rice');
    expect(await lookups.item('i1')).toEqual({ id: 'i1', code: 'RICE' });
    expect(calls).not.toContain('item:i1');
  });

  it('looks a scanned code up, null when nothing matches, and remembers the item', async () => {
    expect(await lookups.itemByCode('000')).toBeNull();
    const found = await lookups.itemByCode('622');
    expect(found?.item.code).toBe('OIL');
    expect(await lookups.item('i9')).toEqual({ id: 'i9', code: 'OIL' });
  });

  it("registers the currencies' decimals for money formatting", async () => {
    await lookups.currencies();
    expect(currencyDecimals('BHD')).toBe(3);
    expect((await lookups.rate('c1', 'USD', '2026-11-22')).rate).toBe(48.75);
  });
});
