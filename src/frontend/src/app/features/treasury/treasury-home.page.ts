import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ReportsApi } from '../../core/api/api-reports';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { ChequeReport, ReconciliationStatusRow, TreasuryAccountDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge } from '../../shared/ui/chips';
import { EmptyState } from '../../shared/ui/empty-state';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { roundTo } from '../../core/i18n/format';
import { TREASURY_MODULE, TREASURY_SENSITIVE } from './treasury.access';

interface CurrencyTotal {
  currency: string;
  balance: number;
  base: number;
  accounts: TreasuryAccountDto[];
}

/** Cash per currency across the accounts, the boxes and banks first by kind (pure; tested through the page). */
export function cashPosition(accounts: readonly TreasuryAccountDto[]): CurrencyTotal[] {
  const map = new Map<string, CurrencyTotal>();
  for (const a of accounts) {
    if (!a.isActive || a.balance === null) continue;
    const entry = map.get(a.currencyCode) ?? { currency: a.currencyCode, balance: 0, base: 0, accounts: [] };
    entry.balance = roundTo(entry.balance + (a.balance ?? 0), 2);
    entry.base = roundTo(entry.base + (a.balanceBase ?? 0), 2);
    entry.accounts.push(a);
    map.set(a.currencyCode, entry);
  }
  return [...map.values()].sort((x, y) => y.base - x.base).map((t) => ({ ...t, accounts: [...t.accounts].sort((x, y) => (x.kind === y.kind ? x.code.localeCompare(y.code) : x.kind === 'CashBox' ? -1 : 1)) }));
}

/**
 * The treasury's home, the cash position: what every box and bank holds per currency (for who may see balances),
 * cheques falling due, bank accounts waiting for a reconciliation, and the day's actions.
 */
