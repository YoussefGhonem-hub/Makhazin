import { ApiError } from '../../core/api/api-error';

/**
 * The code of a failed public-link call. Files (the PDF) come back as a blob, so their error body
 * is not read: the status tells instead (410 expired, 404 not found).
 */
export function publicErrorCode(error: unknown): string {
  const failure = ApiError.from(error);
  if (failure.code !== 'UNKNOWN' && failure.code !== 'INTERNAL_ERROR') return failure.code;
  if (failure.status === 410) return 'LINK_EXPIRED';
  if (failure.status === 404) return 'LINK_NOT_FOUND';
  return failure.code;
}

/** Codes after which the page has nothing more to offer (no retry). */
export const FINAL_CODES = ['LINK_EXPIRED', 'LINK_NOT_FOUND', 'INVALID_LINK', 'ALREADY_DECIDED', 'ALREADY_RESPONDED'];
