import { Injectable } from '@angular/core';
import { ApiClient } from './api';

/**
 * Access and approvals additions of the roles scope (P1–P3, ADR 0012): `/api/access`, `/api/approvals/delegations`, `/api/devices`, role limits.
 * Owned by the access screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class AccessApi extends ApiClient {
  // The module adds its calls here: this.get / post / put / delete / download / upload (core/api/api.ts).
}
