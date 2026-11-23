import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { DigitsPipe } from '../core/i18n/pipes';

/**
 * A coral count on a navigation item, with a 2px ring in the colour behind it (`--mk-badge-ring`).
 * It pops in on the bouncy spring; above 99 it shows "99+". Screen readers get the count from the
 * item's label, so the badge itself is hidden from them.
 */
@Component({
  selector: 'mk-nav-badge',
  imports: [DigitsPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
    @if (count() > 0) {
      <span class="badge" animate.enter="pop-in" animate.leave="pop-out"><bdi dir="ltr">{{ text() | mkDigits }}</bdi></span>
    }
  `,
  styles: `
    :host { display: inline-flex; }
    .badge {
      display: inline-grid;
      place-items: center;
      min-inline-size: 18px;
      block-size: 18px;
      padding-inline: 4px;
      border-radius: 999px;
      background: var(--mk-attention);
      color: var(--mk-on-attention);
      box-shadow: 0 0 0 2px var(--mk-badge-ring, var(--mk-nav-bar));
      font-family: var(--mk-font);
      font-size: 10px;
      font-weight: 700;
      line-height: 1;
    }
    .pop-in { animation: mk-pop var(--mk-slow) var(--mk-ease-spring-bouncy) both; }
    .pop-out { animation: mk-fade-out var(--mk-fast-exit) var(--mk-ease-exit) both; }
    @media (prefers-reduced-motion: reduce) {
      .pop-in { animation: mk-fade-in var(--mk-fast) var(--mk-ease-enter) both; }
    }
  `,
})
export class NavBadge {
  readonly count = input(0);
  protected readonly text = computed(() => (this.count() > 99 ? '99+' : String(this.count())));
}
