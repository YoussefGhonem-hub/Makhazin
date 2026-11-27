import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { RemainingRequestLine, TransferRequestDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Skeleton } from '../../../shared/ui/skeleton';
import { InvNames } from '../shared/inv-names';
import { fromBase } from '../shared/tracking';

/** What is left of a request's lines to transfer, in each line's unit: only lines with something left, the whole of it proposed. Pure. */
export function proposedLines(rows: readonly { line: RemainingRequestLine; left: number; quantity: number | null }[]): { requestLineId: string; quantity: number }[] {
  return rows.filter((r) => (r.quantity ?? 0) > 0).map((r) => ({ requestLineId: r.line.requestLineId, quantity: Math.min(r.quantity ?? 0, r.left) }));
}

/** Copy From: a transfer draft of the supplying warehouse from a released request, up to what is left of each line. */
@Component({
  selector: 'mk-inv-create-transfer-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkNumberInput, Field, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'inventory.requests.copyTitle' | t: { number: number() }" width="42rem">
      <form id="mk-inv-copy" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <mk-field for="copy-date" [label]="'inventory.fields.date' | t" [control]="form.controls.documentDate" required>
          <mk-date-picker inputId="copy-date" formControlName="documentDate" [clearable]="false" />
        </mk-field>
        @if (loading()) {
          <mk-skeleton height="120px" radius="14px" />
        } @else if (rows().length === 0) {
          <p class="empty">{{ 'inventory.requests.nothingLeft' | t }}</p>
        } @else {
          <div class="scroll">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ 'lines.item' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.requests.asked' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.requests.transferred' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.requests.remaining' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.requests.now' | t }}</th>
                </tr>
              </thead>
              <tbody formArrayName="lines">
                @for (row of rows(); track row.line.requestLineId; let i = $index) {
                  <tr>
                    <td><bdi dir="ltr">{{ names.itemCode(row.line.itemId) }}</bdi> · <span dir="auto">{{ names.itemName(row.line.itemId) }}</span></td>
                    <td class="num"><bdi dir="ltr">{{ row.asked | mkQty }}</bdi> {{ names.unitName(row.line.itemId, row.line.unitId) }}</td>
                    <td class="num"><bdi dir="ltr">{{ row.taken | mkQty }}</bdi></td>
                    <td class="num"><bdi dir="ltr">{{ row.left | mkQty }}</bdi></td>
                    <td class="num now"><mk-number-input [formControlName]="i" [min]="0" [max]="row.left" [fractionDigits]="6" [ariaLabel]="('inventory.requests.now' | t) + ': ' + names.itemCode(row.line.itemId)" /></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-copy" mkButton="filled" [loading]="saving()" [disabled]="!anything()">{{ 'inventory.requests.createTransfer' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .scroll { overflow-x: auto; }
    .table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .now { inline-size: 130px; }
    .empty { margin: 0; color: var(--mk-on-surface-variant); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CreateTransferDialog {
  private readonly api = inject(InventoryApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  protected readonly names = inject(InvNames);

  readonly visible = model(false);
  readonly request = input.required<TransferRequestDto>();
  readonly created = output<string>();

  protected readonly rows = signal<{ line: RemainingRequestLine; asked: number; taken: number; left: number }[]>([]);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = new FormGroup({
    documentDate: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    lines: new FormArray<FormControl<number | null>>([]),
  });
  private readonly tick = signal(0);
  protected readonly number = computed(() => displayNumber(this.request()));
  protected readonly anything = computed(() => {
    this.tick();
    return this.form.controls.lines.getRawValue().some((q) => (q ?? 0) > 0);
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      if (this.visible()) untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const lines = await this.api.remainingOfRequest(this.request().id);
      await this.names.loadItems(lines.map((l) => l.itemId));
      const rows = lines
        .filter((l) => l.remaining > 0)
        .map((line) => {
          const item = this.names.item(line.itemId);
          return { line, asked: fromBase(item, line.unitId, line.quantity), taken: fromBase(item, line.unitId, line.transferred), left: fromBase(item, line.unitId, line.remaining) };
        });
      this.rows.set(rows);
      const array = this.form.controls.lines;
      array.clear();
      for (const row of rows) array.push(new FormControl<number | null>(row.left, [Validators.min(0), Validators.max(row.left)]));
      this.form.controls.documentDate.setValue(todayIso());
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected async create(): Promise<void> {
    if (this.form.invalid || !this.anything()) {
      this.form.markAllAsTouched();
      return;
    }
    const quantities = this.form.controls.lines.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const made = await this.api.transferFromRequest(this.request().id, {
        documentDate: this.form.getRawValue().documentDate,
        lines: proposedLines(this.rows().map((r, i) => ({ ...r, quantity: quantities[i] }))),
      });
      this.notify.success('inventory.requests.transferMade', { number: made.draftReference });
      this.visible.set(false);
      this.created.emit(made.id);
    } catch (failure) {
      // Someone else took some in the meantime: show what is left now.
      if (ApiError.from(failure).code === 'QUANTITY_EXCEEDS_REMAINING') await this.load();
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
