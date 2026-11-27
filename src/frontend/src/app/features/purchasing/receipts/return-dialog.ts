import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { ReceiptDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkSelect } from '../../../shared/ui/select';
import { docSearch } from '../shared/doc-search';
import { todayIso } from '../shared/pu-document';

/**
 * "Return to the vendor" (SPEC §6 returns): a purchase return draft copied from a posted receipt —
 * what of each stock line was not returned yet. The goods leave at their receipt cost; what was
 * already billed gets a vendor debit note draft when the return is posted.
 */
@Component({
  selector: 'mk-pu-return-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.returnDialog.title' | t" width="34rem">
      <form id="pu-return-form" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <p class="hint">{{ 'purchasing.returnDialog.hint' | t }}</p>
        @if (receipt(); as r) {
          <p class="source"><mk-icon name="package-check" [size]="16" />{{ 'purchasing.returnDialog.fromReceipt' | t: { number: number(r) } }}</p>
        } @else {
          <mk-field for="pu-return-receipt" [label]="'purchasing.types.receipt' | t" [control]="form.controls.receiptId" required>
            <mk-select inputId="pu-return-receipt" formControlName="receiptId" [search]="searchReceipts" [placeholder]="'purchasing.returnDialog.pickReceipt' | t" />
          </mk-field>
        }
        <mk-field for="pu-return-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
          <mk-date-picker inputId="pu-return-date" formControlName="documentDate" [clearable]="false" />
        </mk-field>
        <mk-field for="pu-return-reason" [label]="'purchasing.fields.reason' | t" [control]="form.controls.reason">
          <textarea mkInput autosize id="pu-return-reason" formControlName="reason" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-return-form" mkButton="filled" [loading]="saving()"><mk-icon name="package-minus" />{{ 'purchasing.returnDialog.create' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .source { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ReturnDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly receipt = input<ReceiptDto | null>(null);
  readonly created = output<string>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly searchReceipts = docSearch('pu.receipts');
  protected readonly number = displayNumber;
  protected readonly form = inject(FormBuilder).nonNullable.group({
    receiptId: [''],
    documentDate: [todayIso(), Validators.required],
    reason: ['', Validators.maxLength(500)],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const receipt = this.receipt();
        this.form.reset({ receiptId: receipt?.id ?? '', documentDate: todayIso(), reason: '' });
        this.form.controls.receiptId.setValidators(receipt ? [] : [Validators.required]);
        this.form.controls.receiptId.updateValueAndValidity();
        this.error.set(null);
      });
    });
  }

  protected async create(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const value = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const draft = await this.api.receiptToReturn(value.receiptId, { documentDate: value.documentDate, reason: value.reason.trim() || null });
      this.notify.success('purchasing.doc.created', { number: draft.draftReference });
      this.visible.set(false);
      this.created.emit(draft.id);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
