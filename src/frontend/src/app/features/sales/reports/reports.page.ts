import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Page } from '../../../shared/ui/page';
import { SALES_LINKS, SALES_MODULE, SALES_SENSITIVE } from '../sales.access';

interface ReportLink {
  key: string;
  icon: IconName;
  url: string;
  queryParams?: Record<string, string>;
  /** Every one of these (the margin report needs the margin permission too). */
  permissions: string[];
  module: string | null;
}

const REPORTS: ReportLink[] = [
  { key: 'byCustomer', icon: 'users', url: '/sales/reports/sales', queryParams: { groupBy: 'customer' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'byItem', icon: 'box', url: '/sales/reports/sales', queryParams: { groupBy: 'item' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'byItemGroup', icon: 'boxes', url: '/sales/reports/sales', queryParams: { groupBy: 'itemGroup' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'byRep', icon: 'user-check', url: '/sales/reports/sales', queryParams: { groupBy: 'rep' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'byRegion', icon: 'map-marker', url: '/sales/reports/sales', queryParams: { groupBy: 'region' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'byBranch', icon: 'building-2', url: '/sales/reports/sales', queryParams: { groupBy: 'branch' }, permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'margins', icon: 'trending-up', url: '/sales/reports/invoice-margins', permissions: ['sa.reports.view', SALES_SENSITIVE.viewMargin], module: SALES_MODULE },
  { key: 'openOrders', icon: 'truck', url: '/sales/reports/open-orders', permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'commissions', icon: 'target', url: '/sales/reports/commissions', permissions: ['sa.reports.view'], module: SALES_MODULE },
  { key: 'aging', icon: 'hourglass', url: SALES_LINKS.aging, queryParams: { role: 'Customer' }, permissions: [SALES_LINKS.partnersReports], module: 'partners' },
];

/**
 * The sales reports (ADR 0014 §11, PHASES P12): sales by customer, item, item group, rep, region and branch (with the margin per item for
 * those who may see it), the margin per invoice, orders not yet delivered, rep commissions and target achievement — and the receivables
 * aging, which is the partners' report (linked). Each opens on the report frame: period, company, Excel, PDF, print.
 */
@Component({
  selector: 'mk-sales-reports-page',
  imports: [RouterLink, TranslatePipe, Page, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.nav.reports' | t" [subtitle]="'sales.reports.subtitle' | t">
      <section class="links">
        @for (r of reports(); track r.key) {
          <a class="tile mk-enter" [routerLink]="r.url" [queryParams]="r.queryParams ?? {}">
            <mk-icon [name]="r.icon" [size]="22" />
            <span class="text"><span class="title">{{ 'sales.reports.links.' + r.key | t }}</span><span class="hint">{{ 'sales.reports.hints.' + r.key | t }}</span></span>
          </a>
        }
      </section>
    </mk-page>
  `,
  styles: `
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); }
    .tile { display: flex; align-items: start; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .tile mk-icon { color: var(--mk-primary); }
    .text { display: grid; gap: 2px; min-inline-size: 0; }
    .title { font: var(--mk-title-s); }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class SalesReportsPage {
  private readonly session = inject(SessionService);
  protected readonly reports = computed(() => REPORTS.filter((r) => r.permissions.every((p) => this.session.can(p, r.module))));
}
