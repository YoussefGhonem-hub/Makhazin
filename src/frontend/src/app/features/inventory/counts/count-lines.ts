import type { CountSheetLineDto, CountView, CountViewLine } from '../../../core/api/api-inventory.types';

/** A count line with what the screen shows of its ids. */
export interface CountRow extends CountViewLine {
  locationCode: string;
  itemCode: string;
  itemName: string;
  unitName: string;
  tracking: 'None' | 'Batch' | 'Serial';
}

export interface CountNames {
  itemCode: (id: string) => string;
  itemName: (id: string) => string;
  unitName: (id: string) => string;
  tracking: (id: string) => 'None' | 'Batch' | 'Serial';
  locationCode: (id: string) => string;
}

export function countRows(lines: readonly CountViewLine[], names: CountNames): CountRow[] {
  return lines.map((l) => ({
    ...l,
    locationCode: names.locationCode(l.locationId),
    itemCode: names.itemCode(l.itemId),
    itemName: names.itemName(l.itemId),
    unitName: names.unitName(l.itemId),
    tracking: names.tracking(l.itemId),
  }));
}

/** A line counted in its round. Zero is a count; nothing typed is not. */
export function isCounted(line: Pick<CountSheetLineDto, 'counted'>): boolean {
  return line.counted !== null && line.counted !== undefined;
}

export interface CountProgress {
  total: number;
  counted: number;
  left: number;
  percent: number;
}

export function countProgress(lines: readonly Pick<CountSheetLineDto, 'counted'>[]): CountProgress {
  const total = lines.length;
  const counted = lines.filter(isCounted).length;
  return { total, counted, left: total - counted, percent: total ? Math.round((counted / total) * 100) : 0 };
}

/** Whether the server told this user the book quantity (a blind count keeps it from its counters). */
export function showsBook(count: Pick<CountView, 'lines' | 'isBlind'>): boolean {
  return count.lines.length ? count.lines.some((l) => l.bookQuantity !== undefined) : !count.isBlind;
}

/** The lines of one location, those still to count first, matching the text. */
export function sheetLines(rows: readonly CountRow[], filter: { locationId: string | null; search: string; leftOnly: boolean }): CountRow[] {
  const term = filter.search.trim().toLocaleLowerCase();
  return rows
    .filter(
      (r) =>
        (!filter.locationId || r.locationId === filter.locationId) &&
        (!filter.leftOnly || !isCounted(r)) &&
        (!term || [r.itemCode, r.itemName, r.batchNumber ?? '', r.locationCode].some((t) => t.toLocaleLowerCase().includes(term))),
    )
    .sort((a, b) => Number(isCounted(a)) - Number(isCounted(b)) || a.locationCode.localeCompare(b.locationCode) || a.itemCode.localeCompare(b.itemCode) || (a.batchNumber ?? '').localeCompare(b.batchNumber ?? ''));
}

/** The lines after the server answered one (a counted line, or a new one). */
export function withLine(lines: readonly CountViewLine[], line: CountSheetLineDto): CountViewLine[] {
  const at = lines.findIndex((l) => l.id === line.id);
  return at < 0 ? [...lines, line] : lines.map((l, i) => (i === at ? { ...l, ...line } : l));
}

export type CountAction = 'start' | 'count' | 'close' | 'reopen' | 'import' | 'variance';

/** What a user may do with a count at its stage: counters count and close; the variance of a blind count is for those who approve counts. */
export function countActions(count: Pick<CountView, 'status' | 'stage' | 'isBlind'>, can: (action: 'edit' | 'approve') => boolean): CountAction[] {
  const actions: CountAction[] = [];
  const draft = count.status === 'Draft';
  if (draft && can('edit')) {
    if (count.stage === 'Planned') actions.push('start');
    if (count.stage === 'Counting') actions.push('count', 'import', 'close');
    if (count.stage === 'Counted') actions.push('reopen');
  }
  if (count.stage === 'Counted' && (!count.isBlind || can('approve'))) actions.push('variance');
  return actions;
}
