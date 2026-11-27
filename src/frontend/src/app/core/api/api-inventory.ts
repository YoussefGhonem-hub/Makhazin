import { HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiClient, toParams } from './api';
import { ApiError } from './api-error';
import type {
  BarcodeGenerated,
  BarcodeSettingsDto,
  BatchDto,
  BatchInfo,
  ConvertSuggestionsResult,
  CountEntryRequest,
  CountScanDto,
  CountScanRequest,
  CountSheetLineDto,
  CountVarianceDto,
  CountView,
  CreateTransferFromRequest,
  CreateVariantRequest,
  CreatedTransferDto,
  EntryDto,
  FefoDto,
  FlowInfo,
  FlowScanDto,
  FlowStep,
  FlowStepBody,
  FlowStepDto,
  ImportJobDto,
  IntegrityIssue,
  InventoryDocumentDto,
  InventorySettingsDto,
  InventoryTransferDto,
  ItemDto,
  ItemInfo,
  ItemLookupDto,
  ItemVendorDto,
  ItemVendorRequest,
  LabelPrintRequest,
  LabelSourceRequest,
  LabelTemplateDto,
  LocationInfo,
  MasterDto,
  QrPayloadDto,
  RebuildDto,
  ReceiveTransferRequest,
  RemainingRequestLine,
  ReorderRuleDto,
  ReplenishmentRunResult,
  SaveBatchRequest,
  SaveCountRequest,
  SaveDocumentRequest,
  SaveItemRequest,
  SaveLabelTemplateRequest,
  SaveLocationRequest,
  SaveMasterRequest,
  SaveReorderRuleRequest,
  SaveScaleFormatRequest,
  SaveStockTransferRequest,
  SaveTransferRequestBody,
  SaveUnitRequest,
  SaveWarehouseRequest,
  ScaleFormat,
  ScaleParseDto,
  ScanDto,
  SerialInfo,
  StockAvailability,
  StockBalanceInfo,
  TaxCategoryDto,
  TransferRequestDto,
  TransferScanDto,
  TransferWarehouseDto,
  UnitDto,
  WarehouseDto,
} from './api-inventory.types';

/** The simple masters that share one shape: a code, two names, active (categories are a tree, groups may set a costing method). */
export type MasterKind = 'categories' | 'groups' | 'brands';
/** The manual documents and their paths. */
export type InventoryDocumentPath = 'openings' | 'scraps' | 'internal-issues';

const ROOT = '/api/inventory';

