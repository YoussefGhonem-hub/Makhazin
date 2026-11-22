import { ChangeDetectionStrategy, Component, forwardRef, input, model } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { uniqueId } from './ids';
import { ValueControl } from './control';

/**
 * A checkbox (WAI-ARIA APG checkbox: Space toggles; mixed state with `indeterminate`). It is a real
 * `<input type="checkbox">` under the drawn box, so keyboard, forms and screen readers behave
 * natively. Give it a `label`, or wrap it in a `<label>` together with the text.
 *
 * ```html
 * <mk-checkbox formControlName="remember" [label]="'auth.remember' | t" />
 * <label class="mk-check-row"><mk-checkbox [(value)]="all" [indeterminate]="some" /> All</label>
 * ```
 */
@Component({
  selector: 'mk-checkbox',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkCheckbox), multi: true }],
  host: { class: 'mk-checkbox', '[class.is-disabled]': 'isDisabled()' },
  template: `
    <span class="box" [class.on]="value() || indeterminate()">
      <input
        type="checkbox"
        [id]="inputId()"
        [checked]="value()"
        [indeterminate]="indeterminate()"
        [disabled]="isDisabled()"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="invalid() || null"
        (change)="toggle($event)"
        (blur)="touch()"
      />
      <svg viewBox="0 0 24 24" aria-hidden="true">
        @if (indeterminate()) {
          <path d="M6 12h12" />
        } @else {
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        }
      </svg>
    </span>
    @if (label()) {
      <label class="text" [for]="inputId()">{{ label() }}</label>
    }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 10px; vertical-align: middle; }
    .box {
      position: relative;
      display: inline-grid;
      place-items: center;
      flex: none;
      inline-size: 18px;
      block-size: 18px;
      border: 2px solid var(--mk-on-surface-variant);
      border-radius: 3px;
      background: transparent;
      color: var(--mk-on-primary);
      transition: background-color var(--mk-fast) var(--mk-ease-enter), border-color var(--mk-fast) var(--mk-ease-enter);
    }
    /* A 40px touch target around the 18px box. */
    .box::before {
      content: '';
      position: absolute;
      inset: -11px;
      border-radius: 50%;
      background: var(--mk-on-surface);
      opacity: 0;
      transition: opacity var(--mk-fast) var(--mk-ease-enter);
    }
    :host(:not(.is-disabled)) .box:hover::before { opacity: var(--mk-state-hover); }
    .box.on { background: var(--mk-primary); border-color: var(--mk-primary); }
    input {
      position: absolute;
      inset: -11px;
      margin: 0;
      opacity: 0;
      cursor: pointer;
      z-index: 1;
    }
    input:focus-visible ~ svg { outline: 2px solid var(--mk-primary); outline-offset: 4px; border-radius: 2px; }
    svg {
      inline-size: 16px;
      block-size: 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.6;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-dasharray: 24;
      stroke-dashoffset: 24;
      transition: stroke-dashoffset var(--mk-fast) var(--mk-ease-enter);
    }
    .box.on svg { stroke-dashoffset: 0; }
    :host(.is-disabled) { opacity: 0.45; }
    :host(.is-disabled) input { cursor: default; }
    .text { font: var(--mk-body); color: var(--mk-on-surface); cursor: pointer; }
    :host-context(.ng-invalid.ng-touched) .box:not(.on) { border-color: var(--mk-error); }
    :host-context([data-density='desktop']) .box { inline-size: 16px; block-size: 16px; border-width: 1px; border-color: var(--mk-outline); border-radius: 4px; }
    :host-context([data-density='desktop']) .box.on { border-color: var(--mk-primary); }
    :host-context([data-density='desktop']) svg { inline-size: 14px; block-size: 14px; }
    :host-context([data-density='desktop']) .box::before, :host-context([data-density='desktop']) input { inset: -6px; }
    @media (prefers-reduced-motion: reduce) { svg { transition: none; } }
  `,
})
export class MkCheckbox extends ValueControl<boolean> {
  readonly value = model(false);
  readonly indeterminate = model(false);
  readonly label = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly inputId = input(uniqueId('mk-checkbox'));

  protected toggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.indeterminate.set(false);
    this.commit(checked);
  }

  protected override normalize(value: boolean): boolean {
    return !!value;
  }
}
