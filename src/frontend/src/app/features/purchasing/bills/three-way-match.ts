import type { BillDto, BillLineDto, MatchExceptionDto, OrderDto, OrderLineDto, PuPartnerItem, ReceiptDto, ReceiptLineDto } from '../../../core/api/api-purchasing.types';
import { roundTo } from '../../../core/i18n/format';

/** One bill line beside its order line and receipt line (SPEC §6: "المطابقة الثلاثية"). */
export interface MatchRow {
  lineId: string;
  lineNo: number;
  kind: BillLineDto['kind'];
  itemId: string | null;
  description: string | null;
  /** Ordered on the order line (null: no order, an expense line, or the order is not readable). */
  ordered: number | null;
  /** The order's price (undefined when the user may not see purchase prices). */
  orderPrice: number | null | undefined;
  /** Received on the receipt line (or, for a line billed before the goods came, on the order line so far). */
  received: number | null;
  billed: number;
  billPrice: number | null | undefined;
  exceptions: MatchExceptionDto[];
  /** `exception`: above a tolerance (the bill is held); `matched`; `na`: an expense line, nothing to match. */
  state: 'exception' | 'matched' | 'na';
}

function orderLine(orders: ReadonlyMap<string, OrderDto>, id: string | null): OrderLineDto | undefined {
  if (!id) return undefined;
  for (const order of orders.values()) {
    const found = order.lines.find((l) => l.id === id || l.rootLineId === id);
    if (found) return found;
  }
  return undefined;
}

function receiptLine(receipts: ReadonlyMap<string, ReceiptDto>, id: string | null): ReceiptLineDto | undefined {
  if (!id) return undefined;
  for (const receipt of receipts.values()) {
    const found = receipt.lines.find((l) => l.id === id);
    if (found) return found;
  }
  return undefined;
}

/**
 * The three-way match of a bill, per line: quantity and price on the order, the quantity received
 * and what the bill says, with the exceptions the server stored when it posted the bill. The
 * orders and receipts are those the user could read (a treasurer may see the bill only).
 */
export function matchRows(bill: Pick<BillDto, 'lines' | 'exceptions'>, orders: ReadonlyMap<string, OrderDto>, receipts: ReadonlyMap<string, ReceiptDto>): MatchRow[] {
  return bill.lines.map((line) => {
    const received = receiptLine(receipts, line.receiptLineId);
    const ordered = orderLine(orders, line.orderLineId ?? received?.orderLineId ?? null);
    const exceptions = bill.exceptions.filter((e) => e.billLineId === line.id);
    const has = (o: object | undefined, field: string) => !!o && Object.prototype.hasOwnProperty.call(o, field);
    return {
      lineId: line.id,
      lineNo: line.lineNo,
      kind: line.kind,
      itemId: line.itemId,
      description: line.description,
      ordered: ordered?.quantity ?? null,
      orderPrice: ordered ? (has(ordered, 'unitPrice') ? ordered.unitPrice : undefined) : null,
      received: received ? received.quantity : line.kind === 'Order' && ordered ? ordered.progress.received : null,
      billed: line.quantity,
      billPrice: has(line, 'unitPrice') ? line.unitPrice : undefined,
      exceptions,
      state: exceptions.length ? 'exception' : line.kind === 'Expense' ? 'na' : 'matched',
    };
  });
}

/** The orders and receipts a bill's lines point to (to read them for the match). */
export function sourcesOf(bill: Pick<BillDto, 'lines' | 'orderId'>): { orderIds: string[]; receiptIds: string[] } {
  const orderIds = new Set<string>();
  const receiptIds = new Set<string>();
  if (bill.orderId) orderIds.add(bill.orderId);
  for (const l of bill.lines) {
    if (l.orderId) orderIds.add(l.orderId);
    if (l.receiptId) receiptIds.add(l.receiptId);
  }
  return { orderIds: [...orderIds], receiptIds: [...receiptIds] };
}

/** What a posted bill owes and what was paid, from its open item in the vendor's subledger (vendor items are credits). */
export interface BillPayment {
  payable: number;
  paid: number;
  remaining: number;
  dueDate: string | null;
  onHold: boolean;
  state: 'unpaid' | 'partly' | 'paid';
}

export function billPayment(items: readonly PuPartnerItem[], decimals = 2): BillPayment | null {
  const invoice = items.filter((i) => i.kind === 'Invoice' && !i.reversalOfEntryId);
  if (!invoice.length) return null;
  const payable = roundTo(invoice.reduce((s, i) => s + Math.abs(i.amount), 0), decimals);
  const remaining = roundTo(invoice.reduce((s, i) => s + Math.abs(i.remaining), 0), decimals);
  const paid = roundTo(payable - remaining, decimals);
  const due = invoice.map((i) => i.dueDate).sort()[0] ?? null;
  return {
    payable,
    paid,
    remaining,
    dueDate: due,
    onHold: invoice.some((i) => !!i.onHold),
    state: remaining <= 0 ? 'paid' : paid > 0 ? 'partly' : 'unpaid',
  };
}
