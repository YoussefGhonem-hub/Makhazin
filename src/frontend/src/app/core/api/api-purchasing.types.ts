// Short names for the purchasing module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the purchasing screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

// Shared shapes
export type PuCopyLine = S['PurchasingCopyLine'];
export type PuRemainingLine = S['RemainingLine'];
export type PuLedgerEntry = S['LedgerEntryInfo'];
export type PuPartnerItem = S['PartnerItemInfo'];
export type PuSettlement = S['SettlementInfo'];
export type PuFlowInfo = S['FlowInfo'];

// Requests
export type RequestDto = S['RequestDto'];
export type RequestLineDto = S['RequestLineDto'];
export type RequestOrigin = S['RequestOrigin'];
export type SaveRequestBody = S['SaveRequestBody'];
export type SaveRequestLine = S['SaveRequestLine'];
export type RfqFromRequestBody = S['RfqFromRequestBody'];
export type OrderFromRequestBody = S['OrderFromRequestBody'];

// RFQs
export type RfqDto = S['RfqDto'];
export type RfqLineDto = S['RfqLineDto'];
export type RfqVendorDto = S['RfqVendorDto'];
export type RfqQuoteDto = S['RfqQuoteDto'];
export type RfqVendorStatus = S['RfqVendorStatus'];
export type SaveRfqBody = S['SaveRfqBody'];
export type SaveRfqLine = S['SaveRfqLine'];
export type SaveRfqResponseBody = S['SaveRfqResponseBody'];
export type RfqQuoteInput = S['RfqQuoteInput'];
export type RfqComparisonDto = S['RfqComparisonDto'];
export type ComparisonLineDto = S['ComparisonLineDto'];
export type ComparisonQuoteDto = S['ComparisonQuoteDto'];
export type ComparisonVendorDto = S['ComparisonVendorDto'];
export type AwardBody = S['AwardBody'];
export type AwardLine = S['AwardLine'];
export type SendRfqBody = S['SendRfqBody'];

// Orders
export type OrderDto = S['OrderDto'];
export type OrderLineDto = S['OrderLineDto'];
export type OrderLineProgressDto = S['PurchasingOrderLineProgressDto'];
export type PuPriceSource = S['PurchasingPriceSource'];
export type SaveOrderBody = S['SaveOrderBody'];
export type SaveOrderLine = S['SaveOrderLine'];
export type CloseOrderBody = S['PurchasingCloseOrderBody'];
export type ReceiptFromOrderBody = S['ReceiptFromOrderBody'];
export type BillFromOrderBody = S['BillFromOrderBody'];
export type PriceDefault = S['PriceDefault'];
export type OrderConfirmation = S['OrderConfirmation'];
export type ConfirmationBody = S['ConfirmationBody'];

// Receipts
export type ReceiptDto = S['PurchasingReceiptDto'];
export type ReceiptLineDto = S['PurchasingReceiptLineDto'];
export type ReceiptLotDto = S['ReceiptLotDto'];
export type SaveReceiptBody = S['SaveReceiptBody'];
export type SaveReceiptLine = S['SaveReceiptLine'];
export type ReceiptLotBody = S['ReceiptLotBody'];
export type ReceiptScanDto = S['ReceiptScanDto'];
export type ReturnFromReceiptBody = S['ReturnFromReceiptBody'];

// Bills, holds and payments
export type BillDto = S['BillDto'];
export type BillLineDto = S['BillLineDto'];
export type BillLineKind = S['BillLineKind'];
export type SaveBillBody = S['SaveBillBody'];
export type SaveBillLine = S['SaveBillLine'];
export type BillFromReceiptsBody = S['BillFromReceiptsBody'];
export type HoldDto = S['HoldDto'];
export type HoldStatus = S['HoldStatus'];
export type MatchStatus = S['MatchStatus'];
export type MatchExceptionDto = S['MatchExceptionDto'];
export type MatchExceptionKind = S['MatchExceptionKind'];
export type ApplyAdvancesBody = S['ApplyAdvancesBody'];

// Returns and debit notes
export type ReturnDto = S['PurchasingReturnDto'];
export type ReturnLineDto = S['PurchasingReturnLineDto'];
export type SaveReturnBody = S['PurchasingSaveReturnBody'];
export type SaveReturnLine = S['PurchasingSaveReturnLine'];
export type DebitNoteDto = S['DebitNoteDto'];
export type DebitNoteLineDto = S['DebitNoteLineDto'];
export type DebitNoteLineKind = S['DebitNoteLineKind'];
export type SaveDebitNoteBody = S['SaveDebitNoteBody'];
export type SaveDebitNoteLine = S['SaveDebitNoteLine'];

// Landed cost
export type LandedCostDto = S['LandedCostDto'];
export type LandedCostChargeDto = S['LandedCostChargeDto'];
export type LandedCostTargetDto = S['LandedCostTargetDto'];
export type SaveLandedCostBody = S['SaveLandedCostBody'];
export type SaveLandedCostCharge = S['SaveLandedCostCharge'];
export type SaveLandedCostTarget = S['SaveLandedCostTarget'];
export type LandedCostPreviewLine = S['LandedCostPreviewLine'];
export type AllocationMethod = S['AllocationMethod'];
export type ChargeKind = S['ChargeKind'];

// Settings, tolerances and price lists
export type PurchasingSettingsDto = S['PurchasingSettingsDto'];
export type ToleranceDto = S['ToleranceDto'];
export type SaveToleranceRequest = S['SaveToleranceRequest'];
export type BillFxTreatment = S['BillFxTreatment'];
export type CreatorPaymentPolicy = S['CreatorPaymentPolicy'];
export type VendorPriceDto = S['VendorPriceDto'];
export type SaveVendorPriceRequest = S['SaveVendorPriceRequest'];
/** An item's approved vendor with its last purchase price (P9's `GET /api/inventory/items/{id}/vendors`). */
export type PuItemVendorDto = S['ItemVendorDto'];

// Reports
export type OpenOrdersReport = S['PurchasingOpenOrdersReport'];
export type OpenOrderRow = S['PurchasingOpenOrderRow'];
export type PurchasesReport = S['PurchasesReport'];
export type PurchasesRow = S['PurchasesRow'];
export type PriceHistoryRow = S['PriceHistoryRow'];
export type GrniReport = S['GrniReport'];
export type GrniRow = S['GrniRow'];
export type HoldRow = S['HoldRow'];
export type VendorRatingDto = S['VendorRatingDto'];
