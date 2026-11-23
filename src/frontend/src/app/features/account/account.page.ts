import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthApi, MeApi } from '../../core/api/api';
import type { DigitStyle, SessionDto, ThemeMode } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { formatNumber } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { PreferencesSync } from '../../core/session/preferences-sync.service';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService, type Locale } from '../../core/theme/preferences.service';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { Field } from '../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { SaveBar } from '../../shared/ui/save-bar';
import { Shake } from '../../shared/ui/shake';
import { SkeletonList } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { PASSWORD_VALIDATORS, matchValidator } from '../auth/reset-password.page';
import { TwoFactorSetupPanel } from '../auth/two-factor-setup-panel';
import { NotificationPreferences } from './notification-preferences';
import { MkInput } from '../../shared/ui/input';
import { MkPasswordInput } from '../../shared/ui/password-input';
import { MkDialog } from '../../shared/ui/dialog';
import { MkRadioGroup } from '../../shared/ui/radio';
import { MK_TABS } from '../../shared/ui/tabs';

type Tab = 'profile' | 'preferences' | 'security' | 'sessions';

/** My account: profile, preferences, password and 2FA, and the signed-in devices. */
@Component({
  selector: 'mk-account-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    MK_TABS,
    MkInput,
    MkRadioGroup,
    MkDialog,
    TranslatePipe,
    DatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    SaveBar,
    SubmitButton,
    Shake,
    Icon,
    Badge,
    MkPasswordInput,
    TwoFactorSetupPanel,
    NotificationPreferences,
    StateSwitcher,
    StateTemplate,
    SkeletonList,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account.page.html',
  styleUrl: './account.page.scss',
})
export class AccountPage {
  private readonly meApi = inject(MeApi);
  private readonly authApi = inject(AuthApi);
  protected readonly session = inject(SessionService);
  protected readonly prefs = inject(PreferencesService);
  private readonly sync = inject(PreferencesSync);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly tab = input<Tab | null>(null);
  protected readonly current = signal<Tab>('profile');

  // Profile
  protected readonly profile = this.fb.group({
    displayName: ['', [Validators.required, Validators.maxLength(120)]],
    phone: ['', [Validators.pattern(/^\+?[0-9 ]{8,20}$/)]],
  });
  protected readonly profileStatus = signal<SubmitStatus>('idle');
  protected readonly profileFailures = signal(0);
  protected readonly profileError = signal<string | null>(null);
  protected readonly profileDirty = signal(0);

  // Preferences
  protected readonly languages = computed(() => [
    { value: 'ar', label: this.i18n.t('prefs.arabic') },
    { value: 'en', label: this.i18n.t('prefs.english') },
  ]);
  protected readonly themes = computed(() => [
    { value: 'System', label: this.i18n.t('prefs.themeSystem') },
    { value: 'Light', label: this.i18n.t('prefs.themeLight') },
    { value: 'Dark', label: this.i18n.t('prefs.themeDark') },
  ]);
  protected readonly digits = computed(() => [
    { value: 'Western', label: formatNumber(1234.5, this.prefs.locale(), 'Western', { minimumFractionDigits: 2 }) },
    { value: 'ArabicIndic', label: formatNumber(1234.5, this.prefs.locale(), 'ArabicIndic', { minimumFractionDigits: 2 }) },
  ]);

  // Password
  protected readonly password = this.fb.group({
    currentPassword: ['', [Validators.required]],
    newPassword: ['', PASSWORD_VALIDATORS],
    confirm: ['', [Validators.required, matchValidator('newPassword')]],
  });
  protected readonly passwordStatus = signal<SubmitStatus>('idle');
  protected readonly passwordFailures = signal(0);
  protected readonly passwordError = signal<string | null>(null);

  // 2FA
  protected readonly settingUp = signal(false);
  protected readonly disabling = signal(false);
  protected readonly disableForm = this.fb.group({ password: ['', [Validators.required]] });
  protected readonly disableStatus = signal<SubmitStatus>('idle');
  protected readonly disableError = signal<string | null>(null);

  // Sessions
  protected readonly sessions = signal<SessionDto[]>([]);
  protected readonly sessionsLoading = signal(false);
  protected readonly sessionsError = signal<string | null>(null);
  protected readonly sessionsState = computed<ViewState>(() =>
    this.sessionsError() ? 'error' : this.sessionsLoading() && !this.sessions().length ? 'loading' : 'content',
  );

