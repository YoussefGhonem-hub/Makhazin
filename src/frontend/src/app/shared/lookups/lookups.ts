import { Injectable, inject } from '@angular/core';
import { UsersApi } from '../../core/api/api';
import { AccountingApi } from '../../core/api/api-accounting';
import type { AccountDto, CurrencyDto, DimensionKind, DimensionValueDto, RateLookupDto } from '../../core/api/api-accounting.types';
import { InventoryApi } from '../../core/api/api-inventory';
import type { ItemDto, ItemLookupDto, WarehouseDto } from '../../core/api/api-inventory.types';
import { PartnersApi } from '../../core/api/api-partners';
import type { PartnerLookupItem, PartnerRole } from '../../core/api/api-partners.types';
import { SalesApi } from '../../core/api/api-sales';
import type { RepDto } from '../../core/api/api-sales.types';
import { TaxApi } from '../../core/api/api-tax';
import type { TaxCodeDto } from '../../core/api/api-tax.types';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { TreasuryAccountDto } from '../../core/api/api-treasury.types';
import type { UserLookup } from '../../core/api/api-types';
import { isApiError } from '../../core/api/api-error';
import { registerCurrencyDecimals } from '../../core/i18n/format';
import { SessionService } from '../../core/session/session.service';

/** How long a reference list stays cached (a module's master-data screen calls `invalidate` after a change). */
const TTL = 5 * 60_000;
/** Exchange rates change during the day: a shorter life. */
const RATE_TTL = 60_000;

interface Entry {
  at: number;
  ttl: number;
  value: Promise<unknown>;
}

/**
 * The reference data every document picks from (accounts, partners, items, warehouses, treasury
 * accounts, tax codes, currencies and rates, dimension values, sales reps, users), loaded once and
 * shared by all pickers on all screens: a 100-line journal asks for the chart of accounts once.
 *
 * - Lists (accounts, warehouses…) are cached per company for {@link TTL}; searches (partners, items,
 *   users) go to the server each time but remember every record they return, so the label of a
 *   chosen id needs no second request.
 * - The cache follows the tenant: switching tenant empties it.
 * - A failed request is not cached (the next picker tries again).
 * - After a screen changes master data, it calls `invalidate('accounts')` (or `invalidate()`).
 */
@Injectable({ providedIn: 'root' })
export class Lookups {
  private readonly session = inject(SessionService);
  private readonly accounting = inject(AccountingApi);
  private readonly partnersApi = inject(PartnersApi);
  private readonly inventory = inject(InventoryApi);
  private readonly treasury = inject(TreasuryApi);
  private readonly tax = inject(TaxApi);
  private readonly sales = inject(SalesApi);
  private readonly usersApi = inject(UsersApi);

  private readonly entries = new Map<string, Entry>();
  private tenant: string | null | undefined;

