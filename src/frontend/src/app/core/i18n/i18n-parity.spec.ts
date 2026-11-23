import ar from '../../../assets/i18n/ar.json';
import en from '../../../assets/i18n/en.json';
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

describe('translations (DESIGN §11: a missing key in either language fails)', () => {
  const arabic = keys(ar as Dictionary);
  const english = keys(en as Dictionary);

  it('has every Arabic key in English', () => {
    expect([...arabic].filter((k) => !english.has(k))).toEqual([]);
  });

  it('has every English key in Arabic', () => {
    expect([...english].filter((k) => !arabic.has(k))).toEqual([]);
  });

  it('uses the same {placeholders} in both languages', () => {
    const mismatched: string[] = [];
    for (const key of arabic) {
      const a = lookup(ar as Dictionary, key);
      const e = lookup(en as Dictionary, key);
      const first = (v: unknown) => (typeof v === 'string' ? v : (v as Record<string, string>)['other']);
      if (placeholders(first(a)).join() !== placeholders(first(e)).join()) {
        mismatched.push(key);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('gives every plural message an "other" form', () => {
    for (const key of arabic) {
      const node = lookup(ar as Dictionary, key);
      if (typeof node !== 'string') {
        expect(isPluralNode(node), key).toBe(true);
      }
    }
  });

  it('has no empty messages', () => {
    const empty = [...arabic].filter((k) => lookup(ar as Dictionary, k) === '' || lookup(en as Dictionary, k) === '');
    expect(empty).toEqual([]);
  });
});
