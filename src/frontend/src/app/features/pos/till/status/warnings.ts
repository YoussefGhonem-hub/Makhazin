import { etaAlertLevel, type EtaAlertLevel } from '../engine/eta-receipt';

/**
 * The banners the till shows above the counter, most urgent first: the device was blocked; the session ended (sign in again to sync);
 * D11 — the oldest unsynced receipt is 12 h, 20 h or 24 h old (by the till's own queue, or the server's heartbeat), use another
 * connection; items the server refused or rejected; e-receipts the server says need a correction or arrived late; the device's ETA POS
 * still waits for its activation (it can sell).
 */
export type TillWarning =
  | { kind: 'revoked' }
  | { kind: 'sessionEnded' }
  | { kind: 'deadline'; level: Exclude<EtaAlertLevel, 0>; oldest: string | null }
  | { kind: 'rejected'; count: number }
  | { kind: 'corrections'; count: number }
  | { kind: 'etaPending' };

export interface TillWarningInput {
  /** The company issues e-receipts (D11). */
  eReceipts: boolean;
  /** The oldest sale or return not on the server yet (its `dateTimeIssued`). */
  oldestUnsent: string | null;
  /** The corrected time now (ms). */
  now: number;
  /** The heartbeat's `alertLevel` (the server's view of the device's queue). */
  heartbeatLevel?: number | null;
  rejected: number;
  corrections: number;
  revoked: boolean;
  sessionEnded: boolean;
  etaPending: boolean;
}

/** The deadline level: the higher of the till's own (its oldest unsynced receipt) and the heartbeat's. */
export function deadlineLevel(input: Pick<TillWarningInput, 'eReceipts' | 'oldestUnsent' | 'now' | 'heartbeatLevel'>): EtaAlertLevel {
  if (!input.eReceipts) return 0;
  const own = input.oldestUnsent && Number.isFinite(Date.parse(input.oldestUnsent)) ? etaAlertLevel(new Date(input.oldestUnsent), new Date(input.now)) : 0;
  const server = input.oldestUnsent ? (input.heartbeatLevel ?? 0) : 0;
  const level = Math.max(own, server === 12 || server === 20 || server === 24 ? server : 0);
  return level as EtaAlertLevel;
}

export function tillWarnings(input: TillWarningInput): TillWarning[] {
  const out: TillWarning[] = [];
  if (input.revoked) out.push({ kind: 'revoked' });
  if (input.sessionEnded) out.push({ kind: 'sessionEnded' });
  const level = deadlineLevel(input);
  if (level !== 0) out.push({ kind: 'deadline', level, oldest: input.oldestUnsent });
  if (input.rejected > 0) out.push({ kind: 'rejected', count: input.rejected });
  if (input.eReceipts && input.corrections > 0) out.push({ kind: 'corrections', count: input.corrections });
  if (input.eReceipts && input.etaPending && !input.revoked) out.push({ kind: 'etaPending' });
  return out;
}
