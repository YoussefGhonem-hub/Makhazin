import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { RepDto } from './api-sales.types';

/**
 * P12 Sales (`/api/sales`, ADR 0014).
 * Owned by the sales screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class SalesApi extends ApiClient {
  reps() {
    return this.get<RepDto[]>('/api/sales/reps');
  }
}
