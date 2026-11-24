import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Inventory (P9–P10): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * inventory screens. Answer only the module's own endpoints (`/api/inventory/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['inventory'] })`, which also grants `permissions`.
 */
export const inventoryMock: ModuleMock = {
  module: 'inventory',
  permissions: [...allActions('inv.items', 'inv.categories', 'inv.units', 'inv.warehouses', 'inv.opening', 'inv.scrap', 'inv.internalIssue', 'inv.stock', 'inv.setup', 'inv.reports', 'inv.flows', 'inv.transfers', 'inv.transferRequests', 'inv.counts', 'inv.replenishment', 'inv.labels'), 'sensitive.viewCost', 'sensitive.sellNegativeStock'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/inventory/settings') return ok(route, SETTINGS);
    return false;
  },
};
