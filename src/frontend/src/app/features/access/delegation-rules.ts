import type { CreateDelegationRequest, DelegationDto } from '../../core/api/api-access.types';

export type DelegationStatus = 'active' | 'scheduled' | 'ended' | 'revoked';

/** Where a delegation stands at `now` (it ends by itself at its end; ending it early revokes it). */
export function delegationStatus(d: Pick<DelegationDto, 'startsAt' | 'endsAt' | 'revokedAt'>, now: Date): DelegationStatus {
  if (d.revokedAt) return 'revoked';
  const time = now.getTime();
  if (time < Date.parse(d.startsAt)) return 'scheduled';
  if (time >= Date.parse(d.endsAt)) return 'ended';
  return 'active';
}

/** The delegation form: dates as ISO days (`2026-12-01`), times as `HH:mm`, both in the user's time zone. */
export interface DelegationDraft {
  fromUserId: string | null;
  toUserId: string | null;
  startDate: string | null;
  startTime: string | null;
  endDate: string | null;
  endTime: string | null;
  documentTypeKey: string | null;
  reason: string;
}

export interface DelegationProblem {
  field: 'toUserId' | 'endDate' | 'startDate';
  code: 'REQUIRED' | 'SAME_USER' | 'ENDS_BEFORE_START' | 'OUT_OF_RANGE';
}

/** The longest delegation the API accepts (`DelegationService.MaxLength`). */
export const MAX_DELEGATION_DAYS = 366;

/** A local day and time as an instant; an empty time means `fallback` (start of day, or end of day). */
export function localInstant(date: string, time: string | null, fallback: 'start' | 'end'): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time && /^\d{1,2}:\d{2}$/.test(time) ? time : fallback === 'start' ? '00:00' : '23:59').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, fallback === 'end' && !time ? 59 : 0);
}

/** The start and end instants of a draft (the start is `now` when no date is given). */
export function draftPeriod(draft: DelegationDraft, now: Date): { start: Date; end: Date | null } {
  const start = draft.startDate ? localInstant(draft.startDate, draft.startTime, 'start') : now;
  const end = draft.endDate ? localInstant(draft.endDate, draft.endTime, 'end') : null;
  return { start, end };
}

/** What stops a delegation from being created, with the API's codes. `fromUserId` null means the current user. */
export function delegationProblems(draft: DelegationDraft, currentUserId: string | null, now: Date): DelegationProblem[] {
  const problems: DelegationProblem[] = [];
  const from = draft.fromUserId ?? currentUserId;
  if (!draft.toUserId) problems.push({ field: 'toUserId', code: 'REQUIRED' });
  else if (from && draft.toUserId === from) problems.push({ field: 'toUserId', code: 'SAME_USER' });
  const { start, end } = draftPeriod(draft, now);
  if (!end) {
    problems.push({ field: 'endDate', code: 'REQUIRED' });
  } else if (end.getTime() <= start.getTime()) {
    problems.push({ field: 'endDate', code: 'ENDS_BEFORE_START' });
  } else if (end.getTime() <= now.getTime() || end.getTime() - start.getTime() > MAX_DELEGATION_DAYS * 86_400_000) {
    problems.push({ field: 'endDate', code: 'OUT_OF_RANGE' });
  }
  return problems;
}

/** The request for a valid draft (the start is left out when it is "now", so the server's clock decides). */
export function delegationRequest(draft: DelegationDraft, currentUserId: string | null, now: Date): CreateDelegationRequest {
  const { start, end } = draftPeriod(draft, now);
  const from = draft.fromUserId && draft.fromUserId !== currentUserId ? draft.fromUserId : null;
  return {
    toUserId: draft.toUserId!,
    endsAt: end!.toISOString(),
    startsAt: draft.startDate ? start.toISOString() : null,
    fromUserId: from,
    documentTypeKey: draft.documentTypeKey || null,
    reason: draft.reason.trim() || null,
  };
}
