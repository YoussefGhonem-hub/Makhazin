/** One line of a sample request as the editor holds it. */
export interface LineValues {
  description: string;
  quantity: number | null;
  unitPrice: number | null;
  discountPercent: number | null;
  unitCost: number | null;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** quantity × unit price, less the discount percent, to 2 decimals (as the server computes it). */
export function lineTotal(line: Pick<LineValues, 'quantity' | 'unitPrice' | 'discountPercent'>): number {
  const quantity = line.quantity ?? 0;
  const price = line.unitPrice ?? 0;
  const discount = Math.min(Math.max(line.discountPercent ?? 0, 0), 100);
  return round2(quantity * price * (1 - discount / 100));
}

export interface Totals {
  /** Before discounts. */
  gross: number;
  discount: number;
  /** What the document totals (the sum of the line totals). */
  total: number;
}

export function totals(lines: readonly Pick<LineValues, 'quantity' | 'unitPrice' | 'discountPercent'>[]): Totals {
  let gross = 0;
  let total = 0;
  for (const line of lines) {
    gross += (line.quantity ?? 0) * (line.unitPrice ?? 0);
    total += lineTotal(line);
  }
  gross = round2(gross);
  total = round2(total);
  return { gross, discount: round2(gross - total), total };
}

/**
 * The cost column shows only for users who may see costs: the server sends `unitCost: null` on
 * every line to the others. A new document follows the permission.
 */
export function showCost(lines: readonly { unitCost: number | null }[] | null, canViewCost: boolean): boolean {
  if (!lines || lines.length === 0) return canViewCost;
  return lines.some((l) => l.unitCost !== null);
}

/** `lines[1].quantity` (the API) → `lines.1.quantity` (the form). */
export function formPath(apiPath: string): string {
  return apiPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map((part) => (part ? part[0].toLowerCase() + part.slice(1) : part))
    .join('.');
}
