import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthApi } from '../../core/api/api';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Shake } from '../../shared/ui/shake';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { MkInput } from '../../shared/ui/input';

/** Asks for a reset link by email (`POST /api/auth/password/forgot`). The answer never says whether the email exists. */
@Component({
  selector: 'mk-forgot-password-page',
  imports: [ReactiveFormsModule, RouterLink, MkInput, TranslatePipe, AuthLayout, Field, SubmitButton, Shake, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.forgot.title' | t" [subtitle]="'auth.forgot.subtitle' | t">
      @if (sent()) {
        <div class="panel mk-fade-in" role="status">
          <p class="note"><mk-icon name="envelope" [size]="18" />{{ 'auth.forgot.sent' | t: { email: form.controls.email.value } }}</p>
          <a class="mk-btn mk-btn--tonal mk-btn--block" routerLink="/login">{{ 'auth.backToLogin' | t }}</a>
        </div>
      } @else {
        <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
          <mk-field for="email" [label]="'auth.email' | t" [control]="form.controls.email" required>
            <input mkInput id="email" type="email" formControlName="email" autocomplete="email" dir="ltr" />
          </mk-field>
          @if (error()) {
            <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
          }
          <mk-submit-button block [status]="status()">{{ 'auth.forgot.submit' | t }}</mk-submit-button>
          <p class="alt"><a routerLink="/login">{{ 'auth.backToLogin' | t }}</a></p>
        </form>
      }
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class ForgotPasswordPage {
  private readonly api = inject(AuthApi);
  private readonly errors = inject(ErrorMessages);

  protected readonly form = inject(FormBuilder).nonNullable.group({ email: ['', [Validators.required, Validators.email]] });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly sent = signal(false);

  protected async submit(): Promise<void> {
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      await this.api.forgotPassword(this.form.getRawValue().email.trim());
      this.status.set('success');
      setTimeout(() => this.sent.set(true), 400);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.error.set(this.errors.describe(error));
    }
  }
}
