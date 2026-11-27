import type { AwardLine, ComparisonLineDto, ComparisonQuoteDto, RfqComparisonDto } from '../../../core/api/api-purchasing.types';

/** The weights as the server normalises them: each over their sum (all zero: the company defaults stand). */
export function normaliseWeights(price: number, lead: number, terms: number): { price: number; lead: number; terms: number } {
  const total = Math.max(price, 0) + Math.max(lead, 0) + Math.max(terms, 0);
  if (total <= 0) return { price: 0, lead: 0, terms: 0 };
  return { price: Math.max(price, 0) / total, lead: Math.max(lead, 0) / total, terms: Math.max(terms, 0) / total };
}

/** The quotes of a line best first: by rank, expired last. */
export function rankedQuotes(line: ComparisonLineDto): ComparisonQuoteDto[] {
  return [...line.quotes].sort((a, b) => Number(a.expired) - Number(b.expired) || a.rank - b.rank || b.score - a.score);
}

/** The vendor each line goes to by default: the line's best vendor whose quote has not expired. */
export function defaultChoices(comparison: RfqComparisonDto): Record<string, string> {
  const choices: Record<string, string> = {};
  for (const line of comparison.lines) {
    if (line.remaining <= 0) continue;
    const best = rankedQuotes(line).find((q) => !q.expired);
    if (best) choices[line.lineId] = best.vendorId;
  }
  return choices;
}

/** The award of the chosen vendors per line (what remains of each line; lines without a choice stay open). */
export function awardLines(comparison: RfqComparisonDto, choices: Record<string, string | null | undefined>): AwardLine[] {
  return comparison.lines
    .filter((l) => l.remaining > 0 && !!choices[l.lineId])
    .map((l) => ({ rfqLineId: l.lineId, vendorId: choices[l.lineId]!, quantity: null }));
}

/** How many orders an award makes: one per vendor. */
export function ordersOf(lines: readonly AwardLine[]): number {
  return new Set(lines.map((l) => l.vendorId)).size;
}
