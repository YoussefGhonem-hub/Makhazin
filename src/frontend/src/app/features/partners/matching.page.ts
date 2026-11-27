import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { PartnersApi } from '../../core/api/api-partners';
import type { PartnerDto, PartnerItemInfo, PartnerRole } from '../../core/api/api-partners.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { currencyDecimals, formatDate } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Badge } from '../../shared/ui/chips';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { EmptyState } from '../../shared/ui/empty-state';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import type { SelectOption } from '../../shared/ui/options';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { EntryDrawer } from './entry-drawer';
import { Picks, allocationsOf, currenciesOf, earliestDate, matchOldestFirst, matchTotals, proposeFor, sides, sumPicks } from './matching-math';
import { daysOverdue, isDue } from './partner-model';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';

/**
 * Matching (`/partners/:id/matching`): the open debits of a partner beside the open credits, in one currency. Choosing
 * an item proposes what is missing on the other side; any amount up to what is open can be typed, one to many or many
 * to many. "Settle oldest first" fills both sides the way the server does; the match is saved when they are equal.
 * Items on payment hold cannot be matched until the hold is released.
 */
@Component({
  selector: 'mk-matching-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    NamePipe,
    DatePipe,
    DigitsPipe,
    MoneyPipe,
    Page,
    Field,
    MkButton,
    MkCheckbox,
    MkDatePicker,
    MkInput,
    MkNumberInput,
    MkRadioGroup,
    MkSelect,
    Badge,
    Icon,
    EmptyState,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    EntryDrawer,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './matching.page.html',
  styleUrl: './matching.page.scss',
})
export class MatchingPage implements HasUnsavedChanges {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);

  readonly id = input.required<string>();
  /** Query parameter: the ledger (`Customer` or `Vendor`). */
  readonly role = input<string | null>(null);

  protected readonly partner = signal<PartnerDto | null>(null);
  protected readonly items = signal<PartnerItemInfo[] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.partner() && this.items() ? 'content' : 'loading'));

  protected readonly ledger = computed<PartnerRole>(() => {
    const p = this.partner();
    const wanted = this.role() === 'Vendor' ? 'Vendor' : this.role() === 'Customer' ? 'Customer' : null;
    if (wanted === 'Vendor' && p?.isVendor) return 'Vendor';
    if (wanted === 'Customer' && p?.isCustomer) return 'Customer';
    return p?.isCustomer ? 'Customer' : 'Vendor';
  });
  protected readonly roleOptions = computed(() => (['Customer', 'Vendor'] as const).map((value) => ({ value, label: this.i18n.t(`partners.ledgers.${value}`) })));
  protected readonly canMatch = computed(() => this.session.can(perm(PARTNERS.settlements, 'create'), PARTNERS_MODULE));

  protected readonly currencies = computed(() => currenciesOf(this.items() ?? []));
  private readonly chosenCurrency = signal<string | null>(null);
  protected readonly currency = computed(() => {
    const chosen = this.chosenCurrency();
    return chosen && this.currencies().includes(chosen) ? chosen : (this.currencies()[0] ?? this.branches.company()?.baseCurrency ?? 'EGP');
  });
  protected readonly currencyOptions = computed<SelectOption<string>[]>(() => this.currencies().map((value) => ({ value, label: value })));
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly sides = computed(() => sides(this.items() ?? [], this.currency()));
  /** The bills or invoices lead: debits for a customer, credits for a vendor. */
  protected readonly panels = computed(() => {
    const { debits, credits } = this.sides();
    const list = [
      { key: 'debit', items: debits, titleKey: `partners.matching.debits.${this.ledger()}` },
      { key: 'credit', items: credits, titleKey: `partners.matching.credits.${this.ledger()}` },
    ];
    return this.ledger() === 'Customer' ? list : list.reverse();
  });

  protected readonly picks = signal<Picks>({});
  protected readonly totals = computed(() => matchTotals(this.sides().debits, this.sides().credits, this.picks(), this.decimals()));
  protected readonly anyPick = computed(() => Object.values(this.picks()).some((v) => v > 0));
  protected readonly earliest = computed(() => earliestDate(this.items() ?? [], this.picks()));

  protected readonly form = new FormGroup({
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly drawerOpen = signal(false);
  protected readonly drawerEntry = signal<string | null>(null);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const partner = this.partner();
      const company = this.branches.company();
      const role = this.ledger();
      if (partner && company) untracked(() => void this.loadItems(partner.id, company.id, role));
    });
    effect(() => {
      this.currency();
      untracked(() => this.picks.set({}));
    });
  }

  hasUnsavedChanges(): boolean {
    return this.anyPick() && !this.saving();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.partner.set(await this.api.partner(this.id()));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private async loadItems(id: string, companyId: string, role: PartnerRole): Promise<void> {
    this.loadError.set(null);
    try {
      this.items.set(await this.api.openItems(id, companyId, role));
      this.picks.set({});
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected reload(): void {
    const partner = this.partner();
    const company = this.branches.company();
    if (partner && company) void this.loadItems(partner.id, company.id, this.ledger());
  }

  protected setRole(role: PartnerRole): void {
    void this.router.navigate([], { queryParams: { role }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected setCurrency(currency: string | null): void {
    this.chosenCurrency.set(currency);
  }

  // ---- Choosing -------------------------------------------------------------------------------

  protected picked(item: PartnerItemInfo): boolean {
    return (this.picks()[item.id] ?? 0) > 0;
  }

  protected toggle(item: PartnerItemInfo, side: string, chosen: boolean): void {
    if (item.onHold) return;
    const { debits, credits } = this.sides();
    const own = sumPicks(side === 'debit' ? debits : credits, this.picks(), this.decimals());
    const other = sumPicks(side === 'debit' ? credits : debits, this.picks(), this.decimals());
    this.setPick(item, chosen ? proposeFor(item, own, other, this.decimals()) : 0);
  }

  protected setPick(item: PartnerItemInfo, amount: number | null): void {
    const open = Math.abs(item.remaining);
    const value = Math.min(Math.max(amount ?? 0, 0), open);
    this.saveError.set(null);
    this.picks.update((p) => ({ ...p, [item.id]: value }));
  }

  protected oldestFirst(): void {
    const { debits, credits } = this.sides();
    const picks = matchOldestFirst(debits, credits, this.decimals());
    this.picks.set(picks);
    this.saveError.set(null);
    if (!Object.keys(picks).length) this.notify.info('partners.matching.nothing');
  }

  protected clear(): void {
    this.picks.set({});
    this.saveError.set(null);
  }

  protected overdue(item: PartnerItemInfo): number {
    return isDue(item.role, item) ? daysOverdue(item.dueDate, todayIso()) : 0;
  }

  protected open(item: PartnerItemInfo): number {
    return Math.abs(item.remaining);
  }

  protected openEntry(item: PartnerItemInfo): void {
    this.drawerEntry.set(item.id);
    this.drawerOpen.set(true);
  }

  // ---- Save -----------------------------------------------------------------------------------

  protected async save(): Promise<void> {
    if (this.saving() || !this.totals().balanced || !this.canMatch()) return;
    const v = this.form.getRawValue();
    const earliest = this.earliest();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (earliest && v.date < earliest) {
      this.saveError.set(this.i18n.t('partners.matching.tooEarly', { date: formatDate(earliest, this.prefs.locale(), this.prefs.digitStyle()) }));
      return;
    }
    this.saving.set(true);
    this.saveError.set(null);
    try {
      const settlement = await this.api.settle({ date: v.date, allocations: allocationsOf(this.picks()), notes: v.notes.trim() || null });
      this.notify.success('partners.matching.done', { number: settlement.number });
      this.form.controls.notes.reset('');
      this.picks.set({});
      this.reload();
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
      // Someone may have matched or held one of the items in the meantime.
      this.reloadKeepingPicks();
    } finally {
      this.saving.set(false);
    }
  }

  private reloadKeepingPicks(): void {
    const partner = this.partner();
    const company = this.branches.company();
    if (!partner || !company) return;
    void this.api.openItems(partner.id, company.id, this.ledger()).then(
      (items) => {
        this.items.set(items);
        this.picks.update((picks) => Object.fromEntries(Object.entries(picks).flatMap(([id, amount]) => {
          const item = items.find((i) => i.id === id && !i.onHold);
          return item ? [[id, Math.min(amount, Math.abs(item.remaining))]] : [];
        })));
      },
      () => undefined,
    );
  }
}
