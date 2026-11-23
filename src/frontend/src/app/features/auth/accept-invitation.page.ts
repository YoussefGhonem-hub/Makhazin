import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { InvitationsApi } from '../../core/api/api';
import type { PublicInvitationDto } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Shake } from '../../shared/ui/shake';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { PASSWORD_VALIDATORS, matchValidator } from './reset-password.page';
import { MkInput } from '../../shared/ui/input';
import { MkPasswordInput } from '../../shared/ui/password-input';

/**
 * The invitation link (`/invite/:token`): who invited whom to which account. A new person sets a
 * name and password; someone with an account confirms with their password. Then sign in.
 */
@Component({
  selector: 'mk-accept-invitation-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MkInput,
    TranslatePipe,
    DatePipe,
    AuthLayout,
    Field,
    SubmitButton,
    Shake,
    Icon,
    MkPasswordInput,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.invite.title' | t" [subtitle]="subtitle()">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="panel" aria-busy="true">
            <mk-skeleton height="56px" radius="14px" />
            <mk-skeleton height="44px" radius="14px" />
            <mk-skeleton height="44px" radius="14px" />
          </div>
        </ng-template>
        <ng-template mkState="error">
          <div class="panel">
            <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ loadError() }}</p>
            <a class="mk-btn mk-btn--tonal mk-btn--block" routerLink="/login">{{ 'auth.backToLogin' | t }}</a>
          </div>
        </ng-template>
        <ng-template mkState="content">
          @if (invitation(); as inv) {
            <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
              <p class="note">
                <mk-icon name="envelope" [size]="18" />
                <span>{{ 'auth.invite.details' | t: { inviter: inv.invitedByName, tenant: inv.tenantName } }}
                  <bdi dir="ltr">{{ inv.email }}</bdi></span>
              </p>
              @if (!inv.hasAccount) {
                <mk-field for="displayName" [label]="'auth.displayName' | t" [control]="form.controls.displayName" required>
                  <input mkInput id="displayName" formControlName="displayName" autocomplete="name" dir="auto" />
                </mk-field>
                <mk-field for="phone" [label]="'auth.phoneOptional' | t" [control]="form.controls.phone">
                  <input mkInput id="phone" type="tel" formControlName="phone" autocomplete="tel" dir="ltr" />
                </mk-field>
              }
              <mk-field
                for="password"
                [label]="(inv.hasAccount ? 'auth.invite.yourPassword' : 'auth.newPassword') | t"
                [hint]="inv.hasAccount ? ('auth.invite.hasAccount' | t) : ('auth.passwordRule' | t)"
                [control]="form.controls.password"
                patternKey="validation.PASSWORD_DIGIT"
                required
              >
                <mk-password-input inputId="password" formControlName="password" [autocomplete]="inv.hasAccount ? 'current-password' : 'new-password'" />
              </mk-field>
              @if (!inv.hasAccount) {
                <mk-field for="confirm" [label]="'auth.confirmPassword' | t" [control]="form.controls.confirm" required>
                  <mk-password-input inputId="confirm" formControlName="confirm" autocomplete="new-password" />
                </mk-field>
              }
              <p class="mk-body-s mk-muted">{{ 'auth.invite.expires' | t }} <bdi>{{ inv.expiresAt | mkDate: 'datetime' }}</bdi></p>
              @if (error()) {
                <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
              }
              <mk-submit-button block [status]="status()">{{ 'auth.invite.submit' | t }}</mk-submit-button>
            </form>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class AcceptInvitationPage implements OnInit {
  private readonly api = inject(InvitationsApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);

  readonly token = input.required<string>();

  protected readonly invitation = signal<PublicInvitationDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly state = computed<ViewState>(() => (this.loading() ? 'loading' : this.loadError() ? 'error' : 'content'));
  protected readonly subtitle = computed(() => this.invitation()?.tenantName ?? '');

  protected readonly form = inject(FormBuilder).nonNullable.group({
    displayName: ['', [Validators.maxLength(120)]],
    phone: [''],
    password: ['', [Validators.required]],
    confirm: [''],
  });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      const invitation = await this.api.invitation(this.token());
      this.invitation.set(invitation);
      const c = this.form.controls;
      if (!invitation.hasAccount) {
        c.displayName.setValue(invitation.displayName ?? '');
        c.displayName.addValidators(Validators.required);
        c.password.setValidators(PASSWORD_VALIDATORS);
        c.confirm.setValidators([Validators.required, matchValidator('password')]);
      }
      this.form.updateValueAndValidity();
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async submit(): Promise<void> {
    const invitation = this.invitation();
    this.error.set(null);
    if (!invitation) return;
    this.form.controls.confirm.updateValueAndValidity();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const { displayName, phone, password } = this.form.getRawValue();
    this.status.set('loading');
    try {
      await this.api.accept(this.token(), {
        password,
        displayName: invitation.hasAccount ? null : displayName.trim(),
        phone: invitation.hasAccount ? null : phone.trim() || null,
      });
      this.status.set('success');
      this.notify.success('auth.invite.accepted', { tenant: invitation.tenantName });
      setTimeout(() => void this.router.navigate(['/login'], { queryParams: { login: invitation.email } }), 500);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.error.set(this.errors.describe(error));
    }
  }
}
