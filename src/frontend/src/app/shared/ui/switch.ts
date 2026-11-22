import { ChangeDetectionStrategy, Component, forwardRef, input, model } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { uniqueId } from './ids';
import { ValueControl } from './control';

/**
 * An on / off switch (WAI-ARIA APG switch: a button with `role="switch"` and `aria-checked`;
 * Space and Enter toggle). Material 3 look on touch (52×32), Fluent on desktop (40×20).
 *
 * ```html
 * <mk-switch formControlName="isActive" [label]="'common.active' | t" />
 * ```
 */
@Component({
  selector: 'mk-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkSwitch), multi: true }],
  host: { class: 'mk-switch', '[class.is-disabled]': 'isDisabled()' },
  template: `
    <button
      type="button"
      role="switch"
      class="track"
      [id]="inputId()"
      [class.on]="value()"
      [attr.aria-checked]="value()"
      [attr.aria-label]="ariaLabel()"
      [attr.aria-describedby]="describedBy()"
      [disabled]="isDisabled()"
      (click)="commit(!value())"
      (blur)="touch()"
    >
      <span class="thumb" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      </span>
    </button>
    @if (label()) {
      <label class="text" [for]="inputId()">{{ label() }}</label>
    }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 12px; vertical-align: middle; }
    .track {
      position: relative;
      flex: none;
      inline-size: 52px;
      block-size: 32px;
      padding: 0;
      border: 2px solid var(--mk-outline);
      border-radius: 999px;
      background: var(--mk-surface-container-highest);
      cursor: pointer;
      transition: background-color var(--mk-normal) var(--mk-ease-standard), border-color var(--mk-normal) var(--mk-ease-standard);
    }
    .track:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .thumb {
      position: absolute;
      inset-block: 0;
      inset-inline-start: 6px;
      margin-block: auto;
      display: grid;
      place-items: center;
      inline-size: 16px;
      block-size: 16px;
      border-radius: 50%;
      background: var(--mk-outline);
      transition: inset-inline-start var(--mk-normal) var(--mk-ease-spring), inline-size var(--mk-normal) var(--mk-ease-spring),
        block-size var(--mk-normal) var(--mk-ease-spring), background-color var(--mk-normal) var(--mk-ease-standard);
    }
    .thumb svg { inline-size: 16px; block-size: 16px; fill: none; stroke: var(--mk-on-primary-container); stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; opacity: 0; transition: opacity var(--mk-fast) var(--mk-ease-enter); }
    .track.on { background: var(--mk-primary); border-color: var(--mk-primary); }
    .track.on .thumb { inset-inline-start: 22px; inline-size: 24px; block-size: 24px; background: var(--mk-on-primary); }
    .track.on .thumb svg { opacity: 1; }
    .track:not(:disabled):active .thumb { inline-size: 28px; block-size: 28px; }
    .track.on:not(:disabled):active .thumb { inset-inline-start: 18px; }
    :host(.is-disabled) { opacity: 0.45; }
    :host(.is-disabled) .track { cursor: default; }
    .text { font: var(--mk-body); color: var(--mk-on-surface); cursor: pointer; }

    :host-context([data-density='desktop']) .track { inline-size: 40px; block-size: 20px; border-width: 1px; }
    :host-context([data-density='desktop']) .thumb { inset-inline-start: 3px; inline-size: 12px; block-size: 12px; }
    :host-context([data-density='desktop']) .thumb svg { display: none; }
    :host-context([data-density='desktop']) .track.on .thumb { inset-inline-start: 22px; inline-size: 14px; block-size: 14px; }
    :host-context([data-density='desktop']) .track:not(:disabled):active .thumb { inline-size: 16px; block-size: 12px; }
    :host-context([data-density='desktop']) .track.on:not(:disabled):active .thumb { inset-inline-start: 20px; }
    @media (prefers-reduced-motion: reduce) { .thumb { transition-duration: var(--mk-fast); transition-timing-function: var(--mk-ease-standard); } }
  `,
})
export class MkSwitch extends ValueControl<boolean> {
  readonly value = model(false);
  readonly label = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly inputId = input(uniqueId('mk-switch'));

  protected override normalize(value: boolean): boolean {
    return !!value;
  }
}
