import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { TaxCodeDto, TaxDocumentRequest } from '../../core/api/api-tax.types';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { CustodianDto, CustodyDto, CustodySettlementDto, SaveCustodySettlementRequest } from '../../core/api/api-treasury.types';
import { Notify } from '../../core/errors/notify.service';
import { currencyDecimals } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { AmountPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { ApprovalHistory } from '../../shared/document/approval-history';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { DocumentActions } from '../../shared/document/document-actions';
import { DocumentLinks } from '../../shared/document/document-links';
import { DocumentPage } from '../../shared/document/document-page';
import { displayNumber } from '../../shared/document/lifecycle';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { LineCell, LineEditor } from '../../shared/lines/line-editor';
import type { LineChange, LineColumn } from '../../shared/lines/line-editor.types';
import { taxPreview } from '../../shared/lines/tax-preview';
import { Lookups } from '../../shared/lookups/lookups';
import { AccountPicker, CurrencyPicker, ExchangeRateField, TaxCodePicker, TreasuryAccountPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { MkCheckbox } from '../../shared/ui/checkbox';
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
import { TicketCard } from '../../shared/ui/ticket-card';
import { dirtyCounter } from '../../shared/util/loadable';
import { CustodyLineForm, blankCustodyLine, closeCustody, custodyLineForm, custodyLineFromDto, saveCustodyLine, settleCustody } from './custody-model';
import { documentState, focusFirstError } from './document-state';
import { JournalEntries } from './journal-entries';
import { TREASURY_DOCUMENTS, TREASURY_MODULE } from './treasury.access';
import { CustodianPicker, ExpenseCategoryPicker } from './treasury-pickers';
import { VAT_KINDS, lineFigures, sumAmounts, taxByKey } from './voucher-model';

const CONFIG = TREASURY_DOCUMENTS.custodySettlements;

/** What becomes of the custody left after the expenses. */
export type CustodyOutcomeMode = 'keep' | 'close' | 'manual';

/**
 * An employee's custody settled with the receipts they bring back (ADR 0008): the expenses (by category or account, with
 * the supplier, the invoice and its input VAT), then the custody kept open with what is left, closed (the unused cash
 * back to a box, or the employee paid what they spent above it), or with the amounts given by hand.
 */
@Component({
  selector: 'mk-custody-settlement-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    AmountPipe,
    MoneyPipe,
    CanDirective,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    ApprovalHistory,
    Attachments,
    Chatter,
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
    TicketCard,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    TreasuryAccountPicker,
    AccountPicker,
    CurrencyPicker,
    ExchangeRateField,
    TaxCodePicker,
    ExpenseCategoryPicker,
    CustodianPicker,
    JournalEntries,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './custody-settlement.page.html',
  styleUrls: ['./voucher.page.scss', './custody-settlement.page.scss'],
})
export class CustodySettlementPage implements HasUnsavedChanges {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly chatter = viewChild<Chatter>('timeline');

  readonly id = input<string | null>(null);
  /** Query parameter of a new settlement: whose custody. */
  readonly custodian = input<string | null>(null);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly VAT_KINDS = VAT_KINDS;

  protected readonly lines = new FormArray<CustodyLineForm>([]);
  protected readonly form = new FormGroup({
    documentDate: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    custodianId: new FormControl<string | null>(null, [Validators.required]),
    currencyCode: new FormControl<string | null>(null),
    exchangeRate: new FormControl<number | null>(1, [Validators.min(0)]),
    branchId: new FormControl<string | null>(null),
    outcome: new FormControl<CustodyOutcomeMode>('keep', { nonNullable: true }),
    returnedAmount: new FormControl<number | null>(null, [Validators.min(0)]),
    reimbursedAmount: new FormControl<number | null>(null, [Validators.min(0)]),
    treasuryAccountId: new FormControl<string | null>(null),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    reference: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(2000)] }),
    lines: this.lines,
  });
  protected readonly dirty = dirtyCounter(this.form);
  private readonly tick = signal(0);
  private leaving = false;

  protected readonly state = documentState<CustodySettlementDto>({
    id: computed(() => this.id()),
    type: () => CONFIG.type,
    resource: () => CONFIG.resource,
    load: (id) => this.api.custodySettlement(id),
    apply: (doc) => this.apply(doc),
    startNew: () => this.startNew(),
    newTitle: () => this.i18n.t('treasury.custody.newTitle'),
  });

  // ---- The header ------------------------------------------------------------------------------

  protected readonly person = signal<CustodianDto | null>(null);
  protected readonly custody = signal<CustodyDto | null>(null);
  private readonly value = computed(() => (this.tick(), this.form.getRawValue()));
  protected readonly company = computed(() => {
    const id = this.state.doc()?.companyId ?? this.person()?.companyId;
    return this.branches.companies().find((c) => c.id === id) ?? this.branches.company();
  });
  protected readonly base = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly currency = computed(() => this.value().currencyCode ?? this.base());
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly foreign = computed(() => this.currency() !== this.base());
  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches
      .activeBranches()
      .filter((b) => !this.company() || b.companyId === this.company()!.id)
      .map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' as const })),
  );
  protected readonly outcomes = computed(() =>
    (['keep', 'close', 'manual'] as const).map((value) => ({ value, label: this.i18n.t(`treasury.custody.outcomes.${value}`) })),
  );
  /** The custody open in this currency: now, or (once posted) before this settlement. */
  protected readonly open = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return doc.openBefore;
    return this.custody()?.balances.find((b) => b.currencyCode === this.currency())?.balance ?? 0;
  });
  protected readonly otherBalances = computed(() => (this.custody()?.balances ?? []).filter((b) => b.currencyCode !== this.currency() && b.balance !== 0));

  // ---- The lines -------------------------------------------------------------------------------

  protected readonly context = computed(() => ({ companyId: this.company()?.id ?? null, country: this.company()?.country ?? null, currency: this.currency(), date: this.value().documentDate }));
  protected readonly newLine = () => custodyLineForm();
  protected readonly copyLine = (line: CustodyLineForm) => custodyLineForm({ ...line.getRawValue(), id: null, invoiceNumber: '' });
  protected readonly blankLine = (line: CustodyLineForm) => blankCustodyLine(line.getRawValue());
  protected readonly columns = computed<LineColumn<CustodyLineForm>[]>(() => [
    { field: 'expenseCategoryId', headerKey: 'treasury.custody.category', kind: 'custom', width: '200px', mobile: 'main' },
    { field: 'accountId', headerKey: 'treasury.custody.account', kind: 'custom', width: '200px', readonly: (line) => !!line.controls.expenseCategoryId.value },
    { field: 'description', headerKey: 'lines.description', kind: 'text' },
    { field: 'supplierName', headerKey: 'treasury.custody.supplier', kind: 'text', width: '160px' },
    { field: 'invoiceNumber', headerKey: 'treasury.custody.invoice', kind: 'text', width: '120px' },
    { field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '150px' },
    { field: 'taxCodeId', headerKey: 'lines.tax', kind: 'custom', width: '130px' },
    { field: 'amount', headerKey: 'treasury.voucher.amount', kind: 'money', width: '130px', min: 0 },
    { field: 'includesTax', headerKey: 'treasury.voucher.includesTax', kind: 'custom', width: '92px', readonly: (line) => !line.controls.taxCodeId.value },
    { field: 'taxAmount', headerKey: 'treasury.voucher.taxAmount', kind: 'custom', width: '116px', readonly: (line) => !line.controls.taxCodeId.value },
    { field: 'total', headerKey: 'totals.total', kind: 'computed', format: 'money', width: '124px', total: true, value: (line, index) => this.figures(line, index).total },
  ]);

  private readonly taxExclusive = taxPreview(computed(() => this.taxRequest(false)));
  private readonly taxInclusive = taxPreview(computed(() => this.taxRequest(true)));
  private readonly engineTax = computed(() => taxByKey(this.taxExclusive.result(), this.taxInclusive.result()));
  private readonly taxCodes = signal<TaxCodeDto[]>([]);

  protected readonly expenses = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return doc.expensesTotal;
    return sumAmounts(this.value().lines.map((l, i) => ({ amount: lineFigures(l, this.engineTax().get(String(i)) ?? null, this.decimals()).total })), this.decimals());
  });
  protected readonly taxTotal = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return sumAmounts(doc.lines.map((l) => ({ amount: l.taxAmount })), this.decimals());
    return sumAmounts(this.value().lines.map((l, i) => ({ amount: lineFigures(l, this.engineTax().get(String(i)) ?? null, this.decimals()).tax })), this.decimals());
  });
  /** Returned and reimbursed, as the outcome works them out. */
  protected readonly cash = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return { returned: doc.returnedAmount, reimbursed: doc.reimbursedAmount };
    const v = this.value();
    if (v.outcome === 'close') return closeCustody(this.open(), this.expenses(), this.decimals());
    if (v.outcome === 'manual') return { returned: v.returnedAmount ?? 0, reimbursed: v.reimbursedAmount ?? 0 };
    return { returned: 0, reimbursed: 0 };
  });
  protected readonly outcome = computed(() => {
    const { returned, reimbursed } = this.cash();
    return settleCustody(this.open(), this.expenses(), returned, reimbursed, this.decimals());
  });
  /** The box the cash goes back to, or comes from. */
  protected readonly needsBox = computed(() => this.cash().returned > 0 || this.cash().reimbursed > 0);
  protected readonly boxPurpose = computed<'receive' | 'pay'>(() => (this.cash().reimbursed > 0 ? 'pay' : 'receive'));
  protected readonly problem = computed(() => {
    if (!this.state.editable() || !this.value().custodianId || this.expenses() === 0) return null;
    return this.outcome().problem;
  });

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      const country = this.company()?.country;
      untracked(() => void this.lookups.taxCodes(country).then((list) => this.taxCodes.set(list), () => undefined));
    });
  }

  hasUnsavedChanges(): boolean {
    return !this.leaving && this.state.editable() && this.dirty.count() > 0;
  }

  // ---- Load ------------------------------------------------------------------------------------

  private startNew(): void {
    this.leaving = false;
    this.lines.clear({ emitEvent: false });
    this.lines.push(custodyLineForm(), { emitEvent: false });
    this.form.reset({
      documentDate: todayIso(),
      custodianId: this.custodian(),
      currencyCode: null,
      exchangeRate: 1,
      branchId: null,
      outcome: 'keep',
      returnedAmount: null,
      reimbursedAmount: null,
      treasuryAccountId: null,
      description: '',
      reference: '',
      notes: '',
    });
    this.lines.at(0).reset(custodyLineForm().getRawValue());
    this.form.enable({ emitEvent: false });
    this.person.set(null);
    this.custody.set(null);
    if (this.custodian()) void this.loadCustody(this.custodian()!);
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  private apply(doc: CustodySettlementDto): void {
    this.leaving = false;
    this.lines.clear({ emitEvent: false });
    for (const l of doc.lines) this.lines.push(custodyLineForm(custodyLineFromDto(l)), { emitEvent: false });
    const closed = doc.openBefore - doc.custodyAmount === 0;
    this.form.patchValue({
      documentDate: doc.documentDate,
      custodianId: doc.custodianId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      branchId: doc.branchId,
      outcome: closed ? 'close' : doc.returnedAmount > 0 ? 'manual' : 'keep',
      returnedAmount: doc.returnedAmount || null,
      reimbursedAmount: doc.reimbursedAmount || null,
      treasuryAccountId: doc.treasuryAccountId,
      description: doc.description ?? '',
      reference: doc.reference ?? '',
      notes: doc.notes ?? '',
    });
    if (doc.status === 'Draft' && this.session.can(`${CONFIG.resource}.edit`, TREASURY_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    void this.loadCustody(doc.custodianId);
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  private async loadCustody(custodianId: string): Promise<void> {
    try {
      const custody = await this.api.custody(custodianId);
      this.custody.set(custody);
      this.person.set(custody.custodian);
    } catch {
      this.custody.set(null);
    }
  }

  // ---- Changes ---------------------------------------------------------------------------------

  protected pickCustodian(person: CustodianDto | null): void {
    this.person.set(person);
    this.custody.set(null);
    if (!person) return;
    void this.loadCustody(person.id).then(() => {
      // The currency the employee holds, when it is one.
      const balances = (this.custody()?.balances ?? []).filter((b) => b.balance > 0);
      const currency = this.form.controls.currencyCode;
      if (!currency.dirty && balances.length === 1) currency.setValue(balances[0].currencyCode);
    });
    if (!this.form.controls.branchId.dirty && person.branchId) this.form.controls.branchId.setValue(person.branchId);
  }

  protected onCell(change: LineChange<CustodyLineForm>): void {
    const { controls } = change.line;
    switch (change.field) {
      case 'expenseCategoryId':
        if (change.value) controls.accountId.setValue(null);
        break;
      case 'amount':
      case 'taxCodeId':
      case 'includesTax':
        if (controls.taxAmount.value !== null) controls.taxAmount.setValue(null);
        break;
    }
  }

  private taxRequest(includes: boolean): TaxDocumentRequest | null {
    const v = this.value();
    const company = this.company();
    if (!company || !this.state.editable()) return null;
    const lines = v.lines.flatMap((l, i) =>
      l.taxCodeId && (l.amount ?? 0) > 0 && l.includesTax === includes ? [{ key: String(i), unitPrice: l.amount ?? 0, taxCodeIds: [l.taxCodeId], supply: 'Services' as const }] : [],
    );
    if (!lines.length) return null;
    return {
      companyId: company.id,
      branchId: v.branchId,
      date: v.documentDate,
      direction: 'Input',
      currencyCode: this.currency(),
      pricesIncludeTax: includes,
      useCompanyDefaultCategory: false,
      applyWithholding: false,
      checkOverridePermission: false,
      lines,
    };
  }

  protected figures(line: CustodyLineForm, index: number) {
    const doc = this.state.doc();
    const engine = this.engineTax().get(String(index)) ?? (doc && !this.state.editable() ? (doc.lines[index]?.taxAmount ?? null) : null);
    return lineFigures(line.getRawValue(), engine, this.decimals());
  }

  protected ctl<T = unknown>(line: FormGroup, field: string): FormControl<T> {
    return line.get(field) as FormControl<T>;
  }

  /** The tax a line shows: the one given, else the engine's. */
  protected taxShown(line: FormGroup, index: number): number {
    return this.ctl<number | null>(line, 'taxAmount').value ?? this.figures(this.asLine(line), index).tax;
  }

  protected asLine(line: FormGroup): CustodyLineForm {
    return line as CustodyLineForm;
  }

  protected taxName(id: string | null): string {
    const code = this.taxCodes().find((c) => c.id === id);
    return code ? this.i18n.name(code) : '';
  }

  // ---- Save ------------------------------------------------------------------------------------

  private pruneBlank(): void {
    for (let i = this.lines.length - 1; i >= 0 && this.lines.length > 1; i--) {
      if (this.blankLine(this.lines.at(i))) this.lines.removeAt(i);
    }
  }

  private body(): SaveCustodySettlementRequest {
    const v = this.form.getRawValue();
    const manual = v.outcome === 'manual';
    return {
      documentDate: v.documentDate,
      custodianId: v.custodianId ?? '',
      lines: v.lines.map(saveCustodyLine),
      treasuryAccountId: this.needsBox() ? v.treasuryAccountId : null,
      returnedAmount: manual ? (v.returnedAmount ?? 0) : 0,
      reimbursedAmount: manual ? (v.reimbursedAmount ?? 0) : 0,
      closeCustody: v.outcome === 'close',
      currencyCode: this.currency(),
      exchangeRate: this.foreign() ? v.exchangeRate : null,
      branchId: v.branchId,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      rowVersion: this.state.doc()?.rowVersion ?? null,
    };
  }

  private check(): string | null {
    const v = this.form.getRawValue();
    if (this.lines.length === 0 || this.lines.controls.every((l) => this.blankLine(l))) return this.i18n.t('treasury.custody.needLines');
    if (v.lines.some((l) => !blankCustodyLine(l) && !l.expenseCategoryId && !l.accountId)) return this.i18n.t('treasury.custody.needAccount');
    const problem = this.outcome().problem;
    if (problem) return this.i18n.t(`treasury.custody.problems.${problem}`);
    if (this.needsBox() && !v.treasuryAccountId) return this.i18n.t('treasury.custody.needBox');
    return null;
  }

  protected async save(): Promise<boolean> {
    if (!this.state.editable()) return true;
    this.pruneBlank();
    const problem = this.check();
    if (this.form.invalid || problem) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.state.invalid(problem ?? this.i18n.t('errors.VALIDATION_FAILED'));
      focusFirstError('mk-custody-settlement-page');
      return false;
    }
    const current = this.state.doc();
    const saved = await this.state.save(this.form, () => (current ? this.api.updateCustodySettlement(current.id, this.body()) : this.api.createCustodySettlement(this.body())));
    if (!saved) {
      focusFirstError('mk-custody-settlement-page');
      return false;
    }
    if (!current) {
      this.leaving = true;
      this.notify.success('treasury.documents.created', { number: displayNumber(saved) });
      await this.router.navigate([CONFIG.url, saved.id], { replaceUrl: true });
    } else {
      this.state.doc.set(saved);
      this.apply(saved);
      this.notify.success('treasury.documents.saved', { number: displayNumber(saved) });
    }
    return true;
  }

  protected readonly saveFirst = async (): Promise<boolean> => (!this.state.editable() || this.dirty.count() === 0 ? true : this.save());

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
    void this.router.navigateByUrl(CONFIG.url);
  }
}
