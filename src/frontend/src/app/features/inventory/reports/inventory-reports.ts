import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type {
  ExpiringBatchesReport,
  ExpiringBatchRow,
  InTransitReport,
  InTransitRow,
  ItemCard,
  ItemCardLine,
  ItemDto,
  SlowMovingReport,
  SlowMovingRow,
  StockAgingReport,
  StockReport,
  StockReportRow,
  TraceabilityReport,
  ValuationReport,
  ValuationRow,
} from '../../../core/api/api-inventory.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ItemPicker, WarehousePicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { Badge } from '../../../shared/ui/chips';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { InvNames } from '../shared/inv-names';
import { MovementLink, SourceRow } from '../stock/movement-columns';

type WithId<T> = T & { id: string };
/** Report rows with an id for the grid (their position). Pure. */
export function withIds<T>(rows: readonly T[] | null | undefined): WithId<T>[] {
  return (rows ?? []).map((r, i) => ({ ...r, id: String(i) }));
}

/** The columns of the aging buckets: one per bucket, from its days. Pure. */
export function agingRows(report: StockAgingReport): Record<string, unknown>[] {
  return report.rows.map((r, i) => {
    const row: Record<string, unknown> = { id: String(i), itemId: r.itemId, itemCode: r.itemCode, itemNameAr: r.itemNameAr, itemNameEn: r.itemNameEn, quantity: r.quantity, oldestReceipt: r.oldestReceipt };
    if (r.value !== undefined) row['value'] = r.value;
    report.buckets.forEach((b, n) => {
      row[`q_${b.key}`] = r.quantities[n] ?? 0;
      if (r.values) row[`v_${b.key}`] = r.values[n] ?? 0;
    });
    return row;
  });
}

function name(i18n: I18n): (r: { itemNameAr?: string; itemNameEn?: string }) => string {
  return (r) => (i18n.locale() === 'ar' ? r.itemNameAr : r.itemNameEn || r.itemNameAr) ?? '';
}

function currencyOf(branches: BranchContext): string {
  return branches.company()?.baseCurrency ?? 'EGP';
}

// ---- Stock on hand, now or at a date ------------------------------------------------------------

