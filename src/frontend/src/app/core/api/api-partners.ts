import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  AgingReport,
  CheckPartnerRequest,
  CheckPartnerResult,
  CreditExposure,
  EmailStatementRequest,
  LedgerEntryDetailDto,
  ManualSettlementRequest,
  PartnerBalance,
  PartnerDto,
  PartnerGroupDto,
  PartnerItemInfo,
  PartnerLookupItem,
  PartnerRole,
  PartnerStatementDto,
  PaymentHoldDto,
  PaymentTermDto,
  SavePartnerGroupRequest,
  SavePartnerRequest,
  SavePaymentTermRequest,
  SettlementDetailDto,
  SettlementInfo,
  SettlementSuggestion,
  SettlementSuggestionRequest,
} from './api-partners.types';

/** The company, ledger, period and currency of a partner's statement. */
export interface StatementParams {
  companyId: string;
  role: PartnerRole;
  from?: string | null;
  to?: string | null;
  currency?: string | null;
}

const statementQuery = (p: StatementParams) => ({ CompanyId: p.companyId, Role: p.role, From: p.from, To: p.to, Currency: p.currency });

/**
 * P6 Customers and vendors (`/api/partners`, ADR 0007).
 * Owned by the partners screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class PartnersApi extends ApiClient {
  /** Search by code, name, tax number or phone; `role` keeps customers or vendors only. */
  lookup(q: string, role?: PartnerRole | null, take = 20, activeOnly = true) {
    return this.get<PartnerLookupItem[]>('/api/partners/lookup', { q, role, take, activeOnly });
  }
  partner(id: string) {
    return this.get<PartnerDto>(`/api/partners/${id}`);
  }

  // ---- Master data ---------------------------------------------------------------------------

  create(body: SavePartnerRequest) {
    return this.post<PartnerDto>('/api/partners', body);
  }
  update(id: string, body: SavePartnerRequest) {
    return this.put<PartnerDto>(`/api/partners/${id}`, body);
  }
  remove(id: string) {
    return this.delete(`/api/partners/${id}`);
  }
  /** Format errors of the tax ids, and partners with the same tax number or phone, before saving. */
  check(body: CheckPartnerRequest) {
    return this.post<CheckPartnerResult>('/api/partners/check', body);
  }

  groups() {
    return this.get<PartnerGroupDto[]>('/api/partners/groups');
  }
  createGroup(body: SavePartnerGroupRequest) {
    return this.post<PartnerGroupDto>('/api/partners/groups', body);
  }
  updateGroup(id: string, body: SavePartnerGroupRequest) {
    return this.put<PartnerGroupDto>(`/api/partners/groups/${id}`, body);
  }
  removeGroup(id: string) {
    return this.delete(`/api/partners/groups/${id}`);
  }

  paymentTerms() {
    return this.get<PaymentTermDto[]>('/api/partners/payment-terms');
  }
  createPaymentTerm(body: SavePaymentTermRequest) {
    return this.post<PaymentTermDto>('/api/partners/payment-terms', body);
  }
  updatePaymentTerm(id: string, body: SavePaymentTermRequest) {
    return this.put<PaymentTermDto>(`/api/partners/payment-terms/${id}`, body);
  }
  removePaymentTerm(id: string) {
    return this.delete(`/api/partners/payment-terms/${id}`);
  }

  // ---- The subledger -------------------------------------------------------------------------

  openItems(partnerId: string, companyId: string, role: PartnerRole, asOf?: string | null) {
    return this.get<PartnerItemInfo[]>(`/api/partners/${partnerId}/open-items`, { companyId, role, asOf });
  }
  balance(partnerId: string, companyId: string, role: PartnerRole, asOf?: string | null) {
    return this.get<PartnerBalance>(`/api/partners/${partnerId}/balance`, { companyId, role, asOf });
  }
  creditExposure(partnerId: string, companyId: string, asOf?: string | null) {
    return this.get<CreditExposure>(`/api/partners/${partnerId}/credit-exposure`, { companyId, asOf });
  }
  ledgerEntry(entryId: string) {
    return this.get<LedgerEntryDetailDto>(`/api/partners/ledger-entries/${entryId}`);
  }
  /** Holds an open item from payment (a reason is required). Answers its document's holds. */
  hold(entryId: string, reason: string) {
    return this.post<PaymentHoldDto[]>(`/api/partners/ledger-entries/${entryId}/hold`, { reason });
  }
  releaseHold(entryId: string, reason: string) {
    return this.post<PaymentHoldDto[]>(`/api/partners/ledger-entries/${entryId}/release-hold`, { reason });
  }

  // ---- Matching ------------------------------------------------------------------------------

  settle(body: ManualSettlementRequest) {
    return this.post<SettlementInfo>('/api/partners/settlements', body);
  }
  settlement(id: string) {
    return this.get<SettlementDetailDto>(`/api/partners/settlements/${id}/detail`);
  }
  unapply(id: string, date: string, reason: string | null) {
    return this.post<SettlementInfo>(`/api/partners/settlements/${id}/unapply`, { date, reason });
  }
  suggest(body: SettlementSuggestionRequest) {
    return this.post<SettlementSuggestion>('/api/partners/settlements/suggest', body);
  }
  /** Applies one item to the opposite open items, oldest due first; null when there is nothing to match. */
  autoApply(entryId: string, date: string) {
    return this.post<SettlementInfo | null>('/api/partners/settlements/auto-apply', { entryId, date });
  }

  // ---- Reports -------------------------------------------------------------------------------

  aging(params: { companyId: string; role: PartnerRole; asOf?: string | null; partnerId?: string | null }) {
    return this.get<AgingReport>('/api/partners/reports/aging', { CompanyId: params.companyId, Role: params.role, AsOf: params.asOf, PartnerId: params.partnerId });
  }
  statement(partnerId: string, params: StatementParams) {
    return this.get<PartnerStatementDto>(`/api/partners/${partnerId}/statement`, statementQuery(params));
  }
  statementFile(partnerId: string, params: StatementParams, format: 'xlsx' | 'pdf', lang: string) {
    return this.download('GET', `/api/partners/${partnerId}/statement/export`, undefined, { ...statementQuery(params), format, lang });
  }
  /** The statement printed with the tenant's template. */
  statementPdf(partnerId: string, params: StatementParams, templateId?: string | null) {
    return this.download('GET', `/api/partners/${partnerId}/statement/pdf`, undefined, { ...statementQuery(params), templateId });
  }
  emailStatement(partnerId: string, body: EmailStatementRequest) {
    return this.post(`/api/partners/${partnerId}/statement/email`, body);
  }
}
