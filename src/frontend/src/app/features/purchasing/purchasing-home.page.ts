import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PurchasingApi } from '../../core/api/api-purchasing';
import type { HoldRow, OpenOrderRow } from '../../core/api/api-purchasing.types';
import { ListsApi } from '../../core/api/api-workspace';
import type { ListFilter } from '../../core/api/api-types';
import { DigitsPipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { TicketCard } from '../../shared/ui/ticket-card';
import { PU_TYPES, PURCHASING, PURCHASING_MODULE, PuTypeName } from './purchasing.access';
import { attentionItems } from './purchasing-home';
import { PuNames } from './shared/pu-names';

interface Shortcut {
  name: PuTypeName;
  icon: IconName;
}

/**
 * The purchasing hub (`/purchasing`): the open purchase orders and their late lines (the hero
 * ticket), bills on payment hold, orders waiting for approval and receipts in the warehouse, the
 * list of what needs attention (late deliveries, held bills), quick actions and every list of the
 * module. Each figure needs its own permission; without it the tile is not shown.
 */
@Component({
  selector: 'mk-purchasing-home-page',
  imports: [RouterLink, TranslatePipe, DigitsPipe, NumberPipe, CanDirective, MkButton, Badge, Icon, Page, Skeleton, TicketCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'purchasing.title' | t" [subtitle]="'purchasing.home.hint' | t" width="wide">
      <ng-container mkActions>
        <a *mkCan="'pu.requests.create'; module: module" mkButton="tonal" routerLink="/purchasing/requests/new"><mk-icon name="clipboard-list" />{{ 'purchasing.home.newRequest' | t }}</a>
        <a *mkCan="'pu.orders.create'; module: module" mkButton="filled" routerLink="/purchasing/orders/new"><mk-icon name="plus" />{{ 'purchasing.home.newOrder' | t }}</a>
      </ng-container>

      <div class="layout">
        <section class="kpis" [attr.aria-label]="'purchasing.home.figures' | t">
          @if (canReports()) {
            <a class="hero" routerLink="/purchasing/reports/open-orders">
              <mk-ticket-card pine>
                <div class="hero-body">
                  <span class="hero-label">{{ 'purchasing.home.openOrders' | t }}</span>
                  @if (loading()) {
                    <mk-skeleton width="80px" height="36px" />
                  } @else {
                    <bdi dir="ltr" class="hero-value mk-num">{{ openOrders() | mkNumber }}</bdi>
                  }
                </div>
                <div mkStub class="hero-stub">
                  <mk-icon name="clock" [size]="16" />{{ 'purchasing.home.lateLines' | t: { count: lateLines() } }}
                </div>
              </mk-ticket-card>
            </a>
          }
          @if (canBills()) {
            <a class="kpi mk-panel" routerLink="/purchasing/bills">
              <span class="kpi-label"><mk-icon name="pause-circle" [size]="16" />{{ 'purchasing.home.billsOnHold' | t }}</span>
              <bdi dir="ltr" class="kpi-value mk-num" [class.alert]="billsOnHold() > 0">{{ billsOnHold() | mkNumber }}</bdi>
            </a>
          }
          @if (canOrders()) {
            <a class="kpi mk-panel" routerLink="/purchasing/orders">
              <span class="kpi-label"><mk-icon name="hourglass" [size]="16" />{{ 'purchasing.home.awaitingApproval' | t }}</span>
              <bdi dir="ltr" class="kpi-value mk-num">{{ awaitingApproval() | mkNumber }}</bdi>
            </a>
          }
          @if (canReceipts()) {
            <a class="kpi mk-panel" routerLink="/purchasing/receipts">
              <span class="kpi-label"><mk-icon name="warehouse" [size]="16" />{{ 'purchasing.home.inWarehouse' | t }}</span>
              <bdi dir="ltr" class="kpi-value mk-num">{{ inWarehouse() | mkNumber }}</bdi>
            </a>
          }
          @if (canReports()) {
            <a class="kpi mk-panel" routerLink="/purchasing/reports/open-orders">
              <span class="kpi-label"><mk-icon name="truck" [size]="16" />{{ 'purchasing.home.lateReceipts' | t }}</span>
              <bdi dir="ltr" class="kpi-value mk-num" [class.alert]="lateOrders() > 0">{{ lateOrders() | mkNumber }}</bdi>
            </a>
          }
        </section>

        @if (canReports()) {
          <section class="attention mk-panel" aria-labelledby="pu-attention-title">
            <h2 id="pu-attention-title"><mk-icon name="exclamation-triangle" [size]="18" />{{ 'purchasing.home.attention' | t }}</h2>
            @if (loading()) {
              <mk-skeleton height="96px" radius="14px" />
            } @else if (attention().length === 0) {
              <p class="calm"><mk-icon name="check-circle" [size]="18" />{{ 'purchasing.home.allClear' | t }}</p>
            } @else {
              <ul>
                @for (a of attention(); track a.key) {
                  <li>
                    <a [routerLink]="a.route">
                      <mk-badge [tone]="a.kind === 'hold' ? 'danger' : 'warning'">{{ 'purchasing.home.kind.' + a.kind | t }}</mk-badge>
                      <bdi dir="ltr" class="number">{{ a.number | mkDigits }}</bdi>
                      <span class="who">{{ a.vendor }}</span>
                      <span class="what" dir="auto">
                        @if (a.kind === 'late') {
                          {{ 'purchasing.home.lateBy' | t: { count: a.days ?? 0, item: a.item ?? '' } }}
                        } @else {
                          {{ a.reason }}
                        }
                      </span>
                    </a>
                  </li>
                }
              </ul>
            }
          </section>
        }

        <section class="lists" aria-labelledby="pu-lists-title">
          <h2 id="pu-lists-title">{{ 'purchasing.home.documents' | t }}</h2>
          <ul class="shortcuts">
            @for (s of shortcuts(); track s.name) {
              <li>
                <a class="shortcut mk-panel" [routerLink]="route(s.name)">
                  <mk-icon [name]="s.icon" [size]="20" />
                  <span>{{ 'purchasing.lists.' + s.name + '.title' | t }}</span>
                </a>
              </li>
            }
            @if (canPrices()) {
              <li><a class="shortcut mk-panel" routerLink="/purchasing/price-lists"><mk-icon name="tags" [size]="20" /><span>{{ 'purchasing.priceLists.title' | t }}</span></a></li>
            }
            @if (canReports()) {
              <li><a class="shortcut mk-panel" routerLink="/purchasing/reports"><mk-icon name="chart-column" [size]="20" /><span>{{ 'purchasing.reports.title' | t }}</span></a></li>
            }
            @if (canSetup()) {
              <li><a class="shortcut mk-panel" routerLink="/purchasing/settings"><mk-icon name="sliders-h" [size]="20" /><span>{{ 'purchasing.settings.title' | t }}</span></a></li>
            }
          </ul>
        </section>
      </div>
    </mk-page>
  `,
  styles: `
    .layout { display: grid; gap: 20px; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .kpis { display: grid; grid-template-columns: minmax(240px, 1.4fr) repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
    @media (max-width: 899px) { .kpis { grid-template-columns: 1fr 1fr; } .hero { grid-column: 1 / -1; } }
    .hero { display: block; color: inherit; text-decoration: none; border-radius: var(--mk-card-radius); }
    .hero:focus-visible, .kpi:focus-visible, .shortcut:focus-visible, .attention a:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .hero-body { display: grid; gap: 4px; }
    .hero-label { font: var(--mk-label-l); opacity: 0.85; }
    .hero-value { font: var(--mk-display-s, var(--mk-headline-l)); }
    .hero-stub { display: flex; align-items: center; gap: 8px; font: var(--mk-body-m); }
    .kpi { display: grid; gap: 8px; align-content: space-between; padding: 16px; border-radius: var(--mk-card-radius); color: var(--mk-on-surface); text-decoration: none; }
    .kpi:hover, .shortcut:hover { background: var(--mk-hover-layer); }
    .kpi-label { display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); font: var(--mk-label-l); }
    .kpi-value { font: var(--mk-headline-s); }
    .kpi-value.alert { color: var(--mk-error); }
    .attention { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); }
    .attention ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .attention a { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 8px; border-radius: var(--mk-field-radius); color: var(--mk-on-surface); text-decoration: none; font: var(--mk-body-m); }
    .attention a:hover { background: var(--mk-hover-layer); }
    .number { color: var(--mk-primary); font-weight: 700; }
    .who { font-weight: 600; }
    .what { color: var(--mk-on-surface-variant); flex: 1 1 200px; }
    .calm { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .lists { display: grid; gap: 10px; }
    .shortcuts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); gap: 10px; margin: 0; padding: 0; list-style: none; }
    .shortcut { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-radius: var(--mk-card-radius); color: var(--mk-on-surface); text-decoration: none; font: var(--mk-title-s); }
  `,
})
export class PurchasingHomePage {
  private readonly api = inject(PurchasingApi);
  private readonly lists = inject(ListsApi);
  private readonly session = inject(SessionService);
  private readonly context = inject(BranchContext);
  private readonly names = inject(PuNames);
  protected readonly module = PURCHASING_MODULE;

  protected readonly loading = signal(true);
  protected readonly openOrders = signal(0);
  protected readonly lateLines = signal(0);
  protected readonly lateOrders = signal(0);
  protected readonly billsOnHold = signal(0);
  protected readonly awaitingApproval = signal(0);
  protected readonly inWarehouse = signal(0);
  private readonly late = signal<OpenOrderRow[]>([]);
  private readonly holds = signal<HoldRow[]>([]);

  private readonly can = (permission: string) => computed(() => this.session.can(permission, PURCHASING_MODULE));
  protected readonly canReports = this.can(`${PURCHASING.reports}.view`);
  protected readonly canBills = this.can(`${PURCHASING.bills}.view`);
  protected readonly canOrders = this.can(`${PURCHASING.orders}.view`);
  protected readonly canReceipts = this.can(`${PURCHASING.receipts}.view`);
  protected readonly canPrices = this.can(`${PURCHASING.priceLists}.view`);
  protected readonly canSetup = this.can(`${PURCHASING.setup}.view`);

  private readonly all: Shortcut[] = [
    { name: 'request', icon: 'clipboard-list' },
    { name: 'rfq', icon: 'git-compare' },
    { name: 'order', icon: 'file-text' },
    { name: 'receipt', icon: 'package-check' },
    { name: 'bill', icon: 'receipt' },
    { name: 'return', icon: 'package-minus' },
    { name: 'debitNote', icon: 'file-minus' },
    { name: 'landedCost', icon: 'ship' },
  ];
  protected readonly shortcuts = computed(() => this.all.filter((s) => this.session.can(`${PU_TYPES[s.name].resource}.view`, PURCHASING_MODULE)));
  protected readonly attention = computed(() => attentionItems(this.late(), this.holds(), (id) => this.names.item(id), 8, (id) => this.names.partner(id)));

  constructor() {
    effect(() => {
      const company = this.context.company()?.id ?? null;
      untracked(() => {
        if (company) void this.load(company);
      });
    });
  }

  protected route(name: PuTypeName): string {
    return PU_TYPES[name].route;
  }

  private async count(key: string, filters: ListFilter[]): Promise<number> {
    try {
      return (await this.lists.query(key, { page: 1, pageSize: 1, filters, includeCustomFields: false })).total;
    } catch {
      return 0;
    }
  }

  private async load(company: string): Promise<void> {
    this.loading.set(true);
    const tasks: Promise<unknown>[] = [];
    if (this.canReports()) {
      tasks.push(
        this.api.openOrders(company).then(
          (r) => {
            this.openOrders.set(r.orders);
            this.lateLines.set(r.lateLines);
            const late = r.rows.filter((x) => x.daysLate > 0);
            this.late.set(late);
            this.lateOrders.set(new Set(late.map((x) => x.orderId)).size);
          },
          () => undefined,
        ),
        this.api.holds(company, true).then((h) => this.holds.set(h), () => undefined),
      );
    }
    if (this.canBills()) tasks.push(this.count('pu.bills', [{ field: 'onHold', op: 'eq', value: true }]).then((n) => this.billsOnHold.set(n)));
    if (this.canOrders()) tasks.push(this.count('pu.orders', [{ field: 'status', op: 'eq', value: 'PendingApproval' }]).then((n) => this.awaitingApproval.set(n)));
    if (this.canReceipts()) tasks.push(this.count('pu.receipts', [{ field: 'inWarehouse', op: 'eq', value: true }]).then((n) => this.inWarehouse.set(n)));
    await Promise.all(tasks);
    this.loading.set(false);
  }
}
