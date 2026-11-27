import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { AmountPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { MkNumberInput } from '../../../../shared/ui/number-input';
import { manualPercent } from '../engine/pricing';
import { impliedDiscountPercent } from '../engine/sale-pricing';
import { TillOverride } from '../override/till-override';
import { TillCart } from '../state/till-cart';
import { TillContext } from '../state/till-context';
import { TillUi, type TillDialog } from '../state/till-ui';
import { cleanQuantity, discountNeedsOverride, overrideCovers, quantityDecimals } from './cart';

type Mode = Extract<TillDialog, 'quantity' | 'discount' | 'documentDiscount' | 'price'>;
const MODES: readonly Mode[] = ['quantity', 'discount', 'documentDiscount', 'price'];

/**
 * The selected line's quantity (F4; a weighed item's to 3 decimals), line discount % (F6), price (F7), or the receipt's discount %
 * (Shift+F6). A discount — or a lower price, sent as the discount it stands for — above the cashier's limit asks a supervisor first.
 */
@Component({
  selector: 'mk-till-number-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkNumberInput, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (mode(); as m) {
      <mk-dialog [visible]="true" [header]="'pos.till.number.' + m | t" width="24rem" (closed)="ui.close(m)">
        @if (m !== 'documentDiscount' && line(); as l) {
          <p class="what" dir="auto">{{ ctx.name(l.item) }}</p>
          @if (m === 'price' && l.listPrice !== null) {
            <p class="hint">{{ 'pos.till.number.listPrice' | t }} <bdi dir="ltr">{{ l.listPrice | mkAmount: ctx.currency() }}</bdi></p>
          }
        }
        <mk-number-input
          inputId="till-number"
          [(value)]="value"
          [min]="0"
          [max]="m === 'discount' || m === 'documentDiscount' ? 100 : null"
          [fractionDigits]="digits()"
          [suffix]="m === 'price' ? ctx.currency() : m === 'quantity' ? '' : '%'"
          [ariaLabel]="'pos.till.number.' + m | t"
          showButtons
          (keydown.enter)="apply()"
        />
        @if (m === 'price' && impliedPercent() > 0) {
          <p class="hint">{{ 'pos.till.number.asDiscount' | t: { percent: impliedPercent() } }}</p>
        }
        @if (aboveLimit()) {
          <p class="hint warn">{{ 'pos.till.number.aboveLimit' | t: { limit: ctx.cashier()?.maxDiscountPercent ?? 0 } }}</p>
        }
        <ng-container mkDialogFooter>
          <button mkButton="text" type="button" (click)="ui.close(m)">{{ 'common.cancel' | t }}</button>
          <button mkButton="filled" type="button" [disabled]="!valid()" (click)="apply()">{{ 'pos.till.number.apply' | t }}</button>
        </ng-container>
      </mk-dialog>
    }
  `,
  styles: `
    .what { margin: 0 0 4px; font: var(--mk-title-m); }
    .hint { margin: 8px 0 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .warn { color: var(--mk-tertiary); }
    mk-number-input { font-size: 1.25rem; }
  `,
})
export class TillNumberDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  private readonly cart = inject(TillCart);
  private readonly override = inject(TillOverride);

  protected readonly mode = computed<Mode | null>(() => {
    const d = this.ui.dialog();
    return d && (MODES as readonly string[]).includes(d) ? (d as Mode) : null;
  });
  protected readonly line = this.cart.selectedLine;
  protected readonly value = signal<number | null>(null);
  protected readonly digits = computed(() => {
    switch (this.mode()) {
      case 'quantity':
        return quantityDecimals(this.line()?.item ?? null, this.line()?.line.unitId ?? null);
      case 'price':
        return this.ctx.decimals();
      default:
        return 2;
    }
  });
  protected readonly impliedPercent = computed(() => {
    const list = this.line()?.listPrice;
    const v = this.value();
    return this.mode() === 'price' && list != null && v != null ? impliedDiscountPercent(list, v) : 0;
  });
  /** The manual discount this would make (with the receipt's), as the server checks it. */
  private readonly percent = computed(() => {
    const v = this.value() ?? 0;
    const state = this.cart.state();
    switch (this.mode()) {
      case 'discount':
        return manualPercent(v, state.documentDiscountPercent);
      case 'price':
        return manualPercent(this.impliedPercent(), state.documentDiscountPercent);
      case 'documentDiscount':
        return Math.max(manualPercent(null, v), ...state.lines.map((l) => manualPercent(l.discountPercent, v)));
      default:
        return 0;
    }
  });
  protected readonly aboveLimit = computed(() => discountNeedsOverride(this.ctx.cashier(), this.percent()));
  protected readonly valid = computed(() => {
    const v = this.value();
    if (v == null || v < 0) return false;
    if (this.mode() === 'quantity') return cleanQuantity(v, this.digits()) !== null;
    if (this.mode() !== 'documentDiscount' && !this.line()) return false;
    return this.mode() === 'price' || v <= 100;
  });

  constructor() {
    effect(() => {
      const mode = this.mode();
      untracked(() => {
        const l = this.line();
        switch (mode) {
          case 'quantity':
            this.value.set(l?.line.quantity ?? 1);
            break;
          case 'discount':
            this.value.set(l?.line.discountPercent ?? 0);
            break;
          case 'price':
            this.value.set(l?.unitPrice ?? l?.listPrice ?? null);
            break;
          case 'documentDiscount':
            this.value.set(this.cart.state().documentDiscountPercent ?? 0);
            break;
        }
      });
    });
  }

  protected async apply(): Promise<void> {
    const mode = this.mode();
    const v = this.value();
    if (!mode || v == null || !this.valid()) return;
    const key = this.line()?.line.key;
    if (this.aboveLimit() && !overrideCovers(this.cart.state().override, 'discount', this.percent())) {
      const grant = await this.override.request('discount', this.percent());
      if (!grant) return;
      this.cart.setOverride(grant);
    }
    switch (mode) {
      case 'quantity':
        if (key) this.cart.setQuantity(key, cleanQuantity(v, this.digits()) as number);
        break;
      case 'discount':
        if (key) this.cart.setDiscount(key, v);
        break;
      case 'price':
        if (key) this.cart.setPrice(key, v);
        break;
      case 'documentDiscount':
        this.cart.setDocumentDiscount(v);
        break;
    }
    this.ui.close(mode);
  }
}
