import { HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient, toParams } from './api';
import type {
  CashReasonDto,
  CustomerLookupDto,
  DeviceHeartbeatRequest,
  DeviceHeartbeatResponse,
  DeviceStatusDto,
  EReceiptDto,
  EReceiptState,
  ForceCloseRequest,
  NegativeStockReportDto,
  PosDeviceDto,
  PosLedgerEntryDto,
  PosReceiptDto,
  PosRegisterDeviceRequest,
  PosRegisteredDeviceDto,
  PosSettingsDto,
  PosSnapshotDto,
  QuickCustomerBody,
  ReceiptPrintModelDto,
  ReturnableReceiptDto,
  RevokeDeviceRequest,
  SaveCashReasonRequest,
  SavePosSettingsRequest,
  SaveTerminalRequest,
  ShiftDto,
  ShiftReportDto,
  SyncRequest,
  SyncResponse,
  TerminalDto,
  VerifyOverrideRequest,
  VerifyOverrideResult,
} from './api-pos.types';

/** The registered device a till call names (ADR 0015 §3: `X-Pos-Device`, `X-Pos-Key`). */
export interface PosDeviceCredentials {
  deviceId: string;
  key: string;
}

export interface NegativeStockQuery {
  companyId: string;
  from: string;
  to: string;
  terminalId?: string | null;
  itemId?: string | null;
  offlineOnly?: boolean;
}

export interface EReceiptQuery {
  companyId: string;
  state?: EReceiptState | null;
  deviceId?: string | null;
  from?: string | null;
  to?: string | null;
  take?: number;
}

/**
 * P13 Point of sale (`/api/pos`, ADR 0015).
 * Owned by the pos screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 *
 * Lists (shifts, receipts, cash movements, terminals) go through the P4 list service
 * (`/api/lists/pos.shifts/query`, …: shared/data-grid).
 */
@Injectable({ providedIn: 'root' })
export class PosApi extends ApiClient {
  // ---- Setup (back office) ----
  settings(companyId: string) {
    return this.get<PosSettingsDto>('/api/pos/settings', { companyId });
  }
  saveSettings(companyId: string, body: SavePosSettingsRequest) {
    return this.run(this.http.put<PosSettingsDto>('/api/pos/settings', body, { params: toParams({ companyId }) }));
  }
  cashReasons(companyId?: string | null) {
    return this.get<CashReasonDto[]>('/api/pos/cash-reasons', { companyId });
  }
  createCashReason(body: SaveCashReasonRequest) {
    return this.post<CashReasonDto>('/api/pos/cash-reasons', body);
  }
  updateCashReason(id: string, body: SaveCashReasonRequest) {
    return this.put<CashReasonDto>(`/api/pos/cash-reasons/${id}`, body);
  }
  deleteCashReason(id: string) {
    return this.delete(`/api/pos/cash-reasons/${id}`);
  }
  terminals(branchId?: string | null) {
    return this.get<TerminalDto[]>('/api/pos/terminals', { branchId });
  }
  terminal(id: string) {
    return this.get<TerminalDto>(`/api/pos/terminals/${id}`);
  }
  createTerminal(body: SaveTerminalRequest) {
    return this.post<TerminalDto>('/api/pos/terminals', body);
  }
  updateTerminal(id: string, body: SaveTerminalRequest) {
    return this.put<TerminalDto>(`/api/pos/terminals/${id}`, body);
  }
  deleteTerminal(id: string) {
    return this.delete(`/api/pos/terminals/${id}`);
  }
  /** Registers the browser the call comes from to the terminal; the answer carries the device key, once (`pos.terminals` Edit). */
  registerDevice(terminalId: string, body: PosRegisterDeviceRequest) {
    return this.post<PosRegisteredDeviceDto>(`/api/pos/terminals/${terminalId}/devices`, body);
  }
  device(id: string) {
    return this.get<DeviceStatusDto>(`/api/pos/devices/${id}`);
  }
  revokeDevice(id: string, body: RevokeDeviceRequest) {
    return this.post<PosDeviceDto>(`/api/pos/devices/${id}/revoke`, body);
  }
  activateDeviceEta(id: string) {
    return this.post<PosDeviceDto>(`/api/pos/devices/${id}/eta/activate`);
  }
  /** The signed-in supervisor's own POS PIN (4–8 digits; `sensitive.posOverride`). */
  setPin(pin: string) {
    return this.put('/api/pos/pin', { pin });
  }

