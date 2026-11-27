import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  CreditCheckResult,
  CreditNoteDto,
  CustomerGroupDto,
  CustomerCreditDto,
  CustomerProfileDto,
  DeliveryDto,
  DeliveryFromOrderBody,
  DiscountRuleDto,
  DueInvoicesDto,
  EInvoiceDto,
  FlowInfo,
  ItemGroupDto,
  InvoiceFromDeliveriesBody,
  InvoiceFromOrderBody,
  ItemPriceInfo,
  OpenInvoiceDto,
  OrderFromQuotationBody,
  PendingDeliveryDto,
  PriceListDto,
  PriceListLineBody,
  QuotationResponseBody,
  RepDto,
  ResolvedPrice,
  ReturnFromInvoiceBody,
  SalesCloseOrderBody,
  SalesDocumentDto,
  SalesJournalEntryDto,
  SalesReturnDto,
  SalesSaveReturnBody,
  SalesSaveSettingsRequest,
  SalesSettings,
  SaveCreditNoteBody,
  SaveCustomerProfileRequest,
  SaveDeliveryBody,
  SaveDiscountRuleRequest,
  SaveItemPriceRequest,
  SavePriceListRequest,
  SaveRepRequest,
  SaveSalesBody,
  TargetBody,
  TargetDto,
} from './api-sales.types';

/** The three priced sales documents that share one DTO and one save body. */
export type SalesDocumentKind = 'quotation' | 'order' | 'invoice';

const PATHS: Record<SalesDocumentKind, string> = { quotation: '/api/sales/quotations', order: '/api/sales/orders', invoice: '/api/sales/invoices' };

/** What a Copy From answers: the new draft's id, its draft reference and how many lines it took. */
export interface CopiedDraft {
  id: string;
  draftReference: string;
  lines: number;
}

/** The question "which price applies?" (`GET /api/sales/pricing/resolve`). */
export interface PriceQuestion {
  companyId: string;
  itemId: string;
  date: string;
  quantity?: number | null;
  unitId?: string | null;
  currency?: string | null;
  customerId?: string | null;
  priceListId?: string | null;
  exchangeRate?: number | null;
}

