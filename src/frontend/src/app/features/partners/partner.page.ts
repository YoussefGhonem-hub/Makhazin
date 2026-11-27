import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { isApiError } from '../../core/api/api-error';
import { PartnersApi } from '../../core/api/api-partners';
import type { AgingRow, CreditExposure, OpenItemRow, PartnerBalance, PartnerDto, PartnerItemInfo, PartnerRole } from '../../core/api/api-partners.types';
import { ListsApi } from '../../core/api/api-workspace';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { CustomFields } from '../../shared/document/custom-fields';
import { Lookups } from '../../shared/lookups/lookups';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { EmptyState } from '../../shared/ui/empty-state';
import { Icon } from '../../shared/ui/icon/icon';
import { MenuItem, MkMenuButton } from '../../shared/ui/menu';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { MK_TABS } from '../../shared/ui/tabs';
import { TicketCard } from '../../shared/ui/ticket-card';
import { EntryDrawer } from './entry-drawer';
import { PARTNER_ENTITY } from './partner-form.page';
import { activeRequest, countryName, daysOverdue, isDue, owedAmount } from './partner-model';
import { PARTNERS, PARTNERS_MODULE, PARTNER_LINKS } from './partners.access';
import { SourceLinks } from './source-links';

type Tab = 'overview' | 'ledger' | 'details' | 'activity';
const TABS: readonly Tab[] = ['overview', 'ledger', 'details', 'activity'];
const RECENT = 8;

/**
 * A customer or vendor (`/partners/:id`): what they owe or are owed (per currency), the overdue part and the
 * aging, the latest movements, the open items (matching, holds), the master data, the timeline and the files —
 * with the way to the sales profile, the vendor prices, the statement and a receipt or a payment. The company is
 * the one the user works in; a partner who is both has two ledgers.
 */
