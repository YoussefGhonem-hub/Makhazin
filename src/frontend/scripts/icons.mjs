// Builds src/app/shared/ui/icon/icons.generated.ts from Lucide (lucide-static, ISC licence; the
// icons are compiled into the bundle, so they are self-hosted). Only the icons listed here are
// included, under the app's own names. Navigation icons also get a "filled" look for their selected
// state (DESIGN §7.2): `solid` elements are filled with the icon colour and `knock` elements (inner
// details) are drawn in the colour behind.
//
// Usage: npm run icons
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** App name → [Lucide name, filled look]. */
const ICONS = {
  // Navigation (filled when selected).
  'th-large': ['layout-grid', { solid: [0, 1, 2, 3] }],
  building: ['building', { solid: [10], knock: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
  'map-marker': ['map-pin', { solid: [0], knock: [1] }],
  users: ['users', { solid: [0, 1, 2, 3] }],
  user: ['user', { solid: [0, 1] }],
  shield: ['shield', { solid: [0] }],
  'credit-card': ['credit-card', { solid: [0], knock: [1, 2] }],
  server: ['server', { solid: [0, 1], knock: [2, 3] }],
  'objects-column': ['layout-dashboard', { solid: [0, 1, 2, 3] }],
  cog: ['settings', { solid: [0], knock: [1] }],
  box: ['package', {}],
  'ellipsis-h': ['ellipsis', {}],
  home: ['house', { solid: [1], knock: [0] }],
  'file-edit': ['file-pen', {}],
  'file-text': ['file-text', { solid: [0], knock: [1, 2, 3, 4] }],
  'clipboard-check': ['clipboard-check', { solid: [1], knock: [2] }],
  inbox: ['inbox', { solid: [1] }],
  bell: ['bell', { solid: [1] }],
  hash: ['hash', {}],
  workflow: ['workflow', { solid: [0, 2] }],
  print: ['printer', { solid: [2] }],
  'text-cursor-input': ['text-cursor-input', {}],
  type: ['type', {}],
  history: ['history', {}],
  'recycle-bin': ['trash-2', {}],
  'file-up': ['file-up', { solid: [0], knock: [1, 2, 3] }],
  'scroll-text': ['scroll-text', {}],
  // Everything else.
  'arrow-left': ['arrow-left'],
  'arrow-right': ['arrow-right'],
  'arrow-up': ['arrow-up'],
  'arrow-down': ['arrow-down'],
  plus: ['plus'],
  minus: ['minus'],
  pencil: ['pencil'],
  trash: ['trash-2'],
  search: ['search'],
  filter: ['funnel'],
  'filter-slash': ['funnel-x'],
  download: ['download'],
  upload: ['upload'],
  'file-excel': ['file-spreadsheet'],
  'file-pdf': ['file-text'],
  'columns-2': ['columns-2'],
  list: ['list'],
  bookmark: ['bookmark'],
  check: ['check'],
  times: ['x'],
  'chevron-down': ['chevron-down'],
  'chevron-up': ['chevron-up'],
  'chevron-left': ['chevron-left'],
  'chevron-right': ['chevron-right'],
  'chevrons-left': ['chevrons-left'],
  'chevrons-right': ['chevrons-right'],
  refresh: ['refresh-cw'],
  language: ['languages'],
  globe: ['globe'],
  moon: ['moon'],
  sun: ['sun'],
  desktop: ['monitor'],
  lock: ['lock'],
  'lock-open': ['lock-open'],
  key: ['key-round'],
  envelope: ['mail'],
  phone: ['phone'],
  mobile: ['smartphone'],
  'exclamation-triangle': ['triangle-alert'],
  'exclamation-circle': ['circle-alert'],
  'info-circle': ['info'],
  ban: ['ban'],
  eye: ['eye'],
  'eye-slash': ['eye-off'],
  image: ['image'],
  clock: ['clock'],
  paperclip: ['paperclip'],
  comments: ['messages-square'],
  send: ['send'],
  copy: ['copy'],
  qrcode: ['qr-code'],
  'check-circle': ['circle-check'],
  'user-plus': ['user-plus'],
  'user-minus': ['user-minus'],
  'sign-out': ['log-out'],
  'sign-in': ['log-in'],
  calendar: ['calendar'],
  'calendar-range': ['calendar-range'],
  'ellipsis-v': ['ellipsis-vertical'],
  'external-link': ['external-link'],
  verified: ['badge-check'],
  hourglass: ['hourglass'],
  receipt: ['receipt'],
  truck: ['truck'],
  tag: ['tag'],
  wallet: ['wallet'],
  'chart-line': ['chart-line'],
  'sliders-h': ['sliders-horizontal'],
  'power-off': ['power'],
  sparkles: ['sparkles'],
  shop: ['store'],
  warehouse: ['warehouse'],
  link: ['link'],
  save: ['save'],
  'times-circle': ['circle-x'],
  'question-circle': ['circle-help'],
  'sort-alt': ['arrow-up-down'],
  'angle-down': ['chevron-down'],
  'pause-circle': ['circle-pause'],
  'play-circle': ['circle-play'],
  stamp: ['stamp'],
  'list-check': ['list-checks'],
  'grip-vertical': ['grip-vertical'],
  circle: ['circle'],
  restore: ['archive-restore'],
  undo: ['undo-2'],
  share: ['share-2'],
  'at-sign': ['at-sign'],
  layers: ['layers'],
  command: ['command'],
  table: ['table-2'],
  'square-check': ['square-check-big'],
};

/** Icons that point somewhere and mirror in Arabic. */
const MIRROR = new Set(['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right', 'chevrons-left', 'chevrons-right', 'sign-out', 'sign-in', 'send', 'external-link', 'list', 'undo', 'restore']);

const root = new URL('../', import.meta.url);
const num = (v) => Number(v ?? 0);
const attrs = (text) => Object.fromEntries([...text.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

function toPath(tag, a) {
  switch (tag) {
    case 'path':
      return a.d;
    case 'circle': {
      const [cx, cy, r] = [num(a.cx), num(a.cy), num(a.r)];
      return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
    case 'ellipse': {
      const [cx, cy, rx, ry] = [num(a.cx), num(a.cy), num(a.rx), num(a.ry)];
      return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
    }
    case 'rect': {
      const [x, y, w, h] = [num(a.x), num(a.y), num(a.width), num(a.height)];
      const rx = Math.min(num(a.rx ?? a.ry), w / 2);
      const ry = Math.min(num(a.ry ?? a.rx), h / 2);
      if (!rx) return `M${x} ${y}h${w}v${h}h${-w}z`;
      return `M${x + rx} ${y}h${w - 2 * rx}a${rx} ${ry} 0 0 1 ${rx} ${ry}v${h - 2 * ry}a${rx} ${ry} 0 0 1 ${-rx} ${ry}h${-(w - 2 * rx)}a${rx} ${ry} 0 0 1 ${-rx} ${-ry}v${-(h - 2 * ry)}a${rx} ${ry} 0 0 1 ${rx} ${-ry}z`;
    }
    case 'line':
      return `M${num(a.x1)} ${num(a.y1)}L${num(a.x2)} ${num(a.y2)}`;
    case 'polyline':
    case 'polygon': {
      const points = a.points.trim().split(/[\s,]+/).map(Number);
      let d = '';
      for (let i = 0; i < points.length; i += 2) d += `${i === 0 ? 'M' : 'L'}${points[i]} ${points[i + 1]}`;
      return tag === 'polygon' ? d + 'z' : d;
    }
    default:
      throw new Error(`Unsupported element <${tag}>`);
  }
}

const icons = {};
for (const [name, [lucide, filled = {}]] of Object.entries(ICONS)) {
  const svg = await readFile(new URL(`node_modules/lucide-static/icons/${lucide}.svg`, root), 'utf8');
  const paths = [];
  for (const match of svg.matchAll(/<(path|circle|ellipse|rect|line|polyline|polygon)\b([^>]*?)\/?>/g)) {
    paths.push([toPath(match[1], attrs(match[2])), 's']);
  }
  if (paths.length === 0) throw new Error(`No shapes in ${lucide}.svg`);
  icons[name] = {
    p: paths,
    ...(filled.solid ? { solid: filled.solid } : {}),
    ...(filled.knock ? { knock: filled.knock } : {}),
    ...(MIRROR.has(name) ? { mirror: true } : {}),
  };
}

const out = fileURLToPath(new URL('src/app/shared/ui/icon/icons.generated.ts', root));
const body = `/* Generated by scripts/icons.mjs from Lucide (lucide-static, ISC licence: https://lucide.dev/license). Do not edit; run \`npm run icons\`. */
export type IconPath = readonly [d: string, kind: 's' | 'f' | 'sf', strokeWidth?: number];
export interface IconDef {
  readonly p: readonly IconPath[];
  readonly solid?: readonly number[];
  readonly knock?: readonly number[];
  readonly mirror?: boolean;
}
export const ICONS = ${JSON.stringify(icons, null, 0)} as const satisfies Record<string, IconDef>;
export type IconName = keyof typeof ICONS;
`;
await writeFile(out, body);
console.log(`Wrote ${Object.keys(icons).length} icons to ${out}`);
