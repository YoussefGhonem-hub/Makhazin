/**
 * The till's pure rules: a port of the server's Pos.Contracts/PosRules.cs (ADR 0015 §0) — split tender and change (`PosTender`), the
 * cash count (`PosCash`), the device number series (`DeviceNumbering`), the sync order (`SyncOrdering`), the classification of a
 * refused item (`SyncConflicts`) and the X/Z shift figures (`ShiftSummary`) — so a receipt, a count and a sync order come out the same
 * on both sides. (`PosScale.Line` is in `scale.ts`.)
 */
import type {
  PosCashDirection,
  PosItemStatus,
  PosPaymentKind,
  PosReceiptKind,
  PosSyncKind,
  ShiftTotals,
  SyncItem,
} from '../../../../core/api/api-pos.types';
import { add, sub, sum } from './decimal';

// ------------------------------------------------------------------------------------------------
// Error codes (PosErrorCodes) the rules use
// ------------------------------------------------------------------------------------------------

/** The `PosErrorCodes` the sync classification lists. */
export const PosErrorCodes = {
  TerminalNotFound: 'POS_TERMINAL_NOT_FOUND',
  TerminalInactive: 'POS_TERMINAL_INACTIVE',
  CashReasonNotFound: 'POS_CASH_REASON_NOT_FOUND',
  DeviceRequired: 'POS_DEVICE_REQUIRED',
  DeviceNotFound: 'POS_DEVICE_NOT_FOUND',
  DeviceKeyInvalid: 'POS_DEVICE_KEY_INVALID',
  DeviceRevoked: 'POS_DEVICE_REVOKED',
  TrustedDeviceRequired: 'POS_TRUSTED_DEVICE_REQUIRED',
  Malformed: 'POS_MALFORMED',
  ClientIdConflict: 'POS_CLIENT_ID_CONFLICT',
  BatchTooLarge: 'POS_BATCH_TOO_LARGE',
  ShiftNotFound: 'POS_SHIFT_NOT_FOUND',
  ShiftDeviceMismatch: 'POS_SHIFT_DEVICE_MISMATCH',
  NumberInvalid: 'POS_NUMBER_INVALID',
  PaymentMethodUnknown: 'POS_PAYMENT_METHOD_UNKNOWN',
  ReceiptNotFound: 'POS_RECEIPT_NOT_FOUND',
  LineNotFound: 'POS_LINE_NOT_FOUND',
  ShiftAlreadyOpen: 'POS_SHIFT_ALREADY_OPEN',
  ShiftNotOpen: 'POS_SHIFT_NOT_OPEN',
  TerminalShiftOpen: 'POS_TERMINAL_SHIFT_OPEN',
  ShiftClosed: 'POS_SHIFT_CLOSED',
  DiscountAboveLimit: 'POS_DISCOUNT_ABOVE_LIMIT',
  ReturnNotAllowed: 'POS_RETURN_NOT_ALLOWED',
  CashPayoutLimit: 'POS_CASH_PAYOUT_LIMIT',
  OverrideInvalid: 'POS_OVERRIDE_INVALID',
  TenderInvalid: 'POS_TENDER_INVALID',
  EReceiptRequired: 'POS_ERECEIPT_REQUIRED',
  EReceiptInvalid: 'POS_ERECEIPT_INVALID',
  EReceiptUuidMismatch: 'POS_ERECEIPT_UUID_MISMATCH',
  EReceiptChainBroken: 'POS_ERECEIPT_CHAIN_BROKEN',
  EReceiptTotalsMismatch: 'POS_ERECEIPT_TOTALS_MISMATCH',
} as const;

// ------------------------------------------------------------------------------------------------
// PosTender: split tender and change
// ------------------------------------------------------------------------------------------------

/** `TenderInput`: one tender the cashier took (a key of the terminal's payment methods) and the amount handed over. */
export interface TenderInput {
  methodKey: string;
  kind: PosPaymentKind;
  amount: number;
}

/** `TenderLine`: a tender settled against the sale; `applied` is what pays the sale (the cash after the change). */
export interface TenderLine {
  methodKey: string;
  kind: PosPaymentKind;
  tendered: number;
  applied: number;
}

/** Why `PosTender.Settle` refused the tenders (`TenderResult.Reason`). */
export type TenderFailure = 'negativeDue' | 'nonPositiveTender' | 'nonCashAboveDue' | 'short';

