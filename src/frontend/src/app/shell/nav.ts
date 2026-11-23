import { Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs/operators';
import { PageService } from '../core/layout/page.service';
import { SessionService } from '../core/session/session.service';
import type { IconName } from '../shared/ui/icon/icons.generated';

export interface NavEntry {
  id: string;
  labelKey: string;
  icon: IconName;
  url: string;
  /** Selected only on this exact URL (the dashboard). */
  exact?: boolean;
  permission?: string;
  module?: string;
  /** Needs a tenant in the token. */
  tenant?: boolean;
  /** Makhazin staff only. */
  platform?: boolean;
  badge?: number;
}

export interface NavGroup {
  id: string;
  entries: NavEntry[];
}

/**
 * The menu (DESIGN §7.4 groups). An entry shows only when the user has its permission and its
 * module is on for the tenant (PHASES §3.2). Later phases add Sales · Purchases · Inventory · POS,
 * Accounting · Treasury · Tax and Reports between Home and Settings.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: 'home',
    entries: [{ id: 'dashboard', labelKey: 'nav.dashboard', icon: 'th-large', url: '/', exact: true, tenant: true }],
  },
  {
    id: 'samples',
    entries: [
      { id: 'sampleRequests', labelKey: 'nav.sampleRequests', icon: 'file-text', url: '/samples/requests', permission: 'samples.requests.view', module: 'samples', tenant: true },
    ],
  },
  {
    id: 'workspace',
    entries: [
      { id: 'approvals', labelKey: 'nav.approvals', icon: 'inbox', url: '/approvals', module: 'core', tenant: true },
      { id: 'imports', labelKey: 'nav.imports', icon: 'file-up', url: '/imports', module: 'workspace', tenant: true },
      { id: 'recycleBin', labelKey: 'nav.recycleBin', icon: 'recycle-bin', url: '/recycle-bin', module: 'workspace', tenant: true },
    ],
  },
  {
    id: 'settings',
    entries: [
      { id: 'companies', labelKey: 'nav.companies', icon: 'building', url: '/settings/companies', permission: 'org.companies.view', module: 'organization', tenant: true },
      { id: 'branches', labelKey: 'nav.branches', icon: 'map-marker', url: '/settings/branches', permission: 'org.branches.view', module: 'organization', tenant: true },
      { id: 'users', labelKey: 'nav.users', icon: 'users', url: '/settings/users', permission: 'identity.users.view', module: 'identity', tenant: true },
      { id: 'roles', labelKey: 'nav.roles', icon: 'shield', url: '/settings/roles', permission: 'identity.roles.view', module: 'identity', tenant: true },
      { id: 'numberSeries', labelKey: 'nav.numberSeries', icon: 'hash', url: '/settings/number-series', permission: 'core.numberSeries.view', module: 'core', tenant: true },
      { id: 'approvalRules', labelKey: 'nav.approvalRules', icon: 'workflow', url: '/settings/approval-rules', permission: 'core.approvalRules.view', module: 'core', tenant: true },
      { id: 'printTemplates', labelKey: 'nav.printTemplates', icon: 'print', url: '/settings/print-templates', permission: 'workspace.printTemplates.view', module: 'workspace', tenant: true },
      { id: 'customFields', labelKey: 'nav.customFields', icon: 'text-cursor-input', url: '/settings/custom-fields', permission: 'workspace.customFields.view', module: 'workspace', tenant: true },
      { id: 'terminology', labelKey: 'nav.terminology', icon: 'type', url: '/settings/terminology', permission: 'workspace.terminology.view', module: 'workspace', tenant: true },
      { id: 'audit', labelKey: 'nav.audit', icon: 'history', url: '/settings/audit', permission: 'core.audit.view', module: 'core', tenant: true },
      { id: 'subscription', labelKey: 'nav.subscription', icon: 'credit-card', url: '/settings/subscription', permission: 'platform.subscription.view', module: 'platform', tenant: true },
    ],
  },
  {
    id: 'platform',
    entries: [
      { id: 'tenants', labelKey: 'nav.tenants', icon: 'server', url: '/platform/tenants', platform: true },
      { id: 'plans', labelKey: 'nav.plans', icon: 'objects-column', url: '/platform/plans', platform: true },
    ],
  },
];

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
        .filter((e) => (!e.tenant || hasTenant) && (!e.platform || staff) && this.session.can(e.permission, e.module))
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
