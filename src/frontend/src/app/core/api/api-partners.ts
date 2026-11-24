import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { PartnerDto, PartnerLookupItem, PartnerRole } from './api-partners.types';

/**
 * P6 Customers and vendors (`/api/partners`, ADR 0007).
 * Owned by the partners screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class PartnersApi extends ApiClient {
  /** Search by code, name, tax number or phone; `role` keeps customers or vendors only. */
  lookup(q: string, role?: PartnerRole | null, take = 20, activeOnly = true) {
    return this.get<PartnerLookupItem[]>('/api/partners/lookup', { q, role, take, activeOnly });
  }
  partner(id: string) {
    return this.get<PartnerDto>(`/api/partners/${id}`);
  }
}