/** `TenderResult`: `error` is null when valid, else `POS_TENDER_INVALID` with `reason`. */
export interface TenderResult {
  lines: TenderLine[];
  due: number;
  tendered: number;
  applied: number;
  change: number;
  error: string | null;
  reason: TenderFailure | null;
  isValid: boolean;
}

/**
 * `PosTender.Settle`: every tender is positive; card and other tenders together never exceed what is due (no change on a card); a
 * walk-in sale is paid in full (`requireFull`); the change is tendered − due and comes out of the cash tenders, the last one first.
 */
export function settleTender(due: number, tenders: readonly TenderInput[], requireFull = true): TenderResult {
  const fail = (reason: TenderFailure): TenderResult => ({
    lines: [],
    due,
    tendered: sum(tenders.map((t) => t.amount)),
    applied: 0,
    change: 0,
    error: PosErrorCodes.TenderInvalid,
    reason,
    isValid: false,
  });

  if (due < 0) return fail('negativeDue');
  if (tenders.some((t) => t.amount <= 0)) return fail('nonPositiveTender');
  const tendered = sum(tenders.map((t) => t.amount));
  if (sum(tenders.filter((t) => t.kind !== 'Cash').map((t) => t.amount)) > due) return fail('nonCashAboveDue');
  if (requireFull && tendered < due) return fail('short');

  const change = Math.max(0, sub(tendered, due));
  const lines: TenderLine[] = tenders.map((t) => ({ methodKey: t.methodKey, kind: t.kind, tendered: t.amount, applied: t.amount }));
  let left = change;
  for (let i = lines.length - 1; i >= 0 && left > 0; i--) {
    if (lines[i].kind !== 'Cash') continue;
    const take = Math.min(left, lines[i].applied);
    lines[i] = { ...lines[i], applied: sub(lines[i].applied, take) };
    left = sub(left, take);
  }
  return { lines, due, tendered, applied: sum(lines.map((l) => l.applied)), change, error: null, reason: null, isValid: true };
}

// ------------------------------------------------------------------------------------------------
// PosCash: the cash count of a shift
// ------------------------------------------------------------------------------------------------

/** `PosCash.Expected`: float + cash sales − cash refunds + cash in − cash out. */
export function expectedCash(openingFloat: number, cashSales: number, cashRefunds: number, cashIn: number, cashOut: number): number {
  return sum([openingFloat, cashSales, -cashRefunds, cashIn, -cashOut]);
}

/** `PosCash.Variance`: counted − expected (negative is short, positive is over). */
export function cashVariance(counted: number, expected: number): number {
  return sub(counted, expected);
}

/** `PosCash.Outcome`. */
export function cashOutcome(variance: number): 'short' | 'over' | 'balanced' {
  return variance < 0 ? 'short' : variance > 0 ? 'over' : 'balanced';
}

// ------------------------------------------------------------------------------------------------
// DeviceNumbering: the number series of a device
// ------------------------------------------------------------------------------------------------

/** `PosNumberKind`: receipts (sales and returns share one series), shifts and cash movements. */
export type PosNumberKind = 'Receipt' | 'Shift' | 'CashMovement';

/** `DeviceNumbering.MaxTerminalCode`. */
export const MAX_TERMINAL_CODE = 10;

/** `DeviceNumbering.IsValidTerminalCode`: 1–10 upper-case ASCII letters and digits. */
export function isValidTerminalCode(code: string | null | undefined): boolean {
  return code != null && code.trim() !== '' && code.length <= MAX_TERMINAL_CODE && /^[A-Z0-9]+$/.test(code);
}

function padded(sequence: number, width: number): string {
  const digits = String(Math.abs(Math.trunc(sequence))).padStart(width, '0');
  return sequence < 0 ? `-${digits}` : digits;
}

/** `DeviceNumbering.Prefix`: the terminal's code and the device's sequence on it (`T01-02`). */
export function devicePrefix(terminalCode: string, deviceSequence: number): string {
  return `${terminalCode.trim().toUpperCase()}-${padded(deviceSequence, 2)}`;
}

/** `DeviceNumbering.Format`: `T01-02-000123` (receipt), `T01-02-S0007` (shift), `T01-02-C0003` (cash movement). */
export function formatNumber(prefix: string, kind: PosNumberKind, sequence: number): string {
  switch (kind) {
    case 'Receipt':
      return `${prefix}-${padded(sequence, 6)}`;
    case 'Shift':
      return `${prefix}-S${padded(sequence, 4)}`;
    default:
      return `${prefix}-C${padded(sequence, 4)}`;
  }
}

