import { ChangeDetectionStrategy, Component, ElementRef, computed, forwardRef, inject, input, model, output } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { toDigits, toWesternDigits } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { uniqueId } from './ids';
import { ValueControl } from './control';

/**
 * A one-time code input: one box per digit, left to right in both languages (codes are read that
 * way). Typing moves on, Backspace moves back, the arrows move between boxes, and pasting or the
 * phone's code suggestion (`autocomplete="one-time-code"`) fills them all. Arabic-Indic digits are
 * accepted and stored as Western. `completed` fires once every box is filled.
 *
 * ```html
 * <mk-otp-input inputId="code" formControlName="code" [length]="6" (completed)="verify()" />
 * ```
 */
@Component({
  selector: 'mk-otp-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkOtpInput), multi: true }],
  host: {
    class: 'mk-otp-input',
    role: 'group',
    dir: 'ltr',
    '[attr.aria-labelledby]': 'labelledBy()',
    '[attr.aria-describedby]': 'describedBy()',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    @for (slot of slots(); track $index) {
      <input
        class="box"
        type="text"
        inputmode="numeric"
        [attr.autocomplete]="$index === 0 ? 'one-time-code' : 'off'"
        [attr.id]="$index === 0 ? inputId() : null"
        [attr.aria-label]="i18n.t('ui.otpDigit', { n: $index + 1, of: length() })"
        [attr.aria-invalid]="invalid() || null"
        [value]="slot"
        [disabled]="isDisabled()"
        [class.filled]="slot !== ''"
        (input)="onInput($event, $index)"
        (keydown)="onKeydown($event, $index)"
        (paste)="onPaste($event, $index)"
        (focus)="select($event)"
      />
    }
  `,
  styles: `
    :host { display: flex; gap: 8px; }
    :host-context([dir='rtl']) { justify-content: flex-end; }
    .box {
      inline-size: 48px;
      block-size: 56px;
      min-inline-size: 0;
      flex: 0 1 48px;
      padding: 0;
      text-align: center;
      font: var(--mk-headline-s);
      font-variant-numeric: tabular-nums;
      border: var(--mk-field-border) solid var(--mk-outline);
      border-radius: var(--mk-field-radius);
      background: var(--mk-field);
      color: var(--mk-on-surface);
      caret-color: var(--mk-primary);
      outline: none;
      transition: border-color var(--mk-fast) var(--mk-ease-enter), box-shadow var(--mk-fast) var(--mk-ease-enter);
    }
    .box:focus { border-color: var(--mk-primary); box-shadow: inset 0 0 0 calc(2px - var(--mk-field-border)) var(--mk-primary); }
    .box.filled { border-color: var(--mk-on-surface-variant); }
    .box[aria-invalid='true'] { border-color: var(--mk-error); }
    .box:disabled { opacity: 0.6; }
    :host-context([data-density='desktop']) .box { inline-size: 40px; block-size: 44px; flex-basis: 40px; font: var(--mk-title-l); }
  `,
})
export class MkOtpInput extends ValueControl<string> {
  protected readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly value = model('');
  readonly length = input(6);
  readonly inputId = input(uniqueId('mk-otp'));
  readonly completed = output<string>();

  /** One character per box, in the user's digits. */
  protected readonly slots = computed(() => {
    const value = this.value();
    return Array.from({ length: this.length() }, (_, i) => toDigits(value[i] ?? '', this.prefs.digitStyle()));
  });

  private boxes(): HTMLInputElement[] {
    return [...this.host.querySelectorAll<HTMLInputElement>('.box')];
  }

  protected onInput(event: Event, index: number): void {
    const box = event.target as HTMLInputElement;
    const digits = toWesternDigits(box.value).replace(/\D/g, '');
    if (!digits) {
      box.value = '';
      this.setAt(index, '');
      return;
    }
    // More than one digit: a paste or the phone's suggestion; fill from this box on.
    this.fill(index, digits);
  }

  protected onPaste(event: ClipboardEvent, index: number): void {
    const text = event.clipboardData?.getData('text') ?? '';
    const digits = toWesternDigits(text).replace(/\D/g, '');
    if (!digits) return;
    event.preventDefault();
    this.fill(digits.length >= this.length() ? 0 : index, digits);
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const boxes = this.boxes();
    switch (event.key) {
      case 'Backspace':
        if (!this.value()[index] && index > 0) {
          event.preventDefault();
          this.setAt(index - 1, '');
          boxes[index - 1].focus();
        }
        break;
      case 'ArrowLeft':
        event.preventDefault();
        boxes[Math.max(0, index - 1)].focus();
        break;
      case 'ArrowRight':
        event.preventDefault();
        boxes[Math.min(boxes.length - 1, index + 1)].focus();
        break;
      case 'Home':
        event.preventDefault();
        boxes[0].focus();
        break;
      case 'End':
        event.preventDefault();
        boxes[boxes.length - 1].focus();
        break;
    }
  }

  protected select(event: FocusEvent): void {
    (event.target as HTMLInputElement).select();
  }

  protected onFocusOut(event: FocusEvent): void {
    if (!this.host.contains(event.relatedTarget as Node)) this.touch();
  }

  private fill(from: number, digits: string): void {
    const chars = this.value().padEnd(this.length(), ' ').split('');
    let last = from;
    for (let i = 0; i < digits.length && from + i < this.length(); i++) {
      chars[from + i] = digits[i];
      last = from + i;
    }
    this.update(chars);
    const boxes = this.boxes();
    queueMicrotask(() => boxes[Math.min(last + 1, boxes.length - 1)]?.focus());
  }

  private setAt(index: number, char: string): void {
    const chars = this.value().padEnd(this.length(), ' ').split('');
    chars[index] = char || ' ';
    this.update(chars);
  }

  private update(chars: string[]): void {
    const value = chars.join('').replace(/\s+$/, '').replace(/\s/g, '');
    // Gaps are not kept: the value is the digits typed so far, in order.
    this.commit(value);
    if (value.length === this.length()) this.completed.emit(value);
  }

  protected override normalize(value: string): string {
    return toWesternDigits(value ?? '').replace(/\D/g, '').slice(0, this.length());
  }
}
