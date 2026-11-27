import type { CatalogItem, CatalogUnit, PaymentMethodDto, PosPaymentKind, TaxCodeSnapshot, TenderItem } from '../../../../core/api/api-pos.types';
import { add, mul, round, sub, sum } from '../engine/decimal';
import { lineDiscount } from '../engine/pricing';
import type { ShiftReceiptFacts, TenderResult } from '../engine/pos-rules';
import type { TillPricedSale } from '../engine/sale-pricing';
import type { CalculatedDocument } from '../engine/tax-calculator';
import type { CartBuyer, CartCustomer, OverrideGrant } from '../sale/cart';
import type { IssuedEReceipt } from '../sale/e-receipt';

/**
 * The till's own copy of each receipt it made (the `receipts` store, keyed by the client id): what it prints and reprints offline (ADR 0015
 * §6 "Receipt print", §14.8), the lines a return of it credits (the posting net and the taxes per line), and the facts of the local X/Z
 * figures. Saved before the receipt is printed.
 */
export interface TillReceiptLine {
  /** The receipt line number (1-based position in the sale's lines): what a return names. */
  lineNo: number;
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unitId: string;
  unitCode: string;
  unitNameAr: string;
  unitNameEn: string;
  unitFactor: number;
  quantity: number;
  /** The unit price charged (as sent; the shelf price basis of the receipt). */
  unitPrice: number;
  listPrice: number | null;
  /** The manual line discount %. */
  discountPercent: number | null;
  /** The line's discount amount (rules and manual), and its value after it. */
  discount: number;
  net: number;
  /** The net the sales document posts for the line (what a return credits per unit). */
  postingNet: number;
  tax: number;
  /** The line's payable (with its taxes). */
  total: number;
  taxes: { code: TaxCodeSnapshot; rate: number; amount: number }[];
  isFree: boolean;
  barcode: string | null;
  scaleWeight: number | null;
  priceChanged: boolean;
  /** Returned so far at this till. */
  returned: number;
}

export interface TillReceiptTender {
  methodKey: string;
  kind: PosPaymentKind;
  nameAr: string;
  nameEn: string;
  /** Handed over (a sale) or refunded (a return). */
  tendered: number;
  /** What paid the sale (the cash after the change); the refund for a return. */
  applied: number;
  reference: string | null;
}

export interface TillReceiptTax {
  code: string;
  nameAr: string;
  nameEn: string;
  rate: number;
  base: number;
  amount: number;
  authorityTaxType: string | null;
}

export interface TillReceiptTotals {
  gross: number;
  discount: number;
  manualDiscount: number;
  net: number;
  tax: number;
  total: number;
  tendered: number;
  paid: number;
  change: number;
  /** Left on the customer's account. */
  balance: number;
}

/** What the sync said about the receipt (filled as results arrive). */
export interface TillReceiptServer {
  status: string;
  receiptId?: string | null;
  number?: string | null;
  flags?: string[];
  code?: string | null;
  eReceiptState?: string | null;
  chainStatus?: string | null;
  at: string;
}

export interface TillReceiptRecord {
  id: string;
  kind: 'Sale' | 'Return';
  number: string;
  /** The receipt series sequence (the chain head's). */
  sequence: number;
  shiftId: string;
  shiftNumber: string;
  date: string;
  createdAt: string;
  offline: boolean;
  cashierId: string;
  cashierName: string;
  currency: string;
  pricesIncludeTax: boolean;
  customer: { id: string; nameAr: string; nameEn: string; mobile: string | null; taxNumber: string | null } | null;
  buyer: CartBuyer | null;
  lines: TillReceiptLine[];
  taxes: TillReceiptTax[];
  tenders: TillReceiptTender[];
  totals: TillReceiptTotals;
  documentDiscountPercent: number | null;
  eReceipt: { uuid: string; qr: string; issuedAt: string; previousUuid: string } | null;
  override: { supervisorId: string; supervisorName: string; verified: boolean; action: string } | null;
  voidedLines: number;
  voidedAmount: number;
  /** A return's sale. */
  original: { id: string; number: string; uuid: string | null; issuedAt: string | null } | null;
  reason: string | null;
  server?: TillReceiptServer | null;
}

