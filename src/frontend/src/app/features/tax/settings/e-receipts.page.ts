import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TaxApi } from '../../../core/api/api-tax';
import type { EtaEnvironment, EtaReceiptProfile, EtaReceiptSettingsDto } from '../../../core/api/api-tax.types';
import { ApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkPasswordInput } from '../../../shared/ui/password-input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSwitch } from '../../../shared/ui/switch';
import { CompanyScope, CompanySelect } from '../../accounting/common/company-scope';
import { BranchTaxDialog } from '../einvoice/branch-tax-dialog';
import { TAX, TAX_MODULE } from '../tax.access';

/** Which screen fixes an e-receipt issue of a branch. */
export function eReceiptFix(field: string): 'settings' | 'branch' | 'company' {
  if (field === 'seller.rin') return 'settings';
  if (field === 'seller.companyTradeName') return 'company';
  return 'branch';
}

/**
 * Egyptian e-receipts (D11, ADR 0015 §14): whether the company's tills issue them and from when, the ETA
 * environment and the QR portal, the RIN and activity code, the buyer-ID threshold; the ERP-channel
 * credentials, which are stored encrypted and never shown again; and what each branch still misses.
 */
@Component({
  selector: 'mk-e-receipts-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, NamePipe, CanDirective, CompanySelect, BranchTaxDialog, Badge, EnterNext, Field, FormSection, Icon, MkButton, MkDatePicker, MkDialog, MkDialogFooter, MkInput, MkNumberInput, MkPasswordInput, MkRadioGroup, MkSwitch, SettingsPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './e-receipts.page.html',
  styleUrl: './e-receipts.page.scss',
})
export class EReceiptsPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  protected readonly i18n = inject(I18n);
  protected readonly scope = inject(CompanyScope);
  private readonly fb = inject(FormBuilder);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly canEdit = computed(() => this.session.can(perm(TAX.setup, 'edit'), TAX_MODULE));
  protected readonly canBranch = computed(() => this.session.can('org.branches.edit', 'organization') && this.session.can('org.branches.view', 'organization'));

  protected readonly form = this.fb.nonNullable.group({
    enabled: [false],
    enabledFrom: [null as string | null],
    environment: ['Production' as EtaEnvironment],
    portalUrl: ['', [Validators.maxLength(200), Validators.pattern(/^https?:\/\/\S+$/)]],
    rin: ['', Validators.pattern(/^\d{9}$/)],
    activityCode: ['', [Validators.maxLength(10), Validators.pattern(/^[0-9A-Za-z]+$/)]],
    buyerIdThreshold: [150000 as number | null, [Validators.min(0)]],
  });

  protected readonly settings = settingsForm<EtaReceiptSettingsDto>(this.form, {
    load: async () => this.api.eReceiptSettings(await this.scope.whenReady()),
    apply: (s) =>
      this.form.reset({
        enabled: s.enabled,
        enabledFrom: s.enabledFrom,
        environment: s.environment,
        portalUrl: s.portalUrl ?? '',
        rin: s.rin ?? '',
        activityCode: s.activityCode ?? '',
        buyerIdThreshold: s.buyerIdThreshold,
      }),
    save: (): Promise<EtaReceiptSettingsDto> => {
      const v = this.form.getRawValue();
      return this.api.saveEReceiptSettings(this.settings.value()!.companyId, {
        enabled: v.enabled,
        enabledFrom: v.enabled ? v.enabledFrom : v.enabledFrom || null,
        environment: v.environment,
        portalUrl: v.portalUrl.trim() || null,
        rin: v.rin.trim() || null,
        activityCode: v.activityCode.trim() || null,
        buyerIdThreshold: v.buyerIdThreshold ?? 0,
        rowVersion: this.settings.value()?.rowVersion ?? null,
      });
    },
    canEdit: () => this.canEdit() && this.scope.country() === 'EG',
    savedKey: 'tax.eReceipts.saved',
  });
  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected readonly environmentOptions = computed(() => [
    { value: 'Production' as const, label: this.i18n.t('tax.eReceipts.production') },
    { value: 'PreProduction' as const, label: this.i18n.t('tax.eReceipts.preProduction') },
  ]);
  protected readonly blocking = computed(() => (this.settings.value()?.branches ?? []).filter((b) => b.issues.length));

  // ---- Credentials (write-only)
  protected readonly credentialsOpen = signal(false);
  protected readonly credentialsBusy = signal(false);
  protected readonly credentialsError = signal<string | null>(null);
  protected readonly credentials = this.fb.nonNullable.group({
    clientId: ['', [Validators.required, Validators.maxLength(200)]],
    clientSecret: ['', [Validators.required, Validators.maxLength(500)]],
  });

  // ---- A branch's receipts
  protected readonly editingBranch = signal<string | null>(null);
  protected readonly profile = signal<EtaReceiptProfile | null>(null);
  protected readonly profileOpen = signal(false);

  constructor() {
    let first = true;
    effect(() => {
      this.scope.companyId();
      untracked(() => {
        if (!first) void this.settings.load();
        first = false;
      });
    });
  }

  protected issueText(field: string, code: string, detail?: string | null): string {
    const name = this.i18n.t(`tax.eReceipts.fields.${field.replace(/^seller\./, '').replace(/\./g, '_')}`);
    return this.i18n.t(`tax.eReceipts.issue.${code === 'TAX_ETA_REQUIRED' ? 'required' : code === 'TAX_ETA_TOO_LONG' ? 'tooLong' : 'invalid'}`, { field: name, max: detail ?? '' });
  }

  protected address(p: EtaReceiptProfile): string {
    const a = p.seller.branchAddress;
    return [a?.street, a?.buildingNumber, a?.regionCity, a?.governate, a?.postalCode].filter(Boolean).join('، ') || '—';
  }

  protected fixOf(field: string): 'settings' | 'branch' | 'company' {
    return eReceiptFix(field);
  }

  protected openCredentials(): void {
    this.credentials.reset({ clientId: '', clientSecret: '' });
    this.credentialsError.set(null);
    this.credentialsOpen.set(true);
  }

  protected async saveCredentials(): Promise<void> {
    const s = this.settings.value();
    if (!s || this.credentials.invalid) {
      this.credentials.markAllAsTouched();
      return;
    }
    this.credentialsBusy.set(true);
    this.credentialsError.set(null);
    try {
      const v = this.credentials.getRawValue();
      await this.api.saveEReceiptCredentials(s.companyId, { clientId: v.clientId.trim(), clientSecret: v.clientSecret.trim() });
      // The secret leaves the page at once; only "saved" and the id's hint come back.
      this.credentials.reset({ clientId: '', clientSecret: '' });
      this.credentialsOpen.set(false);
      this.notify.success('tax.eReceipts.credentialsSaved');
      await this.settings.load();
    } catch (error) {
      if (!applyServerErrors(this.credentials, ApiError.from(error))) this.credentialsError.set(this.errors.describe(error));
    } finally {
      this.credentialsBusy.set(false);
    }
  }

  protected async deleteCredentials(): Promise<void> {
    const s = this.settings.value();
    if (!s) return;
    const ok = await this.confirm.ask({ titleKey: 'tax.eReceipts.deleteCredentialsTitle', messageKey: 'tax.eReceipts.deleteCredentialsText', acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteEReceiptCredentials(s.companyId);
      this.notify.success('tax.eReceipts.credentialsDeleted');
      await this.settings.load();
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async showProfile(branchId: string): Promise<void> {
    const s = this.settings.value();
    if (!s) return;
    this.profile.set(null);
    this.profileOpen.set(true);
    try {
      this.profile.set(await this.api.eReceiptProfile(s.companyId, branchId));
    } catch (error) {
      this.profileOpen.set(false);
      this.notify.error(error);
    }
  }
}
