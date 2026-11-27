import { Injectable, inject, signal } from '@angular/core';
import type { ItemDto, WarehouseDto } from '../../../core/api/api-inventory.types';
import type { PriceListDto, RepDto } from '../../../core/api/api-sales.types';
import { SalesApi } from '../../../core/api/api-sales';
import { I18n } from '../../../core/i18n/i18n.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';

interface Named {
  code: string;
  nameAr: string;
  nameEn: string;
}

/**
 * The names the sales screens show for the ids the API answers: customers (read once each through the shared lookups, which the pickers
 * share), items with their units, reps, warehouses, branches and price lists. Lists ask for the names of a page's rows; templates read
 * them through signals, so a name shows as soon as it arrives. A record the user may not read shows its code-less fallback (`—`).
 */
@Injectable({ providedIn: 'root' })
export class SalesNames {
  private readonly lookups = inject(Lookups);
  private readonly api = inject(SalesApi);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly session = inject(SessionService);

  private readonly partners = signal<ReadonlyMap<string, Named | null>>(new Map());
  private readonly itemMap = signal<ReadonlyMap<string, ItemDto | null>>(new Map());
  private readonly repList = signal<readonly RepDto[]>([]);
  private readonly warehouseList = signal<readonly WarehouseDto[]>([]);
  private readonly priceListList = signal<readonly PriceListDto[]>([]);
  private loadedReps = false;
  private loadedWarehouses = false;
  private loadedPriceLists = false;
  private tenant: string | null = null;

  readonly reps = this.repList.asReadonly();
  readonly warehouses = this.warehouseList.asReadonly();
  readonly priceLists = this.priceListList.asReadonly();

  // ---- Loading ---------------------------------------------------------------------------------

  /** Reads the customers not known yet (each once; the lookups cache them for the pickers too). */
  async loadPartners(ids: Iterable<string | null | undefined>): Promise<void> {
    this.follow();
    const known = this.partners();
    const missing = [...new Set([...ids].filter((id): id is string => !!id && !known.has(id)))];
    if (!missing.length) return;
    const found = await Promise.all(missing.map(async (id) => [id, await this.lookups.partner(id).catch(() => null)] as const));
    this.partners.update((map) => new Map([...map, ...found]));
  }

  /** Reads the items not known yet (each once, with their units). */
  async loadItems(ids: Iterable<string | null | undefined>): Promise<void> {
    this.follow();
    const known = this.itemMap();
    const missing = [...new Set([...ids].filter((id): id is string => !!id && !known.has(id)))];
    if (!missing.length) return;
    const found = await Promise.all(missing.map(async (id) => [id, await this.lookups.item(id).catch(() => null)] as const));
    this.itemMap.update((map) => new Map([...map, ...found]));
  }

  /** Remembers an item a picker already gave. */
  rememberItem(item: ItemDto): void {
    this.follow();
    this.itemMap.update((map) => new Map(map).set(item.id, item));
  }

  async loadReps(): Promise<void> {
    this.follow();
    if (this.loadedReps) return;
    this.loadedReps = true;
    this.repList.set(await this.lookups.reps().catch(() => [] as RepDto[]));
  }

  async loadWarehouses(): Promise<void> {
    this.follow();
    if (this.loadedWarehouses) return;
    this.loadedWarehouses = true;
    this.warehouseList.set(await this.lookups.warehouses(null).catch(() => [] as WarehouseDto[]));
  }

  async loadPriceLists(force = false): Promise<void> {
    this.follow();
    if (this.loadedPriceLists && !force) return;
    this.loadedPriceLists = true;
    if (!this.session.can('sa.priceLists.view', 'sales')) return;
    this.priceListList.set(await this.api.priceLists().catch(() => [] as PriceListDto[]));
  }

  // ---- Names -----------------------------------------------------------------------------------

  customer(id: string | null | undefined): string {
    if (!id) return this.i18n.t('sales.walkIn');
    const p = this.partners().get(id);
    return p ? this.i18n.name(p) : p === null ? '—' : '';
  }

  customerCode(id: string | null | undefined): string {
    return (id && this.partners().get(id)?.code) || '';
  }

  item(id: string | null | undefined): ItemDto | null {
    return id ? (this.itemMap().get(id) ?? null) : null;
  }

  itemName(id: string | null | undefined, fallback: string | null = null): string {
    const item = this.item(id);
    return item ? `${item.code} · ${this.i18n.name(item)}` : (fallback ?? '');
  }

  unitCode(itemId: string | null | undefined, unitId: string | null | undefined): string {
    const unit = this.item(itemId)?.units.find((u) => u.unitId === unitId);
    return unit ? this.i18n.name(unit) : '';
  }

  rep(id: string | null | undefined): string {
    const r = id ? this.repList().find((x) => x.id === id) : null;
    return r ? this.i18n.name(r) : '';
  }

  warehouse(id: string | null | undefined): string {
    const w = id ? this.warehouseList().find((x) => x.id === id) : null;
    return w ? this.i18n.name(w) : '';
  }

  branch(id: string | null | undefined): string {
    const b = id ? this.branches.branches().find((x) => x.id === id) : null;
    return b ? this.i18n.name(b) : '';
  }

  priceList(id: string | null | undefined): string {
    const l = id ? this.priceListList().find((x) => x.id === id) : null;
    return l ? `${l.code} · ${this.i18n.name(l)}` : '';
  }

  /** Forgets everything on a tenant switch (ids of one tenant mean nothing in another). */
  private follow(): void {
    const tenant = this.session.tenant()?.id ?? null;
    if (tenant === this.tenant) return;
    this.tenant = tenant;
    this.partners.set(new Map());
    this.itemMap.set(new Map());
    this.repList.set([]);
    this.warehouseList.set([]);
    this.priceListList.set([]);
    this.loadedReps = this.loadedWarehouses = this.loadedPriceLists = false;
  }
}