export interface RecordLookups {
  item(id: string): CatalogItem | null;
  unit(id: string): CatalogUnit | null;
}

/** The unit of a line: the item's unit info, else the catalog's unit. */
function unitInfo(lookups: RecordLookups, item: CatalogItem | null, unitId: string): { code: string; nameAr: string; nameEn: string; factor: number } {
  const own = item?.units.find((u) => u.unitId === unitId);
  if (own) return { code: own.code, nameAr: own.nameAr, nameEn: own.nameEn, factor: own.factor };
  const unit = lookups.unit(unitId);
  return { code: unit?.code ?? '', nameAr: unit?.nameAr ?? '', nameEn: unit?.nameEn ?? '', factor: 1 };
}

/** The receipt's taxes per code from the calculation (withholding left out: a till sells to consumers). */
export function receiptTaxes(result: CalculatedDocument): TillReceiptTax[] {
  return result.taxes
    .filter((t) => !t.isWithholding)
    .map((t) => ({
      code: t.code.code,
      nameAr: t.code.nameAr ?? t.code.code,
      nameEn: t.code.nameEn ?? t.code.code,
      rate: t.rate,
      base: t.base,
      amount: t.amount,
      authorityTaxType: t.code.authorityTaxType ?? null,
    }));
}

/** The tenders of a settled sale with their names (in the order entered). */
export function receiptTenders(settled: TenderResult, items: readonly TenderItem[], methods: readonly PaymentMethodDto[]): TillReceiptTender[] {
  return settled.lines.map((line, i) => {
    const method = methods.find((m) => m.key === line.methodKey);
    return {
      methodKey: line.methodKey,
      kind: line.kind,
      nameAr: method?.nameAr ?? line.methodKey,
      nameEn: method?.nameEn ?? line.methodKey,
      tendered: line.tendered,
      applied: line.applied,
      reference: items[i]?.reference ?? null,
    };
  });
}

export interface SaleRecordInput {
  id: string;
  number: string;
  sequence: number;
  shift: { id: string; number: string };
  date: string;
  createdAt: string;
  offline: boolean;
  cashier: { id: string; name: string };
  currency: string;
  priced: TillPricedSale;
  lookups: RecordLookups;
  settled: TenderResult;
  tenders: readonly TenderItem[];
  methods: readonly PaymentMethodDto[];
  documentDiscountPercent: number | null;
  customer: CartCustomer | null;
  buyer: CartBuyer | null;
  override: OverrideGrant | null;
  voidedLines: number;
  voidedAmount: number;
  eReceipt: IssuedEReceipt | null;
  previousUuid: string;
}

