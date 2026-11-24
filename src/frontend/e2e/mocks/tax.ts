import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Tax (P8): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * tax screens. Answer only the module's own endpoints (`/api/tax/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['tax'] })`, which also grants `permissions`.
 */
export const taxMock: ModuleMock = {
  module: 'tax',
  permissions: [...allActions('tax.codes', 'tax.categories', 'tax.setup', 'tax.register', 'tax.reports')],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/tax/settings') return ok(route, SETTINGS);
    return false;
  },
};
