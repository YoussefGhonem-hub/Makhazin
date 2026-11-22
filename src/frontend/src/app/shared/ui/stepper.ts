import { ChangeDetectionStrategy, Component, booleanAttribute, input, output } from '@angular/core';
import { DigitsPipe } from '../../core/i18n/pipes';
import { Icon } from './icon/icon';

export interface Step {
  key: string;
  label: string;
  /** A finished step shows a check (and can be revisited when `linear` is off). */
  done?: boolean;
  /** A step with a problem (e.g. rows with errors). */
  error?: boolean;
}

/**
 * The steps of a wizard (the import wizard): an ordered list; the current step has
 * `aria-current="step"`. Finished steps can be clicked to go back unless `linear`.
 * Horizontal on wide screens; on phones only the current step's label shows.
 *
 * ```html
 * <mk-stepper [steps]="steps()" [active]="step()" (stepSelected)="go($event)" />
 * ```
 */
@Component({
  selector: 'mk-stepper',
  imports: [Icon, DigitsPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-stepper' },
  template: `
    <ol class="steps" [attr.aria-label]="ariaLabel()">
      @for (step of steps(); track step.key; let i = $index; let last = $last) {
        <li class="step" [class.current]="step.key === active()" [class.done]="step.done" [class.error]="step.error" [attr.aria-current]="step.key === active() ? 'step' : null">
          @if (canSelect(step)) {
            <button type="button" class="node" (click)="stepSelected.emit(step.key)">
              <span class="dot">
                @if (step.error) {
                  <mk-icon name="exclamation-triangle" [size]="14" />
                } @else {
                  <mk-icon name="check" [size]="14" />
                }
              </span>
              <span class="label">{{ step.label }}</span>
            </button>
          } @else {
            <span class="node">
              <span class="dot">
                @if (step.error) {
                  <mk-icon name="exclamation-triangle" [size]="14" />
                } @else if (step.done) {
                  <mk-icon name="check" [size]="14" />
                } @else {
                  {{ i + 1 | mkDigits }}
                }
              </span>
              <span class="label">{{ step.label }}</span>
            </span>
          }
          @if (!last) {
            <span class="line" aria-hidden="true"></span>
          }
        </li>
      }
    </ol>
  `,
  styles: `
    :host { display: block; }
    .steps { display: flex; align-items: center; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .step { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-inline-size: 0; }
    .step:last-child { flex: 0 0 auto; }
    .node { display: inline-flex; align-items: center; gap: 8px; min-inline-size: 0; padding: 4px; border: 0; border-radius: 999px; background: transparent; color: var(--mk-on-surface-variant); font: var(--mk-label-l); }
    button.node { cursor: pointer; }
    button.node:hover { color: var(--mk-on-surface); }
    button.node:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .dot { display: inline-grid; place-items: center; flex: none; inline-size: 28px; block-size: 28px; border-radius: 50%; border: 1.5px solid var(--mk-outline); font: var(--mk-label-m); }
    .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .line { flex: 1 1 auto; block-size: 2px; min-inline-size: 16px; border-radius: 1px; background: var(--mk-outline-variant); }
    .current .node { color: var(--mk-on-surface); }
    .current .dot { border-color: var(--mk-primary); border-width: 2px; color: var(--mk-primary); }
    .done .dot { background: var(--mk-primary); border-color: var(--mk-primary); color: var(--mk-on-primary); }
    .done.current .dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--mk-primary) 25%, transparent); }
    .done .line { background: var(--mk-primary); }
    .error .dot { background: var(--mk-error-container); border-color: var(--mk-error); color: var(--mk-on-error-container); }
    @media (max-width: 599px) {
      .step:not(.current) .label { display: none; }
    }
  `,
})
export class MkStepper {
  readonly steps = input.required<readonly Step[]>();
  readonly active = input.required<string>();
  readonly linear = input(false, { transform: booleanAttribute });
  readonly ariaLabel = input<string | null>(null);
  readonly stepSelected = output<string>();

  protected canSelect(step: Step): boolean {
    return !this.linear() && !!step.done && step.key !== this.active();
  }
}
