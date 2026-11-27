import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  ApplyAdvancesBody,
  AwardBody,
  BillDto,
  BillFromOrderBody,
  BillFromReceiptsBody,
  CloseOrderBody,
  ConfirmationBody,
  DebitNoteDto,
  GrniReport,
  HoldDto,
  HoldRow,
  LandedCostDto,
  LandedCostPreviewLine,
  OpenOrdersReport,
  OrderDto,
  OrderFromRequestBody,
  PriceDefault,
  PriceHistoryRow,
  PuFlowInfo,
  PuItemVendorDto,
  PuRemainingLine,
  PuSettlement,
  PurchasesReport,
  PurchasingSettingsDto,
  ReceiptDto,
  ReceiptFromOrderBody,
  ReceiptScanDto,
  RequestDto,
  ReturnDto,
  ReturnFromReceiptBody,
  RfqComparisonDto,
  RfqDto,
  RfqFromRequestBody,
  SaveBillBody,
  SaveDebitNoteBody,
  SaveLandedCostBody,
  SaveOrderBody,
  SaveReceiptBody,
  SaveRequestBody,
  SaveReturnBody,
  SaveRfqBody,
  SaveRfqResponseBody,
  SaveToleranceRequest,
  SaveVendorPriceRequest,
  SendRfqBody,
  ToleranceDto,
  VendorPriceDto,
  VendorRatingDto,
} from './api-purchasing.types';

/** What a Copy From answers: the new draft and how many lines it took. */
export interface CreatedDraft {
  id: string;
  draftReference: string;
  lines: number;
}

/** One order draft an RFQ award made. */
export interface AwardedOrder extends CreatedDraft {
  vendorId: string;
  currencyCode: string;
}

/** The weights of an RFQ comparison (percent; the server normalises them). */
export interface ComparisonWeights {
  priceWeight?: number | null;
  leadTimeWeight?: number | null;
  paymentTermsWeight?: number | null;
}

/**
 * P11 Purchasing (`/api/purchasing`, ADR 0013).
 * Owned by the purchasing screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 * Lifecycle steps (submit, approve, post, cancel) go through `/api/documents/pu.<type>/{id}/…` (DocumentsApi).
 */
@Injectable({ providedIn: 'root' })
export class PurchasingApi extends ApiClient {
  // ---- Requests --------------------------------------------------------------------------------
  request(id: string) {
    return this.get<RequestDto>(`/api/purchasing/requests/${id}`);
  }
  createRequest(body: SaveRequestBody) {
    return this.post<RequestDto>('/api/purchasing/requests', body);
  }
  updateRequest(id: string, body: SaveRequestBody) {
    return this.put<RequestDto>(`/api/purchasing/requests/${id}`, body);
  }
  requestRemaining(id: string) {
    return this.get<PuRemainingLine[]>(`/api/purchasing/requests/${id}/remaining`);
  }
  requestToRfq(id: string, body: RfqFromRequestBody) {
    return this.post<CreatedDraft>(`/api/purchasing/requests/${id}/rfq`, body);
  }
  requestToOrder(id: string, body: OrderFromRequestBody) {
    return this.post<CreatedDraft>(`/api/purchasing/requests/${id}/order`, body);
  }

  // ---- RFQs ------------------------------------------------------------------------------------
  rfq(id: string) {
    return this.get<RfqDto>(`/api/purchasing/rfqs/${id}`);
  }
  createRfq(body: SaveRfqBody) {
    return this.post<RfqDto>('/api/purchasing/rfqs', body);
  }
  updateRfq(id: string, body: SaveRfqBody) {
    return this.put<RfqDto>(`/api/purchasing/rfqs/${id}`, body);
  }
  respond(id: string, vendorId: string, body: SaveRfqResponseBody) {
    return this.put<RfqDto>(`/api/purchasing/rfqs/${id}/vendors/${vendorId}/response`, body);
  }
  comparison(id: string, weights: ComparisonWeights = {}) {
    return this.get<RfqComparisonDto>(`/api/purchasing/rfqs/${id}/comparison`, { ...weights });
  }
  award(id: string, body: AwardBody) {
    return this.post<AwardedOrder[]>(`/api/purchasing/rfqs/${id}/award`, body);
  }
  sendRfq(id: string, body: SendRfqBody) {
    return this.post<{ sent: string[] }>(`/api/purchasing/rfqs/${id}/send`, body);
  }

