import { Injectable, computed, inject, signal } from '@angular/core';
import { isApiError } from '../../../../core/api/api-error';
import { PosApi } from '../../../../core/api/api-pos';
import type {
  CashReasonDto,
  CatalogItem,
  CatalogSnapshot,
  CatalogUnit,
  CustomerLookupDto,
  DeviceNumbersDto,
  PosDeviceDto,
  PosSnapshotDto,
  PricingSnapshot,
  ScaleBarcodeFormatInfo,
  SnapshotCashier,
  SnapshotCompany,
  SnapshotCustomer,
  SnapshotEReceipt,
  SnapshotSeller,
  SnapshotSettings,
  SnapshotShift,
  SnapshotSupervisor,
  SnapshotTaxes,
  SnapshotTerminal,
} from '../../../../core/api/api-pos.types';
import { normalizeScannedCode, parseScaleBarcode, type ScaleBarcodeReading } from '../engine/scale';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillConnectivity } from './till-connectivity';
import { TillDevice } from './till-device';
import { TILL_NOW, TillError } from './till-env';
import { TillNumbers } from './till-numbers';
import { TillSession } from './till-session';
import { TillDb, TillMetaKeys, type TillEntry } from './till-storage';

/** `catalog.taxCategories` (no alias in api-pos.types.ts). */
export type CatalogTaxCategory = CatalogSnapshot['taxCategories'][number];

/** Everything the till works with besides the items and customers: the snapshot's sections as last received (ADR 0015 §5.1, §14.5). */
export interface TillConfig {
  generatedAt: string;
  terminal: SnapshotTerminal | null;
  company: SnapshotCompany | null;
  seller: SnapshotSeller | null;
  settings: SnapshotSettings | null;
  cashier: SnapshotCashier | null;
  supervisors: SnapshotSupervisor[];
  cashReasons: CashReasonDto[];
  pricing: PricingSnapshot | null;
  taxes: SnapshotTaxes | null;
  /** Null: the company issues no e-receipts. */
  eReceipt: SnapshotEReceipt | null;
  units: CatalogUnit[];
  taxCategories: CatalogTaxCategory[];
  scaleFormats: ScaleBarcodeFormatInfo[];
  openShift: SnapshotShift | null;
  device: PosDeviceDto;
  numbers: DeviceNumbersDto;
  /** More customers changed than the cache holds: find the others online by mobile. */
  customersTruncated: boolean;
}

/** `meta.snapshot`: the configuration and the delta cursor (wiped with the cache). */
export interface TillSnapshotRecord {
  deviceId: string;
  cursor: string;
  config: TillConfig;
  lastRefreshAt: string;
}

/** What a scanned or typed code is. */
export type TillCodeMatch =
  | { kind: 'barcode'; item: CatalogItem; unitId: string; code: string }
  | { kind: 'scale'; item: CatalogItem; reading: ScaleBarcodeReading; code: string }
  | { kind: 'code'; item: CatalogItem; code: string };

interface SearchEntry {
  id: string;
  code: string;
  names: string;
  blocked: boolean;
}

/**
 * The snapshot the till sells from (ADR 0015 §5): the full bootstrap, then deltas with the stored cursor, kept in the till database
 * and in memory indexes (barcode, scale code, item code, search, customer mobile). `load()` restores it all at start, offline.
 *
 * Every answer also corrects the clock (`serverTime`), moves the number series forward (`numbers`) and adopts the server's chain head
 * when the local one is behind (`chainHead`). A revoked device (403 `POS_DEVICE_REVOKED`, or `device.revokedAt`) is marked and the
 * cache wiped.
 */
@Injectable({ providedIn: 'root' })
export class TillData {
  private readonly db = inject(TillDb);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly clock = inject(TillClock);
  private readonly numbers = inject(TillNumbers);
  private readonly chain = inject(TillChain);
  private readonly session = inject(TillSession);
  private readonly connectivity = inject(TillConnectivity);
  private readonly now = inject(TILL_NOW);

  private readonly configState = signal<TillConfig | null>(null);
  private readonly lastRefresh = signal<string | null>(null);
  private readonly refreshingState = signal(false);
  private readonly errorState = signal<unknown>(null);
  private readonly catalogRevision = signal(0);
  private readonly customerRevision = signal(0);
  private cursor: string | null = null;
  private running: Promise<boolean> | null = null;

