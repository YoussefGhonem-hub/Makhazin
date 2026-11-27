import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import type { StatementDto } from '../../../core/api/api-accounting.types';
import { formatDate } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PreferencesService } from '../../../core/theme/preferences.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { ChangeChip } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { TicketCard } from '../../../shared/ui/ticket-card';
import { CompanyScope } from '../common/company-scope';
import { LedgerFilterField, LedgerFilterFields, LedgerFilters, fiscalStart, ledgerParams, startFilters } from './report-filters';
import { StatementRow, changePercent, statementRows } from './report-rows';

export type StatementKind = 'income-statement' | 'balance-sheet' | 'cash-flow';

const TITLES: Record<StatementKind, string> = {
  'income-statement': 'accounting.reports.incomeStatement',
  'balance-sheet': 'accounting.reports.balanceSheet',
  'cash-flow': 'accounting.reports.cashFlow',
};
const RESULTS: Record<StatementKind, string> = {
  'income-statement': 'accounting.reports.netProfit',
  'balance-sheet': 'accounting.reports.totalAssets',
  'cash-flow': 'accounting.reports.netCash',
};

/**
 * The financial statements (P5, SPEC §8.6): the income statement, the balance sheet and the cash flow,
 * which one the route says (`data.statement`). Each compares with the previous period or the same
 * period a year earlier; an account's line opens its statement.
 */
