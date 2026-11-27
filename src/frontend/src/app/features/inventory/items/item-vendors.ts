import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemVendorDto, ItemVendorRequest } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { DatePipe, MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { PartnerPicker } from '../../../shared/pickers';
import { SensitiveDirective, SensitiveFields } from '../../../shared/security/sensitive';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkSwitch } from '../../../shared/ui/switch';

type VendorRow = FormGroup<{
  partnerId: FormControl<string | null>;
  vendorItemCode: FormControl<string>;
  isPreferred: FormControl<boolean>;
  leadTimeDays: FormControl<number | null>;
}>;

/** The vendors to save: each once (its first row), at most one preferred (the lowest row ticked wins). Pure. */
export function vendorsBody(rows: readonly { partnerId: string | null; vendorItemCode: string; isPreferred: boolean; leadTimeDays: number | null }[]): ItemVendorRequest[] {
  const seen = new Set<string>();
  const kept = rows.filter((r) => !!r.partnerId && !seen.has(r.partnerId) && !!seen.add(r.partnerId));
  const preferred = kept.reduce((last, r, i) => (r.isPreferred ? i : last), -1);
  return kept.map((r, i) => ({ partnerId: r.partnerId!, vendorItemCode: r.vendorItemCode.trim() || null, isPreferred: i === preferred, leadTimeDays: r.leadTimeDays }));
}

/**
 * An item's approved vendors (P9): their own code for it, the preferred one, the lead time, and the last purchase price each one charged
 * (P11 keeps it up to date; a purchase price is shown only with the purchase-price permission).
 */
