import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { RfqDto, RfqVendorDto, SaveRfqResponseBody } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CurrencyPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { PuNames } from '../shared/pu-names';

type QuoteForm = FormGroup<{
  rfqLineId: FormControl<string>;
  unitPrice: FormControl<number | null>;
  leadTimeDays: FormControl<number | null>;
  minQuantity: FormControl<number | null>;
}>;

/** The answer to send: priced lines only (a line without a price is not quoted), or a decline. */
export function replyBody(value: {
  currencyCode: string;
  paymentDays: number | null;
  leadTimeDays: number | null;
  validUntil: string | null;
  notes: string;
  declined: boolean;
  quotes: { rfqLineId: string; unitPrice: number | null; leadTimeDays: number | null; minQuantity: number | null }[];
}): SaveRfqResponseBody {
  return {
    currencyCode: value.currencyCode,
    paymentDays: value.paymentDays,
    leadTimeDays: value.leadTimeDays,
    validUntil: value.validUntil,
    notes: value.notes.trim() || null,
    declined: value.declined,
    quotes: value.declined
      ? []
      : value.quotes
          .filter((q) => q.unitPrice !== null && q.unitPrice > 0)
          .map((q) => ({ rfqLineId: q.rfqLineId, unitPrice: q.unitPrice!, leadTimeDays: q.leadTimeDays, minQuantity: q.minQuantity, validUntil: value.validUntil })),
  };
}

/**
 * A vendor's reply to an RFQ, typed by the buyer (the vendor portal brings its own in P23): the
 * currency, payment days, lead time and validity of the quotation and a price per line — or a
 * decline. A new reply replaces the earlier one. Needs "view purchase price".
 */
