// Short names for the partners module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the partners screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type PartnerDto = S['PartnerDto'];
export type PartnerLookupItem = S['PartnerLookupItem'];
export type PartnerRole = S['PartnerRole'];
export type PartnerType = S['PartnerType'];
export type SavePartnerRequest = S['SavePartnerRequest'];
export type PartnerRoleDto = S['PartnerRoleDto'];
export type PartnerAddressDto = S['PartnerAddressDto'];
export type PartnerContactDto = S['PartnerContactDto'];
export type PartnerBankAccountDto = S['PartnerBankAccountDto'];
export type AddressKind = S['AddressKind'];
export type DuplicateWarning = S['DuplicateWarning'];
export type CheckPartnerRequest = S['CheckPartnerRequest'];
export type CheckPartnerResult = S['CheckPartnerResult'];
export type DueInstallment = S['DueInstallment'];

export type PartnerGroupDto = S['PartnerGroupDto'];
export type SavePartnerGroupRequest = S['SavePartnerGroupRequest'];
export type PaymentTermDto = S['PaymentTermDto'];
export type PaymentTermKind = S['PaymentTermKind'];
export type PaymentTermInstallmentDto = S['PaymentTermInstallmentDto'];
export type SavePaymentTermRequest = S['SavePaymentTermRequest'];

export type PartnerItemInfo = S['PartnerItemInfo'];
export type PartnerEntryKind = S['PartnerEntryKind'];
export type PartnerBalance = S['PartnerBalance'];
export type CreditExposure = S['CreditExposure'];
export type LedgerEntryDetailDto = S['LedgerEntryDetailDto'];
export type PaymentHoldDto = S['PaymentHoldDto'];

export type SettlementInfo = S['SettlementInfo'];
export type SettlementKind = S['SettlementKind'];
export type SettlementStatus = S['SettlementStatus'];
export type SettlementAllocation = S['SettlementAllocation'];
export type SettlementDetailDto = S['SettlementDetailDto'];
export type SettlementSuggestion = S['SettlementSuggestion'];
export type SettlementSuggestionRequest = S['SettlementSuggestionRequest'];
export type ManualSettlementRequest = S['ManualSettlementRequest'];

export type AgingReport = S['AgingReport'];
export type AgingRow = S['AgingRow'];
export type AgingGroupBy = S['AgingGroupBy'];
export type PartnerReconciliationReport = S['ReconciliationReport'];
export type PartnerReconciliationRow = S['ReconciliationRow'];
export type PartnerDifferenceRow = S['PartnerDifferenceRow'];
export type PartnerStatementDto = S['PartnersStatementDto'];
export type PartnerStatementLineDto = S['PartnersStatementLineDto'];
export type EmailStatementRequest = S['EmailStatementRequest'];

/** A row of the `bp.partners` list. */
export interface PartnerRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  type: PartnerType;
  isCustomer: boolean;
  isVendor: boolean;
  country: string;
  taxNumber: string | null;
  currencyCode: string | null;
  groupName: string | null;
  phone: string | null;
  mobile: string | null;
  isActive: boolean;
}

/** A row of the `bp.openItems` list: every subledger item, open and closed. */
export interface OpenItemRow {
  id: string;
  entryNumber: number;
  companyId: string;
  branchId: string;
  partnerId: string;
  partnerCode: string;
  partnerName: string;
  role: PartnerRole;
  kind: PartnerEntryKind;
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
  date: string;
  dueDate: string;
  currencyCode: string;
  amount: number;
  amountBase: number;
  remaining: number;
  remainingBase: number;
  isOpen: boolean;
  isReversal: boolean;
  onHold: boolean;
}

/** A row of the `bp.settlements` list. */
export interface SettlementRow {
  id: string;
  number: number;
  companyId: string;
  branchId: string;
  partnerId: string;
  partnerName: string;
  role: PartnerRole;
  currencyCode: string;
  date: string;
  kind: SettlementKind;
  status: SettlementStatus;
  amount: number;
  fxDifference: number;
  sourceNumber: string | null;
  unappliedOn: string | null;
}
