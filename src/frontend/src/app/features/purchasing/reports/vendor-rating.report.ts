import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { VendorRatingDto } from '../../../core/api/api-purchasing.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { PuNames } from '../shared/pu-names';
import { ratingTone } from '../vendors/vendor-rating';

/**
 * Vendor rating (SPEC §6 "تقييم المورد", `/purchasing/reports/vendor-rating`): over a period, each
 * vendor's on-time delivery, return rate, price variance against the reference price and the score
 * (50 % on time + 30 % kept + 20 % price), best first. A row opens the vendor's page. The backend
 * has no file export for this report, so Excel / PDF and Print are not offered.
 */
@Component({
  selector: 'mk-pu-vendor-rating-report',
  imports: [TranslatePipe, NumberPipe, ReportPage, GridCell, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pu.reports.vendorRating"
      url="/api/purchasing/reports/vendor-rating"
      [title]="'purchasing.reports.vendorRating.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      initialPeriod="thisYear"
      [exportable]="false"
      [printable]="false"
      clickable
      (rowClick)="open($any($event))"
    >
      <p mkReportSummary class="help">{{ 'purchasing.vendor.ratingHelp' | t }}</p>
      <ng-template mkCell="score" let-row>
        <mk-badge [tone]="tone($any(row).score)"><bdi dir="ltr">{{ $any(row).score | mkNumber: { maximumFractionDigits: 1 } }}</bdi></mk-badge>
      </ng-template>
    </mk-report-page>
  `,
  styles: `
    .help { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class VendorRatingReportPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PuNames);

  protected readonly columns = computed<GridColumn<VendorRatingDto>[]>(() => {
    this.i18n.locale();
    return [
      { field: 'vendorCode', headerKey: 'purchasing.reports.code', ltr: true, mobile: 'meta' },
      { field: 'vendorName', headerKey: 'purchasing.fields.vendor', mobile: 'title', value: (r) => this.names.partner(r.vendorId) || r.vendorName },
      { field: 'score', headerKey: 'purchasing.vendor.score', type: 'custom', align: 'end', mobile: 'status', value: (r) => r.score },
      { field: 'onTimePercent', headerKey: 'purchasing.vendor.onTime', type: 'number' },
      { field: 'returnRatePercent', headerKey: 'purchasing.vendor.returnRate', type: 'number' },
      { field: 'priceVariancePercent', headerKey: 'purchasing.vendor.priceVariance', type: 'number' },
      { field: 'deliveries', headerKey: 'purchasing.reports.vendorRating.deliveries', type: 'number', mobile: 'subtitle' },
      { field: 'receivedQuantity', headerKey: 'purchasing.reports.vendorRating.received', type: 'number', hidden: true },
      { field: 'returnedQuantity', headerKey: 'purchasing.reports.vendorRating.returned', type: 'number', hidden: true },
    ];
  });

  protected tone(score: number) {
    return ratingTone(score);
  }

  protected open(row: VendorRatingDto): void {
    void this.router.navigate(['/purchasing/vendors', row.vendorId]);
  }
}
