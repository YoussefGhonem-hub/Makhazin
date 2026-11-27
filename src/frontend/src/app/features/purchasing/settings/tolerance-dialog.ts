import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { ToleranceDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { ItemPicker, PartnerPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';

/**
 * A tolerance override (ADR 0013 §3–4: company, vendor, item or vendor's item — the most specific
 * wins): a vendor, an item or both, and the percents that differ from the company's (an empty one
 * keeps the company's).
 */
@Component({
  selector: 'mk-pu-tolerance-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkNumberInput, Field, Icon, PartnerPicker, ItemPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(tolerance() ? 'purchasing.tolerances.edit' : 'purchasing.tolerances.add') | t" width="34rem">
      <form id="pu-tolerance" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <p class="hint">{{ 'purchasing.tolerances.dialogHint' | t }}</p>
        <mk-field for="tol-vendor" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.partnerId">
          <mk-partner-picker inputId="tol-vendor" formControlName="partnerId" role="Vendor" [readonly]="!!tolerance()" clearable />
        </mk-field>
        <mk-field for="tol-item" [label]="'lines.item' | t" [control]="form.controls.itemId">
          <mk-item-picker inputId="tol-item" formControlName="itemId" purpose="purchase" [readonly]="!!tolerance()" />
        </mk-field>
        <div class="grid">
          <mk-field for="tol-over" [label]="'purchasing.settings.overReceipt' | t" [control]="form.controls.overReceiptPercent">
            <mk-number-input inputId="tol-over" formControlName="overReceiptPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" [placeholder]="'purchasing.tolerances.company' | t" />
          </mk-field>
          <mk-field for="tol-under" [label]="'purchasing.settings.underReceipt' | t" [control]="form.controls.underReceiptPercent">
            <mk-number-input inputId="tol-under" formControlName="underReceiptPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" [placeholder]="'purchasing.tolerances.company' | t" />
          </mk-field>
          <mk-field for="tol-mq" [label]="'purchasing.settings.matchQuantity' | t" [control]="form.controls.matchQuantityPercent">
            <mk-number-input inputId="tol-mq" formControlName="matchQuantityPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" [placeholder]="'purchasing.tolerances.company' | t" />
          </mk-field>
          <mk-field for="tol-mp" [label]="'purchasing.settings.matchPrice' | t" [control]="form.controls.matchPricePercent">
            <mk-number-input inputId="tol-mp" formControlName="matchPricePercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" [placeholder]="'purchasing.tolerances.company' | t" />
          </mk-field>
        </div>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-tolerance" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ToleranceDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly tolerance = input<ToleranceDto | null>(null);
  readonly saved = output<ToleranceDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    partnerId: [null as string | null],
    itemId: [null as string | null],
    overReceiptPercent: [null as number | null, [Validators.min(0), Validators.max(100)]],
    underReceiptPercent: [null as number | null, [Validators.min(0), Validators.max(100)]],
    matchQuantityPercent: [null as number | null, [Validators.min(0), Validators.max(100)]],
    matchPricePercent: [null as number | null, [Validators.min(0), Validators.max(100)]],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const t = this.tolerance();
        this.form.reset({
          partnerId: t?.partnerId ?? null,
          itemId: t?.itemId ?? null,
          overReceiptPercent: t?.overReceiptPercent ?? null,
          underReceiptPercent: t?.underReceiptPercent ?? null,
          matchQuantityPercent: t?.matchQuantityPercent ?? null,
          matchPricePercent: t?.matchPricePercent ?? null,
        });
        this.error.set(null);
      });
    });
  }

  protected async save(): Promise<void> {
    const v = this.form.getRawValue();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (!v.partnerId && !v.itemId) {
      this.error.set(this.errors.describe(new ApiError(400, 'PU_INVALID_TOLERANCE', {}, {})));
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      const saved = await this.api.saveTolerance(v);
      this.notify.success('purchasing.tolerances.saved');
      this.visible.set(false);
      this.saved.emit(saved);
    } catch (failure) {
      if (!applyServerErrors(this.form, ApiError.from(failure))) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
