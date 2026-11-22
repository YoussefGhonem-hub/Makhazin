import { HttpErrorResponse } from '@angular/common/http';
import type { ProblemDetails } from './api-types';

/**
 * A failed API call, read from the ProblemDetails the backend sends (`code`, `errors`, `details`).
 * Network failures get the code `NETWORK`, and anything without a code `UNKNOWN`.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fieldErrors: Record<string, string[]> = {},
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }

  /** The field a single-field error points at, such as `{ field: "code" }` on DUPLICATE_CODE. */
  get field(): string | undefined {
    const field = this.details['field'];
    return typeof field === 'string' ? field : undefined;
  }

  static from(error: unknown): ApiError {
    if (error instanceof ApiError) {
      return error;
    }
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) {
        return new ApiError(0, 'NETWORK');
      }
      const body = parseBody(error.error);
      return new ApiError(
        error.status,
        body?.code ?? (error.status >= 500 ? 'INTERNAL_ERROR' : 'UNKNOWN'),
        body?.errors ?? {},
        (body?.details as Record<string, unknown> | undefined) ?? {},
      );
    }
    return new ApiError(-1, 'UNKNOWN');
  }
}

function parseBody(body: unknown): ProblemDetails | undefined {
  if (body && typeof body === 'object') {
    return body as ProblemDetails;
  }
  if (typeof body === 'string' && body.startsWith('{')) {
    try {
      return JSON.parse(body) as ProblemDetails;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function isApiError(error: unknown, ...codes: string[]): error is ApiError {
  return error instanceof ApiError && (codes.length === 0 || codes.includes(error.code));
}
