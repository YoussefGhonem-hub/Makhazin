import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { BranchContext } from '../core/session/branch-context.service';
import { SessionService } from '../core/session/session.service';
import { SupportSession } from '../core/session/support-session.service';
import { LayoutService } from '../core/theme/layout.service';
import { Icon } from '../shared/ui/icon/icon';
import { ApprovalsBadge } from './approvals-badge';
import { PageHeader, TopBar } from './bars';
import { BottomBar } from './bottom-bar';
import { CommandPaletteComponent } from './command-palette';
import { NavService } from './nav';
import { NavRail } from './nav-rail';
import { SideMenu } from './side-menu';
import { NotificationStore } from '../core/notifications/notification-store';

/**
 * The app shell (DESIGN §7): phone bottom bar, tablet rail, desktop ticket-stub side menu with the
 * page header and the canvas. One router outlet whatever the layout, so a resize never rebuilds the
 * page. The content area is the scroll container; scrolling down hides the bottom bar.
 */
@Component({
  selector: 'mk-shell',
  imports: [RouterOutlet, SideMenu, BottomBar, NavRail, PageHeader, TopBar, CommandPaletteComponent, TranslatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shell" [attr.data-layout]="layout.size()">
      <a class="skip" href="#main">{{ 'shell.skipToContent' | t }}</a>
      @if (layout.desktop()) {
        <mk-side-menu
          [entries]="nav.entries()"
          [breaks]="nav.breaks()"
          [selectedId]="nav.selectedId()"
          [subtitle]="branch.subtitle()"
          [name]="name()"
          [role]="role()"
          (signOut)="signOut()"
        />
      } @else if (layout.size() === 'tablet') {
        <mk-nav-rail [items]="railItems()" [selectedId]="nav.selectedId()" />
      }
      <div class="column">
        @if (layout.desktop()) {
          <mk-page-header [root]="nav.atRoot()" />
        }
        <main id="main" class="content" [class.mk-canvas]="layout.desktop()" tabindex="-1" (scroll)="onScroll($event)">
          @if (!layout.desktop()) {
            <mk-top-bar [root]="nav.atRoot()" />
          }
          @if (session.isSupport()) {
            <div class="banner support" role="status">
              <mk-icon name="verified" [size]="18" />
              <span class="banner-text">{{ 'shell.supportBanner' | t: { tenant: session.tenant()?.name ?? '' } }}</span>
              <button type="button" class="mk-btn mk-btn--text mk-btn--sm" (click)="exitSupport()">{{ 'shell.exitSupport' | t }}</button>
            </div>
          } @else if (session.tenant()?.status === 'Suspended') {
            <div class="banner suspended" role="status">
              <mk-icon name="pause-circle" [size]="18" />
              <span class="banner-text">{{ 'shell.suspendedBanner' | t }}</span>
            </div>
          }
          <div class="page-host">
            <router-outlet />
          </div>
        </main>
      </div>
      @if (layout.phone()) {
        <mk-bottom-bar [items]="nav.bottomBar()" [center]="nav.home()" [selectedId]="nav.selectedId()" [hidden]="barHidden()" />
      }
    </div>
    @if (session.tenant()) {
      <mk-command-palette />
    }
  `,
  styleUrl: './shell.scss',
})
export class Shell {
  protected readonly layout = inject(LayoutService);
  protected readonly nav = inject(NavService);
  protected readonly session = inject(SessionService);
  protected readonly branch = inject(BranchContext);
  private readonly support = inject(SupportSession);
  private readonly i18n = inject(I18n);

  private readonly scrolledDown = signal(false);
  private readonly keyboardOpen = signal(false);
  private lastScroll = 0;

  protected readonly barHidden = computed(() => this.scrolledDown() || this.keyboardOpen());
  protected readonly railItems = computed(() => [...this.nav.entries(), { id: 'account', labelKey: 'nav.account', icon: 'user' as const, url: '/account' }]);
  protected readonly name = computed(() => this.session.user()?.displayName ?? '');
  protected readonly role = computed(() => {
    if (this.session.isSupport()) return this.i18n.t('shell.roleSupport');
    const roles = this.session.roles();
    if (roles.length) return roles.map((r) => this.i18n.name(r)).join(this.i18n.locale() === 'ar' ? '، ' : ', ');
    if (this.session.isOwner()) return this.i18n.t('shell.roleOwner');
    if (!this.session.tenant() && this.session.isPlatformAdmin()) return this.i18n.t('shell.roleStaff');
    return this.session.tenant()?.name ?? this.i18n.t('shell.roleMember');
  });

  constructor() {
    // Live notifications (SignalR) and the approvals count start with the shell.
    inject(NotificationStore);
    inject(ApprovalsBadge);
    const router = inject(Router);
    // A new page starts with the bar shown.
    router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.scrolledDown.set(false);
      this.lastScroll = 0;
    });

    const viewport = globalThis.visualViewport;
    if (viewport) {
      const onResize = () => this.keyboardOpen.set(globalThis.innerHeight - viewport.height > 150);
      viewport.addEventListener('resize', onResize);
      inject(DestroyRef).onDestroy(() => viewport.removeEventListener('resize', onResize));
    }

    effect(() => {
      // Leaving the phone layout always brings the bar back.
      if (!this.layout.phone()) this.scrolledDown.set(false);
    });
  }

  protected onScroll(event: Event): void {
    const top = (event.target as HTMLElement).scrollTop;
    const delta = top - this.lastScroll;
    if (Math.abs(delta) > 6) {
      this.scrolledDown.set(delta > 0 && top > 56);
      this.lastScroll = top;
    }
  }

  protected signOut(): void {
    void this.session.signOut();
  }

  protected exitSupport(): void {
    void this.support.exit();
  }
}
