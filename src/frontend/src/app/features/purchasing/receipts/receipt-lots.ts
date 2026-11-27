import type { ReceiptLotBody, ReceiptScanDto } from '../../../core/api/api-purchasing.types';

/** The lots of a line sum to its quantity (else the server refuses with PU_LOTS_MISMATCH). */
export function lotsMatch(quantity: number | null | undefined, lots: readonly ReceiptLotBody[]): boolean {
  if (!lots.length) return true;
  const sum = lots.reduce((s, l) => s + (l.quantity ?? 0), 0);
  return Math.abs(sum - (quantity ?? 0)) < 1e-9;
}

/** Serial numbers typed in one box: one per line, or separated by commas, without blanks or repeats. */
export function splitSerials(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * A scan while receiving, applied to the line's quantity and lots: the scanned quantity (1 or a
 * scale label's) is added; a batch (with its expiry) adds to that batch's lot; a serial number is
 * a lot of one, never twice. Returns the new quantity and lots, or null when the serial is already there.
 */
export function applyScan(quantity: number | null, lots: readonly ReceiptLotBody[], scan: Pick<ReceiptScanDto, 'quantity' | 'batchNumber' | 'expiryDate' | 'serialNumber'>): { quantity: number; lots: ReceiptLotBody[] } | null {
  const add = scan.quantity > 0 ? scan.quantity : 1;
  const next = lots.map((l) => ({ ...l, serialNumbers: l.serialNumbers ? [...l.serialNumbers] : null }));
  if (scan.serialNumber) {
    if (next.some((l) => l.serialNumbers?.includes(scan.serialNumber!))) return null;
    const lot = next.find((l) => (l.batchNumber ?? null) === (scan.batchNumber ?? null) && l.serialNumbers);
    if (lot) {
      lot.serialNumbers = [...(lot.serialNumbers ?? []), scan.serialNumber];
      lot.quantity += 1;
    } else {
      next.push({ quantity: 1, batchNumber: scan.batchNumber ?? null, expiryDate: scan.expiryDate ?? null, serialNumbers: [scan.serialNumber] });
    }
    return { quantity: (quantity ?? 0) + 1, lots: next };
  }
  if (scan.batchNumber) {
    const lot = next.find((l) => l.batchNumber === scan.batchNumber);
    if (lot) lot.quantity += add;
    else next.push({ quantity: add, batchNumber: scan.batchNumber, expiryDate: scan.expiryDate ?? null, serialNumbers: null });
  }
  return { quantity: (quantity ?? 0) + add, lots: next };
}
