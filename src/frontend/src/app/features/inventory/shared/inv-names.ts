import { Injectable, computed, inject, signal } from '@angular/core';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemDto, ItemInfo, LocationInfo, TransferWarehouseDto, WarehouseDto } from '../../../core/api/api-inventory.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import type { TrackedItem } from './tracking';

/**
 * The names the inventory screens show for the ids the API answers: items (many at once, so a count of a thousand lines asks once),
 * the warehouses and locations of the user's scope, and the names of the other warehouses a transfer goes to. The warehouses come from
 * the shared lookups, so the pickers and the screens read the same list.
 */
@Injectable({ providedIn: 'root' })
export class InvNames {
  private readonly api = inject(InventoryApi);
  private readonly lookups = inject(Lookups);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  private readonly items = signal<ReadonlyMap<string, TrackedItem>>(new Map());
  private readonly warehouseList = signal<readonly WarehouseDto[]>([]);
  private readonly others = signal<readonly TransferWarehouseDto[]>([]);
  private tenant: string | null = null;

  readonly warehouses = this.warehouseList.asReadonly();
  /** Warehouses of the whole tenant, as far as the user may name them (for transfers). */
  readonly transferWarehouses = this.others.asReadonly();

  private readonly byWarehouse = computed(() => {
    const map = new Map<string, { code: string; nameAr: string; nameEn: string }>();
    for (const w of this.others()) map.set(w.id, w);
    for (const w of this.warehouseList()) map.set(w.id, w);
    return map;
  });
  private readonly byLocation = computed(() => new Map(this.warehouseList().flatMap((w) => w.locations.map((l) => [l.id, l] as const))));

  // ---- Loading -------------------------------------------------------------------------------

  /** Reads the items not known yet (in groups of 500); an item that no longer exists simply has no name. */
  async loadItems(ids: Iterable<string | null | undefined>): Promise<void> {
    this.followTenant();
    const known = this.items();
    const missing = [...new Set([...ids].filter((id): id is string => !!id && !known.has(id)))];
    if (!missing.length) return;
    const chunks = Array.from({ length: Math.ceil(missing.length / 500) }, (_, i) => missing.slice(i * 500, i * 500 + 500));
    const found = (await Promise.all(chunks.map((chunk) => this.api.itemsByIds(chunk).catch(() => [] as ItemInfo[])))).flat();
    this.items.update((map) => new Map([...map, ...found.map((i) => [i.id, tracked(i)] as const)]));
  }

  /** Remembers an item a picker already gave. */
  remember(item: ItemDto): void {
    this.followTenant();
    this.items.update((map) => new Map(map).set(item.id, tracked(item)));
  }

  async loadWarehouses(): Promise<readonly WarehouseDto[]> {
    this.followTenant();
    const list = await this.lookups.warehouses(null).catch(() => [] as WarehouseDto[]);
    this.warehouseList.set(list);
    return list;
  }

  /** The other ends of a transfer: every active warehouse's name (transfers and transfer requests only). */
  async loadTransferWarehouses(): Promise<readonly TransferWarehouseDto[]> {
    this.followTenant();
    if (!this.session.canAny(['inv.transfers.view', 'inv.transferRequests.view']) || !this.session.can('inv.warehouses.view')) return [];
    const list = await this.api.transferWarehouses().catch(() => [] as TransferWarehouseDto[]);
    this.others.set(list);
    return list;
  }

  // ---- Reading -------------------------------------------------------------------------------

  item(id: string | null | undefined): TrackedItem | null {
    return id ? (this.items().get(id) ?? null) : null;
  }

  itemCode(id: string | null | undefined): string {
    return this.item(id)?.code ?? '';
  }

  itemName(id: string | null | undefined): string {
    const item = this.item(id);
    return item ? this.i18n.name(item) : '';
  }

  unitName(itemId: string | null | undefined, unitId: string | null | undefined): string {
    const item = this.item(itemId);
    const unit = item?.units.find((u) => u.unitId === (unitId ?? item.baseUnitId));
    return unit ? this.i18n.name(unit) : '';
  }

  warehouse(id: string | null | undefined): WarehouseDto | null {
    return id ? (this.warehouseList().find((w) => w.id === id) ?? null) : null;
  }

  warehouseName(id: string | null | undefined): string {
    const w = id ? this.byWarehouse().get(id) : null;
    return w ? `${w.code} · ${this.i18n.name(w)}` : '';
  }

  location(id: string | null | undefined): LocationInfo | null {
    return id ? (this.byLocation().get(id) ?? null) : null;
  }

  locationCode(id: string | null | undefined): string {
    return this.location(id)?.code ?? '';
  }

  private followTenant(): void {
    const tenant = this.session.tenant()?.id ?? null;
    if (tenant === this.tenant) return;
    this.tenant = tenant;
    this.items.set(new Map());
    this.warehouseList.set([]);
    this.others.set([]);
  }
}

export function tracked(item: ItemDto | ItemInfo): TrackedItem {
  return {
    id: item.id,
    code: item.code,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    tracking: item.tracking,
    hasExpiry: item.hasExpiry,
    baseUnitId: item.baseUnitId,
    units: item.units.map((u) => ({ unitId: u.unitId, code: u.code, nameAr: u.nameAr, nameEn: u.nameEn, factor: u.factor, isBase: u.isBase })),
  };
}
