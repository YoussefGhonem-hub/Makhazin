import type { ScanDto } from '../../../core/api/api-inventory.types';
import { normalizeNumber, round6 } from './tracking';

/** A line a scan can add to. */
export interface ScanLine {
  itemId: string | null;
  unitId: string | null;
  quantity: number | null;
  batchNumber: string | null;
  serialNumbers: readonly string[];
}

/** The quantity a scan stands for in its unit: a count, a label's weight (in the base unit), else one. */
export function scanQuantity(scan: Pick<ScanDto, 'quantity' | 'baseQuantity' | 'match'>): number {
  if (scan.match === 'ScaleLabel') return scan.baseQuantity ?? 0;
  return scan.quantity > 0 ? scan.quantity : 1;
}

/**
 * The line a scanned code adds to: the same item and unit, and the same batch when the code names one (a line still without a batch takes
 * it). A serial goes to the item's line whatever the unit. -1: a new line.
 */
export function scanTarget(lines: readonly ScanLine[], scan: Pick<ScanDto, 'itemId' | 'unitId' | 'batchNumber' | 'serialNumber'>): number {
  const batch = normalizeNumber(scan.batchNumber);
  if (scan.serialNumber) return lines.findIndex((l) => l.itemId === scan.itemId);
  const same = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.itemId === scan.itemId && l.unitId === scan.unitId);
  if (!batch) return same[0]?.i ?? -1;
  return (same.find(({ l }) => normalizeNumber(l.batchNumber) === batch) ?? same.find(({ l }) => !l.batchNumber))?.i ?? -1;
}

/** The line's values after a scan (a new line when `line` is null). A serial already on the line changes nothing. */
export function applyScan<T extends ScanLine>(
  line: T | null,
  scan: Pick<ScanDto, 'itemId' | 'unitId' | 'quantity' | 'baseQuantity' | 'match' | 'batchNumber' | 'expiryDate' | 'productionDate' | 'serialNumber'>,
): ScanLine & { expiryDate: string | null; productionDate: string | null } {
  const serial = normalizeNumber(scan.serialNumber);
  const batch = normalizeNumber(scan.batchNumber);
  if (serial) {
    const serials = [...new Set([...(line?.serialNumbers ?? []), serial])];
    return { itemId: scan.itemId, unitId: line?.unitId ?? scan.unitId, quantity: serials.length, batchNumber: line?.batchNumber ?? null, serialNumbers: serials, expiryDate: null, productionDate: null };
  }
  return {
    itemId: scan.itemId,
    unitId: scan.unitId,
    quantity: round6((line?.quantity ?? 0) + scanQuantity(scan)),
    batchNumber: batch ?? line?.batchNumber ?? null,
    serialNumbers: line?.serialNumbers ?? [],
    expiryDate: scan.expiryDate ?? null,
    productionDate: scan.productionDate ?? null,
  };
}
