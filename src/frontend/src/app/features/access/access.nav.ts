import type { NavContribution } from '../../shell/nav.types';

/**
 * Access and approvals additions (P1–P3 roles scope): menu entries beyond the core settings, for
 * example the access review or delegations, go here (group `settings`, order 90; or `workspace`).
 * Keep this file free of imports other than types: the shell loads every module's menu at start.
 */
export const ACCESS_NAV: readonly NavContribution[] = [];
