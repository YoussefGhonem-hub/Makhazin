import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import type { PaymentMethod, SalesPaymentDto } from '../../../core/api/api-sales.types';
import { roundTo, currencyDecimals } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { TreasuryAccountPicker } from '../../../shared/pickers/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';

export type PaymentForm = FormGroup<{
  treasuryAccountId: FormControl<string | null>;
  method: FormControl<PaymentMethod>;
  amount: FormControl<number | null>;
  reference: FormControl<string>;
}>;

export function paymentForm(p: Partial<SalesPaymentDto> = {}): PaymentForm {
  return new FormGroup({
    treasuryAccountId: new FormControl<string | null>(p.treasuryAccountId ?? null, Validators.required),
    method: new FormControl<PaymentMethod>(p.method ?? 'Cash', { nonNullable: true }),
    amount: new FormControl<number | null>(p.amount ?? null, [Validators.required, Validators.min(0.0001)]),
    reference: new FormControl(p.reference ?? '', { nonNullable: true, validators: [Validators.maxLength(100)] }),
  });
}

const METHODS: PaymentMethod[] = ['Cash', 'Card', 'BankTransfer', 'Cheque'];

/**
 * The money taken with a direct invoice (ADR 0014 §9): cash, card, transfer or cheque into a box or bank the user may receive into. A
 * walk-in sale must be paid in full (SA_WALK_IN_MUST_PAY); a customer may pay part, the rest stays open on their account.
 */
@Component({
  selector: 'mk-sales-payments',
  imports: [ReactiveFormsModule, TranslatePipe, MoneyPipe, TreasuryAccountPicker, MkSelect, MkNumberInput, MkInput, MkButton, MkIconButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="payments" [attr.aria-label]="'sales.payments.title' | t">
      <header>
        <h2>{{ 'sales.payments.title' | t }}</h2>
        @if (!readonly()) {
          <button type="button" mkButton="text" size="sm" (click)="add()"><mk-icon name="plus" />{{ 'sales.payments.add' | t }}</button>
          @if (left() > 0) {
            <button type="button" mkButton="tonal" size="sm" (click)="payRest()"><mk-icon name="banknote" />{{ 'sales.payments.payRest' | t }}</button>
          }
        }
      </header>
      @for (row of payments().controls; track $index; let i = $index) {
        <div class="row" [formGroup]="row">
          <mk-treasury-account-picker formControlName="treasuryAccountId" purpose="receive" [companyId]="companyId()" [branchId]="branchId()" [currency]="currency()" [readonly]="readonly()" [ariaLabel]="'sales.payments.account' | t" />
          <mk-select formControlName="method" [options]="methods()" [ariaLabel]="'sales.payments.method' | t" />
          <mk-number-input formControlName="amount" [min]="0" [fractionDigits]="decimals()" [minFractionDigits]="decimals()" [readonly]="readonly()" [ariaLabel]="'sales.payments.amount' | t" />
          <input mkInput formControlName="reference" [readonly]="readonly()" [placeholder]="'sales.payments.reference' | t" [attr.aria-label]="'sales.payments.reference' | t" dir="auto" />
          @if (!readonly()) {
            <button type="button" mkIconButton [label]="'common.delete' | t" (click)="remove(i)"><mk-icon name="trash" /></button>
          }
        </div>
      } @empty {
        <p class="empty">{{ (walkIn() ? 'sales.payments.walkInHint' : 'sales.payments.none') | t }}</p>
      }
      <p class="sum" [class.short]="walkIn() && left() > 0">
        {{ 'sales.payments.paid' | t }} <bdi dir="ltr" class="mk-num">{{ paid() | mkMoney: currency() }}</bdi>
        · {{ 'sales.payments.left' | t }} <bdi dir="ltr" class="mk-num">{{ left() | mkMoney: currency() }}</bdi>
      </p>
    </section>
  `,
  styles: `
    .payments { display: grid; gap: 10px; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); border: 1px solid var(--mk-outline-variant); }
    header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    h2 { margin: 0; margin-inline-end: auto; font: var(--mk-title-s); }
    .row { display: grid; grid-template-columns: minmax(180px, 2fr) minmax(120px, 1fr) minmax(120px, 1fr) minmax(120px, 1fr) auto; gap: 8px; align-items: center; }
    :host-context([data-layout='phone']) .row { grid-template-columns: 1fr 1fr; }
    .empty { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .sum { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .sum.short { color: var(--mk-error); }
  `,
})
export class SalesPayments {
  private readonly i18n = inject(I18n);

  readonly payments = input.required<FormArray<PaymentForm>>();
  readonly total = input(0);
  readonly currency = input('EGP');
  readonly companyId = input<string | null>(null);
  readonly branchId = input<string | null>(null);
  readonly walkIn = input(false);
  readonly readonly = input(false, { transform: booleanAttribute });

  private readonly tick = signal(0);
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly methods = computed<SelectOption<PaymentMethod>[]>(() => {
    this.i18n.locale();
    return METHODS.map((m) => ({ value: m, label: this.i18n.t(`sales.payments.methods.${m}`) }));
  });
  protected readonly paid = computed(() => {
    this.tick();
    return roundTo(this.payments().controls.reduce((sum, p) => sum + (p.controls.amount.value ?? 0), 0), this.decimals());
  });
  protected readonly left = computed(() => Math.max(0, roundTo(this.total() - this.paid(), this.decimals())));

  constructor() {
    effect((onCleanup) => {
      const subscription = this.payments().valueChanges.subscribe(() => this.tick.update((n) => n + 1));
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected add(): void {
    this.payments().push(paymentForm());
    this.payments().markAsDirty();
    this.tick.update((n) => n + 1);
  }

  /** One more line with what is still unpaid (or fills the only empty line). */
  protected payRest(): void {
    const empty = this.payments().controls.find((p) => !p.controls.amount.value);
    const rest = this.left();
    if (empty) empty.controls.amount.setValue(rest);
    else this.payments().push(paymentForm({ amount: rest }));
    this.payments().markAsDirty();
    this.tick.update((n) => n + 1);
  }

  protected remove(index: number): void {
    this.payments().removeAt(index);
    this.payments().markAsDirty();
    this.tick.update((n) => n + 1);
  }
}
