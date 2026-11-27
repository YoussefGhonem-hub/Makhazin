import { signal, type Provider } from '@angular/core';
import { PosApi } from '../../../../core/api/api-pos';
import type {
  CatalogItem,
  DeviceNumbersDto,
  PosDeviceDto,
  PosSnapshotDto,
  ScaleBarcodeFormatInfo,
  SnapshotCustomer,
  SyncItem,
} from '../../../../core/api/api-pos.types';
import { SessionService } from '../../../../core/session/session.service';
import type { TillDeviceRecord } from './till-device';
import { TILL_NOW, TILL_RANDOM } from './till-env';
import { TillSession } from './till-session';
import { TILL_STORAGE_FACTORY, TillMetaKeys, memoryTillStorageFactory, tillDbName, type MemoryTillStorage } from './till-storage';

/**
 * Builders and providers for the till data layer's unit tests (no test-runner imports here, so the app build type-checks it too;
 * nothing in the app imports it).
 */
export const TEST_TENANT = 'tenant-1';
export const TEST_DEVICE = 'device-1';

export function deviceDto(overrides: Partial<PosDeviceDto> = {}): PosDeviceDto {
  return {
    id: TEST_DEVICE,
    terminalId: 'terminal-1',
    code: 'T01-02',
    name: 'Till 2',
    sequence: 2,
    registeredAt: '2026-11-01T08:00:00Z',
    registeredBy: 'user-1',
    revokedAt: null,
    revokeReason: null,
    acceptUntil: null,
    lastSeenAt: null,
    lastSyncAt: null,
    lastReceiptSeq: 0,
    lastShiftSeq: 0,
    lastCashSeq: 0,
    trustedDeviceId: null,
    authoritySerial: null,
    hasOpenShift: false,
    etaSerial: 'MKZ-0123456789ABCDEF',
    etaModel: null,
    etaOsVersion: null,
    etaState: 'Pending',
    etaActivatedAt: null,
    heartbeatAt: null,
    pendingReceipts: 0,
    oldestPendingIssuedAt: null,
    ...overrides,
  };
}

export function numbersDto(next: { receipt?: number; shift?: number; cash?: number } = {}, prefix = 'T01-02'): DeviceNumbersDto {
  return {
    prefix,
    nextReceipt: next.receipt ?? 1,
    nextShift: next.shift ?? 1,
    nextCashMovement: next.cash ?? 1,
    receiptFormat: `${prefix}-{seq:000000}`,
    shiftFormat: `${prefix}-S{seq:0000}`,
    cashMovementFormat: `${prefix}-C{seq:0000}`,
  };
}

export function deviceRecord(overrides: Partial<TillDeviceRecord> = {}): TillDeviceRecord {
  return {
    tenantId: TEST_TENANT,
    deviceId: TEST_DEVICE,
    key: 'secret-key',
    code: 'T01-02',
    name: 'Till 2',
    terminalId: 'terminal-1',
    terminalCode: 'T01',
    sequence: 2,
    etaSerial: 'MKZ-0123456789ABCDEF',
    registeredAt: '2026-11-01T08:00:00Z',
    registeredBy: 'user-1',
    revokedAt: null,
    ...overrides,
  };
}

export function catalogItem(id: string, overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id,
    code: id.toUpperCase(),
    nameAr: `صنف ${id}`,
    nameEn: `Item ${id}`,
    type: 'Stockable',
    tracking: 'None',
    baseUnitId: 'u-pcs',
    salesUnitId: null,
    taxCategoryId: null,
    isWeighed: false,
    scaleCode: null,
    isActive: true,
    salesBlocked: false,
    templateId: null,
    units: [],
    barcodes: [],
    updatedAt: null,
    ...overrides,
  } as CatalogItem;
}

export function customer(id: string, mobile: string | null, overrides: Partial<SnapshotCustomer> = {}): SnapshotCustomer {
  return {
    id,
    code: `C-${id}`,
    nameAr: `عميل ${id}`,
    nameEn: `Customer ${id}`,
    mobile,
    phone: null,
    taxNumber: null,
    partnerGroupId: null,
    isActive: true,
    ...overrides,
  };
}

/** EAN-13 weight labels: prefix 20, a 5-digit item code, a 5-digit weight in grams (3 decimals), a check digit. */
export function weightFormat(overrides: Partial<ScaleBarcodeFormatInfo> = {}): ScaleBarcodeFormatInfo {
  return {
    id: 'sf-1',
    code: 'W13',
    nameAr: 'وزن',
    nameEn: 'Weight',
    prefix: '20',
    itemCodeLength: 5,
    valueKind: 'Weight',
    valueLength: 5,
    valueDecimals: 3,
    hasCheckDigit: true,
    totalLength: 13,
    weightUnitCode: 'KG',
    isActive: true,
    ...overrides,
  };
}

