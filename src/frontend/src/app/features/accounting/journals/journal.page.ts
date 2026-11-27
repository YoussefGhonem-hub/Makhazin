import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { CostCenterShare, CurrencyDto, DimensionValueDto, FiscalPeriodDto, FiscalYearDto, JournalDto, JournalEntryKind, SaveJournalRequest } from '../../../core/api/api-accounting.types';
import { DocumentsApi } from '../../../core/api/api-documents';
import { ApiError, isApiError } from '../../../core/api/api-error';
import type { ApprovalRequestDto, LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, RatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { readLocal, writeLocal } from '../../../core/storage';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { Attachments } from '../../../shared/document/attachments';
import { Chatter } from '../../../shared/document/chatter';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage, TotalsTicket } from '../../../shared/document/document-page';
import { DocumentTypes } from '../../../shared/document/document-types';
import { displayNumber } from '../../../shared/document/lifecycle';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import { Lookups } from '../../../shared/lookups/lookups';
import { CurrencyPicker, DimensionPicker, ExchangeRateField } from '../../../shared/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_ENTITIES, ACCOUNTING_MODULE } from '../accounting.access';
import { nextPeriodStart, periodOf } from '../periods/fiscal';
import {
  JournalColumns,
  JournalCurrency,
  JournalLineForm,
  NO_COLUMNS,
  columnsOf,
  engineLineError,
  fromJournalLine,
  isBlankJournalLine,
  journalColumns,
  journalLineForm,
  journalTotals,
  lineProblem,
  lineRate,
  toJournalLine,
} from './journal-lines';
import { SplitDialog } from './split-dialog';

const COLUMNS_KEY = 'mk.accounting.journalColumns';

/**
 * A manual journal (`gl.journal`, P5): adjustments, accruals that reverse themselves, opening balances.
 * Account lines with a debit or a credit, a cost center (or a split over several), and optionally their
 * own branch, currency and rate, project and sales rep; the balance is checked as you type, the way the
 * posting engine does. Posted, it shows its ledger entries and its reversal.
 */
