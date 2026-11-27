import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { RecurrenceFrequency, RecurringEntryDto, SaveRecurringEntryRequest } from '../../../core/api/api-accounting.types';
import { ApiError, isApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import { Lookups } from '../../../shared/lookups/lookups';
import { CurrencyPicker, DimensionPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { addDays, parseIsoDate, toIsoDate, todayIso } from '../../../shared/ui/calendar';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { JournalLineForm, engineLineError, fromJournalLine, fromRecurringLine, isBlankJournalLine, journalColumns, journalLineForm, journalTotals, lineProblem, toRecurringLine } from '../journals/journal-lines';
import { FREQUENCIES, upcoming } from './recurrence';

/**
 * A recurring entry (P5): what it posts, how often, and from when. On each due date a job makes the
 * journal and posts it (or leaves it as a draft, or sends it for approval when a rule applies).
 */
@Component({
  selector: 'mk-recurring-form-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    NamePipe,
    CanDirective,
    LineEditor,
    LineCell,
    CurrencyPicker,
    DimensionPicker,
    EnterNext,
    Field,
    FormSection,
    Icon,
    MkButton,
    MkDatePicker,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    Page,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('accounting.recurring.new' | t) : (entry() | mkName)" width="wide">
      <ng-container mkActions>
        @if (entry(); as e) {
          <button *mkCan="perm(R.journals, 'edit'); module: M" type="button" mkButton="danger-text" (click)="remove(e)"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
        }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="200px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <div class="layout">
            <div class="main">
              @if (conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              @if (entry()?.lastError; as error) {
                <div class="banner" role="alert"><mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'accounting.recurring.lastError' | t: { error: describe(error) } }}</span></div>
              }
              <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
                <mk-form-section [title]="'accounting.recurring.details' | t">
                  <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
                  <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required><input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
                  <mk-field for="branchId" [label]="'accounting.journals.branch' | t" [control]="form.controls.branchId" required><mk-select inputId="branchId" formControlName="branchId" [options]="branchOptions()" /></mk-field>
                  <mk-field for="currencyCode" [label]="'accounting.journals.currency' | t" [hint]="foreign() ? ('accounting.recurring.rateHint' | t) : null" [control]="form.controls.currencyCode" required>
                    <mk-currency-picker inputId="currencyCode" formControlName="currencyCode" [readonly]="!canEdit()" />
                  </mk-field>
                  @if (foreign()) {
                    <mk-field for="exchangeRate" [label]="'accounting.recurring.fixedRate' | t" [control]="form.controls.exchangeRate">
                      <mk-number-input inputId="exchangeRate" formControlName="exchangeRate" [fractionDigits]="8" [min]="0" [useGrouping]="false" [placeholder]="'accounting.recurring.rateOfDay' | t" />
                    </mk-field>
                  }
                  <mk-field class="wide" for="description" [label]="'accounting.journals.description' | t" [control]="form.controls.description"><input mkInput id="description" formControlName="description" dir="auto" /></mk-field>
                </mk-form-section>

                <mk-form-section [title]="'accounting.recurring.schedule' | t">
                  <mk-field for="frequency" [label]="'accounting.recurring.frequency' | t" [control]="form.controls.frequency" required><mk-select inputId="frequency" formControlName="frequency" [options]="frequencyOptions()" /></mk-field>
                  <mk-field for="dayOfMonth" [label]="'accounting.recurring.day' | t" [hint]="'accounting.recurring.dayHint' | t" [control]="form.controls.dayOfMonth" required>
                    <mk-number-input inputId="dayOfMonth" formControlName="dayOfMonth" [min]="1" [max]="31" />
                  </mk-field>
                  <mk-field for="startDate" [label]="'accounting.recurring.start' | t" [control]="form.controls.startDate" required><mk-date-picker inputId="startDate" formControlName="startDate" [clearable]="false" [readonly]="!canEdit()" /></mk-field>
                  <mk-field for="endDate" [label]="'accounting.recurring.end' | t" [hint]="'accounting.recurring.endHint' | t" [control]="form.controls.endDate"><mk-date-picker inputId="endDate" formControlName="endDate" [min]="form.controls.startDate.value" [readonly]="!canEdit()" /></mk-field>
                  <mk-field for="autoPost" [label]="'accounting.recurring.autoPost' | t" [hint]="(form.controls.autoPost.value ? 'accounting.recurring.autoPostOn' : 'accounting.recurring.autoPostOff') | t">
                    <label class="mk-check-row"><mk-switch inputId="autoPost" formControlName="autoPost" />{{ (form.controls.autoPost.value ? 'common.yes' : 'common.no') | t }}</label>
                  </mk-field>
                  <mk-field for="isActive" [label]="'common.status' | t">
                    <label class="mk-check-row"><mk-switch inputId="isActive" formControlName="isActive" />{{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label>
                  </mk-field>
                </mk-form-section>
              </form>

              <mk-line-editor
                [lines]="form.controls.lines"
                [columns]="columns()"
                [newLine]="newLine"
                [isBlank]="isBlank"
                [context]="context()"
                [serverErrors]="lineErrors()"
                [readonly]="!canEdit()"
                titleKey="accounting.journals.lines"
              >
                <ng-template mkLineCell="projectId" let-line let-i="index" let-readonly="readonly">
                  <mk-dimension-picker kind="Project" clearable [formControl]="line.controls.projectId" [companyId]="context().companyId" [readonly]="readonly" [ariaLabel]="('accounting.journals.project' | t) + ' ' + (i + 1)" />
                </ng-template>
                <ng-template mkLineCell="salesRepId" let-line let-i="index" let-readonly="readonly">
                  <mk-dimension-picker kind="SalesRep" clearable [formControl]="line.controls.salesRepId" [companyId]="context().companyId" [readonly]="readonly" [ariaLabel]="('accounting.journals.salesRep' | t) + ' ' + (i + 1)" />
                </ng-template>
              </mk-line-editor>
            </div>

            <aside class="side">
              <section class="mk-card card">
                <h2>{{ 'accounting.recurring.upcoming' | t }}</h2>
                @if (form.controls.isActive.value && dates().length) {
                  <ol>
                    @for (date of dates(); track date) {
                      <li><mk-icon name="calendar" [size]="16" />{{ date | mkDate }}</li>
                    }
                  </ol>
                } @else {
                  <p>{{ 'accounting.recurring.noUpcoming' | t }}</p>
                }
              </section>
              @if (entry(); as e) {
                <section class="mk-card card">
                  <h2>{{ 'accounting.recurring.history' | t }}</h2>
                  <dl>
                    <div><dt>{{ 'accounting.recurring.runs' | t }}</dt><dd>{{ 'accounting.recurring.runCount' | t: { count: e.runCount } }}</dd></div>
                    <div><dt>{{ 'accounting.recurring.lastRun' | t }}</dt><dd>{{ e.lastRunDate ? (e.lastRunDate | mkDate) : '—' }}</dd></div>
                  </dl>
                  <a mkButton="text" size="sm" routerLink="/accounting/journals"><mk-icon name="list" />{{ 'accounting.journals.title' | t }}</a>
                </section>
              }
            </aside>
          </div>
          <mk-save-bar
            [visible]="canEdit() && (isNew() || dirty.count() > 0 || linesDirty() || status() !== 'idle')"
            [dirty]="dirty.count() || (linesDirty() ? 1 : 0)"
            [status]="status()"
            [error]="saveError()"
            [failures]="failures()"
            [label]="isNew() ? ('accounting.recurring.newLabel' | t) : null"
            [saveLabel]="isNew() ? ('common.create' | t) : null"
            (save)="save()"
            (discard)="discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton, .main, form { display: grid; gap: 16px; min-inline-size: 0; }
    .layout { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: start; }
    @media (min-width: 1200px) { .layout { grid-template-columns: minmax(0, 1fr) 280px; } }
    .side { display: grid; gap: 16px; }
    .card { display: grid; gap: 10px; }
    h2 { margin: 0; font: var(--mk-title-s); }
    ol { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: center; gap: 8px; font: var(--mk-body-m); }
    li mk-icon { color: var(--mk-primary); }
    p { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    dl { display: grid; gap: 6px; margin: 0; }
    dl div { display: flex; justify-content: space-between; gap: 12px; font: var(--mk-body-m); }
    dt { color: var(--mk-on-surface-variant); }
    dd { margin: 0; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
  `,
})
export class RecurringFormPage {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);

  readonly id = input<string | null>(null);
  /** `?from=`: starts from a journal's lines. */
  readonly from = input<string | null>(null);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;

  protected readonly entry = signal<RecurringEntryDto | null>(null);
  private readonly started = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly linesDirty = signal(false);
  protected readonly lineErrors = signal<Record<string, string>>({});
  private readonly showDimensions = signal({ branch: false, project: false, salesRep: false });
  private readonly tick = signal(0);
  private leaving = false;

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.journals, this.isNew() ? 'create' : 'edit'), ACCOUNTING_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.started() ? 'content' : 'loading'));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    branchId: ['', Validators.required],
    description: ['', Validators.maxLength(500)],
    currencyCode: ['', Validators.required],
    exchangeRate: [null as number | null],
    frequency: ['Monthly' as RecurrenceFrequency, Validators.required],
    dayOfMonth: [1 as number | null, [Validators.required, Validators.min(1), Validators.max(31)]],
    startDate: [todayIso(), Validators.required],
    endDate: [null as string | null],
    autoPost: [true],
    isActive: [true],
    lines: new FormArray<JournalLineForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  private readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  private readonly company = computed(() => {
    const branch = this.branches.branches().find((b) => b.id === this.value().branchId);
    return this.branches.companies().find((c) => c.id === branch?.companyId) ?? this.branches.company();
  });
  private readonly baseCurrency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly foreign = computed(() => !!this.value().currencyCode && this.value().currencyCode !== this.baseCurrency());
  protected readonly context = computed(() => ({ companyId: this.company()?.id ?? null, currency: this.value().currencyCode || this.baseCurrency() }), { equal: (a, b) => a.companyId === b.companyId && a.currency === b.currency });
  protected readonly dates = computed(() => {
    const v = this.value();
    const e = this.entry();
    const same = e && e.startDate === v.startDate && e.frequency === v.frequency && e.dayOfMonth === v.dayOfMonth;
    return upcoming({ startDate: v.startDate, endDate: v.endDate, frequency: v.frequency, dayOfMonth: v.dayOfMonth ?? 1, nextRunDate: same ? e.nextRunDate : null });
  });
  protected readonly columns = computed(() =>
    journalColumns({
      ...this.showDimensions(),
      currency: false,
      mixed: false,
      recurring: true,
      entry: () => ({ currency: this.context().currency, rate: 1, baseCurrency: this.baseCurrency(), baseDecimals: currencyDecimals(this.baseCurrency()) }),
      branchOptions: this.lineBranchOptions() as { value: string; label: string }[],
    }),
  );
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  private readonly lineBranchOptions = computed<SelectOption<string | null>[]>(() => [{ value: null, label: this.i18n.t('accounting.journals.entryBranch') }, ...this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b) }))]);
  protected readonly frequencyOptions = computed<SelectOption<RecurrenceFrequency>[]>(() => FREQUENCIES.map((f) => ({ value: f, label: this.i18n.t(`accounting.frequency.${f}`) })));

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    void this.lookups.currencies().catch(() => undefined);
    this.form.events.subscribe(() => {
      this.tick.update((n) => n + 1);
      this.linesDirty.set(this.form.controls.lines.dirty);
    });
    effect(() => {
      this.id();
      untracked(() => void this.load());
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
  }

  hasUnsavedChanges = (): boolean => !this.leaving && this.canEdit() && this.started() && (this.dirty.count() > 0 || this.linesDirty());

  protected readonly newLine = (): JournalLineForm => journalLineForm();
  protected readonly isBlank = (line: JournalLineForm): boolean => isBlankJournalLine(line);

  /** The job keeps the failure's error code. */
  protected describe(code: string): string {
    return /^[A-Z][A-Z0-9_]*$/.test(code) ? this.errors.describe(new ApiError(400, code)) : code;
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (this.isNew()) await this.startNew();
      else this.apply(await this.api.recurringEntry(this.id()!));
      this.started.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private async startNew(): Promise<void> {
    this.entry.set(null);
    const start = toIsoDate(addDays(parseIsoDate(todayIso())!, 1));
    this.form.reset({
      nameAr: '',
      nameEn: '',
      branchId: this.branches.branch()?.id ?? '',
      description: '',
      currencyCode: this.branches.company()?.baseCurrency ?? '',
      exchangeRate: null,
      frequency: 'Monthly',
      dayOfMonth: parseIsoDate(start)!.getDate(),
      startDate: start,
      endDate: null,
      autoPost: true,
      isActive: true,
    });
    let lines = [journalLineForm(), journalLineForm()];
    const from = this.from();
    if (from) {
      const journal = await this.api.journal(from);
      this.form.patchValue({ nameAr: journal.description ?? '', nameEn: journal.description ?? '', description: journal.description ?? '', branchId: journal.branchId, currencyCode: journal.currencyCode });
      lines = journal.lines.map((l) => journalLineForm({ ...fromJournalLine(l, journal), id: null, costCenterSplit: [] }));
      this.showDimensions.set({ branch: journal.lines.some((l) => l.branchId !== journal.branchId), project: journal.lines.some((l) => !!l.projectId), salesRep: journal.lines.some((l) => !!l.salesRepId) });
    }
    this.setLines(lines);
    this.form.enable({ emitEvent: false });
    this.dirty.markPristine();
    this.linesDirty.set(false);
  }

  private apply(e: RecurringEntryDto): void {
    this.entry.set(e);
    this.form.reset({
      nameAr: e.nameAr,
      nameEn: e.nameEn,
      branchId: e.branchId,
      description: e.description ?? '',
      currencyCode: e.currencyCode,
      exchangeRate: e.exchangeRate,
      frequency: e.frequency,
      dayOfMonth: e.dayOfMonth,
      startDate: e.startDate,
      endDate: e.endDate,
      autoPost: e.autoPost,
      isActive: e.isActive,
    });
    this.showDimensions.set({ branch: e.lines.some((l) => !!l.branchId), project: e.lines.some((l) => !!l.projectId), salesRep: e.lines.some((l) => !!l.salesRepId) });
    this.setLines(e.lines.map((l) => journalLineForm(fromRecurringLine(l))));
    if (this.canEdit()) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.lineErrors.set({});
    this.dirty.markPristine();
    this.linesDirty.set(false);
  }

  private setLines(lines: JournalLineForm[]): void {
    this.form.setControl('lines', new FormArray<JournalLineForm>(lines));
    this.tick.update((n) => n + 1);
  }

  protected discard(): void {
    const e = this.entry();
    this.saveError.set(null);
    if (e) this.apply(e);
    else void this.router.navigateByUrl('/accounting/recurring');
  }

  protected async save(): Promise<void> {
    if (!this.canEdit()) return;
    this.lineErrors.set({});
    const lines = this.form.controls.lines;
    for (let i = lines.length - 1; i >= 0; i--) if (isBlankJournalLine(lines.at(i)) && lines.length > 2) lines.removeAt(i);
    let linesOk = true;
    for (const line of lines.controls) {
      const problem = lineProblem(line.getRawValue());
      if (!problem) continue;
      linesOk = false;
      (problem === 'account' ? line.controls.accountId : line.controls.debit).setErrors({ required: true });
      line.markAllAsTouched();
    }
    const v = this.form.getRawValue();
    if (v.endDate && v.endDate < v.startDate) this.form.controls.endDate.setErrors({ server: 'MUST_BE_AFTER_DATE' });
    if (this.form.invalid || !linesOk) {
      this.form.markAllAsTouched();
      this.fail(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    const totals = journalTotals(v.lines, { currency: v.currencyCode, rate: 1, baseCurrency: v.currencyCode, baseDecimals: currencyDecimals(v.currencyCode) }, currencyDecimals(v.currencyCode));
    if (!totals.balanced) {
      this.fail(this.i18n.t('accounting.errors.GL_UNBALANCED'));
      return;
    }
    const body: SaveRecurringEntryRequest = {
      branchId: v.branchId,
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      description: v.description.trim() || null,
      frequency: v.frequency,
      dayOfMonth: v.dayOfMonth,
      startDate: v.startDate,
      endDate: v.endDate,
      autoPost: v.autoPost,
      currencyCode: v.currencyCode,
      exchangeRate: this.foreign() ? v.exchangeRate : null,
      isActive: v.isActive,
      lines: v.lines.map(toRecurringLine),
      rowVersion: this.entry()?.rowVersion ?? null,
    };
    this.status.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    try {
      const current = this.entry();
      const saved = current ? await this.api.updateRecurringEntry(current.id, body) : await this.api.createRecurringEntry(body);
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1000);
      this.notify.success('accounting.recurring.saved', { name: this.i18n.name(saved) });
      if (current) this.apply(saved);
      else {
        this.leaving = true;
        await this.router.navigate(['/accounting/recurring', saved.id], { replaceUrl: true });
      }
    } catch (failure) {
      this.status.set('idle');
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) this.conflict.set(true);
      const error = ApiError.from(failure);
      const paths = { ...serverErrorPaths(error), ...engineLineError(error.code, error.details) };
      this.lineErrors.set(paths);
      const onFields = applyServerErrors(this.form, error);
      this.fail(error.code === 'VALIDATION_FAILED' && (onFields || Object.keys(paths).length) ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
    }
  }

  private fail(message: string): void {
    this.tick.update((n) => n + 1);
    this.failures.update((n) => n + 1);
    this.saveError.set(message);
  }

  protected async remove(e: RecurringEntryDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.recurring.deleteTitle', messageKey: 'accounting.recurring.deleteText', params: { name: this.i18n.name(e) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteRecurringEntry(e.id);
      this.leaving = true;
      this.notify.success('accounting.recurring.deleted', { name: this.i18n.name(e) });
      await this.router.navigateByUrl('/accounting/recurring');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
