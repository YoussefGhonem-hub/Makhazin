import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { AmountPipe, QuantityPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { I18n } from '../../../../core/i18n/i18n.service';
import { MkButton, MkIconButton } from '../../../../shared/ui/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Pressable } from '../../../../shared/ui/pressable';
import { TicketPerforation } from '../../../../shared/ui/ticket-card';
import { MkTooltip } from '../../../../shared/ui/tooltip';
import { add } from '../engine/decimal';
import { withKeys, type TillAction } from '../help/shortcuts';
import { TillCart } from '../state/till-cart';
import { TillContext } from '../state/till-context';
import { TillUi } from '../state/till-ui';
import { cleanQuantity, quantityDecimals } from './cart';

/**
 * The cart as the receipt ticket (DESIGN §10.3): the customer, the lines above the perforation (each scanned line slides in; the
 * selected one has its quantity, discount, price and remove), and on the pine stub the subtotal, discount, tax and the total, with Pay as
 * the large filled button.
 */
@Component({
  selector: 'mk-till-cart',
  imports: [MkButton, MkIconButton, Icon, Pressable, TicketPerforation, MkTooltip, TranslatePipe, AmountPipe, QuantityPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let cur = ctx.currency();
    <div class="ticket">
      <div class="body">
        <button type="button" class="customer" [mkTooltip]="tip('pos.till.actions.customer', 'customer')" (click)="ui.open('customer')">
          <mk-icon [name]="customer() ? 'user-check' : 'user'" [size]="18" />
          @if (customer(); as c) {
            <span dir="auto">{{ ctx.name(c) }}</span>
            @if (c.pending) {
              <span class="pending">{{ 'pos.till.cart.newCustomer' | t }}</span>
            }
          } @else {
            <span>{{ 'pos.till.cart.walkIn' | t }}</span>
          }
        </button>
        @if (cart.lines().length === 0) {
          <div class="empty">
            <mk-icon name="scan-barcode" [size]="40" />
            <p>{{ 'pos.till.cart.empty' | t }}</p>
          </div>
        } @else {
          <ol class="lines" data-testid="till-cart-lines" [attr.aria-label]="'pos.till.cart.lines' | t">
            @for (v of cart.lines(); track v.line.key) {
              <li
                class="line mk-enter-item"
                mkPressable
                [pressedScale]="0.99"
                [class.is-selected]="selectedKey() === v.line.key"
                [attr.aria-current]="selectedKey() === v.line.key || null"
                (pressed)="selectLine($event, v.line.key)"
              >
                <div class="row1">
                  <span class="name" dir="auto">{{ ctx.name(v.item) }}</span>
                  <bdi dir="ltr" class="total">{{ v.calc?.payable ?? 0 | mkAmount: cur }}</bdi>
                </div>
                <div class="row2">
                  <bdi dir="ltr">{{ v.line.quantity | mkQty }} × {{ v.unitPrice ?? v.listPrice ?? 0 | mkAmount: cur }}</bdi>
                  @if (v.line.discountPercent) {
                    <span class="tag">−<bdi dir="ltr">{{ v.line.discountPercent }}%</bdi></span>
                  }
                  @if (v.line.priceOverride !== null) {
                    <span class="tag">{{ 'pos.till.cart.priceChanged' | t }}</span>
                  }
                  @if (v.line.scaleWeight !== null) {
                    <span class="tag"><mk-icon name="scale" [size]="12" /><bdi dir="ltr">{{ v.line.scaleWeight | mkQty: 3 }}</bdi></span>
                  }
                </div>
                @if (v.free; as f) {
                  <div class="row2 free">+ <bdi dir="ltr">{{ f.quantity | mkQty }}</bdi> {{ ctx.name(f.item) }} · {{ 'pos.till.cart.free' | t }}</div>
                }
                @if (selectedKey() === v.line.key) {
                  <div class="tools">
                    <button mkIconButton type="button" [label]="'pos.till.cart.less' | t" [disabled]="v.line.fromLabel" (click)="step(v.line.key, -1)"><mk-icon name="minus" /></button>
                    <button mkButton="text" size="sm" type="button" [mkTooltip]="tip('pos.till.actions.quantity', 'quantity')" (click)="ui.open('quantity')"><bdi dir="ltr">{{ v.line.quantity | mkQty }}</bdi></button>
                    <button mkIconButton type="button" [label]="'pos.till.cart.more' | t" [disabled]="v.line.fromLabel" (click)="step(v.line.key, 1)"><mk-icon name="plus" /></button>
                    <span class="spacer"></span>
                    <button mkIconButton type="button" [label]="tip('pos.till.actions.discount', 'discount')" (click)="ui.open('discount')"><mk-icon name="percent" /></button>
                    <button mkIconButton type="button" [label]="tip('pos.till.actions.price', 'price')" (click)="ui.open('price')"><mk-icon name="tag" /></button>
                    <button mkIconButton type="button" [label]="tip('pos.till.actions.remove', 'remove')" (click)="cart.remove(v.line.key)"><mk-icon name="trash" /></button>
                  </div>
                }
              </li>
            }
          </ol>
        }
        @if (cart.error(); as e) {
          <p class="error" role="alert">{{ 'pos.till.cart.pricing.' + e.code | t }}</p>
        }
      </div>
      <mk-ticket-perforation />
      <div class="stub mk-on-pine">
        <dl>
          <div><dt>{{ 'pos.till.cart.subtotal' | t }}</dt><dd><bdi dir="ltr">{{ totals().subtotal | mkAmount: cur }}</bdi></dd></div>
          @if (totals().discount > 0) {
            <div><dt>{{ 'pos.till.cart.discount' | t }}</dt><dd><bdi dir="ltr">−{{ totals().discount | mkAmount: cur }}</bdi></dd></div>
          }
          <div><dt>{{ 'pos.till.cart.tax' | t }}</dt><dd><bdi dir="ltr">{{ totals().tax | mkAmount: cur }}</bdi></dd></div>
          <div class="grand"><dt>{{ 'pos.till.cart.total' | t }}</dt><dd data-testid="till-total"><bdi dir="ltr">{{ cart.total() | mkAmount: cur }}</bdi></dd></div>
        </dl>
        <button
          mkButton="filled"
          type="button"
          class="pay"
          data-testid="till-pay"
          [disabled]="!cart.priced()"
          [mkTooltip]="tip('pos.till.actions.pay', 'pay')"
          (click)="pay.emit()"
        >
          <mk-icon name="banknote" [size]="22" />{{ 'pos.till.cart.pay' | t }}
        </button>
      </div>
    </div>
  `,
  styles: `
    :host { display: block; min-block-size: 0; --mk-notch: var(--mk-surface); }
    .ticket { display: flex; flex-direction: column; block-size: 100%; border-radius: var(--mk-ticket-radius); overflow: hidden; }
    .body { flex: 1; min-block-size: 0; display: flex; flex-direction: column; gap: 8px; padding: 16px; background: var(--mk-card); overflow-y: auto; }
    :host-context([data-density='desktop']) .body { background: var(--mk-desktop-card); }
    .customer {
      display: inline-flex; align-items: center; gap: 8px; align-self: flex-start; min-block-size: 44px; padding: 0 14px; border-radius: 999px; cursor: pointer;
      border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low); color: var(--mk-on-surface); font: var(--mk-label-l);
    }
    .customer:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .pending { font: var(--mk-label-s); color: var(--mk-tertiary); }
    .empty { flex: 1; display: grid; place-items: center; align-content: center; gap: 8px; color: var(--mk-on-surface-variant); text-align: center; padding-block: 24px; }
    .empty p { margin: 0; font: var(--mk-body-l); }
    .lines { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
    .line { display: grid; gap: 2px; padding: 8px 10px; border-radius: 12px; cursor: pointer; border: 1px solid transparent; }
    .line:hover { background: var(--mk-surface-container-low); }
    .line.is-selected { background: var(--mk-primary-container); color: var(--mk-on-primary-container); border-color: var(--mk-primary); }
    .row1 { display: flex; justify-content: space-between; gap: 8px; }
    .name { font: var(--mk-title-s); }
    .total { font: var(--mk-title-s); font-variant-numeric: tabular-nums; }
    .row2 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .is-selected .row2 { color: inherit; }
    .free { color: var(--mk-success); }
    .tag { display: inline-flex; align-items: center; gap: 2px; padding: 0 6px; border-radius: 999px; background: var(--mk-surface-container-high); color: var(--mk-on-surface); }
    .tools { display: flex; align-items: center; gap: 4px; margin-block-start: 4px; flex-wrap: wrap; }
    .spacer { flex: 1; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    .stub { padding: 12px 16px 16px; background: var(--mk-primary); color: var(--mk-on-primary); display: grid; gap: 12px; }
    dl { margin: 0; display: grid; gap: 4px; }
    dl > div { display: flex; justify-content: space-between; gap: 8px; font: var(--mk-body-m); }
    dd { margin: 0; font-variant-numeric: tabular-nums; }
    dl > div.grand { font: var(--mk-headline-m); align-items: baseline; }
    mk-ticket-perforation { background: var(--mk-primary); --mk-perforation: color-mix(in srgb, var(--mk-on-primary) 45%, transparent); }
    .pay {
      --mk-btn-bg: var(--mk-on-primary); --mk-btn-fg: var(--mk-primary);
      min-block-size: 56px; font: var(--mk-title-l); justify-content: center;
    }
  `,
})
export class TillCartTicket {
  protected readonly ctx = inject(TillContext);
  protected readonly cart = inject(TillCart);
  protected readonly ui = inject(TillUi);
  private readonly i18n = inject(I18n);

  readonly pay = output<void>();

  protected readonly customer = computed(() => this.cart.state().customer);
  protected readonly selectedKey = computed(() => this.cart.selectedLine()?.line.key ?? null);
  protected readonly totals = computed(() => {
    const result = this.cart.priced()?.result;
    if (!result) return { subtotal: 0, discount: 0, tax: 0 };
    const discount = add(add(result.discountTotal, result.itemsDiscountTotal), result.extraDiscount);
    return { subtotal: result.salesTotal, discount, tax: result.taxTotal };
  });

  protected tip(key: string, action: TillAction): string {
    return withKeys(this.i18n.t(key), action);
  }

  /** A press on the line selects it (its own tools act on their own). */
  protected selectLine(event: Event, key: string): void {
    if ((event.target as HTMLElement | null)?.closest?.('.tools')) return;
    this.cart.select(key);
  }

  protected step(key: string, by: number): void {
    const view = this.cart.lines().find((l) => l.line.key === key);
    if (!view) return;
    const next = cleanQuantity(add(view.line.quantity, by), quantityDecimals(view.item, view.line.unitId));
    if (next === null) this.cart.remove(key);
    else this.cart.setQuantity(key, next);
  }
}
