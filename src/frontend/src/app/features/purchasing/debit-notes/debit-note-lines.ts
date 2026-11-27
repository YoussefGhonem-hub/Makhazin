import type { BillDto, DebitNoteLineKind } from '../../../core/api/api-purchasing.types';
import { roundTo } from '../../../core/i18n/format';

/** A debit note line suggested from a bill's three-way-match exception. */
export interface SuggestedNoteLine {
  kind: DebitNoteLineKind;
  billLineId: string;
  description: string | null;
  quantity: number;
  unitPrice: number;
  taxCodeIds: string[];
}

/**
 * The debit note that resolves a held bill (ADR 0013 §5): per price exception, the billed quantity
 * at the price difference; per quantity exception, the quantity billed beyond the receipt at the
 * bill's price. Lines whose price the user may not see are left out (they are typed instead).
 */
export function linesFromExceptions(bill: Pick<BillDto, 'lines' | 'exceptions'>, decimals = 2): SuggestedNoteLine[] {
  const result: SuggestedNoteLine[] = [];
  for (const e of bill.exceptions) {
    const line = bill.lines.find((l) => l.id === e.billLineId);
    if (!line || line.unitPrice === null || line.unitPrice === undefined) continue;
    const base = { kind: 'PriceDifference' as const, billLineId: line.id, description: line.description, taxCodeIds: line.taxCodeIds ?? [] };
    if (e.kind === 'Price') {
      const difference = roundTo(e.actual - e.expected, 6);
      if (difference > 0) result.push({ ...base, quantity: line.quantity, unitPrice: roundTo(difference, Math.max(decimals, 4)) });
    } else {
      const extra = roundTo(e.actual - e.expected, 6);
      if (extra > 0) result.push({ ...base, quantity: extra, unitPrice: line.unitPrice });
    }
  }
  return result;
}
