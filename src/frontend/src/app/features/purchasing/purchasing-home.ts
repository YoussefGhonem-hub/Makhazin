import type { HoldRow, OpenOrderRow } from '../../core/api/api-purchasing.types';
import { PU_TYPES } from './purchasing.access';

/** One line of the hub's "needs attention" list. */
export interface AttentionItem {
  key: string;
  kind: 'late' | 'hold';
  number: string;
  vendor: string;
  item?: string;
  days?: number;
  reason?: string;
  route: string[];
}

/**
 * What needs attention first: bills on payment hold (oldest hold first), then late order lines
 * (most days late first, one line per order), at most `limit` of them.
 */
export function attentionItems(
  late: readonly OpenOrderRow[],
  holds: readonly HoldRow[],
  itemName: (id: string) => string,
  limit = 8,
  vendorName: (id: string) => string = () => '',
): AttentionItem[] {
  const held: AttentionItem[] = [...holds]
    .filter((h) => h.status === 'Active')
    .sort((a, b) => a.placedAt.localeCompare(b.placedAt))
    .map((h) => ({ key: `h-${h.billId}`, kind: 'hold', number: h.number, vendor: vendorName(h.vendorId) || h.vendorName, reason: h.reason, route: [PU_TYPES.bill.route, h.billId] }));
  const seen = new Set<string>();
  const lateOrders: AttentionItem[] = [];
  for (const row of [...late].filter((r) => r.daysLate > 0).sort((a, b) => b.daysLate - a.daysLate)) {
    if (seen.has(row.orderId)) continue;
    seen.add(row.orderId);
    lateOrders.push({
      key: `l-${row.orderId}`,
      kind: 'late',
      number: row.number,
      vendor: vendorName(row.vendorId) || row.vendorName,
      item: row.itemId ? itemName(row.itemId) : (row.description ?? ''),
      days: row.daysLate,
      route: [PU_TYPES.order.route, row.orderId],
    });
  }
  return [...held, ...lateOrders].slice(0, limit);
}
