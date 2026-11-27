import { ChangeDetectionStrategy, Component, Injector, computed, effect, inject, input, runInInjectionContext, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { ListFilter } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MK_TABS } from '../../../shared/ui/tabs';
import { INVENTORY_MODULE } from '../inventory.access';
import { InvList, eq, invList } from '../shared/inv-list';
import { InvNames } from '../shared/inv-names';
import { expiryState } from '../shared/tracking';
import { MovementLink, itemNameColumn, movementColumns } from './movement-columns';

export type StockTab = 'availability' | 'locations' | 'negative' | 'batches' | 'serials' | 'movements' | 'commitments';

interface TabSpec {
  list: string;
  /** The list can be narrowed to one warehouse. */
  byWarehouse: boolean;
  extra?: ListFilter[];
  sort?: { field: string; desc?: boolean };
}

const TABS: Record<StockTab, TabSpec> = {
  availability: { list: 'inv.availability', byWarehouse: true },
  locations: { list: 'inv.stock', byWarehouse: true },
  negative: { list: 'inv.stock', byWarehouse: true, extra: [eq('isNegative', true)] },
  batches: { list: 'inv.batches', byWarehouse: false, sort: { field: 'expiryDate' } },
  serials: { list: 'inv.serials', byWarehouse: false, extra: [eq('status', 'InStock')] },
  movements: { list: 'inv.movements', byWarehouse: true, sort: { field: 'entryNumber', desc: true } },
  commitments: { list: 'inv.commitments', byWarehouse: true, extra: [eq('status', 'Open')] },
};

/** The conditions of a tab for a warehouse. Pure. */
export function stockFilters(tab: StockTab, warehouseId: string | null): ListFilter[] {
  const spec = TABS[tab];
  return [...(spec.extra ?? []), ...(spec.byWarehouse && warehouseId ? [eq('warehouseId', warehouseId)] : [])];
}

type Row = Record<string, unknown> & { id: string };

/**
 * Stock on hand (P9–P10, SPEC §5.6–§5.7): per item and warehouse with what is reserved and expected; per location and batch; what is
 * below zero; batches with their expiry; serials in stock; every movement; the open reservations and expected receipts. Each is a server
 * list with search, filters, saved filters, group-by and Excel or PDF. No cost here: values are in the valuation report.
 */
