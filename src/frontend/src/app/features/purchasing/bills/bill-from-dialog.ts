import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { PartnerPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { docSearch } from '../shared/doc-search';
import { todayIso } from '../shared/pu-document';

/** What the dialog starts from: posted receipts of one vendor, or a released order. */
export interface BillSource {
  mode: 'receipts' | 'order';
  vendorId?: string | null;
  receiptIds?: string[];
  receiptOptions?: SelectOption<string>[];
  orderId?: string | null;
  label?: string | null;
}

/**
 * "Bill" (SPEC §6 step 5): a vendor bill draft copied from posted receipts of one vendor and
 * currency (what is not billed yet), or from a released order (its receipts' unbilled lines and
 * the rest of its service lines). The vendor's invoice number is unique per vendor.
 */
@Component({
  selector: 'mk-pu-bill-from-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkSelect, Field, Icon, PartnerPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(mode() === 'order' ? 'purchasing.billFrom.titleOrder' : 'purchasing.billFrom.titleReceipts') | t" width="36rem">
      <form id="pu-bill-from-form" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <p class="hint">{{ (mode() === 'order' ? 'purchasing.billFrom.hintOrder' : 'purchasing.billFrom.hintReceipts') | t }}</p>
        @if (source()?.label; as label) {
          <p class="source"><mk-icon name="file-text" [size]="16" />{{ label }}</p>
        } @else if (mode() === 'order') {
          <mk-field for="pu-bill-order" [label]="'purchasing.types.order' | t" [control]="form.controls.orderId" required>
            <mk-select inputId="pu-bill-order" formControlName="orderId" [search]="searchOrders" [placeholder]="'purchasing.receive.pickOrder' | t" />
          </mk-field>
        } @else {
          <mk-field for="pu-bill-vendor" [label]="'purchasing.fields.vendor' | t" [hint]="'purchasing.billFrom.vendorHint' | t">
            <mk-partner-picker inputId="pu-bill-vendor" formControlName="vendorId" role="Vendor" clearable />
          </mk-field>
          <mk-field for="pu-bill-receipts" [label]="'purchasing.billFrom.receipts' | t" [control]="form.controls.receiptIds" required>
            <mk-select inputId="pu-bill-receipts" formControlName="receiptIds" multiple [search]="searchReceipts" [selected]="source()?.receiptOptions ?? []" [placeholder]="'purchasing.billFrom.pickReceipts' | t" />
          </mk-field>
        }
        <div class="pair">
          <mk-field for="pu-bill-invoice" [label]="'purchasing.fields.vendorInvoiceNumber' | t" [control]="form.controls.vendorInvoiceNumber" required>
            <input mkInput id="pu-bill-invoice" formControlName="vendorInvoiceNumber" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="pu-bill-invoice-date" [label]="'purchasing.fields.vendorInvoiceDate' | t" [control]="form.controls.vendorInvoiceDate" required>
            <mk-date-picker inputId="pu-bill-invoice-date" formControlName="vendorInvoiceDate" [clearable]="false" />
          </mk-field>
          <mk-field for="pu-bill-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="pu-bill-date" formControlName="documentDate" [clearable]="false" />
          </mk-field>
          <mk-field for="pu-bill-due" [label]="'purchasing.fields.dueDate' | t" [hint]="'purchasing.billFrom.dueHint' | t">
            <mk-date-picker inputId="pu-bill-due" formControlName="dueDate" />
          </mk-field>
        </div>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-bill-from-form" mkButton="filled" [loading]="saving()"><mk-icon name="receipt" />{{ 'purchasing.billFrom.create' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .source { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class BillFromDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly mode = input<'receipts' | 'order'>('receipts');
  /** A given source (from a receipt or an order page): no picking. */
  readonly source = input<BillSource | null>(null);
  readonly created = output<string>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    vendorId: [null as string | null],
    receiptIds: [[] as string[]],
    orderId: [''],
    vendorInvoiceNumber: ['', [Validators.required, Validators.maxLength(60)]],
    vendorInvoiceDate: [todayIso(), Validators.required],
    documentDate: [todayIso(), Validators.required],
    dueDate: [null as string | null],
  });
  protected readonly searchOrders = docSearch('pu.orders');
  protected readonly searchReceipts = docSearch('pu.receipts', {
    filters: () => (this.form.controls.vendorId.value ? [{ field: 'vendorId', op: 'eq', value: this.form.controls.vendorId.value }] : []),
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const source = this.source();
        const order = this.mode() === 'order';
        this.form.reset({
          vendorId: source?.vendorId ?? null,
          receiptIds: source?.receiptIds ?? [],
          orderId: source?.orderId ?? '',
          vendorInvoiceNumber: '',
          vendorInvoiceDate: todayIso(),
          documentDate: todayIso(),
          dueDate: null,
        });
        this.form.controls.orderId.setValidators(order ? [Validators.required] : []);
        this.form.controls.receiptIds.setValidators(order ? [] : [Validators.required]);
        this.form.controls.orderId.updateValueAndValidity();
        this.form.controls.receiptIds.updateValueAndValidity();
        this.error.set(null);
      });
    });
  }

  protected async create(): Promise<void> {
    const value = this.form.getRawValue();
    if (this.form.invalid || (this.mode() === 'receipts' && value.receiptIds.length === 0)) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    const common = {
      documentDate: value.documentDate,
      vendorInvoiceNumber: value.vendorInvoiceNumber.trim(),
      vendorInvoiceDate: value.vendorInvoiceDate,
      dueDate: value.dueDate,
    };
    try {
      const id =
        this.mode() === 'order'
          ? (await this.api.orderToBill(value.orderId, common)).id
          : (await this.api.billFromReceipts({ ...common, receiptIds: value.receiptIds })).id;
      this.notify.success('purchasing.billFrom.created');
      this.visible.set(false);
      this.created.emit(id);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
