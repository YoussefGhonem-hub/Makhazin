// Fails when the translations are incomplete or tangled (DESIGN §11: "a missing key in either
// language fails the build"). It reads every catalog: the core one (src/assets/i18n/{ar,en}.json)
// and each module's (src/app/features/<module>/i18n/{ar,en}.json, registered in
// src/app/core/i18n/catalogs.ts), and fails when:
//   - a key exists in one language of a catalog and not in the other;
//   - a module catalog has a top-level key other than its namespace (`sales.json` holds `sales.*` only);
//   - the same key is defined in two catalogs (or the core defines a module's namespace);
//   - a catalog file on disk is not registered, or a registered catalog has no files;
//   - the code uses a key literally ('x.y' | t, t('x.y'), labelKey: 'x.y', …) that no catalog defines;
//   - a module's code uses another module's keys (modules use the core keys and their own only).
//
// Usage: node scripts/i18n-check.mjs   (part of `npm run build` and `npm run lint`)
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = join(root, 'src/app');
const features = join(app, 'features');
const PLURAL = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const LANGUAGES = ['ar', 'en'];

function isPlural(node) {
  return node && typeof node === 'object' && 'other' in node && Object.keys(node).every((k) => PLURAL.has(k));
}

export function flatten(node, prefix = '', out = new Set()) {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' || isPlural(value)) out.add(path);
    else flatten(value, path, out);
  }
  return out;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|html)$/.test(name) && !/\.(spec|generated|d)\.ts$/.test(name)) out.push(path);
  }
  return out;
}

const KEY = String.raw`([a-zA-Z]\w*(?:\.\w+)+)`;
const PATTERNS = [
  new RegExp(String.raw`'${KEY}'\s*\|\s*t\b`, 'g'),
  new RegExp(String.raw`\bt\('${KEY}'`, 'g'),
  new RegExp(String.raw`\b(?:labelKey|titleKey|headerKey|messageKey|acceptKey|bodyKey|patternKey|hintKey|emptyKey)\s*[:=]\s*'${KEY}'`, 'g'),
  new RegExp(String.raw`\b(?:success|info)\('${KEY}'`, 'g'),
  new RegExp(String.raw`patternKey="${KEY}"`, 'g'),
];
const TERNARY = /\(([^()]*?\?[^()]*?:[^()]*?)\)\s*\|\s*t\b/g;
const QUOTED = new RegExp(String.raw`'${KEY}'`, 'g');

/** Every key the code uses literally, with the first file that uses it. */
export function usedKeys(dir) {
  const keys = new Map();
  for (const file of walk(dir)) {
    for (const key of keysIn(file)) if (!keys.has(key)) keys.set(key, file);
  }
  return keys;
}

function keysIn(file) {
  let text = readFileSync(file, 'utf8');
  if (file.endsWith('.ts')) {
    // Examples in doc comments are not real keys.
    text = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  }
  const found = new Set();
  for (const pattern of PATTERNS) for (const m of text.matchAll(pattern)) found.add(m[1]);
  for (const m of text.matchAll(TERNARY)) for (const k of m[1].matchAll(QUOTED)) found.add(k[1]);
  return found;
}

const problems = [];
const rel = (path) => relative(root, path).split(sep).join('/');

function read(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    problems.push(`${rel(path)} is not valid JSON (${error.message})`);
    return {};
  }
}

// ---- The catalogs: the core, then the registered modules -------------------------------------
const registry = readFileSync(join(app, 'core/i18n/catalogs.ts'), 'utf8');
const registered = [...registry.matchAll(/^\s*catalog\('([a-z][a-zA-Z0-9]*)'/gm)].map((m) => m[1]);
const catalogs = [{ name: 'core', namespace: null, files: Object.fromEntries(LANGUAGES.map((l) => [l, join(root, `src/assets/i18n/${l}.json`)])) }];
for (const namespace of registered) {
  const files = Object.fromEntries(LANGUAGES.map((l) => [l, join(features, namespace, 'i18n', `${l}.json`)]));
  const missing = LANGUAGES.filter((l) => !existsSync(files[l]));
  if (missing.length) {
    problems.push(`catalog "${namespace}" is registered in core/i18n/catalogs.ts but ${missing.map((l) => rel(files[l])).join(' and ')} is missing`);
    continue;
  }
  catalogs.push({ name: namespace, namespace, files });
}
for (const name of existsSync(features) ? readdirSync(features) : []) {
  const dir = join(features, name, 'i18n');
  if (existsSync(dir) && !registered.includes(name)) {
    problems.push(`${rel(dir)} is not registered: add catalog('${name}', …) to src/app/core/i18n/catalogs.ts`);
  }
}

const definedIn = new Map(); // key → catalog name
const all = new Set();
for (const catalog of catalogs) {
  const content = Object.fromEntries(LANGUAGES.map((l) => [l, read(catalog.files[l])]));
  const keys = Object.fromEntries(LANGUAGES.map((l) => [l, flatten(content[l])]));
  for (const [a, b] of [['ar', 'en'], ['en', 'ar']]) {
    for (const key of keys[a]) if (!keys[b].has(key)) problems.push(`${rel(catalog.files[b])} is missing "${key}"`);
  }
  if (catalog.namespace) {
    for (const l of LANGUAGES) {
      for (const top of Object.keys(content[l])) {
        if (top !== catalog.namespace) problems.push(`${rel(catalog.files[l])} has "${top}", outside its namespace "${catalog.namespace}" (put core messages in src/assets/i18n)`);
      }
    }
  } else {
    for (const l of LANGUAGES) {
      for (const top of Object.keys(content[l])) {
        if (registered.includes(top)) problems.push(`${rel(catalog.files[l])} defines "${top}", the namespace of a module catalog: move it to src/app/features/${top}/i18n`);
      }
    }
  }
  for (const key of new Set([...keys.ar, ...keys.en])) {
    const other = definedIn.get(key);
    if (other && other !== catalog.name) problems.push(`"${key}" is defined in two catalogs: ${other} and ${catalog.name}`);
    else definedIn.set(key, catalog.name);
    all.add(key);
  }
}

// ---- The code: every key exists, and modules stay in their own namespace ----------------------
for (const [key, file] of usedKeys(app)) {
  if (!all.has(key)) problems.push(`"${key}" (used in ${rel(file)}) is in no catalog`);
}
for (const namespace of registered) {
  const dir = join(features, namespace);
  if (!existsSync(dir)) continue;
  for (const file of walk(dir)) {
    for (const key of keysIn(file)) {
      const top = key.split('.')[0];
      if (top !== namespace && registered.includes(top)) {
        problems.push(`${rel(file)} uses "${key}" from the ${top} catalog: a module uses the core keys and its own only`);
      }
    }
  }
}

if (problems.length) {
  console.error(`i18n check failed:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
const modules = catalogs.length - 1;
console.log(`i18n check passed: ${all.size} keys in each language (core + ${modules} module catalogs).`);
