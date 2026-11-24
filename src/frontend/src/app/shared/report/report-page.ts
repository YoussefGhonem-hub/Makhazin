import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, contentChildren, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ReportParams, ReportsApi } from '../../core/api/api-reports';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../data-grid/data-grid';
import type { ExportRequest, GridColumn } from '../data-grid/data-grid.types';
import { saveBlob } from '../data-grid/saved-filters';
import { MkButton } from '../ui/button';
import { DateRange, addMonths, parseIsoDate, toIsoDate, todayIso } from '../ui/calendar';
import { MkDatePicker, MkDateRangePicker } from '../ui/date-picker';
import { Field } from '../ui/form/field';
import { Icon } from '../ui/icon/icon';
import type { SelectOption } from '../ui/options';
import { Page } from '../ui/page';
import { MkSelect } from '../ui/select';

/** The standard filters a report can show. */
export type ReportFilterKind = 'period' | 'asOf' | 'company' | 'branch';
type ParamName = 'from' | 'to' | 'asOf' | 'companyId' | 'branchId';

/** The first and last day of this month, this year, or today only. */
export function periodRange(kind: 'thisMonth' | 'lastMonth' | 'thisYear' | 'today', today = todayIso()): DateRange {
  const date = parseIsoDate(today)!;
  const y = date.getFullYear();
  const m = date.getMonth();
  switch (kind) {
    case 'today':
      return { from: today, to: today };
    case 'thisYear':
      return { from: toIsoDate(new Date(y, 0, 1)), to: toIsoDate(new Date(y, 11, 31)) };
    case 'lastMonth': {
      const start = addMonths(new Date(y, m, 1), -1);
      return { from: toIsoDate(start), to: toIsoDate(new Date(start.getFullYear(), start.getMonth() + 1, 0)) };
    }
    default:
      return { from: toIsoDate(new Date(y, m, 1)), to: toIsoDate(new Date(y, m + 1, 0)) };
  }
}

/** The rows of a report's answer: `rows` (or `lines`, `items`) of an object, or the answer itself when it is a list. */
export function defaultRows<R>(data: unknown): R[] {
  if (Array.isArray(data)) return data as R[];
  const record = (data ?? {}) as Record<string, unknown>;
  for (const key of ['rows', 'lines', 'items', 'entries']) {
    if (Array.isArray(record[key])) return record[key] as R[];
  }
  return [];
}

/**
 * The frame of a report screen (P5–P13 reports; PHASES §3.2: export to Excel and PDF, saved
 * filters, group-by):
 * - a filter bar: period (or a single "as of" date), company, branch, and the page's own filters
 *   (`[mkReportFilter]`, whose values come back in through `params`);
 * - the results in `<mk-data-grid>` on the client: search, sort, group-by with subtotals, a totals
 *   row, column picker, saved filters on the device;
 * - Excel and PDF from the grid's export menu ask the backend's `<url>/export` with the same
 *   filters (sensitive columns dropped there too), and Print prints that PDF;
 * - skeletons while loading, the empty state, an error with Retry; a reload keeps the rows.
 *
 * ```html
 * <mk-report-page gridId="sales.byCustomer" url="/api/sales/reports/sales" [columns]="columns()" [params]="{ groupBy: 'customer' }" [filters]="['period', 'company']">
 *   <mk-field mkReportFilter for="groupBy" [label]="'sales.reports.groupBy' | t">…</mk-field>
 *   <div mkReportSummary>…</div>
 *   <ng-template mkCell="name" let-row>…</ng-template>   (custom cells, as in the grid)
 * </mk-report-page>
 * ```
 */
