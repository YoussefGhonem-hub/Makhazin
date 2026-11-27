import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError, isApiError } from '../../core/api/api-error';
import { PartnersApi } from '../../core/api/api-partners';
import type { DuplicateWarning, PartnerDto, PartnerGroupDto, PaymentTermDto } from '../../core/api/api-partners.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { CustomFields } from '../../shared/document/custom-fields';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { Lookups } from '../../shared/lookups/lookups';
import { CurrencyPicker } from '../../shared/pickers';
import { MkButton, MkIconButton } from '../../shared/ui/button';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Field } from '../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import type { SelectOption } from '../../shared/ui/options';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { SaveBar } from '../../shared/ui/save-bar';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../shared/ui/submit-button';
import { MkSwitch } from '../../shared/ui/switch';
import { dirtyCounter } from '../../shared/util/loadable';
import { COUNTRY_CODES, addressForm, bankForm, contactForm, countryName, fillPartnerForm, keepOneDefault, partnerForm, saveRequest } from './partner-model';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';

export const PARTNER_ENTITY = 'bp.partner';

/**
 * A customer, a vendor or both (P6): identity, tax numbers checked per country, currency, posting group and
 * payment terms (per role), contacts, addresses, bank accounts and the tenant's own fields. A tax number or
 * phone another partner has is a warning, not an error (branches of one company share a tax number).
 */
@Component({
  selector: 'mk-partner-form-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DigitsPipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkSelect,
    MkSwitch,
    MkCheckbox,
    MkRadioGroup,
    MkButton,
    MkIconButton,
    CurrencyPicker,
    CustomFields,
    SaveBar,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './partner-form.page.html',
  styleUrl: './partner-form.page.scss',
})
export class PartnerFormPage implements HasUnsavedChanges {
  private readonly api = inject(PartnersApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);
  /** Query parameter of a new partner: `customer` or `vendor`. */
  readonly role = input<string | null>(null);

  protected readonly entity = PARTNER_ENTITY;
  protected readonly isNew = computed(() => !this.id());
  protected readonly canEdit = computed(() => this.session.can(perm(PARTNERS.partners, this.isNew() ? 'create' : 'edit'), PARTNERS_MODULE));
  /** Groups and payment terms show to users who may see the set-up; others keep what the partner has. */
  protected readonly canSetup = computed(() => this.session.can(perm(PARTNERS.setup, 'view'), PARTNERS_MODULE));

