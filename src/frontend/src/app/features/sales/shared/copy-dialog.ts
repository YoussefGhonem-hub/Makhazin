import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { WarehousePicker } from '../../../shared/pickers/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkSwitch } from '../../../shared/ui/switch';
import { todayIso } from './sales-rules';

/** One source line offered for copying: what remains of it in its own unit. */
export interface CopySourceLine {
  lineId: string;
  lineNo: number;
  label: string;
  unit: string;
  /** What remains, in the line's unit. */
  remaining: number;
}

export type CopyField = 'warehouse' | 'expectedDate' | 'dueDate' | 'shipping' | 'inspection' | 'reason';

/** What the dialog gives back: the header fields asked for and the lines with their quantities (all of what remains by default). */
export interface CopyResult {
  documentDate: string;
  warehouseId: string | null;
  expectedDate: string | null;
  dueDate: string | null;
  shippingAddress: string | null;
  carrier: string | null;
  toInspection: boolean | null;
  reason: string | null;
  lines: { lineId: string; quantity: number }[] | null;
}

type LineRow = FormGroup<{ take: FormControl<boolean>; quantity: FormControl<number | null> }>;

/**
 * Copy From (ADR 0003, ADR 0014): a quotation into an order, an order into a delivery or an invoice, an invoice into a return. The user
 * picks the date and what the target needs (warehouse, dates, inspection), and per line whether and how much of what remains to take; the
 * server checks it again (SA_QUANTITY_EXCEEDS_REMAINING, SA_NOTHING_REMAINING) and answers the new draft.
 */
