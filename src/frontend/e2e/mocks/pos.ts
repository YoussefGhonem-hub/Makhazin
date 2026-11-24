import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Point of sale (P13): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * pos screens. Answer only the module's own endpoints (`/api/pos/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['pos'] })`, which also grants `permissions`.
 */
export const posMock: ModuleMock = {
  module: 'pos',
  permissions: [...allActions('pos.terminals', 'pos.shifts', 'pos.sales', 'pos.returns', 'pos.cashMovements', 'pos.setup', 'pos.reports'), 'sensitive.posOverride', 'sensitive.posAllShifts'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/pos/settings') return ok(route, SETTINGS);
    return false;
  },
};
