import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../core/api/api-error';
import type { PosSnapshotDto } from '../../../../core/api/api-pos.types';
import { buildScaleBarcode } from '../engine/scale';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillData, foldText, phoneKey } from './till-data';
import { TillDevice } from './till-device';
import { TillNumbers } from './till-numbers';
import {
  TEST_DEVICE,
  TEST_TENANT,
  TestClock,
  catalogItem,
  customer,
  deviceDto,
  numbersDto,
  provideTillTesting,
  seedDevice,
  snapshotDto,
  weightFormat,
} from './till-testing';
import { TillDb, TillMetaKeys, type MemoryTillStorage } from './till-storage';

describe('TillData (bootstrap, delta, lookups)', () => {
  let databases: Map<string, MemoryTillStorage>;
  let api: { bootstrap: ReturnType<typeof vi.fn>; delta: ReturnType<typeof vi.fn> };
  let local: TestClock;

  async function boot(): Promise<TillData> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases, api, clock: local }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    await TestBed.inject(TillDevice).load();
    await TestBed.inject(TillNumbers).load();
    await TestBed.inject(TillChain).load();
    const data = TestBed.inject(TillData);
    await data.load();
    return data;
  }

  function storage(): MemoryTillStorage {
    return TestBed.inject(TillDb).storage as MemoryTillStorage;
  }

  const bread = catalogItem('bread', {
    code: 'BRD-1',
    nameAr: 'خُبْز بلدي',
    nameEn: 'Baladi Bread',
    barcodes: [
      { barcode: '6221234567890', unitId: null, isPrimary: true },
      { barcode: '6221234567999', unitId: 'u-pack', isPrimary: false },
    ],
  });
  const cheese = catalogItem('cheese', { code: 'CHS', nameAr: 'جبنة رومي', nameEn: 'Roumy Cheese', isWeighed: true, scaleCode: '123', baseUnitId: 'u-kg' });
  const water = catalogItem('water', { code: 'WTR', nameAr: 'مياه', nameEn: 'Water', salesBlocked: true });

  function full(overrides: Partial<PosSnapshotDto> = {}): PosSnapshotDto {
    return snapshotDto({
      catalog: {
        generatedAt: '2026-11-27T08:00:00Z',
        since: null,
        changed: [bread, cheese, water, catalogItem('old', { isActive: false })],
        units: [{ id: 'u-pcs', code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', decimals: 0, isWeight: false }],
        taxCategories: [],
        scaleFormats: [weightFormat()],
      },
      customers: [customer('c1', '01012345678'), customer('c2', '0551234567')],
      numbers: numbersDto({ receipt: 124, shift: 8, cash: 4 }),
      ...overrides,
    });
  }

  beforeEach(async () => {
    databases = new Map();
    local = new TestClock(Date.parse('2026-11-27T08:00:00Z'));
    api = { bootstrap: vi.fn(), delta: vi.fn() };
    await seedDevice(databases);
  });

  it('bootstraps: stores the active items, customers, configuration and cursor; corrects clock, numbers and chain', async () => {
    const data = await boot();
    expect(data.ready()).toBe(false);
    api.bootstrap.mockResolvedValue(
      full({ serverTime: '2026-11-27T08:05:00Z', chainHead: { uuid: 'u-123', receiptNumber: 'T01-02-000123', sequence: 123, dateTimeIssued: '2026-11-26T20:00:00Z' } }),
    );

    await data.bootstrap();

    expect(api.bootstrap).toHaveBeenCalledWith({ deviceId: TEST_DEVICE, key: 'secret-key' });
    expect(data.ready()).toBe(true);
    expect(data.config()?.terminal?.code).toBe('T01');
    expect(data.itemCount()).toBe(3);
    expect(data.item('old')).toBeNull();
    expect((await storage().getAll('items')).map((i) => (i as { id: string }).id).sort()).toEqual(['bread', 'cheese', 'water']);
    expect((await storage().get<{ cursor: string }>('meta', TillMetaKeys.snapshot))?.cursor).toBe('cursor-1');
    expect(TestBed.inject(TillClock).offsetMs()).toBe(5 * 60_000);
    expect(await TestBed.inject(TillNumbers).next('Receipt')).toEqual({ number: 'T01-02-000124', sequence: 124 });
    expect((await TestBed.inject(TillChain).head())?.uuid).toBe('u-123');
  });

  it('starts offline from what was stored', async () => {
    let data = await boot();
    api.bootstrap.mockResolvedValue(full());
    await data.bootstrap();

    data = await boot();
    expect(data.ready()).toBe(true);
    expect(data.item('bread')?.code).toBe('BRD-1');
    expect(data.findCode('6221234567890')?.item.id).toBe('bread');
    expect(data.customersByMobile('+201012345678').map((c) => c.id)).toEqual(['c1']);
    expect(data.unit('u-pcs')?.code).toBe('PCS');
  });

  it('applies a delta: upserts changed items, drops inactive ones, keeps null sections', async () => {
    const data = await boot();
    api.bootstrap.mockResolvedValue(full({ pricing: { generatedAt: 'p', companyId: 'company-1', baseCurrency: 'EGP', date: '2026-11-27', priceLists: [], itemPrices: [], discountRules: [], customers: [] } }));
    await data.bootstrap();

    api.delta.mockResolvedValue(
      snapshotDto({
        isDelta: true,
        cursor: 'cursor-2',
        terminal: null,
        company: null,
        seller: null,
        settings: null,
        cashier: null,
        supervisors: null,
        cashReasons: null,
        pricing: null,
        taxes: null,
        eReceipt: null,
        openShift: { id: 's1', number: 'T01-02-S0008', cashierId: 'user-1', openedAt: '2026-11-27T07:00:00Z', openingFloat: 500, status: 'Open', glMode: 'PerReceipt' },
        catalog: {
          generatedAt: '2026-11-27T09:00:00Z',
          since: '2026-11-27T07:59:55Z',
          changed: [{ ...bread, nameEn: 'Baladi Bread XL' }, { ...water, isActive: false }, catalogItem('milk')],
          units: [],
          taxCategories: [],
          scaleFormats: [weightFormat()],
        },
        customers: [customer('c3', '01111111111')],
      }),
    );

    expect(await data.refresh()).toBe(true);

    expect(api.delta).toHaveBeenCalledWith({ deviceId: TEST_DEVICE, key: 'secret-key' }, 'cursor-1');
    expect(data.item('bread')?.nameEn).toBe('Baladi Bread XL');
    expect(data.item('water')).toBeNull();
    expect(data.item('milk')).not.toBeNull();
    expect(data.item('cheese')).not.toBeNull();
    expect(await storage().get('items', 'water')).toBeUndefined();
    // Unchanged sections stay; the always-present ones are replaced.
    const config = data.config()!;
    expect(config.terminal?.code).toBe('T01');
    expect(config.company?.timeZone).toBe('Africa/Cairo');
    expect(config.cashier?.displayName).toBe('Cashier');
    expect(config.pricing?.companyId).toBe('company-1');
    expect(config.openShift?.number).toBe('T01-02-S0008');
    expect(config.units).toEqual([]);
    expect(data.customer('c1')).not.toBeNull();
    expect(data.customer('c3')).not.toBeNull();
    expect((await storage().get<{ cursor: string }>('meta', TillMetaKeys.snapshot))?.cursor).toBe('cursor-2');

    // The next delta uses the new cursor.
    api.delta.mockResolvedValue(snapshotDto({ isDelta: true, cursor: 'cursor-3', terminal: null, company: null, settings: null, cashier: null }));
    await data.refresh();
    expect(api.delta).toHaveBeenLastCalledWith(expect.anything(), 'cursor-2');
  });

  it('a delta whose configuration changed replaces every configuration section (a null eReceipt: e-receipts off)', async () => {
    const data = await boot();
    const eReceipt = { typeVersion: '1.2' } as PosSnapshotDto['eReceipt'];
    api.bootstrap.mockResolvedValue(full({ eReceipt }));
    await data.bootstrap();
    expect(data.config()?.eReceipt?.typeVersion).toBe('1.2');

    const changed = full({ isDelta: true, cursor: 'cursor-2', eReceipt: null, seller: null });
    changed.terminal = { ...changed.terminal!, nameEn: 'Front till' };
    api.delta.mockResolvedValue(changed);
    await data.refresh();

    expect(data.config()?.terminal?.nameEn).toBe('Front till');
    expect(data.config()?.eReceipt).toBeNull();
  });

  it('an answer with isDelta false is a full snapshot: it replaces the items and customers', async () => {
    const data = await boot();
    api.bootstrap.mockResolvedValue(full());
    await data.bootstrap();

    api.delta.mockResolvedValue(
      snapshotDto({
        isDelta: false,
        cursor: 'cursor-new',
        catalog: { generatedAt: 'x', since: null, changed: [catalogItem('milk')], units: [], taxCategories: [], scaleFormats: [] },
        customers: [customer('c9', '01099999999')],
      }),
    );
    await data.refresh();

    expect(data.itemCount()).toBe(1);
    expect(data.item('bread')).toBeNull();
    expect(data.item('milk')).not.toBeNull();
    expect(data.customer('c1')).toBeNull();
    expect((await storage().getAll('items')).length).toBe(1);
  });

  it('bootstraps when there is no cursor, and a refresh failure is reported, not thrown', async () => {
    const data = await boot();
    api.bootstrap.mockRejectedValue(new ApiError(0, 'NETWORK'));
    expect(await data.refresh()).toBe(false);
    expect(api.bootstrap).toHaveBeenCalled();
    expect(data.error()).toBeInstanceOf(ApiError);
    await expect(data.bootstrap()).rejects.toBeInstanceOf(ApiError);
  });

  it('a revoked device (403 POS_DEVICE_REVOKED) is marked and its cache wiped', async () => {
    const data = await boot();
    api.bootstrap.mockResolvedValue(full());
    await data.bootstrap();
    api.delta.mockRejectedValue(new ApiError(403, 'POS_DEVICE_REVOKED'));

    expect(await data.refresh()).toBe(false);

    expect(TestBed.inject(TillDevice).revoked()).toBe(true);
    expect(data.ready()).toBe(false);
    expect(data.item('bread')).toBeNull();
    expect(await storage().getAll('items')).toEqual([]);
    expect(await storage().get('meta', TillMetaKeys.device)).toBeDefined();
  });

  describe('findCode', () => {
    let data: TillData;
    beforeEach(async () => {
      data = await boot();
      api.bootstrap.mockResolvedValue(full());
      await data.bootstrap();
    });

    it("reads an item's barcode (its base unit) and a unit's barcode, normalized first", () => {
      expect(data.findCode('6221234567890')).toMatchObject({ kind: 'barcode', item: { id: 'bread' }, unitId: 'u-pcs' });
      expect(data.findCode(' 622 1234 567999 ')).toMatchObject({ kind: 'barcode', item: { id: 'bread' }, unitId: 'u-pack' });
      expect(data.findCode('٦٢٢١٢٣٤٥٦٧٨٩٠')).toMatchObject({ kind: 'barcode', item: { id: 'bread' } });
    });

    it('reads a scale label and matches the item by scale code (with or without leading zeros)', () => {
      const label = buildScaleBarcode(weightFormat(), '00123', 1.255);
      const match = data.findCode(label);
      expect(match).toMatchObject({ kind: 'scale', item: { id: 'cheese' } });
      expect(match?.kind === 'scale' ? match.reading.value : null).toBe(1.255);
      expect(data.findCode(buildScaleBarcode(weightFormat(), '00999', 1))).toBeNull();
    });

    it('falls back to the item code (exact, then ignoring case)', () => {
      expect(data.findCode('BRD-1')).toMatchObject({ kind: 'code', item: { id: 'bread' } });
      expect(data.findCode('brd-1')).toMatchObject({ kind: 'code', item: { id: 'bread' } });
      expect(data.findCode('nothing')).toBeNull();
      expect(data.findCode('')).toBeNull();
    });
  });

  describe('search', () => {
    it('matches code and both names, ignoring case and tashkeel; sellable items first', async () => {
      const data = await boot();
      api.bootstrap.mockResolvedValue(full());
      await data.bootstrap();
      expect(data.search('خبز').map((i) => i.id)).toEqual(['bread']);
      expect(data.search('BALADI').map((i) => i.id)).toEqual(['bread']);
      expect(data.search('chs').map((i) => i.id)).toEqual(['cheese']);
      expect(data.search('جبنه').map((i) => i.id)).toEqual(['cheese']);
      expect(data.search('').length).toBe(0);
      // Water is blocked: after the others.
      expect(data.search('e').map((i) => i.id).at(-1)).toBe('water');
      expect(data.search('e', 1)).toHaveLength(1);
    });
  });

  describe('customers by mobile', () => {
    it('finds Egyptian and Saudi numbers in any form', async () => {
      const data = await boot();
      api.bootstrap.mockResolvedValue(full());
      await data.bootstrap();
      for (const form of ['01012345678', '+201012345678', '00201012345678', '201012345678', '010 1234 5678', '٠١٠١٢٣٤٥٦٧٨']) {
        expect(data.customersByMobile(form).map((c) => c.id), form).toEqual(['c1']);
      }
      for (const form of ['0551234567', '+966551234567', '00966551234567', '551234567']) {
        expect(data.customersByMobile(form).map((c) => c.id), form).toEqual(['c2']);
      }
      expect(data.customersByMobile('0109')).toEqual([]);
    });

    it('remembers a customer found online (persisted)', async () => {
      let data = await boot();
      api.bootstrap.mockResolvedValue(full());
      await data.bootstrap();
      await data.rememberCustomer({ id: 'c7', code: 'C7', nameAr: 'منى', nameEn: 'Mona', mobile: '+20 122 000 1111', phone: null, taxNumber: null, isActive: true });
      expect(data.customersByMobile('01220001111').map((c) => c.id)).toEqual(['c7']);
      data = await boot();
      expect(data.customersByMobile('01220001111').map((c) => c.id)).toEqual(['c7']);
    });
  });

  it('phoneKey and foldText', () => {
    expect(phoneKey('010-1234-5678')).toBe('1012345678');
    expect(phoneKey('+966 55 123 4567')).toBe('551234567');
    expect(phoneKey('12345')).toBeNull();
    expect(phoneKey('01x12345678')).toBeNull();
    expect(phoneKey(null)).toBeNull();
    expect(foldText('  أحْمَد   إبراهيم  ')).toBe('احمد ابراهيم');
    expect(foldText('Crème Brûlée')).toBe('creme brulee');
    expect(foldText('مدرسة على')).toBe('مدرسه علي');
  });

  it('ignores a stored snapshot of another device', async () => {
    let data = await boot();
    api.bootstrap.mockResolvedValue(full({ device: deviceDto({ id: 'device-old' }) }));
    await data.bootstrap();
    data = await boot();
    expect(data.ready()).toBe(false);
  });
});
