import type { ModuleMock } from './index';
import { allActions } from './respond';

/**
 * Treasury (P7): the module's fixtures for the e2e tests (shapes from openapi/v1.json). Owned by the
 * treasury screens. Answer only the module's own endpoints (`/api/treasury/…`, `/api/lists/<its keys>`,
 * `/api/documents/<its types>/…`); the pickers' reference data is in lookups.ts (answer one of its
 * endpoints here only with a superset of its rows). Tests turn the module on with
 * `prepare({ signedIn: true, modules: ['treasury'] })`, which also grants `permissions`.
 */
export const treasuryMock: ModuleMock = {
  module: 'treasury',
  permissions: [...allActions('tr.accounts', 'tr.receipts', 'tr.payments', 'tr.expenses', 'tr.transfers', 'tr.custody', 'tr.cheques', 'tr.reconciliation', 'tr.setup', 'tr.reports'), 'sensitive.viewTreasuryBalances', 'sensitive.allTreasuryAccounts'],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/treasury/settings') return ok(route, SETTINGS);
    return false;
  },
};