  /** Forgets cached data whose key starts with `prefix` (`accounts`, `items`, `partners`…), or all of it. */
  invalidate(prefix?: string): void {
    for (const key of [...this.entries.keys()]) {
      if (!prefix || key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  // ---- Lists ---------------------------------------------------------------------------------

  /** The chart of accounts of a company (every account; pickers keep the ones they allow). */
  accounts(companyId: string | null | undefined): Promise<AccountDto[]> {
    return this.cached(`accounts:${companyId ?? ''}`, () => this.accounting.accounts(companyId));
  }

  /** The currencies, with their decimals registered for money formatting. */
  currencies(): Promise<CurrencyDto[]> {
    return this.cached('currencies', async () => {
      const list = await this.accounting.currencies();
      registerCurrencyDecimals(list);
      return list;
    });
  }

  /** A company's exchange rate for a currency on a date; `rate` is null when none is entered. */
  rate(companyId: string, currencyCode: string, date: string): Promise<RateLookupDto> {
    return this.cached(`rates:${companyId}:${currencyCode}:${date}`, () => this.accounting.rateLookup(companyId, currencyCode, date), RATE_TTL);
  }

  dimensionValues(kind: DimensionKind, companyId: string | null | undefined): Promise<DimensionValueDto[]> {
    return this.cached(`dimensions:${kind}:${companyId ?? ''}`, () => this.accounting.dimensionValues(kind, companyId));
  }

  /** The warehouses of a company with their locations. */
  warehouses(companyId: string | null | undefined): Promise<WarehouseDto[]> {
    return this.cached(`warehouses:${companyId ?? ''}`, () => this.inventory.warehouses(companyId));
  }

  /** Cash boxes and bank accounts of a company. */
  treasuryAccounts(companyId: string | null | undefined): Promise<TreasuryAccountDto[]> {
    return this.cached(`treasury:${companyId ?? ''}`, () => this.treasury.accounts(companyId));
  }

  /** The active tax codes of a country (EG, SA). */
  taxCodes(country: string | null | undefined): Promise<TaxCodeDto[]> {
    return this.cached(`taxCodes:${country ?? ''}`, () => this.tax.codes(country));
  }

  reps(): Promise<RepDto[]> {
    return this.cached('reps', () => this.sales.reps());
  }

  // ---- Searches, with every returned record remembered by id ---------------------------------

  /** Customers and/or vendors by code, name, tax number or phone. */
  async searchPartners(query: string, role?: PartnerRole | null, take = 20): Promise<PartnerLookupItem[]> {
    const list = await this.partnersApi.lookup(query.trim(), role, take);
    for (const partner of list) this.remember(`partners:${partner.id}`, partner);
    return list;
  }

  /** A partner by id (from an earlier search, else the server). Null when it no longer exists. */
  partner(id: string): Promise<PartnerLookupItem | null> {
    return this.cached(`partners:${id}`, async () => {
      try {
        const p = await this.partnersApi.partner(id);
        return { id: p.id, code: p.code, nameAr: p.nameAr, nameEn: p.nameEn, isCustomer: p.isCustomer, isVendor: p.isVendor, taxNumber: p.taxNumber, currencyCode: p.currencyCode, isActive: p.isActive };
      } catch (error) {
        if (isApiError(error) && error.status === 404) return null;
        throw error;
      }
    });
  }

  /** Items by code, name or exact barcode. */
  async searchItems(query: string, take = 20): Promise<ItemDto[]> {
    const list = await this.inventory.items(query.trim(), take);
    for (const item of list) this.remember(`items:${item.id}`, item);
    return list;
  }

  /** An item by id, with its units (from an earlier search or scan, else the server). */
  item(id: string): Promise<ItemDto | null> {
    return this.cached(`items:${id}`, async () => {
      try {
        return await this.inventory.item(id);
      } catch (error) {
        if (isApiError(error) && error.status === 404) return null;
        throw error;
      }
    });
  }

  /** A scanned or typed code: a barcode (item or unit), a scale label, or an item code. Null when nothing matches. */
  async itemByCode(code: string): Promise<ItemLookupDto | null> {
    try {
      const found = await this.inventory.lookup(code.trim());
      this.remember(`items:${found.item.id}`, found.item);
      return found;
    } catch (error) {
      if (isApiError(error) && (error.status === 404 || error.code === 'ITEM_NOT_FOUND')) return null;
      throw error;
    }
  }

  /** The tenant's members by name or email. */
  async searchUsers(query: string): Promise<UserLookup[]> {
    const list = await this.usersApi.lookup(query.trim() || undefined);
    for (const user of list) this.remember(`users:${user.id}`, user);
    return list;
  }

  /** A member by id (from an earlier search, else the first page of members). */
  user(id: string): Promise<UserLookup | null> {
    return this.cached(`users:${id}`, async () => (await this.usersApi.lookup()).find((u) => u.id === id) ?? null);
  }

  // ---- The cache -----------------------------------------------------------------------------

  private cached<T>(key: string, load: () => Promise<T>, ttl = TTL): Promise<T> {
    this.followTenant();
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && now - hit.at < hit.ttl) return hit.value as Promise<T>;
    const value = load();
    this.entries.set(key, { at: now, ttl, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    return value;
  }

  private remember(key: string, value: unknown): void {
    this.followTenant();
    this.entries.set(key, { at: Date.now(), ttl: TTL, value: Promise.resolve(value) });
  }

  private followTenant(): void {
    const tenant = this.session.tenant()?.id ?? null;
    if (tenant !== this.tenant) {
      this.entries.clear();
      this.tenant = tenant;
    }
  }
}
