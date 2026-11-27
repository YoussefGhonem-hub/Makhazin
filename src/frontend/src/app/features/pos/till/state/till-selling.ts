import { Injectable, inject, signal } from '@angular/core';
import type { CatalogItem } from '../../../../core/api/api-pos.types';
import { TillData, type TillCodeMatch } from '../data/till-data';
import { scaleLine } from '../engine/scale';
import { parseEntry } from '../sale/cart';
import { TillCart } from './till-cart';
import { TillUi } from './till-ui';

/** What the counter says after a scan or a typed code (shown under the barcode box, read by screen readers). */
export interface SellMessage {
  key: string;
  params?: Record<string, string | number>;
  tone: 'info' | 'error';
}

/**
 * Ringing items up (ADR 0015 §5.1, §7): a scanned or typed code (`3*CODE` for three) is an item barcode, a scale label (its weight or
 * its price, `PosScale.Line`, the label and the weight kept on the line) or an item code; a card pressed adds its item (a weighed one asks
 * for the weight).
 */
@Injectable({ providedIn: 'root' })
export class TillSelling {
  private readonly data = inject(TillData);
  private readonly cart = inject(TillCart);
  private readonly ui = inject(TillUi);

  readonly message = signal<SellMessage | null>(null);

  /** A code typed in the barcode box (Enter) or scanned. True when a line was added. */
  enter(text: string): boolean {
    const entry = parseEntry(text);
    if (!entry) return false;
    const match = this.data.findCode(entry.code);
    if (!match) {
      this.message.set({ key: 'pos.till.sell.notFound', params: { code: entry.code }, tone: 'error' });
      return false;
    }
    return this.add(match, entry.quantity);
  }

  /** An item card pressed. */
  pick(item: CatalogItem): void {
    if (item.salesBlocked) {
      this.message.set({ key: 'pos.till.sell.blocked', params: { code: item.code }, tone: 'error' });
      return;
    }
    this.cart.add({ itemId: item.id, quantity: 1 });
    this.message.set(null);
    if (item.isWeighed) this.ui.open('quantity');
  }

  private add(match: TillCodeMatch, quantity: number): boolean {
    const item = match.item;
    if (item.salesBlocked) {
      this.message.set({ key: 'pos.till.sell.blocked', params: { code: item.code }, tone: 'error' });
      return false;
    }
    switch (match.kind) {
      case 'scale': {
        const price = this.cart.listPrice(item.id, null, 1) ?? 0;
        const isPrice = match.reading.valueKind === 'Price';
        const line = scaleLine(isPrice, match.reading.value, price);
        if (line.quantity <= 0) {
          this.message.set({ key: 'pos.till.sell.noPrice', params: { code: item.code }, tone: 'error' });
          return false;
        }
        this.cart.add({ itemId: item.id, quantity: line.quantity, barcode: match.code, scaleWeight: isPrice ? line.quantity : match.reading.value, fromLabel: true });
        break;
      }
      case 'barcode':
        this.cart.add({ itemId: item.id, unitId: match.unitId, quantity, barcode: match.code });
        break;
      default:
        this.cart.add({ itemId: item.id, quantity });
    }
    this.message.set(null);
    return true;
  }
}
