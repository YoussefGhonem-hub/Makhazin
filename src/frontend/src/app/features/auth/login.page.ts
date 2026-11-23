import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthApi } from '../../core/api/api';
import { ApiError } from '../../core/api/api-error';
import { LoginFlow, deviceName } from '../../core/auth/login-flow.service';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { TranslatePipe } from '../../core/i18n/pipes';
import { StorageKeys, readLocal } from '../../core/storage';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Shake } from '../../shared/ui/shake';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { MkInput } from '../../shared/ui/input';
import { MkPasswordInput } from '../../shared/ui/password-input';

/** Sign in with email or mobile number and password (P2). Wrong credentials shake the form once. */
@Component({
  selector: 'mk-login-page',
  imports: [ReactiveFormsModule, RouterLink, MkInput, TranslatePipe, AuthLayout, Field, SubmitButton, Shake, Icon, MkPasswordInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.login.title' | t" [subtitle]="'auth.login.subtitle' | t">
      <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
        <div class="fields">
          <mk-field for="login" [label]="'auth.login.login' | t" [control]="form.controls.login" required>
            <input mkInput id="login" formControlName="login" autocomplete="username" inputmode="email" dir="ltr" />
          </mk-field>
          <mk-field for="password" [label]="'auth.login.password' | t" [control]="form.controls.password" required>
            <mk-password-input inputId="password" formControlName="password" autocomplete="current-password" />
          </mk-field>
          @if (showWorkspace()) {
            <mk-field for="tenant" [label]="'auth.login.workspace' | t" [hint]="'auth.login.workspaceHint' | t" [control]="form.controls.tenant">
              <input mkInput id="tenant" formControlName="tenant" autocomplete="organization" dir="ltr" />
            </mk-field>
          }
        </div>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
        <div class="row">
          <a routerLink="/forgot-password" class="link">{{ 'auth.login.forgot' | t }}</a>
          @if (!showWorkspace()) {
            <button type="button" class="link-button" (click)="showWorkspace.set(true)">{{ 'auth.login.useWorkspace' | t }}</button>
          }
        </div>
        <mk-submit-button block [status]="status()">{{ 'auth.login.submit' | t }}</mk-submit-button>
        <p class="alt">
          {{ 'auth.login.noAccount' | t }}
          <a routerLink="/signup">{{ 'auth.login.signup' | t }}</a>
        </p>
      </form>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class LoginPage {
  private readonly api = inject(AuthApi);
  private readonly flow = inject(LoginFlow);
  private readonly errors = inject(ErrorMessages);
  private readonly router = inject(Router);

  readonly returnUrl = input<string | null>(null);
  readonly login = input<string | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    login: [readLocal(StorageKeys.lastLogin) ?? '', [Validators.required, Validators.maxLength(256)]],
    password: ['', [Validators.required]],
    tenant: [''],
  });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly showWorkspace = signal(false);

  constructor() {
    // Prefilled after accepting an invitation (`/login?login=…`).
    queueMicrotask(() => {
      const login = this.login();
      if (login) this.form.controls.login.setValue(login);
    });
  }

  protected async submit(): Promise<void> {
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const { login, password, tenant } = this.form.getRawValue();
    this.status.set('loading');
    try {
      const result = await this.api.login({ login: login.trim(), password, tenant: tenant.trim() || null, deviceName: deviceName() });
      const next = await this.flow.handle(result, login.trim(), this.returnUrl());
      if (next === 'done') {
        this.status.set('success');
        setTimeout(() => void this.flow.go(this.returnUrl()), 450);
      } else {
        this.status.set('idle');
        await this.router.navigateByUrl(next === 'verify' ? '/login/verify' : '/login/setup-2fa');
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) {
        this.error.set(this.errors.describe(error));
      }
      if (ApiError.from(error).code === 'INVALID_CREDENTIALS') {
        this.form.controls.password.reset();
      }
    }
  }
}
