import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { BookLineDto, CashBookDto } from '../../../core/api/api-treasury.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { DocumentTypes } from '../../../shared/document/document-types';
import { Lookups } from '../../../shared/lookups/lookups';
import { TreasuryAccountPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Page } from '../../../shared/ui/page';
import { TREASURY_MODULE } from '../treasury.access';

type Row = BookLineDto & { id: string };

const ROUTES: Record<string, [string, string]> = {
  'tr.receipt': ['/treasury/receipts/', 'tr.receipts.view'],
  'tr.payment': ['/treasury/payments/', 'tr.payments.view'],
  'tr.expense': ['/treasury/expenses/', 'tr.expenses.view'],
  'tr.transfer': ['/treasury/transfers/', 'tr.transfers.view'],
  'tr.custodySettlement': ['/treasury/custody-settlements/', 'tr.custody.view'],
  'tr.chequeIn': ['/treasury/cheques/incoming/', 'tr.cheques.view'],
  'tr.chequeOut': ['/treasury/cheques/outgoing/', 'tr.cheques.view'],
};

/**
 * The cash book of a box, or the bank book of an account (the movement register): every posting over a period with
 * the opening balance, money in and out, and the running balance (and in the base currency for a foreign account).
 */
@Component({
  selector: 'mk-treasury-book-page',
  imports: [TranslatePipe, MoneyPipe, ReportPage, Field, TreasuryAccountPicker, Page, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (accountId(); as id) {
      <mk-report-page
        gridId="tr.book"
        url="/api/treasury/reports/book"
        [title]="title()"
        [columns]="columns()"
        [filters]="['period']"
        [params]="{ accountId: id }"
        [rowsOf]="rowsOf"
        [exportable]="canExport()"
        [printable]="canExport()"
        clickable
        (loaded)="book.set($any($event))"
        (rowClick)="open($event)"
      >
        <mk-field mkReportFilter for="book-account" [label]="'treasury.book.account' | t">
          <mk-treasury-account-picker inputId="book-account" [value]="id" (valueChange)="setAccount($event)" />
        </mk-field>
        <div mkReportSummary>
          @if (book(); as b) {
            <dl class="totals">
              <div><dt>{{ 'treasury.book.opening' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ b.openingBalance | mkMoney: b.currencyCode }}</bdi></dd></div>
              <div><dt>{{ 'treasury.book.in' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ b.totalDebit | mkMoney: b.currencyCode }}</bdi></dd></div>
              <div><dt>{{ 'treasury.book.out' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ b.totalCredit | mkMoney: b.currencyCode }}</bdi></dd></div>
              <div><dt>{{ 'treasury.book.closing' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ b.closingBalance | mkMoney: b.currencyCode }}</bdi></dd></div>
              @if (b.currencyCode !== b.baseCurrency) {
                <div><dt>{{ 'treasury.book.closingBase' | t: { currency: b.baseCurrency } }}</dt><dd><bdi dir="ltr" class="mk-num">{{ b.closingBalanceBase | mkMoney: b.baseCurrency }}</bdi></dd></div>
              }
            </dl>
          }
        </div>
      </mk-report-page>
    } @else {
      <mk-page [title]="'treasury.reports.book' | t">
        @if (loaded()) {
          <mk-empty-state [title]="'treasury.book.noAccounts' | t" [message]="'treasury.book.noAccountsHint' | t" />
        }
      </mk-page>
    }
  `,
  styles: `
    .totals { display: grid; gap: 8px 16px; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); margin: 0; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .totals { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    dt { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    dd { margin: 2px 0 0; font: var(--mk-title-s); }
  `,
})
export class TreasuryBookPage {
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly types = inject(DocumentTypes);

  /** Query parameter: the box or bank. */
  readonly account = input<string | null>(null);

  protected readonly chosen = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly accountId = computed(() => this.account() ?? this.chosen());
  protected readonly book = signal<CashBookDto | null>(null);
  protected readonly canExport = computed(() => this.session.can('tr.reports.export', TREASURY_MODULE));
  protected readonly title = computed(() => {
    const b = this.book();
    if (!b) return this.i18n.t('treasury.reports.book');
    return this.i18n.t(b.kind === 'CashBox' ? 'treasury.book.cashBook' : 'treasury.book.bankBook', { name: `${b.code} · ${this.i18n.locale() === 'ar' ? b.nameAr : b.nameEn}` });
  });

  protected readonly rowsOf = (data: unknown): Row[] => ((data as CashBookDto).lines ?? []).map((l, i) => ({ ...l, id: `${i}` }));

  protected readonly columns = computed<GridColumn<Row>[]>(() => {
    const b = this.book();
    const currency = b?.currencyCode;
    const columns: GridColumn<Row>[] = [
      { field: 'date', headerKey: 'treasury.documents.date', type: 'date', width: '120px', mobile: 'meta' },
      { field: 'sourceNumber', headerKey: 'treasury.book.document', ltr: true, width: '150px', mobile: 'title' },
      { field: 'sourceType', headerKey: 'treasury.book.kind', groupable: true, value: (r) => this.sourceName(r.sourceType), mobile: 'subtitle' },
      { field: 'description', headerKey: 'treasury.documents.description' },
      { field: 'reference', headerKey: 'treasury.documents.reference', ltr: true, hidden: true },
      { field: 'entryNumber', headerKey: 'treasury.book.entry', type: 'number', width: '100px', hidden: true },
      { field: 'debit', headerKey: 'treasury.book.in', type: 'money', currency, mobile: 'meta' },
      { field: 'credit', headerKey: 'treasury.book.out', type: 'money', currency, mobile: 'meta' },
      { field: 'balance', headerKey: 'treasury.book.balance', type: 'money', currency, sortable: false },
    ];
    if (b && b.currencyCode !== b.baseCurrency) {
      columns.push({ field: 'debitBase', headerKey: 'treasury.book.inBase', type: 'money', currency: b.baseCurrency, hidden: true });
      columns.push({ field: 'creditBase', headerKey: 'treasury.book.outBase', type: 'money', currency: b.baseCurrency, hidden: true });
      columns.push({ field: 'balanceBase', headerKey: 'treasury.book.balanceBase', type: 'money', currency: b.baseCurrency, sortable: false });
    }
    return columns;
  });

  constructor() {
    void this.types.load().catch(() => undefined);
    effect(() => {
      if (this.account()) return;
      const company = this.branches.company()?.id ?? null;
      untracked(() =>
        void this.lookups
          .treasuryAccounts(company)
          .then((list) => this.chosen.set(list.find((a) => a.isActive)?.id ?? null))
          .catch(() => this.chosen.set(null))
          .finally(() => this.loaded.set(true)),
      );
    });
  }

  private sourceName(type: string): string {
    const key = `treasury.sources.${type}`;
    return this.i18n.has(key) ? this.i18n.t(key) : this.types.name(type);
  }

  protected setAccount(id: string | null): void {
    if (!id) return;
    this.book.set(null);
    void this.router.navigate([], { queryParams: { account: id }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: Row): void {
    const route = ROUTES[row.sourceType];
    if (route && row.sourceId && this.session.can(route[1], TREASURY_MODULE)) void this.router.navigateByUrl(route[0] + row.sourceId);
  }
}
