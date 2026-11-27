import { Injectable, InjectionToken, inject, signal } from '@angular/core';

/**
 * The till's own database (ADR 0015 §5, the offline till): one IndexedDB database per tenant, `mk-pos-till-<tenantId>`, with five
 * object stores keyed by an out-of-line string key.
 *
 * | Store | Key | Value |
 * | --- | --- | --- |
 * | `meta` | `device`, `numbers`, `chainHead`, `clock`, `snapshot`, `queueState` | the device record, the number counters, the D11 chain head, the clock offset, the snapshot's configuration and cursor, the queue's last sync |
 * | `items` | item id | `CatalogItem` (active items only) |
 * | `customers` | customer id | `SnapshotCustomer` |
 * | `queue` | client id | `QueuedItem` (till-queue.ts) |
 * | `receipts` | client id | the till's own receipts (written by the till screen) |
 *
 * Every write resolves once its transaction has committed (`durability: 'strict'`), so a number, a queued sale or the chain head
 * is on disk before the caller goes on (prints, shows the key, …).
 */
export type TillStoreName = 'meta' | 'items' | 'customers' | 'queue' | 'receipts';

export const TILL_STORES: readonly TillStoreName[] = ['meta', 'items', 'customers', 'queue', 'receipts'];

/** The database version; bump it with a step in `onupgradeneeded` when a store or an index is added. */
export const TILL_DB_VERSION = 1;

/** The keys of the `meta` store. */
export const TillMetaKeys = {
  device: 'device',
  numbers: 'numbers',
  chainHead: 'chainHead',
  clock: 'clock',
  snapshot: 'snapshot',
  queueState: 'queueState',
} as const;

export function tillDbName(tenantId: string): string {
  return `mk-pos-till-${tenantId}`;
}

/** A key and its value, for the bulk writes. */
export type TillEntry<T> = readonly [key: string, value: T];

export interface TillStorage {
  get<T>(store: TillStoreName, key: string): Promise<T | undefined>;
  getAll<T>(store: TillStoreName): Promise<T[]>;
  put<T>(store: TillStoreName, key: string, value: T): Promise<void>;
  /** All in one transaction. */
  putMany<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void>;
  delete(store: TillStoreName, key: string): Promise<void>;
  /** All in one transaction. */
  deleteMany(store: TillStoreName, keys: readonly string[]): Promise<void>;
  clear(store: TillStoreName): Promise<void>;
  /** Clears the store and writes the entries, in one transaction (a full snapshot never leaves half a catalog). */
  replace<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void>;
  /**
   * Atomic read-modify-write: reads the key and writes `fn(current)` in ONE readwrite transaction, so two callers (two tabs, two
   * quick clicks) never read the same value. `fn` must be synchronous (an IndexedDB transaction closes at the next await); when it
   * throws, nothing is written and the promise rejects with its error.
   */
  update<T>(store: TillStoreName, key: string, fn: (current: T | undefined) => T): Promise<T>;
  /** False once the connection is gone (closed, or another tab upgraded the database): open it again. */
  readonly isOpen: boolean;
  close(): void;
}

// ------------------------------------------------------------------------------------------------
// IndexedDB
// ------------------------------------------------------------------------------------------------

export class IndexedDbTillStorage implements TillStorage {
  private open = true;

  private constructor(private readonly db: IDBDatabase) {
    // Another tab opening a newer version: let it upgrade, this connection is done.
    db.onversionchange = () => this.close();
    db.onclose = () => (this.open = false);
  }

