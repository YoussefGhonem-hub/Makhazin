import { Injectable, computed, inject, signal } from '@angular/core';
import type { CatalogItem } from '../../../../core/api/api-pos.types';
import { readLocal, writeLocal } from '../../../../core/storage';
import { TillData } from '../data/till-data';
import { resolvePrice } from '../engine/pricing';
import type { TillPricingContext } from '../engine/sale-pricing';
import type { CalculatedLine } from '../engine/tax-calculator';
import {
  EMPTY_CART,
  addLine,
  applyTypedPrice,
  priceCart,
  pricedIndexes,
  saleOverrideNeeded,
  updateLine,
  voidLine,
  type CartBuyer,
  type CartCustomer,
  type CartLine,
  type CartState,
  type NewLine,
  type OverrideGrant,
} from '../sale/cart';
import { TillContext } from './till-context';

const RECENT_KEY = 'mk.pos.recent';
const RECENT_MAX = 24;

/** A cart line as the ticket shows it: the item, the price charged, the list price, its discount and value with tax. */
export interface CartLineView {
  line: CartLine;
  item: CatalogItem | null;
  /** The receipt line number (1-based). */
  lineNo: number;
  unitPrice: number | null;
  listPrice: number | null;
  calc: CalculatedLine | null;
  /** A deal's free line after this one. */
  free: { item: CatalogItem | null; quantity: number } | null;
}

/** A receipt number reserved for the sale on the counter (kept when the server refuses it: it is rebuilt with the same number). */
export interface CartReservation {
  number: string;
  sequence: number;
  /** The `previousUUID` it was first sealed with (D11: a rebuild keeps it). */
  previousUuid: string | null;
}

/**
 * The sale on the counter: its lines, customer, discounts and override, priced on every change with the till's pipeline (`priceSale`,
 * the server's own rules), and the receipt number it reserved at the first payment.
 */
@Injectable({ providedIn: 'root' })
export class TillCart {
  private readonly ctx = inject(TillContext);
  private readonly data = inject(TillData);
  private readonly stateSignal = signal<CartState>(EMPTY_CART);
  private readonly recentSignal = signal<string[]>(readRecent());

  readonly state = this.stateSignal.asReadonly();
  readonly selected = signal<string | null>(null);
  readonly reservation = signal<CartReservation | null>(null);
  /** The item ids sold lately here (the grid's default). */
  readonly recent = this.recentSignal.asReadonly();

  readonly pricingContext = computed<TillPricingContext | null>(() => {
    const config = this.ctx.config();
    this.data.catalogVersion();
    if (!config?.pricing || !config.taxes || !config.company) return null;
    const customer = this.stateSignal().customer;
    return {
      pricing: config.pricing,
      taxes: config.taxes,
      item: (id) => this.data.item(id) ?? undefined,
      currency: config.company.baseCurrency,
      date: this.ctx.today(),
      customerId: customer && !customer.pending ? customer.id : null,
      partnerGroupId: customer?.partnerGroupId ?? null,
      country: config.company.country,
    };
  });
  readonly pricing = computed(() => {
    const ctx = this.pricingContext();
    return ctx ? priceCart(ctx, this.stateSignal()) : { priced: null, error: null };
  });
  readonly priced = computed(() => this.pricing().priced);
  readonly error = computed(() => this.pricing().error);
  readonly total = computed(() => this.priced()?.total ?? 0);
  readonly isEmpty = computed(() => this.stateSignal().lines.length === 0);
  readonly overrideNeeded = computed(() => saleOverrideNeeded(this.stateSignal(), this.ctx.cashier()));

  readonly lines = computed<CartLineView[]>(() => {
    const state = this.stateSignal();
    const priced = this.priced();
    this.data.catalogVersion();
    const indexes = priced ? pricedIndexes(priced) : [];
    return state.lines.map((line, i) => {
      const at = indexes[i];
      const next = priced && at !== undefined ? priced.lines[at + 1] : undefined;
      const free = next?.isFree ? { item: this.data.item(next.itemId), quantity: next.quantity } : null;
      return {
        line,
        item: this.data.item(line.itemId),
        lineNo: at !== undefined ? at + 1 : i + 1,
        unitPrice: priced && at !== undefined ? priced.lines[at].unitPrice : null,
        listPrice: priced && at !== undefined ? priced.listPrices[at] : this.listPrice(line.itemId, line.unitId, line.quantity),
        calc: priced && at !== undefined ? priced.result.lines[at] : null,
        free,
      };
    });
  });

