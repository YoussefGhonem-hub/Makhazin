import type { BadgeTone } from '../../../shared/ui/chips';

/** The grade of a vendor's score (0–100): 85 and up good, 65 and up fair, else poor. */
export function ratingTone(score: number): Extract<BadgeTone, 'success' | 'warning' | 'danger'> {
  if (score >= 85) return 'success';
  if (score >= 65) return 'warning';
  return 'danger';
}

/**
 * The score as ADR 0013 §9 defines it, to explain the server's figure: 50 % on time + 30 % of what
 * was kept (1 − return rate) + 20 % price (100 − the variance above the reference, never below 0).
 */
export function ratingScore(onTimePercent: number, returnRatePercent: number, priceVariancePercent: number): number {
  const price = Math.max(0, 100 - Math.max(priceVariancePercent, 0));
  return Math.round((0.5 * onTimePercent + 0.3 * (100 - returnRatePercent) + 0.2 * price) * 10) / 10;
}