@Component({
  selector: 'mk-report-page',
  imports: [Page, DataGrid, Field, MkSelect, MkDateRangePicker, MkDatePicker, MkButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      <ng-container ngProjectAs="[mkActions]"><ng-content select="[mkReportActions]" /></ng-container>
      <div class="report">
        <form class="filters mk-panel" role="search" [attr.aria-label]="'report.filters' | t" (submit)="$event.preventDefault(); load()">
          @if (shows('period')) {
            <mk-field [for]="gridId() + '-period'" [label]="'report.period' | t">
              <mk-date-range-picker [inputId]="gridId() + '-period'" [value]="period()" (valueChange)="setPeriod($event)" />
            </mk-field>
          }
          @if (shows('asOf')) {
            <mk-field [for]="gridId() + '-asof'" [label]="'report.asOf' | t">
              <mk-date-picker [inputId]="gridId() + '-asof'" [value]="asOf()" (valueChange)="asOf.set($event)" />
            </mk-field>
          }
          @if (shows('company') && companyOptions().length > 1) {
            <mk-field [for]="gridId() + '-company'" [label]="'report.company' | t">
              <mk-select [inputId]="gridId() + '-company'" [options]="companyOptions()" [value]="companyId()" (valueChange)="setCompany($any($event))" />
            </mk-field>
          }
          @if (shows('branch') && branchOptions().length > 2) {
            <mk-field [for]="gridId() + '-branch'" [label]="'report.branch' | t">
              <mk-select [inputId]="gridId() + '-branch'" [options]="branchOptions()" [value]="branchId()" (valueChange)="branchId.set($any($event))" />
            </mk-field>
          }
          <ng-content select="[mkReportFilter]" />
        </form>

        <ng-content select="[mkReportSummary]" />

        <mk-data-grid
          [gridId]="gridId()"
          [rows]="rows()"
          [columns]="columns()"
          [loading]="loading()"
          [error]="error()"
          [clickable]="clickable()"
          [cellDefs]="cellDefs()"
          [pageSize]="pageSize()"
          [exporter]="exportable() ? exporter : null"
          [emptyTitle]="'report.emptyTitle' | t"
          [emptyMessage]="'report.emptyMessage' | t"
          totals
          stickyFirstColumn
          (retry)="load()"
          (rowClick)="rowClick.emit($any($event))"
        >
          @if (printable()) {
            <button mkGridActions type="button" mkButton="outlined" size="sm" [loading]="printing()" (click)="print()"><mk-icon name="print" />{{ 'report.print' | t }}</button>
          }
        </mk-data-grid>
      </div>
    </mk-page>
  `,
  styles: `
    :host { display: block; }
    .report { display: grid; gap: 16px; min-inline-size: 0; }
    .filters { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 16px; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); }
    .filters > * { flex: 1 1 200px; max-inline-size: 320px; }
  `,
})
export class ReportPage<R extends object = Record<string, unknown>, D = unknown> {
  private readonly api = inject(ReportsApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly context = inject(BranchContext);

  /** The report's endpoint (`/api/sales/reports/sales`); its file is `<url>/export`. */
  readonly url = input.required<string>();
  /** Remembers columns and saved filters per report (`sales.reports.byCustomer`). */
  readonly gridId = input.required<string>();
  readonly columns = input.required<GridColumn<R>[]>();
  /** The title on desktop (the route's title shows on phones and in the tab). */
  readonly title = input<string | null>(null);
  readonly filters = input<readonly ReportFilterKind[]>(['period', 'company', 'branch']);
  /** The page's own filter values, added to the query. */
  readonly params = input<ReportParams>({});
  /** Other names the endpoint uses for the standard filters (`{ asOf: 'date' }`). */
  readonly paramNames = input<Partial<Record<ParamName, string>>>({});
  /** Picks the rows from the answer. */
  readonly rowsOf = input<(data: D) => R[]>((data) => defaultRows<R>(data));
  readonly initialPeriod = input<'thisMonth' | 'lastMonth' | 'thisYear' | 'today'>('thisMonth');
  readonly exportable = input(true, { transform: booleanAttribute });
  readonly printable = input(true, { transform: booleanAttribute });
  readonly clickable = input(false, { transform: booleanAttribute });
  readonly pageSize = input(50);

  /** Each answer, for a summary the page shows (`[mkReportSummary]`). */
  readonly loaded = output<D>();
  readonly rowClick = output<R>();

  /** Custom cells (`<ng-template mkCell="field" let-row>`) given to the report, handed to its grid. */
  protected readonly cellDefs = contentChildren(GridCell);

  readonly data = signal<D | null>(null);
  protected readonly rows = computed(() => {
    const data = this.data();
    return data === null ? [] : this.rowsOf()(data);
  });
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly printing = signal(false);

  protected readonly period = signal<DateRange | null>(null);
  protected readonly asOf = signal<string | null>(todayIso());
  protected readonly companyId = signal<string | null>(null);
  protected readonly branchId = signal<string | null>(null);

  protected readonly companyOptions = computed<SelectOption<string>[]>(() => this.context.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly branchOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('report.allBranches') },
    ...this.context
      .activeBranches()
      .filter((b) => !this.companyId() || b.companyId === this.companyId())
      .map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })),
  ]);

  /** The query: the standard filters shown, then the page's own. */
  readonly query = computed<ReportParams>(() => {
    const names = this.paramNames();
    const name = (key: ParamName) => names[key] ?? key;
    const query: ReportParams = {};
    if (this.shows('period')) {
      query[name('from')] = this.period()?.from ?? null;
      query[name('to')] = this.period()?.to ?? null;
    }
    if (this.shows('asOf')) query[name('asOf')] = this.asOf();
    if (this.shows('company')) query[name('companyId')] = this.companyId() ?? this.context.company()?.id ?? null;
    if (this.shows('branch')) query[name('branchId')] = this.branchId();
    return { ...query, ...this.params() };
  });

  private sequence = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      const kind = this.initialPeriod();
      untracked(() => {
        if (!this.period()) this.period.set(periodRange(kind));
      });
    });
    // Every change of the filters reloads, once the user pauses.
    effect(() => {
      this.query();
      untracked(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.load(), 250);
      });
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected shows(kind: ReportFilterKind): boolean {
    return this.filters().includes(kind);
  }

  protected setPeriod(range: DateRange | null): void {
    this.period.set(range && (range.from || range.to) ? range : periodRange(this.initialPeriod()));
  }

  protected setCompany(id: string | null): void {
    this.companyId.set(id);
    this.branchId.set(null);
  }

  /** Runs the report with the current filters. */
  async load(): Promise<void> {
    clearTimeout(this.timer);
    const id = ++this.sequence;
    this.loading.set(true);
    this.error.set(null);
    try {
      const data = await this.api.report<D>(this.url(), this.query());
      if (id !== this.sequence) return;
      this.data.set(data);
      this.loaded.emit(data);
    } catch (failure) {
      if (id === this.sequence) this.error.set(this.errors.describe(failure));
    } finally {
      if (id === this.sequence) this.loading.set(false);
    }
  }

  /** The grid's Excel / PDF: the backend's file of the same report and filters. */
  protected readonly exporter = (request: ExportRequest<R>) => void this.download(request.format);

  private async download(format: 'xlsx' | 'pdf'): Promise<void> {
    try {
      const file = await this.api.export(this.url(), format, this.i18n.locale(), this.query());
      saveBlob(file.blob, file.fileName ?? `${this.gridId()}.${format}`);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  /** Prints the report's PDF (the backend's layout, the same as the export). */
  async print(): Promise<void> {
    this.printing.set(true);
    try {
      const file = await this.api.export(this.url(), 'pdf', this.i18n.locale(), this.query());
      printBlob(file.blob);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.printing.set(false);
    }
  }
}

/** Prints a PDF through a hidden frame (the browser's print dialog), removed a minute later. */
export function printBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.inlineSize = '0';
  frame.style.blockSize = '0';
  frame.style.border = '0';
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, '_blank');
    }
  };
  document.body.appendChild(frame);
  setTimeout(() => {
    frame.remove();
    URL.revokeObjectURL(url);
  }, 60_000);
}