@Component({
  selector: 'mk-inv-stock-page',
  imports: [TranslatePipe, QuantityPipe, DatePipe, Page, DataGrid, GridCell, Badge, MkSelect, MK_TABS, MovementLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.stock.title' | t" [subtitle]="'inventory.stock.hint' | t" width="wide">
      @if (warehouseOptions().length > 2 && spec().byWarehouse) {
        <mk-select mkActions class="warehouse" inputId="stock-warehouse" [options]="warehouseOptions()" [value]="warehouseId()" (valueChange)="setWarehouse($any($event))" [ariaLabel]="'inventory.fields.warehouse' | t" filter />
      }
      <mk-tabs [value]="current()" (valueChange)="select($any($event))">
        <mk-tab-list [ariaLabel]="'inventory.stock.title' | t">
          @for (key of tabs; track key) {
            <mk-tab [value]="key">{{ 'inventory.stock.tabs.' + key | t }}</mk-tab>
          }
        </mk-tab-list>
      </mk-tabs>
      @if (list(); as source) {
        <mk-data-grid [gridId]="'inv.stock.' + current()" [source]="source" [clickable]="clickable()" [emptyTitle]="'inventory.stock.empty.' + current() | t" [emptyMessage]="'inventory.stock.emptyHint' | t" (rowClick)="open($any($event))">
          <ng-template mkCell="quantity" let-row><bdi dir="ltr" class="mk-num" [class.bad]="$any(row).quantity < 0">{{ $any(row).quantity | mkQty }}</bdi></ng-template>
          <ng-template mkCell="available" let-row><bdi dir="ltr" class="mk-num strong" [class.bad]="$any(row).available < 0">{{ $any(row).available | mkQty }}</bdi></ng-template>
          <ng-template mkCell="expiryDate" let-row>
            @if ($any(row).expiryDate; as date) {
              <span class="expiry">{{ date | mkDate }}
                @if (expiry(date) === 'expired') {
                  <mk-badge tone="danger">{{ 'inventory.tracking.expired' | t }}</mk-badge>
                } @else if (expiry(date) === 'soon') {
                  <mk-badge tone="warning">{{ 'inventory.tracking.soon' | t }}</mk-badge>
                }
              </span>
            }
          </ng-template>
          <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="$any(row)" /></ng-template>
        </mk-data-grid>
      }
    </mk-page>
  `,
  styles: `
    .warehouse { min-inline-size: 220px; }
    mk-tabs { margin-block-end: 12px; }
    .bad { color: var(--mk-error); }
    .strong { font-weight: 600; }
    .expiry { display: inline-flex; align-items: center; gap: 6px; }
  `,
})
export class StockPage {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly names = inject(InvNames);

  /** Query parameters: the tab and the warehouse (links from alerts and the home page). */
  readonly tab = input<StockTab | null>(null);
  readonly warehouse = input<string | null>(null);

  protected readonly tabs = Object.keys(TABS) as StockTab[];
  protected readonly current = computed<StockTab>(() => ((this.tab() ?? '') in TABS ? (this.tab() as StockTab) : 'availability'));
  protected readonly spec = computed(() => TABS[this.current()]);
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly list = signal<InvList<Row> | null>(null);
  protected readonly clickable = computed(() => ['availability', 'locations', 'negative', 'batches', 'serials'].includes(this.current()));
  protected readonly warehouseOptions = computed(() => [
    { value: null as string | null, label: this.i18n.t('inventory.fields.allWarehouses') },
    ...this.names.warehouses().map((w) => ({ value: w.id as string | null, label: this.i18n.name(w), hint: w.code })),
  ]);
  private readonly filters = signal<ListFilter[]>([]);

  constructor() {
    void this.names.loadWarehouses();
    effect(() => {
      const from = this.warehouse();
      untracked(() => this.warehouseId.set(from));
    });
    effect(() => {
      const tab = this.current();
      untracked(() => this.build(tab));
    });
  }

  private columns(tab: StockTab): Record<string, Partial<GridColumn<Row>>> {
    const name = itemNameColumn<Row & { itemName?: string; itemNameEn?: string }>(this.i18n) as Partial<GridColumn<Row>>;
    const code = { ltr: true, width: '140px', mobile: 'meta' as const };
    switch (tab) {
      case 'availability':
        return { warehouseCode: { ltr: true, mobile: 'subtitle', width: '120px' }, itemCode: code, itemName: name, available: { type: 'custom', mobile: 'status' }, unitCode: { ltr: true, width: '90px' } };
      case 'locations':
      case 'negative':
        return { warehouseCode: { ltr: true, width: '110px' }, locationCode: { ltr: true, mobile: 'subtitle', width: '120px' }, itemCode: code, itemName: name, batchNumber: { ltr: true }, expiryDate: { type: 'custom' }, quantity: { type: 'custom', mobile: 'status' }, unitCode: { ltr: true, width: '90px' } };
      case 'batches':
        return { itemCode: code, itemName: name, number: { ltr: true, mobile: 'subtitle' }, expiryDate: { type: 'custom', mobile: 'meta' }, onHand: { mobile: 'status' } };
      case 'serials':
        return { itemCode: code, itemName: name, number: { ltr: true, mobile: 'subtitle' }, status: { mobile: 'status' }, warehouseCode: { ltr: true } };
      case 'movements':
        return { ...movementColumns<Row & import('./movement-columns').MovementRow>(), itemName: name } as Record<string, Partial<GridColumn<Row>>>;
      default:
        return { itemCode: code, itemName: name, sourceNumber: { type: 'custom', mobile: 'subtitle' }, warehouseCode: { ltr: true }, quantity: { type: 'custom', mobile: 'status' }, unitCode: { ltr: true, width: '90px' } };
    }
  }

  private build(tab: StockTab): void {
    const spec = TABS[tab];
    this.filters.set(stockFilters(tab, this.warehouseId()));
    const source = runInInjectionContext(this.injector, () => invList<Row>(spec.list, { fixed: this.filters, sort: spec.sort, columns: this.columns(tab) }));
    this.list.set(source);
    void source.load();
  }

  protected setWarehouse(id: string | null): void {
    this.warehouseId.set(id);
    this.filters.set(stockFilters(this.current(), id));
    void this.list()?.refilter();
    void this.router.navigate([], { queryParams: { warehouse: id }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected select(tab: StockTab): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'availability' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected expiry(date: string) {
    return expiryState(date, todayIso());
  }

  protected open(row: Row): void {
    switch (this.current()) {
      case 'batches':
        void this.router.navigate(['/inventory/batches', row.id]);
        break;
      case 'serials':
        void this.router.navigate(['/inventory/serials', row.id]);
        break;
      default:
        if (typeof row['itemId'] === 'string' && this.session.can('inv.items.view', INVENTORY_MODULE)) void this.router.navigate(['/inventory/items', row['itemId']]);
    }
  }
}
