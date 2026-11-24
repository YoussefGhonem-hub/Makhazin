import { Injectable, Injector, computed, effect, inject, signal, untracked } from '@angular/core';
import { PreferencesService, type Locale } from '../theme/preferences.service';
import { MODULE_CATALOGS, mergeCatalogs } from './catalogs';
import { formatNumber, toDigits } from './format';

export interface Dictionary {
  [key: string]: string | Dictionary;
}
export type TranslateParams = Record<string, string | number | null | undefined>;

/** The tenant's own wording (Settings → Terminology): per message key, an Arabic and/or English text. */
export type TermOverrides = Record<string, { ar?: string | null; en?: string | null }>;

const PLURAL_FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

/** A dictionary node that holds plural forms (`{ "one": …, "other": … }`) is a single message. */
export function isPluralNode(node: unknown): node is Record<string, string> {
  if (!node || typeof node !== 'object') {
    return false;
  }
  const keys = Object.keys(node);
  return keys.includes('other') && keys.every((k) => (PLURAL_FORMS as readonly string[]).includes(k));
}

const CORE: Record<Locale, () => Promise<Dictionary>> = {
  ar: () => import('../../../assets/i18n/ar.json').then((m) => m.default as Dictionary),
  en: () => import('../../../assets/i18n/en.json').then((m) => m.default as Dictionary),
};

/** The core messages plus every module catalog of the language (core/i18n/catalogs.ts), loaded together. */
function loadLanguage(locale: Locale): Promise<Dictionary> {
  // A module catalog that fails to load leaves its keys showing as keys; the rest of the app works.
  const modules = MODULE_CATALOGS.map((c) => c.load[locale]().catch(() => ({}) as Dictionary));
  return Promise.all([CORE[locale](), ...modules]).then(([core, ...rest]) => mergeCatalogs(core, rest));
}

/** The namespaces of the module catalogs (`sales`, `accounting`…), in registry order. */
export const MODULE_NAMESPACES: readonly string[] = MODULE_CATALOGS.map((c) => c.namespace);

/**
 * Runtime translations (no reload on language switch). Core messages live in
 * src/assets/i18n/{ar,en}.json and each module's in features/<module>/i18n/{ar,en}.json (one
 * top-level namespace per module, registered in core/i18n/catalogs.ts); all catalogs of a language
 * load together. `npm run i18n:check` fails when a key exists in one language and not the other, a
 * key is defined twice, or the code uses a key no catalog has.
 *
 * - `t('users.invite.title')`, with `{name}` placeholders: `t('users.welcome', { name })`;
 * - plurals: a node with `zero/one/two/few/many/other`, chosen with `Intl.PluralRules` from `count`;
 * - numeric parameters are written in the user's digit style;
 * - the tenant's terminology overrides (`setOverrides`, loaded after sign-in by
 *   core/i18n/terminology.ts) win over the bundled messages, per language.
 */
