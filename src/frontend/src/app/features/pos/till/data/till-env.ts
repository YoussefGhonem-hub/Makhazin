import { InjectionToken } from '@angular/core';

/** The local clock in ms (`Date.now`); tests replace it. The corrected time is {@link TillClock}'s. */
export const TILL_NOW = new InjectionToken<() => number>('TILL_NOW', { providedIn: 'root', factory: () => () => Date.now() });

/** A number in [0, 1) (`Math.random`): the jitter of the retry delays; tests replace it. */
export const TILL_RANDOM = new InjectionToken<() => number>('TILL_RANDOM', { providedIn: 'root', factory: () => () => Math.random() });

/** The app version the heartbeat reports (`appVersion`); null when the build does not provide one. */
export const TILL_APP_VERSION = new InjectionToken<string | null>('TILL_APP_VERSION', { providedIn: 'root', factory: () => null });

/** What the till's data layer refuses (not an API answer: those are `ApiError`s). */
export type TillErrorCode =
  | 'TILL_NO_TENANT'
  | 'TILL_NO_DEVICE'
  | 'TILL_DEVICE_EXISTS'
  | 'TILL_QUEUE_NOT_EMPTY'
  | 'TILL_NUMBERS_UNKNOWN'
  | 'TILL_QUEUE_DUPLICATE'
  | 'TILL_QUEUE_NOT_FOUND'
  | 'TILL_QUEUE_NOT_ALLOWED'
  | 'TILL_OFFLINE';

export class TillError extends Error {
  constructor(
    readonly code: TillErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'TillError';
  }
}

export function isTillError(error: unknown, ...codes: TillErrorCode[]): error is TillError {
  return error instanceof TillError && (codes.length === 0 || codes.includes(error.code));
}

/** The queue states that are still to reach the server (everything but sent and discarded). */
export function isUnsentState(state: string): boolean {
  return state !== 'sent' && state !== 'discarded';
}
