import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Sales (P12): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * sales screens. Answer only the module's own endpoints (`/api/sales/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['sales'] })`, which also grants `permissions`.
 */
export const salesMock: ModuleMock = {
  module: 'sales',
  permissions: [...allActions('sa.quotations', 'sa.orders', 'sa.deliveries', 'sa.invoices', 'sa.returns', 'sa.creditNotes', 'sa.collections', 'sa.priceLists', 'sa.discounts', 'sa.reps', 'sa.setup', 'sa.reports'), 'sensitive.viewCost', 'sensitive.viewMargin', 'sensitive.editPrice', 'sensitive.discountAboveLimit', 'sensitive.sellNegativeStock', 'sensitive.exceedCreditLimit'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/sales/settings') return ok(route, SETTINGS);
    return false;
  },
};