@Component({
  selector: 'mk-statement-page',
  imports: [TranslatePipe, AmountPipe, DigitsPipe, MoneyPipe, NumberPipe, GridCell, LedgerFilterFields, ReportPage, ChangeChip, Icon, MkCheckbox, SkeletonList, TicketCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scope.companyId() && filters(); as f) {
      <mk-report-page
        [gridId]="'gl.reports.' + kind"
        [url]="'/api/accounting/reports/' + kind"
        [title]="titleKey | t"
        [columns]="columns()"
        [filters]="[]"
        [params]="params()"
        [rowsOf]="rowsOf()"
        [pageSize]="200"
        clickable
        (loaded)="report.set($any($event))"
        (rowClick)="open($event)"
      >
        <mk-ledger-filters mkReportFilter [value]="f" (valueChange)="filters.set($event)" [fields]="fields" />
        <div mkReportFilter class="checks"><mk-checkbox [value]="hideEmpty()" (valueChange)="hideEmpty.set($event)" [label]="'accounting.reports.hideEmpty' | t" /></div>
        <div mkReportSummary class="summary">
          @if (report(); as r) {
            <mk-ticket-card pine class="hero">
              <p class="h-label">{{ resultKey | t }}</p>
              <p class="h-value"><bdi dir="ltr" class="mk-num">{{ r.result | mkMoney: r.currencyCode }}</bdi></p>
              <div mkStub class="h-stub">
                <span>{{ range(r) }}</span>
                @if (r.compareResult !== null && r.compareResult !== undefined) {
                  <span class="h-compare"><bdi dir="ltr" class="mk-num">{{ r.compareResult | mkMoney: r.currencyCode }}</bdi>@if (resultPercent() !== null) { <span class="pct"><bdi dir="ltr">{{ resultPercent()! / 100 | mkNumber: { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' } }}</bdi></span>}</span>
                }
              </div>
            </mk-ticket-card>
            <div class="notes">
              <p class="check" [class.off]="!r.balanced" role="status"><mk-icon [name]="r.balanced ? 'check-circle' : 'exclamation-triangle'" [size]="18" />{{ 'accounting.reports.check.' + kind + (r.balanced ? '.ok' : '.off') | t }}</p>
              <p class="help">{{ 'accounting.reports.help.' + kind | t }}</p>
              @if (f.branchId && !r.balanced) {
                <p class="help">{{ 'accounting.reports.branchHint' | t }}</p>
              }
            </div>
          }
        </div>
        <ng-template mkCell="label" let-row>
          <span [class]="'label ' + $any(row).kind" [style.padding-inline-start.px]="$any(row).indent * 24">
            @if ($any(row).accountCode; as code) {
              <bdi dir="ltr" class="code">{{ code | mkDigits }}</bdi>
            }
            {{ label($any(row)) }}
          </span>
        </ng-template>
        <ng-template mkCell="amount" let-row>@if ($any(row).kind !== 'section') {<bdi dir="ltr" [class]="'mk-num ' + $any(row).kind">{{ $any(row).amount | mkAmount: scope.baseCurrency() }}</bdi>}</ng-template>
        <ng-template mkCell="compare" let-row>@if ($any(row).kind !== 'section' && $any(row).compare !== null) {<bdi dir="ltr" [class]="'mk-num ' + $any(row).kind">{{ $any(row).compare | mkAmount: scope.baseCurrency() }}</bdi>}</ng-template>
        <ng-template mkCell="change" let-row>@if ($any(row).kind !== 'section' && $any(row).change !== null) {<bdi dir="ltr" [class]="'mk-num ' + $any(row).kind">{{ $any(row).change | mkAmount: scope.baseCurrency() }}</bdi>}</ng-template>
        <ng-template mkCell="percent" let-row>@if ($any(row).percent !== null) {<mk-change-chip [value]="$any(row).percent" [higherIsBetter]="better($any(row))" />}</ng-template>
      </mk-report-page>
    } @else {
      <div class="wait"><mk-skeleton-list [count]="8" /></div>
    }
  `,
  styles: `
    .checks { display: flex; align-items: end; padding-block-end: 8px; }
    .summary { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
    @media (min-width: 900px) { .summary { grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); align-items: center; } }
    .h-label { margin: 0; font: var(--mk-body-m); opacity: 0.85; }
    .h-value { margin: 4px 0 0; font: var(--mk-headline-s); }
    .h-stub { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; font: var(--mk-body-m); }
    .h-compare { display: inline-flex; gap: 8px; }
    .pct { font-weight: 700; }
    .notes { display: grid; gap: 6px; }
    .check { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); color: var(--mk-primary); }
    .check.off { color: var(--mk-error); }
    .help { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .label { display: inline-flex; gap: 8px; }
    .section, .total, .result { font-weight: 600; }
    .section { color: var(--mk-on-surface-variant); }
    .result { color: var(--mk-primary); }
    .code { color: var(--mk-on-surface-variant); }
    .wait { padding: 24px; }
  `,
})
export class StatementPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  protected readonly scope = inject(CompanyScope);
  protected readonly kind = inject(ActivatedRoute).snapshot.data['statement'] as StatementKind;

  readonly from = input<string | null>(null);
  readonly to = input<string | null>(null);
  readonly branchId = input<string | null>(null);

  protected readonly titleKey = TITLES[this.kind];
  protected readonly resultKey = RESULTS[this.kind];
  protected readonly fields: readonly LedgerFilterField[] = this.kind === 'balance-sheet' ? ['company', 'asOf', 'branch', 'costCenter', 'compare'] : ['company', 'period', 'branch', 'costCenter', 'compare'];
  protected readonly filters = signal<LedgerFilters | null>(null);
  protected readonly hideEmpty = signal(true);
  protected readonly report = signal<StatementDto | null>(null);

  protected readonly params = computed(() => ledgerParams(this.filters()!, this.scope.companyId()));
  protected readonly rowsOf = computed(() => {
    const hide = this.hideEmpty();
    return (data: unknown) => statementRows(data as StatementDto, hide);
  });
  protected readonly resultPercent = computed(() => {
    const r = this.report();
    return r ? changePercent(r.result, r.compareResult) : null;
  });
  protected readonly columns = computed<GridColumn<StatementRow>[]>(() => {
    const compared = this.filters()?.compare !== 'None';
    const columns: GridColumn<StatementRow>[] = [
      { field: 'label', headerKey: 'accounting.reports.item', type: 'custom', sortable: false, value: (r) => `${r.accountCode ?? ''} ${this.label(r)}`, mobile: 'title' },
      { field: 'amount', headerKey: 'accounting.reports.amount', type: 'custom', align: 'end', sortable: false, width: '170px', value: (r) => r.amount, mobile: 'meta' },
    ];
    if (compared) {
      columns.push({ field: 'compare', headerKey: 'accounting.reports.compareAmount', type: 'custom', align: 'end', sortable: false, width: '170px', value: (r) => r.compare, mobile: 'meta' });
      columns.push({ field: 'change', headerKey: 'accounting.reports.change', type: 'custom', align: 'end', sortable: false, width: '150px', value: (r) => r.change, mobile: 'none' });
      columns.push({ field: 'percent', headerKey: 'accounting.reports.changePercent', type: 'custom', align: 'end', sortable: false, width: '110px', value: (r) => r.percent, mobile: 'status' });
    }
    return columns;
  });

  constructor() {
    effect(() => {
      const company = this.scope.company();
      untracked(() => {
        if (company && !this.filters()) this.filters.set(startFilters(company, { from: this.from(), to: this.to(), branchId: this.branchId() }));
        else this.filters.update((f) => (f ? { ...f, branchId: null, costCenterId: null } : f));
      });
    });
  }

  protected label(row: StatementRow): string {
    return this.i18n.locale() === 'ar' ? row.labelAr : row.labelEn;
  }

  /** Higher costs and expenses are worse; anything else is better. */
  protected better(row: StatementRow): boolean {
    return !/^(costOfSales|operatingExpenses|otherExpenses|incomeTax|currentLiabilities|nonCurrentLiabilities|totalLiabilities)(\.|$)/.test(row.key);
  }

  protected range(report: StatementDto): string {
    return report.from === report.to ? this.i18n.t('accounting.reports.asOfDate', { date: this.date(report.to) }) : this.i18n.t('accounting.reports.fromTo', { from: this.date(report.from), to: this.date(report.to) });
  }

  private date(value: string): string {
    return formatDate(value, this.prefs.locale(), this.prefs.digitStyle());
  }

  protected open(row: object): void {
    const r = row as StatementRow;
    if (!r.accountId) return;
    const f = this.filters();
    const to = f?.to ?? null;
    const from = this.kind === 'balance-sheet' && to ? fiscalStart(this.scope.company(), to) : f?.from;
    void this.router.navigate(['/accounting/reports/general-ledger'], { queryParams: { accountId: r.accountId, from, to, branchId: f?.branchId, costCenterId: f?.costCenterId } });
  }
}