  private items = new Map<string, CatalogItem>();
  private barcodes = new Map<string, { itemId: string; unitId: string }>();
  private codes = new Map<string, string>();
  private foldedCodes = new Map<string, string>();
  private scaleCodes = new Map<string, string>();
  private searchEntries: SearchEntry[] = [];
  private units = new Map<string, CatalogUnit>();
  private customers = new Map<string, SnapshotCustomer>();
  private phones = new Map<string, Set<string>>();

  readonly config = this.configState.asReadonly();
  /** A snapshot is there (from this run or an earlier one): the till can sell. */
  readonly ready = computed(() => this.configState() !== null);
  readonly lastRefreshAt = this.lastRefresh.asReadonly();
  readonly refreshing = this.refreshingState.asReadonly();
  /** The last refresh's failure (an `ApiError`, a `TillError`), null after a success. */
  readonly error = this.errorState.asReadonly();
  /** Moves on each change of the items (for computed views over {@link item} / {@link search}). */
  readonly catalogVersion = this.catalogRevision.asReadonly();
  readonly customersVersion = this.customerRevision.asReadonly();
  readonly itemCount = computed(() => {
    this.catalogRevision();
    return this.items.size;
  });

  constructor() {
    this.db.onWipe(() => this.forget());
  }

  /** Restores the snapshot, items and customers from the open database (offline start). True when there was one. */
  async load(): Promise<boolean> {
    const storage = this.db.storage;
    const record = await storage.get<TillSnapshotRecord>('meta', TillMetaKeys.snapshot);
    const deviceId = this.device.record()?.deviceId;
    if (!record || (deviceId && record.deviceId !== deviceId)) {
      this.forget();
      return false;
    }
    const [items, customers] = await Promise.all([storage.getAll<CatalogItem>('items'), storage.getAll<SnapshotCustomer>('customers')]);
    this.cursor = record.cursor;
    this.lastRefresh.set(record.lastRefreshAt);
    this.items = new Map(items.map((i) => [i.id, i]));
    this.customers = new Map(customers.map((c) => [c.id, c]));
    this.setConfig(record.config);
    this.indexItems();
    this.indexCustomers();
    return true;
  }

  /** The full snapshot (first run, or a reinstall). Throws the failure (an `ApiError`, or `TILL_OFFLINE` without a session). */
  async bootstrap(): Promise<void> {
    await this.fetch(true);
  }

  /** A delta from the stored cursor (the full snapshot when there is none or the server answers one). False on a failure ({@link error}). */
  async refresh(): Promise<boolean> {
    try {
      return await this.fetch(false);
    } catch {
      return false;
    }
  }

  private fetch(full: boolean): Promise<boolean> {
    this.running ??= this.doFetch(full).finally(() => (this.running = null));
    return this.running;
  }

  private async doFetch(full: boolean): Promise<boolean> {
    this.refreshingState.set(true);
    try {
      if (!(await this.session.ensureOnline())) {
        throw new TillError('TILL_OFFLINE', 'The server cannot be reached with a session now.');
      }
      const credentials = this.device.credentials();
      const cursor = full ? null : this.cursor;
      const answer = cursor ? await this.api.delta(credentials, cursor) : await this.api.bootstrap(credentials);
      this.connectivity.reportSuccess();
      await this.apply(answer);
      this.errorState.set(null);
      return true;
    } catch (error) {
      this.errorState.set(error);
      this.connectivity.reportFailure(error);
      if (isApiError(error, 'POS_DEVICE_REVOKED')) {
        await this.device.applyRevocation();
      }
      throw error;
    } finally {
      this.refreshingState.set(false);
    }
  }

