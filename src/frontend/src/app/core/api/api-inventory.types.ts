// Short names for the inventory module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the inventory screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

// Items and master data (P9)
export type ItemDto = S['ItemDto'];
export type ItemType = S['ItemType'];
export type ItemTracking = S['ItemTracking'];
export type ItemUnitDto = S['ItemUnitDto'];
export type ItemUnitInfo = S['ItemUnitInfo'];
export type ItemInfo = S['ItemInfo'];
export type ItemBarcodeDto = S['ItemBarcodeDto'];
export type ItemLookupDto = S['ItemLookupDto'];
export type ItemVendorDto = S['ItemVendorDto'];
export type ItemVendorRequest = S['ItemVendorRequest'];
export type ItemCodeType = NonNullable<S['ItemCodeType']>;
export type SaveItemRequest = S['SaveItemRequest'];
export type CreateVariantRequest = S['CreateVariantRequest'];
export type ScaleBarcodeReading = S['ScaleBarcodeReading'];
export type UnitDto = S['UnitDto'];
export type SaveUnitRequest = S['SaveUnitRequest'];
export type MasterDto = S['MasterDto'];
export type SaveMasterRequest = S['SaveMasterRequest'];
export type CostingMethod = NonNullable<S['CostingMethod']>;
export type IssuePolicy = NonNullable<S['IssuePolicy']>;
export type BarcodeGenerated = S['Generated'];
/** P8's tax category, as an item names one. */
export type TaxCategoryDto = S['TaxCategoryDto'];

// Warehouses
export type WarehouseDto = S['WarehouseDto'];
export type SaveWarehouseRequest = S['SaveWarehouseRequest'];
export type LocationInfo = S['LocationInfo'];
export type LocationKind = S['LocationKind'];
export type SaveLocationRequest = S['SaveLocationRequest'];
export type TransferWarehouseDto = S['TransferWarehouseDto'];

// Stock
export type StockBalanceInfo = S['StockBalanceInfo'];
export type BatchInfo = S['BatchInfo'];
export type BatchDto = S['BatchDto'];
export type SaveBatchRequest = S['SaveBatchRequest'];
export type SerialInfo = S['SerialInfo'];
export type FefoDto = S['FefoDto'];
export type BatchAllocation = S['BatchAllocation'];
export type StockAvailability = S['StockAvailability'];
export type EntryDto = S['EntryDto'];
export type LedgerEntryInfo = S['LedgerEntryInfo'];
export type StockMovementKind = S['StockMovementKind'];
export type IntegrityIssue = S['IntegrityIssue'];
export type RebuildDto = S['RebuildDto'];

// The manual documents
export type InventoryDocumentDto = S['DocumentDto'];
export type InventoryDocumentLineDto = S['DocumentLineDto'];
export type SaveDocumentRequest = S['SaveDocumentRequest'];
export type SaveDocumentLine = S['SaveDocumentLine'];

// Transfers and requests (P10)
export type InventoryTransferDto = S['InventoryTransferDto'];
export type TransferLineDto = S['TransferLineDto'];
export type SaveStockTransferRequest = S['SaveStockTransferRequest'];
export type ReceiveTransferRequest = S['InventoryReceiveTransferRequest'];
export type TransferScanDto = S['TransferScanDto'];
export type TransferRequestDto = S['TransferRequestDto'];
export type TransferRequestLineDto = S['TransferRequestLineDto'];
export type SaveTransferRequestBody = S['SaveTransferRequestBody'];
export type CreateTransferFromRequest = S['CreateTransferFromRequest'];
export type CreatedTransferDto = S['CreatedTransferDto'];
export type RemainingRequestLine = S['RemainingRequestLine'];
export type TransitShortageMode = NonNullable<S['TransitShortageMode']>;

// Counts
export type CountDto = S['CountDto'];
export type CountLineDto = S['CountLineDto'];
export type CountSheetLineDto = S['CountSheetLineDto'];
export type CountScope = NonNullable<S['CountScope']>;
export type CountStage = S['CountStage'];
export type CountScanDto = S['CountScanDto'];
export type CountScanRequest = S['CountScanRequest'];
export type CountEntryRequest = S['CountEntryRequest'];
export type CountVarianceDto = S['CountVarianceDto'];
export type CountVarianceLineDto = S['CountVarianceLineDto'];
export type SaveCountRequest = S['SaveCountRequest'];
/** The fields a blind count keeps from its counters: the server leaves them out of its answer. */
type BookFields = 'shortageQuantity' | 'surplusQuantity' | 'shortageValue' | 'surplusValue' | 'reversalOfId' | 'reversedById' | 'stockEntries' | 'ledgerEntries';
export type CountViewLine = CountSheetLineDto & Partial<Omit<CountLineDto, keyof CountSheetLineDto>>;
/** A count as the server answers it: in full, or (a blind count, to a counter) without a book quantity anywhere. */
export type CountView = Omit<CountDto, BookFields | 'lines'> & Partial<Pick<CountDto, BookFields>> & { lines: CountViewLine[] };

// Flows
export type FlowInfo = S['FlowInfo'];
export type FlowLineInfo = S['FlowLineInfo'];
export type FlowPosition = S['FlowPosition'];
export type FlowStep = S['FlowStep'];
export type FlowStepBody = S['FlowStepBody'];
export type FlowStepLine = S['FlowStepLine'];
export type FlowStepDto = S['FlowStepDto'];
export type FlowScanDto = S['FlowScanDto'];

// Replenishment
export type ReorderRuleDto = S['ReorderRuleDto'];
export type SaveReorderRuleRequest = S['SaveReorderRuleRequest'];
export type ReplenishmentRunResult = S['ReplenishmentRunResult'];
export type ConvertSuggestionsResult = S['ConvertSuggestionsResult'];

// Scanning, barcodes and labels
export type ScanDto = S['ScanDto'];
export type QrPayloadDto = S['QrPayloadDto'];
export type BarcodeSettingsDto = S['BarcodeSettingsDto'];
export type ScaleFormat = S['ScaleBarcodeFormatInfo'];
export type SaveScaleFormatRequest = S['SaveScaleFormatRequest'];
export type ScaleParseDto = S['ScaleParseDto'];
export type LabelTemplateDto = S['LabelTemplateDto'];
export type SaveLabelTemplateRequest = S['SaveLabelTemplateRequest'];
export type LabelPrintRequest = S['LabelPrintRequest'];
export type LabelSourceRequest = S['LabelSourceRequest'];

// Imports
export type ImportJobDto = S['ImportJobDto'];

// Settings
export type InventorySettingsDto = S['InventorySettingsDto'];

// Reports
export type StockReport = S['StockReport'];
export type StockReportRow = S['StockReportRow'];
export type ItemCard = S['ItemCard'];
export type ItemCardLine = S['ItemCardLine'];
export type ValuationReport = S['ValuationReport'];
export type ValuationRow = S['ValuationRow'];
export type ExpiringBatchesReport = S['ExpiringBatchesReport'];
export type ExpiringBatchRow = S['ExpiringBatchRow'];
export type SlowMovingReport = S['SlowMovingReport'];
export type SlowMovingRow = S['SlowMovingRow'];
export type StockAgingReport = S['StockAgingReport'];
export type StockAgingRow = S['StockAgingRow'];
export type InTransitReport = S['InTransitReport'];
export type InTransitRow = S['InTransitRow'];
export type TraceabilityReport = S['TraceabilityReport'];
