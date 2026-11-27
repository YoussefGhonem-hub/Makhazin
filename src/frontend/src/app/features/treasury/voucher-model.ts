import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { PartnerItemInfo, PartnerRole } from '../../core/api/api-partners.types';
import type { TaxDocumentResult, TaxKind } from '../../core/api/api-tax.types';
import type { ChequeDetails, PaymentMethod, SaveVoucherLine, TreasuryAccountDto, TreasuryAccountKind, VoucherChequeDto, VoucherLineDto, VoucherPath } from '../../core/api/api-treasury.types';
import { roundTo } from '../../core/i18n/format';

/** What a voucher line is against, as the user chooses it (customer and vendor are the two roles of a partner line). */
export type Counterpart = 'Customer' | 'Vendor' | 'Account' | 'Expense' | 'Custody';

/** The tax codes an account or expense line may carry (VAT and its zero-rated, exempt and out-of-scope kin). */
export const VAT_KINDS: readonly TaxKind[] = ['Vat', 'ZeroRated', 'Exempt', 'OutOfScope'];

/**
 * How a customer or vendor line settles:
 * - `oldest`: the oldest open documents, when the voucher posts;
 * - `manual`: the chosen documents, each for an amount;
 * - `advance`: an advance on the advances account, matched later;
 * - `none`: left unmatched on the account.
 */
export type SettleMode = 'oldest' | 'manual' | 'advance' | 'none';

export interface AllocationChoice {
  entryId: string;
  number: string | null;
  amount: number;
}

export interface Settlement {
  mode: SettleMode;
  allocations: AllocationChoice[];
}

export type VoucherLineForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<Counterpart>;
  counterpartId: FormControl<string | null>;
  description: FormControl<string>;
  costCenterId: FormControl<string | null>;
  taxCodeId: FormControl<string | null>;
  includesTax: FormControl<boolean>;
  /** The tax on the supplier's receipt; null lets the tax engine work it out. */
  taxAmount: FormControl<number | null>;
  amount: FormControl<number | null>;
  settlement: FormControl<Settlement>;
}>;

export type VoucherLineValues = ReturnType<VoucherLineForm['getRawValue']>;

/** The counterparts a voucher type takes. An expense voucher takes expense categories only. */
export function counterpartsOf(path: VoucherPath): Counterpart[] {
  if (path === 'expenses') return ['Expense'];
  return path === 'receipts' ? ['Customer', 'Vendor', 'Account', 'Expense', 'Custody'] : ['Vendor', 'Customer', 'Account', 'Expense', 'Custody'];
}

export function isPartner(kind: Counterpart): kind is PartnerRole {
  return kind === 'Customer' || kind === 'Vendor';
}

export function takesTax(kind: Counterpart): boolean {
  return kind === 'Account' || kind === 'Expense';
}

/** An advance is received from a customer or paid to a vendor; the other way round it is a refund. */
export function advanceAllowed(path: VoucherPath, kind: Counterpart): boolean {
  return (path === 'receipts' && kind === 'Customer') || (path === 'payments' && kind === 'Vendor');
}

export function defaultSettlement(kind: Counterpart): Settlement {
  return { mode: isPartner(kind) ? 'oldest' : 'none', allocations: [] };
}

export function voucherLineForm(kind: Counterpart, values: Partial<VoucherLineValues> = {}): VoucherLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    kind: new FormControl<Counterpart>(values.kind ?? kind, { nonNullable: true }),
    counterpartId: new FormControl<string | null>(values.counterpartId ?? null, [Validators.required]),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
    taxCodeId: new FormControl<string | null>(values.taxCodeId ?? null),
    includesTax: new FormControl(values.includesTax ?? false, { nonNullable: true }),
    taxAmount: new FormControl<number | null>(values.taxAmount ?? null, [Validators.min(0)]),
    amount: new FormControl<number | null>(values.amount ?? null, [Validators.required, Validators.min(0.0001)]),
    settlement: new FormControl<Settlement>(values.settlement ?? defaultSettlement(values.kind ?? kind), { nonNullable: true }),
  });
}

