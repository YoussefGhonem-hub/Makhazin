import type { CountSheetLineDto, CountView } from '../../../core/api/api-inventory.types';
import { countActions, countProgress, CountRow, isCounted, sheetLines, showsBook, withLine } from './count-lines';

const sheetLine = (over: Partial<CountSheetLineDto> = {}): CountSheetLineDto => ({
  id: 'l1',
  lineNo: 1,
  locationId: 'loc-a',
  itemId: 'i1',
  batchNumber: null,
  expiryDate: null,
  round: 1,
  inSnapshot: true,
  counted: null,
  countedSerials: [],
  ...over,
});
const row = (over: Partial<CountRow> = {}): CountRow => ({ ...sheetLine(), locationCode: 'A-01', itemCode: 'MLK-1', itemName: 'لبن', unitName: 'قطعة', tracking: 'None', ...over });

describe('inventory count sheet', () => {
  it('treats zero as counted and an empty box as not counted', () => {
    expect(isCounted({ counted: 0 })).toBe(true);
    expect(isCounted({ counted: null })).toBe(false);
    expect(countProgress([{ counted: 3 }, { counted: 0 }, { counted: null }, { counted: null }])).toEqual({ total: 4, counted: 2, left: 2, percent: 50 });
    expect(countProgress([])).toEqual({ total: 0, counted: 0, left: 0, percent: 0 });
  });

  it('shows the book quantity only when the server sent it (a blind count keeps it from its counters)', () => {
    expect(showsBook({ isBlind: true, lines: [sheetLine()] })).toBe(false);
    expect(showsBook({ isBlind: false, lines: [{ ...sheetLine(), bookQuantity: 12 }] })).toBe(true);
    expect(showsBook({ isBlind: false, lines: [] })).toBe(true);
    expect(showsBook({ isBlind: true, lines: [] })).toBe(false);
  });

  it("lists one location's lines, those still to count first, matching the text", () => {
    const rows = [
      row({ id: 'a', locationId: 'loc-a', locationCode: 'A-01', itemCode: 'SUG-1', itemName: 'سكر', counted: 5 }),
      row({ id: 'b', locationId: 'loc-a', locationCode: 'A-01', itemCode: 'MLK-1', itemName: 'لبن' }),
      row({ id: 'c', locationId: 'loc-b', locationCode: 'B-01', itemCode: 'TEA-1', itemName: 'شاي' }),
      row({ id: 'd', locationId: 'loc-a', locationCode: 'A-01', itemCode: 'MLK-1', itemName: 'لبن', batchNumber: 'B7' }),
    ];
    expect(sheetLines(rows, { locationId: 'loc-a', search: '', leftOnly: false }).map((r) => r.id)).toEqual(['b', 'd', 'a']);
    expect(sheetLines(rows, { locationId: null, search: 'b7', leftOnly: false }).map((r) => r.id)).toEqual(['d']);
    expect(sheetLines(rows, { locationId: null, search: 'شاي', leftOnly: true }).map((r) => r.id)).toEqual(['c']);
    expect(sheetLines(rows, { locationId: 'loc-a', search: '', leftOnly: true }).map((r) => r.id)).toEqual(['b', 'd']);
  });

  it('puts what the server answered into the lines: a counted line in its place, a found item at the end', () => {
    const lines = [sheetLine({ id: 'l1' }), sheetLine({ id: 'l2', lineNo: 2 })];
    expect(withLine(lines, sheetLine({ id: 'l2', lineNo: 2, counted: 7 })).map((l) => l.counted)).toEqual([null, 7]);
    expect(withLine(lines, sheetLine({ id: 'l3', lineNo: 3, inSnapshot: false, counted: 1 })).map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
  });

  it('offers each stage its actions, and the variance of a blind count to approvers only', () => {
    const count = (stage: CountView['stage'], over: Partial<Pick<CountView, 'status' | 'isBlind'>> = {}) => ({ status: 'Draft' as const, stage, isBlind: false, ...over });
    const editor = (a: 'edit' | 'approve') => a === 'edit';
    expect(countActions(count('Planned'), editor)).toEqual(['start']);
    expect(countActions(count('Counting'), editor)).toEqual(['count', 'import', 'close']);
    expect(countActions(count('Counted'), editor)).toEqual(['reopen', 'variance']);
    expect(countActions(count('Counted', { isBlind: true }), editor)).toEqual(['reopen']);
    expect(countActions(count('Counted', { isBlind: true }), () => true)).toEqual(['reopen', 'variance']);
    expect(countActions(count('Counting'), () => false)).toEqual([]);
    expect(countActions(count('Counted', { status: 'Posted' }), editor)).toEqual(['variance']);
  });
});
