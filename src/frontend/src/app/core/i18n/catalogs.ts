import type { Locale } from '../theme/preferences.service';
import type { Dictionary } from './i18n.service';

/**
 * A module's own translations: `src/app/features/<namespace>/i18n/{ar,en}.json`, whose only
 * top-level key is the namespace (`{ "sales": { … } }`). The core messages stay in
 * src/assets/i18n/{ar,en}.json. Every catalog of the current language loads together with the core
 * at start and on a language switch (no reload).
 *
 * Adding a module: create its two files and add ONE line below. `npm run i18n:check` fails when a
 * catalog on disk is not listed here, a key is missing in one language, a key is defined twice, or a
 * module catalog has keys outside its namespace.
 */
export interface ModuleCatalog {
  readonly namespace: string;
  readonly load: Record<Locale, () => Promise<Dictionary>>;
}

const json = (load: () => Promise<{ default: unknown }>) => () => load().then((m) => m.default as Dictionary);

export function catalog(namespace: string, ar: () => Promise<{ default: unknown }>, en: () => Promise<{ default: unknown }>): ModuleCatalog {
  return { namespace, load: { ar: json(ar), en: json(en) } };
}

// One line per module (read by scripts/i18n-check.mjs: keep the `catalog('<namespace>', …)` form).
export const MODULE_CATALOGS: readonly ModuleCatalog[] = [
  catalog('accounting', () => import('../../features/accounting/i18n/ar.json'), () => import('../../features/accounting/i18n/en.json')),
  catalog('partners', () => import('../../features/partners/i18n/ar.json'), () => import('../../features/partners/i18n/en.json')),
  catalog('treasury', () => import('../../features/treasury/i18n/ar.json'), () => import('../../features/treasury/i18n/en.json')),
  catalog('tax', () => import('../../features/tax/i18n/ar.json'), () => import('../../features/tax/i18n/en.json')),
  catalog('inventory', () => import('../../features/inventory/i18n/ar.json'), () => import('../../features/inventory/i18n/en.json')),
  catalog('purchasing', () => import('../../features/purchasing/i18n/ar.json'), () => import('../../features/purchasing/i18n/en.json')),
  catalog('sales', () => import('../../features/sales/i18n/ar.json'), () => import('../../features/sales/i18n/en.json')),
  catalog('pos', () => import('../../features/pos/i18n/ar.json'), () => import('../../features/pos/i18n/en.json')),
  catalog('access', () => import('../../features/access/i18n/ar.json'), () => import('../../features/access/i18n/en.json')),
];

/** The core messages and every module catalog of a language, merged into one dictionary. */
export function mergeCatalogs(core: Dictionary, modules: readonly Dictionary[]): Dictionary {
  return Object.assign({}, core, ...modules) as Dictionary;
}
