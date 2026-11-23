import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthApi } from '../../core/api/api';
import { ApiError } from '../../core/api/api-error';
import { LoginFlow } from '../../core/auth/login-flow.service';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { toWesternDigits } from '../../core/i18n/format';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Shake } from '../../shared/ui/shake';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { MkInput } from '../../shared/ui/input';

type Method = 'authenticator' | 'email' | 'recovery';

const ICONS: Record<Method, IconName> = { authenticator: 'mobile', email: 'envelope', recovery: 'key' };

/** The second step of signing in: a code from the authenticator app, by email, or a recovery code. */
@Component({
  selector: 'mk-two-factor-verify-page',
  imports: [ReactiveFormsModule, RouterLink, MkInput, TranslatePipe, AuthLayout, Field, SubmitButton, Shake, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.verify.title' | t" [subtitle]="'auth.verify.' + method() + 'Hint' | t">
      <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
        @if (methods().length > 1) {
          <div class="methods" role="radiogroup" [attr.aria-label]="'auth.verify.method' | t">
            @for (m of methods(); track m) {
              <button type="button" class="method" role="radio" [class.on]="m === method()" [attr.aria-checked]="m === method()" (click)="choose(m)">
                <mk-icon [name]="icons[m]" [size]="16" />{{ 'auth.verify.' + m | t }}
              </button>
            }
          </div>
        }
        @if (method() === 'email') {
          <div class="row">
            <span class="mk-body-m mk-muted">{{ (emailSent() ? 'auth.verify.emailSent' : 'auth.verify.emailNotSent') | t }}</span>
            <button type="button" class="mk-btn mk-btn--text mk-btn--sm" [disabled]="sending()" (click)="sendEmail()">
              {{ (emailSent() ? 'auth.verify.resend' : 'auth.verify.sendCode') | t }}
            </button>
          </div>
        }
        <mk-field for="code" [label]="'auth.verify.code' | t" [control]="form.controls.code" required>
          <input
            mkInput
            id="code"
            class="code-input"
            formControlName="code"
            [attr.inputmode]="method() === 'recovery' ? 'text' : 'numeric'"
            autocomplete="one-time-code"
            dir="ltr"
            [attr.maxlength]="method() === 'recovery' ? 20 : 8"
          />
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
        <mk-submit-button block [status]="status()">{{ 'auth.verify.submit' | t }}</mk-submit-button>
        <p class="alt"><a routerLink="/login">{{ 'auth.backToLogin' | t }}</a></p>
      </form>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class TwoFactorVerifyPage {
  private readonly api = inject(AuthApi);
  private readonly flow = inject(LoginFlow);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);

  protected readonly icons = ICONS;
  protected readonly form = inject(FormBuilder).nonNullable.group({ code: ['', [Validators.required, Validators.minLength(6)]] });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly emailSent = signal(false);
  protected readonly sending = signal(false);

  protected readonly methods = computed<Method[]>(() => {
    const listed = (this.flow.pending()?.methods ?? []).filter((m): m is Method => m in ICONS);
    return listed.length ? listed : ['authenticator', 'recovery'];
  });
  protected readonly method = signal<Method>('authenticator');

  constructor() {
    const pending = this.flow.pending();
    if (!pending || pending.kind !== 'verify') {
      void this.router.navigateByUrl('/login');
      return;
    }
    this.method.set(this.methods()[0]);
  }

  protected choose(method: Method): void {
    this.method.set(method);
    this.error.set(null);
    this.form.reset();
  }

  protected async sendEmail(): Promise<void> {
    const pending = this.flow.pending();
    if (!pending) return;
    this.sending.set(true);
    try {
      await this.api.sendEmailCode(pending.challenge);
      this.emailSent.set(true);
      this.notify.success('auth.verify.emailSent');
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.sending.set(false);
    }
  }

  protected async submit(): Promise<void> {
    const pending = this.flow.pending();
    this.error.set(null);
    if (!pending) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      const code = toWesternDigits(this.form.getRawValue().code).trim();
      const result = await this.api.verifyTwoFactor({ challenge: pending.challenge, method: this.method(), code });
      if (result.status !== 'Ok' || !result.tokens) {
        throw new ApiError(400, 'UNKNOWN');
      }
      await this.flow.complete(result.tokens, pending.login);
      this.status.set('success');
      setTimeout(() => void this.flow.go(), 450);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const failure = ApiError.from(error);
      if (failure.code === 'INVALID_CHALLENGE') {
        this.flow.clear();
        this.notify.error(error);
        await this.router.navigateByUrl('/login');
        return;
      }
      this.error.set(this.errors.describe(error));
      this.form.controls.code.reset();
    }
  }
}
