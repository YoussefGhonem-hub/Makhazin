import { ChangeDetectionStrategy, Component, ElementRef, computed, forwardRef, inject, input, model } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';
import { ValueControl } from './control';
import { Icon } from './icon/icon';
import type { IconName } from './icon/icons.generated';

export interface RadioOption<T = unknown> {
  value: T;
  label: string;
  icon?: IconName;
  disabled?: boolean;
}

/**
 * A radio group (WAI-ARIA APG radio group): one tab stop, arrow keys move and select (mirrored in
 * Arabic for a row), Space selects. `appearance="segmented"` draws it as a segmented button row
 * (Material 3), used for short exclusive choices such as theme or language.
 *
 * ```html
 * <mk-radio-group formControlName="theme" [options]="themes" appearance="segmented" [ariaLabel]="'…' | t" />
 * ```
 */
@Component({
  selector: 'mk-radio-group',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkRadioGroup), multi: true }],
  host: {
    role: 'radiogroup',
    '[class]': "'mk-radio-group mk-radio-group--' + appearance() + ' mk-radio-group--' + orientation()",
    '[class.is-disabled]': 'isDisabled()',
    '[attr.aria-label]': 'ariaLabel()',
    '[attr.aria-labelledby]': 'ariaLabel() ? null : (ariaLabelledby() ?? labelledBy())',
    '[attr.aria-describedby]': 'describedBy()',
    '[attr.aria-orientation]': 'orientation()',
    '[attr.aria-disabled]': 'isDisabled() || null',
    '(keydown)': 'onKeydown($event)',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    @for (option of options(); track $index) {
      <button
        type="button"
        role="radio"
        class="option"
        [attr.id]="$index === 0 ? inputId() : null"
        [attr.aria-checked]="isChecked(option)"
        [attr.aria-disabled]="option.disabled || isDisabled() || null"
        [tabIndex]="$index === tabStop() ? 0 : -1"
        (click)="select(option)"
      >
        @if (appearance() === 'radio') {
          <span class="dot" aria-hidden="true"></span>
        } @else if (isChecked(option)) {
          <mk-icon class="check" name="check" [size]="16" />
        } @else if (option.icon) {
          <mk-icon [name]="option.icon" [size]="16" />
        }
        <span class="label">{{ option.label }}</span>
      </button>
    }
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; gap: 4px 16px; }
    :host(.mk-radio-group--vertical) { flex-direction: column; }
    .option {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-block-size: 40px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--mk-on-surface);
      font: var(--mk-body);
      cursor: pointer;
      text-align: start;
    }
    .option[aria-disabled='true'] { opacity: 0.45; cursor: default; }
    .option:focus-visible { outline: none; }
    .dot {
      position: relative;
      flex: none;
      inline-size: 20px;
      block-size: 20px;
      border: 2px solid var(--mk-on-surface-variant);
      border-radius: 50%;
      transition: border-color var(--mk-fast) var(--mk-ease-enter);
    }
    .dot::after {
      content: '';
      position: absolute;
      inset: 3px;
      border-radius: 50%;
      background: var(--mk-primary);
      transform: scale(0);
      transition: transform var(--mk-fast) var(--mk-ease-spring);
    }
    .option[aria-checked='true'] .dot { border-color: var(--mk-primary); }
    .option[aria-checked='true'] .dot::after { transform: scale(1); }
    .option:focus-visible .dot { outline: 2px solid var(--mk-primary); outline-offset: 3px; }

    /* Segmented buttons: one outlined row, the chosen part in secondary-container with a check. */
    :host(.mk-radio-group--segmented) { flex-wrap: nowrap; gap: 0; inline-size: fit-content; max-inline-size: 100%; }
    :host(.mk-radio-group--segmented) .option {
      flex: 1 1 auto;
      justify-content: center;
      gap: 6px;
      min-inline-size: 0;
      min-block-size: 40px;
      padding-inline: 14px;
      border: var(--mk-field-border) solid var(--mk-outline);
      margin-inline-start: calc(-1 * var(--mk-field-border));
      font: var(--mk-label-l);
      white-space: nowrap;
      transition: background-color var(--mk-fast) var(--mk-ease-enter);
    }
    :host(.mk-radio-group--segmented) .option:first-child { margin-inline-start: 0; border-start-start-radius: 999px; border-end-start-radius: 999px; }
    :host(.mk-radio-group--segmented) .option:last-child { border-start-end-radius: 999px; border-end-end-radius: 999px; }
    :host(.mk-radio-group--segmented) .option[aria-checked='true'] { background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    :host(.mk-radio-group--segmented) .option:hover:not([aria-checked='true'], [aria-disabled='true']) { background: color-mix(in srgb, var(--mk-on-surface) 8%, transparent); }
    :host(.mk-radio-group--segmented) .option:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: -3px; position: relative; z-index: 1; }
    .label { overflow: hidden; text-overflow: ellipsis; }

    :host-context([data-density='desktop']) .option { min-block-size: 32px; }
    :host-context([data-density='desktop']) .dot { inline-size: 16px; block-size: 16px; border-width: 1px; border-color: var(--mk-outline); }
    :host-context([data-density='desktop']) .dot::after { inset: 3px; }
    :host-context([data-density='desktop']):host(.mk-radio-group--segmented) .option { min-block-size: 32px; padding-inline: 12px; }
    :host-context([data-density='desktop']):host(.mk-radio-group--segmented) .option:first-child { border-start-start-radius: 6px; border-end-start-radius: 6px; }
    :host-context([data-density='desktop']):host(.mk-radio-group--segmented) .option:last-child { border-start-end-radius: 6px; border-end-end-radius: 6px; }
  `,
})
export class MkRadioGroup<T = unknown> extends ValueControl<T | null> {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly theme = inject(ThemeService);

  readonly value = model<T | null>(null);
  readonly options = input<readonly RadioOption<T>[]>([]);
  readonly appearance = input<'radio' | 'segmented'>('radio');
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly ariaLabel = input<string | null>(null);
  /** The id of a visible label (when the group is not inside an <mk-field> with a label). */
  readonly ariaLabelledby = input<string | null>(null);
  readonly inputId = input(uniqueId('mk-radio'));

  /** The option that takes Tab: the checked one, else the first enabled one. */
  protected readonly tabStop = computed(() => {
    const options = this.options();
    const checked = options.findIndex((o) => this.isChecked(o));
    return checked >= 0 ? checked : Math.max(0, options.findIndex((o) => !o.disabled));
  });

  protected isChecked(option: RadioOption<T>): boolean {
    return option.value === this.value();
  }

  protected select(option: RadioOption<T>): void {
    if (option.disabled || this.isDisabled()) return;
    if (!this.isChecked(option)) this.commit(option.value);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (this.isDisabled()) return;
    const options = this.options();
    const buttons = [...this.host.querySelectorAll<HTMLButtonElement>('.option')];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    const forward = this.theme.rtl() && this.orientation() === 'horizontal' ? 'ArrowLeft' : 'ArrowRight';
    const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      this.select(options[current]);
      return;
    }
    const step = event.key === forward || event.key === 'ArrowDown' ? 1 : event.key === back || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    // The next enabled option that way, wrapping around.
    const count = options.length;
    const next = Array.from({ length: count }, (_, k) => (current + step * (k + 1) + count * count) % count).find((i) => !options[i].disabled) ?? current;
    buttons[next].focus();
    this.select(options[next]);
  }

  protected onFocusOut(event: FocusEvent): void {
    if (!this.host.contains(event.relatedTarget as Node)) this.touch();
  }
}
