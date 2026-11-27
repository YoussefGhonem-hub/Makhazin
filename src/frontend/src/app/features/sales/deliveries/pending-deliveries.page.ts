import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { PendingDeliveryDto } from '../../../core/api/api-sales.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { WarehousePicker } from '../../../shared/pickers/pickers';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { SALES_MODULE } from '../sales.access';
import { SalesNames } from '../shared/sales-names';
import { todayIso } from '../shared/sales-rules';

type PendingRow = PendingDeliveryDto & { id: string; late: boolean };

/**
 * What waits to leave the warehouse (ADR 0014 §8): the stock lines of released orders with something left to deliver, oldest expected date
 * first, with what is reserved for them — no prices (the storekeeper's view). One click makes the order's delivery draft for the warehouse.
 */
@Component({
  selector: 'mk-sales-pending-deliveries-page',
  imports: [ReactiveFormsModule, TranslatePipe, Page, DataGrid, GridCell, WarehousePicker, Field, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.pending.title' | t" [subtitle]="'sales.pending.subtitle' | t" width="wide">
      <div class="toolbar">
        <mk-field for="pending-warehouse" [label]="'sales.doc.warehouse' | t">
          <mk-warehouse-picker inputId="pending-warehouse" [formControl]="warehouse" clearable />
        </mk-field>
      </div>
      <mk-data-grid
        gridId="sa.pendingDeliveries"
        [rows]="rows()"
        [columns]="columns()"
        [loading]="loading()"
        [error]="error()"
        [rowActions]="actions"
        [emptyTitle]="'sales.pending.emptyTitle' | t"
        [emptyMessage]="'sales.pending.empty' | t"
        [clickable]="canOpenOrder()"
        (retry)="load()"
        (rowClick)="openOrder($event)"
      >
        <ng-template mkCell="late" let-row>
          @if ($any(row).late) {
            <mk-badge tone="danger"><mk-icon name="clock" [size]="12" />{{ 'sales.lines.late' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .toolbar { display: flex; flex-wrap: wrap; gap: 12px; margin-block-end: 12px; }
    .toolbar > * { flex: 0 1 280px; }
  `,
})
export class PendingDeliveriesPage {
  private readonly api = inject(SalesApi);
  private readonly session = inject(SessionService);
  private readonly names = inject(SalesNames);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);

  protected readonly warehouse = new FormControl<string | null>(null);
  protected readonly rows = signal<PendingRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly canOpenOrder = computed(() => this.session.can('sa.orders.view', SALES_MODULE));
  private readonly canDeliver = computed(() => this.session.can('sa.deliveries.create', SALES_MODULE));

  protected readonly columns = computed<GridColumn<PendingRow>[]>(() => {
    this.i18n.locale();
    return [
      { field: 'orderNumber', headerKey: 'sales.pending.order', ltr: true, width: '150px', mobile: 'title' },
      { field: 'orderDate', headerKey: 'sales.doc.date', type: 'date', width: '120px', mobile: 'meta' },
      { field: 'customerId', headerKey: 'sales.doc.customer', value: (r) => this.names.customer(r.customerId), groupable: true, mobile: 'subtitle' },
      { field: 'itemId', headerKey: 'lines.item', value: (r) => this.names.itemName(r.itemId), groupable: true },
      { field: 'ordered', headerKey: 'sales.pending.ordered', type: 'number', width: '110px' },
      { field: 'delivered', headerKey: 'sales.pending.delivered', type: 'number', width: '110px' },
      { field: 'remaining', headerKey: 'sales.copy.remaining', type: 'number', width: '110px' },
      { field: 'reserved', headerKey: 'sales.pending.reserved', type: 'number', width: '110px' },
      { field: 'expectedDate', headerKey: 'sales.doc.expectedDate', type: 'date', width: '130px' },
      { field: 'late', headerKey: 'sales.pending.lateCol', type: 'custom', width: '110px', mobile: 'status' },
    ];
  });

  protected readonly actions = (row: PendingRow): MenuItem[] =>
    this.canDeliver() ? [{ label: this.i18n.t('sales.orders.deliver'), icon: 'truck', command: () => void this.deliver(row) }] : [];

  constructor() {
    void this.names.loadWarehouses();
    effect(() => {
      this.session.tenant();
      untracked(() => void this.load());
    });
    this.warehouse.valueChanges.subscribe(() => void this.load());
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const today = todayIso();
      const list = await this.api.pendingDeliveries(this.warehouse.value);
      this.rows.set(list.map((r) => ({ ...r, id: r.lineId, late: !!r.expectedDate && r.expectedDate < today })));
      void this.names.loadPartners(list.map((r) => r.customerId));
      void this.names.loadItems(list.map((r) => r.itemId));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected openOrder(row: PendingRow): void {
    if (this.canOpenOrder()) void this.router.navigate(['/sales/orders', row.orderId]);
  }

  /** The order's delivery draft for the chosen warehouse (all that remains of its lines there). */
  private async deliver(row: PendingRow): Promise<void> {
    try {
      const made = await this.api.deliveryFromOrder(row.orderId, { documentDate: todayIso(), warehouseId: this.warehouse.value });
      this.notify.success('sales.copy.created', { number: made.draftReference });
      await this.router.navigate(['/sales/deliveries', made.id]);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
