import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { HoldRow } from '../../../core/api/api-purchasing.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge, BadgeTone } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { MkSwitch } from '../../../shared/ui/switch';
import { PU_TYPES } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';

const TONES: Record<string, BadgeTone> = { Active: 'danger', Released: 'info', Resolved: 'success' };

/**
 * Bills on payment hold (the three-way-match exceptions, `/purchasing/reports/holds`): the bill,
 * the vendor's invoice, what is payable, why it is held and its exceptions; released and resolved
 * holds too on request. A row opens the bill to review and release it.
 */
@Component({
  selector: 'mk-pu-holds-report',
  imports: [ReactiveFormsModule, TranslatePipe, ReportPage, GridCell, Field, MkSwitch, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pu.reports.holds"
      url="/api/purchasing/reports/holds"
      [title]="'purchasing.reports.holds.title' | t"
      [columns]="columns()"
      [filters]="['company']"
      [params]="{ activeOnly: activeOnly() }"
      clickable
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="hold-all" [label]="'purchasing.reports.holds.show' | t">
        <mk-switch inputId="hold-all" [formControl]="all" [label]="'purchasing.reports.holds.includeReleased' | t" />
      </mk-field>
      <ng-template mkCell="status" let-row>
        <mk-badge [tone]="tones[$any(row).status]">{{ 'purchasing.hold.status.' + $any(row).status | t }}</mk-badge>
      </ng-template>
    </mk-report-page>
  `,
})
export class HoldsReportPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PuNames);
  protected readonly tones = TONES;
  protected readonly all = new FormControl(false, { nonNullable: true });
  protected readonly activeOnly = signal(true);

  protected readonly columns = computed<GridColumn<HoldRow>[]>(() => {
    this.i18n.locale();
    return [
      { field: 'number', headerKey: 'purchasing.types.bill', ltr: true, mobile: 'title' },
      { field: 'vendorInvoiceNumber', headerKey: 'purchasing.fields.vendorInvoiceNumber', ltr: true },
      { field: 'vendorName', headerKey: 'purchasing.fields.vendor', mobile: 'subtitle', groupable: true, value: (r) => this.names.partner(r.vendorId) || r.vendorName },
      { field: 'date', headerKey: 'purchasing.fields.date', type: 'date', mobile: 'meta' },
      { field: 'currencyCode', headerKey: 'purchasing.fields.currency', ltr: true, hidden: true },
      { field: 'payable', headerKey: 'purchasing.bill.payable', type: 'money', sensitive: SENSITIVE.viewPurchasePrice },
      { field: 'status', headerKey: 'common.status', type: 'custom', mobile: 'status', groupable: true },
      { field: 'reason', headerKey: 'purchasing.reports.holds.reason' },
      {
        field: 'exceptions',
        headerKey: 'purchasing.reports.holds.exceptions',
        value: (r) => r.exceptions.map((e) => this.i18n.t(`purchasing.match.kind.${e.kind}`)).join('، '),
      },
      { field: 'placedAt', headerKey: 'purchasing.reports.holds.placedAt', type: 'datetime' },
      { field: 'releasedAt', headerKey: 'purchasing.reports.holds.releasedAt', type: 'datetime', hidden: true },
      { field: 'releaseReason', headerKey: 'purchasing.reports.holds.releaseReason', hidden: true },
    ];
  });

  constructor() {
    this.all.valueChanges.subscribe((v) => this.activeOnly.set(!v));
  }

  protected open(row: HoldRow): void {
    void this.router.navigate([PU_TYPES.bill.route, row.billId]);
  }
}
