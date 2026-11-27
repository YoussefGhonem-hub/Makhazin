// Short names for the treasury module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the treasury screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type TreasuryAccountDto = S['TreasuryAccountDto'];
export type TreasuryAccountKind = S['TreasuryAccountKind'];
export type SaveTreasuryAccountRequest = S['SaveTreasuryAccountRequest'];
export type AccountUserDto = S['AccountUserDto'];
export type ChequeBookDto = S['ChequeBookDto'];
export type AddChequeBookRequest = S['AddChequeBookRequest'];

export type ExpenseCategoryDto = S['ExpenseCategoryDto'];
export type SaveExpenseCategoryRequest = S['SaveExpenseCategoryRequest'];
export type CustodianDto = S['CustodianDto'];
export type SaveCustodianRequest = S['SaveCustodianRequest'];
export type CustodyDto = S['CustodyDto'];
export type CustodyEntryDto = S['CustodyEntryDto'];
export type TreasurySettingsDto = S['TreasurySettingsDto'];
export type TreasurySaveSettingsRequest = S['TreasurySaveSettingsRequest'];

export type PaymentMethod = S['PaymentMethod'];
export type VoucherLineKind = S['VoucherLineKind'];
export type VoucherDto = S['VoucherDto'];
export type VoucherLineDto = S['VoucherLineDto'];
export type VoucherChequeDto = S['VoucherChequeDto'];
export type SaveVoucherRequest = S['SaveVoucherRequest'];
export type SaveVoucherLine = S['SaveVoucherLine'];
export type ChequeDetails = S['ChequeDetails'];
export type LedgerEntryInfo = S['LedgerEntryInfo'];
export type TreasuryTransferDto = S['TreasuryTransferDto'];
export type SaveTransferRequest = S['SaveTransferRequest'];
export type CustodySettlementDto = S['CustodySettlementDto'];
export type CustodyLineDto = S['CustodyLineDto'];
export type SaveCustodySettlementRequest = S['SaveCustodySettlementRequest'];
export type SaveCustodyLine = S['SaveCustodyLine'];

export type IncomingChequeDto = S['IncomingChequeDto'];
export type IncomingChequeStatus = S['IncomingChequeStatus'];
export type OutgoingChequeDto = S['OutgoingChequeDto'];
export type OutgoingChequeStatus = S['OutgoingChequeStatus'];
export type ChequeEventDto = S['ChequeEventDto'];

export type TreasuryStatementDto = S['TreasuryStatementDto'];
export type TreasuryStatementLineDto = S['TreasuryStatementLineDto'];
export type StatementDetailDto = S['StatementDetailDto'];
export type ReconciliationDto = S['ReconciliationDto'];
export type ReconciliationLineDto = S['ReconciliationLineDto'];
export type ReconciliationMatchDto = S['ReconciliationMatchDto'];
export type ReconciliationSummaryDto = S['ReconciliationSummaryDto'];
export type MatchSuggestionDto = S['MatchSuggestionDto'];
export type StatementEntryKind = S['StatementEntryKind'];
export type StatementEntryRequest = S['StatementEntryRequest'];
export type CreateReconciliationRequest = S['CreateReconciliationRequest'];
export type SuggestedPair = S['SuggestedPair'];

export type CashBookDto = S['CashBookDto'];
export type BookLineDto = S['BookLineDto'];
export type ChequeReport = S['ChequeReport'];
export type ChequeReportRow = S['ChequeReportRow'];
export type CustodyReport = S['CustodyReport'];
export type CustodyRow = S['CustodyRow'];
export type ReconciliationStatusRow = S['ReconciliationStatusRow'];

/** The three vouchers that share one screen (`/treasury/receipts`, `/payments`, `/expenses`). */
export type VoucherPath = 'receipts' | 'payments' | 'expenses';

/** A row of the `tr.receipts`, `tr.payments` and `tr.expenses` lists. */
export interface VoucherRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  documentDate: string;
  branchId: string;
  accountName: string;
  method: PaymentMethod;
  currencyCode: string;
  amount: number;
  partyName: string | null;
  description: string | null;
  isReversal: boolean;
}

/** A row of the `tr.accounts` list. */
export interface TreasuryAccountRow {
  id: string;
  kind: TreasuryAccountKind;
  code: string;
  nameAr: string;
  nameEn: string;
  branchId: string;
  currencyCode: string;
  bankName: string | null;
  accountNumber: string | null;
  isActive: boolean;
  /** Added by the screen from the accounts endpoint (the list engine has no balances). */
  balance?: number | null;
}

/** A row of the `tr.transfers` list. */
export interface TransferRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  documentDate: string;
  fromAccount: string;
  toAccount: string;
  currencyCode: string;
  amount: number;
  toCurrencyCode: string;
  toAmount: number;
  useInTransit: boolean;
  received: boolean;
}

/** A row of the `tr.custodySettlements` list. */
export interface CustodySettlementRow {
  id: string;
  number: string | null;
  draftReference?: string;
  status: string;
  documentDate: string;
  custodianName: string;
  currencyCode: string;
  expensesTotal: number;
  returnedAmount: number;
  reimbursedAmount: number;
}

/** A row of the `tr.incomingCheques` list. */
export interface IncomingChequeRow {
  id: string;
  number: string;
  bankName: string | null;
  drawer: string | null;
  receivedOn: string;
  dueDate: string;
  amount: number;
  currencyCode: string;
  status: IncomingChequeStatus;
  sourceNumber: string | null;
}

/** A row of the `tr.outgoingCheques` list. */
export interface OutgoingChequeRow {
  id: string;
  number: string;
  payee: string | null;
  issuedOn: string;
  dueDate: string;
  amount: number;
  currencyCode: string;
  status: OutgoingChequeStatus;
  sourceNumber: string | null;
}
