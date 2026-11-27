import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ListsApi } from '../../../core/api/api-workspace';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { OpenOrderRow, VendorRatingDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, DigitsPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { periodRange } from '../../../shared/report/report-page';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import type { DateRange } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { MkDateRangePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { TicketCard } from '../../../shared/ui/ticket-card';
import { PU_LINKS, PU_TYPES, PURCHASING, PURCHASING_MODULE } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';
import { VendorPriceDialog } from './vendor-price-dialog';
import { ratingTone } from './vendor-rating';

interface PriceRow {
  id: string;
  itemId: string;
  unitId: string;
  currencyCode: string;
  unitPrice?: number;
  minQuantity: number;
  validFrom: string | null;
  validTo: string | null;
  isActive: boolean;
}

/**
 * A vendor seen from purchasing (`/purchasing/vendors/:partnerId`): its rating over a period
 * (on-time delivery, return rate, price variance and the score: 50 % on time + 30 % kept + 20 %
 * price), its open order lines, and its price list. The vendor's master record (tax number,
 * terms, bank accounts, contacts) is the partners module's: a link opens it.
 */
@Component({
  selector: 'mk-pu-vendor-page',
  imports: [
    RouterLink,
    TranslatePipe,
    AmountPipe,
    DatePipe,
    DigitsPipe,
    NumberPipe,
    QuantityPipe,
    CanDirective,
    SensitiveDirective,
    MkButton,
    Badge,
    MkDateRangePicker,
    Field,
    Icon,
    Page,
    Skeleton,
    TicketCard,
    VendorPriceDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="subtitle()" width="wide">
      <a *mkCan="'bp.partners.view'; module: 'partners'" mkActions mkButton="outlined" [routerLink]="partnerLink()"><mk-icon name="external-link" />{{ 'purchasing.vendor.openRecord' | t }}</a>

      <div class="layout">
        <section class="rating" aria-labelledby="vendor-rating-title">
          <header class="section-head">
            <h2 id="vendor-rating-title">{{ 'purchasing.vendor.rating' | t }}</h2>
            <mk-field for="vendor-period" [label]="'report.period' | t">
              <mk-date-range-picker inputId="vendor-period" [value]="period()" (valueChange)="setPeriod($event)" />
            </mk-field>
          </header>
          @if (!canRate()) {
            <p class="help">{{ 'purchasing.vendor.noReports' | t }}</p>
          } @else if (ratingLoading()) {
            <mk-skeleton height="140px" radius="18px" />
          } @else if (ratingError()) {
            <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ ratingError() }}</p>
          } @else if (rating(); as r) {
            <div class="cards">
              <mk-ticket-card pine class="score">
                <div class="score-body">
                  <span class="score-label">{{ 'purchasing.vendor.score' | t }}</span>
                  <bdi dir="ltr" class="score-value mk-num">{{ r.score | mkNumber: { maximumFractionDigits: 1 } }}</bdi>
                  <mk-badge [tone]="tone(r.score)">{{ 'purchasing.vendor.grade.' + tone(r.score) | t }}</mk-badge>
                </div>
                <div mkStub class="stub">{{ 'purchasing.vendor.deliveries' | t: { count: r.deliveries } }}</div>
              </mk-ticket-card>
              <div class="kpi mk-panel">
                <span class="kpi-label"><mk-icon name="clock" [size]="16" />{{ 'purchasing.vendor.onTime' | t }}</span>
                <bdi dir="ltr" class="kpi-value mk-num">{{ r.onTimePercent | mkNumber: { maximumFractionDigits: 1 } }}%</bdi>
              </div>
              <div class="kpi mk-panel">
                <span class="kpi-label"><mk-icon name="package-minus" [size]="16" />{{ 'purchasing.vendor.returnRate' | t }}</span>
                <bdi dir="ltr" class="kpi-value mk-num">{{ r.returnRatePercent | mkNumber: { maximumFractionDigits: 1 } }}%</bdi>
                <span class="kpi-meta">{{ 'purchasing.vendor.returned' | t: { returned: (r.returnedQuantity | mkQty), received: (r.receivedQuantity | mkQty) } }}</span>
              </div>
              <div class="kpi mk-panel">
                <span class="kpi-label"><mk-icon name="trending-up" [size]="16" />{{ 'purchasing.vendor.priceVariance' | t }}</span>
                <bdi dir="ltr" class="kpi-value mk-num">{{ r.priceVariancePercent | mkNumber: { maximumFractionDigits: 1, signDisplay: 'exceptZero' } }}%</bdi>
              </div>
            </div>
            <p class="help">{{ 'purchasing.vendor.ratingHelp' | t }}</p>
          } @else {
            <p class="help">{{ 'purchasing.vendor.noRating' | t }}</p>
          }
        </section>

        @if (canRate()) {
          <section class="block mk-panel" aria-labelledby="vendor-open-title">
            <h2 id="vendor-open-title"><mk-icon name="hourglass" [size]="18" />{{ 'purchasing.vendor.openOrders' | t }}</h2>
            @if (openLoading()) {
              <mk-skeleton height="80px" radius="14px" />
            } @else if (openRows().length === 0) {
              <p class="help">{{ 'purchasing.vendor.noOpenOrders' | t }}</p>
            } @else {
              <div class="table-wrap">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">{{ 'purchasing.types.order' | t }}</th>
                      <th scope="col">{{ 'lines.item' | t }}</th>
                      <th scope="col" class="num">{{ 'purchasing.order.remaining' | t }}</th>
                      <th scope="col">{{ 'purchasing.fields.expectedDate' | t }}</th>
                      <th scope="col" class="num">{{ 'purchasing.reports.daysLate' | t }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of openRows(); track row.lineId) {
                      <tr [class.late]="row.daysLate > 0">
                        <td><a [routerLink]="[orderRoute, row.orderId]"><bdi dir="ltr">{{ row.number | mkDigits }}</bdi></a></td>
                        <td dir="auto">{{ row.itemId ? names.item(row.itemId) : row.description }}</td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.remaining | mkQty }}</bdi></td>
                        <td>{{ row.expectedDate ? (row.expectedDate | mkDate) : '—' }}</td>
                        <td class="num">
                          @if (row.daysLate > 0) {
                            <mk-badge tone="danger"><bdi dir="ltr">{{ row.daysLate | mkNumber }}</bdi></mk-badge>
                          } @else {
                            <span>—</span>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        }

        <section *mkCan="priceView; module: module" class="block mk-panel" aria-labelledby="vendor-prices-title">
          <header class="section-head">
            <h2 id="vendor-prices-title"><mk-icon name="tags" [size]="18" />{{ 'purchasing.vendor.priceList' | t }}</h2>
            @if (canWritePrices()) {
              <button type="button" mkButton="tonal" size="sm" (click)="addPrice.set(true)"><mk-icon name="plus" />{{ 'purchasing.priceLists.new' | t }}</button>
            }
          </header>
          @if (pricesLoading()) {
            <mk-skeleton height="80px" radius="14px" />
          } @else if (priceRows().length === 0) {
            <p class="help">{{ 'purchasing.vendor.noPrices' | t }}</p>
          } @else {
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ 'lines.item' | t }}</th>
                    <th scope="col">{{ 'lines.unit' | t }}</th>
                    <th scope="col" *mkSensitive="keys.viewPurchasePrice; of: priceRows(); field: 'unitPrice'" class="num">{{ 'lines.unitPrice' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.priceLists.minQuantity' | t }}</th>
                    <th scope="col">{{ 'purchasing.priceLists.validity' | t }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (p of priceRows(); track p.id) {
                    <tr [class.inactive]="!p.isActive">
                      <td dir="auto">{{ names.item(p.itemId) }}</td>
                      <td>{{ names.unit(p.itemId, p.unitId) }}</td>
                      <td *mkSensitive="keys.viewPurchasePrice; of: priceRows(); field: 'unitPrice'" class="num"><bdi dir="ltr" class="mk-num">{{ p.unitPrice | mkAmount: p.currencyCode }} {{ p.currencyCode }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.minQuantity | mkQty }}</bdi></td>
                      <td>{{ p.validFrom ? (p.validFrom | mkDate) : '…' }} – {{ p.validTo ? (p.validTo | mkDate) : '…' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          <a class="more" routerLink="/purchasing/price-lists">{{ 'purchasing.vendor.allPrices' | t }}</a>
        </section>
      </div>
    </mk-page>
    <mk-pu-vendor-price-dialog [(visible)]="addPrice" [vendorId]="partnerId()" [baseCurrency]="baseCurrency()" (saved)="loadPrices()" />
  `,
  styles: `
    :host { display: block; }
    .layout { display: grid; gap: 16px; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .section-head { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 12px; }
    .section-head mk-field { min-inline-size: 260px; }
    .rating { display: grid; gap: 12px; }
    .cards { display: grid; grid-template-columns: minmax(220px, 1.2fr) repeat(3, minmax(160px, 1fr)); gap: 12px; }
    @media (max-width: 899px) { .cards { grid-template-columns: 1fr 1fr; } .score { grid-column: 1 / -1; } }
    .score-body { display: grid; gap: 6px; justify-items: start; }
    .score-label { font: var(--mk-label-l); opacity: 0.85; }
    .score-value { font: var(--mk-display-s, var(--mk-headline-l)); }
    .stub { font: var(--mk-body-m); }
    .kpi { display: grid; gap: 6px; align-content: start; padding: 16px; border-radius: var(--mk-card-radius); }
    .kpi-label { display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); font: var(--mk-label-l); }
    .kpi-value { font: var(--mk-headline-s); }
    .kpi-meta { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .block { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); }
    .help { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 560px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    td a, .more { color: var(--mk-primary); font-weight: 600; }
    .num { text-align: end; }
    tr.inactive td { color: var(--mk-on-surface-variant); }
  `,
})
export class VendorPage {
  private readonly api = inject(PurchasingApi);
  private readonly lists = inject(ListsApi);
  private readonly session = inject(SessionService);
  private readonly context = inject(BranchContext);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly pageService = inject(PageService);
  protected readonly names = inject(PuNames);

  readonly partnerId = input.required<string>();
  protected readonly keys = SENSITIVE;
  protected readonly module = PURCHASING_MODULE;
  protected readonly priceView = `${PURCHASING.priceLists}.view`;
  protected readonly orderRoute = PU_TYPES.order.route;

  protected readonly period = signal<DateRange>(periodRange('thisYear'));
  protected readonly rating = signal<VendorRatingDto | null>(null);
  protected readonly ratingLoading = signal(false);
  protected readonly ratingError = signal<string | null>(null);
  protected readonly openRows = signal<OpenOrderRow[]>([]);
  protected readonly openLoading = signal(false);
  protected readonly priceRows = signal<PriceRow[]>([]);
  protected readonly pricesLoading = signal(false);
  protected readonly addPrice = signal(false);

  protected readonly canRate = computed(() => this.session.can(`${PURCHASING.reports}.view`, PURCHASING_MODULE));
  protected readonly canWritePrices = computed(() => this.session.can(SENSITIVE.viewPurchasePrice) && this.session.can(`${PURCHASING.priceLists}.create`, PURCHASING_MODULE));
  protected readonly companyId = computed(() => this.context.company()?.id ?? null);
  protected readonly baseCurrency = computed(() => this.context.company()?.baseCurrency ?? 'EGP');
  protected readonly title = computed(() => this.names.partner(this.partnerId()) || this.i18n.t('purchasing.vendor.title'));
  protected readonly subtitle = computed(() => {
    const p = this.names.partnerRecord(this.partnerId());
    return p ? [p.code, p.taxNumber, p.currencyCode].filter(Boolean).join(' · ') : null;
  });
  protected readonly partnerLink = computed(() => PU_LINKS.partner(this.partnerId()));

  constructor() {
    effect(() => {
      const id = this.partnerId();
      const company = this.companyId();
      const period = this.period();
      untracked(() => {
        if (!company) return;
        void this.loadRating(id, company, period);
        void this.loadOpen(id, company);
        void this.loadPrices();
      });
    });
    effect(() => this.pageService.setTitle(this.title()));
  }

  protected tone(score: number) {
    return ratingTone(score);
  }

  protected setPeriod(range: DateRange | null): void {
    if (range?.from && range.to) this.period.set(range);
  }

  private async loadRating(id: string, company: string, period: DateRange): Promise<void> {
    if (!this.canRate() || !period.from || !period.to) return;
    this.ratingLoading.set(true);
    this.ratingError.set(null);
    try {
      const rows = await this.api.vendorRating(company, period.from, period.to, id);
      this.rating.set(rows.find((r) => r.vendorId === id) ?? null);
    } catch (failure) {
      this.ratingError.set(this.errors.describe(failure));
    } finally {
      this.ratingLoading.set(false);
    }
  }

  private async loadOpen(id: string, company: string): Promise<void> {
    if (!this.canRate()) return;
    this.openLoading.set(true);
    try {
      this.openRows.set((await this.api.openOrders(company, { vendorId: id })).rows);
    } catch {
      this.openRows.set([]);
    } finally {
      this.openLoading.set(false);
    }
  }

  async loadPrices(): Promise<void> {
    if (!this.session.can(this.priceView, PURCHASING_MODULE)) return;
    this.pricesLoading.set(true);
    try {
      const result = await this.lists.query('pu.priceLists', {
        page: 1,
        pageSize: 50,
        filters: [{ field: 'partnerId', op: 'eq', value: this.partnerId() }],
        sort: [{ field: 'validFrom', desc: true }],
        includeCustomFields: false,
      });
      this.priceRows.set(result.items as unknown as PriceRow[]);
    } catch {
      this.priceRows.set([]);
    } finally {
      this.pricesLoading.set(false);
    }
  }
}
