import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  AccountDto,
  AppliedTemplateDto,
  ChartTemplateDto,
  ClosingPreview,
  CurrencyDto,
  DimensionDto,
  DimensionKind,
  DimensionValueDto,
  FiscalPeriodDto,
  FiscalYearDto,
  JournalDto,
  LedgerEntryDto,
  PostingGroupsDto,
  PostingPurposeDto,
  PostingRuleDto,
  PostingSuggestionDto,
  RateDto,
  RateLookupDto,
  RecurringEntryDto,
  ResolvedAccountDto,
  RevaluationDto,
  RevaluationRunDto,
  SaveAccountRequest,
  SaveCurrencyRequest,
  SaveDimensionRequest,
  SaveDimensionValueRequest,
  SaveJournalRequest,
  SavePostingRuleRequest,
  SaveRateRequest,
  SaveRecurringEntryRequest,
  StatementDto,
  TrialBalanceDto,
} from './api-accounting.types';

/** The filters of a financial report the home screen reads itself (the report pages go through ReportsApi). */
export interface LedgerReportQuery {
  companyId: string;
  from?: string | null;
  to?: string | null;
  branchId?: string | null;
  compare?: 'None' | 'PreviousPeriod' | 'PreviousYear';
  level?: number | null;
  includeZero?: boolean;
}

