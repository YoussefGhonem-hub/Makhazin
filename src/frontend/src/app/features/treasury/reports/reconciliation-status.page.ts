import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { ReconciliationStatusRow } from '../../../core/api/api-treasury.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { GridCell } from '../../../shared/data-grid/data-grid';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { TREASURY_MODULE } from '../treasury.access';

type Row = ReconciliationStatusRow & { id: string };

/** Each bank account's reconciliation: when it was last reconciled, the one in progress, and statement lines still unmatched. */
@Component({
  selector: 'mk-reconciliation-status-page',
  imports: [TranslatePipe, ReportPage, GridCell, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="tr.reconciliationStatus"
      url="/api/treasury/reports/reconciliation-status"
      [title]="'treasury.reports.reconciliation' | t"
      [columns]="columns()"
      [filters]="['company']"
      [rowsOf]="rowsOf"
      [exportable]="canExport()"
      [printable]="canExport()"
      clickable
      (rowClick)="open($event)"
    >
      <ng-template mkCell="openReconciliationDate" let-row>
        @if ($any(row).openReconciliationId) {
          <mk-badge tone="warning">{{ 'treasury.reconStatus.inProgress' | t }}</mk-badge>
        } @else {
          <mk-badge tone="neutral">{{ 'treasury.reconStatus.none' | t }}</mk-badge>
        }
      </ng-template>
    </mk-report-page>
  `,
})
export class ReconciliationStatusPage {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);

  protected readonly canExport = computed(() => this.session.can('tr.reports.export', TREASURY_MODULE));
  protected readonly rowsOf = (data: unknown): Row[] => ((data as ReconciliationStatusRow[]) ?? []).map((r) => ({ ...r, id: r.accountId }));
  protected readonly columns = computed<GridColumn<Row>[]>(() => [
    { field: 'code', headerKey: 'treasury.account.code', ltr: true, width: '110px', mobile: 'meta' },
    { field: 'name', headerKey: 'treasury.reconStatus.bank', mobile: 'title', value: (r) => (this.i18n.locale() === 'ar' ? r.nameAr : r.nameEn) },
    { field: 'currencyCode', headerKey: 'treasury.voucher.currency', ltr: true, width: '90px', groupable: true },
    { field: 'lastReconciledOn', headerKey: 'treasury.reconStatus.last', type: 'date', width: '140px', mobile: 'subtitle' },
    { field: 'lastStatementBalance', headerKey: 'treasury.reconStatus.lastBalance', type: 'money' },
    { field: 'openReconciliationDate', headerKey: 'treasury.reconStatus.open', type: 'custom', width: '140px', mobile: 'status' },
    { field: 'lastStatementDate', headerKey: 'treasury.reconStatus.lastStatement', type: 'date', width: '140px' },
    { field: 'unmatchedStatementLines', headerKey: 'treasury.reconStatus.unmatched', type: 'number', width: '110px', mobile: 'meta' },
    { field: 'unmatchedStatementAmount', headerKey: 'treasury.reconStatus.unmatchedAmount', type: 'money' },
    { field: 'bookBalance', headerKey: 'treasury.reconciliation.bookBalance', type: 'money', sensitive: 'sensitive.viewTreasuryBalances' },
  ]);

  protected open(row: Row): void {
    if (row.openReconciliationId) void this.router.navigate(['/treasury/reconciliations', row.openReconciliationId]);
    else void this.router.navigate(['/treasury/accounts', row.accountId], { queryParams: { tab: 'bank' } });
  }
}
