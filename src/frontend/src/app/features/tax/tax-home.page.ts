import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { isApiError } from '../../core/api/api-error';
import { TaxApi } from '../../core/api/api-tax';
import type { VatReturnReport } from '../../core/api/api-tax.types';
import { DatePipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { periodRange } from '../../shared/report/report-page';
import { todayIso } from '../../shared/ui/calendar';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { CompanyScope, CompanySelect, companyData } from '../accounting/common/company-scope';
import { HubTile, HubTiles } from '../accounting/common/tiles';
import { TAX, TAX_MODULE } from './tax.access';
import { periodOn } from './tax-rules';

interface Attention {
  key: 'noRate' | 'notReconciled' | 'credentials';
  icon: IconName;
  url: string;
  count: number;
}

const tile = (icon: IconName, titleKey: string, bodyKey: string, url: string, resource: string): HubTile => ({ icon, titleKey, bodyKey, url, permission: perm(resource, 'view'), module: TAX_MODULE });

/**
 * The tax home: last month's VAT as the return will show it, whether the register agrees with the
 * ledger, what needs attention, and the module's screens.
 */
@Component({
  selector: 'mk-tax-home-page',
  imports: [RouterLink, TranslatePipe, DatePipe, MoneyPipe, CompanySelect, HubTiles, Icon, MkButton, Page, Skeleton, StateSwitcher, StateTemplate, TicketCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.title' | t" [subtitle]="'tax.home.hint' | t">
      <mk-company-select mkActions />
      <div class="top">
        @if (canReports()) {
          <mk-state-switcher [state]="vat.state()" [errorMessage]="vat.error()" (retry)="vat.load()">
            <ng-template mkState="loading"><mk-skeleton height="196px" radius="20px" /></ng-template>
            <ng-template mkState="content">
              @if (vat.value(); as v) {
                @if (v.report; as r) {
                  <mk-ticket-card pine class="mk-enter-item">
                    <p class="h-label">{{ (r.netTax < 0 ? 'tax.home.credit' : 'tax.home.due') | t }}</p>
                    <p class="h-value"><bdi dir="ltr" class="mk-num">{{ abs(r.netTax) | mkMoney: r.baseCurrency }}</bdi></p>
                    <p class="h-range">{{ r.from | mkDate: 'month' }}</p>
                    <div mkStub class="h-stub">
                      <span>{{ 'tax.vat.output' | t }} <bdi dir="ltr" class="mk-num">{{ r.outputTax | mkMoney: r.baseCurrency }}</bdi></span>
                      <span>{{ 'tax.vat.input' | t }} <bdi dir="ltr" class="mk-num">{{ r.inputTax | mkMoney: r.baseCurrency }}</bdi></span>
                      <a mkButton="text" size="sm" class="h-link" routerLink="/tax/reports/vat-return">{{ 'tax.home.openReturn' | t }}</a>
                    </div>
                  </mk-ticket-card>
                } @else {
                  <section class="card"><p class="muted">{{ 'tax.home.branchOnly' | t }}</p><a mkButton="tonal" size="sm" routerLink="/tax/reports/vat-return">{{ 'tax.vat.title' | t }}</a></section>
                }
              }
            </ng-template>
          </mk-state-switcher>
        }
        <section class="card">
          <h2>{{ 'tax.home.attention' | t }}</h2>
          <mk-state-switcher [state]="attention.state()" [errorMessage]="attention.error()" (retry)="attention.load()">
            <ng-template mkState="loading"><mk-skeleton height="100px" radius="12px" /></ng-template>
            <ng-template mkState="empty"><p class="fine"><mk-icon name="check-circle" [size]="20" />{{ 'tax.home.allFine' | t }}</p></ng-template>
            <ng-template mkState="content">
              <ul>
                @for (item of attention.value(); track item.key) {
                  <li><a [routerLink]="item.url"><mk-icon [name]="item.icon" [size]="20" /><span>{{ 'tax.home.items.' + item.key | t: { count: item.count } }}</span><mk-icon name="chevron-right" [size]="16" /></a></li>
                }
              </ul>
            </ng-template>
          </mk-state-switcher>
        </section>
      </div>
      <h2>{{ 'tax.home.setup' | t }}</h2>
      <mk-hub-tiles [tiles]="setup" />
      <h2>{{ 'tax.home.reports' | t }}</h2>
      <mk-hub-tiles [tiles]="reports" />
    </mk-page>
  `,
  styles: `
    h2 { margin-block: 24px 12px; font: var(--mk-title-m); }
    .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: stretch; }
    @media (min-width: 1024px) { .top { grid-template-columns: minmax(0, 6fr) minmax(0, 5fr); } }
    .h-label, .h-range { margin: 0; font: var(--mk-body-m); opacity: 0.85; }
    .h-value { margin: 6px 0; font: var(--mk-headline-m); }
    .h-stub { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; font: var(--mk-body-m); }
    .h-link { margin-inline-start: auto; color: inherit; }
    .card { display: grid; gap: 10px; align-content: start; padding: 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .card h2 { margin: 0; font: var(--mk-title-s); }
    .card ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .card a:not(.mk-btn) { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; color: var(--mk-on-surface); font: var(--mk-body); text-decoration: none; }
    .card a:not(.mk-btn):hover { background: var(--mk-hover-layer); }
    .card a span { flex: 1; }
    .card a > mk-icon:first-child { color: var(--mk-tertiary); }
    .muted { margin: 0; color: var(--mk-on-surface-variant); }
    .fine { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-primary); }
  `,
})
export class TaxHomePage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly scope = inject(CompanyScope);
  private readonly can = (resource: string) => this.session.can(perm(resource, 'view'), TAX_MODULE);
  protected readonly canReports = computed(() => this.can(TAX.reports));

  /** Last month's return; a user limited to some branches reads it per branch on its own screen. */
  protected readonly vat = companyData<{ report: VatReturnReport | null }>(async (companyId) => {
    const { from, to } = periodRange('lastMonth');
    try {
      return { report: await this.api.vatReturn(companyId, from!, to!) };
    } catch (error) {
      if (isApiError(error, 'TAX_ALL_BRANCHES_REQUIRED')) return { report: null };
      throw error;
    }
  }, () => false);

  protected readonly attention = companyData<Attention[]>(async (companyId) => {
    const items: Attention[] = [];
    const today = todayIso();
    if (this.can(TAX.codes)) {
      const codes = await this.api.codes(this.scope.country(), null, false).catch(() => []);
      const noRate = codes.filter((c) => !periodOn(c.rates, today)).length;
      if (noRate) items.push({ key: 'noRate', icon: 'percent', url: '/tax/codes', count: noRate });
    }
    const report = this.vat.value()?.report;
    if (report && !report.isReconciled) items.push({ key: 'notReconciled', icon: 'scale', url: '/tax/reports/vat-return', count: report.reconciliation.filter((r) => r.difference !== 0).length });
    if (this.can(TAX.setup) && this.scope.country() === 'EG') {
      const e = await this.api.eReceiptSettings(companyId).catch(() => null);
      if (e?.enabled && !e.hasCredentials) items.push({ key: 'credentials', icon: 'key', url: '/tax/settings/e-receipts', count: 1 });
    }
    return items;
  });

  protected readonly setup: readonly HubTile[] = [
    tile('percent', 'tax.codes.title', 'tax.home.tiles.codes', '/tax/codes', TAX.codes),
    tile('tags', 'tax.categories.title', 'tax.home.tiles.categories', '/tax/categories', TAX.categories),
    tile('users', 'tax.partners.title', 'tax.home.tiles.partners', '/tax/partner-profiles', TAX.setup),
    tile('calculator', 'tax.simulator.title', 'tax.home.tiles.simulator', '/tax/simulator', TAX.codes),
    tile('file-check', 'tax.readiness.title', 'tax.home.tiles.readiness', '/tax/readiness', TAX.setup),
    tile('cog', 'tax.settings.title', 'tax.home.tiles.settings', '/tax/settings', TAX.setup),
  ];
  protected readonly reports: readonly HubTile[] = [
    tile('file-check', 'tax.vat.title', 'tax.home.tiles.vat', '/tax/reports/vat-return', TAX.reports),
    tile('hand-coins', 'tax.withholding.title', 'tax.home.tiles.withholding', '/tax/reports/withholding', TAX.reports),
    tile('book-open', 'tax.register.title', 'tax.home.tiles.register', '/tax/register', TAX.register),
    tile('send', 'tax.einvoice.title', 'tax.home.tiles.einvoice', '/tax/e-invoices', TAX.setup),
  ];

  protected abs(value: number): number {
    return Math.abs(value);
  }
}
