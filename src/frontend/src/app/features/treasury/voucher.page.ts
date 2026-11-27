import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { PartnerItemInfo, PartnerRole } from '../../core/api/api-partners.types';
import type { TaxCodeDto, TaxDocumentRequest } from '../../core/api/api-tax.types';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { ChequeBookDto, PaymentMethod, SaveVoucherRequest, TreasuryAccountDto, VoucherDto, VoucherPath } from '../../core/api/api-treasury.types';
import { Notify } from '../../core/errors/notify.service';
import { currencyDecimals, formatMoney } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { ApprovalHistory } from '../../shared/document/approval-history';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { CustomFields } from '../../shared/document/custom-fields';
import { DocumentActions } from '../../shared/document/document-actions';
import { DocumentLinks } from '../../shared/document/document-links';
import { DocumentPage } from '../../shared/document/document-page';
import { DocumentTotals, TaxTotal } from '../../shared/document/document-totals';
import { displayNumber } from '../../shared/document/lifecycle';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { LineCell, LineEditor } from '../../shared/lines/line-editor';
import type { LineChange, LineColumn } from '../../shared/lines/line-editor.types';
import { taxPreview } from '../../shared/lines/tax-preview';
import { Lookups } from '../../shared/lookups/lookups';
import { AccountPicker, CurrencyPicker, ExchangeRateField, PartnerPicker, TaxCodePicker, TreasuryAccountPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { StatusChip } from '../../shared/ui/chips';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { Field } from '../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import type { SelectOption } from '../../shared/ui/options';
import { MkRadioGroup } from '../../shared/ui/radio';
import { SaveBar } from '../../shared/ui/save-bar';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../shared/ui/state-switcher';
import { dirtyCounter } from '../../shared/util/loadable';
import { SourceLinks } from '../partners/source-links';
import { AllocationDialog, AllocationRequest, AllocationResult } from './allocation-dialog';
import { CHEQUE_TONES } from './cheque-model';
import { documentState, focusFirstError } from './document-state';
import { JournalEntries } from './journal-entries';
import { TREASURY_DOCUMENTS, TREASURY_MODULE } from './treasury.access';
import { TreasuryLookups } from './treasury-lookups';
import { CustodianPicker, ExpenseCategoryPicker } from './treasury-pickers';
import {
  ChequeForm,
  Counterpart,
  SourcePrefill,
  VAT_KINDS,
  VoucherLineForm,
  chequeCounterpartOk,
  chequeForm,
  chequeFromDto,
  counterpartsOf,
  defaultMethod,
  defaultSettlement,
  isPartner,
  limitExceeded,
  lineFigures,
  lineFromDto,
  methodsFor,
  needsAccountAmount,
  prefillFromSource,
  saveCheque,
  saveLine,
  sumAmounts,
  takesTax,
  taxByKey,
  voucherLineForm,
} from './voucher-model';

/**
 * A receipt voucher (RV), payment voucher (PV) or expense (EXP) on the shared document page. The header is the treasury
 * side (cash box or bank, method, currency and rate, cheques); the lines are the counterparts: a customer or a vendor
 * (settling the oldest documents, chosen ones, or an advance), a ledger account, an expense category (with tax) or an
 * employee's custody. Only a draft can be edited; saves carry the row version.
 */
@Component({
  selector: 'mk-voucher-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    AmountPipe,
    DigitsPipe,
    MoneyPipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    DocumentTotals,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    LineEditor,
    LineCell,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkRadioGroup,
    MkCheckbox,
    MkDatePicker,
    MkButton,
    Icon,
    StatusChip,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    TreasuryAccountPicker,
    PartnerPicker,
    AccountPicker,
    CurrencyPicker,
    ExchangeRateField,
    TaxCodePicker,
    ExpenseCategoryPicker,
    CustodianPicker,
    AllocationDialog,
    JournalEntries,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './voucher.page.html',
  styleUrl: './voucher.page.scss',
})
export class VoucherPage implements HasUnsavedChanges {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly treasury = inject(TreasuryLookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly prefs = inject(PreferencesService);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly sources = inject(SourceLinks);
  protected readonly chatter = viewChild<Chatter>('timeline');
  private readonly customFields = viewChild<CustomFields>('customFields');

  /** Route data: which voucher this is. */
  readonly voucherPath = input.required<VoucherPath>();
  readonly id = input<string | null>(null);
  /** Query parameters of a new voucher: who it is for, and the box or bank. */
  readonly partner = input<string | null>(null);
  readonly custodian = input<string | null>(null);
  readonly account = input<string | null>(null);
  /**
   * Query parameters of a voucher opened from another module's document (pay a bill, collect an invoice):
   * `/treasury/payments/new?partner=<id>&sourceType=<type>&sourceId=<id>` (the same for receipts). The partner's
   * line settles that document's open items for what is still open of them, in their currency.
   */
  readonly sourceType = input<string | null>(null);
  readonly sourceId = input<string | null>(null);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly VAT_KINDS = VAT_KINDS;
  protected readonly CHEQUE_TONES = CHEQUE_TONES;
  protected readonly config = computed(() => TREASURY_DOCUMENTS[this.voucherPath()]);
  protected readonly receipt = computed(() => this.voucherPath() === 'receipts');

  protected readonly lines = new FormArray<VoucherLineForm>([]);
  protected readonly cheques = new FormArray<ChequeForm>([]);
  protected readonly form = new FormGroup({
    documentDate: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    treasuryAccountId: new FormControl<string | null>(null, [Validators.required]),
    method: new FormControl<PaymentMethod>('Cash', { nonNullable: true }),
    branchId: new FormControl<string | null>(null),
    currencyCode: new FormControl<string | null>(null),
    exchangeRate: new FormControl<number | null>(1, [Validators.min(0)]),
    accountAmount: new FormControl<number | null>(null, [Validators.min(0)]),
    partyName: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    reference: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(2000)] }),
    lines: this.lines,
    cheques: this.cheques,
  });
  protected readonly dirty = dirtyCounter(this.form);
  /** Bumped on every change of the form, so what depends on it re-reads. */
  private readonly tick = signal(0);
  private leaving = false;

  protected readonly state = documentState<VoucherDto>({
    id: computed(() => this.id()),
    type: () => this.config().type,
    resource: () => this.config().resource,
    load: (id) => this.api.voucher(this.voucherPath(), id),
    apply: (doc) => this.apply(doc),
    startNew: () => this.startNew(),
    newTitle: () => this.i18n.t(`treasury.voucher.new.${this.voucherPath()}`),
  });

  // ---- The header ------------------------------------------------------------------------------

  protected readonly chosenAccount = signal<TreasuryAccountDto | null>(null);
  protected readonly books = signal<ChequeBookDto[]>([]);
  private readonly value = computed(() => (this.tick(), this.form.getRawValue()));
  protected readonly company = computed(() => {
    const account = this.chosenAccount();
    const id = this.state.doc()?.companyId ?? account?.companyId;
    return this.branches.companies().find((c) => c.id === id) ?? this.branches.company();
  });
  protected readonly base = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly currency = computed(() => this.value().currencyCode ?? this.chosenAccount()?.currencyCode ?? this.base());
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly accountCurrency = computed(() => this.state.doc()?.accountCurrencyCode ?? this.chosenAccount()?.currencyCode ?? null);
  protected readonly method = computed(() => this.value().method);
  protected readonly foreign = computed(() => this.currency() !== this.base());
  protected readonly asksAccountAmount = computed(() => this.method() !== 'Cheque' && needsAccountAmount(this.currency(), this.accountCurrency(), this.base()));
  protected readonly methods = computed(() => {
    const allowed = methodsFor(this.voucherPath(), this.chosenAccount()?.kind ?? null);
    const current = this.method();
    return (allowed.includes(current) ? allowed : [...allowed, current]).map((value) => ({ value, label: this.i18n.t(`treasury.methods.${value}`) }));
  });
  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches
      .activeBranches()
      .filter((b) => !this.company() || b.companyId === this.company()!.id)
      .map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' as const })),
  );
  protected readonly limitHint = computed(() => {
    const account = this.chosenAccount();
    if (this.receipt() || !this.state.editable() || !account || account.paymentLimit === null || account.paymentLimit === undefined) return null;
    return this.i18n.t('treasury.voucher.limitHint', { limit: formatMoney(account.paymentLimit, account.currencyCode, this.prefs.locale(), this.prefs.digitStyle()) });
  });
  protected readonly overLimit = computed(() => (this.receipt() || !this.state.editable() ? null : limitExceeded(this.chosenAccount(), this.currency(), this.sums().total)));

  // ---- The lines -------------------------------------------------------------------------------

  protected readonly context = computed(() => ({ companyId: this.company()?.id ?? null, country: this.company()?.country ?? null, currency: this.currency(), date: this.value().documentDate }));
  protected readonly newLine = () => voucherLineForm(this.nextKind());
  protected readonly copyLine = (line: VoucherLineForm) => {
    const v = line.getRawValue();
    return voucherLineForm(v.kind, { ...v, id: null, settlement: defaultSettlement(v.kind) });
  };
  protected readonly blankLine = (line: VoucherLineForm) => !line.controls.counterpartId.value && !line.controls.amount.value;
  private readonly kinds = computed<SelectOption<Counterpart>[]>(() => counterpartsOf(this.voucherPath()).map((value) => ({ value, label: this.i18n.t(`treasury.counterparts.${value}`) })));
  protected readonly showTax = computed(() => this.voucherPath() === 'expenses' || this.value().lines.some((l) => takesTax(l.kind)));
  protected readonly showSettlement = computed(() => this.value().lines.some((l) => isPartner(l.kind)));
  protected readonly columns = computed<LineColumn<VoucherLineForm>[]>(() => {
    const columns: LineColumn<VoucherLineForm>[] = [];
    if (this.voucherPath() !== 'expenses') columns.push({ field: 'kind', headerKey: 'treasury.voucher.kind', kind: 'select', width: '132px', options: this.kinds() });
    columns.push({ field: 'counterpartId', headerKey: this.voucherPath() === 'expenses' ? 'treasury.counterparts.Expense' : 'treasury.voucher.counterpart', kind: 'custom', width: '230px', mobile: 'main' });
    columns.push({ field: 'description', headerKey: 'lines.description', kind: 'text' });
    if (this.showTax()) {
      columns.push({ field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '150px', readonly: (line) => !takesTax(line.controls.kind.value) });
      columns.push({ field: 'taxCodeId', headerKey: 'lines.tax', kind: 'custom', width: '130px', readonly: (line) => !takesTax(line.controls.kind.value) });
    }
    columns.push({ field: 'amount', headerKey: 'treasury.voucher.amount', kind: 'money', width: '130px', min: 0 });
    if (this.showTax()) {
      columns.push({ field: 'includesTax', headerKey: 'treasury.voucher.includesTax', kind: 'custom', width: '92px', readonly: (line) => !line.controls.taxCodeId.value });
      columns.push({ field: 'taxAmount', headerKey: 'treasury.voucher.taxAmount', kind: 'custom', width: '116px', readonly: (line) => !line.controls.taxCodeId.value });
      columns.push({ field: 'total', headerKey: 'totals.total', kind: 'computed', format: 'money', width: '124px', total: true, value: (line, index) => this.figures(line, index).total });
    }
    if (this.showSettlement()) columns.push({ field: 'settlement', headerKey: 'treasury.voucher.settles', kind: 'custom', width: '190px' });
    return columns;
  });

  /** The tax engine answers for the lines whose amounts include the tax and for those before it, apart. */
  private readonly taxExclusive = taxPreview(computed(() => this.taxRequest(false)));
  private readonly taxInclusive = taxPreview(computed(() => this.taxRequest(true)));
  private readonly engineTax = computed(() => taxByKey(this.taxExclusive.result(), this.taxInclusive.result()));
  private readonly taxCodes = signal<TaxCodeDto[]>([]);

  protected readonly sums = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) {
      const net = sumAmounts(doc.lines, this.decimals());
      return { net, tax: sumAmounts([{ amount: doc.amount }, { amount: -net }], this.decimals()), total: doc.amount };
    }
    const figures = this.value().lines.map((l, i) => lineFigures(l, this.engineTax().get(String(i)) ?? null, this.decimals()));
    return {
      net: sumAmounts(figures.map((f) => ({ amount: f.net })), this.decimals()),
      tax: sumAmounts(figures.map((f) => ({ amount: f.tax })), this.decimals()),
      total: sumAmounts(figures.map((f) => ({ amount: f.total })), this.decimals()),
    };
  });
  protected readonly taxTotals = computed<TaxTotal[]>(() => {
    const doc = this.state.doc();
    const amounts = new Map<string, number>();
    const add = (codeId: string | null | undefined, amount: number) => codeId && amounts.set(codeId, (amounts.get(codeId) ?? 0) + amount);
    if (doc && !this.state.editable()) for (const l of doc.lines) add(l.taxCodeId, l.taxAmount);
    else this.value().lines.forEach((l, i) => add(l.taxCodeId, lineFigures(l, this.engineTax().get(String(i)) ?? null, this.decimals()).tax));
    return [...amounts.entries()].map(([id, amount]) => {
      const code = this.taxCodes().find((c) => c.id === id);
      return { code: code?.code ?? id, label: code ? this.i18n.name(code) : this.i18n.t('lines.tax'), amount };
    });
  });

  // ---- Cheques ---------------------------------------------------------------------------------

  protected readonly byCheque = computed(() => this.method() === 'Cheque');
  protected readonly newCheque = () => {
    const left = this.chequeDifference();
    const company = this.receipt() ? '' : this.form.controls.partyName.value;
    return chequeForm(this.voucherPath(), { dueDate: this.form.controls.documentDate.value, amount: left > 0 ? left : null, payee: company, drawer: this.receipt() ? this.form.controls.partyName.value : '' });
  };
  protected readonly chequeTotal = computed(() => sumAmounts(this.value().cheques, this.decimals()));
  protected readonly chequeDifference = computed(() => sumAmounts([{ amount: this.sums().total }, { amount: -this.chequeTotal() }], this.decimals()));
  protected readonly bookOptions = computed<SelectOption<string>[]>(() =>
    this.books()
      .filter((b) => b.isActive && b.nextNumber)
      .map((b) => ({ value: b.id, label: b.code, hint: b.nextNumber ?? undefined })),
  );
  protected readonly chequeColumns = computed<LineColumn<ChequeForm>[]>(() => {
    const posted = this.state.status() === 'Posted' || this.state.status() === 'Cancelled';
    const columns: LineColumn<ChequeForm>[] = [];
    if (!this.receipt()) columns.push({ field: 'chequeBookId', headerKey: 'treasury.cheques.book', kind: 'select', width: '150px', options: this.bookOptions() });
    columns.push({ field: 'number', headerKey: 'treasury.cheques.number', kind: 'text', width: '140px', mobile: 'main' });
    columns.push({ field: 'dueDate', headerKey: 'treasury.cheques.dueDate', kind: 'custom', width: '160px' });
    columns.push({ field: 'amount', headerKey: 'treasury.voucher.amount', kind: 'money', width: '130px', min: 0, total: true });
    if (this.receipt()) {
      columns.push({ field: 'bankName', headerKey: 'treasury.cheques.bank', kind: 'text', width: '160px' });
      columns.push({ field: 'drawer', headerKey: 'treasury.cheques.drawer', kind: 'text' });
      columns.push({ field: 'endorsement', headerKey: 'treasury.cheques.endorsement', kind: 'text' });
    } else {
      columns.push({ field: 'payee', headerKey: 'treasury.cheques.payee', kind: 'text' });
    }
    if (posted) columns.push({ field: 'status', headerKey: 'common.status', kind: 'custom', width: '150px' });
    return columns;
  });

  // ---- Allocation ------------------------------------------------------------------------------

  protected readonly allocating = signal(false);
  protected readonly allocation = signal<AllocationRequest | null>(null);
  private allocationLine: VoucherLineForm | null = null;

  // ---- Opened from a document --------------------------------------------------------------------

  /** What the link from a document found: settled, on payment hold, or not open. */
  protected readonly prefill = signal<SourcePrefill | null>(null);
  /** The document's currency is the voucher's, whatever box or bank is chosen. */
  private sourceCurrency: string | null = null;
  private prefillRun = 0;

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    void this.sources.load();
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      const country = this.company()?.country;
      untracked(() => void this.lookups.taxCodes(country).then((list) => this.taxCodes.set(list), () => undefined));
    });
    // A new voucher takes the branch the user works in, and the box or bank of the address.
    effect(() => {
      const branch = this.branches.branch();
      if (branch && untracked(() => this.state.isNew() && !this.form.controls.branchId.value)) {
        untracked(() => {
          this.form.controls.branchId.setValue(branch.id);
          this.dirty.markPristine();
        });
      }
    });
  }

  hasUnsavedChanges(): boolean {
    return !this.leaving && this.state.editable() && this.dirty.count() > 0;
  }

  private nextKind(): Counterpart {
    const last = this.lines.at(-1)?.controls.kind.value;
    return last ?? counterpartsOf(this.voucherPath())[0];
  }

  // ---- Load ------------------------------------------------------------------------------------

  private startNew(): void {
    this.leaving = false;
    this.chosenAccount.set(null);
    this.lines.clear({ emitEvent: false });
    this.cheques.clear({ emitEvent: false });
    const partner = this.partner();
    const custodian = this.custodian();
    const kind: Counterpart = custodian ? 'Custody' : counterpartsOf(this.voucherPath())[0];
    this.lines.push(voucherLineForm(kind, { counterpartId: custodian ?? (isPartner(kind) ? partner : null) }), { emitEvent: false });
    this.form.reset({
      documentDate: todayIso(),
      treasuryAccountId: this.account(),
      method: 'Cash',
      branchId: this.branches.branch()?.id ?? null,
      currencyCode: null,
      exchangeRate: 1,
      accountAmount: null,
      partyName: '',
      description: '',
      reference: '',
      notes: '',
    });
    // reset() above cleared the line: give it back its counterpart.
    this.lines.at(0).reset({ ...voucherLineForm(kind, { counterpartId: custodian ?? (isPartner(kind) ? partner : null) }).getRawValue() });
    this.form.enable({ emitEvent: false });
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
    if (this.account()) void this.resolveAccount(this.account()!, true);
    this.prefill.set(null);
    this.sourceCurrency = null;
    const path = this.voucherPath();
    if (partner && isPartner(kind) && this.sourceType() && this.sourceId() && path !== 'expenses') void this.prefillFromSource(path, partner, kind);
  }

  /** Settles the linked document on the partner's line; the result is the voucher's starting point (not a change). */
  private async prefillFromSource(path: 'receipts' | 'payments', partner: string, role: PartnerRole): Promise<void> {
    const run = ++this.prefillRun;
    let items: PartnerItemInfo[] = [];
    try {
      // The company in view, or (before the organisation has loaded, or without access to it) the user's boxes' company.
      const companyId = this.branches.company()?.id ?? (await this.lookups.treasuryAccounts(null))[0]?.companyId;
      if (companyId) items = await this.api.voucherOpenItems(path, companyId, partner, role, null);
    } catch {
      items = [];
    }
    if (run !== this.prefillRun || !this.state.isNew() || this.dirty.count() > 0) return;
    const result = prefillFromSource(items, this.sourceType()!, this.sourceId()!, currencyDecimals(items[0]?.currencyCode ?? this.base()));
    this.prefill.set(result);
    const line = this.lines.at(0);
    if (!line) return;
    if (result.currency) {
      this.sourceCurrency = result.currency;
      this.form.controls.currencyCode.setValue(result.currency);
    }
    if (result.settlement) {
      line.controls.amount.setValue(result.amount);
      line.controls.settlement.setValue(result.settlement);
    } else {
      line.controls.settlement.setValue({ mode: 'none', allocations: [] });
    }
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  private apply(doc: VoucherDto): void {
    this.leaving = false;
    this.lines.clear({ emitEvent: false });
    for (const l of doc.lines) {
      const values = lineFromDto(l);
      this.lines.push(voucherLineForm(values.kind, values), { emitEvent: false });
    }
    this.cheques.clear({ emitEvent: false });
    for (const c of doc.cheques) this.cheques.push(chequeForm(this.voucherPath(), chequeFromDto(c)), { emitEvent: false });
    this.form.patchValue({
      documentDate: doc.documentDate,
      treasuryAccountId: doc.treasuryAccountId,
      method: doc.method,
      branchId: doc.branchId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      accountAmount: needsAccountAmount(doc.currencyCode, doc.accountCurrencyCode, this.branches.companies().find((c) => c.id === doc.companyId)?.baseCurrency ?? null) ? doc.accountAmount : null,
      partyName: doc.partyName ?? '',
      description: doc.description ?? '',
      reference: doc.reference ?? '',
      notes: doc.notes ?? '',
    });
    if (doc.status === 'Draft' && this.session.can(`${this.config().resource}.edit`, TREASURY_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
    void this.resolveAccount(doc.treasuryAccountId, false);
  }

  private async resolveAccount(id: string, fill: boolean): Promise<void> {
    try {
      const account = (await this.lookups.treasuryAccounts(this.branches.company()?.id)).find((a) => a.id === id) ?? (await this.api.account(id));
      this.useAccount(account, fill);
      if (fill) this.dirty.markPristine();
    } catch {
      this.chosenAccount.set(null);
    }
  }

  // ---- Changes ---------------------------------------------------------------------------------

  /** A box or bank was chosen: its currency, its usual method and its cheque books. */
  protected pickAccount(account: TreasuryAccountDto | null): void {
    if (account) this.useAccount(account, true);
    else this.chosenAccount.set(null);
  }

  private useAccount(account: TreasuryAccountDto, fill: boolean): void {
    this.chosenAccount.set(account);
    if (fill) {
      const { currencyCode, method, branchId } = this.form.controls;
      currencyCode.setValue(this.sourceCurrency ?? account.currencyCode);
      const allowed = methodsFor(this.voucherPath(), account.kind);
      if (!allowed.includes(method.value) || !method.dirty) method.setValue(defaultMethod(account.kind));
      if (!branchId.dirty && this.branches.activeBranches().some((b) => b.id === account.branchId)) branchId.setValue(account.branchId);
    }
    if (!this.receipt() && account.kind === 'BankAccount') void this.treasury.chequeBooks(account.id).then((books) => this.books.set(books), () => this.books.set([]));
    else this.books.set([]);
  }

  protected setMethod(method: PaymentMethod): void {
    if (method === 'Cheque' && this.cheques.length === 0 && this.state.editable()) this.cheques.push(this.newCheque());
    if (method !== 'Cheque') this.cheques.clear();
  }

  protected onCell(change: LineChange<VoucherLineForm>): void {
    const { controls } = change.line;
    switch (change.field) {
      case 'kind':
        controls.counterpartId.setValue(null);
        controls.taxCodeId.setValue(null);
        controls.includesTax.setValue(false);
        controls.costCenterId.setValue(null);
        controls.settlement.setValue(defaultSettlement(change.value as Counterpart));
        break;
      case 'counterpartId':
        controls.settlement.setValue(defaultSettlement(controls.kind.value));
        break;
      case 'amount':
      case 'taxCodeId':
      case 'includesTax':
        // The tax that was given (or saved) belonged to the old amount.
        if (controls.taxAmount.value !== null) controls.taxAmount.setValue(null);
        break;
    }
  }

  private taxRequest(includes: boolean): TaxDocumentRequest | null {
    const v = this.value();
    const company = this.company();
    if (!company || !this.state.editable()) return null;
    const lines = v.lines.flatMap((l, i) =>
      takesTax(l.kind) && l.taxCodeId && (l.amount ?? 0) > 0 && l.includesTax === includes
        ? [{ key: String(i), unitPrice: l.amount ?? 0, taxCodeIds: [l.taxCodeId], supply: l.kind === 'Expense' ? ('Services' as const) : null }]
        : [],
    );
    if (!lines.length) return null;
    return {
      companyId: company.id,
      branchId: v.branchId,
      date: v.documentDate,
      direction: this.receipt() ? 'Output' : 'Input',
      currencyCode: this.currency(),
      pricesIncludeTax: includes,
      useCompanyDefaultCategory: false,
      applyWithholding: false,
      checkOverridePermission: false,
      lines,
    };
  }

  protected figures(line: VoucherLineForm, index: number) {
    const doc = this.state.doc();
    const engine = this.engineTax().get(String(index)) ?? (doc && !this.state.editable() ? (doc.lines[index]?.taxAmount ?? null) : null);
    return lineFigures(line.getRawValue(), engine, this.decimals());
  }

  protected ctl<T = unknown>(line: FormGroup, field: string): FormControl<T> {
    return line.get(field) as FormControl<T>;
  }

  protected kindOf(line: FormGroup): Counterpart {
    return this.ctl<Counterpart>(line, 'kind').value;
  }

  protected roleOf(line: FormGroup): 'Customer' | 'Vendor' {
    return this.kindOf(line) === 'Vendor' ? 'Vendor' : 'Customer';
  }

  /** The tax a line shows: the one given, else the engine's. */
  protected taxShown(line: FormGroup, index: number): number {
    return this.ctl<number | null>(line, 'taxAmount').value ?? this.figures(this.asLine(line), index).tax;
  }

  protected asLine(line: FormGroup): VoucherLineForm {
    return line as VoucherLineForm;
  }

  /** "Oldest first", "INV-A 800 · INV-B 300", "Advance"… */
  protected settlementText(line: FormGroup): string {
    const v = this.asLine(line).getRawValue();
    if (!isPartner(v.kind)) return '';
    const { mode, allocations } = v.settlement;
    if (mode !== 'manual') return this.i18n.t(`treasury.allocate.short.${mode}`);
    if (allocations.length === 1) return allocations[0].number ?? this.i18n.t('treasury.allocate.short.manual', { count: 1 });
    return this.i18n.t('treasury.allocate.short.manual', { count: allocations.length });
  }

  protected overAllocated(line: FormGroup): boolean {
    const v = this.asLine(line).getRawValue();
    return v.settlement.mode === 'manual' && sumAmounts(v.settlement.allocations, this.decimals()) > (v.amount ?? 0);
  }

  protected allocate(line: FormGroup): void {
    const path = this.voucherPath();
    const company = this.company();
    if (path === 'expenses' || !company) return;
    this.allocationLine = this.asLine(line);
    this.allocation.set({ path, companyId: company.id, currency: this.currency(), line: this.allocationLine.getRawValue() });
    this.allocating.set(true);
  }

  protected allocated(result: AllocationResult): void {
    const line = this.allocationLine;
    if (!line) return;
    if ((line.controls.amount.value ?? 0) !== result.amount) line.controls.amount.setValue(result.amount);
    line.controls.settlement.setValue(result.settlement);
    line.markAsDirty();
    if (result.advance > 0) {
      const v = line.getRawValue();
      const index = this.lines.controls.indexOf(line);
      this.lines.insert(index + 1, voucherLineForm(v.kind, { counterpartId: v.counterpartId, description: v.description, amount: result.advance, settlement: { mode: 'advance', allocations: [] } }));
    }
    this.lines.markAsDirty();
  }

  /** Any of the lines' documents chosen for another currency, partner or amount no longer fits. */
  protected setCurrency(): void {
    for (const line of this.lines.controls) {
      if (line.controls.settlement.value.mode === 'manual') line.controls.settlement.setValue(defaultSettlement(line.controls.kind.value));
    }
  }

  // ---- Save ------------------------------------------------------------------------------------

  private pruneBlank(): void {
    for (let i = this.lines.length - 1; i >= 0 && this.lines.length > 1; i--) {
      if (this.blankLine(this.lines.at(i))) this.lines.removeAt(i);
    }
  }

  private body(): SaveVoucherRequest {
    const v = this.form.getRawValue();
    const path = this.voucherPath();
    return {
      documentDate: v.documentDate,
      treasuryAccountId: v.treasuryAccountId ?? '',
      method: v.method,
      branchId: v.branchId,
      currencyCode: this.currency(),
      exchangeRate: this.foreign() ? v.exchangeRate : null,
      accountAmount: this.asksAccountAmount() ? v.accountAmount : null,
      partyName: v.partyName.trim() || null,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      lines: v.lines.map(saveLine),
      cheques: v.method === 'Cheque' ? v.cheques.map((c) => saveCheque(path, c)) : null,
      rowVersion: this.state.doc()?.rowVersion ?? null,
    };
  }

  /** What the browser can already tell is wrong, in words; null when the voucher can be sent. */
  private problem(): string | null {
    if (this.lines.length === 0 || this.lines.controls.every((l) => this.blankLine(l))) return this.i18n.t('treasury.voucher.needLines');
    if (this.lines.controls.some((l) => this.overAllocated(l))) return this.i18n.t('treasury.voucher.overAllocated');
    if (this.byCheque()) {
      if (this.cheques.length === 0) return this.i18n.t('treasury.errors.TR_CHEQUES_REQUIRED');
      if (!chequeCounterpartOk(this.lines.getRawValue())) return this.i18n.t('treasury.errors.TR_CHEQUE_COUNTERPART');
      if (this.chequeDifference() !== 0 && this.engineSettled()) return this.i18n.t('treasury.errors.TR_CHEQUE_TOTAL');
    }
    return null;
  }

  /** The tax engine has answered for the lines as they are (cheques are compared with the total, tax included). */
  private engineSettled(): boolean {
    return !this.taxExclusive.loading() && !this.taxInclusive.loading();
  }

  protected async save(): Promise<boolean> {
    if (!this.state.editable()) return true;
    this.pruneBlank();
    const fieldsOk = this.customFields()?.validate() ?? true;
    const problem = this.problem();
    if (this.form.invalid || !fieldsOk || problem) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.state.invalid(problem ?? this.i18n.t('errors.VALIDATION_FAILED'));
      focusFirstError('mk-voucher-page');
      return false;
    }
    const current = this.state.doc();
    const path = this.voucherPath();
    const saved = await this.state.save(this.form, () => (current ? this.api.updateVoucher(path, current.id, this.body()) : this.api.createVoucher(path, this.body())));
    if (!saved) {
      focusFirstError('mk-voucher-page');
      return false;
    }
    const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
    if (!current) {
      this.leaving = true;
      this.notify.success('treasury.documents.created', { number: displayNumber(saved) });
      await this.router.navigate([this.config().url, saved.id], { replaceUrl: true });
    } else {
      this.state.doc.set(saved);
      this.apply(saved);
      if (fields) this.notify.success('treasury.documents.saved', { number: displayNumber(saved) });
    }
    return fields;
  }

  /** Submit and Post save pending edits first. */
  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.state.editable() || this.dirty.count() === 0) return true;
    return this.save();
  };

  protected discard(): void {
    this.state.saveError.set(null);
    const doc = this.state.doc();
    if (doc) this.apply(doc);
    else this.startNew();
  }

  protected async afterLifecycle(): Promise<void> {
    this.lookups.invalidate('treasury');
    await this.state.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    this.leaving = true;
    void this.router.navigateByUrl(this.config().url);
  }

  protected chequeRow(index: number) {
    return this.state.doc()?.cheques[index] ?? null;
  }

  protected chequeLink(index: number): string[] | null {
    const cheque = this.chequeRow(index);
    if (!cheque?.chequeId || !this.session.can('tr.cheques.view', TREASURY_MODULE)) return null;
    return ['/treasury/cheques', this.receipt() ? 'incoming' : 'outgoing', cheque.chequeId];
  }
}