@Component({
  selector: 'mk-partner-page',
  imports: [
    RouterLink,
    TranslatePipe,
    NamePipe,
    DatePipe,
    DigitsPipe,
    MoneyPipe,
    CanDirective,
    Page,
    MK_TABS,
    MkRadioGroup,
    MkButton,
    MkMenuButton,
    TicketCard,
    DataGrid,
    GridCell,
    Badge,
    Icon,
    EmptyState,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    CustomFields,
    Attachments,
    Chatter,
    EntryDrawer,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './partner.page.html',
  styleUrl: './partner.page.scss',
})
export class PartnerPage {
  private readonly api = inject(PartnersApi);
  private readonly lists = inject(ListsApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  protected readonly links = inject(SourceLinks);
  private readonly chatter = viewChild(Chatter);

  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly LINKS = PARTNER_LINKS;
  protected readonly perm = perm;
  protected readonly entity = PARTNER_ENTITY;

  readonly id = input.required<string>();
  /** Query parameter: the tab to open (the overdue alert links to `ledger`). */
  readonly tab = input<string | null>(null);

  protected readonly partner = signal<PartnerDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.partner() ? 'content' : 'loading'));
  protected readonly active = computed<Tab>(() => (TABS.includes(this.tab() as Tab) ? (this.tab() as Tab) : 'overview'));

  protected readonly canLedger = computed(() => this.session.can(perm(PARTNERS.ledger, 'view'), PARTNERS_MODULE));
  protected readonly canReports = computed(() => this.session.can(perm(PARTNERS.reports, 'view'), PARTNERS_MODULE));
  protected readonly salesLink = computed(() => !!this.partner()?.isCustomer && this.session.canAny(PARTNER_LINKS.sales.anyOf, PARTNER_LINKS.sales.module));
  protected readonly purchasingLink = computed(() => !!this.partner()?.isVendor && this.session.canAny(PARTNER_LINKS.purchasing.anyOf, PARTNER_LINKS.purchasing.module));
  protected readonly receiptLink = computed(() => this.role() === 'Customer' && this.session.canAny(PARTNER_LINKS.receipt.anyOf, PARTNER_LINKS.receipt.module));
  protected readonly paymentLink = computed(() => this.role() === 'Vendor' && this.session.canAny(PARTNER_LINKS.payment.anyOf, PARTNER_LINKS.payment.module));

  private readonly chosenRole = signal<PartnerRole | null>(null);
  protected readonly role = computed<PartnerRole>(() => this.chosenRole() ?? (this.partner()?.isCustomer ? 'Customer' : 'Vendor'));
  protected readonly roleOptions = computed(() => (['Customer', 'Vendor'] as const).map((value) => ({ value, label: this.i18n.t(`partners.ledgers.${value}`) })));
  protected readonly company = this.branches.company;

  protected readonly balance = signal<PartnerBalance | null>(null);
  protected readonly exposure = signal<CreditExposure | null>(null);
  protected readonly aging = signal<AgingRow | null>(null);
  protected readonly items = signal<PartnerItemInfo[]>([]);
  protected readonly itemsLoading = signal(false);
  protected readonly itemsError = signal<string | null>(null);
  protected readonly recent = signal<OpenItemRow[] | null>(null);
  protected readonly ledgerError = signal<string | null>(null);
  protected readonly drawerOpen = signal(false);
  protected readonly drawerEntry = signal<string | null>(null);
  protected readonly busy = signal(false);
  private sequence = 0;

  protected readonly owed = computed(() => owedAmount(this.role(), this.balance()?.balanceBase ?? 0));
  protected readonly currencies = computed(() => {
    const base = this.balance()?.baseCurrency;
    const rows = (this.balance()?.byCurrency ?? []).map((c) => ({ ...c, owed: owedAmount(this.role(), c.balance) }));
    return rows.length === 1 && rows[0].currencyCode === base ? [] : rows;
  });
  protected readonly overdue = computed(() => {
    const row = this.aging();
    if (row) return row.days0To30 + row.days31To60 + row.days61To90 + row.over90;
    return this.exposure()?.overdueBase ?? 0;
  });
  protected readonly buckets = computed(() => {
    const row = this.aging();
    if (!row) return [];
    const list = [
      { key: 'notDue', amount: row.notDue },
      { key: 'days0To30', amount: row.days0To30 },
      { key: 'days31To60', amount: row.days31To60 },
      { key: 'days61To90', amount: row.days61To90 },
      { key: 'over90', amount: row.over90 },
    ];
    const top = Math.max(...list.map((b) => Math.max(b.amount, 0)), 0);
    return list.map((b) => ({ ...b, share: top > 0 ? Math.round((Math.max(b.amount, 0) / top) * 100) : 0 }));
  });

  protected readonly itemColumns = computed<GridColumn<PartnerItemInfo>[]>(() => [
    { field: 'sourceNumber', headerKey: 'partners.ledger.document', ltr: true, mobile: 'title', filter: 'text', value: (i) => i.sourceNumber ?? '—' },
    { field: 'kind', headerKey: 'partners.ledger.kind', groupable: true, mobile: 'subtitle', value: (i) => this.i18n.t(`partners.kinds.${i.kind}`) },
    { field: 'date', headerKey: 'partners.ledger.date', type: 'date', filter: 'date' },
    { field: 'dueDate', headerKey: 'partners.ledger.dueDate', type: 'date', filter: 'date', mobile: 'meta' },
    { field: 'state', headerKey: 'common.status', type: 'custom', sortable: false, mobile: 'status', value: () => '' },
    { field: 'currencyCode', headerKey: 'partners.ledger.currency', ltr: true, groupable: true, width: '90px' },
    { field: 'amount', headerKey: 'partners.ledger.amount', type: 'money', value: (i) => owedAmount(this.role(), i.amount) },
    { field: 'remaining', headerKey: 'partners.ledger.remaining', type: 'money', mobile: 'meta', value: (i) => owedAmount(this.role(), i.remaining) },
    { field: 'remainingBase', headerKey: 'partners.ledger.remainingBase', type: 'money', hidden: true, value: (i) => owedAmount(this.role(), i.remainingBase), currency: this.company()?.baseCurrency },
  ]);

  protected readonly more = computed<MenuItem[]>(() => {
    const p = this.partner();
    if (!p) return [];
    const items: MenuItem[] = [];
    if (this.session.can(perm(PARTNERS.partners, 'edit'), PARTNERS_MODULE)) {
      items.push(
        p.isActive
          ? { label: this.i18n.t('partners.page.deactivate'), icon: 'ban', command: () => void this.setActive(false) }
          : { label: this.i18n.t('partners.page.activate'), icon: 'check-circle', command: () => void this.setActive(true) },
        { separator: true },
        { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove() },
      );
    }
    return items;
  });

  constructor() {
    void this.links.load();
    effect(() => {
      this.id();
      untracked(() => {
        this.partner.set(null);
        this.chosenRole.set(null);
        void this.load();
      });
    });
    effect(() => {
      const partner = this.partner();
      const company = this.company();
      const role = this.role();
      if (partner && company) untracked(() => void this.loadLedger(partner.id, company.id, role));
    });
  }

  protected setRole(role: PartnerRole): void {
    this.chosenRole.set(role);
  }

  protected setTab(tab: string): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'overview' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.partner.set(await this.api.partner(this.id()));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  /** The balance, exposure, aging, open items and latest movements, each as far as the user may see it. */
  private async loadLedger(id: string, companyId: string, role: PartnerRole): Promise<void> {
    const sequence = ++this.sequence;
    this.ledgerError.set(null);
    const quiet = <T>(call: Promise<T>): Promise<T | null> => call.catch(() => null);
    if (this.canLedger()) {
      this.itemsLoading.set(true);
      this.itemsError.set(null);
    }
    const [balance, exposure, aging, items, recent] = await Promise.all([
      this.canLedger() ? this.api.balance(id, companyId, role).catch((failure: unknown) => (this.ledgerError.set(this.errors.describe(failure)), null)) : null,
      this.canLedger() && role === 'Customer' ? quiet(this.api.creditExposure(id, companyId)) : null,
      this.canReports() ? quiet(this.api.aging({ companyId, role, partnerId: id })) : null,
      this.canLedger() ? this.api.openItems(id, companyId, role).catch((failure: unknown) => (this.itemsError.set(this.errors.describe(failure)), [] as PartnerItemInfo[])) : [],
      this.canLedger() ? quiet(this.recentMovements(id, companyId, role)) : null,
    ]);
    if (sequence !== this.sequence) return;
    this.balance.set(balance);
    this.exposure.set(exposure);
    this.aging.set(aging?.rows[0] ?? null);
    this.items.set(items);
    this.itemsLoading.set(false);
    this.recent.set(recent);
  }

  private async recentMovements(id: string, companyId: string, role: PartnerRole): Promise<OpenItemRow[]> {
    const result = await this.lists.query('bp.openItems', {
      page: 1,
      pageSize: RECENT,
      includeCustomFields: false,
      filters: [
        { field: 'partnerId', op: 'eq', value: id },
        { field: 'companyId', op: 'eq', value: companyId },
        { field: 'role', op: 'eq', value: role },
      ],
      sort: [
        { field: 'date', desc: true },
        { field: 'entryNumber', desc: true },
      ],
    });
    return result.items as unknown as OpenItemRow[];
  }

  protected reload(): void {
    const partner = this.partner();
    const company = this.company();
    if (partner && company) void this.loadLedger(partner.id, company.id, this.role());
  }

  protected readonly filled = (value: string | null | undefined): value is string => !!value;

  protected chatterReload(): void {
    void this.chatter()?.reload();
  }

  protected openEntry(id: string): void {
    this.drawerEntry.set(id);
    this.drawerOpen.set(true);
  }

  protected overdueDays(item: PartnerItemInfo): number {
    return isDue(item.role, item) ? daysOverdue(item.dueDate, todayIso()) : 0;
  }

  protected shown(amount: number): number {
    return owedAmount(this.role(), amount);
  }

  protected country(code: string): string {
    return countryName(code, this.i18n.locale());
  }

  private async setActive(isActive: boolean): Promise<void> {
    const partner = this.partner();
    if (!partner || this.busy()) return;
    if (!isActive) {
      const ok = await this.confirm.ask({ titleKey: 'partners.page.deactivateTitle', messageKey: 'partners.page.deactivateText', params: { name: this.i18n.name(partner) }, acceptKey: 'partners.page.deactivate', danger: true });
      if (!ok) return;
    }
    this.busy.set(true);
    try {
      this.partner.set(await this.api.update(partner.id, activeRequest(partner, isActive)));
      this.lookups.invalidate('partners');
      this.notify.success(isActive ? 'partners.page.activated' : 'partners.page.deactivated', { name: this.i18n.name(partner) });
      void this.chatter()?.reload();
    } catch (failure) {
      this.notify.error(failure);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) void this.load();
    } finally {
      this.busy.set(false);
    }
  }

  private async remove(): Promise<void> {
    const partner = this.partner();
    if (!partner || this.busy()) return;
    const ok = await this.confirm.ask({ titleKey: 'partners.page.deleteTitle', messageKey: 'partners.page.deleteText', params: { name: this.i18n.name(partner) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.api.remove(partner.id);
      this.lookups.invalidate('partners');
      this.notify.success('partners.page.deleted', { name: this.i18n.name(partner) });
      await this.router.navigateByUrl('/partners');
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(false);
    }
  }
}