/** A saved line as the form holds it. The server keeps the net and the tax apart, so the amount comes back before tax. */
export function lineFromDto(dto: VoucherLineDto): VoucherLineValues {
  const kind: Counterpart = dto.kind === 'Partner' ? (dto.role ?? 'Customer') : (dto.kind as Counterpart);
  const numbers = new Map((dto.allocationDetails ?? []).map((a) => [a.entryId, a.number]));
  const settlement: Settlement =
    dto.entryKind === 'Advance'
      ? { mode: 'advance', allocations: [] }
      : dto.allocations.length
        ? { mode: 'manual', allocations: dto.allocations.map((a) => ({ entryId: a.entryId, number: numbers.get(a.entryId) ?? null, amount: a.amount })) }
        : { mode: dto.autoApply ? 'oldest' : 'none', allocations: [] };
  return {
    id: dto.id,
    kind,
    counterpartId: dto.kind === 'Partner' ? dto.partnerId : dto.kind === 'Account' ? dto.accountId : dto.kind === 'Expense' ? dto.expenseCategoryId : dto.custodianId,
    description: dto.description ?? '',
    costCenterId: dto.costCenterId,
    taxCodeId: dto.taxCodeId ?? null,
    includesTax: false,
    taxAmount: dto.taxCodeId ? dto.taxAmount : null,
    amount: dto.amount,
    settlement,
  };
}

export function saveLine(v: VoucherLineValues): SaveVoucherLine {
  const line: SaveVoucherLine = {
    kind: isPartner(v.kind) ? 'Partner' : v.kind,
    amount: v.amount ?? 0,
    description: v.description.trim() || null,
    isAdvance: false,
    autoApply: false,
    amountIncludesTax: false,
  };
  if (isPartner(v.kind)) {
    line.partnerId = v.counterpartId;
    line.role = v.kind;
    line.isAdvance = v.settlement.mode === 'advance';
    line.autoApply = v.settlement.mode === 'oldest';
    line.allocations = v.settlement.mode === 'manual' ? v.settlement.allocations.filter((a) => a.amount > 0).map((a) => ({ entryId: a.entryId, amount: a.amount })) : null;
    return line;
  }
  if (v.kind === 'Account') line.accountId = v.counterpartId;
  if (v.kind === 'Expense') line.expenseCategoryId = v.counterpartId;
  if (v.kind === 'Custody') line.custodianId = v.counterpartId;
  if (takesTax(v.kind)) {
    line.costCenterId = v.costCenterId;
    if (v.taxCodeId) {
      line.taxCodeId = v.taxCodeId;
      line.taxAmount = v.taxAmount;
      line.amountIncludesTax = v.includesTax;
    }
  }
  return line;
}

// ---- Amounts --------------------------------------------------------------------------------------

export interface LineFigures {
  net: number;
  tax: number;
  total: number;
}

/** The net, tax and total of a line: the tax given on it, else the engine's; an inclusive amount is split. */
export function lineFigures(v: Pick<VoucherLineValues, 'amount' | 'taxCodeId' | 'taxAmount' | 'includesTax'>, engineTax: number | null, decimals: number): LineFigures {
  const amount = roundTo(v.amount ?? 0, decimals);
  if (!v.taxCodeId) return { net: amount, tax: 0, total: amount };
  const tax = roundTo(v.taxAmount ?? engineTax ?? 0, decimals);
  return v.includesTax ? { net: roundTo(amount - tax, decimals), tax, total: amount } : { net: amount, tax, total: roundTo(amount + tax, decimals) };
}

/** The tax engine's answer per line key (the index of the line on the voucher). */
export function taxByKey(...results: (TaxDocumentResult | null)[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const result of results) {
    for (const line of result?.lines ?? []) {
      if (line.key) map.set(line.key, (line.taxes ?? []).reduce((sum, t) => sum + t.amount, 0));
    }
  }
  return map;
}

/** The amount in the account's currency must be given when the voucher's currency is neither it nor the base. */
export function needsAccountAmount(voucherCurrency: string, accountCurrency: string | null, base: string | null): boolean {
  return !!accountCurrency && !!base && voucherCurrency !== accountCurrency && accountCurrency !== base;
}

