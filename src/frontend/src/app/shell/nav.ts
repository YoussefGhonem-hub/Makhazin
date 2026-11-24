import { Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs/operators';
import { PageService } from '../core/layout/page.service';
import { SessionService } from '../core/session/session.service';
import { NAV_CONTRIBUTIONS } from './nav.registry';
import { composeNav, type NavEntry, type NavGroup } from './nav.types';

export type { NavContribution, NavEntry, NavGroup, NavGroupId } from './nav.types';

/**
 * The menu (DESIGN §7.4 groups), composed from every module's `<module>.nav.ts` (nav.registry.ts).
 * An entry shows only when the user has its permission (or one of `anyOf`) and its module is on
 * for the tenant (PHASES §3.2).
 */
export const NAV_GROUPS: readonly NavGroup[] = composeNav(NAV_CONTRIBUTIONS);

/** Whether the signed-in user may see an entry (tenant, staff, permission or any of, module). */
export function canSeeEntry(entry: NavEntry, session: Pick<SessionService, 'can' | 'canAny'>, hasTenant: boolean, staff: boolean): boolean {
  if ((entry.tenant && !hasTenant) || (entry.platform && !staff)) return false;
  if (!session.can(entry.permission, entry.module)) return false;
  return !entry.anyOf?.length || session.canAny(entry.anyOf, entry.module);
}

export const MORE_ENTRY: NavEntry = { id: 'more', labelKey: 'nav.more', icon: 'ellipsis-h', url: '/more' };

/** The visible menu for the signed-in user and which entry the current page belongs to. */
@Injectable({ providedIn: 'root' })
export class NavService {
  private readonly session = inject(SessionService);
  private readonly page = inject(PageService);
  private readonly router = inject(Router);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /** Badges per entry id (approvals waiting…), set by the modules that own them. */
  readonly badges = signal<Record<string, number>>({});

  readonly groups = computed<NavGroup[]>(() => {
    const hasTenant = !!this.session.tenant();
    const staff = this.session.isPlatformAdmin();
    const badges = this.badges();
    return NAV_GROUPS.map((group) => ({
      id: group.id,
      entries: group.entries
        .filter((e) => canSeeEntry(e, this.session, hasTenant, staff))
        .map((e) => (badges[e.id] ? { ...e, badge: badges[e.id] } : e)),
    })).filter((group) => group.entries.length > 0);
  });

  readonly entries = computed(() => this.groups().flatMap((g) => g.entries));

  /** Where each group starts in `entries` (for the dashed rules between groups). */
  readonly breaks = computed(() => {
    const starts = new Set<number>();
    let index = 0;
    for (const group of this.groups()) {
      if (index > 0) starts.add(index);
      index += group.entries.length;
    }
    return starts;
  });

  readonly selectedId = computed<string | null>(() => {
    const menu = this.page.menu();
    if (menu) {
      return menu;
    }
    const path = this.url().split(/[?#]/)[0];
    let best: NavEntry | null = null;
    for (const entry of this.entries()) {
      const match = entry.exact ? path === entry.url : path === entry.url || path.startsWith(entry.url + '/');
      if (match && (!best || entry.url.length > best.url.length)) {
        best = entry;
      }
    }
    if (!best && path === '/more') {
      return MORE_ENTRY.id;
    }
    return best?.id ?? null;
  });

  readonly home = computed(() => this.entries().find((e) => e.id === 'dashboard') ?? this.entries()[0] ?? null);

  /** Phone bottom bar: the centre is the dashboard; two items each side, the last one "More". */
  readonly bottomBar = computed(() => {
    const others = this.entries().filter((e) => e.id !== 'dashboard');
    const sides = others.length > 4 ? [...others.slice(0, 3), MORE_ENTRY] : others.length === 4 ? others : [...others, MORE_ENTRY];
    return sides.slice(0, 4);
  });

  /** Is the current page a menu root (no Back)? */
  readonly atRoot = computed(() => {
    const path = this.url().split(/[?#]/)[0];
    return path === '/more' || this.entries().some((e) => e.url === path);
  });
}