export function snapshotDto(overrides: Partial<PosSnapshotDto> = {}): PosSnapshotDto {
  return {
    generatedAt: '2026-11-27T08:00:00Z',
    cursor: 'cursor-1',
    isDelta: false,
    device: deviceDto(),
    numbers: numbersDto(),
    terminal: {
      id: 'terminal-1',
      code: 'T01',
      nameAr: 'كاشير 1',
      nameEn: 'Till 1',
      companyId: 'company-1',
      branchId: 'branch-1',
      warehouseId: 'wh-1',
      cashBoxId: 'box-1',
      requiresTrustedDevice: false,
      oneShiftAtATime: false,
      paymentMethods: [],
    },
    company: {
      id: 'company-1',
      code: 'C1',
      nameAr: 'الشركة',
      nameEn: 'Company',
      country: 'EG',
      baseCurrency: 'EGP',
      currencyDecimals: 2,
      timeZone: 'Africa/Cairo',
    },
    seller: null,
    settings: { glMode: 'PerReceipt', allowOffline: true, shiftAlertHours: 12, receipt: { headerAr: null, headerEn: null, footerAr: null, footerEn: null } },
    cashier: {
      userId: 'user-1',
      displayName: 'Cashier',
      maxDiscountPercent: 10,
      cashPayoutLimit: 100,
      canReturn: false,
      canDiscountAboveLimit: false,
      canOverride: false,
      seesAllShifts: false,
      permissions: ['pos.sales.create'],
    },
    supervisors: [],
    cashReasons: [],
    openShift: null,
    catalog: { generatedAt: '2026-11-27T08:00:00Z', since: null, changed: [], units: [], taxCategories: [], scaleFormats: [] },
    pricing: null,
    taxes: null,
    customers: [],
    customersTruncated: false,
    serverTime: '2026-11-27T08:00:00Z',
    eReceipt: null,
    chainHead: null,
    ...overrides,
  } as PosSnapshotDto;
}

let itemSequence = 0;

/** A sync item of a kind, in a shift. */
export function syncItem(kind: SyncItem['kind'], clientId: string, overrides: Partial<SyncItem> = {}, shiftId = 'shift-1'): SyncItem {
  const base: SyncItem = { kind, clientId, createdAt: '2026-11-27T08:00:00Z', sequence: ++itemSequence, offline: true };
  switch (kind) {
    case 'Customer':
      base.customer = { name: 'Ahmed', mobile: '01012345678' };
      break;
    case 'ShiftOpen':
      base.shiftOpen = { number: 'T01-02-S0001', openingFloat: 500 };
      break;
    case 'Sale':
      base.sale = { shiftId, number: `T01-02-${clientId}`, date: '2026-11-27', lines: [], tenders: [], total: 10, pricesIncludeTax: true, voidedLines: 0, voidedAmount: 0 };
      break;
    case 'Return':
      base.return = { shiftId, number: `T01-02-${clientId}`, date: '2026-11-27', originalReceiptId: 'r-1', lines: [], refunds: [], total: 5 };
      break;
    case 'CashMovement':
      base.cashMovement = { shiftId, number: `T01-02-C${clientId}`, direction: 'Out', reasonId: 'reason-1', amount: 30 };
      break;
    case 'ShiftClose':
      base.shiftClose = { shiftId, counts: [], voidedReceipts: 0, voidedAmount: 0 };
      break;
  }
  // A ShiftOpen's shift is its client id (the client's id becomes the shift's id).
  return { ...base, ...overrides };
}

/** A clock the tests move by hand. */
export class TestClock {
  constructor(public ms = Date.parse('2026-11-27T08:00:00Z')) {}
  advance(ms: number): void {
    this.ms += ms;
  }
}

export interface TillTestingOptions {
  api?: Partial<Record<keyof PosApi, unknown>>;
  clock?: TestClock;
  random?: () => number;
  online?: boolean | (() => Promise<boolean>);
  databases?: Map<string, MemoryTillStorage>;
  tenantId?: string | null;
}

/** Providers: the in-memory storage (one database per name, kept across "reloads"), a fake PosApi, a session, the clock. */
export function provideTillTesting(options: TillTestingOptions = {}): { providers: Provider[]; databases: Map<string, MemoryTillStorage> } {
  const factory = memoryTillStorageFactory(options.databases);
  const clock = options.clock ?? new TestClock();
  const online = options.online ?? true;
  const ensureOnline = typeof online === 'function' ? online : () => Promise.resolve(online);
  const tenantId = options.tenantId === undefined ? TEST_TENANT : options.tenantId;
  return {
    databases: factory.databases,
    providers: [
      { provide: TILL_STORAGE_FACTORY, useValue: factory },
      { provide: PosApi, useValue: options.api ?? {} },
      { provide: TILL_NOW, useValue: () => clock.ms },
      { provide: TILL_RANDOM, useValue: options.random ?? (() => 0.5) },
      { provide: TillSession, useValue: { ensureOnline, tenantId: () => tenantId } },
      { provide: SessionService, useValue: { tenant: signal(tenantId ? { id: tenantId } : null), signedIn: signal(true) } },
    ],
  };
}

/** Writes a device record into the tenant's database (a registered browser). */
export async function seedDevice(databases: Map<string, MemoryTillStorage>, record: TillDeviceRecord = deviceRecord()): Promise<void> {
  const factory = memoryTillStorageFactory(databases);
  const storage = await factory(tillDbName(record.tenantId));
  await storage.put('meta', TillMetaKeys.device, record);
}
