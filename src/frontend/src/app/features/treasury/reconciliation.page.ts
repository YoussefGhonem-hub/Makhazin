import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { MatchSuggestionDto, ReconciliationDto, ReconciliationLineDto, ReconciliationMatchDto, StatementEntryKind } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { currencyDecimals } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { AccountPicker, DimensionPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Badge, StatusChip } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { compatibleSuggestions, matchChoice } from './reconciliation-model';
import { TREASURY_MODULE } from './treasury.access';

const BOOK_ROUTES: Record<string, string> = {
  'tr.receipt': '/treasury/receipts/',
  'tr.payment': '/treasury/payments/',
  'tr.expense': '/treasury/expenses/',
  'tr.transfer': '/treasury/transfers/',
  'tr.custodySettlement': '/treasury/custody-settlements/',
  'tr.chequeIn': '/treasury/cheques/incoming/',
  'tr.chequeOut': '/treasury/cheques/outgoing/',
};

/**
 * Reconciling a bank account at a date (SPEC §8.4): the statement's lines against the bank's book. Suggestions (same
 * amount and reference, or amount within some days) are accepted all or some; other lines are matched by hand (the
 * two sides must add up the same); a line only the bank has (charges, interest) is booked from here. The difference
 * must be zero to close.
 */