  readonly selectedLine = computed(() => {
    const key = this.selected();
    const lines = this.lines();
    return lines.find((l) => l.line.key === key) ?? lines[lines.length - 1] ?? null;
  });

  /** The list price of an item for the counter (the cards, a line the pipeline could not price). */
  listPrice(itemId: string, unitId: string | null = null, quantity = 1): number | null {
    const ctx = this.pricingContext();
    const item = this.data.item(itemId);
    if (!ctx || !item) return null;
    const unit = item.units.find((u) => u.unitId === (unitId ?? item.salesUnitId ?? item.baseUnitId)) ?? { unitId: item.baseUnitId, factor: 1 };
    return resolvePrice(ctx.pricing, {
      itemId,
      itemGroupId: item.groupId ?? null,
      unitId: unit.unitId,
      baseUnitId: item.baseUnitId,
      unitFactor: unit.factor,
      quantity,
      date: ctx.date,
      currencyCode: ctx.currency,
      exchangeRate: 1,
      customerId: ctx.customerId ?? null,
    }).price.unitPrice;
  }

  add(line: NewLine): string {
    const { lines, key } = addLine(this.stateSignal().lines, line);
    this.stateSignal.update((s) => ({ ...s, lines }));
    this.selected.set(key);
    this.remember(line.itemId);
    return key;
  }

  setQuantity(key: string, quantity: number): void {
    this.patch(key, { quantity });
  }

  setDiscount(key: string, percent: number | null): void {
    this.patch(key, { discountPercent: percent && percent > 0 ? percent : null, priceOverride: null });
  }

  /** A typed price (lower: the discount it stands for; higher: the unit price). */
  setPrice(key: string, price: number): void {
    const line = this.stateSignal().lines.find((l) => l.key === key);
    if (!line) return;
    const view = this.lines().find((l) => l.line.key === key);
    const typed = applyTypedPrice(line, view?.listPrice ?? null, price);
    this.patch(key, { priceOverride: typed.priceOverride, discountPercent: typed.discountPercent });
  }

  /** Removes a line, counted as voided with its value. */
  remove(key: string): void {
    const view = this.lines().find((l) => l.line.key === key);
    const amount = view?.calc?.payable ?? (view?.listPrice ?? 0) * (view?.line.quantity ?? 0);
    this.stateSignal.update((s) => voidLine(s, key, amount));
    if (this.selected() === key) this.selected.set(this.stateSignal().lines.at(-1)?.key ?? null);
  }

  setDocumentDiscount(percent: number | null): void {
    this.stateSignal.update((s) => ({ ...s, documentDiscountPercent: percent && percent > 0 ? percent : null }));
  }

  setCustomer(customer: CartCustomer | null): void {
    this.stateSignal.update((s) => ({ ...s, customer, buyer: customer ? null : s.buyer }));
  }

  setBuyer(buyer: CartBuyer | null): void {
    this.stateSignal.update((s) => ({ ...s, buyer }));
  }

  setOverride(override: OverrideGrant | null): void {
    this.stateSignal.update((s) => ({ ...s, override }));
  }

  /** A new sale (the reserved number is given up: a gap the server sees as voided). */
  clear(): void {
    this.stateSignal.set(EMPTY_CART);
    this.selected.set(null);
    this.reservation.set(null);
  }

  select(key: string | null): void {
    this.selected.set(key);
  }

  /** Moves the selection up or down the lines. */
  move(step: number): void {
    const lines = this.stateSignal().lines;
    if (lines.length === 0) return;
    const at = lines.findIndex((l) => l.key === this.selectedLine()?.line.key);
    const next = Math.min(lines.length - 1, Math.max(0, (at < 0 ? lines.length - 1 : at) + step));
    this.selected.set(lines[next].key);
  }

  private patch(key: string, change: Partial<Omit<CartLine, 'key'>>): void {
    this.stateSignal.update((s) => ({ ...s, lines: updateLine(s.lines, key, change) }));
  }

  private remember(itemId: string): void {
    const next = [itemId, ...this.recentSignal().filter((id) => id !== itemId)].slice(0, RECENT_MAX);
    this.recentSignal.set(next);
    writeLocal(RECENT_KEY, JSON.stringify(next));
  }
}

function readRecent(): string[] {
  try {
    const value = JSON.parse(readLocal(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}
