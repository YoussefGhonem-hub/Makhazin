import { Injectable, inject } from '@angular/core';
import type { SyncItemResult, TenderItem } from '../../../../core/api/api-pos.types';
import { TillChain } from '../data/till-chain';
import { TillClock } from '../data/till-clock';
import { TillData } from '../data/till-data';
import { TillNumbers } from '../data/till-numbers';
import { TillQueue } from '../data/till-queue';
import type { TenderResult } from '../engine/pos-rules';
import { settleDrafts, tenderItems, type TenderDraft } from '../payment/tender';
import { saleRecord, type TillReceiptRecord } from '../receipt/receipt-record';
import { returnCalculation, returnRecord, withReturned, type ReturnSource } from '../returns/return-rules';
import type { OverrideGrant } from '../sale/cart';
import { etaBuyer, etaLineIdentities, etaPaymentFor, issueEReceipt, type IssuedEReceipt } from '../sale/e-receipt';
import { returnItem, saleItem } from '../sale/sync-items';
import { TillCart } from './till-cart';
import { newClientId, TillContext } from './till-context';
import { TillReceipts } from './till-receipts';
import { TillShift } from './till-shift';

/**
 * - `done`: saved, queued (sent when online) and the chain advanced: print it.
 * - `refused`: the server refused it while the customer waits (online): nothing was stored; fix it and pay again (same number, same
 *   `previousUUID`).
 * - `invalid`: the tenders do not settle the sale.
 */
export type CheckoutOutcome =
  | { kind: 'done'; record: TillReceiptRecord; result: SyncItemResult | null }
  | { kind: 'refused'; result: SyncItemResult }
  | { kind: 'invalid'; settled: TenderResult };

/**
 * Paying a sale and refunding a return at the till (ADR 0015 §6, D11 §14.2): reserve the receipt number (persisted), build the
 * e-receipt from the same calculation and seal it on the chain head, build the sync item as the integration tests' `Till` does, save the
 * till's own copy of the receipt, queue it, send it at once when online, and advance the chain head before it is printed. Online, a
 * refused sale (`POS_ERECEIPT_*`, `POS_DISCOUNT_ABOVE_LIMIT`, `INV_NEGATIVE_STOCK`, `SA_CREDIT_LIMIT_EXCEEDED`…) is removed from the queue
 * and its number and `previousUUID` kept for the rebuild (the refused UUID never enters the chain); no answer leaves it queued as it is
 * (printed as an offline sale).
 */
@Injectable({ providedIn: 'root' })
export class TillCheckout {
  private readonly ctx = inject(TillContext);
  private readonly cart = inject(TillCart);
  private readonly shift = inject(TillShift);
  private readonly receipts = inject(TillReceipts);
  private readonly queue = inject(TillQueue);
  private readonly numbers = inject(TillNumbers);
  private readonly chain = inject(TillChain);
  private readonly data = inject(TillData);
  private readonly clock = inject(TillClock);

  private readonly lookups = { item: (id: string) => this.data.item(id), unit: (id: string) => this.data.unit(id) };

  /** Pays the cart with these tenders. */
  async paySale(drafts: readonly TenderDraft[]): Promise<CheckoutOutcome> {
    const shift = this.shift.current();
    const priced = this.cart.priced();
    if (!shift || shift.status !== 'open' || !priced) throw new Error('Nothing to pay.');
    const state = this.cart.state();
    const settled = settleDrafts(priced.total, drafts, !state.customer);
    if (!settled.isValid) return { kind: 'invalid', settled };

    const reservation = await this.reserve();
    const config = this.ctx.eReceipt();
    const clientId = newClientId();
    const stamp = await this.ctx.stamp(clientId);
    const date = this.ctx.today();
    const tenders = tenderItems(drafts);
    let eReceipt: IssuedEReceipt | null = null;
    if (config) {
      eReceipt = await issueEReceipt({
        config,
        kind: 'Sale',
        number: reservation.number,
        issuedAt: this.clock.etaIssuedAt(),
        previousUuid: reservation.previousUuid ?? '',
        identities: etaLineIdentities(config, this.lookups, priced.lines),
        taxes: priced.result,
        buyer: etaBuyer(state.customer, state.buyer),
        paymentMethod: etaPaymentFor(config, settled.lines),
      });
    }
    const item = saleItem(stamp, {
      shiftId: shift.id,
      number: reservation.number,
      date,
      priced,
      tenders,
      documentDiscountPercent: state.documentDiscountPercent,
      customer: state.customer,
      buyer: state.buyer,
      override: state.override,
      voidedLines: state.voidedLines,
      voidedAmount: state.voidedAmount,
      eReceipt: eReceipt ? { json: eReceipt.json, uuid: eReceipt.uuid, qr: eReceipt.qr } : null,
    });
    const record = saleRecord({
      id: clientId,
      number: reservation.number,
      sequence: reservation.sequence,
      shift: { id: shift.id, number: shift.number },
      date,
      createdAt: stamp.createdAt,
      offline: stamp.offline,
      cashier: this.ctx.who(),
      currency: this.ctx.currency(),
      priced,
      lookups: this.lookups,
      settled,
      tenders,
      methods: this.ctx.methods(),
      documentDiscountPercent: state.documentDiscountPercent,
      customer: state.customer,
      buyer: state.buyer,
      override: state.override,
      voidedLines: state.voidedLines,
      voidedAmount: state.voidedAmount,
      eReceipt,
      previousUuid: reservation.previousUuid ?? '',
    });
    const outcome = await this.submit(record, item, eReceipt, reservation.sequence);
    if (outcome.kind === 'done') this.cart.clear();
    return outcome;
  }

