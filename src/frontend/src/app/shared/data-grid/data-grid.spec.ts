import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PreferencesService } from '../../core/theme/preferences.service';
import type { MenuItem } from '../ui/menu';
import { DataGrid } from './data-grid';
import type { ExportRequest, GridColumn, GridState } from './data-grid.types';

interface Row {
  id: number;
  number: string;
  partner: string;
  branch: string;
  total: number;
}

const ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  number: `SR-${String(i + 1).padStart(3, '0')}`,
  partner: ['Nile', 'Delta', 'Sinai'][i % 3],
  branch: ['Cairo', 'Giza'][i % 2],
  total: (i + 1) * 100,
}));

const COLUMNS: GridColumn<Row>[] = [
  { field: 'number', headerKey: '', label: 'No.', ltr: true, filter: 'text' },
  { field: 'partner', headerKey: '', label: 'Partner', filter: 'text' },
  { field: 'branch', headerKey: '', label: 'Branch', groupable: true, sortable: false },
  { field: 'total', headerKey: '', label: 'Total', type: 'money' },
];

@Component({
  imports: [DataGrid],
  template: `
    <mk-data-grid
      gridId="spec-grid"
      [rows]="rows"
      [columns]="columns"
      [pageSize]="5"
      selectable
      [(selection)]="selection"
      [rowActions]="actions"
      [exporter]="exportList"
      [initialState]="initialState()"
      [virtual]="virtual()"
      (rowClick)="opened.push($event.id)"
      (stateChange)="states.push($event)"
    />
  `,
})
class Host {
  readonly rows = ROWS;
  readonly columns = COLUMNS;
  readonly selection = signal<Row[]>([]);
  readonly initialState = signal<Partial<GridState> | null>(null);
  readonly virtual = signal(false);
  readonly opened: number[] = [];
  readonly states: GridState[] = [];
  readonly log: string[] = [];
  readonly exports: ExportRequest<Row>[] = [];
  readonly actions = (row: Row): MenuItem[] => [
    { label: 'Open', command: () => this.log.push(`open ${row.id}`) },
    { label: 'Delete', danger: true, command: () => this.log.push(`delete ${row.id}`) },
  ];
  readonly exportList = (request: ExportRequest<Row>) => this.exports.push(request);
}

