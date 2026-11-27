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
  // Stage 2 module menus (filled when selected).
  calculator: ['calculator', { solid: [0], knock: [1, 2, 3, 4, 5, 6, 7, 8, 9] }],
  contact: ['contact', { solid: [4], knock: [1, 3] }],
  landmark: ['landmark', { solid: [1] }],
  'badge-percent': ['badge-percent', { solid: [0], knock: [1, 2, 3] }],
  'shopping-cart': ['shopping-cart', { solid: [2, 3] }],
  'shopping-bag': ['shopping-bag', { solid: [2], knock: [0, 1] }],
  warehouse: ['warehouse', { solid: [1], knock: [0, 2, 3] }],
  'point-of-sale': ['store', { solid: [1], knock: [0] }],
  'chart-column': ['chart-column', {}],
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
  // Shared Stage 2 building blocks (pickers, line editor, totals, reports).
  'scan-barcode': ['scan-barcode'],
  barcode: ['barcode'],
  'copy-plus': ['copy-plus'],
  'list-plus': ['list-plus'],
  sigma: ['sigma'],
  keyboard: ['keyboard'],
  'corner-down-left': ['corner-down-left'],
  'arrow-left-right': ['arrow-left-right'],
  'rotate-ccw': ['rotate-ccw'],
  percent: ['percent'],
  'wifi-off': ['wifi-off'],
  'cloud-off': ['cloud-off'],
  // Common ERP icons, ready for the module screens.
  banknote: ['banknote'],
  coins: ['coins'],
  'hand-coins': ['hand-coins'],
  vault: ['vault'],
  'piggy-bank': ['piggy-bank'],
  'circle-dollar-sign': ['circle-dollar-sign'],
  'receipt-text': ['receipt-text'],
  'book-open': ['book-open'],
  'list-tree': ['list-tree'],
  'clipboard-list': ['clipboard-list'],
  boxes: ['boxes'],
  'package-check': ['package-check'],
  'package-plus': ['package-plus'],
  'package-minus': ['package-minus'],
  'package-open': ['package-open'],
  scale: ['scale'],
  weight: ['weight'],
  tags: ['tags'],
  gift: ['gift'],
  ticket: ['ticket'],
  handshake: ['handshake'],
  'building-2': ['building-2'],
  'user-check': ['user-check'],
  'calendar-check': ['calendar-check'],
  timer: ['timer'],
  route: ['route'],
  'chart-pie': ['chart-pie'],
  'trending-up': ['trending-up'],
  'trending-down': ['trending-down'],
  'file-check': ['file-check'],
  'file-plus': ['file-plus'],
  'monitor-smartphone': ['monitor-smartphone'],
  // Module icons: add yours inside your module's block (separate blocks keep merges conflict-free),
  // then run `npm run icons`. On a merge, keep both sides here and regenerate icons.generated.ts.
  // accounting: start
  // accounting: end
  // partners: start
  // partners: end
  // treasury: start
  // treasury: end
  // tax: start
  // tax: end
  // inventory: start
  camera: ['camera'],
  snowflake: ['snowflake'],
  'package-search': ['package-search'],
  'arrow-down-to-line': ['arrow-down-to-line'],
  'arrow-up-from-line': ['arrow-up-from-line'],
  'calendar-clock': ['calendar-clock'],
  'calendar-x': ['calendar-x'],
  ruler: ['ruler'],
  'folder-tree': ['folder-tree'],
  'clipboard-pen': ['clipboard-pen'],
  'shelving-unit': ['shelving-unit'],
  'scan-line': ['scan-line'],
  shapes: ['shapes'],
  forklift: ['forklift'],
  // inventory: end
  // purchasing: start
  award: ['award'],
  ship: ['ship'],
  star: ['star'],
  'file-search': ['file-search'],
  'git-compare': ['git-compare'],
  'file-minus': ['file-minus'],
  gauge: ['gauge'],
  // purchasing: end
  // sales: start
  target: ['target'],
  'shield-alert': ['shield-alert'],
  'file-clock': ['file-clock'],
  'file-signature': ['file-signature'],
  gauge: ['gauge'],
  'badge-dollar-sign': ['badge-dollar-sign'],
  // sales: end
  // pos: start
  wifi: ['wifi'],
  'cloud-upload': ['cloud-upload'],
  'shield-check': ['shield-check'],
  'user-search': ['user-search'],
  activity: ['activity'],
  braces: ['braces'],
  unlink: ['unlink'],
  'tablet-smartphone': ['tablet-smartphone'],
  'file-warning': ['file-warning'],
  'alarm-clock': ['alarm-clock'],
  'door-open': ['door-open'],
  'door-closed': ['door-closed'],
  'arrow-down-to-line': ['arrow-down-to-line'],
  'arrow-up-from-line': ['arrow-up-from-line'],
  // pos: end
  // access: start
  'shield-check': ['shield-check', { solid: [0], knock: [1] }],
  'shield-alert': ['shield-alert', { solid: [0], knock: [1, 2] }],
  'user-cog': ['user-cog', { solid: [9, 10] }],
  'calendar-clock': ['calendar-clock', { solid: [5], knock: [1] }],
  laptop: ['laptop', { solid: [0], knock: [1] }],
  'user-lock': ['user-lock', { solid: [2, 3] }],
  // access: end
};

/** Icons that point somewhere and mirror in Arabic. */
const MIRROR = new Set(['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right', 'chevrons-left', 'chevrons-right', 'sign-out', 'sign-in', 'send', 'external-link', 'list', 'undo', 'restore', 'rotate-ccw']);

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
