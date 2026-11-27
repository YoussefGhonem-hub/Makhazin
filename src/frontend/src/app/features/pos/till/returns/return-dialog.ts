import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { isApiError } from '../../../../core/api/api-error';
import { PosApi } from '../../../../core/api/api-pos';
import type { TenderItem } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { I18n } from '../../../../core/i18n/i18n.service';
import { AmountPipe, QuantityPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { MkNumberInput } from '../../../../shared/ui/number-input';
import { Pressable } from '../../../../shared/ui/pressable';
import { TillData } from '../data/till-data';
import { TillDevice } from '../data/till-device';
import { TillSession } from '../data/till-session';
import { round, sum } from '../engine/decimal';
import { TillOverride } from '../override/till-override';
import { returnNeedsOverride } from '../sale/cart';
import { resultReason } from '../status/queue-panel';
import { TillCheckout } from '../state/till-checkout';
import { TillContext } from '../state/till-context';
import { TillReceipts } from '../state/till-receipts';
import { TillUi } from '../state/till-ui';
import { defaultRefunds, itemTaxRates, localSource, pickedLines, returnCalculation, serverSource, type ReturnSource } from './return-rules';

const REASONS = ['defective', 'changedMind', 'wrongItem'] as const;

/**
 * A return linked to its receipt (F8, ADR 0015 §6): the receipt found by number (the server's, with what is left per line, online; this
 * till's own offline), the lines and quantities within what is left, the refund per tender (the sale's own tenders by default), a reason;
 * without `pos.returns.create` a supervisor approves. In Egypt it issues a return e-receipt naming the sale's UUID.
 */
@Component({
  selector: 'mk-till-return-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkInput, MkNumberInput, Pressable, Icon, TranslatePipe, AmountPipe, QuantityPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let cur = ctx.currency();
    <mk-dialog [visible]="ui.dialog() === 'return'" [header]="'pos.till.return.title' | t" width="38rem" [dismissable]="!busy()" (closed)="ui.close('return')">
      <form class="find" (submit)="$event.preventDefault(); find()">
        <label class="mk-field grow">
          <span class="mk-field__label">{{ 'pos.till.return.number' | t }}</span>
          <input mkInput id="till-return-number" dir="ltr" autocomplete="off" [value]="number()" (input)="number.set($any($event.target).value)" />
        </label>
        <button mkButton="tonal" type="submit" [loading]="finding()" [disabled]="!number().trim()"><mk-icon name="search" [size]="18" />{{ 'pos.till.return.find' | t }}</button>
      </form>
      @if (notFound()) {
        <p class="error" role="alert">{{ notFound()! | t }}</p>
      }
      @if (source(); as s) {
        <p class="meta">
          <bdi dir="ltr">{{ s.number }}</bdi> · {{ (s.online ? 'pos.till.return.fromServer' : 'pos.till.return.fromDevice') | t }}
        </p>
        <ul class="lines">
          @for (l of s.lines; track l.lineNo) {
            <li [class.is-done]="l.remaining <= 0">
              <div class="what">
                <span class="name" dir="auto">{{ ctx.name(l) }}</span>
                <span class="small">{{ 'pos.till.return.left' | t }} <bdi dir="ltr">{{ l.remaining | mkQty }}</bdi> / <bdi dir="ltr">{{ l.sold | mkQty }}</bdi> · <bdi dir="ltr">{{ l.unitTotal | mkAmount: cur }}</bdi></span>
              </div>
              <mk-number-input
                [inputId]="'till-return-line-' + l.lineNo"
                [value]="picks()[l.lineNo] ?? null"
                (valueChange)="setPick(l.lineNo, $event)"
                [min]="0"
                [max]="l.remaining"
                [fractionDigits]="3"
                [readonly]="l.remaining <= 0"
                showButtons
                [ariaLabel]="ctx.name(l)"
              />
              <button mkButton="text" size="sm" type="button" [disabled]="l.remaining <= 0" (click)="setPick(l.lineNo, l.remaining)">{{ 'pos.till.return.all' | t }}</button>
            </li>
          }
        </ul>
        @if (calc(); as c) {
          <div class="total"><span>{{ 'pos.till.return.refund' | t }}</span><bdi dir="ltr">{{ c.payable | mkAmount: cur }}</bdi></div>
          <ul class="refunds">
            @for (r of refunds(); track $index) {
              <li>
                <span dir="auto">{{ methodName(r.methodKey) }}</span>
                <mk-number-input [inputId]="'till-refund-' + $index" [value]="r.amount" (valueChange)="setRefund($index, $event)" [min]="0" [fractionDigits]="ctx.decimals()" [suffix]="cur" />
              </li>
            }
          </ul>
          @if (!refundsMatch()) {
            <p class="error">{{ 'pos.till.return.refundMismatch' | t }}</p>
          }
        } @else if (pickError() === 'exceeds') {
          <p class="error">{{ 'pos.till.return.exceeds' | t }}</p>
        }
        <p class="label">{{ 'pos.till.return.reason' | t }}</p>
        <div class="reasons">
          @for (r of reasons; track r) {
            <span class="chip" mkPressable [class.is-on]="reason() === ('pos.till.return.reasons.' + r | t)" (pressed)="pickReason(r)">
              {{ 'pos.till.return.reasons.' + r | t }}
            </span>
          }
        </div>
        <input mkInput id="till-return-reason" dir="auto" maxlength="200" [value]="reason()" (input)="reason.set($any($event.target).value)" />
        @if (needsSupervisor()) {
          <p class="note"><mk-icon name="shield-check" [size]="16" />{{ 'pos.till.return.needsSupervisor' | t }}</p>
        }
      }
      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('return')">{{ 'common.cancel' | t }}</button>
        <button mkButton="filled" type="button" [loading]="busy()" [disabled]="!canReturn()" (click)="confirm()"><mk-icon name="undo" [size]="18" />{{ 'pos.till.return.confirm' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .find { display: flex; gap: 8px; align-items: flex-end; }
    .grow { flex: 1; }
    .meta { margin: 8px 0; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .lines, .refunds { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .lines li { display: grid; grid-template-columns: 1fr 9rem auto; gap: 8px; align-items: center; }
    .lines li.is-done { opacity: 0.6; }
    .what { display: grid; }
    .name { font: var(--mk-title-s); }
    .small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .total { display: flex; justify-content: space-between; margin: 12px 0 8px; font: var(--mk-title-l); }
    .refunds li { display: grid; grid-template-columns: 1fr 10rem; gap: 8px; align-items: center; }
    .label { margin: 12px 0 6px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .reasons { display: flex; flex-wrap: wrap; gap: 6px; margin-block-end: 8px; }
    .chip { padding: 8px 12px; min-block-size: 40px; display: inline-flex; align-items: center; border-radius: 999px; border: 1px solid var(--mk-outline-variant); cursor: pointer; font: var(--mk-label-l); }
    .chip.is-on { border-color: var(--mk-primary); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .note { display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); }
    .error { color: var(--mk-error); margin: 8px 0 0; }
    @media (max-width: 599px) { .lines li { grid-template-columns: 1fr auto; } .what { grid-column: 1 / -1; } }
  `,
})
export class TillReturnDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly session = inject(TillSession);
  private readonly data = inject(TillData);
  private readonly receipts = inject(TillReceipts);
  private readonly checkout = inject(TillCheckout);
  private readonly override = inject(TillOverride);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  protected readonly reasons = REASONS;
  protected readonly number = signal('');
  protected readonly source = signal<ReturnSource | null>(null);
  protected readonly picks = signal<Record<number, number | null>>({});
  protected readonly refunds = signal<TenderItem[]>([]);
  protected readonly reason = signal('');
  protected readonly finding = signal(false);
  protected readonly busy = signal(false);
  protected readonly notFound = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  private readonly picked = computed(() => {
    const s = this.source();
    return s ? pickedLines(s, this.picks()) : null;
  });
  protected readonly pickError = computed(() => this.picked()?.error ?? null);
  protected readonly calc = computed(() => {
    const s = this.source();
    const p = this.picked();
    const taxes = this.ctx.config()?.taxes;
    return s && p && !p.error && taxes ? returnCalculation(taxes.rules, s, p.lines) : null;
  });
  protected readonly refundsMatch = computed(() => {
    const c = this.calc();
    return !!c && round(sum(this.refunds().map((r) => r.amount)), 2) === round(c.payable, 2) && this.refunds().every((r) => r.amount >= 0);
  });
  protected readonly needsSupervisor = computed(() => returnNeedsOverride(this.ctx.cashier()));
  protected readonly canReturn = computed(() => !!this.calc() && this.refundsMatch() && !!this.reason().trim() && !this.busy());

  constructor() {
    effect(() => {
      if (this.ui.dialog() !== 'return') return;
      untracked(() => {
        this.number.set('');
        this.source.set(null);
        this.picks.set({});
        this.refunds.set([]);
        this.reason.set('');
        this.notFound.set(null);
        this.error.set(null);
      });
    });
    // The refund follows the lines picked (the sale's own tenders).
    effect(() => {
      const c = this.calc();
      const s = this.source();
      untracked(() => this.refunds.set(c && s ? defaultRefunds(s, c.payable, this.ctx.methods()) : []));
    });
  }

  protected pickReason(r: (typeof REASONS)[number]): void {
    this.reason.set(this.i18n.t('pos.till.return.reasons.' + r));
  }

  protected methodName(key: string): string {
    return this.ctx.name(this.ctx.methods().find((m) => m.key === key)) || key;
  }

  protected setPick(lineNo: number, quantity: number | null): void {
    this.picks.update((p) => ({ ...p, [lineNo]: quantity }));
  }

  protected setRefund(index: number, amount: number | null): void {
    this.refunds.update((list) => list.map((r, i) => (i === index ? { ...r, amount: amount ?? 0 } : r)));
  }

  protected async find(): Promise<void> {
    const number = this.number().trim();
    if (!number || this.finding()) return;
    this.finding.set(true);
    this.notFound.set(null);
    this.error.set(null);
    this.source.set(null);
    this.picks.set({});
    const local = this.receipts.byNumber(number);
    const own = local?.kind === 'Sale' ? local : null;
    try {
      if (this.ctx.online() && (await this.session.ensureOnline())) {
        try {
          const answer = await this.api.lookupReceipt(this.device.credentials(), number);
          const rates = (itemId: string) => itemTaxRates(this.ctx.config()?.taxes, this.data.item(itemId));
          const mine = own ?? (answer.receipt.id ? this.receipts.get(answer.receipt.id) : null);
          this.source.set(serverSource(answer, rates, mine?.kind === 'Sale' ? mine : null));
          return;
        } catch (error) {
          // Not on the server yet: this till's own copy (a sale made offline and still queued).
          if (!(isApiError(error, 'POS_RECEIPT_NOT_FOUND') || isApiError(error) && error.status === 0)) throw error;
        }
      }
      if (own) this.source.set(localSource(own));
      else this.notFound.set(this.ctx.online() ? 'pos.till.return.notFound' : 'pos.till.return.notFoundOffline');
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.finding.set(false);
    }
  }

  protected async confirm(): Promise<void> {
    const source = this.source();
    const picked = this.picked();
    if (!source || !picked || picked.error || !this.canReturn()) return;
    let grant = null;
    if (this.needsSupervisor()) {
      grant = await this.override.request('return');
      if (!grant) return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const outcome = await this.checkout.payReturn({
        source,
        lines: picked.lines,
        refunds: this.refunds().filter((r) => r.amount > 0),
        reason: this.reason().trim(),
        override: grant,
      });
      if (outcome.kind === 'done') this.ui.showReceipt(outcome.record);
      else if (outcome.kind === 'refused') this.error.set(resultReason(this.errors, outcome.result));
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
