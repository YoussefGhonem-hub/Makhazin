import { Injectable } from '@angular/core';
import { ApiClient } from './api';

/**
 * P11 Purchasing (`/api/purchasing`, ADR 0013).
 * Owned by the purchasing screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class PurchasingApi extends ApiClient {
  // The module adds its calls here: this.get / post / put / delete / download / upload (core/api/api.ts).
}
