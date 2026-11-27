import type {
  CountItem,
  EReceiptItem,
  OverrideItem,
  PosCashDirection,
  ReturnLineItem,
  SyncItem,
  TenderItem,
} from '../../../../core/api/api-pos.types';
import type { TillPricedSale } from '../engine/sale-pricing';
import type { CartBuyer, CartCustomer, OverrideGrant } from './cart';

/**
 * The sync items the till makes (ADR 0015 §5.3), built exactly as the integration tests' `Till` driver builds them
 * (IntegrationTests/PosFixtures.cs `Open`, `Sale`, `Return`, `Cash`, `Close`, `Customer`): the client id is the document's id, `createdAt`
 * the till's corrected clock, `sequence` the device's own order, `offline` whether the server could be reached when it was made.
 */
export interface ItemStamp {
  clientId: string;
  createdAt: string;
  sequence: number;
  offline: boolean;
}

function base(kind: SyncItem['kind'], stamp: ItemStamp): SyncItem {
  return { kind, clientId: stamp.clientId, createdAt: stamp.createdAt, sequence: stamp.sequence, offline: stamp.offline };
}

/** `{supervisorId, pin}` of a grant (the PIN travels only inside the item, ADR 0015 §6). */
export function overrideItem(grant: OverrideGrant | null | undefined): OverrideItem | null {
  return grant ? { supervisorId: grant.supervisorId, pin: grant.pin } : null;
}

export interface ShiftOpenInput {
  number: string;
  openingFloat: number;
  /** The cashier's user id (PosFixtures leaves it null: the syncing user; the till names who works it). */
  cashierId: string | null;
  notes?: string | null;
}

/** `ShiftOpen`: the client id becomes the shift's id. */
export function shiftOpenItem(stamp: ItemStamp, input: ShiftOpenInput): SyncItem {
  return {
    ...base('ShiftOpen', stamp),
    shiftOpen: { number: input.number, openingFloat: input.openingFloat, cashierId: input.cashierId, notes: blank(input.notes) },
  };
}

export interface CashMovementInput {
  shiftId: string;
  number: string;
  direction: Exclude<PosCashDirection, null>;
  reasonId: string;
  amount: number;
  date: string;
  notes?: string | null;
  override?: OverrideGrant | null;
}

/** `CashMovement`: cash in or out with its reason. */
export function cashMovementItem(stamp: ItemStamp, input: CashMovementInput): SyncItem {
  return {
    ...base('CashMovement', stamp),
    cashMovement: {
      shiftId: input.shiftId,
      number: input.number,
      direction: input.direction,
      reasonId: input.reasonId,
      amount: input.amount,
      date: input.date,
      notes: blank(input.notes),
      override: overrideItem(input.override),
    },
  };
}

export interface ShiftCloseInput {
  shiftId: string;
  counts: readonly CountItem[];
  receiptIds: readonly string[];
  cashMovementIds: readonly string[];
  voidedReceipts?: number;
  voidedAmount?: number;
  notes?: string | null;
}

/** `ShiftClose`: the counts per tender (cash required) and the ids of every receipt and cash movement the till made in the shift. */
export function shiftCloseItem(stamp: ItemStamp, input: ShiftCloseInput): SyncItem {
  return {
    ...base('ShiftClose', stamp),
    shiftClose: {
      shiftId: input.shiftId,
      counts: input.counts.map((c) => ({ methodKey: c.methodKey, counted: c.counted })),
      receiptIds: [...input.receiptIds],
      cashMovementIds: [...input.cashMovementIds],
      voidedReceipts: input.voidedReceipts ?? 0,
      voidedAmount: input.voidedAmount ?? 0,
      notes: blank(input.notes),
    },
  };
}

/** `Customer`: a customer created at the till offline; its client id is the customer's id (a sale names it). */
export function customerItem(stamp: ItemStamp, name: string, mobile: string | null): SyncItem {
  return { ...base('Customer', stamp), customer: { name: name.trim(), mobile: blank(mobile) } };
}

export interface SaleInput {
  shiftId: string;
  number: string;
  /** The business date in the company's time zone. */
  date: string;
  priced: TillPricedSale;
  /** What the customer handed over, per tender (the server takes the change off the cash, `PosTender.Settle`). */
  tenders: readonly TenderItem[];
  documentDiscountPercent?: number | null;
  customer?: CartCustomer | null;
  buyer?: CartBuyer | null;
  override?: OverrideGrant | null;
  voidedLines?: number;
  voidedAmount?: number;
  notes?: string | null;
  eReceipt?: EReceiptItem | null;
}

/** `Sale`: the lines as priced by the till, its payable as the total, the tenders, the customer or the walk-in buyer. */
export function saleItem(stamp: ItemStamp, input: SaleInput): SyncItem {
  const discount = input.documentDiscountPercent != null && input.documentDiscountPercent > 0 ? input.documentDiscountPercent : null;
  return {
    ...base('Sale', stamp),
    sale: {
      shiftId: input.shiftId,
      number: input.number,
      date: input.date,
      lines: input.priced.lines.map((l) => ({ ...l })),
      tenders: input.tenders.map((t) => ({ methodKey: t.methodKey, amount: t.amount, reference: blank(t.reference) })),
      total: input.priced.total,
      pricesIncludeTax: input.priced.pricesIncludeTax,
      documentDiscountPercent: discount,
      customerId: input.customer?.id ?? null,
      customerMobile: input.customer?.mobile ?? null,
      buyerName: input.customer ? null : blank(input.buyer?.name),
      buyerTaxNumber: input.customer ? (input.customer.taxNumber ?? null) : blank(input.buyer?.nationalId),
      override: overrideItem(input.override),
      voidedLines: input.voidedLines ?? 0,
      voidedAmount: input.voidedAmount ?? 0,
      notes: blank(input.notes),
      eReceipt: input.eReceipt ?? null,
    },
  };
}

export interface ReturnInput {
  shiftId: string;
  number: string;
  date: string;
  originalReceiptId: string;
  /** By the sale's line numbers (1-based positions of its lines, known to the till even for a sale it has not synced). */
  lines: readonly ReturnLineItem[];
  refunds: readonly TenderItem[];
  total: number;
  reason?: string | null;
  override?: OverrideGrant | null;
  eReceipt?: EReceiptItem | null;
}

/** `Return`: a return linked to its receipt, refunded per tender. */
export function returnItem(stamp: ItemStamp, input: ReturnInput): SyncItem {
  return {
    ...base('Return', stamp),
    return: {
      shiftId: input.shiftId,
      number: input.number,
      date: input.date,
      originalReceiptId: input.originalReceiptId,
      lines: input.lines.map((l) => ({ lineNo: l.lineNo, quantity: l.quantity })),
      refunds: input.refunds.map((t) => ({ methodKey: t.methodKey, amount: t.amount, reference: blank(t.reference) })),
      total: input.total,
      reason: blank(input.reason),
      override: overrideItem(input.override),
      eReceipt: input.eReceipt ?? null,
    },
  };
}

function blank(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}
