import { Injectable, inject, signal } from '@angular/core';
import type { SnapshotChainHead } from '../../../../core/api/api-pos.types';
import { TillDb, TillMetaKeys } from './till-storage';

/** The device's last e-receipt (D11): its UUID is the next receipt's `previousUUID`. `sequence` is its receipt number's. */
export interface TillChainHead {
  uuid: string;
  receiptNumber: string;
  sequence: number;
  dateTimeIssued: string;
}

/**
 * The device's e-receipt chain head (ADR 0015 §14.2 step 3). The till seals a receipt with `previousUUID` = {@link head}, then
 * {@link advance}s the head to the new UUID — durably, BEFORE printing (an online sale the server refuses for its e-receipt is rebuilt
 * with the same `previousUUID`: the caller advances once the server accepts it). After a reinstall the bootstrap's `chainHead` is
 * adopted (§14.2: "after a reinstall, the bootstrap's `chainHead.uuid`").
 */
@Injectable({ providedIn: 'root' })
export class TillChain {
  private readonly db = inject(TillDb);
  private readonly state = signal<TillChainHead | null>(null);
  private lane: Promise<unknown> = Promise.resolve();

  /** The head as last read or written here. */
  readonly current = this.state.asReadonly();

  async load(): Promise<TillChainHead | null> {
    const head = (await this.db.storage.get<TillChainHead>('meta', TillMetaKeys.chainHead)) ?? null;
    this.state.set(head);
    return head;
  }

  /** The head from the database (another tab may have moved it); null before the device's first e-receipt. */
  head(): Promise<TillChainHead | null> {
    return this.serial(async () => {
      const head = (await this.db.storage.get<TillChainHead>('meta', TillMetaKeys.chainHead)) ?? null;
      this.state.set(head);
      return head;
    });
  }

  /**
   * Moves the head to a sealed receipt; persisted before it resolves. A receipt at a lower sequence than the head (it cannot come from
   * the number series) leaves the head as it is; the same sequence replaces it (a receipt rebuilt with its number).
   */
  advance(entry: TillChainHead): Promise<TillChainHead> {
    return this.serial(async () => {
      const head = await this.db.storage.update<TillChainHead | null>('meta', TillMetaKeys.chainHead, (current) =>
        current && current.sequence > entry.sequence ? current : copyHead(entry),
      );
      this.state.set(head);
      return head as TillChainHead;
    });
  }

  /** Takes the server's head when the local one is empty (a reinstall) or behind it by sequence. */
  adoptServerHead(server: SnapshotChainHead | null | undefined): Promise<TillChainHead | null> {
    if (!server?.uuid) return Promise.resolve(this.state());
    return this.serial(async () => {
      const head = await this.db.storage.update<TillChainHead | null>('meta', TillMetaKeys.chainHead, (current) =>
        !current || current.sequence < server.sequence ? copyHead(server) : current,
      );
      this.state.set(head);
      return head;
    });
  }

  /** Forgets the head (a new device starts its own chain). */
  reset(): Promise<void> {
    return this.serial(async () => {
      await this.db.storage.delete('meta', TillMetaKeys.chainHead);
      this.state.set(null);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lane.then(work);
    this.lane = run.catch(() => undefined);
    return run;
  }
}

function copyHead(head: TillChainHead | SnapshotChainHead): TillChainHead {
  return { uuid: head.uuid, receiptNumber: head.receiptNumber, sequence: head.sequence, dateTimeIssued: head.dateTimeIssued };
}
