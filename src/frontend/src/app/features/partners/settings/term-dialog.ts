import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { PartnersApi } from '../../../core/api/api-partners';
import type { PaymentTermDto, PaymentTermKind, SavePaymentTermRequest } from '../../../core/api/api-partners.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSwitch } from '../../../shared/ui/switch';
import { installmentsValid, sampleSchedule } from './payment-terms';

type RowForm = FormGroup<{ percent: FormControl<number | null>; days: FormControl<number | null> }>;

const SAMPLE = 1000;

/** Payment terms: net days, days after the month's end, or installments by percentage; with the due dates of a sample amount. */
@Component({
  selector: 'mk-payment-term-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, MoneyPipe, NumberPipe, MkDialog, MkDialogFooter, MkButton, MkIconButton, MkInput, MkNumberInput, MkRadioGroup, MkSwitch, Field, EnterNext, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(term() ? 'partners.terms.edit' : 'partners.terms.new') | t" width="36rem">
      <form id="payment-term-form" class="form" [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
        <div class="pair">
          <mk-field for="term-code" [label]="'partners.fields.code' | t" [control]="form.controls.code" required>
            <input mkInput id="term-code" formControlName="code" dir="ltr" autocomplete="off" />
          </mk-field>
          <label class="mk-check-row active">
            <mk-switch inputId="term-active" formControlName="isActive" />
            {{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}
          </label>
        </div>
        <div class="pair">
          <mk-field for="term-ar" [label]="'partners.fields.nameAr' | t" [control]="form.controls.nameAr" required>
            <input mkInput id="term-ar" formControlName="nameAr" dir="rtl" lang="ar" autocomplete="off" />
          </mk-field>
          <mk-field for="term-en" [label]="'partners.fields.nameEn' | t" [control]="form.controls.nameEn" required>
            <input mkInput id="term-en" formControlName="nameEn" dir="ltr" lang="en" autocomplete="off" />
          </mk-field>
        </div>
        <mk-field for="term-kind" [label]="'partners.terms.kind' | t">
          <mk-radio-group inputId="term-kind" formControlName="kind" [options]="kinds()" orientation="vertical" />
        </mk-field>
        @if (kind() === 'Installments') {
          <section formArrayName="installments" class="installments" [attr.aria-label]="'partners.terms.kinds.Installments' | t">
            @for (row of rows.controls; track row; let i = $index) {
              <div class="installment" [formGroupName]="i">
                <span class="n"><bdi dir="ltr">{{ i + 1 | mkNumber }}</bdi></span>
                <mk-field [for]="'term-percent-' + i" [label]="'partners.terms.percent' | t" [control]="row.controls.percent">
                  <mk-number-input [inputId]="'term-percent-' + i" formControlName="percent" [min]="0" [max]="100" [fractionDigits]="4" suffix="%" />
                </mk-field>
                <mk-field [for]="'term-days-' + i" [label]="'partners.terms.days' | t" [control]="row.controls.days">
                  <mk-number-input [inputId]="'term-days-' + i" formControlName="days" [min]="0" [max]="3650" />
                </mk-field>
                <button type="button" mkIconButton [label]="'partners.terms.removeInstallment' | t: { n: i + 1 }" (click)="removeRow(i)"><mk-icon name="trash" /></button>
              </div>
            }
            <div class="total">
              <button type="button" mkButton="tonal" size="sm" (click)="addRow()"><mk-icon name="plus" />{{ 'partners.terms.addInstallment' | t }}</button>
              <span [class.off]="!balanced()" role="status">{{ 'partners.terms.totalPercent' | t }} <bdi dir="ltr">{{ percentTotal() | mkNumber: { maximumFractionDigits: 4 } }}%</bdi></span>
            </div>
          </section>
        } @else {
          <mk-field for="term-days" [label]="(kind() === 'EndOfMonth' ? 'partners.terms.daysAfterMonth' : 'partners.terms.days') | t" [control]="form.controls.days" [hint]="'partners.terms.daysHint' | t">
            <mk-number-input inputId="term-days" formControlName="days" [min]="0" [max]="3650" />
          </mk-field>
        }
        @if (sample().length) {
          <section class="sample" aria-labelledby="sample-title">
            <h3 id="sample-title">{{ 'partners.terms.sample' | t: { date: (today | mkDate) } }}</h3>
            <ul>
              @for (due of sample(); track $index) {
                <li><span>{{ due.date | mkDate }}</span><bdi dir="ltr" class="mk-num">{{ due.amount | mkMoney: currency() }}</bdi></li>
              }
            </ul>
          </section>
        }
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="payment-term-form" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .pair { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); align-items: end; }
    .active { min-block-size: 40px; }
    .installments { display: grid; gap: 8px; }
    .installment { display: grid; grid-template-columns: 24px minmax(0, 1fr) minmax(0, 1fr) auto; gap: 10px; align-items: end; }
    .n { padding-block-end: 10px; color: var(--mk-on-surface-variant); }
    .total { display: flex; align-items: center; justify-content: space-between; gap: 12px; font: var(--mk-title-s); color: var(--mk-primary); }
    .off { color: var(--mk-error); }
    .sample { padding: 12px 14px; border-radius: 12px; background: var(--mk-surface-container); }
    h3 { margin: 0 0 6px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); }
    li { display: flex; justify-content: space-between; gap: 12px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class PaymentTermDialog {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);

  readonly visible = model(false);
  readonly term = input<PaymentTermDto | null>(null);
  readonly saved = output<void>();

  protected readonly today = todayIso();
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = new FormArray<RowForm>([]);
  protected readonly form = new FormGroup({
    ...inject(FormBuilder).nonNullable.group({
      code: ['', [Validators.required, Validators.maxLength(30)]],
      nameAr: ['', [Validators.required, Validators.maxLength(200)]],
      nameEn: ['', [Validators.required, Validators.maxLength(200)]],
      kind: ['Net' as PaymentTermKind],
      days: [0 as number | null, [Validators.min(0), Validators.max(3650)]],
      isActive: [true],
    }).controls,
    installments: this.rows,
  });
  private readonly tick = signal(0);
  protected readonly kinds = computed(() => (['Net', 'EndOfMonth', 'Installments'] as const).map((value) => ({ value, label: this.i18n.t(`partners.terms.kinds.${value}`) })));
  protected readonly kind = computed<PaymentTermKind>(() => (this.tick(), this.form.controls.kind.value));
  protected readonly currency = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly percentTotal = computed(() => (this.tick(), roundTo(this.rows.getRawValue().reduce((sum, r) => sum + (r.percent ?? 0), 0), 4)));
  protected readonly balanced = computed(() => (this.tick(), installmentsValid(this.rows.getRawValue())));
  protected readonly sample = computed(() => {
    this.tick();
    const v = this.form.getRawValue();
    if (v.kind === 'Installments' && !installmentsValid(v.installments)) return [];
    return sampleSchedule(v.kind, v.days ?? 0, v.installments.map((r) => ({ percent: r.percent ?? 0, days: r.days ?? 0 })), this.today, SAMPLE);
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      if (!this.visible()) return;
      const t = this.term();
      untracked(() => {
        this.error.set(null);
        this.rows.clear();
        for (const row of t?.installments ?? []) this.rows.push(this.row(row.percent, row.days));
        this.form.patchValue({ code: t?.code ?? '', nameAr: t?.nameAr ?? '', nameEn: t?.nameEn ?? '', kind: t?.kind ?? 'Net', days: t?.days ?? 30, isActive: t?.isActive ?? true });
        this.form.markAsPristine();
        this.form.markAsUntouched();
        this.tick.update((n) => n + 1);
      });
    });
    this.form.controls.kind.valueChanges.subscribe((kind) => {
      if (kind === 'Installments' && this.rows.length === 0) {
        this.rows.push(this.row(50, 0));
        this.rows.push(this.row(50, 30));
      }
    });
  }

  private row(percent: number, days: number): RowForm {
    return new FormGroup({
      percent: new FormControl<number | null>(percent, [Validators.required, Validators.min(0), Validators.max(100)]),
      days: new FormControl<number | null>(days, [Validators.required, Validators.min(0), Validators.max(3650)]),
    });
  }

  protected addRow(): void {
    const left = roundTo(100 - this.percentTotal(), 4);
    const last = this.rows.at(-1)?.controls.days.value ?? 0;
    this.rows.push(this.row(Math.max(left, 0), last + 30));
    const id = `term-percent-${this.rows.length - 1}`;
    setTimeout(() => document.getElementById(id)?.focus());
  }

  protected removeRow(index: number): void {
    this.rows.removeAt(index);
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    const v = this.form.getRawValue();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (v.kind === 'Installments' && !installmentsValid(v.installments)) {
      this.error.set(this.i18n.t('partners.errors.BP_INVALID_INSTALLMENTS'));
      return;
    }
    const t = this.term();
    const body: SavePaymentTermRequest = {
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      kind: v.kind,
      days: v.kind === 'Installments' ? 0 : (v.days ?? 0),
      isActive: v.isActive,
      installments: v.kind === 'Installments' ? v.installments.map((r, i) => ({ sequence: i + 1, percent: r.percent ?? 0, days: r.days ?? 0 })) : null,
      rowVersion: t?.rowVersion ?? null,
    };
    this.saving.set(true);
    this.error.set(null);
    try {
      const saved = t ? await this.api.updatePaymentTerm(t.id, body) : await this.api.createPaymentTerm(body);
      this.notify.success('partners.terms.saved', { name: this.i18n.name(saved) });
      this.visible.set(false);
      this.saved.emit();
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
