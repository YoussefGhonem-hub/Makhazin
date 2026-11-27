import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { CashBookDto, ChequeBookDto, ReconciliationSummaryDto, TreasuryAccountDto, TreasuryStatementDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { DocumentTypes } from '../../shared/document/document-types';
import { Lookups } from '../../shared/lookups/lookups';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge, StatusChip } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import type { MenuItem } from '../../shared/ui/menu';
import { MkMenuButton } from '../../shared/ui/menu';
import { MkNumberInput } from '../../shared/ui/number-input';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { MkTab, MkTabList, MkTabPanel, MkTabs } from '../../shared/ui/tabs';
import { TicketCard } from '../../shared/ui/ticket-card';
import { periodRange } from '../../shared/report/report-page';
import { TREASURY_MODULE, TREASURY_SENSITIVE } from './treasury.access';

type Tab = 'overview' | 'movements' | 'bank';

/**
 * One cash box or bank account: its balance, what the user may do with it (receive, pay, transfer), this month's
 * movements, who has access, the cheque books of a bank, and its imported statements and reconciliations.
 */
@Component({
  selector: 'mk-treasury-account-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    DigitsPipe,
    MoneyPipe,
    CanDirective,
    Page,
    MkButton,
    MkMenuButton,
    Icon,
    Badge,
    StatusChip,
    TicketCard,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    MkTabs,
    MkTabList,
    MkTab,
    MkTabPanel,
    MkDialog,
    MkDialogFooter,
    Field,
    MkInput,
    MkNumberInput,
    MkDatePicker,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account.page.html',
  styleUrl: './account.page.scss',
})
export class TreasuryAccountPage {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly page = inject(PageService);
  private readonly types = inject(DocumentTypes);
  protected readonly i18n = inject(I18n);

