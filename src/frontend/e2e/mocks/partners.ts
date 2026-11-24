import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Customers and vendors (P6): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * partners screens. Answer only the module's own endpoints (`/api/partners/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['partners'] })`, which also grants `permissions`.
 */
export const partnersMock: ModuleMock = {
  module: 'partners',
  permissions: [...allActions('bp.partners', 'bp.setup', 'bp.ledger', 'bp.settlements', 'bp.reports'), 'sensitive.exceedCreditLimit'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/partners/settings') return ok(route, SETTINGS);
    return false;
  },
};
