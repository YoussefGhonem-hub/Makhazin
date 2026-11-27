import { Injectable, inject } from '@angular/core';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { ChequeBookDto, CustodianDto, ExpenseCategoryDto } from '../../core/api/api-treasury.types';
import { SessionService } from '../../core/session/session.service';

interface Entry {
  at: number;
  value: Promise<unknown>;
}

const TTL = 5 * 60_000;

/**
 * The module's own reference lists (expense categories, custodians, cheque books), read once per company and shared by
 * the lines of a voucher. The shared pickers' lists (accounts, partners, cash boxes) live in shared/lookups.
 */
@Injectable({ providedIn: 'root' })
export class TreasuryLookups {
  private readonly api = inject(TreasuryApi);
  private readonly session = inject(SessionService);
  private readonly entries = new Map<string, Entry>();
  private tenant: string | null | undefined;

  categories(companyId: string | null): Promise<ExpenseCategoryDto[]> {
    return this.cached(`categories:${companyId ?? ''}`, () => this.api.expenseCategories(companyId));
  }

  custodians(companyId: string | null): Promise<CustodianDto[]> {
    return this.cached(`custodians:${companyId ?? ''}`, () => this.api.custodians(companyId));
  }

  chequeBooks(accountId: string): Promise<ChequeBookDto[]> {
    return this.cached(`chequeBooks:${accountId}`, () => this.api.chequeBooks(accountId));
  }

  invalidate(prefix: 'categories' | 'custodians' | 'chequeBooks'): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.entries.delete(key);
  }

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const tenant = this.session.tenant()?.id ?? null;
    if (tenant !== this.tenant) {
      this.entries.clear();
      this.tenant = tenant;
    }
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.value as Promise<T>;
    const value = load();
    this.entries.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    return value;
  }
}
