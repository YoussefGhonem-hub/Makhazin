import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { GeneralLedgerDto } from '../../../core/api/api-accounting.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { AccountPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { CompanyScope } from '../common/company-scope';
import { EntrySources } from '../common/entry-sources';
import { LedgerFilterFields, LedgerFilters, ledgerParams, startFilters } from './report-filters';
import { LedgerRow, ledgerRows } from './report-rows';

/**
 * The account statement (the general ledger, P5): opening balance, every line with its source and the
 * running balance, closing balance — of one account, a group of them, or all. A line opens its ledger
 * entry; its document number opens the document.
 */
@Component({
  selector: 'mk-general-ledger-page',
  imports: [RouterLink, TranslatePipe, AmountPipe, DigitsPipe, MoneyPipe, AccountPicker, GridCell, LedgerFilterFields, ReportPage, Badge, Field, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scope.companyId() && filters(); as f) {
      <mk-report-page
        gridId="gl.reports.generalLedger"
        url="/api/accounting/reports/general-ledger"
        [title]="'accounting.reports.generalLedger' | t"
        [columns]="columns()"
        [filters]="[]"
        [params]="params()"
        [rowsOf]="rowsOf"
        [pageSize]="100"
        clickable
        (loaded)="report.set($any($event))"
        (rowClick)="open($event)"
      >
        <mk-field mkReportFilter for="gl-account" [label]="'lines.account' | t">
          <mk-account-picker inputId="gl-account" all clearable [companyId]="scope.companyId()" [placeholder]="'accounting.reports.allAccounts' | t" [value]="account()" (valueChange)="account.set($event)" />
        </mk-field>
        <mk-ledger-filters mkReportFilter [value]="f" (valueChange)="filters.set($event)" [fields]="['company', 'period', 'branch', 'costCenter']" />
        <div mkReportSummary>
          @if (single(); as a) {
            <dl class="sums">
              <div><dt>{{ 'accounting.reports.opening' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ abs(a.openingBalance) | mkMoney: currency() }}</bdi> {{ side(a.openingBalance) }}</dd></div>
              <div><dt>{{ 'lines.debit' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ a.totalDebit | mkMoney: currency() }}</bdi></dd></div>
              <div><dt>{{ 'lines.credit' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ a.totalCredit | mkMoney: currency() }}</bdi></dd></div>
              <div class="closing"><dt>{{ 'accounting.reports.closing' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ abs(a.closingBalance) | mkMoney: currency() }}</bdi> {{ side(a.closingBalance) }}</dd></div>
            </dl>
          } @else if (!account()) {
            <p class="hint">{{ 'accounting.reports.pickAccount' | t }}</p>
          }
        </div>
        <ng-template mkCell="entryNumber" let-row>@if ($any(row).entryNumber; as n) {<bdi dir="ltr">{{ n | mkDigits }}</bdi>}</ng-template>
        <ng-template mkCell="source" let-row>
          @if ($any(row).kind === 'line') {
            @if (sources.route($any(row).sourceType, $any(row).sourceId); as route) {
              <a class="link" [routerLink]="route" (click)="$event.stopPropagation()">{{ sources.name($any(row).sourceType) }} <bdi dir="ltr">{{ $any(row).sourceNumber ?? '' | mkDigits }}</bdi></a>
            } @else {
              {{ sources.name($any(row).sourceType) }} <bdi dir="ltr">{{ $any(row).sourceNumber ?? '' | mkDigits }}</bdi>
            }
          }
        </ng-template>
        <ng-template mkCell="description" let-row>
          @if ($any(row).kind === 'line') {
            <span dir="auto">{{ $any(row).description }}</span>
            @if ($any(row).entryKind !== 'Standard') {
              <mk-badge>{{ 'accounting.entryKind.' + $any(row).entryKind | t }}</mk-badge>
            }
          } @else {
            <strong>{{ ($any(row).kind === 'opening' ? 'accounting.reports.opening' : 'accounting.reports.closing') | t }}</strong>
          }
        </ng-template>
        <ng-template mkCell="balance" let-row>
          <span class="balance" [class.bold]="$any(row).kind !== 'line'"><bdi dir="ltr" class="mk-num">{{ abs($any(row).balance) | mkAmount: currency() }}</bdi> <span class="side">{{ side($any(row).balance) }}</span></span>
        </ng-template>
        <ng-template mkCell="amount" let-row>
          @if ($any(row).amount !== null && $any(row).currencyCode !== currency()) {
            <bdi dir="ltr" class="mk-num">{{ abs($any(row).amount) | mkAmount: $any(row).currencyCode }} {{ $any(row).currencyCode }}</bdi>
          }
        </ng-template>
      </mk-report-page>
    } @else {
      <div class="wait"><mk-skeleton-list [count]="8" /></div>
    }
  `,
  styles: `
    .sums { display: flex; flex-wrap: wrap; gap: 12px 32px; margin: 0; padding: 14px 18px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-title-s); }
    .closing dd { color: var(--mk-primary); }
    .hint { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .link { color: var(--mk-primary); text-decoration: none; }
    .link:hover { text-decoration: underline; }
    .balance { white-space: nowrap; }
    .bold { font-weight: 600; }
    .side { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .wait { padding: 24px; }
  `,
})
export class GeneralLedgerPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly scope = inject(CompanyScope);
  protected readonly sources = inject(EntrySources);

  readonly accountId = input<string | null>(null);
  readonly companyId = input<string | null>(null);
  readonly from = input<string | null>(null);
  readonly to = input<string | null>(null);
  readonly branchId = input<string | null>(null);
  readonly costCenterId = input<string | null>(null);

  protected readonly filters = signal<LedgerFilters | null>(null);
  protected readonly account = signal<string | null>(null);
  protected readonly report = signal<GeneralLedgerDto | null>(null);

  protected readonly currency = computed(() => this.report()?.currencyCode ?? this.scope.baseCurrency());
  protected readonly single = computed(() => (this.account() && this.report()?.accounts.length === 1 ? this.report()!.accounts[0] : null));
  protected readonly params = computed(() => ({ ...ledgerParams(this.filters()!, this.scope.companyId()), accountId: this.account() }));
  protected readonly rowsOf = (data: unknown) => ledgerRows(data as GeneralLedgerDto, (a) => this.i18n.name(a));
  protected readonly columns = computed<GridColumn<LedgerRow>[]>(() => [
    { field: 'date', headerKey: 'accounting.journals.date', type: 'date', width: '120px', sortable: false, mobile: 'meta' },
    { field: 'entryNumber', headerKey: 'accounting.entries.entry', type: 'custom', ltr: true, width: '90px', sortable: false, value: (r) => r.entryNumber },
    { field: 'account', headerKey: 'lines.account', sortable: false, groupable: true, hidden: !!this.account(), mobile: this.account() ? 'none' : 'subtitle' },
    { field: 'source', headerKey: 'accounting.entries.source', type: 'custom', sortable: false, value: (r) => (r.sourceType ? `${this.sources.name(r.sourceType)} ${r.sourceNumber ?? ''}` : ''), mobile: 'subtitle' },
    { field: 'description', headerKey: 'lines.description', type: 'custom', sortable: false, value: (r) => r.description, mobile: 'title' },
    { field: 'branchId', headerKey: 'accounting.journals.branch', sortable: false, groupable: true, hidden: true, value: (r) => this.branchName(r.branchId) },
    { field: 'amount', headerKey: 'accounting.entries.inCurrency', type: 'custom', align: 'end', sortable: false, hidden: true, value: (r) => r.amount },
    { field: 'debit', headerKey: 'lines.debit', type: 'money', currency: this.currency(), sortable: false, width: '130px', mobile: 'meta' },
    { field: 'credit', headerKey: 'lines.credit', type: 'money', currency: this.currency(), sortable: false, width: '130px', mobile: 'meta' },
    { field: 'balance', headerKey: 'accounting.accounts.balance', type: 'custom', align: 'end', sortable: false, width: '160px', value: (r) => r.balance, mobile: 'meta' },
  ]);

  constructor() {
    effect(() => {
      const accountId = this.accountId();
      untracked(() => this.account.set(accountId));
    });
    effect(() => {
      const company = this.scope.company();
      const wanted = this.companyId();
      untracked(() => {
        if (!company) return;
        if (!this.filters()) {
          if (wanted && wanted !== company.id) this.scope.select(wanted);
          this.filters.set(startFilters(company, { from: this.from(), to: this.to(), branchId: this.branchId(), costCenterId: this.costCenterId() }));
        } else if (company.id !== this.report()?.companyId && this.report()) {
          // Another company has other accounts and branches.
          this.account.set(null);
          this.filters.update((f) => (f ? { ...f, branchId: null, costCenterId: null } : f));
        }
      });
    });
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }

  protected side(value: number): string {
    return value === 0 ? '' : this.i18n.t(value > 0 ? 'accounting.side.debit' : 'accounting.side.credit');
  }

  private branchName(id: string | null): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected open(row: object): void {
    const r = row as LedgerRow;
    if (r.entryId) void this.router.navigate(['/accounting/entries', r.entryId]);
  }
}
