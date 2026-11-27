import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { TreasuryAccountRow } from '../../core/api/api-treasury.types';
import { formatMoney } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import type { ListSource } from '../../shared/data-grid/list-source';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import type { MenuItem } from '../../shared/ui/menu';
import { MkMenuButton } from '../../shared/ui/menu';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { scopedListSource } from '../partners/scoped-list';
import { TREASURY, TREASURY_MODULE, TREASURY_SENSITIVE } from './treasury.access';

type Scope = 'all' | 'CashBox' | 'BankAccount';

/**
 * Cash boxes and bank accounts (`tr.accounts`), the user's own (or all with the "all accounts" permission): kind,
 * currency, bank and the current balance (for who may see balances). A row opens the account.
 */
@Component({
  selector: 'mk-treasury-accounts-page',
  imports: [TranslatePipe, RouterLink, CanDirective, Page, DataGrid, GridCell, MkButton, MkMenuButton, MkRadioGroup, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.accounts.title' | t" [subtitle]="'treasury.accounts.hint' | t" width="wide">
      @if (more().length) {
        <mk-menu-button mkActions [items]="more()" [label]="'treasury.accounts.more' | t" />
      }
      <a *mkCan="'tr.accounts.create'; module: MODULE" mkActions mkButton="filled" routerLink="/treasury/accounts/new" [queryParams]="scope() === 'all' ? {} : { kind: scope() }">
        <mk-icon name="plus" />{{ 'treasury.accounts.new.' + scope() | t }}
      </a>
      <mk-data-grid
        gridId="tr.accounts"
        [source]="list"
        [emptyTitle]="'treasury.accounts.empty' | t"
        [emptyMessage]="'treasury.accounts.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('treasury.accounts.new.' + scope() | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        <mk-radio-group mkGridActions appearance="segmented" [options]="scopes()" [value]="scope()" (valueChange)="setScope($any($event))" [ariaLabel]="'treasury.accounts.kind' | t" />
        <ng-template mkCell="kind" let-row>
          <span class="kind"><mk-icon [name]="$any(row).kind === 'CashBox' ? 'wallet' : 'landmark'" [size]="16" />{{ 'treasury.kinds.' + $any(row).kind | t }}</span>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .kind { display: inline-flex; align-items: center; gap: 6px; }
  `,
})
export class TreasuryAccountsPage {
  private readonly api = inject(TreasuryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly prefs = inject(PreferencesService);

  /** Query parameter: `CashBox` or `BankAccount`. */
  readonly kind = input<string | null>(null);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly scope = computed<Scope>(() => (this.kind() === 'CashBox' || this.kind() === 'BankAccount' ? (this.kind() as Scope) : 'all'));
  private readonly fixed = computed(() => {
    const fixed: Record<string, string> = {};
    if (this.scope() !== 'all') fixed['kind'] = this.scope();
    return fixed;
  });
  protected readonly canCreate = computed(() => this.session.can(`${TREASURY.accounts}.create`, TREASURY_MODULE));
  protected readonly scopes = computed(() => [
    { value: 'all', label: this.i18n.t('treasury.accounts.all') },
    { value: 'CashBox', label: this.i18n.t('treasury.kinds.CashBox') },
    { value: 'BankAccount', label: this.i18n.t('treasury.kinds.BankAccount') },
  ]);

  /** Balances come from the accounts endpoint (the list engine has none), for who may see them. */
  private readonly balances = signal(new Map<string, { balance: number; currency: string }>());
  private readonly showBalances = computed(() => this.session.can(TREASURY_SENSITIVE.viewBalances));
  private readonly inner = scopedListSource<TreasuryAccountRow>('tr.accounts', this.fixed, { columns: this.overrides() });
  protected readonly list: ListSource<TreasuryAccountRow> = {
    ...this.inner,
    columns: computed(() => {
      const columns = this.inner.columns();
      if (!this.showBalances() || !columns.length) return columns;
      const balance: GridColumn<TreasuryAccountRow> = {
        field: 'balance',
        headerKey: 'treasury.accounts.balance',
        type: 'text',
        align: 'end',
        ltr: true,
        sortable: false,
        filter: false,
        groupable: false,
        mobile: 'meta',
        width: '160px',
        value: (r) => this.balanceText(r.id),
      };
      return [...columns, balance];
    }),
  };

  protected readonly more = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [];
    if (this.session.can(`${TREASURY.reports}.view`, TREASURY_MODULE) && this.showBalances()) {
      items.push({ label: this.i18n.t('treasury.reports.book'), icon: 'book-open', routerLink: '/treasury/reports/book' });
    }
    if (this.session.can(`${TREASURY.accounts}.create`, TREASURY_MODULE) && this.session.hasModule('workspace')) {
      items.push({ label: this.i18n.t('treasury.accounts.openingBalances'), icon: 'file-up', routerLink: '/imports/tr.openingBalances' });
    }
    if (this.session.can(`${TREASURY.accounts}.edit`, TREASURY_MODULE) && this.session.hasModule('workspace')) {
      items.push({ label: this.i18n.t('nav.recycleBin'), icon: 'recycle-bin', routerLink: '/recycle-bin' });
    }
    return items;
  });

  constructor() {
    void this.list.load();
    effect(() => {
      const company = this.branches.company()?.id ?? null;
      if (this.showBalances()) untracked(() => void this.loadBalances(company));
    });
  }

  private async loadBalances(companyId: string | null): Promise<void> {
    try {
      const accounts = await this.api.accounts(companyId, null, true);
      this.balances.set(new Map(accounts.filter((a) => a.balance !== null).map((a) => [a.id, { balance: a.balance ?? 0, currency: a.currencyCode }])));
    } catch {
      this.balances.set(new Map());
    }
  }

  private balanceText(id: string): string {
    const entry = this.balances().get(id);
    return entry ? formatMoney(entry.balance, entry.currency, this.prefs.locale(), this.prefs.digitStyle()) : '';
  }

  private overrides() {
    const locale = () => this.i18n.locale();
    return {
      kind: { type: 'custom' as const, width: '140px', mobile: 'subtitle' as const },
      code: { ltr: true, mobile: 'meta' as const, width: '110px' },
      get nameAr() {
        return { mobile: locale() === 'ar' ? ('title' as const) : ('none' as const), hidden: locale() !== 'ar' };
      },
      get nameEn() {
        return { mobile: locale() === 'en' ? ('title' as const) : ('none' as const), hidden: locale() !== 'en' };
      },
      currencyCode: { ltr: true, width: '90px' },
      accountNumber: { ltr: true },
      branchId: { value: (r: TreasuryAccountRow) => this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) },
      isActive: { type: 'custom' as const, mobile: 'status' as const, width: '110px' },
    };
  }

  protected setScope(scope: Scope): void {
    void this.router.navigate([], { queryParams: { kind: scope === 'all' ? null : scope }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: TreasuryAccountRow): void {
    void this.router.navigate(['/treasury/accounts', row.id]);
  }

  protected create(): void {
    void this.router.navigate(['/treasury/accounts/new'], { queryParams: this.scope() === 'all' ? {} : { kind: this.scope() } });
  }
}
