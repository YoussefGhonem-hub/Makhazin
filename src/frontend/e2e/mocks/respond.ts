import type { Route } from '@playwright/test';

/** Answers a mocked request with JSON (and resolves true, so a handler can `return ok(route, body)`). */
export function ok(route: Route, body: unknown, status = 200): Promise<true> {
  return route
    .fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) })
    .then(() => true as const);
}

/** Answers with a ProblemDetails error, as the API does (`code`, `errors`, `details`). */
export function fail(route: Route, status: number, code: string, extra: Record<string, unknown> = {}): Promise<true> {
  return ok(route, { status, title: code, code, ...extra }, status);
}

/** Answers 204 No Content. */
export function noContent(route: Route): Promise<true> {
  return route.fulfill({ status: 204 }).then(() => true as const);
}

/** Every permission key of the given resources (all eight actions; a mock may grant more than the backend has). */
export function allActions(...resources: string[]): string[] {
  const actions = ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'];
  return resources.flatMap((r) => actions.map((a) => `${r}.${a}`));
}
