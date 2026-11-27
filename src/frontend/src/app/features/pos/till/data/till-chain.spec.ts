import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { TillChain, type TillChainHead } from './till-chain';
import { TEST_TENANT, provideTillTesting } from './till-testing';
import { TillDb, type MemoryTillStorage } from './till-storage';

function head(sequence: number, uuid = `uuid-${sequence}`): TillChainHead {
  return { uuid, receiptNumber: `T01-02-${String(sequence).padStart(6, '0')}`, sequence, dateTimeIssued: '2026-11-27T08:00:00Z' };
}

describe('TillChain (D11 chain head)', () => {
  let databases: Map<string, MemoryTillStorage>;

  async function boot(): Promise<TillChain> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    const chain = TestBed.inject(TillChain);
    await chain.load();
    return chain;
  }

  beforeEach(() => {
    databases = new Map();
  });

  it('is empty before the first e-receipt', async () => {
    const chain = await boot();
    expect(await chain.head()).toBeNull();
  });

  it('advances durably: the head survives a reload', async () => {
    let chain = await boot();
    await chain.advance(head(1));
    await chain.advance(head(2));
    expect((await chain.head())?.uuid).toBe('uuid-2');

    chain = await boot();
    expect(chain.current()?.uuid).toBe('uuid-2');
    expect((await chain.head())?.sequence).toBe(2);
  });

  it('a lower sequence leaves the head; the same sequence replaces it (a receipt rebuilt with its number)', async () => {
    const chain = await boot();
    await chain.advance(head(5));
    await chain.advance(head(4));
    expect((await chain.head())?.uuid).toBe('uuid-5');
    await chain.advance(head(5, 'uuid-5-rebuilt'));
    expect((await chain.head())?.uuid).toBe('uuid-5-rebuilt');
  });

  it("adopts the server's head when the local one is empty (a reinstall) or behind", async () => {
    const chain = await boot();
    await chain.adoptServerHead(head(123));
    expect((await chain.head())?.uuid).toBe('uuid-123');

    await chain.adoptServerHead(head(130));
    expect((await chain.head())?.sequence).toBe(130);
  });

  it("keeps a local head ahead of the server's (receipts not synced yet)", async () => {
    const chain = await boot();
    await chain.advance(head(140));
    await chain.adoptServerHead(head(130));
    expect((await chain.head())?.uuid).toBe('uuid-140');
    await chain.adoptServerHead(null);
    expect((await chain.head())?.uuid).toBe('uuid-140');
  });

  it('reset forgets the head (a new device starts its own chain)', async () => {
    const chain = await boot();
    await chain.advance(head(3));
    await chain.reset();
    expect(await chain.head()).toBeNull();
  });
});