  // ---- Orders ----------------------------------------------------------------------------------
  order(id: string) {
    return this.get<OrderDto>(`/api/purchasing/orders/${id}`);
  }
  createOrder(body: SaveOrderBody) {
    return this.post<OrderDto>('/api/purchasing/orders', body);
  }
  updateOrder(id: string, body: SaveOrderBody) {
    return this.put<OrderDto>(`/api/purchasing/orders/${id}`, body);
  }
  /** The default price of an item from a vendor; null when there is none (204). Needs "view purchase price". */
  async price(query: { vendorId: string; itemId: string; currency: string; date: string; unitId?: string | null; quantity?: number }): Promise<PriceDefault | null> {
    return (await this.get<PriceDefault | null>('/api/purchasing/orders/price', { ...query })) ?? null;
  }
  reopenOrder(id: string) {
    return this.post<OrderDto>(`/api/purchasing/orders/${id}/reopen`);
  }
  reviseOrder(id: string) {
    return this.post<OrderDto>(`/api/purchasing/orders/${id}/revise`);
  }
  closeOrder(id: string, body: CloseOrderBody) {
    return this.post<OrderDto>(`/api/purchasing/orders/${id}/close`, body);
  }
  orderToReceipt(id: string, body: ReceiptFromOrderBody) {
    return this.post<CreatedDraft>(`/api/purchasing/orders/${id}/receipt`, body);
  }
  orderToBill(id: string, body: BillFromOrderBody) {
    return this.post<CreatedDraft>(`/api/purchasing/orders/${id}/bill`, body);
  }
  confirmOrder(id: string, body: ConfirmationBody) {
    return this.post<OrderDto>(`/api/purchasing/orders/${id}/confirmation`, body);
  }

  // ---- Receipts --------------------------------------------------------------------------------
  receipt(id: string) {
    return this.get<ReceiptDto>(`/api/purchasing/receipts/${id}`);
  }
  updateReceipt(id: string, body: SaveReceiptBody) {
    return this.put<ReceiptDto>(`/api/purchasing/receipts/${id}`, body);
  }
  startFlow(id: string) {
    return this.post<PuFlowInfo>(`/api/purchasing/receipts/${id}/start-flow`);
  }
  scan(id: string, code: string) {
    return this.post<ReceiptScanDto>(`/api/purchasing/receipts/${id}/scan`, { code });
  }
  receiptToReturn(id: string, body: ReturnFromReceiptBody) {
    return this.post<CreatedDraft>(`/api/purchasing/receipts/${id}/return`, body);
  }

  // ---- Bills -----------------------------------------------------------------------------------
  bill(id: string) {
    return this.get<BillDto>(`/api/purchasing/bills/${id}`);
  }
  createBill(body: SaveBillBody) {
    return this.post<BillDto>('/api/purchasing/bills', body);
  }
  billFromReceipts(body: BillFromReceiptsBody) {
    return this.post<BillDto>('/api/purchasing/bills/from-receipts', body);
  }
  updateBill(id: string, body: SaveBillBody) {
    return this.put<BillDto>(`/api/purchasing/bills/${id}`, body);
  }
  releaseHold(id: string, reason: string) {
    return this.post<HoldDto>(`/api/purchasing/bills/${id}/release-hold`, { reason });
  }
  applyAdvances(id: string, body: ApplyAdvancesBody) {
    return this.post<PuSettlement>(`/api/purchasing/bills/${id}/apply-advances`, body);
  }