// ---- Methods and cheques ---------------------------------------------------------------------------

/** How money can move through an account: a box takes cash (and keeps cheques received), a bank transfers and issues cheques. */
export function methodsFor(path: VoucherPath, kind: TreasuryAccountKind | null): PaymentMethod[] {
  if (kind === 'BankAccount') return ['BankTransfer', 'Cheque', 'Card'];
  if (kind === 'CashBox') return path === 'receipts' ? ['Cash', 'Cheque', 'Card'] : ['Cash', 'Card'];
  return ['Cash', 'BankTransfer', 'Cheque', 'Card'];
}

export function defaultMethod(kind: TreasuryAccountKind): PaymentMethod {
  return kind === 'CashBox' ? 'Cash' : 'BankTransfer';
}

/** A cheque that bounces or is cancelled goes back to one payer or payee: one partner in one role, or a single account line. */
export function chequeCounterpartOk(lines: readonly Pick<VoucherLineValues, 'kind' | 'counterpartId'>[]): boolean {
  if (lines.length === 0) return false;
  if (lines.every((l) => isPartner(l.kind))) return new Set(lines.map((l) => `${l.kind}:${l.counterpartId}`)).size === 1;
  return lines.length === 1 && takesTax(lines[0].kind);
}

export type ChequeForm = FormGroup<{
  id: FormControl<string | null>;
  number: FormControl<string>;
  dueDate: FormControl<string | null>;
  amount: FormControl<number | null>;
  bankName: FormControl<string>;
  drawer: FormControl<string>;
  payee: FormControl<string>;
  endorsement: FormControl<string>;
  chequeBookId: FormControl<string | null>;
  notes: FormControl<string>;
}>;

export type ChequeValues = ReturnType<ChequeForm['getRawValue']>;

export function chequeForm(path: VoucherPath, values: Partial<ChequeValues> = {}): ChequeForm {
  const incoming = path === 'receipts';
  const text = (value: string | undefined, max: number) => new FormControl(value ?? '', { nonNullable: true, validators: [Validators.maxLength(max)] });
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    number: new FormControl(values.number ?? '', { nonNullable: true, validators: incoming ? [Validators.required, Validators.maxLength(30)] : [Validators.maxLength(30)] }),
    dueDate: new FormControl<string | null>(values.dueDate ?? null, [Validators.required]),
    amount: new FormControl<number | null>(values.amount ?? null, [Validators.required, Validators.min(0.0001)]),
    bankName: text(values.bankName, 200),
    drawer: text(values.drawer, 200),
    payee: text(values.payee, 200),
    endorsement: text(values.endorsement, 300),
    chequeBookId: new FormControl<string | null>(values.chequeBookId ?? null),
    notes: text(values.notes, 300),
  });
}

export function chequeFromDto(dto: VoucherChequeDto): ChequeValues {
  return {
    id: dto.id,
    number: dto.number ?? '',
    dueDate: dto.dueDate,
    amount: dto.amount,
    bankName: dto.bankName ?? '',
    drawer: dto.drawer ?? '',
    payee: dto.payee ?? '',
    endorsement: dto.endorsement ?? '',
    chequeBookId: dto.chequeBookId,
    notes: dto.notes ?? '',
  };
}

export function saveCheque(path: VoucherPath, v: ChequeValues): ChequeDetails {
  const clean = (s: string) => s.trim() || null;
  const cheque: ChequeDetails = { number: clean(v.number), dueDate: v.dueDate ?? '', amount: v.amount ?? 0, notes: clean(v.notes) };
  if (path === 'receipts') {
    cheque.bankName = clean(v.bankName);
    cheque.drawer = clean(v.drawer);
    cheque.endorsement = clean(v.endorsement);
  } else {
    cheque.payee = clean(v.payee);
    cheque.chequeBookId = v.chequeBookId;
  }
  return cheque;
}