/** The local receipt of a sale, from the calculation it was priced with (the same figures the server posts). */
export function saleRecord(input: SaleRecordInput): TillReceiptRecord {
  const { priced, lookups } = input;
  const result = priced.result;
  let manual = 0;
  const lines = priced.lines.map((line, i): TillReceiptLine => {
    const calc = result.lines[i];
    const item = lookups.item(line.itemId);
    const unitId = line.unitId ?? item?.salesUnitId ?? item?.baseUnitId ?? '';
    const unit = unitInfo(lookups, item, unitId);
    const listPrice = priced.listPrices[i] ?? null;
    const rulesOnly = lineDiscount(line.quantity, line.unitPrice, line.ruleDiscountPercent, line.ruleDiscountAmount, 0);
    if (!line.isFree && (line.discountPercent ?? 0) > 0) {
      const ruled = line.ruleDiscountPercent !== 0 || line.ruleDiscountAmount !== 0;
      manual = add(manual, ruled ? Math.max(0, sub(calc.discount, rulesOnly)) : calc.discount);
    }
    return {
      lineNo: i + 1,
      itemId: line.itemId,
      code: item?.code ?? '',
      nameAr: line.description || item?.nameAr || '',
      nameEn: line.description || item?.nameEn || item?.nameAr || '',
      unitId,
      unitCode: unit.code,
      unitNameAr: unit.nameAr,
      unitNameEn: unit.nameEn,
      unitFactor: unit.factor,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      listPrice,
      discountPercent: line.discountPercent ?? null,
      discount: calc.discount,
      net: calc.net,
      postingNet: calc.postingNet,
      tax: calc.taxTotal,
      total: calc.payable,
      taxes: calc.taxes.filter((t) => !t.isWithholding).map((t) => ({ code: t.code, rate: t.rate, amount: t.amount })),
      isFree: line.isFree,
      barcode: line.barcode ?? null,
      scaleWeight: line.scaleWeight ?? null,
      priceChanged: listPrice != null && line.unitPrice !== listPrice,
      returned: 0,
    };
  });
  const settled = input.settled;
  return {
    id: input.id,
    kind: 'Sale',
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
    pricesIncludeTax: priced.pricesIncludeTax,
    customer: input.customer
      ? { id: input.customer.id, nameAr: input.customer.nameAr, nameEn: input.customer.nameEn, mobile: input.customer.mobile, taxNumber: input.customer.taxNumber }
      : null,
    buyer: input.customer ? null : input.buyer,
    lines,
    taxes: receiptTaxes(result),
    tenders: receiptTenders(settled, input.tenders, input.methods),
    totals: {
      gross: result.salesTotal,
      discount: add(add(result.discountTotal, result.itemsDiscountTotal), result.extraDiscount),
      manualDiscount: add(round(manual, 4), result.itemsDiscountTotal),
      net: result.netTotal,
      tax: result.taxTotal,
      total: priced.total,
      tendered: settled.tendered,
      paid: settled.applied,
      change: settled.change,
      balance: Math.max(0, sub(priced.total, settled.applied)),
    },
    documentDiscountPercent: input.documentDiscountPercent,
    eReceipt: input.eReceipt ? { uuid: input.eReceipt.uuid, qr: input.eReceipt.qr, issuedAt: input.eReceipt.issuedAt, previousUuid: input.previousUuid } : null,
    override: input.override
      ? { supervisorId: input.override.supervisorId, supervisorName: input.override.supervisorName, verified: input.override.verified, action: input.override.action }
      : null,
    voidedLines: input.voidedLines,
    voidedAmount: input.voidedAmount,
    original: null,
    reason: null,
    server: null,
  };
}

/** The facts of a receipt for the shift's X/Z figures (`ShiftSummary.Aggregate`). */
export function receiptFacts(record: TillReceiptRecord): ShiftReceiptFacts {
  const flags = record.server?.flags ?? (record.offline ? ['offline'] : []);
  return {
    kind: record.kind,
    gross: record.totals.gross,
    discount: record.totals.discount,
    manualDiscount: record.totals.manualDiscount,
    net: record.totals.net,
    tax: record.totals.tax,
    total: record.totals.total,
    payments: record.tenders.filter((t) => t.applied > 0).map((t) => ({ methodKey: t.methodKey, amount: t.applied })),
    taxes: record.taxes.map((t) => ({ code: t.code, rate: t.rate, baseAmount: t.base, taxAmount: t.amount })),
    items: record.lines.map((l) => ({ itemId: l.itemId, baseQuantity: mul(l.quantity, l.unitFactor), netAmount: l.postingNet })),
    overridden: record.override !== null,
    voidedLines: record.voidedLines,
    voidedAmount: record.voidedAmount,
    flags,
  };
}

/** Σ of the lines' payable (a check against the receipt total). */
export function linesTotal(record: Pick<TillReceiptRecord, 'lines'>): number {
  return sum(record.lines.map((l) => l.total));
}
