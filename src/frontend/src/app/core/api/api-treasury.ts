import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { TreasuryAccountDto, TreasuryAccountKind } from './api-treasury.types';

/**
 * P7 Treasury, banks and cheques (`/api/treasury`, ADR 0008).
 * Owned by the treasury screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class TreasuryApi extends ApiClient {
  /** Cash boxes and bank accounts; `canReceive` / `canPay` say what the current user may do with each. */
  accounts(companyId?: string | null, kind?: TreasuryAccountKind | null, includeInactive = false) {
    return this.get<TreasuryAccountDto[]>('/api/treasury/accounts', { companyId, kind, includeInactive });
  }
}
