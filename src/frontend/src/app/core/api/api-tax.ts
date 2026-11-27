import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  EInvoiceReadinessRequest,
  EInvoiceReadinessResult,
  EReceiptDto,
  EReceiptState,
  EtaReceiptProfile,
  EtaReceiptSettingsDto,
  ItemDto,
  PartnerTaxProfileDto,
  PartnerTaxProfileRow,
  SaveEtaCredentialsRequest,
  SaveEtaReceiptSettingsRequest,
  SavePartnerTaxProfileRequest,
  SaveTaxCategoryRequest,
  SaveTaxCodeRequest,
  SaveTaxRateRequest,
  SaveTaxSettingsRequest,
  SaveUnitCodeRequest,
  TaxAdapterDto,
  TaxCategoryDto,
  TaxCodeDto,
  TaxDocumentRequest,
  TaxDocumentResult,
  TaxEntryInfo,
  TaxInvoicePreviewRequest,
  TaxKind,
  TaxSettingsDto,
  UnitCodeDto,
  UnitDto,
  VatReturnReport,
} from './api-tax.types';

/**
 * P8 Tax engine (`/api/tax`, ADR 0009).
 * Owned by the tax screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class TaxApi extends ApiClient {
  // ---- Codes and rates -------------------------------------------------------------------------

  codes(country?: string | null, kind?: TaxKind | null, includeInactive = false) {
    return this.get<TaxCodeDto[]>('/api/tax/codes', { country, kind, includeInactive });
  }
  code(id: string) {
    return this.get<TaxCodeDto>(`/api/tax/codes/${id}`);
  }
  createCode(body: SaveTaxCodeRequest) {
    return this.post<TaxCodeDto>('/api/tax/codes', body);
  }
  updateCode(id: string, body: SaveTaxCodeRequest) {
    return this.put<TaxCodeDto>(`/api/tax/codes/${id}`, body);
  }
  deleteCode(id: string) {
    return this.delete(`/api/tax/codes/${id}`);
  }
  addRate(id: string, body: SaveTaxRateRequest) {
    return this.post<TaxCodeDto>(`/api/tax/codes/${id}/rates`, body);
  }
  updateRate(id: string, rateId: string, body: SaveTaxRateRequest) {
    return this.put<TaxCodeDto>(`/api/tax/codes/${id}/rates/${rateId}`, body);
  }
  deleteRate(id: string, rateId: string) {
    return this.delete<TaxCodeDto>(`/api/tax/codes/${id}/rates/${rateId}`);
  }

  // ---- Categories ------------------------------------------------------------------------------

  categories() {
    return this.get<TaxCategoryDto[]>('/api/tax/categories');
  }
  category(id: string) {
    return this.get<TaxCategoryDto>(`/api/tax/categories/${id}`);
  }
  createCategory(body: SaveTaxCategoryRequest) {
    return this.post<TaxCategoryDto>('/api/tax/categories', body);
  }
  updateCategory(id: string, body: SaveTaxCategoryRequest) {
    return this.put<TaxCategoryDto>(`/api/tax/categories/${id}`, body);
  }
  deleteCategory(id: string) {
    return this.delete(`/api/tax/categories/${id}`);
  }

  // ---- Company settings, partner profiles, unit codes ------------------------------------------

  settings(companyId: string) {
    return this.get<TaxSettingsDto>('/api/tax/settings', { companyId });
  }
  saveSettings(companyId: string, body: SaveTaxSettingsRequest) {
    return this.put<TaxSettingsDto>(`/api/tax/settings?companyId=${encodeURIComponent(companyId)}`, body);
  }
  adapters() {
    return this.get<TaxAdapterDto[]>('/api/tax/adapters');
  }
  /** The partners with a tax profile (an override, their own codes or a withholding). */
  partnerProfiles() {
    return this.get<PartnerTaxProfileRow[]>('/api/tax/partners/profiles');
  }
  partnerProfile(partnerId: string) {
    return this.get<PartnerTaxProfileDto>(`/api/tax/partners/${partnerId}/profile`);
  }
  savePartnerProfile(partnerId: string, body: SavePartnerTaxProfileRequest) {
    return this.put<PartnerTaxProfileDto>(`/api/tax/partners/${partnerId}/profile`, body);
  }
  unitCodes(country?: string | null) {
    return this.get<UnitCodeDto[]>('/api/tax/unit-codes', { country });
  }
  createUnitCode(body: SaveUnitCodeRequest) {
    return this.post<UnitCodeDto>('/api/tax/unit-codes', body);
  }
  updateUnitCode(id: string, body: SaveUnitCodeRequest) {
    return this.put<UnitCodeDto>(`/api/tax/unit-codes/${id}`, body);
  }
  deleteUnitCode(id: string) {
    return this.delete(`/api/tax/unit-codes/${id}`);
  }

  // ---- The engine, readiness, register, returns ------------------------------------------------

  /** The taxes of a document as the server rounds them (any tenant member; used for live totals). */
  calculate(body: TaxDocumentRequest) {
    return this.post<TaxDocumentResult>('/api/tax/calculate', body);
  }
  /** The mandatory e-invoice fields a document (or a branch, with no lines) misses. Nothing is sent. */
  readiness(body: EInvoiceReadinessRequest) {
    return this.post<EInvoiceReadinessResult>('/api/tax/einvoice/readiness', body);
  }
  registerOf(sourceType: string, sourceId: string) {
    return this.get<TaxEntryInfo[]>('/api/tax/register/source', { sourceType, sourceId });
  }
  /** The country's tax invoice rendered (PDF) for a synthetic document. */
  invoicePreview(body: TaxInvoicePreviewRequest) {
    return this.download('POST', '/api/tax/print/preview', body);
  }
  vatReturn(companyId: string, from: string, to: string, branchId?: string | null) {
    return this.get<VatReturnReport>('/api/tax/reports/vat-return', { companyId, from, to, branchId });
  }

  // ---- Egyptian e-receipts (D11) ---------------------------------------------------------------

  eReceiptSettings(companyId: string) {
    return this.get<EtaReceiptSettingsDto>('/api/tax/e-receipts/settings', { companyId });
  }
  saveEReceiptSettings(companyId: string, body: SaveEtaReceiptSettingsRequest) {
    return this.put<EtaReceiptSettingsDto>(`/api/tax/e-receipts/settings?companyId=${encodeURIComponent(companyId)}`, body);
  }
  eReceiptProfile(companyId: string, branchId: string) {
    return this.get<EtaReceiptProfile>('/api/tax/e-receipts/profile', { companyId, branchId });
  }
  /** Write-only: the server stores the credentials encrypted and never returns them. */
  saveEReceiptCredentials(companyId: string, body: SaveEtaCredentialsRequest) {
    return this.put(`/api/tax/e-receipts/credentials?companyId=${encodeURIComponent(companyId)}`, body);
  }
  deleteEReceiptCredentials(companyId: string) {
    return this.delete(`/api/tax/e-receipts/credentials?companyId=${encodeURIComponent(companyId)}`);
  }

  // ---- What the readiness screens read from other modules, each behind its own permission ------

  /** The units of measure with the authority's code of a country (`inv.units` View). */
  units(country: string) {
    return this.get<UnitDto[]>('/api/inventory/units', { country });
  }
  /** Items with their GS1 / EGS code (`inv.items` View). */
  items(search: string, take = 200) {
    return this.get<ItemDto[]>('/api/inventory/items', { search, take, includeInactive: false });
  }
  /** The tills' e-receipts, oldest first (`pos.sales` View). */
  eReceipts(companyId: string, state?: EReceiptState | null, take = 200) {
    return this.get<EReceiptDto[]>('/api/pos/e-receipts', { companyId, state, take });
  }
}
