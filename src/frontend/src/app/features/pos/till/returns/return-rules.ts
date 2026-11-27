import type {
  CatalogItem,
  PaymentMethodDto,
  PosPaymentKind,
  ReturnableReceiptDto,
  SnapshotTaxes,
  TaxCalculationTax,
  TaxRoundingRules,
  TenderItem,
} from '../../../../core/api/api-pos.types';
import { add, mul, round, sum } from '../engine/decimal';
import { priceReturn, type TillReturnLine } from '../engine/sale-pricing';
import type { CalculatedDocument } from '../engine/tax-calculator';
import type { OverrideGrant } from '../sale/cart';
import type { IssuedEReceipt } from '../sale/e-receipt';
import { receiptTaxes, type TillReceiptLine, type TillReceiptRecord } from '../receipt/receipt-record';

/**
 * A return linked to its receipt (ADR 0015 §6): the sale found by number — this till's own receipts offline (what is left after the
 * returns made here), the server's answer online (`lookupReceipt`: what is left per line) — the lines and quantities picked within
 * what is left, and its credit as P12's credit note credits it (`priceReturn`: each line at the sale line's posting net per unit, before
 * tax, with its taxes), refunded per tender.
 */
export interface ReturnSourceLine {
  lineNo: number;
  itemId: string;
  unitId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  sold: number;
  remaining: number;
  postingNet: number;
  taxes: TaxCalculationTax[];
  /** The line's value per unit with tax (what the customer paid), for the screen. */
  unitTotal: number;
  isFree: boolean;
}

export interface ReturnSource {
  receiptId: string;
  number: string;
  date: string;
  /** Found among this till's own receipts. */
  local: boolean;
  /** Found on the server (what is left is the server's). */
  online: boolean;
  customerId: string | null;
  /** The sale's e-receipt (a return's `referenceUUID`, `salesIssuedDateTime`). */
  uuid: string | null;
  issuedAt: string | null;
  tenders: { methodKey: string; kind: PosPaymentKind; applied: number }[];
  lines: ReturnSourceLine[];
}

/** The taxes an item sells with (its category, else the company's default), as the till prices it. */
export function itemTaxRates(taxes: SnapshotTaxes | null | undefined, item: CatalogItem | null): TaxCalculationTax[] {
  if (!taxes) return [];
  const id = item?.taxCategoryId ?? taxes.defaultCategoryId;
  const category = taxes.categories.find((c) => c.id === id);
  if (!category) return [];
  const codes = new Set(category.codes.map((c) => c.taxCodeId));
  return taxes.rates.filter((t) => t.code.id != null && codes.has(t.code.id)).map((t) => ({ code: t.code, rate: t.rate }));
}

function unitTotalOf(line: Pick<TillReceiptLine, 'total' | 'quantity'>): number {
  return line.quantity > 0 ? round(line.total / line.quantity, 6) : 0;
}

/** A sale of this till, with what is left after the returns made here. */
export function localSource(record: TillReceiptRecord): ReturnSource {
  return {
    receiptId: record.id,
    number: record.number,
    date: record.date,
    local: true,
    online: false,
    customerId: record.customer?.id ?? null,
    uuid: record.eReceipt?.uuid ?? null,
    issuedAt: record.eReceipt?.issuedAt ?? null,
    tenders: record.tenders.map((t) => ({ methodKey: t.methodKey, kind: t.kind, applied: t.applied })),
    lines: record.lines.map((l) => ({
      lineNo: l.lineNo,
      itemId: l.itemId,
      unitId: l.unitId,
      code: l.code,
      nameAr: l.nameAr,
      nameEn: l.nameEn,
      sold: l.quantity,
      remaining: Math.max(0, round(l.quantity - l.returned, 6)),
      postingNet: l.postingNet,
      taxes: l.taxes.map((t) => ({ code: t.code, rate: t.rate })),
      unitTotal: unitTotalOf(l),
      isFree: l.isFree,
    })),
  };
}

/**
 * The server's receipt (online): what is left per line is the server's. The posting net and the taxes come from this till's own copy when
 * it made the sale, else from the server's line (its net) and the catalog's rates of the item.
 */
