// Short names for the sales module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the sales screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

// ---- Documents --------------------------------------------------------------------------------
export type SalesDocumentDto = S['SalesDocumentDto'];
export type SalesLineDto = S['SalesLineDto'];
export type SaveSalesBody = S['SaveSalesBody'];
export type SaveSalesLine = S['SaveSalesLine'];
export type SavePaymentLine = S['SavePaymentLine'];
export type SalesPaymentDto = S['PaymentDto'];
export type PaymentMethod = S['PaymentMethod'];
export type SalesPriceSource = S['SalesPriceSource'];
export type CreditStatus = S['CreditStatus'];
export type InvoiceKind = NonNullable<S['InvoiceKind']>;
export type EInvoiceStatus = S['EInvoiceStatus'];
export type EInvoiceDto = S['EInvoiceDto'];
export type QuotationResponseDto = S['QuotationResponseDto'];
export type QuotationResponseBody = S['QuotationResponseBody'];
export type SalesOrderLineProgressDto = S['SalesOrderLineProgressDto'];
export type InvoiceLineProgress = S['InvoiceLineProgress'];
export type SalesCopyLine = S['SalesCopyLine'];
export type OrderFromQuotationBody = S['OrderFromQuotationBody'];
export type DeliveryFromOrderBody = S['DeliveryFromOrderBody'];
export type InvoiceFromOrderBody = S['InvoiceFromOrderBody'];
export type InvoiceFromDeliveriesBody = S['InvoiceFromDeliveriesBody'];
export type ReturnFromInvoiceBody = S['ReturnFromInvoiceBody'];
export type SalesCloseOrderBody = S['SalesCloseOrderBody'];
export type CreditCheckResult = S['CreditCheckResult'];

export type DeliveryDto = S['DeliveryDto'];
export type DeliveryLineDto = S['DeliveryLineDto'];
export type DeliveryLotDto = S['DeliveryLotDto'];
export type SaveDeliveryBody = S['SaveDeliveryBody'];
export type SaveDeliveryLine = S['SaveDeliveryLine'];
export type PendingDeliveryDto = S['PendingDeliveryDto'];
export type FlowInfo = S['FlowInfo'];

export type SalesReturnDto = S['SalesReturnDto'];
export type SalesReturnLineDto = S['SalesReturnLineDto'];
export type SalesSaveReturnBody = S['SalesSaveReturnBody'];
export type SalesSaveReturnLine = S['SalesSaveReturnLine'];

export type CreditNoteDto = S['CreditNoteDto'];
export type CreditNoteLineDto = S['CreditNoteLineDto'];
export type CreditNoteLineKind = S['CreditNoteLineKind'];
export type SaveCreditNoteBody = S['SaveCreditNoteBody'];
export type SaveCreditNoteLine = S['SaveCreditNoteLine'];

export type OpenInvoiceDto = S['OpenInvoiceDto'];
export type DueInvoicesDto = S['DueInvoicesDto'];
export type DueInvoiceDto = S['DueInvoiceDto'];

// ---- Prices, discounts, reps, customers, settings ------------------------------------------------
export type PriceListDto = S['PriceListDto'];
export type PriceListKind = S['PriceListKind'];
export type PriceListLineInfo = S['PriceListLineInfo'];
export type PriceListLineBody = S['PriceListLineBody'];
export type SavePriceListRequest = S['SavePriceListRequest'];
export type ItemPriceInfo = S['ItemPriceInfo'];
export type SaveItemPriceRequest = S['SaveItemPriceRequest'];
export type ResolvedPrice = S['ResolvedPrice'];
export type DiscountRuleDto = S['DiscountRuleDto'];
export type DiscountKind = S['DiscountKind'];
export type SaveDiscountRuleRequest = S['SaveDiscountRuleRequest'];
export type RepDto = S['RepDto'];
export type RepRateBody = S['RepRateBody'];
export type SaveRepRequest = S['SaveRepRequest'];
export type CommissionBasis = S['CommissionBasis'];
export type TargetDto = S['TargetDto'];
export type TargetBody = S['TargetBody'];
export type CustomerProfileDto = S['CustomerProfileDto'];
export type SaveCustomerProfileRequest = S['SaveCustomerProfileRequest'];
export type CustomerCreditControl = S['CustomerCreditControl'];
export type CustomerCreditDto = S['CustomerCreditDto'];
export type CreditControlMode = S['CreditControlMode'];
export type SalesSettings = S['SalesSettings'];
export type SalesSaveSettingsRequest = S['SalesSaveSettingsRequest'];
export type ExceptionAction = S['ExceptionAction'];
export type ReservationPolicy = S['ReservationPolicy'];

// ---- Reports ------------------------------------------------------------------------------------
export type SalesAnalysisReport = S['SalesAnalysisReport'];
export type SalesAnalysisRow = S['SalesAnalysisRow'];
export type InvoiceMarginRow = S['InvoiceMarginRow'];
export type SalesOpenOrdersReport = S['SalesOpenOrdersReport'];
export type SalesOpenOrderRow = S['SalesOpenOrderRow'];
export type CommissionReport = S['CommissionReport'];
export type CommissionRow = S['CommissionRow'];

// ---- Reference data of other modules the sales screens read (rules per item group or customer group) ----------------------
export type ItemGroupDto = S['MasterDto'];
export type CustomerGroupDto = S['PartnerGroupDto'];

// ---- The journal of a posted sales document (P5's ledger, read by source) -------------------------------------------------
export type SalesJournalEntryDto = S['LedgerEntryDto'];
