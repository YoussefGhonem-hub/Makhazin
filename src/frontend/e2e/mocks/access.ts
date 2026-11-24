import type { ModuleMock } from './index';

/**
 * Access and approvals additions (P1–P3 roles scope): fixtures for the access review, conflict
 * rules, delegations, devices and role limits (shapes from openapi/v1.json). Owned by the access
 * screens. Its endpoints belong to the core modules, so `module` is `identity` (always on) and the
 * permissions are granted with `prepare({ signedIn: true, modules: ['identity'] })` or by default.
 */
export const accessMock: ModuleMock = {
  module: 'identity',
  permissions: [],
  async handler(_route, _request) {
    // Example: if (request.method === 'GET' && request.path === '/api/access/settings') return ok(route, SETTINGS);
    return false;
  },
};
