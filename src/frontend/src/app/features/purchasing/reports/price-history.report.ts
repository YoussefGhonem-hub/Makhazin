import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { PriceHistoryRow, PuItemVendorDto } from '../../../core/api/api-purchasing.types';
import { AmountPipe, DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ItemPicker, PartnerPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { Badge } from '../../../shared/ui/chips';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Page } from '../../../shared/ui/page';
import { PU_TYPES } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';

/**
 * Purchase price history (SPEC §6 reports, `/purchasing/reports/price-history`): every receipt and
 * bill price of an item over a period, of one vendor or all, in the document's currency and as a
 * unit cost in the base currency; above it, each vendor's last purchase price of the item (the
 * item's approved vendors, P9). Prices show only with "view purchase price".
 */
@Component({
  selector: 'mk-pu-price-history-report',
  imports: [NgTemplateOutlet, ReactiveFormsModule, RouterLink, TranslatePipe, AmountPipe, DatePipe, SensitiveDirective, ReportPage, Page, EmptyState, Field, ItemPicker, PartnerPicker, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (itemId()) {
      <mk-report-page
        gridId="pu.reports.priceHistory"
        url="/api/purchasing/reports/price-history"
        [title]="'purchasing.reports.priceHistory.title' | t"
        [columns]="columns()"
        [filters]="['period']"
        initialPeriod="thisYear"
        [params]="{ itemId: itemId(), vendorId: vendorId() }"
        clickable
        (rowClick)="open($any($event))"
      >
        <ng-container mkReportFilter>
          <ng-container *ngTemplateOutlet="pickers" />
        </ng-container>
        <section mkReportSummary class="vendors mk-panel" aria-labelledby="ph-vendors-title">
          <h2 id="ph-vendors-title">{{ 'purchasing.reports.priceHistory.lastPrices' | t }}</h2>
          @if (vendors().length === 0) {
            <p class="help">{{ 'purchasing.reports.priceHistory.noVendors' | t }}</p>
          } @else {
            <ul>
              @for (v of vendors(); track v.partnerId) {
                <li>
                  <a [routerLink]="['/purchasing/vendors', v.partnerId]">{{ names.partner(v.partnerId) }}</a>
                  @if (v.isPreferred) {
                    <mk-badge tone="success">{{ 'purchasing.reports.priceHistory.preferred' | t }}</mk-badge>
                  }
                  <ng-container *mkSensitive="keys.viewPurchasePrice; of: v; field: 'lastPurchasePrice'">
                    @if (v.lastPurchasePrice !== null && v.lastPurchasePrice !== undefined) {
                      <bdi dir="ltr" class="mk-num price">{{ v.lastPurchasePrice | mkAmount: v.lastPurchaseCurrency }} {{ v.lastPurchaseCurrency }}</bdi>
                    }
                  </ng-container>
                  <span class="meta">
                    @if (v.lastPurchaseDate) {
                      {{ v.lastPurchaseDate | mkDate }}
                    }
                    @if (v.lastPurchaseSourceNumber) {
                      · <bdi dir="ltr">{{ v.lastPurchaseSourceNumber }}</bdi>
                    }
                  </span>
                </li>
              }
            </ul>
          }
        </section>
      </mk-report-page>
    } @else {
      <mk-page [title]="'purchasing.reports.priceHistory.title' | t" width="wide">
        <div class="filters mk-panel">
          <ng-container *ngTemplateOutlet="pickers" />
        </div>
        <mk-empty-state [title]="'purchasing.reports.priceHistory.pickTitle' | t" [message]="'purchasing.reports.priceHistory.pickMessage' | t" />
      </mk-page>
    }

    <ng-template #pickers>
      <mk-field for="ph-item" [label]="'lines.item' | t">
        <mk-item-picker inputId="ph-item" purpose="purchase" [formControl]="item" />
      </mk-field>
      <mk-field for="ph-vendor" [label]="'purchasing.fields.vendor' | t">
        <mk-partner-picker inputId="ph-vendor" role="Vendor" [formControl]="vendor" clearable />
      </mk-field>
    </ng-template>
  `,
  styles: `
    .filters { display: flex; flex-wrap: wrap; gap: 12px 16px; margin-block-end: 16px; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); }
    .filters > * { flex: 1 1 220px; max-inline-size: 320px; }
    .vendors { display: grid; gap: 8px; padding: 12px 16px; border-radius: var(--mk-card-radius); }
    h2 { margin: 0; font: var(--mk-title-s); }
    ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font: var(--mk-body-m); }
    li a { color: var(--mk-primary); font-weight: 600; }
    .price { font-weight: 700; }
    .meta, .help { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class PriceHistoryReportPage {
  private readonly api = inject(PurchasingApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly context = inject(BranchContext);
  protected readonly names = inject(PuNames);
  protected readonly keys = SENSITIVE;

  protected readonly item = new FormControl<string | null>(null);
  protected readonly vendor = new FormControl<string | null>(null);
  protected readonly itemId = signal<string | null>(null);
  protected readonly vendorId = signal<string | null>(null);
  protected readonly vendors = signal<PuItemVendorDto[]>([]);

  protected readonly columns = computed<GridColumn<PriceHistoryRow>[]>(() => {
    const base = this.context.company()?.baseCurrency ?? 'EGP';
    return [
      { field: 'date', headerKey: 'purchasing.fields.date', type: 'date', mobile: 'meta' },
      { field: 'number', headerKey: 'purchasing.reports.document', ltr: true, mobile: 'title' },
      { field: 'sourceType', headerKey: 'purchasing.reports.documentType', value: (r) => (r.sourceType === PU_TYPES.bill.key ? 'bill' : 'receipt'), hidden: true, groupable: true },
      { field: 'vendorName', headerKey: 'purchasing.fields.vendor', mobile: 'subtitle', groupable: true },
      { field: 'quantity', headerKey: 'lines.quantity', type: 'number' },
      { field: 'unitId', headerKey: 'lines.unit', value: (r) => this.names.unit(r.itemId, r.unitId) },
      { field: 'currencyCode', headerKey: 'purchasing.fields.currency', ltr: true, groupable: true },
      { field: 'unitPrice', headerKey: 'lines.unitPrice', type: 'number', sensitive: SENSITIVE.viewPurchasePrice },
      { field: 'unitCostBase', headerKey: 'purchasing.reports.unitCostBase', type: 'money', currency: base, sensitive: SENSITIVE.viewPurchasePrice },
    ];
  });

  constructor() {
    this.item.valueChanges.subscribe((v) => this.itemId.set(v));
    this.vendor.valueChanges.subscribe((v) => this.vendorId.set(v));
    effect(() => {
      const id = this.itemId();
      untracked(() => void this.loadVendors(id));
    });
  }

  private async loadVendors(id: string | null): Promise<void> {
    if (!id || !this.session.can('inv.items.view')) {
      this.vendors.set([]);
      return;
    }
    try {
      this.vendors.set(await this.api.itemVendors(id));
    } catch {
      this.vendors.set([]);
    }
  }

  protected open(row: PriceHistoryRow): void {
    const route = row.sourceType === PU_TYPES.bill.key ? PU_TYPES.bill.route : PU_TYPES.receipt.route;
    void this.router.navigate([route, row.sourceId]);
  }
}
