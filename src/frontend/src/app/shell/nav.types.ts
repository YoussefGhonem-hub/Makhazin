import type { IconName } from '../shared/ui/icon/icons.generated';

/** One menu item (side menu, rail, bottom bar, More, command palette). */
export interface NavEntry {
  /** Unique across the whole menu: prefix it with the module (`salesInvoices`, `accountingJournals`). */
  id: string;
  labelKey: string;
  icon: IconName;
  url: string;
  /** Selected only on this exact URL (the dashboard). */
  exact?: boolean;
  /** Shown only with this permission… */
  permission?: string;
  /** …or with at least one of these (a module hub that several roles open). */
  anyOf?: readonly string[];
  /** The owning module must be on for the tenant (PHASES §3.2). */
  module?: string;
  /** Needs a tenant in the token. */
  tenant?: boolean;
  /** Makhazin staff only. */
  platform?: boolean;
  badge?: number;
}

/**
 * The menu groups, in the DESIGN §7.4 order. Groups are separated by a dashed rule:
 * Dashboard · Sales, Purchases, Inventory, POS (`operations`) · Accounting, Treasury, Tax
 * (`finance`) · Reports · … · Settings.
 */
export const NAV_GROUP_ORDER = ['home', 'operations', 'finance', 'reports', 'samples', 'workspace', 'settings', 'platform'] as const;
export type NavGroupId = (typeof NAV_GROUP_ORDER)[number];

/**
 * What one module adds to the menu: entries for one group at a position in that group. A module's
 * `<module>.nav.ts` exports a list of these (a module can add to several groups, for example its
 * screens to `operations` and its settings to `settings`).
 *
 * Positions in use: operations — sales 10, purchasing 20, inventory 30, pos 40, partners 50;
 * finance — accounting 10, treasury 20, tax 30; reports — 10 per module in the same order;
 * settings — the core settings 0, then modules at 100 + their operations/finance position.
 */
export interface NavContribution {
  group: NavGroupId;
  order: number;
  entries: readonly NavEntry[];
}

export interface NavGroup {
  id: NavGroupId;
  entries: NavEntry[];
}

/** Merges the contributions into the menu: groups in the DESIGN order, entries by position. */
export function composeNav(contributions: readonly (readonly NavContribution[])[]): NavGroup[] {
  const flat = contributions.flat().map((c, index) => ({ ...c, index }));
  return NAV_GROUP_ORDER.map((id) => ({
    id,
    entries: flat
      .filter((c) => c.group === id)
      .sort((a, b) => a.order - b.order || a.index - b.index)
      .flatMap((c) => [...c.entries]),
  })).filter((group) => group.entries.length > 0);
}
