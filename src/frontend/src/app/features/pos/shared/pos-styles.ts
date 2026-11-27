/**
 * The layout pieces the POS detail screens share (cards of facts, small tables, banners), on the design tokens only: logical properties,
 * light and dark from the tokens, the desktop density's bordered cards. Used as the first entry of a component's `styles`.
 */
export const POS_STYLES = `
  :host { display: block; }
  .stack { display: grid; gap: 16px; min-inline-size: 0; }
  .cards { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr)); align-items: start; }
  .card { display: grid; gap: 12px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); min-inline-size: 0; }
  :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
  .card.wide { grid-column: 1 / -1; }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .card h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
  .card h2 mk-icon { color: var(--mk-primary); }
  .card h3 { margin: 0; font: var(--mk-title-s); }
  .facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(170px, 100%), 1fr)); gap: 12px 20px; margin: 0; }
  .facts > div { min-inline-size: 0; }
  .facts dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
  .facts dd { margin: 2px 0 0; font: var(--mk-body-l); overflow-wrap: anywhere; }
  .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  .muted { color: var(--mk-on-surface-variant); }
  .mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 0.92em; overflow-wrap: anywhere; }
  .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .banner { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border-radius: var(--mk-field-radius); background: var(--mk-surface-container-high); color: var(--mk-on-surface); font: var(--mk-body-m); }
  .banner > span, .banner > div { flex: 1; min-inline-size: 0; }
  .banner mk-icon { flex: none; margin-block-start: 1px; }
  .banner.danger { background: var(--mk-danger); color: var(--mk-on-danger); }
  .banner.warning { background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); }
  .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
  .table-wrap { overflow-x: auto; min-inline-size: 0; }
  table.table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
  .table th { padding: 8px 10px; text-align: start; font: var(--mk-label-m); color: var(--mk-on-surface-variant); border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
  .table td { padding: 8px 10px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: top; }
  .table tr:last-child td { border-block-end: 0; }
  .table tfoot td { font-weight: 600; border-block-start: 1px solid var(--mk-outline); }
  .table .num { text-align: end; white-space: nowrap; }
  .table .sub { display: block; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  .short { color: var(--mk-error); }
  .over { color: var(--mk-tertiary); }
  a.link { color: var(--mk-primary); text-decoration: none; }
  a.link:hover { text-decoration: underline; }
  a.link:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; border-radius: 4px; }
`;