export function serverSource(
  answer: ReturnableReceiptDto,
  rates: (itemId: string) => TaxCalculationTax[],
  local: TillReceiptRecord | null = null,
): ReturnSource {
  const receipt = answer.receipt;
  const own = local ? localSource(local) : null;
  return {
    receiptId: receipt.id,
    number: receipt.deviceNumber ?? receipt.number,
    date: receipt.date,
    local: !!own,
    online: true,
    customerId: receipt.customerId,
    uuid: own?.uuid ?? receipt.eReceipt?.uuid ?? null,
    issuedAt: own?.issuedAt ?? receipt.eReceipt?.dateTimeIssued ?? null,
    tenders: receipt.payments.map((p) => ({ methodKey: p.methodKey, kind: p.kind, applied: p.amount })),
    lines: answer.lines.map((l) => {
      const line = receipt.lines.find((r) => r.lineNo === l.lineNo);
      const mine = own?.lines.find((m) => m.lineNo === l.lineNo);
      return {
        lineNo: l.lineNo,
        itemId: l.itemId,
        unitId: line?.unitId ?? mine?.unitId ?? '',
        code: line?.itemCode ?? mine?.code ?? '',
        nameAr: line?.itemNameAr ?? mine?.nameAr ?? '',
        nameEn: line?.itemNameEn ?? mine?.nameEn ?? '',
        sold: l.quantity,
        remaining: l.remaining,
        postingNet: mine?.postingNet ?? line?.net ?? 0,
        taxes: mine?.taxes ?? rates(l.itemId),
        unitTotal: l.unitTotal,
        isFree: line?.isFree ?? mine?.isFree ?? false,
      };
    }),
  };
}

export type ReturnPickError = 'nothing' | 'exceeds';

/** The picked quantities per line number, checked against what is left (a quantity of 0 is not picked). */
export function pickedLines(source: ReturnSource, picks: Readonly<Record<number, number | null | undefined>>): { lines: { lineNo: number; quantity: number }[]; error: ReturnPickError | null } {
  const lines: { lineNo: number; quantity: number }[] = [];
  for (const line of source.lines) {
    const quantity = picks[line.lineNo] ?? 0;
    if (!(quantity > 0)) continue;
    if (quantity > line.remaining) return { lines: [], error: 'exceeds' };
    lines.push({ lineNo: line.lineNo, quantity });
  }
  return { lines, error: lines.length === 0 ? 'nothing' : null };
}

/** The return's credit (P12's credit note): each line at the sale line's posting net per unit, before tax, with its taxes. */
export function returnCalculation(rules: TaxRoundingRules, source: ReturnSource, lines: readonly { lineNo: number; quantity: number }[]): CalculatedDocument {
  const input: TillReturnLine[] = lines.map((l) => {
    const sold = source.lines.find((s) => s.lineNo === l.lineNo) as ReturnSourceLine;
    return { quantity: l.quantity, postingNet: sold.postingNet, soldQuantity: sold.sold, taxes: sold.taxes };
  });
  return priceReturn(rules, input);
}

/**
 * The default refund: the sale's own tenders, cash first, each up to what it paid, until the total is covered (a card sale is refunded
 * to the card, the rest in cash); a receipt without tenders, all to the cash method.
 */
export function defaultRefunds(source: ReturnSource, total: number, methods: readonly PaymentMethodDto[]): TenderItem[] {
  const cash = methods.find((m) => m.kind === 'Cash')?.key ?? 'cash';
  const paid = [...source.tenders].filter((t) => t.applied > 0).sort((a, b) => (a.kind === 'Cash' ? -1 : 0) - (b.kind === 'Cash' ? -1 : 0));
  const out: TenderItem[] = [];
  let left = total;
  for (const t of paid) {
    if (left <= 0) break;
    const amount = round(Math.min(left, t.applied), 2);
    if (amount > 0) out.push({ methodKey: t.methodKey, amount, reference: null });
    left = round(left - amount, 4);
  }
  if (left > 0) {
    const at = out.findIndex((t) => t.methodKey === cash);
    if (at >= 0) out[at] = { ...out[at], amount: round(out[at].amount + left, 2) };
    else out.push({ methodKey: cash, amount: round(left, 2), reference: null });
  }
  return out;
}

