import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { ItemDto, ItemLookupDto, WarehouseDto } from './api-inventory.types';

/**
 * P9–P10 Inventory (`/api/inventory`, ADR 0010, 0011).
 * Owned by the inventory screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class InventoryApi extends ApiClient {
  /** Search by code, name or an exact barcode (active items unless asked). */
  items(search: string, take = 20, includeInactive = false) {
    return this.get<ItemDto[]>('/api/inventory/items', { search, take, includeInactive });
  }
  item(id: string) {
    return this.get<ItemDto>(`/api/inventory/items/${id}`);
  }
  /** A scanned code: a barcode of the item or one of its units, a scale label, or an item code (404 ITEM_NOT_FOUND). */
  lookup(code: string) {
    return this.get<ItemLookupDto>('/api/inventory/items/lookup', { code });
  }
  /** Warehouses with their locations. */
  warehouses(companyId?: string | null, branchId?: string | null, includeInactive = false) {
    return this.get<WarehouseDto[]>('/api/inventory/warehouses', { companyId, branchId, includeInactive });
  }
}