/** Stock by warehouse, location and batch (SPEC §5.7), now or as of a past date; values with the cost permission. */
@Component({
  selector: 'mk-inv-stock-report',
  imports: [TranslatePipe, ReportPage, Field, WarehousePicker, MkSwitch, GridCell, QuantityPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.stock" url="/api/inventory/reports/stock" [title]="'inventory.reports.stock.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [params]="params()" [rowsOf]="rows">
      <mk-field mkReportFilter for="rs-warehouse" [label]="'inventory.fields.warehouse' | t">
        <mk-warehouse-picker inputId="rs-warehouse" [value]="warehouseId()" (valueChange)="warehouseId.set($event)" />
      </mk-field>
      <div mkReportFilter class="switches">
        <mk-switch [value]="byLocation()" (valueChange)="byLocation.set($event)" [label]="'inventory.reports.stock.byLocation' | t" />
        <mk-switch [value]="byBatch()" (valueChange)="byBatch.set($event)" [label]="'inventory.reports.stock.byBatch' | t" />
      </div>
      <ng-template mkCell="quantity" let-row><bdi dir="ltr" class="mk-num" [class.bad]="$any(row).quantity < 0">{{ $any(row).quantity | mkQty }}</bdi></ng-template>
    </mk-report-page>
  `,
  styles: `.switches { display: flex; flex-wrap: wrap; gap: 12px; align-self: center; } .bad { color: var(--mk-error); }`,
})
export class StockReportPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly byLocation = signal(true);
  protected readonly byBatch = signal(true);
  protected readonly params = computed(() => ({ warehouseId: this.warehouseId(), byLocation: this.byLocation(), byBatch: this.byBatch() }));
  protected readonly rows = (data: StockReport) => withIds(data.rows);
  protected readonly columns = computed<GridColumn<StockReportRow>[]>(() => {
    const columns: GridColumn<StockReportRow>[] = [
      { field: 'warehouseCode', headerKey: 'inventory.fields.warehouse', ltr: true, groupable: true, sortable: true, filter: 'text', mobile: 'meta', width: '120px' },
      { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
      { field: 'itemNameAr', headerKey: 'inventory.fields.item', value: name(this.i18n), sortable: true, filter: 'text', mobile: 'title' },
    ];
    if (this.byLocation()) columns.push({ field: 'locationCode', headerKey: 'inventory.fields.location', ltr: true, groupable: true, sortable: true, filter: 'text', width: '120px' });
    if (this.byBatch()) {
      columns.push({ field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, sortable: true, filter: 'text', width: '120px' });
      columns.push({ field: 'expiryDate', headerKey: 'inventory.fields.expiry', type: 'date', sortable: true, width: '130px' });
    }
    columns.push(
      { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, mobile: 'status', width: '110px' },
      { field: 'unitCode', headerKey: 'lines.unit', ltr: true, width: '80px' },
      { field: 'unitCost', headerKey: 'inventory.fields.unitCost', type: 'money', currency: currencyOf(this.branches), sensitive: SENSITIVE.viewCost, sortable: true, width: '120px' },
      { field: 'value', headerKey: 'inventory.fields.value', type: 'money', currency: currencyOf(this.branches), sensitive: SENSITIVE.viewCost, sortable: true, width: '130px' },
    );
    return columns;
  });
}

// ---- The item card ------------------------------------------------------------------------------

/** The item card (SPEC §5.7): an item's movements in a period with the running quantity (and value with the cost permission). */
@Component({
  selector: 'mk-inv-item-card-report',
  imports: [TranslatePipe, QuantityPipe, MoneyPipe, SensitiveDirective, ReportPage, Page, Field, ItemPicker, WarehousePicker, EmptyState, GridCell, MovementLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (item()) {
      <mk-report-page gridId="inventory.reports.itemCard" url="/api/inventory/reports/item-card" [title]="title()" [columns]="columns()" [filters]="['period', 'company']" [params]="params()" [rowsOf]="rows" initialPeriod="thisYear" (loaded)="card.set($any($event))">
        <mk-field mkReportFilter for="ic-item" [label]="'inventory.fields.item' | t">
          <mk-item-picker inputId="ic-item" [value]="item()" (picked)="pick($event)" />
        </mk-field>
        <mk-field mkReportFilter for="ic-warehouse" [label]="'inventory.fields.warehouse' | t">
          <mk-warehouse-picker inputId="ic-warehouse" [value]="warehouseId()" (valueChange)="warehouseId.set($event)" />
        </mk-field>
        @if (card(); as c) {
          <dl mkReportSummary class="summary">
            <div><dt>{{ 'inventory.reports.itemCard.opening' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.openingQuantity | mkQty }}</bdi> {{ c.unitCode }}</dd></div>
            <div><dt>{{ 'inventory.reports.itemCard.closing' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.closingQuantity | mkQty }}</bdi> {{ c.unitCode }}</dd></div>
            <ng-container *mkSensitive="SENSITIVE.viewCost; of: c; field: 'closingValue'">
              <div><dt>{{ 'inventory.reports.itemCard.openingValue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.openingValue | mkMoney: currency() }}</bdi></dd></div>
              <div><dt>{{ 'inventory.reports.itemCard.closingValue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.closingValue | mkMoney: currency() }}</bdi></dd></div>
            </ng-container>
          </dl>
        }
        <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="source($any(row))" /></ng-template>
      </mk-report-page>
    } @else {
      <mk-page [title]="'inventory.reports.itemCard.title' | t">
        <div class="choose">
          <mk-field for="ic-first" [label]="'inventory.reports.itemCard.choose' | t">
            <mk-item-picker inputId="ic-first" scanButton (picked)="pick($event)" />
          </mk-field>
          <mk-empty-state [title]="'inventory.reports.itemCard.chooseTitle' | t" [message]="'inventory.reports.itemCard.chooseHint' | t" [compact]="true" />
        </div>
      </mk-page>
    }
  `,
  styles: `
    .summary { display: flex; flex-wrap: wrap; gap: 10px; margin: 0; }
    .summary div { display: grid; gap: 2px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-panel); }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .choose { display: grid; gap: 16px; max-inline-size: 520px; }
  `,
})
export class ItemCardReportPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);
  private readonly names = inject(InvNames);
  protected readonly SENSITIVE = SENSITIVE;

  /** Query parameter: the item. */
  readonly itemId = input<string | null>(null);
  protected readonly item = signal<string | null>(null);
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly card = signal<ItemCard | null>(null);
  protected readonly currency = computed(() => currencyOf(this.branches));
  protected readonly title = computed(() => {
    const id = this.item();
    return id && this.names.item(id) ? `${this.i18n.t('inventory.reports.itemCard.title')} · ${this.names.itemCode(id)}` : this.i18n.t('inventory.reports.itemCard.title');
  });
  protected readonly params = computed(() => ({ itemId: this.item(), warehouseId: this.warehouseId() }));
  protected readonly rows = (data: ItemCard) => withIds(data.lines);
  protected readonly columns = computed<GridColumn<ItemCardLine>[]>(() => [
    { field: 'date', headerKey: 'inventory.fields.date', type: 'date', sortable: true, groupable: true, mobile: 'meta', width: '120px' },
    { field: 'kind', headerKey: 'inventory.fields.movement', value: (l) => this.i18n.t(`inventory.kinds.${l.kind}`), groupable: true, sortable: true, mobile: 'title' },
    { field: 'sourceNumber', headerKey: 'inventory.fields.document', type: 'custom', value: (l) => l.sourceNumber, mobile: 'subtitle' },
    { field: 'warehouseCode', headerKey: 'inventory.fields.warehouse', ltr: true, groupable: true, width: '110px' },
    { field: 'locationCode', headerKey: 'inventory.fields.location', ltr: true, width: '110px' },
    { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, width: '110px' },
    { field: 'serialNumber', headerKey: 'inventory.fields.serial', ltr: true, width: '120px', hidden: true },
    { field: 'quantityIn', headerKey: 'inventory.reports.itemCard.in', type: 'number', width: '100px' },
    { field: 'quantityOut', headerKey: 'inventory.reports.itemCard.out', type: 'number', width: '100px' },
    { field: 'balance', headerKey: 'inventory.reports.itemCard.balance', type: 'number', mobile: 'status', width: '100px' },
    { field: 'cost', headerKey: 'inventory.fields.cost', type: 'money', currency: this.currency(), sensitive: SENSITIVE.viewCost, width: '120px' },
    { field: 'balanceValue', headerKey: 'inventory.reports.itemCard.balanceValue', type: 'money', currency: this.currency(), sensitive: SENSITIVE.viewCost, width: '130px' },
  ]);

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => {
        if (id) void this.names.loadItems([id]);
        this.item.set(id);
      });
    });
  }

  protected source(line: ItemCardLine): SourceRow {
    return { sourceType: line.sourceType, sourceId: '', sourceNumber: line.sourceNumber };
  }

  protected pick(item: ItemDto | null): void {
    if (!item) return;
    this.names.remember(item);
    void this.router.navigate([], { queryParams: { itemId: item.id }, replaceUrl: true });
  }
}

