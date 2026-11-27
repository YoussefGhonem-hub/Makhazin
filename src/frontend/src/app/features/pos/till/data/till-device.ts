import { Injectable, computed, inject, signal } from '@angular/core';
import { PosApi, type PosDeviceCredentials } from '../../../../core/api/api-pos';
import type { PosDeviceDto } from '../../../../core/api/api-pos.types';
import { SessionService } from '../../../../core/session/session.service';
import { TillChain } from './till-chain';
import { TILL_NOW, TillError, isUnsentState } from './till-env';
import { TillNumbers } from './till-numbers';
import { TillDb, TillMetaKeys, type TillStorage } from './till-storage';

/** `meta.device`: this browser registered as a device of a terminal (ADR 0015 §3). The key is the server's, shown once. */
export interface TillDeviceRecord {
  tenantId: string;
  deviceId: string;
  /** `X-Pos-Key`. */
  key: string;
  /** `T01-02`: the prefix of its number series. */
  code: string;
  name: string;
  terminalId: string;
  terminalCode: string;
  sequence: number;
  /** Its ETA POS serial (D11), never changed. */
  etaSerial: string;
  registeredAt: string;
  registeredBy: string | null;
  /** Set when a sync, a delta or a heartbeat said the device is revoked. */
  revokedAt?: string | null;
}

/** What the device reports of itself to the ETA (`posModelFramework`, `posOsVersion`; ADR 0015 §14.5). */
export interface TillDeviceDescription {
  posModelFramework: string;
  posOsVersion: string;
}

/**
 * The registered device of this browser: its id and key (`X-Pos-Device`, `X-Pos-Key` on every till call), its code and ETA serial.
 * One per tenant database; a revoked device keeps its record (its queue still drains) until it is forgotten.
 */
@Injectable({ providedIn: 'root' })
export class TillDevice {
  private readonly db = inject(TillDb);
  private readonly api = inject(PosApi);
  private readonly session = inject(SessionService);
  private readonly numbers = inject(TillNumbers);
  private readonly chain = inject(TillChain);
  private readonly now = inject(TILL_NOW);
  private readonly state = signal<TillDeviceRecord | null>(null);
  private description: Promise<TillDeviceDescription> | null = null;

  readonly record = this.state.asReadonly();
  readonly registered = computed(() => this.state() !== null);
  readonly revoked = computed(() => !!this.state()?.revokedAt);

  /** Reads the record from the open database. */
  async load(): Promise<TillDeviceRecord | null> {
    const record = (await this.db.storage.get<TillDeviceRecord>('meta', TillMetaKeys.device)) ?? null;
    this.state.set(record);
    return record;
  }

  /**
   * Registers this browser on a terminal (`pos.terminals` Edit, signed in). The device key the server shows once is stored before
   * this resolves; the number series start from the server's. Refused when a device that is not revoked is registered here
   * (`TILL_DEVICE_EXISTS`) or the queue still holds items (`TILL_QUEUE_NOT_EMPTY`: a revoked device's sync still answers, drain it
   * first, or discard what it cannot send).
   */
  async register(terminalId: string, name: string): Promise<TillDeviceRecord> {
    const tenantId = this.session.tenant()?.id;
    if (!tenantId) {
      throw new TillError('TILL_NO_TENANT', 'Registering a device needs a signed-in session in a tenant.');
    }
    const storage = await this.db.open(tenantId);
    const existing = await storage.get<TillDeviceRecord>('meta', TillMetaKeys.device);
    if (existing && !existing.revokedAt) {
      throw new TillError('TILL_DEVICE_EXISTS', 'This browser is already a registered device.');
    }
    if (await hasUnsentItems(storage)) {
      throw new TillError('TILL_QUEUE_NOT_EMPTY', 'The queue still holds items of the previous device.');
    }
    const description = await this.describe();
    const answer = await this.api.registerDevice(terminalId, { name, ...description });
    const device = answer.device;
    const record: TillDeviceRecord = {
      tenantId,
      deviceId: device.id,
      key: answer.deviceKey,
      code: device.code,
      name: device.name,
      terminalId: device.terminalId,
      terminalCode: terminalCodeOf(device.code),
      sequence: device.sequence,
      etaSerial: device.etaSerial,
      registeredAt: device.registeredAt,
      registeredBy: device.registeredBy ?? null,
      revokedAt: null,
    };
    // The key exists nowhere else: on disk first.
    await storage.put('meta', TillMetaKeys.device, record);
    this.state.set(record);
    await this.numbers.reset(device.id, answer.numbers);
    await this.chain.reset();
    // Another device's snapshot (catalog, cursor) is not this one's.
    await this.db.wipeCache();
    return record;
  }

