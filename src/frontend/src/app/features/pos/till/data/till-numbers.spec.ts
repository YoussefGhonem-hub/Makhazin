import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { isTillError } from './till-env';
import { TillNumbers } from './till-numbers';
import { TEST_DEVICE, TEST_TENANT, numbersDto, provideTillTesting } from './till-testing';
import { TillDb, type MemoryTillStorage } from './till-storage';

describe('TillNumbers', () => {
  let databases: Map<string, MemoryTillStorage>;

  /** A fresh injector over the same databases: a page reload. */
  async function boot(): Promise<TillNumbers> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    const numbers = TestBed.inject(TillNumbers);
    await numbers.load();
    return numbers;
  }

  beforeEach(() => {
    databases = new Map();
  });

  it('refuses a number before the device has its series', async () => {
    const numbers = await boot();
    await expect(numbers.next('Receipt')).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_NUMBERS_UNKNOWN'));
  });

  it('starts from the server and formats each series', async () => {
    const numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 124, shift: 8, cash: 4 }));
    expect(await numbers.next('Receipt')).toEqual({ number: 'T01-02-000124', sequence: 124 });
    expect(await numbers.next('Shift')).toEqual({ number: 'T01-02-S0008', sequence: 8 });
    expect(await numbers.next('CashMovement')).toEqual({ number: 'T01-02-C0004', sequence: 4 });
    expect(await numbers.nextItemSequence()).toBe(1);
    expect(numbers.upcoming()?.receipt).toBe('T01-02-000125');
  });

  it('never gives a number twice across reloads', async () => {
    let numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 10 }));
    expect((await numbers.next('Receipt')).sequence).toBe(10);
    expect(await numbers.nextItemSequence()).toBe(1);

    numbers = await boot();
    expect((await numbers.next('Receipt')).sequence).toBe(11);
    expect(await numbers.nextItemSequence()).toBe(2);

    // A reload that never read the counters (load() not called) still continues from the database.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    expect((await TestBed.inject(TillNumbers).next('Receipt')).sequence).toBe(12);
  });

  it('never gives a number twice to concurrent calls', async () => {
    const numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 1 }));
    const got = await Promise.all(Array.from({ length: 25 }, () => numbers.next('Receipt')));
    const sequences = got.map((g) => g.sequence);
    expect(new Set(sequences).size).toBe(25);
    expect(Math.min(...sequences)).toBe(1);
    expect(Math.max(...sequences)).toBe(25);

    // Two services over the same database (two tabs) share the atomic counter.
    const other = TestBed.runInInjectionContext(() => new TillNumbers());
    const both = await Promise.all([numbers.next('Receipt'), other.next('Receipt'), numbers.next('Receipt'), other.next('Receipt')]);
    expect(new Set(both.map((b) => b.sequence)).size).toBe(4);
  });

  it('a failed write gives no number and the next call takes the same one', async () => {
    const numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 5 }));
    databases.values().next().value!.failNextWrite = new Error('disk full');
    await expect(numbers.next('Receipt')).rejects.toThrow('disk full');
    expect((await numbers.next('Receipt')).sequence).toBe(5);
  });

  it('merge moves each counter forward to the server, never back', async () => {
    const numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 1, shift: 1, cash: 1 }));
    for (let i = 0; i < 5; i++) await numbers.next('Receipt'); // used 1..5

    // The server is behind (it has 3): nothing moves back.
    await numbers.merge(numbersDto({ receipt: 4, shift: 1, cash: 1 }), TEST_DEVICE);
    expect((await numbers.next('Receipt')).sequence).toBe(6);

    // The server is ahead (a reinstall, another tab synced): forward.
    await numbers.merge(numbersDto({ receipt: 50, shift: 9, cash: 3 }), TEST_DEVICE);
    expect((await numbers.next('Receipt')).sequence).toBe(50);
    expect((await numbers.next('Shift')).sequence).toBe(9);
    expect((await numbers.next('CashMovement')).sequence).toBe(3);

    // After a reload the merged counters hold.
    const reloaded = await boot();
    expect((await reloaded.next('Receipt')).sequence).toBe(51);
  });

  it("merge with another device's numbers starts that device's counters", async () => {
    const numbers = await boot();
    await numbers.reset(TEST_DEVICE, numbersDto({ receipt: 100 }));
    await numbers.merge(numbersDto({ receipt: 3 }, 'T01-03'), 'device-2');
    expect(await numbers.next('Receipt')).toEqual({ number: 'T01-03-000003', sequence: 3 });
  });
});
