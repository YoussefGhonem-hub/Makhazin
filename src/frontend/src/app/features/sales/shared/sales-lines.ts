import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output } from '@angular/core';
import { FormArray, FormControl, FormGroup, Validators } from '@angular/forms';
import type { SalesLineDto, SalesPriceSource } from '../../../core/api/api-sales.types';
import { AmountPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineChange, LineColumn, LineContext, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkTooltip } from '../../../shared/ui/tooltip';
import { isBelowMinimum, lineDeliveryState, pricedLineAmounts, priceSourceKey } from './sales-rules';

/** A priced line of a quotation, order or invoice as the editor holds it; the price resolution's figures ride along (shown, not sent). */
export type SalesLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  warehouseId: FormControl<string | null>;
  /** The resolution: list price, minimum, rule discounts, where the price came from. */
  listPrice: FormControl<number | null>;
  minimumPrice: FormControl<number | null>;
  ruleDiscountPercent: FormControl<number>;
  ruleDiscountAmount: FormControl<number>;
  discountRuleIds: FormControl<string[]>;
  priceSource: FormControl<SalesPriceSource | null>;
  isFree: FormControl<boolean>;
  isStock: FormControl<boolean>;
  /** The user typed the price: it is sent (and needs `sensitive.editPrice` when it differs from the list). Else the server prices it. */
  priceEdited: FormControl<boolean>;
}>;

export type SalesLineValues = ReturnType<SalesLineForm['getRawValue']>;

export function salesLineForm(line: Partial<SalesLineDto> | null = null): SalesLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(line?.id ?? null),
    itemId: new FormControl<string | null>(line?.itemId ?? null),
    description: new FormControl(line?.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    unitId: new FormControl<string | null>(line?.unitId ?? null),
    quantity: new FormControl<number | null>(line?.quantity ?? null, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(line?.unitPrice ?? null, [Validators.min(0)]),
    discountPercent: new FormControl<number | null>(line?.discountPercent ?? null, [Validators.min(0), Validators.max(100)]),
    taxCodeIds: new FormControl<string[]>(line?.taxCodeIds ?? [], { nonNullable: true }),
    warehouseId: new FormControl<string | null>(line?.warehouseId ?? null),
    listPrice: new FormControl<number | null>(line?.listPrice ?? null),
    minimumPrice: new FormControl<number | null>(line?.minimumPrice ?? null),
    ruleDiscountPercent: new FormControl(line?.ruleDiscountPercent ?? 0, { nonNullable: true }),
    ruleDiscountAmount: new FormControl(line?.ruleDiscountAmount ?? 0, { nonNullable: true }),
    discountRuleIds: new FormControl<string[]>(line?.discountRuleIds ?? [], { nonNullable: true }),
    priceSource: new FormControl<SalesPriceSource | null>(line?.priceSource ?? null),
    isFree: new FormControl(line?.isFree ?? false, { nonNullable: true }),
    isStock: new FormControl(line?.isStock ?? false, { nonNullable: true }),
    priceEdited: new FormControl(line?.priceSource === 'Manual' || (!!line?.id && !line?.itemId), { nonNullable: true }),
  });
}

/** A blank line (the one the editor keeps at the end): nothing to save. */
export function isBlankSalesLine(line: SalesLineForm): boolean {
  const v = line.getRawValue();
  return !v.itemId && !v.description.trim() && !v.quantity && v.unitPrice === null;
}

export interface SalesLineOptions {
  /** A warehouse per line (orders, direct invoices). */
  warehouse?: boolean;
  /** The currency's decimals for the net. */
  decimals?: number;
  /** A description column (default on; a posted document whose lines all name an item does without). */
  description?: boolean;
  /** A posted document: the discount shows as a figure, blank when there is none. */
  readonly?: boolean;
}