  /** Applies a bootstrap or delta answer (ADR 0015 §5.2). Exposed for tests and for a snapshot obtained elsewhere. */
  async apply(answer: PosSnapshotDto): Promise<void> {
    const storage = this.db.storage;
    await this.clock.setServerTime(answer.serverTime);
    if (answer.device?.revokedAt) {
      await this.device.applyRevocation();
      return;
    }
    const full = !answer.isDelta;
    const changed = answer.catalog?.changed ?? [];
    const active = changed.filter((i) => i.isActive);
    const dropped = changed.filter((i) => !i.isActive).map((i) => i.id);
    const customers = answer.customers ?? [];

    // The items and customers first, the cursor last: a crash in between leaves the old cursor, and its delta comes again (an upsert).
    if (full) {
      await storage.replace('items', active.map((i): TillEntry<CatalogItem> => [i.id, i]));
      await storage.replace('customers', customers.map((c): TillEntry<SnapshotCustomer> => [c.id, c]));
    } else {
      await storage.putMany('items', active.map((i): TillEntry<CatalogItem> => [i.id, i]));
      await storage.deleteMany('items', dropped);
      await storage.putMany('customers', customers.map((c): TillEntry<SnapshotCustomer> => [c.id, c]));
    }

    const config = mergeConfig(full ? null : this.configState(), answer);
    const lastRefreshAt = new Date(this.now()).toISOString();
    const record: TillSnapshotRecord = { deviceId: answer.device.id, cursor: answer.cursor, config, lastRefreshAt };
    await storage.put('meta', TillMetaKeys.snapshot, record);

    if (full) {
      this.items = new Map(active.map((i) => [i.id, i]));
      this.customers = new Map(customers.map((c) => [c.id, c]));
    } else {
      for (const item of active) this.items.set(item.id, item);
      for (const id of dropped) this.items.delete(id);
      for (const customer of customers) this.customers.set(customer.id, customer);
    }
    this.cursor = answer.cursor;
    this.lastRefresh.set(lastRefreshAt);
    this.setConfig(config);
    this.indexItems();
    this.indexCustomers();

    await this.numbers.merge(answer.numbers, answer.device.id);
    await this.chain.adoptServerHead(answer.chainHead);
    await this.device.refreshFrom(answer.device);
  }

  // ---- Lookups ----

  item(id: string | null | undefined): CatalogItem | null {
    return (id && this.items.get(id)) || null;
  }

  unit(id: string | null | undefined): CatalogUnit | null {
    return (id && this.units.get(id)) || null;
  }

  /**
   * A scanned or typed code, as the server reads one (Inventory `LookupAsync`): an exact barcode of the item or of one of its units
   * (the text normalized first: Arabic digits, spaces), then a scale label read with the catalog's formats and matched by scale code
   * (as printed, or without its leading zeros), then an exact item code.
   */
  findCode(code: string | null | undefined): TillCodeMatch | null {
    const text = normalizeScannedCode(code);
    if (!text) return null;
    const barcode = this.barcodes.get(text);
    const byBarcode = barcode && this.items.get(barcode.itemId);
    if (barcode && byBarcode) {
      return { kind: 'barcode', item: byBarcode, unitId: barcode.unitId, code: text };
    }
    const reading = parseScaleBarcode(text, this.configState()?.scaleFormats ?? []);
    if (reading) {
      const id = this.scaleCodes.get(reading.itemCode) ?? this.scaleCodes.get(reading.itemCode.replace(/^0+/, ''));
      const item = id && this.items.get(id);
      if (item) return { kind: 'scale', item, reading, code: text };
    }
    const id = this.codes.get(text) ?? this.foldedCodes.get(text.toLowerCase());
    const item = id && this.items.get(id);
    return item ? { kind: 'code', item, code: text } : null;
  }

  /**
   * Items whose code or Arabic or English name holds every word of the text (case, diacritics, hamza forms and Arabic digits
   * ignored): sellable ones first, then an exact code, a code that starts with it, a name that starts with it; then by code.
   */
  search(text: string | null | undefined, take = 30): CatalogItem[] {
    const words = foldText(text).split(' ').filter(Boolean);
    if (words.length === 0 || take <= 0) return [];
    const query = words.join(' ');
    const hits: { entry: SearchEntry; rank: number }[] = [];
    for (const entry of this.searchEntries) {
      if (!words.every((w) => entry.code.includes(w) || entry.names.includes(w))) continue;
      const rank =
        (entry.blocked ? 10 : 0) +
        (entry.code === query ? 0 : entry.code.startsWith(query) ? 1 : entry.names.startsWith(query) || entry.names.includes(` ${query}`) ? 2 : 3);
      hits.push({ entry, rank });
    }
    hits.sort((a, b) => a.rank - b.rank || (a.entry.code < b.entry.code ? -1 : a.entry.code > b.entry.code ? 1 : 0));
    return hits.slice(0, take).map((h) => this.items.get(h.entry.id) as CatalogItem);
  }

