import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Page } from '../../../shared/ui/page';
import { INVENTORY_MODULE } from '../inventory.access';

interface ReportLink {
  key: string;
  url: string;
  icon: IconName;
  permission: string;
  /** A cost report: shown only with the cost permission. */
  cost?: boolean;
}

export const INVENTORY_REPORTS: readonly ReportLink[] = [
  { key: 'stock', url: '/inventory/reports/stock', icon: 'boxes', permission: 'inv.reports.view' },
  { key: 'itemCard', url: '/inventory/reports/item-card', icon: 'scroll-text', permission: 'inv.reports.view' },
  { key: 'valuation', url: '/inventory/reports/valuation', icon: 'scale', permission: 'inv.reports.view', cost: true },
  { key: 'costAdjustments', url: '/inventory/reports/cost-adjustments', icon: 'coins', permission: 'inv.reports.view', cost: true },
  { key: 'expiring', url: '/inventory/reports/expiring', icon: 'calendar-x', permission: 'inv.reports.view' },
  { key: 'slowMoving', url: '/inventory/reports/slow-moving', icon: 'hourglass', permission: 'inv.reports.view' },
  { key: 'aging', url: '/inventory/reports/stock-aging', icon: 'calendar-clock', permission: 'inv.reports.view' },
  { key: 'inTransit', url: '/inventory/reports/in-transit', icon: 'truck', permission: 'inv.reports.view' },
  { key: 'trace', url: '/inventory/reports/traceability', icon: 'route', permission: 'inv.reports.view' },
  { key: 'negative', url: '/inventory/stock?tab=negative', icon: 'trending-down', permission: 'inv.stock.view' },
];

/** The inventory reports (SPEC §5.7), the ones this user may open. */
@Component({
  selector: 'mk-inv-reports-page',
  imports: [RouterLink, TranslatePipe, Page, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.reports.title' | t" [subtitle]="'inventory.reports.hint' | t">
      <div class="grid">
        @for (r of reports(); track r.key) {
          <a class="tile" [routerLink]="r.url.split('?')[0]" [queryParams]="query(r.url)">
            <mk-icon [name]="r.icon" [size]="24" />
            <span class="text"><span class="title">{{ 'inventory.reports.' + r.key + '.title' | t }}</span><span class="hint">{{ 'inventory.reports.' + r.key + '.hint' | t }}</span></span>
          </a>
        }
      </div>
    </mk-page>
  `,
  styles: `
    .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); }
    .tile { display: flex; align-items: start; gap: 14px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .tile mk-icon { color: var(--mk-primary); }
    .text { display: grid; gap: 4px; }
    .title { font: var(--mk-title-s); }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class ReportsPage {
  private readonly session = inject(SessionService);
  protected readonly reports = computed(() => INVENTORY_REPORTS.filter((r) => this.session.can(r.permission, INVENTORY_MODULE) && (!r.cost || this.session.can(SENSITIVE.viewCost))));

  protected query(url: string): Record<string, string> | null {
    const search = url.split('?')[1];
    return search ? Object.fromEntries(new URLSearchParams(search)) : null;
  }
}
