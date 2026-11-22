import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { Icon } from '../shared/ui/icon/icon';
import { Pressable } from '../shared/ui/pressable';
import { Wordmark } from '../shared/ui/brand';
import { NavBadge } from './nav-badge';
import type { NavEntry } from './nav';

/**
 * The phone's bottom navigation (DESIGN §7.2): a full-width pine bar, 64px with 26px top corners,
 * icons only (the label is what screen readers hear), and the mark raised in a 62px disc in the
 * middle that opens the dashboard. The selected icon turns filled and mint with a soft glow and a
 * small bounce. It slides away while content scrolls down or the keyboard is open.
 */
@Component({
  selector: 'mk-bottom-bar',
  imports: [NgTemplateOutlet, RouterLink, TranslatePipe, Icon, Pressable, Wordmark, NavBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-on-pine', '[class.away]': 'hidden()', '[attr.aria-hidden]': 'hidden() || null', '[attr.inert]': 'hidden() || null' },
  template: `
    <nav class="bar" [attr.aria-label]="'nav.label' | t">
      <div class="side">
        @for (item of start(); track item.id) {
          <ng-container [ngTemplateOutlet]="itemTpl" [ngTemplateOutletContext]="{ $implicit: item }" />
        }
      </div>
      <span class="hollow" aria-hidden="true"></span>
      <div class="side">
        @for (item of end(); track item.id) {
          <ng-container [ngTemplateOutlet]="itemTpl" [ngTemplateOutletContext]="{ $implicit: item }" />
        }
      </div>
    </nav>
    @if (center(); as c) {
      <a
        class="center"
        mkPressable
        pressedScale="0.9"
        [routerLink]="c.url"
        [class.selected]="c.id === selectedId()"
        [attr.aria-current]="c.id === selectedId() ? 'page' : null"
        [attr.aria-label]="c.labelKey | t"
      >
        <mk-wordmark mark />
      </a>
    }

    <ng-template #itemTpl let-item>
      <a
        class="item"
        mkPressable
        pressedScale="0.85"
        [routerLink]="item.url"
        [class.selected]="item.id === selectedId()"
        [attr.aria-current]="item.id === selectedId() ? 'page' : null"
        [attr.aria-label]="label(item)"
      >
        <span class="icon">
          <mk-icon [name]="item.icon" [size]="27" [filled]="item.id === selectedId()" />
          <mk-nav-badge class="badge" [count]="item.badge ?? 0" />
        </span>
      </a>
    </ng-template>
  `,
  styleUrl: './bottom-bar.scss',
})
export class BottomBar {
  private readonly i18n = inject(I18n);

  readonly items = input.required<NavEntry[]>();
  readonly center = input<NavEntry | null>(null);
  readonly selectedId = input<string | null>(null);
  readonly hidden = input(false);

  protected readonly start = computed(() => this.items().slice(0, Math.ceil(this.items().length / 2)));
  protected readonly end = computed(() => this.items().slice(Math.ceil(this.items().length / 2)));

  protected label(item: NavEntry): string {
    const label = this.i18n.t(item.labelKey);
    return item.badge ? this.i18n.t('nav.withBadge', { label, count: item.badge }) : label;
  }
}