@Component({
  selector: 'mk-journal-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    DigitsPipe,
    RatePipe,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    DocumentActions,
    DocumentLinks,
    DocumentPage,
    TotalsTicket,
    LineEditor,
    LineCell,
    CurrencyPicker,
    DimensionPicker,
    ExchangeRateField,
    SplitDialog,
    EnterNext,
    Field,
    FormSection,
    Icon,
    MkButton,
    MkIconButton,
    MkDatePicker,
    MkInput,
    MkMenuButton,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './journal.page.html',
  styleUrl: './journal.page.scss',
})
export class JournalPage {
  private readonly api = inject(AccountingApi);
  private readonly documents = inject(DocumentsApi);
  private readonly types = inject(DocumentTypes);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly page = inject(PageService);
  protected readonly chatter = viewChild<Chatter>('timeline');
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);
  /** `?from=`: copy another journal. `?kind=Opening`: an opening entry. */
  readonly from = input<string | null>(null);
  readonly kind = input<JournalEntryKind | null>(null);

  protected readonly type = ACCOUNTING_ENTITIES.journal;
  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;

  protected readonly doc = signal<JournalDto | null>(null);
  protected readonly approvals = signal<ApprovalRequestDto[]>([]);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly linesDirty = signal(false);
  protected readonly lineErrors = signal<Record<string, string>>({});
  protected readonly columnsOn = signal<JournalColumns>(readColumns());
  protected readonly splitting = signal<JournalLineForm | null>(null);
  private readonly started = signal(false);
  private readonly currencies = signal<CurrencyDto[]>([]);
  private readonly costCenters = signal<DimensionValueDto[]>([]);
  private readonly years = signal<FiscalYearDto[]>([]);
  private leaving = false;

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.started() ? 'content' : 'loading'));
  protected readonly status = computed(() => this.doc()?.status ?? 'Draft');
  protected readonly editable = computed(() => this.status() === 'Draft' && this.session.can(perm(ACCOUNTING.journals, this.isNew() ? 'create' : 'edit'), ACCOUNTING_MODULE));
  protected readonly number = computed(() => {
    const d = this.doc();
    return d ? displayNumber(d) : this.i18n.t('accounting.journals.newNumber');
  });
  protected readonly typeInfo = computed(() => this.types.info(this.type));
  protected readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  protected readonly canReport = computed(() => this.session.can(perm(ACCOUNTING.reports, 'view'), ACCOUNTING_MODULE));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    description: ['', Validators.maxLength(500)],
    reference: ['', Validators.maxLength(100)],
    currencyCode: ['' as string, Validators.required],
    exchangeRate: [1 as number | null],
    kind: ['Standard' as JournalEntryKind],
    autoReverse: [false],
    reverseOn: [null as string | null],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<JournalLineForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  /** Bumped on every change of the form, so totals and columns follow. */
  private readonly tick = signal(0);

  protected readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly company = computed(() => {
    const branch = this.branches.branches().find((b) => b.id === this.value().branchId);
    return this.branches.companies().find((c) => c.id === (branch?.companyId ?? this.doc()?.companyId)) ?? this.branches.company();
  });
  protected readonly baseCurrency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly foreign = computed(() => !!this.value().currencyCode && this.value().currencyCode !== this.baseCurrency());
  protected readonly entry = computed<JournalCurrency>(() => ({
    currency: this.value().currencyCode || this.baseCurrency(),
    rate: this.value().exchangeRate,
    baseCurrency: this.baseCurrency(),
    baseDecimals: currencyDecimals(this.baseCurrency()),
  }));
  protected readonly totals = computed(() => {
    this.tick();
    return journalTotals(this.form.controls.lines.getRawValue(), this.entry(), currencyDecimals(this.entry().currency));
  });
  protected readonly mixed = computed(() => this.totals().mixed);
  protected readonly columns = computed(() =>
    journalColumns({ ...this.columnsOn(), mixed: this.mixed(), entry: () => this.entry(), branchOptions: this.lineBranchOptions() as { value: string; label: string }[] }),
  );
  protected readonly lineContext = computed(
    () => ({
      companyId: this.company()?.id ?? null,
      branchId: this.value().branchId || null,
      currency: this.mixed() ? this.baseCurrency() : this.entry().currency,
      date: this.value().documentDate,
    }),
    { equal: (a, b) => a.companyId === b.companyId && a.branchId === b.branchId && a.currency === b.currency && a.date === b.date },
  );
  protected readonly totalLines = computed(() => {
    const t = this.totals();
    const lines = [
      { labelKey: 'accounting.journals.totalDebit', amount: t.debitBase },
      { labelKey: 'accounting.journals.totalCredit', amount: t.creditBase },
    ];
    const difference = Math.round((t.debitBase - t.creditBase) * 10 ** 6) / 10 ** 6;
    return difference ? [...lines, { labelKey: 'lines.difference', amount: difference }] : lines;
  });

  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  private readonly lineBranchOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('accounting.journals.entryBranch') },
    ...this.branches
      .activeBranches()
      .filter((b) => b.companyId === this.company()?.id)
      .map((b) => ({ value: b.id, label: this.i18n.name(b) })),
  ]);
  protected readonly currencyOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.entry().currency },
    ...this.currencies()
      .filter((c) => c.isActive && c.code !== this.entry().currency)
      .map((c) => ({ value: c.code, label: c.code, hint: this.i18n.name(c) })),
  ]);
  protected readonly kindOptions = computed<SelectOption<JournalEntryKind>[]>(() => [
    { value: 'Standard', label: this.i18n.t('accounting.entryKind.Standard') },
    { value: 'Opening', label: this.i18n.t('accounting.entryKind.Opening') },
  ]);
  protected readonly columnItems = computed<MenuItem[]>(() =>
    (['branch', 'currency', 'project', 'salesRep'] as const).map((key) => ({
      label: this.i18n.t(`accounting.journals.columns.${key}`),
      checked: this.columnsOn()[key],
      command: () => this.toggleColumn(key),
    })),
  );
  protected readonly moreItems = computed<MenuItem[]>(() => {
    const d = this.doc();
    if (!d || !this.session.can(perm(ACCOUNTING.journals, 'create'), ACCOUNTING_MODULE)) return [];
    return [
      { label: this.i18n.t('accounting.journals.copy'), icon: 'copy', command: () => void this.router.navigate(['/accounting/journals/new'], { queryParams: { from: d.id } }) },
      { label: this.i18n.t('accounting.journals.makeRecurring'), icon: 'history', command: () => void this.router.navigate(['/accounting/recurring/new'], { queryParams: { from: d.id } }) },
    ];
  });

  /** The fiscal period the date falls in, when the user may see periods (a closed one is announced). */
  protected readonly period = computed<{ year: FiscalYearDto; period: FiscalPeriodDto } | null>(() => periodOf(this.years(), this.value().documentDate));
  protected readonly defaultReversal = computed(() => nextPeriodStart(this.years(), this.value().documentDate));

  constructor() {
    void this.types.load().catch(() => undefined);
    void this.lookups.currencies().then((list) => this.currencies.set(list), () => undefined);
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.events.subscribe(() => {
      this.tick.update((n) => n + 1);
      this.linesDirty.set(this.form.controls.lines.dirty);
    });
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (!id || id === 'new') void this.startNew();
        else void this.load();
      });
    });
    effect(() => {
      const branch = this.branches.branch();
      if (branch && untracked(() => this.isNew() && !this.form.controls.branchId.value)) {
        untracked(() => {
          this.form.controls.branchId.setValue(branch.id);
          if (!this.form.controls.currencyCode.value) this.form.controls.currencyCode.setValue(this.baseCurrency());
          this.dirty.markPristine();
        });
      }
    });
    effect(() => {
      const companyId = this.company()?.id;
      untracked(() => {
        if (!companyId) return;
        void this.lookups.dimensionValues('CostCenter', companyId).then((list) => this.costCenters.set(list), () => undefined);
        if (this.session.can(perm(ACCOUNTING.periods, 'view'), ACCOUNTING_MODULE)) {
          void this.api.fiscalYears(companyId).then((list) => this.years.set(list), () => undefined);
        }
      });
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.page.setTitle(number));
    });
  }

  hasUnsavedChanges = (): boolean => !this.leaving && this.editable() && this.started() && (this.dirty.count() > 0 || this.linesDirty());

  // ---- Load ------------------------------------------------------------------------------------

  private async startNew(): Promise<void> {
    this.doc.set(null);
    this.approvals.set([]);
    this.links.set([]);
    this.loadError.set(null);
    this.form.reset({
      documentDate: todayIso(),
      branchId: this.branches.branch()?.id ?? '',
      description: '',
      reference: '',
      currencyCode: this.branches.company()?.baseCurrency ?? '',
      exchangeRate: 1,
      kind: this.kind() === 'Opening' ? 'Opening' : 'Standard',
      autoReverse: false,
      reverseOn: null,
      notes: '',
    });
    this.setLines([journalLineForm(), journalLineForm()]);
    const from = this.from();
    if (from) {
      try {
        const source = await this.api.journal(from);
        this.form.patchValue({ branchId: source.branchId, description: source.description ?? '', reference: source.reference ?? '', currencyCode: source.currencyCode, exchangeRate: source.exchangeRate, notes: source.notes ?? '' });
        this.setLines(source.lines.map((l) => journalLineForm({ ...fromJournalLine(l, source), id: null })));
        this.columnsOn.update((on) => merge(on, columnsOf(source.lines, source)));
      } catch (failure) {
        this.notify.error(failure);
      }
    }
    this.form.enable({ emitEvent: false });
    this.lineErrors.set({});
    this.dirty.markPristine();
    this.linesDirty.set(false);
    this.started.set(true);
  }

  private setLines(lines: JournalLineForm[]): void {
    this.form.setControl('lines', new FormArray<JournalLineForm>(lines));
    this.form.controls.lines.markAsPristine();
    this.tick.update((n) => n + 1);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, approvals, links] = await Promise.all([
        this.api.journal(id),
        this.documents.approvals(this.type, id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.type, id).catch(() => [] as LinkGroupDto[]),
      ]);
      this.apply(doc);
      this.approvals.set(approvals);
      this.links.set(links);
      this.started.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: JournalDto): void {
    this.doc.set(doc);
    this.form.reset({
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      description: doc.description ?? '',
      reference: doc.reference ?? '',
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      kind: doc.kind,
      autoReverse: doc.autoReverse,
      reverseOn: doc.reverseOn,
      notes: doc.notes ?? '',
    });
    this.setLines(doc.lines.map((l) => journalLineForm(fromJournalLine(l, doc))));
    this.columnsOn.update((on) => merge(on, columnsOf(doc.lines, doc)));
    if (doc.status === 'Draft' && this.session.can(perm(ACCOUNTING.journals, 'edit'), ACCOUNTING_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.lineErrors.set({});
    this.saveError.set(null);
    this.dirty.markPristine();
    this.linesDirty.set(false);
  }

  // ---- Lines -----------------------------------------------------------------------------------

  protected readonly newLine = (): JournalLineForm => journalLineForm();
  protected readonly isBlank = (line: JournalLineForm): boolean => isBlankJournalLine(line);

  /** A line in another currency takes that currency's rate of the day. */
  protected async onLineCurrency(line: JournalLineForm, code: string | null): Promise<void> {
    line.controls.exchangeRate.setValue(null);
    const companyId = this.company()?.id;
    if (!code || !companyId || code === this.baseCurrency()) return;
    try {
      const found = await this.lookups.rate(companyId, code, this.form.controls.documentDate.value);
      if (line.controls.currencyCode.value === code && found.rate) line.controls.exchangeRate.setValue(found.rate);
    } catch {
      // The user types the rate.
    }
  }

  protected effectiveRate(line: JournalLineForm): number {
    return lineRate(line.getRawValue(), this.entry()).rate;
  }

  protected isBaseLine(line: JournalLineForm): boolean {
    return lineRate(line.getRawValue(), this.entry()).currency === this.baseCurrency();
  }

  protected splitText(shares: readonly CostCenterShare[]): string {
    return shares
      .map((s) => {
        const center = this.costCenters().find((c) => c.id === s.costCenterId);
        return `${center?.code ?? '…'} ${s.percent}%`;
      })
      .join(' · ');
  }

  protected applySplit(shares: CostCenterShare[]): void {
    const line = this.splitting();
    if (!line) return;
    line.controls.costCenterSplit.setValue(shares);
    if (shares.length) line.controls.costCenterId.setValue(null);
    line.controls.costCenterSplit.markAsDirty();
    this.linesDirty.set(true);
    this.splitting.set(null);
  }

  private toggleColumn(key: keyof JournalColumns): void {
    this.columnsOn.update((on) => ({ ...on, [key]: !on[key] }));
    writeLocal(COLUMNS_KEY, JSON.stringify(this.columnsOn()));
  }

  // ---- Save ------------------------------------------------------------------------------------

  private body(): SaveJournalRequest {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      branchId: v.branchId,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      currencyCode: v.currencyCode || null,
      exchangeRate: this.foreign() ? v.exchangeRate : null,
      kind: v.kind,
      autoReverse: v.autoReverse,
      reverseOn: v.autoReverse ? v.reverseOn : null,
      lines: v.lines.map(toJournalLine),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }

  /** Blank lines go; what a filled line misses shows on it. */
  private checkLines(): boolean {
    const lines = this.form.controls.lines;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (isBlankJournalLine(lines.at(i)) && lines.length > 2) lines.removeAt(i);
    }
    let ok = true;
    for (const line of lines.controls) {
      const problem = lineProblem(line.getRawValue());
      if (problem === 'account') line.controls.accountId.setErrors({ required: true });
      if (problem === 'amount') line.controls.debit.setErrors({ required: true });
      if (problem) {
        line.markAllAsTouched();
        ok = false;
      }
    }
    return ok;
  }

  protected async save(): Promise<boolean> {
    if (!this.editable()) return true;
    this.lineErrors.set({});
    const linesOk = this.checkLines();
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || !linesOk || !fieldsOk) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      return this.fail(this.i18n.t('errors.VALIDATION_FAILED'));
    }
    if (!this.totals().balanced) {
      return this.fail(this.i18n.t(this.totals().lines < 2 ? 'accounting.errors.GL_EMPTY_ENTRY' : 'accounting.errors.GL_UNBALANCED'));
    }
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    try {
      const current = this.doc();
      const saved = current ? await this.api.updateJournal(current.id, this.body()) : await this.api.createJournal(this.body());
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (!current) {
        this.notify.success('accounting.journals.created', { number: displayNumber(saved) });
        this.leaving = true;
        await this.router.navigate(['/accounting/journals', saved.id], { replaceUrl: true });
      } else {
        this.apply(saved);
        if (fields) this.notify.success('accounting.journals.saved');
      }
      return fields;
    } catch (failure) {
      this.saveStatus.set('idle');
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return this.fail(this.errors.describe(failure));
      }
      const error = ApiError.from(failure);
      const paths = { ...serverErrorPaths(error), ...engineLineError(error.code, error.details) };
      this.lineErrors.set(paths);
      const onFields = applyServerErrors(this.form, error);
      this.tick.update((n) => n + 1);
      return this.fail(error.code === 'VALIDATION_FAILED' && (onFields || Object.keys(paths).length) ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
    }
  }

  private fail(message: string): false {
    this.failures.update((n) => n + 1);
    this.saveError.set(message);
    setTimeout(() => {
      const field = document.querySelector<HTMLElement>('mk-journal-page .mk-field--invalid, mk-journal-page td.invalid, mk-journal-page tr.has-error');
      field?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return false;
  }

  /** Submit and Post save pending edits first. */
  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable()) return true;
    if (this.dirty.count() === 0 && !this.linesDirty()) return true;
    return this.save();
  };

  protected discard(): void {
    const doc = this.doc();
    this.saveError.set(null);
    if (doc) this.apply(doc);
    else void this.startNew();
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    this.leaving = true;
    void this.router.navigateByUrl('/accounting/journals');
  }
}

function readColumns(): JournalColumns {
  try {
    const saved = JSON.parse(readLocal(COLUMNS_KEY) ?? '{}') as Partial<JournalColumns>;
    return { ...NO_COLUMNS, ...saved };
  } catch {
    return NO_COLUMNS;
  }
}

function merge(a: JournalColumns, b: JournalColumns): JournalColumns {
  return { branch: a.branch || b.branch, currency: a.currency || b.currency, project: a.project || b.project, salesRep: a.salesRep || b.salesRep };
}
