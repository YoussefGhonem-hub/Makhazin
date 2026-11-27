import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { SalesApi } from '../../../core/api/api-sales';
import type { SalesDocumentDto } from '../../../core/api/api-sales.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkRadioGroup, type RadioOption } from '../../../shared/ui/radio';

/** The customer's answer taken by phone or email (ADR 0014 §7, source `user`): accepted or rejected, by whom, with a comment. */
@Component({
  selector: 'mk-quotation-response-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkRadioGroup, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'sales.quotations.recordAnswer' | t" width="32rem">
      <form id="mk-qt-answer" class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <mk-radio-group formControlName="accepted" appearance="segmented" [options]="options()" [ariaLabel]="'sales.quotations.answer' | t" />
        <mk-field for="qt-name" [label]="'sales.quotations.answeredBy' | t" [control]="form.controls.name" required>
          <input mkInput id="qt-name" formControlName="name" autocomplete="name" dir="auto" />
        </mk-field>
        <mk-field for="qt-comment" [label]="'sales.quotations.comment' | t" [control]="form.controls.comment">
          <textarea mkInput autosize id="qt-comment" formControlName="comment" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-qt-answer" mkButton="filled" [loading]="busy()">{{ 'sales.quotations.saveAnswer' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 12px; }
    .error { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class QuotationResponseDialog {
  private readonly api = inject(SalesApi);
  private readonly errors = inject(ErrorMessages);

  readonly visible = model(false);
  readonly quotationId = input.required<string>();
  readonly saved = output<SalesDocumentDto>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly i18n = inject(I18n);
  protected readonly options = computed<RadioOption<boolean>[]>(() => {
    this.i18n.locale();
    return [
      { value: true, label: this.i18n.t('sales.quotations.accepted'), icon: 'check' },
      { value: false, label: this.i18n.t('sales.quotations.rejected'), icon: 'times' },
    ];
  });
  protected readonly form = inject(FormBuilder).nonNullable.group({
    accepted: [true],
    name: ['', [Validators.required, Validators.maxLength(120)]],
    comment: ['', Validators.maxLength(1000)],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.form.reset({ accepted: true, name: '', comment: '' });
        this.error.set(null);
      });
    });
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.busy.set(true);
    this.error.set(null);
    try {
      const doc = await this.api.recordResponse(this.quotationId(), { accepted: v.accepted, name: v.name.trim(), comment: v.comment.trim() || null });
      this.visible.set(false);
      this.saved.emit(doc);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}

/** One open line of a released order, for closing short. */
export interface ClosableLine {
  id: string;
  lineNo: number;
  label: string;
}

/**
 * Close the rest of a released order (ADR 0014 §8): what was not delivered of the chosen lines (all by default) is closed short, with who,
 * when and why, and its reservation is released.
 */
@Component({
  selector: 'mk-close-order-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkCheckbox, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'sales.orders.closeTitle' | t" width="34rem">
      <form id="mk-so-close" class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <p class="hint">{{ 'sales.orders.closeText' | t }}</p>
        @if (lines().length > 1) {
          <fieldset>
            <legend>{{ 'sales.orders.closeLines' | t }}</legend>
            @for (line of lines(); track line.id) {
              <mk-checkbox [value]="chosen().includes(line.id)" (valueChange)="toggle(line.id, $event)" [label]="line.lineNo + ' · ' + line.label" />
            }
          </fieldset>
        }
        <mk-field for="so-close-reason" [label]="'sales.orders.closeReason' | t" [control]="form.controls.reason" required>
          <textarea mkInput autosize id="so-close-reason" formControlName="reason" rows="2" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-so-close" mkButton="danger" [loading]="busy()" [disabled]="!chosen().length">{{ 'sales.orders.close' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 12px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    fieldset { display: grid; gap: 6px; margin: 0; padding: 0; border: 0; }
    legend { font: var(--mk-label-l); margin-block-end: 6px; }
    .error { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class CloseOrderDialog {
  private readonly api = inject(SalesApi);
  private readonly errors = inject(ErrorMessages);

  readonly visible = model(false);
  readonly orderId = input.required<string>();
  readonly lines = input<readonly ClosableLine[]>([]);
  readonly closed = output<SalesDocumentDto>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly chosen = signal<string[]>([]);
  protected readonly form = inject(FormBuilder).nonNullable.group({ reason: ['', [Validators.required, Validators.maxLength(500)]] });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const ids = this.lines().map((l) => l.id);
      untracked(() => {
        this.chosen.set(ids);
        this.form.reset({ reason: '' });
        this.error.set(null);
      });
    });
  }

  protected toggle(id: string, on: boolean): void {
    this.chosen.update((list) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id)));
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const all = this.chosen().length === this.lines().length;
    this.busy.set(true);
    this.error.set(null);
    try {
      const doc = await this.api.closeOrder(this.orderId(), { reason: this.form.getRawValue().reason.trim(), lineIds: all ? null : this.chosen() });
      this.visible.set(false);
      this.closed.emit(doc);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
