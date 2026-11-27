import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PosApi } from '../../../core/api/api-pos';
import type { ShiftDto, ShiftMethodTotals } from '../../../core/api/api-pos.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { forcedCounts } from '../shared/pos-rules';

/**
 * A supervisor closes a shift with what arrived (`POST /api/pos/shifts/{id}/force-close`, `pos.shifts` Approve; ADR 0015 §4): a reason,
 * and optionally the counts per tender — a tender left empty counts as expected. Items the till made later still post on their own.
 */
@Component({
  selector: 'mk-pos-force-close-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, AmountPipe, NamePipe, MkDialog, MkDialogFooter, MkButton, Field, Icon, MkInput, MkNumberInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'pos.shifts.forceTitle' | t: { number: number() }" width="36rem" role="alertdialog">
      <form id="pos-force" class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <p class="lead">{{ 'pos.shifts.forceHint' | t }}</p>
        @if (missing() > 0) {
          <p class="warn" role="note"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'pos.shifts.forceMissing' | t: { count: missing() } }}</p>
        }
        <mk-field for="force-reason" [label]="'pos.shifts.forceReason' | t" [control]="form.controls.reason" required>
          <textarea mkInput autosize id="force-reason" formControlName="reason" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (methods().length) {
          <fieldset class="counts">
            <legend>{{ 'pos.shifts.forceCounts' | t }}</legend>
            <p class="hint">{{ 'pos.shifts.forceCountsHint' | t }}</p>
            @for (m of methods(); track m.methodKey) {
              <div class="count">
                <label [for]="'force-' + m.methodKey">
                  <span class="name">{{ m | mkName }}</span>
                  <span class="expected">{{ 'pos.shifts.expected' | t }} <bdi dir="ltr" class="mk-num">{{ m.expected | mkAmount: currency() }}</bdi></span>
                </label>
                <mk-number-input [inputId]="'force-' + m.methodKey" [value]="entered()[m.methodKey] ?? null" (valueChange)="enter(m.methodKey, $event)" [min]="0" [fractionDigits]="2" [placeholder]="'pos.shifts.asExpected' | t" />
              </div>
            }
          </fieldset>
        }
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pos-force" mkButton="danger" [loading]="saving()"><mk-icon name="lock" />{{ 'pos.shifts.forceClose' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .lead { margin: 0; font: var(--mk-body-m); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .warn { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px; border-radius: var(--mk-field-radius); background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-body-m); }
    .counts { display: grid; gap: 10px; margin: 0; padding: 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); min-inline-size: 0; }
    legend { padding-inline: 4px; font: var(--mk-title-s); }
    .count { display: grid; grid-template-columns: minmax(0, 1fr) minmax(140px, 180px); align-items: center; gap: 12px; }
    label { display: grid; gap: 2px; min-inline-size: 0; }
    .name { font: var(--mk-body-l); }
    .expected { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ForceCloseDialog {
  private readonly api = inject(PosApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  protected readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly shiftId = input.required<string>();
  readonly number = input('');
  readonly currency = input('EGP');
  readonly methods = input<readonly ShiftMethodTotals[]>([]);
  readonly missing = input(0);
  readonly closed = output<ShiftDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly entered = signal<Record<string, number | null>>({});
  protected readonly form = inject(FormBuilder).nonNullable.group({ reason: ['', [Validators.required, Validators.maxLength(500)]] });

  constructor() {
    effect(() => {
      if (this.visible()) {
        this.form.reset({ reason: '' });
        this.entered.set({});
        this.error.set(null);
      }
    });
  }

  protected enter(key: string, value: number | null): void {
    this.entered.update((all) => ({ ...all, [key]: value }));
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const counts = forcedCounts(this.entered());
    this.saving.set(true);
    this.error.set(null);
    try {
      const shift = await this.api.forceCloseShift(this.shiftId(), { reason: this.form.getRawValue().reason.trim(), counts: counts.length ? counts : null });
      this.visible.set(false);
      this.notify.success('pos.shifts.forceDone', { number: shift.number });
      this.closed.emit(shift);
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
