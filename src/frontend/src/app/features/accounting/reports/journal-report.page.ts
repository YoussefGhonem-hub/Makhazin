import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { JournalReportDto } from '../../../core/api/api-accounting.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { MkPaginator } from '../../../shared/ui/paginator';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { CompanyScope } from '../common/company-scope';
import { EntrySources } from '../common/entry-sources';
import { LedgerFilterFields, LedgerFilters, ledgerParams, startFilters } from './report-filters';
import { JournalReportRow, journalRows } from './report-rows';

const ENTRIES_PER_PAGE = 200;

/** The journal (دفتر اليومية, P5): every posted entry of the period with its lines, a page of entries at a time; the export has them all. */
@Component({
  selector: 'mk-journal-report-page',
  imports: [RouterLink, TranslatePipe, DigitsPipe, GridCell, LedgerFilterFields, ReportPage, MkPaginator, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scope.companyId() && filters(); as f) {
      <mk-report-page
        gridId="gl.reports.journal"
        url="/api/accounting/reports/journal"
        [title]="'accounting.reports.journal' | t"
        [columns]="columns()"
        [filters]="[]"
        [params]="params()"
        [rowsOf]="rowsOf"
        [pageSize]="100"
        clickable
        (loaded)="report.set($any($event))"
        (rowClick)="open($event)"
      >
        <mk-ledger-filters mkReportFilter [value]="f" (valueChange)="setFilters($event)" [fields]="['company', 'period', 'branch', 'costCenter']" />
        <div mkReportSummary class="summary">
          @if (report(); as r) {
            <span>{{ 'accounting.reports.entryCount' | t: { count: r.total } }}</span>
            @if (r.total > r.pageSize) {
              <mk-paginator [page]="page()" [pageSize]="r.pageSize" [total]="r.total" [pageSizes]="[r.pageSize]" (pageChange)="page.set($event.page)" />
            }
          }
        </div>
        <ng-template mkCell="entryNumber" let-row><bdi dir="ltr">{{ $any(row).entryNumber | mkDigits }}</bdi></ng-template>
        <ng-template mkCell="source" let-row>
          @if (sources.route($any(row).sourceType, $any(row).sourceId); as route) {
            <a class="link" [routerLink]="route" (click)="$event.stopPropagation()">{{ sources.name($any(row).sourceType) }} <bdi dir="ltr">{{ $any(row).sourceNumber ?? '' | mkDigits }}</bdi></a>
          } @else {
            {{ sources.name($any(row).sourceType) }} <bdi dir="ltr">{{ $any(row).sourceNumber ?? '' | mkDigits }}</bdi>
          }
        </ng-template>
        <ng-template mkCell="account" let-row><bdi dir="ltr" class="code">{{ $any(row).accountCode | mkDigits }}</bdi> <span dir="auto">{{ $any(row).account }}</span></ng-template>
      </mk-report-page>
    } @else {
      <div class="wait"><mk-skeleton-list [count]="8" /></div>
    }
  `,
  styles: `
    .summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .link { color: var(--mk-primary); text-decoration: none; }
    .link:hover { text-decoration: underline; }
    .code { color: var(--mk-on-surface-variant); }
    .wait { padding: 24px; }
  `,
})
export class JournalReportPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly scope = inject(CompanyScope);
  protected readonly sources = inject(EntrySources);

  readonly from = input<string | null>(null);
  readonly to = input<string | null>(null);
  readonly branchId = input<string | null>(null);

  protected readonly filters = signal<LedgerFilters | null>(null);
  protected readonly page = signal(1);
  protected readonly report = signal<JournalReportDto | null>(null);

  protected readonly params = computed(() => ({ ...ledgerParams(this.filters()!, this.scope.companyId()), page: this.page(), pageSize: ENTRIES_PER_PAGE }));
  protected readonly rowsOf = (data: unknown) => journalRows(data as JournalReportDto, (a) => this.i18n.name(a));
  protected readonly columns = computed<GridColumn<JournalReportRow>[]>(() => [
    { field: 'date', headerKey: 'accounting.journals.date', type: 'date', width: '120px', mobile: 'meta' },
    { field: 'entryNumber', headerKey: 'accounting.entries.entry', type: 'custom', ltr: true, width: '90px', value: (r) => r.entryNumber, mobile: 'meta' },
    { field: 'entry', headerKey: 'accounting.reports.byEntry', groupable: true, hidden: true },
    { field: 'source', headerKey: 'accounting.entries.source', type: 'custom', groupable: true, value: (r) => `${this.sources.name(r.sourceType)} ${r.sourceNumber ?? ''}`, mobile: 'subtitle' },
    { field: 'account', headerKey: 'lines.account', type: 'custom', groupable: true, value: (r) => `${r.accountCode} ${r.account}`, mobile: 'title' },
    { field: 'description', headerKey: 'lines.description' },
    { field: 'branchId', headerKey: 'accounting.journals.branch', groupable: true, hidden: true, value: (r) => this.branchName(r.branchId) },
    { field: 'debit', headerKey: 'lines.debit', type: 'money', currency: this.scope.baseCurrency(), width: '130px', mobile: 'meta' },
    { field: 'credit', headerKey: 'lines.credit', type: 'money', currency: this.scope.baseCurrency(), width: '130px', mobile: 'meta' },
  ]);

  constructor() {
    effect(() => {
      const company = this.scope.company();
      untracked(() => {
        this.page.set(1);
        if (company && !this.filters()) this.filters.set(startFilters(company, { from: this.from(), to: this.to(), branchId: this.branchId() }));
        else this.filters.update((f) => (f ? { ...f, branchId: null, costCenterId: null } : f));
      });
    });
  }

  protected setFilters(filters: LedgerFilters): void {
    this.page.set(1);
    this.filters.set(filters);
  }

  private branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected open(row: object): void {
    void this.router.navigate(['/accounting/entries', (row as JournalReportRow).entryId]);
  }
}
