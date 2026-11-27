// Short names for the accounting module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the accounting screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type AccountDto = S['AccountDto'];
export type AccountType = S['AccountType'];
export type AccountCategory = S['AccountCategory'];
export type NormalBalance = S['NormalBalance'];
export type CashFlowActivity = S['CashFlowActivity'];
export type SaveAccountRequest = S['SaveAccountRequest'];
export type ChartTemplateDto = S['ChartTemplateDto'];
export type AppliedTemplateDto = S['AppliedTemplateDto'];

export type CurrencyDto = S['CurrencyDto'];
export type SaveCurrencyRequest = S['SaveCurrencyRequest'];
export type RateDto = S['RateDto'];
export type SaveRateRequest = S['SaveRateRequest'];
export type RateLookupDto = S['RateLookupDto'];

export type DimensionDto = S['DimensionDto'];
export type DimensionKind = S['DimensionKind'];
export type DimensionValueDto = S['DimensionValueDto'];
export type SaveDimensionRequest = S['SaveDimensionRequest'];
export type SaveDimensionValueRequest = S['SaveDimensionValueRequest'];

export type PostingPurposeDto = S['PostingPurposeDto'];
export type PostingRuleDto = S['PostingRuleDto'];
export type SavePostingRuleRequest = S['SavePostingRuleRequest'];
export type PostingGroupsDto = S['PostingGroupsDto'];
export type PostingGroupInfo = S['PostingGroupInfo'];
export type PostingSuggestionDto = S['PostingSuggestionDto'];
export type ResolvedAccountDto = S['ResolvedAccountDto'];

export type JournalDto = S['JournalDto'];
export type JournalLineDto = S['JournalLineDto'];
export type SaveJournalRequest = S['SaveJournalRequest'];
export type SaveJournalLine = S['SaveJournalLine'];
export type JournalEntryKind = S['JournalEntryKind'];
export type CostCenterShare = S['CostCenterShare'];
export type LedgerEntryInfo = S['LedgerEntryInfo'];
export type LedgerEntryDto = S['LedgerEntryDto'];
export type LedgerEntryLineDto = S['LedgerEntryLineDto'];

export type RecurringEntryDto = S['RecurringEntryDto'];
export type RecurringLineDto = S['RecurringLineDto'];
export type RecurrenceFrequency = S['RecurrenceFrequency'];
export type SaveRecurringEntryRequest = S['SaveRecurringEntryRequest'];

export type FiscalYearDto = S['FiscalYearDto'];
export type FiscalPeriodDto = S['FiscalPeriodDto'];
export type ClosingPreview = S['ClosingPreview'];
export type RevaluationRunDto = S['RevaluationRunDto'];
export type RevaluationDto = S['RevaluationDto'];
export type RevaluationLineDto = S['RevaluationLineDto'];

export type TrialBalanceDto = S['TrialBalanceDto'];
export type TrialBalanceRow = S['TrialBalanceRow'];
export type GeneralLedgerDto = S['GeneralLedgerDto'];
export type LedgerAccountDto = S['LedgerAccountDto'];
export type JournalReportDto = S['JournalReportDto'];
export type StatementDto = S['AccountingStatementDto'];
export type StatementLine = S['StatementLine'];
export type ReportComparison = S['ReportComparison'];
