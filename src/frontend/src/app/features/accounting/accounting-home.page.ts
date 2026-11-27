import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountingApi } from '../../core/api/api-accounting';
import { ListsApi } from '../../core/api/api-workspace';
import { DatePipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { ChangeChip } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { ACCOUNTING, ACCOUNTING_MODULE } from './accounting.access';
import { CompanyScope, CompanySelect, companyData } from './common/company-scope';
import { HubTile, HubTiles } from './common/tiles';
import { periodOf } from './periods/fiscal';
import { problemCount, purposeRows } from './posting/posting-view';
import { fiscalStart } from './reports/report-filters';
import { changePercent } from './reports/report-rows';

interface Attention {
  key: 'posting' | 'period' | 'drafts' | 'approvals' | 'recurring';
  icon: IconName;
  url: string;
  count: number;
}

/** A statement line's amount by key (0 when the statement does not have it). */
const amountOf = (lines: readonly { key: string; amount: number }[], key: string) => lines.find((l) => l.key === key)?.amount ?? 0;

/**
 * The accounting home: the year's result so far, what needs attention (purposes without an account, a
 * closed month, waiting journals, a recurring entry that failed) and the module's screens.
 */
@Component({
  selector: 'mk-accounting-home-page',
  imports: [RouterLink, TranslatePipe, DatePipe, MoneyPipe, CanDirective, ChangeChip, CompanySelect, HubTiles, Icon, MkButton, Page, Skeleton, StateSwitcher, StateTemplate, TicketCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.title' | t" [subtitle]="'accounting.home.hint' | t">
      <ng-container mkActions>
        <mk-company-select />
        <a *mkCan="perm(R.journals, 'create'); module: M" mkButton="filled" routerLink="/accounting/journals/new"><mk-icon name="plus" />{{ 'accounting.journals.new' | t }}</a>
      </ng-container>

      <div class="top">
        @if (canReport()) {
          <mk-state-switcher [state]="result.state()" [errorMessage]="result.error()" (retry)="result.load()">
            <ng-template mkState="loading"><mk-skeleton height="196px" radius="20px" /></ng-template>
            <ng-template mkState="content">
              @if (result.value(); as r) {
                <mk-ticket-card pine class="hero mk-enter-item">
                  <p class="h-label">{{ (r.net < 0 ? 'accounting.home.loss' : 'accounting.home.profit') | t }}</p>
                  <p class="h-value"><bdi dir="ltr" class="mk-num">{{ r.net | mkMoney: r.currency }}</bdi></p>
                  <p class="h-range">{{ 'accounting.reports.fromTo' | t: { from: (r.from | mkDate), to: (r.to | mkDate) } }}</p>
                  <dl mkStub class="h-stub">
                    <div><dt>{{ 'accounting.home.revenue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.revenue | mkMoney: r.currency }}</bdi></dd></div>
                    <div><dt>{{ 'accounting.home.expenses' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.expenses | mkMoney: r.currency }}</bdi></dd></div>
                    <div><dt>{{ 'accounting.home.lastYear' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.previous | mkMoney: r.currency }}</bdi>@if (r.percent !== null) { <mk-change-chip class="change" [value]="r.percent" />}</dd></div>
                  </dl>
                </mk-ticket-card>
              }
            </ng-template>
          </mk-state-switcher>
        }

        <section class="attention">
          <h2>{{ 'accounting.home.attention' | t }}</h2>
          <mk-state-switcher [state]="attention.state()" [errorMessage]="attention.error()" (retry)="attention.load()">
            <ng-template mkState="loading"><mk-skeleton height="120px" radius="12px" /></ng-template>
            <ng-template mkState="empty"><p class="fine"><mk-icon name="check-circle" [size]="20" />{{ 'accounting.home.allFine' | t }}</p></ng-template>
            <ng-template mkState="content">
              <ul>
                @for (item of attention.value(); track item.key) {
                  <li>
                    <a [routerLink]="item.url"><mk-icon [name]="item.icon" [size]="20" /><span>{{ 'accounting.home.items.' + item.key | t: { count: item.count } }}</span><mk-icon name="chevron-right" [size]="16" /></a>
                  </li>
                }
              </ul>
            </ng-template>
          </mk-state-switcher>
        </section>
      </div>

      <h2>{{ 'accounting.home.work' | t }}</h2>
      <mk-hub-tiles [tiles]="work" />
      <h2>{{ 'accounting.home.setup' | t }}</h2>
      <mk-hub-tiles [tiles]="setup" />
    </mk-page>
  `,
  styles: `
    h2 { margin-block: 24px 12px; font: var(--mk-title-m); }
    .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: stretch; }
    @media (min-width: 1024px) { .top { grid-template-columns: minmax(0, 6fr) minmax(0, 5fr); } }
    .h-label, .h-range { margin: 0; font: var(--mk-body-m); opacity: 0.85; }
    .h-value { margin: 6px 0; font: var(--mk-headline-m); }
    .h-stub { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 0; }
    dt { font: var(--mk-label-m); opacity: 0.85; }
    dd { margin: 2px 0 0; font: var(--mk-title-s); }
    .change { margin-inline-start: 6px; color: inherit; }
    .attention { padding: 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .attention h2 { margin-block: 0 10px; font: var(--mk-title-s); }
    .attention ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .attention a { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; color: var(--mk-on-surface); font: var(--mk-body); text-decoration: none; }
    .attention a:hover { background: var(--mk-hover-layer); }
    .attention a > mk-icon:first-child { color: var(--mk-tertiary); }
    .attention a span { flex: 1; }
    .fine { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-primary); font: var(--mk-body); }
  `,
})
export class AccountingHomePage {
  private readonly api = inject(AccountingApi);
  private readonly lists = inject(ListsApi);
  private readonly session = inject(SessionService);
  private readonly scope = inject(CompanyScope);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  private readonly can = (resource: string) => this.session.can(perm(resource, 'view'), ACCOUNTING_MODULE);
  protected readonly canReport = computed(() => this.can(ACCOUNTING.reports));

  /** The fiscal year to date against the same dates a year earlier. */
  protected readonly result = companyData(async (companyId) => {
    if (!this.canReport()) return null;
    const to = todayIso();
    const from = fiscalStart(this.scope.company(), to);
    const s = await this.api.incomeStatement({ companyId, from, to, compare: 'PreviousYear' });
    const revenue = amountOf(s.lines, 'revenue.total') + amountOf(s.lines, 'otherIncome.total');
    return { net: s.result, revenue, expenses: revenue - s.result, previous: s.compareResult ?? 0, percent: changePercent(s.result, s.compareResult), currency: s.currencyCode, from: s.from, to: s.to };
  });

  protected readonly attention = companyData<Attention[]>(async (companyId) => {
    const count = (status: string) =>
      this.lists
        .query('gl.journals', { page: 1, pageSize: 1, includeCustomFields: false, filters: [{ field: 'status', op: 'eq', value: status }, { field: 'companyId', op: 'eq', value: companyId }] })
        .then((r) => r.total)
        .catch(() => 0);
    const [purposes, rules, years, drafts, approvals, recurring] = await Promise.all([
      this.can(ACCOUNTING.postingSetup) ? this.api.purposes() : Promise.resolve(null),
      this.can(ACCOUNTING.postingSetup) ? this.api.postingRules(companyId) : Promise.resolve(null),
      this.can(ACCOUNTING.periods) ? this.api.fiscalYears(companyId) : Promise.resolve(null),
      this.can(ACCOUNTING.journals) ? count('Draft') : Promise.resolve(0),
      this.can(ACCOUNTING.journals) ? count('PendingApproval') : Promise.resolve(0),
      this.can(ACCOUNTING.journals) ? this.api.recurringEntries() : Promise.resolve([]),
    ]);
    const items: Attention[] = [];
    const missing = purposes && rules ? problemCount(purposeRows(purposes, rules, [], null)) : 0;
    if (missing) items.push({ key: 'posting', icon: 'exclamation-triangle', url: '/accounting/settings/posting-setup', count: missing });
    if (years && periodOf(years, todayIso())?.period.status !== 'Open') items.push({ key: 'period', icon: 'lock', url: '/accounting/periods', count: 1 });
    const failed = recurring.filter((r) => r.companyId === companyId && r.lastError).length;
    if (failed) items.push({ key: 'recurring', icon: 'history', url: '/accounting/recurring', count: failed });
    if (approvals) items.push({ key: 'approvals', icon: 'hourglass', url: '/accounting/journals', count: approvals });
    if (drafts) items.push({ key: 'drafts', icon: 'file-edit', url: '/accounting/journals', count: drafts });
    return items;
  });

  protected readonly work: readonly HubTile[] = [
    { icon: 'receipt-text', titleKey: 'accounting.journals.title', bodyKey: 'accounting.home.tiles.journals', url: '/accounting/journals', permission: perm(ACCOUNTING.journals, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'history', titleKey: 'accounting.recurring.title', bodyKey: 'accounting.home.tiles.recurring', url: '/accounting/recurring', permission: perm(ACCOUNTING.journals, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'list-tree', titleKey: 'accounting.accounts.title', bodyKey: 'accounting.home.tiles.accounts', url: '/accounting/accounts', permission: perm(ACCOUNTING.accounts, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'chart-column', titleKey: 'accounting.reports.title', bodyKey: 'accounting.home.tiles.reports', url: '/accounting/reports', permission: perm(ACCOUNTING.reports, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'trending-up', titleKey: 'accounting.fx.title', bodyKey: 'accounting.home.tiles.fx', url: '/accounting/fx-revaluations', permission: perm(ACCOUNTING.periods, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'calendar-check', titleKey: 'accounting.periods.title', bodyKey: 'accounting.home.tiles.periods', url: '/accounting/periods', permission: perm(ACCOUNTING.periods, 'view'), module: ACCOUNTING_MODULE },
  ];
  protected readonly setup: readonly HubTile[] = [
    { icon: 'workflow', titleKey: 'accounting.posting.title', bodyKey: 'accounting.settings.about.posting', url: '/accounting/settings/posting-setup', permission: perm(ACCOUNTING.postingSetup, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'coins', titleKey: 'accounting.currencies.title', bodyKey: 'accounting.settings.about.currencies', url: '/accounting/currencies', permission: perm(ACCOUNTING.currencies, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'layers', titleKey: 'accounting.dimensions.title', bodyKey: 'accounting.settings.about.dimensions', url: '/accounting/dimensions', permission: perm(ACCOUNTING.dimensions, 'view'), module: ACCOUNTING_MODULE },
    { icon: 'book-open', titleKey: 'accounting.opening.title', bodyKey: 'accounting.settings.about.opening', url: '/accounting/opening-balances', permission: perm(ACCOUNTING.journals, 'view'), module: ACCOUNTING_MODULE },
  ];
}
