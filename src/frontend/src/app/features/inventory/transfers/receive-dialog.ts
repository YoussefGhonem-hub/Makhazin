import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { InventoryTransferDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { displayNumber } from '../../../shared/document/lifecycle';
import { LocationPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkChip } from '../../../shared/ui/chip';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkSwitch } from '../../../shared/ui/switch';
import { InvNames } from '../shared/inv-names';
import { ScanBox, ScanFeedback } from '../shared/scan-box';
import { ReceiveRow, receiveBody, receiveRows, receiveScan } from './transfer-lines';

/**
 * Receives an in-transit transfer at its destination: everything is proposed, or counted from zero by scanning (cartons, batches and
 * serials resolve to their line); part of it may come now and the rest later. The closing receipt says nothing more will come.
 */
@Component({
  selector: 'mk-inv-receive-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkNumberInput, MkSwitch, MkChip, Field, Icon, LocationPicker, ScanBox],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'inventory.transfers.receiveTitle' | t: { number: number() }" width="46rem" [dismissable]="!saving()">
      <form id="mk-inv-receive" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <div class="head">
          <mk-field for="rcv-date" [label]="'inventory.fields.date' | t" [control]="form.controls.date" required>
            <mk-date-picker inputId="rcv-date" formControlName="date" [clearable]="false" [min]="transfer().documentDate" />
          </mk-field>
          <div class="modes">
            <button type="button" mkButton="outlined" size="sm" (click)="fill(false)">{{ 'inventory.transfers.receiveAll' | t }}</button>
            <button type="button" mkButton="outlined" size="sm" (click)="fill(true)">{{ 'inventory.transfers.countFromZero' | t }}</button>
          </div>
        </div>
        <mk-inv-scan-box inputId="rcv-scan" [label]="'inventory.scan.receive' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="onScan($event)" />
        <ul class="rows">
          @for (row of rows(); track row.line.id; let i = $index) {
            <li class="row" [class.done]="(row.quantity ?? 0) >= row.inTransit">
              <div class="what">
                <span class="name" dir="auto">{{ names.itemName(row.line.itemId) }}</span>
                <span class="meta">
                  <bdi dir="ltr">{{ names.itemCode(row.line.itemId) }}</bdi>
                  @for (batch of row.batches; track batch) {
                    <bdi dir="ltr" class="batch">{{ batch }}</bdi>
                  }
                </span>
                <span class="meta">{{ 'inventory.transfers.onWay' | t }} <bdi dir="ltr" class="mk-num">{{ row.inTransit | mkQty }}</bdi> {{ names.unitName(row.line.itemId, row.line.unitId) }}</span>
              </div>
              <div class="how">
                @if (row.waitingSerials.length) {
                  <div class="chips" role="group" [attr.aria-label]="'inventory.tracking.serials' | t">
                    @for (serial of row.waitingSerials; track serial) {
                      <mk-chip selectable [selected]="row.serials.includes(serial)" (selectedChange)="toggleSerial(i, serial, $event)"><bdi dir="ltr">{{ serial }}</bdi></mk-chip>
                    }
                  </div>
                } @else {
                  <mk-number-input [value]="row.quantity" (valueChange)="setQuantity(i, $event)" [min]="0" [max]="row.inTransit" [fractionDigits]="6" showButtons [ariaLabel]="('inventory.transfers.receiveNow' | t) + ': ' + names.itemCode(row.line.itemId)" />
                }
                @if (toBins()) {
                  <mk-location-picker [value]="row.toLocationId" (valueChange)="setLocation(i, $event)" [warehouseId]="transfer().toWarehouseId" [kinds]="['Default', 'Bin']" [ariaLabel]="'inventory.transfers.toBin' | t" />
                }
              </div>
            </li>
          }
        </ul>
        <mk-switch formControlName="close" [label]="'inventory.transfers.close' | t" />
        @if (form.controls.close.value && shortage() > 0) {
          <p class="note" role="status"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'inventory.transfers.closeHint' | t }}</p>
        }
        <mk-field for="rcv-notes" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
          <textarea mkInput autosize id="rcv-notes" formControlName="notes" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-receive" mkButton="filled" [loading]="saving()" [disabled]="!anything()"><mk-icon name="package-check" />{{ 'inventory.transfers.receive' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .head { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
    .head > mk-field { flex: 1 1 200px; }
    .modes { display: flex; gap: 8px; flex-wrap: wrap; }
    .rows { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 10px 14px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    .row.done { border-color: var(--mk-primary); }
    .what { display: grid; gap: 2px; flex: 1 1 220px; min-inline-size: 0; }
    .name { font: var(--mk-title-s); }
    .meta { display: flex; flex-wrap: wrap; gap: 6px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .batch { padding-inline: 6px; border-radius: 999px; background: var(--mk-surface-container-high); }
    .how { display: grid; gap: 8px; flex: 0 1 260px; min-inline-size: 0; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .note { display: flex; align-items: center; gap: 8px; margin: 0; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ReceiveDialog {
  private readonly api = inject(InventoryApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  protected readonly names = inject(InvNames);

  readonly visible = model(false);
  readonly transfer = input.required<InventoryTransferDto>();
  readonly received = output<InventoryTransferDto>();

  protected readonly rows = signal<ReceiveRow[]>([]);
  protected readonly saving = signal(false);
  protected readonly scanning = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  private scans = 0;
  protected readonly form = inject(FormBuilder).nonNullable.group({ date: [todayIso(), Validators.required], close: [false], notes: ['', Validators.maxLength(500)] });

  protected readonly number = computed(() => displayNumber(this.transfer()));
  protected readonly toBins = computed(() => this.names.warehouse(this.transfer().toWarehouseId)?.usesBins ?? false);
  protected readonly shortage = computed(() => this.rows().reduce((sum, r) => sum + Math.max(r.inTransit - (r.quantity ?? 0), 0), 0));
  private readonly closing = signal(false);
  protected readonly anything = computed(() => this.closing() || this.rows().some((r) => (r.quantity ?? 0) > 0));

  constructor() {
    this.form.controls.close.valueChanges.subscribe((v) => this.closing.set(v));
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.error.set(null);
        this.feedback.set(null);
        const today = todayIso();
        this.form.reset({ date: today < this.transfer().documentDate ? this.transfer().documentDate : today, close: false, notes: '' });
        this.fill(false);
      });
    });
  }

  protected fill(empty: boolean): void {
    this.rows.set(receiveRows(this.transfer(), (id) => this.names.item(id), empty));
  }

  private change(i: number, row: Partial<ReceiveRow>): void {
    this.rows.update((list) => list.map((r, n) => (n === i ? { ...r, ...row } : r)));
  }

  protected setQuantity(i: number, quantity: number | null): void {
    this.change(i, { quantity });
  }

  protected setLocation(i: number, toLocationId: string | null): void {
    this.change(i, { toLocationId });
  }

  protected toggleSerial(i: number, serial: string, on: boolean): void {
    const row = this.rows()[i];
    const serials = on ? [...new Set([...row.serials, serial])] : row.serials.filter((s) => s !== serial);
    this.change(i, { serials, quantity: serials.length });
  }

  protected async onScan(code: string): Promise<void> {
    this.scanning.set(true);
    try {
      const scan = await this.api.scanTransfer(this.transfer().id, code);
      const i = this.rows().findIndex((r) => r.line.id === scan.lineId);
      if (i < 0) {
        this.feedback.set({ tone: 'error', id: ++this.scans, text: this.i18n.t('inventory.transfers.nothingLeft', { item: scan.itemCode }) });
        return;
      }
      const before = this.rows()[i];
      const after = receiveScan(before, scan.quantity, scan.serialNumber);
      this.change(i, after);
      this.feedback.set(
        after.quantity === before.quantity
          ? { tone: 'error', id: ++this.scans, text: this.i18n.t('inventory.transfers.nothingLeft', { item: scan.itemCode }) }
          : { tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.scan.counted', { item: scan.itemCode, quantity: after.quantity ?? 0, total: after.inTransit }) },
      );
    } catch (failure) {
      this.feedback.set({ tone: 'error', id: ++this.scans, text: this.errors.describe(failure) });
    } finally {
      this.scanning.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (this.form.invalid || !this.anything()) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const saved = await this.api.receiveTransfer(this.transfer().id, receiveBody(this.rows(), v.date, v.close, v.notes));
      this.notify.success('inventory.transfers.receivedDone', { number: this.number() });
      this.visible.set(false);
      this.received.emit(saved);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
