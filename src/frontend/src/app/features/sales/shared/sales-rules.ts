import { roundTo } from '../../../core/i18n/format';
import type { CreditStatus, SalesDocumentDto, SalesOrderLineProgressDto, SalesPriceSource } from '../../../core/api/api-sales.types';
import { SALES_LINKS } from '../sales.access';

/**
 * The rules the sales screens compute themselves (ADR 0014). The server decides; these show the user, while they type, what it will say:
 * the line's net unit price after the rule and manual discounts, whether it falls below the minimum, the document's exceptions and the
 * approval they need, the order's delivery state, a quotation's state, and the Collect link of a posted invoice.
 */

export interface PricedLineValues {
  quantity: number | null;
  unitPrice: number | null;
  /** Rule discounts (company policy, not the user's). */
  ruleDiscountPercent?: number | null;
  ruleDiscountAmount?: number | null;
  /** The user's manual line discount. */
  discountPercent?: number | null;
  isFree?: boolean | null;
}

const clampPercent = (p: number | null | undefined) => Math.min(Math.max(p ?? 0, 0), 100);

/** price × (1 − rule%) − rule amount, never below zero (ADR 0014 §4 step 3, `SalesLineMath.AfterRules`). */
export function afterRules(line: PricedLineValues): number {
  if (line.isFree) return 0;
  const price = line.unitPrice ?? 0;
  return roundTo(Math.max(0, price * (1 - clampPercent(line.ruleDiscountPercent) / 100) - Math.max(line.ruleDiscountAmount ?? 0, 0)), 6);
}

/** The net unit price after the rules and the manual line discount (before the document discount). */
export function netUnitPrice(line: PricedLineValues): number {
  return roundTo(afterRules(line) * (1 - clampPercent(line.discountPercent) / 100), 6);
}

/** What the customer really pays per unit: rules, line and document discounts (compared with the minimum price). */
export function effectiveUnitPrice(line: PricedLineValues, documentDiscountPercent: number | null | undefined): number {
  return roundTo(netUnitPrice(line) * (1 - clampPercent(documentDiscountPercent) / 100), 6);
}

/** The line's amounts in the document currency: gross (quantity × price), its discounts (rules and manual), net before the document discount. */
export function pricedLineAmounts(line: PricedLineValues, decimals = 2): { gross: number; discount: number; net: number } {
  const quantity = line.quantity ?? 0;
  const gross = roundTo(quantity * (line.unitPrice ?? 0), decimals);
  const net = roundTo(quantity * netUnitPrice(line), decimals);
  return { gross, discount: roundTo(Math.min(gross, gross - net), decimals), net };
}

/** Below the minimum: a priced, non-free line whose effective unit price is under the item's minimum. */
export function isBelowMinimum(line: PricedLineValues & { minimumPrice?: number | null }, documentDiscountPercent: number | null | undefined): boolean {
  if (line.isFree || line.minimumPrice === null || line.minimumPrice === undefined || line.unitPrice === null) return false;
  return effectiveUnitPrice(line, documentDiscountPercent) < line.minimumPrice;
}

/** The manual discount a user gives on a line with the document's: 1 − (1 − line)(1 − document), in percent (checked against the role's limit). */
export function manualPercent(linePercent: number | null | undefined, documentPercent: number | null | undefined): number {
  return roundTo(100 * (1 - (1 - clampPercent(linePercent) / 100) * (1 - clampPercent(documentPercent) / 100)), 4);
}

/** The translation key of a line's price source (where its price came from). */
export function priceSourceKey(source: SalesPriceSource | null | undefined): string {
  return `sales.priceSource.${source ?? 'None'}`;
}

// ---- Exceptions and approvals ------------------------------------------------------------------

export type ExceptionKind = 'credit' | 'creditOverridden' | 'belowMinimum' | 'discount';

export interface DocumentException {
  kind: ExceptionKind;
  /** The translation key of the explanation. */
  messageKey: string;
  params: Record<string, string | number>;
}

/**
 * What a saved quotation, order or invoice carries that is not ordinary: the credit limit exceeded (sent for approval or passed with the
 * permission), lines below the minimum price, a manual discount above the role's limit. Each exception goes to its seeded approval rule.
 */
export function documentExceptions(doc: Pick<SalesDocumentDto, 'creditStatus' | 'belowMinimum' | 'discountAboveLimit' | 'maxManualDiscountPercent' | 'creditExposureBase' | 'creditLimitBase' | 'creditOverdueDays' | 'lines'>): DocumentException[] {
  const list: DocumentException[] = [];
  if (doc.creditStatus === 'ApprovalRequired') {
    list.push({ kind: 'credit', messageKey: 'sales.exceptions.credit', params: { exposure: doc.creditExposureBase ?? 0, limit: doc.creditLimitBase ?? 0, days: doc.creditOverdueDays } });
  } else if (doc.creditStatus === 'Overridden') {
    list.push({ kind: 'creditOverridden', messageKey: 'sales.exceptions.creditOverridden', params: { exposure: doc.creditExposureBase ?? 0, limit: doc.creditLimitBase ?? 0 } });
  }
  if (doc.belowMinimum) {
    list.push({ kind: 'belowMinimum', messageKey: 'sales.exceptions.belowMinimum', params: { count: doc.lines.filter((l) => l.belowMinimum).length } });
  }
  if (doc.discountAboveLimit) {
    list.push({ kind: 'discount', messageKey: 'sales.exceptions.discount', params: { percent: doc.maxManualDiscountPercent } });
  }
  return list;
}

