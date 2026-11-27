import type { TaxCategoryCodeInfo, TaxCodeDto, TaxKind, TaxRatePeriod, TaxSide } from '../../core/api/api-tax.types';

export const TAX_KINDS: readonly TaxKind[] = ['Vat', 'ZeroRated', 'Exempt', 'OutOfScope', 'TableTax', 'Withholding', 'Other'];

/** Kinds that are a line's VAT treatment: one per country and direction (ADR 0009 §2). */
export function isVatLike(kind: TaxKind): boolean {
  return kind === 'Vat' || kind === 'ZeroRated' || kind === 'Exempt' || kind === 'OutOfScope';
}

/** Kinds whose rate is always zero. */
export function isZeroRate(kind: TaxKind): boolean {
  return kind === 'ZeroRated' || kind === 'Exempt' || kind === 'OutOfScope';
}

/** The defaults the server gives a new code of a kind (TaxCodeService.Defaults). */
export function kindDefaults(kind: TaxKind): { order: number; compound: boolean; included: boolean; output: string | null; input: string | null } {
  switch (kind) {
    case 'Vat':
    case 'ZeroRated':
    case 'Exempt':
    case 'OutOfScope':
      return { order: 100, compound: true, included: false, output: 'outputVat', input: 'inputVat' };
    case 'TableTax':
      return { order: 50, compound: true, included: true, output: 'tableTax', input: null };
    case 'Withholding':
      return { order: 200, compound: false, included: false, output: 'withholdingTaxReceivable', input: 'withholdingTaxPayable' };
    default:
      return { order: 10, compound: false, included: true, output: 'outputVat', input: null };
  }
}

/** The posting purposes a code can post to; empty means the tax is not recoverable (it stays in the cost). */
export const TAX_PURPOSES: readonly string[] = ['outputVat', 'inputVat', 'tableTax', 'withholdingTaxPayable', 'withholdingTaxReceivable'];

/** The VAT category a kind falls in when the code names none (TaxKinds.DefaultCategory). */
export function defaultCategoryOf(kind: TaxKind): 'S' | 'Z' | 'E' | 'O' {
  return kind === 'ZeroRated' ? 'Z' : kind === 'Exempt' ? 'E' : kind === 'OutOfScope' ? 'O' : 'S';
}

/** The period of a code's rates on a date. */
export function periodOn(rates: readonly TaxRatePeriod[], date: string): TaxRatePeriod | null {
  return rates.find((r) => r.validFrom <= date && (!r.validTo || r.validTo >= date)) ?? null;
}

/** The rates as a timeline, newest first, with which one is in force today and which are to come. */
export function rateTimeline(rates: readonly TaxRatePeriod[], today: string): (TaxRatePeriod & { state: 'past' | 'current' | 'future' })[] {
  return [...rates]
    .sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))
    .map((r) => ({ ...r, state: r.validFrom > today ? 'future' : r.validTo && r.validTo < today ? 'past' : 'current' }));
}

/** A rate's text: `14%`, or an amount per unit. */
export function rateText(code: Pick<TaxCodeDto, 'rateKind'>, rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '—';
  return code.rateKind === 'Percent' ? `${rate}%` : String(rate);
}

/**
 * What is wrong with a category's codes before the server says so: a withholding code (it follows the
 * partner or the line), or two VAT treatments for one country and direction.
 */
export function categoryProblem(lines: readonly { taxCodeId: string | null; direction: TaxSide | null }[], codes: readonly Pick<TaxCodeDto, 'id' | 'kind' | 'country'>[]): 'withholding' | 'twoVat' | null {
  const byId = new Map(codes.map((c) => [c.id, c]));
  const chosen = lines.map((l) => ({ code: l.taxCodeId ? byId.get(l.taxCodeId) : undefined, direction: l.direction })).filter((l) => !!l.code);
  if (chosen.some((l) => l.code!.kind === 'Withholding')) return 'withholding';
  for (const direction of ['Output', 'Input'] as const) {
    const seen = new Set<string>();
    for (const l of chosen) {
      if (!isVatLike(l.code!.kind) || (l.direction && l.direction !== direction)) continue;
      if (seen.has(l.code!.country)) return 'twoVat';
      seen.add(l.code!.country);
    }
  }
  return null;
}

/** A category's codes as text: `VAT14 + TBL-8 · sales: EXEMPT`. */
export function categoryCodesText(codes: readonly TaxCategoryCodeInfo[], words: { sales: string; purchases: string }): string {
  const both = codes.filter((c) => !c.direction).map((c) => c.code);
  const sales = codes.filter((c) => c.direction === 'Output').map((c) => c.code);
  const purchases = codes.filter((c) => c.direction === 'Input').map((c) => c.code);
  return [both.join(' + '), sales.length ? `${words.sales}: ${sales.join(' + ')}` : '', purchases.length ? `${words.purchases}: ${purchases.join(' + ')}` : ''].filter(Boolean).join(' · ');
}

// ---- Item codes (ETA): GS1 and EGS ----------------------------------------------------------------

/** A GTIN-8, -12, -13 or -14 with a valid check digit (ItemCodes.IsValidGs1). */
export function isValidGs1(code: string | null | undefined): boolean {
  if (!code || !/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  let sum = 0;
  for (let i = code.length - 2; i >= 0; i--) {
    const digit = Number(code[i]);
    sum += (code.length - 2 - i) % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}

/** `EG-{registration}-{internal code}` (ETA "Create EGS code usage"). */
export function egsCode(registration: string, internal: string): string {
  return `EG-${registration.trim()}-${internal.trim()}`;
}

/** An EGS code, of this registration number when one is given (ItemCodes.IsValidEgs). */
export function isValidEgs(code: string | null | undefined, registration?: string | null): boolean {
  if (!code || !code.startsWith('EG-')) return false;
  const first = code.indexOf('-', 3);
  if (first < 0) return false;
  const rin = code.slice(3, first);
  const internal = code.slice(first + 1);
  if (!/^\d{9}$/.test(rin) || internal.length === 0 || internal.length > 100) return false;
  return !registration || rin === registration.trim();
}

export type ItemCodeProblem = 'missing' | 'invalid' | 'otherRegistration' | null;

/** What an item's e-invoice code lacks for Egyptian e-invoices and e-receipts. */
export function itemCodeProblem(item: { taxCodeType: 'GS1' | 'EGS' | null; taxItemCode: string | null }, registration: string | null): ItemCodeProblem {
  if (!item.taxCodeType || !item.taxItemCode) return 'missing';
  if (item.taxCodeType === 'GS1') return isValidGs1(item.taxItemCode) ? null : 'invalid';
  if (!isValidEgs(item.taxItemCode)) return 'invalid';
  return registration && !isValidEgs(item.taxItemCode, registration) ? 'otherRegistration' : null;
}

// ---- Readiness -------------------------------------------------------------------------------------

/** Where a missing e-invoice or e-receipt field is fixed. */
export type FixTarget = 'branch' | 'company' | 'eReceipt' | 'settings' | 'codes' | 'units' | 'items' | null;

/** The screen that fixes a readiness issue, from its field path. */
export function fixTarget(field: string): FixTarget {
  if (field === 'seller.companyTradeName' || field === 'seller.name') return 'company';
  if (field === 'seller.rin') return 'eReceipt';
  if (field.startsWith('branch.') || field.startsWith('seller.')) return 'branch';
  if (/\.taxCodes$/.test(field)) return 'codes';
  if (/\.unitCode$/.test(field)) return 'units';
  if (/\.itemCode$/.test(field)) return 'items';
  return null;
}
