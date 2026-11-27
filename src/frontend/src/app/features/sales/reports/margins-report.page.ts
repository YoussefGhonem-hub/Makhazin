import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { InvoiceMarginRow } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';

/**
 * The margin per invoice (`/api/sales/reports/invoice-margins`): each posted invoice's net sales, what credit notes took back, its cost and
 * margin in base currency. Offered only with the margin permission (the route asks for it); the cost column also needs the cost permission
 * and is left out without it. A row opens its invoice.
 */
@Component({
  selector: 'mk-sales-margins-page',
  imports: [TranslatePipe, ReportPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="sales.reports.margins"
      url="/api/sales/reports/invoice-margins"
      [title]="'sales.reports.margins.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      clickable
      (rowClick)="open($any($event))"
    />
  `,
})
export class InvoiceMarginsPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);

  protected readonly columns = computed<GridColumn<InvoiceMarginRow>[]>(() => {
    this.i18n.locale();
    const base = this.branches.company()?.baseCurrency ?? 'EGP';
    return [
      { field: 'number', headerKey: 'sales.invoices.number', ltr: true, width: '150px', mobile: 'title' },
      { field: 'date', headerKey: 'sales.doc.date', type: 'date', width: '120px', mobile: 'meta' },
      { field: 'customer', headerKey: 'sales.doc.customer', groupable: true, mobile: 'subtitle' },
      { field: 'netBase', headerKey: 'sales.reports.netSales', type: 'money', currency: base, width: '140px' },
      { field: 'creditedBase', headerKey: 'sales.reports.credited', type: 'money', currency: base, width: '130px' },
      { field: 'costBase', headerKey: 'sales.reports.cost', type: 'money', currency: base, width: '130px', sensitive: SENSITIVE.viewCost },
      { field: 'marginBase', headerKey: 'sales.reports.margin', type: 'money', currency: base, width: '130px', sensitive: SENSITIVE.viewMargin },
      { field: 'marginPercent', headerKey: 'sales.reports.marginPercent', type: 'number', width: '110px', sensitive: SENSITIVE.viewMargin },
    ];
  });

  protected open(row: InvoiceMarginRow): void {
    void this.router.navigate(['/sales/invoices', row.invoiceId]);
  }
}
