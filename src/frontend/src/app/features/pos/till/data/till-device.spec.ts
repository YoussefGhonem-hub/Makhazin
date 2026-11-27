import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PosRegisteredDeviceDto } from '../../../../core/api/api-pos.types';
import { TillChain } from './till-chain';
import { TillDevice, describeUserAgent, terminalCodeOf, type TillDeviceRecord } from './till-device';
import { isTillError } from './till-env';
import { TillNumbers } from './till-numbers';
import { TEST_DEVICE, TEST_TENANT, deviceDto, deviceRecord, numbersDto, provideTillTesting, seedDevice, syncItem } from './till-testing';
import { TillDb, TillMetaKeys, type MemoryTillStorage } from './till-storage';

describe('describeUserAgent', () => {
  const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  it('reads the client hints (Windows 11 from platformVersion 13+)', () => {
    const brands = [
      { brand: 'Not_A Brand', version: '8' },
      { brand: 'Chromium', version: '131' },
      { brand: 'Google Chrome', version: '131' },
    ];
    expect(describeUserAgent(chromeWin, { brands, platform: 'Windows', platformVersion: '15.0.0' })).toEqual({
      posModelFramework: 'Makhazin PWA / Chrome 131',
      posOsVersion: 'Windows 11',
    });
    expect(describeUserAgent(chromeWin, { brands, platform: 'Windows', platformVersion: '10.0.0' }).posOsVersion).toBe('Windows 10');
    expect(describeUserAgent('', { brands: [{ brand: 'Microsoft Edge', version: '130' }], platform: 'Android', platformVersion: '14.0.0' })).toEqual({
      posModelFramework: 'Makhazin PWA / Edge 130',
      posOsVersion: 'Android 14',
    });
  });

  it('reads the user agent without client hints', () => {
    expect(describeUserAgent(chromeWin)).toEqual({ posModelFramework: 'Makhazin PWA / Chrome 131', posOsVersion: 'Windows 10' });
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0').posModelFramework).toBe('Makhazin PWA / Firefox 133');
    expect(
      describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'),
    ).toEqual({ posModelFramework: 'Makhazin PWA / Safari 17', posOsVersion: 'iOS 17.5' });
    expect(describeUserAgent('Mozilla/5.0 (Linux; Android 13; SM-T505) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0')).toEqual({
      posModelFramework: 'Makhazin PWA / Edge 130',
      posOsVersion: 'Android 13',
    });
    expect(describeUserAgent('')).toEqual({ posModelFramework: 'Makhazin PWA / Browser', posOsVersion: 'Unknown OS' });
  });

  it('terminal code of a device code', () => {
    expect(terminalCodeOf('T01-02')).toBe('T01');
    expect(terminalCodeOf('MAIN-A-03')).toBe('MAIN-A');
  });
});

describe('TillDevice', () => {
  let databases: Map<string, MemoryTillStorage>;
  let api: { registerDevice: ReturnType<typeof vi.fn> };

  async function boot(): Promise<TillDevice> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases, api }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    const device = TestBed.inject(TillDevice);
    await device.load();
    return device;
  }

  const registered: PosRegisteredDeviceDto = {
    device: deviceDto({ id: TEST_DEVICE, code: 'T01-02', sequence: 2 }),
    deviceKey: 'key-shown-once',
    numbers: numbersDto({ receipt: 1, shift: 1, cash: 1 }),
  };

  beforeEach(() => {
    databases = new Map();
    api = { registerDevice: vi.fn(async () => registered) };
  });

  it('registers: the key is stored before it resolves, the numbers start from the server', async () => {
    let device = await boot();
    const record = await device.register('terminal-1', 'Front till');

    const [terminalId, body] = api.registerDevice.mock.calls[0] as [string, { name: string; posModelFramework: string; posOsVersion: string }];
    expect(terminalId).toBe('terminal-1');
    expect(body.name).toBe('Front till');
    expect(body.posModelFramework).toMatch(/^Makhazin PWA \/ /);
    expect(body.posOsVersion).toBeTruthy();
    expect(record).toMatchObject({ tenantId: TEST_TENANT, deviceId: TEST_DEVICE, key: 'key-shown-once', code: 'T01-02', terminalCode: 'T01', etaSerial: 'MKZ-0123456789ABCDEF' });
    expect(await TestBed.inject(TillDb).storage.get<TillDeviceRecord>('meta', TillMetaKeys.device)).toEqual(record);
    expect(device.credentials()).toEqual({ deviceId: TEST_DEVICE, key: 'key-shown-once' });
    expect(await TestBed.inject(TillNumbers).next('Receipt')).toEqual({ number: 'T01-02-000001', sequence: 1 });

    device = await boot();
    expect(device.record()?.key).toBe('key-shown-once');
  });

  it('refuses a second registration while a device is registered, or while the queue holds items', async () => {
    await seedDevice(databases);
    let device = await boot();
    await expect(device.register('terminal-1', 'Again')).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_DEVICE_EXISTS'));

    // A revoked device with a queue to drain: still refused.
    await seedDevice(databases, deviceRecord({ revokedAt: '2026-11-26T00:00:00Z' }));
    device = await boot();
    await TestBed.inject(TillDb).storage.put('queue', 'q1', { clientId: 'q1', state: 'pending', item: syncItem('Sale', 'q1') });
    await expect(device.register('terminal-1', 'New')).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_QUEUE_NOT_EMPTY'));
    expect(api.registerDevice).not.toHaveBeenCalled();

    // Once it drained, a new device replaces it, with its own chain.
    await TestBed.inject(TillDb).storage.put('queue', 'q1', { clientId: 'q1', state: 'sent', item: syncItem('Sale', 'q1') });
    await TestBed.inject(TillChain).advance({ uuid: 'old', receiptNumber: 'T01-01-000009', sequence: 9, dateTimeIssued: 'x' });
    await device.register('terminal-1', 'New');
    expect(device.revoked()).toBe(false);
    expect(await TestBed.inject(TillChain).head()).toBeNull();
  });

  it('credentials need a device', async () => {
    const device = await boot();
    expect(() => device.credentials()).toThrow();
  });

  it('markRevoked is persisted; forget removes the device unless the queue holds items', async () => {
    await seedDevice(databases);
    let device = await boot();
    await device.markRevoked();
    device = await boot();
    expect(device.revoked()).toBe(true);

    await TestBed.inject(TillDb).storage.put('queue', 'q1', { clientId: 'q1', state: 'failed' });
    await expect(device.forget()).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_QUEUE_NOT_EMPTY'));
    await TestBed.inject(TillDb).storage.put('queue', 'q1', { clientId: 'q1', state: 'discarded' });
    await device.forget();
    expect(device.record()).toBeNull();
    expect(await TestBed.inject(TillDb).storage.get('meta', TillMetaKeys.device)).toBeUndefined();
  });
});
