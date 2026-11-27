// Short names for the pos module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the pos screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

// Setup (ADR 0015 §1–§3)
export type PosSettingsDto = S['PosSettingsDto'];
export type SavePosSettingsRequest = S['SavePosSettingsRequest'];
export type PosGlMode = S['PosGlMode'];
export type CashReasonDto = S['CashReasonDto'];
export type SaveCashReasonRequest = S['SaveCashReasonRequest'];
export type CashCounterKind = S['CashCounterKind'];
export type PosCashDirection = S['PosCashDirection'];
export type TerminalDto = S['TerminalDto'];
export type SaveTerminalRequest = S['SaveTerminalRequest'];
export type PaymentMethodDto = S['PaymentMethodDto'];
export type PaymentMethodBody = S['PaymentMethodBody'];
export type PosPaymentKind = S['PosPaymentKind'];
export type PosDeviceDto = S['DeviceDto'];
export type DeviceNumbersDto = S['DeviceNumbersDto'];
export type DeviceStatusDto = S['DeviceStatusDto'];
export type SyncRecordDto = S['SyncRecordDto'];
export type RevokeDeviceRequest = S['RevokeDeviceRequest'];
export type PosRegisterDeviceRequest = S['PosRegisterDeviceRequest'];
export type PosRegisteredDeviceDto = S['PosRegisteredDeviceDto'];
export type EtaPosState = S['EtaPosState'];

// The till's snapshot (§5.1, §14.5)
export type PosSnapshotDto = S['PosSnapshotDto'];
export type SnapshotTerminal = S['SnapshotTerminal'];
export type SnapshotCompany = S['SnapshotCompany'];
export type SnapshotSeller = S['SnapshotSeller'];
export type SnapshotSettings = S['SnapshotSettings'];
export type SnapshotCashier = S['SnapshotCashier'];
export type SnapshotSupervisor = S['SnapshotSupervisor'];
export type SnapshotShift = S['SnapshotShift'];
export type SnapshotTaxes = S['SnapshotTaxes'];
export type SnapshotCustomer = S['SnapshotCustomer'];
export type SnapshotEReceipt = S['SnapshotEReceipt'];
export type SnapshotChainHead = S['SnapshotChainHead'];
export type SnapshotEtaTaxType = S['SnapshotEtaTaxType'];
export type EtaReceiptSeller = S['EtaReceiptSeller'];
export type EtaBranchAddress = S['EtaBranchAddress'];
export type CatalogSnapshot = S['CatalogSnapshot'];
export type CatalogItem = S['CatalogItem'];
export type CatalogUnit = S['CatalogUnit'];
export type ItemUnitInfo = S['ItemUnitInfo'];
export type ItemBarcodeInfo = S['ItemBarcodeInfo'];
export type ScaleBarcodeFormatInfo = S['ScaleBarcodeFormatInfo'];
export type PricingSnapshot = S['PricingSnapshot'];
export type PriceListInfo = S['PriceListInfo'];
export type ItemPriceInfo = S['ItemPriceInfo'];
export type DiscountRuleInfo = S['DiscountRuleInfo'];
export type CustomerPricingInfo = S['CustomerPricingInfo'];
export type TaxRoundingRules = S['TaxRoundingRules'];
export type TaxCalculationTax = S['TaxCalculationTax'];
export type TaxCodeSnapshot = S['TaxCodeSnapshot'];
export type TaxCategoryInfo = S['TaxCategoryInfo'];