/** The credit chip of an order or invoice: none before the check, then OK / approval / overridden. */
export function creditTone(status: CreditStatus | null | undefined): 'success' | 'warning' | 'attention' | null {
  switch (status) {
    case 'Ok':
      return 'success';
    case 'ApprovalRequired':
      return 'warning';
    case 'Overridden':
      return 'attention';
    default:
      return null;
  }
}

/** The figures of a refused credit check (`SA_CREDIT_LIMIT_EXCEEDED` details), for its message. */
export interface CreditRefusal {
  exposure: number | null;
  limit: number | null;
  available: number | null;
  days: number | null;
  maxDays: number | null;
}

export function creditRefusal(details: Record<string, unknown> | null | undefined): CreditRefusal {
  const n = (key: string) => (typeof details?.[key] === 'number' ? (details[key] as number) : null);
  return {
    exposure: n('exposure') ?? n('exposureBase'),
    limit: n('limit') ?? n('limitBase'),
    available: n('available') ?? n('availableBase'),
    days: n('days') ?? n('oldestOverdueDays'),
    maxDays: n('maxDays') ?? n('maxOverdueDays'),
  };
}

// ---- Orders and deliveries ---------------------------------------------------------------------

export type DeliveryState = 'none' | 'partial' | 'full' | 'closed';

/** How far an order line went: nothing delivered, part of it, all of it, or closed short. */
export function lineDeliveryState(progress: Pick<SalesOrderLineProgressDto, 'ordered' | 'delivered' | 'closed' | 'remainingToDeliver'> | null | undefined): DeliveryState {
  if (!progress) return 'none';
  if (progress.remainingToDeliver <= 0) return progress.closed > 0 && progress.delivered < progress.ordered ? 'closed' : 'full';
  return progress.delivered > 0 ? 'partial' : 'none';
}

/** The order's delivery state from its stock lines' progress. */
export function orderDeliveryState(lines: readonly { isStock: boolean; progress?: SalesOrderLineProgressDto | null }[]): DeliveryState {
  const states = lines.filter((l) => l.isStock && l.progress).map((l) => lineDeliveryState(l.progress));
  if (!states.length) return 'none';
  if (states.every((s) => s === 'full' || s === 'closed')) return states.some((s) => s === 'full') ? 'full' : 'closed';
  return states.some((s) => s !== 'none') ? 'partial' : 'none';
}

/** Up to what may still go into a delivery of an order line: ordered − delivered − closed (base units). */
export function remainingToDeliver(progress: Pick<SalesOrderLineProgressDto, 'remainingToDeliver'> | null | undefined): number {
  return Math.max(0, progress?.remainingToDeliver ?? 0);
}

// ---- Quotations ---------------------------------------------------------------------------------

export type QuotationState = 'draft' | 'open' | 'expiring' | 'expired' | 'accepted' | 'rejected' | 'superseded';

/** A quotation's state for its chip: answered (accepted or rejected), expired by its validity, expiring soon, open; superseded once revised. */
export function quotationState(
  doc: Pick<SalesDocumentDto, 'status' | 'validUntil' | 'response'>,
  today: string,
  alertDays = 3,
): QuotationState {
  if (doc.status === 'Cancelled') return 'superseded';
  if (doc.response) return doc.response.accepted ? 'accepted' : 'rejected';
  if (doc.status !== 'Posted') return 'draft';
  if (doc.validUntil && doc.validUntil < today) return 'expired';
  if (doc.validUntil && daysBetween(today, doc.validUntil) <= alertDays) return 'expiring';
  return 'open';
}

/** Whole days from `from` to `to` (ISO dates). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** `date` plus `days` (ISO). */
export function addDays(date: string, days: number): string {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days));
  return d.toISOString().slice(0, 10);
}

// ---- Collecting an invoice ---------------------------------------------------------------------

export interface CollectLink {
  url: string;
  queryParams: { partner: string; sourceType: string; sourceId: string };
}

/**
 * The Collect action of a posted customer invoice: the P7 receipt voucher prefilled for its open item. The partner ledger's source type of
 * an invoice's item is the invoice's own type key (`sa.invoice`, or `sa.posSale` for a POS sale), its source id the invoice's id. None for a
 * draft, a walk-in sale, a cancelled invoice or one with nothing left to collect.
 */
export function collectLink(doc: Pick<SalesDocumentDto, 'id' | 'typeKey' | 'status' | 'customerId' | 'remainingAmount'>): CollectLink | null {
  if (doc.status !== 'Posted' || !doc.customerId) return null;
  if (doc.remainingAmount !== null && doc.remainingAmount !== undefined && doc.remainingAmount <= 0) return null;
  return { url: SALES_LINKS.receiptNew, queryParams: { partner: doc.customerId, sourceType: doc.typeKey, sourceId: doc.id } };
}

/** Today in the user's time (ISO date). */
export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
