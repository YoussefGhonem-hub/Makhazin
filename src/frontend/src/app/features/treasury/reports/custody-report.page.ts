import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { CustodyReport, CustodyRow } from '../../../core/api/api-treasury.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Icon } from '../../../shared/ui/icon/icon';
import { TREASURY_MODULE } from '../treasury.access';

type Row = CustodyRow & { id: string };

/**
 * Open custody at a date: per employee and currency what was advanced, settled and is still held, since when, and the
 * total against the employee-custody account's ledger balance (they should agree).
 */
@Component({
  selector: 'mk-custody-report-page',
  imports: [TranslatePipe, MoneyPipe, ReportPage, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="tr.custodyReport"
      url="/api/treasury/reports/custody"
      [title]="'treasury.reports.custody' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      [rowsOf]="rowsOf"
      [exportable]="canExport()"
      [printable]="canExport()"
      clickable
      (loaded)="report.set($any($event))"
      (rowClick)="open($event)"
    >
      <div mkReportSummary>
        @if (report(); as r) {
          <p class="verdict" [class.off]="r.totalBase !== r.ledgerBalanceBase" role="status">
            <mk-icon [name]="r.totalBase === r.ledgerBalanceBase ? 'check-circle' : 'exclamation-triangle'" [size]="20" />
            <span>
              {{ 'treasury.custodyReport.total' | t }} <bdi dir="ltr" class="mk-num">{{ r.totalBase | mkMoney: r.baseCurrency }}</bdi> ·
              {{ 'treasury.custodyReport.ledger' | t }} <bdi dir="ltr" class="mk-num">{{ r.ledgerBalanceBase | mkMoney: r.baseCurrency }}</bdi>
            </span>
          </p>
        }
      </div>
    </mk-report-page>
  `,
  styles: `
    .verdict { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-success); color: var(--mk-on-success); font: var(--mk-body-m); }
    .verdict.off { background: var(--mk-danger); color: var(--mk-on-danger); }
  `,
})
export class CustodyReportPage {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);

  protected readonly report = signal<CustodyReport | null>(null);
  protected readonly canExport = computed(() => this.session.can('tr.reports.export', TREASURY_MODULE));
  protected readonly rowsOf = (data: unknown): Row[] => ((data as CustodyReport).rows ?? []).map((r) => ({ ...r, id: `${r.custodianId}:${r.currencyCode}` }));
  protected readonly columns = computed<GridColumn<Row>[]>(() => {
    const base = this.report()?.baseCurrency;
    return [
      { field: 'code', headerKey: 'treasury.account.code', ltr: true, width: '110px', mobile: 'meta' },
      { field: 'name', headerKey: 'treasury.custodians.name', mobile: 'title', value: (r) => (this.i18n.locale() === 'ar' ? r.nameAr : r.nameEn) },
      { field: 'currencyCode', headerKey: 'treasury.voucher.currency', ltr: true, width: '90px', groupable: true },
      { field: 'advanced', headerKey: 'treasury.custodyReport.advanced', type: 'money' },
      { field: 'settled', headerKey: 'treasury.custodyReport.settled', type: 'money' },
      { field: 'balance', headerKey: 'treasury.custodians.holds', type: 'money', mobile: 'meta' },
      { field: 'balanceBase', headerKey: 'treasury.custodyReport.balanceBase', type: 'money', currency: base },
      { field: 'oldestOpenAdvance', headerKey: 'treasury.custodyReport.oldest', type: 'date', width: '130px' },
      { field: 'daysOpen', headerKey: 'treasury.custodians.daysOpen', type: 'number', width: '110px', mobile: 'subtitle' },
      { field: 'lastMovement', headerKey: 'treasury.custodyReport.last', type: 'date', width: '130px', hidden: true },
    ];
  });

  protected open(row: Row): void {
    if (this.session.can('tr.custody.view', TREASURY_MODULE)) void this.router.navigate(['/treasury/custody', row.custodianId]);
  }
}
