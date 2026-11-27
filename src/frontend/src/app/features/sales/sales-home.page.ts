import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApprovalsApi } from '../../core/api/api-documents';
import { SalesApi } from '../../core/api/api-sales';
import type { DueInvoicesDto, PendingDeliveryDto } from '../../core/api/api-sales.types';
import { ListsApi } from '../../core/api/api-workspace';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { SALES_LINKS, SALES_MODULE } from './sales.access';
import { SalesNames } from './shared/sales-names';
import { addDays, todayIso } from './shared/sales-rules';

interface HomeLink {
  key: string;
  icon: IconName;
  url: string;
  anyOf: readonly string[];
  queryParams?: Record<string, string>;
}

interface HomeSection {
  key: string;
  links: HomeLink[];
}

const SECTIONS: HomeSection[] = [
  {
    key: 'documents',
    links: [
      { key: 'quotations', icon: 'file-text', url: '/sales/quotations', anyOf: ['sa.quotations.view'] },
      { key: 'orders', icon: 'clipboard-list', url: '/sales/orders', anyOf: ['sa.orders.view'] },
      { key: 'pending', icon: 'truck', url: '/sales/deliveries/pending', anyOf: ['sa.deliveries.view'] },
      { key: 'deliveries', icon: 'package-check', url: '/sales/deliveries', anyOf: ['sa.deliveries.view'] },
      { key: 'invoices', icon: 'receipt', url: '/sales/invoices', anyOf: ['sa.invoices.view'] },
      { key: 'returns', icon: 'rotate-ccw', url: '/sales/returns', anyOf: ['sa.returns.view'] },
      { key: 'creditNotes', icon: 'receipt-text', url: '/sales/credit-notes', anyOf: ['sa.creditNotes.view'] },
    ],
  },
  {
    key: 'prices',
    links: [
      { key: 'customers', icon: 'contact', url: '/sales/customers', anyOf: ['sa.setup.view'] },
      { key: 'priceLists', icon: 'tags', url: '/sales/price-lists', anyOf: ['sa.priceLists.view'] },
      { key: 'itemPrices', icon: 'tag', url: '/sales/item-prices', anyOf: ['sa.priceLists.view'] },
      { key: 'priceCheck', icon: 'calculator', url: '/sales/price-check', anyOf: ['sa.priceLists.view', 'sa.discounts.view'] },
      { key: 'discounts', icon: 'badge-percent', url: '/sales/discounts', anyOf: ['sa.discounts.view'] },
    ],
  },
  {
    key: 'reps',
    links: [
      { key: 'reps', icon: 'user-check', url: '/sales/reps', anyOf: ['sa.reps.view'] },
      { key: 'commissions', icon: 'target', url: '/sales/reports/commissions', anyOf: ['sa.reports.view'] },
      { key: 'reports', icon: 'chart-column', url: '/sales/reports', anyOf: ['sa.reports.view'] },
      { key: 'settings', icon: 'sliders-h', url: '/sales/settings', anyOf: ['sa.setup.view'] },
    ],
  },
];

interface TodaySales {
  count: number;
  totalBase: number | null;
}

interface ExpiringQuotation {
  id: string;
  number: string | null;
  draftReference: string;
  customerId: string | null;
  validUntil: string;
}

/**
 * The sales home (`/sales`): today's sales, the orders waiting to be delivered, the invoices to collect (overdue first), the approvals
 * that wait — the user's to decide and their own documents — and what needs attention: quotations about to expire, late orders,
 * overdue invoices with their Collect action. Below, every sales screen the user may open. Each figure needs its own permission and is
 * left out without it.
 */