/**
 * P12 Sales (`/api/sales`, ADR 0014).
 * Owned by the sales screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class SalesApi extends ApiClient {
  // ---- Reps (the shared rep picker reads this one) ----------------------------------------------
  reps() {
    return this.get<RepDto[]>('/api/sales/reps');
  }
  rep(id: string) {
    return this.get<RepDto>(`/api/sales/reps/${id}`);
  }
  createRep(body: SaveRepRequest) {
    return this.post<RepDto>('/api/sales/reps', body);
  }
  updateRep(id: string, body: SaveRepRequest) {
    return this.put<RepDto>(`/api/sales/reps/${id}`, body);
  }
  deleteRep(id: string) {
    return this.delete(`/api/sales/reps/${id}`);
  }
  targets(repId: string, year?: number | null) {
    return this.get<TargetDto[]>(`/api/sales/reps/${repId}/targets`, { year });
  }
  setTargets(repId: string, targets: TargetBody[]) {
    return this.put<TargetDto[]>(`/api/sales/reps/${repId}/targets`, targets);
  }

  // ---- Quotations, orders, invoices -------------------------------------------------------------
  document(kind: SalesDocumentKind, id: string) {
    return this.get<SalesDocumentDto>(`${PATHS[kind]}/${id}`);
  }
  createDocument(kind: SalesDocumentKind, body: SaveSalesBody) {
    return this.post<SalesDocumentDto>(PATHS[kind], body);
  }
  updateDocument(kind: SalesDocumentKind, id: string, body: SaveSalesBody) {
    return this.put<SalesDocumentDto>(`${PATHS[kind]}/${id}`, body);
  }
  reviseQuotation(id: string) {
    return this.post<SalesDocumentDto>(`/api/sales/quotations/${id}/revise`);
  }
  recordResponse(id: string, body: QuotationResponseBody) {
    return this.post<SalesDocumentDto>(`/api/sales/quotations/${id}/response`, body);
  }
  orderFromQuotation(id: string, body: OrderFromQuotationBody) {
    return this.post<CopiedDraft>(`/api/sales/quotations/${id}/order`, body);
  }
  orderCredit(id: string) {
    return this.get<CreditCheckResult | null>(`/api/sales/orders/${id}/credit`);
  }
  reopenOrder(id: string) {
    return this.post<SalesDocumentDto>(`/api/sales/orders/${id}/reopen`);
  }
  closeOrder(id: string, body: SalesCloseOrderBody) {
    return this.post<SalesDocumentDto>(`/api/sales/orders/${id}/close`, body);
  }
  deliveryFromOrder(id: string, body: DeliveryFromOrderBody) {
    return this.post<CopiedDraft>(`/api/sales/orders/${id}/delivery`, body);
  }
  invoiceFromOrder(id: string, body: InvoiceFromOrderBody) {
    return this.post<CopiedDraft>(`/api/sales/orders/${id}/invoice`, body);
  }
  invoiceFromDeliveries(body: InvoiceFromDeliveriesBody) {
    return this.post<CopiedDraft>('/api/sales/invoices/from-deliveries', body);
  }
  returnFromInvoice(id: string, body: ReturnFromInvoiceBody) {
    return this.post<CopiedDraft>(`/api/sales/invoices/${id}/return`, body);
  }
  einvoice(id: string) {
    return this.get<EInvoiceDto>(`/api/sales/invoices/${id}/einvoice`);
  }

  // ---- Deliveries, returns, credit notes --------------------------------------------------------
  delivery(id: string) {
    return this.get<DeliveryDto>(`/api/sales/deliveries/${id}`);
  }
  updateDelivery(id: string, body: SaveDeliveryBody) {
    return this.put<DeliveryDto>(`/api/sales/deliveries/${id}`, body);
  }
  startDeliveryFlow(id: string) {
    return this.post<FlowInfo>(`/api/sales/deliveries/${id}/start-flow`);
  }
  pendingDeliveries(warehouseId?: string | null) {
    return this.get<PendingDeliveryDto[]>('/api/sales/deliveries/pending', { warehouseId });
  }
  salesReturn(id: string) {
    return this.get<SalesReturnDto>(`/api/sales/returns/${id}`);
  }
  updateReturn(id: string, body: SalesSaveReturnBody) {
    return this.put<SalesReturnDto>(`/api/sales/returns/${id}`, body);
  }
  startReturnFlow(id: string) {
    return this.post<FlowInfo>(`/api/sales/returns/${id}/start-flow`);
  }
  creditNote(id: string) {
    return this.get<CreditNoteDto>(`/api/sales/credit-notes/${id}`);
  }
  createCreditNote(body: SaveCreditNoteBody) {
    return this.post<CreditNoteDto>('/api/sales/credit-notes', body);
  }
  updateCreditNote(id: string, body: SaveCreditNoteBody) {
    return this.put<CreditNoteDto>(`/api/sales/credit-notes/${id}`, body);
  }

  // ---- Collections ------------------------------------------------------------------------------
  openInvoices(customerId: string) {
    return this.get<OpenInvoiceDto[]>('/api/sales/collections/open-invoices', { customerId });
  }
  dueInvoices(companyId: string, take = 5) {
    return this.get<DueInvoicesDto>('/api/sales/collections/due', { companyId, take });
  }

  // ---- Price lists, item prices, pricing, discount rules ------------------------------------------
  priceLists() {
    return this.get<PriceListDto[]>('/api/sales/price-lists');
  }
  priceList(id: string) {
    return this.get<PriceListDto>(`/api/sales/price-lists/${id}`);
  }
  createPriceList(body: SavePriceListRequest) {
    return this.post<PriceListDto>('/api/sales/price-lists', body);
  }
  updatePriceList(id: string, body: SavePriceListRequest) {
    return this.put<PriceListDto>(`/api/sales/price-lists/${id}`, body);
  }
  addPriceListLines(id: string, lines: PriceListLineBody[]) {
    return this.post<PriceListDto>(`/api/sales/price-lists/${id}/lines`, lines);
  }
  deletePriceList(id: string) {
    return this.delete(`/api/sales/price-lists/${id}`);
  }
  itemPrices(itemId?: string | null) {
    return this.get<ItemPriceInfo[]>('/api/sales/item-prices', { itemId });
  }
  saveItemPrice(body: SaveItemPriceRequest) {
    return this.put<ItemPriceInfo>('/api/sales/item-prices', body);
  }
  deleteItemPrice(id: string) {
    return this.delete(`/api/sales/item-prices/${id}`);
  }
  resolvePrice(q: PriceQuestion) {
    return this.get<ResolvedPrice>('/api/sales/pricing/resolve', {
      companyId: q.companyId,
      itemId: q.itemId,
      date: q.date,
      quantity: q.quantity ?? 1,
      unitId: q.unitId,
      currency: q.currency,
      customerId: q.customerId,
      priceListId: q.priceListId,
      exchangeRate: q.exchangeRate,
    });
  }
  discountRule(id: string) {
    return this.get<DiscountRuleDto>(`/api/sales/discount-rules/${id}`);
  }
  createDiscountRule(body: SaveDiscountRuleRequest) {
    return this.post<DiscountRuleDto>('/api/sales/discount-rules', body);
  }
  updateDiscountRule(id: string, body: SaveDiscountRuleRequest) {
    return this.put<DiscountRuleDto>(`/api/sales/discount-rules/${id}`, body);
  }
  deleteDiscountRule(id: string) {
    return this.delete(`/api/sales/discount-rules/${id}`);
  }

  // ---- Customers and settings -------------------------------------------------------------------
  customerProfile(partnerId: string) {
    return this.get<CustomerProfileDto>(`/api/sales/customers/${partnerId}/profile`);
  }
  saveCustomerProfile(partnerId: string, body: SaveCustomerProfileRequest) {
    return this.put<CustomerProfileDto>(`/api/sales/customers/${partnerId}/profile`, body);
  }
  customerCredit(partnerId: string, companyId: string, amount = 0) {
    return this.get<CustomerCreditDto>(`/api/sales/customers/${partnerId}/credit`, { companyId, amount });
  }
  /** The journal entries a posted sales document made (P5, `gl.reports.view`): its posting and, once cancelled, the reversal. */
  journal(sourceType: string, sourceId: string) {
    return this.get<SalesJournalEntryDto[]>('/api/accounting/entries', { sourceType, sourceId });
  }

  // ---- Reference data of other modules (read only) --------------------------------------------------
  /** The item groups of P9, for discount rules and commission rates per group. */
  itemGroups() {
    return this.get<ItemGroupDto[]>('/api/inventory/groups');
  }
  /** The customer groups of P6, for discount rules per customer group. */
  customerGroups() {
    return this.get<CustomerGroupDto[]>('/api/partners/groups');
  }

  settings(companyId: string) {
    return this.get<SalesSettings>('/api/sales/settings', { companyId });
  }
  saveSettings(companyId: string, body: SalesSaveSettingsRequest) {
    return this.put<SalesSettings>(`/api/sales/settings?companyId=${encodeURIComponent(companyId)}`, body);
  }
}
