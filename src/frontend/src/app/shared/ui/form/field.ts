import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, effect, inject, input, signal } from '@angular/core';
import { AbstractControl } from '@angular/forms';
import { Subscription } from 'rxjs';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';

/**
 * A labelled form field: label above, the control (projected), then a hint or the first error.
 * Errors show once the control is touched; server errors (`{ server: CODE }`, see
 * applyServerErrors) are translated through `validation.<CODE>` / `errors.<CODE>`.
 *
 * ```html
 * <mk-field for="code" [label]="'org.code' | t" [control]="form.controls.code" required>
 *   <input mkInput id="code" formControlName="code" dir="ltr" />
 * </mk-field>
 * ```
 */
@Component({
  selector: 'mk-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-field', '[class.mk-field--invalid]': 'error() !== null' },
  template: `
    @if (label()) {
      <label class="mk-field__label" [attr.for]="for()" [attr.id]="for() ? for() + '-label' : null">
        {{ label() }}
        @if (required()) {
          <span class="req" aria-hidden="true">*</span>
        }
      </label>
    }
    <ng-content />
    @if (error(); as message) {
      <span class="mk-field__error" [attr.id]="for() ? for() + '-error' : null" aria-live="polite">{{ message }}</span>
    } @else if (hint()) {
      <span class="mk-field__hint" [attr.id]="for() ? for() + '-hint' : null">{{ hint() }}</span>
    }
  `,
  styles: `
    .req { color: var(--mk-error); margin-inline-start: 2px; }
  `,
})
export class Field {
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);

  readonly for = input<string | null>(null);
  readonly label = input<string | null>(null);
  readonly hint = input<string | null>(null);
  readonly control = input<AbstractControl | null>(null);
  readonly required = input(false, { transform: booleanAttribute });
  /** The message key for a `pattern` error on this field. */
  readonly patternKey = input<string>('validation.INVALID');

  /** Bumped whenever the control changes (value, status, touched), so the error re-reads. */
  private readonly tick = signal(0);

  constructor() {
    let subscription: Subscription | undefined;
    inject(DestroyRef).onDestroy(() => subscription?.unsubscribe());
    effect(() => {
      const control = this.control();
      subscription?.unsubscribe();
      subscription = control?.events.subscribe(() => this.tick.update((n) => n + 1));
    });
  }

  /** The id of the message under the control (error, else hint), for its `aria-describedby`. */
  readonly describedBy = computed(() => {
    const id = this.for();
    if (!id) return null;
    return this.error() !== null ? id + '-error' : this.hint() ? id + '-hint' : null;
  });
  readonly labelId = computed(() => (this.for() && this.label() ? this.for() + '-label' : null));
  readonly invalid = computed(() => this.error() !== null);

  readonly error = computed<string | null>(() => {
    this.tick();
    this.i18n.locale();
    const control = this.control();
    if (!control || !control.errors || !(control.touched || control.dirty)) {
      return null;
    }
    const errors = control.errors;
    if (errors['server']) return this.errors.field(String(errors['server']));
    if (errors['required']) return this.i18n.t('validation.REQUIRED');
    if (errors['email']) return this.i18n.t('validation.EMAIL');
    if (errors['minlength']) return this.i18n.t('validation.MIN_LENGTH', { min: errors['minlength'].requiredLength });
    if (errors['maxlength']) return this.i18n.t('validation.MAX_LENGTH', { max: errors['maxlength'].requiredLength });
    if (errors['min']) return this.i18n.t('validation.MIN', { min: errors['min'].min });
    if (errors['max']) return this.i18n.t('validation.MAX', { max: errors['max'].max });
    if (errors['pattern']) return this.i18n.t(this.patternKey());
    if (errors['mismatch']) return this.i18n.t('validation.MISMATCH');
    const first = Object.keys(errors)[0];
    return this.i18n.has(`validation.${first}`) ? this.i18n.t(`validation.${first}`) : this.i18n.t('validation.INVALID');
  });
}
