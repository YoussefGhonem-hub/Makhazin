import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ICONS, IconName } from './icons.generated';

interface RenderedPath {
  d: string;
  cls: string;
  width: number | null;
}

/**
 * A line icon from the bundled Lucide set (scripts/icons.mjs, ISC licence, self-hosted). Decorative: the control around it carries
 * the label. `filled` gives navigation icons their selected look; arrows and chevrons mirror in RTL.
 *
 * ```html
 * <mk-icon name="users" [size]="22" [filled]="selected" />
 * ```
 */
@Component({
  selector: 'mk-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-icon', '[class.mk-icon--mirror]': 'mirror()', '[style.--mk-icon-size.px]': 'size()', 'aria-hidden': 'true' },
  template: `
    <svg viewBox="0 0 24 24" focusable="false">
      @for (p of paths(); track $index) {
        <path [attr.d]="p.d" [class]="p.cls" [attr.stroke-width]="p.width" />
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      inline-size: var(--mk-icon-size);
      block-size: var(--mk-icon-size);
      flex: none;
      line-height: 0;
    }
    svg {
      inline-size: 100%;
      block-size: 100%;
      overflow: visible;
    }
    path {
      stroke-linecap: round;
      stroke-linejoin: round;
      transition: fill var(--mk-fast) var(--mk-ease-enter), stroke var(--mk-fast) var(--mk-ease-enter);
    }
    .s { fill: none; stroke: currentColor; stroke-width: 1.75; }
    .f { fill: currentColor; stroke: none; }
    .sf { fill: currentColor; stroke: currentColor; stroke-width: 1.75; }
    .solid { fill: currentColor; }
    .knock.s, .knock.sf { stroke: var(--mk-icon-knockout, transparent); }
    .knock.f, .knock.sf { fill: var(--mk-icon-knockout, transparent); }
    :host-context([dir='rtl']).mk-icon--mirror svg { transform: scaleX(-1); }
  `,
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input(20);
  readonly filled = input(false);

  protected readonly mirror = computed(() => 'mirror' in ICONS[this.name()]);

  protected readonly paths = computed<RenderedPath[]>(() => {
    const def = ICONS[this.name()] as { p: readonly (readonly [string, string, number?])[]; solid?: readonly number[]; knock?: readonly number[] };
    const filled = this.filled();
    return def.p.map(([d, kind, width], i) => {
      let cls = kind;
      if (filled && def.solid?.includes(i)) cls += ' solid';
      if (filled && def.knock?.includes(i)) cls += ' knock';
      return { d, cls, width: width ?? null };
    });
  });
}
