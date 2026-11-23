import { ChangeDetectionStrategy, Component, OnInit, inject, input, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AuthApi } from '../../core/api/api';
import type { TwoFactorEnabled, TwoFactorSetup } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { toWesternDigits } from '../../core/i18n/format';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { QrCode } from '../../shared/ui/qr-code';
import { Shake } from '../../shared/ui/shake';
import { Skeleton } from '../../shared/ui/skeleton';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { MkInput } from '../../shared/ui/input';

/**
 * Authenticator setup: the QR code and the key, a code to confirm, then the recovery codes,
 * shown once. Used during sign-in (with the setup `challenge`) and from My account (without).
 */
@Component({
  selector: 'mk-two-factor-setup-panel',
  imports: [ReactiveFormsModule, MkInput, TranslatePipe, Field, SubmitButton, Shake, Icon, QrCode, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (codes(); as recovery) {
      <div class="panel mk-fade-in">
        <p class="note"><mk-icon name="key" [size]="18" />{{ 'auth.setup.recoveryIntro' | t }}</p>
        <ul class="codes" [attr.aria-label]="'auth.setup.recoveryCodes' | t">
          @for (code of recovery; track code) {
            <li><bdi dir="ltr">{{ code }}</bdi></li>
          }
        </ul>
        <div class="row">
          <button type="button" class="mk-btn mk-btn--outlined" (click)="copy(recovery)"><mk-icon name="copy" [size]="18" />{{ 'common.copy' | t }}</button>
          <button type="button" class="mk-btn mk-btn--filled" (click)="finish()">{{ 'auth.setup.savedCodes' | t }}</button>
        </div>
      </div>
    } @else {
      <form class="panel" [formGroup]="form" (ngSubmit)="confirm()" [mkShake]="failures()" novalidate>
        <ol class="steps mk-body-m">
          <li>{{ 'auth.setup.step1' | t }}</li>
          <li>{{ 'auth.setup.step2' | t }}</li>
        </ol>
        <div class="qr">
          @if (setup(); as s) {
            <mk-qr-code class="qr-code" [value]="s.authenticatorUri" [label]="'auth.setup.qrLabel' | t" />
            <span class="mk-label-m mk-muted">{{ 'auth.setup.manualKey' | t }}</span>
            <bdi dir="ltr" class="secret">{{ s.sharedKey }}</bdi>
          } @else {
            <mk-skeleton width="184px" height="184px" radius="12px" />
            <mk-skeleton width="220px" height="16px" />
          }
        </div>
        <mk-field for="setup-code" [label]="'auth.setup.code' | t" [control]="form.controls.code" required>
          <input mkInput id="setup-code" class="code-input" formControlName="code" inputmode="numeric" autocomplete="one-time-code" dir="ltr" maxlength="8" />
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
        <mk-submit-button block [status]="status()" [disabled]="!setup()">{{ 'auth.setup.submit' | t }}</mk-submit-button>
      </form>
    }
  `,
  styleUrl: './auth-forms.scss',
})
export class TwoFactorSetupPanel implements OnInit {
  private readonly api = inject(AuthApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly challenge = input<string | null>(null);
  readonly enabled = output<TwoFactorEnabled>();
  readonly done = output<void>();
  readonly failed = output<unknown>();

  protected readonly form = inject(FormBuilder).nonNullable.group({ code: ['', [Validators.required, Validators.minLength(6)]] });
  protected readonly setup = signal<TwoFactorSetup | null>(null);
  protected readonly codes = signal<string[] | null>(null);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    try {
      this.setup.set(await this.api.beginSetup(this.challenge()));
    } catch (error) {
      this.error.set(this.errors.describe(error));
      this.failed.emit(error);
    }
  }

  protected async confirm(): Promise<void> {
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      const result = await this.api.confirmSetup(toWesternDigits(this.form.getRawValue().code).trim(), this.challenge());
      this.status.set('success');
      this.enabled.emit(result);
      this.codes.set(result.recoveryCodes);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      this.error.set(this.errors.describe(error));
      this.form.controls.code.reset();
    }
  }

  protected async copy(codes: string[]): Promise<void> {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      this.notify.success('common.copied');
    } catch {
      this.notify.info('common.copyFailed');
    }
  }

  protected finish(): void {
    this.done.emit();
  }
}
