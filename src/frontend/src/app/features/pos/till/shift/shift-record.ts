import type {
  CountItem,
  PaymentMethodDto,
  PosCashDirection,
  ShiftCloseResultData,
  ShiftTotals,
  SnapshotShift,
} from '../../../../core/api/api-pos.types';
import { summarizeShift } from '../engine/pos-rules';
import { receiptFacts, type TillReceiptRecord } from '../receipt/receipt-record';

/**
 * The till's current shift (ADR 0015 §4), kept in the till database (`meta.shift`) so a reload carries on: its number, float and
 * cashier, the ids of every receipt and cash movement it made (the close names them all), its cash movements (for the local count), and
 * its close once asked.
 */
export interface TillShiftMovement {
  id: string;
  number: string;
  direction: Exclude<PosCashDirection, null>;
  reasonId: string;
  amount: number;
  at: string;
  offline: boolean;
}

export type TillShiftStatus = 'open' | 'closing' | 'closed';

export interface TillShiftClose {
  clientId: string;
  at: string;
  counts: CountItem[];
  notes: string | null;
  /** The server's answer (Accepted, or Pending with the items it still waits for). */
  result: ShiftCloseResultData | null;
  /** The local figures at the close (the Z report until the server's comes). */
  totals: ShiftTotals;
}

export interface TillShiftRecord {
  id: string;
  number: string;
  openedAt: string;
  openingFloat: number;
  cashierId: string;
  cashierName: string;
  status: TillShiftStatus;
  /** Taken from the server's open shift (a reinstall): the receipts made before are not on this device. */
  resumed: boolean;
  receiptIds: string[];
  movements: TillShiftMovement[];
  voidedReceipts: number;
  voidedAmount: number;
  close: TillShiftClose | null;
}

/** A shift opened at this till. */
export function openedShift(input: { id: string; number: string; openedAt: string; openingFloat: number; cashierId: string; cashierName: string }): TillShiftRecord {
  return { ...input, status: 'open', resumed: false, receiptIds: [], movements: [], voidedReceipts: 0, voidedAmount: 0, close: null };
}

/** The server's open shift of the device (a reinstall, another browser profile): carried on. */
export function resumedShift(open: SnapshotShift, cashierName: string): TillShiftRecord {
  return {
    id: open.id,
    number: open.number,
    openedAt: open.openedAt,
    openingFloat: open.openingFloat,
    cashierId: open.cashierId,
    cashierName,
    status: open.status === 'Closing' ? 'closing' : 'open',
    resumed: true,
    receiptIds: [],
    movements: [],
    voidedReceipts: 0,
    voidedAmount: 0,
    close: null,
  };
}

/**
 * What to do with the stored shift and the snapshot's `openShift` at start: keep the local one (it is the till's own, maybe not synced
 * yet), resume the server's when there is none here (or the local one is closed), or nothing.
 */
export function reconcileShift(local: TillShiftRecord | null, server: SnapshotShift | null | undefined): 'keep' | 'resume' | 'none' {
  if (local && local.status !== 'closed') return 'keep';
  if (server && server.id !== local?.id) return 'resume';
  return local ? 'keep' : 'none';
}

/** The terminal's methods as the shift summary takes them. */
export function shiftMethods(methods: readonly PaymentMethodDto[]) {
  return methods.map((m) => ({ methodKey: m.key, kind: m.kind, nameAr: m.nameAr, nameEn: m.nameEn }));
}

/**
 * The shift's X (open) or Z (closed) figures from this till's own receipts and cash movements (`ShiftSummary.Aggregate`, the same rule
 * the server's report runs): the expected cash and the variance of a count.
 */
export function localTotals(
  shift: TillShiftRecord,
  receipts: readonly TillReceiptRecord[],
  methods: readonly PaymentMethodDto[],
  counts?: readonly CountItem[] | null,
): ShiftTotals {
  const ids = new Set(shift.receiptIds);
  const own = receipts.filter((r) => r.shiftId === shift.id && ids.has(r.id));
  return summarizeShift(
    shift.openingFloat,
    shiftMethods(methods),
    own.map(receiptFacts),
    shift.movements.map((m) => ({ direction: m.direction, amount: m.amount })),
    counts ?? null,
    shift.voidedReceipts,
    shift.voidedAmount,
  );
}

/** The expected amount of a tender in the figures (0 when the method is not there). */
export function expectedOf(totals: ShiftTotals, methodKey: string): number {
  return totals.methods.find((m) => m.methodKey === methodKey)?.expected ?? 0;
}
