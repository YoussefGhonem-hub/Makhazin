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

import { documentsMock } from './documents';
import { settingsMock } from './settings';
import { workspaceMock } from './workspace';

export const EXTRA_MOCKS: MockHandler[] = [documentsMock, settingsMock, workspaceMock];
