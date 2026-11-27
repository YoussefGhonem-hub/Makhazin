import type { IncomingChequeStatus, OutgoingChequeStatus } from '../../core/api/api-treasury.types';
import type { StatusTone } from '../../shared/ui/chips';

/** Cheque status → chip colour (both directions). */
export const CHEQUE_TONES: Record<string, StatusTone> = {
  InSafe: 'tertiary',
  Deposited: 'secondary',
  Collected: 'primary',
  Bounced: 'error',
  Issued: 'tertiary',
  Cleared: 'primary',
  Cancelled: 'outline',
};

export type IncomingAction = 'deposit' | 'collect' | 'bounce';
export type OutgoingAction = 'clear' | 'cancel';

/**
 * The steps a cheque can take from where it is (ADR 0008): received → deposited → collected or bounced; issued →
 * cleared or cancelled. A received cheque is cancelled only by cancelling its receipt.
 */
export function incomingActions(status: IncomingChequeStatus): IncomingAction[] {
  if (status === 'InSafe') return ['deposit'];
  if (status === 'Deposited') return ['collect', 'bounce'];
  return [];
}

export function outgoingActions(status: OutgoingChequeStatus): OutgoingAction[] {
  return status === 'Issued' ? ['clear', 'cancel'] : [];
}

/** Days until a due date (negative when past). Dates are date-only. */
export function daysToDue(dueDate: string, today: string): number {
  return Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** The due-date bucket of an open cheque, as the cheque report groups them. */
export function dueBucket(days: number): 'overdue' | '0-7' | '8-30' | '31-90' | '90+' {
  if (days < 0) return 'overdue';
  if (days <= 7) return '0-7';
  if (days <= 30) return '8-30';
  if (days <= 90) return '31-90';
  return '90+';
}

/** Cheques of one currency can be deposited together, at a bank account of that currency. */
export function depositable<T extends { status: string; currencyCode: string }>(cheques: readonly T[]): { ok: boolean; currency: string | null } {
  const currencies = new Set(cheques.map((c) => c.currencyCode));
  const ok = cheques.length > 0 && cheques.every((c) => c.status === 'InSafe') && currencies.size === 1;
  return { ok, currency: currencies.size === 1 ? [...currencies][0] : null };
}
