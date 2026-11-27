import { ChangeDetectionStrategy, Component, computed, inject, viewChild } from '@angular/core';
import { TranslatePipe } from '../../../../core/i18n/pipes';
import { I18n } from '../../../../core/i18n/i18n.service';
import { Scanner } from '../../../../shared/pickers/scanner';
import { MkButton } from '../../../../shared/ui/button';
import { ConfirmService } from '../../../../shared/ui/confirm';
import { Icon } from '../../../../shared/ui/icon/icon';
import type { IconName } from '../../../../shared/ui/icon/icons.generated';
import { MkTooltip } from '../../../../shared/ui/tooltip';
import { TillCustomerDialog } from '../customer/customer-dialog';
import { shortcutFor, withKeys, type TillAction } from '../help/shortcuts';
import { TillPaymentDialog } from '../payment/payment-dialog';
import { TillReceiptDialog, TillReceiptsDialog } from '../receipt/receipt-dialogs';
import { TillReturnDialog } from '../returns/return-dialog';
import { TillOpenShift, TillReportDialog } from '../shift/open-shift';
import { TillCashDialog, TillCloseDialog } from '../shift/shift-dialogs';
import { TillBanners } from '../status/till-banners';
import { TillCart } from '../state/till-cart';
import { TillContext } from '../state/till-context';
import { TillSelling } from '../state/till-selling';
import { TillShift } from '../state/till-shift';
import { TillUi } from '../state/till-ui';
import { TillCartTicket } from './cart-ticket';
import { TillCatalog } from './catalog-panel';
import { TillNumberDialog } from './number-dialog';

interface ActionButton {
  action: TillAction | 'receipts' | 'report' | 'close';
  icon: IconName;
  label: string;
}

/**
 * The counter (ready, with an open shift): the barcode box and the item grid, the cart ticket with Pay, the actions (customer, return,
 * cash in/out, receipts, X report, close the shift), the keyboard (help/shortcuts.ts) and a hardware scanner anywhere on the page.
 * Without an open shift it opens one.
 */