@Component({
  selector: 'mk-treasury-home-page',
  imports: [RouterLink, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, CanDirective, Page, MkButton, Badge, Icon, TicketCard, EmptyState, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.home.title' | t" [subtitle]="'treasury.home.asOf' | t: { date: (today | mkDate) }" width="wide">
      <a *mkCan="'tr.transfers.create'; module: MODULE" mkActions mkButton="outlined" routerLink="/treasury/transfers/new"><mk-icon name="arrow-left-right" />{{ 'treasury.lists.transfers.new' | t }}</a>
      <a *mkCan="'tr.payments.create'; module: MODULE" mkActions mkButton="outlined" routerLink="/treasury/payments/new"><mk-icon name="arrow-up" />{{ 'treasury.lists.payments.new' | t }}</a>
      <a *mkCan="'tr.receipts.create'; module: MODULE" mkActions mkButton="filled" routerLink="/treasury/receipts/new"><mk-icon name="arrow-down" />{{ 'treasury.lists.receipts.new' | t }}</a>

      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="150px" radius="18px" /><mk-skeleton height="240px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="empty">
          <mk-empty-state [title]="'treasury.home.noAccounts' | t" [message]="'treasury.home.noAccountsHint' | t" [actionLabel]="canCreateAccount() ? ('treasury.accounts.new.all' | t) : null" (action)="newAccount()" />
        </ng-template>
        <ng-template mkState="content">
          @if (canBalances()) {
            <div class="totals">
              @for (t of position(); track t.currency; let i = $index) {
                <mk-ticket-card class="mk-enter-item" [style.--mk-i]="i" [pine]="i === 0">
                  <span class="label">{{ 'treasury.home.inCurrency' | t: { currency: t.currency } }}</span>
                  <bdi dir="ltr" class="mk-num big">{{ t.balance | mkMoney: t.currency }}</bdi>
                  @if (t.currency !== base()) {
                    <span class="small"><bdi dir="ltr" class="mk-num">{{ t.base | mkMoney: base() }}</bdi></span>
                  }
                  <div mkStub class="stub">{{ 'treasury.home.accountsCount' | t: { count: t.accounts.length } }}</div>
                </mk-ticket-card>
              }
            </div>
          }

          <div class="grid">
            <section class="card" aria-labelledby="accounts-title">
              <div class="head">
                <h2 id="accounts-title">{{ 'treasury.accounts.title' | t }}</h2>
                <a mkButton="text" size="sm" routerLink="/treasury/accounts">{{ 'treasury.home.allAccounts' | t }}</a>
              </div>
              <ul class="rows">
                @for (a of accounts(); track a.id) {
                  <li>
                    <mk-icon [name]="a.kind === 'CashBox' ? 'wallet' : 'landmark'" [size]="18" />
                    <a class="grow" [routerLink]="['/treasury/accounts', a.id]"><bdi dir="ltr">{{ a.code | mkDigits }}</bdi> · {{ i18n.name(a) }}</a>
                    @if (!a.isActive) {
                      <mk-badge tone="neutral">{{ 'common.inactive' | t }}</mk-badge>
                    }
                    @if (a.balance !== null) {
                      <bdi dir="ltr" class="mk-num" [class.out]="a.balance < 0">{{ a.balance | mkMoney: a.currencyCode }}</bdi>
                    } @else {
                      <bdi dir="ltr" class="muted">{{ a.currencyCode }}</bdi>
                    }
                  </li>
                }
              </ul>
            </section>

            @if (canCheques()) {
              <section class="card" aria-labelledby="due-title">
                <div class="head">
                  <h2 id="due-title">{{ 'treasury.home.chequesDue' | t }}</h2>
                  @if (canReports()) {
                    <a mkButton="text" size="sm" routerLink="/treasury/reports/cheques">{{ 'treasury.reports.cheques' | t }}</a>
                  }
                </div>
                @if (cheques(); as r) {
                  <ul class="rows">
                    @for (side of sides; track side.direction) {
                      <li>
                        <mk-icon [name]="side.direction === 'Receipt' ? 'arrow-down' : 'arrow-up'" [size]="18" />
                        <a class="grow" [routerLink]="['/treasury/cheques', side.list]" [queryParams]="{ due: weekAhead }">{{ 'treasury.home.' + side.list + 'Week' | t }}</a>
                        <span class="muted">{{ 'treasury.chequeReport.count' | t: { count: dueCount(r, side.direction) } }}</span>
                        <bdi dir="ltr" class="mk-num">{{ dueAmount(r, side.direction) | mkMoney: r.baseCurrency }}</bdi>
                      </li>
                      @if (overdue(r, side.direction); as late) {
                        <li class="late">
                          <mk-icon name="exclamation-triangle" [size]="18" />
                          <a class="grow" [routerLink]="['/treasury/cheques', side.list]" [queryParams]="{ due: yesterday }">{{ 'treasury.home.overdue' | t }}</a>
                          <span>{{ 'treasury.chequeReport.count' | t: { count: late.count } }}</span>
                          <bdi dir="ltr" class="mk-num">{{ late.amountBase | mkMoney: r.baseCurrency }}</bdi>
                        </li>
                      }
                    }
                  </ul>
                } @else {
                  <ul class="rows">
                    <li><mk-icon name="arrow-down" [size]="18" /><a class="grow" routerLink="/treasury/cheques/incoming" [queryParams]="{ due: weekAhead }">{{ 'treasury.home.incomingWeek' | t }}</a></li>
                    <li><mk-icon name="arrow-up" [size]="18" /><a class="grow" routerLink="/treasury/cheques/outgoing" [queryParams]="{ due: weekAhead }">{{ 'treasury.home.outgoingWeek' | t }}</a></li>
                  </ul>
                }
              </section>
            }

            @if (reconciliations(); as rows) {
              <section class="card" aria-labelledby="rec-title">
                <div class="head">
                  <h2 id="rec-title">{{ 'treasury.home.reconciliations' | t }}</h2>
                  <a mkButton="text" size="sm" routerLink="/treasury/reports/reconciliation">{{ 'treasury.reports.reconciliation' | t }}</a>
                </div>
                @if (rows.length) {
                  <ul class="rows">
                    @for (r of rows; track r.accountId) {
                      <li>
                        <mk-icon name="scale" [size]="18" />
                        @if (r.openReconciliationId) {
                          <a class="grow" [routerLink]="['/treasury/reconciliations', r.openReconciliationId]"><bdi dir="ltr">{{ r.code | mkDigits }}</bdi> · {{ name(r) }}</a>
                          <mk-badge tone="warning">{{ 'treasury.reconStatus.inProgress' | t }}</mk-badge>
                        } @else {
                          <a class="grow" [routerLink]="['/treasury/accounts', r.accountId]" [queryParams]="{ tab: 'bank' }"><bdi dir="ltr">{{ r.code | mkDigits }}</bdi> · {{ name(r) }}</a>
                          <span class="muted">{{ r.lastReconciledOn ? ('treasury.home.lastReconciled' | t: { date: (r.lastReconciledOn | mkDate) }) : ('treasury.home.neverReconciled' | t) }}</span>
                        }
                        @if (r.unmatchedStatementLines) {
                          <span class="muted">{{ 'treasury.home.unmatched' | t: { count: r.unmatchedStatementLines } }}</span>
                        }
                      </li>
                    }
                  </ul>
                } @else {
                  <p class="muted">{{ 'treasury.home.noBanks' | t }}</p>
                }
              </section>
            }
          </div>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; }
    .totals { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr)); margin-block-end: 16px; }
    mk-ticket-card .label { display: block; font: var(--mk-label-l); opacity: 0.85; }
    mk-ticket-card .big { display: block; margin-block: 6px 2px; font: var(--mk-headline-s); }
    mk-ticket-card .small { font: var(--mk-body-s); opacity: 0.85; }
    .stub { font: var(--mk-body-s); }
    .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr)); }
    .card { display: grid; gap: 12px; align-content: start; padding: 18px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h2 { margin: 0; font: var(--mk-title-s); }
    .rows { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .rows li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding-block: 6px; border-block-end: 1px solid var(--mk-outline-variant); font: var(--mk-body-m); }
    .rows li:last-child { border-block-end: 0; }
    .rows a { color: var(--mk-primary); }
    .late { color: var(--mk-error); }
    .grow { flex: 1; min-inline-size: 0; }
    .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .out { color: var(--mk-error); }
  `,
})
export class TreasuryHomePage {
  private readonly api = inject(TreasuryApi);
  private readonly reports = inject(ReportsApi);
  private readonly errors = inject(ErrorMessages);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly today = todayIso();
  protected readonly weekAhead = addDays(this.today, 7);
  protected readonly yesterday = addDays(this.today, -1);
  protected readonly sides = [
    { direction: 'Receipt' as const, list: 'incoming' },
    { direction: 'Payment' as const, list: 'outgoing' },
  ];

  protected readonly canBalances = computed(() => this.session.can(TREASURY_SENSITIVE.viewBalances));
  protected readonly canReports = computed(() => this.session.can('tr.reports.view', TREASURY_MODULE));
  protected readonly canCheques = computed(() => this.session.can('tr.cheques.view', TREASURY_MODULE));
  protected readonly canCreateAccount = computed(() => this.session.can('tr.accounts.create', TREASURY_MODULE));
  protected readonly base = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');

  protected readonly accounts = signal<TreasuryAccountDto[]>([]);
  protected readonly cheques = signal<ChequeReport | null>(null);
  protected readonly reconciliations = signal<ReconciliationStatusRow[] | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.error() ? 'error' : this.loading() ? 'loading' : this.accounts().length ? 'content' : 'empty'));
  protected readonly position = computed(() => cashPosition(this.accounts()));

  constructor() {
    effect(() => {
      this.branches.company();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const companyId = this.branches.company()?.id ?? null;
    this.loading.set(true);
    this.error.set(null);
    try {
      const reports = this.canReports() && companyId;
      const [accounts, cheques, reconciliations] = await Promise.all([
        this.api.accounts(companyId, null, false),
        reports && this.canCheques() ? this.reports.report<ChequeReport>('/api/treasury/reports/cheques', { companyId, asOf: this.today }).catch(() => null) : Promise.resolve(null),
        reports && this.session.can('tr.reconciliation.view', TREASURY_MODULE) ? this.api.reconciliationStatus(companyId).catch(() => null) : Promise.resolve(null),
      ]);
      this.accounts.set(accounts);
      this.cheques.set(cheques);
      this.reconciliations.set(reconciliations);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected newAccount(): void {
    void this.router.navigateByUrl('/treasury/accounts/new');
  }

  protected name(row: ReconciliationStatusRow): string {
    return this.i18n.locale() === 'ar' ? row.nameAr : row.nameEn;
  }

  /** Open cheques falling due within the week, overdue ones included. */
  protected dueCount(r: ChequeReport, direction: 'Receipt' | 'Payment'): number {
    return r.byDue.filter((b) => b.direction === direction && (b.bucket === 'overdue' || b.bucket === '0-7')).reduce((n, b) => n + b.count, 0);
  }

  protected dueAmount(r: ChequeReport, direction: 'Receipt' | 'Payment'): number {
    return r.byDue.filter((b) => b.direction === direction && (b.bucket === 'overdue' || b.bucket === '0-7')).reduce((n, b) => n + b.amountBase, 0);
  }

  protected overdue(r: ChequeReport, direction: 'Receipt' | 'Payment') {
    return r.byDue.find((b) => b.direction === direction && b.bucket === 'overdue' && b.count > 0) ?? null;
  }
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