@Component({
  selector: 'mk-reconciliation-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    DigitsPipe,
    MoneyPipe,
    Page,
    MkButton,
    MkCheckbox,
    MkRadioGroup,
    MkNumberInput,
    MkInput,
    Field,
    MkDialog,
    MkDialogFooter,
    Badge,
    StatusChip,
    Icon,
    TicketCard,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    AccountPicker,
    DimensionPicker,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation.page.html',
  styleUrl: './reconciliation.page.scss',
})
export class ReconciliationPage {
  private readonly api = inject(TreasuryApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly page = inject(PageService);
  protected readonly i18n = inject(I18n);

  readonly id = input.required<string>();

  protected readonly rec = signal<ReconciliationDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.rec() ? 'content' : 'loading'));
  protected readonly busy = signal(false);
  protected readonly open = computed(() => this.rec()?.status === 'Open');
  protected readonly currency = computed(() => this.rec()?.currencyCode ?? 'EGP');
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly canMatch = computed(() => this.open() && this.session.can('tr.reconciliation.create', TREASURY_MODULE));
  protected readonly canBook = computed(() => this.open() && this.session.can('tr.reconciliation.post', TREASURY_MODULE));
  protected readonly canClose = computed(() => this.open() && this.session.can('tr.reconciliation.approve', TREASURY_MODULE));
  protected readonly companyId = computed(() => this.branches.company()?.id ?? null);
  protected readonly title = computed(() => {
    const r = this.rec();
    return r ? this.i18n.t('treasury.reconciliation.titleOf', { bank: this.i18n.locale() === 'ar' ? r.accountNameAr : r.accountNameEn }) : null;
  });

  protected readonly statementOpen = computed(() => (this.rec()?.statementLines ?? []).filter((l) => !l.matchId));
  protected readonly bookOpen = computed(() => (this.rec()?.bookLines ?? []).filter((l) => !l.matchId));
  protected readonly matches = computed(() => this.rec()?.matches ?? []);

  // ---- Manual matching ---------------------------------------------------------------------------

  protected readonly pickedStatement = signal<ReadonlySet<string>>(new Set());
  protected readonly pickedBook = signal<ReadonlySet<string>>(new Set());
  protected readonly choice = computed(() =>
    matchChoice(
      this.statementOpen().filter((l) => this.pickedStatement().has(l.id)),
      this.bookOpen().filter((l) => this.pickedBook().has(l.id)),
      this.decimals(),
    ),
  );

  // ---- Suggestions -------------------------------------------------------------------------------

  protected readonly suggestions = signal<MatchSuggestionDto[] | null>(null);
  protected readonly pickedSuggestions = signal<ReadonlySet<number>>(new Set());
  protected readonly windowDays = signal<number | null>(null);
  protected readonly suggesting = signal(false);

  // ---- Booking a statement line ------------------------------------------------------------------

  protected readonly booking = signal(false);
  protected readonly bookingLine = signal<ReconciliationLineDto | null>(null);
  protected readonly entryError = signal<string | null>(null);
  protected readonly entryForm = new FormGroup({
    kind: new FormControl<StatementEntryKind>('BankCharges', { nonNullable: true }),
    accountId: new FormControl<string | null>(null),
    costCenterId: new FormControl<string | null>(null),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(300)] }),
  });
  protected readonly entryKinds = computed(() =>
    (['BankCharges', 'Interest', 'Account'] as const).map((value) => ({ value, label: this.i18n.t(`treasury.reconciliation.entryKinds.${value}`) })),
  );
  protected readonly entryKind = signal<StatementEntryKind>('BankCharges');

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const title = this.title();
      if (title) untracked(() => this.page.setTitle(title));
    });
    this.entryForm.controls.kind.valueChanges.subscribe((kind) => {
      this.entryKind.set(kind);
      this.entryForm.controls.accountId.setValidators(kind === 'Account' ? [Validators.required] : []);
      this.entryForm.controls.accountId.updateValueAndValidity({ emitEvent: false });
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.use(await this.api.reconciliation(this.id()));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private use(rec: ReconciliationDto): void {
    this.rec.set(rec);
    const statement = new Set(rec.statementLines.filter((l) => !l.matchId).map((l) => l.id));
    const book = new Set(rec.bookLines.filter((l) => !l.matchId).map((l) => l.id));
    this.pickedStatement.update((s) => new Set([...s].filter((id) => statement.has(id))));
    this.pickedBook.update((s) => new Set([...s].filter((id) => book.has(id))));
  }

  /** Runs a change and shows the reconciliation it gives back. */
  private async change(run: () => Promise<ReconciliationDto>, success?: { key: string; params?: Record<string, string | number> }): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    try {
      this.use(await run());
      if (success) this.notify.success(success.key, success.params);
      return true;
    } catch (failure) {
      this.notify.error(failure);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected toggle(side: 'statement' | 'book', id: string, on: boolean): void {
    const target = side === 'statement' ? this.pickedStatement : this.pickedBook;
    target.update((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  protected clearPicks(): void {
    this.pickedStatement.set(new Set());
    this.pickedBook.set(new Set());
  }

  protected async match(): Promise<void> {
    const r = this.rec();
    if (!r || !this.choice().balanced) return;
    const statement = [...this.pickedStatement()];
    const book = [...this.pickedBook()];
    if (await this.change(() => this.api.match(r.id, statement, book), { key: 'treasury.reconciliation.matchedDone' })) this.clearPicks();
  }

  protected async unmatch(match: ReconciliationMatchDto): Promise<void> {
    const r = this.rec();
    if (r) await this.change(() => this.api.unmatch(r.id, match.id));
  }

  protected async suggest(): Promise<void> {
    const r = this.rec();
    if (!r) return;
    this.suggesting.set(true);
    try {
      const list = await this.api.suggestions(r.id, this.windowDays());
      this.suggestions.set(list);
      const best = new Set(compatibleSuggestions(list));
      this.pickedSuggestions.set(new Set(list.flatMap((s, i) => (best.has(s) ? [i] : []))));
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.suggesting.set(false);
    }
  }

  protected toggleSuggestion(index: number, on: boolean): void {
    this.pickedSuggestions.update((s) => {
      const next = new Set(s);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });
  }

  protected async acceptSuggestions(all: boolean): Promise<void> {
    const r = this.rec();
    const list = this.suggestions();
    if (!r || !list) return;
    const pairs = all ? null : list.filter((_, i) => this.pickedSuggestions().has(i)).map((s) => ({ statementLineId: s.statementLineId, ledgerLineId: s.ledgerLineId }));
    if (pairs && !pairs.length) return;
    const before = r.matchedCount;
    if (await this.change(() => this.api.acceptSuggestions(r.id, pairs, this.windowDays()))) {
      const added = (this.rec()?.matchedCount ?? before) - before;
      if (added > 0) this.notify.success('treasury.reconciliation.accepted', { count: added });
      else this.notify.info('treasury.reconciliation.noneAccepted');
      this.suggestions.set(null);
    }
  }

  protected statementLine(id: string): ReconciliationLineDto | undefined {
    return this.rec()?.statementLines.find((l) => l.id === id);
  }

  protected bookLine(id: string): ReconciliationLineDto | undefined {
    return this.rec()?.bookLines.find((l) => l.id === id);
  }

  protected bookRoute(line: ReconciliationLineDto): string | null {
    if (!line.sourceType || !line.sourceId) return null;
    const base = BOOK_ROUTES[line.sourceType];
    return base ? base + line.sourceId : null;
  }

  protected startEntry(line: ReconciliationLineDto): void {
    this.bookingLine.set(line);
    const kind: StatementEntryKind = line.amount < 0 ? 'BankCharges' : 'Interest';
    this.entryForm.reset({ kind, accountId: null, costCenterId: null, description: line.description ?? '' });
    this.entryKind.set(kind);
    this.entryError.set(null);
    this.booking.set(true);
  }

  protected async book(): Promise<void> {
    const r = this.rec();
    const line = this.bookingLine();
    if (!r || !line || this.busy()) return;
    if (this.entryForm.invalid) {
      this.entryForm.markAllAsTouched();
      return;
    }
    const v = this.entryForm.getRawValue();
    this.busy.set(true);
    this.entryError.set(null);
    try {
      this.use(await this.api.statementEntry(r.id, line.id, { kind: v.kind, accountId: v.kind === 'Account' ? v.accountId : null, costCenterId: v.costCenterId, description: v.description.trim() || null }));
      this.booking.set(false);
      this.notify.success('treasury.reconciliation.bookedDone');
    } catch (failure) {
      this.entryError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  protected async close(): Promise<void> {
    const r = this.rec();
    if (!r) return;
    const ok = await this.confirm.ask({ titleKey: 'treasury.reconciliation.closeTitle', messageKey: 'treasury.reconciliation.closeText', params: { date: r.date }, acceptKey: 'treasury.reconciliation.close' });
    if (ok) await this.change(() => this.api.closeReconciliation(r.id), { key: 'treasury.reconciliation.closed' });
  }

  protected async remove(): Promise<void> {
    const r = this.rec();
    if (!r) return;
    const ok = await this.confirm.ask({ titleKey: 'treasury.reconciliation.deleteTitle', messageKey: 'treasury.reconciliation.deleteText', acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeReconciliation(r.id);
      this.notify.success('treasury.reconciliation.deleted');
      await this.router.navigate(['/treasury/accounts', r.bankAccountId], { queryParams: { tab: 'bank' } });
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }
}