/**
 * P9–P10 Inventory (`/api/inventory`, ADR 0010, 0011).
 * Owned by the inventory screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class InventoryApi extends ApiClient {
  /** A file, with the problem of a refused one read from its body (the browser hands it over as a blob), so the screen can say why. */
  protected override async download(method: 'GET' | 'POST', url: string, body?: unknown, params?: Record<string, string | number | boolean | null | undefined>) {
    try {
      const response = await firstValueFrom(this.http.request(method, url, { body, params: toParams(params), responseType: 'blob', observe: 'response' }));
      const match = /filename*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(response.headers.get('Content-Disposition') ?? '');
      return { blob: response.body ?? new Blob(), fileName: match ? decodeURIComponent(match[1] ?? match[2]) : null };
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error instanceof Blob) {
        throw ApiError.from(new HttpErrorResponse({ error: await error.error.text(), status: error.status, statusText: error.statusText, url: error.url ?? undefined }));
      }
      throw ApiError.from(error);
    }
  }

  // ---- Lookups (used by the shared pickers) --------------------------------------------------
  /** Search by code, name or an exact barcode (active items unless asked). */
  items(search: string, take = 20, includeInactive = false) {
    return this.get<ItemDto[]>(`${ROOT}/items`, { search, take, includeInactive });
  }
  item(id: string) {
    return this.get<ItemDto>(`${ROOT}/items/${id}`);
  }
  /** A scanned code: a barcode of the item or one of its units, a scale label, or an item code (404 when nothing matches). */
  lookup(code: string) {
    return this.get<ItemLookupDto>(`${ROOT}/items/lookup`, { code });
  }
  /** Warehouses with their locations. */
  warehouses(companyId?: string | null, branchId?: string | null, includeInactive = false) {
    return this.get<WarehouseDto[]>(`${ROOT}/warehouses`, { companyId, branchId, includeInactive });
  }

  // ---- Items ---------------------------------------------------------------------------------
  /** Codes, names, tracking and units of many items (the lines of a count or a flow), without stock or costs. */
  itemsByIds(ids: readonly string[]) {
    return this.post<ItemInfo[]>(`${ROOT}/items/by-ids`, { ids });
  }
  createItem(body: SaveItemRequest) {
    return this.post<ItemDto>(`${ROOT}/items`, body);
  }
  updateItem(id: string, body: SaveItemRequest) {
    return this.put<ItemDto>(`${ROOT}/items/${id}`, body);
  }
  deleteItem(id: string) {
    return this.delete(`${ROOT}/items/${id}`);
  }
  variants(id: string) {
    return this.get<ItemDto[]>(`${ROOT}/items/${id}/variants`);
  }
  createVariant(id: string, body: CreateVariantRequest) {
    return this.post<ItemDto>(`${ROOT}/items/${id}/variants`, body);
  }
  uploadItemImage(id: string, file: File) {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.put(`${ROOT}/items/${id}/image`, form);
  }
  async itemImage(id: string): Promise<Blob> {
    return (await this.download('GET', `${ROOT}/items/${id}/image`)).blob;
  }
  itemVendors(id: string) {
    return this.get<ItemVendorDto[]>(`${ROOT}/items/${id}/vendors`);
  }
  saveItemVendors(id: string, vendors: ItemVendorRequest[]) {
    return this.put<ItemVendorDto[]>(`${ROOT}/items/${id}/vendors`, { vendors });
  }
  itemStock(id: string, warehouseId?: string | null) {
    return this.get<StockBalanceInfo[]>(`${ROOT}/items/${id}/stock`, { warehouseId });
  }
  itemBatches(id: string, warehouseId?: string | null, inStockOnly = false) {
    return this.get<BatchInfo[]>(`${ROOT}/items/${id}/batches`, { warehouseId, inStockOnly });
  }
  itemSerials(id: string, warehouseId?: string | null, inStockOnly = true) {
    return this.get<SerialInfo[]>(`${ROOT}/items/${id}/serials`, { warehouseId, inStockOnly });
  }
  /** The batches to issue a base quantity from, nearest expiry first, expired ones skipped. */
  fefo(id: string, warehouseId: string, quantity: number, date: string) {
    return this.get<FefoDto>(`${ROOT}/items/${id}/fefo`, { warehouseId, quantity, date });
  }
  generateBarcodes(itemIds: string[] | null, includeUnits: boolean) {
    return this.post<BarcodeGenerated[]>(`${ROOT}/barcodes/generate`, { itemIds, includeUnits });
  }
  qrPayload(itemId: string, options: { unitId?: string | null; batchNumber?: string | null; serialNumber?: string | null } = {}) {
    return this.get<QrPayloadDto>(`${ROOT}/qr-payload`, { itemId, ...options });
  }

  // ---- Units, categories, groups, brands -----------------------------------------------------
  units(country?: string | null) {
    return this.get<UnitDto[]>(`${ROOT}/units`, { country });
  }
  createUnit(body: SaveUnitRequest) {
    return this.post<UnitDto>(`${ROOT}/units`, body);
  }
  updateUnit(id: string, body: SaveUnitRequest) {
    return this.put<UnitDto>(`${ROOT}/units/${id}`, body);
  }
  deleteUnit(id: string) {
    return this.delete(`${ROOT}/units/${id}`);
  }
  masters(kind: MasterKind) {
    return this.get<MasterDto[]>(`${ROOT}/${kind}`);
  }
  createMaster(kind: MasterKind, body: SaveMasterRequest) {
    return this.post<MasterDto>(`${ROOT}/${kind}`, body);
  }
  updateMaster(kind: MasterKind, id: string, body: SaveMasterRequest) {
    return this.put<MasterDto>(`${ROOT}/${kind}/${id}`, body);
  }
  deleteMaster(kind: MasterKind, id: string) {
    return this.delete(`${ROOT}/${kind}/${id}`);
  }

  /** The tax categories an item can carry (P8 owns them; an item only names one). */
  taxCategories() {
    return this.get<TaxCategoryDto[]>('/api/tax/categories');
  }

  // ---- Warehouses and locations --------------------------------------------------------------
  warehouse(id: string) {
    return this.get<WarehouseDto>(`${ROOT}/warehouses/${id}`);
  }
  /** Every active warehouse's name, for the other end of a transfer (no stock, no locations). */
  transferWarehouses(companyId?: string | null) {
    return this.get<TransferWarehouseDto[]>(`${ROOT}/transfer-warehouses`, { companyId });
  }
  createWarehouse(body: SaveWarehouseRequest) {
    return this.post<WarehouseDto>(`${ROOT}/warehouses`, body);
  }
  updateWarehouse(id: string, body: SaveWarehouseRequest) {
    return this.put<WarehouseDto>(`${ROOT}/warehouses/${id}`, body);
  }
  deleteWarehouse(id: string) {
    return this.delete(`${ROOT}/warehouses/${id}`);
  }
  addLocation(warehouseId: string, body: SaveLocationRequest) {
    return this.post<LocationInfo>(`${ROOT}/warehouses/${warehouseId}/locations`, body);
  }
  updateLocation(id: string, body: SaveLocationRequest) {
    return this.put<LocationInfo>(`${ROOT}/locations/${id}`, body);
  }
  deleteLocation(id: string) {
    return this.delete(`${ROOT}/locations/${id}`);
  }

  // ---- Stock ---------------------------------------------------------------------------------
  availability(itemId: string, warehouseId: string) {
    return this.get<StockAvailability>(`${ROOT}/availability`, { itemId, warehouseId });
  }
  batch(id: string) {
    return this.get<BatchDto>(`${ROOT}/batches/${id}`);
  }
  updateBatch(id: string, body: SaveBatchRequest) {
    return this.put<BatchDto>(`${ROOT}/batches/${id}`, body);
  }
  serial(id: string) {
    return this.get<SerialInfo>(`${ROOT}/serials/${id}`);
  }
  entries(sourceType: string, sourceId: string) {
    return this.get<EntryDto[]>(`${ROOT}/entries`, { sourceType, sourceId });
  }

  // ---- The manual documents ------------------------------------------------------------------
  document(path: InventoryDocumentPath, id: string) {
    return this.get<InventoryDocumentDto>(`${ROOT}/${path}/${id}`);
  }
  createDocument(path: InventoryDocumentPath, body: SaveDocumentRequest) {
    return this.post<InventoryDocumentDto>(`${ROOT}/${path}`, body);
  }
  updateDocument(path: InventoryDocumentPath, id: string, body: SaveDocumentRequest) {
    return this.put<InventoryDocumentDto>(`${ROOT}/${path}/${id}`, body);
  }

  // ---- Transfers and transfer requests -------------------------------------------------------
  transfer(id: string) {
    return this.get<InventoryTransferDto>(`${ROOT}/transfers/${id}`);
  }
  createTransfer(body: SaveStockTransferRequest) {
    return this.post<InventoryTransferDto>(`${ROOT}/transfers`, body);
  }
  updateTransfer(id: string, body: SaveStockTransferRequest) {
    return this.put<InventoryTransferDto>(`${ROOT}/transfers/${id}`, body);
  }
  receiveTransfer(id: string, body: ReceiveTransferRequest) {
    return this.post<InventoryTransferDto>(`${ROOT}/transfers/${id}/receive`, body);
  }
  scanTransfer(id: string, code: string) {
    return this.post<TransferScanDto>(`${ROOT}/transfers/${id}/scan`, { code });
  }
  transferRequest(id: string) {
    return this.get<TransferRequestDto>(`${ROOT}/transfer-requests/${id}`);
  }
  createTransferRequest(body: SaveTransferRequestBody) {
    return this.post<TransferRequestDto>(`${ROOT}/transfer-requests`, body);
  }
  updateTransferRequest(id: string, body: SaveTransferRequestBody) {
    return this.put<TransferRequestDto>(`${ROOT}/transfer-requests/${id}`, body);
  }
  remainingOfRequest(id: string) {
    return this.get<RemainingRequestLine[]>(`${ROOT}/transfer-requests/${id}/remaining`);
  }
  transferFromRequest(id: string, body: CreateTransferFromRequest) {
    return this.post<CreatedTransferDto>(`${ROOT}/transfer-requests/${id}/transfer`, body);
  }

  // ---- Counts --------------------------------------------------------------------------------
  count(id: string) {
    return this.get<CountView>(`${ROOT}/counts/${id}`);
  }
  createCount(body: SaveCountRequest) {
    return this.post<CountView>(`${ROOT}/counts`, body);
  }
  updateCount(id: string, body: SaveCountRequest) {
    return this.put<CountView>(`${ROOT}/counts/${id}`, body);
  }
  startCount(id: string) {
    return this.post<CountView>(`${ROOT}/counts/${id}/start`);
  }
  closeCount(id: string) {
    return this.post<CountView>(`${ROOT}/counts/${id}/close`);
  }
  reopenCount(id: string) {
    return this.post<CountView>(`${ROOT}/counts/${id}/reopen`);
  }
  countEntry(id: string, body: CountEntryRequest) {
    return this.post<CountSheetLineDto>(`${ROOT}/counts/${id}/entries`, body);
  }
  countScan(id: string, body: CountScanRequest) {
    return this.post<CountScanDto>(`${ROOT}/counts/${id}/scan`, body);
  }
  recountLine(id: string, lineId: string) {
    return this.post<CountSheetLineDto>(`${ROOT}/counts/${id}/lines/${lineId}/recount`);
  }
  countVariance(id: string) {
    return this.get<CountVarianceDto>(`${ROOT}/counts/${id}/variance`);
  }
  exportVariance(id: string, format: 'xlsx' | 'pdf', lang: string) {
    return this.download('GET', `${ROOT}/counts/${id}/variance/export`, undefined, { format, lang });
  }

  // ---- Warehouse flows -----------------------------------------------------------------------
  flow(id: string) {
    return this.get<FlowInfo>(`${ROOT}/flows/${id}`);
  }
  runFlowStep(id: string, body: FlowStepBody) {
    return this.post<FlowStepDto>(`${ROOT}/flows/${id}/steps`, body);
  }
  scanFlow(id: string, code: string, step: FlowStep) {
    return this.post<FlowScanDto>(`${ROOT}/flows/${id}/scan`, { code, step });
  }
  cancelFlow(id: string, reason: string, date: string, reverse: boolean) {
    return this.post<FlowInfo>(`${ROOT}/flows/${id}/cancel`, { reason, date, reverse });
  }
  pickList(id: string, date: string) {
    return this.download('GET', `${ROOT}/flows/${id}/pick-list`, undefined, { date });
  }

  // ---- Replenishment -------------------------------------------------------------------------
  reorderRules(warehouseId?: string | null, itemId?: string | null) {
    return this.get<ReorderRuleDto[]>(`${ROOT}/replenishment/rules`, { warehouseId, itemId });
  }
  createReorderRule(body: SaveReorderRuleRequest) {
    return this.post<ReorderRuleDto>(`${ROOT}/replenishment/rules`, body);
  }
  updateReorderRule(id: string, body: SaveReorderRuleRequest) {
    return this.put<ReorderRuleDto>(`${ROOT}/replenishment/rules/${id}`, body);
  }
  deleteReorderRule(id: string) {
    return this.delete(`${ROOT}/replenishment/rules/${id}`);
  }
  runReplenishment(companyId: string | null, warehouseId: string | null) {
    return this.post<ReplenishmentRunResult>(`${ROOT}/replenishment/run`, { companyId, warehouseId, notify: true });
  }
  convertSuggestions(suggestionIds: string[], documentDate: string) {
    return this.post<ConvertSuggestionsResult>(`${ROOT}/replenishment/suggestions/convert`, { suggestionIds, documentDate });
  }
  dismissSuggestion(id: string) {
    return this.post(`${ROOT}/replenishment/suggestions/${id}/dismiss`);
  }

  // ---- Scanning, barcodes and labels ---------------------------------------------------------
  scan(code: string, itemId?: string | null, warehouseId?: string | null) {
    return this.post<ScanDto>(`${ROOT}/scan`, { code, itemId, warehouseId });
  }
  barcodeSettings() {
    return this.get<BarcodeSettingsDto>(`${ROOT}/barcode-settings`);
  }
  saveBarcodeSettings(body: BarcodeSettingsDto) {
    return this.put<BarcodeSettingsDto>(`${ROOT}/barcode-settings`, body);
  }
  scaleFormats() {
    return this.get<ScaleFormat[]>(`${ROOT}/scale-formats`);
  }
  createScaleFormat(body: SaveScaleFormatRequest) {
    return this.post<ScaleFormat>(`${ROOT}/scale-formats`, body);
  }
  updateScaleFormat(id: string, body: SaveScaleFormatRequest) {
    return this.put<ScaleFormat>(`${ROOT}/scale-formats/${id}`, body);
  }
  deleteScaleFormat(id: string) {
    return this.delete(`${ROOT}/scale-formats/${id}`);
  }
  parseScaleBarcode(barcode: string) {
    return this.post<ScaleParseDto>(`${ROOT}/scale-formats/parse`, { barcode });
  }
  labelTemplates() {
    return this.get<LabelTemplateDto[]>(`${ROOT}/label-templates`);
  }
  labelTemplate(id: string) {
    return this.get<LabelTemplateDto>(`${ROOT}/label-templates/${id}`);
  }
  createLabelTemplate(body: SaveLabelTemplateRequest) {
    return this.post<LabelTemplateDto>(`${ROOT}/label-templates`, body);
  }
  updateLabelTemplate(id: string, body: SaveLabelTemplateRequest) {
    return this.put<LabelTemplateDto>(`${ROOT}/label-templates/${id}`, body);
  }
  deleteLabelTemplate(id: string) {
    return this.delete(`${ROOT}/label-templates/${id}`);
  }
  printLabels(body: LabelPrintRequest) {
    return this.download('POST', `${ROOT}/labels`, body);
  }
  printLabelsOf(body: LabelSourceRequest) {
    return this.download('POST', `${ROOT}/labels/by-source`, body);
  }

  // ---- Imports with parameters ---------------------------------------------------------------
  /** Uploads a file of an import that needs values next to it; the import wizard goes on from the job. */
  startImport(key: string, file: File, parameters: Record<string, string>) {
    const form = new FormData();
    form.append('file', file, file.name);
    for (const [name, value] of Object.entries(parameters)) form.append(name, value);
    return this.post<ImportJobDto>(`/api/imports/${encodeURIComponent(key)}/upload`, form);
  }

  // ---- Settings and maintenance --------------------------------------------------------------
  settings(companyId: string) {
    return this.get<InventorySettingsDto>(`${ROOT}/settings`, { companyId });
  }
  saveSettings(companyId: string, body: Omit<InventorySettingsDto, 'companyId'>) {
    return this.put<InventorySettingsDto>(`${ROOT}/settings?companyId=${encodeURIComponent(companyId)}`, body);
  }
  checkIntegrity() {
    return this.get<IntegrityIssue[]>(`${ROOT}/maintenance/check`);
  }
  rebuildIntegrity() {
    return this.post<RebuildDto>(`${ROOT}/maintenance/rebuild`);
  }
}
