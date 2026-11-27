import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect, companyData } from '../common/company-scope';
import { HubTile, HubTiles } from '../common/tiles';
import { periodOf } from '../periods/fiscal';
import { problemCount, purposeRows } from '../posting/posting-view';

const own = (icon: HubTile['icon'], titleKey: string, bodyKey: string, url: string, permission: string): HubTile => ({ icon, titleKey, bodyKey, url, permission, module: ACCOUNTING_MODULE });

/**
 * The settings of accounting (`/accounting/settings`): whether the company's setup is complete (posting
 * accounts, the open fiscal year, the rates of its currencies), then every setting of the module and the
 * shared ones that shape its documents.
 */
@Component({
  selector: 'mk-accounting-settings-page',
  imports: [RouterLink, TranslatePipe, CompanySelect, HubTiles, Icon, MkButton, Page, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.settings.title' | t" [subtitle]="'accounting.settings.hint' | t">
      <mk-company-select mkActions />
      <section class="health">
        <h2>{{ 'accounting.settings.health' | t }}</h2>
        <mk-state-switcher [state]="health.state()" [errorMessage]="health.error()" (retry)="health.load()">
          <ng-template mkState="loading"><mk-skeleton height="96px" radius="14px" /></ng-template>
          <ng-template mkState="content">
            <ul>
              @for (check of health.value(); track check.key) {
                <li [class.off]="!check.ok">
                  <mk-icon [name]="check.ok ? 'check-circle' : 'exclamation-triangle'" [size]="20" />
                  <span>{{ 'accounting.settings.checks.' + check.key + (check.ok ? '.ok' : '.off') | t: check.params }}</span>
                  @if (!check.ok) {
                    <a mkButton="tonal" size="sm" [routerLink]="check.url">{{ 'accounting.settings.fix' | t }}</a>
                  }
                </li>
              }
            </ul>
          </ng-template>
        </mk-state-switcher>
      </section>

      <h2>{{ 'accounting.settings.module' | t }}</h2>
      <mk-hub-tiles [tiles]="tiles" />
      <h2>{{ 'accounting.settings.documents' | t }}</h2>
      <mk-hub-tiles [tiles]="shared" />
    </mk-page>
  `,
  styles: `
    h2 { margin-block: 20px 12px; font: var(--mk-title-m); }
    .health { padding: 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .health h2 { margin-block-start: 0; }
    .health ul { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .health li { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font: var(--mk-body); }
    .health li mk-icon { color: var(--mk-primary); }
    .health li.off mk-icon { color: var(--mk-error); }
    .health li span { flex: 1 1 240px; }
  `,
})
export class AccountingSettingsPage {
  private readonly api = inject(AccountingApi);
  private readonly session = inject(SessionService);
  protected readonly scope = inject(CompanyScope);

  protected readonly tiles: readonly HubTile[] = [
    own('workflow', 'accounting.posting.title', 'accounting.settings.about.posting', '/accounting/settings/posting-setup', perm(ACCOUNTING.postingSetup, 'view')),
    own('list-tree', 'accounting.accounts.title', 'accounting.settings.about.accounts', '/accounting/accounts', perm(ACCOUNTING.accounts, 'view')),
    own('calendar-check', 'accounting.periods.title', 'accounting.settings.about.periods', '/accounting/periods', perm(ACCOUNTING.periods, 'view')),
    own('coins', 'accounting.currencies.title', 'accounting.settings.about.currencies', '/accounting/currencies', perm(ACCOUNTING.currencies, 'view')),
    own('layers', 'accounting.dimensions.title', 'accounting.settings.about.dimensions', '/accounting/dimensions', perm(ACCOUNTING.dimensions, 'view')),
    own('book-open', 'accounting.opening.title', 'accounting.settings.about.opening', '/accounting/opening-balances', perm(ACCOUNTING.journals, 'view')),
  ];
  protected readonly shared: readonly HubTile[] = [
    { icon: 'hash', titleKey: 'nav.numberSeries', bodyKey: 'accounting.settings.about.series', url: '/settings/number-series', permission: 'core.numberSeries.view', module: 'core' },
    { icon: 'workflow', titleKey: 'nav.approvalRules', bodyKey: 'accounting.settings.about.rules', url: '/settings/approval-rules', permission: 'core.approvalRules.view', module: 'core' },
    { icon: 'print', titleKey: 'nav.printTemplates', bodyKey: 'accounting.settings.about.print', url: '/settings/print-templates', permission: 'workspace.printTemplates.view', module: 'workspace' },
    { icon: 'text-cursor-input', titleKey: 'nav.customFields', bodyKey: 'accounting.settings.about.fields', url: '/settings/custom-fields', permission: 'workspace.customFields.view', module: 'workspace' },
  ];

  private readonly can = (resource: string) => this.session.can(perm(resource, 'view'), ACCOUNTING_MODULE);

  protected readonly health = companyData(async (companyId) => {
    const today = todayIso();
    const checks: { key: 'posting' | 'year' | 'rates'; ok: boolean; url: string; params: Record<string, string | number> }[] = [];
    const [purposes, rules, years, currencies, rates] = await Promise.all([
      this.can(ACCOUNTING.postingSetup) ? this.api.purposes() : Promise.resolve(null),
      this.can(ACCOUNTING.postingSetup) ? this.api.postingRules(companyId) : Promise.resolve(null),
      this.can(ACCOUNTING.periods) ? this.api.fiscalYears(companyId) : Promise.resolve(null),
      this.can(ACCOUNTING.currencies) ? this.api.currencies() : Promise.resolve(null),
      this.can(ACCOUNTING.currencies) ? this.api.rates(companyId) : Promise.resolve(null),
    ]);
    if (purposes && rules) {
      const missing = problemCount(purposeRows(purposes, rules, [], null));
      checks.push({ key: 'posting', ok: missing === 0, url: '/accounting/settings/posting-setup', params: { count: missing } });
    }
    if (years) {
      const found = periodOf(years, today);
      checks.push({ key: 'year', ok: !!found && found.period.status === 'Open', url: '/accounting/periods', params: { name: found?.year.name ?? '' } });
    }
    if (currencies && rates) {
      // Only the currencies somebody already entered rates for: the seeded list has many nobody uses.
      const used = currencies.filter((c) => c.isActive && rates.some((r) => r.currencyCode === c.code));
      const stale = used.filter((c) => !rates.some((r) => r.currencyCode === c.code && r.date >= today));
      checks.push({ key: 'rates', ok: stale.length === 0, url: '/accounting/currencies', params: { codes: stale.map((c) => c.code).join('، ') } });
    }
    return checks;
  });
}
