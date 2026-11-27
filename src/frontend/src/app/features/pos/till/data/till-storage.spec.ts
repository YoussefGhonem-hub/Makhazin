import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryTillStorage, TILL_STORAGE_FACTORY, TillDb, TillMetaKeys, memoryTillStorageFactory, tillDbName } from './till-storage';

describe('MemoryTillStorage', () => {
  it('copies values in and out (as IndexedDB does)', async () => {
    const storage = new MemoryTillStorage();
    const value = { a: 1, list: [1, 2] };
    await storage.put('meta', 'k', value);
    value.list.push(3);
    const read = await storage.get<typeof value>('meta', 'k');
    expect(read).toEqual({ a: 1, list: [1, 2] });
    read!.a = 9;
    expect((await storage.get<typeof value>('meta', 'k'))!.a).toBe(1);
  });

  it('update reads and writes at once and writes nothing when fn throws', async () => {
    const storage = new MemoryTillStorage();
    expect(await storage.update<number>('meta', 'n', (n) => (n ?? 0) + 1)).toBe(1);
    expect(await storage.update<number>('meta', 'n', (n) => (n ?? 0) + 1)).toBe(2);
    await expect(
      storage.update<number>('meta', 'n', () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(await storage.get('meta', 'n')).toBe(2);
  });

  it('replace clears the store and writes the entries; getAll answers in key order', async () => {
    const storage = new MemoryTillStorage();
    await storage.putMany('items', [
      ['b', 'B'],
      ['a', 'A'],
    ]);
    expect(await storage.getAll('items')).toEqual(['A', 'B']);
    await storage.replace('items', [['c', 'C']]);
    expect(await storage.getAll('items')).toEqual(['C']);
    await storage.deleteMany('items', ['c']);
    expect(await storage.getAll('items')).toEqual([]);
  });

  it('a closed storage refuses calls', async () => {
    const storage = new MemoryTillStorage();
    storage.close();
    expect(storage.isOpen).toBe(false);
    await expect(storage.get('meta', 'x')).rejects.toThrow();
  });
});

describe('TillDb', () => {
  let databases: Map<string, MemoryTillStorage>;
  let db: TillDb;

  beforeEach(() => {
    databases = new Map();
    TestBed.configureTestingModule({ providers: [{ provide: TILL_STORAGE_FACTORY, useValue: memoryTillStorageFactory(databases) }] });
    db = TestBed.inject(TillDb);
  });

  it('throws until a database is open, then opens one per tenant', async () => {
    expect(() => db.storage).toThrow();
    const storage = await db.open('t1');
    expect(db.storage).toBe(storage);
    expect(db.tenantId()).toBe('t1');
    expect(databases.has(tillDbName('t1'))).toBe(true);
    expect(tillDbName('t1')).toBe('mk-pos-till-t1');
    expect(await db.open('t1')).toBe(storage);
    await db.open('t2');
    expect(db.tenantId()).toBe('t2');
    expect(storage.isOpen).toBe(false);
  });

  it('wipeCache drops the catalog, customers and snapshot and keeps the queue, receipts, numbers, chain, clock and device', async () => {
    const storage = await db.open('t1');
    await storage.put('items', 'i1', { id: 'i1' });
    await storage.put('customers', 'c1', { id: 'c1' });
    await storage.put('queue', 'q1', { clientId: 'q1' });
    await storage.put('receipts', 'r1', { id: 'r1' });
    for (const key of Object.values(TillMetaKeys)) await storage.put('meta', key, { key });
    let wiped = 0;
    db.onWipe(() => wiped++);

    await db.wipeCache();

    expect(await storage.getAll('items')).toEqual([]);
    expect(await storage.getAll('customers')).toEqual([]);
    expect(await storage.get('meta', TillMetaKeys.snapshot)).toBeUndefined();
    expect(await storage.getAll('queue')).toHaveLength(1);
    expect(await storage.getAll('receipts')).toHaveLength(1);
    for (const key of [TillMetaKeys.device, TillMetaKeys.numbers, TillMetaKeys.chainHead, TillMetaKeys.clock, TillMetaKeys.queueState]) {
      expect(await storage.get('meta', key)).toEqual({ key });
    }
    expect(wiped).toBe(1);
  });
});