describe('DataGrid', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const grid = () => el().querySelector<HTMLTableElement>('table[role="grid"]')!;
  const headers = () => [...grid().querySelectorAll<HTMLElement>('thead tr[data-row="header"] th')];
  const dataRows = () => [...grid().querySelectorAll<HTMLElement>('tbody tr[data-row="data"]')];
  const firstCells = () => dataRows().map((r) => r.querySelector('td[data-cell="data"]')!.textContent!.trim());
  const sortButton = (label: string) => headers().find((h) => h.textContent?.includes(label))!.querySelector<HTMLButtonElement>('.sort')!;
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container');
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    fixture.detectChanges();
  };

  function start(locale: 'ar' | 'en' = 'en'): void {
    localStorage.clear();
    TestBed.inject(PreferencesService).setLocale(locale);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('is a labelled grid with sortable headers, the first page and a paginator', () => {
    start();
    expect(grid().getAttribute('aria-multiselectable')).toBe('true');
    expect(grid().getAttribute('aria-rowcount')).toBe('13');
    expect(headers().map((h) => h.getAttribute('aria-sort'))).toEqual([null, 'none', 'none', null, 'none', null]);
    expect(firstCells()).toEqual(['SR-001', 'SR-002', 'SR-003', 'SR-004', 'SR-005']);
    expect(dataRows()[0].getAttribute('aria-rowindex')).toBe('2');
    expect(el().querySelector('mk-paginator')).not.toBeNull();
  });

  it('sorts ascending, descending, then not at all', () => {
    start();
    sortButton('Total').click();
    fixture.detectChanges();
    expect(sortButton('Total').closest('th')!.getAttribute('aria-sort')).toBe('ascending');
    sortButton('Total').click();
    fixture.detectChanges();
    expect(sortButton('Total').closest('th')!.getAttribute('aria-sort')).toBe('descending');
    expect(firstCells()[0]).toBe('SR-012');
    sortButton('Total').click();
    fixture.detectChanges();
    expect(sortButton('Total').closest('th')!.getAttribute('aria-sort')).toBe('none');
    expect(firstCells()[0]).toBe('SR-001');
  });

  it('searches and filters on the client', () => {
    start();
    const search = el().querySelector<HTMLInputElement>('.toolbar input[type="search"]')!;
    search.value = 'sinai';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(firstCells()).toEqual(['SR-003', 'SR-006', 'SR-009', 'SR-012']);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const toggle = el().querySelector<HTMLButtonElement>('.toolbar button[aria-label="grid.filters"]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const filter = grid().querySelector<HTMLInputElement>('.filter-row input[aria-label="No."]')!;
    filter.value = '01';
    filter.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(firstCells()).toEqual(['SR-001', 'SR-010', 'SR-011', 'SR-012']);
  });

  it('selects rows, with a mixed header checkbox for a partly chosen page', () => {
    start();
    const rowBox = (i: number) => dataRows()[i].querySelector<HTMLInputElement>('.select-cell input')!;
    const headerBox = () => grid().querySelector<HTMLInputElement>('thead .select-cell input')!;
    expect(headerBox().getAttribute('aria-label')).toBe('grid.selectAll');
    rowBox(1).click();
    fixture.detectChanges();
    expect(host.selection().map((r) => r.id)).toEqual([2]);
    expect(dataRows()[1].getAttribute('aria-selected')).toBe('true');
    expect(dataRows()[0].getAttribute('aria-selected')).toBe('false');
    expect(headerBox().indeterminate).toBe(true);
    headerBox().click();
    fixture.detectChanges();
    expect(host.selection().map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(headerBox().checked).toBe(true);
    expect(headerBox().indeterminate).toBe(false);
    headerBox().click();
    fixture.detectChanges();
    expect(host.selection()).toEqual([]);
    expect(host.opened).toEqual([]);
  });

  it('offers row actions in a menu at the end of each row', () => {
    start();
    const button = dataRows()[2].querySelector<HTMLButtonElement>('.actions-cell button')!;
    expect(button.getAttribute('aria-label')).toBe('grid.rowActions');
    button.click();
    fixture.detectChanges();
    const items = [...overlay()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Open', 'Delete']);
    items[1].click();
    expect(host.log).toEqual(['delete 3']);
    expect(host.opened).toEqual([]);
  });

  it('moves between cells with the keyboard and opens a row with Enter', () => {
    start();
    const first = headers()[0];
    expect(first.tabIndex).toBe(0);
    first.focus();
    key(first, 'ArrowDown');
    expect(document.activeElement).toBe(dataRows()[0].querySelector('td'));
    key(document.activeElement as HTMLElement, 'ArrowRight');
    expect(document.activeElement?.textContent?.trim()).toBe('SR-001');
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
    key(document.activeElement as HTMLElement, 'End');
    expect((document.activeElement as HTMLElement).classList).toContain('actions-cell');
    key(document.activeElement as HTMLElement, 'Home');
    expect((document.activeElement as HTMLElement).classList).toContain('select-cell');
    key(document.activeElement as HTMLElement, 'End', { ctrlKey: true });
    expect(document.activeElement?.closest('tr')).toBe(dataRows()[4]);
    key(document.activeElement as HTMLElement, 'Home', { ctrlKey: true });
    expect(document.activeElement).toBe(headers()[0]);
    key(document.activeElement as HTMLElement, 'ArrowDown');
    key(document.activeElement as HTMLElement, 'ArrowRight');
    key(document.activeElement as HTMLElement, 'Enter');
    expect(host.opened).toEqual([1]);
  });

  it('selects the row with Space and sorts from a header with Enter', () => {
    start();
    const cell = dataRows()[3].querySelectorAll<HTMLElement>('td[data-cell="data"]')[1];
    cell.focus();
    key(cell, ' ');
    expect(host.selection().map((r) => r.id)).toEqual([4]);
    const header = sortButton('Partner').closest('th')!;
    header.focus();
    key(header, 'Enter');
    expect(header.getAttribute('aria-sort')).toBe('ascending');
  });

  it('mirrors left and right in Arabic', () => {
    start('ar');
    const cell = dataRows()[0].querySelectorAll<HTMLElement>('td[data-cell="data"]')[0];
    cell.focus();
    key(cell, 'ArrowLeft');
    expect(document.activeElement?.textContent?.trim()).toBe('Nile');
    key(document.activeElement as HTMLElement, 'ArrowRight');
    expect(document.activeElement?.textContent?.trim()).toBe('SR-001');
  });

  it('hides, reorders (Alt + arrows) and remembers columns', async () => {
    start();
    el().querySelector<HTMLButtonElement>('.toolbar button[aria-label="grid.columns"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const items = () => [...overlay()!.querySelectorAll<HTMLElement>('.column-item')];
    expect(items().map((i) => i.textContent?.trim())).toEqual(['No.', 'Partner', 'Branch', 'Total']);
    items()[1].querySelector<HTMLInputElement>('input')!.click();
    fixture.detectChanges();
    expect(headers().map((h) => h.textContent?.trim()).filter(Boolean)).not.toContain('Partner');
    const box = items()[3].querySelector<HTMLInputElement>('input')!;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(items().map((i) => i.textContent?.trim())).toEqual(['No.', 'Partner', 'Total', 'Branch']);
    expect(JSON.parse(localStorage.getItem('mk.grid.spec-grid')!)).toEqual({ order: ['number', 'partner', 'total', 'branch'], widths: {}, hidden: ['partner'] });
  });

  it('resizes a column with Alt + arrows on its header', () => {
    start();
    const header = headers()[1];
    header.focus();
    key(header, 'ArrowRight', { altKey: true });
    // jsdom has no layout (0px wide), so the width starts from the 64px minimum.
    expect(header.style.inlineSize).toBe('64px');
    expect(header.querySelector('[role="separator"]')!.getAttribute('aria-valuenow')).toBe('64');
    expect(JSON.parse(localStorage.getItem('mk.grid.spec-grid')!).widths).toEqual({ number: 64 });
  });

  it('groups rows with their count and sums, and collapses a group', () => {
    start();
    host.initialState.set({ groupBy: 'branch' });
    fixture.detectChanges();
    const groups = () => [...grid().querySelectorAll<HTMLElement>('tbody tr[data-row="group"]')];
    // Sorted by the group first: the first page holds five of Cairo's six rows.
    expect(groups().map((g) => g.querySelector('.group-title')!.textContent)).toEqual(['Cairo']);
    expect(dataRows()).toHaveLength(5);
    expect(groups()[0].querySelector('.group-count')!.textContent?.trim()).toBe('6');
    // Cairo: rows 1, 3, 5, 7, 9, 11 → 3,600.00
    expect(groups()[0].querySelector('.group-sum')!.textContent).toContain('3,600.00');
    const toggle = groups()[0].querySelector<HTMLButtonElement>('.group-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    fixture.detectChanges();
    expect(groups()[0].querySelector('.group-toggle')!.getAttribute('aria-expanded')).toBe('false');
    expect(dataRows()).toHaveLength(0);
  });

  it('pages through the rows and reports the state', () => {
    start();
    el().querySelector<HTMLButtonElement>('mk-paginator button[aria-label="ui.nextPage"]')!.click();
    fixture.detectChanges();
    expect(firstCells()).toEqual(['SR-006', 'SR-007', 'SR-008', 'SR-009', 'SR-010']);
    expect(host.states.at(-1)).toMatchObject({ page: 2, pageSize: 5 });
  });

  it('exports what is on screen', () => {
    start();
    el().querySelector<HTMLButtonElement>('.toolbar mk-menu-button button')!.click();
    fixture.detectChanges();
    overlay()!.querySelectorAll<HTMLElement>('[role="menuitem"]')[0].click();
    expect(host.exports).toHaveLength(1);
    expect(host.exports[0].format).toBe('xlsx');
    expect(host.exports[0].rows).toHaveLength(12);
    expect(host.exports[0].columns.map((c) => c.field)).toEqual(['number', 'partner', 'branch', 'total']);
  });

  it('scrolls all rows virtually instead of paging', () => {
    start();
    host.virtual.set(true);
    fixture.detectChanges();
    expect(el().querySelector('cdk-virtual-scroll-viewport table[role="grid"]')).not.toBeNull();
    expect(el().querySelector('mk-paginator')).toBeNull();
  });
});