export function sumAmounts(rows: readonly { amount: number | null }[], decimals: number): number {
  return roundTo(
    rows.reduce((sum, r) => sum + (r.amount ?? 0), 0),
    decimals,
  );
}

// ---- Limits ---------------------------------------------------------------------------------------

/** The user's own limit on the account, when this payment is above it (the account's currency only; the server has the last word). */
export function limitExceeded(account: Pick<TreasuryAccountDto, 'paymentLimit' | 'currencyCode'> | null, currency: string, total: number): number | null {
  if (!account || account.paymentLimit === null || account.paymentLimit === undefined || account.currencyCode !== currency) return null;
  return total > account.paymentLimit ? account.paymentLimit : null;
}

// ---- Allocation -----------------------------------------------------------------------------------

/** What is open of an item, as a positive amount. */
export function openOf(item: Pick<PartnerItemInfo, 'remaining'>): number {
  return Math.abs(item.remaining);
}

/** Spreads a line's amount over its open items, oldest due first, skipping those on hold. */
export function allocateOldest(items: readonly PartnerItemInfo[], amount: number, decimals: number): Record<string, number> {
  const picks: Record<string, number> = {};
  let left = roundTo(amount, decimals);
  for (const item of [...items].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date) || a.entryNumber - b.entryNumber)) {
    if (left <= 0) break;
    if (item.onHold) continue;
    const take = roundTo(Math.min(left, openOf(item)), decimals);
    picks[item.id] = take;
    left = roundTo(left - take, decimals);
  }
  return picks;
}

/** The choices of an allocation, with their documents' numbers. */
export function allocationChoices(items: readonly PartnerItemInfo[], picks: Record<string, number>): AllocationChoice[] {
  return items.filter((i) => (picks[i.id] ?? 0) > 0).map((i) => ({ entryId: i.id, number: i.sourceNumber, amount: picks[i.id] }));
}

/** Splits a partner line whose amount is more than what it settles: the rest becomes an advance line of its own. */
export function splitAdvance(line: VoucherLineValues, allocated: number, decimals: number): { amount: number; advance: number } {
  const amount = line.amount ?? 0;
  const advance = roundTo(amount - allocated, decimals);
  return { amount: roundTo(allocated, decimals), advance: Math.max(advance, 0) };
}

// ---- Prefill from a document (pay a bill, collect an invoice) --------------------------------------

/** What a link from another module's document gives a new voucher. */
export interface SourcePrefill {
  /** `allocated`: the line settles the document; `held`: it is on payment hold, so nothing is settled; `missing`: it is not open. */
  status: 'allocated' | 'held' | 'missing';
  /** The document's number, for the notice. */
  number: string | null;
  /** The line's amount and what it settles (none when nothing is allocated). */
  amount: number | null;
  settlement: Settlement | null;
  /** The currency of the document: the voucher's. */
  currency: string | null;
}

/**
 * The open items of the partner that belong to one document (`sourceType` / `sourceId`; installments are several items
 * of the same document): each not on hold is settled for what is still open of it. A document on payment hold is shown
 * and not settled; one that is not open (paid already, or a wrong id) leaves the line without an amount.
 */
export function prefillFromSource(items: readonly PartnerItemInfo[], sourceType: string, sourceId: string, decimals: number): SourcePrefill {
  const mine = items.filter((i) => i.isOpen && i.remaining !== 0 && i.sourceType === sourceType && i.sourceId === sourceId);
  if (!mine.length) return { status: 'missing', number: null, amount: null, settlement: null, currency: null };
  const free = mine.filter((i) => !i.onHold);
  const number = mine[0].sourceNumber;
  const currency = mine[0].currencyCode;
  if (!free.length) return { status: 'held', number, amount: null, settlement: null, currency };
  const allocations = free.map((i) => ({ entryId: i.id, number: i.sourceNumber, amount: roundTo(openOf(i), decimals) }));
  const amount = roundTo(allocations.reduce((sum, a) => sum + a.amount, 0), decimals);
  return { status: free.length < mine.length ? 'held' : 'allocated', number, amount, settlement: { mode: 'manual', allocations }, currency };
}
