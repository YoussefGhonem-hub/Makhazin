import { ChangeDetectionStrategy, Component, computed, effect, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import type { ReceiptLotBody } from '../../../core/api/api-purchasing.types';
import type { ItemTracking } from '../../../core/api/api-inventory.types';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { lotsMatch, splitSerials } from './receipt-lots';

type LotForm = FormGroup<{
  batchNumber: FormControl<string>;
  productionDate: FormControl<string | null>;
  expiryDate: FormControl<string | null>;
  quantity: FormControl<number | null>;
  serials: FormControl<string>;
}>;

const lotForm = (l: Partial<ReceiptLotBody> = {}): LotForm =>
  new FormGroup({
    batchNumber: new FormControl(l.batchNumber ?? '', { nonNullable: true, validators: [Validators.maxLength(60)] }),
    productionDate: new FormControl<string | null>(l.productionDate ?? null),
    expiryDate: new FormControl<string | null>(l.expiryDate ?? null),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.required, Validators.min(0)]),
    serials: new FormControl((l.serialNumbers ?? []).join('\n'), { nonNullable: true }),
  });

/**
 * The batches, expiry dates and serial numbers of one receipt line (SPEC §6 step 4: "مع التشغيلات
 * والصلاحية"), checked against the item's tracking by the server. The lots add up to the line's
 * quantity; serial numbers are one per line of the box.
 */
@Component({
  selector: 'mk-pu-lots-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkIconButton, MkDatePicker, MkInput, MkNumberInput, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" kind="drawer" [header]="'purchasing.receipt.lots.title' | t: { item: itemName() }" width="40rem">
      <form id="pu-lots" class="form" (ngSubmit)="done()" novalidate>
        <p class="hint">{{ 'purchasing.receipt.lots.hint' | t: { quantity: (quantity() | mkQty) } }}</p>
        @for (lot of lots.controls; track lot; let i = $index) {
          <fieldset class="lot" [formGroup]="lot">
            <legend>{{ 'purchasing.receipt.lots.lot' | t: { n: i + 1 } }}</legend>
            <label>
              <span>{{ 'purchasing.receipt.lots.batch' | t }}</span>
              <input mkInput formControlName="batchNumber" dir="ltr" autocomplete="off" />
            </label>
            <label>
              <span>{{ 'lines.quantity' | t }}</span>
              <mk-number-input formControlName="quantity" [min]="0" [fractionDigits]="6" [ariaLabel]="('lines.quantity' | t) + ' ' + (i + 1)" />
            </label>
            <label>
              <span>{{ 'purchasing.receipt.lots.production' | t }}</span>
              <mk-date-picker formControlName="productionDate" [ariaLabel]="('purchasing.receipt.lots.production' | t) + ' ' + (i + 1)" />
            </label>
            @if (hasExpiry()) {
              <label>
                <span>{{ 'purchasing.receipt.lots.expiry' | t }}</span>
                <mk-date-picker formControlName="expiryDate" [ariaLabel]="('purchasing.receipt.lots.expiry' | t) + ' ' + (i + 1)" />
              </label>
            }
            @if (tracking() === 'Serial') {
              <label class="wide">
                <span>{{ 'purchasing.receipt.lots.serials' | t }}</span>
                <textarea mkInput autosize formControlName="serials" rows="2" dir="ltr"></textarea>
              </label>
            }
            <button type="button" mkIconButton class="remove" [label]="'purchasing.receipt.lots.remove' | t: { n: i + 1 }" (click)="remove(i)"><mk-icon name="trash" /></button>
          </fieldset>
        }
        <button type="button" mkButton="tonal" size="sm" (click)="add()"><mk-icon name="plus" />{{ 'purchasing.receipt.lots.add' | t }}</button>
        @if (!matches()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'purchasing.receipt.lots.mismatch' | t: { sum: (sum() | mkQty), quantity: (quantity() | mkQty) } }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-lots" mkButton="filled" [disabled]="readonly()">{{ 'common.done' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 12px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .lot { position: relative; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 0; padding-block: 12px; padding-inline: 12px 48px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    legend { padding-inline: 4px; font: var(--mk-label-l); }
    label { display: grid; gap: 4px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .wide { grid-column: 1 / -1; }
    .remove { position: absolute; inset-block-start: 8px; inset-inline-end: 8px; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class LotsDialog {
  readonly visible = model(false);
  readonly itemName = input('');
  readonly tracking = input<ItemTracking>('Batch');
  readonly hasExpiry = input(false);
  readonly quantity = input<number | null>(null);
  readonly value = input<readonly ReceiptLotBody[]>([]);
  readonly readonly = input(false);
  /** The lots typed (an empty list: no lots). */
  readonly changed = output<ReceiptLotBody[]>();

  protected readonly lots = new FormArray<LotForm>([]);
  private readonly tick = signal(0);
  protected readonly sum = computed(() => {
    this.tick();
    return this.lots.getRawValue().reduce((s, l) => s + (l.quantity ?? 0), 0);
  });
  protected readonly matches = computed(() => {
    this.tick();
    return lotsMatch(this.quantity(), this.result());
  });

  constructor() {
    this.lots.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.lots.clear({ emitEvent: false });
        const given = this.value();
        for (const l of given.length ? given : [{ quantity: this.quantity() ?? 0 }]) this.lots.push(lotForm(l), { emitEvent: false });
        if (this.readonly()) this.lots.disable({ emitEvent: false });
        else this.lots.enable({ emitEvent: false });
        this.tick.update((n) => n + 1);
      });
    });
  }

  private result(): ReceiptLotBody[] {
    return this.lots
      .getRawValue()
      .filter((l) => (l.quantity ?? 0) > 0)
      .map((l) => {
        const serials = splitSerials(l.serials);
        return {
          quantity: l.quantity ?? 0,
          batchNumber: l.batchNumber.trim() || null,
          productionDate: l.productionDate,
          expiryDate: l.expiryDate,
          serialNumbers: serials.length ? serials : null,
        };
      });
  }

  protected add(): void {
    const left = Math.max((this.quantity() ?? 0) - this.sum(), 0);
    this.lots.push(lotForm({ quantity: left }));
  }

  protected remove(index: number): void {
    this.lots.removeAt(index);
  }

  protected done(): void {
    if (this.readonly()) return;
    this.lots.markAllAsTouched();
    if (this.lots.invalid || !this.matches()) return;
    this.changed.emit(this.result());
    this.visible.set(false);
  }
}
