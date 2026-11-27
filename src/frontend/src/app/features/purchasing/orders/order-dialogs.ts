import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { OrderDto } from '../../../core/api/api-purchasing.types';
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
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { MkQuantity } from '../shared/pu-format';
import { PuNames } from '../shared/pu-names';
import { todayIso } from '../shared/pu-document';

/** The order lines that still expect goods or a bill (what "close the rest" can release). */
export function openOrderLines(order: OrderDto): OrderDto['lines'] {
  return order.lines.filter((l) => l.progress.remaining > 0);
}

/**
 * "Close the rest" of a released order (ADR 0013 §2: a closure per line — who, when, why): what was
 * still expected is released from the stock's expected receipts. All open lines, or the chosen ones.
 */
@Component({
  selector: 'mk-pu-close-order-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.order.close.title' | t: { number: number() }" width="34rem">
      <form id="pu-close-order" class="form" [formGroup]="form" (ngSubmit)="close()" novalidate>
        <p class="hint">{{ 'purchasing.order.close.hint' | t }}</p>
        <mk-field for="pu-close-lines" [label]="'purchasing.order.close.lines' | t" [hint]="'purchasing.order.close.linesHint' | t">
          <mk-select inputId="pu-close-lines" formControlName="lineIds" multiple [options]="lineOptions()" [placeholder]="'purchasing.order.close.allLines' | t" />
        </mk-field>
        <mk-field for="pu-close-reason" [label]="'document.reason' | t" [control]="form.controls.reason" required>
          <textarea mkInput autosize id="pu-close-reason" formControlName="reason" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-close-order" mkButton="danger" [loading]="saving()"><mk-icon name="ban" />{{ 'purchasing.order.close.action' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CloseOrderDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly names = inject(PuNames);
  private readonly quantity = inject(MkQuantity);

  readonly visible = model(false);
  readonly order = input.required<OrderDto>();
  readonly closed = output<OrderDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly number = computed(() => displayNumber(this.order()));
  protected readonly lineOptions = computed<SelectOption<string>[]>(() =>
    openOrderLines(this.order()).map((l) => ({
      value: l.id,
      label: `${l.lineNo}. ${l.itemId ? this.names.item(l.itemId) : (l.description ?? '')}`,
      hint: this.quantity.format(l.progress.remaining),
    })),
  );
  protected readonly form = inject(FormBuilder).nonNullable.group({ lineIds: [[] as string[]], reason: ['', [Validators.required, Validators.maxLength(500)]] });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.form.reset({ lineIds: [], reason: '' });
        this.error.set(null);
      });
    });
  }

  protected async close(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const order = await this.api.closeOrder(this.order().id, { reason: v.reason.trim(), lineIds: v.lineIds.length ? v.lineIds : null });
      this.notify.success('purchasing.order.close.done', { number: this.number() });
      this.visible.set(false);
      this.closed.emit(order);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}

/** The vendor's confirmation of the delivery date, recorded on the order (it never changes the released order). */
@Component({
  selector: 'mk-pu-confirm-order-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkDatePicker, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.order.confirm.title' | t" width="30rem">
      <form id="pu-confirm-order" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <p class="hint">{{ 'purchasing.order.confirm.hint' | t }}</p>
        <mk-field for="pu-confirm-date" [label]="'purchasing.order.confirm.date' | t" [control]="form.controls.confirmedDeliveryDate" required>
          <mk-date-picker inputId="pu-confirm-date" formControlName="confirmedDeliveryDate" [clearable]="false" />
        </mk-field>
        <mk-field for="pu-confirm-ref" [label]="'purchasing.fields.vendorReference' | t">
          <input mkInput id="pu-confirm-ref" formControlName="vendorReference" dir="auto" />
        </mk-field>
        <mk-field for="pu-confirm-notes" [label]="'purchasing.fields.notes' | t">
          <textarea mkInput autosize id="pu-confirm-notes" formControlName="notes" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-confirm-order" mkButton="filled" [loading]="saving()"><mk-icon name="calendar-check" />{{ 'purchasing.order.confirm.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ConfirmOrderDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly order = input.required<OrderDto>();
  readonly saved = output<OrderDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    confirmedDeliveryDate: [todayIso(), Validators.required],
    vendorReference: ['', Validators.maxLength(100)],
    notes: ['', Validators.maxLength(500)],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const o = this.order();
        this.form.reset({ confirmedDeliveryDate: o.expectedDate ?? todayIso(), vendorReference: o.vendorReference ?? '', notes: '' });
        this.error.set(null);
      });
    });
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const order = await this.api.confirmOrder(this.order().id, { confirmedDeliveryDate: v.confirmedDeliveryDate, vendorReference: v.vendorReference.trim() || null, notes: v.notes.trim() || null });
      this.notify.success('purchasing.order.confirm.done');
      this.visible.set(false);
      this.saved.emit(order);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
