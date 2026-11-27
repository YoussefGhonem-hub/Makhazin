import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { SalesOpenOrderRow, SalesOpenOrdersReport } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { PartnerPicker } from '../../../shared/pickers/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { MkSwitch } from '../../../shared/ui/switch';

/**
 * Sales orders not yet delivered (`/api/sales/reports/open-orders`): each released order line with something left — ordered, delivered,
 * closed short, remaining and its value — as of a date, late ones (past the expected date) marked; for one customer or the late ones only.
 * A row opens its order.
 */
@Component({
  selector: 'mk-sales-open-orders-page',
  imports: [ReactiveFormsModule, TranslatePipe, ReportPage, GridCell, PartnerPicker, Field, MkSwitch, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="sales.reports.openOrders"
      url="/api/sales/reports/open-orders"
      [title]="'sales.reports.openOrders.title' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      [params]="params()"
      clickable
      (loaded)="report.set($any($event))"
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="oo-customer" [label]="'sales.doc.customer' | t">
        <mk-partner-picker inputId="oo-customer" [formControl]="customer" role="Customer" clearable />
      </mk-field>
      <div mkReportFilter class="late"><mk-switch [formControl]="lateOnly" [label]="'sales.reports.openOrders.lateOnly' | t" /></div>
      @if (report(); as r) {
        <p mkReportSummary class="summary">{{ 'sales.reports.openOrders.summary' | t: { orders: r.orders, late: r.lateLines } }}</p>
      }
      <ng-template mkCell="daysLate" let-row>
        @if ($any(row).daysLate > 0) {
          <mk-badge tone="danger">{{ 'sales.reports.openOrders.days' | t: { count: $any(row).daysLate } }}</mk-badge>
        }
      </ng-template>
    </mk-report-page>
  `,
  styles: `
    .late { display: flex; align-items: center; min-block-size: 40px; }
    .summary { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class OpenOrdersPage {
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly customer = new FormControl<string | null>(null);
  protected readonly lateOnly = new FormControl(false, { nonNullable: true });
  private readonly tick = signal(0);
  protected readonly report = signal<SalesOpenOrdersReport | null>(null);
  protected readonly params = computed(() => {
    this.tick();
    return { customerId: this.customer.value, lateOnly: this.lateOnly.value };
  });

  protected readonly columns = computed<GridColumn<SalesOpenOrderRow>[]>(() => {
    this.i18n.locale();
    return [
      { field: 'number', headerKey: 'sales.pending.order', ltr: true, width: '150px', mobile: 'title' },
      { field: 'date', headerKey: 'sales.doc.date', type: 'date', width: '120px' },
      { field: 'customer', headerKey: 'sales.doc.customer', groupable: true, mobile: 'subtitle' },
      { field: 'item', headerKey: 'lines.item', groupable: true },
      { field: 'ordered', headerKey: 'sales.pending.ordered', type: 'number', width: '100px' },
      { field: 'delivered', headerKey: 'sales.pending.delivered', type: 'number', width: '100px' },
      { field: 'closed', headerKey: 'sales.reports.openOrders.closed', type: 'number', width: '100px', hidden: true },
      { field: 'remaining', headerKey: 'sales.copy.remaining', type: 'number', width: '100px' },
      { field: 'expectedDate', headerKey: 'sales.doc.expectedDate', type: 'date', width: '130px', mobile: 'meta' },
      { field: 'daysLate', headerKey: 'sales.pending.lateCol', type: 'custom', width: '110px', mobile: 'status' },
      { field: 'remainingAmount', headerKey: 'sales.reports.openOrders.value', type: 'money', width: '130px' },
      { field: 'currencyCode', headerKey: 'sales.doc.currency', ltr: true, width: '80px' },
    ];
  });

  constructor() {
    this.customer.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    this.lateOnly.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  protected open(row: SalesOpenOrderRow): void {
    void this.router.navigate(['/sales/orders', row.orderId]);
  }
}
