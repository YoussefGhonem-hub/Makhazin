import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';

/**
 * A placeholder bone shaped like the content it stands for (DESIGN §9). The highlight sweep is the
 * only continuous animation; with reduced motion the bone stays still.
 */
@Component({
  selector: 'mk-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'aria-hidden': 'true',
    '[style.inline-size]': 'width()',
    '[style.block-size]': 'height()',
    '[style.border-radius]': 'radius()',
  },
  template: ``,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      background: var(--mk-skeleton);
      flex: none;
      max-inline-size: 100%;
    }
    :host::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(90deg, transparent, var(--mk-skeleton-highlight), transparent);
      animation: mk-shimmer calc(var(--mk-slow) * 4) var(--mk-ease-standard) infinite;
    }
    :host-context([dir='rtl'])::after { animation-direction: reverse; }
    @media (prefers-reduced-motion: reduce) {
      :host::after { animation: none; opacity: 0; }
    }
  `,
})
export class Skeleton {
  readonly width = input('100%');
  readonly height = input('14px');
  readonly radius = input('6px');
}

/** Skeleton rows for a list or a grid: an avatar-less row of bones per line. */
@Component({
  selector: 'mk-skeleton-list',
  imports: [Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', '[attr.aria-label]': 'label()' },
  template: `
    @for (row of rows(); track row) {
      <div class="row" [style.--mk-i]="row">
        @if (avatar()) {
          <mk-skeleton width="36px" height="36px" radius="50%" />
        }
        <div class="lines">
          <mk-skeleton [width]="row % 2 ? '46%' : '62%'" height="14px" />
          @if (twoLines()) {
            <mk-skeleton [width]="row % 3 ? '30%' : '38%'" height="11px" />
          }
        </div>
        @for (c of trailing(); track c) {
          <mk-skeleton class="cell" width="72px" height="14px" />
        }
      </div>
    }
  `,
  styles: `
    :host { display: grid; gap: 0; }
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      min-block-size: 52px;
      padding-inline: 12px;
      border-block-end: 1px solid var(--mk-outline-variant);
    }
    :host-context([data-density='desktop']) .row { min-block-size: 40px; }
    .lines { flex: 1; display: grid; gap: 6px; }
    @media (max-width: 599px) { .cell { display: none; } }
  `,
})
export class SkeletonList {
  private readonly i18n = inject(I18n);
  protected readonly label = computed(() => this.i18n.t('common.loading'));
  readonly count = input(6);
  readonly avatar = input(false);
  readonly twoLines = input(true);
  readonly columns = input(2);

  protected readonly rows = computed(() => Array.from({ length: this.count() }, (_, i) => i));
  protected readonly trailing = computed(() => Array.from({ length: this.columns() }, (_, i) => i));
}
