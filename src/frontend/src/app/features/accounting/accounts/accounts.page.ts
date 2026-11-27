import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { AccountDto, AccountType, ChartTemplateDto } from '../../../core/api/api-accounting.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { LayoutService } from '../../../core/theme/layout.service';
import { ThemeService } from '../../../core/theme/theme.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { MK_TABS } from '../../../shared/ui/tabs';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect, companyData } from '../common/company-scope';
import { ACCOUNT_TYPES, AccountNode, childrenOf, possibleParents, toSaveRequest, visibleNodes } from './account-tree';

interface AccountRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  type: AccountType;
  category: string;
  isActive: boolean;
}

/**
 * The chart of accounts (P5, SPEC §8.1) of a company: the tree (search, type, expand, balances, move,
 * activate, delete) and the same accounts as a list on the list engine (saved filters, group-by,
 * Excel and PDF). A company without accounts gets its chart from a country template.
 */
@Component({
  selector: 'mk-accounts-page',
  imports: [
    RouterLink,
    TranslatePipe,
    DigitsPipe,
    AmountPipe,
    NamePipe,
    CanDirective,
    CompanySelect,
    DataGrid,
    GridCell,
    MkButton,
    MkCheckbox,
    MkDialog,
    MkDialogFooter,
    MkMenuButton,
    MkSelect,
    MK_TABS,
    Badge,
    EmptyState,
    Field,
    Icon,
    Page,
    SkeletonList,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.accounts.title' | t" [subtitle]="'accounting.accounts.hint' | t" width="wide">
      <ng-container mkActions>
        <mk-company-select />
        <a *mkCan="perm(R.accounts, 'create'); module: M" mkButton="outlined" routerLink="/imports/gl.accounts"><mk-icon name="file-up" />{{ 'accounting.common.import' | t }}</a>
        <a *mkCan="perm(R.accounts, 'create'); module: M" mkButton="filled" routerLink="/accounting/accounts/new"><mk-icon name="plus" />{{ 'accounting.accounts.new' | t }}</a>
      </ng-container>

      <mk-tabs [(value)]="tab">
        <mk-tab-list [ariaLabel]="'accounting.accounts.title' | t">
          <mk-tab value="tree"><mk-icon name="list-tree" [size]="18" />{{ 'accounting.accounts.tree' | t }}</mk-tab>
          <mk-tab value="list"><mk-icon name="table" [size]="18" />{{ 'accounting.accounts.list' | t }}</mk-tab>
        </mk-tab-list>

        <mk-tab-panel value="tree">
          <mk-state-switcher [state]="chart.state()" [errorMessage]="chart.error()" (retry)="chart.load()">
            <ng-template mkState="loading"><mk-skeleton-list [count]="10" /></ng-template>

            <ng-template mkState="empty">
              <section class="start">
                <mk-empty-state [title]="'accounting.accounts.emptyTitle' | t" [message]="'accounting.accounts.emptyMessage' | t" />
                @if (canCreate()) {
                  <div class="templates">
                    @for (template of templates(); track template.key) {
                      <button type="button" class="template" [disabled]="!!applying()" (click)="apply(template)">
                        <mk-icon name="list-tree" [size]="22" />
                        <span class="t-name">{{ template | mkName }}</span>
                        <span class="t-count">{{ 'accounting.accounts.templateCount' | t: { count: template.accountCount } }}</span>
                      </button>
                    }
                  </div>
                }
              </section>
            </ng-template>

            <ng-template mkState="content">
              <div class="bar mk-panel" role="search">
                <label class="search">
                  <mk-icon name="search" [size]="18" />
                  <span class="mk-visually-hidden">{{ 'grid.search' | t }}</span>
                  <input type="search" [placeholder]="'accounting.accounts.search' | t" [value]="search()" (input)="search.set($any($event.target).value)" (keydown.arrowdown)="focusRow(0, $event)" dir="auto" />
                </label>
                <mk-select class="type" [options]="typeOptions()" [value]="type()" (valueChange)="type.set($any($event))" [ariaLabel]="'accounting.accounts.type' | t" />
                <mk-checkbox [value]="activeOnly()" (valueChange)="activeOnly.set($event)" [label]="'accounting.accounts.activeOnly' | t" />
                @if (canReport()) {
                  <mk-checkbox [value]="balancesOn()" (valueChange)="toggleBalances($event)" [label]="'accounting.accounts.showBalances' | t" />
                }
                <span class="spacer"></span>
                <button type="button" mkButton="text" size="sm" (click)="expandAll()">{{ 'accounting.accounts.expandAll' | t }}</button>
                <button type="button" mkButton="text" size="sm" (click)="collapseAll()">{{ 'accounting.accounts.collapseAll' | t }}</button>
              </div>

              @if (nodes().length) {
                <div class="tree" role="treegrid" [attr.aria-label]="'accounting.accounts.title' | t" [attr.aria-rowcount]="nodes().length + 1" [class.with-balance]="balancesOn()">
                  <div class="row head" role="row">
                    <span role="columnheader">{{ 'accounting.accounts.account' | t }}</span>
                    <span role="columnheader" class="c-category">{{ 'accounting.accounts.category' | t }}</span>
                    <span role="columnheader" class="c-flags">{{ 'accounting.accounts.flags' | t }}</span>
                    @if (balancesOn()) {
                      <span role="columnheader" class="c-balance">{{ 'accounting.accounts.balance' | t }}</span>
                    }
                    <span role="columnheader" class="c-actions"><span class="mk-visually-hidden">{{ 'common.actions' | t }}</span></span>
                  </div>
                  @for (node of nodes(); track node.account.id; let i = $index) {
                    <div
                      class="row"
                      role="row"
                      [class.group]="node.account.isGroup"
                      [class.inactive]="!node.account.isActive"
                      [attr.data-row]="i"
                      [attr.aria-level]="node.depth + 1"
                      [attr.aria-expanded]="node.children ? node.expanded : null"
                      [attr.tabindex]="i === focused() ? 0 : -1"
                      (focus)="focused.set(i)"
                      (keydown)="onKey($event, node, i)"
                      (dblclick)="open(node.account)"
                    >
                      <span class="c-name" role="gridcell" [style.padding-inline-start.px]="node.depth * 20">
                        @if (node.children) {
                          <button type="button" class="twist" tabindex="-1" [attr.aria-label]="(node.expanded ? 'accounting.accounts.collapse' : 'accounting.accounts.expand') | t: { name: name(node.account) }" (click)="toggle(node.account.id)">
                            <mk-icon [name]="node.expanded ? 'chevron-down' : 'chevron-right'" [size]="16" />
                          </button>
                        } @else {
                          <span class="twist"></span>
                        }
                        <bdi dir="ltr" class="code">{{ node.account.code | mkDigits }}</bdi>
                        <a class="name" tabindex="-1" [routerLink]="['/accounting/accounts', node.account.id]" dir="auto">{{ node.account | mkName }}</a>
                      </span>
                      <span class="c-category" role="gridcell">{{ 'accounting.category.' + node.account.category | t }}</span>
                      <span class="c-flags" role="gridcell">
                        @if (node.account.isControl) {
                          <mk-badge tone="info">{{ 'accounting.accounts.control' | t }}</mk-badge>
                        }
                        @if (node.account.currencyCode; as currency) {
                          <mk-badge><bdi dir="ltr">{{ currency }}</bdi></mk-badge>
                        }
                        @if (!node.account.isActive) {
                          <mk-badge tone="warning">{{ 'common.inactive' | t }}</mk-badge>
                        }
                      </span>
                      @if (balancesOn()) {
                        <span class="c-balance" role="gridcell">
                          @if (balanceOf(node.account.id); as balance) {
                            <bdi dir="ltr" class="mk-num">{{ abs(balance) | mkAmount: scope.baseCurrency() }}</bdi>
                            <span class="side">{{ (balance > 0 ? 'accounting.side.debit' : 'accounting.side.credit') | t }}</span>
                          }
                        </span>
                      }
                      <span class="c-actions" role="gridcell"><mk-menu-button size="sm" [items]="actionsOf(node.account)" [label]="'accounting.accounts.actionsOf' | t: { name: name(node.account) }" /></span>
                    </div>
                  }
                </div>
                <p class="count">{{ 'accounting.accounts.count' | t: { count: chart.value()?.length ?? 0 } }}</p>
              } @else {
                <mk-empty-state [compact]="true" [title]="'grid.noMatches' | t" [actionLabel]="'grid.clearFilters' | t" (action)="clear()" />
              }
            </ng-template>
          </mk-state-switcher>
        </mk-tab-panel>

        <mk-tab-panel value="list">
          <mk-data-grid gridId="gl.accounts" [source]="list" [emptyTitle]="'accounting.accounts.emptyTitle' | t" (rowClick)="openId($event.id)">
            <ng-template mkCell="category" let-row>{{ 'accounting.category.' + $any(row).category | t }}</ng-template>
            <ng-template mkCell="isActive" let-row>
              <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            </ng-template>
          </mk-data-grid>
        </mk-tab-panel>
      </mk-tabs>
    </mk-page>

    <mk-dialog [visible]="moving() !== null" (visibleChange)="!$event && moving.set(null)" [header]="'accounting.accounts.moveTitle' | t: { name: moving() ? name(moving()!) : '' }" width="30rem">
      <form id="move-account" class="move" (submit)="$event.preventDefault(); move()">
        <p class="text">{{ 'accounting.accounts.moveText' | t }}</p>
        <mk-field for="move-parent" [label]="'accounting.accounts.parent' | t">
          <mk-select inputId="move-parent" filter [options]="parentOptions()" [value]="newParent()" (valueChange)="newParent.set($any($event))" />
        </mk-field>
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="moving.set(null)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="move-account" mkButton="filled" [loading]="moveBusy()" [disabled]="newParent() === (moving()?.parentId ?? null)">{{ 'accounting.accounts.move' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styleUrl: './accounts.page.scss',
})
export class AccountsPage {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly theme = inject(ThemeService);
  protected readonly layout = inject(LayoutService);
  protected readonly scope = inject(CompanyScope);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;

  protected readonly tab = signal('tree');
  protected readonly search = signal('');
  protected readonly type = signal<AccountType | null>(null);
  protected readonly activeOnly = signal(false);
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly focused = signal(0);
  protected readonly balancesOn = signal(false);
  private readonly balances = signal<ReadonlyMap<string, number>>(new Map());
  protected readonly templates = signal<ChartTemplateDto[]>([]);
  protected readonly applying = signal<string | null>(null);
  protected readonly moving = signal<AccountDto | null>(null);
  protected readonly newParent = signal<string | null>(null);
  protected readonly moveBusy = signal(false);

  protected readonly canCreate = computed(() => this.session.can(perm(ACCOUNTING.accounts, 'create'), ACCOUNTING_MODULE));
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.accounts, 'edit'), ACCOUNTING_MODULE));
  protected readonly canReport = computed(() => this.session.can(perm(ACCOUNTING.reports, 'view'), ACCOUNTING_MODULE));

  protected readonly chart = companyData((companyId) => this.api.accounts(companyId));
  protected readonly list = listSource<AccountRow>('gl.accounts', {
    columns: {
      code: { ltr: true, width: '120px', mobile: 'meta' },
      nameAr: { mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      category: { type: 'custom' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    },
  });

  protected readonly nodes = computed<AccountNode[]>(() =>
    visibleNodes(this.chart.value() ?? [], this.expanded(), { search: this.search(), type: this.type(), activeOnly: this.activeOnly() }),
  );
  protected readonly typeOptions = computed<SelectOption<AccountType | null>[]>(() => [
    { value: null, label: this.i18n.t('accounting.accounts.allTypes') },
    ...ACCOUNT_TYPES.map((t) => ({ value: t, label: this.i18n.t(`accounting.type.${t}`) })),
  ]);
  protected readonly parentOptions = computed<SelectOption<string | null>[]>(() => {
    const account = this.moving();
    if (!account) return [];
    return [
      { value: null, label: this.i18n.t('accounting.accounts.root') },
      ...possibleParents(this.chart.value() ?? [], account.type, account.id).map((p) => ({ value: p.id, label: this.i18n.name(p), hint: p.code })),
    ];
  });

  constructor() {
    // The first two levels open; a chart that changes company starts over.
    effect(() => {
      const accounts = this.chart.value();
      untracked(() => {
        if (!accounts) return;
        if (!this.expanded().size) this.expanded.set(new Set(accounts.filter((a) => !a.parentId).map((a) => a.id)));
        if (accounts.length === 0 && this.canCreate()) void this.api.templates().then((t) => this.templates.set(t), () => undefined);
      });
    });
    effect(() => {
      this.scope.companyId();
      untracked(() => {
        this.expanded.set(new Set());
        if (this.balancesOn()) void this.loadBalances();
      });
    });
    effect(() => {
      if (this.tab() === 'list') untracked(() => !this.list.definition() && void this.list.load());
    });
  }

  protected name(account: AccountDto): string {
    return this.i18n.name(account);
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }

  protected balanceOf(id: string): number {
    return this.balances().get(id) ?? 0;
  }

  protected toggle(id: string): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected expandAll(): void {
    this.expanded.set(new Set(childrenOf(this.chart.value() ?? []).keys() as Iterable<string>));
  }

  protected collapseAll(): void {
    this.expanded.set(new Set());
    this.focused.set(0);
  }

  protected clear(): void {
    this.search.set('');
    this.type.set(null);
    this.activeOnly.set(false);
  }

  protected toggleBalances(on: boolean): void {
    this.balancesOn.set(on);
    if (on) void this.loadBalances();
  }

  private async loadBalances(): Promise<void> {
    const companyId = this.scope.companyId();
    if (!companyId) return;
    try {
      const report = await this.api.trialBalance({ companyId });
      this.balances.set(new Map(report.rows.map((r) => [r.accountId, r.closingDebit - r.closingCredit])));
    } catch (error) {
      this.balancesOn.set(false);
      this.notify.error(error);
    }
  }

  // ---- Keyboard (WAI-ARIA treegrid): arrows, Home / End, Enter ------------------------------------

  protected focusRow(index: number, event?: Event): void {
    event?.preventDefault();
    const target = Math.min(Math.max(index, 0), this.nodes().length - 1);
    this.focused.set(target);
    setTimeout(() => this.host.querySelector<HTMLElement>(`[data-row="${target}"]`)?.focus());
  }

  protected onKey(event: KeyboardEvent, node: AccountNode, index: number): void {
    if ((event.target as HTMLElement).getAttribute('role') !== 'row') return;
    const forward = this.theme.rtl() ? 'ArrowLeft' : 'ArrowRight';
    const back = this.theme.rtl() ? 'ArrowRight' : 'ArrowLeft';
    switch (event.key) {
      case 'ArrowDown':
        return this.focusRow(index + 1, event);
      case 'ArrowUp':
        return this.focusRow(index - 1, event);
      case 'Home':
        return this.focusRow(0, event);
      case 'End':
        return this.focusRow(this.nodes().length - 1, event);
      case 'Enter':
        event.preventDefault();
        return this.open(node.account);
      case forward:
        event.preventDefault();
        if (node.children && !node.expanded) this.toggle(node.account.id);
        else if (node.children) this.focusRow(index + 1);
        return;
      case back: {
        event.preventDefault();
        if (node.expanded) return this.toggle(node.account.id);
        for (let i = index - 1; i >= 0; i--) if (this.nodes()[i].depth < node.depth) return this.focusRow(i);
      }
    }
  }

  // ---- Actions ---------------------------------------------------------------------------------

  protected actionsOf(account: AccountDto): MenuItem[] {
    const t = (key: string) => this.i18n.t(key);
    const items: MenuItem[] = [{ label: t(this.canEdit() ? 'common.edit' : 'accounting.accounts.view'), icon: this.canEdit() ? 'pencil' : 'eye', command: () => this.open(account) }];
    if (this.canCreate() && account.isGroup) {
      items.push({ label: t('accounting.accounts.addUnder'), icon: 'plus', command: () => void this.router.navigate(['/accounting/accounts/new'], { queryParams: { parent: account.id } }) });
    }
    if (this.canReport()) {
      items.push({ label: t('accounting.accounts.statement'), icon: 'book-open', command: () => void this.router.navigate(['/accounting/reports/general-ledger'], { queryParams: { accountId: account.id } }) });
    }
    if (this.canEdit()) {
      items.push({ label: t('accounting.accounts.move'), icon: 'arrow-left-right', command: () => this.startMove(account) });
      items.push({
        label: t(account.isActive ? 'accounting.accounts.deactivate' : 'accounting.accounts.activate'),
        icon: account.isActive ? 'pause-circle' : 'play-circle',
        command: () => void this.setActive(account, !account.isActive),
      });
      items.push({ separator: true });
      items.push({ label: t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(account) });
    }
    return items;
  }

  protected open(account: AccountDto): void {
    this.openId(account.id);
  }

  protected openId(id: string): void {
    void this.router.navigate(['/accounting/accounts', id]);
  }

  private startMove(account: AccountDto): void {
    this.newParent.set(account.parentId);
    this.moving.set(account);
  }

  protected async move(): Promise<void> {
    const account = this.moving();
    if (!account || this.moveBusy() || this.newParent() === account.parentId) return;
    this.moveBusy.set(true);
    try {
      await this.api.updateAccount(account.id, toSaveRequest(account, { parentId: this.newParent() }));
      const parent = this.newParent();
      if (parent) this.expanded.update((set) => new Set([...set, parent]));
      this.moving.set(null);
      this.notify.success('accounting.accounts.moved', { name: this.name(account) });
      await this.refresh();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.moveBusy.set(false);
    }
  }

  private async setActive(account: AccountDto, isActive: boolean): Promise<void> {
    try {
      await this.api.updateAccount(account.id, toSaveRequest(account, { isActive }));
      this.notify.success(isActive ? 'accounting.accounts.activated' : 'accounting.accounts.deactivated', { name: this.name(account) });
      await this.refresh();
    } catch (error) {
      this.notify.error(error);
    }
  }

  private async remove(account: AccountDto): Promise<void> {
    const ok = await this.confirm.ask({
      titleKey: 'accounting.accounts.deleteTitle',
      messageKey: 'accounting.accounts.deleteText',
      params: { name: `${account.code} · ${this.name(account)}` },
      acceptKey: 'common.delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.deleteAccount(account.id);
      this.notify.success('accounting.accounts.deleted', { name: this.name(account) });
      await this.refresh();
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async apply(template: ChartTemplateDto): Promise<void> {
    const companyId = this.scope.companyId();
    if (!companyId) return;
    const ok = await this.confirm.ask({ titleKey: 'accounting.accounts.applyTitle', messageKey: 'accounting.accounts.applyText', params: { name: this.i18n.name(template) }, acceptKey: 'accounting.accounts.apply' });
    if (!ok) return;
    this.applying.set(template.key);
    try {
      const result = await this.api.applyTemplate(template.key, companyId);
      this.notify.success('accounting.accounts.applied', { count: result.accounts });
      await this.refresh();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.applying.set(null);
    }
  }

  private async refresh(): Promise<void> {
    this.lookups.invalidate('accounts');
    await this.chart.load();
    if (this.list.definition()) void this.list.reload();
    if (this.balancesOn()) void this.loadBalances();
  }
}
