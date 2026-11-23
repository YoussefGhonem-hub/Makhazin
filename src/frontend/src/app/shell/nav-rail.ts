import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { ThemeService } from '../core/theme/theme.service';
import { Icon } from '../shared/ui/icon/icon';
import { Pressable } from '../shared/ui/pressable';
import { NavBadge } from './nav-badge';
import type { NavEntry } from './nav';

const SLOT = 72;
const GAP = 4;

/**
 * Tablet navigation (600–1023px), DESIGN §7.3: a 96px rail with 72px slots, 4px apart and 8px in
 * from the edges, labels under the icons, and the same sliding mint indicator (36px radius),
 * filled-icon bounce and badges as the bottom bar.
 */
@Component({
  selector: 'mk-nav-rail',
  imports: [RouterLink, TranslatePipe, Icon, Pressable, NavBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav [attr.aria-label]="'nav.label' | t">
      <ul class="slots">
        @if (reduced()) {
          @for (i of selectedSlots(); track i) {
            <li class="pill" aria-hidden="true" [style.--y.px]="i * pitch" animate.enter="mk-state-enter" animate.leave="mk-state-leave"></li>
          }
        } @else {
          <li class="pill moving" aria-hidden="true" [class.hidden]="selectedIndex() < 0" [style.--y.px]="Math.max(selectedIndex(), 0) * pitch"></li>
        }
        @for (item of items(); track item.id; let i = $index) {
          <li>
            <a
              class="slot"
              mkPressable
              pressedScale="0.94"
              [routerLink]="item.url"
              [class.selected]="i === selectedIndex()"
              [attr.aria-current]="i === selectedIndex() ? 'page' : null"
              [attr.aria-label]="label(item)"
            >
              <span class="icon">
                <mk-icon [name]="item.icon" [size]="24" [filled]="i === selectedIndex()" />
                <mk-nav-badge class="badge" [count]="item.badge ?? 0" />
              </span>
              <span class="label" aria-hidden="true">{{ item.labelKey | t }}</span>
            </a>
          </li>
        }
      </ul>
    </nav>
  `,
  styles: `
    :host {
      display: block;
      inline-size: 96px;
      flex: none;
      block-size: 100%;
      overflow-y: auto;
      background: var(--mk-surface-container-low);
      padding-block: 12px;
      --mk-badge-ring: var(--mk-surface-container-low);
    }
    .slots { position: relative; margin: 0; padding: 0 8px; list-style: none; display: grid; gap: 4px; }
    .pill {
      position: absolute;
      inset-block-start: 0;
      inset-inline: 8px;
      block-size: 72px;
      border-radius: 36px;
      background: var(--mk-nav-indicator);
      transform: translateY(var(--y));
      pointer-events: none;
      transition: opacity var(--mk-fast) var(--mk-ease-enter);
    }
    .pill.moving { transition: transform var(--mk-normal) var(--mk-ease-spring), opacity var(--mk-fast) var(--mk-ease-enter); }
    .pill.hidden { opacity: 0; }
    .slot {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      block-size: 72px;
      border-radius: 36px;
      color: var(--mk-on-surface-variant);
      text-decoration: none;
      transition: color var(--mk-fast) var(--mk-ease-enter), transform var(--mk-fast) var(--mk-ease-spring);
      --mk-icon-knockout: var(--mk-surface-container-low);
    }
    .slot:hover:not(.selected) { background: var(--mk-hover-layer); }
    .slot.selected { color: var(--mk-on-nav-indicator); --mk-icon-knockout: var(--mk-nav-indicator); --mk-badge-ring: var(--mk-on-nav-indicator); }
    .slot.selected .icon { animation: rail-bounce var(--mk-slow) var(--mk-ease-standard); }
    .icon { position: relative; display: inline-flex; }
    .badge { position: absolute; inset-block-start: -3px; inset-inline-end: -6px; }
    .label {
      font-family: var(--mk-font);
      font-size: 11px;
      line-height: 1.2;
      font-weight: 500;
      text-align: center;
      padding-inline: 6px;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .slot.selected .label { font-weight: 700; }
    @keyframes rail-bounce { 30% { transform: scale(1.18); } 100% { transform: scale(1); } }
    @media (prefers-reduced-motion: reduce) {
      .slot.selected .icon { animation: none; }
    }
  `,
})
export class NavRail {
  private readonly i18n = inject(I18n);
  protected readonly reduced = inject(ThemeService).reducedMotion;
  protected readonly Math = Math;
  protected readonly pitch = SLOT + GAP;

  readonly items = input.required<NavEntry[]>();
  readonly selectedId = input<string | null>(null);

  protected readonly selectedIndex = computed(() => this.items().findIndex((e) => e.id === this.selectedId()));
  protected readonly selectedSlots = computed(() => (this.selectedIndex() >= 0 ? [this.selectedIndex()] : []));

  protected label(item: NavEntry): string {
    const label = this.i18n.t(item.labelKey);
    return item.badge ? this.i18n.t('nav.withBadge', { label, count: item.badge }) : label;
  }
}