  /** `X-Pos-Device` and `X-Pos-Key`. Throws TILL_NO_DEVICE when none is registered. */
  credentials(): PosDeviceCredentials {
    const record = this.state();
    if (!record) {
      throw new TillError('TILL_NO_DEVICE', 'No device is registered in this browser.');
    }
    return { deviceId: record.deviceId, key: record.key };
  }

  /** Keeps the name and code the server has now (a delta's `device`). */
  async refreshFrom(device: PosDeviceDto | null | undefined): Promise<void> {
    const record = this.state();
    if (!device || !record || device.id !== record.deviceId) return;
    if (device.name === record.name && device.code === record.code && device.etaSerial === record.etaSerial && !device.revokedAt) return;
    const next = await this.db.storage.update<TillDeviceRecord | null>('meta', TillMetaKeys.device, (current) =>
      current && current.deviceId === device.id
        ? {
            ...current,
            name: device.name,
            code: device.code,
            terminalCode: terminalCodeOf(device.code),
            etaSerial: device.etaSerial || current.etaSerial,
            revokedAt: current.revokedAt ?? device.revokedAt ?? null,
          }
        : (current ?? null),
    );
    this.state.set(next);
  }

  /** The server said the device is revoked: remembered (the till guard no longer starts offline). */
  async markRevoked(): Promise<void> {
    const at = new Date(this.now()).toISOString();
    const next = await this.db.storage.update<TillDeviceRecord | null>('meta', TillMetaKeys.device, (current) =>
      current ? { ...current, revokedAt: current.revokedAt ?? at } : null,
    );
    this.state.set(next);
  }

  /**
   * ADR 0015 §3: a sync, delta or heartbeat answer said `revoked`: mark the device and wipe the cached catalog and customers (the
   * queue, the receipts, the numbers and the chain stay: what was made before the cut-off still posts).
   */
  async applyRevocation(): Promise<void> {
    await this.markRevoked();
    await this.db.wipeCache();
  }

  /**
   * Forgets the device here (before registering another): the record, its numbers, its chain head and the cached snapshot. Refused
   * while the queue holds items that have not reached the server (`TILL_QUEUE_NOT_EMPTY`: discard them first).
   */
  async forget(): Promise<void> {
    const storage = this.db.storage;
    if (await hasUnsentItems(storage)) {
      throw new TillError('TILL_QUEUE_NOT_EMPTY', 'The queue still holds items of this device.');
    }
    await storage.delete('meta', TillMetaKeys.device);
    this.state.set(null);
    await this.numbers.clear();
    await this.chain.reset();
    await this.db.wipeCache();
  }

  /** The model / framework and OS this browser reports (registration, heartbeat); computed once. */
  describe(): Promise<TillDeviceDescription> {
    this.description ??= describeThisBrowser();
    return this.description;
  }
}

/** `T01` of the device code `T01-02`. */
export function terminalCodeOf(deviceCode: string): string {
  const dash = deviceCode.lastIndexOf('-');
  return dash > 0 ? deviceCode.slice(0, dash) : deviceCode;
}

async function hasUnsentItems(storage: TillStorage): Promise<boolean> {
  const items = await storage.getAll<{ state: string }>('queue');
  return items.some((item) => isUnsentState(item.state));
}

// ------------------------------------------------------------------------------------------------
// The browser's model and OS (ETA posModelFramework / posOsVersion)
// ------------------------------------------------------------------------------------------------

/** `navigator.userAgentData` (Chromium; not in the DOM typings yet). */
interface UaData {
  brands?: readonly { brand: string; version: string }[];
  platform?: string;
  mobile?: boolean;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string; model?: string }>;
}

const APP = 'Makhazin PWA';

async function describeThisBrowser(): Promise<TillDeviceDescription> {
  const nav = globalThis.navigator as (Navigator & { userAgentData?: UaData }) | undefined;
  const data = nav?.userAgentData;
  let platformVersion: string | undefined;
  if (data?.getHighEntropyValues) {
    try {
      platformVersion = (await data.getHighEntropyValues(['platformVersion'])).platformVersion;
    } catch {
      platformVersion = undefined;
    }
  }
  return describeUserAgent(nav?.userAgent ?? '', data ? { brands: data.brands, platform: data.platform, platformVersion } : undefined);
}

