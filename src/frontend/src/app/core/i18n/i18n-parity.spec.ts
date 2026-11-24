import ar from '../../../assets/i18n/ar.json';
import en from '../../../assets/i18n/en.json';
import { MODULE_CATALOGS, mergeCatalogs } from './catalogs';
import { Dictionary, isPluralNode } from './i18n.service';

/** Every message key, with plural nodes (`{ one, other, … }`) counted as one message. */
function keys(node: Dictionary, prefix = '', out = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' || isPluralNode(value)) {
      out.add(path);
    } else {
      keys(value, path, out);
    }
  }
  return out;
}

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

function lookup(dictionary: Dictionary, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], dictionary);
}

interface Catalog {
  name: string;
  ar: Dictionary;
  en: Dictionary;
}

async function catalogs(): Promise<Catalog[]> {
  const modules = await Promise.all(
    MODULE_CATALOGS.map(async (c) => ({ name: c.namespace, ar: await c.load.ar(), en: await c.load.en() })),
  );
  return [{ name: 'core', ar: ar as Dictionary, en: en as Dictionary }, ...modules];
}

describe('translations (DESIGN §11: a missing key in either language fails)', () => {
  let all: Catalog[];

  beforeAll(async () => {
    all = await catalogs();
  });

  it('loads every registered module catalog, each under its own namespace only', () => {
    expect(all.map((c) => c.name)).toEqual(['core', ...MODULE_CATALOGS.map((c) => c.namespace)]);
    for (const catalog of all.slice(1)) {
      expect(Object.keys(catalog.ar), catalog.name).toEqual([catalog.name]);
      expect(Object.keys(catalog.en), catalog.name).toEqual([catalog.name]);
    }
  });

  it('has every Arabic key in English and every English key in Arabic, in every catalog', () => {
    for (const catalog of all) {
      const arabic = keys(catalog.ar);
      const english = keys(catalog.en);
      expect([...arabic].filter((k) => !english.has(k)), catalog.name).toEqual([]);
      expect([...english].filter((k) => !arabic.has(k)), catalog.name).toEqual([]);
    }
  });

  it('defines no key in two catalogs', () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const catalog of all) {
      for (const key of keys(catalog.en)) {
        if (seen.has(key)) twice.push(`${key} (${seen.get(key)}, ${catalog.name})`);
        seen.set(key, catalog.name);
      }
    }
    expect(twice).toEqual([]);
  });

  it('uses the same {placeholders} in both languages', () => {
    const mismatched: string[] = [];
    const first = (v: unknown) => (typeof v === 'string' ? v : (v as Record<string, string>)['other']);
    for (const catalog of all) {
      for (const key of keys(catalog.ar)) {
        if (placeholders(first(lookup(catalog.ar, key))).join() !== placeholders(first(lookup(catalog.en, key))).join()) {
          mismatched.push(key);
        }
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('gives every plural message an "other" form', () => {
    for (const catalog of all) {
      for (const key of keys(catalog.ar)) {
        const node = lookup(catalog.ar, key);
        if (typeof node !== 'string') {
          expect(isPluralNode(node), key).toBe(true);
        }
      }
    }
  });

  it('has no empty messages', () => {
    const empty: string[] = [];
    for (const catalog of all) {
      for (const key of keys(catalog.ar)) {
        if (lookup(catalog.ar, key) === '' || lookup(catalog.en, key) === '') empty.push(key);
      }
    }
    expect(empty).toEqual([]);
  });

  it('merges the module catalogs into the core dictionary of a language', () => {
    const merged = mergeCatalogs(all[0].en, all.slice(1).map((c) => c.en));
    expect(lookup(merged, 'common.save')).toBe('Save');
    expect(lookup(merged, 'sales.title')).toBe('Sales');
    expect(lookup(merged, 'accounting.title')).toBe('Accounting');
  });
});