export interface ReturnRecordInput {
  id: string;
  number: string;
  sequence: number;
  shift: { id: string; number: string };
  date: string;
  createdAt: string;
  offline: boolean;
  cashier: { id: string; name: string };
  currency: string;
  source: ReturnSource;
  lines: readonly { lineNo: number; quantity: number }[];
  calc: CalculatedDocument;
  refunds: readonly TenderItem[];
  methods: readonly PaymentMethodDto[];
  reason: string | null;
  override: OverrideGrant | null;
  eReceipt: IssuedEReceipt | null;
  previousUuid: string;
  factor(itemId: string, unitId: string): number;
}

/** The local copy of a return (printed as a return receipt; its refunds are the shift's). */
export function returnRecord(input: ReturnRecordInput): TillReceiptRecord {
  const { calc, source } = input;
  const lines = input.lines.map((pick, i): TillReceiptLine => {
    const sold = source.lines.find((s) => s.lineNo === pick.lineNo) as ReturnSourceLine;
    const c = calc.lines[i];
    return {
      lineNo: i + 1,
      itemId: sold.itemId,
      code: sold.code,
      nameAr: sold.nameAr,
      nameEn: sold.nameEn,
      unitId: sold.unitId,
      unitCode: '',
      unitNameAr: '',
      unitNameEn: '',
      unitFactor: input.factor(sold.itemId, sold.unitId),
      quantity: pick.quantity,
      unitPrice: c.unitPrice,
      listPrice: null,
      discountPercent: null,
      discount: 0,
      net: c.net,
      postingNet: c.postingNet,
      tax: c.taxTotal,
      total: c.payable,
      taxes: c.taxes.map((t) => ({ code: t.code, rate: t.rate, amount: t.amount })),
      isFree: sold.isFree,
      barcode: null,
      scaleWeight: null,
      priceChanged: false,
      returned: 0,
    };
  });
  const refunded = sum(input.refunds.map((r) => r.amount));
  return {
    id: input.id,
    kind: 'Return',
    number: input.number,
    sequence: input.sequence,
    shiftId: input.shift.id,
    shiftNumber: input.shift.number,
    date: input.date,
    createdAt: input.createdAt,
    offline: input.offline,
    cashierId: input.cashier.id,
    cashierName: input.cashier.name,
    currency: input.currency,
    pricesIncludeTax: false,
    customer: null,
    buyer: null,
    lines,
    taxes: receiptTaxes(calc),
    tenders: input.refunds.map((r) => {
      const method = input.methods.find((m) => m.key === r.methodKey);
      return {
        methodKey: r.methodKey,
        kind: method?.kind ?? 'Other',
        nameAr: method?.nameAr ?? r.methodKey,
        nameEn: method?.nameEn ?? r.methodKey,
        tendered: r.amount,
        applied: r.amount,
        reference: r.reference ?? null,
      };
    }),
    totals: { gross: calc.salesTotal, discount: 0, manualDiscount: 0, net: calc.netTotal, tax: calc.taxTotal, total: calc.payable, tendered: refunded, paid: refunded, change: 0, balance: 0 },
    documentDiscountPercent: null,
    eReceipt: input.eReceipt ? { uuid: input.eReceipt.uuid, qr: input.eReceipt.qr, issuedAt: input.eReceipt.issuedAt, previousUuid: input.previousUuid } : null,
    override: input.override
      ? { supervisorId: input.override.supervisorId, supervisorName: input.override.supervisorName, verified: input.override.verified, action: input.override.action }
      : null,
    voidedLines: 0,
    voidedAmount: 0,
    original: { id: source.receiptId, number: source.number, uuid: source.uuid, issuedAt: source.issuedAt },
    reason: input.reason,
    server: null,
  };
}

/** The sale's lines after a return made here (what is left for the next one). */
export function withReturned(sale: TillReceiptRecord, lines: readonly { lineNo: number; quantity: number }[]): TillReceiptRecord {
  return {
    ...sale,
    lines: sale.lines.map((l) => {
      const back = lines.filter((r) => r.lineNo === l.lineNo).reduce((n, r) => add(n, r.quantity), 0);
      return back > 0 ? { ...l, returned: add(l.returned, back) } : l;
    }),
  };
}

/** The base quantity of a return line (for the shift's top items). */
export function baseQuantity(quantity: number, factor: number): number {
  return mul(quantity, factor);
}
