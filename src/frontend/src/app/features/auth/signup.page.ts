import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import { SignupApi } from '../../core/api/api';
import type { PublicPlanDto } from '../../core/api/api-types';
import { LoginFlow, deviceName } from '../../core/auth/login-flow.service';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Shake } from '../../shared/ui/shake';
import { Skeleton } from '../../shared/ui/skeleton';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { AuthLayout } from './auth-layout';
import { PASSWORD_VALIDATORS, matchValidator } from './reset-password.page';
import { MkInput } from '../../shared/ui/input';
import { MkPasswordInput } from '../../shared/ui/password-input';
import { MkSelect } from '../../shared/ui/select';

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

/** "abc-trading" from "ABC Trading Co." — the suggested account address. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** Self-service sign-up (P1): creates the account, starts the trial and signs the owner in. */
@Component({
  selector: 'mk-signup-page',
  imports: [ReactiveFormsModule, RouterLink, MkInput, MkSelect, TranslatePipe, NamePipe, AuthLayout, Field, SubmitButton, Shake, Icon, MkPasswordInput, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.signup.title' | t" [subtitle]="'auth.signup.subtitle' | t">
      <form [formGroup]="form" (ngSubmit)="submit()" [mkShake]="failures()" novalidate>
        <fieldset class="plans">
          <legend class="mk-label-l">{{ 'auth.signup.plan' | t }}</legend>
          @if (plans(); as list) {
            @for (plan of list; track plan.key) {
              <label class="plan" [class.on]="form.controls.planKey.value === plan.key">
                <input type="radio" formControlName="planKey" [value]="plan.key" />
                <span class="plan-text">
                  <span class="plan-name">{{ plan | mkName }}</span>
                  <span class="plan-meta">
                    {{ 'auth.signup.planUsers' | t: { count: plan.maxUsers } }} ·
                    {{ 'auth.signup.planTrial' | t: { count: plan.trialDays } }}
                  </span>
                </span>
              </label>
            }
          } @else {
            <mk-skeleton height="56px" radius="14px" />
          }
        </fieldset>

        <mk-field for="companyNameAr" [label]="'auth.signup.companyNameAr' | t" [control]="form.controls.companyNameAr" required>
          <input mkInput id="companyNameAr" formControlName="companyNameAr" dir="rtl" lang="ar" autocomplete="organization" />
        </mk-field>
        <mk-field for="companyNameEn" [label]="'auth.signup.companyNameEn' | t" [control]="form.controls.companyNameEn" required>
          <input mkInput id="companyNameEn" formControlName="companyNameEn" dir="ltr" lang="en" />
        </mk-field>
        <mk-field for="country" [label]="'auth.signup.country' | t" [control]="form.controls.country" required>
          <mk-select inputId="country" formControlName="country" [options]="countries()" />
        </mk-field>
        <mk-field for="slug" [label]="'auth.signup.slug' | t" [hint]="slugHint()" [control]="form.controls.slug" patternKey="validation.INVALID_SLUG">
          <input mkInput id="slug" formControlName="slug" dir="ltr" autocapitalize="off" spellcheck="false" />
        </mk-field>
        <mk-field for="ownerName" [label]="'auth.signup.ownerName' | t" [control]="form.controls.ownerName" required>
          <input mkInput id="ownerName" formControlName="ownerName" autocomplete="name" dir="auto" />
        </mk-field>
        <mk-field for="email" [label]="'auth.email' | t" [control]="form.controls.email" required>
          <input mkInput id="email" type="email" formControlName="email" autocomplete="email" dir="ltr" />
        </mk-field>
        <mk-field for="phone" [label]="'auth.phoneOptional' | t" [control]="form.controls.phone" patternKey="validation.INVALID_PHONE">
          <input mkInput id="phone" type="tel" formControlName="phone" autocomplete="tel" dir="ltr" />
        </mk-field>
        <mk-field for="password" [label]="'auth.newPassword' | t" [hint]="'auth.passwordRule' | t" [control]="form.controls.password" patternKey="validation.PASSWORD_DIGIT" required>
          <mk-password-input inputId="password" formControlName="password" autocomplete="new-password" />
        </mk-field>
        <mk-field for="confirm" [label]="'auth.confirmPassword' | t" [control]="form.controls.confirm" required>
          <mk-password-input inputId="confirm" formControlName="confirm" autocomplete="new-password" />
        </mk-field>

        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
        <mk-submit-button block [status]="status()">{{ 'auth.signup.submit' | t }}</mk-submit-button>
        <p class="alt">{{ 'auth.signup.haveAccount' | t }} <a routerLink="/login">{{ 'auth.login.submit' | t }}</a></p>
      </form>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
  host: { class: 'signup' },
})
export class SignupPage implements OnInit {
  private readonly api = inject(SignupApi);
  private readonly flow = inject(LoginFlow);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly plans = signal<PublicPlanDto[] | null>(null);
  protected readonly slugState = signal<'idle' | 'checking' | 'available' | 'taken'>('idle');
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    planKey: [''],
    companyNameAr: ['', [Validators.required, Validators.maxLength(200)]],
    companyNameEn: ['', [Validators.required, Validators.maxLength(200)]],
    country: ['EG', [Validators.required]],
    slug: ['', [Validators.pattern(SLUG)]],
    ownerName: ['', [Validators.required, Validators.maxLength(120)]],
    email: ['', [Validators.required, Validators.email, Validators.maxLength(256)]],
    phone: ['', [Validators.pattern(/^\+?[0-9]{8,15}$/)]],
    password: ['', PASSWORD_VALIDATORS],
    confirm: ['', [Validators.required, matchValidator('password')]],
  });

  protected readonly countries = () => [
    { value: 'EG', label: this.i18n.t('countries.EG') },
    { value: 'SA', label: this.i18n.t('countries.SA') },
  ];

  protected slugHint(): string {
    const slug = this.form.controls.slug.value;
    switch (this.slugState()) {
      case 'checking':
        return this.i18n.t('auth.signup.slugChecking');
      case 'available':
        return this.i18n.t('auth.signup.slugAvailable', { slug });
      case 'taken':
        return this.i18n.t('errors.SLUG_TAKEN');
      default:
        return this.i18n.t('auth.signup.slugHint');
    }
  }

  async ngOnInit(): Promise<void> {
    const c = this.form.controls;
    // Suggest the address from the English name until the user types their own.
    let touchedSlug = false;
    c.slug.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => (touchedSlug = c.slug.dirty));
    c.companyNameEn.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((name) => {
      if (!touchedSlug) c.slug.setValue(slugify(name));
    });
    c.slug.valueChanges
      .pipe(debounceTime(400), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe((slug) => void this.checkSlug(slug));
    try {
      const plans = await this.api.plans();
      this.plans.set(plans);
      if (plans.length && !c.planKey.value) c.planKey.setValue(plans[0].key);
    } catch {
      this.plans.set([]);
    }
  }

  private async checkSlug(slug: string): Promise<void> {
    if (!slug || !SLUG.test(slug)) {
      this.slugState.set('idle');
      return;
    }
    this.slugState.set('checking');
    try {
      const { available } = await this.api.slugAvailable(slug);
      if (this.form.controls.slug.value === slug) this.slugState.set(available ? 'available' : 'taken');
    } catch {
      this.slugState.set('idle');
    }
  }

  protected async submit(): Promise<void> {
    this.error.set(null);
    this.form.controls.confirm.updateValueAndValidity();
    if (this.form.invalid || this.slugState() === 'taken') {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    this.status.set('loading');
    try {
      const result = await this.api.signup({
        companyNameAr: v.companyNameAr.trim(),
        companyNameEn: v.companyNameEn.trim(),
        country: v.country,
        ownerName: v.ownerName.trim(),
        email: v.email.trim(),
        password: v.password,
        phone: v.phone.trim() || null,
        slug: v.slug.trim() || null,
        planKey: v.planKey || null,
        locale: this.i18n.locale(),
        deviceName: deviceName(),
      });
      await this.flow.complete(result.tokens, v.email.trim());
      this.status.set('success');
      setTimeout(() => void this.router.navigateByUrl('/'), 500);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.error.set(this.errors.describe(error));
    }
  }
}
