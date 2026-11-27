import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type { PartnerItemInfo, PartnerRole } from './api-partners.types';
import type {
  AccountUserDto,
  AddChequeBookRequest,
  CashBookDto,
  ChequeBookDto,
  ChequeReport,
  CreateReconciliationRequest,
  CustodianDto,
  CustodyDto,
  CustodySettlementDto,
  ExpenseCategoryDto,
  IncomingChequeDto,
  MatchSuggestionDto,
  OutgoingChequeDto,
  ReconciliationDto,
  ReconciliationStatusRow,
  ReconciliationSummaryDto,
  SaveCustodianRequest,
  SaveCustodySettlementRequest,
  SaveExpenseCategoryRequest,
  SaveTransferRequest,
  SaveTreasuryAccountRequest,
  SaveVoucherRequest,
  StatementDetailDto,
  StatementEntryRequest,
  SuggestedPair,
  TreasuryAccountDto,
  TreasuryAccountKind,
  TreasurySaveSettingsRequest,
  TreasurySettingsDto,
  TreasuryStatementDto,
  TreasuryTransferDto,
  VoucherDto,
  VoucherPath,
} from './api-treasury.types';
import type { components } from './schema';

/**
 * P7 Treasury, banks and cheques (`/api/treasury`, ADR 0008).
 * Owned by the treasury screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class TreasuryApi extends ApiClient {
  /** Cash boxes and bank accounts; `canReceive` / `canPay` say what the current user may do with each. */
  accounts(companyId?: string | null, kind?: TreasuryAccountKind | null, includeInactive = false) {
    return this.get<TreasuryAccountDto[]>('/api/treasury/accounts', { companyId, kind, includeInactive });
  }

  // ---- Cash boxes and bank accounts ----------------------------------------------------------

  account(id: string) {
    return this.get<TreasuryAccountDto>(`/api/treasury/accounts/${id}`);
  }
  createAccount(body: SaveTreasuryAccountRequest) {
    return this.post<TreasuryAccountDto>('/api/treasury/accounts', body);
  }
  updateAccount(id: string, body: SaveTreasuryAccountRequest) {
    return this.put<TreasuryAccountDto>(`/api/treasury/accounts/${id}`, body);
  }
  removeAccount(id: string) {
    return this.delete(`/api/treasury/accounts/${id}`);
  }
  setAccountUsers(id: string, users: AccountUserDto[]) {
    return this.put<TreasuryAccountDto>(`/api/treasury/accounts/${id}/users`, { users });
  }
  chequeBooks(accountId: string) {
    return this.get<ChequeBookDto[]>(`/api/treasury/accounts/${accountId}/cheque-books`);
  }
  addChequeBook(accountId: string, body: AddChequeBookRequest) {
    return this.post<ChequeBookDto>(`/api/treasury/accounts/${accountId}/cheque-books`, body);
  }
  updateChequeBook(bookId: string, isActive: boolean, notes: string | null) {
    return this.put<ChequeBookDto>(`/api/treasury/accounts/cheque-books/${bookId}`, { isActive, notes });
  }

  // ---- Set-up --------------------------------------------------------------------------------

  expenseCategories(companyId?: string | null) {
    return this.get<ExpenseCategoryDto[]>('/api/treasury/expense-categories', { companyId });
  }
  createExpenseCategory(body: SaveExpenseCategoryRequest) {
    return this.post<ExpenseCategoryDto>('/api/treasury/expense-categories', body);
  }
  updateExpenseCategory(id: string, body: SaveExpenseCategoryRequest) {
    return this.put<ExpenseCategoryDto>(`/api/treasury/expense-categories/${id}`, body);
  }
  removeExpenseCategory(id: string) {
    return this.delete(`/api/treasury/expense-categories/${id}`);
  }
  settings(companyId: string) {
    return this.get<TreasurySettingsDto>('/api/treasury/settings', { companyId });
  }
  saveSettings(body: TreasurySaveSettingsRequest) {
    return this.put<TreasurySettingsDto>('/api/treasury/settings', body);
  }

  // ---- Custody -------------------------------------------------------------------------------

  custodians(companyId?: string | null) {
    return this.get<CustodianDto[]>('/api/treasury/custodians', { companyId });
  }
  createCustodian(body: SaveCustodianRequest) {
    return this.post<CustodianDto>('/api/treasury/custodians', body);
  }
  updateCustodian(id: string, body: SaveCustodianRequest) {
    return this.put<CustodianDto>(`/api/treasury/custodians/${id}`, body);
  }
  removeCustodian(id: string) {
    return this.delete(`/api/treasury/custodians/${id}`);
  }
  custody(custodianId: string) {
    return this.get<CustodyDto>(`/api/treasury/custodians/${custodianId}/custody`);
  }
  custodySettlement(id: string) {
    return this.get<CustodySettlementDto>(`/api/treasury/custody-settlements/${id}`);
  }
  createCustodySettlement(body: SaveCustodySettlementRequest) {
    return this.post<CustodySettlementDto>('/api/treasury/custody-settlements', body);
  }
  updateCustodySettlement(id: string, body: SaveCustodySettlementRequest) {
    return this.put<CustodySettlementDto>(`/api/treasury/custody-settlements/${id}`, body);
  }

  // ---- Vouchers and transfers ----------------------------------------------------------------

  voucher(path: VoucherPath, id: string) {
    return this.get<VoucherDto>(`/api/treasury/${path}/${id}`);
  }
  createVoucher(path: VoucherPath, body: SaveVoucherRequest) {
    return this.post<VoucherDto>(`/api/treasury/${path}`, body);
  }
  updateVoucher(path: VoucherPath, id: string, body: SaveVoucherRequest) {
    return this.put<VoucherDto>(`/api/treasury/${path}/${id}`, body);
  }
  /** The open items a receipt (what the partner owes) or a payment (what we owe) can settle. */
  voucherOpenItems(path: 'receipts' | 'payments', companyId: string, partnerId: string, role: PartnerRole, currency: string | null) {
    return this.get<PartnerItemInfo[]>(`/api/treasury/${path}/open-items`, { companyId, partnerId, role, currency });
  }
  transfer(id: string) {
    return this.get<TreasuryTransferDto>(`/api/treasury/transfers/${id}`);
  }
  createTransfer(body: SaveTransferRequest) {
    return this.post<TreasuryTransferDto>('/api/treasury/transfers', body);
  }
  updateTransfer(id: string, body: SaveTransferRequest) {
    return this.put<TreasuryTransferDto>(`/api/treasury/transfers/${id}`, body);
  }
  receiveTransfer(id: string, date: string, notes: string | null) {
    return this.post<TreasuryTransferDto>(`/api/treasury/transfers/${id}/receive`, { date, notes });
  }

  // ---- Cheques -------------------------------------------------------------------------------

  incomingCheque(id: string) {
    return this.get<IncomingChequeDto>(`/api/treasury/cheques/incoming/${id}`);
  }
  depositCheques(chequeIds: string[], bankAccountId: string, date: string) {
    return this.post<IncomingChequeDto[]>('/api/treasury/cheques/incoming/deposit', { chequeIds, bankAccountId, date });
  }
  collectCheque(id: string, date: string) {
    return this.post<IncomingChequeDto>(`/api/treasury/cheques/incoming/${id}/collect`, { date });
  }
  bounceCheque(id: string, date: string, reason: string | null) {
    return this.post<IncomingChequeDto>(`/api/treasury/cheques/incoming/${id}/bounce`, { date, reason });
  }
  outgoingCheque(id: string) {
    return this.get<OutgoingChequeDto>(`/api/treasury/cheques/outgoing/${id}`);
  }
  clearCheque(id: string, date: string) {
    return this.post<OutgoingChequeDto>(`/api/treasury/cheques/outgoing/${id}/clear`, { date });
  }
  cancelCheque(id: string, date: string, reason: string) {
    return this.post<OutgoingChequeDto>(`/api/treasury/cheques/outgoing/${id}/cancel`, { date, reason });
  }
  chequePdf(id: string, templateId?: string | null) {
    return this.download('GET', `/api/treasury/cheques/outgoing/${id}/print`, undefined, { templateId });
  }
  chequeReport(companyId: string) {
    return this.get<ChequeReport>('/api/treasury/reports/cheques', { CompanyId: companyId });
  }

  // ---- Bank statements and reconciliation ----------------------------------------------------

  statements(bankAccountId: string) {
    return this.get<TreasuryStatementDto[]>(`/api/treasury/bank-accounts/${bankAccountId}/statements`);
  }
  statement(id: string) {
    return this.get<StatementDetailDto>(`/api/treasury/statements/${id}`);
  }
  /** Uploads a bank statement (Excel or CSV) with the import's own parameters next to the file. */
  uploadStatement(file: File, parameters: { bankAccountId: string; closingBalance?: number | null; reference?: string | null }) {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('bankAccountId', parameters.bankAccountId);
    if (parameters.closingBalance !== null && parameters.closingBalance !== undefined) form.append('closingBalance', String(parameters.closingBalance));
    if (parameters.reference) form.append('reference', parameters.reference);
    return this.run(this.http.post<components['schemas']['ImportJobDto']>('/api/imports/tr.bankStatement/upload', form));
  }
  reconciliations(bankAccountId: string) {
    return this.get<ReconciliationSummaryDto[]>(`/api/treasury/bank-accounts/${bankAccountId}/reconciliations`);
  }
  createReconciliation(bankAccountId: string, body: CreateReconciliationRequest) {
    return this.post<ReconciliationDto>(`/api/treasury/bank-accounts/${bankAccountId}/reconciliations`, body);
  }
  reconciliation(id: string) {
    return this.get<ReconciliationDto>(`/api/treasury/reconciliations/${id}`);
  }
  removeReconciliation(id: string) {
    return this.delete(`/api/treasury/reconciliations/${id}`);
  }
  suggestions(id: string, windowDays?: number | null) {
    return this.get<MatchSuggestionDto[]>(`/api/treasury/reconciliations/${id}/suggestions`, { windowDays });
  }
  match(id: string, statementLineIds: string[], ledgerLineIds: string[]) {
    return this.post<ReconciliationDto>(`/api/treasury/reconciliations/${id}/matches`, { statementLineIds, ledgerLineIds });
  }
  /** Accepts these suggestions, or all of them. */
  acceptSuggestions(id: string, pairs: SuggestedPair[] | null, windowDays: number | null) {
    return this.post<ReconciliationDto>(`/api/treasury/reconciliations/${id}/matches/accept`, { pairs, windowDays });
  }
  unmatch(id: string, matchId: string) {
    return this.delete<ReconciliationDto>(`/api/treasury/reconciliations/${id}/matches/${matchId}`);
  }
  /** Books a statement line the ledger lacks (bank charges, interest, another account) and matches it. */
  statementEntry(id: string, lineId: string, body: StatementEntryRequest) {
    return this.post<ReconciliationDto>(`/api/treasury/reconciliations/${id}/statement-lines/${lineId}/entry`, body);
  }
  closeReconciliation(id: string) {
    return this.post<ReconciliationDto>(`/api/treasury/reconciliations/${id}/close`);
  }
  /** The movements of a box or bank over a period, with the opening and running balance (the cash or bank book). */
  book(accountId: string, from: string | null, to: string | null) {
    return this.get<CashBookDto>('/api/treasury/reports/book', { accountId, from, to });
  }
  reconciliationStatus(companyId: string) {
    return this.get<ReconciliationStatusRow[]>('/api/treasury/reports/reconciliation-status', { companyId });
  }
}