/** `DeviceNumbering.TryParse`: a number read back into its prefix, kind and sequence; null for anything else. */
export function parseNumber(number: string | null | undefined): { prefix: string; kind: PosNumberKind; sequence: number } | null {
  if (number == null || number.trim() === '') return null;
  const at = number.lastIndexOf('-');
  if (at <= 0 || at === number.length - 1) return null;
  const tail = number.substring(at + 1);
  const kind: PosNumberKind = tail[0] === 'S' ? 'Shift' : tail[0] === 'C' ? 'CashMovement' : 'Receipt';
  const digits = kind === 'Receipt' ? tail : tail.substring(1);
  if (digits.length === 0 || !/^[0-9]+$/.test(digits)) return null;
  const sequence = Number(digits);
  if (!Number.isSafeInteger(sequence) || sequence <= 0) return null;
  const prefix = number.substring(0, at);
  return formatNumber(prefix, kind, sequence) === number ? { prefix, kind, sequence } : null;
}

/** `DeviceNumbering.Belongs`: the sequence when the number is of the device's series of `kind`, else null. */
export function belongsTo(number: string | null | undefined, prefix: string, kind: PosNumberKind): number | null {
  const parsed = parseNumber(number);
  return parsed && parsed.prefix === prefix && parsed.kind === kind ? parsed.sequence : null;
}

/** `DeviceNumbering.Gaps`: the sequences missing below the highest one used (numbered but never synced), at most `max`. */
export function numberGaps(used: Iterable<number>, max = 200): number[] {
  const set = new Set(used);
  if (set.size === 0) return [];
  let highest = -Infinity;
  for (const n of set) highest = Math.max(highest, n);
  const gaps: number[] = [];
  for (let n = 1; n < highest && gaps.length < max; n++) {
    if (!set.has(n)) gaps.push(n);
  }
  return gaps;
}

// ------------------------------------------------------------------------------------------------
// SyncOrdering and SyncConflicts
// ------------------------------------------------------------------------------------------------

/** `SyncItemRef`: one item of a sync batch as the ordering sees it. */
export interface SyncItemRef {
  index: number;
  kind: PosSyncKind;
  shiftId: string | null;
  /** ISO 8601 date-time with offset (C# `DateTimeOffset`). */
  createdAt: string;
  sequence: number;
}

/** `SyncOrdering.Rank`: customers, shift open, sales, returns, cash movements, shift close. */
export function syncRank(kind: PosSyncKind): number {
  switch (kind) {
    case 'Customer':
      return 0;
    case 'ShiftOpen':
      return 1;
    case 'Sale':
      return 2;
    case 'Return':
      return 3;
    case 'CashMovement':
      return 4;
    default:
      return 5;
  }
}

/** The shift an item belongs to, as the server's `Sync.ShiftOf` reads it. */
export function shiftOf(item: SyncItem): string | null {
  switch (item.kind) {
    case 'ShiftOpen':
      return item.clientId;
    case 'Sale':
      return item.sale?.shiftId ?? null;
    case 'Return':
      return item.return?.shiftId ?? null;
    case 'CashMovement':
      return item.cashMovement?.shiftId ?? null;
    case 'ShiftClose':
      return item.shiftClose?.shiftId ?? null;
    default:
      return null;
  }
}

/** A `DateTimeOffset` as a comparable instant: [epoch milliseconds, the 100 ns ticks within the millisecond]. */
function instant(text: string): readonly [number, number] {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(text.trim());
  if (!m) return [Date.parse(text), 0];
  const fraction = (m[2] ?? '').padEnd(7, '0').substring(0, 7);
  const zone = m[3] == null || m[3].toUpperCase() === 'Z' ? 'Z' : m[3].includes(':') ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  return [Date.parse(`${m[1]}${zone}`) + Number(fraction.substring(0, 3)), Number(fraction.substring(3))];
}

function compareInstants(a: string, b: string): number {
  const x = instant(a);
  const y = instant(b);
  return x[0] - y[0] || x[1] - y[1];
}

function minBy<T>(items: readonly T[], compare: (a: T, b: T) => number): T {
  return items.reduce((best, item) => (compare(item, best) < 0 ? item : best));
}

/**
 * `SyncOrdering.Order`: the order a batch is processed in — customers first; then shift by shift in the order the shifts were opened
 * (the shift-open item's time, else the earliest item of the shift); inside a shift its open, sales, returns, cash movements, then its
 * close; ties by the device's sequence, the time, then the position. Returns the items' `index` values in that order.
 */