  static open(name: string, factory: IDBFactory | undefined = globalThis.indexedDB): Promise<IndexedDbTillStorage> {
    return new Promise((resolve, reject) => {
      if (!factory) {
        reject(new Error('IndexedDB is not available in this browser.'));
        return;
      }
      const request = factory.open(name, TILL_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Version 1: the five stores, out-of-line keys.
        for (const store of TILL_STORES) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store);
          }
        }
      };
      request.onsuccess = () => resolve(new IndexedDbTillStorage(request.result));
      request.onerror = () => reject(request.error ?? new Error('The till database could not be opened.'));
      // onblocked: an older connection in another tab is closing (it closes on versionchange); the request completes after it.
    });
  }

  get isOpen(): boolean {
    return this.open;
  }

  close(): void {
    this.open = false;
    this.db.close();
  }

  get<T>(store: TillStoreName, key: string): Promise<T | undefined> {
    return this.run<T | undefined>(store, 'readonly', (os, done) => {
      const request = os.get(key);
      request.onsuccess = () => done(request.result as T | undefined);
    });
  }

  getAll<T>(store: TillStoreName): Promise<T[]> {
    return this.run<T[]>(store, 'readonly', (os, done) => {
      const request = os.getAll();
      request.onsuccess = () => done(request.result as T[]);
    });
  }

  put<T>(store: TillStoreName, key: string, value: T): Promise<void> {
    return this.run<void>(store, 'readwrite', (os) => {
      os.put(value, key);
    });
  }

  putMany<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void> {
    if (entries.length === 0) return Promise.resolve();
    return this.run<void>(store, 'readwrite', (os) => {
      for (const [key, value] of entries) os.put(value, key);
    });
  }

  delete(store: TillStoreName, key: string): Promise<void> {
    return this.run<void>(store, 'readwrite', (os) => {
      os.delete(key);
    });
  }

  deleteMany(store: TillStoreName, keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return Promise.resolve();
    return this.run<void>(store, 'readwrite', (os) => {
      for (const key of keys) os.delete(key);
    });
  }

  clear(store: TillStoreName): Promise<void> {
    return this.run<void>(store, 'readwrite', (os) => {
      os.clear();
    });
  }

  replace<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void> {
    return this.run<void>(store, 'readwrite', (os) => {
      os.clear();
      for (const [key, value] of entries) os.put(value, key);
    });
  }

  update<T>(store: TillStoreName, key: string, fn: (current: T | undefined) => T): Promise<T> {
    return this.run<T>(store, 'readwrite', (os, done, fail) => {
      const request = os.get(key);
      request.onsuccess = () => {
        let next: T;
        try {
          next = fn(request.result as T | undefined);
        } catch (error) {
          fail(error);
          return;
        }
        os.put(next, key);
        done(next);
      };
    });
  }

  /**
   * One transaction on one store; resolves when it has committed (writes) or completed (reads) with what `body` handed to `done`.
   * `fail` aborts it (nothing written) and rejects with the error.
   */
  private run<R>(
    store: TillStoreName,
    mode: IDBTransactionMode,
    body: (os: IDBObjectStore, done: (value: R) => void, fail: (error: unknown) => void) => void,
  ): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      let result: R | undefined;
      let failure: unknown;
      let tx: IDBTransaction;
      try {
        tx = mode === 'readwrite' ? this.db.transaction(store, mode, { durability: 'strict' }) : this.db.transaction(store, mode);
      } catch (error) {
        // InvalidStateError: the connection was closed.
        this.open = false;
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result as R);
      tx.onabort = () => reject(failure ?? tx.error ?? new DOMException('The till transaction was aborted.', 'AbortError'));
      tx.onerror = () => {
        // onabort follows with the same error.
      };
      const fail = (error: unknown) => {
        failure = error;
        try {
          tx.abort();
        } catch {
          reject(error);
        }
      };
      try {
        body(tx.objectStore(store), (value) => (result = value), fail);
      } catch (error) {
        fail(error);
      }
    });
  }
}

// ------------------------------------------------------------------------------------------------
// In memory (tests; the same semantics, values copied in and out)
// ------------------------------------------------------------------------------------------------

function copy<T>(value: T): T {
  if (value === undefined || value === null) return value;
  return typeof structuredClone === 'function' ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T);
}

/** The same contract as IndexedDB, in maps; a new service over the same instance is a "reload". */
export class MemoryTillStorage implements TillStorage {
  private readonly stores = new Map<TillStoreName, Map<string, unknown>>(TILL_STORES.map((s) => [s, new Map()]));
  private open = true;
  /** Writes made so far (tests). */
  writes = 0;
  /** Set to make the next write fail (tests: a full disk, a closed connection). */
  failNextWrite: Error | null = null;

  get isOpen(): boolean {
    return this.open;
  }

  close(): void {
    this.open = false;
  }

  /** Reopens a closed instance (tests). */
  reopen(): void {
    this.open = true;
  }

  private store(name: TillStoreName): Map<string, unknown> {
    if (!this.open) throw new DOMException('The till database is closed.', 'InvalidStateError');
    const store = this.stores.get(name);
    if (!store) throw new DOMException(`No store ${name}.`, 'NotFoundError');
    return store;
  }

  private write(): void {
    const failure = this.failNextWrite;
    if (failure) {
      this.failNextWrite = null;
      throw failure;
    }
    this.writes++;
  }

  async get<T>(store: TillStoreName, key: string): Promise<T | undefined> {
    return copy(this.store(store).get(key) as T | undefined);
  }

  async getAll<T>(store: TillStoreName): Promise<T[]> {
    // IndexedDB answers in key order.
    return [...this.store(store).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => copy(v as T));
  }

  async put<T>(store: TillStoreName, key: string, value: T): Promise<void> {
    const s = this.store(store);
    this.write();
    s.set(key, copy(value));
  }

  async putMany<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void> {
    const s = this.store(store);
    if (entries.length === 0) return;
    this.write();
    for (const [key, value] of entries) s.set(key, copy(value));
  }

  async delete(store: TillStoreName, key: string): Promise<void> {
    const s = this.store(store);
    this.write();
    s.delete(key);
  }

