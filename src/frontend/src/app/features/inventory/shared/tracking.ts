import { toWesternDigits } from '../../../core/i18n/format';

/** What the inventory screens need of an item to enter a line: its tracking and its units. */
export interface TrackedItem {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  tracking: 'None' | 'Batch' | 'Serial';
  hasExpiry: boolean;
  baseUnitId: string;
  units: readonly { unitId: string; code: string; nameAr: string; nameEn: string; factor: number; isBase: boolean }[];
}

/** The batch or serials of a line. */
export interface TrackingValue {
  batchNumber: string | null;
  productionDate: string | null;
  expiryDate: string | null;
  serialNumbers: string[];
}

export const NO_TRACKING: TrackingValue = { batchNumber: null, productionDate: null, expiryDate: null, serialNumbers: [] };

/** What a line still needs before it can be saved or moved. */
export type TrackingProblem = 'batch' | 'expiry' | 'dates' | 'serials' | 'duplicate';

/** A batch or serial number as the server stores it: trimmed, Western digits, upper case; null when empty. */
export function normalizeNumber(text: string | null | undefined): string | null {
  const value = toWesternDigits(text ?? '').trim().toUpperCase();
  return value || null;
}

/** Serial numbers pasted or scanned together: one per line, or separated by commas, semicolons or tabs. */
export function parseSerials(text: string): string[] {
  return text
    .split(/[\n\r,;،؛\t]+/)
    .map((s) => normalizeNumber(s))
    .filter((s): s is string => s !== null);
}

/** The numbers that appear more than once. */
export function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) again.add(value);
    seen.add(value);
  }
  return [...again];
}

/** How many base units a unit of the item holds (1 when the unit is not the item's). */
export function unitFactor(item: Pick<TrackedItem, 'units'> | null | undefined, unitId: string | null | undefined): number {
  return item?.units.find((u) => u.unitId === unitId)?.factor ?? 1;
}

/** A quantity of a unit in base units, with at most 6 decimals (the server's rounding). */
export function toBase(item: Pick<TrackedItem, 'units'> | null | undefined, unitId: string | null | undefined, quantity: number | null | undefined): number {
  return round6((quantity ?? 0) * unitFactor(item, unitId));
}

/** A base quantity in a unit of the item. */
export function fromBase(item: Pick<TrackedItem, 'units'> | null | undefined, unitId: string | null | undefined, baseQuantity: number): number {
  return round6(baseQuantity / unitFactor(item, unitId));
}

export function round6(value: number): number {
  return Math.round((value + Number.EPSILON * Math.sign(value)) * 1e6) / 1e6;
}

/**
 * What is missing of a line's batch or serials. Coming in, a batch item needs its batch (and its expiry date when it has one, unless
 * the batch is already known); going out, the batch. A serial item needs one serial per base unit, each once — where the server picks
 * the oldest serials itself (`serialsOptional`: transfers and flows), none at all is fine too.
 */
export function trackingProblem(
  item: Pick<TrackedItem, 'tracking' | 'hasExpiry'> | null | undefined,
  value: TrackingValue,
  baseQuantity: number,
  options: { direction: 'in' | 'out'; batchOptional?: boolean; serialsOptional?: boolean; knownBatches?: readonly string[] } = { direction: 'in' },
): TrackingProblem | null {
  if (!item || item.tracking === 'None') return null;
  if (item.tracking === 'Batch') {
    const batch = normalizeNumber(value.batchNumber);
    if (!batch) return options.batchOptional ? null : 'batch';
    if (value.productionDate && value.expiryDate && value.expiryDate < value.productionDate) return 'dates';
    if (options.direction === 'in' && item.hasExpiry && !value.expiryDate && !options.knownBatches?.includes(batch)) return 'expiry';
    return null;
  }
  if (duplicates(value.serialNumbers).length) return 'duplicate';
  if (value.serialNumbers.length === 0 && options.serialsOptional) return null;
  return value.serialNumbers.length === baseQuantity && baseQuantity > 0 ? null : 'serials';
}

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type ExpiryState = 'expired' | 'soon' | 'ok';

/** How a batch stands on a date: expired, within the alert days, or fine (no expiry date is fine). */
export function expiryState(expiryDate: string | null | undefined, on: string, alertDays = 30): ExpiryState {
  if (!expiryDate) return 'ok';
  const days = daysBetween(on, expiryDate);
  return days < 0 ? 'expired' : days <= alertDays ? 'soon' : 'ok';
}
