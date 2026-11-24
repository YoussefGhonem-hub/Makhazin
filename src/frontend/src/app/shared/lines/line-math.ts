import { roundTo } from '../../core/i18n/format';

/** The amounts of an item line (sales, purchases): what the line editor shows as you type. */
export interface ItemLineAmounts {
  /** quantity × unit price. */
  gross: number;
  /** The percent discount plus the amount discount. */
  discount: number;
  /** gross − discount (before tax). */
  net: number;
}

export interface ItemLineValues {
  quantity: number | null;
  unitPrice: number | null;
  discountPercent?: number | null;
  discountAmount?: number | null;
}

/**
 * gross = quantity × price; discount = gross × percent + amount (never more than gross); net = gross
 * − discount; each rounded to the currency's decimals. The server's figures (tax engine, ADR 0009)
 * replace these once the document is saved; taxes come from `/api/tax/calculate` (tax-preview.ts).
 */
export function itemLineAmounts(line: ItemLineValues, decimals = 2): ItemLineAmounts {
  const quantity = line.quantity ?? 0;
  const price = line.unitPrice ?? 0;
  const gross = roundTo(quantity * price, decimals);
  const percent = Math.min(Math.max(line.discountPercent ?? 0, 0), 100);
  const amount = Math.max(line.discountAmount ?? 0, 0);
  const discount = gross >= 0 ? roundTo(Math.min(gross, (gross * percent) / 100 + amount), decimals) : roundTo((gross * percent) / 100, decimals);
  return { gross, discount, net: roundTo(gross - discount, decimals) };
}

/** The sums of item lines. */
export function itemTotals(lines: readonly ItemLineValues[], decimals = 2): ItemLineAmounts {
  let gross = 0;
  let discount = 0;
  let net = 0;
  for (const line of lines) {
    const a = itemLineAmounts(line, decimals);
    gross += a.gross;
    discount += a.discount;
    net += a.net;
  }
  return { gross: roundTo(gross, decimals), discount: roundTo(discount, decimals), net: roundTo(net, decimals) };
}

export interface AccountLineValues {
  debit: number | null;
  credit: number | null;
}

export interface AccountTotals {
  debit: number;
  credit: number;
  /** debit − credit; zero when the entry balances. */
  difference: number;
  balanced: boolean;
}

/** The two sides of journal or voucher lines; an unbalanced entry can never be saved (P5). */
export function accountTotals(lines: readonly AccountLineValues[], decimals = 2): AccountTotals {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    debit += line.debit ?? 0;
    credit += line.credit ?? 0;
  }
  debit = roundTo(debit, decimals);
  credit = roundTo(credit, decimals);
  const difference = roundTo(debit - credit, decimals);
  return { debit, credit, difference, balanced: difference === 0 && debit > 0 };
}

/** A line with nothing in it (the blank line the editor keeps at the end is not saved). */
export function isBlankValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === 0 || (Array.isArray(value) && value.length === 0);
}