@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly prefs = inject(PreferencesService);
  private readonly dictionaries = signal<Partial<Record<Locale, Dictionary>>>({});
  private readonly loading = new Map<Locale, Promise<void>>();
  private readonly injector = inject(Injector);
  private readonly overrides = signal<TermOverrides>({});

  readonly locale = this.prefs.locale;
  readonly ready = computed(() => !!this.dictionaries()[this.locale()]);

  constructor() {
    // A language set from elsewhere (the profile's preference at sign-in) loads its messages too.
    effect(() => {
      const locale = this.locale();
      untracked(() => void this.load(locale));
    });
  }

  /** Loads the current language (app start) and switches when the language changes. */
  async init(): Promise<void> {
    await this.load(this.locale());
    // The tenant's terminology follows the session (loaded lazily, so tests of I18n stay light).
    void import('./terminology').then((m) => this.injector.get(m.TerminologyLoader).start());
  }

  async use(locale: Locale): Promise<void> {
    await this.load(locale);
    this.prefs.setLocale(locale);
  }

  load(locale: Locale): Promise<void> {
    if (this.dictionaries()[locale]) {
      return Promise.resolve();
    }
    let pending = this.loading.get(locale);
    if (!pending) {
      pending = loadLanguage(locale).then((dictionary) => this.register(locale, dictionary));
      this.loading.set(locale, pending);
    }
    return pending;
  }

  /** Adds a dictionary directly (tests, or a language bundled with the page). */
  register(locale: Locale, dictionary: Dictionary): void {
    this.dictionaries.update((all) => ({ ...all, [locale]: dictionary }));
  }

  /** Replaces the tenant's terminology overrides (an empty object removes them). */
  setOverrides(overrides: TermOverrides): void {
    this.overrides.set(overrides);
  }

  /** The bundled message of `key` in `locale`, without overrides (the terminology editor's defaults). */
  bundled(locale: Locale, key: string): string | null {
    const node = lookup(this.dictionaries()[locale], key);
    return typeof node === 'string' ? node : null;
  }

  /** Every plain (non-plural) message key of a loaded language, sorted. */
  messageKeys(locale: Locale): string[] {
    const keys: string[] = [];
    const walk = (node: Dictionary, prefix: string) => {
      for (const [name, value] of Object.entries(node)) {
        const key = prefix ? `${prefix}.${name}` : name;
        if (typeof value === 'string') keys.push(key);
        else if (!isPluralNode(value)) walk(value, key);
      }
    };
    const dictionary = this.dictionaries()[locale];
    if (dictionary) walk(dictionary, '');
    return keys.sort();
  }

  t(key: string, params?: TranslateParams): string {
    const locale = this.locale();
    const dictionaries = this.dictionaries();
    const override = this.overrides()[key]?.[locale]?.trim();
    const node = override || (lookup(dictionaries[locale], key) ?? lookup(dictionaries[locale === 'ar' ? 'en' : 'ar'], key));
    let message: string | undefined;
    if (typeof node === 'string') {
      message = node;
    } else if (isPluralNode(node)) {
      const count = Number(params?.['count'] ?? 0);
      const form = new Intl.PluralRules(locale).select(count);
      message = node[form] ?? node['other'];
    }
    if (message === undefined) {
      return key;
    }
    // Digits written in a message ("at least 10 characters") follow the user's digit style;
    // string parameters (emails, codes) are inserted afterwards and stay as they are.
    message = toDigits(message, this.prefs.digitStyle());
    return params ? this.interpolate(message, params) : message;
  }

  /** Whether `key` exists (for optional messages such as `errors.<CODE>`). */
  has(key: string): boolean {
    if (this.overrides()[key]?.[this.locale()]?.trim()) return true;
    const node = lookup(this.dictionaries()[this.locale()], key);
    return typeof node === 'string' || isPluralNode(node);
  }

  /**
   * The first key that exists: the core key, then the same message in each module catalog.
   * `find('errors.STOCK_SHORT')` tries `errors.STOCK_SHORT`, then `accounting.errors.STOCK_SHORT`,
   * `inventory.errors.STOCK_SHORT`… so a module words its own error codes, validation codes, alerts
   * and audit actions in its own catalog.
   */
  find(coreKey: string, moduleSuffix: string = coreKey): string | null {
    if (this.has(coreKey)) return coreKey;
    for (const namespace of MODULE_NAMESPACES) {
      const key = `${namespace}.${moduleSuffix}`;
      if (this.has(key)) return key;
    }
    return null;
  }

  /** The bilingual name of a record (`nameAr` / `nameEn`), in the current language. */
  name(record: { nameAr?: string | null; nameEn?: string | null } | null | undefined): string {
    if (!record) {
      return '';
    }
    return (this.locale() === 'ar' ? record.nameAr || record.nameEn : record.nameEn || record.nameAr) ?? '';
  }

  private interpolate(message: string, params: TranslateParams): string {
    return message.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = params[name];
      if (value === null || value === undefined) {
        return '';
      }
      return typeof value === 'number' ? formatNumber(value, this.locale(), this.prefs.digitStyle()) : value;
    });
  }
}

function lookup(dictionary: Dictionary | undefined, key: string): string | Dictionary | undefined {
  let node: string | Dictionary | undefined = dictionary;
  for (const part of key.split('.')) {
    if (!node || typeof node === 'string') {
      return undefined;
    }
    node = node[part];
  }
  return node;
}