  // ---- Returns, debit notes, landed costs ------------------------------------------------------
  purchaseReturn(id: string) {
    return this.get<ReturnDto>(`/api/purchasing/returns/${id}`);
  }
  updateReturn(id: string, body: SaveReturnBody) {
    return this.put<ReturnDto>(`/api/purchasing/returns/${id}`, body);
  }
  debitNote(id: string) {
    return this.get<DebitNoteDto>(`/api/purchasing/debit-notes/${id}`);
  }
  createDebitNote(body: SaveDebitNoteBody) {
    return this.post<DebitNoteDto>('/api/purchasing/debit-notes', body);
  }
  updateDebitNote(id: string, body: SaveDebitNoteBody) {
    return this.put<DebitNoteDto>(`/api/purchasing/debit-notes/${id}`, body);
  }
  landedCost(id: string) {
    return this.get<LandedCostDto>(`/api/purchasing/landed-costs/${id}`);
  }
  createLandedCost(body: SaveLandedCostBody) {
    return this.post<LandedCostDto>('/api/purchasing/landed-costs', body);
  }
  updateLandedCost(id: string, body: SaveLandedCostBody) {
    return this.put<LandedCostDto>(`/api/purchasing/landed-costs/${id}`, body);
  }
  /** Unit cost before and after per receipt line (needs "view cost"). */
  landedCostPreview(id: string) {
    return this.get<LandedCostPreviewLine[]>(`/api/purchasing/landed-costs/${id}/preview`);
  }

  // ---- Settings, tolerances, price lists -------------------------------------------------------
  settings(companyId: string) {
    return this.get<PurchasingSettingsDto>('/api/purchasing/settings', { companyId });
  }
  saveSettings(companyId: string, body: PurchasingSettingsDto) {
    return this.put<PurchasingSettingsDto>(`/api/purchasing/settings?companyId=${encodeURIComponent(companyId)}`, body);
  }
  tolerances() {
    return this.get<ToleranceDto[]>('/api/purchasing/tolerances');
  }
  saveTolerance(body: SaveToleranceRequest) {
    return this.put<ToleranceDto>('/api/purchasing/tolerances', body);
  }
  deleteTolerance(id: string) {
    return this.delete(`/api/purchasing/tolerances/${id}`);
  }
  vendorPrice(id: string) {
    return this.get<VendorPriceDto>(`/api/purchasing/price-lists/${id}`);
  }
  createVendorPrice(body: SaveVendorPriceRequest) {
    return this.post<VendorPriceDto>('/api/purchasing/price-lists', body);
  }
  updateVendorPrice(id: string, body: SaveVendorPriceRequest) {
    return this.put<VendorPriceDto>(`/api/purchasing/price-lists/${id}`, body);
  }
  deleteVendorPrice(id: string) {
    return this.delete(`/api/purchasing/price-lists/${id}`);
  }
  /** An item's approved vendors with their last purchase prices (P9 owns the endpoint; the screens of P11 read it). */
  itemVendors(itemId: string) {
    return this.get<PuItemVendorDto[]>(`/api/inventory/items/${itemId}/vendors`);
  }

  // ---- Reports (also through mk-report-page) ---------------------------------------------------
  openOrders(companyId: string, query: { asOf?: string | null; vendorId?: string | null; lateOnly?: boolean } = {}) {
    return this.get<OpenOrdersReport>('/api/purchasing/reports/open-orders', { companyId, ...query });
  }
  purchases(companyId: string, from: string, to: string, groupBy: 'vendor' | 'item') {
    return this.get<PurchasesReport>('/api/purchasing/reports/purchases', { companyId, from, to, groupBy });
  }
  priceHistory(itemId: string, query: { vendorId?: string | null; from?: string | null; to?: string | null } = {}) {
    return this.get<PriceHistoryRow[]>('/api/purchasing/reports/price-history', { itemId, ...query });
  }
  grni(companyId: string, asOf?: string | null) {
    return this.get<GrniReport>('/api/purchasing/reports/grni', { companyId, asOf });
  }
  holds(companyId?: string | null, activeOnly = true) {
    return this.get<HoldRow[]>('/api/purchasing/reports/holds', { companyId, activeOnly });
  }
  vendorRating(companyId: string, from: string, to: string, vendorId?: string | null) {
    return this.get<VendorRatingDto[]>('/api/purchasing/reports/vendor-rating', { companyId, from, to, vendorId });
  }
}
