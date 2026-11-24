import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { AccountDto, CurrencyDto, RateLookupDto, DimensionDto, DimensionKind, DimensionValueDto } from './api-accounting.types';

/**
 * P5 Accounting (`/api/accounting`, ADR 0006).
 * Owned by the accounting screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class AccountingApi extends ApiClient {
  /** The chart of accounts of a company (groups and leaves; the account picker keeps the postable ones). */
  accounts(companyId?: string | null) {
    return this.get<AccountDto[]>('/api/accounting/accounts', { companyId });
  }
  currencies() {
    return this.get<CurrencyDto[]>('/api/accounting/currencies');
  }
  /** The company's rate for a currency on a date (`rate` is null when none is entered). */
  rateLookup(companyId: string, currencyCode: string, date: string) {
    return this.get<RateLookupDto>('/api/accounting/rates/lookup', { companyId, currencyCode, date });
  }
  dimensions() {
    return this.get<DimensionDto[]>('/api/accounting/dimensions');
  }
  dimensionValues(kind: DimensionKind, companyId?: string | null) {
    return this.get<DimensionValueDto[]>(`/api/accounting/dimensions/${kind}/values`, { companyId });
  }
}