// Sync (§5.3)
export type SyncRequest = S['SyncRequest'];
export type SyncResponse = S['SyncResponse'];
export type SyncItem = S['SyncItem'];
export type SyncItemResult = S['SyncItemResult'];
export type PosSyncKind = S['PosSyncKind'];
export type PosItemStatus = S['PosItemStatus'];
export type PosQueueStatus = S['PosQueueStatus'];
export type CustomerItem = S['CustomerItem'];
export type ShiftOpenItem = S['ShiftOpenItem'];
export type SaleItem = S['SaleItem'];
export type SaleLineItem = S['SaleLineItem'];
export type TenderItem = S['TenderItem'];
export type OverrideItem = S['OverrideItem'];
export type EReceiptItem = S['EReceiptItem'];
export type ReturnItem = S['ReturnItem'];
export type ReturnLineItem = S['ReturnLineItem'];
export type CashMovementItem = S['CashMovementItem'];
export type ShiftCloseItem = S['ShiftCloseItem'];
export type CountItem = S['CountItem'];
export type DeviceHeartbeatRequest = S['DeviceHeartbeatRequest'];
export type DeviceHeartbeatResponse = S['DeviceHeartbeatResponse'];
export type CustomerLookupDto = S['CustomerLookupDto'];
export type QuickCustomerBody = S['QuickCustomerBody'];
export type ReturnableReceiptDto = S['ReturnableReceiptDto'];
export type ReturnableLineDto = S['ReturnableLineDto'];
export type VerifyOverrideRequest = S['VerifyOverrideRequest'];
export type VerifyOverrideResult = S['VerifyOverrideResult'];

/** `data` of a sync result, per kind (ADR 0015 §5.3; the OpenAPI document leaves it untyped). */
export interface SyncEReceiptData {
  id: string;
  uuid: string | null;
  state: EReceiptState;
  chainStatus: EReceiptChainStatus;
  submitBy: string;
  issues: string[];
}
export interface SaleResultData {
  receiptId: string;
  number: string;
  total: number;
  tax: number;
  paid: number;
  tendered: number;
  change: number;
  paymentAdjustment: number;
  journalDeferred: boolean;
  eInvoiceStatus: EInvoiceStatus;
  negativeStockItems?: string[] | null;
  eReceipt?: SyncEReceiptData | null;
}
export interface ReturnResultData {
  receiptId: string;
  number: string;
  creditNoteId: string | null;
  creditNoteNumber: string | null;
  total: number;
  tax: number;
  refunded: number;
  refundAdjustment: number;
  eInvoiceStatus: EInvoiceStatus;
  eReceipt?: SyncEReceiptData | null;
}
export interface ShiftOpenResultData {
  shiftId: string;
  number: string;
  glMode: PosGlMode;
  openingFloat: number;
}
export interface ShiftCloseResultData {
  shiftId: string;
  number: string;
  status: PosShiftStatus;
  cashExpected: number;
  cashCounted: number;
  cashVariance: number;
  missing?: string[] | null;
}
export interface CashMovementResultData {
  id: string;
  number: string;
  posted: boolean;
}
export interface CustomerResultData {
  customerId: string;
  code: string;
  nameAr: string;
  existing: boolean;
}

// Shifts, receipts, reports
export type ShiftDto = S['ShiftDto'];
export type ShiftCountDto = S['ShiftCountDto'];
export type PosShiftStatus = S['PosShiftStatus'];
export type ShiftReportDto = S['ShiftReportDto'];
export type ShiftTotals = S['ShiftTotals'];
export type ShiftMethodTotals = S['ShiftMethodTotals'];
export type ShiftTaxTotals = S['ShiftTaxTotals'];
export type ShiftReportItem = S['ShiftReportItem'];
export type ForceCloseRequest = S['ForceCloseRequest'];
export type PosReceiptDto = S['PosReceiptDto'];
export type PosReceiptLineDto = S['PosReceiptLineDto'];
export type PosReceiptKind = S['PosReceiptKind'];
export type ReceiptPaymentDto = S['ReceiptPaymentDto'];
export type ReceiptTaxDto = S['ReceiptTaxDto'];
export type ReceiptPrintModelDto = S['ReceiptPrintModelDto'];
export type ReceiptPrintLine = S['ReceiptPrintLine'];
export type ReceiptPrintTender = S['ReceiptPrintTender'];
export type EReceiptPrintDto = S['EReceiptPrintDto'];
export type EInvoiceStatus = S['EInvoiceStatus'];
export type EReceiptDto = S['EReceiptDto'];
export type EReceiptState = S['EReceiptState'];
export type EReceiptChainStatus = S['EReceiptChainStatus'];
export type NegativeStockReportDto = S['NegativeStockReportDto'];
export type NegativeStockRow = S['NegativeStockRow'];
export type NegativeStockItem = S['NegativeStockItem'];

/** A posted journal entry of a POS source (a shift, a receipt's sales document), from the accounting API. */
export type PosLedgerEntryDto = S['LedgerEntryDto'];
