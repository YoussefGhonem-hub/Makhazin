import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Page } from '../../../shared/ui/page';
import { Pressable } from '../../../shared/ui/pressable';

interface Tile {
  id: string;
  icon: IconName;
  url: string;
  params?: Record<string, string>;
}

const TILES: readonly Tile[] = [
  { id: 'receivable', icon: 'hand-coins', url: '/partners/reports/aging', params: { role: 'Customer' } },
  { id: 'payable', icon: 'banknote', url: '/partners/reports/aging', params: { role: 'Vendor' } },
  { id: 'statement', icon: 'scroll-text', url: '/partners/reports/statement' },
  { id: 'reconciliation', icon: 'scale', url: '/partners/reports/reconciliation' },
];

/** The reports of customers and vendors. */
@Component({
  selector: 'mk-partners-reports-page',
  imports: [RouterLink, TranslatePipe, Page, Icon, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.reports.title' | t">
      <ul class="tiles">
        @for (tile of tiles; track tile.id; let i = $index) {
          <li class="mk-enter-item" [style.--mk-i]="i">
            <a class="tile" mkPressable [routerLink]="tile.url" [queryParams]="tile.params ?? {}">
              <span class="icon" aria-hidden="true"><mk-icon [name]="tile.icon" [size]="22" /></span>
              <span class="text">
                <span class="name">{{ 'partners.reports.' + tile.id | t }}</span>
                <span class="hint">{{ 'partners.reports.' + tile.id + 'Hint' | t }}</span>
              </span>
              <mk-icon name="chevron-right" [size]="18" />
            </a>
          </li>
        }
      </ul>
    </mk-page>
  `,
  styles: `
    .tiles { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); }
    .tile { display: flex; align-items: center; gap: 14px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; block-size: 100%; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: color-mix(in srgb, var(--mk-on-surface) 4%, var(--mk-card)); }
    .icon { display: grid; place-items: center; flex: none; inline-size: 44px; block-size: 44px; border-radius: 50%; background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .text { flex: 1; display: grid; gap: 2px; min-inline-size: 0; }
    .name { font: var(--mk-title-s); }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class PartnersReportsPage {
  protected readonly tiles = TILES;
}
