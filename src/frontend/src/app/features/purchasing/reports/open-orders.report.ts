import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { OpenOrderRow, OpenOrdersReport } from '../../../core/api/api-purchasing.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { PartnerPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { MkSwitch } from '../../../shared/ui/switch';
import { PU_TYPES } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';

/**
 * Open and late purchase orders (SPEC §6 reports, `/purchasing/reports/open-orders`): every order
 * line still expecting goods at a date — ordered, received, closed and remaining, the expected date
 * and the days late — of one vendor or all, late lines only if asked; the remaining amount for
 * users who may see purchase prices. A row opens its order.
 */
@Component({
  selector: 'mk-pu-open-orders-report',
  imports: [ReactiveFormsModule, TranslatePipe, NumberPipe, ReportPage, GridCell, Field, PartnerPicker, MkSwitch, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pu.reports.openOrders"
      url="/api/purchasing/reports/open-orders"
      [title]="'purchasing.reports.openOrders.title' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      [params]="params()"
      clickable
      (loaded)="summary.set($any($event))"
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="oo-vendor" [label]="'purchasing.fields.vendor' | t">
        <mk-partner-picker inputId="oo-vendor" role="Vendor" [formControl]="vendor" clearable />
      </mk-field>
      <mk-field mkReportFilter for="oo-late" [label]="'purchasing.reports.openOrders.lateOnly' | t">
        <mk-switch inputId="oo-late" [formControl]="lateOnly" [label]="'purchasing.reports.openOrders.lateOnlyHint' | t" />
      </mk-field>
      @if (summary(); as s) {
        <div mkReportSummary class="summary">
          <mk-badge tone="info">{{ 'purchasing.reports.openOrders.orders' | t: { count: s.orders } }}</mk-badge>
          <mk-badge [tone]="s.lateLines ? 'danger' : 'success'">{{ 'purchasing.reports.openOrders.lateLines' | t: { count: s.lateLines } }}</mk-badge>
        </div>
      }
      <ng-template mkCell="daysLate" let-row>
        @if ($any(row).daysLate > 0) {
          <mk-badge tone="danger"><bdi dir="ltr">{{ $any(row).daysLate | mkNumber }}</bdi></mk-badge>
        }
      </ng-template>
    </mk-report-page>
  `,
  styles: `
    .summary { display: flex; flex-wrap: wrap; gap: 8px; }
  `,
})
export class OpenOrdersReportPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly context = inject(BranchContext);
  private readonly names = inject(PuNames);

  protected readonly vendor = new FormControl<string | null>(null);
  protected readonly lateOnly = new FormControl(false, { nonNullable: true });
  private readonly vendorId = signal<string | null>(null);
  private readonly late = signal(false);
  protected readonly summary = signal<OpenOrdersReport | null>(null);
  protected readonly params = computed(() => ({ vendorId: this.vendorId(), lateOnly: this.late() }));

  protected readonly columns = computed<GridColumn<OpenOrderRow>[]>(() => {
    this.i18n.locale();
    const base = this.context.company()?.baseCurrency ?? 'EGP';
    return [
      { field: 'number', headerKey: 'purchasing.types.order', ltr: true, mobile: 'title', groupable: true },
      { field: 'date', headerKey: 'purchasing.fields.date', type: 'date', mobile: 'meta' },
      { field: 'vendorName', headerKey: 'purchasing.fields.vendor', mobile: 'subtitle', groupable: true, value: (r) => this.names.partner(r.vendorId) || r.vendorName },
      { field: 'lineNo', headerKey: 'purchasing.reports.line', type: 'number', hidden: true },
      { field: 'itemId', headerKey: 'lines.item', value: (r) => (r.itemId ? this.names.item(r.itemId) : r.description) },
      { field: 'ordered', headerKey: 'purchasing.match.ordered', type: 'number' },
      { field: 'received', headerKey: 'purchasing.order.received', type: 'number' },
      { field: 'closed', headerKey: 'purchasing.reports.closed', type: 'number', hidden: true },
      { field: 'remaining', headerKey: 'purchasing.order.remaining', type: 'number', mobile: 'meta' },
      { field: 'expectedDate', headerKey: 'purchasing.fields.expectedDate', type: 'date' },
      { field: 'daysLate', headerKey: 'purchasing.reports.daysLate', type: 'custom', align: 'end' },
      { field: 'currencyCode', headerKey: 'purchasing.fields.currency', ltr: true, groupable: true, hidden: true },
      { field: 'remainingAmount', headerKey: 'purchasing.reports.remainingAmount', type: 'money', sensitive: SENSITIVE.viewPurchasePrice },
      { field: 'remainingBase', headerKey: 'purchasing.reports.remainingBase', type: 'money', currency: base, sensitive: SENSITIVE.viewPurchasePrice },
    ];
  });

  constructor() {
    this.vendor.valueChanges.subscribe((v) => this.vendorId.set(v));
    this.lateOnly.valueChanges.subscribe((v) => this.late.set(v));
  }

  protected open(row: OpenOrderRow): void {
    void this.router.navigate([PU_TYPES.order.route, row.orderId]);
  }
}
