import { NAV_GROUPS, canSeeEntry } from './nav';
import { NAV_CONTRIBUTIONS } from './nav.registry';
import { NAV_GROUP_ORDER, composeNav, type NavContribution, type NavEntry } from './nav.types';

const entry = (id: string, extra: Partial<NavEntry> = {}): NavEntry => ({ id, labelKey: `x.${id}`, icon: 'box', url: `/${id}`, ...extra });

describe('the menu, composed per module (DESIGN §7.4)', () => {
  it('orders the groups as DESIGN says and the entries by position, whatever the registry order', () => {
    const tax: NavContribution[] = [{ group: 'finance', order: 30, entries: [entry('tax')] }];
    const sales: NavContribution[] = [
      { group: 'operations', order: 10, entries: [entry('sales')] },
      { group: 'settings', order: 110, entries: [entry('salesSettings')] },
    ];
    const core: NavContribution[] = [
      { group: 'settings', order: 0, entries: [entry('companies')] },
      { group: 'home', order: 0, entries: [entry('dashboard')] },
    ];
    const accounting: NavContribution[] = [{ group: 'finance', order: 10, entries: [entry('accounting')] }];
    const groups = composeNav([tax, sales, core, accounting]);
    expect(groups.map((g) => g.id)).toEqual(['home', 'operations', 'finance', 'settings']);
    expect(groups.find((g) => g.id === 'finance')!.entries.map((e) => e.id)).toEqual(['accounting', 'tax']);
    expect(groups.find((g) => g.id === 'settings')!.entries.map((e) => e.id)).toEqual(['companies', 'salesSettings']);
  });

  it('keeps the real menu in the DESIGN group order, Home first and Settings near the end', () => {
    const order = NAV_GROUPS.map((g) => NAV_GROUP_ORDER.indexOf(g.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(NAV_GROUPS[0].id).toBe('home');
  });

  // Holds for whatever entries the modules add (no module needs to edit this test).
  it('gives every entry a unique id, and every module entry its module key, a permission and the tenant', () => {
    const entries = NAV_CONTRIBUTIONS.flat().flatMap((c) => [...c.entries]);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    const moduleGroups = new Set(['operations', 'finance', 'reports']);
    for (const e of NAV_CONTRIBUTIONS.flat().filter((c) => moduleGroups.has(c.group)).flatMap((c) => [...c.entries])) {
      expect(e.module, e.id).toBeTruthy();
      expect(!!e.permission || (e.anyOf?.length ?? 0) > 0, e.id).toBe(true);
      expect(e.tenant, e.id).toBe(true);
    }
  });

  it('shows an entry with its permission or any of its permissions, its module on, and a tenant', () => {
    const granted = new Set(['sa.orders.view']);
    const modules = new Set(['sales']);
    const session = {
      can: (p?: string | null, m?: string | null) => (!m || modules.has(m)) && (!p || granted.has(p)),
      canAny: (list: readonly string[], m?: string | null) => (!m || modules.has(m)) && list.some((p) => granted.has(p)),
    };
    const sales = entry('sales', { anyOf: ['sa.invoices.view', 'sa.orders.view'], module: 'sales', tenant: true });
    expect(canSeeEntry(sales, session, true, false)).toBe(true);
    expect(canSeeEntry(sales, session, false, false)).toBe(false);
    expect(canSeeEntry({ ...sales, anyOf: ['sa.invoices.view'] }, session, true, false)).toBe(false);
    expect(canSeeEntry({ ...sales, module: 'pos' }, session, true, false)).toBe(false);
    expect(canSeeEntry(entry('plans', { platform: true }), session, true, false)).toBe(false);
    expect(canSeeEntry(entry('plans', { platform: true }), session, true, true)).toBe(true);
  });
});