/**
 * P5 Accounting (`/api/accounting`, ADR 0006).
 * Owned by the accounting screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class AccountingApi extends ApiClient {
  // ---- Chart of accounts -----------------------------------------------------------------------

  /** The chart of accounts of a company (groups and leaves; the account picker keeps the postable ones). */
  accounts(companyId?: string | null) {
    return this.get<AccountDto[]>('/api/accounting/accounts', { companyId });
  }
  account(id: string) {
    return this.get<AccountDto>(`/api/accounting/accounts/${id}`);
  }
  createAccount(body: SaveAccountRequest) {
    return this.post<AccountDto>('/api/accounting/accounts', body);
  }
  updateAccount(id: string, body: SaveAccountRequest) {
    return this.put<AccountDto>(`/api/accounting/accounts/${id}`, body);
  }
  deleteAccount(id: string) {
    return this.delete(`/api/accounting/accounts/${id}`);
  }
  templates() {
    return this.get<ChartTemplateDto[]>('/api/accounting/templates');
  }
  applyTemplate(key: string, companyId: string) {
    return this.post<AppliedTemplateDto>(`/api/accounting/templates/${encodeURIComponent(key)}/apply`, { companyId });
  }

  // ---- Currencies and rates --------------------------------------------------------------------

  currencies() {
    return this.get<CurrencyDto[]>('/api/accounting/currencies');
  }
  createCurrency(body: SaveCurrencyRequest) {
    return this.post<CurrencyDto>('/api/accounting/currencies', body);
  }
  updateCurrency(code: string, body: SaveCurrencyRequest) {
    return this.put<CurrencyDto>(`/api/accounting/currencies/${encodeURIComponent(code)}`, body);
  }
  rates(companyId: string, currencyCode?: string | null, from?: string | null, to?: string | null) {
    return this.get<RateDto[]>('/api/accounting/rates', { companyId, currencyCode, from, to });
  }
  /** Sets the rate of a currency on a date (replacing it when one exists). */
  saveRate(body: SaveRateRequest) {
    return this.put<RateDto>('/api/accounting/rates', body);
  }
  deleteRate(id: string) {
    return this.delete(`/api/accounting/rates/${id}`);
  }
  /** The company's rate for a currency on a date (`rate` is null when none is entered). */
  rateLookup(companyId: string, currencyCode: string, date: string) {
    return this.get<RateLookupDto>('/api/accounting/rates/lookup', { companyId, currencyCode, date });
  }

  // ---- Dimensions ------------------------------------------------------------------------------

  dimensions() {
    return this.get<DimensionDto[]>('/api/accounting/dimensions');
  }
  updateDimension(kind: DimensionKind, body: SaveDimensionRequest) {
    return this.put<DimensionDto>(`/api/accounting/dimensions/${kind}`, body);
  }
  dimensionValues(kind: DimensionKind, companyId?: string | null) {
    return this.get<DimensionValueDto[]>(`/api/accounting/dimensions/${kind}/values`, { companyId });
  }
  createDimensionValue(kind: DimensionKind, body: SaveDimensionValueRequest) {
    return this.post<DimensionValueDto>(`/api/accounting/dimensions/${kind}/values`, body);
  }
  updateDimensionValue(id: string, body: SaveDimensionValueRequest) {
    return this.put<DimensionValueDto>(`/api/accounting/dimension-values/${id}`, body);
  }
  deleteDimensionValue(id: string) {
    return this.delete(`/api/accounting/dimension-values/${id}`);
  }

  // ---- Posting setup ---------------------------------------------------------------------------

  purposes() {
    return this.get<PostingPurposeDto[]>('/api/accounting/posting-setup/purposes');
  }
  postingGroups() {
    return this.get<PostingGroupsDto>('/api/accounting/posting-setup/groups');
  }
  postingRules(companyId: string) {
    return this.get<PostingRuleDto[]>('/api/accounting/posting-setup', { companyId });
  }
  savePostingRule(body: SavePostingRuleRequest) {
    return this.put<PostingRuleDto>('/api/accounting/posting-setup', body);
  }
  deletePostingRule(id: string) {
    return this.delete(`/api/accounting/posting-setup/${id}`);
  }
  /** The purposes without a company default, each with the country template's account for it. */
  postingSuggestions(companyId: string) {
    return this.get<PostingSuggestionDto[]>('/api/accounting/posting-setup/suggestions', { companyId });
  }
  /** Creates the missing template accounts and maps their purposes (all of them without `purposes`). */
  applyPostingSuggestions(companyId: string, purposes: string[] | null = null) {
    return this.post<string[]>('/api/accounting/posting-setup/suggestions', { companyId, purposes });
  }
  resolvePosting(companyId: string, purpose: string, itemGroupId?: string | null, partnerGroupId?: string | null) {
    return this.get<ResolvedAccountDto>('/api/accounting/posting-setup/resolve', { companyId, purpose, itemGroupId, partnerGroupId });
  }

  // ---- Journals, recurring entries, the posted ledger ------------------------------------------

  journal(id: string) {
    return this.get<JournalDto>(`/api/accounting/journals/${id}`);
  }
  createJournal(body: SaveJournalRequest) {
    return this.post<JournalDto>('/api/accounting/journals', body);
  }
  updateJournal(id: string, body: SaveJournalRequest) {
    return this.put<JournalDto>(`/api/accounting/journals/${id}`, body);
  }
  recurringEntries() {
    return this.get<RecurringEntryDto[]>('/api/accounting/recurring-entries');
  }
  recurringEntry(id: string) {
    return this.get<RecurringEntryDto>(`/api/accounting/recurring-entries/${id}`);
  }
  createRecurringEntry(body: SaveRecurringEntryRequest) {
    return this.post<RecurringEntryDto>('/api/accounting/recurring-entries', body);
  }
  updateRecurringEntry(id: string, body: SaveRecurringEntryRequest) {
    return this.put<RecurringEntryDto>(`/api/accounting/recurring-entries/${id}`, body);
  }
  deleteRecurringEntry(id: string) {
    return this.delete(`/api/accounting/recurring-entries/${id}`);
  }
  entry(id: string) {
    return this.get<LedgerEntryDto>(`/api/accounting/entries/${id}`);
  }
  /** The posted entries of a document (its "journal entry" smart button). */
  entriesOf(sourceType: string, sourceId: string) {
    return this.get<LedgerEntryDto[]>('/api/accounting/entries', { sourceType, sourceId });
  }

  // ---- Fiscal years, year-end close, FX revaluation --------------------------------------------

  fiscalYears(companyId: string) {
    return this.get<FiscalYearDto[]>('/api/accounting/fiscal-years', { companyId });
  }
  /** Opens the fiscal year that holds `date`. */
  createFiscalYear(companyId: string, date: string) {
    return this.post<FiscalYearDto>('/api/accounting/fiscal-years', { companyId, date });
  }
  closePeriod(id: string) {
    return this.post<FiscalPeriodDto>(`/api/accounting/periods/${id}/close`);
  }
  reopenPeriod(id: string) {
    return this.post<FiscalPeriodDto>(`/api/accounting/periods/${id}/reopen`);
  }
  closingPreview(yearId: string) {
    return this.get<ClosingPreview>(`/api/accounting/fiscal-years/${yearId}/closing-preview`);
  }
  closeYear(yearId: string) {
    return this.post<ClosingPreview>(`/api/accounting/fiscal-years/${yearId}/close`);
  }
  reopenYear(yearId: string) {
    return this.post(`/api/accounting/fiscal-years/${yearId}/reopen`);
  }
  revaluations(companyId: string) {
    return this.get<RevaluationRunDto[]>('/api/accounting/fx-revaluations', { companyId });
  }
  previewRevaluation(companyId: string, date: string) {
    return this.post<RevaluationDto>('/api/accounting/fx-revaluations/preview', { companyId, date });
  }
  revalue(companyId: string, date: string) {
    return this.post<RevaluationDto>('/api/accounting/fx-revaluations', { companyId, date });
  }
  cancelRevaluation(id: string) {
    return this.post(`/api/accounting/fx-revaluations/${id}/cancel`);
  }

  // ---- Report figures other screens show -------------------------------------------------------

  incomeStatement(query: LedgerReportQuery) {
    return this.get<StatementDto>('/api/accounting/reports/income-statement', { ...query });
  }
  balanceSheet(query: LedgerReportQuery) {
    return this.get<StatementDto>('/api/accounting/reports/balance-sheet', { ...query });
  }
  trialBalance(query: LedgerReportQuery) {
    return this.get<TrialBalanceDto>('/api/accounting/reports/trial-balance', { ...query });
  }
}
