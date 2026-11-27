import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError, isApiError } from '../../../core/api/api-error';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { SaveVendorPriceRequest, VendorPriceDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals } from '../../../core/i18n/format';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CurrencyPicker, ItemPicker, PartnerPicker, UnitPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkSwitch } from '../../../shared/ui/switch';

/** A validity period is open on either side, but never ends before it starts. */
export function validPeriod(from: string | null, to: string | null): boolean {
  return !from || !to || from <= to;
}

/**
 * One price of a vendor's price list (SPEC §6: "قوائم أسعار الموردين بمدة صلاحية وحد أدنى للكمية"):
 * an item in a unit and currency from a minimum quantity, valid between two dates. Orders take the
 * price valid on their date for the highest minimum reached. Needs "view purchase price".
 */
@Component({
  selector: 'mk-pu-vendor-price-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkNumberInput, MkSwitch, Field, Icon, PartnerPicker, ItemPicker, UnitPicker, CurrencyPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(price() ? 'purchasing.priceLists.edit' : 'purchasing.priceLists.new') | t" width="38rem">
      <form id="pu-vendor-price" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        @if (conflict()) {
          <p class="error" role="alert"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'errors.CONCURRENCY_CONFLICT' | t }}</p>
        }
        <div class="grid">
          <mk-field for="vp-vendor" class="wide" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.partnerId" required>
            <mk-partner-picker inputId="vp-vendor" formControlName="partnerId" role="Vendor" />
          </mk-field>
          <mk-field for="vp-item" [label]="'lines.item' | t" [control]="form.controls.itemId" required>
            <mk-item-picker inputId="vp-item" formControlName="itemId" purpose="purchase" />
          </mk-field>
          <mk-field for="vp-unit" [label]="'lines.unit' | t" [control]="form.controls.unitId" [hint]="'purchasing.priceLists.unitHint' | t">
            <mk-unit-picker inputId="vp-unit" formControlName="unitId" [itemId]="form.controls.itemId.value" />
          </mk-field>
          <mk-field for="vp-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode" required>
            <mk-currency-picker inputId="vp-currency" formControlName="currencyCode" />
          </mk-field>
          <mk-field for="vp-price" [label]="'lines.unitPrice' | t" [control]="form.controls.unitPrice" required>
            <mk-number-input inputId="vp-price" formControlName="unitPrice" [min]="0" [fractionDigits]="decimals()" [minFractionDigits]="decimals()" />
          </mk-field>
          <mk-field for="vp-min" [label]="'purchasing.priceLists.minQuantity' | t" [control]="form.controls.minQuantity" [hint]="'purchasing.priceLists.minHint' | t">
            <mk-number-input inputId="vp-min" formControlName="minQuantity" [min]="0" [fractionDigits]="6" />
          </mk-field>
          <mk-field for="vp-lead" [label]="'purchasing.rfq.reply.leadTime' | t" [control]="form.controls.leadTimeDays">
            <mk-number-input inputId="vp-lead" formControlName="leadTimeDays" [min]="0" [suffix]="'purchasing.units.days' | t" />
          </mk-field>
          <mk-field for="vp-from" [label]="'purchasing.priceLists.validFrom' | t" [control]="form.controls.validFrom">
            <mk-date-picker inputId="vp-from" formControlName="validFrom" />
          </mk-field>
          <mk-field for="vp-to" [label]="'purchasing.priceLists.validTo' | t" [control]="form.controls.validTo">
            <mk-date-picker inputId="vp-to" formControlName="validTo" />
          </mk-field>
          <mk-field for="vp-code" [label]="'purchasing.priceLists.vendorItemCode' | t" [control]="form.controls.vendorItemCode">
            <input mkInput id="vp-code" formControlName="vendorItemCode" dir="ltr" />
          </mk-field>
          <mk-field for="vp-active" [label]="'common.status' | t">
            <mk-switch inputId="vp-active" formControlName="isActive" [label]="'common.active' | t" />
          </mk-field>
          <mk-field for="vp-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="vp-notes" formControlName="notes" rows="2" dir="auto"></textarea>
          </mk-field>
        </div>
        @if (!period()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'purchasing.priceLists.badPeriod' | t }}</p>
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-vendor-price" mkButton="filled" [loading]="saving()">{{ (price() ? 'common.save' : 'common.create') | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
    .wide { grid-column: 1 / -1; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class VendorPriceDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  /** The price to edit; null for a new one. */
  readonly price = input<VendorPriceDto | null>(null);
  /** A new price's vendor (from the vendor page). */
  readonly vendorId = input<string | null>(null);
  readonly baseCurrency = input('EGP');
  readonly saved = output<VendorPriceDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly conflict = signal(false);
  private readonly tick = signal(0);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    partnerId: [null as string | null, Validators.required],
    itemId: [null as string | null, Validators.required],
    unitId: [null as string | null],
    currencyCode: ['', Validators.required],
    unitPrice: [null as number | null, [Validators.required, Validators.min(0)]],
    minQuantity: [0 as number | null, Validators.min(0)],
    leadTimeDays: [null as number | null, Validators.min(0)],
    validFrom: [null as string | null],
    validTo: [null as string | null],
    vendorItemCode: ['', Validators.maxLength(60)],
    isActive: [true],
    notes: ['', Validators.maxLength(500)],
  });
  protected readonly decimals = computed(() => {
    this.tick();
    return currencyDecimals(this.form.controls.currencyCode.value);
  });
  protected readonly period = computed(() => {
    this.tick();
    return validPeriod(this.form.controls.validFrom.value, this.form.controls.validTo.value);
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const p = this.price();
        this.form.reset({
          partnerId: p?.partnerId ?? this.vendorId(),
          itemId: p?.itemId ?? null,
          unitId: p?.unitId ?? null,
          currencyCode: p?.currencyCode ?? this.baseCurrency(),
          unitPrice: p?.unitPrice ?? null,
          minQuantity: p?.minQuantity ?? 0,
          leadTimeDays: p?.leadTimeDays ?? null,
          validFrom: p?.validFrom ?? null,
          validTo: p?.validTo ?? null,
          vendorItemCode: p?.vendorItemCode ?? '',
          isActive: p?.isActive ?? true,
          notes: p?.notes ?? '',
        });
        this.error.set(null);
        this.conflict.set(false);
      });
    });
  }

  protected async save(): Promise<void> {
    if (this.form.invalid || !this.period()) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const body: SaveVendorPriceRequest = {
      partnerId: v.partnerId!,
      itemId: v.itemId!,
      unitId: v.unitId,
      currencyCode: v.currencyCode,
      unitPrice: v.unitPrice ?? 0,
      minQuantity: v.minQuantity ?? 0,
      leadTimeDays: v.leadTimeDays,
      validFrom: v.validFrom,
      validTo: v.validTo,
      vendorItemCode: v.vendorItemCode.trim() || null,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
    };
    this.saving.set(true);
    this.error.set(null);
    try {
      const current = this.price();
      const saved = current ? await this.api.updateVendorPrice(current.id, body) : await this.api.createVendorPrice(body);
      this.notify.success(current ? 'purchasing.priceLists.saved' : 'purchasing.priceLists.created');
      this.visible.set(false);
      this.saved.emit(saved);
    } catch (failure) {
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) this.conflict.set(true);
      else if (!applyServerErrors(this.form, ApiError.from(failure))) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
