import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { OrderDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { displayNumber } from '../../../shared/document/lifecycle';
import { WarehousePicker } from '../../../shared/pickers';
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
 * "Receive" (SPEC §6 step 4): a goods receipt draft copied from a released order — what remains of
 * the lines of one warehouse. From the receipts list the order is chosen here; from an order it is
 * that order. The storekeeper then types what really came (batches, expiry, bins) on the receipt.
 */
@Component({
  selector: 'mk-pu-receive-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkSelect, Field, Icon, WarehousePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.receive.title' | t" width="34rem">
      <form id="pu-receive-form" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <p class="hint">{{ 'purchasing.receive.hint' | t }}</p>
        @if (order(); as o) {
          <p class="source"><mk-icon name="file-text" [size]="16" />{{ 'purchasing.receive.fromOrder' | t: { number: number(o) } }}</p>
        } @else {
          <mk-field for="pu-receive-order" [label]="'purchasing.types.order' | t" [control]="form.controls.orderId" required>
            <mk-select inputId="pu-receive-order" formControlName="orderId" [search]="searchOrders" [placeholder]="'purchasing.receive.pickOrder' | t" />
          </mk-field>
        }
        <mk-field for="pu-receive-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
          <mk-date-picker inputId="pu-receive-date" formControlName="documentDate" [clearable]="false" />
        </mk-field>
        <mk-field for="pu-receive-warehouse" [label]="'purchasing.fields.warehouse' | t" [hint]="'purchasing.receive.warehouseHint' | t">
          <mk-warehouse-picker inputId="pu-receive-warehouse" formControlName="warehouseId" [companyId]="companyId()" clearable />
        </mk-field>
        <mk-field for="pu-receive-note" [label]="'purchasing.fields.vendorDeliveryNote' | t" [control]="form.controls.vendorDeliveryNote">
          <input mkInput id="pu-receive-note" formControlName="vendorDeliveryNote" dir="auto" />
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-receive-form" mkButton="filled" [loading]="saving()"><mk-icon name="package-check" />{{ 'purchasing.receive.create' | t }}</button>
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
export class ReceiveDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly context = inject(BranchContext);

  readonly visible = model(false);
  /** The order to receive; without one the user picks it. */
  readonly order = input<OrderDto | null>(null);
  /** The new receipt's id. */
  readonly created = output<string>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly searchOrders = docSearch('pu.orders');
  protected readonly companyId = computed(() => this.order()?.companyId ?? this.context.company()?.id ?? null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    orderId: [''],
    documentDate: [todayIso(), Validators.required],
    warehouseId: [null as string | null],
    vendorDeliveryNote: ['', Validators.maxLength(100)],
  });

  protected readonly number = displayNumber;

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const order = this.order();
        this.form.reset({ orderId: order?.id ?? '', documentDate: todayIso(), warehouseId: order?.warehouseId ?? null, vendorDeliveryNote: '' });
        this.form.controls.orderId.setValidators(order ? [] : [Validators.required]);
        this.form.controls.orderId.updateValueAndValidity();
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
      const draft = await this.api.orderToReceipt(value.orderId, {
        documentDate: value.documentDate,
        warehouseId: value.warehouseId,
        vendorDeliveryNote: value.vendorDeliveryNote.trim() || null,
      });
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