export function orderSyncRefs(items: readonly SyncItemRef[]): number[] {
  const byItem = (a: SyncItemRef, b: SyncItemRef): number => a.sequence - b.sequence || compareInstants(a.createdAt, b.createdAt) || a.index - b.index;
  const customers = items.filter((i) => i.kind === 'Customer').sort(byItem);

  const groups = new Map<string | null, SyncItemRef[]>();
  for (const item of items.filter((i) => i.kind !== 'Customer')) {
    const group = groups.get(item.shiftId);
    if (group) group.push(item);
    else groups.set(item.shiftId, [item]);
  }
  const opened = (g: SyncItemRef[]): string =>
    g.find((i) => i.kind === 'ShiftOpen')?.createdAt ?? minBy(g, (a, b) => compareInstants(a.createdAt, b.createdAt)).createdAt;
  const shifts = [...groups.values()]
    .map((g) => ({
      g,
      opened: opened(g),
      sequence: g.reduce((m, i) => Math.min(m, i.sequence), Infinity),
      index: g.reduce((m, i) => Math.min(m, i.index), Infinity),
    }))
    .sort((a, b) => compareInstants(a.opened, b.opened) || a.sequence - b.sequence || a.index - b.index)
    .flatMap(({ g }) => [...g].sort((a, b) => syncRank(a.kind) - syncRank(b.kind) || byItem(a, b)));

  return [...customers, ...shifts].map((i) => i.index);
}

/** `SyncOrdering.Order` over the till's queued items (their positions, with the shift each belongs to). */
export function syncOrder(items: readonly SyncItem[]): number[] {
  return orderSyncRefs(
    items.map((item, index) => ({ index, kind: item.kind, shiftId: shiftOf(item), createdAt: item.createdAt, sequence: item.sequence })),
  );
}

/** `SyncConflicts.Structural`: codes that mean the item cannot exist on the server's books (rejected, never retried unchanged). */
export const STRUCTURAL_CODES: ReadonlySet<string> = new Set([
  PosErrorCodes.DeviceRequired,
  PosErrorCodes.DeviceNotFound,
  PosErrorCodes.DeviceKeyInvalid,
  PosErrorCodes.DeviceRevoked,
  PosErrorCodes.TrustedDeviceRequired,
  PosErrorCodes.Malformed,
  PosErrorCodes.ClientIdConflict,
  PosErrorCodes.BatchTooLarge,
  PosErrorCodes.ShiftNotFound,
  PosErrorCodes.ShiftDeviceMismatch,
  PosErrorCodes.NumberInvalid,
  PosErrorCodes.PaymentMethodUnknown,
  PosErrorCodes.ReceiptNotFound,
  PosErrorCodes.LineNotFound,
  PosErrorCodes.ShiftAlreadyOpen,
  PosErrorCodes.ShiftNotOpen,
  PosErrorCodes.CashReasonNotFound,
  PosErrorCodes.TerminalNotFound,
  'VALIDATION_FAILED',
  'TENANT_REQUIRED',
  'NOT_FOUND',
  'SA_CLIENT_ID_CONFLICT',
  'SA_RETURN_EXCEEDS_INVOICED',
  'SA_NOT_RETURNABLE',
  'SA_LINE_NOT_FOUND',
  'SA_ITEM_NOT_FOUND',
  'SA_UNIT_NOT_ALLOWED',
  'SA_LINES_REQUIRED',
  'SA_INVALID_DISCOUNT',
  'SA_INVALID_PRICE',
]);

/** `SyncConflicts.BusinessRules`: codes that refuse an online item (the till fixes it) and never an offline one. */
export const BUSINESS_RULE_CODES: ReadonlySet<string> = new Set([
  PosErrorCodes.TerminalShiftOpen,
  PosErrorCodes.ShiftClosed,
  PosErrorCodes.DiscountAboveLimit,
  PosErrorCodes.ReturnNotAllowed,
  PosErrorCodes.CashPayoutLimit,
  PosErrorCodes.OverrideInvalid,
  PosErrorCodes.TenderInvalid,
  PosErrorCodes.TerminalInactive,
  'PERMISSION_DENIED',
  'INV_NEGATIVE_STOCK',
  'SA_CREDIT_LIMIT_EXCEEDED',
  'SA_ITEM_BLOCKED',
  'SA_CUSTOMER_INACTIVE',
  'SA_WALK_IN_MUST_PAY',
  'SA_PAYMENTS_EXCEED_TOTAL',
  PosErrorCodes.EReceiptRequired,
  PosErrorCodes.EReceiptInvalid,
  PosErrorCodes.EReceiptUuidMismatch,
  PosErrorCodes.EReceiptChainBroken,
  PosErrorCodes.EReceiptTotalsMismatch,
]);

