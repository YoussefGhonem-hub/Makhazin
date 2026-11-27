import { Injectable, inject, signal } from '@angular/core';
import type { ItemDto, WarehouseDto } from '../../../core/api/api-inventory.types';
import type { PartnerLookupItem } from '../../../core/api/api-partners.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { Lookups } from '../../../shared/lookups/lookups';

/**
 * Names for the ids the purchasing lists and documents carry (vendor, item, unit, warehouse,
 * branch): read synchronously from signals, so a grid column `value` or a template re-renders when a
 * name arrives. Each id is asked once through the shared lookups (cached per tenant); a record the
 * user may not read (no partners permission, say) shows its short id instead of a blank.
 */
@Injectable({ providedIn: 'root' })
export class PuNames {
  private readonly lookups = inject(Lookups);
  private readonly i18n = inject(I18n);
  private readonly context = inject(BranchContext);

  private readonly partners = signal<ReadonlyMap<string, PartnerLookupItem | null>>(new Map());
  private readonly items = signal<ReadonlyMap<string, ItemDto | null>>(new Map());
  private readonly warehouses = signal<ReadonlyMap<string, WarehouseDto>>(new Map());
  private readonly asked = new Set<string>();

  /** `code · name` of a vendor (or customer). */
  partner(id: string | null | undefined): string {
    if (!id) return '';
    const found = this.partners().get(id);
    if (found === undefined) {
      this.fetch(`p:${id}`, () => this.lookups.partner(id), (record) => this.partners.update((m) => new Map(m).set(id, record)));
      return '';
    }
    return found ? this.i18n.name(found) : short(id);
  }

  partnerCode(id: string | null | undefined): string {
    if (!id) return '';
    this.partner(id);
    return this.partners().get(id)?.code ?? '';
  }

  partnerRecord(id: string | null | undefined): PartnerLookupItem | null {
    if (!id) return null;
    this.partner(id);
    return this.partners().get(id) ?? null;
  }

  /** The item's name in the current language. */
  item(id: string | null | undefined): string {
    const record = this.itemRecord(id);
    return record ? this.i18n.name(record) : id && this.items().get(id) === null ? short(id) : '';
  }

  itemCode(id: string | null | undefined): string {
    return this.itemRecord(id)?.code ?? '';
  }

  itemRecord(id: string | null | undefined): ItemDto | null {
    if (!id) return null;
    const found = this.items().get(id);
    if (found === undefined) {
      this.fetch(`i:${id}`, () => this.lookups.item(id), (record) => this.items.update((m) => new Map(m).set(id, record)));
      return null;
    }
    return found;
  }

  /** An item with its units, weight and volume, once loaded (also remembered for the synchronous reads). */
  async loadItem(id: string): Promise<ItemDto | null> {
    const cached = this.items().get(id);
    if (cached !== undefined) return cached;
    try {
      const item = await this.lookups.item(id);
      this.items.update((m) => new Map(m).set(id, item));
      return item;
    } catch {
      return null;
    }
  }

  /** A unit's code in its item (`CTN12`), or the item's base unit when none is given. */
  unit(itemId: string | null | undefined, unitId: string | null | undefined): string {
    const item = this.itemRecord(itemId);
    if (!item) return '';
    const unit = item.units.find((u) => u.unitId === (unitId ?? item.baseUnitId));
    return unit ? this.i18n.name(unit) : '';
  }

  /** A warehouse of the current company (or the given one). */
  warehouse(id: string | null | undefined, companyId?: string | null): string {
    if (!id) return '';
    const found = this.warehouses().get(id);
    if (!found) {
      const company = companyId ?? this.context.company()?.id ?? null;
      this.fetch(`w:${company ?? ''}`, () => this.lookups.warehouses(company), (list) =>
        this.warehouses.update((m) => {
          const next = new Map(m);
          for (const w of list) next.set(w.id, w);
          return next;
        }),
      );
      return '';
    }
    return this.i18n.name(found);
  }

  warehouseRecord(id: string | null | undefined): WarehouseDto | null {
    if (!id) return null;
    this.warehouse(id);
    return this.warehouses().get(id) ?? null;
  }

  /** A location (bin) of a warehouse. */
  location(warehouseId: string | null | undefined, locationId: string | null | undefined): string {
    if (!locationId) return '';
    const warehouse = this.warehouseRecord(warehouseId);
    const location = warehouse?.locations?.find((l) => l.id === locationId);
    return location ? `${location.code} · ${this.i18n.name(location)}` : '';
  }

  branch(id: string | null | undefined): string {
    if (!id) return '';
    const branch = this.context.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  private fetch<T>(key: string, load: () => Promise<T>, done: (value: T) => void): void {
    if (this.asked.has(key)) return;
    this.asked.add(key);
    // Asked outside the reading template's change detection; the signal update re-renders it.
    queueMicrotask(() =>
      load().then(done, () => {
        // Not allowed or gone: a short id instead of a name, and a later read may try again.
        this.asked.delete(key);
        if (key.startsWith('p:')) this.partners.update((m) => new Map(m).set(key.slice(2), null));
        if (key.startsWith('i:')) this.items.update((m) => new Map(m).set(key.slice(2), null));
      }),
    );
  }
}

/** The first block of an id, for a record the user cannot read. */
function short(id: string): string {
  return `#${id.slice(0, 8)}`;
}