  async deleteMany(store: TillStoreName, keys: readonly string[]): Promise<void> {
    const s = this.store(store);
    if (keys.length === 0) return;
    this.write();
    for (const key of keys) s.delete(key);
  }

  async clear(store: TillStoreName): Promise<void> {
    const s = this.store(store);
    this.write();
    s.clear();
  }

  async replace<T>(store: TillStoreName, entries: readonly TillEntry<T>[]): Promise<void> {
    const s = this.store(store);
    this.write();
    s.clear();
    for (const [key, value] of entries) s.set(key, copy(value));
  }

  async update<T>(store: TillStoreName, key: string, fn: (current: T | undefined) => T): Promise<T> {
    const s = this.store(store);
    // Read, compute and write with no await in between: atomic, as one IndexedDB transaction is.
    const next = fn(copy(s.get(key) as T | undefined));
    this.write();
    s.set(key, copy(next));
    return copy(next);
  }
}

// ------------------------------------------------------------------------------------------------
// The open database of the current tenant
// ------------------------------------------------------------------------------------------------

/** Opens the database with that name. The default is IndexedDB; tests provide {@link memoryTillStorageFactory}. */
export type TillStorageFactory = (name: string) => Promise<TillStorage>;

export const TILL_STORAGE_FACTORY = new InjectionToken<TillStorageFactory>('TILL_STORAGE_FACTORY', {
  providedIn: 'root',
  factory: () => (name: string) => IndexedDbTillStorage.open(name),
});

/** A factory that keeps one {@link MemoryTillStorage} per database name, so opening it again finds the same data (a reload). */
export function memoryTillStorageFactory(databases = new Map<string, MemoryTillStorage>()): TillStorageFactory & {
  databases: Map<string, MemoryTillStorage>;
} {
  const factory = async (name: string) => {
    let db = databases.get(name);
    if (!db) {
      db = new MemoryTillStorage();
      databases.set(name, db);
    }
    db.reopen();
    return db;
  };
  return Object.assign(factory, { databases });
}

/** The parts of `meta` that the snapshot owns (wiped with the cache). */
const SNAPSHOT_META_KEYS: readonly string[] = [TillMetaKeys.snapshot];

/**
 * The till database of the current tenant. `open(tenantId)` first (the till runtime and the till guard do); the other till services
 * read `storage`, which throws until then.
 */
@Injectable({ providedIn: 'root' })
export class TillDb {
  private readonly factory = inject(TILL_STORAGE_FACTORY);
  private current: { tenantId: string; storage: TillStorage } | null = null;
  private opening: { tenantId: string; promise: Promise<TillStorage> } | null = null;
  private readonly wipeListeners = new Set<() => void>();
  private readonly tenantState = signal<string | null>(null);

  /** The tenant whose database is open. */
  readonly tenantId = this.tenantState.asReadonly();

  get isOpen(): boolean {
    return this.current?.storage.isOpen ?? false;
  }

  /** Opens (or returns the open) database of the tenant; another tenant's connection is closed first. */
  open(tenantId: string): Promise<TillStorage> {
    if (this.current?.tenantId === tenantId && this.current.storage.isOpen) {
      return Promise.resolve(this.current.storage);
    }
    if (this.opening?.tenantId === tenantId) {
      return this.opening.promise;
    }
    if (this.current && this.current.tenantId !== tenantId) {
      this.current.storage.close();
      this.current = null;
      this.tenantState.set(null);
    }
    const promise = this.factory(tillDbName(tenantId)).then(
      (storage) => {
        this.current = { tenantId, storage };
        this.tenantState.set(tenantId);
        this.opening = null;
        return storage;
      },
      (error: unknown) => {
        this.opening = null;
        throw error;
      },
    );
    this.opening = { tenantId, promise };
    return promise;
  }

  /** The open database. Throws when none is open. */
  get storage(): TillStorage {
    const storage = this.current?.storage;
    if (!storage) {
      throw new Error('The till database is not open: call TillDb.open(tenantId) first.');
    }
    return storage;
  }

  close(): void {
    this.current?.storage.close();
    this.current = null;
    this.tenantState.set(null);
  }

  /**
   * Drops the cached catalog, customers and snapshot (configuration and cursor): after a revocation, or before another device's data.
   * Keeps the queue, the receipts, the numbering, the chain head, the clock and the device record (what was made here is not lost).
   */
  async wipeCache(): Promise<void> {
    const storage = this.storage;
    await storage.clear('items');
    await storage.clear('customers');
    await storage.deleteMany('meta', SNAPSHOT_META_KEYS);
    for (const listener of this.wipeListeners) listener();
  }

  /** Called after {@link wipeCache} (the snapshot data drops what it holds in memory). Returns the unsubscribe. */
  onWipe(listener: () => void): () => void {
    this.wipeListeners.add(listener);
    return () => this.wipeListeners.delete(listener);
  }
}
