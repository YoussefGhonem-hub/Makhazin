import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, TemplateRef, booleanAttribute, computed, contentChildren, effect, inject, input, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { roundTo } from '../../../core/i18n/format';
import { AmountPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { LayoutService } from '../../../core/theme/layout.service';
import { LineCell } from '../../../shared/lines/line-editor';
import { SensitiveFields } from '../../../shared/security/sensitive';
import { Icon } from '../../../shared/ui/icon/icon';
import { uniqueId } from '../../../shared/ui/ids';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { PuNames } from './pu-names';

/** A column of lines that come from a source document (no line is added or removed here). */
export interface FixedColumn<L extends FormGroup = FormGroup> {
  field: string;
  headerKey: string;
  /**
   * - `item`: the item's code and name (from `itemId`), `unit`: the unit's name (from `itemId`, `unitId`);
   * - `quantity`: a number input on an editable document (or the value), `computed`: `value`;
   * - `text`: the control's text, `custom`: `<ng-template mkLineCell="field">`.
   */
  kind: 'item' | 'unit' | 'text' | 'quantity' | 'computed' | 'custom';
  width?: string;
  value?: (line: L, index: number) => number | string | null;
  format?: 'money' | 'quantity';
  /** The currency of a money value (default: the input `currency`). */
  currency?: (line: L) => string | null;
  total?: boolean;
  max?: (line: L) => number | null;
  readonly?: boolean;
  sensitive?: string;
}

/**
 * The lines of a document copied from another (a receipt from its order, a return from its
 * receipt, the receipt lines of a landed cost): the source fixes the lines, the user types the
 * quantities and the details. Enter in a quantity moves to the next line's quantity (receiving down
 * a delivery note); line errors from the server show under their line; a sensitive column hides
 * without its permission or when the server's lines do not carry it; phones get one card per line.
 */
@Component({
  selector: 'mk-pu-fixed-lines',
  imports: [NgTemplateOutlet, ReactiveFormsModule, TranslatePipe, AmountPipe, NumberPipe, QuantityPipe, MkNumberInput, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="lines" [attr.aria-labelledby]="id + '-title'">
      <header class="head">
        <h2 [id]="id + '-title'">{{ titleKey() | t }}</h2>
        <span class="count"><bdi dir="ltr">{{ rows().length | mkNumber }}</bdi></span>
      </header>
      @if (rows().length === 0) {
        <p class="empty">{{ 'lines.none' | t }}</p>
      } @else if (layout.phone()) {
        <ol class="cards">
          @for (line of rows(); track line; let i = $index) {
            <li class="card" [formGroup]="line">
              @for (column of visible(); track column.field) {
                <div class="card-field" [class.main]="column.kind === 'item'">
                  <span class="label">{{ column.headerKey | t }}</span>
                  <ng-container *ngTemplateOutlet="cell; context: { line, i, column }" />
                </div>
              }
              @for (message of errorsOf(i); track $index) {
                <p class="line-error" role="alert">{{ message }}</p>
              }
            </li>
          }
        </ol>
      } @else {
        <div class="table-wrap">
          <table class="table" [style.min-inline-size.px]="minWidth()">
            <thead>
              <tr>
                <th scope="col" class="n">#</th>
                @for (column of visible(); track column.field) {
                  <th scope="col" [style.inline-size]="column.width ?? null" [class.num]="column.kind === 'quantity' || column.format">{{ column.headerKey | t }}</th>
                }
              </tr>
            </thead>
            <tbody>
              @for (line of rows(); track line; let i = $index) {
                <tr [formGroup]="line" [class.has-error]="errorsOf(i).length > 0">
                  <td class="n"><bdi dir="ltr">{{ i + 1 | mkNumber }}</bdi></td>
                  @for (column of visible(); track column.field) {
                    <td [class.num]="column.kind === 'quantity' || column.format">
                      <ng-container *ngTemplateOutlet="cell; context: { line, i, column }" />
                    </td>
                  }
                </tr>
                @if (errorsOf(i); as messages) {
                  @if (messages.length) {
                    <tr class="line-error-row">
                      <td></td>
                      <td [attr.colspan]="visible().length" role="alert">{{ messages.join(' · ') }}</td>
                    </tr>
                  }
                }
              }
            </tbody>
            @if (hasTotals()) {
              <tfoot>
                <tr>
                  <td class="n"><mk-icon name="sigma" [size]="16" /></td>
                  @for (column of visible(); track column.field; let first = $first) {
                    <td [class.num]="column.total">
                      @if (column.total) {
                        @if (column.format === 'money') {
                          <bdi dir="ltr" class="mk-num">{{ totals()[column.field] | mkAmount: currency() }}</bdi>
                        } @else {
                          <bdi dir="ltr" class="mk-num">{{ totals()[column.field] | mkQty }}</bdi>
                        }
                      } @else if (first) {
                        <span class="totals-label">{{ 'lines.totals' | t }}</span>
                      }
                    </td>
                  }
                </tr>
              </tfoot>
            }
          </table>
        </div>
      }
    </section>

    <ng-template #cell let-line="line" let-i="i" let-column="column">
      @switch (column.kind) {
        @case ('item') {
          <span class="item"><bdi dir="ltr" class="code">{{ names.itemCode(line.get('itemId')?.value) }}</bdi> <span dir="auto">{{ names.item(line.get('itemId')?.value) || line.get('description')?.value }}</span></span>
        }
        @case ('unit') {
          <span>{{ names.unit(line.get('itemId')?.value, line.get('unitId')?.value) }}</span>
        }
        @case ('text') {
          <span dir="auto">{{ line.get(column.field)?.value }}</span>
        }
        @case ('quantity') {
          @if (readonly() || column.readonly) {
            <bdi dir="ltr" class="mk-num">{{ line.get(column.field)?.value | mkQty }}</bdi>
          } @else {
            <mk-number-input
              [formControl]="control(line, column.field)"
              [min]="0"
              [max]="column.max ? column.max(line) : null"
              [fractionDigits]="6"
              [ariaLabel]="(column.headerKey | t) + ' ' + (i + 1)"
              [attr.data-qty]="column.field + '-' + i"
              (keydown.enter)="next($event, column.field, i)"
            />
          }
        }
        @case ('computed') {
          @let value = computedValue(column, line, i);
          @if (value === null || value === undefined) {
            <span class="dim">—</span>
          } @else if (column.format === 'money') {
            <bdi dir="ltr" class="mk-num">{{ $any(value) | mkAmount: (column.currency ? column.currency(line) : currency()) }}</bdi>
          } @else if (column.format === 'quantity') {
            <bdi dir="ltr" class="mk-num">{{ $any(value) | mkQty }}</bdi>
          } @else {
            <span dir="auto">{{ value }}</span>
          }
        }
        @case ('custom') {
          @if (template(column.field); as custom) {
            <ng-container *ngTemplateOutlet="custom; context: { $implicit: line, index: i, readonly: readonly() || !!column.readonly }" />
          }
        }
      }
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .lines { display: grid; gap: 12px; padding: 16px 20px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .lines { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .head { display: flex; align-items: center; gap: 8px; }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .count { flex: 1; color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .empty { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .table-wrap { max-block-size: min(64vh, 720px); overflow: auto; }
    .table { inline-size: 100%; border-collapse: separate; border-spacing: 0; font: var(--mk-body); }
    th { position: sticky; inset-block-start: 0; z-index: 1; padding: 8px 6px; background: var(--mk-panel); color: var(--mk-on-surface-variant); font: var(--mk-label-m); text-align: start; white-space: nowrap; }
    td { padding: 4px 6px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: middle; }
    .n { inline-size: 36px; color: var(--mk-on-surface-variant); text-align: center; }
    .num { text-align: end; }
    td.num mk-number-input { display: block; max-inline-size: 140px; margin-inline-start: auto; }
    .item { display: inline-flex; gap: 6px; align-items: baseline; }
    .code { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .dim { color: var(--mk-on-surface-variant); }
    tr.has-error td { border-block-end-color: transparent; }
    .line-error-row td, .line-error { color: var(--mk-error); font: var(--mk-body-s); }
    tfoot td { position: sticky; inset-block-end: 0; background: var(--mk-panel); font-weight: 600; border-block-end: 0; }
    .totals-label { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .cards { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .card { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 12px; padding: 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    .card-field { display: grid; gap: 2px; min-inline-size: 0; }
    .card-field.main { grid-column: 1 / -1; font: var(--mk-title-s); }
    .label { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .line-error { grid-column: 1 / -1; margin: 0; }
  `,
})
export class PuFixedLines<L extends FormGroup = FormGroup> {
  protected readonly layout = inject(LayoutService);
  protected readonly names = inject(PuNames);
  private readonly sensitive = inject(SensitiveFields);
  private readonly errors = inject(ErrorMessages);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly lines = input.required<FormArray<L>>();
  readonly columns = input.required<readonly FixedColumn<L>[]>();
  readonly records = input<readonly object[] | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly currency = input<string | null>(null);
  readonly titleKey = input('lines.title');
  /** Field errors of a failed save by form path; those of `lines.N…` show under line N. */
  readonly serverErrors = input<Record<string, string>>({});
  readonly arrayPath = input('lines');

  protected readonly id = uniqueId('pu-lines');
  private readonly cellTemplates = contentChildren(LineCell);
  private readonly tick = signal(0);

  protected readonly visible = computed(() => this.columns().filter((c) => !c.sensitive || this.sensitive.shown(c.sensitive, c.field, this.records())));
  protected readonly rows = computed(() => {
    this.tick();
    return [...(this.lines().controls as L[])];
  });
  /** Wide enough for every column (an item gets 240px, a column without a width 140px): the table scrolls rather than squeezing. */
  protected readonly minWidth = computed(() =>
    Math.max(640, 36 + this.visible().reduce((s, c) => s + (Number(/^(\d+)px$/.exec(c.width ?? '')?.[1]) || (c.kind === 'item' ? 240 : 140)), 0)),
  );
  protected readonly hasTotals = computed(() => this.visible().some((c) => c.total));
  protected readonly totals = computed<Record<string, number>>(() => {
    this.tick();
    const sums: Record<string, number> = {};
    for (const c of this.visible()) {
      if (!c.total) continue;
      sums[c.field] = roundTo(this.rows().reduce((s, l, i) => s + (Number(c.value ? c.value(l, i) : l.get(c.field)?.value) || 0), 0), c.format === 'money' ? 2 : 6);
    }
    return sums;
  });

  constructor() {
    effect((onCleanup) => {
      const subscription = this.lines().valueChanges.subscribe(() => this.tick.update((n) => n + 1));
      this.tick.update((n) => n + 1);
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected control(line: L, field: string): FormControl {
    return line.get(field) as FormControl;
  }

  protected computedValue(column: FixedColumn<L>, line: L, index: number): number | string | null {
    this.tick();
    return column.value ? column.value(line, index) : null;
  }

  protected template(field: string): TemplateRef<unknown> | null {
    return this.cellTemplates().find((c) => c.mkLineCell() === field)?.template ?? null;
  }

  /** The messages under line `index`: its controls' errors, then the server's for the line. */
  protected errorsOf(index: number): string[] {
    this.tick();
    const line = this.rows()[index];
    const messages: string[] = [];
    if (!line) return messages;
    for (const [field, control] of Object.entries(line.controls)) {
      if (control.errors && control.invalid && (control.touched || control.dirty) && !control.errors['server']) messages.push(this.errors.control(control.errors));
      if (control.errors?.['server']) messages.push(this.errors.field(String(control.errors['server'])));
      void field;
    }
    const prefix = `${this.arrayPath()}.${index}`;
    for (const [path, code] of Object.entries(this.serverErrors())) {
      if ((path === prefix || path.startsWith(prefix + '.')) && !messages.includes(this.errors.field(code))) messages.push(this.errors.field(code));
    }
    return messages;
  }

  /** Enter in a quantity: the same column of the next line. */
  protected next(event: Event, field: string, index: number): void {
    const target = this.host.querySelector<HTMLElement>(`[data-qty="${field}-${index + 1}"] input`);
    if (!target) return;
    event.preventDefault();
    target.focus();
    if (target instanceof HTMLInputElement) target.select();
  }
}
