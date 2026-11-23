import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * A small circular spinner for work in progress. Decorative by default (the surrounding text says
 * what is loading); give it a `label` when it stands alone, and it becomes a `role="status"`.
 */
@Component({
  selector: 'mk-spinner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mk-spinner',
    '[attr.role]': "label() ? 'status' : null",
    '[attr.aria-label]': 'label()',
    '[attr.aria-hidden]': 'label() ? null : true',
    '[style.--size.px]': 'size()',
  },
  template: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" /></svg>`,
  styles: `
    :host { display: inline-flex; inline-size: var(--size); block-size: var(--size); color: var(--mk-primary); flex: none; vertical-align: middle; }
    svg { inline-size: 100%; block-size: 100%; animation: mk-spin calc(var(--mk-slow) * 3.5) linear infinite; }
    circle { fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-dasharray: 44 60; }
    @media (prefers-reduced-motion: reduce) { svg { animation-duration: calc(var(--mk-slow) * 8); } }
  `,
})
export class MkSpinner {
  readonly size = input(20);
  readonly label = input<string | null>(null);
}

/**
 * A linear progress bar (`role="progressbar"`): determinate with a `value` from 0 to `max`,
 * indeterminate (a moving bar) when the value is null.
 */
@Component({
  selector: 'mk-progress-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mk-progress-bar',
    role: 'progressbar',
    '[class.indeterminate]': 'value() === null',
    '[attr.aria-valuemin]': '0',
    '[attr.aria-valuemax]': 'max()',
    '[attr.aria-valuenow]': 'value()',
    '[attr.aria-label]': 'label()',
  },
  template: `<span class="bar" [style.inline-size.%]="percent()"></span>`,
  styles: `
    :host { position: relative; display: block; block-size: 4px; border-radius: 2px; overflow: hidden; background: var(--mk-secondary-container); }
    .bar { position: absolute; inset-block: 0; inset-inline-start: 0; border-radius: inherit; background: var(--mk-primary); transition: inline-size var(--mk-normal) var(--mk-ease-standard); }
    :host(.indeterminate) .bar { inline-size: 40% !important; animation: mk-progress calc(var(--mk-slow) * 4) var(--mk-ease-standard) infinite; }
    :host-context([dir='rtl']):host(.indeterminate) .bar { animation-direction: reverse; }
    @keyframes mk-progress { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
    @media (prefers-reduced-motion: reduce) { :host(.indeterminate) .bar { animation: none; inline-size: 100% !important; opacity: 0.5; } }
  `,
})
export class MkProgressBar {
  readonly value = input<number | null>(null);
  readonly max = input(100);
  readonly label = input<string | null>(null);
  protected readonly percent = computed(() => {
    const value = this.value();
    return value === null ? 40 : Math.max(0, Math.min(100, (value / (this.max() || 1)) * 100));
  });
}
