import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { PaymentMethodDto } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { AmountPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton, MkIconButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { MkNumberInput } from '../../../../shared/ui/number-input';
import { TillOverride } from '../override/till-override';
import { buyerIdRequired } from '../sale/e-receipt';
import { resultReason } from '../status/queue-panel';
import { TillCart } from '../state/till-cart';
import { TillCheckout } from '../state/till-checkout';
import { TillContext } from '../state/till-context';
import { TillUi } from '../state/till-ui';
import { dueForMethod, quickCashAmounts, remainingDue, setTender, settleDrafts, type TenderDraft } from './tender';

let draftKey = 0;
const nextKey = () => `t${++draftKey}`;

/**
 * Payment (F9, ADR 0015 §6): split tender over the terminal's methods (cash with quick amounts; a card is recorded with an optional
 * reference, never above what is due), the change, a known customer's balance; the walk-in buyer's national ID from the ETA threshold
 * up; then the receipt is numbered, sealed, saved, queued (sent at once online) and shown. A refusal while the customer waits is shown
 * here to fix and pay again.
 */
@Component({
  selector: 'mk-till-payment-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkIconButton, MkInput, MkNumberInput, Icon, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let cur = ctx.currency();
    <mk-dialog [visible]="ui.dialog() === 'payment'" [header]="'pos.till.pay.title' | t" width="36rem" [dismissable]="!busy()" (closed)="ui.close('payment')">
      <div class="due">
        <span>{{ 'pos.till.pay.due' | t }}</span>
        <bdi dir="ltr" class="amount" data-testid="till-pay-due">{{ due() | mkAmount: cur }}</bdi>
      </div>
      <div class="methods" role="group" [attr.aria-label]="'pos.till.pay.methods' | t">
        @for (m of ctx.methods(); track m.key) {
          <button mkButton="tonal" type="button" (click)="useMethod(m)">
            <mk-icon [name]="m.kind === 'Cash' ? 'banknote' : m.kind === 'Card' ? 'credit-card' : 'wallet'" [size]="18" /><span dir="auto">{{ ctx.name(m) }}</span>
          </button>
        }
      </div>
      <ul class="tenders">
        @for (d of drafts(); track d.key) {
          <li>
            <span class="method" dir="auto">{{ methodName(d.methodKey) }}</span>
            <mk-number-input
              [inputId]="'till-tender-' + d.methodKey"
              [value]="d.amount"
              (valueChange)="setAmount(d.key, $event)"
              [min]="0"
              [fractionDigits]="ctx.decimals()"
              [suffix]="cur"
              [ariaLabel]="methodName(d.methodKey)"
              (keydown.enter)="pay()"
            />
            @if (d.kind !== 'Cash') {
              <input mkInput class="ref" [placeholder]="'pos.till.pay.reference' | t" dir="ltr" maxlength="100" [value]="d.reference ?? ''" (input)="setReference(d.key, $any($event.target).value)" />
            }
            <button mkIconButton type="button" [label]="'pos.till.pay.removeTender' | t" (click)="removeDraft(d.key)"><mk-icon name="times" /></button>
          </li>
        }
      </ul>
      @if (cashMethod()) {
        <div class="quick" role="group" [attr.aria-label]="'pos.till.pay.quick' | t">
          @for (a of quick(); track $index) {
            <button mkButton="outlined" size="sm" type="button" (click)="quickCash(a)"><bdi dir="ltr">{{ a | mkAmount: cur }}</bdi></button>
          }
        </div>
      }
      <dl class="sum">
        <div><dt>{{ 'pos.till.pay.tendered' | t }}</dt><dd><bdi dir="ltr">{{ settled().tendered | mkAmount: cur }}</bdi></dd></div>
        @if (remaining() > 0) {
          <div class="left"><dt>{{ (customer() ? 'pos.till.pay.onAccount' : 'pos.till.pay.remaining') | t }}</dt><dd><bdi dir="ltr">{{ remaining() | mkAmount: cur }}</bdi></dd></div>
        }
        <div class="change"><dt>{{ 'pos.till.pay.change' | t }}</dt><dd data-testid="till-change"><bdi dir="ltr">{{ settled().change | mkAmount: cur }}</bdi></dd></div>
      </dl>
      @if (settled().reason; as reason) {
        <p class="error" role="status">{{ 'pos.till.pay.invalid.' + reason | t }}</p>
      }
      @if (buyerNeeded()) {
        <fieldset class="buyer">
          <legend>{{ 'pos.till.pay.buyer' | t }}</legend>
          <label class="mk-field"><span class="mk-field__label">{{ 'pos.till.pay.buyerName' | t }}</span>
            <input mkInput id="till-buyer-name" dir="auto" maxlength="100" [value]="buyerName()" (input)="buyerName.set($any($event.target).value)" />
          </label>
          <label class="mk-field"><span class="mk-field__label">{{ 'pos.till.pay.buyerId' | t }}</span>
            <input mkInput id="till-buyer-id" dir="ltr" inputmode="numeric" maxlength="14" [value]="buyerId()" (input)="buyerId.set($any($event.target).value)" />
          </label>
        </fieldset>
      }
      @if (cart.overrideNeeded(); as need) {
        <p class="note"><mk-icon name="shield-check" [size]="16" />{{ 'pos.till.pay.needsSupervisor' | t: { percent: need.amount } }}</p>
      } @else if (cart.state().override; as g) {
        <p class="note"><mk-icon name="shield-check" [size]="16" />{{ (g.verified ? 'pos.till.pay.approvedBy' : 'pos.till.pay.approvedOffline') | t: { name: g.supervisorName } }}</p>
      }
      @if (refusal()) {
        <div class="refused" role="alert">
          <strong>{{ 'pos.till.pay.refused' | t }}</strong>
          <span>{{ refusal() }}</span>
        </div>
      }
      @if (!ctx.online()) {
        <p class="note"><mk-icon name="wifi-off" [size]="16" />{{ 'pos.till.pay.offline' | t }}</p>
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('payment')">{{ 'common.cancel' | t }}</button>
        <button mkButton="filled" type="button" class="pay" data-testid="till-pay-confirm" [loading]="busy()" [disabled]="!canPay()" (click)="pay()">
          <mk-icon name="check" [size]="18" />{{ 'pos.till.pay.confirm' | t }}
        </button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .due { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 12px 16px; border-radius: 12px; background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .due .amount { font: var(--mk-display-s); font-variant-numeric: tabular-nums; }
    .methods, .quick { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 12px; }
    .methods button { min-block-size: 48px; }
    .tenders { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .tenders li { display: grid; grid-template-columns: 6rem 1fr auto; gap: 8px; align-items: center; }
    .tenders li:has(.ref) { grid-template-columns: 6rem 1fr 1fr auto; }
    .method { font: var(--mk-title-s); }
    .sum { margin: 12px 0 0; display: grid; gap: 4px; }
    .sum > div { display: flex; justify-content: space-between; }
    dd { margin: 0; font-variant-numeric: tabular-nums; }
    .change { font: var(--mk-headline-s); }
    .left dd { color: var(--mk-tertiary); }
    .error { color: var(--mk-error); margin: 8px 0 0; }
    .note { display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); margin: 8px 0 0; font: var(--mk-body-m); }
    .buyer { border: 1px solid var(--mk-outline-variant); border-radius: 12px; margin: 12px 0 0; padding: 8px 12px; display: grid; gap: 8px; }
    legend { font: var(--mk-label-l); padding-inline: 4px; }
    .refused { margin-block-start: 12px; display: grid; gap: 2px; padding: 10px 12px; border-radius: 12px; background: var(--mk-danger); color: var(--mk-on-danger); }
    .pay { min-inline-size: 10rem; }
    @media (max-width: 599px) { .tenders li, .tenders li:has(.ref) { grid-template-columns: 1fr auto; } .method { grid-column: 1 / -1; } }
  `,
})
export class TillPaymentDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  protected readonly cart = inject(TillCart);
  private readonly checkout = inject(TillCheckout);
  private readonly override = inject(TillOverride);
  private readonly errors = inject(ErrorMessages);

  protected readonly drafts = signal<TenderDraft[]>([]);
  protected readonly busy = signal(false);
  protected readonly refusal = signal<string | null>(null);
  protected readonly buyerName = signal('');
  protected readonly buyerId = signal('');

  protected readonly due = this.cart.total;
  protected readonly customer = computed(() => this.cart.state().customer);
  protected readonly cashMethod = this.ctx.cashMethod;
  protected readonly settled = computed(() => settleDrafts(this.due(), this.drafts(), !this.customer()));
  /** What the tenders leave: a walk-in must cover it, a known customer leaves it on account. */
  protected readonly remaining = computed(() => remainingDue(this.due(), this.drafts()));
  protected readonly quick = computed(() => quickCashAmounts(this.due(), 4, this.ctx.decimals()));
  protected readonly buyerNeeded = computed(() => !this.customer() && buyerIdRequired(this.ctx.eReceipt(), this.due()));
  protected readonly buyerValid = computed(() => !this.buyerNeeded() || (!!this.buyerName().trim() && /^\d{14}$/.test(this.buyerId().trim())));
  protected readonly canPay = computed(() => this.settled().isValid && this.buyerValid() && !this.busy() && this.due() >= 0);

  constructor() {
    effect(() => {
      if (this.ui.dialog() !== 'payment') return;
      untracked(() => {
        const cash = this.cashMethod();
        this.drafts.set(cash ? [{ key: nextKey(), methodKey: cash.key, kind: cash.kind, amount: this.due(), reference: null }] : []);
        this.refusal.set(null);
        const buyer = this.cart.state().buyer;
        this.buyerName.set(buyer?.name ?? '');
        this.buyerId.set(buyer?.nationalId ?? '');
      });
    });
  }

  protected methodName(key: string): string {
    return this.ctx.name(this.ctx.methods().find((m) => m.key === key)) || key;
  }

  protected useMethod(m: PaymentMethodDto): void {
    const amount = m.kind === 'Cash' ? remainingDue(this.due(), this.drafts().filter((d) => d.methodKey !== m.key)) : dueForMethod(this.due(), this.drafts(), m.key);
    let drafts = setTender(this.drafts(), m, amount, nextKey());
    // A card taking the whole due leaves nothing to the cash.
    if (m.kind !== 'Cash' && remainingDue(this.due(), drafts.filter((d) => d.kind !== 'Cash')) === 0) drafts = drafts.filter((d) => d.kind !== 'Cash');
    this.drafts.set(drafts);
  }

  protected quickCash(amount: number): void {
    const cash = this.cashMethod();
    if (cash) this.drafts.set(setTender(this.drafts(), cash, amount, nextKey()));
  }

  protected setAmount(key: string, amount: number | null): void {
    this.drafts.update((list) => list.map((d) => (d.key === key ? { ...d, amount: amount ?? 0 } : d)));
  }

  protected setReference(key: string, reference: string): void {
    this.drafts.update((list) => list.map((d) => (d.key === key ? { ...d, reference } : d)));
  }

  protected removeDraft(key: string): void {
    this.drafts.update((list) => list.filter((d) => d.key !== key));
  }

  async pay(): Promise<void> {
    if (!this.canPay()) return;
    const need = this.cart.overrideNeeded();
    if (need) {
      const grant = await this.override.request(need.action, need.amount);
      if (!grant) return;
      this.cart.setOverride(grant);
    }
    if (this.buyerNeeded()) this.cart.setBuyer({ name: this.buyerName().trim(), nationalId: this.buyerId().trim() });
    this.busy.set(true);
    this.refusal.set(null);
    try {
      const outcome = await this.checkout.paySale(this.drafts());
      if (outcome.kind === 'done') {
        this.ui.showReceipt(outcome.record);
      } else if (outcome.kind === 'refused') {
        this.refusal.set(resultReason(this.errors, outcome.result));
      }
    } catch (error) {
      this.refusal.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
