import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { StatementDetailDto, TreasuryAccountDto, TreasuryStatementLineDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';

/** An imported bank statement: its period, opening and closing balances, totals, and every line with whether it is matched. */
@Component({
  selector: 'mk-statement-page',
  imports: [RouterLink, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, Page, DataGrid, GridCell, MkButton, Badge, Icon, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      @if (detail(); as d) {
        <a mkActions mkButton="outlined" [routerLink]="['/treasury/accounts', d.statement.bankAccountId]" [queryParams]="{ tab: 'bank' }"><mk-icon name="landmark" />{{ 'treasury.statements.backToBank' | t }}</a>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="280px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (detail(); as d) {
            <dl class="facts card">
              <div><dt>{{ 'treasury.cheques.bankAccount' | t }}</dt><dd>{{ bankName() }}</dd></div>
              <div><dt>{{ 'treasury.statements.periodLabel' | t }}</dt><dd>{{ 'treasury.statements.period' | t: { from: (d.statement.fromDate | mkDate), to: (d.statement.toDate | mkDate) } }}</dd></div>
              @if (d.statement.reference) {
                <div><dt>{{ 'treasury.statements.reference' | t }}</dt><dd><bdi dir="ltr">{{ d.statement.reference }}</bdi></dd></div>
              }
              @if (d.statement.fileName) {
                <div><dt>{{ 'treasury.statements.file' | t }}</dt><dd><bdi dir="ltr">{{ d.statement.fileName }}</bdi></dd></div>
              }
              <div><dt>{{ 'treasury.statements.opening' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.statement.openingBalance === null ? '—' : (d.statement.openingBalance | mkMoney: currency()) }}</bdi></dd></div>
              <div><dt>{{ 'treasury.statements.deposits' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.statement.totalDeposits | mkMoney: currency() }}</bdi></dd></div>
              <div><dt>{{ 'treasury.statements.withdrawals' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.statement.totalWithdrawals | mkMoney: currency() }}</bdi></dd></div>
              <div><dt>{{ 'treasury.statements.closing' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.statement.closingBalance === null ? '—' : (d.statement.closingBalance | mkMoney: currency()) }}</bdi></dd></div>
              <div><dt>{{ 'treasury.statements.matched' | t }}</dt><dd>{{ 'treasury.statements.matchedOf' | t: { matched: (matched() | mkDigits), count: d.lines.length } }}</dd></div>
            </dl>
            <mk-data-grid gridId="tr.statementLines" [rows]="lines()" [columns]="columns()" [clickable]="false" [emptyTitle]="'treasury.statements.noLines' | t" totals>
              <ng-template mkCell="matchId" let-row>
                @if ($any(row).matchId) {
                  <mk-badge tone="success">{{ 'treasury.reconciliation.matched' | t }}</mk-badge>
                } @else {
                  <mk-badge tone="warning">{{ 'treasury.reconciliation.unmatched' | t }}</mk-badge>
                }
                @if ($any(row).journalEntryId) {
                  <mk-badge tone="info">{{ 'treasury.reconciliation.booked' | t }}</mk-badge>
                }
              </ng-template>
            </mk-data-grid>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .card { margin: 0 0 16px; padding: 18px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .facts { display: grid; gap: 10px 24px; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); }
    dt { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    dd { margin: 2px 0 0; font: var(--mk-body-m); }
  `,
})
export class StatementPage {
  private readonly api = inject(TreasuryApi);
  private readonly errors = inject(ErrorMessages);
  private readonly page = inject(PageService);
  private readonly i18n = inject(I18n);

  readonly id = input.required<string>();

  protected readonly detail = signal<StatementDetailDto | null>(null);
  protected readonly bank = signal<TreasuryAccountDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.detail() ? 'content' : 'loading'));
  protected readonly currency = computed(() => this.bank()?.currencyCode ?? 'EGP');
  protected readonly bankName = computed(() => {
    const b = this.bank();
    return b ? `${b.code} · ${this.i18n.name(b)}` : '';
  });
  protected readonly lines = computed(() => [...(this.detail()?.lines ?? [])].sort((a, b) => a.lineNo - b.lineNo));
  protected readonly matched = computed(() => this.lines().filter((l) => l.matchId).length);
  protected readonly title = computed(() => {
    const d = this.detail();
    return d ? this.i18n.t('treasury.statements.titleOf', { reference: d.statement.reference ?? d.statement.toDate }) : null;
  });
  protected readonly columns = computed<GridColumn<TreasuryStatementLineDto>[]>(() => [
    { field: 'lineNo', headerKey: 'treasury.statements.lineNo', type: 'number', width: '80px', mobile: 'none' },
    { field: 'date', headerKey: 'treasury.documents.date', type: 'date', width: '120px', mobile: 'meta' },
    { field: 'valueDate', headerKey: 'treasury.statements.valueDate', type: 'date', width: '120px', hidden: true },
    { field: 'description', headerKey: 'treasury.documents.description', mobile: 'title' },
    { field: 'reference', headerKey: 'treasury.documents.reference', ltr: true, width: '140px', mobile: 'subtitle' },
    { field: 'amount', headerKey: 'treasury.voucher.amount', type: 'money', currency: this.currency(), mobile: 'meta' },
    { field: 'balance', headerKey: 'treasury.statements.balance', type: 'money', currency: this.currency() },
    { field: 'matchId', headerKey: 'treasury.statements.matched', type: 'custom', width: '170px', mobile: 'status' },
  ]);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const title = this.title();
      if (title) untracked(() => this.page.setTitle(title));
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const detail = await this.api.statement(this.id());
      this.detail.set(detail);
      this.bank.set(await this.api.account(detail.statement.bankAccountId).catch(() => null));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }
}
