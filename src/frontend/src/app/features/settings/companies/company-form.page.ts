import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { OrganizationApi } from '../../../core/api/api';
import { ApiError } from '../../../core/api/api-error';
import type { BranchDto, CompanyDto, SaveCompanyRequest } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Pressable } from '../../../shared/ui/pressable';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { MkInput } from '../../../shared/ui/input';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { CustomFields } from '../../../shared/document/custom-fields';

export const CURRENCIES = ['EGP', 'SAR', 'USD', 'EUR', 'AED'];
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_LOGO = 2 * 1024 * 1024;

/**
 * A company (P1): legal names in Arabic and English, tax and registration numbers, country, base
 * currency, fiscal-year start and logo. Saves carry the row version, so a stale save fails with
 * CONCURRENCY_CONFLICT and the user reloads.
 */
@Component({
  selector: 'mk-company-form-page',
  imports: [
    CustomFields,
    ReactiveFormsModule,
    RouterLink,
    MkInput,
    MkSelect,
    MkSwitch,
    TranslatePipe,
    NamePipe,
    DigitsPipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    SaveBar,
    Icon,
    Badge,
    Pressable,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    EmptyState,
    CanDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './company-form.page.html',
  styleUrl: '../settings-forms.scss',
})
export class CompanyFormPage implements OnInit {
  private readonly api = inject(OrganizationApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branchContext = inject(BranchContext);
  private readonly destroyRef = inject(DestroyRef);

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'org.companies.create' : 'org.companies.edit'));

  protected readonly company = signal<CompanyDto | null>(null);
  protected readonly branches = signal<BranchDto[] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.company() ? 'content' : 'loading'));
  protected readonly conflict = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9_-]+$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    taxNumber: ['', [Validators.maxLength(30)]],
    commercialRegistration: ['', [Validators.maxLength(30)]],
    country: ['EG', [Validators.required]],
    baseCurrency: ['EGP', [Validators.required]],
    fiscalYearStartMonth: [1, [Validators.required]],
    phone: ['', [Validators.maxLength(30)]],
    email: ['', [Validators.email]],
    address: ['', [Validators.maxLength(500)]],
    isActive: [true],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);

  protected readonly logoUrl = signal<string | null>(null);
  protected readonly uploading = signal(false);

  protected readonly countries = computed(() => [
    { value: 'EG', label: this.i18n.t('countries.EG') },
    { value: 'SA', label: this.i18n.t('countries.SA') },
  ]);
  protected readonly currencies = CURRENCIES.map((c) => ({ value: c, label: c }));
  protected readonly months = computed(() =>
    Array.from({ length: 12 }, (_, i) => ({
      value: i + 1,
      label: new Intl.DateTimeFormat(this.i18n.locale() === 'ar' ? 'ar-EG' : 'en-US', { month: 'long' }).format(new Date(2026, i, 1)),
    })),
  );

  constructor() {
    this.form.controls.country.valueChanges.subscribe((country) => {
      // A Saudi company works in riyals, an Egyptian one in pounds, unless chosen otherwise.
      const currency = this.form.controls.baseCurrency;
      if (!currency.dirty) currency.setValue(country === 'SA' ? 'SAR' : 'EGP');
    });
    this.destroyRef.onDestroy(() => {
      const url = this.logoUrl();
      if (url) URL.revokeObjectURL(url);
    });
  }

  ngOnInit(): void {
    if (!this.isNew()) {
      void this.load();
    } else {
      this.dirty.markPristine();
    }
    if (!this.canEdit()) this.form.disable();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const company = await this.api.company(this.id()!);
      this.apply(company);
      void this.loadBranches(company.id);
      if (company.hasLogo) void this.loadLogo(company.id);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(company: CompanyDto): void {
    this.company.set(company);
    this.form.reset({
      code: company.code,
      nameAr: company.nameAr,
      nameEn: company.nameEn,
      taxNumber: company.taxNumber ?? '',
      commercialRegistration: company.commercialRegistration ?? '',
      country: company.country,
      baseCurrency: company.baseCurrency,
      fiscalYearStartMonth: company.fiscalYearStartMonth,
      phone: company.phone ?? '',
      email: company.email ?? '',
      address: company.address ?? '',
      isActive: company.isActive,
    });
    this.dirty.markPristine();
  }

  private async loadBranches(companyId: string): Promise<void> {
    if (!this.session.can('org.branches.view')) return;
    try {
      this.branches.set(await this.api.branches(companyId));
    } catch {
      this.branches.set([]);
    }
  }

  private async loadLogo(companyId: string): Promise<void> {
    try {
      const blob = await this.api.logo(companyId);
      const old = this.logoUrl();
      if (old) URL.revokeObjectURL(old);
      this.logoUrl.set(URL.createObjectURL(blob));
    } catch {
      this.logoUrl.set(null);
    }
  }

  protected discard(): void {
    const company = this.company();
    if (company) {
      this.apply(company);
    } else {
      void this.router.navigateByUrl('/settings/companies');
    }
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const body: SaveCompanyRequest = {
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      taxNumber: v.taxNumber.trim() || null,
      commercialRegistration: v.commercialRegistration.trim() || null,
      country: v.country,
      baseCurrency: v.baseCurrency,
      fiscalYearStartMonth: Number(v.fiscalYearStartMonth),
      phone: v.phone.trim() || null,
      email: v.email.trim() || null,
      address: v.address.trim() || null,
      isActive: v.isActive,
      rowVersion: this.company()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createCompany(body) : await this.api.updateCompany(this.id()!, body);
      this.status.set('success');
      this.apply(saved);
      this.branchContext.refresh();
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('org.company.created');
        await this.router.navigate(['/settings/companies', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(error).code === 'CONCURRENCY_CONFLICT') {
        this.conflict.set(true);
      }
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const company = this.company();
    if (!company) return;
    const ok = await this.confirm.ask({ titleKey: 'org.company.deleteTitle', messageKey: 'org.company.deleteMessage', params: { name: this.i18n.name(company) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteCompany(company.id);
      this.notify.success('org.company.deleted');
      this.branchContext.refresh();
      await this.router.navigateByUrl('/settings/companies');
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async uploadLogo(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const company = this.company();
    if (!file || !company) return;
    if (!LOGO_TYPES.includes(file.type) || file.size > MAX_LOGO) {
      this.notify.error(new ApiError(400, 'INVALID_IMAGE'));
      return;
    }
    this.uploading.set(true);
    try {
      await this.api.uploadLogo(company.id, file);
      await this.loadLogo(company.id);
      this.notify.success('org.company.logoUpdated');
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.uploading.set(false);
    }
  }
}
