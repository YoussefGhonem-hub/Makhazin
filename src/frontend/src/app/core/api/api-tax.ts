import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { TaxCodeDto, TaxKind, TaxDocumentRequest, TaxDocumentResult } from './api-tax.types';

/**
 * P8 Tax engine (`/api/tax`, ADR 0009).
 * Owned by the tax screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class TaxApi extends ApiClient {
  codes(country?: string | null, kind?: TaxKind | null, includeInactive = false) {
    return this.get<TaxCodeDto[]>('/api/tax/codes', { country, kind, includeInactive });
  }
  /** The taxes of a document as the server rounds them (any tenant member; used for live totals). */
  calculate(body: TaxDocumentRequest) {
    return this.post<TaxDocumentResult>('/api/tax/calculate', body);
  }
}
