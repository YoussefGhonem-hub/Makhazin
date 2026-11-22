import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../core/i18n/pipes';
import { ThemeService } from '../core/theme/theme.service';
import { Icon } from '../shared/ui/icon/icon';
import { Pressable } from '../shared/ui/pressable';
import { Wordmark } from '../shared/ui/brand';
import { NavBadge } from './nav-badge';
import type { NavEntry } from './nav';

const ROW = 44;
const GAP = 2;
const GROUP_GAP = 19;

/**
 * Desktop navigation (1024px and up), DESIGN §7.4: the stub of the queue ticket. A pine panel
 * (264px) floating 12px from the window edges, cut from the page by a perforated tear line 14px in
 * from its inner edge, with a 9px notch where the line meets the top and the bottom. The selected
 * item sits on the mint pill and a 5.5px hole punched in the tear line marks its row; both slide to a
 * new item on the spring (with reduced motion they crossfade). Dashed rules split the groups.
 */
@Component({
  selector: 'mk-side-menu',
  imports: [RouterLink, TranslatePipe, Icon, Pressable, Wordmark, NavBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-on-pine' },
  template: `
    <nav class="stub" [attr.aria-label]="'nav.label' | t">
      <span class="tear" aria-hidden="true"></span>

      <header class="brand">
        <span class="disc" aria-hidden="true"><mk-wordmark mark /></span>
        <div class="brand-text">
          <span class="product">{{ 'app.name' | t }}</span>
          @if (subtitle()) {
            <span class="context">{{ subtitle() }}</span>
          }
        </div>
      </header>

      <div class="scroll">
        <ul class="items" [style.block-size.px]="height()">
          @if (reduced()) {
            @for (top of selectedTops(); track top) {
              <li class="marker" aria-hidden="true" [style.--y.px]="top" animate.enter="mk-state-enter" animate.leave="mk-state-leave">
                <span class="pill"></span><span class="hole"></span>
              </li>
            }
          } @else {
            <li class="marker moving" aria-hidden="true" [class.hidden]="selectedTop() === null" [style.--y.px]="selectedTop() ?? lastTop">
              <span class="pill"></span><span class="hole"></span>
            </li>
          }
          @for (rule of rules(); track rule) {
            <li class="rule" aria-hidden="true" [style.--y.px]="rule"></li>
          }
          @for (item of layout(); track item.entry.id) {
            <li class="row" [style.--y.px]="item.top">
              <a
                class="link"
                mkPressable
                pressedScale="0.98"
                [routerLink]="item.entry.url"
                [class.selected]="item.entry.id === selectedId()"
                [attr.aria-current]="item.entry.id === selectedId() ? 'page' : null"
              >
                <mk-icon [name]="item.entry.icon" [size]="22" [filled]="item.entry.id === selectedId()" />
                <span class="label">{{ item.entry.labelKey | t }}</span>
                <mk-nav-badge [count]="item.entry.badge ?? 0" />
              </a>
            </li>
          }
        </ul>
      </div>

      <footer class="account">
        <div class="account-box">
          <a class="person" mkPressable routerLink="/account" [attr.aria-label]="name() + ', ' + ('account.title' | t)">
            <span class="avatar" aria-hidden="true">{{ initial() }}</span>
            <span class="who">
              <span class="name" dir="auto">{{ name() }}</span>
              <span class="role">{{ role() }}</span>
            </span>
          </a>
          <button type="button" class="mk-icon-btn logout" [attr.aria-label]="'auth.logout' | t" [title]="'auth.logout' | t" (click)="signOut.emit()">
            <mk-icon name="sign-out" />
          </button>
        </div>
      </footer>
    </nav>
  `,
  styleUrl: './side-menu.scss',
})
export class SideMenu {
  private readonly theme = inject(ThemeService);

  readonly entries = input.required<NavEntry[]>();
  readonly breaks = input<Set<number>>(new Set());
  readonly selectedId = input<string | null>(null);
  readonly subtitle = input<string>('');
  readonly name = input<string>('');
  readonly role = input<string>('');
  readonly signOut = output<void>();

  protected readonly reduced = this.theme.reducedMotion;
  protected lastTop = 0;

  protected readonly layout = computed(() => {
    const breaks = this.breaks();
    let y = 0;
    return this.entries().map((entry, i) => {
      if (i > 0 && breaks.has(i)) y += GROUP_GAP;
      const top = y;
      y += ROW + GAP;
      return { entry, top };
    });
  });

  protected readonly height = computed(() => {
    const items = this.layout();
    return items.length ? items[items.length - 1].top + ROW : 0;
  });

  protected readonly rules = computed(() =>
    this.layout()
      .filter((item, i) => i > 0 && this.breaks().has(i))
      .map((item) => item.top - GROUP_GAP / 2 - GAP / 2),
  );

  protected readonly selectedTop = computed(() => {
    const top = this.layout().find((item) => item.entry.id === this.selectedId())?.top ?? null;
    if (top !== null) this.lastTop = top;
    return top;
  });

  protected readonly selectedTops = computed(() => {
    const top = this.selectedTop();
    return top === null ? [] : [top];
  });

  protected readonly initial = computed(() => [...(this.name().trim() || '?')][0].toUpperCase());
}
