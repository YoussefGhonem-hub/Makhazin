import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AccessApi } from '../../core/api/api-access';
import type { SecuritySettingsDto } from '../../core/api/api-access.types';
import { TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../shared/forms/settings-form';
import type { HasUnsavedChanges } from '../../shared/forms/unsaved-changes';
import { MkButton } from '../../shared/ui/button';
import { Field } from '../../shared/ui/form/field';
import { FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkNumberInput } from '../../shared/ui/number-input';
import { MkSwitch } from '../../shared/ui/switch';
import { IDLE_MAX_MINUTES, IDLE_MIN_MINUTES } from './idle-sign-out';

/** Common idle periods offered as one-tap choices. */
const PRESETS = [15, 30, 60, 240] as const;

/**
 * Settings → Security (ADR 0012 §12): the idle sign-out period (5–1440 minutes, or off) that the server
 * enforces on refresh and the app enforces with its own timer, and where trusted devices and two-step
 * sign-in are set.
 */
@Component({
  selector: 'mk-security-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, SettingsPage, FormSection, Field, MkNumberInput, MkSwitch, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'access.security.title' | t" [subtitle]="'access.security.hint' | t">
      <form [formGroup]="form" (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'access.security.idle' | t" [description]="'access.security.idleHint' | t" [columns]="1">
          <mk-switch inputId="idle-on" formControlName="idleOn" [label]="'access.security.idleOn' | t" />
          @if (idleOn()) {
            <mk-field for="idle-minutes" [label]="'access.security.idleMinutes' | t" [hint]="'access.security.idleRange' | t" [control]="form.controls.idleTimeoutMinutes" required>
              <mk-number-input inputId="idle-minutes" formControlName="idleTimeoutMinutes" [min]="min" [max]="max" [suffix]="'access.security.minutes' | t" showButtons />
            </mk-field>
            @if (settings.editable()) {
              <div class="presets" role="group" [attr.aria-label]="'access.security.presets' | t">
                @for (minutes of presets; track minutes) {
                  <button type="button" mkButton="tonal" size="sm" [attr.aria-pressed]="idleMinutes() === minutes" (click)="pick(minutes)">
                    {{ 'access.security.presetMinutes' | t: { count: minutes } }}
                  </button>
                }
              </div>
            }
          }
        </mk-form-section>
      </form>
      <mk-form-section [title]="'access.security.devicesTitle' | t" [columns]="1">
        <p class="text">{{ 'access.security.devicesText' | t }}</p>
        <p class="text">{{ 'access.security.twoFactorText' | t }}</p>
        <div class="links">
          @if (canDevices()) {
            <a routerLink="/settings/devices" class="link"><mk-icon name="laptop" [size]="16" />{{ 'access.security.devicesLink' | t }}</a>
          }
          @if (session.can('identity.roles.view')) {
            <a routerLink="/settings/roles" class="link"><mk-icon name="shield" [size]="16" />{{ 'access.security.rolesLink' | t }}</a>
          }
        </div>
      </mk-form-section>
    </mk-settings-page>
  `,
  styles: `
    .presets { display: flex; flex-wrap: wrap; gap: 8px; }
    .presets [aria-pressed='true'] { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    .text { margin: 0; font: var(--mk-body-m); }
    .links { display: flex; flex-wrap: wrap; gap: 8px 20px; }
    .link { display: inline-flex; align-items: center; gap: 6px; color: var(--mk-primary); font: var(--mk-label-l); text-decoration: none; }
    .link:hover { text-decoration: underline; }
  `,
})
export class SecurityPage implements HasUnsavedChanges {
  private readonly api = inject(AccessApi);
  protected readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly min = IDLE_MIN_MINUTES;
  protected readonly max = IDLE_MAX_MINUTES;
  protected readonly presets = PRESETS;
  protected readonly canDevices = computed(() => this.session.can('identity.devices.view', 'identity'));

  protected readonly form = this.fb.group({
    idleOn: [false],
    idleTimeoutMinutes: this.fb.control<number | null>(null),
  });

  /** The form values as signals: the OnPush view follows them, also when a load resets the form. */
  protected readonly idleOn = toSignal(this.form.controls.idleOn.valueChanges, { initialValue: false });
  protected readonly idleMinutes = toSignal(this.form.controls.idleTimeoutMinutes.valueChanges, { initialValue: null as number | null });

  protected readonly settings = settingsForm<SecuritySettingsDto>(this.form, {
    load: () => this.api.securitySettings(),
    apply: (s) => this.form.reset({ idleOn: s.idleTimeoutMinutes !== null, idleTimeoutMinutes: s.idleTimeoutMinutes ?? 30 }),
    save: async () => {
      const v = this.form.getRawValue();
      const saved = await this.api.saveSecuritySettings({ idleTimeoutMinutes: v.idleOn ? v.idleTimeoutMinutes : null });
      // The app's own timer reads the period from /api/me.
      void this.session.reload();
      return saved;
    },
    canEdit: () => this.session.can('identity.security.edit', 'identity'),
  });

  constructor() {
    this.form.controls.idleOn.valueChanges.subscribe((on) => {
      const minutes = this.form.controls.idleTimeoutMinutes;
      minutes.setValidators(on ? [Validators.required, Validators.min(IDLE_MIN_MINUTES), Validators.max(IDLE_MAX_MINUTES)] : []);
      minutes.updateValueAndValidity({ emitEvent: false });
    });
  }

  protected pick(minutes: number): void {
    this.form.controls.idleTimeoutMinutes.setValue(minutes);
    this.form.controls.idleTimeoutMinutes.markAsDirty();
  }

  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();
}