  readonly id = input.required<string>();
  /** Query parameter: the section. */
  readonly tab = input<string | null>(null);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly account = signal<TreasuryAccountDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.account() ? 'content' : 'loading'));
  protected readonly busy = signal(false);
  /** The access list's people, by id. */
  protected readonly userNames = signal<Record<string, string>>({});

  protected readonly isBank = computed(() => this.account()?.kind === 'BankAccount');
  protected readonly canBalances = computed(() => this.session.can(TREASURY_SENSITIVE.viewBalances));
  protected readonly canBook = computed(() => this.canBalances() && this.session.can('tr.reports.view', TREASURY_MODULE));
  protected readonly canEdit = computed(() => this.session.can('tr.accounts.edit', TREASURY_MODULE));
  protected readonly canReconcile = computed(() => this.session.can('tr.reconciliation.view', TREASURY_MODULE));
  protected readonly active = computed<Tab>(() => {
    const tab = this.tab();
    if (tab === 'movements' && this.canBook()) return 'movements';
    if (tab === 'bank' && this.isBank()) return 'bank';
    return 'overview';
  });
  protected readonly branchName = computed(() => this.i18n.name(this.branches.branches().find((b) => b.id === this.account()?.branchId)));
  protected readonly base = computed(() => this.branches.companies().find((c) => c.id === this.account()?.companyId)?.baseCurrency ?? 'EGP');

  protected readonly more = computed<MenuItem[]>(() => {
    const a = this.account();
    if (!a) return [];
    const items: MenuItem[] = [];
    if (this.session.can('tr.transfers.create', TREASURY_MODULE)) items.push({ label: this.i18n.t('treasury.account.transferFrom'), icon: 'arrow-left-right', command: () => void this.router.navigate(['/treasury/transfers/new'], { queryParams: { fromAccount: a.id } }) });
    if (this.canEdit()) {
      items.push({ label: this.i18n.t(a.isActive ? 'treasury.account.deactivate' : 'treasury.account.activate'), icon: a.isActive ? 'pause-circle' : 'play-circle', command: () => void this.setActive(!a.isActive) });
      items.push({ label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove() });
    }
    return items;
  });

  // ---- Movements ---------------------------------------------------------------------------------

  protected readonly book = signal<CashBookDto | null>(null);
  protected readonly bookError = signal<string | null>(null);
  protected readonly month = periodRange('thisMonth');

  // ---- Bank: cheque books, statements, reconciliations ------------------------------------------

  protected readonly books = signal<ChequeBookDto[]>([]);
  protected readonly statements = signal<TreasuryStatementDto[]>([]);
  protected readonly reconciliations = signal<ReconciliationSummaryDto[]>([]);
  protected readonly openReconciliation = computed(() => this.reconciliations().find((r) => r.status === 'Open') ?? null);

  protected readonly addingBook = signal(false);
  protected readonly bookForm = new FormGroup({
    firstNumber: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.pattern(/^\d{1,18}$/)] }),
    leaves: new FormControl<number | null>(25, [Validators.required, Validators.min(1), Validators.max(500)]),
    code: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(20)] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });
  protected readonly bookFormError = signal<string | null>(null);

  protected readonly reconciling = signal(false);
  protected readonly reconcileForm = new FormGroup({
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    statementBalance: new FormControl<number | null>(null),
    startDate: new FormControl<string | null>(null),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });
  protected readonly reconcileError = signal<string | null>(null);

  constructor() {
    void this.types.load().catch(() => undefined);
    effect(() => {
      const id = this.id();
      untracked(() => void this.load(id));
    });
    effect(() => {
      const a = this.account();
      if (a) untracked(() => this.page.setTitle(this.i18n.name(a)));
    });
    effect(() => {
      const tab = this.active();
      const a = this.account();
      if (!a) return;
      untracked(() => {
        if (tab === 'movements' && !this.book()) void this.loadBook(a.id);
        if (tab === 'bank') void this.loadBank(a.id);
      });
    });
  }

  protected async load(id = this.id()): Promise<void> {
    this.loadError.set(null);
    this.book.set(null);
    try {
      const account = await this.api.account(id);
      this.account.set(account);
      void this.loadUsers(account);
      if (account.kind === 'BankAccount') void this.api.chequeBooks(account.id).then((b) => this.books.set(b), () => this.books.set([]));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private async loadUsers(account: TreasuryAccountDto): Promise<void> {
    const found = await Promise.all(account.users.map((u) => this.lookups.user(u.userId).catch(() => null)));
    const names: Record<string, string> = {};
    found.forEach((user, i) => (names[account.users[i].userId] = user?.displayName ?? this.i18n.t('treasury.account.unknownUser')));
    this.userNames.set(names);
  }

  private async loadBook(id: string): Promise<void> {
    this.bookError.set(null);
    try {
      this.book.set(await this.api.book(id, this.month.from, this.month.to));
    } catch (failure) {
      this.bookError.set(this.errors.describe(failure));
    }
  }

  private async loadBank(id: string): Promise<void> {
    if (!this.canReconcile()) return;
    const [statements, reconciliations] = await Promise.all([this.api.statements(id).catch(() => []), this.api.reconciliations(id).catch(() => [])]);
    this.statements.set([...statements].sort((a, b) => b.toDate.localeCompare(a.toDate)));
    this.reconciliations.set([...reconciliations].sort((a, b) => b.date.localeCompare(a.date)));
  }

  protected setTab(tab: Tab): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'overview' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected openLine(sourceType: string, sourceId: string | null | undefined): void {
    const route = this.sourceRoute(sourceType, sourceId);
    if (route) void this.router.navigateByUrl(route);
  }

  /** A movement's document, when it is one of this module's. */
  protected sourceRoute(sourceType: string, sourceId: string | null | undefined): string | null {
    if (!sourceId) return null;
    const routes: Record<string, [string, string]> = {
      'tr.receipt': ['/treasury/receipts/', 'tr.receipts.view'],
      'tr.payment': ['/treasury/payments/', 'tr.payments.view'],
      'tr.expense': ['/treasury/expenses/', 'tr.expenses.view'],
      'tr.transfer': ['/treasury/transfers/', 'tr.transfers.view'],
      'tr.custodySettlement': ['/treasury/custody-settlements/', 'tr.custody.view'],
      'tr.chequeIn': ['/treasury/cheques/incoming/', 'tr.cheques.view'],
      'tr.chequeOut': ['/treasury/cheques/outgoing/', 'tr.cheques.view'],
    };
    const route = routes[sourceType];
    return route && this.session.can(route[1], TREASURY_MODULE) ? route[0] + sourceId : null;
  }

  protected sourceName(sourceType: string): string {
    const key = `treasury.sources.${sourceType}`;
    return this.i18n.has(key) ? this.i18n.t(key) : this.types.name(sourceType);
  }

  // ---- Changes -----------------------------------------------------------------------------------

  private async setActive(isActive: boolean): Promise<void> {
    const a = this.account();
    if (!a || this.busy()) return;
    if (!isActive) {
      const ok = await this.confirm.ask({ titleKey: 'treasury.account.deactivateTitle', messageKey: 'treasury.account.deactivateText', params: { name: this.i18n.name(a) }, acceptKey: 'treasury.account.deactivate', danger: true });
      if (!ok) return;
    }
    this.busy.set(true);
    try {
      const saved = await this.api.updateAccount(a.id, {
        kind: a.kind,
        code: a.code,
        nameAr: a.nameAr,
        nameEn: a.nameEn,
        branchId: a.branchId,
        currencyCode: a.currencyCode,
        glAccountId: a.glAccountId,
        allowNegativeBalance: a.allowNegativeBalance,
        isActive,
        bankName: a.bankName,
        bankBranch: a.bankBranch,
        accountNumber: a.accountNumber,
        iban: a.iban,
        swiftCode: a.swiftCode,
        notes: a.notes,
        users: a.users,
        rowVersion: a.rowVersion,
      });
      this.account.set(saved);
      this.lookups.invalidate('treasury');
      this.notify.success(isActive ? 'treasury.account.activated' : 'treasury.account.deactivated', { name: this.i18n.name(saved) });
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(false);
    }
  }

  private async remove(): Promise<void> {
    const a = this.account();
    if (!a) return;
    const ok = await this.confirm.ask({ titleKey: 'treasury.account.deleteTitle', messageKey: 'treasury.account.deleteText', params: { name: this.i18n.name(a) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeAccount(a.id);
      this.lookups.invalidate('treasury');
      this.notify.success('treasury.account.deleted', { name: this.i18n.name(a) });
      await this.router.navigateByUrl('/treasury/accounts');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected openAddBook(): void {
    this.bookForm.reset({ firstNumber: '', leaves: 25, code: '', notes: '' });
    this.bookFormError.set(null);
    this.addingBook.set(true);
  }

  protected async addBook(): Promise<void> {
    const a = this.account();
    if (!a || this.busy()) return;
    if (this.bookForm.invalid) {
      this.bookForm.markAllAsTouched();
      return;
    }
    const v = this.bookForm.getRawValue();
    this.busy.set(true);
    this.bookFormError.set(null);
    try {
      const book = await this.api.addChequeBook(a.id, { firstNumber: v.firstNumber, leaves: v.leaves ?? 0, code: v.code.trim() || null, notes: v.notes.trim() || null });
      this.books.update((list) => [...list, book]);
      this.addingBook.set(false);
      this.notify.success('treasury.books.added', { code: book.code });
    } catch (failure) {
      this.bookFormError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  protected async toggleBook(book: ChequeBookDto): Promise<void> {
    try {
      const saved = await this.api.updateChequeBook(book.id, !book.isActive, book.notes);
      this.books.update((list) => list.map((b) => (b.id === saved.id ? saved : b)));
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected openReconcile(): void {
    this.reconcileForm.reset({ date: this.statements()[0]?.toDate ?? todayIso(), statementBalance: this.statements()[0]?.closingBalance ?? null, startDate: null, notes: '' });
    this.reconcileError.set(null);
    this.reconciling.set(true);
  }

  protected async reconcile(): Promise<void> {
    const a = this.account();
    if (!a || this.busy()) return;
    if (this.reconcileForm.invalid) {
      this.reconcileForm.markAllAsTouched();
      return;
    }
    const v = this.reconcileForm.getRawValue();
    this.busy.set(true);
    this.reconcileError.set(null);
    try {
      const created = await this.api.createReconciliation(a.id, { date: v.date, statementBalance: v.statementBalance, startDate: v.startDate, notes: v.notes.trim() || null });
      this.reconciling.set(false);
      await this.router.navigate(['/treasury/reconciliations', created.id]);
    } catch (failure) {
      this.reconcileError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }
}
