import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { EmptyState } from '../../shared/ui/empty-state';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Pressable } from '../../shared/ui/pressable';
import { TicketCard } from '../../shared/ui/ticket-card';

interface StartTile {
  icon: IconName;
  titleKey: string;
  bodyKey: string;
  url: string;
  permission: string;
}

const TILES: StartTile[] = [
  { icon: 'building', titleKey: 'home.tiles.companies', bodyKey: 'home.tiles.companiesBody', url: '/settings/companies', permission: 'org.companies.view' },
  { icon: 'map-marker', titleKey: 'home.tiles.branches', bodyKey: 'home.tiles.branchesBody', url: '/settings/branches', permission: 'org.branches.view' },
  { icon: 'users', titleKey: 'home.tiles.users', bodyKey: 'home.tiles.usersBody', url: '/settings/users', permission: 'identity.users.view' },
  { icon: 'shield', titleKey: 'home.tiles.roles', bodyKey: 'home.tiles.rolesBody', url: '/settings/roles', permission: 'identity.roles.view' },
];

/**
 * The home screen until the role dashboards arrive (P14): one pine hero ticket with the welcome,
 * then the first steps for the account, as an empty state with actions.
 */
@Component({
  selector: 'mk-home-page',
  imports: [RouterLink, TranslatePipe, DatePipe, Page, TicketCard, EmptyState, Icon, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.dashboard' | t">
      <div class="layout">
        <mk-ticket-card pine class="hero mk-enter-item" style="--mk-i: 0">
          <p class="eyebrow">{{ today | mkDate: 'date' }}</p>
          <h2 class="welcome" dir="auto">{{ greeting() }}</h2>
          <p class="lead">{{ 'home.lead' | t }}</p>
          <div mkStub class="stub">
            <mk-icon name="map-marker" [size]="18" />
            <span class="where" dir="auto">{{ branch.subtitle() || session.tenant()?.name }}</span>
          </div>
        </mk-ticket-card>

        <section class="start mk-card mk-enter-item" style="--mk-i: 1">
          <mk-empty-state
            [title]="'home.emptyTitle' | t"
            [message]="'home.emptyMessage' | t"
            [actionLabel]="primaryAction() ? (primaryAction()!.titleKey | t) : null"
            (action)="go(primaryAction()?.url)"
          />
        </section>

        @if (tiles().length) {
          <section class="tiles" [attr.aria-label]="'home.firstSteps' | t">
            <h2 class="section-title mk-enter-item" style="--mk-i: 2">{{ 'home.firstSteps' | t }}</h2>
            <div class="tile-grid">
              @for (tile of tiles(); track tile.url; let i = $index) {
                <a class="tile mk-enter-item" [style.--mk-i]="i + 3" mkPressable [routerLink]="tile.url">
                  <span class="tile-icon"><mk-icon [name]="tile.icon" [size]="22" /></span>
                  <span class="tile-text">
                    <span class="tile-title">{{ tile.titleKey | t }}</span>
                    <span class="tile-body">{{ tile.bodyKey | t }}</span>
                  </span>
                  <mk-icon name="chevron-right" [size]="18" />
                </a>
              }
            </div>
          </section>
        }
      </div>
    </mk-page>
  `,
  styles: `
    .layout { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
    @media (min-width: 1024px) {
      .layout { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); }
      .tiles { grid-column: 1 / -1; }
    }
    .eyebrow { font: var(--mk-label-m); opacity: 0.85; }
    .welcome { font: var(--mk-headline-m); margin-block-start: 8px; }
    .lead { font: var(--mk-body-l); opacity: 0.9; margin-block-start: 8px; }
    .stub { display: flex; align-items: center; gap: 8px; font: var(--mk-title-s); }
    .where { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .start { display: grid; place-items: center; }
    .section-title { font: var(--mk-title-m); font-weight: 600; margin-block-end: 12px; }
    .tile-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
    .tile {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 16px;
      border-radius: var(--mk-card-radius);
      background: var(--mk-card);
      color: var(--mk-on-surface);
      text-decoration: none;
    }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: color-mix(in srgb, var(--mk-on-surface) 4%, var(--mk-card)); }
    .tile-icon {
      display: grid;
      place-items: center;
      inline-size: 44px;
      block-size: 44px;
      flex: none;
      border-radius: 50%;
      background: var(--mk-primary-container);
      color: var(--mk-on-primary-container);
    }
    .tile-text { flex: 1; display: grid; gap: 2px; min-inline-size: 0; }
    .tile-title { font: var(--mk-title-s); }
    .tile-body { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class HomePage {
  protected readonly session = inject(SessionService);
  protected readonly branch = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly today = new Date();
  protected readonly tiles = computed(() => TILES.filter((t) => this.session.can(t.permission)));
  protected readonly primaryAction = computed(() => this.tiles()[0] ?? null);

  protected readonly greeting = computed(() => {
    const hour = new Date().getHours();
    const key = hour < 12 ? 'home.morning' : hour < 18 ? 'home.afternoon' : 'home.evening';
    const name = this.session.user()?.displayName.split(' ')[0] ?? '';
    return this.i18n.t(key, { name });
  });

  protected go(url: string | undefined): void {
    if (url) void this.router.navigateByUrl(url);
  }
}
