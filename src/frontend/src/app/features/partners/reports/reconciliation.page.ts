import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { PartnerDifferenceRow, PartnerReconciliationReport, PartnerReconciliationRow } from '../../../core/api/api-partners.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Icon } from '../../../shared/ui/icon/icon';
import { PARTNERS, PARTNERS_MODULE } from '../partners.access';

type Row = PartnerReconciliationRow & { id: string };

/**
 * The subledger against the receivable, payable and advances accounts at a date (ADR 0007): per account, the ledger
 * balance, the revaluation entries apart, the open items and the difference; then every partner that differs, and how
 * many items disagree with their own settlements. It needs access to every branch.
 */
@Component({
  selector: 'mk-partner-reconciliation-page',
  imports: [TranslatePipe, DigitsPipe, MoneyPipe, ReportPage, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="partners.reconciliation"
      url="/api/partners/reports/reconciliation"
      [title]="'partners.reports.reconciliation' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      [rowsOf]="rowsOf"
      [exportable]="canExport()"
      [printable]="canExport()"
      (loaded)="report.set($any($event))"
    >
      <div mkReportSummary class="summary">
        @if (report(); as r) {
          <p class="verdict" [class.off]="!r.isReconciled" role="status">
            <mk-icon [name]="r.isReconciled ? 'check-circle' : 'exclamation-triangle'" [size]="20" />
            {{ (r.isReconciled ? 'partners.reconciliation.ok' : 'partners.reconciliation.off') | t }}
          </p>
          @if (r.inconsistentItems) {
            <p class="note">{{ 'partners.reconciliation.inconsistent' | t: { count: r.inconsistentItems } }}</p>
          }
          @if (r.differences.length) {
            <section aria-labelledby="differences-title">
              <h2 id="differences-title">{{ 'partners.reconciliation.byPartner' | t }}</h2>
              <div class="wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{{ 'partners.ledger.partner' | t }}</th>
                      <th scope="col">{{ 'partners.reconciliation.account' | t }}</th>
                      <th scope="col" class="num">{{ 'partners.reconciliation.ledgerBalance' | t }}</th>
                      <th scope="col" class="num">{{ 'partners.reconciliation.subledger' | t }}</th>
                      <th scope="col" class="num">{{ 'partners.reconciliation.difference' | t }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (d of r.differences; track $index) {
                      <tr>
                        <td>
                          @if (d.partnerId) {
                            <button type="button" class="link" (click)="open(d)"><bdi dir="ltr">{{ d.partnerCode ?? '' | mkDigits }}</bdi> <span dir="auto">{{ d.partnerName }}</span></button>
                          } @else {
                            {{ 'partners.reconciliation.noPartner' | t }}
                          }
                        </td>
                        <td><bdi dir="ltr">{{ d.accountCode | mkDigits }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ d.ledgerBalance | mkMoney: r.baseCurrency }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ d.subledger | mkMoney: r.baseCurrency }}</bdi></td>
                        <td class="num bad"><bdi dir="ltr" class="mk-num">{{ d.difference | mkMoney: r.baseCurrency }}</bdi></td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </section>
          }
        }
        <p class="note">{{ 'partners.reconciliation.help' | t }}</p>
      </div>
    </mk-report-page>
  `,
  styles: `
    .summary { display: grid; gap: 12px; }
    .verdict { display: flex; align-items: center; gap: 10px; margin: 0; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-success); color: var(--mk-on-success); font: var(--mk-title-s); }
    .verdict.off { background: var(--mk-danger); color: var(--mk-on-danger); }
    .note { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    h2 { margin: 0 0 8px; font: var(--mk-title-s); }
    .wrap { overflow-x: auto; }
    table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; white-space: nowrap; }
    .bad { color: var(--mk-error); }
    .link { padding: 0; border: 0; background: none; color: var(--mk-primary); font: inherit; cursor: pointer; text-align: start; }
    .link:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; border-radius: 4px; }
  `,
})
export class PartnerReconciliationPage {
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);

  protected readonly report = signal<PartnerReconciliationReport | null>(null);
  protected readonly canExport = computed(() => this.session.can(perm(PARTNERS.reports, 'export'), PARTNERS_MODULE));

  protected readonly rowsOf = (data: unknown): Row[] => ((data as PartnerReconciliationReport).accounts ?? []).map((a) => ({ ...a, id: a.accountId }));

  protected readonly columns = computed<GridColumn<Row>[]>(() => {
    const currency = this.report()?.baseCurrency;
    return [
      { field: 'accountCode', headerKey: 'partners.reconciliation.accountCode', ltr: true, width: '130px', mobile: 'meta' },
      { field: 'name', headerKey: 'partners.reconciliation.account', mobile: 'title', value: (r) => (this.i18n.locale() === 'ar' ? r.accountNameAr : r.accountNameEn) },
      { field: 'ledgerBalance', headerKey: 'partners.reconciliation.ledgerBalance', type: 'money', currency, mobile: 'meta' },
      { field: 'revaluation', headerKey: 'partners.reconciliation.revaluation', type: 'money', currency },
      { field: 'subledger', headerKey: 'partners.reconciliation.subledger', type: 'money', currency, mobile: 'meta' },
      { field: 'difference', headerKey: 'partners.reconciliation.difference', type: 'money', currency, mobile: 'subtitle' },
    ];
  });

  protected open(row: PartnerDifferenceRow): void {
    if (row.partnerId) void this.router.navigate(['/partners', row.partnerId], { queryParams: { tab: 'ledger' } });
  }
}
