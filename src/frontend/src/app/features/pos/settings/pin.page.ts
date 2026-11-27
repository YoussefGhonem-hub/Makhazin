import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { PosApi } from '../../../core/api/api-pos';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Field } from '../../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Page } from '../../../shared/ui/page';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { asciiDigits, pinProblem } from '../shared/pos-rules';
import { POS_STYLES } from '../shared/pos-styles';

/** A PIN of 4 to 8 digits (Arabic-Indic digits count). */
function pinFormat(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '');
  return !value || /^\d{4,8}$/.test(asciiDigits(value.trim())) ? null : { pinFormat: true };
}

/** The repeat matches the PIN (checked on the group, shown on the repeat). */
function pinsMatch(group: AbstractControl): ValidationErrors | null {
  const pin = String(group.get('pin')?.value ?? '');
  const repeat = String(group.get('repeat')?.value ?? '');
  return repeat && pinProblem(pin, repeat) === 'mismatch' ? { pinMismatch: true } : null;
}

/**
 * The signed-in supervisor's own POS PIN (P13, ADR 0015 §6; `sensitive.posOverride`): typed twice, 4 to 8 digits, sent once and never
 * shown or read back (the server keeps only its salted hash). At a till the supervisor picks their name and types it to approve a discount
 * above the cashier's limit, a return or a large cash out; five wrong PINs lock it for 15 minutes.
 */
@Component({
  selector: 'mk-pos-pin-page',
  imports: [ReactiveFormsModule, TranslatePipe, Page, FormLayout, FormSection, Field, MkInput, SubmitButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.pin.title' | t" [subtitle]="'pos.pin.hint' | t" width="narrow">
      <mk-form-layout>
        <div class="banner info" role="note">
          <mk-icon name="shield" [size]="18" />
          <div>
            <strong>{{ 'pos.pin.howTitle' | t: { name: userName() } }}</strong>
            <ul class="facts-list">
              <li>{{ 'pos.pin.how1' | t }}</li>
              <li>{{ 'pos.pin.how2' | t }}</li>
              <li>{{ 'pos.pin.how3' | t }}</li>
            </ul>
          </div>
        </div>
        <form [formGroup]="form" (ngSubmit)="save()" novalidate autocomplete="off">
          <mk-form-section [title]="'pos.pin.newPin' | t" [columns]="1">
            <mk-field for="pin-new" [label]="'pos.pin.pin' | t" [hint]="'pos.pin.pinHint' | t" [control]="form.controls.pin" required>
              <input mkInput id="pin-new" type="password" dir="ltr" inputmode="numeric" autocomplete="new-password" maxlength="8" formControlName="pin" />
            </mk-field>
            <mk-field for="pin-repeat" [label]="'pos.pin.repeat' | t" [control]="form.controls.repeat" required>
              <input mkInput id="pin-repeat" type="password" dir="ltr" inputmode="numeric" autocomplete="new-password" maxlength="8" formControlName="repeat" />
            </mk-field>
            @if (error()) {
              <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
            }
            @if (savedAt()) {
              <p class="form-ok" role="status"><mk-icon name="check-circle" [size]="18" />{{ 'pos.pin.saved' | t }}</p>
            }
            <div class="actions">
              <mk-submit-button [status]="status()">{{ 'pos.pin.save' | t }}</mk-submit-button>
            </div>
          </mk-form-section>
        </form>
      </mk-form-layout>
    </mk-page>
  `,
  styles: [
    POS_STYLES,
    `
      .facts-list { margin: 6px 0 0; padding-inline-start: 18px; display: grid; gap: 4px; }
      .form-error, .form-ok { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-body-m); }
      .form-error { color: var(--mk-error); }
      .form-ok { color: var(--mk-success, var(--mk-primary)); }
      .actions { display: flex; justify-content: flex-end; }
    `,
  ],
})
export class PosPinPage {
  private readonly api = inject(PosApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly error = signal<string | null>(null);
  protected readonly savedAt = signal<number | null>(null);
  protected readonly userName = () => this.session.user()?.displayName ?? '';

  protected readonly form = inject(FormBuilder).nonNullable.group(
    {
      pin: ['', [Validators.required, pinFormat]],
      repeat: ['', Validators.required],
    },
    { validators: pinsMatch },
  );

  constructor() {
    // The mismatch belongs to the repeat field: put it there (and take it off once they match).
    this.form.statusChanges.subscribe(() => {
      const repeat = this.form.controls.repeat;
      const mismatch = !!this.form.errors?.['pinMismatch'];
      const errors = { ...(repeat.errors ?? {}) };
      if (mismatch === !!errors['pinMismatch']) return;
      if (mismatch) errors['pinMismatch'] = true;
      else delete errors['pinMismatch'];
      repeat.setErrors(Object.keys(errors).length ? errors : null, { emitEvent: false });
    });
    this.form.valueChanges.subscribe(() => {
      if (this.form.dirty) this.savedAt.set(null);
    });
  }

  /** A typed PIN that was not saved (the route asks before leaving). */
  hasUnsavedChanges = () => this.status() !== 'loading' && (this.form.controls.pin.value !== '' || this.form.controls.repeat.value !== '');

  protected async save(): Promise<void> {
    this.error.set(null);
    const { pin, repeat } = this.form.getRawValue();
    const problem = pinProblem(pin, repeat);
    if (this.form.invalid || problem) {
      this.form.markAllAsTouched();
      this.error.set(this.errors.control({ [problem === 'mismatch' ? 'pinMismatch' : 'pinFormat']: true }));
      return;
    }
    this.status.set('loading');
    try {
      await this.api.setPin(asciiDigits(pin.trim()));
      // Never kept on the page: the fields empty, the form clean.
      this.form.reset({ pin: '', repeat: '' });
      this.status.set('success');
      this.savedAt.set(Date.now());
      this.notify.success('pos.pin.saved');
      setTimeout(() => this.status.set('idle'), 1200);
    } catch (failure) {
      this.status.set('idle');
      this.error.set(this.errors.describe(failure));
    }
  }
}
