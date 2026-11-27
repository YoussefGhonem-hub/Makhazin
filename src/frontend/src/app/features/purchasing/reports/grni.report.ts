import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { GrniReport, GrniRow } from '../../../core/api/api-purchasing.types';
import { AmountPipe, TranslatePipe } from '../../../core/i18n/pipes';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { PU_TYPES } from '../purchasing.access';

/**
 * Goods received not invoiced (ADR 0013 §9, `/purchasing/reports/grni`): per vendor and order,
 * received − billed − returned + debit notes at a date, against the GRNI accounts' balance, with
 * whether they reconcile. Amounts are costs in the base currency; the server needs every branch.
 */
@Component({
  selector: 'mk-pu-grni-report',
  imports: [TranslatePipe, AmountPipe, ReportPage, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pu.reports.grni"
      url="/api/purchasing/reports/grni"
      [title]="'purchasing.reports.grni.title' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      clickable
      (loaded)="data.set($any($event))"
      (rowClick)="open($any($event))"
    >
      @if (data(); as d) {
        <div mkReportSummary class="summary mk-panel">
          <div><span>{{ 'purchasing.reports.grni.total' | t }}</span><bdi dir="ltr" class="mk-num">{{ d.total | mkAmount: d.baseCurrency }}</bdi></div>
          <div><span>{{ 'purchasing.reports.grni.ledger' | t }}</span><bdi dir="ltr" class="mk-num">{{ d.ledger | mkAmount: d.baseCurrency }}</bdi></div>
          <div><span>{{ 'purchasing.reports.grni.difference' | t }}</span><bdi dir="ltr" class="mk-num">{{ d.difference | mkAmount: d.baseCurrency }}</bdi></div>
          @if (d.isReconciled) {
            <mk-badge tone="success"><mk-icon name="check-circle" [size]="14" />{{ 'purchasing.reports.grni.reconciled' | t }}</mk-badge>
          } @else {
            <mk-badge tone="danger"><mk-icon name="exclamation-triangle" [size]="14" />{{ 'purchasing.reports.grni.notReconciled' | t }}</mk-badge>
          }
        </div>
      }
    </mk-report-page>
  `,
  styles: `
    .summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; padding: 12px 16px; border-radius: var(--mk-card-radius); }
    .summary div { display: grid; gap: 2px; }
    .summary span { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .summary bdi { font: var(--mk-title-s); }
  `,
})
export class GrniReportPage {
  private readonly router = inject(Router);
  protected readonly data = signal<GrniReport | null>(null);
  protected readonly columns = computed<GridColumn<GrniRow>[]>(() => {
    const base = this.data()?.baseCurrency;
    return [
      { field: 'vendorCode', headerKey: 'purchasing.reports.code', ltr: true, mobile: 'meta' },
      { field: 'vendorName', headerKey: 'purchasing.fields.vendor', mobile: 'subtitle', groupable: true },
      { field: 'orderNumber', headerKey: 'purchasing.types.order', ltr: true, mobile: 'title' },
      { field: 'received', headerKey: 'purchasing.reports.grni.received', type: 'money', currency: base },
      { field: 'billed', headerKey: 'purchasing.reports.grni.billed', type: 'money', currency: base },
      { field: 'returned', headerKey: 'purchasing.reports.grni.returned', type: 'money', currency: base },
      { field: 'debitNotes', headerKey: 'purchasing.reports.grni.debitNotes', type: 'money', currency: base },
      { field: 'open', headerKey: 'purchasing.reports.grni.open', type: 'money', currency: base },
    ];
  });

  protected open(row: GrniRow): void {
    void this.router.navigate([PU_TYPES.order.route, row.orderId]);
  }
}
