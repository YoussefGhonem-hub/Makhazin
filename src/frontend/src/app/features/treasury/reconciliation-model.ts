import { roundTo } from '../../core/i18n/format';

/** The chosen lines of both sides and whether the server would match them (ADR 0008, TR_MATCH_UNBALANCED). */
export interface MatchChoice {
  statement: number;
  book: number;
  count: number;
  difference: number;
  balanced: boolean;
}

/**
 * Lines match when the bank's side and the books' side add up to the same amount; lines of one side alone match only
 * when they cancel out (a cheque and its reversal). Amounts are signed: money into the bank is positive on both sides.
 */
export function matchChoice(statement: readonly { amount: number }[], book: readonly { amount: number }[], decimals = 2): MatchChoice {
  const s = roundTo(statement.reduce((sum, l) => sum + l.amount, 0), decimals);
  const b = roundTo(book.reduce((sum, l) => sum + l.amount, 0), decimals);
  const count = statement.length + book.length;
  const oneSide = statement.length === 0 || book.length === 0;
  const balanced = count > 0 && (oneSide ? count > 1 && roundTo(s + b, decimals) === 0 : s === b);
  return { statement: s, book: b, count, difference: roundTo(s - b, decimals), balanced };
}

/** The suggestions that can be accepted together: each statement line and each book line once, the best score first. */
export function compatibleSuggestions<T extends { statementLineId: string; ledgerLineId: string; score: number }>(suggestions: readonly T[]): T[] {
  const statement = new Set<string>();
  const book = new Set<string>();
  const chosen: T[] = [];
  for (const s of [...suggestions].sort((a, b) => b.score - a.score)) {
    if (statement.has(s.statementLineId) || book.has(s.ledgerLineId)) continue;
    statement.add(s.statementLineId);
    book.add(s.ledgerLineId);
    chosen.push(s);
  }
  return chosen;
}
