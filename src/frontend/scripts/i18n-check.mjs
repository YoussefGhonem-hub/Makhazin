// Fails when the translations are incomplete (DESIGN §11: "a missing key in either language fails
// the build"): every key must exist in both src/assets/i18n/ar.json and en.json, and every key the
// code uses literally ('x.y' | t, t('x.y'), labelKey: 'x.y', …) must exist.
//
// Usage: node scripts/i18n-check.mjs   (part of `npm run build` and `npm run lint`)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PLURAL = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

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
  new RegExp(String.raw`\b(?:labelKey|titleKey|headerKey|messageKey|acceptKey|bodyKey|patternKey)\s*[:=]\s*'${KEY}'`, 'g'),
  new RegExp(String.raw`\b(?:success|info)\('${KEY}'`, 'g'),
  new RegExp(String.raw`patternKey="${KEY}"`, 'g'),
];
const TERNARY = /\(([^()]*?\?[^()]*?:[^()]*?)\)\s*\|\s*t\b/g;
const QUOTED = new RegExp(String.raw`'${KEY}'`, 'g');

export function usedKeys(dir) {
  const keys = new Map();
  const add = (key, file) => {
    if (!keys.has(key)) keys.set(key, file);
  };
  for (const file of walk(dir)) {
    let text = readFileSync(file, 'utf8');
    if (file.endsWith('.ts')) {
      // Examples in doc comments are not real keys.
      text = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    }
    for (const pattern of PATTERNS) for (const m of text.matchAll(pattern)) add(m[1], file);
    for (const m of text.matchAll(TERNARY)) for (const k of m[1].matchAll(QUOTED)) add(k[1], file);
  }
  return keys;
}

const ar = flatten(JSON.parse(readFileSync(join(root, 'src/assets/i18n/ar.json'), 'utf8')));
const en = flatten(JSON.parse(readFileSync(join(root, 'src/assets/i18n/en.json'), 'utf8')));
const problems = [];
for (const key of ar) if (!en.has(key)) problems.push(`en.json is missing "${key}"`);
for (const key of en) if (!ar.has(key)) problems.push(`ar.json is missing "${key}"`);
for (const [key, file] of usedKeys(join(root, 'src/app'))) {
  if (!ar.has(key) && !en.has(key)) problems.push(`"${key}" (used in ${file.slice(root.length)}) is in neither file`);
}

if (problems.length) {
  console.error(`i18n check failed:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`i18n check passed: ${ar.size} keys in each language.`);