  /** Refunds a return of a sale's lines. */
  async payReturn(input: {
    source: ReturnSource;
    lines: { lineNo: number; quantity: number }[];
    refunds: TenderItem[];
    reason: string | null;
    override: OverrideGrant | null;
  }): Promise<CheckoutOutcome> {
    const shift = this.shift.current();
    const taxes = this.ctx.config()?.taxes;
    if (!shift || shift.status !== 'open' || !taxes) throw new Error('No open shift.');
    const { source, lines } = input;
    const calc = returnCalculation(taxes.rules, source, lines);
    const { number, sequence } = await this.numbers.next('Receipt');
    const previousUuid = (await this.chain.head())?.uuid ?? '';
    const config = this.ctx.eReceipt();
    const clientId = newClientId();
    const stamp = await this.ctx.stamp(clientId);
    const date = this.ctx.today();
    let eReceipt: IssuedEReceipt | null = null;
    if (config && source.uuid) {
      const refunds = input.refunds.map((r) => ({ kind: this.ctx.methods().find((m) => m.key === r.methodKey)?.kind ?? 'Other', applied: r.amount }) as const);
      eReceipt = await issueEReceipt({
        config,
        kind: 'Return',
        number,
        issuedAt: this.clock.etaIssuedAt(),
        previousUuid,
        identities: etaLineIdentities(
          config,
          this.lookups,
          lines.map((l) => source.lines.find((s) => s.lineNo === l.lineNo) ?? { itemId: '', unitId: null }),
        ),
        taxes: calc,
        buyer: etaBuyer(null, null),
        paymentMethod: etaPaymentFor(config, refunds),
        referenceUuid: source.uuid,
        salesIssuedDateTime: source.issuedAt,
      });
    }
    const item = returnItem(stamp, {
      shiftId: shift.id,
      number,
      date,
      originalReceiptId: source.receiptId,
      lines,
      refunds: input.refunds,
      total: calc.payable,
      reason: input.reason,
      override: input.override,
      eReceipt: eReceipt ? { json: eReceipt.json, uuid: eReceipt.uuid, qr: eReceipt.qr } : null,
    });
    const record = returnRecord({
      id: clientId,
      number,
      sequence,
      shift: { id: shift.id, number: shift.number },
      date,
      createdAt: stamp.createdAt,
      offline: stamp.offline,
      cashier: this.ctx.who(),
      currency: this.ctx.currency(),
      source,
      lines,
      calc,
      refunds: input.refunds,
      methods: this.ctx.methods(),
      reason: input.reason,
      override: input.override,
      eReceipt,
      previousUuid,
      factor: (itemId, unitId) => this.data.item(itemId)?.units.find((u) => u.unitId === unitId)?.factor ?? 1,
    });
    const outcome = await this.submit(record, item, eReceipt, sequence);
    if (outcome.kind === 'done') {
      const sale = this.receipts.get(source.receiptId);
      if (sale) await this.receipts.save(withReturned(sale, lines));
      // A sale refused earlier and kept on the counter was sealed on the old chain head: it takes a new number (the old one is a gap).
      this.cart.reservation.set(null);
    }
    return outcome;
  }

  /** The sale's receipt number (kept across a refusal) and the chain head it is sealed on. */
  private async reserve() {
    const kept = this.cart.reservation();
    if (kept) return kept;
    const { number, sequence } = await this.numbers.next('Receipt');
    const previousUuid = this.ctx.eReceipt() ? ((await this.chain.head())?.uuid ?? '') : null;
    const reservation = { number, sequence, previousUuid };
    this.cart.reservation.set(reservation);
    return reservation;
  }

  /** Saves the receipt, queues it, sends it online, and advances the chain head unless the server refused it. */
  private async submit(record: TillReceiptRecord, item: Parameters<TillQueue['enqueue']>[0], eReceipt: IssuedEReceipt | null, sequence: number): Promise<CheckoutOutcome> {
    await this.receipts.save(record);
    await this.shift.addReceipt(record.id);
    await this.queue.enqueue(item, { label: record.number, receiptIssuedAt: eReceipt?.issuedAt ?? null });
    const result = item.offline ? null : await this.queue.sendNow(record.id);
    // No answer while the customer is served: the receipt prints as an offline one, so the item is sent as one (never refused later).
    if (!item.offline && !result) await this.queue.markOffline(record.id);
    if (result && (result.status === 'Refused' || result.status === 'Rejected')) {
      // Online and refused: nothing was posted; the receipt is not this shift's (a Rejected one stays in the queue to resolve).
      if (result.status === 'Refused') await this.queue.remove(record.id);
      else this.cart.reservation.set(null);
      await this.receipts.remove(record.id);
      await this.shift.removeReceipt(record.id);
      return { kind: 'refused', result };
    }
    if (eReceipt) {
      await this.chain.advance({ uuid: eReceipt.uuid, receiptNumber: record.number, sequence, dateTimeIssued: eReceipt.issuedAt });
    }
    return { kind: 'done', record: this.receipts.get(record.id) ?? record, result };
  }
}
