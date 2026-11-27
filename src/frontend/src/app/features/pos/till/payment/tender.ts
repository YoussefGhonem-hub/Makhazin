import type { PaymentMethodDto, PosPaymentKind, TenderItem } from '../../../../core/api/api-pos.types';
import { round, sub, sum } from '../engine/decimal';
import { settleTender, type TenderResult } from '../engine/pos-rules';

/**
 * Split tender at the till (ADR 0015 §6): the lines the cashier enters (cash, card with an optional reference, other), settled with
 * `PosTender.Settle` (no change on a card; a walk-in pays in full, a known customer may leave a balance), the quick cash amounts and
 * what is still due.
 */
export interface TenderDraft {
  key: string;
  methodKey: string;
  kind: PosPaymentKind;
  amount: number;
  reference: string | null;
}

/** The terminal's active methods, in their order. */
export function activeMethods(methods: readonly PaymentMethodDto[] | null | undefined): PaymentMethodDto[] {
  return [...(methods ?? [])].filter((m) => m.isActive).sort((a, b) => a.sortOrder - b.sortOrder || (a.key < b.key ? -1 : 1));
}

/** The tenders handed over (empty lines dropped), as the sale sends them. */
export function tenderItems(drafts: readonly TenderDraft[]): TenderItem[] {
  return drafts.filter((d) => d.amount > 0).map((d) => ({ methodKey: d.methodKey, amount: d.amount, reference: d.reference?.trim() || null }));
}

/** Settles the drafts against what is due (empty lines dropped). `requireFull` for a walk-in. */
export function settleDrafts(due: number, drafts: readonly TenderDraft[], requireFull: boolean): TenderResult {
  const lines = drafts.filter((d) => d.amount > 0);
  return settleTender(due, lines.map((d) => ({ methodKey: d.methodKey, kind: d.kind, amount: d.amount })), requireFull);
}

/** What the tenders still leave to pay (0 when they cover it). */
export function remainingDue(due: number, drafts: readonly TenderDraft[]): number {
  return Math.max(0, sub(due, sum(drafts.filter((d) => d.amount > 0).map((d) => d.amount))));
}

/** The balance a known customer leaves on account (due − applied), 0 for a sale paid in full. */
export function balanceLeft(result: TenderResult): number {
  return result.isValid ? Math.max(0, sub(result.due, result.applied)) : 0;
}

const NOTES = [5, 10, 20, 50, 100, 200, 500, 1000];

/**
 * Quick cash amounts for what is due: the exact amount, then the next round amounts the notes make (up to the next 5, 10, 50, 100, 200…),
 * distinct and above the due, at most `count`.
 */
export function quickCashAmounts(due: number, count = 4, decimals = 2): number[] {
  if (!(due > 0)) return [];
  const exact = round(due, decimals);
  const out: number[] = [exact];
  for (const note of NOTES) {
    const next = Math.ceil(exact / note) * note;
    if (next > exact && !out.includes(next)) out.push(next);
    if (out.length >= count) break;
  }
  return out.slice(0, count);
}

/** The kind of a method key among the terminal's (Other when it is not one of them). */
export function kindOf(methods: readonly PaymentMethodDto[], key: string): PosPaymentKind {
  return methods.find((m) => m.key === key)?.kind ?? 'Other';
}

/**
 * The tender lines after a quick amount or a method chosen: the cash line takes the amount (added when missing); another method takes
 * what is still due on it (card is recorded only, never above the due).
 */
export function setTender(drafts: readonly TenderDraft[], method: Pick<PaymentMethodDto, 'key' | 'kind'>, amount: number, key: string): TenderDraft[] {
  const at = drafts.findIndex((d) => d.methodKey === method.key);
  if (at >= 0) return drafts.map((d, i) => (i === at ? { ...d, amount } : d));
  return [...drafts, { key, methodKey: method.key, kind: method.kind, amount, reference: null }];
}

/** What a non-cash method can take: what the others leave of the due. */
export function dueForMethod(due: number, drafts: readonly TenderDraft[], methodKey: string): number {
  const others = sum(drafts.filter((d) => d.methodKey !== methodKey && d.amount > 0).map((d) => d.amount));
  return Math.max(0, sub(due, others));
}
