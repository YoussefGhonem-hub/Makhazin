import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../core/i18n/pipes';
import { SessionService } from '../core/session/session.service';
import { Icon } from '../shared/ui/icon/icon';
import { Page } from '../shared/ui/page';
import { Pressable } from '../shared/ui/pressable';
import { NavService } from './nav';

/** Phones: everything that does not fit the bottom bar, the account and sign-out, as 60px tiles. */
@Component({
  selector: 'mk-more-page',
  imports: [RouterLink, TranslatePipe, Icon, Page, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.more' | t" width="narrow">
      <a class="account mk-card mk-enter-item" style="--mk-i: 0" mkPressable routerLink="/account">
        <span class="avatar" aria-hidden="true">{{ initial() }}</span>
        <span class="who">
          <span class="name" dir="auto">{{ session.user()?.displayName }}</span>
          <bdi dir="ltr" class="email">{{ session.user()?.email }}</bdi>
        </span>
        <mk-icon name="chevron-right" [size]="18" />
      </a>
      @for (group of nav.groups(); track group.id; let g = $index) {
        <ul class="mk-tile-list group">
          @for (entry of group.entries; track entry.id; let i = $index) {
            <li class="mk-enter-item" [style.--mk-i]="g + i + 1">
              <a class="mk-tile" mkPressable [routerLink]="entry.url">
                <mk-icon [name]="entry.icon" [size]="22" />
                <span class="label">{{ entry.labelKey | t }}</span>
                <mk-icon name="chevron-right" [size]="18" />
              </a>
            </li>
          }
        </ul>
      }
      <ul class="mk-tile-list group">
        <li>
          <button type="button" class="mk-tile logout" mkPressable (click)="session.signOut()">
            <mk-icon name="sign-out" [size]="22" />
            <span class="label">{{ 'auth.logout' | t }}</span>
          </button>
        </li>
      </ul>
    </mk-page>
  `,
  styles: `
    .account {
      display: flex; align-items: center; gap: 14px; padding: 14px 16px; margin-block-end: 16px;
      color: var(--mk-on-surface); text-decoration: none;
    }
    .avatar {
      display: grid; place-items: center; inline-size: 48px; block-size: 48px; border-radius: 50%;
      background: var(--mk-nav-indicator); color: var(--mk-on-nav-indicator); font: var(--mk-title-l);
    }
    .who { flex: 1; display: grid; min-inline-size: 0; }
    .name { font: var(--mk-title-m); font-weight: 600; }
    .email { font: var(--mk-body-s); color: var(--mk-on-surface-variant); text-align: start; }
    .group { margin-block-end: 16px; }
    .label { flex: 1; text-align: start; font: var(--mk-body-l); }
    .logout { inline-size: 100%; border: 0; color: var(--mk-error); font: inherit; cursor: pointer; }
  `,
})
export class MorePage {
  protected readonly nav = inject(NavService);
  protected readonly session = inject(SessionService);
  protected readonly initial = computed(() => [...(this.session.user()?.displayName.trim() || '?')][0].toUpperCase());
}
