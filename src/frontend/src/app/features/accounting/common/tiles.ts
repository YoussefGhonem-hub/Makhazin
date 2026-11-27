import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Pressable } from '../../../shared/ui/pressable';

/** A link to a screen of a hub (module home, settings, reports), shown to those who may open it. */
export interface HubTile {
  icon: IconName;
  titleKey: string;
  bodyKey: string;
  url: string;
  permission?: string;
  anyOf?: readonly string[];
  module?: string;
}

/** The tiles of a hub screen the user may open. */
@Component({
  selector: 'mk-hub-tiles',
  imports: [RouterLink, TranslatePipe, Icon, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible().length) {
      <ul>
        @for (tile of visible(); track tile.url; let i = $index) {
          <li class="mk-enter-item" [style.--mk-i]="i">
            <a class="tile" mkPressable [routerLink]="tile.url">
              <span class="icon"><mk-icon [name]="tile.icon" [size]="22" /></span>
              <span class="text">
                <span class="title">{{ tile.titleKey | t }}</span>
                <span class="body">{{ tile.bodyKey | t }}</span>
              </span>
              <mk-icon name="chevron-right" [size]="18" />
            </a>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    ul { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); }
    li { display: grid; }
    .tile { display: flex; align-items: center; gap: 14px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: color-mix(in srgb, var(--mk-on-surface) 4%, var(--mk-card)); }
    .icon { display: grid; place-items: center; flex: none; inline-size: 44px; block-size: 44px; border-radius: 50%; background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .text { display: grid; flex: 1; gap: 2px; min-inline-size: 0; }
    .title { font: var(--mk-title-s); }
    .body { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class HubTiles {
  private readonly session = inject(SessionService);
  readonly tiles = input.required<readonly HubTile[]>();
  protected readonly visible = computed(() => this.tiles().filter((t) => this.session.can(t.permission, t.module) && (!t.anyOf?.length || this.session.canAny(t.anyOf, t.module))));
}
