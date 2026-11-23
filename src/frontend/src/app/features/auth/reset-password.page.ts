import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthApi } from '../../core/api/api';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Shake } from '../../shared/ui/shake';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { MkPasswordInput } from '../../shared/ui/password-input';

/** The backend's password rule (IdentityModule): at least 10 characters with a digit. */
export const PASSWORD_VALIDATORS = [Validators.required, Validators.minLength(10), Validators.pattern(/\d/)];

export function matchValidator(other: string) {
  return (control: AbstractControl): ValidationErrors | null => {
    const parent = control.parent;
    return parent && control.value !== parent.get(other)?.value ? { mismatch: true } : null;
  };
}

/** The page the reset email links to: `/reset-password?email=…&token=…`. */
@Component({
  selector: 'mk-reset-password-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, AuthLayout, Field, SubmitButton, Shake, Icon, MkPasswordInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.reset.title' | t" [subtitle]="email() ?? ''">
      @if (!email() || !token()) {
        <div class="panel">
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ 'errors.INVALID_TOKEN' | t }}</p>
          <a class="mk-btn mk-btn--tonal mk-btn--block" routerLink="/forgot-password">{{ 'auth.reset.requestNew' | t }}</a>
        </div>
      } @else {
        <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
          <mk-field for="newPassword" [label]="'auth.newPassword' | t" [hint]="'auth.passwordRule' | t" [control]="form.controls.newPassword" patternKey="validation.PASSWORD_DIGIT" required>
            <mk-password-input inputId="newPassword" formControlName="newPassword" autocomplete="new-password" />
          </mk-field>
          <mk-field for="confirm" [label]="'auth.confirmPassword' | t" [control]="form.controls.confirm" required>
            <mk-password-input inputId="confirm" formControlName="confirm" autocomplete="new-password" />
          </mk-field>
          @if (error()) {
            <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
          }
          <mk-submit-button block [status]="status()">{{ 'auth.reset.submit' | t }}</mk-submit-button>
          <p class="alt"><a routerLink="/login">{{ 'auth.backToLogin' | t }}</a></p>
        </form>
      }
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class ResetPasswordPage {
  private readonly api = inject(AuthApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);

  readonly email = input<string | null>(null);
  readonly token = input<string | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    newPassword: ['', PASSWORD_VALIDATORS],
    confirm: ['', [Validators.required, matchValidator('newPassword')]],
  });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    this.error.set(null);
    this.form.controls.confirm.updateValueAndValidity();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      await this.api.resetPassword(this.email()!, this.token()!, this.form.getRawValue().newPassword);
      this.status.set('success');
      this.notify.success('auth.reset.done');
      setTimeout(() => void this.router.navigate(['/login'], { queryParams: { login: this.email() } }), 500);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.error.set(this.errors.describe(error));
    }
  }
}