/** `SyncConflicts.Classify`: structural → Rejected; a business rule → Refused online, Failed offline; anything else → Failed. */
export function classifySyncCode(code: string, offline: boolean): PosItemStatus {
  if (STRUCTURAL_CODES.has(code)) return 'Rejected';
  if (BUSINESS_RULE_CODES.has(code) && !offline) return 'Refused';
  return 'Failed';
}

// ------------------------------------------------------------------------------------------------
// ShiftSummary: the X (during the shift) and Z (at its close) figures
// ------------------------------------------------------------------------------------------------

/** `ShiftMethodInfo`: a payment method of the terminal. */
export interface ShiftMethodInfo {
  methodKey: string;
  kind: PosPaymentKind;
  nameAr?: string;
  nameEn?: string;
}

/** `ShiftPaymentFacts`: applied (after the change) for a sale, refunded for a return. */
export interface ShiftPaymentFacts {
  methodKey: string;
  amount: number;
}

/** `ShiftTaxFacts`. */
export interface ShiftTaxFacts {
  code: string;
  rate: number;
  baseAmount: number;
  taxAmount: number;
}

/** `ShiftItemFacts`. */
export interface ShiftItemFacts {
  itemId: string;
  baseQuantity: number;
  netAmount: number;
}

/** `ShiftReceiptFacts`: `discount` holds the rule and manual discounts of the receipt, `manualDiscount` the manual part. */
export interface ShiftReceiptFacts {
  kind: PosReceiptKind;
  gross: number;
  discount: number;
  manualDiscount: number;
  net: number;
  tax: number;
  total: number;
  payments: readonly ShiftPaymentFacts[];
  taxes: readonly ShiftTaxFacts[];
  items: readonly ShiftItemFacts[];
  overridden?: boolean;
  voidedLines?: number;
  voidedAmount?: number;
  flags?: readonly string[] | null;
}

/** `ShiftCashFacts`. */
export interface ShiftCashFacts {
  direction: Exclude<PosCashDirection, null>;
  amount: number;
}

/** `ShiftCountFacts`. */
export interface ShiftCountFacts {
  methodKey: string;
  counted: number;
}

type ShiftMethodTotals = ShiftTotals['methods'][number];
type ShiftTaxTotals = ShiftTotals['taxes'][number];
type ShiftItemTotals = ShiftTotals['topItems'][number];

/** C# `Guid` order: the lower-case text compared ordinally is the same order as `Guid.CompareTo`. */
function compareGuids(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * `ShiftSummary.Aggregate`: the X or Z figures of a shift. Methods are the terminal's (the float, cash in and cash out go to the first
 * cash method; a tender of a method the terminal lost is added as Other); a method with no count has no variance; top items are the
 * most sold by net amount.
 */
