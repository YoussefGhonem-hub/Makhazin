import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Accounting (P5): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * accounting screens. Answer only the module's own endpoints (`/api/accounting/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['accounting'] })`, which also grants `permissions`.
 */
export const accountingMock: ModuleMock = {
  module: 'accounting',
  permissions: [...allActions('gl.accounts', 'gl.journals', 'gl.periods', 'gl.currencies', 'gl.postingSetup', 'gl.dimensions', 'gl.reports'), 'sensitive.postClosedPeriod'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/accounting/settings') return ok(route, SETTINGS);
    return false;
  },
};