@Component({
  selector: 'mk-sales-copy-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkInput, MkNumberInput, MkCheckbox, MkSwitch, Field, Icon, WarehousePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="title()" width="44rem">
      <form id="mk-sales-copy" class="copy" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (hint()) {
          <p class="hint">{{ hint() }}</p>
        }
        <div class="fields">
          <mk-field for="copy-date" [label]="'sales.doc.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="copy-date" formControlName="documentDate" [clearable]="false" />
          </mk-field>
          @if (has('warehouse')) {
            <mk-field for="copy-warehouse" [label]="'sales.doc.warehouse' | t" [control]="form.controls.warehouseId">
              <mk-warehouse-picker inputId="copy-warehouse" formControlName="warehouseId" [companyId]="companyId()" [branchId]="branchId()" />
            </mk-field>
          }
          @if (has('expectedDate')) {
            <mk-field for="copy-expected" [label]="'sales.doc.expectedDate' | t" [control]="form.controls.expectedDate">
              <mk-date-picker inputId="copy-expected" formControlName="expectedDate" />
            </mk-field>
          }
          @if (has('dueDate')) {
            <mk-field for="copy-due" [label]="'sales.doc.dueDate' | t" [control]="form.controls.dueDate">
              <mk-date-picker inputId="copy-due" formControlName="dueDate" />
            </mk-field>
          }
          @if (has('shipping')) {
            <mk-field for="copy-address" [label]="'sales.delivery.address' | t" [control]="form.controls.shippingAddress">
              <input mkInput id="copy-address" formControlName="shippingAddress" dir="auto" />
            </mk-field>
            <mk-field for="copy-carrier" [label]="'sales.delivery.carrier' | t" [control]="form.controls.carrier">
              <input mkInput id="copy-carrier" formControlName="carrier" dir="auto" />
            </mk-field>
          }
          @if (has('reason')) {
            <mk-field for="copy-reason" class="wide" [label]="'sales.returns.reason' | t" [control]="form.controls.reason">
              <input mkInput id="copy-reason" formControlName="reason" dir="auto" />
            </mk-field>
          }
          @if (has('inspection')) {
            <div class="wide"><mk-switch formControlName="toInspection" [label]="'sales.returns.toInspection' | t" /></div>
          }
        </div>

        @if (lines().length) {
          <table class="lines">
            <thead>
              <tr>
                <th scope="col" class="check"><span class="mk-visually-hidden">{{ 'sales.copy.take' | t }}</span></th>
                <th scope="col">{{ 'lines.item' | t }}</th>
                <th scope="col" class="num">{{ 'sales.copy.remaining' | t }}</th>
                <th scope="col" class="num">{{ 'lines.quantity' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (row of rows.controls; track lines()[$index].lineId; let i = $index) {
                <tr [formGroup]="row">
                  <td class="check"><mk-checkbox formControlName="take" [ariaLabel]="lines()[i].label" /></td>
                  <td><span class="no"><bdi dir="ltr">{{ lines()[i].lineNo }}</bdi></span> {{ lines()[i].label }}</td>
                  <td class="num"><bdi dir="ltr">{{ lines()[i].remaining | mkQty }}</bdi> {{ lines()[i].unit }}</td>
                  <td class="num qty">
                    <mk-number-input formControlName="quantity" [min]="0" [max]="lines()[i].remaining" [fractionDigits]="6" [ariaLabel]="('lines.quantity' | t) + ' ' + lines()[i].lineNo" />
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-sales-copy" mkButton="filled" [loading]="busy()" [disabled]="!anyTaken()"><mk-icon name="copy-plus" />{{ action() }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .copy { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); gap: 12px 16px; }
    .wide { grid-column: 1 / -1; }
    .lines { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { text-align: start; font: var(--mk-label-m); color: var(--mk-on-surface-variant); padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: middle; }
    .num { text-align: end; white-space: nowrap; }
    .qty { inline-size: 140px; }
    .check { inline-size: 40px; }
    .no { color: var(--mk-on-surface-variant); }
    .error { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class SalesCopyDialog {
  private readonly errors = inject(ErrorMessages);

  readonly visible = model(false);
  readonly title = input.required<string>();
  readonly action = input.required<string>();
  readonly hint = input<string | null>(null);
  readonly fields = input<readonly CopyField[]>([]);
  readonly lines = input<readonly CopySourceLine[]>([]);
  readonly companyId = input<string | null>(null);
  readonly branchId = input<string | null>(null);
  readonly defaults = input<Partial<CopyResult>>({});
  /** Creates the draft; resolves to an error message, or null when done. */
  readonly run = input.required<(result: CopyResult) => Promise<unknown>>();
  readonly done = output<void>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = new FormArray<LineRow>([]);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    warehouseId: new FormControl<string | null>(null),
    expectedDate: new FormControl<string | null>(null),
    dueDate: new FormControl<string | null>(null),
    shippingAddress: [''],
    carrier: [''],
    toInspection: [false],
    reason: [''],
  });
  private readonly tick = signal(0);
  protected readonly anyTaken = computed(() => {
    this.tick();
    return !this.lines().length || this.rows.controls.some((r) => r.controls.take.value && (r.controls.quantity.value ?? 0) > 0);
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const lines = this.lines();
      const defaults = this.defaults();
      untracked(() => this.reset(lines, defaults));
    });
    this.rows.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  protected has(field: CopyField): boolean {
    return this.fields().includes(field);
  }

  private reset(lines: readonly CopySourceLine[], defaults: Partial<CopyResult>): void {
    this.error.set(null);
    this.form.reset({
      documentDate: defaults.documentDate ?? todayIso(),
      warehouseId: defaults.warehouseId ?? null,
      expectedDate: defaults.expectedDate ?? null,
      dueDate: defaults.dueDate ?? null,
      shippingAddress: defaults.shippingAddress ?? '',
      carrier: defaults.carrier ?? '',
      toInspection: defaults.toInspection ?? false,
      reason: defaults.reason ?? '',
    });
    this.rows.clear();
    for (const line of lines) {
      const row: LineRow = new FormGroup({
        take: new FormControl(line.remaining > 0, { nonNullable: true }),
        quantity: new FormControl<number | null>(line.remaining, [Validators.min(0), Validators.max(line.remaining)]),
      });
      row.controls.take.valueChanges.subscribe((take) => row.controls.quantity.setValue(take ? line.remaining : 0, { emitEvent: true }));
      this.rows.push(row);
    }
    this.tick.update((n) => n + 1);
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid || this.rows.invalid) {
      this.form.markAllAsTouched();
      this.rows.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const lines = this.lines();
    const picked = this.rows.controls
      .map((r, i) => ({ lineId: lines[i].lineId, quantity: r.controls.take.value ? (r.controls.quantity.value ?? 0) : 0, all: lines[i].remaining }))
      .filter((l) => l.quantity > 0);
    // Everything that remains: let the server copy it all (no line list), so a line it adds meanwhile is not missed.
    const everything = lines.length > 0 && picked.length === lines.length && picked.every((p) => p.quantity === p.all);
    const result: CopyResult = {
      documentDate: v.documentDate,
      warehouseId: this.has('warehouse') ? v.warehouseId : null,
      expectedDate: this.has('expectedDate') ? v.expectedDate : null,
      dueDate: this.has('dueDate') ? v.dueDate : null,
      shippingAddress: this.has('shipping') ? v.shippingAddress.trim() || null : null,
      carrier: this.has('shipping') ? v.carrier.trim() || null : null,
      toInspection: this.has('inspection') ? v.toInspection : null,
      reason: this.has('reason') ? v.reason.trim() || null : null,
      lines: !lines.length || everything ? null : picked.map(({ lineId, quantity }) => ({ lineId, quantity })),
    };
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.run()(result);
      this.visible.set(false);
      this.done.emit();
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
