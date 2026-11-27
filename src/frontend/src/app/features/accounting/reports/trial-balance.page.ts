import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { TrialBalanceDto } from '../../../core/api/api-accounting.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { CompanyScope } from '../common/company-scope';
import { LedgerFilterFields, LedgerFilters, ledgerParams, startFilters } from './report-filters';
import { TrialBalanceDetail, TrialBalanceView, trialBalanceLevel, trialBalanceRows } from './report-rows';

const MONEY = ['openingDebit', 'openingCredit', 'periodDebit', 'periodCredit', 'closingDebit', 'closingCredit'] as const;

/**
 * The trial balance (P5, SPEC §8.6): opening, movement and closing of every account, at any level of
 * the chart or as a tree. A row opens the account's statement for the same period.
 */
@Component({
  selector: 'mk-trial-balance-page',
  imports: [TranslatePipe, AmountPipe, DigitsPipe, MoneyPipe, NamePipe, GridCell, LedgerFilterFields, ReportPage, MkCheckbox, MkSelect, Field, Icon, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scope.companyId() && filters(); as f) {
      <mk-report-page
        gridId="gl.reports.trialBalance"
        url="/api/accounting/reports/trial-balance"
        [title]="'accounting.reports.trialBalance' | t"
        [columns]="columns()"
        [filters]="[]"
        [params]="params()"
        [rowsOf]="rowsOf()"
        [pageSize]="100"
        clickable
        (loaded)="report.set($any($event))"
        (rowClick)="open($event)"
      >
        <mk-ledger-filters mkReportFilter [value]="f" (valueChange)="filters.set($event)" [fields]="['company', 'period', 'branch', 'costCenter']" />
        <mk-field mkReportFilter for="tb-detail" [label]="'accounting.reports.detail' | t"><mk-select inputId="tb-detail" [options]="detailOptions()" [value]="detail()" (valueChange)="detail.set($any($event))" /></mk-field>
        <div mkReportFilter class="checks">
          <mk-checkbox [value]="includeZero()" (valueChange)="includeZero.set($event)" [label]="'accounting.reports.includeZero' | t" />
          <mk-checkbox [value]="excludeClosing()" (valueChange)="excludeClosing.set($event)" [label]="'accounting.reports.excludeClosing' | t" />
        </div>
        <div mkReportSummary>
          @if (report(); as r) {
            <p class="check" [class.off]="difference() !== 0" role="status">
              <mk-icon [name]="difference() === 0 ? 'check-circle' : 'exclamation-triangle'" [size]="18" />
              @if (difference() === 0) {
                {{ 'accounting.reports.balanced' | t }} <bdi dir="ltr" class="mk-num">{{ r.totals.closingDebit | mkMoney: r.currencyCode }}</bdi>
              } @else {
                {{ 'accounting.reports.unbalanced' | t }} <bdi dir="ltr" class="mk-num">{{ difference() | mkMoney: r.currencyCode }}</bdi>
              }
            </p>
          }
        </div>
        <ng-template mkCell="code" let-row><bdi dir="ltr">{{ $any(row).code | mkDigits }}</bdi></ng-template>
        <ng-template mkCell="name" let-row><span class="name" [class.group]="$any(row).isGroup" [style.padding-inline-start.px]="$any(row).indent * 20" dir="auto">{{ row | mkName }}</span></ng-template>
        <ng-template mkCell="openingDebit" let-row>@if ($any(row).openingDebit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
        <ng-template mkCell="openingCredit" let-row>@if ($any(row).openingCredit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
        <ng-template mkCell="periodDebit" let-row>@if ($any(row).periodDebit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
        <ng-template mkCell="periodCredit" let-row>@if ($any(row).periodCredit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
        <ng-template mkCell="closingDebit" let-row>@if ($any(row).closingDebit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
        <ng-template mkCell="closingCredit" let-row>@if ($any(row).closingCredit; as v) {<bdi dir="ltr" class="mk-num" [class.group]="$any(row).isGroup">{{ v | mkAmount: currency() }}</bdi>}</ng-template>
      </mk-report-page>
    } @else {
      <div class="wait"><mk-skeleton-list [count]="8" /></div>
    }
  `,
  styles: `
    .checks { display: flex; flex-direction: column; gap: 4px; }
    .check { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); color: var(--mk-primary); }
    .check.off { color: var(--mk-error); }
    .name.group, .mk-num.group { font-weight: 600; }
    .wait { padding: 24px; }
  `,
})
export class TrialBalancePage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  protected readonly scope = inject(CompanyScope);

  readonly from = input<string | null>(null);
  readonly to = input<string | null>(null);
  readonly branchId = input<string | null>(null);

  protected readonly filters = signal<LedgerFilters | null>(null);
  protected readonly detail = signal<TrialBalanceDetail>('leaves');
  protected readonly includeZero = signal(false);
  protected readonly excludeClosing = signal(false);
  protected readonly report = signal<TrialBalanceDto | null>(null);

  protected readonly currency = computed(() => this.report()?.currencyCode ?? this.scope.baseCurrency());
  protected readonly difference = computed(() => {
    const t = this.report()?.totals;
    return t ? Math.round((t.closingDebit - t.closingCredit) * 10 ** 6) / 10 ** 6 : 0;
  });
  protected readonly params = computed(() => ({
    ...ledgerParams(this.filters()!, this.scope.companyId()),
    level: trialBalanceLevel(this.detail()),
    includeZero: this.includeZero() || null,
    excludeClosing: this.excludeClosing() || null,
  }));
  protected readonly rowsOf = computed(() => {
    const detail = this.detail();
    return (data: unknown) => trialBalanceRows(data as TrialBalanceDto, detail);
  });
  protected readonly columns = computed<GridColumn<TrialBalanceView>[]>(() => {
    const tree = this.detail() === 'tree';
    return [
      { field: 'code', headerKey: 'accounting.accounts.code', type: 'custom', value: (r) => r.code, ltr: true, width: '120px', sortable: !tree, mobile: 'meta' },
      { field: 'name', headerKey: 'lines.account', type: 'custom', value: (r) => `${this.i18n.name(r)}`, sortable: !tree, mobile: 'title' },
      { field: 'type', headerKey: 'accounting.accounts.type', value: (r) => this.i18n.t(`accounting.type.${r.type}`), groupable: !tree, sortable: !tree, hidden: true },
      ...MONEY.map((field) => ({
        field,
        headerKey: `accounting.reports.${field}`,
        type: (tree ? 'custom' : 'money') as 'custom' | 'money',
        align: 'end' as const,
        currency: this.currency(),
        sortable: !tree,
        mobile: (field.startsWith('closing') ? 'meta' : 'none') as 'meta' | 'none',
      })),
    ];
  });
  protected readonly detailOptions = computed<SelectOption<TrialBalanceDetail>[]>(() => [
    { value: 'leaves', label: this.i18n.t('accounting.reports.detailLeaves') },
    { value: '1', label: this.i18n.t('accounting.reports.detailLevel', { level: 1 }) },
    { value: '2', label: this.i18n.t('accounting.reports.detailLevel', { level: 2 }) },
    { value: '3', label: this.i18n.t('accounting.reports.detailLevel', { level: 3 }) },
    { value: 'tree', label: this.i18n.t('accounting.reports.detailTree') },
  ]);

  constructor() {
    effect(() => {
      const company = this.scope.company();
      untracked(() => {
        if (company && !this.filters()) this.filters.set(startFilters(company, { from: this.from(), to: this.to(), branchId: this.branchId() }));
        else if (company) this.filters.update((f) => (f ? { ...f, branchId: null, costCenterId: null } : f));
      });
    });
  }

  protected open(row: object): void {
    const r = row as TrialBalanceView;
    const f = this.filters();
    void this.router.navigate(['/accounting/reports/general-ledger'], { queryParams: { accountId: r.accountId, from: f?.from, to: f?.to, branchId: f?.branchId, costCenterId: f?.costCenterId } });
  }
}
