import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { TaxApi } from '../../../core/api/api-tax';
import type { SaveTaxCodeRequest, TaxCodeDto, TaxKind, TaxRateKind, TaxRatePeriod } from '../../../core/api/api-tax.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, NamePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Chatter } from '../../../shared/document/chatter';
import { CustomFields } from '../../../shared/document/custom-fields';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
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
import { CompanyScope } from '../../accounting/common/company-scope';
import { TAX, TAX_ENTITIES, TAX_MODULE } from '../tax.access';
import { TAX_KINDS, TAX_PURPOSES, defaultCategoryOf, isZeroRate, kindDefaults, rateTimeline } from '../tax-rules';

/**
 * A tax code (P8, ADR 0009 §2): its kind and how it is computed (order, base), the posting purposes,
 * the authority codes (ETA type and subtype; ZATCA category and exemption reason) and its rates over
 * time. Once posted documents used it, its calculation fields and the periods they used never change.
 */
@Component({
  selector: 'mk-tax-code-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, NamePipe, NumberPipe, CanDirective, Chatter, CustomFields, Badge, EnterNext, Field, FormLayout, FormSection, Icon, MkButton, MkIconButton, MkDatePicker, MkDialog, MkDialogFooter, MkInput, MkNumberInput, MkSelect, MkSwitch, Page, SaveBar, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tax-code.page.html',
  styleUrl: './tax-code.page.scss',
})
export class TaxCodePage {
  private readonly api = inject(TaxApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly scope = inject(CompanyScope);
  private readonly fb = inject(FormBuilder);
  private readonly customFields = viewChild<CustomFields>('customFields');
  protected readonly chatter = viewChild<Chatter>('chatterRef');

  readonly id = input<string | null>(null);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly entityType = TAX_ENTITIES.code;
  protected readonly today = todayIso();

  protected readonly code = signal<TaxCodeDto | null>(null);
  private readonly ready = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  private leaving = false;

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(perm(TAX.codes, this.isNew() ? 'create' : 'edit'), TAX_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.ready() ? 'content' : 'loading'));
  protected readonly locked = computed(() => !!this.code()?.inUse);
  protected readonly timeline = computed(() => rateTimeline(this.code()?.rates ?? [], this.today));