  /** The first sellable items by code (the till's grid before anything is searched or sold). */
  browse(take = 24): CatalogItem[] {
    if (take <= 0) return [];
    return this.searchEntries
      .filter((e) => !e.blocked)
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
      .slice(0, take)
      .map((e) => this.items.get(e.id) as CatalogItem);
  }

  customer(id: string | null | undefined): SnapshotCustomer | null {
    return (id && this.customers.get(id)) || null;
  }

  /** Cached customers whose mobile or phone is that number, in any Egyptian or Saudi form (the server's `PhoneKeys`); active first. */
  customersByMobile(digits: string | null | undefined): SnapshotCustomer[] {
    const key = phoneKey(digits);
    if (!key) return [];
    const ids = this.phones.get(key);
    if (!ids) return [];
    return [...ids]
      .map((id) => this.customers.get(id))
      .filter((c): c is SnapshotCustomer => !!c)
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  }

  /** A customer found or created online: cached (persisted before it resolves) so the till finds it offline later. */
  async rememberCustomer(customer: CustomerLookupDto | SnapshotCustomer): Promise<SnapshotCustomer> {
    const cached: SnapshotCustomer = {
      id: customer.id,
      code: customer.code,
      nameAr: customer.nameAr,
      nameEn: customer.nameEn,
      mobile: customer.mobile ?? null,
      phone: customer.phone ?? null,
      taxNumber: customer.taxNumber ?? null,
      partnerGroupId: ('partnerGroupId' in customer ? customer.partnerGroupId : null) ?? this.customers.get(customer.id)?.partnerGroupId ?? null,
      isActive: customer.isActive,
    };
    await this.db.storage.put('customers', cached.id, cached);
    this.customers.set(cached.id, cached);
    this.indexCustomers();
    return cached;
  }

  // ---- Internals ----

  private setConfig(config: TillConfig | null): void {
    this.units = new Map((config?.units ?? []).map((u) => [u.id, u]));
    this.configState.set(config);
  }

  private indexItems(): void {
    const barcodes = new Map<string, { itemId: string; unitId: string }>();
    const codes = new Map<string, string>();
    const folded = new Map<string, string>();
    const scale = new Map<string, string>();
    const entries: SearchEntry[] = [];
    for (const item of this.items.values()) {
      for (const b of item.barcodes ?? []) {
        const code = normalizeScannedCode(b.barcode);
        if (code && !barcodes.has(code)) barcodes.set(code, { itemId: item.id, unitId: b.unitId ?? item.baseUnitId });
      }
      if (item.code) {
        codes.set(item.code, item.id);
        const lower = item.code.toLowerCase();
        if (!folded.has(lower)) folded.set(lower, item.id);
      }
      if (item.isWeighed && item.scaleCode && !scale.has(item.scaleCode)) scale.set(item.scaleCode, item.id);
      entries.push({ id: item.id, code: foldText(item.code), names: `${foldText(item.nameAr)} ${foldText(item.nameEn)}`.trim(), blocked: item.salesBlocked });
    }
    this.barcodes = barcodes;
    this.codes = codes;
    this.foldedCodes = folded;
    this.scaleCodes = scale;
    this.searchEntries = entries;
    this.catalogRevision.update((n) => n + 1);
  }

  private indexCustomers(): void {
    const phones = new Map<string, Set<string>>();
    const add = (value: string | null | undefined, id: string) => {
      const key = phoneKey(value);
      if (!key) return;
      let ids = phones.get(key);
      if (!ids) phones.set(key, (ids = new Set()));
      ids.add(id);
    };
    for (const c of this.customers.values()) {
      add(c.mobile, c.id);
      add(c.phone, c.id);
    }
    this.phones = phones;
    this.customerRevision.update((n) => n + 1);
  }

  /** Drops what is held in memory (the cache was wiped). */
  private forget(): void {
    this.cursor = null;
    this.items = new Map();
    this.customers = new Map();
    this.lastRefresh.set(null);
    this.setConfig(null);
    this.indexItems();
    this.indexCustomers();
  }
}