/**
 * The columns of a priced sales document: item (sale purpose: items blocked for sale show disabled), description, unit, quantity, price
 * (free lines are the rule's, read-only), the manual discount, the rule and minimum-price cell, taxes, the warehouse (orders and direct
 * invoices), the net after every line discount; cost and margin of a posted invoice for those who may see them.
 */
export function salesLineColumns(options: SalesLineOptions = {}): LineColumn<SalesLineForm>[] {
  const decimals = options.decimals ?? 2;
  const free = (line: SalesLineForm) => line.controls.isFree.value;
  const columns: LineColumn<SalesLineForm>[] = [
    { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '210px', purpose: 'sale', mobile: 'main', readonly: free },
    { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px', readonly: free },
    { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true, readonly: free },
    { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '116px', min: 0, readonly: free },
    options.readonly
      ? { field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'computed', format: 'percent', width: '84px', value: (l) => l.controls.discountPercent.value || null }
      : { field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'percent', width: '84px', min: 0, max: 100, readonly: free },
    { field: 'deal', headerKey: 'sales.lines.deal', kind: 'custom', width: '150px', mobile: 'hidden' },
    { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '128px', readonly: free },
  ];
  if (options.description ?? true) columns.splice(1, 0, { field: 'description', headerKey: 'lines.description', kind: 'text', readonly: free });
  if (options.warehouse) columns.push({ field: 'warehouseId', headerKey: 'lines.warehouse', kind: 'warehouse', width: '160px', readonly: free });
  columns.push({
    field: 'net',
    headerKey: 'lines.net',
    kind: 'computed',
    format: 'money',
    width: '120px',
    total: true,
    value: (line) => pricedLineAmounts(line.getRawValue(), decimals).net,
  });
  return columns;
}

/** A posted order line's progress, or a posted invoice line's cost and margin, read from the server's lines by line id. */
export function salesRecordColumns(kind: 'order' | 'invoice', records: () => readonly SalesLineDto[]): LineColumn<SalesLineForm>[] {
  const of = (line: SalesLineForm) => records().find((r) => r.id === line.controls.id.value) ?? null;
  if (kind === 'order') {
    return [{ field: 'progress', headerKey: 'sales.lines.progress', kind: 'custom', width: '190px', mobile: 'hidden' }];
  }
  return [
    { field: 'costBase', headerKey: 'sales.lines.cost', kind: 'computed', format: 'money', width: '110px', total: true, sensitive: SENSITIVE.viewCost, value: (l) => of(l)?.costBase ?? null },
    { field: 'marginBase', headerKey: 'sales.lines.margin', kind: 'computed', format: 'money', width: '110px', total: true, sensitive: SENSITIVE.viewMargin, value: (l) => of(l)?.marginBase ?? null },
  ];
}

/**
 * The lines of a quotation, order or invoice: the shared line editor with the sales cells — the deal (the rule discount applied, a free
 * line of a quantity deal, the price source, below the minimum) and, on a released order, each line's delivery progress and reservation.
 */
@Component({
  selector: 'mk-sales-lines',
  imports: [LineEditor, LineCell, TranslatePipe, AmountPipe, NumberPipe, QuantityPipe, Badge, Icon, MkTooltip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-line-editor
      [lines]="lines()"
      [columns]="columns()"
      [newLine]="newLine"
      [context]="context()"
      [onItem]="onItem()"
      [serverErrors]="serverErrors()"
      [readonly]="readonly()"
      [records]="records()"
      [isBlank]="blank"
      titleKey="sales.lines.title"
      (cellChange)="changed.emit($event)"
    >
      <ng-template mkLineCell="deal" let-line>
        <span class="deal">
          @if (line.controls.isFree.value) {
            <mk-badge tone="success"><mk-icon name="gift" [size]="14" />{{ 'sales.lines.free' | t }}</mk-badge>
          } @else {
            @if (line.controls.ruleDiscountPercent.value > 0) {
              <mk-badge tone="info" [mkTooltip]="'sales.lines.ruleTip' | t: { count: line.controls.discountRuleIds.value.length }">
                <mk-icon name="badge-percent" [size]="14" /><bdi dir="ltr">−{{ line.controls.ruleDiscountPercent.value | mkNumber: { maximumFractionDigits: 2 } }}%</bdi>
              </mk-badge>
            }
            @if (line.controls.ruleDiscountAmount.value > 0) {
              <mk-badge tone="info" [mkTooltip]="'sales.lines.ruleAmountTip' | t">
                <mk-icon name="badge-percent" [size]="14" /><bdi dir="ltr">−{{ line.controls.ruleDiscountAmount.value | mkAmount: currency() }}</bdi>
              </mk-badge>
            }
            @if (below(line)) {
              <mk-badge tone="danger" [mkTooltip]="'sales.lines.belowTip' | t: { minimum: (line.controls.minimumPrice.value | mkAmount: currency()) }">
                <mk-icon name="exclamation-triangle" [size]="14" />{{ 'sales.lines.belowMinimum' | t }}
              </mk-badge>
            }
            @if (line.controls.priceSource.value; as source) {
              <span class="source">{{ sourceKey(source) | t }}</span>
            }
          }
        </span>
      </ng-template>
      <ng-template mkLineCell="progress" let-line>
        @if (progressOf(line); as p) {
          <span class="progress">
            <mk-badge [tone]="tones[state(p)]">{{ 'sales.delivery.' + state(p) | t }}</mk-badge>
            <span class="figures">
              <bdi dir="ltr">{{ p.delivered | mkQty }}/{{ p.ordered | mkQty }}</bdi>
              @if (p.reserved > 0) {
                · <span [mkTooltip]="'sales.lines.reservedTip' | t"><mk-icon name="lock" [size]="12" /><bdi dir="ltr">{{ p.reserved | mkQty }}</bdi></span>
              }
              @if (p.isLate) {
                · <span class="late">{{ 'sales.lines.late' | t }}</span>
              }
            </span>
          </span>
        }
      </ng-template>
    </mk-line-editor>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .deal { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .source { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .progress { display: grid; gap: 2px; justify-items: start; }
    .figures { font: var(--mk-body-s); color: var(--mk-on-surface-variant); display: inline-flex; align-items: center; gap: 4px; }
    .late { color: var(--mk-error); font-weight: 600; }
  `,
})
export class SalesLines {
  readonly lines = input.required<FormArray<SalesLineForm>>();
  readonly columns = input.required<readonly LineColumn<SalesLineForm>[]>();
  readonly context = input<LineContext>({});
  readonly currency = input('EGP');
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly records = input<readonly SalesLineDto[] | null>(null);
  readonly serverErrors = input<Record<string, string>>({});
  readonly documentDiscount = input<number | null>(null);
  readonly onItem = input<((event: LineItemEvent<SalesLineForm>) => void | Promise<void>) | null>(null);
  readonly changed = output<LineChange<SalesLineForm>>();

  protected readonly newLine = () => salesLineForm();
  protected readonly blank = isBlankSalesLine;
  protected readonly tones = { none: 'neutral', partial: 'warning', full: 'success', closed: 'neutral' } as const;
  private readonly byId = computed(() => new Map((this.records() ?? []).map((r) => [r.id, r])));

  protected below(line: SalesLineForm): boolean {
    const record = line.controls.id.value ? this.byId().get(line.controls.id.value) : undefined;
    if (record && !line.dirty) return record.belowMinimum;
    return isBelowMinimum(line.getRawValue(), this.documentDiscount());
  }

  protected sourceKey(source: SalesPriceSource): string {
    return priceSourceKey(source);
  }

  protected progressOf(line: SalesLineForm) {
    const id = line.controls.id.value;
    // Services are not delivered: no progress to show.
    return id && line.controls.isStock.value ? (this.byId().get(id)?.progress ?? null) : null;
  }

  protected state(progress: NonNullable<SalesLineDto['progress']>) {
    return lineDeliveryState(progress);
  }

}
