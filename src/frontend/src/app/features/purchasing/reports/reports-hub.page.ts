import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Page } from '../../../shared/ui/page';
import { PU_LINKS, PURCHASING_MODULE } from '../purchasing.access';

interface ReportCard {
  key: string;
  icon: IconName;
  url: string;
  queryParams?: Record<string, string>;
  /** Another module's report: its permission and module. */
  permission: string;
  module: string;
}

/**
 * The purchasing reports (SPEC §6 "التقارير", `/purchasing/reports`): open and late orders,
 * purchases by vendor and by item, the price history, the goods received not invoiced, bills on
 * hold and the vendor rating. Vendor payables by age are the partners module's aging report
 * (ADR 0013 §9): its card opens it with the vendor role.
 */
@Component({
  selector: 'mk-pu-reports-hub-page',
  imports: [RouterLink, TranslatePipe, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'purchasing.reports.title' | t" [subtitle]="'purchasing.reports.hint' | t" width="wide">
      <ul class="cards">
        @for (card of cards(); track card.key) {
          <li>
            <a class="card mk-panel" [routerLink]="card.url" [queryParams]="card.queryParams ?? null">
              <span class="icon"><mk-icon [name]="card.icon" [size]="22" /></span>
              <span class="text">
                <span class="name">{{ 'purchasing.reports.' + card.key + '.title' | t }}</span>
                <span class="hint">{{ 'purchasing.reports.' + card.key + '.hint' | t }}</span>
              </span>
              <mk-icon class="chevron" name="chevron-right" [size]="18" />
            </a>
          </li>
        }
      </ul>
    </mk-page>
  `,
  styles: `
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
    .card { display: flex; align-items: center; gap: 14px; padding: 16px; border-radius: var(--mk-card-radius); color: var(--mk-on-surface); text-decoration: none; transition: background-color var(--mk-duration-short, 150ms) var(--mk-easing-standard, ease); }
    .card:hover { background: var(--mk-hover-layer); }
    .card:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { .card { transition: none; } }
    .icon { display: grid; place-items: center; inline-size: 44px; block-size: 44px; border-radius: 50%; background: var(--mk-primary-container); color: var(--mk-on-primary-container); flex: none; }
    .text { display: grid; gap: 2px; flex: 1; min-inline-size: 0; }
    .name { font: var(--mk-title-s); }
    .hint { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .chevron { color: var(--mk-on-surface-variant); }
  `,
})
export class PurchasingReportsHubPage {
  private readonly session = inject(SessionService);

  private readonly all: ReportCard[] = [
    { key: 'openOrders', icon: 'hourglass', url: '/purchasing/reports/open-orders', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'purchases', icon: 'chart-column', url: '/purchasing/reports/purchases', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'priceHistory', icon: 'trending-up', url: '/purchasing/reports/price-history', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'grni', icon: 'scale', url: '/purchasing/reports/grni', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'holds', icon: 'pause-circle', url: '/purchasing/reports/holds', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'vendorRating', icon: 'star', url: '/purchasing/reports/vendor-rating', permission: 'pu.reports.view', module: PURCHASING_MODULE },
    { key: 'payablesAging', icon: 'calendar-range', url: PU_LINKS.payablesAging.url, queryParams: PU_LINKS.payablesAging.queryParams, permission: 'bp.reports.view', module: 'partners' },
  ];

  protected readonly cards = computed(() => this.all.filter((c) => this.session.can(c.permission, c.module)));
}