// ---- The valuation ------------------------------------------------------------------------------

/** The inventory valuation as of a date, per item, warehouse or group, with its reconciliation to the inventory accounts (P9's exit criterion). */
@Component({
  selector: 'mk-inv-valuation-report',
  imports: [TranslatePipe, MoneyPipe, ReportPage, Field, MkSelect, WarehousePicker, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.valuation" url="/api/inventory/reports/valuation" [title]="'inventory.reports.valuation.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [params]="params()" [rowsOf]="rows" (loaded)="report.set($any($event))">
      <mk-field mkReportFilter for="rv-group" [label]="'inventory.reports.valuation.groupBy' | t">
        <mk-select inputId="rv-group" [options]="groupings()" [value]="groupBy()" (valueChange)="groupBy.set($any($event))" />
      </mk-field>
      <mk-field mkReportFilter for="rv-warehouse" [label]="'inventory.fields.warehouse' | t">
        <mk-warehouse-picker inputId="rv-warehouse" [value]="warehouseId()" (valueChange)="warehouseId.set($event)" />
      </mk-field>
      @if (report(); as r) {
        <section mkReportSummary class="recon">
          @if (r.reconciliation; as rec) {
            <div class="head">
              <h2>{{ 'inventory.reports.valuation.reconciliation' | t }}</h2>
              <mk-badge [tone]="rec.isReconciled ? 'success' : 'danger'"><mk-icon [name]="rec.isReconciled ? 'check' : 'exclamation-triangle'" [size]="14" />{{ (rec.isReconciled ? 'inventory.reports.valuation.reconciled' : 'inventory.reports.valuation.notReconciled') | t }}</mk-badge>
            </div>
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ 'inventory.reports.valuation.account' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.reports.valuation.valuation' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.reports.valuation.ledger' | t }}</th>
                  <th scope="col" class="num">{{ 'inventory.reports.valuation.difference' | t }}</th>
                </tr>
              </thead>
              <tbody>
                @for (a of rec.accounts; track a.accountId) {
                  <tr>
                    <td><bdi dir="ltr">{{ a.accountCode }}</bdi> · {{ accountName(a) }}</td>
                    <td class="num"><bdi dir="ltr">{{ a.valuation | mkMoney: r.baseCurrency }}</bdi></td>
                    <td class="num"><bdi dir="ltr">{{ a.ledger | mkMoney: r.baseCurrency }}</bdi></td>
                    <td class="num" [class.bad]="a.difference !== 0"><bdi dir="ltr">{{ a.difference | mkMoney: r.baseCurrency }}</bdi></td>
                  </tr>
                }
              </tbody>
            </table>
          } @else {
            <p class="hint">{{ 'inventory.reports.valuation.scoped' | t }}</p>
          }
        </section>
      }
    </mk-report-page>
  `,
  styles: `
    .recon { display: grid; gap: 10px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-panel); overflow-x: auto; }
    .head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; white-space: nowrap; }
    .bad { color: var(--mk-error); font-weight: 600; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class ValuationReportPage {
  private readonly i18n = inject(I18n);
  protected readonly groupBy = signal<'Item' | 'Warehouse' | 'Group'>('Item');
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly report = signal<ValuationReport | null>(null);
  protected readonly params = computed(() => ({ groupBy: this.groupBy(), warehouseId: this.warehouseId() }));
  protected readonly rows = (data: ValuationReport) => withIds(data.rows);
  protected readonly groupings = computed(() => (['Item', 'Warehouse', 'Group'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.reports.valuation.by.${value}`) })));
  protected readonly columns = computed<GridColumn<ValuationRow>[]>(() => {
    const currency = this.report()?.baseCurrency ?? 'EGP';
    return [
      { field: 'code', headerKey: 'inventory.fields.code', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '140px' },
      { field: 'nameAr', headerKey: 'inventory.fields.name', value: (r) => this.i18n.name(r), sortable: true, filter: 'text', mobile: 'title' },
      { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, width: '120px' },
      { field: 'unitCost', headerKey: 'inventory.fields.unitCost', type: 'money', currency, sortable: true, width: '130px' },
      { field: 'value', headerKey: 'inventory.fields.value', type: 'money', currency, sortable: true, mobile: 'status', width: '140px' },
    ];
  });

  protected accountName(a: { accountNameAr: string; accountNameEn: string }): string {
    return this.i18n.name({ nameAr: a.accountNameAr, nameEn: a.accountNameEn });
  }
}

// ---- Batches close to expiry --------------------------------------------------------------------

/** Batches with stock that expire within the days asked (each item's alert days when not asked), and those expired. */
@Component({
  selector: 'mk-inv-expiring-report',
  imports: [TranslatePipe, ReportPage, Field, MkNumberInput, GridCell, Badge, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.expiring" url="/api/inventory/reports/expiring" [title]="'inventory.reports.expiring.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [params]="params()" [rowsOf]="rows" clickable (rowClick)="open($any($event))">
      <mk-field mkReportFilter for="re-days" [label]="'inventory.reports.expiring.days' | t" [hint]="'inventory.reports.expiring.daysHint' | t">
        <mk-number-input inputId="re-days" [value]="days()" (valueChange)="days.set($event)" [min]="0" [max]="3650" showButtons />
      </mk-field>
      <ng-template mkCell="expiryDate" let-row>
        <span class="expiry">{{ $any(row).expiryDate | mkDate }}
          @if ($any(row).isExpired) {
            <mk-badge tone="danger">{{ 'inventory.tracking.expired' | t }}</mk-badge>
          }
        </span>
      </ng-template>
    </mk-report-page>
  `,
  styles: `.expiry { display: inline-flex; align-items: center; gap: 6px; }`,
})
export class ExpiringReportPage {
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  /** Query parameter of the expiry alert: the warehouse (the report lists every warehouse; the grid can filter). */
  readonly warehouseId = input<string | null>(null);
  protected readonly days = signal<number | null>(null);
  protected readonly params = computed(() => ({ days: this.days() }));
  protected readonly rows = (data: ExpiringBatchesReport) => withIds(data.rows);
  protected readonly columns = computed<GridColumn<ExpiringBatchRow>[]>(() => [
    { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
    { field: 'itemNameAr', headerKey: 'inventory.fields.item', value: name(this.i18n), sortable: true, filter: 'text', mobile: 'title' },
    { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, sortable: true, filter: 'text', mobile: 'subtitle', width: '130px' },
    { field: 'warehouseCode', headerKey: 'inventory.fields.warehouse', ltr: true, groupable: true, sortable: true, filter: 'text', width: '110px' },
    { field: 'expiryDate', headerKey: 'inventory.fields.expiry', type: 'custom', sortable: true, width: '170px' },
    { field: 'daysLeft', headerKey: 'inventory.reports.expiring.daysLeft', type: 'number', sortable: true, mobile: 'status', width: '110px' },
    { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, width: '110px' },
  ]);

  protected open(row: ExpiringBatchRow): void {
    void this.router.navigate(['/inventory/batches', row.batchId]);
  }
}

// ---- Slow-moving items --------------------------------------------------------------------------

/** Stock with no outbound demand (sales, POS, internal use) for N days, with the last outbound and receipt dates. */
@Component({
  selector: 'mk-inv-slow-moving-report',
  imports: [TranslatePipe, ReportPage, Field, MkNumberInput, WarehousePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.slowMoving" url="/api/inventory/reports/slow-moving" [title]="'inventory.reports.slowMoving.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [params]="params()" [rowsOf]="rows">
      <mk-field mkReportFilter for="rsm-days" [label]="'inventory.reports.slowMoving.days' | t">
        <mk-number-input inputId="rsm-days" [value]="days()" (valueChange)="days.set($event ?? 90)" [min]="1" [max]="3650" showButtons />
      </mk-field>
      <mk-field mkReportFilter for="rsm-warehouse" [label]="'inventory.fields.warehouse' | t">
        <mk-warehouse-picker inputId="rsm-warehouse" [value]="warehouseId()" (valueChange)="warehouseId.set($event)" />
      </mk-field>
    </mk-report-page>
  `,
})
export class SlowMovingReportPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly days = signal(90);
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly params = computed(() => ({ days: this.days(), warehouseId: this.warehouseId() }));
  protected readonly rows = (data: SlowMovingReport) => withIds(data.rows);
  protected readonly columns = computed<GridColumn<SlowMovingRow>[]>(() => [
    { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
    { field: 'itemNameAr', headerKey: 'inventory.fields.item', value: name(this.i18n), sortable: true, filter: 'text', mobile: 'title' },
    { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, width: '110px' },
    { field: 'unitCode', headerKey: 'lines.unit', ltr: true, width: '80px' },
    { field: 'lastOutbound', headerKey: 'inventory.reports.slowMoving.lastOut', type: 'date', sortable: true, mobile: 'subtitle', width: '130px' },
    { field: 'daysSinceOutbound', headerKey: 'inventory.reports.slowMoving.daysSince', type: 'number', sortable: true, mobile: 'status', width: '110px' },
    { field: 'lastReceipt', headerKey: 'inventory.reports.slowMoving.lastIn', type: 'date', sortable: true, width: '130px' },
    { field: 'value', headerKey: 'inventory.fields.value', type: 'money', currency: currencyOf(this.branches), sensitive: SENSITIVE.viewCost, sortable: true, width: '130px' },
  ]);
}

// ---- Stock aging --------------------------------------------------------------------------------

/** The quantity on hand by how long ago it arrived (first in, first out), in day buckets. */
@Component({
  selector: 'mk-inv-aging-report',
  imports: [TranslatePipe, ReportPage, Field, MkInput, WarehousePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.aging" url="/api/inventory/reports/stock-aging" [title]="'inventory.reports.aging.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [params]="params()" [rowsOf]="rows" (loaded)="report.set($any($event))">
      <mk-field mkReportFilter for="ra-buckets" [label]="'inventory.reports.aging.buckets' | t" [hint]="'inventory.reports.aging.bucketsHint' | t">
        <input mkInput id="ra-buckets" [value]="buckets()" (change)="setBuckets($any($event.target).value)" dir="ltr" inputmode="numeric" />
      </mk-field>
      <mk-field mkReportFilter for="ra-warehouse" [label]="'inventory.fields.warehouse' | t">
        <mk-warehouse-picker inputId="ra-warehouse" [value]="warehouseId()" (valueChange)="warehouseId.set($event)" />
      </mk-field>
    </mk-report-page>
  `,
})
export class AgingReportPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly buckets = signal('30,60,90,180,365');
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly report = signal<StockAgingReport | null>(null);
  protected readonly params = computed(() => ({ buckets: this.buckets(), warehouseId: this.warehouseId() }));
  protected readonly rows = (data: StockAgingReport) => agingRows(data);
  protected readonly columns = computed<GridColumn<Record<string, unknown>>[]>(() => {
    const currency = currencyOf(this.branches);
    const columns: GridColumn<Record<string, unknown>>[] = [
      { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
      { field: 'itemNameAr', headerKey: 'inventory.fields.item', value: (r) => name(this.i18n)(r as { itemNameAr: string; itemNameEn: string }), sortable: true, filter: 'text', mobile: 'title' },
      { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, mobile: 'status', width: '110px' },
    ];
    for (const b of this.report()?.buckets ?? []) {
      const label = b.toDays === null || b.toDays === undefined ? this.i18n.t('inventory.reports.aging.over', { days: b.fromDays }) : this.i18n.t('inventory.reports.aging.range', { from: b.fromDays, to: b.toDays });
      columns.push({ field: `q_${b.key}`, headerKey: 'inventory.fields.quantity', label, type: 'number', sortable: true, width: '110px' });
    }
    columns.push({ field: 'value', headerKey: 'inventory.fields.value', type: 'money', currency, sensitive: SENSITIVE.viewCost, sortable: true, width: '130px' });
    columns.push({ field: 'oldestReceipt', headerKey: 'inventory.reports.aging.oldest', type: 'date', sortable: true, width: '130px' });
    return columns;
  });

  protected setBuckets(text: string): void {
    const days = text.split(/[,،\s]+/).map((d) => Number(d)).filter((d) => Number.isInteger(d) && d > 0);
    this.buckets.set([...new Set(days)].sort((a, b) => a - b).join(',') || '30,60,90,180,365');
  }
}

// ---- Transfers in transit -----------------------------------------------------------------------

/** What is on the way between warehouses at a date: shipped, arrived, still in transit, with its value. */
@Component({
  selector: 'mk-inv-in-transit-report',
  imports: [TranslatePipe, ReportPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page gridId="inventory.reports.inTransit" url="/api/inventory/reports/in-transit" [title]="'inventory.reports.inTransit.title' | t" [columns]="columns()" [filters]="['asOf', 'company']" [rowsOf]="rows" clickable (rowClick)="open($any($event))" />
  `,
})
export class InTransitReportPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);
  protected readonly rows = (data: InTransitReport) => withIds(data.rows);
  protected readonly columns = computed<GridColumn<InTransitRow>[]>(() => [
    { field: 'number', headerKey: 'inventory.fields.number', ltr: true, sortable: true, filter: 'text', groupable: true, mobile: 'title', width: '140px' },
    { field: 'shippedOn', headerKey: 'inventory.reports.inTransit.shipped', type: 'date', sortable: true, width: '120px' },
    { field: 'days', headerKey: 'inventory.reports.inTransit.days', type: 'number', sortable: true, mobile: 'status', width: '90px' },
    { field: 'fromWarehouseCode', headerKey: 'inventory.transfers.from', ltr: true, groupable: true, width: '110px' },
    { field: 'toWarehouseCode', headerKey: 'inventory.transfers.to', ltr: true, groupable: true, mobile: 'subtitle', width: '110px' },
    { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', width: '130px' },
    { field: 'itemName', headerKey: 'inventory.fields.item', sortable: true, filter: 'text' },
    { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, width: '110px' },
    { field: 'shippedQuantity', headerKey: 'inventory.reports.inTransit.shippedQuantity', value: (r) => r.shipped, type: 'number', width: '100px' },
    { field: 'arrived', headerKey: 'inventory.transfers.received', type: 'number', width: '100px' },
    { field: 'inTransit', headerKey: 'inventory.transfers.inTransit', type: 'number', sortable: true, width: '100px' },
    { field: 'value', headerKey: 'inventory.fields.value', type: 'money', currency: currencyOf(this.branches), sensitive: SENSITIVE.viewCost, width: '130px' },
  ]);

  protected open(row: InTransitRow): void {
    void this.router.navigate(['/inventory/transfers', row.transferId]);
  }
}

// ---- Batch traceability -------------------------------------------------------------------------

/** A batch or serial from its vendors to its customers, and where it is now (recalls). */
@Component({
  selector: 'mk-inv-trace-report',
  imports: [TranslatePipe, QuantityPipe, ReportPage, Page, Field, ItemPicker, MkInput, EmptyState, GridCell, MovementLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (item() && (batch() || serial())) {
      <mk-report-page gridId="inventory.reports.trace" url="/api/inventory/reports/traceability" [title]="'inventory.reports.trace.title' | t" [columns]="columns()" [filters]="[]" [params]="params()" [rowsOf]="rows" (loaded)="report.set($any($event))">
        <mk-field mkReportFilter for="rt-item" [label]="'inventory.fields.item' | t">
          <mk-item-picker inputId="rt-item" [value]="item()" (picked)="pick($event)" />
        </mk-field>
        <mk-field mkReportFilter for="rt-batch" [label]="(names.item(item())?.tracking === 'Serial' ? 'inventory.fields.serial' : 'inventory.fields.batch') | t">
          <input mkInput id="rt-batch" [value]="batch() ?? serial() ?? ''" (change)="setNumber($any($event.target).value)" dir="ltr" />
        </mk-field>
        @if (report(); as r) {
          <div mkReportSummary class="summary">
            <section>
              <h2>{{ 'inventory.reports.trace.vendors' | t }} <bdi dir="ltr" class="mk-num">{{ r.received | mkQty }}</bdi></h2>
              <ul>
                @for (p of r.vendors; track p.partnerId) {
                  <li><bdi dir="ltr">{{ p.code }}</bdi> · {{ partnerName(p) }} · <bdi dir="ltr" class="mk-num">{{ p.quantity | mkQty }}</bdi> · <bdi dir="ltr" class="muted">{{ p.documents.join(', ') }}</bdi></li>
                } @empty {
                  <li class="muted">{{ 'inventory.reports.trace.none' | t }}</li>
                }
              </ul>
            </section>
            <section>
              <h2>{{ 'inventory.reports.trace.customers' | t }} <bdi dir="ltr" class="mk-num">{{ r.delivered | mkQty }}</bdi></h2>
              <ul>
                @for (p of r.customers; track p.partnerId) {
                  <li><bdi dir="ltr">{{ p.code }}</bdi> · {{ partnerName(p) }} · <bdi dir="ltr" class="mk-num">{{ p.quantity | mkQty }}</bdi> · <bdi dir="ltr" class="muted">{{ p.documents.join(', ') }}</bdi></li>
                } @empty {
                  <li class="muted">{{ 'inventory.reports.trace.none' | t }}</li>
                }
              </ul>
            </section>
            <section>
              <h2>{{ 'inventory.reports.trace.now' | t }}</h2>
              <ul>
                @for (s of r.onHand; track s.locationId + (s.serialNumber ?? '')) {
                  <li><bdi dir="ltr">{{ s.warehouseCode }} / {{ s.locationCode }}</bdi> · {{ 'pickers.locationKind.' + s.locationKind | t }} · <bdi dir="ltr" class="mk-num">{{ s.quantity | mkQty }}</bdi></li>
                } @empty {
                  <li class="muted">{{ 'inventory.reports.trace.gone' | t }}</li>
                }
              </ul>
            </section>
          </div>
        }
        <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="$any(row)" /></ng-template>
      </mk-report-page>
    } @else {
      <mk-page [title]="'inventory.reports.trace.title' | t">
        <form class="choose" (submit)="$event.preventDefault(); go()">
          <mk-field for="rt-first" [label]="'inventory.fields.item' | t">
            <mk-item-picker inputId="rt-first" scanButton [value]="item()" (picked)="choose($event)" />
          </mk-field>
          <mk-field for="rt-number" [label]="'inventory.reports.trace.number' | t" [hint]="'inventory.reports.trace.numberHint' | t">
            <input mkInput id="rt-number" [value]="draft()" (input)="draft.set($any($event.target).value)" dir="ltr" />
          </mk-field>
          <mk-empty-state [title]="'inventory.reports.trace.chooseTitle' | t" [message]="'inventory.reports.trace.chooseHint' | t" [actionLabel]="item() && draft().trim() ? ('inventory.reports.trace.show' | t) : null" [compact]="true" (action)="go()" />
        </form>
      </mk-page>
    }
  `,
  styles: `
    .summary { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); }
    .summary section { padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-panel); }
    h2 { display: flex; gap: 8px; margin: 0 0 8px; font: var(--mk-title-s); }
    ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); }
    .muted { color: var(--mk-on-surface-variant); }
    .choose { display: grid; gap: 16px; max-inline-size: 520px; }
  `,
})
export class TraceReportPage {
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  protected readonly names = inject(InvNames);

  /** Query parameters: the item, and its batch or serial. */
  readonly itemId = input<string | null>(null);
  readonly batch = input<string | null>(null);
  readonly serial = input<string | null>(null);
  protected readonly item = signal<string | null>(null);
  protected readonly draft = signal('');
  protected readonly report = signal<TraceabilityReport | null>(null);
  protected readonly params = computed(() => ({ itemId: this.item(), batchNumber: this.batch(), serialNumber: this.serial() }));
  protected readonly rows = (data: TraceabilityReport) => withIds(data.movements);
  protected readonly columns = computed<GridColumn<TraceabilityReport['movements'][number]>[]>(() => [
    { field: 'date', headerKey: 'inventory.fields.date', type: 'date', sortable: true, mobile: 'meta', width: '120px' },
    { field: 'kind', headerKey: 'inventory.fields.movement', value: (m) => this.i18n.t(`inventory.kinds.${m.kind}`), groupable: true, sortable: true, mobile: 'title' },
    { field: 'sourceNumber', headerKey: 'inventory.fields.document', type: 'custom', value: (m) => m.sourceNumber, mobile: 'subtitle' },
    { field: 'partnerName', headerKey: 'inventory.reports.trace.partner', sortable: true, groupable: true },
    { field: 'warehouseCode', headerKey: 'inventory.fields.warehouse', ltr: true, groupable: true, width: '110px' },
    { field: 'locationCode', headerKey: 'inventory.fields.location', ltr: true, width: '110px' },
    { field: 'serialNumber', headerKey: 'inventory.fields.serial', ltr: true, width: '120px' },
    { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', mobile: 'status', width: '100px' },
  ]);

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => {
        this.item.set(id);
        this.draft.set(this.batch() ?? this.serial() ?? '');
        if (id) void this.names.loadItems([id]);
      });
    });
  }

  protected partnerName(p: { nameAr: string; nameEn: string }): string {
    return this.i18n.name(p);
  }

  protected choose(item: ItemDto | null): void {
    if (item) this.names.remember(item);
    this.item.set(item?.id ?? null);
  }

  protected pick(item: ItemDto | null): void {
    if (!item) return;
    this.names.remember(item);
    void this.router.navigate([], { queryParams: { itemId: item.id, batch: null, serial: null }, replaceUrl: true });
  }

  protected setNumber(value: string): void {
    this.draft.set(value);
    this.go();
  }

  protected go(): void {
    const id = this.item();
    const number = this.draft().trim();
    if (!id || !number) return;
    const serial = this.names.item(id)?.tracking === 'Serial';
    void this.router.navigate([], { queryParams: { itemId: id, batch: serial ? null : number, serial: serial ? number : null }, replaceUrl: true });
  }
}
