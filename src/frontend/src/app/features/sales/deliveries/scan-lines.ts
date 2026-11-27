import { roundTo } from '../../../core/i18n/format';

/** A delivery line as a scan sees it. */
export interface ScanRow {
  orderLineId: string;
  itemId: string;
  unitId: string | null;
  quantity: number | null;
}

/** What a barcode found: the item, the unit the code belongs to, and the quantity a scale label carries. */
export interface ScanHit {
  itemId: string;
  unitId: string;
  quantity: number | null;
}

export interface ScanResult {
  /** The line that took the scan; null when no line ships that item. */
  index: number | null;
  /** Its new quantity. */
  quantity: number;
  /** The scan would have gone above what remains of the order line: it stopped there. */
  capped: boolean;
}

export interface ScanFeedback {
  tone: 'success' | 'error';
  text: string;
}

/**
 * Applies one scan to a delivery's lines (pure): the line of the scanned item — in the code's unit first, else the first line of the item
 * that still has room — takes one more (a scale label: its weight), never above what remains of its order line.
 */
export function applyScan(rows: readonly ScanRow[], hit: ScanHit | null, remaining: (orderLineId: string) => number | null): ScanResult {
  if (!hit) return { index: null, quantity: 0, capped: false };
  const candidates = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.itemId === hit.itemId);
  if (!candidates.length) return { index: null, quantity: 0, capped: false };
  const room = (row: ScanRow) => {
    const left = remaining(row.orderLineId);
    return left === null || (row.quantity ?? 0) < left;
  };
  const chosen =
    candidates.find(({ row }) => row.unitId === hit.unitId && room(row)) ?? candidates.find(({ row }) => room(row)) ?? candidates.find(({ row }) => row.unitId === hit.unitId) ?? candidates[0];
  const step = hit.quantity && hit.quantity > 0 ? hit.quantity : 1;
  const wanted = roundTo((chosen.row.quantity ?? 0) + step, 6);
  const left = remaining(chosen.row.orderLineId);
  if (left !== null && wanted > left) return { index: chosen.index, quantity: left, capped: true };
  return { index: chosen.index, quantity: wanted, capped: false };
}