export function summarizeShift(
  openingFloat: number,
  methods: readonly ShiftMethodInfo[],
  receipts: readonly ShiftReceiptFacts[],
  cash: readonly ShiftCashFacts[],
  counts?: readonly ShiftCountFacts[] | null,
  voidedReceipts = 0,
  voidedReceiptsAmount = 0,
  topItems = 10,
): ShiftTotals {
  const sales = receipts.filter((r) => r.kind === 'Sale');
  const returns = receipts.filter((r) => r.kind === 'Return');
  const cashIn = sum(cash.filter((c) => c.direction === 'In').map((c) => c.amount));
  const cashOut = sum(cash.filter((c) => c.direction === 'Out').map((c) => c.amount));
  const cashKey = methods.find((m) => m.kind === 'Cash')?.methodKey;
  const known = new Set(methods.map((m) => m.methodKey));
  const lost = [...new Set(receipts.flatMap((r) => r.payments).map((p) => p.methodKey).filter((k) => !known.has(k)))];
  const all: ShiftMethodInfo[] = [...methods, ...lost.map((k) => ({ methodKey: k, kind: 'Other' as const, nameAr: k, nameEn: k }))];

  const paidBy = (list: readonly ShiftReceiptFacts[], key: string): number =>
    sum(list.flatMap((r) => r.payments).filter((p) => p.methodKey === key).map((p) => p.amount));
  const methodTotals: ShiftMethodTotals[] = all.map((m) => {
    const isCash = m.methodKey === cashKey;
    const paid = paidBy(sales, m.methodKey);
    const refunded = paidBy(returns, m.methodKey);
    const opening = isCash ? openingFloat : 0;
    const inflow = isCash ? cashIn : 0;
    const outflow = isCash ? cashOut : 0;
    const expected = expectedCash(opening, paid, refunded, inflow, outflow);
    const counted = counts?.find((c) => c.methodKey === m.methodKey)?.counted ?? null;
    return {
      methodKey: m.methodKey,
      kind: m.kind,
      nameAr: m.nameAr ?? '',
      nameEn: m.nameEn ?? '',
      float: opening,
      sales: paid,
      refunds: refunded,
      cashIn: inflow,
      cashOut: outflow,
      expected,
      counted,
      variance: counted === null ? null : cashVariance(counted, expected),
    };
  });

  const taxGroups = new Map<string, { code: string; rate: number; facts: { kind: PosReceiptKind; tax: ShiftTaxFacts }[] }>();
  for (const r of receipts) {
    for (const tax of r.taxes) {
      const key = JSON.stringify([tax.code, tax.rate]);
      const group = taxGroups.get(key) ?? { code: tax.code, rate: tax.rate, facts: [] };
      group.facts.push({ kind: r.kind, tax });
      taxGroups.set(key, group);
    }
  }
  const taxes: ShiftTaxTotals[] = [...taxGroups.values()]
    .map((g) => {
      const of = (kind: PosReceiptKind, pick: (t: ShiftTaxFacts) => number): number => sum(g.facts.filter((x) => x.kind === kind).map((x) => pick(x.tax)));
      const salesTax = of('Sale', (t) => t.taxAmount);
      const returnsTax = of('Return', (t) => t.taxAmount);
      return {
        code: g.code,
        rate: g.rate,
        salesBase: of('Sale', (t) => t.baseAmount),
        salesTax,
        returnsBase: of('Return', (t) => t.baseAmount),
        returnsTax,
        netTax: sub(salesTax, returnsTax),
      };
    })
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const itemGroups = new Map<string, ShiftItemTotals>();
  for (const r of receipts) {
    const sign = r.kind === 'Sale' ? 1 : -1;
    for (const i of r.items) {
      const total = itemGroups.get(i.itemId) ?? { itemId: i.itemId, quantity: 0, netAmount: 0 };
      total.quantity = add(total.quantity, sign * i.baseQuantity);
      total.netAmount = add(total.netAmount, sign * i.netAmount);
      itemGroups.set(i.itemId, total);
    }
  }
  const items = [...itemGroups.values()]
    .filter((i) => i.quantity !== 0 || i.netAmount !== 0)
    .sort((a, b) => b.netAmount - a.netAmount || b.quantity - a.quantity || compareGuids(a.itemId, b.itemId))
    .slice(0, Math.max(0, topItems));

  const flags: Record<string, number> = {};
  for (const flag of receipts.flatMap((r) => r.flags ?? [])) flags[flag] = (flags[flag] ?? 0) + 1;

  const salesTotal = sum(sales.map((r) => r.total));
  const returnsTotal = sum(returns.map((r) => r.total));
  return {
    sales: sales.length,
    returns: returns.length,
    grossSales: sum(sales.map((r) => r.gross)),
    discounts: sum(sales.map((r) => r.discount)),
    manualDiscounts: sum(sales.map((r) => r.manualDiscount)),
    netSales: sum(sales.map((r) => r.net)),
    salesTax: sum(sales.map((r) => r.tax)),
    salesTotal,
    returnsNet: sum(returns.map((r) => r.net)),
    returnsTax: sum(returns.map((r) => r.tax)),
    returnsTotal,
    netTotal: sub(salesTotal, returnsTotal),
    cashIn,
    cashOut,
    overrides: receipts.filter((r) => r.overridden === true).length,
    voidedLines: sales.reduce((n, r) => n + (r.voidedLines ?? 0), 0),
    voidedLinesAmount: sum(sales.map((r) => r.voidedAmount ?? 0)),
    voidedReceipts,
    voidedReceiptsAmount,
    methods: methodTotals,
    taxes,
    topItems: items,
    flags,
    cashVariance: methodTotals.find((m) => m.kind === 'Cash')?.variance ?? null,
  };
}