  constructor() {
    effect(() => {
      const tab = this.tab();
      if (tab && ['profile', 'preferences', 'security', 'sessions'].includes(tab)) this.current.set(tab);
    });
    effect(() => {
      const user = this.session.user();
      if (user && !this.profile.dirty) {
        this.profile.reset({ displayName: user.displayName, phone: user.phone ?? '' });
      }
    });
    this.profile.valueChanges.subscribe(() => {
      const user = this.session.user();
      const v = this.profile.getRawValue();
      this.profileDirty.set((v.displayName !== (user?.displayName ?? '') ? 1 : 0) + (v.phone !== (user?.phone ?? '') ? 1 : 0));
    });
    effect(() => {
      if (this.current() === 'sessions') void this.loadSessions();
    });
  }

  protected select(tab: Tab): void {
    this.current.set(tab);
    void this.router.navigate([], { queryParams: { tab }, replaceUrl: true });
  }

  protected discardProfile(): void {
    const user = this.session.user();
    this.profile.reset({ displayName: user?.displayName ?? '', phone: user?.phone ?? '' });
    this.profileError.set(null);
  }

  protected async saveProfile(): Promise<void> {
    this.profileError.set(null);
    if (this.profile.invalid) {
      this.profile.markAllAsTouched();
      this.profileFailures.update((n) => n + 1);
      return;
    }
    this.profileStatus.set('loading');
    try {
      const v = this.profile.getRawValue();
      await this.meApi.updateProfile({ displayName: v.displayName.trim(), phone: v.phone.trim() || null });
      await this.session.reload();
      this.profileStatus.set('success');
      setTimeout(() => {
        this.profileStatus.set('idle');
        this.discardProfile();
      }, 900);
    } catch (error) {
      this.profileStatus.set('idle');
      this.profileFailures.update((n) => n + 1);
      if (!applyServerErrors(this.profile, error)) this.profileError.set(this.errors.describe(error));
    }
  }

  protected setLocale(locale: Locale): void {
    void this.sync.setLocale(locale);
  }

  protected setTheme(mode: ThemeMode): void {
    void this.sync.setTheme(mode);
  }

  protected setDigits(style: DigitStyle): void {
    void this.sync.setDigits(style);
  }

  protected async changePassword(): Promise<void> {
    this.passwordError.set(null);
    this.password.controls.confirm.updateValueAndValidity();
    if (this.password.invalid) {
      this.password.markAllAsTouched();
      this.passwordFailures.update((n) => n + 1);
      return;
    }
    this.passwordStatus.set('loading');
    try {
      const v = this.password.getRawValue();
      await this.authApi.changePassword(v.currentPassword, v.newPassword);
      this.passwordStatus.set('success');
      this.notify.success('account.passwordChanged');
      void this.session.reload();
      setTimeout(() => {
        this.passwordStatus.set('idle');
        this.password.reset();
      }, 900);
    } catch (error) {
      this.passwordStatus.set('idle');
      this.passwordFailures.update((n) => n + 1);
      if (!applyServerErrors(this.password, error)) {
        this.passwordError.set(this.errors.describe(error));
      }
    }
  }

  protected async twoFactorDone(): Promise<void> {
    this.settingUp.set(false);
    await this.session.reload();
    this.notify.success('auth.setup.enabled');
  }

  protected async disableTwoFactor(): Promise<void> {
    this.disableError.set(null);
    if (this.disableForm.invalid) {
      this.disableForm.markAllAsTouched();
      return;
    }
    this.disableStatus.set('loading');
    try {
      await this.authApi.disableTwoFactor(this.disableForm.getRawValue().password);
      this.disableStatus.set('success');
      await this.session.reload();
      this.notify.success('account.twoFactorDisabled');
      setTimeout(() => {
        this.disabling.set(false);
        this.disableStatus.set('idle');
        this.disableForm.reset();
      }, 600);
    } catch (error) {
      this.disableStatus.set('idle');
      this.disableError.set(this.errors.describe(error));
    }
  }

  protected async loadSessions(): Promise<void> {
    this.sessionsLoading.set(true);
    this.sessionsError.set(null);
    try {
      this.sessions.set(await this.authApi.sessions());
    } catch (error) {
      this.sessionsError.set(this.errors.describe(error));
    } finally {
      this.sessionsLoading.set(false);
    }
  }

  protected async revoke(session: SessionDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'account.revokeTitle', messageKey: 'account.revokeMessage', params: { device: session.deviceName ?? '' }, acceptKey: 'account.revoke', danger: true });
    if (!ok) return;
    try {
      await this.authApi.revokeSession(session.id);
      this.sessions.update((list) => list.filter((s) => s.id !== session.id));
      this.notify.success('account.revoked');
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async signOutEverywhere(): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'account.logoutAllTitle', messageKey: 'account.logoutAllMessage', acceptKey: 'account.logoutAll', danger: true });
    if (!ok) return;
    try {
      await this.authApi.logoutAll();
    } catch (error) {
      this.notify.error(error);
      return;
    }
    this.session.expire();
  }
}