  protected readonly partner = signal<PartnerDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.partner() ? 'content' : 'loading'));
  protected readonly conflict = signal(false);
  protected readonly groups = signal<PartnerGroupDto[]>([]);
  protected readonly terms = signal<PaymentTermDto[]>([]);
  protected readonly duplicates = signal<DuplicateWarning[]>([]);

  protected readonly form = partnerForm();
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  /** Bumped as rows are added, removed or marked default. */
  protected readonly tick = signal(0);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saved = false;

  protected readonly types = computed(() => (['Business', 'Person', 'Foreign'] as const).map((value) => ({ value, label: this.i18n.t(`partners.types.${value}`) })));
  protected readonly addressKinds = computed<SelectOption<string>[]>(() => (['Billing', 'Shipping', 'Other'] as const).map((value) => ({ value, label: this.i18n.t(`partners.addressKinds.${value}`) })));
  protected readonly countries = computed<SelectOption<string>[]>(() => {
    const locale = this.i18n.locale();
    const current = this.partner()?.country;
    const codes = current && !(COUNTRY_CODES as readonly string[]).includes(current) ? [current, ...COUNTRY_CODES] : COUNTRY_CODES;
    return codes.map((value) => ({ value, label: countryName(value, locale), hint: value }));
  });
  protected readonly groupOptions = computed<SelectOption<string>[]>(() =>
    this.groups()
      .filter((g) => g.isActive || g.id === this.partner()?.partnerGroupId)
      .map((g) => ({ value: g.id, label: this.i18n.name(g), hint: g.code })),
  );
  protected readonly termOptions = computed<SelectOption<string>[]>(() => {
    const used = new Set([this.partner()?.paymentTermId, ...(this.partner()?.roles ?? []).map((r) => r.paymentTermId)]);
    return this.terms()
      .filter((t) => t.isActive || used.has(t.id))
      .map((t) => ({ value: t.id, label: this.i18n.name(t), hint: t.code }));
  });
  protected readonly isCustomer = signal(true);
  protected readonly isVendor = signal(false);
  protected readonly country = signal('EG');
  protected readonly type = signal('Business');
  protected readonly taxLabel = computed(() => (this.country() === 'SA' && this.type() !== 'Foreign' ? 'partners.fields.vatNumber' : 'partners.fields.taxNumber'));
  protected readonly taxHint = computed(() => this.idHint('tax'));
  protected readonly idHintText = computed(() => this.idHint('id'));
  protected readonly registrationHint = computed(() => this.idHint('registration'));

  constructor() {
    const { controls } = this.form;
    controls.roles.valueChanges.subscribe((v) => {
      this.isCustomer.set(!!v.isCustomer);
      this.isVendor.set(!!v.isVendor);
    });
    // The ids are checked against the country and the type: a change of either re-checks them.
    const recheck = () => {
      this.country.set(controls.country.value);
      this.type.set(controls.type.value);
      for (const c of [controls.taxNumber, controls.nationalId, controls.commercialRegistration]) c.updateValueAndValidity({ emitEvent: false });
      this.checkSoon();
    };
    controls.country.valueChanges.subscribe(recheck);
    controls.type.valueChanges.subscribe(recheck);
    for (const c of [controls.taxNumber, controls.phone, controls.mobile]) c.valueChanges.subscribe(() => this.checkSoon());
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    warnBeforeUnload(() => this.hasUnsavedChanges());

    effect(() => {
      const id = this.id();
      untracked(() => (id ? void this.load() : this.startNew()));
    });
    effect(() => {
      if (this.canSetup()) untracked(() => void this.loadSetup());
    });
    effect(() => {
      const country = this.branches.company()?.country;
      if (country && untracked(() => this.isNew() && !this.form.controls.country.dirty)) {
        untracked(() => {
          this.form.controls.country.setValue(country);
          this.dirty.markPristine();
        });
      }
    });
  }

  hasUnsavedChanges(): boolean {
    return !this.saved && this.canEdit() && this.dirty.count() > 0;
  }

  private idHint(field: 'tax' | 'id' | 'registration'): string | null {
    if (this.type() === 'Foreign') return null;
    const country = this.country();
    return country === 'EG' || country === 'SA' ? this.i18n.t(`partners.idHints.${country}.${field}`) : null;
  }

  private startNew(): void {
    this.partner.set(null);
    const vendor = this.role() === 'vendor';
    this.form.controls.roles.setValue({ isCustomer: !vendor, isVendor: vendor });
    this.form.controls.country.setValue(this.branches.company()?.country ?? 'EG');
    this.dirty.markPristine();
    if (!this.canEdit()) this.form.disable();
  }

  private async loadSetup(): Promise<void> {
    const [groups, terms] = await Promise.all([this.api.groups().catch(() => []), this.api.paymentTerms().catch(() => [])]);
    this.groups.set(groups);
    this.terms.set(terms);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id) return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      this.apply(await this.api.partner(id));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(partner: PartnerDto): void {
    this.partner.set(partner);
    fillPartnerForm(this.form, partner);
    this.duplicates.set(partner.warnings);
    if (this.canEdit()) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  // ---- Duplicate warnings ---------------------------------------------------------------------

  private checkSoon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check(), 500);
  }

  private async check(): Promise<void> {
    const v = this.form.getRawValue();
    if (!this.form.dirty || !(v.taxNumber.trim() || v.phone.trim() || v.mobile.trim())) return;
    if (!this.session.can(perm(PARTNERS.partners, 'view'), PARTNERS_MODULE)) return;
    try {
      const result = await this.api.check({
        partnerId: this.partner()?.id ?? null,
        type: v.type,
        country: v.country,
        taxNumber: v.taxNumber,
        nationalId: v.nationalId,
        commercialRegistration: v.commercialRegistration,
        phone: v.phone,
        mobile: v.mobile,
      });
      this.duplicates.set(result.duplicates);
    } catch {
      // The check only warns: the save has the last word.
    }
  }

  // ---- Rows -----------------------------------------------------------------------------------

  protected addAddress(): void {
    const array = this.form.controls.addresses;
    array.push(addressForm({}, this.form.controls.country.value, array.length === 0));
    this.rowAdded(array, 'address');
  }

  protected addContact(): void {
    const array = this.form.controls.contacts;
    array.push(contactForm({}, array.length === 0));
    this.rowAdded(array, 'contact');
  }

  protected addBank(): void {
    const array = this.form.controls.bankAccounts;
    array.push(bankForm({}, array.length === 0));
    this.rowAdded(array, 'bank');
  }

  private rowAdded(array: FormArray, prefix: string): void {
    array.markAsDirty();
    this.tick.update((n) => n + 1);
    const id = `${prefix}-${array.length - 1}-first`;
    setTimeout(() => document.getElementById(id)?.focus());
  }

  protected removeRow(array: FormArray, index: number): void {
    array.removeAt(index);
    array.markAsDirty();
    this.tick.update((n) => n + 1);
  }

  protected oneDefault(array: FormArray, index: number, field: 'isDefault' | 'isPrimary', chosen: boolean): void {
    if (chosen) keepOneDefault(array, index, field);
  }

  // ---- Save -----------------------------------------------------------------------------------

  protected discard(): void {
    const partner = this.partner();
    this.saveError.set(null);
    if (partner) {
      this.form.reset();
      this.apply(partner);
    } else {
      this.saved = true;
      void this.router.navigateByUrl('/partners');
    }
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      setTimeout(() => document.querySelector<HTMLElement>('mk-partner-form-page .mk-field--invalid')?.scrollIntoView({ block: 'center' }));
      return;
    }
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const current = this.partner();
      const body = saveRequest(this.form, current?.rowVersion ?? null);
      const saved = current ? await this.api.update(current.id, body) : await this.api.create(body);
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.lookups.invalidate('partners');
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 900);
      this.apply(saved);
      if (!fields) return;
      this.saved = true;
      this.notify.success(current ? 'partners.form.saved' : 'partners.form.created', { name: this.i18n.name(saved), code: saved.code });
      await this.router.navigate(['/partners', saved.id], { replaceUrl: true });
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return;
      }
      if (applyServerErrors(this.form, ApiError.from(failure))) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.errors.describe(failure));
    }
  }
}
