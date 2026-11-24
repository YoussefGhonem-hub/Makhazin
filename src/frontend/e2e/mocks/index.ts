import type { Route } from '@playwright/test';

/** What a mock area sees of a request. */
export interface MockRequest {
  method: string;
  path: string;
  url: URL;
  body: Record<string, unknown> | null;
}

/** Answers the request and returns true, or returns false to let the next handler try. */
export type MockHandler = (route: Route, request: MockRequest) => Promise<boolean>;

/**
 * A Stage 2 module's mock (e2e/mocks/<module>.ts): its module key and permissions, granted when a
 * test turns the module on (`prepare({ modules: ['sales'] })`), and its request handler.
 */
export interface ModuleMock {
  module: string;
  permissions: readonly string[];
  handler: MockHandler;
}

import { accessMock } from './access';
import { accountingMock } from './accounting';
import { documentsMock } from './documents';
import { inventoryMock } from './inventory';
import { lookupsMock } from './lookups';
import { partnersMock } from './partners';
import { posMock } from './pos';
import { purchasingMock } from './purchasing';
import { salesMock } from './sales';
import { settingsMock } from './settings';
import { taxMock } from './tax';
import { treasuryMock } from './treasury';
import { workspaceMock } from './workspace';

/** One line per module mock; module agents edit only their own file. */
export const MODULE_MOCKS: readonly ModuleMock[] = [accountingMock, partnersMock, treasuryMock, taxMock, inventoryMock, purchasingMock, salesMock, posMock, accessMock];

/**
 * Every area with its own fixtures, in the order they are asked (the first that answers wins): the
 * modules, the P3–P4 areas, then the shared reference data the pickers read.
 */
export const EXTRA_MOCKS: MockHandler[] = [...MODULE_MOCKS.map((m) => m.handler), documentsMock, settingsMock, workspaceMock, lookupsMock];
