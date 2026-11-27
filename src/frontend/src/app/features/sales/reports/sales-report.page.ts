import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { SalesAnalysisReport, SalesAnalysisRow } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { Field } from '../../../shared/ui/form/field';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';

const GROUPS = ['customer', 'item', 'itemGroup', 'rep', 'region', 'branch'] as const;
type GroupBy = (typeof GROUPS)[number];

/**
 * Sales by customer, item, item group, rep, region or branch (`/api/sales/reports/sales?groupBy=`): net sales after credit notes and tax in
 * base currency, the quantity, the number of documents — and, for those who may see them, the cost, the margin and its percent (left out of
 * the answer, the grid and the files otherwise: no empty columns). By item it is the margin per item.
 */
@Component({
  selector: 'mk-sales-analysis-page',
  imports: [TranslatePipe, MoneyPipe, NumberPipe, ReportPage, Field, MkSelect, SensitiveDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      [gridId]="'sales.reports.sales.' + group()"
      url="/api/sales/reports/sales"
      [title]="'sales.reports.sales.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      [params]="{ groupBy: group() }"
      (loaded)="report.set($any($event))"
    >
      <mk-field mkReportFilter for="sa-groupby" [label]="'sales.reports.groupBy' | t">
        <mk-select inputId="sa-groupby" [options]="groups()" [value]="group()" (valueChange)="setGroup($any($event))" />
      </mk-field>
      @if (report(); as r) {
        <dl mkReportSummary class="summary">
          <div><dt>{{ 'sales.reports.netSales' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.totalNetBase | mkMoney: r.baseCurrency }}</bdi></dd></div>
          <div *mkSensitive="SENSITIVE.viewCost; of: r; field: 'totalCostBase'"><dt>{{ 'sales.reports.cost' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.totalCostBase ?? 0 | mkMoney: r.baseCurrency }}</bdi></dd></div>
          <div *mkSensitive="SENSITIVE.viewMargin; of: r; field: 'totalMarginBase'">
            <dt>{{ 'sales.reports.margin' | t }}</dt>
            <dd>
              <bdi dir="ltr" class="mk-num">{{ r.totalMarginBase ?? 0 | mkMoney: r.baseCurrency }}</bdi>
              @if (r.totalNetBase) {
                <span class="pct"><bdi dir="ltr">{{ ((r.totalMarginBase ?? 0) / r.totalNetBase) * 100 | mkNumber: { maximumFractionDigits: 1 } }}%</bdi></span>
              }
            </dd>
          </div>
        </dl>
      }
    </mk-report-page>
  `,
  styles: `
    .summary { display: flex; flex-wrap: wrap; gap: 12px 32px; margin: 0; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); border: 1px solid var(--mk-outline-variant); }
    .summary div { display: grid; gap: 2px; }
    dt { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-m); }
    .pct { margin-inline-start: 8px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class SalesAnalysisPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);

  /** `?groupBy=`: the grouping the page opens on. */
  readonly groupBy = input<string | null>(null);

  protected readonly SENSITIVE = SENSITIVE;
  protected readonly group = signal<GroupBy>('customer');
  protected readonly report = signal<SalesAnalysisReport | null>(null);
  private readonly base = computed(() => this.report()?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');

  protected readonly groups = computed<SelectOption<GroupBy>[]>(() => {
    this.i18n.locale();
    return GROUPS.map((g) => ({ value: g, label: this.i18n.t(`sales.reports.groups.${g}`) }));
  });

  protected readonly columns = computed<GridColumn<SalesAnalysisRow>[]>(() => {
    this.i18n.locale();
    const base = this.base();
    const byItem = this.group() === 'item';
    const columns: GridColumn<SalesAnalysisRow>[] = [
      { field: 'code', headerKey: 'sales.masters.code', ltr: true, width: '130px', mobile: 'meta' },
      { field: 'name', headerKey: `sales.reports.groups.${this.group()}`, value: (r) => this.branchName(r), mobile: 'title' },
    ];
    if (byItem) columns.push({ field: 'quantity', headerKey: 'lines.quantity', type: 'number', width: '110px' });
    columns.push(
      { field: 'netBase', headerKey: 'sales.reports.netSales', type: 'money', currency: base, width: '140px', mobile: 'subtitle' },
      { field: 'taxBase', headerKey: 'sales.reports.tax', type: 'money', currency: base, width: '120px', hidden: true },
      { field: 'costBase', headerKey: 'sales.reports.cost', type: 'money', currency: base, width: '130px', sensitive: SENSITIVE.viewCost },
      { field: 'marginBase', headerKey: 'sales.reports.margin', type: 'money', currency: base, width: '130px', sensitive: SENSITIVE.viewMargin },
      { field: 'marginPercent', headerKey: 'sales.reports.marginPercent', type: 'number', width: '110px', sensitive: SENSITIVE.viewMargin },
      { field: 'documents', headerKey: 'sales.reports.documents', type: 'number', width: '110px' },
    );
    return columns;
  });

  constructor() {
    effect(() => {
      const g = this.groupBy();
      untracked(() => {
        if (g && (GROUPS as readonly string[]).includes(g)) this.group.set(g as GroupBy);
      });
    });
  }

  protected setGroup(group: GroupBy): void {
    this.group.set(group);
    void this.router.navigate([], { queryParams: { groupBy: group }, replaceUrl: true });
  }

  /** The branch grouping answers branch ids: their names here. */
  private branchName(r: SalesAnalysisRow): string {
    if (this.group() !== 'branch' || !r.key) return r.name;
    const b = this.branches.branches().find((x) => x.id === r.key);
    return b ? this.i18n.name(b) : r.name;
  }
}
