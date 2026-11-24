import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Purchasing (P11): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * purchasing screens. Answer only the module's own endpoints (`/api/purchasing/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['purchasing'] })`, which also grants `permissions`.
 */
export const purchasingMock: ModuleMock = {
  module: 'purchasing',
  permissions: [...allActions('pu.requests', 'pu.rfqs', 'pu.orders', 'pu.receipts', 'pu.bills', 'pu.returns', 'pu.debitNotes', 'pu.landedCosts', 'pu.priceLists', 'pu.setup', 'pu.reports'), 'sensitive.viewPurchasePrice', 'sensitive.viewCost'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/purchasing/settings') return ok(route, SETTINGS);
    return false;
  },
};
