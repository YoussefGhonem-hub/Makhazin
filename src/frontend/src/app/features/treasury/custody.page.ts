import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { CustodianDto, CustodyDto, CustodyEntryDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { DataGrid } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { Icon } from '../../shared/ui/icon/icon';
import type { MenuItem } from '../../shared/ui/menu';
import { MkMenuButton } from '../../shared/ui/menu';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { CustodianDialog } from './custodian-dialog';
import { TREASURY_MODULE } from './treasury.access';
import { TreasuryLookups } from './treasury-lookups';

/**
 * One employee's custody: what they hold per currency, every advance and settlement that moved it, and the ways to
 * give a new advance (a payment voucher to their custody) or settle it with their receipts.
 */
@Component({
  selector: 'mk-custody-page',
  imports: [TranslatePipe, DigitsPipe, MoneyPipe, RouterLink, CanDirective, Page, DataGrid, MkButton, MkMenuButton, Badge, Icon, TicketCard, Skeleton, StateSwitcher, StateTemplate, CustodianDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="person() ? i18n.name(person()) : null" width="wide">
      <ng-container ngProjectAs="[mkActions]">
      @if (person(); as p) {
        @if (more().length) {
          <mk-menu-button mkActions [items]="more()" [label]="'treasury.accounts.more' | t" />
        }
        @if (p.isActive) {
          <a *mkCan="'tr.custody.create'; module: MODULE" mkActions mkButton="outlined" routerLink="/treasury/custody-settlements/new" [queryParams]="{ custodian: p.id }"><mk-icon name="receipt-text" />{{ 'treasury.custodians.settle' | t }}</a>
          <a *mkCan="'tr.payments.create'; module: MODULE" mkActions mkButton="filled" routerLink="/treasury/payments/new" [queryParams]="{ custodian: p.id }"><mk-icon name="hand-coins" />{{ 'treasury.custodians.advance' | t }}</a>
        }
      }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="120px" radius="18px" /><mk-skeleton height="240px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          @if (custody(); as c) {
            <div class="top">
              <section class="card" aria-labelledby="who-title">
                <h2 id="who-title" class="who">
                  <mk-icon name="user" [size]="20" />
                  <span>{{ i18n.name(c.custodian) }}</span>
                  <mk-badge [tone]="c.custodian.isActive ? 'success' : 'neutral'">{{ (c.custodian.isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
                </h2>
                <dl class="facts">
                  <div><dt>{{ 'treasury.account.code' | t }}</dt><dd><bdi dir="ltr">{{ c.custodian.code | mkDigits }}</bdi></dd></div>
                  @if (c.custodian.jobTitle) {
                    <div><dt>{{ 'treasury.custodians.jobTitle' | t }}</dt><dd dir="auto">{{ c.custodian.jobTitle }}</dd></div>
                  }
                  @if (c.custodian.branchId) {
                    <div><dt>{{ 'treasury.documents.branch' | t }}</dt><dd>{{ branchName(c.custodian.branchId) }}</dd></div>
                  }
                  @if (c.custodian.phone) {
                    <div><dt>{{ 'treasury.custodians.phone' | t }}</dt><dd><bdi dir="ltr">{{ c.custodian.phone }}</bdi></dd></div>
                  }
                </dl>
              </section>
              <mk-ticket-card pine>
                <span class="label">{{ 'treasury.custodians.holds' | t }}</span>
                @for (b of c.balances; track b.currencyCode) {
                  <bdi dir="ltr" class="mk-num big">{{ b.balance | mkMoney: b.currencyCode }}</bdi>
                } @empty {
                  <bdi dir="ltr" class="mk-num big">{{ 0 | mkMoney: base() }}</bdi>
                }
                <div mkStub class="stub">{{ (held() ? 'treasury.custodians.settleHint' : 'treasury.custodians.nothingHeld') | t }}</div>
              </mk-ticket-card>
            </div>
            <mk-data-grid
              gridId="tr.custodyEntries"
              [rows]="entries()"
              [columns]="columns()"
              [clickable]="true"
              [emptyTitle]="'treasury.custodians.noEntries' | t"
              [emptyMessage]="'treasury.custodians.noEntriesHint' | t"
              totals
              (rowClick)="openEntry($event)"
            />
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
    <mk-custodian-dialog [(visible)]="editing" [custodian]="person()" (saved)="saved($event)" />
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; }
    .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); margin-block-end: 16px; }
    @media (max-width: 840px) { .top { grid-template-columns: minmax(0, 1fr); } }
    .card { display: grid; gap: 12px; align-content: start; padding: 18px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .who { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .facts { display: grid; gap: 10px 24px; grid-template-columns: repeat(auto-fill, minmax(min(180px, 100%), 1fr)); margin: 0; }
    dt { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    dd { margin: 2px 0 0; font: var(--mk-body-m); }
    mk-ticket-card .label { display: block; font: var(--mk-label-l); opacity: 0.85; }
    mk-ticket-card .big { display: block; margin-block-start: 6px; font: var(--mk-headline-s); }
    .stub { font: var(--mk-body-s); }
  `,
})
export class CustodyPage {
  private readonly api = inject(TreasuryApi);
  private readonly treasury = inject(TreasuryLookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly page = inject(PageService);
  protected readonly i18n = inject(I18n);

  readonly id = input.required<string>();

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly custody = signal<CustodyDto | null>(null);
  protected readonly person = computed<CustodianDto | null>(() => this.custody()?.custodian ?? null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.custody() ? 'content' : 'loading'));
  protected readonly editing = signal(false);
  protected readonly base = computed(() => this.branches.companies().find((c) => c.id === this.person()?.companyId)?.baseCurrency ?? 'EGP');
  protected readonly held = computed(() => (this.custody()?.balances ?? []).some((b) => b.balance !== 0));
  protected readonly entries = computed(() => [...(this.custody()?.entries ?? [])].sort((a, b) => b.date.localeCompare(a.date)));

  protected readonly more = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [];
    if (this.session.can('tr.custody.edit', TREASURY_MODULE)) {
      items.push({ label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.editing.set(true) });
      items.push({ label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove() });
    }
    return items;
  });

  protected readonly columns = computed<GridColumn<CustodyEntryDto>[]>(() => [
    { field: 'date', headerKey: 'treasury.documents.date', type: 'date', width: '130px', mobile: 'meta' },
    { field: 'sourceNumber', headerKey: 'treasury.custodians.document', ltr: true, mobile: 'title', width: '150px' },
    { field: 'sourceType', headerKey: 'treasury.custodians.kind', value: (r) => this.sourceName(r.sourceType), groupable: true, mobile: 'subtitle' },
    { field: 'description', headerKey: 'treasury.documents.description' },
    { field: 'currencyCode', headerKey: 'treasury.voucher.currency', ltr: true, width: '90px', groupable: true },
    { field: 'amount', headerKey: 'treasury.voucher.amount', type: 'money', mobile: 'meta' },
  ]);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const p = this.person();
      if (p) untracked(() => this.page.setTitle(this.i18n.name(p)));
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.custody.set(await this.api.custody(this.id()));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected branchName(id: string): string {
    return this.i18n.name(this.branches.branches().find((b) => b.id === id));
  }

  private sourceName(type: string): string {
    const key = `treasury.sources.${type}`;
    return this.i18n.has(key) ? this.i18n.t(key) : type;
  }

  protected openEntry(entry: CustodyEntryDto): void {
    const routes: Record<string, string> = { 'tr.payment': '/treasury/payments', 'tr.receipt': '/treasury/receipts', 'tr.custodySettlement': '/treasury/custody-settlements' };
    const url = routes[entry.sourceType];
    if (url) void this.router.navigate([url, entry.sourceId]);
  }

  protected saved(person: CustodianDto): void {
    this.custody.update((c) => (c ? { ...c, custodian: person } : c));
    this.notify.success('treasury.custodians.saved', { name: this.i18n.name(person) });
  }

  private async remove(): Promise<void> {
    const p = this.person();
    if (!p) return;
    const ok = await this.confirm.ask({ titleKey: 'treasury.custodians.deleteTitle', messageKey: 'treasury.custodians.deleteText', params: { name: this.i18n.name(p) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeCustodian(p.id);
      this.treasury.invalidate('custodians');
      this.notify.success('treasury.custodians.deleted', { name: this.i18n.name(p) });
      await this.router.navigateByUrl('/treasury/custody');
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