  // ---- Shifts, receipts, e-receipts, reports ----
  shift(id: string) {
    return this.get<ShiftDto>(`/api/pos/shifts/${id}`);
  }
  shiftReport(id: string) {
    return this.get<ShiftReportDto>(`/api/pos/shifts/${id}/report`);
  }
  printShiftReport(id: string, templateId?: string | null) {
    return this.download('GET', `/api/pos/shifts/${id}/report/print`, undefined, { templateId });
  }
  exportShiftReport(id: string, format: 'xlsx' | 'pdf', lang: string) {
    return this.download('GET', `/api/pos/shifts/${id}/report/export`, undefined, { format, lang });
  }
  forceCloseShift(id: string, body: ForceCloseRequest) {
    return this.post<ShiftDto>(`/api/pos/shifts/${id}/force-close`, body);
  }
  receipt(id: string) {
    return this.get<PosReceiptDto>(`/api/pos/receipts/${id}`);
  }
  receiptPrintModel(id: string) {
    return this.get<ReceiptPrintModelDto>(`/api/pos/receipts/${id}/print-model`);
  }
  printReceipt(id: string, templateId?: string | null) {
    return this.download('GET', `/api/pos/receipts/${id}/print`, undefined, { templateId });
  }
  eReceipts(query: EReceiptQuery) {
    return this.get<EReceiptDto[]>('/api/pos/e-receipts', { ...query });
  }
  eReceiptsNeedingCorrection(companyId: string) {
    return this.get<EReceiptDto[]>('/api/pos/e-receipts/needs-correction', { companyId });
  }
  eReceipt(id: string) {
    return this.get<EReceiptDto>(`/api/pos/e-receipts/${id}`);
  }
  negativeStock(query: NegativeStockQuery) {
    return this.get<NegativeStockReportDto>('/api/pos/reports/negative-stock', { ...query });
  }
  exportNegativeStock(query: NegativeStockQuery, format: 'xlsx' | 'pdf', lang: string) {
    return this.download('GET', '/api/pos/reports/negative-stock/export', undefined, { ...query, format, lang });
  }

  /** The posted entries of a source (`pos.shift`, `sa.posSale`, `sa.creditNote`): the accounting API, `gl.reports.view`. */
  journalEntries(sourceType: string, sourceId: string) {
    return this.get<PosLedgerEntryDto[]>('/api/accounting/entries', { sourceType, sourceId });
  }

  // ---- The till (every call names the device: X-Pos-Device, X-Pos-Key) ----
  bootstrap(device: PosDeviceCredentials) {
    return this.run(this.http.get<PosSnapshotDto>('/api/pos/device/bootstrap', { headers: deviceHeaders(device) }));
  }
  delta(device: PosDeviceCredentials, cursor: string) {
    return this.run(this.http.get<PosSnapshotDto>('/api/pos/device/delta', { headers: deviceHeaders(device), params: toParams({ cursor }) }));
  }
  sync(device: PosDeviceCredentials, body: SyncRequest) {
    return this.run(this.http.post<SyncResponse>('/api/pos/device/sync', body, { headers: deviceHeaders(device) }));
  }
  heartbeat(device: PosDeviceCredentials, body: DeviceHeartbeatRequest) {
    return this.run(this.http.post<DeviceHeartbeatResponse>('/api/pos/device/heartbeat', body, { headers: deviceHeaders(device) }));
  }
  customersByPhone(device: PosDeviceCredentials, phone: string) {
    return this.run(this.http.get<CustomerLookupDto[]>('/api/pos/device/customers', { headers: deviceHeaders(device), params: toParams({ phone }) }));
  }
  createCustomer(device: PosDeviceCredentials, body: QuickCustomerBody) {
    return this.run(this.http.post<CustomerLookupDto>('/api/pos/device/customers', body, { headers: deviceHeaders(device) }));
  }
  lookupReceipt(device: PosDeviceCredentials, number: string) {
    return this.run(this.http.get<ReturnableReceiptDto>('/api/pos/device/receipts/lookup', { headers: deviceHeaders(device), params: toParams({ number }) }));
  }
  verifySupervisor(device: PosDeviceCredentials, body: VerifyOverrideRequest) {
    return this.run(this.http.post<VerifyOverrideResult>('/api/pos/device/supervisor/verify', body, { headers: deviceHeaders(device) }));
  }
}

function deviceHeaders(device: PosDeviceCredentials): HttpHeaders {
  return new HttpHeaders({ 'X-Pos-Device': device.deviceId, 'X-Pos-Key': device.key });
}