/**
 * The configuration after an answer. A full answer is taken as it is. In a delta (§5.2) the configuration sections — terminal,
 * company, seller, settings, cashier, supervisors, cash reasons and the e-receipt — share one hash and come together, all of them, when
 * any changed (seller and eReceipt may then be null: no tax profile, no e-receipts); pricing and taxes come when changed. The device,
 * numbers, open shift, the catalog's units, tax categories and scale formats and `customersTruncated` always come.
 */
export function mergeConfig(previous: TillConfig | null, answer: PosSnapshotDto): TillConfig {
  const configCame = !previous || answer.terminal != null || answer.company != null || answer.settings != null || answer.cashier != null;
  const take = <K extends keyof TillConfig>(key: K, value: TillConfig[K]): TillConfig[K] => (configCame ? value : (previous as TillConfig)[key]);
  return {
    generatedAt: answer.generatedAt,
    terminal: take('terminal', answer.terminal ?? null),
    company: take('company', answer.company ?? null),
    seller: take('seller', answer.seller ?? null),
    settings: take('settings', answer.settings ?? null),
    cashier: take('cashier', answer.cashier ?? null),
    supervisors: take('supervisors', answer.supervisors ?? []),
    cashReasons: take('cashReasons', answer.cashReasons ?? []),
    eReceipt: take('eReceipt', answer.eReceipt ?? null),
    pricing: answer.pricing ?? previous?.pricing ?? null,
    taxes: answer.taxes ?? previous?.taxes ?? null,
    units: answer.catalog?.units ?? previous?.units ?? [],
    taxCategories: answer.catalog?.taxCategories ?? previous?.taxCategories ?? [],
    scaleFormats: answer.catalog?.scaleFormats ?? previous?.scaleFormats ?? [],
    openShift: answer.openShift ?? null,
    device: answer.device,
    numbers: answer.numbers,
    customersTruncated: answer.customersTruncated ?? false,
  };
}

// ------------------------------------------------------------------------------------------------
// Text and phone keys
// ------------------------------------------------------------------------------------------------

/**
 * Search text: lower case, Latin accents and Arabic tashkeel, tatweel and hamza seats dropped (أ إ آ ٱ → ا, ؤ → و, ئ → ي), ى → ي,
 * ة → ه, Arabic-Indic digits → 0–9, runs of spaces → one.
 */
export function foldText(value: string | null | undefined): string {
  if (!value) return '';
  let out = '';
  for (const c of value.normalize('NFKD')) {
    const u = c.charCodeAt(0);
    if ((u >= 0x0300 && u <= 0x036f) || (u >= 0x064b && u <= 0x065f) || u === 0x0670 || u === 0x0640) continue;
    if (u >= 0x0660 && u <= 0x0669) out += String.fromCharCode(48 + u - 0x0660);
    else if (u >= 0x06f0 && u <= 0x06f9) out += String.fromCharCode(48 + u - 0x06f0);
    else if (u === 0x0671) out += 'ا';
    else if (u === 0x0649) out += 'ي';
    else if (u === 0x0629) out += 'ه';
    else out += c;
  }
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The server's `PhoneKeys.Normalize` (Partners): digits only (Arabic digits read, spaces, dashes, dots, slashes and `+` dropped), the
 * `00` international prefix and the country code (20 Egypt, 966 Saudi Arabia) dropped, then the trunk zeros; null when fewer than 6
 * digits are left or a letter is in it. `010 1234 5678`, `+20 10 1234 5678` and `00201012345678` → `1012345678`; `0551234567`,
 * `+966551234567` → `551234567`.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  if (!phone || phone.trim() === '') return null;
  let digits = '';
  for (const c of phone.replace(/\+/g, '')) {
    const u = c.charCodeAt(0);
    if (u >= 48 && u <= 57) digits += c;
    else if (u >= 0x0660 && u <= 0x0669) digits += String.fromCharCode(48 + u - 0x0660);
    else if (u >= 0x06f0 && u <= 0x06f9) digits += String.fromCharCode(48 + u - 0x06f0);
    else if (c === ' ' || c === '-' || c === '.' || c === '/' || c === '_' || c === '\t') continue;
    else return null;
  }
  if (digits.length === 0) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('20') && digits.length >= 11) digits = digits.slice(2);
  else if (digits.startsWith('966') && digits.length >= 11) digits = digits.slice(3);
  digits = digits.replace(/^0+/, '');
  return digits.length < 6 ? null : digits;
}