@Component({
  selector: 'mk-sales-home-page',
  imports: [RouterLink, TranslatePipe, MoneyPipe, DigitsPipe, DatePipe, Page, MkButton, Badge, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.title' | t" [subtitle]="'sales.home.subtitle' | t" width="wide">
      @if (can('sa.quotations.create')) {
        <a mkActions mkButton="outlined" routerLink="/sales/quotations/new"><mk-icon name="file-text" />{{ 'sales.quotations.new' | t }}</a>
      }
      @if (can('sa.orders.create')) {
        <a mkActions mkButton="outlined" routerLink="/sales/orders/new"><mk-icon name="clipboard-list" />{{ 'sales.orders.new' | t }}</a>
      }
      @if (can('sa.invoices.create')) {
        <a mkActions mkButton="filled" routerLink="/sales/invoices/new" [queryParams]="{ direct: 1 }"><mk-icon name="shop" />{{ 'sales.invoices.newDirect' | t }}</a>
      }

      <section class="kpis" [attr.aria-label]="'sales.home.figures' | t">
        @if (can('sa.invoices.view')) {
          <a class="kpi mk-enter" routerLink="/sales/invoices">
            <span class="label"><mk-icon name="trending-up" [size]="18" />{{ 'sales.home.today' | t }}</span>
            @if (today(); as t) {
              <strong><bdi dir="ltr" class="mk-num">{{ t.totalBase ?? 0 | mkMoney: base() }}</bdi></strong>
              <span class="hint">{{ 'sales.home.invoicesCount' | t: { count: t.count } }}</span>
            } @else if (today() === undefined) {
              <mk-skeleton width="120px" height="28px" />
            } @else {
              <span class="hint">—</span>
            }
          </a>
        }
        @if (can('sa.deliveries.view')) {
          <a class="kpi mk-enter" routerLink="/sales/deliveries/pending">
            <span class="label"><mk-icon name="truck" [size]="18" />{{ 'sales.home.toDeliver' | t }}</span>
            @if (pending(); as p) {
              <strong><bdi dir="ltr">{{ ordersToDeliver() | mkDigits }}</bdi></strong>
              <span class="hint">{{ 'sales.home.lateLines' | t: { count: lateLines() } }}</span>
            } @else if (pending() === undefined) {
              <mk-skeleton width="80px" height="28px" />
            } @else {
              <span class="hint">—</span>
            }
          </a>
        }
        @if (can('sa.collections.view')) {
          <div class="kpi mk-enter">
            <span class="label"><mk-icon name="hand-coins" [size]="18" />{{ 'sales.home.toCollect' | t }}</span>
            @if (due(); as d) {
              <strong><bdi dir="ltr" class="mk-num">{{ d.remainingBase | mkMoney: base() }}</bdi></strong>
              <span class="hint">{{ 'sales.home.toCollectCount' | t: { count: d.count } }}</span>
              @if (d.overdueCount) {
                <mk-badge tone="danger">{{ 'sales.home.overdue' | t: { count: d.overdueCount } }} · <bdi dir="ltr" class="mk-num">{{ d.overdueBase | mkMoney: base() }}</bdi></mk-badge>
              }
            } @else if (due() === undefined) {
              <mk-skeleton width="120px" height="28px" />
            } @else {
              <span class="hint">—</span>
            }
          </div>
        }
        <a class="kpi mk-enter" routerLink="/approvals">
          <span class="label"><mk-icon name="hourglass" [size]="18" />{{ 'sales.home.approvals' | t }}</span>
          @if (approvals(); as a) {
            <strong><bdi dir="ltr">{{ a.mine | mkDigits }}</bdi></strong>
            <span class="hint">{{ 'sales.home.waitingMine' | t: { count: a.sent } }}</span>
          } @else {
            <mk-skeleton width="60px" height="28px" />
          }
        </a>
      </section>

      <section class="attention mk-panel" [attr.aria-label]="'sales.home.attention' | t">
        <h2><mk-icon name="exclamation-triangle" [size]="18" />{{ 'sales.home.attention' | t }}</h2>
        @if (attentionEmpty()) {
          <p class="calm"><mk-icon name="check-circle" [size]="18" />{{ 'sales.home.allClear' | t }}</p>
        } @else {
          <ul>
            @for (inv of overdue(); track inv.invoiceId) {
              <li>
                <mk-icon name="clock" [size]="16" />
                <span class="what">
                  {{ 'sales.home.overdueInvoice' | t: { number: inv.number, customer: names.customer(inv.customerId) } }}
                  <span class="meta"><bdi>{{ inv.dueDate | mkDate }}</bdi> · <bdi dir="ltr" class="mk-num">{{ inv.remaining | mkMoney: inv.currencyCode }}</bdi></span>
                </span>
                <a mkButton="text" size="sm" [routerLink]="['/sales/invoices', inv.invoiceId]">{{ 'sales.home.open' | t }}</a>
                @if (canReceive()) {
                  <a mkButton="tonal" size="sm" [routerLink]="receipt" [queryParams]="{ partner: inv.customerId, sourceType: inv.typeKey, sourceId: inv.invoiceId }"><mk-icon name="hand-coins" />{{ 'sales.invoices.collect' | t }}</a>
                }
              </li>
            }
            @for (q of expiring(); track q.id) {
              <li>
                <mk-icon name="file-clock" [size]="16" />
                <span class="what">
                  {{ 'sales.home.expiring' | t: { number: q.number ?? q.draftReference, customer: names.customer(q.customerId) } }}
                  <span class="meta"><bdi>{{ q.validUntil | mkDate }}</bdi></span>
                </span>
                <a mkButton="text" size="sm" [routerLink]="['/sales/quotations', q.id]">{{ 'sales.home.open' | t }}</a>
              </li>
            }
            @if (lateLines()) {
              <li>
                <mk-icon name="truck" [size]="16" />
                <span class="what">{{ 'sales.home.lateOrders' | t: { count: lateLines() } }}</span>
                <a mkButton="text" size="sm" routerLink="/sales/deliveries/pending">{{ 'sales.home.open' | t }}</a>
              </li>
            }
            @if (pendingMine()) {
              <li>
                <mk-icon name="hourglass" [size]="16" />
                <span class="what">{{ 'sales.home.toDecide' | t: { count: pendingMine() } }}</span>
                <a mkButton="text" size="sm" routerLink="/approvals">{{ 'sales.home.open' | t }}</a>
              </li>
            }
          </ul>
        }
      </section>

      @for (section of sections(); track section.key) {
        <section class="section" [attr.aria-labelledby]="'sales-home-' + section.key">
          <h2 [id]="'sales-home-' + section.key">{{ 'sales.home.sections.' + section.key | t }}</h2>
          <div class="links">
            @for (link of section.links; track link.key) {
              <a class="tile" [routerLink]="link.url" [queryParams]="link.queryParams ?? {}">
                <mk-icon [name]="link.icon" [size]="22" />
                <span class="text"><span class="title">{{ 'sales.home.links.' + link.key | t }}</span><span class="hint">{{ 'sales.home.hints.' + link.key | t }}</span></span>
              </a>
            }
          </div>
        </section>
      }
    </mk-page>
  `,
  styles: `
    :host { display: block; }
    .kpis { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(230px, 100%), 1fr)); margin-block-end: 16px; }
    .kpi { display: grid; gap: 6px; align-content: start; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .kpi { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    a.kpi:hover { background: var(--mk-state-hover); }
    a.kpi:focus-visible, .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .kpi .label { display: inline-flex; align-items: center; gap: 8px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .kpi .label mk-icon { color: var(--mk-primary); }
    .kpi strong { font: var(--mk-headline-s); }
    .kpi mk-badge { justify-self: start; }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .attention { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); margin-block-end: 20px; }
    .attention ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .attention li { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-block-end: 1px solid var(--mk-outline-variant); }
    .attention li:last-child { border-block-end: 0; }
    .what { display: grid; gap: 2px; flex: 1; min-inline-size: 0; font: var(--mk-body-m); }
    .meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .calm { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .section { display: grid; gap: 10px; margin-block-end: 20px; }
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr)); }
    .tile { display: flex; align-items: start; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile mk-icon { color: var(--mk-primary); }
    .text { display: grid; gap: 2px; min-inline-size: 0; }
    .title { font: var(--mk-title-s); }
  `,
})
export class SalesHomePage {
  private readonly lists = inject(ListsApi);
  private readonly api = inject(SalesApi);
  private readonly approvalsApi = inject(ApprovalsApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(SalesNames);

  protected readonly receipt = SALES_LINKS.receiptNew;
  /** Per figure: undefined while loading, null when it could not be read. */
  protected readonly today = signal<TodaySales | null | undefined>(undefined);
  protected readonly pending = signal<PendingDeliveryDto[] | null | undefined>(undefined);
  protected readonly due = signal<DueInvoicesDto | null | undefined>(undefined);
  protected readonly approvals = signal<{ mine: number; sent: number } | null>(null);
  protected readonly expiring = signal<ExpiringQuotation[]>([]);
  private sequence = 0;

  protected readonly base = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly canReceive = computed(() => this.session.can(SALES_LINKS.receiptsCreate));
  protected readonly sections = computed(() =>
    SECTIONS.map((s) => ({ ...s, links: s.links.filter((l) => this.session.canAny(l.anyOf, SALES_MODULE)) })).filter((s) => s.links.length > 0),
  );
  protected readonly ordersToDeliver = computed(() => new Set((this.pending() ?? []).map((p) => p.orderId)).size);
  protected readonly lateLines = computed(() => {
    const today = todayIso();
    return (this.pending() ?? []).filter((p) => p.expectedDate && p.expectedDate < today).length;
  });
  protected readonly overdue = computed(() => (this.due()?.rows ?? []).filter((r) => r.overdue).slice(0, 5));
  protected readonly pendingMine = computed(() => this.approvals()?.mine ?? 0);
  protected readonly attentionEmpty = computed(() => !this.overdue().length && !this.expiring().length && !this.lateLines() && !this.pendingMine());

  constructor() {
    effect(() => {
      this.branches.company();
      untracked(() => void this.load());
    });
  }

  protected can(permission: string): boolean {
    return this.session.can(permission, SALES_MODULE);
  }

  private async load(): Promise<void> {
    const run = ++this.sequence;
    const company = this.branches.company();
    const today = todayIso();
    const set = <T>(target: { set(v: T): void }, value: T) => {
      if (run === this.sequence) target.set(value);
    };
    const tasks: Promise<unknown>[] = [];
    if (this.can('sa.invoices.view')) {
      tasks.push(
        this.lists
          .query('sa.invoices', {
            page: 1,
            pageSize: 1,
            groupBy: 'status',
            includeCustomFields: false,
            filters: [
              { field: 'status', op: 'eq', value: 'Posted' },
              { field: 'documentDate', op: 'eq', value: today },
              { field: 'isReversal', op: 'eq', value: false },
            ],
          })
          .then((r) => set(this.today, { count: r.total, totalBase: r.groups?.[0]?.sums?.['totalBase'] ?? null }))
          .catch(() => set(this.today, null)),
      );
    }
    if (this.can('sa.deliveries.view')) {
      tasks.push(
        this.api
          .pendingDeliveries()
          .then((p) => set(this.pending, p))
          .catch(() => set(this.pending, null)),
      );
    }
    if (this.can('sa.collections.view') && company) {
      tasks.push(
        this.api
          .dueInvoices(company.id, 20)
          .then((d) => {
            set(this.due, d);
            void this.names.loadPartners(d.rows.map((r) => r.customerId));
          })
          .catch(() => set(this.due, null)),
      );
    }
    if (this.can('sa.quotations.view')) {
      tasks.push(
        this.lists
          .query('sa.quotations', {
            page: 1,
            pageSize: 10,
            includeCustomFields: false,
            sort: [{ field: 'validUntil', desc: false }],
            filters: [
              { field: 'status', op: 'eq', value: 'Posted' },
              { field: 'validUntil', op: 'between', value: today, value2: addDays(today, 3) },
            ],
          })
          .then((r) => {
            const rows = (r.items as unknown as (ExpiringQuotation & { accepted: boolean | null })[]).filter((q) => q.accepted === null || q.accepted === undefined).slice(0, 5);
            set(this.expiring, rows);
            void this.names.loadPartners(rows.map((q) => q.customerId));
          })
          .catch(() => set(this.expiring, [])),
      );
    }
    tasks.push(this.loadApprovals(run));
    await Promise.all(tasks);
  }

  /** What waits: the sales documents in the user's approval inbox, and their own sales documents waiting for someone else. */
  private async loadApprovals(run: number): Promise<void> {
    const inbox = await this.approvalsApi.inbox().catch(() => []);
    const mine = inbox.filter((i) => i.documentTypeKey.startsWith('sa.')).length;
    const keys: [string, string][] = [
      ['sa.quotations', 'sa.quotations.view'],
      ['sa.orders', 'sa.orders.view'],
      ['sa.invoices', 'sa.invoices.view'],
    ];
    const counts = await Promise.all(
      keys
        .filter(([, permission]) => this.can(permission))
        .map(([key]) =>
          this.lists
            .query(key, { page: 1, pageSize: 1, includeCustomFields: false, filters: [{ field: 'status', op: 'eq', value: 'PendingApproval' }] })
            .then((r) => r.total)
            .catch(() => 0),
        ),
    );
    const sent = counts.reduce((a, b) => a + b, 0);
    if (run === this.sequence) this.approvals.set({ mine, sent });
  }
}
