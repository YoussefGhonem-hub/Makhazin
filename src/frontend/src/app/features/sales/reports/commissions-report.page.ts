import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { CommissionReport, CommissionRow } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { SalesRepPicker } from '../../../shared/pickers/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { Field } from '../../../shared/ui/form/field';
import { MkProgressBar } from '../../../shared/ui/spinner';
import { SALES_MODULE } from '../sales.access';

/**
 * Rep commissions and target achievement (`/api/sales/reports/commissions`): per rep, the basis (net sales after credit notes, or what
 * was collected on their invoices), the percent, the commission in base currency, the period's target and how much of it was reached. A
 * rep reads their own line; a row opens the rep (for those who manage reps).
 */
@Component({
  selector: 'mk-sales-commissions-page',
  imports: [ReactiveFormsModule, TranslatePipe, MoneyPipe, NumberPipe, ReportPage, GridCell, SalesRepPicker, Field, MkProgressBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="sales.reports.commissions"
      url="/api/sales/reports/commissions"
      [title]="'sales.reports.commissions.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      [params]="params()"
      [clickable]="canOpenRep()"
      (loaded)="report.set($any($event))"
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="cm-rep" [label]="'sales.doc.rep' | t">
        <mk-sales-rep-picker inputId="cm-rep" [formControl]="repControl" clearable />
      </mk-field>
      @if (report(); as r) {
        <p mkReportSummary class="summary">{{ 'sales.reports.commissions.total' | t }} <bdi dir="ltr" class="mk-num">{{ r.totalCommission | mkMoney: r.baseCurrency }}</bdi></p>
      }
      <ng-template mkCell="achievementPercent" let-row>
        <span class="achievement">
          <mk-progress-bar [value]="min($any(row).achievementPercent)" [label]="'sales.reports.commissions.achievement' | t" />
          <bdi dir="ltr">{{ $any(row).achievementPercent | mkNumber: { maximumFractionDigits: 1 } }}%</bdi>
        </span>
      </ng-template>
      <ng-template mkCell="basis" let-row>{{ 'sales.reps.basis.' + $any(row).basis | t }}</ng-template>
    </mk-report-page>
  `,
  styles: `
    .summary { margin: 0; font: var(--mk-title-s); }
    .achievement { display: grid; grid-template-columns: minmax(60px, 1fr) auto; align-items: center; gap: 8px; }
  `,
})
export class CommissionsPage {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  /** `?rep=<id>`: one rep. */
  readonly rep = input<string | null>(null);

  protected readonly repControl = new FormControl<string | null>(null);
  private readonly tick = signal(0);
  protected readonly report = signal<CommissionReport | null>(null);
  protected readonly params = computed(() => {
    this.tick();
    return { repId: this.repControl.value };
  });
  protected readonly canOpenRep = computed(() => this.session.can('sa.reps.view', SALES_MODULE));

  protected readonly columns = computed<GridColumn<CommissionRow>[]>(() => {
    this.i18n.locale();
    const base = this.report()?.baseCurrency ?? 'EGP';
    return [
      { field: 'code', headerKey: 'sales.masters.code', ltr: true, width: '120px', mobile: 'meta' },
      { field: 'name', headerKey: 'sales.doc.rep', mobile: 'title' },
      { field: 'basis', headerKey: 'sales.reps.basisLabel', type: 'custom', width: '130px' },
      { field: 'percent', headerKey: 'sales.reps.percent', type: 'number', width: '90px' },
      { field: 'netSalesBase', headerKey: 'sales.reports.netSales', type: 'money', currency: base, width: '140px' },
      { field: 'collectedBase', headerKey: 'sales.reports.commissions.collected', type: 'money', currency: base, width: '140px' },
      { field: 'commission', headerKey: 'sales.reports.commissions.commission', type: 'money', currency: base, width: '130px', mobile: 'subtitle' },
      { field: 'targetBase', headerKey: 'sales.reports.commissions.target', type: 'money', currency: base, width: '130px' },
      { field: 'achievementPercent', headerKey: 'sales.reports.commissions.achievement', type: 'custom', width: '170px', mobile: 'status' },
    ];
  });

  constructor() {
    effect(() => {
      const id = this.rep();
      untracked(() => {
        if (id && id !== this.repControl.value) this.repControl.setValue(id);
      });
    });
    this.repControl.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  protected min(percent: number): number {
    return Math.max(0, Math.min(100, percent));
  }

  protected open(row: CommissionRow): void {
    if (this.canOpenRep()) void this.router.navigate(['/sales/reps', row.repId]);
  }
}