@Component({
  selector: 'mk-inv-item-vendors',
  imports: [ReactiveFormsModule, TranslatePipe, MoneyPipe, DatePipe, SensitiveDirective, PartnerPicker, MkButton, MkIconButton, MkInput, MkNumberInput, MkSwitch, Field, EmptyState, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loading()) {
      <mk-skeleton height="140px" radius="18px" />
    } @else {
      <form class="vendors" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <p class="hint">{{ 'inventory.vendors.hint' | t }}</p>
        @if (form.controls.rows.length === 0) {
          <mk-empty-state [title]="'inventory.vendors.empty' | t" [actionLabel]="readonly() ? null : ('inventory.vendors.add' | t)" [compact]="true" (action)="add()" />
        }
        <ul class="rows" formArrayName="rows">
          @for (row of form.controls.rows.controls; track row; let i = $index) {
            <li class="row" [formGroupName]="i">
              <mk-field class="grow" [for]="'vendor-' + i" [label]="'inventory.vendors.vendor' | t" [control]="row.controls.partnerId" required>
                <mk-partner-picker [inputId]="'vendor-' + i" formControlName="partnerId" role="Vendor" [readonly]="readonly()" />
              </mk-field>
              <mk-field [for]="'vendor-code-' + i" [label]="'inventory.vendors.code' | t" [control]="row.controls.vendorItemCode">
                <input mkInput [id]="'vendor-code-' + i" formControlName="vendorItemCode" dir="ltr" [readonly]="readonly()" />
              </mk-field>
              <mk-field [for]="'vendor-lead-' + i" [label]="'inventory.vendors.leadTime' | t" [control]="row.controls.leadTimeDays">
                <mk-number-input [inputId]="'vendor-lead-' + i" formControlName="leadTimeDays" [min]="0" [max]="365" [readonly]="readonly()" />
              </mk-field>
              <mk-switch class="center" formControlName="isPreferred" [label]="'inventory.vendors.preferred' | t" />
              @if (last(row.controls.partnerId.value); as v) {
                <p class="last">
                  <ng-container *mkSensitive="SENSITIVE.viewPurchasePrice; of: v; field: 'lastPurchasePrice'">
                    @if (v.lastPurchasePrice !== null && v.lastPurchasePrice !== undefined) {
                      {{ 'inventory.vendors.lastPrice' | t }} <bdi dir="ltr" class="mk-num">{{ v.lastPurchasePrice | mkMoney: v.lastPurchaseCurrency ?? 'EGP' }}</bdi>
                    }
                  </ng-container>
                  @if (v.lastPurchaseDate) {
                    <span>· {{ v.lastPurchaseDate | mkDate }}</span>
                  }
                  @if (v.lastPurchaseSourceNumber) {
                    <bdi dir="ltr">· {{ v.lastPurchaseSourceNumber }}</bdi>
                  }
                </p>
              }
              @if (!readonly()) {
                <button type="button" mkIconButton [label]="'inventory.vendors.remove' | t" (click)="form.controls.rows.removeAt(i); form.controls.rows.markAsDirty()"><mk-icon name="trash" /></button>
              }
            </li>
          }
        </ul>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
        @if (!readonly()) {
          <div class="actions">
            @if (form.controls.rows.length) {
              <button type="button" mkButton="text" (click)="add()"><mk-icon name="plus" />{{ 'inventory.vendors.add' | t }}</button>
            }
            <button type="submit" mkButton="filled" [loading]="saving()" [disabled]="!form.dirty">{{ 'common.save' | t }}</button>
          </div>
        }
      </form>
    }
  `,
  styles: `
    .vendors { display: grid; gap: 12px; max-inline-size: 960px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .rows { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }
    .row { display: flex; flex-wrap: wrap; align-items: end; gap: 10px 14px; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .row { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .row mk-field { flex: 1 1 140px; }
    .row .grow { flex: 2 1 240px; }
    .center { align-self: center; }
    .last { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 6px; margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ItemVendors {
  private readonly api = inject(InventoryApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  protected readonly sensitive = inject(SensitiveFields);
  protected readonly SENSITIVE = SENSITIVE;

  readonly itemId = input.required<string>();
  readonly readonly = input(false, { transform: booleanAttribute });

  protected readonly vendors = signal<ItemVendorDto[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = new FormGroup({ rows: new FormArray<VendorRow>([]) });
  private readonly byPartner = computed(() => new Map(this.vendors().map((v) => [v.partnerId, v])));

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => void this.load(id));
    });
  }

  protected last(partnerId: string | null): ItemVendorDto | null {
    return partnerId ? (this.byPartner().get(partnerId) ?? null) : null;
  }

  private row(v?: ItemVendorDto): VendorRow {
    return new FormGroup({
      partnerId: new FormControl<string | null>(v?.partnerId ?? null, [Validators.required]),
      vendorItemCode: new FormControl(v?.vendorItemCode ?? '', { nonNullable: true, validators: [Validators.maxLength(60)] }),
      isPreferred: new FormControl(v?.isPreferred ?? false, { nonNullable: true }),
      leadTimeDays: new FormControl<number | null>(v?.leadTimeDays ?? null),
    });
  }

  private show(list: ItemVendorDto[]): void {
    this.vendors.set(list);
    const rows = this.form.controls.rows;
    rows.clear();
    for (const v of list) rows.push(this.row(v));
    if (this.readonly()) this.form.disable();
    this.form.markAsPristine();
  }

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.show(await this.api.itemVendors(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected add(): void {
    this.form.controls.rows.push(this.row());
    this.form.controls.rows.markAsDirty();
    const at = this.form.controls.rows.length - 1;
    setTimeout(() => document.getElementById(`vendor-${at}`)?.focus());
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const body = vendorsBody(this.form.controls.rows.getRawValue());
    // The last price is the purchasing module's; the stored one is kept.
    const sent = body.map((b) => ({ ...b, lastPurchasePrice: null, lastPurchaseCurrency: null }));
    this.saving.set(true);
    this.error.set(null);
    try {
      this.show(await this.api.saveItemVendors(this.itemId(), sent));
      this.notify.success('inventory.vendors.saved');
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
