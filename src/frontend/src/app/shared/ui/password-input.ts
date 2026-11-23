import { ChangeDetectionStrategy, Component, forwardRef, input, model, signal } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { TranslatePipe } from '../../core/i18n/pipes';
import { uniqueId } from './ids';
import { ValueControl } from './control';
import { Icon } from './icon/icon';

/**
 * A password input with a show / hide toggle (a toggle button with `aria-pressed`). Passwords
 * are typed left to right in both languages.
 *
 * ```html
 * <mk-password-input inputId="password" formControlName="password" autocomplete="new-password" />
 * ```
 */
@Component({
  selector: 'mk-password-input',
  imports: [TranslatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkPasswordInput), multi: true }],
  host: { class: 'mk-password-input' },
  template: `
    <div class="mk-field-box" [class.is-disabled]="isDisabled()" [class.is-invalid]="invalid()">
      <input
        class="mk-field-box__input"
        dir="ltr"
        [id]="inputId()"
        [type]="visible() ? 'text' : 'password'"
        [value]="value()"
        [disabled]="isDisabled()"
        [attr.autocomplete]="autocomplete()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="invalid() || null"
        (input)="commit($any($event.target).value)"
        (blur)="touch()"
      />
      <button
        type="button"
        class="mk-field-box__action"
        [attr.aria-label]="(visible() ? 'auth.hidePassword' : 'auth.showPassword') | t"
        [attr.aria-pressed]="visible()"
        [disabled]="isDisabled()"
        (click)="visible.set(!visible())"
      >
        <mk-icon [name]="visible() ? 'eye-slash' : 'eye'" [size]="20" />
      </button>
    </div>
  `,
  styles: `:host { display: block; min-inline-size: 0; }`,
})
export class MkPasswordInput extends ValueControl<string> {
  readonly value = model('');
  readonly inputId = input(uniqueId('mk-password'));
  readonly autocomplete = input('current-password');
  protected readonly visible = signal(false);

  protected override normalize(value: string): string {
    return value ?? '';
  }
}