@Component({
  selector: 'mk-till-workspace',
  imports: [
    Scanner,
    MkButton,
    Icon,
    MkTooltip,
    TranslatePipe,
    TillBanners,
    TillCatalog,
    TillCartTicket,
    TillOpenShift,
    TillNumberDialog,
    TillCustomerDialog,
    TillPaymentDialog,
    TillReceiptDialog,
    TillReceiptsDialog,
    TillCashDialog,
    TillCloseDialog,
    TillReportDialog,
    TillReturnDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="frame" [scanEverywhere]="true" (mkScanner)="onScan($event)">
      <mk-till-banners />
      @if (shift.isOpen()) {
        <div class="counter mk-enter">
          <mk-till-catalog class="catalog" />
          <mk-till-cart class="cart" (pay)="run('pay')" />
        </div>
        <nav class="actions" [attr.aria-label]="'pos.till.actions.title' | t">
          @for (b of buttons(); track b.action) {
            <button mkButton="tonal" type="button" [attr.data-action]="b.action" [mkTooltip]="b.label" (click)="run(b.action)">
              <mk-icon [name]="b.icon" [size]="20" /><span class="label">{{ 'pos.till.actions.' + b.action | t }}</span>
            </button>
          }
        </nav>
      } @else {
        <mk-till-open-shift />
      }
    </div>
    <mk-till-number-dialog />
    <mk-till-customer-dialog />
    <mk-till-payment-dialog />
    <mk-till-receipt-dialog />
    <mk-till-receipts-dialog />
    <mk-till-cash-dialog />
    <mk-till-close-dialog />
    <mk-till-report-dialog />
    <mk-till-return-dialog />
  `,
  styles: `
    :host { display: block; min-block-size: 0; }
    .frame { display: flex; flex-direction: column; gap: 12px; block-size: 100%; padding: 12px 16px 16px; box-sizing: border-box; }
    .counter { flex: 1; min-block-size: 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(20rem, 26rem); gap: 16px; }
    .catalog { min-block-size: 0; }
    .cart { min-block-size: 0; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .actions button { min-block-size: 48px; }
    @media (max-width: 899px) {
      .frame { block-size: auto; }
      .counter { grid-template-columns: 1fr; }
      .catalog { max-block-size: 60dvh; }
      .actions .label { display: none; }
      .actions button { flex: 1 0 auto; justify-content: center; }
    }
  `,
})
export class TillWorkspace {
  protected readonly shift = inject(TillShift);
  private readonly ctx = inject(TillContext);
  private readonly cart = inject(TillCart);
  private readonly ui = inject(TillUi);
  private readonly selling = inject(TillSelling);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly catalog = viewChild(TillCatalog);

  protected readonly buttons = computed<ActionButton[]>(() => {
    this.i18n.locale();
    const tip = (key: string, action: TillAction | null) => (action ? withKeys(this.i18n.t(key), action) : this.i18n.t(key));
    const list: ActionButton[] = [
      { action: 'customer', icon: 'user-search', label: tip('pos.till.actions.customer', 'customer') },
      { action: 'documentDiscount', icon: 'badge-percent', label: tip('pos.till.actions.documentDiscount', 'documentDiscount') },
      { action: 'return', icon: 'undo', label: tip('pos.till.actions.return', 'return') },
      { action: 'cash', icon: 'hand-coins', label: tip('pos.till.actions.cash', 'cash') },
      { action: 'receipts', icon: 'receipt', label: tip('pos.till.actions.receipts', null) },
      { action: 'report', icon: 'receipt-text', label: tip('pos.till.actions.report', null) },
      { action: 'close', icon: 'door-closed', label: tip('pos.till.actions.close', null) },
      { action: 'cancel', icon: 'times-circle', label: tip('pos.till.actions.cancel', 'cancel') },
    ];
    return list.filter((b) => this.allowed(b.action));
  });

  private allowed(action: ActionButton['action']): boolean {
    switch (action) {
      case 'cash':
        return this.ctx.can('pos.cashMovements.create');
      case 'close':
        return this.ctx.can('pos.shifts.create');
      default:
        return true;
    }
  }

  protected onScan(code: string): void {
    if (!this.shift.isOpen() || this.ui.dialog()) return;
    this.selling.enter(code);
    this.catalog()?.clear();
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.ui.dialog() || !this.shift.isOpen()) {
      if (event.key === 'F1' && !this.ui.dialog()) {
        event.preventDefault();
        this.ui.open('help');
      }
      return;
    }
    const catalog = this.catalog();
    const action = shortcutFor(event, !catalog?.text());
    if (!action) return;
    if (action === 'cancel' && catalog?.text()) {
      event.preventDefault();
      catalog.clear();
      return;
    }
    event.preventDefault();
    void this.run(action);
  }

  async run(action: ActionButton['action']): Promise<void> {
    const line = this.cart.selectedLine();
    switch (action) {
      case 'help':
        this.ui.open('help');
        break;
      case 'search':
        this.catalog()?.focus(true);
        break;
      case 'customer':
      case 'return':
      case 'receipts':
      case 'report':
        this.ui.open(action);
        break;
      case 'cash':
        if (this.allowed('cash')) this.ui.open('cash');
        break;
      case 'quantity':
      case 'discount':
      case 'price':
        if (line) this.ui.open(action);
        break;
      case 'documentDiscount':
        if (!this.cart.isEmpty()) this.ui.open('documentDiscount');
        break;
      case 'pay':
        if (this.cart.priced()) this.ui.open('payment');
        break;
      case 'remove':
        if (line) this.cart.remove(line.line.key);
        break;
      case 'up':
        this.cart.move(-1);
        break;
      case 'down':
        this.cart.move(1);
        break;
      case 'cancel':
        await this.cancelSale();
        break;
      case 'close':
        if (!this.cart.isEmpty()) {
          this.selling.message.set({ key: 'pos.till.sell.finishFirst', tone: 'error' });
          break;
        }
        this.ui.open('close');
        break;
    }
  }

  /** Gives up the sale on the counter (confirmed): declared as a voided receipt at the close. */
  private async cancelSale(): Promise<void> {
    if (this.cart.isEmpty()) {
      this.cart.clear();
      return;
    }
    if (!(await this.confirm.ask({ titleKey: 'pos.till.cart.cancelTitle', messageKey: 'pos.till.cart.cancelMessage', acceptKey: 'pos.till.cart.cancelAccept', danger: true }))) {
      this.ui.refocus();
      return;
    }
    await this.shift.voidReceipt(this.cart.total());
    this.cart.clear();
    this.ui.refocus();
  }
}