/**
 * "Makhazin PWA / Chrome 131" and "Windows 11" from the client hints when the browser has them (they tell Windows 11 from 10), else
 * from a short reading of the user agent.
 */
export function describeUserAgent(
  userAgent: string,
  hints?: { brands?: readonly { brand: string; version: string }[]; platform?: string; platformVersion?: string },
): TillDeviceDescription {
  const browser = browserFromHints(hints?.brands) ?? browserFromUa(userAgent) ?? 'Browser';
  const os = (hints?.platform ? osFromHints(hints.platform, hints.platformVersion) : null) ?? osFromUa(userAgent) ?? 'Unknown OS';
  return { posModelFramework: `${APP} / ${browser}`, posOsVersion: os };
}

function browserFromHints(brands: readonly { brand: string; version: string }[] | undefined): string | null {
  if (!brands?.length) return null;
  const named: Record<string, string> = {
    'Google Chrome': 'Chrome',
    'Microsoft Edge': 'Edge',
    Opera: 'Opera',
    'Samsung Internet': 'Samsung Internet',
    Brave: 'Brave',
    Yandex: 'Yandex',
  };
  for (const [brand, name] of Object.entries(named)) {
    const hit = brands.find((b) => b.brand === brand);
    if (hit) return `${name} ${hit.version}`;
  }
  const chromium = brands.find((b) => b.brand === 'Chromium');
  if (chromium) return `Chromium ${chromium.version}`;
  const other = brands.find((b) => !/not.?a.?brand/i.test(b.brand));
  return other ? `${other.brand} ${other.version}` : null;
}

function osFromHints(platform: string, version: string | undefined): string | null {
  const major = Number.parseInt(version ?? '', 10);
  switch (platform) {
    case 'Windows':
      // Client hints: platformVersion 13+ is Windows 11, 1–10 is Windows 10, 0 is 7/8/8.1.
      if (Number.isFinite(major)) return major >= 13 ? 'Windows 11' : major > 0 ? 'Windows 10' : 'Windows';
      return 'Windows';
    case 'macOS':
      return version ? `macOS ${version.split('.').slice(0, 2).join('.')}` : 'macOS';
    case 'Android':
      return version ? `Android ${version.split('.')[0]}` : 'Android';
    case 'Chrome OS':
    case 'Chromium OS':
      return version ? `ChromeOS ${version.split('.')[0]}` : 'ChromeOS';
    case 'Linux':
      return 'Linux';
    case '':
      return null;
    default:
      return version ? `${platform} ${version}` : platform;
  }
}

function browserFromUa(ua: string): string | null {
  const rules: [RegExp, string][] = [
    [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/SamsungBrowser\/(\d+)/, 'Samsung Internet'],
    [/Firefox\/(\d+)/, 'Firefox'],
    [/FxiOS\/(\d+)/, 'Firefox'],
    [/CriOS\/(\d+)/, 'Chrome'],
    [/Chrome\/(\d+)/, 'Chrome'],
    [/Version\/(\d+)(?:\.\d+)*.*Safari\//, 'Safari'],
  ];
  for (const [pattern, name] of rules) {
    const match = pattern.exec(ua);
    if (match) return `${name} ${match[1]}`;
  }
  return null;
}

function osFromUa(ua: string): string | null {
  let match: RegExpExecArray | null;
  if ((match = /Windows NT (\d+\.\d+)/.exec(ua))) {
    // The user agent says 10.0 for Windows 11 too.
    const versions: Record<string, string> = { '10.0': 'Windows 10', '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' };
    return versions[match[1]] ?? 'Windows';
  }
  if ((match = /Android (\d+)/.exec(ua))) return `Android ${match[1]}`;
  if ((match = /(?:iPhone|CPU) OS (\d+)_(\d+)/.exec(ua))) return `iOS ${match[1]}.${match[2]}`;
  if ((match = /iPad.*OS (\d+)_(\d+)/.exec(ua))) return `iPadOS ${match[1]}.${match[2]}`;
  if ((match = /Mac OS X (\d+)[._](\d+)/.exec(ua))) return `macOS ${match[1]}.${match[2]}`;
  if ((match = /CrOS \S+ (\d+)/.exec(ua))) return `ChromeOS ${match[1]}`;
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}
