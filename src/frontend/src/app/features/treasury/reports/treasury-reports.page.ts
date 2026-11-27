import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { Page } from '../../../shared/ui/page';
import { Pressable } from '../../../shared/ui/pressable';
import { TREASURY_SENSITIVE } from '../treasury.access';

interface Tile {
  id: string;
  icon: IconName;
  url: string;
  /** The report shows balances: only for who may see them. */
  balances?: boolean;
}

const TILES: readonly Tile[] = [
  { id: 'position', icon: 'vault', url: '/treasury', balances: true },
  { id: 'book', icon: 'book-open', url: '/treasury/reports/book', balances: true },
  { id: 'cheques', icon: 'ticket', url: '/treasury/reports/cheques' },
  { id: 'custody', icon: 'hand-coins', url: '/treasury/reports/custody' },
  { id: 'reconciliation', icon: 'scale', url: '/treasury/reports/reconciliation' },
];

/** The reports of cash boxes, banks and cheques. */
@Component({
  selector: 'mk-treasury-reports-page',
  imports: [RouterLink, TranslatePipe, Page, Icon, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.reports.title' | t">
      <ul class="tiles">
        @for (tile of tiles(); track tile.id; let i = $index) {
          <li class="mk-enter-item" [style.--mk-i]="i">
            <a class="tile" mkPressable [routerLink]="tile.url">
              <span class="icon" aria-hidden="true"><mk-icon [name]="tile.icon" [size]="22" /></span>
              <span class="text">
                <span class="name">{{ 'treasury.reports.' + tile.id | t }}</span>
                <span class="hint">{{ 'treasury.reports.' + tile.id + 'Hint' | t }}</span>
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
export class TreasuryReportsPage {
  private readonly session = inject(SessionService);
  protected readonly tiles = computed(() => TILES.filter((t) => !t.balances || this.session.can(TREASURY_SENSITIVE.viewBalances)));
}