@Component({
  selector: 'mk-pu-rfq-reply-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkCheckbox, MkDatePicker, MkInput, MkNumberInput, Field, Icon, CurrencyPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.rfq.reply.title' | t: { vendor: vendorName() }" width="48rem">
      <form id="pu-rfq-reply" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <p class="hint">{{ 'purchasing.rfq.reply.hint' | t }}</p>
        <mk-checkbox formControlName="declined" [label]="'purchasing.rfq.reply.declined' | t" />
        <div class="pair">
          <mk-field for="pu-reply-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode" required>
            <mk-currency-picker inputId="pu-reply-currency" formControlName="currencyCode" />
          </mk-field>
          <mk-field for="pu-reply-days" [label]="'purchasing.rfq.reply.paymentDays' | t" [hint]="'purchasing.rfq.reply.paymentDaysHint' | t">
            <mk-number-input inputId="pu-reply-days" formControlName="paymentDays" [min]="0" [max]="3650" />
          </mk-field>
          <mk-field for="pu-reply-lead" [label]="'purchasing.rfq.reply.leadTime' | t">
            <mk-number-input inputId="pu-reply-lead" formControlName="leadTimeDays" [min]="0" [max]="3650" [suffix]="'purchasing.units.days' | t" />
          </mk-field>
          <mk-field for="pu-reply-valid" [label]="'purchasing.rfq.reply.validUntil' | t">
            <mk-date-picker inputId="pu-reply-valid" formControlName="validUntil" />
          </mk-field>
        </div>
        @if (!form.controls.declined.value) {
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ 'lines.item' | t }}</th>
                  <th scope="col" class="num">{{ 'lines.quantity' | t }}</th>
                  <th scope="col" class="num">{{ 'lines.unitPrice' | t }}</th>
                  <th scope="col" class="num">{{ 'purchasing.rfq.reply.leadTime' | t }}</th>
                  <th scope="col" class="num">{{ 'purchasing.rfq.reply.minQuantity' | t }}</th>
                </tr>
              </thead>
              <tbody formArrayName="quotes">
                @for (line of rfq().lines; track line.id; let i = $index) {
                  <tr [formGroupName]="i">
                    <td dir="auto">{{ line.itemId ? names.item(line.itemId) : line.description }}</td>
                    <td class="num"><bdi dir="ltr" class="mk-num">{{ line.quantity | mkQty }}</bdi> {{ names.unit(line.itemId, line.unitId) }}</td>
                    <td class="cell"><mk-number-input formControlName="unitPrice" [min]="0" [fractionDigits]="decimals()" [ariaLabel]="('lines.unitPrice' | t) + ' ' + (i + 1)" /></td>
                    <td class="cell"><mk-number-input formControlName="leadTimeDays" [min]="0" [ariaLabel]="('purchasing.rfq.reply.leadTime' | t) + ' ' + (i + 1)" /></td>
                    <td class="cell"><mk-number-input formControlName="minQuantity" [min]="0" [fractionDigits]="6" [ariaLabel]="('purchasing.rfq.reply.minQuantity' | t) + ' ' + (i + 1)" /></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        <mk-field for="pu-reply-notes" [label]="'purchasing.fields.notes' | t">
          <textarea mkInput autosize id="pu-reply-notes" formControlName="notes" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-rfq-reply" mkButton="filled" [loading]="saving()"><mk-icon name="save" />{{ 'purchasing.rfq.reply.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 560px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 4px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .cell { inline-size: 130px; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class RfqReplyDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  protected readonly names = inject(PuNames);

  readonly visible = model(false);
  readonly rfq = input.required<RfqDto>();
  readonly vendor = input<RfqVendorDto | null>(null);
  /** The RFQ with the reply recorded. */
  readonly saved = output<RfqDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly vendorName = computed(() => this.names.partner(this.vendor()?.partnerId));
  protected readonly form = inject(FormBuilder).nonNullable.group({
    currencyCode: ['', Validators.required],
    paymentDays: [null as number | null],
    leadTimeDays: [null as number | null],
    validUntil: [null as string | null],
    notes: [''],
    declined: [false],
    quotes: new FormArray<QuoteForm>([]),
  });
  private readonly currency = signal('');
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));

  constructor() {
    this.form.controls.currencyCode.valueChanges.subscribe((c) => this.currency.set(c ?? ''));
    effect(() => {
      if (!this.visible()) return;
      untracked(() => this.reset());
    });
  }

  private reset(): void {
    const rfq = this.rfq();
    const vendor = this.vendor();
    const base = this.names.partnerRecord(vendor?.partnerId)?.currencyCode ?? null;
    this.form.reset({
      currencyCode: vendor?.currencyCode ?? base ?? '',
      paymentDays: vendor?.paymentDays ?? null,
      leadTimeDays: vendor?.leadTimeDays ?? null,
      validUntil: vendor?.validUntil ?? null,
      notes: vendor?.notes ?? '',
      declined: vendor?.status === 'Declined',
    });
    this.form.setControl(
      'quotes',
      new FormArray<QuoteForm>(
        rfq.lines.map((line) => {
          const quote = vendor?.quotes.find((q) => q.rfqLineId === line.id);
          return new FormGroup({
            rfqLineId: new FormControl(line.id, { nonNullable: true }),
            unitPrice: new FormControl<number | null>(quote?.unitPrice ?? null, [Validators.min(0)]),
            leadTimeDays: new FormControl<number | null>(quote?.leadTimeDays ?? null, [Validators.min(0)]),
            minQuantity: new FormControl<number | null>(quote?.minQuantity ?? null, [Validators.min(0)]),
          });
        }),
      ),
    );
    this.currency.set(this.form.controls.currencyCode.value);
    this.error.set(null);
  }

  protected async save(): Promise<void> {
    const vendor = this.vendor();
    if (!vendor) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const body = replyBody(this.form.getRawValue());
    if (!body.declined && body.quotes.length === 0) {
      this.error.set(this.i18n.t('purchasing.rfq.reply.needPrice'));
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      const rfq = await this.api.respond(this.rfq().id, vendor.partnerId, body);
      this.notify.success('purchasing.rfq.reply.saved');
      this.visible.set(false);
      this.saved.emit(rfq);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