  protected readonly form = this.fb.nonNullable.group({
    country: ['EG', Validators.required],
    code: ['', [Validators.required, Validators.maxLength(30), Validators.pattern(/^[A-Za-z0-9_.-]+$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    kind: ['Vat' as TaxKind, Validators.required],
    rateKind: ['Percent' as TaxRateKind],
    rate: [14 as number | null, [Validators.min(0)]],
    validFrom: [todayIso() as string | null],
    calculationOrder: [100 as number | null, [Validators.min(0), Validators.max(1000)]],
    compoundBase: [true],
    includedInLaterBases: [false],
    outputPurpose: ['outputVat'],
    inputPurpose: ['inputVat'],
    authorityTaxType: ['', Validators.maxLength(10)],
    authoritySubtype: ['', Validators.maxLength(20)],
    category: ['' as string],
    exemptionReasonCode: ['', Validators.maxLength(30)],
    exemptionReasonAr: ['', Validators.maxLength(300)],
    exemptionReasonEn: ['', Validators.maxLength(300)],
    isExport: [false],
    isActive: [true],
    notes: ['', Validators.maxLength(1000)],
  });
  protected readonly dirty = dirtyCounter(this.form);
  private readonly kindValue = signal<TaxKind>('Vat');
  private readonly countryValue = signal('EG');
  protected readonly zero = computed(() => isZeroRate(this.kindValue()));
  protected readonly saudi = computed(() => this.countryValue() === 'SA');

  protected readonly kindOptions = computed<SelectOption<TaxKind>[]>(() => TAX_KINDS.map((k) => ({ value: k, label: this.i18n.t(`tax.kind.${k}`) })));
  protected readonly countryOptions = computed<SelectOption<string>[]>(() => [
    { value: 'EG', label: this.i18n.t('countries.EG') },
    { value: 'SA', label: this.i18n.t('countries.SA') },
  ]);
  protected readonly rateKindOptions = computed<SelectOption<TaxRateKind>[]>(() => [
    { value: 'Percent', label: this.i18n.t('tax.codes.percent') },
    { value: 'AmountPerUnit', label: this.i18n.t('tax.codes.perUnit') },
  ]);
  protected readonly purposeOptions = computed<SelectOption<string>[]>(() => [{ value: '', label: this.i18n.t('tax.purposes.none') }, ...TAX_PURPOSES.map((p) => ({ value: p, label: this.i18n.t(`tax.purposes.${p}`) }))]);
  protected readonly categoryOptions = computed<SelectOption<string>[]>(() => [
    { value: '', label: this.i18n.t('tax.codes.categoryDefault', { category: defaultCategoryOf(this.kindValue()) }) },
    ...(['S', 'Z', 'E', 'O'] as const).map((c) => ({ value: c, label: this.i18n.t(`tax.vatCategory.${c}`) })),
  ]);

  // ---- Rates dialog
  protected readonly rateEditing = signal<TaxRatePeriod | 'new' | null>(null);
  protected readonly rateBusy = signal(false);
  protected readonly rateError = signal<string | null>(null);
  protected readonly rateForm = this.fb.group({
    validFrom: this.fb.control<string | null>(null, Validators.required),
    validTo: this.fb.control<string | null>(null),
    rate: this.fb.control<number | null>(null, [Validators.required, Validators.min(0)]),
  });

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.controls.kind.valueChanges.subscribe((kind) => this.onKind(kind));
    this.form.controls.country.valueChanges.subscribe((country) => this.countryValue.set(country));
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  hasUnsavedChanges = (): boolean => !this.leaving && this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (this.isNew()) this.startNew();
      else this.apply(await this.api.code(this.id()!));
      this.ready.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private startNew(): void {
    this.code.set(null);
    const d = kindDefaults('Vat');
    const country = this.scope.country();
    this.kindValue.set('Vat');
    this.countryValue.set(country);
    this.form.reset(
      {
        country,
        code: '',
        nameAr: '',
        nameEn: '',
        kind: 'Vat',
        rateKind: 'Percent',
        rate: country === 'SA' ? 15 : 14,
        validFrom: todayIso(),
        calculationOrder: d.order,
        compoundBase: d.compound,
        includedInLaterBases: d.included,
        outputPurpose: d.output ?? '',
        inputPurpose: d.input ?? '',
        authorityTaxType: '',
        authoritySubtype: '',
        category: '',
        exemptionReasonCode: '',
        exemptionReasonAr: '',
        exemptionReasonEn: '',
        isExport: false,
        isActive: true,
        notes: '',
      },
      { emitEvent: false },
    );
    this.form.enable({ emitEvent: false });
    this.dirty.markPristine();
  }

  private apply(c: TaxCodeDto): void {
    this.code.set(c);
    this.kindValue.set(c.kind);
    this.countryValue.set(c.country);
    this.form.reset(
      {
        country: c.country,
        code: c.code,
        nameAr: c.nameAr,
        nameEn: c.nameEn,
        kind: c.kind,
        rateKind: c.rateKind,
        rate: null,
        validFrom: null,
        calculationOrder: c.calculationOrder,
        compoundBase: c.compoundBase,
        includedInLaterBases: c.includedInLaterBases,
        outputPurpose: c.outputPurpose ?? '',
        inputPurpose: c.inputPurpose ?? '',
        authorityTaxType: c.authorityTaxType ?? '',
        authoritySubtype: c.authoritySubtype ?? '',
        category: c.category ?? '',
        exemptionReasonCode: c.exemptionReasonCode ?? '',
        exemptionReasonAr: c.exemptionReasonAr ?? '',
        exemptionReasonEn: c.exemptionReasonEn ?? '',
        isExport: c.isExport,
        isActive: c.isActive,
        notes: c.notes ?? '',
      },
      { emitEvent: false },
    );
    if (!this.canEdit()) this.form.disable({ emitEvent: false });
    else {
      this.form.enable({ emitEvent: false });
      // Posted documents used it: what they were computed with stays.
      if (c.inUse) for (const name of ['country', 'code', 'kind', 'rateKind', 'calculationOrder', 'compoundBase', 'includedInLaterBases'] as const) this.form.controls[name].disable({ emitEvent: false });
    }
    this.dirty.markPristine();
  }

  /** A new kind brings the server's defaults for it; a zero-rate kind has a zero rate. */
  private onKind(kind: TaxKind): void {
    this.kindValue.set(kind);
    const d = kindDefaults(kind);
    const f = this.form.controls;
    f.calculationOrder.setValue(d.order);
    f.compoundBase.setValue(d.compound);
    f.includedInLaterBases.setValue(d.included);
    f.outputPurpose.setValue(d.output ?? '');
    f.inputPurpose.setValue(d.input ?? '');
    if (isZeroRate(kind) || kind === 'Withholding') f.rateKind.setValue('Percent');
    if (isZeroRate(kind) && this.isNew()) f.rate.setValue(0);
  }

  protected discard(): void {
    const c = this.code();
    if (c) this.apply(c);
    else void this.router.navigateByUrl('/tax/codes');
    this.saveError.set(null);
  }

  private body(): SaveTaxCodeRequest {
    const v = this.form.getRawValue();
    const text = (s: string) => s.trim() || null;
    return {
      country: v.country,
      code: v.code.trim().toUpperCase(),
      nameAr: v.nameAr.trim(),
      nameEn: text(v.nameEn),
      kind: v.kind,
      rateKind: v.rateKind,
      calculationOrder: v.calculationOrder,
      compoundBase: v.compoundBase,
      includedInLaterBases: v.includedInLaterBases,
      // An empty purpose means none: the tax stays in the cost.
      outputPurpose: v.outputPurpose,
      inputPurpose: v.inputPurpose,
      authorityTaxType: text(v.authorityTaxType),
      authoritySubtype: text(v.authoritySubtype),
      category: text(v.category),
      exemptionReasonCode: text(v.exemptionReasonCode),
      exemptionReasonAr: text(v.exemptionReasonAr),
      exemptionReasonEn: text(v.exemptionReasonEn),
      isExport: v.isExport,
      isActive: v.isActive,
      notes: text(v.notes),
      rate: this.isNew() ? (v.rate ?? 0) : null,
      validFrom: this.isNew() ? v.validFrom : null,
      rowVersion: this.code()?.rowVersion ?? null,
    };
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.isNew() && !this.form.controls.validFrom.value) this.form.controls.validFrom.setErrors({ required: true });
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const current = this.code();
      const saved = current ? await this.api.updateCode(current.id, this.body()) : await this.api.createCode(this.body());
      this.lookups.invalidate('taxCodes');
      await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1000);
      this.notify.success('tax.codes.saved', { code: saved.code });
      if (current) {
        this.apply(saved);
        void this.chatter()?.reload();
      } else {
        this.leaving = true;
        await this.router.navigate(['/tax/codes', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const failure = ApiError.from(error);
      if (failure.code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (failure.code === 'DUPLICATE_CODE') {
        this.form.controls.code.setErrors({ server: 'DUPLICATE_CODE' });
        this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      } else if (applyServerErrors(this.form, failure)) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async remove(): Promise<void> {
    const c = this.code();
    if (!c) return;
    const ok = await this.confirm.ask({ titleKey: 'tax.codes.deleteTitle', messageKey: 'tax.codes.deleteText', params: { code: c.code }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteCode(c.id);
      this.lookups.invalidate('taxCodes');
      this.leaving = true;
      this.notify.success('tax.codes.deleted', { code: c.code });
      await this.router.navigateByUrl('/tax/codes');
    } catch (error) {
      this.notify.error(error);
    }
  }

  // ---- Rates -----------------------------------------------------------------------------------

  protected editRate(rate: TaxRatePeriod | 'new'): void {
    this.rateError.set(null);
    this.rateForm.reset(rate === 'new' ? { validFrom: null, validTo: null, rate: this.zero() ? 0 : null } : { validFrom: rate.validFrom, validTo: rate.validTo, rate: rate.rate });
    this.rateEditing.set(rate);
  }

  protected async saveRate(): Promise<void> {
    const c = this.code();
    const editing = this.rateEditing();
    const v = this.rateForm.getRawValue();
    if (!c || !editing || this.rateForm.invalid || !v.validFrom) {
      this.rateForm.markAllAsTouched();
      return;
    }
    if (v.validTo && v.validTo < v.validFrom) {
      this.rateForm.controls.validTo.setErrors({ server: 'AFTER_FROM' });
      return;
    }
    this.rateBusy.set(true);
    this.rateError.set(null);
    try {
      const body = { validFrom: v.validFrom, validTo: v.validTo, rate: v.rate ?? 0 };
      const saved = editing === 'new' ? await this.api.addRate(c.id, body) : await this.api.updateRate(c.id, editing.id!, body);
      this.lookups.invalidate('taxCodes');
      this.rateEditing.set(null);
      this.notify.success('tax.codes.rateSaved');
      this.code.set(saved);
      void this.chatter()?.reload();
    } catch (error) {
      if (!applyServerErrors(this.rateForm, ApiError.from(error))) this.rateError.set(this.errors.describe(error));
    } finally {
      this.rateBusy.set(false);
    }
  }

  protected async removeRate(rate: TaxRatePeriod): Promise<void> {
    const c = this.code();
    if (!c || !rate.id) return;
    const ok = await this.confirm.ask({ titleKey: 'tax.codes.deleteRateTitle', messageKey: 'tax.codes.deleteRateText', acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      this.code.set(await this.api.deleteRate(c.id, rate.id));
      this.lookups.invalidate('taxCodes');
      this.notify.success('tax.codes.rateDeleted');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
