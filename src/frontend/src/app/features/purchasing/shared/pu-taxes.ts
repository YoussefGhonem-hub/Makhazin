import type { TaxDocumentRequest, TaxDocumentResult } from '../../../core/api/api-tax.types';
import type { TaxTotal } from '../../../shared/document/document-totals';
import { totalsFromTaxResult } from '../../../shared/document/document-totals';
import { itemLineAmounts } from '../../../shared/lines/line-math';
import { roundTo } from '../../../core/i18n/format';

/** A priced line of a purchase document as the tax engine needs it. */
export interface PricedLine {
  quantity: number | null;
  unitPrice: number | null;
  discountPercent?: number | null;
  taxCodeIds?: readonly string[] | null;
  taxCategoryId?: string | null;
  withholdingTaxCodeId?: string | null;
  noWithholding?: boolean;
}

export interface PurchaseTaxContext {
  companyId: string | null | undefined;
  branchId?: string | null;
  date: string | null | undefined;
  currencyCode?: string | null;
  vendorId?: string | null;
  pricesIncludeTax?: boolean;
}

/**
 * The input-tax request of a purchase document (`POST /api/tax/calculate`, direction Input): the
 * priced lines with their codes or category, the vendor (withholding from its profile) and whether
 * prices include tax. Null when there is nothing to price yet (no company, no priced line).
 */
export function purchaseTaxRequest(context: PurchaseTaxContext, lines: readonly PricedLine[]): TaxDocumentRequest | null {
  if (!context.companyId || !context.date) return null;
  const priced = lines.filter((l) => (l.quantity ?? 0) > 0 && l.unitPrice !== null && l.unitPrice !== undefined);
  if (priced.length === 0) return null;
  return {
    companyId: context.companyId,
    branchId: context.branchId ?? null,
    date: context.date,
    direction: 'Input',
    currencyCode: context.currencyCode ?? null,
    partnerId: context.vendorId ?? null,
    pricesIncludeTax: !!context.pricesIncludeTax,
    useCompanyDefaultCategory: true,
    applyWithholding: true,
    lines: priced.map((l, i) => ({
      key: String(i),
      quantity: l.quantity ?? 0,
      unitPrice: l.unitPrice ?? 0,
      discountPercent: l.discountPercent ?? null,
      taxCodeIds: l.taxCodeIds && l.taxCodeIds.length ? [...l.taxCodeIds] : null,
      taxCategoryId: l.taxCategoryId ?? null,
      withholdingTaxCodeId: l.withholdingTaxCodeId ?? null,
      noWithholding: !!l.noWithholding,
    })),
  };
}

/** What the totals panel shows: from the tax engine when it answered, else from the lines and the saved totals. */
export interface PuTotals {
  subtotal: number;
  discount: number;
  taxes: TaxTotal[];
  total: number;
}

/**
 * The totals of a purchase document: the live tax engine's answer when there is one; otherwise the
 * lines' net (quantity × price − discount) with the saved document's tax and withholding as one line each.
 */
export function purchaseTotals(
  preview: TaxDocumentResult | null,
  lines: readonly PricedLine[],
  saved: { taxTotal?: number | null; withholdingTotal?: number | null } | null,
  labels: { tax: string; withholding: string },
  i18n: { name: (r: { nameAr?: string | null; nameEn?: string | null }) => string },
  decimals = 2,
): PuTotals {
  if (preview) {
    const t = totalsFromTaxResult(preview, i18n);
    return { subtotal: t.subtotal, discount: t.discount, taxes: t.taxes, total: t.total };
  }
  let gross = 0;
  let discount = 0;
  for (const l of lines) {
    const a = itemLineAmounts({ quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent }, decimals);
    gross += a.gross;
    discount += a.discount;
  }
  const tax = saved?.taxTotal ?? 0;
  const withholding = saved?.withholdingTotal ?? 0;
  const taxes: TaxTotal[] = [];
  if (tax) taxes.push({ code: 'TAX', label: labels.tax, amount: tax });
  if (withholding) taxes.push({ code: 'WHT', label: labels.withholding, amount: withholding, withholding: true });
  const net = roundTo(gross - discount, decimals);
  return { subtotal: roundTo(gross, decimals), discount: roundTo(discount, decimals), taxes, total: roundTo(net + tax, decimals) };
}
